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
  writeFileSync(join(assigned, "smoke-runs", "config.json"), 'GEMINI_API_KEY=AIzaSyTHISISNOTAREALKEYVALUE12345\n');
  assert.throws(() => assertNoKeyMaterial(assigned), /key-like text/);

  const nvidia = tree();
  mkdirSync(join(nvidia, "traces"), { recursive: true });
  writeFileSync(join(nvidia, "traces", "x.jsonl"), '{"k":"nvapi-abcdefghijklmnopqrstuvwxyz0123"}\n');
  assert.throws(() => assertNoKeyMaterial(nvidia), /key-like text/);
  const nvidiaAssigned = tree();
  mkdirSync(join(nvidiaAssigned, "runs"), { recursive: true });
  writeFileSync(join(nvidiaAssigned, "runs", "config.json"), 'NVIDIA_API_KEY=somethingnotatemplate\n');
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
  assert.match(text, /--ae 'OPENAI_API_KEY=\$\{OPENAI_API_KEY\}'/);
  assert.match(text, /--ae 'OPENROUTER_API_KEY=\$\{OPENROUTER_API_KEY\}'/);
  assert.match(text, /--ae 'NVIDIA_API_KEY=\$\{NVIDIA_API_KEY\}'/);
  assert.doesNotMatch(text, /--ae "NVIDIA_API_KEY=/);
  assert.doesNotMatch(text, /--ae "OPENAI_API_KEY=/);
  assert.doesNotMatch(text, /--ae "OPENROUTER_API_KEY=/);
});

test("a real value from .env is found by exact match, and a task's own test key lines in a Pi session are not a leak", () => {
  const dir = tree();
  writeFileSync(join(dir, ".env"), "SOME_API_KEY=thisisalongfakevalue123456\n");
  mkdirSync(join(dir, "runs", "Best", "agent", "pi", "sessions"), { recursive: true });
  const session = join(dir, "runs", "Best", "agent", "pi", "sessions", "s.jsonl");
  writeFileSync(session, 'assert "OPENROUTER_API_KEY=sk-new-key" in text\n');
  assert.doesNotThrow(() => assertNoKeyMaterial(dir));
  writeFileSync(session, "oops thisisalongfakevalue123456 oops\n");
  assert.throws(() => assertNoKeyMaterial(dir), (e: Error) => /real key value/.test(e.message) && !e.message.includes("thisisalongfakevalue123456"));
});

test("an OpenAI key shape and an OPENAI_API_KEY assignment are caught, a template is not", () => {
  const dir = tree();
  mkdirSync(join(dir, "runs", "A"), { recursive: true });
  writeFileSync(join(dir, "runs", "A", "config.json"), '{"env":{"OPENAI_API_KEY":"${OPENAI_API_KEY}"}}\n');
  assertNoKeyMaterial(dir);
  writeFileSync(join(dir, "runs", "A", "leak.txt"), `key sk-proj-${"a1B2".repeat(15)}\n`);
  assert.throws(() => assertNoKeyMaterial(dir));
});

test("YouTube's public INNERTUBE_API_KEY in a transcript is not a leak, a bare AIza key still is", () => {
  const dir = tree();
  mkdirSync(join(dir, "runs", "A"), { recursive: true });
  const fake = `AIza${"b1C2".repeat(9)}`;
  writeFileSync(join(dir, "runs", "A", "page.json"), `{"INNERTUBE_API_KEY\\":\\"${fake}\\"}`);
  assertNoKeyMaterial(dir);
  writeFileSync(join(dir, "runs", "A", "bare.txt"), `key ${fake}\n`);
  assert.throws(() => assertNoKeyMaterial(dir));
});
