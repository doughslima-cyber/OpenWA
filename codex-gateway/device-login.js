import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Conexão da conta ChatGPT pelo login por código do Codex
// (`codex login --device-auth`): o Codex imprime o link e o código de uso
// único, a pessoa aprova em auth.openai.com com a conta dela, e o processo
// termina gravando `auth.json`. A senha nunca passa pela plataforma.
const ANSI = /\u001b\[[0-9;]*m/g;
const URL_PATTERN = /https:\/\/auth\.openai\.com\/\S+/;
// Formato visto no Codex 0.154: quatro e cinco caracteres, com hífen.
const CODE_PATTERN = /\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/;
const LOGIN_TIMEOUT_MS = 15 * 60_000;

export function parseDeviceOutput(text) {
  const clean = String(text || "").replace(ANSI, "");
  const verificationUrl = clean.match(URL_PATTERN)?.[0] || "";
  const userCode = clean.match(CODE_PATTERN)?.[0] || "";
  return verificationUrl && userCode ? { verificationUrl, userCode } : null;
}

// Dados que a tela mostra da conta conectada, lidos do `id_token`, sem
// validar a assinatura: só identificam a conta que a própria pessoa aprovou.
export function accountFromAuth(auth) {
  const token = auth?.tokens?.id_token;
  if (typeof token !== "string" || token.split(".").length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const openai = claims["https://api.openai.com/auth"] || {};
    return { email: claims.email || "", plan: openai.chatgpt_plan_type || "", activeUntil: openai.chatgpt_subscription_active_until || "" };
  } catch {
    return null;
  }
}

// Uma tentativa de login por vez: começar outra cancela a anterior.
export function createDeviceLogin({ codexArgs, onConnected, now = Date.now, spawnImpl = spawn }) {
  let session = null;
  let sequence = 0;

  // Encerra a tentativa recebida, e não a atual: o "close" de um processo
  // cancelado chega depois que a próxima tentativa já começou, e não pode
  // marcar essa como falha nem apagar a pasta dela.
  function finish(attempt, status, extra = {}) {
    if (!attempt || attempt.status !== "pending") return;
    Object.assign(attempt, { status, ...extra });
    clearTimeout(attempt.timer);
    rmSync(attempt.home, { recursive: true, force: true });
  }

  function start() {
    if (session?.status === "pending") { finish(session, "cancelled"); session.child.kill(); }
    const home = mkdtempSync(join(tmpdir(), "codex-login-"));
    const [command, ...args] = codexArgs(["login", "--device-auth"]);
    const child = spawnImpl(command, args, { env: { ...process.env, CODEX_HOME: home }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const id = `login-${now()}-${++sequence}`;
    session = { id, status: "pending", home, child, output: "", startedAt: now(), expiresAt: now() + LOGIN_TIMEOUT_MS };
    const current = session;
    return new Promise((resolve, reject) => {
      const read = (chunk) => {
        current.output = (current.output + chunk).slice(-8000);
        const parsed = parseDeviceOutput(current.output);
        if (parsed && !current.verificationUrl) { Object.assign(current, parsed); resolve(view(current)); }
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.on("close", async (code) => {
        const authFile = join(home, "auth.json");
        if (current.status !== "pending") {
          // Tentativa já encerrada (cancelada ou expirada): nada a guardar.
        } else if (code === 0 && existsSync(authFile)) {
          try {
            const auth = JSON.parse(readFileSync(authFile, "utf8"));
            await onConnected(auth);
            finish(current, "connected", { account: accountFromAuth(auth) });
          } catch (error) {
            finish(current, "failed", { error: "Não foi possível guardar a conexão." });
            console.error("codex-gateway: falha ao guardar a conexão", error?.message);
          }
        } else {
          finish(current, now() >= current.expiresAt ? "expired" : "failed", { error: "O login não foi concluído." });
        }
        if (!current.verificationUrl) {
          // Sem o código, a saída do Codex é a única pista do motivo; ela não
          // traz credencial, porque o login nem começou.
          console.error("codex-gateway: login sem código", JSON.stringify({ code, output: current.output.replace(ANSI, "").trim().slice(-600) }));
          reject(new Error("O Codex não mostrou o código de login."));
        }
      });
      current.timer = setTimeout(() => { finish(current, "expired"); child.kill(); }, LOGIN_TIMEOUT_MS);
    });
  }

  function view(s) {
    return { id: s.id, status: s.status, verificationUrl: s.verificationUrl || "", userCode: s.userCode || "", expiresAt: new Date(s.expiresAt).toISOString(), ...(s.account ? { account: s.account } : {}), ...(s.error ? { error: s.error } : {}) };
  }

  return {
    start,
    status: (id) => (session && session.id === id ? view(session) : null),
  };
}
