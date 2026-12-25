import type { Metadata, Viewport } from "next";

export const metadata: Metadata = { title: "Launch" };
export const viewport: Viewport = { themeColor: "#0d0d0d" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", background: "#0d0d0d", color: "#f2f2f2", fontFamily: "system-ui" }}>{children}</body>
    </html>
  );
}
