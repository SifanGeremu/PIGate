import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderResults, renderSmoke } from "../plugin/src/results.ts";

// Smoke mode: `gen-results.ts --smoke <task-id>` checks one smoke run. It never writes RESULTS.md.
if (process.argv[2] === "--smoke") {
  const id = process.argv[3];
  if (!id) {
    console.error("usage: gen-results.ts --smoke <task-id>");
    process.exit(1);
  }
  try {
    const { markdown, agrees } = renderSmoke(process.cwd(), id);
    const out = join(process.cwd(), "smoke-runs", id, "SMOKE_CHECK.md");
    writeFileSync(out, markdown);
    console.log(markdown);
    console.log(`wrote ${out}`);
    process.exit(agrees ? 0 : 2);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}

const dir = resolve(process.argv[2] ?? process.cwd());
const out = resolve(process.argv[3] ?? resolve(dir, "RESULTS.md"));

try {
  const markdown = renderResults(dir);
  writeFileSync(out, markdown);
  console.log(`wrote ${out}`);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
