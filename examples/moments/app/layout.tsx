import type { Metadata, Viewport } from "next";
import "./style.css";

export const metadata: Metadata = {
  title: "Moments",
  description: "An offline photo journal built with Next Native.",
};
export const viewport: Viewport = {
  colorScheme: "dark",
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="status-background" aria-hidden />
        {children}
      </body>
    </html>
  );
}
