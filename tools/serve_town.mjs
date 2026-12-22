#!/usr/bin/env node
// Serve every built site on this machine, each on its own origin, with the headers from its
// own _headers file and its own agent server (lib/site-server.js), as in production. Origins come from the "local" target in town/town.config.json.
//
//   node tools/build_town.mjs --target local
//   node tools/serve_town.mjs
//
// Conversations and bookings are kept in memory and are gone when you stop this.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, normalize, extname, sep } from "node:path";
import { ROOT, readJson, townConfig } from "./common.mjs";
import { siteJwk } from "./keys.mjs";
import { MemoryStore } from "../lib/registry.js";
import { isDynamic, makeServer } from "../lib/site-server.js";
import { AiSetup } from "../lib/ai-setup.js";
import modelEndpoint from "../workers/care-ai/worker.js";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".png": "image/png", ".ico": "image/x-icon",
};

/**
 * Read a Cloudflare Pages / Netlify style _headers file into [pattern, headers] rules.
 */
export function parseHeaders(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      current = { pattern: raw.trim(), headers: {} };
      rules.push(current);
    } else if (current) {
      const at = raw.indexOf(":");
      current.headers[raw.slice(0, at).trim()] = raw.slice(at + 1).trim();
    }
  }
  return rules;
}

export function headersFor(rules, urlPath) {
  const out = {};
  for (const rule of rules) {
    const re = new RegExp(`^${rule.pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    if (re.test(urlPath)) Object.assign(out, rule.headers);
  }
  return out;
}

async function serve(id, url) {
  const dir = join(ROOT, "sites", id);
  const config = readJson(join(ROOT, "deploy", id, "config.json"));
  if (config.target !== "local") throw new Error("The sites are built for prod. Run: node tools/build_town.mjs --target local");
  const agent = await makeServer(config, { jwk: await siteJwk("local", id), ai, store: new MemoryStore() });
  const rules = existsSync(join(dir, "_headers")) ? parseHeaders(readFileSync(join(dir, "_headers"), "utf8")) : [];
  const server = createServer(async (req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, url).pathname);
    if (isDynamic(config, urlPath)) return forward(agent, req, res, url);
    const path = urlPath.endsWith("/") ? `${urlPath}index.html` : urlPath;
    const file = normalize(join(dir, path));
    if (!file.startsWith(normalize(dir) + sep) || path.includes("/_headers")) {
      res.writeHead(404).end("Not found");
      return undefined;
    }
    try {
      if (!(await stat(file)).isFile()) throw new Error("not a file");
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store", ...headersFor(rules, urlPath) });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    }
    return undefined;
  });
  const u = new URL(url);
  server.on("error", (error) => {
    console.error(error.code === "EADDRINUSE" ? `Port ${u.port} is in use. Close the other server window (Ctrl+C there), then run this again.` : error.message);
    process.exit(1);
  });
  server.listen(Number(u.port), "127.0.0.1", () => console.log(`${id.padEnd(10)} ${url}/`));
}

async function forward(agent, req, res, url, limit = 64000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) { res.writeHead(413).end(); return; }
    chunks.push(chunk);
  }
  const reply = await agent.fetch(new Request(new URL(req.url, url), { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
  res.writeHead(reply.status, Object.fromEntries(reply.headers));
  res.end(Buffer.from(await reply.arrayBuffer()));
}

/** The LLM every agent on this machine thinks with, from .env. The key stays in this process. */
async function readAi() {
  const path = join(ROOT, ".env");
  const env = existsSync(path) ? Object.fromEntries(readFileSync(path, "utf8").split(/\r?\n/).map((l) => /^\s*(\w+)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].replace(/^(["'])(.*)\1$/, "$2")])) : {};
  for (const name of ["LLM_API_KEY", "LLM_BASE_URL", "LLM_MODEL"]) if (process.env[name]) env[name] = process.env[name];
  if (!env.LLM_API_KEY) return {};
  AiSetup.installRetry(globalThis);
  const setup = { key: env.LLM_API_KEY, router: env.LLM_BASE_URL || "", model: env.LLM_MODEL || "" };
  const fixed = await AiSetup.resolve(setup);
  return { key: setup.key, base: fixed.router || setup.router, model: fixed.model || setup.model };
}

/** Pakka's own model endpoint, the same Worker as in production, for the page's agent. */
function serveModel(url, pages) {
  const env = { UPSTREAM_KEY: ai.key, UPSTREAM_BASE: ai.base, UPSTREAM_MODEL: ai.model, PUBLIC_TOKEN: town.inference_token, PUBLIC_MODELS: town.model, ALLOWED_ORIGINS: pages.join(","), PER_MINUTE: "600", MAX_TOKENS: "2000" };
  const endpoint = { fetch: (request) => modelEndpoint.fetch(request, env) };
  createServer((req, res) => forward(endpoint, req, res, new URL(url).origin, 300000).catch(() => res.destroy()))
    .on("error", (error) => { console.error(`The model endpoint could not start: ${error.message}`); process.exit(1); })
    .listen(Number(new URL(url).port), "127.0.0.1");
}

const town = townConfig("local");
const ai = await readAi();
serveModel(town.inference_url, [town.gate, ...Object.values(town.providers)]);
await serve("gate", town.gate);
for (const [id, origin] of Object.entries(town.providers)) await serve(id, origin);
console.log(ai.key ? `\nAI model: ${ai.model || "(none named)"} at ${ai.base}` : `\nNO AI KEY. The agents cannot talk without one.\nCopy .env.example to .env, put your key in it, and start this again.`);
console.log(`\nOpen ${town.gate}/   (Ctrl+C stops every site)`);
