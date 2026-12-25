export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <p className="bg-violet-600 px-4 py-2 text-[15px] font-semibold text-white">
        Sub-title: two <span className="ml-1 rounded-full bg-rose-500 px-2 py-0.5 text-[12px]">NEW</span>
      </p>
      {children}
    </div>
  );
}
