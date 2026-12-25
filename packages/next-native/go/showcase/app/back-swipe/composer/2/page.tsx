import { LabPage, safeBottom } from "@/components/back-swipe/parts";

export default function Page() {
  return (
    <>
      <LabPage id="composer" page={2} rows={14} />
      <form className="fixed inset-x-0 bottom-0 z-20 flex gap-2 bg-emerald-600 px-3 pt-2" style={safeBottom}>
        <input aria-label="Message" placeholder="Page 2's composer (fixed)" className="min-w-0 flex-1 rounded-full bg-white px-4 py-2 text-[16px] text-black" />
        <button type="button" className="rounded-full bg-emerald-950 px-4 text-[15px] font-semibold text-white">Send</button>
      </form>
    </>
  );
}
