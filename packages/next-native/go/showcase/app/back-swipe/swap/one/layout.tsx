export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <p className="bg-violet-600 px-4 py-2 text-[15px] font-semibold text-white">Sub-title: one</p>
      {children}
    </div>
  );
}
