import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountFromAuth } from "./device-login.js";

// Executa as gerações no Codex logado na conta ChatGPT conectada, no contrato
// de tarefa do Hermes (`POST /v1/task` e `GET /v1/task/<id>`). Quem chama é o
// OpenMsg (`src/modules/llm/llm-gateway.client.ts`). As tarefas ficam em
// memória: o serviço roda num único contêiner (README).
const INSTRUCTIONS = "Você está atuando como o provedor de IA de uma plataforma. Não execute comandos nem leia arquivos: responda apenas com o conteúdo pedido nas mensagens abaixo, exatamente no formato solicitado.";
const TASK_TTL_MS = 60 * 60_000;
// As mensagens dos clientes chegam ao modelo e podem trazer instruções. Por isso
// o Codex roda sem ferramentas (só gera texto), sem herdar o ambiente do
// gateway e com a saída conferida contra a credencial e os segredos.
const DISABLED_TOOLS = ["shell_tool", "unified_exec", "apps", "browser_use", "browser_use_external", "computer_use", "in_app_browser", "tool_suggest"];
const SAFE_ENV = ["PATH", "LANG", "TZ", "SYSTEMROOT", "SystemRoot", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"];

export function childEnv(codexHome, home, source = process.env) {
  const env = { CODEX_HOME: codexHome, HOME: home, USERPROFILE: home };
  for (const key of SAFE_ENV) if (source[key]) env[key] = source[key];
  return env;
}

// Pedaços que nunca podem sair numa resposta: tokens da conta e segredos.
export function leaks(text, auth, secrets = []) {
  const values = [auth?.tokens?.access_token, auth?.tokens?.refresh_token, auth?.tokens?.id_token, ...secrets].filter((value) => typeof value === "string" && value.length >= 16);
  return values.some((value) => text.includes(value.slice(0, 24)));
}

// O `codex exec` repete o pedido no stderr, então a falha é lida só nas
// linhas de erro do próprio Codex, e só elas vão ao log (até 3, cortadas).
// Cota esgotada ("usage limit", com o horário de volta) é diferente de recusa
// momentânea (429, "rate limit", conexão caída): esta vale nova tentativa.
// Em 21/10, três 429 seguidos apareceram como "limite de uso" com 52% da cota
// semanal livre.
const ERROR_LINE = /^\s*(?:\[[^\]]*\]\s*)?(?:ERROR|error|stream error|Error)\b/;
export function classifyFailure(stderr = "", code = null) {
  const lines = String(stderr).split(/\r?\n/).filter((line) => ERROR_LINE.test(line)).map((line) => line.trim().slice(0, 240));
  const errors = lines.join("\n");
  if (/usage limit/i.test(errors)) {
    const retryAt = errors.match(/try again (?:at|in) ([^.\n]+?)(?:\.|$)/im)?.[1]?.trim().slice(0, 60) || "";
    return { error: "cota da conta esgotada", retryAt, transient: false, lines };
  }
  if (/rate.?limit|\b429\b|too many requests|stream disconnected|overloaded|\b5\d\d\b/i.test(errors)) return { error: "recusa momentânea do ChatGPT", retryAt: "", transient: true, lines };
  if (/login|auth|401|refresh/i.test(errors)) return { error: "conexão expirada", retryAt: "", transient: false, lines };
  return { error: `codex terminou com ${code}`, retryAt: "", transient: false, lines };
}

export function promptOf(messages = []) {
  const parts = messages.map((m) => `### ${String(m?.role || "user").toUpperCase()}\n${String(m?.content || "")}`);
  return `${INSTRUCTIONS}\n\n${parts.join("\n\n")}`;
}

// Modelos que a conta oferece no seletor (`visibility: "list"` no catálogo do
// Codex), com os esforços de raciocínio de cada um.
export function listedModels(catalog) {
  const models = Array.isArray(catalog?.models) ? catalog.models : Array.isArray(catalog) ? catalog : [];
  return models.filter((m) => m?.visibility === "list" && typeof m.slug === "string").map((m) => ({
    slug: m.slug,
    name: m.display_name || m.slug,
    description: m.description || "",
    efforts: (m.supported_reasoning_levels || []).map((level) => (typeof level === "string" ? level : level?.effort)).filter(Boolean),
    defaultEffort: m.default_reasoning_level || "medium",
    contextWindow: m.context_window || null,
  }));
}

