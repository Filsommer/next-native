import { LabPage } from "@/components/back-swipe/parts";

export default function Page() {
  return (
    <LabPage id="keyboard" page={2} rows={3}>
      <input aria-label="Type here" placeholder="Tap to type (keyboard up)" className="mt-4 w-full rounded-xl border-2 border-emerald-700 bg-white px-4 py-3 text-[17px] text-black" />
    </LabPage>
  );
}
