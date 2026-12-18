// Small, sanitized local audit trail of LobsterAI requests.
// Only method, path, status, duration and a short error message are kept:
// never query strings, tokens, prompts or response bodies.

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AUDIT_FILE_ENV = "LOBSTERAI_AUDIT_FILE";
const MAX_AUDIT_BYTES = 512 * 1024;

export function auditFile() {
  const custom = process.env[AUDIT_FILE_ENV];
  if (typeof custom === "string" && custom.trim()) return custom.trim();
  return join(homedir(), ".cache", "magpie", "lobsterai-audit.log");
}

function installedCopy() {
  try {
    return /[\\/]plugins[\\/]node_modules[\\/]/i.test(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function pathOnly(url) {
  try {
    return new URL(String(url)).pathname.slice(0, 160);
  } catch {
    return String(url ?? "").split("?")[0].slice(0, 160);
  }
}

export function auditRequest({ url, method = "GET", status = 0, ms = 0, error = "" } = {}) {
  if (!process.env[AUDIT_FILE_ENV] && !installedCopy()) return;
  try {
    const file = auditFile();
    mkdirSync(dirname(file), { recursive: true });
    try {
      if (statSync(file).size > MAX_AUDIT_BYTES) renameSync(file, `${file}.1`);
    } catch {
      // No existing file yet.
    }
    const entry = {
      t: new Date().toISOString(),
      method: String(method || "GET").toUpperCase(),
      path: pathOnly(url),
      status: Number(status) || 0,
      ms: Math.max(0, Math.round(Number(ms) || 0)),
      ...(error ? { error: String(error).slice(0, 160) } : {}),
    };
    appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Audit failures must never affect requests.
  }
}

export const _auditInternals = {
  AUDIT_FILE_ENV,
  MAX_AUDIT_BYTES,
};
