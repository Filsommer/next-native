import { notFound } from "next/navigation";
import { people } from "../../people";
import { SideNav } from "../../side-nav";
import Messages from "../../(tabs)/messages/Messages";

// The demo only has the conversations below. No server creates extra ones.
export const dynamicParams = false;

export function generateStaticParams() {
  return people.slice(1).map((_, index) => ({ id: String(index + 1) }));
}

export default async function Conversation({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = Number(id);
  if (!Number.isInteger(user) || user < 1 || user >= people.length) notFound();
  return (
    <>
      <main className="stage chat-page">
        <Messages user={user} />
      </main>
      <SideNav current="/messages" />
    </>
  );
}
