import { Band, Column } from "@/components/back-swipe/parts";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <Column><Band label="7. Shared header" safe="top" sticky="top" />{children}</Column>;
}
