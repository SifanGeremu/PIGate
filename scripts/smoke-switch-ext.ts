// Smoke-test extension, not the plugin. Question it answers: does Pi 1.9.1 accept a conversation that
// holds Nemotron's tool call and tool result when the next call goes to OpenAI gpt-6.2-sol?
// It forces one switch after the first assistant message, logs every assistant message, and aborts after 3.
import { appendFileSync } from "node:fs";

const OUT = process.env.SMOKE_OUT ?? "/out/smoke.jsonl";
export default function smoke(pi: any) {
  let n = 0;
  pi.on("turn_start", async (_e: unknown, ctx: any) => {
    if (n !== 1) return;
    const target = ctx.modelRegistry?.find?.("openai", "gpt-6.2-sol");
    const ok = target ? await pi.setModel(target) : false;
    appendFileSync(OUT, `${JSON.stringify({ event: "forced_switch", to: "openai/gpt-6.2-sol", ok })}\n`);
  });
  pi.on("message_end", (event: any, ctx: any) => {
    const m = event.message;
    if (m?.role !== "assistant") return;
    n += 1;
    appendFileSync(
      OUT,
      `${JSON.stringify({ event: "assistant", n, provider: m.provider, model: m.model, stopReason: m.stopReason, errorMessage: m.errorMessage ?? null, toolCalls: (m.content ?? []).filter((c: any) => c.type === "toolCall").length, usage: m.usage ?? null })}\n`,
    );
    if (n >= 3) ctx.abort?.();
  });
}
