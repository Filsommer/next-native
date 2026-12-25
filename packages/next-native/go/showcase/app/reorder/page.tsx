import { PageHeader } from "@/components/page-header";
import { ReorderDemo } from "@/components/reorder/lists";

export const metadata = { title: "Drag to reorder" };

export default function ReorderPage() {
  return (
    <main className="pb-24">
      <PageHeader id="reorder" title="Drag to reorder">Hold an item to lift it, then drag. Swipes still scroll.</PageHeader>
      <ReorderDemo />
    </main>
  );
}
