import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderResults } from "../plugin/src/results.ts";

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
