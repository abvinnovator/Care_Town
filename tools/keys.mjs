// Each site's signing key. Made once per target, kept in .keys/ (never committed, never in
// a site's folder). The public half goes into the site's /.well-known/did.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./common.mjs";
import { didWeb, makeSigner } from "../lib/seal.js";

export async function siteJwk(target, id) {
  const dir = join(ROOT, ".keys", target);
  const path = join(dir, `${id}.json`);
  if (!existsSync(path)) {
    mkdirSync(dir, { recursive: true });
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
    writeFileSync(path, `${JSON.stringify({ kty, crv, x, y, d })}\n`, { mode: 0o600 });
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

export async function siteSigner(target, id, origin) {
  return makeSigner({ did: didWeb(origin), jwk: await siteJwk(target, id) });
}
