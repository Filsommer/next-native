import { Band, Column } from "@/components/back-swipe/parts";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <Column><Band label="9. Header" safe="top" className="pb-8" />{children}</Column>;
}
