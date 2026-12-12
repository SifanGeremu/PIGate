// Writes runs/<config>/<id>/not-run.json from Harbor's own output. It copies the provider's quota
// fields out of the 429 body; it does not type a reason by hand.
// usage: mark-not-run.ts <A|B|Best> <id> <evidence pi.txt> [attempted|not-attempted]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [config, id, evidence, how = "attempted"] = process.argv.slice(2);
if (!config || !id || !evidence) {
  console.error("usage: mark-not-run.ts <A|B|Best> <id> <evidence pi.txt> [attempted|not-attempted]");
  process.exit(1);
}
const text = readFileSync(evidence, "utf8");
const quotaId = text.match(/quotaId[\\":\s]+([A-Za-z0-9-]+)/)?.[1];
const limit = text.match(/limit: (\d+), model: ([a-z0-9.-]+)/);
const retry = text.match(/Please retry in ([0-9hms.]+)/)?.[1];
if (!text.includes("429") || !quotaId || !limit) {
  console.error("refusing: the evidence file has no 429 with a quota id");
  process.exit(1);
}
const dir = join("runs", config, id);
mkdirSync(dir, { recursive: true });
const marker = {
  task_id: id,
  config,
  status: how === "attempted" ? "not run: rate limit" : "not run: rate limit (not attempted, quota already exhausted)",
  provider: "google",
  quota_id: quotaId,
  quota_limit: Number(limit[1]),
  model: limit[2],
  retry_after: retry?.replace(/\.$/, "") ?? null,
  evidence_file: evidence,
};
writeFileSync(join(dir, "not-run.json"), `${JSON.stringify(marker, null, 2)}\n`);
console.log(`wrote ${join(dir, "not-run.json")}`);
