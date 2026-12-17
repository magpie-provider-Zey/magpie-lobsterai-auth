// Public model ids for Magpie. api.id / raw ids stay inside the plugin and are
// only sent upstream; responses echo the public id when equivalent.

export const PUBLIC_MODEL_IDS = Object.freeze({
  "deepseek-flash": Object.freeze({ id: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214" }),
  "doubao-seed-2-1-pro-260915": Object.freeze({ id: "doubao-seed-2-1-pro", name: "Doubao-Seed-2.1-Pro" }),
});

// Server-side aliases that are equivalent to a raw model id. Do not include a
// separate catalog model's id (e.g. deepseek-v4-flash) here.
const EXTRA_ALIASES = Object.freeze({
  "deepseek-flash": Object.freeze([
    "deepseek-flash-youdaoinner",
    "deepseek-flash-tx-youdaoinner",
    "deepseek-v4.1-flash",
    "deepseek-v4.1-flash-1214",
    "DeepSeek-V4.1-Flash",
  ]),
  "doubao-seed-2-1-pro-260915": Object.freeze([
    "doubao-seed-2-1-pro",
    "doubao-seed-2.1-pro",
    "doubao-seed-2.1-pro-260915",
    "Doubao-Seed-2.1-Pro",
  ]),
});

const rawToPublic = new Map();
const publicToRaw = new Map();
const rawToName = new Map();
const publicToName = new Map();
const aliasToRaw = new Map();
const rawAliases = new Map();

function normalizeKey(value) {
  return String(value ?? "").trim().toLowerCase();
}

function stripProvider(value) {
  return String(value ?? "").trim().replace(/^lobsterai\//i, "");
}

function addAlias(rawId, alias) {
  const key = normalizeKey(alias);
  if (!key) return;
  if (!aliasToRaw.has(key)) aliasToRaw.set(key, rawId);
  const list = rawAliases.get(rawId);
  if (list) {
    if (!list.includes(alias)) list.push(alias);
  } else {
    rawAliases.set(rawId, [alias]);
  }
}

function remember(rawId, publicId, name) {
  rawToPublic.set(rawId, publicId);
  publicToRaw.set(publicId, rawId);
  addAlias(rawId, rawId);
  addAlias(rawId, publicId);
  if (name) {
    rawToName.set(rawId, name);
    publicToName.set(publicId, name);
    addAlias(rawId, name);
  }
}

for (const [rawId, info] of Object.entries(PUBLIC_MODEL_IDS)) {
  remember(rawId, info.id, info.name);
  for (const alias of EXTRA_ALIASES[rawId] ?? []) addAlias(rawId, alias);
}

export function registerModel(rawId, publicId, name) {
  const raw = stripProvider(rawId);
  const pub = stripProvider(publicId) || raw;
  if (!raw) return;
  let finalPublic = pub;
  const existingRaw = publicToRaw.get(finalPublic);
  if (existingRaw && existingRaw !== raw) {
    finalPublic = `${finalPublic}-${raw.slice(-6)}`;
  }
  remember(raw, finalPublic, name);
}

export function publicModelIdOf(value) {
  const raw = stripProvider(value);
  if (!raw) return "";
  if (publicToRaw.has(raw)) return raw;
  if (rawToPublic.has(raw)) return rawToPublic.get(raw);
  const lower = normalizeKey(raw);
  const rawKey = aliasToRaw.get(lower);
  if (rawKey) return rawToPublic.get(rawKey) ?? rawKey;
  for (const [id, target] of rawToPublic) {
    if (normalizeKey(id) === lower) return target;
  }
  for (const [id, target] of publicToRaw) {
    if (normalizeKey(id) === lower) return id;
  }
  return raw;
}

export function apiModelIdOf(value) {
  const raw = stripProvider(value);
  if (!raw) return "";
  if (rawToPublic.has(raw)) return raw;
  if (publicToRaw.has(raw)) return publicToRaw.get(raw);
  const lower = normalizeKey(raw);
  const rawKey = aliasToRaw.get(lower);
  if (rawKey) return rawKey;
  for (const id of rawToPublic.keys()) {
    if (normalizeKey(id) === lower) return id;
  }
  for (const id of publicToRaw.keys()) {
    if (normalizeKey(id) === lower) return publicToRaw.get(id);
  }
  return raw;
}

export function modelNameOfPublic(publicId) {
  const id = stripProvider(publicId);
  if (!id) return "";
  return publicToName.get(id) ?? publicToName.get(publicModelIdOf(id)) ?? rawToName.get(apiModelIdOf(id)) ?? "";
}

export function modelNameOfRaw(rawId) {
  const raw = apiModelIdOf(rawId);
  return rawToName.get(raw) ?? modelNameOfPublic(publicModelIdOf(raw)) ?? "";
}

export function equivalentEchoModelSet(requestedModel) {
  const requested = stripProvider(requestedModel);
  const set = new Set();
  if (!requested) return set;
  const apiId = apiModelIdOf(requested);
  const publicId = publicModelIdOf(apiId);
  const add = (value) => {
    const key = normalizeKey(value);
    if (key) {
      set.add(key);
      set.add(normalizeKey(`lobsterai/${value}`));
    }
  };
  add(requested);
  add(apiId);
  add(publicId);
  for (const alias of rawAliases.get(apiId) ?? []) add(alias);
  add(rawToName.get(apiId));
  add(publicToName.get(publicId));
  return set;
}

export function resetModelIdRegistry() {
  rawToPublic.clear();
  publicToRaw.clear();
  rawToName.clear();
  publicToName.clear();
  aliasToRaw.clear();
  rawAliases.clear();
  for (const [rawId, info] of Object.entries(PUBLIC_MODEL_IDS)) {
    remember(rawId, info.id, info.name);
    for (const alias of EXTRA_ALIASES[rawId] ?? []) addAlias(rawId, alias);
  }
}
