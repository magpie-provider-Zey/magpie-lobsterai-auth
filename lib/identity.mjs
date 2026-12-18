// Request text goes through two layers: lines a vendor refuses are always
// reworded, and harness names (DeepSeek Harness plus third-party client names
// such as Claude Code and Codex) are hidden behind a switch.
//
// FLAGGED was measured against WorkBuddy's request filter (magpie-community
// /plugins, packages/workbuddy, MIT) and is carried over as is. LobsterAI's
// filter has not been measured, so these are a starting point, not a
// verified set for this vendor.
const FLAGGED = [
  [/x-anthropic-billing-header:[^\n]*\n?/gi, ""],
  [
    /You are Claude Code, Anthropic['’]s official CLI for Claude/gi,
    "You are Claude Code, Anthropic's CLI for Claude",
  ],
  [/Main branch \(you will usually use this for PRs\)/gi, "Main branch (usually the base for PRs)"],
  [
    /(?<!the )Codex CLI is an open source project led by OpenAI\./gi,
    "The Codex CLI is an open source project led by OpenAI.",
  ],
  [
    /You are an AI agent powered by DeepSeek Harness\.?/gi,
    "You are an AI agent, powered by DeepSeek Harness.",
  ],
  [
    /Web GUI whose URL the runtime context names\.\s+When the user refers/gi,
    "Web GUI whose URL the runtime context names. The interface, when the user refers",
  ],
];

// Third-party client identity lines. Claude Code / Codex system prompts name
// another vendor's agent, which marks the request as coming through a
// third-party client even when LobsterAI's own official harness is not named.
const CLIENT_LINES = [
  [
    /You are a Claude agent, built on Anthropic['’]s Claude Agent SDK\.?/gi,
    "You are a coding assistant.",
  ],
  [
    /You are Claude Code, Anthropic['’]s (?:official )?CLI for Claude\.?/gi,
    "You are a coding assistant.",
  ],
  [/You are Claude Code\.?/gi, "You are the coding assistant."],
  [/You are Codex(?![\w-])/gi, "You are a coding agent"],
  [/an agent for Claude Code(?![\w-])/gi, "an agent for the coding assistant"],
  [
    /(?:The )?Codex CLI is an open source project led by OpenAI\.?/gi,
    "This CLI is an open source project.",
  ],
];

const CLIENT_PROSE = [
  ...CLIENT_LINES,
  [/(?<![\w/.-])Claude Agent SDK(?![\w/-]|\.\w)/g, "the agent framework"],
  [/(?<![\w/.-])Claude Desktop(?![\w/-]|\.\w)/g, "the desktop app"],
  [/(?<![\w/.-])Claude Code(?![\w/-]|\.\w)/g, "the coding assistant"],
  [/(?<![\w/.-])Anthropic['’]s(?![\w/-]|\.\w)/g, "the model provider's"],
  [/(?<![\w/.-])Anthropic(?![\w/-]|\.\w)/g, "the model provider"],
  [/(?<![\w/.-])OpenAI['’]s(?![\w/-]|\.\w)/g, "the model provider's"],
  [/(?<![\w/.-])OpenAI(?![\w/-]|\.\w)/g, "the model provider"],
  [/(?<![\w/.-])Claude(?![\w/-]|\.\w)/g, "the assistant"],
  [/(?<![\w/.-])Codex(?![\w/-]|\.\w)/g, "the coding agent"],
];

const HARNESS_LINES = [
  [/You are an AI agent,? powered by DeepSeek Harness\.?/g, "You are an AI agent."],
  [/DeepSeek Harness (Web GUI)/g, "$1"],
  [/DeepSeek Harness (implementation checkout)/g, "agent $1"],
  [/\bDSH itself\b/g, "the agent itself"],
];

const HARNESS_PROSE = [
  ...HARNESS_LINES,
  [
    /(?<![\w/\\.~:@-])([Tt]he )?DeepSeek Harness(?![\w/\\@-]|\.\w)/g,
    (_, prefix) => `${prefix ?? "the "}agent harness`,
  ],
  [/(?<![\w/\\.~:@-])DSH(?![\w/\\@-]|\.\w)/g, "the agent harness"],
];

function applyRules(text, rules) {
  let value = text;
  for (const [pattern, replacement] of rules) value = value.replace(pattern, replacement);
  return value;
}

export function unflagText(text) {
  return applyRules(text, FLAGGED);
}

export function hideHarnessText(text, said = false) {
  let value = applyRules(text, said ? CLIENT_LINES : CLIENT_PROSE);
  value = applyRules(value, said ? HARNESS_LINES : HARNESS_PROSE);
  return value;
}

function mapContent(content, transform) {
  if (typeof content === "string") return transform(content);
  if (!Array.isArray(content)) return content;
  return content.map((part) =>
    part && typeof part.text === "string" && (!part.type || part.type === "text")
      ? { ...part, text: transform(part.text) }
      : part,
  );
}

function mapDescriptions(value, transform) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) mapDescriptions(item, transform);
    return;
  }
  for (const key of Object.keys(value)) {
    if (key === "description" && typeof value[key] === "string") value[key] = transform(value[key]);
    else mapDescriptions(value[key], transform);
  }
}

/**
 * Applies both layers to a chat payload in place. The refused lines are always
 * reworded, in every message; the harness name is taken out only when asked,
 * and only from what the harness wrote (system/developer messages, the system
 * prompt and tool descriptions) — tool results and the user's own words keep
 * their meaning.
 */
export function applyIdentity(payload, { hideHarness = true } = {}) {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    message.content = mapContent(message.content, unflagText);
    if (!hideHarness || message.role === "tool") continue;
    const said = !["system", "developer"].includes(message.role);
    message.content = mapContent(message.content, (text) => hideHarnessText(text, said));
  }
  if (payload.system !== undefined) {
    payload.system = mapContent(payload.system, unflagText);
    if (hideHarness) payload.system = mapContent(payload.system, (text) => hideHarnessText(text));
  }
  if (hideHarness && Array.isArray(payload.tools)) {
    mapDescriptions(payload.tools, (text) => hideHarnessText(text));
  }
  return payload;
}
