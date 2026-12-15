import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Credencial do Codex (`auth.json`), cifrada com AES-256-GCM (CODEX_AUTH_KEY).
// Fica no volume do contêiner e é materializada no CODEX_HOME a cada tarefa. O
// Codex renova os tokens sozinho; o gateway grava de volta a versão renovada
// (`codex-runner.js`).
export function createCipher(keyBase64) {
  const key = Buffer.from(String(keyBase64 || ""), "base64");
  if (key.length !== 32) throw new Error("CODEX_AUTH_KEY precisa ter 32 bytes em base64.");
  return {
    seal(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
      return [iv, cipher.getAuthTag(), data].map((part) => part.toString("base64")).join(".");
    },
    open(sealed) {
      const [iv, tag, data] = String(sealed).split(".").map((part) => Buffer.from(part, "base64"));
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"));
    },
  };
}

// A credencial e a escolha de modelo e esforço (`settings`) ficam num arquivo
// só; desconectar a conta apaga a credencial e mantém a escolha.
export function fileAuthStore({ file, cipher }) {
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
  const write = (data) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(data)); };
  return {
    async load() {
      const data = read();
      if (!data.sealed) return null;
      return { auth: cipher.open(data.sealed), account: data.account || null, updatedAt: data.updatedAt || "" };
    },
    async save(auth, account) { write({ ...read(), sealed: cipher.seal(auth), account: account || null, updatedAt: new Date().toISOString() }); },
    async clear() { const { settings } = read(); if (settings) write({ settings }); else rmSync(file, { force: true }); },
    async settings() { return read().settings || null; },
    async saveSettings(settings) { write({ ...read(), settings }); },
  };
}
