// Makes a visitor's own AI key work with the right provider and model, before the
// runtime starts. Used by every Pakka site; the runtime itself is unchanged.
//
// Three problems this fixes:
//   1. A key the runtime does not recognise (for example an xAI "xai-" key) was sent to
//      the default router (Otari), which answers 401.
//   2. With no model chosen, every agent sent its own model name (an Otari name) to the
//      visitor's provider, which answers "model not found".
//   3. Free tiers answer 429 when one turn makes several model calls quickly. Model calls
//      that get 429 or 503 are retried a few times, waiting as the provider asks.

export class AiSetup {
  // Matched by the key's prefix. More specific prefixes first.
  static PROVIDERS = [
    { name: "Otari EU", prefixes: ["otk_v1_eu_"], router: "https://eu.api.otari.ai/api/v1", model: "", prefer: [] },
    { name: "Otari", prefixes: ["otk_"], router: "https://api.otari.ai/api/v1", model: "", prefer: [] },
    {
      name: "OpenRouter", prefixes: ["sk-or-"], router: "https://openrouter.ai/api/v1",
      model: "google/gemma-4-31b-it:free",
      prefer: [/^google\/gemma-4-31b-it:free$/, /^google\/gemma-4-26b-a4b-it:free$/, /^qwen\/qwen3\.8-flash$/],
    },
    {
      name: "Groq", prefixes: ["gsk_"], router: "https://api.groq.com/openai/v1",
      model: "openai/gpt-oss-120b",
      prefer: [/^openai\/gpt-oss-120b$/, /^openai\/gpt-oss-20b$/, /llama.*(70b|maverick|scout)/i],
    },
    {
      name: "Google AI Studio", prefixes: ["AIza"], router: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "models/gemini-3.8-flash",
      prefer: [/^models\/gemini-[\d.]+-flash$/, /^models\/gemini-[\d.]+-flash-lite$/, /^models\/gemini-flash-latest$/],
    },
    {
      name: "xAI", prefixes: ["xai-"], router: "https://api.x.ai/v1",
      model: "grok-4.3",
      prefer: [/^grok-[\d.]+-fast/, /^grok-[\d.]+-mini/, /^grok-[\d.]+$/],
    },
    { name: "OpenAI", prefixes: ["sk-proj-", "sk-svcacct-"], router: "https://api.openai.com/v1", model: "gpt-5.5", prefer: [] },
    { name: "Anthropic", prefixes: ["sk-ant-"], router: "https://api.anthropic.com/v1", model: "claude-sonnet-4-6", prefer: [] },
  ];

  static providerForKey(key) {
    const value = String(key || "").trim();
    return AiSetup.PROVIDERS.find((p) => p.prefixes.some((prefix) => value.startsWith(prefix))) || null;
  }

  static providerForRouter(router) {
    const value = String(router || "").replace(/\/$/, "");
    return AiSetup.PROVIDERS.find((p) => p.router === value) || null;
  }

  /**
   * Given the setup the runtime would use ({key, router, model}), return the router and
   * model to pass to boot(). Returns {} when nothing needs changing.
   * fetchModels(router, key) returns the provider's model ids, or null.
   */
  static async resolve(setup, fetchModels = AiSetup.fetchModels) {
    const key = String(setup?.key || "").trim();
    if (!key) {
      return {};
    }
    const keyProvider = AiSetup.providerForKey(key);
    const routerProvider = AiSetup.providerForRouter(setup.router);
    let router = String(setup.router || "").replace(/\/$/, "");
    let model = String(setup.model || "").trim();
    const notes = [];
    // A recognised key goes to its own provider, never to another provider's router.
    if (keyProvider && (!router || (routerProvider && routerProvider !== keyProvider))) {
      router = keyProvider.router;
      notes.push(`${keyProvider.name} key: using ${router}`);
    }
    const provider = AiSetup.providerForRouter(router) || keyProvider;
    // Otari models are named by Otari; leave an Otari setup as it is.
    if (!provider || provider.name.startsWith("Otari")) {
      return router !== String(setup.router || "").replace(/\/$/, "") ? { router, notes } : {};
    }
    const available = await fetchModels(router, key);
    const listed = (id) => !available || available.includes(id);
    if (!model || !listed(model)) {
      const picked = AiSetup.pickModel(provider, available);
      if (picked && picked !== model) {
        notes.push(model ? `model "${model}" is not offered by ${provider.name}; using ${picked}` : `no model chosen; using ${picked}`);
        model = picked;
      }
    }
    return { router, model, notes };
  }

