// The app's entry and the pages each client may open (docs/guides/web-and-app.md "Patterns"):
//   /          the website's landing page; the app opens at /login (next-native.config.json initialRoute) and a link or
//              router.push to / inside the app goes to /login too
//   /pricing   marketing: web only (the app goes to /login)
//   /welcome   the app's onboarding: app only (a browser goes to /)
// Every answer here differs by client, so it says so (`Vary: X-Next-Native`): a CDN keeps the web's and the app's apart.
import { NextResponse, type NextRequest } from "next/server";
import { nativeRequestInfo, varyOnNative } from "@next-native/core/platform/server";

const WEB_ONLY = ["/", "/pricing"];
const APP_ONLY = ["/welcome"];

export function proxy(request: NextRequest) {
  const app = nativeRequestInfo(request); // { platform: "ios", app: "1.2.0", build: "42", os: "26.4" } or null
  const { pathname } = request.nextUrl;
  if (app && WEB_ONLY.includes(pathname)) return varyOnNative(NextResponse.redirect(new URL("/login", request.url)));
  if (!app && APP_ONLY.includes(pathname)) return varyOnNative(NextResponse.redirect(new URL("/", request.url)));
  return varyOnNative(NextResponse.next());
}

export const config = { matcher: ["/", "/pricing", "/welcome"] };
