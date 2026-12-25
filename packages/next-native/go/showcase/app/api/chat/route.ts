import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { chatModel } from "@/lib/model";
import { DEVICE_COOKIE, deviceOf, newDevice, refuse, takeTurn, whenOver } from "@/lib/limits";

// The AI SDK's chat route: the client (useChat) posts the conversation, the reply streams back. The model and its key
// live here only. Each request is checked (size, the last 12 text messages, 1,000 characters a question) and counted
// against the device's, the address's and the day's limits (lib/limits.ts) before the model is called.
export const maxDuration = 60;
const RULES = "You are the assistant in next-native's Showcase, a Next.js app that next-native renders natively on iOS and Android. " +
  "Answer briefly (two to five sentences, plain text, no Markdown). For questions about next-native say what you know in general terms and " +
  "point to its docs; never invent APIs. For anything else answer helpfully and briefly.";

export async function POST(req: Request) {
  const model = chatModel();
  if (!model) return refuse(503, "The assistant is off on this server.");
  const raw = await req.text();
  if (raw.length > 40_000) return refuse(413, "The conversation is too long. Start a new chat.");
  let messages: UIMessage[];
  try {
    const body = JSON.parse(raw) as { messages?: UIMessage[] };
    messages = (body.messages ?? [])
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-12)
      .map((m) => ({ id: String(m.id), role: m.role, parts: m.parts.filter((p) => p.type === "text").map((p) => ({ type: "text" as const, text: (p as { text: string }).text.slice(0, 1000) })) }));
    if (!messages.length || messages[messages.length - 1].role !== "user") throw new Error("no question");
  } catch {
    return refuse(400, "The assistant could not read this message.");
  }
  let device = deviceOf(req);
  const fresh = !device;
  device ??= newDevice();
  const turn = takeTurn(req, device);
  if (turn.refused) return turn.refused;
  try {
    const result = streamText({
      model, system: RULES, messages: await convertToModelMessages(messages),
      maxOutputTokens: 600, maxRetries: 1, abortSignal: AbortSignal.any([req.signal, AbortSignal.timeout(45_000)]),
    });
    const res = result.toUIMessageStreamResponse();
    const headers = new Headers(res.headers);
    if (fresh) headers.append("set-cookie", `${DEVICE_COOKIE}=${device}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`);
    return new Response(whenOver(res.body!, turn.release), { status: res.status, headers });
  } catch (e) {
    turn.release();
    throw e;
  }
}
