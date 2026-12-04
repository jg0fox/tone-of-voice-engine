// Local preview server: serves the static pages and runs api/run.js the way Vercel does.
//
//   npm run dev        uses ANTHROPIC_API_KEY (and LAB_ACCESS_CODE) from .env.local
//   npm run dev:mock   no API calls; returns fake copy so you can test the interface
//
// Then open http://localhost:3000 (explorer) or http://localhost:3000/lab (lab).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import handler from "../api/run.js";

const PORT = Number(process.env.PORT) || 3000;
const ROOT = process.cwd();
const ROUTES = { "/": "/Tone_tool.html", "/lab": "/lab.html" }; // mirrors vercel.json
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".md": "text/markdown; charset=utf-8" };

// Adds the small part of Vercel's response API that api/run.js uses.
function vercelRes(res) {
  res.status = code => { res.statusCode = code; return res; };
  res.json = body => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); return res; };
  return res;
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === "/api/run") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
    return handler(req, vercelRes(res));
  }

  const rel = ROUTES[url.pathname] || decodeURIComponent(url.pathname);
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.end("Not found");
  }
  res.setHeader("Content-Type", TYPES[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => {
  const mode = process.env.LAB_MOCK === "1" ? "mock replies" : process.env.ANTHROPIC_API_KEY ? "live API" : "no API key set";
  console.log(`Tone tools on http://localhost:${PORT}  (lab: /lab, ${mode})`);
});
