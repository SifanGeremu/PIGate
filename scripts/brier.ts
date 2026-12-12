// Brier score of PREDICTIONS.md against FAILURES.md. Prints a table. Does not edit either file.
// A scenario counts as "happened" (1) when a FAILURES.md table row names it in its first column.
import { readFileSync } from "node:fs";

export function predictions(md: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of md.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    const name = cells[1]?.match(/`([a-z-]+)`/)?.[1];
    const p = Number(cells[3]);
    if (name && cells[3] !== "" && Number.isFinite(p)) out[name] = p;
  }
  return out;
}

export function happened(md: string, names: string[]): Record<string, number> {
  const rows = md.split("\n").filter((l) => l.startsWith("|") && !/^\|\s*(-|Scenario)/.test(l));
  return Object.fromEntries(names.map((n) => [n, rows.some((r) => r.split("|")[1]?.includes(`\`${n}\``)) ? 1 : 0]));
}

export function brier(p: Record<string, number>, o: Record<string, number>): number {
  const names = Object.keys(p);
  return names.reduce((sum, n) => sum + (p[n] - o[n]) ** 2, 0) / names.length;
}

if (process.argv[1]?.endsWith("brier.ts")) {
  const p = predictions(readFileSync("PREDICTIONS.md", "utf8"));
  const o = happened(readFileSync("FAILURES.md", "utf8"), Object.keys(p));
  console.log("| Scenario | p | happened | (p - o)^2 |\n| --- | --- | --- | --- |");
  for (const n of Object.keys(p)) console.log(`| \`${n}\` | ${p[n]} | ${o[n]} | ${((p[n] - o[n]) ** 2).toFixed(4)} |`);
  console.log(`\nBrier score: ${brier(p, o).toFixed(4)} (mean over ${Object.keys(p).length} scenarios; 0 is perfect, 0.25 is always saying 0.5)`);
}
