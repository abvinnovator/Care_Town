// The one server every site runs, chosen by its config: a lab's agent, or the register.
// Used by the Workers in deploy/ and by tools/serve_town.mjs, so both behave the same.

import { Brain } from "./brain.js";
import { ProviderAgent } from "./provider-agent.js";
import { Registry } from "./registry.js";
import { didWeb, makeSigner } from "./seal.js";

export function isDynamic(config, pathname) {
  return config.kind === "lab" ? ProviderAgent.handles(pathname) : Registry.handles(pathname);
}

/** :param ai: {base, key, model} of the LLM a lab thinks with. The register needs none. */
export async function makeServer(config, { jwk = null, ai = {}, brain = new Brain(ai), store, clock }) {
  if (config.kind === "lab") {
    if (!jwk) throw new Error("Set the SEAL_KEY secret: this lab cannot seal anything without its key.");
    const signer = await makeSigner({ did: didWeb(config.origin), jwk });
    return new ProviderAgent({ catalog: config.catalog, policy: config.policy, brain, signer, origin: config.origin, store, clock });
  }
  return new Registry({ entries: config.entries, dids: config.dids, keepMinutes: config.keepMinutes, store, clock });
}

/** Durable Object storage, in the shape the servers use. */
export function durableStore(storage) {
  return {
    get: async (key) => (await storage.get(key)) ?? null,
    put: (key, value) => storage.put(key, value),
    delete: (key) => storage.delete(key),
    list: async (prefix) => [...(await storage.list({ prefix }))],
  };
}
