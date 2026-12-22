// The town register, on Pakka's own origin: an ARD 1.0 registry of agents, and a public
// shelf of proofs. It gives no scores and takes no complaints. The only thing it stores
// about anyone is a proof that checks out in code, and every visitor's browser checks each
// one again, so the register does not need to be trusted either.
//
//   POST /ard/search   ARD search      GET /ard/agents   ARD list
//   GET  /proofs       proofs on file  POST /proofs      file one

import { KeyRing, messageHash } from "./seal.js";
import { checkProof } from "./proof.js";
import { json, CORS } from "./provider-agent.js";

const MAX_PROOFS = 200;

export class Registry {
  /**
   * :param entries: Catalog entries of the agents registered, as each site signed them.
   * :param dids: The key document of each registered site, by DID, read when it registered.
   * :param keepMinutes: How long proofs about the demo labs stay, so each judge can see the
   *   whole story from the start.
   */
  constructor({ entries, dids, store, keepMinutes = 0, clock = () => new Date() }) {
    Object.assign(this, { entries, dids, store, keepMinutes, clock });
    this.keys = new KeyRing({ pinned: dids, fetcher: async () => { throw new Error("That site is not in this register."); } });
  }

  static handles(pathname) {
    return pathname.startsWith("/ard/") || pathname === "/proofs";
  }

  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const { pathname, origin } = new URL(request.url);
    try {
      if (pathname === "/ard/search" && request.method === "POST") return this.search(await request.json(), origin);
      if (pathname === "/ard/agents" && request.method === "GET") return json({ items: this.entries, total: this.entries.length });
      if (pathname === "/ard/explore") return fault(501, "UNIMPLEMENTED", "This register does not offer facets.");
      if (pathname === "/proofs" && request.method === "GET") return json({ proofs: await this.proofs() });
      if (pathname === "/proofs" && request.method === "POST") return await this.file(await request.text());
      return fault(404, "NOT_FOUND", "Not found.");
    } catch (error) {
      if (error instanceof SyntaxError) return fault(400, "INVALID_ARGUMENT", "The request is not JSON.");
      console.error(error);
      return fault(500, "INTERNAL_ERROR", "The register hit an error.");
    }
  }

  search(body, origin) {
    const text = body?.query?.text;
    if (typeof text !== "string" || !text.trim() || text.length > 500) return fault(400, "INVALID_ARGUMENT", "query.text is required.");
    const size = body.pageSize ?? 10;
    if (!Number.isInteger(size) || size < 1 || size > 100) return fault(400, "INVALID_ARGUMENT", "pageSize is 1 to 100.");
    const types = body.query.filter?.type;
    const words = tokens(text);
    const results = this.entries
      .filter((e) => !types || [].concat(types).includes(e.type))
      .map((e) => {
        const own = new Set(tokens([e.displayName, e.description, ...(e.tags || []), ...(e.representativeQueries || []), ...(e.capabilities || [])].join(" ")));
        return { ...e, score: Math.round((100 * words.filter((w) => own.has(w)).length) / Math.max(1, words.length)), source: origin };
      })
      .filter((e) => e.score > 0)
      .sort((a, b) => b.score - a.score || a.identifier.localeCompare(b.identifier))
      .slice(0, size);
    return json({ results, referrals: [] });
  }

  async proofs() {
    const out = [];
    const cutoff = this.keepMinutes ? this.clock().getTime() - this.keepMinutes * 60000 : 0;
    for (const [key, value] of await this.store.list("proof:")) {
      if (value.at < cutoff) await this.store.delete(key);
      else out.push({ filed_at: new Date(value.at).toISOString(), did: value.did, proof: value.proof });
    }
    return out.sort((a, b) => b.filed_at.localeCompare(a.filed_at));
  }

  async file(text) {
    if (text.length > 30000) return fault(413, "INVALID_ARGUMENT", "The proof is too long.");
    const proof = JSON.parse(text);
    const result = await checkProof(proof, { keys: this.keys });
    if (!result.ok) return json({ ok: false, steps: result.steps }, 422);
    const id = await messageHash(proof.delivered);
    if ((await this.proofs()).length >= MAX_PROOFS) return fault(429, "RATE_LIMIT_EXCEEDED", "The shelf is full. Try again later.");
    // Store only what was checked: nothing else a sender adds is kept.
    await this.store.put(`proof:${id}`, { at: this.clock().getTime(), did: result.did, proof: { kind: proof.kind, promised: proof.promised, delivered: proof.delivered } });
    return json({ ok: true, id, did: result.did, steps: result.steps });
  }
}

function tokens(text) {
  return [...new Set(String(text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])];
}
function fault(status, code, message) {
  return json({ error: { code, message } }, status);
}

/** A store for one process. In production each site has a Durable Object instead. */
export class MemoryStore {
  constructor() { this.map = new Map(); }
  async get(key) { return structuredClone(this.map.get(key)) ?? null; }
  async put(key, value) { this.map.set(key, structuredClone(value)); }
  async delete(key) { this.map.delete(key); }
  async list(prefix) { return [...this.map].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)]); }
}
