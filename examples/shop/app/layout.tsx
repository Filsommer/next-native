import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import { Suspense } from "react";
import { CartTab, CartTabFallback } from "@/components/cart/cart-tab";
import { ShopTabBar } from "@/components/tab-bar";
import { ThemeScript } from "@/components/theme";
import { Toaster } from "@/components/ui/toast";
import "./globals.css";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: { default: "Shop", template: "%s · Shop" },
  description: "A demo shop: 5,000 products, Next.js 16 and shadcn/ui on Base UI.",
};

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  const tabs = (
    <ShopTabBar
      cart={
        <Suspense fallback={<CartTabFallback />}>
          <CartTab />
        </Suspense>
      }
    />
  );
  return (
    <html lang="en" className={geist.variable} suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body className="min-h-dvh pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] font-sans antialiased">
        {children}
        {/* The shared product shell has no id yet, so the tabs' usePathname() must wait. */}
        {process.env.SHOP_CLOUDFLARE === "1" ? <Suspense fallback={null}>{tabs}</Suspense> : tabs}
        <Toaster />
      </body>
    </html>
  );
}
