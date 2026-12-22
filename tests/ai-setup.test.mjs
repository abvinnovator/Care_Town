import test from "node:test";
import assert from "node:assert/strict";
import { AiSetup } from "../lib/ai-setup.js";

const none = async () => null;

test("a recognised key goes to its own provider, not the default router", async () => {
  const otari = "https://api.otari.ai/api/v1";
  const r1 = await AiSetup.resolve({ key: "xai-abc", router: otari, model: "" }, async () => ["grok-4.3", "grok-4.7-fast"]);
  assert.equal(r1.router, "https://api.x.ai/v1");
  assert.equal(r1.model, "grok-4.7-fast");
  const r2 = await AiSetup.resolve({ key: "gsk_abc", router: "", model: "" }, none);
  assert.equal(r2.router, "https://api.groq.com/openai/v1");
  assert.equal(r2.model, "openai/gpt-oss-120b");
});

test("a model the provider does not offer is replaced; a listed one is kept", async () => {
  const list = async () => ["models/gemini-3.5-flash", "models/gemini-3.8-flash", "models/gemini-3.8-pro"];
  const bad = await AiSetup.resolve({ key: "AIzaX", router: "", model: "alibaba/qwen3.8-flash" }, list);
  assert.equal(bad.model, "models/gemini-3.8-flash");
  const good = await AiSetup.resolve({ key: "AIzaX", router: "", model: "models/gemini-3.8-pro" }, list);
  assert.equal(good.model, "models/gemini-3.8-pro");
});

test("Otari and unknown setups are left alone", async () => {
  assert.deepEqual(await AiSetup.resolve({ key: "otk_1", router: "https://api.otari.ai/api/v1", model: "" }, none), {});
  assert.deepEqual(await AiSetup.resolve({ key: "", router: "", model: "" }, none), {});
});

test("429 on a model call is retried; other requests are not", async () => {
  const calls = [];
  const statuses = [429, 429, 200];
  const target = {
    fetch: async (url) => {
      calls.push(url);
      const status = url.endsWith("/chat/completions") ? statuses.shift() : 429;
      return new Response("{}", { status, headers: { "retry-after": "1" } });
    },
  };
  AiSetup.installRetry(target, { sleep: async () => {} });
  const ok = await target.fetch("https://api.groq.com/openai/v1/chat/completions", { body: "{}" });
  assert.equal(ok.status, 200);
  assert.equal(calls.length, 3);
  const other = await target.fetch("https://api.groq.com/openai/v1/models");
  assert.equal(other.status, 429);
  assert.equal(calls.length, 4);
});

test("after a 429 names the limit, calls are paced instead of refused", async () => {
  let clock = 0;
  const waits = [];
  const body = "x".repeat(9900); // about 3,500 tokens with the answer
  const refusal = JSON.stringify({ error: { message: "Limit 8000, Used 7000, Requested 3500. Please try again in 2.5s." } });
  const statuses = [200, 429, 200, 200];
  const target = {
    fetch: async () => {
      const status = statuses.shift();
      return new Response(status === 429 ? refusal : "{}", { status });
    },
  };
  AiSetup.installRetry(target, { sleep: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock });
  const url = "https://api.groq.com/openai/v1/chat/completions";
  assert.equal((await target.fetch(url, { body })).status, 200);
  assert.equal((await target.fetch(url, { body })).status, 200);
  assert.equal(waits[0], 2800, "waits as long as the 429 message says");
  // The limit is now known: two requests already sent fill it, so the third waits first.
  assert.equal((await target.fetch(url, { body })).status, 200);
  assert.ok(waits[1] > 50000, `paced before sending: ${waits[1]}`);
  assert.equal(statuses.length, 0);
});
