// The A2A 1.0 side: message shapes, the JSON-RPC client, finding an agent at a domain
// (AI Catalog, ARD, Agent Card) and checking that its card is really its own.

import { EXTENSION, b64url, canonical, didWeb, unb64url, signDetached, verifyDetached } from "./seal.js";

export const A2A_VERSION = "1.0";
export const CARD_TYPE = "application/a2a-agent-card+json";
export const REGISTRY_TYPE = "application/ai-registry+json";
export const MANIFEST_TYP = "ai-catalog-trust-manifest+jws";
export const STATE = Object.freeze({
  WORKING: "TASK_STATE_WORKING",
  INPUT: "TASK_STATE_INPUT_REQUIRED",
  DONE: "TASK_STATE_COMPLETED",
  CANCELED: "TASK_STATE_CANCELED",
  REJECTED: "TASK_STATE_REJECTED",
});
export const ERR = Object.freeze({
  PARSE: -32700, REQUEST: -32600, METHOD: -32601, PARAMS: -32602, INTERNAL: -32603,
  TASK_NOT_FOUND: -32001, NOT_CANCELABLE: -32002, EXTENSION_REQUIRED: -32008, VERSION: -32009,
});

/** Make an A2A message: words for people, and a data part for code. */
export function makeMessage({ role, contextId, taskId, text, data, url }) {
  const parts = [];
  if (text) parts.push({ text });
  if (data) parts.push({ data, mediaType: "application/json" });
  if (url) parts.push({ url, mediaType: "text/html" });
  return { messageId: crypto.randomUUID(), role, contextId, ...(taskId ? { taskId } : {}), parts };
}

export const textOf = (m) => (m?.parts || []).filter((p) => typeof p.text === "string").map((p) => p.text).join("\n");
export const dataOf = (m) => (m?.parts || []).find((p) => p.data && typeof p.data === "object")?.data || null;
export const urlOf = (m) => (m?.parts || []).find((p) => typeof p.url === "string")?.url || null;

export class A2AError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Calls one A2A agent over JSON-RPC, and reports every request and response as sent. */
export class A2AClient {
  constructor(url, { fetcher = globalThis.fetch.bind(globalThis), onWire = () => {}, timeoutMs = 180000 } = {}) {
    Object.assign(this, { url, fetcher, onWire, timeoutMs, nextId: 1 });
  }

