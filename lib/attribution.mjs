import { createHash, randomUUID } from "node:crypto";
import os from "node:os";

import { CLIENT_VERSION, KEYFROM } from "./constants.mjs";
import { firstString } from "./util.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cachedInstallationId = "";

function safeCall(read) {
  try {
    const value = read();
    return value === undefined || value === null ? "" : String(value);
  } catch {
    return "";
  }
}

function machineSeed() {
  return [
    safeCall(() => os.hostname()),
    safeCall(() => os.homedir()),
    safeCall(() => os.platform()),
    safeCall(() => os.arch()),
  ].join("|");
}

/**
 * The desktop client sends one stable installation UUID (crypto.randomUUID,
 * stored as installation_uuid) with every attribution payload. Magpie has no
 * equivalent store, so derive a stable UUID-shaped value from this machine.
 * It is shared across accounts on the same install, like the desktop client.
 */
export function installationIdFromSeed(seed) {
  const digest = createHash("sha256").update(String(seed ?? "")).digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export function defaultInstallationId() {
  if (UUID_RE.test(cachedInstallationId)) return cachedInstallationId;
  try {
    cachedInstallationId = installationIdFromSeed(machineSeed());
  } catch {
    cachedInstallationId = randomUUID();
  }
  return cachedInstallationId;
}

export function installationIdFor(auth) {
  const existing = firstString(auth?.installationId);
  if (UUID_RE.test(existing)) return existing;
  return defaultInstallationId();
}

/**
 * Mirrors LobsterAI's buildKeyfromPayload():
 *   { firstKeyfrom, latestKeyfrom, uuid?, userId?, version }
 * Note the desktop client does not send a bare "keyfrom" field on server API
 * bodies or queries; the portal-only ?keyfrom=... parameter is unrelated.
 */
export function buildAttribution({ auth, userId, includeUserId = true } = {}) {
  const uuid = installationIdFor(auth);
  const uid = includeUserId ? firstString(userId, auth?.uid) : "";
  return {
    firstKeyfrom: KEYFROM,
    latestKeyfrom: KEYFROM,
    ...(uuid ? { uuid } : {}),
    ...(uid ? { userId: uid } : {}),
    version: CLIENT_VERSION,
  };
}

/** Mirrors appendKeyfromQuery(): sets the attribution fields on the URL. */
export function appendAttributionQuery(url, attribution) {
  const parsed = new URL(url);
  for (const [key, value] of Object.entries(attribution ?? {})) {
    if (value) parsed.searchParams.set(key, String(value));
  }
  return parsed.toString();
}

/** Mirrors withKeyfromBody(): spreads the attribution fields into the body. */
export function withAttributionBody(body, attribution) {
  return { ...body, ...(attribution ?? {}) };
}

export const _attributionInternals = {
  UUID_RE,
  machineSeed,
};
