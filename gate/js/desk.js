// Pakka's page object: what the visitor needs, the talks going on, what is settled and the
// proofs held. The page's buttons and the help desk's agent call the same methods.
//
// Kept in this browser only: the need, bookings and proofs. The visitor's limit is used to
// check every outgoing message and is never part of one.

import { TOWN, SAMPLE_ORDER } from "./town-data.js";
import { parseCareOrder } from "./lib/care-order.js";
import { TEST_CODES, testName } from "./lib/codes.js";
import { addDays, clinicNow, isDate, readableDate, readableMoment, toMinutes } from "./lib/time.js";
import { KeyRing, checkChain, didWeb } from "./lib/seal.js";
import { CARD_TYPE, meet, readDomain, searchRegistry } from "./lib/a2a.js";
import { checkProof } from "./lib/proof.js";
import { Talk } from "./lib/talk.js";
import { Brain } from "./lib/brain.js";
import { BuyerMind } from "./lib/buyer-mind.js";
import { currentAi } from "./ai.js";

const KEY = "pakka:v1";
export const inr = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

const NO_AI = "Your agent needs an AI model to think with. Add your key in AI model settings, under Help desk, then send it again.";

export class Desk {
  constructor({ storage = globalThis.localStorage, fetcher = globalThis.fetch.bind(globalThis), clock = () => new Date(), getAi = currentAi } = {}) {
    Object.assign(this, { storage, fetcher, clock, getAi });
    this.keys = new KeyRing({ fetcher });
    this.listeners = new Set();
    this.leaves = [];
    this.guests = [];
    this.askConsent = async () => null;
    this.state = this.load();
  }

  load() {
    const now = clinicNow(this.clock());
    const fresh = {
      need: { tests: [...SAMPLE_ORDER.tests], pin: "500075", date_from: addDays(now.date, 1), date_to: addDays(now.date, 4), mode: "home", mornings_only: false, priority: "cheapest", budget: 1500, wishes: "" },
      follow_up_days: SAMPLE_ORDER.follow_up.within_days, order_id: SAMPLE_ORDER.id, bookings: [], proofs: [],
    };
    try {
      const saved = JSON.parse(this.storage?.getItem(KEY) || "null");
      if (!saved) return fresh;
      const state = { ...fresh, ...saved, need: { ...fresh.need, ...saved.need } };
      if (state.need.date_from <= now.date) Object.assign(state.need, { date_from: fresh.need.date_from, date_to: fresh.need.date_to });
      return state;
    } catch { return fresh; }
  }

  save() {
    try { this.storage?.setItem(KEY, JSON.stringify(this.state)); } catch { /* The page works without it. */ }
    this.changed();
  }

  changed() { for (const f of this.listeners) f(this); }
  onChange(f) { this.listeners.add(f); }

  // --- What the visitor needs -----------------------------------------------------------

  setNeed(changes) {
    const need = { ...this.state.need };
    const today = clinicNow(this.clock()).date;
    for (const [k, v] of Object.entries(changes)) if (v !== undefined && k in need) need[k] = v;
    const no = (field, reason) => ({ ok: false, field, reason });
    if (!Array.isArray(need.tests) || !need.tests.length || need.tests.some((t) => !TEST_CODES.includes(t))) return no("tests", "Choose at least one test.");
    if (!/^\d{6}$/.test(need.pin)) return no("pin", "A PIN code has 6 digits, such as 500075.");
    if (!isDate(need.date_from) || !isDate(need.date_to)) return no("date_from", "Give both days.");
    if (need.date_from <= today) return no("date_from", `The first day must be after today, ${readableDate(today)}.`);
    if (need.date_to < need.date_from) return no("date_to", "The last day is before the first day.");
    if (toMinutes(need.date_to) - toMinutes(need.date_from) > 13 * 1440) return no("date_to", "Choose at most 14 days.");
    if (need.budget !== null && (!Number.isInteger(need.budget) || need.budget < 100)) return no("budget", "Give your limit in whole rupees, at least ₹100, or leave it empty.");
    need.wishes = String(need.wishes || "").trim().slice(0, 300);
    this.state.need = need;
    this.save();
    return { ok: true, need: { ...need, budget: need.budget ? "set, and never told to any lab" : "none" } };
  }

