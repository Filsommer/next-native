import { nativeRequestInfo, requestPlatform } from "@next-native/core/platform/server";

// A route handler: what the server saw, and one log line split by client (docs/guides/web-and-app.md "Observability")
export async function GET(request: Request) {
  const app = nativeRequestInfo(request);
  console.log(JSON.stringify({ route: "/api/whoami", platform: requestPlatform(request), app: app?.app, build: app?.build }));
  return Response.json({ platform: requestPlatform(request), app }, { headers: { "cache-control": "no-store" } });
}
