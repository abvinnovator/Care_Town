// Proof of a broken promise.
//
// A lab seals an offer: price, slot, report time. Later it seals a bill or a receipt that
// names that same offer by its hash. If the second statement is worse than the first, the
// two together are a proof. Both carry the lab's own signature, so:
//   - nobody can make one up about an honest lab (they would need its private key);
//   - the lab cannot deny it;
//   - it needs no judge, rating or trusted platform: anyone can check it offline.
// It holds only the lab's own two messages, so no patient detail is ever in it.

import { checkSeal } from "./seal.js";
import { dataOf } from "./a2a.js";

export const PROOF_KIND = "pakka/broken-promise/v1";

/** List every way a later statement is worse than the promise. Empty means it was kept. */
export function breaches(promise, later) {
  const found = [];
  if (!promise || !later) return found;
  if (Number(later.total) > Number(promise.total)) {
    found.push({ term: "price", promised: promise.total, delivered: later.total, text: `Promised ₹${inr(promise.total)} all-in, then asked for ₹${inr(later.total)}: ₹${inr(later.total - promise.total)} more.` });
  }
  if (later.date !== promise.date || later.time !== promise.time) {
    found.push({ term: "slot", promised: `${promise.date} ${promise.time}`, delivered: `${later.date} ${later.time}`, text: `Promised ${promise.date} at ${promise.time}, then gave ${later.date} at ${later.time}.` });
  }
  if (Date.parse(later.reports_by) > Date.parse(promise.reports_by)) {
    found.push({ term: "reports", promised: promise.reports_by, delivered: later.reports_by, text: `Promised reports by ${promise.reports_by}, then said ${later.reports_by}.` });
  }
  if ([...(promise.tests || [])].sort().join() !== [...(later.tests || [])].sort().join()) {
    found.push({ term: "tests", promised: promise.tests, delivered: later.tests, text: "The tests are not the ones promised." });
  }
  return found;
}

export function makeProof(promised, delivered) {
  return { kind: PROOF_KIND, promised, delivered };
}

/**
 * Check a proof from nothing but its own two messages and the lab's public key.
 *
 * :return: {ok, steps: [{name, ok, detail}], did, breaches}.
 */
export async function checkProof(proof, { keys }) {
  const steps = [];
  const step = (name, ok, detail) => { steps.push({ name, ok, detail }); return ok; };
  const fail = () => ({ ok: false, steps, did: null, breaches: [] });
  if (!step("It is a proof", proof?.kind === PROOF_KIND && Boolean(proof.promised && proof.delivered), "Two messages: what was promised, and what came after.")) return fail();
  const first = await checkSeal(proof.promised, { keys });
  if (!step("The promise is sealed", first.ok, first.ok ? `by ${first.seal.signer}` : first.reason)) return fail();
  const second = await checkSeal(proof.delivered, { keys });
  if (!step("The later statement is sealed", second.ok, second.ok ? `by ${second.seal.signer}` : second.reason)) return fail();
  if (!step("The same lab sealed both", first.seal.signer === second.seal.signer && first.seal.signer.startsWith("did:web:"), first.seal.signer)) return fail();
  const promise = dataOf(proof.promised);
  const later = dataOf(proof.delivered);
  const linked = promise?.act === "offer" && ["bill", "receipt"].includes(later?.act) && later.promise === first.hash;
  if (!step("The second names the first", linked, linked ? `by its hash, ${first.hash.slice(7, 19)}…` : "It is about something else.")) return fail();
  const found = breaches(promise.offer, later.terms);
  const ok = step("They contradict each other", found.length > 0, found.length ? found.map((b) => b.text).join(" ") : "The later statement is as good as the promise.");
  return { ok, steps, did: first.seal.signer, breaches: found };
}

function inr(n) {
  return Number(n).toLocaleString("en-IN");
}