  static pickModel(provider, available) {
    if (!available?.length) {
      return provider.model;
    }
    for (const rule of provider.prefer) {
      const matches = available.filter((id) => rule.test(id)).sort(AiSetup.newestFirst);
      if (matches.length) {
        return matches[0];
      }
    }
    return provider.model;
  }

  // "gemini-3.8-flash" before "gemini-3.5-flash".
  static newestFirst(a, b) {
    const version = (id) => (String(id).match(/(\d+(?:\.\d+)*)/) || ["0"])[0].split(".").map(Number);
    const va = version(a);
    const vb = version(b);
    for (let i = 0; i < Math.max(va.length, vb.length); i += 1) {
      const d = (vb[i] || 0) - (va[i] || 0);
      if (d) {
        return d;
      }
    }
    return 0;
  }

  static async fetchModels(router, key) {
    try {
      const response = await fetch(`${router}/models`, { cache: "no-store", headers: { Authorization: `Bearer ${key}` } });
      if (!response.ok) {
        return null;
      }
      const body = await response.json();
      const ids = (Array.isArray(body?.data) ? body.data : []).map((m) => String(m?.id || "")).filter(Boolean);
      return ids.length ? ids : null;
    } catch {
      return null;
    }
  }

  /**
   * Pace model calls to the provider's tokens-per-minute limit, so the agents never see a
   * 429. Free tiers (Groq: 8,000 tokens a minute) fit only two or three agent steps a
   * minute; without pacing, a refused step makes the agent call again, which costs more.
   *  - The page counts the tokens it sent in the last minute. Once it knows the limit
   *    (from a 429 message or a rate-limit header), it waits before a call that would
   *    go over it, instead of being refused.
   *  - On 429 or 503 it waits exactly as long as the provider says ("try again in 6.4s")
   *    and sends again, up to `tries` times.
   *  - On Groq's gpt-oss models it asks for low reasoning effort: fewer tokens per step.
   * onWait(ms, why) is told about every wait, so the page can say what is happening.
   * Each call is counted before the next is sent; several may wait for answers at once.
   */
  static installRetry(target = globalThis, { tries = 6, maxWaitMs = 65000, sleep, onWait, now = () => Date.now() } = {}) {
    if (target.fetch?.careTownRetry) {
      return;
    }
    const original = target.fetch.bind(target);
    const pause = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const hosts = new Map(); // host -> {limit, sent: [{at, tokens}]}
    let queue = Promise.resolve();
    const tell = async (ms, why) => {
      if (ms <= 0) {
        return;
      }
      console.warn(`Pakka: ${why}; waiting ${Math.ceil(ms / 1000)} s.`);
      onWait?.(ms, why);
      await pause(ms);
      onWait?.(0, "");
    };
    const send = async (url, input, init) => {
      const host = AiSetup.hostOf(url);
      const state = hosts.get(host) || { limit: 0, sent: [] };
      hosts.set(host, state);
      const request = AiSetup.tuneRequest(url, init);
      const needed = AiSetup.estimateTokens(request?.body);
      for (let attempt = 0; ; attempt += 1) {
        // Taking a place in the last minute's limit goes one at a time; answers run together.
        const place = { at: 0, tokens: needed };
        const turn = queue.then(async () => {
          await tell(Math.min(maxWaitMs, AiSetup.waitForRoom(state, needed, now())), "pacing to the AI provider's free limit of tokens per minute");
          place.at = now();
          state.sent.push(place);
        });
        queue = turn.then(() => undefined, () => undefined);
        await turn;
        const response = await original(input, request);
        const refusal = [429, 503].includes(response.status) ? await AiSetup.readRefusal(response) : null;
        AiSetup.learnLimit(response, refusal, state);
        if (!refusal) return response;
        state.sent = state.sent.filter((p) => p !== place);
        if (attempt >= tries || request?.signal?.aborted) return response;
        const retry = refusal.retryMs || AiSetup.retryWait(response, attempt);
        if (retry > maxWaitMs) return response;
        await tell(retry, `the AI provider answered ${response.status} (over its limit or busy)`);
      }
    };
    const paced = (input, init) => {
      const url = typeof input === "string" ? input : String(input?.url || "");
      if (!/\/chat\/completions(\?|$)/.test(url)) {
        return original(input, init);
      }
      return send(url, input, init);
    };
    paced.careTownRetry = true;
    target.fetch = paced;
  }

