// A Lottie animation from the server (scripts/app-entry-check.sh: the native player's request carries the app's header)
const ANIMATION = { v: "5.7.4", fr: 30, ip: 0, op: 30, w: 24, h: 24, nm: "dot", ddd: 0, assets: [], layers: [] };

export function GET() {
  return Response.json(ANIMATION, { headers: { "cache-control": "no-store" } });
}
