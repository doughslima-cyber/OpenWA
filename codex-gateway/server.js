import { createServer } from "node:http";
import { createRequire } from "node:module";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCipher, fileAuthStore } from "./auth-store.js";
import { createCodexRunner } from "./codex-runner.js";
import { accountFromAuth, createDeviceLogin } from "./device-login.js";

// Gateway de IA do OpenMsg: roda o Codex logado numa conta ChatGPT, no
// contrato de tarefa do Hermes, e conecta a conta por código. Só o OpenMsg
// (openwa-api) chama este serviço, pela rede interna do Compose, com GATEWAY_TOKEN.
//   POST /v1/task · GET /v1/task/<id>          gerações (contrato do Hermes)
//   POST /v1/connect · GET /v1/connect/<id>    login por código
//   GET /v1/status · DELETE /v1/connect        situação e desconexão
//   GET /v1/models · PUT /v1/settings          modelo e esforço da conta
const MAX_BODY = 1.5 * 1024 * 1024;

export function createGateway({ token, runner, login }) {
  const expected = Buffer.from(String(token || ""));
  const authorized = (header) => {
    const given = Buffer.from(String(header || "").replace(/^Bearer\s+/i, ""));
    return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
  };
  const send = (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => { size += chunk.length; if (size > MAX_BODY) { reject(Object.assign(new Error("too large"), { status: 413 })); req.destroy(); } else chunks.push(chunk); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(Object.assign(new Error("json"), { status: 400 })); } });
  });

  return async function handle(req, res) {
    const url = new URL(req.url, "http://gateway");
    if (url.pathname === "/healthz") return send(res, 200, { ok: true });
    if (!authorized(req.headers.authorization)) return send(res, 401, { error: { type: "unauthorized" } });
    try {
      if (req.method === "POST" && url.pathname === "/v1/task") {
        const body = await readBody(req);
        const over = (body.messages || []).findIndex((m) => String(m?.content || "").length > 250000);
        if (over >= 0) return send(res, 422, { error: { type: "validation_error", param: `messages.${over}.content` } });
        const created = await runner.create(body);
        return send(res, created.status, created.body);
      }
      const taskId = url.pathname.match(/^\/v1\/task\/([^/]+)$/)?.[1];
      if (req.method === "GET" && taskId) { const found = runner.get(taskId); return send(res, found.status, found.body); }
      if (req.method === "POST" && url.pathname === "/v1/connect") return send(res, 200, await login.start());
      const loginId = url.pathname.match(/^\/v1\/connect\/([^/]+)$/)?.[1];
      if (req.method === "GET" && loginId) { const session = login.status(loginId); return session ? send(res, 200, session) : send(res, 404, { error: { type: "login_not_found" } }); }
      if (req.method === "DELETE" && url.pathname === "/v1/connect") { await runner.disconnect(); return send(res, 200, { connected: false }); }
      if (req.method === "GET" && url.pathname === "/v1/status") return send(res, 200, await runner.status());
      if (req.method === "GET" && url.pathname === "/v1/models") return send(res, 200, { models: await runner.models() });
      if (req.method === "PUT" && url.pathname === "/v1/settings") {
        const body = await readBody(req);
        const saved = await runner.configure({ model: String(body.model || ""), effort: String(body.effort || "") });
        return send(res, saved.ok ? 200 : 422, saved.ok ? saved : { error: { type: "invalid_settings", message: saved.error } });
      }
      return send(res, 404, { error: { type: "not_found" } });
    } catch (error) {
      if (error.status) return send(res, error.status, { error: { type: "invalid_request" } });
      console.error("codex-gateway: erro", error?.message);
      return send(res, 500, { error: { type: "server_error" } });
    }
  };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (isMain) {
  const require = createRequire(import.meta.url);
  const codexJs = process.env.CODEX_JS || require.resolve("@openai/codex/bin/codex.js");
  const codexArgs = (args) => [process.execPath, codexJs, ...args];
  const cipher = createCipher(process.env.CODEX_AUTH_KEY);
  // A credencial cifrada fica no volume do contêiner (`/data`), e sobrevive a
  // recriar o contêiner.
  const store = fileAuthStore({ file: process.env.CODEX_AUTH_FILE || "/data/codex-auth.json", cipher });
  const runner = createCodexRunner({ store, codexArgs, codexHome: process.env.CODEX_HOME || join(tmpdir(), "codex-home"), model: process.env.CODEX_MODEL || "gpt-5.6-luna", effort: process.env.CODEX_EFFORT || "medium", secrets: [process.env.GATEWAY_TOKEN, process.env.CODEX_AUTH_KEY], capture: process.env.CODEX_GATEWAY_CAPTURE || "" });
  const login = createDeviceLogin({ codexArgs, onConnected: async (auth) => { await store.save(auth, accountFromAuth(auth)); await runner.materialize(); } });
  const port = Number(process.env.PORT || 8080);
  createServer(createGateway({ token: process.env.GATEWAY_TOKEN, runner, login })).listen(port, () => console.log(`codex-gateway na porta ${port}`));
}
