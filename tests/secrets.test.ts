import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertNoKeyMaterial } from "../plugin/src/secrets.ts";

function tree(): string {
  return mkdtempSync(join(tmpdir(), "pigate-secrets-"));
}

test("a template is allowed and a raw key, a provider key, or a fragment is not", () => {
  const clean = tree();
  mkdirSync(join(clean, "runs", "A"), { recursive: true });
  writeFileSync(join(clean, "runs", "A", "config.json"), '{"env":{"GEMINI_API_KEY":"${GEMINI_API_KEY}"}}\n');
  assert.doesNotThrow(() => assertNoKeyMaterial(clean));

  const raw = tree();
  mkdirSync(join(raw, "traces"), { recursive: true });
  const secret = "sk-or-v1-abcdefghijklmnopqrstuvwxyz";
  writeFileSync(join(raw, "traces", "leak.jsonl"), `{"note":"${secret}"}\n`);
  assert.throws(() => assertNoKeyMaterial(raw), (error: Error) => {
    assert.match(error.message, /key-like text/);
    assert.equal(error.message.includes(secret), false);
    return true;
  });

  const assigned = tree();
  mkdirSync(join(assigned, "smoke-runs"), { recursive: true });
  writeFileSync(join(assigned, "smoke-runs", "job.json"), 'GEMINI_API_KEY=AIzaSyTHISISNOTAREALKEYVALUE12345\n');
  assert.throws(() => assertNoKeyMaterial(assigned), /key-like text/);

  const nvidia = tree();
  mkdirSync(join(nvidia, "traces"), { recursive: true });
  writeFileSync(join(nvidia, "traces", "x.jsonl"), '{"k":"nvapi-abcdefghijklmnopqrstuvwxyz0123"}\n');
  assert.throws(() => assertNoKeyMaterial(nvidia), /key-like text/);
  const nvidiaAssigned = tree();
  mkdirSync(join(nvidiaAssigned, "runs"), { recursive: true });
  writeFileSync(join(nvidiaAssigned, "runs", "job.json"), 'NVIDIA_API_KEY=somethingnotatemplate\n');
  assert.throws(() => assertNoKeyMaterial(nvidiaAssigned), /key-like text/);

  const fragment = tree();
  mkdirSync(join(fragment, "runs"), { recursive: true });
  writeFileSync(join(fragment, "runs", "config.json"), '"OPENROUTER_API_KEY": "sk-o****xyz"\n');
  assert.throws(() => assertNoKeyMaterial(fragment), /key-like text/);
});

test("smoke traces stay out of traces/", () => {
  const text = readFileSync("scripts/smoke-one.sh", "utf8");
  assert.match(text, /smoke-traces/);
  assert.match(text, /PIGATE_TRACE_DIR=\/smoke-traces/);
  assert.match(text, /-a pi \\/);
  assert.match(text, /--ak version=1\.9\.1/);
  assert.doesNotMatch(text, /\/traces"/);
  assert.match(text, /HELDOUT.md/);
});

test("the held-out runner passes key templates, not the shell values", () => {
  const text = readFileSync("scripts/run-heldout.sh", "utf8");
  assert.match(text, /--ae 'GEMINI_API_KEY=\$\{GEMINI_API_KEY\}'/);
  assert.match(text, /--ae 'OPENROUTER_API_KEY=\$\{OPENROUTER_API_KEY\}'/);
  assert.match(text, /--ae 'NVIDIA_API_KEY=\$\{NVIDIA_API_KEY\}'/);
  assert.doesNotMatch(text, /--ae "NVIDIA_API_KEY=/);
  assert.doesNotMatch(text, /--ae "GEMINI_API_KEY=/);
  assert.doesNotMatch(text, /--ae "OPENROUTER_API_KEY=/);
});
