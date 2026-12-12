import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const OUTPUT_DIRS = ["runs", "smoke-runs", "smoke-traces", "traces", "evidence"] as const;

const KEY_ASSIGNMENT =
  /(?:GEMINI_API_KEY|OPENROUTER_API_KEY|GOOGLE_API_KEY|GEMINI_API_KEYS|OPENROUTER_API_KEYS|GOOGLE_API_KEYS|NVIDIA_API_KEY|NVIDIA_API_KEYS)\s*["']?\s*[:=]\s*["']?(?!\$\{)[^\s"',}\\]{8,}/;

const PROVIDER_KEY = /AIza[0-9A-Za-z\-_]{20,}|sk-or-v1-[0-9A-Za-z]{10,}|nvapi-[0-9A-Za-z\-_]{10,}/;

const REDACTED_FRAGMENT =
  /(?:GEMINI_API_KEY|OPENROUTER_API_KEY|GOOGLE_API_KEY|NVIDIA_API_KEY)[^\n]{0,80}\*{4}/;

/** Throws if a job output folder contains a key, a key fragment, or a raw assignment. */
export function assertNoKeyMaterial(dir: string): void {
  for (const name of OUTPUT_DIRS) {
    const root = join(dir, name);
    let info;
    try {
      info = statSync(root);
    } catch {
      continue;
    }
    if (!info.isDirectory()) continue;
    scan(root);
  }
}

function scan(dir: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) {
      scan(path);
      continue;
    }
    if (!info.isFile() || info.size > 5_000_000) continue;
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (KEY_ASSIGNMENT.test(text) || PROVIDER_KEY.test(text) || REDACTED_FRAGMENT.test(text)) {
      throw new Error(`key-like text in ${path}`);
    }
  }
}
