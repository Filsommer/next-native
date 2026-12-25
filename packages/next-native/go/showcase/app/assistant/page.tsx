import { Chat } from "@/components/assistant/chat";
import { usingRealModel } from "@/lib/model";

export const metadata = { title: "AI assistant" };

export default async function AssistantPage() {
  return <Chat real={usingRealModel()} />;
}
