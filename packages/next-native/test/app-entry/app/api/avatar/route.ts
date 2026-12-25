// A picture from the server (scripts/app-entry-check.sh: an image request carries the app's header too)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

export function GET() {
  return new Response(PNG, { headers: { "content-type": "image/png", "cache-control": "no-store" } });
}
