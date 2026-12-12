import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const OUTPUT_DIRS = ["runs", "runs-old", "traces-old", "smoke-runs", "smoke-traces", "traces", "evidence"] as const;

const KEY_ASSIGNMENT =
  /(?:GEMINI_API_KEY|OPENROUTER_API_KEY|GOOGLE_API_KEY|GEMINI_API_KEYS|OPENROUTER_API_KEYS|GOOGLE_API_KEYS|NVIDIA_API_KEY|NVIDIA_API_KEYS|OPENAI_API_KEY|OPENAI_API_KEYS)\s*["']?\s*[:=]\s*["']?(?!\$\{)[^\s"',}\\]{8,}/;

const PROVIDER_KEY = /AIza[0-9A-Za-z\-_]{20,}|sk-or-v1-[0-9A-Za-z]{10,}|(?<![A-Za-z0-9])sk-(?:proj-)?[0-9A-Za-z\-_]{40,}|nvapi-[0-9A-Za-z\-_]{10,}/;

const REDACTED_FRAGMENT =
  /(?:GEMINI_API_KEY|OPENROUTER_API_KEY|GOOGLE_API_KEY|NVIDIA_API_KEY|OPENAI_API_KEY)[^\n]{0,80}\*{4}/;

/** Throws if a job output folder contains a key, a key fragment, or a raw assignment. */
export function assertNoKeyMaterial(dir: string): void {
  const exact = exactKeyValues(dir);
  for (const name of OUTPUT_DIRS) {
    const root = join(dir, name);
    let info;
    try {
      info = statSync(root);
    } catch {
      continue;
    }
    if (!info.isDirectory()) continue;
    scan(root, exact);
  }
}

/** The real values in .env, so the check can look for them exactly. Never printed. */
function exactKeyValues(dir: string): string[] {
  try {
    return readFileSync(join(dir, ".env"), "utf8")
      .split("\n")
      .filter((line) => /_API_KEYS?\s*=/.test(line))
      .flatMap((line) => line.slice(line.indexOf("=") + 1).split(","))
      .map((value) => value.trim().replace(/^["']|["']$/g, ""))
      .filter((value) => value.length >= 16);
  } catch {
    return [];
  }
}

function scan(dir: string, exact: string[]): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) {
      scan(path, exact);
      continue;
    }
    if (!info.isFile() || info.size > 5_000_000) continue;
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (exact.some((value) => text.includes(value))) throw new Error(`a real key value from .env is in ${path}`);
    // ponytail: a raw `NAME=value` assignment is only checked in Harbor's config files, where `--ae` values are
    // stored. Elsewhere (Pi's transcripts, a trace's task-text excerpt) it is the task's own source text, and a
    // task about API keys has lines like `OPENROUTER_API_KEY=sk-test`. Real values are still caught everywhere
    // by the exact match above and by the provider key shapes below.
    // YouTube's web page carries a public INNERTUBE_API_KEY (an AIza... string). The ytmusicapi task fetches
    // that page, so it shows up in Pi's transcript. It is not ours: the exact-value check above stays on.
    text = text.replace(/INNERTUBE_API_KEY[\\"':\s]+AIza[0-9A-Za-z\-_]+/g, "INNERTUBE_API_KEY");
    const harborConfig = /(?:^|\/)(?:config|lock)\.json$/.test(path) && !path.includes("/agent/");
    if ((harborConfig && KEY_ASSIGNMENT.test(text)) || PROVIDER_KEY.test(text) || REDACTED_FRAGMENT.test(text)) {
      throw new Error(`key-like text in ${path}`);
    }
  }
}
