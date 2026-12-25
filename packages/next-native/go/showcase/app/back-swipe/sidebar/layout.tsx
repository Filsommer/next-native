import { safeTop } from "@/components/back-swipe/parts";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 h-dvh w-16 shrink-0 bg-blue-600 px-1 text-center text-white" style={safeTop}>
        <p className="text-[10px] font-bold uppercase leading-tight opacity-80">Layout · stays</p>
        <p className="pt-3 text-[13px] font-semibold leading-tight">5. Side bar</p>
        <div className="space-y-3 pt-4 text-[20px]"><p>◉</p><p>○</p><p>○</p></div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
