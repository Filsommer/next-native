import { LabPage } from "@/components/back-swipe/parts";

export default function Page() {
  return (
    <div className="relative flex flex-1 flex-col">
      <div aria-label="Avatar" className="absolute -top-10 right-5 z-10 flex size-20 items-center justify-center rounded-full border-4 border-white bg-rose-500 text-[13px] font-bold text-white">
        PAGE
      </div>
      <LabPage id="avatar" page={2} />
    </div>
  );
}
