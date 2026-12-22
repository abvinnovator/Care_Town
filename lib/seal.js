// Seals: signed, chained A2A messages. Runs unchanged in browsers, Node and Workers.
//
// A seal is an A2A extension. Each message carries, in metadata[EXTENSION]:
//   signer    who wrote it: a did:web (a site) or did:jwk (a visitor's throw-away key)
//   audience  who it is for, so a sealed message cannot be replayed at another site
//   seq, prev its place in the conversation and the hash of the message before it
//   jws       a detached ES256 signature over the whole message, canonicalised (RFC 8785)
// Change one character anywhere in a message and its seal no longer checks.

export const EXTENSION = "https://care.abvamsi.online/ext/pakka-seal/v1";
export const SEAL_TYP = "pakka-seal+jws";
export const GENESIS = "sha256:0";

const enc = new TextEncoder();
const dec = new TextDecoder();
const ES256 = { name: "ECDSA", hash: "SHA-256" };
const P256 = { name: "ECDSA", namedCurve: "P-256" };

/** Canonical JSON (RFC 8785, JCS): sorted keys, no spaces, ECMAScript numbers. */
export function canonical(value) {
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    if (text === undefined || (typeof value === "number" && !Number.isFinite(value))) {
      throw new Error("This value cannot be written as JSON.");
    }
    return text;
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonical(v === undefined ? null : v)).join(",")}]`;
  }
  return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
}

export function b64url(bytes) {
  let binary = "";
  for (const b of new Uint8Array(bytes)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(text) {
  const b64 = String(text).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

export async function sha256(value) {
  const bytes = typeof value === "string" ? enc.encode(value) : value;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `sha256:${[...digest].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The hash that the next message in the conversation points back to. */
export function messageHash(message) {
  return sha256(canonical(message));
}

// --- Keys and identities ---------------------------------------------------------------

export function publicJwk(jwk) {
  return { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
}

export function didJwk(jwk) {
  return `did:jwk:${b64url(enc.encode(canonical(publicJwk(jwk))))}`;
}

/** did:web of an origin, such as did:web:sunrise-lab.example or did:web:localhost%3A8091. */
export function didWeb(origin) {
  return `did:web:${new URL(origin).host.replace(":", "%3A")}`;
}

/** Where a did:web keeps its keys. Plain http only for this machine, for development. */
export function didWebUrl(did) {
  const match = /^did:web:([A-Za-z0-9.-]+(?:%3A\d+)?)$/.exec(did);
  if (!match) throw new Error(`Not a site identity: ${did}`);
  const host = decodeURIComponent(match[1]);
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return `${local ? "http" : "https"}://${host}/.well-known/did.json`;
}

export function didDocument(did, jwk) {
  return {
    "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/jws/v1"],
    id: did,
    verificationMethod: [{ id: `${did}#seal`, type: "JsonWebKey", controller: did, publicKeyJwk: publicJwk(jwk) }],
    assertionMethod: [`${did}#seal`],
  };
}

export function keyFromDidDocument(doc, did, kid) {
  if (doc?.id !== did) throw new Error(`The key document is for ${doc?.id}, not ${did}.`);
  const method = (doc.verificationMethod || []).find((m) => m.id === kid && m.controller === did);
  if (!method || !(doc.assertionMethod || []).includes(kid)) throw new Error(`${did} does not list the key ${kid}.`);
  return publicJwk(method.publicKeyJwk);
}

/** A signer from a private JWK (a site), or from a fresh key that never leaves this page. */
export async function makeSigner({ did = null, jwk = null } = {}) {
  let privateKey;
  let pub;
  if (jwk) {
    privateKey = await crypto.subtle.importKey("jwk", { ...publicJwk(jwk), d: jwk.d }, P256, false, ["sign"]);
    pub = publicJwk(jwk);
  } else {
    const pair = await crypto.subtle.generateKey(P256, false, ["sign", "verify"]);
    privateKey = pair.privateKey;
    pub = publicJwk(await crypto.subtle.exportKey("jwk", pair.publicKey));
  }
  const id = did || didJwk(pub);
  return { did: id, kid: did ? `${did}#seal` : `${id}#0`, jwk: pub, privateKey };
}

/**
 * Find the public key behind an identity. A did:jwk holds its own key; a did:web's key is
 * read from that site, so only whoever controls the domain can publish it.
 */
export class KeyRing {
  constructor({ fetcher = globalThis.fetch?.bind(globalThis), pinned = {} } = {}) {
    this.fetcher = fetcher;
    this.docs = new Map(Object.entries(pinned));
  }

  async key(did, kid) {
    if (did.startsWith("did:jwk:")) {
      if (kid !== `${did}#0`) throw new Error("The key id does not belong to the signer.");
      return publicJwk(JSON.parse(dec.decode(unb64url(did.slice(8)))));
    }
    if (!this.docs.has(did)) {
      const response = await this.fetcher(didWebUrl(did), { credentials: "omit", redirect: "error" });
      if (!response.ok) throw new Error(`${did} publishes no key (${response.status}).`);
      this.docs.set(did, await response.json());
    }
    return keyFromDidDocument(this.docs.get(did), did, kid);
  }
}

// --- Detached signatures ---------------------------------------------------------------

export async function signDetached(value, signer, typ) {
  const header = b64url(enc.encode(canonical({ alg: "ES256", kid: signer.kid, typ })));
  const input = enc.encode(`${header}.${b64url(enc.encode(canonical(value)))}`);
  const signature = await crypto.subtle.sign(ES256, signer.privateKey, input);
  return `${header}..${b64url(signature)}`;
}

export async function verifyDetached(value, jws, { typ, did, keys }) {
  const parts = String(jws || "").split(".");
  if (parts.length !== 3 || parts[1] !== "") throw new Error("There is no seal.");
  const header = JSON.parse(dec.decode(unb64url(parts[0])));
  if (header.alg !== "ES256" || header.typ !== typ) throw new Error("The seal is of the wrong kind.");
  if (!String(header.kid).startsWith(`${did}#`)) throw new Error("The seal was made with someone else's key.");
  const jwk = await keys.key(did, header.kid);
  const key = await crypto.subtle.importKey("jwk", jwk, P256, false, ["verify"]);
  const input = enc.encode(`${parts[0]}.${b64url(enc.encode(canonical(value)))}`);
  if (!(await crypto.subtle.verify(ES256, key, unb64url(parts[2]), input))) {
    throw new Error("The seal does not match the words. Something was changed after signing.");
  }
}

// --- Sealed messages -------------------------------------------------------------------

export function sealOf(message) {
  return message?.metadata?.[EXTENSION] || null;
}

function unsealed(message) {
  const { jws, ...seal } = sealOf(message);
  return { ...message, metadata: { ...message.metadata, [EXTENSION]: seal } };
}

/** Seal an A2A message as number seq in a conversation. Returns a new message. */
export async function sealMessage(message, { signer, audience, seq, prev, at = new Date() }) {
  const seal = { audience, issuedAt: at.toISOString(), prev, seq, signer: signer.did };
  const body = {
    ...message,
    extensions: [...new Set([...(message.extensions || []), EXTENSION])],
    metadata: { ...(message.metadata || {}), [EXTENSION]: seal },
  };
  const jws = await signDetached(body, signer, SEAL_TYP);
  body.metadata = { ...body.metadata, [EXTENSION]: { ...seal, jws } };
  return body;
}

/**
 * Check one message's own seal: signature, and signer and audience when given.
 *
 * :return: {ok: true, hash, seal} or {ok: false, reason}.
 */
export async function checkSeal(message, { keys, signer = null, audience = null }) {
  try {
    const seal = sealOf(message);
    if (!seal) return { ok: false, reason: "This message has no seal, so nobody has to stand by it." };
    if (signer && seal.signer !== signer) return { ok: false, reason: `Sealed by ${seal.signer}, not by ${signer}.` };
    if (audience && seal.audience !== audience) return { ok: false, reason: "This message was sealed for someone else." };
    await verifyDetached(unsealed(message), seal.jws, { typ: SEAL_TYP, did: seal.signer, keys });
    return { ok: true, seal, hash: await messageHash(message) };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

/**
 * Check a whole conversation: every seal, the order, and that each message points at the
 * one before it. Only the two parties may speak.
 */
export async function checkChain(messages, { keys }) {
  let prev = GENESIS;
  let parties = null;
  for (let i = 0; i < messages.length; i += 1) {
    const one = await checkSeal(messages[i], { keys });
    if (!one.ok) return { ok: false, at: i, reason: one.reason };
    parties ??= new Set([one.seal.signer, one.seal.audience]);
    if (one.seal.seq !== i + 1 || one.seal.prev !== prev) {
      return { ok: false, at: i, reason: "A message is missing, moved or replaced before this one." };
    }
    if (messages[i].contextId !== messages[0].contextId || !parties.has(one.seal.signer) || !parties.has(one.seal.audience)) {
      return { ok: false, at: i, reason: "This message is from another conversation." };
    }
    prev = one.hash;
  }
  return { ok: true, head: prev, count: messages.length };
}
