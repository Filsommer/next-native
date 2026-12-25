import type { Metadata } from "next";
import { NativeSide } from "./native-side";
import { WebSide } from "./web-side";

export const metadata: Metadata = { title: "Cookie check" };

// A framework check the route smokes run (scripts/smokes.sh): a native island and a
// web island share the app's cookie store through document.cookie. The native island writes a token before the web
// island's page is ready (the page's seed), the web island echoes it (a page write reaching the store), the native
// island answers with a second cookie (a store change pushed to the page), the web island confirms. The native island
// logs `next-native check: cookies pending`, then `… ok` or, after 45 s, `… failed: <what it saw>`.
export default function CookieCheckPage() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <h1 className="text-2xl font-semibold">Cookie check</h1>
      <NativeSide />
      <WebSide />
    </main>
  );
}
