// Probe one Nemotron route with two requests, from a real Pi session file of a smoke run:
//   1. a tiny request,
//   2. the history of that session replayed up to the call that was nearest 33,000 prompt tokens, with tools.
// Prints only status, limit-related headers, usage and whether a tool call came back. Never prints a key.
// usage: node --experimental-strip-types scripts/probe-route.ts nvidia <session.jsonl>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const ROUTES = {
  nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", key: "NVIDIA_API_KEY", model: "nvidia/nemotron-3-ultra-550b-a55b" },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", key: "OPENROUTER_API_KEY", model: "nvidia/nemotron-3-ultra-550b-a55b:free" },
} as const;

const [routeName, sessionPath] = process.argv.slice(2);
const route = ROUTES[routeName as keyof typeof ROUTES];
if (!route || !sessionPath) throw new Error("usage: probe-route.ts nvidia|openrouter <session.jsonl>");
const key = process.env[route.key];
if (!key) throw new Error(`${route.key} is not in the environment`);

const str = { type: "string" };
// ponytail: my own minimal schemas for Pi's four tools. The real ones are longer, so the prompt is a little smaller than Pi's.
const tools = [
  { name: "read", description: "Read file contents", parameters: { type: "object", properties: { path: str, offset: { type: "number" }, limit: { type: "number" } }, required: ["path"] } },
  { name: "bash", description: "Execute bash commands (ls, grep, find, etc.)", parameters: { type: "object", properties: { command: str, timeout: { type: "number" } }, required: ["command"] } },
  { name: "edit", description: "Make precise file edits with exact text replacement", parameters: { type: "object", properties: { path: str, edits: { type: "array", items: { type: "object", properties: { oldText: str, newText: str }, required: ["oldText", "newText"] } } }, required: ["path", "edits"] } },
  { name: "write", description: "Create or overwrite files", parameters: { type: "object", properties: { path: str, content: str }, required: ["path", "content"] } },
].map((fn) => ({ type: "function", function: fn }));

type Part = { type: string; text?: string; id?: string; name?: string; arguments?: unknown };
const text = (content: unknown) => (typeof content === "string" ? content : ((content as Part[]) ?? []).map((p) => p.text ?? "").join(""));

const entries = readFileSync(sessionPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const messages = entries.filter((e) => e.type === "message").map((e) => e.message);

// pick the assistant message whose prompt (input + cacheRead) is nearest 33,000
let target = -1;
let best = Infinity;
messages.forEach((m, i) => {
  if (m.role !== "assistant" || !m.usage) return;
  const prompt = m.usage.input + (m.usage.cacheRead ?? 0);
  if (prompt > 0 && Math.abs(prompt - 33_000) < best) {
    best = Math.abs(prompt - 33_000);
    target = i;
  }
});
const reported = messages[target].usage.input + (messages[target].usage.cacheRead ?? 0);

const chat: unknown[] = [];
for (const m of messages.slice(0, target)) {
  if (m.role === "system") chat.push({ role: "system", content: Object.values(m.sections as Record<string, string>).join("\n\n") });
  else if (m.role === "user") chat.push({ role: "user", content: text(m.content) });
  else if (m.role === "assistant") {
    const calls = (m.content as Part[]).filter((p) => p.type === "toolCall").map((p) => ({ id: p.id, type: "function", function: { name: p.name, arguments: JSON.stringify(p.arguments ?? {}) } }));
    chat.push({ role: "assistant", content: text((m.content as Part[]).filter((p) => p.type === "text")) || null, ...(calls.length ? { tool_calls: calls } : {}) });
  } else if (m.role === "toolResult") chat.push({ role: "tool", tool_call_id: m.toolCallId, content: text(m.content) });
}

async function call(label: string, body: unknown) {
  const started = Date.now();
  const res = await fetch(route.url, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const raw = await res.text();
  let data: { usage?: unknown; choices?: { finish_reason?: string; message?: { tool_calls?: unknown[]; content?: string } }[]; error?: unknown } = {};
  try {
    data = JSON.parse(raw);
  } catch {
    // not JSON: keep a short excerpt below
  }
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (/limit|remaining|retry|credit|reset|request-id/i.test(k)) headers[k] = v;
  });
  const choice = data.choices?.[0];
  return {
    label,
    status: res.status,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    headers,
    usage: data.usage ?? null,
    finish_reason: choice?.finish_reason ?? null,
    tool_calls: choice?.message?.tool_calls?.length ?? 0,
    error: res.ok ? null : (data.error ?? raw.slice(0, 400)),
  };
}

const out = {
  route: routeName,
  model: route.model,
  at: new Date().toISOString(),
  replay: { session: sessionPath.split("/").slice(-1)[0], messages: chat.length, prompt_tokens_openrouter_reported: reported },
  results: [
    await call("small", { model: route.model, messages: [{ role: "user", content: "Say OK." }], max_tokens: 64 }),
    await call("replay-33k-with-tools", { model: route.model, messages: chat, tools, max_tokens: 1024 }),
    // the same request again: shows whether the provider reports cached tokens on a repeat
    await call("replay-again", { model: route.model, messages: chat, tools, max_tokens: 1024 }),
  ],
};
mkdirSync("route-probes", { recursive: true });
writeFileSync(`route-probes/${routeName}-${out.at.slice(0, 10)}.json`, `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 2));
