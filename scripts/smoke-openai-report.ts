// Reads evidence/smoke-openai/smoke.jsonl, prints what each call did, writes spend.json (tokens at list price).
import { readFileSync, writeFileSync } from "node:fs";
import { HIGHER, actualUsd } from "../plugin/src/prices.ts";

const lines = readFileSync("evidence/smoke-openai/smoke.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
let usd = 0;
for (const r of lines) {
  if (r.event !== "assistant") { console.log(JSON.stringify(r)); continue; }
  const u = r.usage ?? {};
  const t = { input: u.input ?? 0, output: u.output ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0 };
  if (r.provider === "openai") usd += actualUsd(t, HIGHER);
  console.log(`call ${r.n}: ${r.provider}/${r.model} stop=${r.stopReason} toolCalls=${r.toolCalls} input=${t.input} cacheRead=${t.cacheRead} cacheWrite=${t.cacheWrite} output=${t.output}${r.errorMessage ? ` ERROR=${String(r.errorMessage).slice(0, 300)}` : ""}`);
}
writeFileSync("evidence/smoke-openai/spend.json", `${JSON.stringify({ actual_usd: usd, note: "provider-reported tokens at gpt-6.2-sol list price" })}\n`);
console.log(`smoke spend (from reported tokens): ${usd.toFixed(5)} USD`);
