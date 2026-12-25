import { Band, Column } from "@/components/back-swipe/parts";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <Column>
      <Band label="4. Banner" safe="top" className="bg-sky-700" />
      <Band label="4. Header (under the banner)" />
      {children}
    </Column>
  );
}
