import { PageHeader } from "@/components/page-header";
import { Controls } from "@/components/controls/controls";

export const metadata = { title: "Native controls" };

export default function ControlsPage() {
  return (
    <main className="pb-16">
      <PageHeader id="controls" title="Native controls">
        Plain HTML inputs. One class, native-look-platform, draws them as the phone&apos;s own controls.
      </PageHeader>
      <Controls />
    </main>
  );
}
