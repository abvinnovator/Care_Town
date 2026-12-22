// Writes what makes a site discoverable and checkable by any agent on the web:
//   /.well-known/agent-card.json   A2A 1.0 Agent Card, signed
//   /.well-known/did.json          the site's public key (did:web)
//   /.well-known/ai-catalog.json   AI Catalog with a signed trust manifest per entry
//   /.well-known/ard.json          the same entries for ARD consumers
//   /robots.txt                    ARD's Agentmap line
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_TYPE, REGISTRY_TYPE, signCard, signManifest } from "../lib/a2a.js";
import { EXTENSION, didDocument } from "../lib/seal.js";
import { testName } from "../lib/codes.js";

export function labCard(catalog, origin) {
  const p = catalog.provider;
  const tests = Object.keys(catalog.tests).map(testName);
  const pins = Object.keys(catalog.home_collection.routes);
  return {
    name: `${p.name} desk`,
    description: `Bargains for blood and urine test bookings at ${p.name}, ${p.area}: slots, all-in prices, report times. Every reply is sealed. Demo lab for the Open Agentic Web Challenge.`,
    version: "1.0.0",
    provider: { organization: p.name, url: `${origin}/` },
    supportedInterfaces: [{ url: `${origin}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [{ uri: EXTENSION, required: true, description: "Every message is signed and chained, so each side can prove what the other said." }],
    },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: [
      { id: "offer", name: "Offer and bargain", description: `Offers a sample-collection slot and bargains over the price. Tests: ${tests.join(", ")}. Home visits in PIN ${pins.join(", ")}.`, tags: ["lab", "blood test", "home collection", "booking", "negotiation"], examples: [`${tests.slice(0, 2).join(" and ")} at home in ${pins[0]} this week. What can you offer?`] },
      { id: "book", name: "Hold a slot and seal the bill", description: "Holds the accepted slot, seals the bill, and gives a link to the lab's own counter, where the patient types their details.", tags: ["booking", "receipt"] },
    ],
  };
}

export async function publishSite(site, { origin, signer, card, extraEntries = [], entryText = {}, displayName, now }) {
  const dir = join(site, ".well-known");
  mkdirSync(dir, { recursive: true });
  const write = (name, value) => writeFileSync(join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
  write("did.json", didDocument(signer.did, signer.jwk));
  const host = new URL(origin).host;
  const entries = [];
  if (card) {
    write("agent-card.json", await signCard(card, signer));
    entries.push(await signManifest({
      identifier: `urn:air:${host}:desk:a2a`,
      type: CARD_TYPE,
      url: `${origin}/.well-known/agent-card.json`,
      displayName: card.name,
      description: card.description,
      version: card.version,
      updatedAt: now,
      tags: ["lab", "health", "booking"],
      capabilities: ["negotiation", "booking", "sealed-messages"],
      ...entryText,
    }, { signer, issuedAt: now }));
  }
  for (const entry of extraEntries) entries.push(await signManifest({ updatedAt: now, ...entry }, { signer, issuedAt: now }));
  const catalog = { specVersion: "0.9", host: { displayName, identifier: signer.did, documentationUrl: `${origin}/` }, entries };
  write("ai-catalog.json", catalog);
  write("ard.json", catalog);
  writeFileSync(join(site, "robots.txt"), `User-agent: *\nAllow: /\n\nAgentmap: ${origin}/.well-known/ard.json\n`);
  return entries;
}

export { REGISTRY_TYPE };
