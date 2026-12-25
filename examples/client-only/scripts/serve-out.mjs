// A static host for `out/` (what `next build` writes with `output: 'export'`), as Netlify / S3 / GitHub Pages serve it:
// files only, `/about` → about.html, 404.html for the rest. Every request is logged (time, method, path, status, bytes)
// so you can see what the app asks. Usage: node scripts/serve-out.mjs [port] [dir]
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const port = Number(process.argv[2] ?? process.env.PORT ?? 4000);
const root = path.resolve(process.argv[3] ?? "out");
const types = { ".html": "text/html; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".webp": "image/webp" };

function find(urlPath) {
  const p = path.join(root, decodeURIComponent(urlPath));
  if (!p.startsWith(root)) return null;
  for (const f of [p, p + ".html", path.join(p, "index.html")]) if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
  return null;
}

http.createServer((req, res) => {
  const urlPath = new URL(req.url, "http://x").pathname;
  let file = find(urlPath), status = 200;
  if (!file) { file = path.join(root, "404.html"); status = 404; }
  const body = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.from("not found");
  res.writeHead(status, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream", "Content-Length": body.length, "Cache-Control": "public, max-age=0, must-revalidate" });
  res.end(req.method === "HEAD" ? undefined : body);
  console.log(`${new Date().toISOString()} ${req.method} ${req.url} ${status} ${body.length}`);
}).listen(port, "0.0.0.0", () => console.log(`serving ${root} on http://localhost:${port}`));
