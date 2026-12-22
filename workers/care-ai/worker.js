// Pakka's free default model endpoint (spec section 4: a publisher-funded router).
//
// Visitors with no AI key of their own get this endpoint. It accepts only the town's
// public token and the town's own origins, forces one small model, caps tokens, and limits
// requests per visitor IP. The upstream key is a Worker secret and never reaches a browser.
//
// Secrets and vars (wrangler.toml / `wrangler secret put UPSTREAM_KEY`):
//   UPSTREAM_KEY    the publisher's key for the upstream router (secret)
//   UPSTREAM_BASE   OpenAI-compatible base URL, such as https://openrouter.ai/api/v1
//   UPSTREAM_MODEL  the model every request uses
//   PUBLIC_TOKEN    the token the town's pages send (public, not a secret)
//   ALLOWED_ORIGINS comma-separated origins, such as https://care.abvamsi.online
//   PUBLIC_MODELS   comma-separated model names the town's networks name
//   MAX_TOKENS      cap on max_tokens per call (default 1200)
//   PER_MINUTE      requests per IP per minute (default 20)
// Optional KV binding RATE for a cross-instance per-day cap (PER_DAY, default 400).

const memory = new Map();

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const cors = allowed.includes(origin)
      ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Vary": "Origin" }
      : {};
    if (request.method === "OPTIONS") {
      return new Response(null, { status: allowed.includes(origin) ? 204 : 403, headers: cors });
    }
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");
    const models = (env.PUBLIC_MODELS || "").split(",").map((s) => s.trim()).filter(Boolean);

    if (request.method === "GET" && path.endsWith("/models")) {
      return json({ object: "list", data: models.map((id) => ({ id, object: "model", owned_by: "care-town" })) }, 200, cors);
    }
    if (request.method !== "POST" || !path.endsWith("/chat/completions")) {
      return json({ error: { message: "Not found." } }, 404, cors);
    }
    if (!allowed.includes(origin)) {
      return json({ error: { message: "This free endpoint serves Pakka's own pages only." } }, 403, cors);
    }
    if (!env.UPSTREAM_KEY) {
      return json({ error: { message: "This endpoint has no AI key yet. On your own machine, put it in the .env file and start the server again." } }, 401, cors);
    }
    if (request.headers.get("Authorization") !== `Bearer ${env.PUBLIC_TOKEN}`) {
      return json({ error: { message: "This is Pakka's free endpoint. To use your own key, choose your provider in AI model settings." } }, 401, cors);
    }
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const limited = await rateLimited(env, ip);
    if (limited) {
      return json({ error: { message: limited } }, 429, cors);
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: { message: "The request is not JSON." } }, 400, cors);
    }
    const bytes = JSON.stringify(body.messages || []).length;
    if (bytes > 120000) {
      return json({ error: { message: "This conversation is too long for the free model. Start a new chat." } }, 413, cors);
    }
    const upstreamBody = {
      ...body,
      model: env.UPSTREAM_MODEL,
      max_tokens: Math.min(Number(body.max_tokens) || 1200, Number(env.MAX_TOKENS) || 1200),
    };
    delete upstreamBody.user;
    const upstream = await fetch(`${env.UPSTREAM_BASE.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.UPSTREAM_KEY}` },
      body: JSON.stringify(upstreamBody),
    });
    // Stream the answer straight through; only CORS and the route header are added.
    const headers = new Headers(cors);
    headers.set("Content-Type", upstream.headers.get("Content-Type") || "text/event-stream");
    headers.set("Cache-Control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};

async function rateLimited(env, ip) {
  const minute = Math.floor(Date.now() / 60000);
  const key = `${ip}:${minute}`;
  const count = (memory.get(key) || 0) + 1;
  memory.set(key, count);
  if (memory.size > 5000) memory.clear();
  if (count > (Number(env.PER_MINUTE) || 20)) {
    return "Too many requests to the free model. Wait a minute, or use your own key in AI model settings.";
  }
  if (env.RATE) {
    const day = new Date().toISOString().slice(0, 10);
    const dayKey = `${ip}:${day}`;
    const used = Number(await env.RATE.get(dayKey)) || 0;
    if (used >= (Number(env.PER_DAY) || 400)) {
      return "Today's free requests from your network are used up. Use your own key in AI model settings.";
    }
    await env.RATE.put(dayKey, String(used + 1), { expirationTtl: 90000 });
  }
  return "";
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, "Content-Type": "application/json" } });
}
