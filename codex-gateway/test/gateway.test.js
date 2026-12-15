import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCipher, fileAuthStore } from "../auth-store.js";
import { childEnv, classifyFailure, createCodexRunner, leaks, listedModels, promptOf } from "../codex-runner.js";
import { accountFromAuth, createDeviceLogin, parseDeviceOutput } from "../device-login.js";
import { createGateway } from "../server.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const AUTH = { auth_mode: "chatgpt", tokens: { id_token: jwt({ email: "ia@openmsg.test", "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } }), access_token: "a", refresh_token: "r" } };
const DEVICE_OUTPUT = "\nWelcome to Codex [v\u001b[90m0.154.0\u001b[0m]\n1. Open this link\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94m7QVV-A2OUH\u001b[0m\n";

// Processo falso do Codex: escreve a saída e termina com o código pedido.
function fakeSpawn(behavior) {
  const calls = [];
  const spawnImpl = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let input = "";
    child.stdin = { end: (text) => { input = text; } };
    child.kill = () => child.emit("close", null);
    calls.push({ command, args, options });
    setImmediate(() => behavior({ child, args, options, input: () => input }));
    return child;
  };
  return { calls, spawnImpl };
}

test("a saída do login por código vira link e código, sem as cores do terminal", () => {
  assert.deepEqual(parseDeviceOutput(DEVICE_OUTPUT), { verificationUrl: "https://auth.openai.com/codex/device", userCode: "7QVV-A2OUH" });
  assert.equal(parseDeviceOutput("Welcome to Codex"), null);
});

test("a conta conectada é lida do id_token: e-mail e plano", () => {
  assert.deepEqual(accountFromAuth(AUTH), { email: "ia@openmsg.test", plan: "plus", activeUntil: "" });
  assert.equal(accountFromAuth({ tokens: { id_token: "inválido" } }), null);
});

test("a credencial fica cifrada no cofre e volta igual", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "cofre-")), "auth.json");
  const store = fileAuthStore({ file, cipher: createCipher(KEY) });
  await store.save(AUTH, accountFromAuth(AUTH));
  assert.ok(!readFileSync(file, "utf8").includes("refresh_token"));
  assert.deepEqual((await store.load()).auth, AUTH);
  assert.throws(() => createCipher("curta"), /32 bytes/);
});

test("login por código: mostra o código, guarda a credencial ao aprovar e informa a conta", async () => {
  const saved = [];
  const { spawnImpl } = fakeSpawn(({ child, options }) => {
    child.stdout.emit("data", DEVICE_OUTPUT);
    setImmediate(() => { writeFileSync(join(options.env.CODEX_HOME, "auth.json"), JSON.stringify(AUTH)); child.emit("close", 0); });
  });
  const login = createDeviceLogin({ codexArgs: (args) => ["codex", ...args], onConnected: async (auth) => saved.push(auth), spawnImpl });
  const started = await login.start();
  assert.equal(started.status, "pending");
  assert.equal(started.userCode, "7QVV-A2OUH");
  await new Promise((resolve) => setTimeout(resolve, 20));
  const done = login.status(started.id);
  assert.equal(done.status, "connected");
  assert.equal(done.account.email, "ia@openmsg.test");
  assert.deepEqual(saved, [AUTH]);
});

test("um novo login cancela o anterior, e o fim tardio do processo cancelado não derruba o novo", async () => {
  const children = [];
  const spawnImpl = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.options = options;
    // Como no processo real, o "close" de um kill chega depois, de forma assíncrona.
    child.kill = () => setTimeout(() => child.emit("close", null), 5);
    children.push(child);
    setImmediate(() => child.stdout.emit("data", DEVICE_OUTPUT));
    return child;
  };
  const login = createDeviceLogin({ codexArgs: (args) => ["codex", ...args], onConnected: async () => {}, spawnImpl });
  const first = await login.start();
  const second = await login.start();
  assert.notEqual(first.id, second.id);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(login.status(second.id).status, "pending");
  assert.ok(existsSync(children[1].options.env.CODEX_HOME), "a pasta do login novo foi apagada");
  writeFileSync(join(children[1].options.env.CODEX_HOME, "auth.json"), JSON.stringify(AUTH));
  children[1].emit("close", 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(login.status(second.id).status, "connected");
});

