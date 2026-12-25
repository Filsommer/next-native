export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <div className="bg-violet-600 px-4 py-2 text-white">
        <p className="text-[11px] font-bold uppercase tracking-wide opacity-80">Inner layout · stays</p>
        <div className="flex gap-5 pt-1 text-[15px] font-semibold"><span className="border-b-2 border-white">Tab A</span><span className="opacity-70">Tab B</span><span className="opacity-70">Tab C</span></div>
      </div>
      {children}
    </div>
  );
}
