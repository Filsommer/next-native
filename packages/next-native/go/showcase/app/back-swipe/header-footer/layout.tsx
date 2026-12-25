import { Band, Column } from "@/components/back-swipe/parts";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <Column>
      <Band label="3. Header (sticky)" safe="top" sticky="top" />
      {children}
      <Band label="3. Footer (sticky)" safe="bottom" sticky="bottom" />
    </Column>
  );
}