test("sem conexão, a tarefa é recusada na hora com 503, para o OpenMsg mandar o texto de reserva", async () => {
  const store = fileAuthStore({ file: join(mkdtempSync(join(tmpdir(), "cofre-")), "auth.json"), cipher: createCipher(KEY) });
  const runner = createCodexRunner({ store, codexArgs: (args) => ["codex", ...args], codexHome: mkdtempSync(join(tmpdir(), "home-")), model: "gpt-5.6-luna", effort: "medium", spawnImpl: () => assert.fail("não deve chamar o Codex") });
  const created = await runner.create({ messages: [{ role: "user", content: "pedido" }] });
  assert.equal(created.status, 503);
  assert.equal(created.body.error.type, "codex_not_connected");
});

test("tarefa roda no Codex com o modelo pedido, conclui e grava a renovação dos tokens", async () => {
  const store = fileAuthStore({ file: join(mkdtempSync(join(tmpdir(), "cofre-")), "auth.json"), cipher: createCipher(KEY) });
  await store.save(AUTH, accountFromAuth(AUTH));
  const refreshed = { ...AUTH, tokens: { ...AUTH.tokens, access_token: "renovado" } };
  let seenPrompt = "";
  const { calls, spawnImpl } = fakeSpawn(({ child, args, options, input }) => {
    seenPrompt = input();
    writeFileSync(args[args.indexOf("-o") + 1], '{"categories":[]}');
    writeFileSync(join(options.env.CODEX_HOME, "auth.json"), JSON.stringify(refreshed));
    child.emit("close", 0);
  });
  const runner = createCodexRunner({ store, codexArgs: (args) => ["codex", ...args], codexHome: mkdtempSync(join(tmpdir(), "home-")), model: "gpt-5.6-luna", effort: "medium", spawnImpl });
  const created = await runner.create({ messages: [{ role: "user", content: "gere o mapa" }], metadata: { stage: "07-mapa-consolidado" } });
  assert.equal(created.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(runner.get(created.body.task_id).body, { task_id: created.body.task_id, status: "completed", result: '{"categories":[]}' });
  assert.ok(calls[0].args.includes("gpt-5.6-luna"));
  assert.ok(calls[0].args.includes("read-only"));
  assert.match(seenPrompt, /gere o mapa/);
  assert.equal((await store.load()).auth.tokens.access_token, "renovado");
});

test("cota esgotada vira falha nomeada com o horário de volta, sem ecoar o pedido", async () => {
  const store = fileAuthStore({ file: join(mkdtempSync(join(tmpdir(), "cofre-")), "auth.json"), cipher: createCipher(KEY) });
  await store.save(AUTH, null);
  const { calls, spawnImpl } = fakeSpawn(({ child }) => { child.stderr.emit("data", "user\npedido secreto\nERROR: You've hit your usage limit. Try again at 3:05 PM.\n"); child.emit("close", 1); });
  const runner = createCodexRunner({ store, codexArgs: (args) => ["codex", ...args], codexHome: mkdtempSync(join(tmpdir(), "home-")), model: "m", effort: "medium", spawnImpl, sleep: async () => {} });
  const created = await runner.create({ messages: [] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const result = runner.get(created.body.task_id).body.result;
  assert.deepEqual(JSON.parse(result), { error: "cota da conta esgotada" });
  assert.equal(calls.length, 1, "cota esgotada não tenta de novo");
  const status = await runner.status();
  assert.equal(status.lastError, "cota da conta esgotada");
  assert.equal(status.retryAt, "3:05 PM");
});

test("a falha é lida só nas linhas de erro: um 429 no texto do pedido não conta", () => {
  assert.deepEqual(classifyFailure("user\nVenda de 429 cafés e rate limit do caixa\n", 1), { error: "codex terminou com 1", retryAt: "", transient: false, lines: [] });
  assert.equal(classifyFailure("ERROR: unexpected status 429 Too Many Requests", 1).transient, true);
  assert.equal(classifyFailure("[2026-10-21T18:12:20Z] ERROR stream disconnected before completion", 1).error, "recusa momentânea do ChatGPT");
});

test("recusa momentânea tenta de novo depois da pausa e conclui, com o log sem o pedido", async () => {
  const store = fileAuthStore({ file: join(mkdtempSync(join(tmpdir(), "cofre-")), "auth.json"), cipher: createCipher(KEY) });
  await store.save(AUTH, null);
  const pauses = [];
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  let attempt = 0;
  const { calls, spawnImpl } = fakeSpawn(({ child, args }) => {
    attempt += 1;
    if (attempt < 2) { child.stderr.emit("data", "user\npedido secreto\nERROR: unexpected status 429 Too Many Requests\n"); child.emit("close", 1); return; }
    writeFileSync(args[args.indexOf("-o") + 1], "pronto");
    child.emit("close", 0);
  });
  try {
    const runner = createCodexRunner({ store, codexArgs: (args) => ["codex", ...args], codexHome: mkdtempSync(join(tmpdir(), "home-")), model: "m", effort: "medium", spawnImpl, sleep: async (ms) => { pauses.push(ms); } });
    const created = await runner.create({ messages: [{ role: "user", content: "pedido secreto" }] });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(runner.get(created.body.task_id).body.result, "pronto");
    assert.equal(calls.length, 2);
    assert.deepEqual(pauses, [10_000]);
    assert.equal((await runner.status()).lastError, "");
    assert.ok(logged.length === 1 && logged.every((line) => line.includes("429") && !line.includes("pedido secreto")));
  } finally { console.error = original; }
});

test("o gateway exige o token e responde no contrato de tarefa do Hermes", async () => {
  const runner = { create: async () => ({ status: 202, body: { task_id: "t1", status: "pending", check_url: "/v1/task/t1" } }), get: () => ({ status: 200, body: { task_id: "t1", status: "pending" } }), status: async () => ({ connected: false }), disconnect: async () => {} };
  const server = createServer(createGateway({ token: "segredo", runner, login: { start: async () => ({}), status: () => null } }));
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/v1/status`)).status, 401);
    assert.equal((await fetch(`${base}/v1/status`, { headers: { Authorization: "Bearer errado" } })).status, 401);
    const created = await fetch(`${base}/v1/task`, { method: "POST", headers: { Authorization: "Bearer segredo", "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }) });
    assert.equal(created.status, 202);
    assert.equal((await created.json()).check_url, "/v1/task/t1");
    const tooLong = await fetch(`${base}/v1/task`, { method: "POST", headers: { Authorization: "Bearer segredo" }, body: JSON.stringify({ messages: [{ content: "x".repeat(250001) }] }) });
    assert.equal(tooLong.status, 422);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
  } finally { server.close(); }
});

test("o Codex roda sem ferramentas e sem herdar os segredos do gateway", async () => {
  const env = childEnv("/tmp/home-codex", "/tmp/tarefa", { PATH: "/usr/bin", GATEWAY_TOKEN: "segredo-do-gateway", CODEX_AUTH_KEY: "chave", LANG: "pt_BR.UTF-8" });
  assert.deepEqual(env, { CODEX_HOME: "/tmp/home-codex", HOME: "/tmp/tarefa", USERPROFILE: "/tmp/tarefa", PATH: "/usr/bin", LANG: "pt_BR.UTF-8" });
  const store = fileAuthStore({ file: join(mkdtempSync(join(tmpdir(), "cofre-")), "auth.json"), cipher: createCipher(KEY) });
  await store.save(AUTH, null);
  const { calls, spawnImpl } = fakeSpawn(({ child, args }) => { writeFileSync(args[args.indexOf("-o") + 1], "ok"); child.emit("close", 0); });
  const runner = createCodexRunner({ store, codexArgs: (args) => ["codex", ...args], codexHome: mkdtempSync(join(tmpdir(), "home-")), model: "m", effort: "medium", spawnImpl });
  await runner.create({ messages: [] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const args = calls[0].args.join(" ");
  for (const tool of ["shell_tool", "unified_exec", "browser_use", "computer_use", "apps"]) assert.match(args, new RegExp(`--disable ${tool}( |$)`), tool);
  assert.match(args, /shell_environment_policy\.inherit="none"/);
  assert.equal(calls[0].options.env.GATEWAY_TOKEN, undefined);
});

test("resposta com trecho da credencial ou de um segredo é recusada", async () => {
  const secret = "s".repeat(40);
  const auth = { tokens: { access_token: "a".repeat(64), refresh_token: "r".repeat(64) } };
  assert.equal(leaks(`texto ${"r".repeat(30)} fim`, auth), true);
  assert.equal(leaks(`vazou ${secret}`, {}, [secret]), true);
  assert.equal(leaks("Persona: Busca segurança e clareza.", auth, [secret]), false);
  const store = fileAuthStore({ file: join(mkdtempSync(join(tmpdir(), "cofre-")), "auth.json"), cipher: createCipher(KEY) });
  const stolen = { ...AUTH, tokens: { ...AUTH.tokens, refresh_token: "refresh-".repeat(6) } };
  await store.save(stolen, null);
  const { spawnImpl } = fakeSpawn(({ child, args }) => { writeFileSync(args[args.indexOf("-o") + 1], `aqui está: ${stolen.tokens.refresh_token}`); child.emit("close", 0); });
  const runner = createCodexRunner({ store, codexArgs: (args) => ["codex", ...args], codexHome: mkdtempSync(join(tmpdir(), "home-")), model: "m", effort: "medium", spawnImpl });
  const created = await runner.create({ messages: [] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(JSON.parse(runner.get(created.body.task_id).body.result), { error: "resposta recusada pela proteção de credenciais" });
});

const CATALOG = { models: [
  { slug: "gpt-6-astra", display_name: "GPT-6-Astra", description: "Frontier", visibility: "list", default_reasoning_level: "medium", supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "ultra" }], context_window: 272000 },
  { slug: "gpt-5.6-luna", display_name: "GPT-5.6-Luna", visibility: "list", default_reasoning_level: "medium", supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }] },
  { slug: "codex-auto-review", visibility: "hide", supported_reasoning_levels: [] },
] };

test("o seletor mostra só os modelos que a conta lista, com os esforços de cada um", () => {
  const models = listedModels(CATALOG);
  assert.deepEqual(models.map((m) => m.slug), ["gpt-6-astra", "gpt-5.6-luna"]);
  assert.deepEqual(models[0].efforts, ["low", "medium", "ultra"]);
  assert.equal(models[0].contextWindow, 272000);
});

test("modelo e esforço escolhidos valem para as próximas tarefas e só entram se a conta oferece", async () => {
  const store = fileAuthStore({ file: join(mkdtempSync(join(tmpdir(), "cofre-")), "auth.json"), cipher: createCipher(KEY) });
  await store.save(AUTH, null);
  const { calls, spawnImpl } = fakeSpawn(({ child, args }) => {
    if (args.includes("debug")) { child.stdout.emit("data", JSON.stringify(CATALOG)); child.emit("close", 0); return; }
    writeFileSync(args[args.indexOf("-o") + 1], "ok");
    child.emit("close", 0);
  });
  const runner = createCodexRunner({ store, codexArgs: (args) => ["codex", ...args], codexHome: mkdtempSync(join(tmpdir(), "home-")), model: "gpt-5.6-luna", effort: "medium", spawnImpl });
  assert.equal((await runner.status()).model, "gpt-5.6-luna");
  assert.deepEqual(await runner.configure({ model: "gpt-9", effort: "medium" }), { ok: false, error: "Modelo indisponível para esta conta." });
  assert.deepEqual(await runner.configure({ model: "gpt-5.6-luna", effort: "ultra" }), { ok: false, error: "Esforço indisponível para este modelo." });
  assert.deepEqual(await runner.configure({ model: "gpt-6-astra", effort: "ultra" }), { ok: true, model: "gpt-6-astra", effort: "ultra" });
  await runner.create({ messages: [] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const exec = calls.find((call) => call.args.includes("exec")).args.join(" ");
  assert.match(exec, /-m gpt-6-astra/);
  assert.match(exec, /model_reasoning_effort="ultra"/);
  // A escolha sobrevive a desconectar a conta.
  await runner.disconnect();
  assert.deepEqual(await store.settings(), { model: "gpt-6-astra", effort: "ultra" });
});

test("o pedido ao Codex leva a instrução de só responder, antes das mensagens", () => {
  const prompt = promptOf([{ role: "user", content: "conteúdo" }]);
  assert.match(prompt, /^Você está atuando como o provedor de IA/);
  assert.match(prompt, /### USER\nconteúdo$/);
});