  async call(method, params) {
    const request = { jsonrpc: "2.0", id: this.nextId++, method, params };
    const response = await this.fetcher(this.url, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json", "A2A-Version": A2A_VERSION, "A2A-Extensions": EXTENSION },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const reply = await response.json();
    this.onWire({ url: this.url, request, reply });
    if (reply.error) throw new A2AError(reply.error.code, reply.error.message);
    return reply.result;
  }

  send(message) {
    return this.call("SendMessage", { message, configuration: { acceptedOutputModes: ["text/plain", "application/json"] } });
  }

  getTask(id) {
    return this.call("GetTask", { id });
  }
}

// --- Agent Card signatures (A2A 1.0 section 8.4: JCS + JWS, "signatures" left out) ------

export async function signCard(card, signer) {
  const { signatures, ...body } = card;
  const jws = await signDetached(body, signer, "JOSE");
  const [protectedHeader, , signature] = jws.split(".");
  return { ...body, signatures: [{ protected: protectedHeader, signature }] };
}

export async function checkCard(card, { did, keys }) {
  const { signatures, ...body } = card;
  if (!signatures?.length) return { ok: false, reason: "Its Agent Card is not signed." };
  let reason = "";
  for (const s of signatures) {
    try {
      await verifyDetached(body, `${s.protected}..${s.signature}`, { typ: "JOSE", did, keys });
      return { ok: true };
    } catch (error) {
      reason = error.message;
    }
  }
  return { ok: false, reason };
}

// --- AI Catalog trust manifests (did-web-v1) --------------------------------------------

export async function signManifest(entry, { signer, issuedAt }) {
  const manifest = {
    contributor: signer.did,
    subject: { identifier: entry.identifier, type: entry.type, url: entry.url, ...(entry.digest ? { digest: entry.digest } : {}), ...(entry.version ? { version: entry.version } : {}) },
    signature: { signer: signer.did, profile: "did-web-v1", issuedAt },
  };
  manifest.signature.jws = await signDetached(manifest, signer, MANIFEST_TYP);
  return { ...entry, trustManifests: [manifest] };
}

export async function checkManifest(entry, { did, keys }) {
  const manifest = (entry.trustManifests || []).find((m) => m.contributor === did && m.signature?.signer === did);
  if (!manifest) return { ok: false, reason: "The catalog entry is not signed by the site itself." };
  const s = manifest.subject || {};
  if (s.identifier !== entry.identifier || s.type !== entry.type || s.url !== entry.url || s.digest !== entry.digest || s.version !== entry.version) {
    return { ok: false, reason: "The catalog entry and its signed statement differ." };
  }
  const { jws, ...signature } = manifest.signature;
  try {
    await verifyDetached({ ...manifest, signature }, jws, { typ: MANIFEST_TYP, did, keys });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

// --- Finding an agent -------------------------------------------------------------------

/** Ask an ARD registry what agents can do a job. */
export async function searchRegistry(baseUrl, text, { fetcher = globalThis.fetch.bind(globalThis), pageSize = 10 } = {}) {
  const response = await fetcher(`${baseUrl.replace(/\/$/, "")}/search`, {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: { text, filter: { type: [CARD_TYPE] } }, federation: "none", pageSize }),
  });
  if (!response.ok) throw new Error(`The register answered ${response.status}.`);
  return (await response.json()).results || [];
}

/** Read a domain's own catalogs, as ARD asks: both well-known files, either may be missing. */
export async function readDomain(origin, { fetcher = globalThis.fetch.bind(globalThis) } = {}) {
  const entries = new Map();
  for (const name of ["ai-catalog.json", "ard.json"]) {
    try {
      const response = await fetcher(`${origin}/.well-known/${name}`, { credentials: "omit", signal: AbortSignal.timeout(8000) });
      if (!response.ok) continue;
      for (const entry of (await response.json()).entries || []) {
        if (!entries.has(entry.identifier)) entries.set(entry.identifier, entry);
      }
    } catch { /* A missing or unreadable file is the same as no file. */ }
  }
  return [...entries.values()];
}

/**
 * Meet one agent from its catalog entry: read its card and check, step by step, that the
 * site at that domain really vouches for it. A pass says who it is, not that it is honest.
 */
export async function meet(entry, { fetcher = globalThis.fetch.bind(globalThis), keys }) {
  const origin = new URL(entry.url).origin;
  const did = didWeb(origin);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const response = await fetcher(entry.url, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Its Agent Card answered ${response.status}.`);
  const card = await response.json();
  const manifest = await checkManifest(entry, { did, keys });
  add("Catalog entry", manifest.ok, manifest.ok ? "signed by the site itself" : manifest.reason);
  const signed = await checkCard(card, { did, keys });
  add("Agent Card", signed.ok, signed.ok ? `signed with ${new URL(origin).host}'s key` : signed.reason);
  const face = (card.supportedInterfaces || []).find((i) => i.protocolBinding === "JSONRPC" && String(i.protocolVersion).startsWith("1."));
  add("A2A", Boolean(face), face ? `speaks A2A ${face.protocolVersion}` : "offers no A2A 1.x JSON-RPC address");
  const sameSite = Boolean(face) && new URL(face.url).origin === origin;
  add("Address", sameSite, sameSite ? "answers on its own domain" : "sends you to a different domain");
  const seals = (card.capabilities?.extensions || []).some((e) => e.uri === EXTENSION);
  add("Seals", seals, seals ? "stands by every message" : "does not seal its messages");
  return { did, origin, card, url: face?.url || null, checks, ok: checks.every((c) => c.ok) };
}

export { b64url, unb64url, canonical };
