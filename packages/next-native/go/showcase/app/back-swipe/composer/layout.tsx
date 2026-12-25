import { Band, Column } from "@/components/back-swipe/parts";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <Column>
      <Band label="8. Header (sticky)" safe="top" sticky="top" />
      {children}
      <Band label="8. Footer (sticky)" safe="bottom" sticky="bottom" />
    </Column>
  );
}
