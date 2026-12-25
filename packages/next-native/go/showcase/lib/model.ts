import "server-only";
import { simulateReadableStream, type LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";

// The assistant's model, on the server only: a small real one through the Vercel AI Gateway when this server has a key
// (AI_GATEWAY_API_KEY, never sent to a client), else the AI SDK's mock model, which streams a fixed reply word by word
// (so the showcase works without a key; the reply says so). SHOWCASE_AI=off turns the assistant off (503).
const REAL = "anthropic/claude-haiku-5.5";

const MOCK = (
  "This is the showcase's test reply: this server has no AI Gateway key, so it streams a fixed text word by word. " +
  "With a key in AI_GATEWAY_API_KEY the same route streams a real model's answer, and nothing in the app changes. " +
  "The key stays on the server; each device may ask a few questions an hour."
).split(/(?<= )/);

export const usingRealModel = () => Boolean(process.env.AI_GATEWAY_API_KEY);

export function chatModel(): LanguageModel | null {
  if (process.env.SHOWCASE_AI === "off") return null;
  if (usingRealModel()) return REAL;
  return new MockLanguageModelV4({
    doStream: async () => {
      const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: MOCK.length, text: MOCK.length, reasoning: undefined } };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chunks: any[] = [{ type: "text-start", id: "t1" }, ...MOCK.map((delta) => ({ type: "text-delta", id: "t1", delta }))];
      chunks.push({ type: "text-end", id: "t1" }, { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage });
      return { stream: simulateReadableStream({ chunks, initialDelayInMs: 400, chunkDelayInMs: 40 }) };
    },
  });
}
