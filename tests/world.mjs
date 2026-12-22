// A small web in memory for the tests: the four labs and the register, each on its own
// origin, with the same servers and signed files that are deployed.
import { readFileSync } from "node:fs";
import { labCard } from "../tools/publish.mjs";
import { CARD_TYPE, signCard, signManifest } from "../lib/a2a.js";
import { didDocument, didWeb, makeSigner } from "../lib/seal.js";
import { Brain } from "../lib/brain.js";
import { complete, decide } from "./stand-in-model.mjs";
import { MemoryStore } from "../lib/registry.js";
import { isDynamic, makeServer } from "../lib/site-server.js";

export const NOW = new Date("2026-12-15T04:30:00Z"); // Tue 15 Dec 2026, 10:00 in Hyderabad
export const NEED = {
  tests: ["LIPID_FASTING", "HBA1C", "TSH"], test_names: ["Lipid profile", "HbA1c", "TSH"],
  pin: "500075", mode: "home", date_from: "2026-12-16", date_to: "2026-12-18",
};
export const IDS = ["sunrise", "citycare", "meethi", "jaldi"];
const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

/** A Brain whose model is a function, for tests. */
export function brainOf(think = decide, log = []) {
  return new Brain({ base: "https://model.example/v1", key: "test", model: "stand-in", fetcher: async (url, init) => { log.push(JSON.parse(init.body)); return Response.json(complete(JSON.parse(init.body), think)); } });
}

export async function makeWorld({ labThinks = decide } = {}) {
  const sites = new Map();
  const labs = {};
  for (const id of IDS) {
    const origin = `https://${id}.example`;
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    const signer = await makeSigner({ did: didWeb(origin), jwk });
    const catalog = read(`providers/${id}.json`);
    const config = { kind: "lab", origin, catalog, policy: read(`providers/private/${id}.json`) };
    const card = await signCard(labCard(catalog, origin), signer);
    const entry = await signManifest({ identifier: `urn:air:${id}.example:desk:a2a`, type: CARD_TYPE, url: `${origin}/.well-known/agent-card.json`, displayName: card.name, description: card.description, version: "1.0.0" }, { signer, issuedAt: NOW.toISOString() });
    const files = { "/.well-known/agent-card.json": card, "/.well-known/did.json": didDocument(signer.did, jwk), "/.well-known/ai-catalog.json": { specVersion: "0.9", entries: [entry] } };
    const server = await makeServer(config, { jwk, brain: brainOf(labThinks), store: new MemoryStore(), clock: () => NOW });
    sites.set(origin, { config, files, server });
    labs[id] = { origin, signer, entry, files, server };
  }
  const register = { kind: "register", entries: IDS.map((id) => labs[id].entry), dids: Object.fromEntries(IDS.map((id) => [labs[id].signer.did, labs[id].files["/.well-known/did.json"]])), keepMinutes: 0 };
  sites.set("https://pakka.example", { config: register, files: {}, server: await makeServer(register, { store: new MemoryStore(), clock: () => NOW }) });
  const sent = [];
  const fetcher = async (url, init = {}) => {
    const u = new URL(url);
    const site = sites.get(u.origin);
    if (!site) throw new TypeError("fetch failed");
    sent.push({ url: String(url), body: init.body });
    if (isDynamic(site.config, u.pathname)) return site.server.fetch(new Request(url, init));
    const file = site.files[u.pathname];
    return file ? Response.json(file) : new Response("Not found", { status: 404 });
  };
  return { labs, fetcher, sent, sites };
}
