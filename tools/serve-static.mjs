// A static server that behaves like GitHub Pages for our purposes: every response carries
// Access-Control-Allow-Origin: *, JS/MJS as text/javascript, JSON as application/json, and
// the site can live under a base path (the checker's production URL is /qr-receipt-check/).
// Binds to 127.0.0.1 only. Dev-only.
//
//   node tools/serve-static.mjs <folder> --port 8080 [--base /qr-receipt-check/] [--log file.jsonl]
import http from "node:http";
import { readFile, stat, appendFile } from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const root = path.resolve(args[0] || ".");
const port = Number(opt("--port", "8080"));
const base = (opt("--base", "/").replace(/\/?$/, "/")).replace(/^\/?/, "/");
const log = opt("--log", null);
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg",
  ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".hocon": "text/plain; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  let status = 200;
  const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  try {
    if (req.method === "OPTIONS") { status = 204; res.writeHead(204, { ...headers, "Access-Control-Allow-Methods": "GET, HEAD", "Access-Control-Allow-Headers": "*" }); return res.end(); }
    if (!url.pathname.startsWith(base)) { status = 404; res.writeHead(404, headers); return res.end("Not found"); }
    let rel = decodeURIComponent(url.pathname.slice(base.length));
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep)) { status = 403; res.writeHead(403, headers); return res.end("Forbidden"); }
    const info = await stat(file).catch(() => null);
    if (!info || !info.isFile()) { status = 404; res.writeHead(404, headers); return res.end("Not found"); }
    const body = await readFile(file);
    res.writeHead(200, { ...headers, "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(req.method === "HEAD" ? undefined : body);
  } finally {
    if (log) {
      await appendFile(log, JSON.stringify({ t: new Date().toISOString(), method: req.method, path: url.pathname, status, origin: req.headers.origin || null, authorization: req.headers.authorization !== undefined, cookie: req.headers.cookie !== undefined }) + "\n").catch(() => {});
    }
  }
});
server.listen(port, "127.0.0.1", () => console.log(`Serving ${root} at http://127.0.0.1:${port}${base} (also http://localhost:${port}${base})`));