  loadOrder(input) {
    const parsed = parseCareOrder(input);
    if (!parsed.ok) return parsed;
    if (!parsed.order.tests.length) return { ok: false, reason: "This Care Order has no tests to book." };
    this.state.follow_up_days = parsed.order.follow_up?.within_days || null;
    this.state.order_id = parsed.order.id;
    return this.setNeed({ tests: parsed.order.tests });
  }

  // --- Finding agents and checking who they are -----------------------------------------

  /** Search the register, add invited agents, check each one's papers and record. */
  async findAgents() {
    const need = this.state.need;
    const query = `lab blood test ${need.tests.map(testName).join(" ")} ${need.mode === "walk_in" ? "walk-in" : "home collection"} ${need.pin}`;
    const [found, shelf] = await Promise.all([
      searchRegistry(TOWN.registry, query, { fetcher: this.fetcher }),
      this.publicProofs().catch(() => []),
    ]);
    const entries = [...found, ...this.guests.filter((g) => !found.some((f) => f.url === g.url))];
    return Promise.all(entries.map(async (entry) => {
      const origin = new URL(entry.url).origin;
      const did = didWeb(origin);
      const base = { id: idOf(entry, origin), name: (entry.displayName || new URL(origin).host).replace(/ desk$/, ""), origin, did, entry, score: entry.score ?? null };
      const record = [...this.state.proofs, ...shelf].filter((p) => p.did === did);
      const proofs = [];
      for (const p of record) {
        const checked = await checkProof(p.proof, { keys: this.keys });
        if (checked.ok) proofs.push({ ...p, text: checked.breaches[0].text });
      }
      try {
        return { ...base, ...(await meet(entry, { fetcher: this.fetcher, keys: this.keys })), proofs };
      } catch (error) {
        return { ...base, ok: false, url: null, proofs, checks: [{ name: "Reachable", ok: false, detail: error.message }] };
      }
    }));
  }