  /**
   * Milliseconds to wait until `needed` more tokens fit in the last minute's limit.
   * 0 when the limit is not known yet or there is room.
   */
  static waitForRoom(state, needed, at) {
    state.sent = state.sent.filter((s) => at - s.at < 60000);
    if (!state.limit) {
      return 0;
    }
    let used = state.sent.reduce((sum, s) => sum + s.tokens, 0);
    if (used + needed <= state.limit) {
      return 0;
    }
    for (const s of state.sent) {
      used -= s.tokens;
      if (used + needed <= state.limit) {
        return s.at + 60000 - at + 250;
      }
    }
    return 60250 - (at - (state.sent[state.sent.length - 1]?.at ?? at));
  }

  /**
   * What a refused call says: the wait it asks for and the limit, from the provider's
   * message, such as Groq's "Limit 8000, Used 6173, Requested 3047. Please try again in 9.15s."
   */
  static async readRefusal(response) {
    let text = "";
    try {
      text = await response.clone().text();
    } catch {
      // Unreadable: fall back to the headers.
    }
    const again = text.match(/try again in ((?:\d+h)?(?:\d+m)?[\d.]+m?s)/i);
    const limit = text.match(/Limit (\d+)/);
    return {
      retryMs: again ? AiSetup.duration(again[1]) + 300 : 0,
      limit: limit ? Number(limit[1]) : 0,
    };
  }

  static learnLimit(response, refusal, state) {
    const header = Number(response.headers.get("x-ratelimit-limit-tokens") || 0);
    const limit = refusal?.limit || header;
    if (limit > 0) {
      state.limit = limit;
    }
  }

  static hostOf(url) {
    try {
      return new URL(url).host;
    } catch {
      return "";
    }
  }

  // Rough token count of a request: Groq counted one token per 3.3 bytes of request JSON;
  // add room for the answer and its reasoning.
  static estimateTokens(body) {
    return Math.ceil(String(body || "").length / 3.3) + 500;
  }

  // Groq's gpt-oss models think at "medium" by default; "low" is enough for these tool steps.
  static tuneRequest(url, init) {
    if (!init || typeof init.body !== "string" || !url.includes("api.groq.com")) {
      return init;
    }
    try {
      const body = JSON.parse(init.body);
      if (String(body.model || "").startsWith("openai/gpt-oss") && !body.reasoning_effort) {
        body.reasoning_effort = "low";
        return { ...init, body: JSON.stringify(body) };
      }
    } catch {
      // Not JSON: send it as it is.
    }
    return init;
  }

  static retryWait(response, attempt) {
    const header = response.headers.get("retry-after");
    if (header) {
      const seconds = Number(header);
      if (Number.isFinite(seconds)) {
        return Math.max(1000, seconds * 1000);
      }
      const at = Date.parse(header);
      if (Number.isFinite(at)) {
        return Math.max(1000, at - Date.now());
      }
    }
    const reset = AiSetup.duration(response.headers.get("x-ratelimit-reset-tokens"));
    if (reset) {
      return reset + 500;
    }
    return 3000 * 2 ** attempt;
  }

  // "1m26.4s", "7.66s" or "105ms" in milliseconds; 0 when absent.
  static duration(text) {
    const value = String(text || "");
    let ms = 0;
    for (const [, n, unit] of value.matchAll(/([\d.]+)(ms|h|m|s)/g)) {
      ms += Number(n) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[unit];
    }
    return Math.round(ms);
  }
}
