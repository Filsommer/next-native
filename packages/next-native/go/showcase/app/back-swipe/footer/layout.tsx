import { Band, Column } from "@/components/back-swipe/parts";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <Column>
      <div className="flex flex-1 flex-col pb-24">{children}</div>
      <nav className="fixed inset-x-0 bottom-0 z-10">
        <Band label="2. Tab bar (fixed)" safe="bottom">
          <div className="flex justify-around pt-1 text-[13px] font-semibold"><span>● Home</span><span>○ Search</span><span>○ Profile</span></div>
        </Band>
      </nav>
    </Column>
  );
}