  async invite(domain) {
    let origin;
    try {
      const text = String(domain).trim();
      const url = new URL(/^https?:\/\//.test(text) ? text : `https://${text}`);
      if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("https only");
      if (!/^[a-z0-9.-]+$/i.test(url.hostname)) throw new Error("not a host name");
      origin = url.origin;
    } catch { return { ok: false, reason: "Type a web address such as lab.example." }; }
    const entries = (await readDomain(origin, { fetcher: this.fetcher })).filter((e) => e.type === CARD_TYPE && e.url);
    if (!entries.length) return { ok: false, reason: `${new URL(origin).host} publishes no agent (no A2A card in its ai-catalog.json or ard.json).` };
    if (this.guests.some((g) => g.url === entries[0].url)) return { ok: true, name: entries[0].displayName, already: true };
    this.guests.push(entries[0]);
    return { ok: true, name: entries[0].displayName };
  }

  // --- Talking ----------------------------------------------------------------------------

  /** Find agents, ask the visitor which may be contacted, then bargain with all at once. */
  async startTalks() {
    if (this.busy) return { ok: false, reason: "The agent is already talking." };
    const valid = this.setNeed({});
    if (!valid.ok) return valid;
    this.busy = true;
    this.changed();
    try {
      const mind = await this.wake();
      if (!mind) return { ok: false, field: "ai", reason: NO_AI };
      const agents = await this.findAgents();
      if (!agents.length) return { ok: false, reason: "The register knows no agent for this." };
      const chosen = await this.askConsent(agents, this.needWords());
      if (!chosen) return { ok: false, reason: "You did not send the agent. Nobody was contacted." };
      this.advice = null;
      this.leaves = agents.map((lab) => ({ lab, talk: null, skipped: chosen.includes(lab.id) ? "" : lab.ok ? "Not invited." : "Not contacted: its papers do not check out." }))
        .sort((a, b) => Boolean(a.skipped) - Boolean(b.skipped));
      this.changed();
      await Promise.all(this.leaves.filter((l) => !l.skipped).map((l) => this.bargain(l)));
      await this.advise();
      return { ok: true, ...this.summary() };
    } catch (error) {
      return { ok: false, reason: `Your agent could not go out: ${error.message}` };
    } finally {
      this.busy = false;
      this.changed();
    }
  }

  /** Connect the AI model the visitor's agent thinks with, or null when none is set up. */
  async wake() {
    const ai = await this.getAi();
    this.mind = ai ? new BuyerMind(new Brain({ ...ai, fetcher: this.fetcher })) : null;
    return this.mind;
  }

  /** Ask the model which offer it would take, and why. Only the visitor sees the answer. */
  async advise() {
    const open = this.standing();
    this.advice = null;
    if (!open.length) return this.changed();
    this.advising = true;
    this.changed();
    try {
      this.advice = await this.mind.advise({
        need: this.needWords(), priority: this.state.need.priority, limit: this.state.need.budget || "none", wishes: this.state.need.wishes || "none",
        offers: open.map((o) => ({ id: o.id, lab: o.name, total: o.terms.total, visit: `${readableDate(o.terms.date)}, ${o.terms.time}`, all_reports_by: moment(o.terms.reports_by), tests_not_done: this.leaf(o.id).talk.offer.missing.map(testName), over_limit: o.over, tricks_caught: this.leaf(o.id).talk.findings.map((f) => f.name), proven_broken_promises: this.leaf(o.id).lab.proofs.length })),
        other_talks: this.leaves.filter((l) => !open.some((o) => o.id === l.lab.id)).map((l) => ({ lab: l.lab.name, how_it_ended: l.talk ? `${STATES[l.talk.state]}. ${l.talk.reason}` : l.skipped })),
      }, (d) => (typeof d.why !== "string" || !d.why.trim() ? "why is missing." : d.pick && !open.some((o) => o.id === d.pick) ? `pick must be one of ${open.map((o) => o.id).join(", ")}, or empty.` : ""));
    } catch (error) {
      this.advice = { pick: "", why: `Your agent could not compare the offers. ${error.message}` };
    }
    this.advising = false;
    return this.changed();
  }

  async bargain(leaf) {
    const need = this.state.need;
    leaf.talk = new Talk(leaf.lab, {
      mind: this.mind, keys: this.keys, fetcher: this.fetcher, onChange: () => this.changed(),
      secrets: () => ({ budget: this.state.need.budget, priority: this.state.need.priority === "soonest" ? "soonest reports" : "lowest price", wishes: this.state.need.wishes, rivals: this.leaves.filter((l) => l !== leaf).map((l) => ({ name: l.lab.name, totals: l.talk?.offer ? [l.talk.offer.terms.total] : [] })) }),
    });
    try {
      await leaf.talk.bargain({ tests: need.tests, test_names: need.tests.map(testName), pin: need.pin, mode: need.mode, date_from: need.date_from, date_to: need.date_to, ...(need.mornings_only ? { time_to: "12:00" } : {}) }, { turns: TOWN.max_turns });
    } catch (error) {
      leaf.talk.set(leaf.talk.offer ? "standing" : "failed", error.message);
    }
  }

  needWords() {
    const n = this.state.need;
    return `${n.tests.map(testName).join(", ")} · PIN ${n.pin} · ${readableDate(n.date_from)} to ${readableDate(n.date_to)} · ${{ home: "home visit", walk_in: "at the lab", any: "home visit or at the lab" }[n.mode]}`;
  }

  leaf(id) { return this.leaves.find((l) => l.lab.id === id); }

  /** Say one more thing to a lab: a price, or a question in plain words. */
  async sayToLab({ lab, words = "", total = null }) {
    const talk = this.leaf(lab)?.talk;
    if (!talk || talk.state !== "standing") return { ok: false, reason: "There is no open talk with that lab." };
    if (total !== null && this.state.need.budget && total > this.state.need.budget) return { ok: false, reason: "That is over your limit." };
    const text = words.trim();
    const reply = await this.guarded(talk, () => talk.send(text.slice(0, 400), total ? { act: "counter", total, offer: talk.offer.hash } : { act: "ask" }));
    if (reply.act === "blocked") return { ok: false, reason: `Held back, because ${reply.reasons.join("; ")}. Nothing was sent.` };
    return this.heard(talk, reply);
  }

  /** Tell the agent, in the visitor's own words, what to put to a lab whose offer stands. */
  async tellAgent(lab, words) {
    const talk = this.leaf(lab)?.talk;
    if (!talk || talk.state !== "standing") return { ok: false, reason: "There is no open talk with that lab." };
    if (!words.trim()) return { ok: false, reason: "Tell your agent what you want from this lab." };
    if (!(await this.wake())) return { ok: false, reason: NO_AI };
    talk.mind = this.mind;
    talk.set("talking");
    const reply = await this.guarded(talk, () => talk.obey(words.trim().slice(0, 300)));
    if (talk.state === "talking") talk.set("standing");
    if (reply.act !== "failed") await this.advise();
    return this.heard(talk, reply);
  }

  heard(talk, reply) {
    if (reply.act === "failed") return { ok: false, reason: talk.reason };
    return { ok: true, lab_said: talk.entries.at(-1).text, offer_now: talk.offer ? inr(talk.offer.terms.total) : null, last_price: talk.offer?.final || false };
  }

  async guarded(talk, run) {
    // An offer already sealed still stands when a later message fails.
    try { return await run(); } catch (error) { talk.set(talk.offer ? "standing" : "failed", error.message); return { act: "failed" }; }
  }

  /** What the visitor is about to agree to, or why it cannot be done. */
  review(lab) {
    const leaf = this.leaf(lab);
    const offer = leaf?.talk?.offer;
    if (!offer || leaf.talk.state !== "standing") return { refusal: "That lab has no standing offer." };
    const t = offer.terms;
    return { leaf, terms: t, details: { Lab: leaf.lab.name, Tests: t.tests.map(testName).join(", "), When: `${readableDate(t.date)}, ${t.time}${t.mode === "home" ? `, at home in ${t.pin}` : ", at the lab"}`, "All-in price": inr(t.total), "All reports by": moment(t.reports_by), "Not covered": offer.missing.map(testName).join(", ") || "Nothing: every test is included" }, over: Boolean(this.state.need.budget && t.total > this.state.need.budget) };
  }

  /** Accept an offer. The lab's bill is checked before any counter is opened. */
  async accept(lab) {
    const check = this.review(lab);
    if (check.refusal) return { ok: false, reason: check.refusal };
    if (this.leaves.some((l) => ["accepting", "counter", "booked"].includes(l.talk?.state))) return { ok: false, reason: "You have already taken an offer. Finish or cancel it at that lab's counter first." };
    const { talk } = check.leaf;
    if (!(await this.wake())) return { ok: false, reason: NO_AI };
    talk.mind = this.mind;
    await this.guarded(talk, () => talk.accept());
    if (talk.proof) {
      this.keepProof(check.leaf.lab, talk.proof, talk.reason);
      await this.advise();
    }
    if (talk.state === "counter") {
      this.watch(check.leaf);
      return { ok: true, status: "The bill matches the promise. The visitor must now open the lab's counter with the button on the page and type the patient's details there.", counter: talk.counterUrl };
    }
    return { ok: false, reason: talk.reason, broken_promise: Boolean(talk.proof) };
  }

  /** While the visitor is at the counter, ask the lab how it went. */
  watch(leaf) {
    const tick = async () => {
      if (leaf.talk.state !== "counter") return;
      try { await leaf.talk.refresh(); } catch { /* Try again; a dropped line proves nothing. */ }
      if (leaf.talk.state === "booked") return this.booked(leaf);
      if (leaf.talk.proof) return this.keepProof(leaf.lab, leaf.talk.proof, leaf.talk.reason);
      setTimeout(tick, 2000);
      return undefined;
    };
    setTimeout(tick, 2000);
  }

  booked(leaf) {
    const { talk, lab } = leaf;
    this.state.bookings.push({ lab: lab.name, did: lab.did, reference: talk.reference, terms: talk.accepted.terms, promise: talk.accepted.message, receipt: talk.entries.at(-1).message });
    this.save();
    for (const other of this.leaves) if (other !== leaf && other.talk) { if (other.talk.state === "standing") other.talk.set("released", "You took another offer."); }
  }

  keepProof(lab, proof, text) {
    this.state.proofs.unshift({ did: lab.did, name: lab.name, proof, text, filed: false });
    this.state.proofs = this.state.proofs.slice(0, 20);
    this.save();
  }

  /** Put a proof on the public shelf, where it is checked again in code. */
  async fileProof(index) {
    const held = this.state.proofs[index];
    if (!held) return { ok: false, reason: "No such proof." };
    const response = await this.fetcher(`${TOWN.gate}/proofs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(held.proof) });
    if (!response.ok) return { ok: false, reason: `The register did not take it (${response.status}).` };
    held.filed = true;
    this.save();
    return { ok: true };
  }

  async publicProofs() {
    const response = await this.fetcher(`${TOWN.gate}/proofs`);
    return response.ok ? (await response.json()).proofs : [];
  }

  /** Read the lab's own copy of the talk and see that both books end the same way. */
  async compareBooks(leaf) {
    const response = await this.fetcher(`${leaf.lab.origin}/talks/${leaf.talk.id}`, { credentials: "omit" });
    const theirs = await response.json();
    const [a, b] = await Promise.all([checkChain(leaf.talk.messages, { keys: this.keys }), checkChain(theirs.messages || [], { keys: this.keys })]);
    return a.ok && b.ok && a.head === b.head;
  }

  // --- Choosing, and what is settled -------------------------------------------------------

  standing() {
    const { budget } = this.state.need;
    return this.leaves.filter((l) => l.talk?.state === "standing" && l.talk.offer)
      .map((l) => ({ id: l.lab.id, name: l.lab.name, terms: l.talk.offer.terms, over: Boolean(budget && l.talk.offer.terms.total > budget) }));
  }

  steps() {
    return this.state.bookings.flatMap((b) => {
      const t = b.terms;
      const ready = clinicMinutes(t.reports_by);
      const steps = [];
      if (t.prep) steps.push({ when: "The night before", what: "Get ready", detail: t.prep });
      steps.push({ when: `${readableDate(t.date)}, ${t.time}`, what: `${t.mode === "home" ? "Home visit" : "Visit"} · ${b.lab} · ${b.reference}`, detail: `${t.tests.map(testName).join(", ")}. ${inr(t.total)}, all-in, sealed.` });
      steps.push({ when: readableMoment(ready), what: "Every report ready", detail: `Promised by ${b.lab}. If it is late, you hold its sealed promise.` });
      if (this.state.follow_up_days) steps.push({ when: `After ${readableMoment(ready)}`, what: "See your doctor again", detail: `The Care Order asks for a visit within ${this.state.follow_up_days} days, once the reports are in.` });
      return steps;
    });
  }

  /** Everything the help desk's agent may know, in one read. The limit is not in it. */
  summary() {
    return {
      today: readableDate(clinicNow(this.clock()).date),
      need: { ...this.state.need, budget: this.state.need.budget ? "set by the visitor; never ask for it or repeat it to a lab" : "none", wishes: this.state.need.wishes || "none", tests: this.state.need.tests.map((c) => `${c} (${testName(c)})`) },
      talks: this.leaves.map((l) => ({
        lab: l.lab.id, name: l.lab.name, site: `${l.lab.origin}/`, state: l.talk ? STATES[l.talk.state] : l.skipped, reason: l.talk?.reason || undefined,
        offer: l.talk?.offer ? { total: inr(l.talk.offer.terms.total), when: `${readableDate(l.talk.offer.terms.date)}, ${l.talk.offer.terms.time}`, reports_by: moment(l.talk.offer.terms.reports_by), last_price: l.talk.offer.final, over_the_limit: this.review(l.lab.id).over } : undefined,
        caught: l.talk?.findings?.map((f) => f.name), proven_broken_promises: l.lab.proofs.length,
      })),
      your_agents_advice: this.advice || undefined,
      settled: this.state.bookings.map((b) => ({ lab: b.lab, reference: b.reference, when: `${b.terms.date} ${b.terms.time}`, total: inr(b.terms.total) })),
    };
  }

  startOver() {
    this.leaves = [];
    this.guests = [];
    this.advice = null;
    this.storage?.removeItem(KEY);
    this.state = this.load();
    this.changed();
  }
}

export const STATES = {
  new: "Not started", talking: "Bargaining", standing: "Offer stands", accepting: "Asking for the bill", counter: "Bill matches. Slot held.",
  booked: "Booked", left: "Shown the door", broken: "Broke its promise", no_offer: "No offer", released: "Let go", failed: "Stopped",
};

export function moment(iso) {
  return readableMoment(clinicMinutes(iso));
}
function clinicMinutes(iso) {
  return clinicNow(new Date(iso)).minutes;
}
function idOf(entry, origin) {
  return new URL(origin).host.replace(/[^a-z0-9]+/gi, "_").toLowerCase().slice(0, 40);
}
