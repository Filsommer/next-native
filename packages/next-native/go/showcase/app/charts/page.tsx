import { PageHeader } from "@/components/page-header";
import { RechartsDemo } from "@/components/charts/recharts-demo";
import { Live2_LineChartCurved } from "@/components/charts/rosen-line";

export const metadata = { title: "Charts" };

// Two kinds of chart, both drawn natively (no WebView): recharts in a client component, and a Rosen Chart (d3 scales
// + SVG / divs) rendered by a Server Component, so d3 never reaches the phone; only its tooltip is a client component.
export default function ChartsPage() {
  return (
    <main className="pb-16">
      <PageHeader id="charts" title="Charts">Tap or drag over a chart for its tooltip.</PageHeader>
      <section className="mx-4 mb-5 rounded-2xl bg-card py-3">
        <h2 className="px-4 pb-2 text-[15px] font-semibold">recharts · client component</h2>
        <RechartsDemo />
      </section>
      <section className="mx-4 mb-5 rounded-2xl bg-card px-4 py-3">
        <h2 className="pb-3 text-[15px] font-semibold">the chart library · Server Component</h2>
        <Live2_LineChartCurved />
      </section>
    </main>
  );
}