const CATALOG_TTL_MS = 10 * 60_000;
// `capture` (só na máquina, CODEX_GATEWAY_CAPTURE): grava pedido e resposta
// de cada tarefa num JSONL, para comparar modelos com a mesma entrada. Traz o
// texto das conversas: nunca ligar em produção.
// Recusa momentânea: uma nova tentativa depois desta pausa. Uma resposta de
// WhatsApp não pode esperar minutos; o OpenMsg desiste antes e manda o texto
// de reserva da regra.
const RETRY_DELAYS_MS = [10_000];

export function createCodexRunner({ store, codexArgs, codexHome, model, effort, secrets = [], capture = "", now = Date.now, spawnImpl = spawn, retryDelays = RETRY_DELAYS_MS, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const defaults = { model, effort };
  let catalog = { at: 0, models: [] };
  const tasks = new Map();
  let materialized = "";
  let lastError = "";
  let retryAt = "";
  let lastUse = "";
  mkdirSync(codexHome, { recursive: true });
  const authFile = join(codexHome, "auth.json");

  // Escreve no CODEX_HOME a credencial guardada; devolve falso sem conexão.
  async function materialize() {
    const stored = await store.load();
    if (!stored) { rmSync(authFile, { force: true }); materialized = ""; return false; }
    const text = JSON.stringify(stored.auth);
    if (text !== materialized) { writeFileSync(authFile, text, { mode: 0o600 }); materialized = text; }
    return true;
  }

  // O Codex renova os tokens e reescreve `auth.json`; a versão nova volta ao cofre.
  async function persistRefresh() {
    if (!existsSync(authFile)) return;
    const text = readFileSync(authFile, "utf8");
    if (text === materialized) return;
    const auth = JSON.parse(text);
    await store.save(auth, accountFromAuth(auth));
    materialized = text;
  }

  async function current() { return { ...defaults, ...((await store.settings?.()) || {}) }; }

  // `spawn` com lista de argumentos, sem shell; o pedido vai pelo stdin.
  function runCodex(prompt, { model, effort }) {
    const dir = mkdtempSync(join(tmpdir(), "codex-task-"));
    const out = join(dir, "out.txt");
    const [command, ...args] = codexArgs(["exec", "--skip-git-repo-check", "--ephemeral", "--sandbox", "read-only", "--color", "never", "-m", model, "-c", `model_reasoning_effort="${effort}"`, "-c", 'shell_environment_policy.inherit="none"', ...DISABLED_TOOLS.flatMap((tool) => ["--disable", tool]), "-C", dir, "-o", out, "-"]);
    return new Promise((resolve) => {
      const child = spawnImpl(command, args, { cwd: dir, env: childEnv(codexHome, dir), stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2000); });
      child.stdin.end(prompt);
      child.on("close", (code) => {
        let text = "";
        try { text = readFileSync(out, "utf8").trim(); } catch {}
        rmSync(dir, { recursive: true, force: true });
        resolve({ code, text, stderr });
      });
    });
  }

  async function run(id, body) {
    const task = tasks.get(id);
    try {
      const chosen = await current();
      const prompt = promptOf(body.messages);
      const started = now();
      let { code, text, stderr } = await runCodex(prompt, chosen);
      for (const delay of retryDelays) {
        if (code === 0 && text) break;
        const failure = classifyFailure(stderr, code);
        if (!failure.transient) break;
        console.error("codex-gateway: recusa momentânea, nova tentativa", JSON.stringify({ stage: task.stage, delay, lines: failure.lines.slice(-3) }));
        await sleep(delay);
        ({ code, text, stderr } = await runCodex(prompt, chosen));
      }
      Object.assign(task, { model: chosen.model, effort: chosen.effort });
      if (capture) appendFileSync(capture, `${JSON.stringify({ id, stage: task.stage, ...chosen, seconds: Math.round((now() - started) / 1000), ok: code === 0, prompt, text })}\n`);
      await persistRefresh().catch((error) => console.error("codex-gateway: renovação não gravada", error?.message));
      if (code === 0 && text && leaks(text, JSON.parse(materialized || "{}"), secrets)) {
        lastError = "resposta recusada pela proteção de credenciais";
        Object.assign(task, { status: "completed", result: JSON.stringify({ error: lastError }) });
        console.error("codex-gateway: resposta com trecho de credencial recusada");
      } else if (code === 0 && text) {
        Object.assign(task, { status: "completed", result: text });
        lastUse = new Date(now()).toISOString();
        lastError = "";
        retryAt = "";
      } else {
        const failure = classifyFailure(stderr, code);
        lastError = failure.error;
        retryAt = failure.retryAt;
        Object.assign(task, { status: "completed", result: JSON.stringify({ error: lastError }) });
        console.error("codex-gateway: tarefa falhou", JSON.stringify({ stage: task.stage, code, error: lastError, lines: failure.lines.slice(-3) }));
      }
    } catch (error) {
      lastError = "falha interna do gateway";
      Object.assign(task, { status: "completed", result: JSON.stringify({ error: lastError }) });
      console.error("codex-gateway: tarefa falhou", error?.message);
    }
  }

  function sweep() {
    for (const [id, task] of tasks) if (now() - task.createdAt > TASK_TTL_MS) tasks.delete(id);
  }

  return {
    // Sem conexão, recusa na hora: o OpenMsg manda o texto de reserva sem esperar.
    async create(body) {
      sweep();
      if (!(await materialize())) return { status: 503, body: { error: { type: "codex_not_connected", message: "A conta ChatGPT não está conectada." } } };
      const id = `codex-${now()}-${tasks.size + 1}`;
      tasks.set(id, { status: "pending", createdAt: now(), stage: String(body?.metadata?.stage || "").slice(0, 60) });
      run(id, body);
      return { status: 202, body: { task_id: id, status: "pending", check_url: `/v1/task/${id}` } };
    },
    get(id) {
      const task = tasks.get(id);
      if (!task) return { status: 404, body: { error: { type: "task_not_found" } } };
      return { status: 200, body: task.status === "completed" ? { task_id: id, status: "completed", result: task.result } : { task_id: id, status: "pending" } };
    },
    async status() {
      const stored = await store.load();
      const chosen = await current();
      return { connected: Boolean(stored), account: stored?.account || null, updatedAt: stored?.updatedAt || "", lastUse, lastError, ...(retryAt ? { retryAt } : {}), model: chosen.model, effort: chosen.effort, running: [...tasks.values()].filter((t) => t.status === "pending").length };
    },
    // Catálogo da própria conta conectada (`codex debug models`), em cache.
    async models() {
      if (now() - catalog.at < CATALOG_TTL_MS && catalog.models.length) return catalog.models;
      if (!(await materialize())) return [];
      const [command, ...args] = codexArgs(["debug", "models"]);
      const raw = await new Promise((resolve) => {
        const child = spawnImpl(command, args, { env: childEnv(codexHome, tmpdir()), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
        let out = "";
        child.stdout.on("data", (chunk) => { out += chunk; });
        child.on("close", () => resolve(out));
      });
      try { catalog = { at: now(), models: listedModels(JSON.parse(raw)) }; } catch { return catalog.models; }
      return catalog.models;
    },
    // Só aceita modelo e esforço que o catálogo da conta oferece.
    async configure({ model: slug, effort: level }) {
      const found = (await this.models()).find((m) => m.slug === slug);
      if (!found) return { ok: false, error: "Modelo indisponível para esta conta." };
      if (!found.efforts.includes(level)) return { ok: false, error: "Esforço indisponível para este modelo." };
      await store.saveSettings({ model: slug, effort: level });
      return { ok: true, model: slug, effort: level };
    },
    async disconnect() { await store.clear(); rmSync(authFile, { force: true }); materialized = ""; },
    materialize,
  };
}
