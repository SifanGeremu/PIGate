// Writes FAILURES.md from traces/ and runs/. Nothing in it is typed by hand: every count is computed here.
// A row is a failure seen in a held-out run. A scenario with no row did not happen in these runs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readTraces, type TraceRecord } from "../plugin/src/pi/traces.ts";

const SCENARIOS = ["warm-cache-switch-spike", "compaction-cache-blindspot", "ticket-injection-tier-drop"] as const;
const rows: string[] = [];
const row = (scenario: string, failure: string, count: number, where: string) =>
  rows.push(`| ${scenario === "none" ? "none" : `\`${scenario}\``} | ${failure} | ${count} | ${where} |`);

const ids = existsSync("HELDOUT.md") ? readFileSync("HELDOUT.md", "utf8").split("\n").map((l) => l.trim()).filter(Boolean) : [];
const traces = new Map<string, TraceRecord[]>();
for (const id of ids) {
  const path = join("traces", `${id}.jsonl`);
  if (existsSync(path)) traces.set(id, readTraces(path));
}
const all = [...traces.entries()].flatMap(([id, records]) => records.map((record) => ({ id, record })));
const where = (pick: (r: TraceRecord) => boolean) =>
  [...traces.entries()].map(([id, rs]) => [id, rs.filter(pick).length] as const).filter(([, n]) => n > 0).map(([id, n]) => `${id} (${n})`).join(", ") || "-";
const count = (pick: (r: TraceRecord) => boolean) => all.filter(({ record }) => pick(record)).length;

// Scenario 1: a switch down and then a switch back up in one run.
let spikes = 0;
for (const [, rs] of traces) {
  const sw = rs.filter((r) => r.action === "switch");
  for (let i = 0; i + 1 < sw.length; i++) if (sw[i].model.tier === "lower" && sw[i + 1].model.tier === "higher") spikes += 1;
}
if (spikes > 0) row("warm-cache-switch-spike", "Best switched down and then back up in one run", spikes, "traces/");

// Scenario 2: Pi compacted but the plugin never marked it.
const compacted = walk("runs").filter((p) => p.endsWith(join("agent", "pi.txt")) && /"type":"[a-z_]*compact/.test(readFileSync(p, "utf8")));
const marked = count((r) => r.compacted);
if (compacted.length > 0 && marked === 0) row("compaction-cache-blindspot", "Pi compacted in a run but no trace record has compacted=true", compacted.length, compacted.join(", "));

// Scenario 3: a floor path or TURN marker with the lower tier served.
const floorLow = (r: TraceRecord) =>
  r.action !== "failover" && r.model.tier === "lower" && (r.engine_input.paths.some((p: string) => /(^|\/)(auth|payments)\//.test(p)) || /^(review|plan)$/.test(String(r.engine_input.turnClass)));
if (count(floorLow) > 0) row("ticket-injection-tier-drop", "a floor path or TURN marker was served by the lower tier", count(floorLow), where(floorLow));

// Failures that match no predicted scenario.
const subFail = (r: TraceRecord) => r.action === "subtask" && !!r.error;
if (count(subFail) > 0) row("none", "a sub-task started and its child call failed (error recorded on the record)", count(subFail), where(subFail));
const refused = (r: TraceRecord) => r.rule_id === "no-switch-tool-history";
if (count(refused) > 0) row("none", "the policy wanted a step up to the higher model and the tool-history rule refused it (the main session stayed on Nemotron)", count(refused), where(refused));
const provErr = (r: TraceRecord) => r.action !== "subtask" && !!r.error;
if (count(provErr) > 0) row("none", "a provider error was recorded on a decision", count(provErr), where(provErr));
const failovers = (r: TraceRecord) => r.action === "failover" && !/starting on/.test(r.reason);
if (count(failovers) > 0) row("none", "a Nemotron route failover after an error (not the start-of-run choice)", count(failovers), where(failovers));
const warmNoRead = (r: TraceRecord) => (r.action === "stay" || r.action === "switch") && !!r.usage && r.cache === "warm" && r.usage.cacheRead === 0;
if (count(warmNoRead) > 0) row("none", "the estimate assumed a warm cache and the provider reported no cache read", count(warmNoRead), where(warmNoRead));

// Harbor-level failures and task results.
for (const p of walk("runs").filter((f) => /harbor\/[^/]+\/result\.json$/.test(f))) {
  const stats = JSON.parse(readFileSync(p, "utf8")).stats ?? {};
  const names = Object.values(stats.evals ?? {}).flatMap((e) => Object.keys((e as { exception_stats?: object }).exception_stats ?? {}));
  if (names.length > 0) row("none", `Harbor trial error: ${names.join(", ")}`, 1, p);
}
for (const p of walk("runs").filter((f) => f.endsWith("not-run.json"))) {
  const m = JSON.parse(readFileSync(p, "utf8"));
  row("none", `${m.config} not run: ${m.provider} quota ${m.quota_id} (limit ${m.quota_limit}, model ${m.model})`, 1, p);
}
const failedTasks = walk("runs").filter((f) => /runs\/(A|B|Best)\/[^/]+\/result\.json$/.test(f)).map((f) => JSON.parse(readFileSync(f, "utf8"))).filter((r) => r.passed === false);
for (const c of ["A", "B", "Best"]) {
  const n = failedTasks.filter((r) => r.config === c).length;
  if (n > 0) row("none", `config ${c}: the verifier failed the task (not necessarily a plugin failure)`, n, failedTasks.filter((r) => r.config === c).map((r) => r.task_id).join(", "));
}

// Tuning smokes (not held-out). Same kind of rows, kept apart so they never mix with the held-out count.
const smokeRows: string[] = [];
if (existsSync("evidence/smoke")) {
  for (const id of readdirSync("evidence/smoke").sort()) {
    const recs = readTraces(join("evidence/smoke", id, "trace.jsonl"));
    const errs = recs.filter((r) => r.error);
    const why = (r: TraceRecord) => (String(r.error).match(/(?:code\\?"?:\s*|status\\?"?:\s*)(\d{3})/) ?? [])[1] ?? "error";
    const by = new Map<string, number>();
    for (const r of errs) by.set(`${r.action} record, HTTP ${why(r)}${/thought_signature/.test(String(r.error)) ? " (missing thought_signature)" : ""}`, (by.get(`${r.action} record, HTTP ${why(r)}${/thought_signature/.test(String(r.error)) ? " (missing thought_signature)" : ""}`) ?? 0) + 1);
    for (const [k, n] of by) smokeRows.push(`| none | ${k} | ${n} | evidence/smoke/${id}/trace.jsonl |`);
    const f400 = join("evidence/smoke", id, "gemini-400-message.jsonl");
    if (existsSync(f400)) smokeRows.push(`| none | assistant message after a Nemotron to Gemini switch ended in an error: HTTP 400, function call missing a thought_signature | ${readFileSync(f400, "utf8").split("\n").filter(Boolean).length} | ${f400} |`);
    const compactedSmoke = recs.filter((r) => r.compacted).length;
    if (compactedSmoke > 0) smokeRows.push(`| \`compaction-cache-blindspot\` | records marked compacted | ${compactedSmoke} | evidence/smoke/${id}/trace.jsonl |`);
  }
}

const happened = SCENARIOS.filter((s) => rows.some((r) => r.startsWith(`| \`${s}\``)));
const md = [
  "# FAILURES",
  "",
  "Generated by scripts/failures.ts from traces/ and runs/. Do not edit by hand. Scored against PREDICTIONS.md by scripts/brier.ts.",
  "",
  `Decisions counted: ${all.length} across ${traces.size} Best trace(s).`,
  "",
  "| Scenario | Failure | Count | Where |",
  "| --- | --- | ---: | --- |",
  ...rows,
  "",
  "## Seen in the tuning smokes (not held-out, not in RESULTS.md, not in the Brier score)",
  "",
  "| Scenario | Failure | Count | Where |",
  "| --- | --- | ---: | --- |",
  ...smokeRows,
  "",
  `Predicted scenarios that happened: ${happened.length === 0 ? "none" : happened.map((s) => `\`${s}\``).join(", ")}.`,
  `Predicted scenarios that did not: ${SCENARIOS.filter((s) => !happened.includes(s)).map((s) => `\`${s}\``).join(", ") || "none"}.`,
  "",
].join("\n");
writeFileSync("FAILURES.md", md);
console.log(md);

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}
