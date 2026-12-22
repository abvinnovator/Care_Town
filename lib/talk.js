// My agent's side of one conversation with one lab. The LLM (buyer-mind.js) decides each
// move and writes the words. This file seals and sends them, checks every reply's seal and
// place, keeps the shared book, and turns down any decision that would break the visitor's
// limit or give something private away. The reason goes back to the model.

import { readableDate } from "./time.js";
import { A2AClient, dataOf, makeMessage, textOf, urlOf } from "./a2a.js";
import { GENESIS, checkSeal, makeSigner, messageHash, sealMessage } from "./seal.js";
import { leaks, screen } from "./guard.js";
import { numbersIn } from "./brain.js";
import { testName } from "./codes.js";
import { breaches, makeProof } from "./proof.js";


export class Talk {
  /**
   * :param lab: {id, name, did, origin, url} from meet().
   * :param mind: The visitor's BuyerMind.
   * :param secrets: A function returning {budget, rivals, priority, wishes}, read each turn.
   * :param pause: Waits between messages, so a person can follow. Tests pass a no-op.
   */
  constructor(lab, { mind, keys, secrets = () => ({}), onChange = () => {}, fetcher, pause = () => Promise.resolve() }) {
    Object.assign(this, { lab, mind, keys, secrets, onChange, pause });
    this.id = crypto.randomUUID();
    this.entries = [];
    this.wires = [];
    this.state = "new";
    this.offer = null;
    this.task = null;
    this.proof = null;
    this.reason = "";
    this.signer = null;
    this.client = new A2AClient(lab.url, { fetcher, onWire: (wire) => this.wires.push(wire) });
  }

  get messages() {
    return this.entries.map((e) => e.message);
  }

  set(state, reason = "") {
    this.state = state;
    this.reason = reason;
    this.onChange(this);
  }

  /**
   * Send one message, if the guard lets it out, and take in the reply.
   *
   * :return: The reply's data part, or {act: "blocked", reasons} when it was held back.
   */
  async send(text, data, { why = "" } = {}) {
    // A fresh key for every conversation: two labs cannot tell they met the same visitor.
    this.signer ??= await makeSigner();
    const held = leaks(text, this.secrets(this), this.openAmounts(data?.total));
    if (held.length) {
      this.entries.at(-1)?.notes.push({ kind: "held", text: `Held back a message: ${held.join("; ")}.` });
      this.onChange(this);
      return { act: "blocked", reasons: held };
    }
    const last = this.entries.at(-1);
    const message = await sealMessage(makeMessage({ role: "ROLE_USER", contextId: this.id, text, data }), {
      signer: this.signer, audience: this.lab.did, seq: this.entries.length + 1, prev: last?.hash || GENESIS,
    });
    const mine = { message, hash: await messageHash(message), from: "me", text, data, why, sealed: true, notes: [] };
    this.entries.push(mine);
    this.onChange(this);
    let result;
    try {
      result = await this.client.send(message);
    } catch (error) {
      // The message never reached the lab's book, so it leaves ours too.
      this.entries.pop();
      throw error;
    }
    const reply = result.task ? result.task.status?.message : result.message;
    if (result.task) this.task = { id: result.task.id, state: result.task.status.state };
    await this.pause(textOf(reply));
    return this.take(reply);
  }

  /** Take in one message from the lab: seal, place in the chain, then the guard. */
  async take(message) {
    const last = this.entries.at(-1);
    const seal = await checkSeal(message, { keys: this.keys, signer: this.lab.did, audience: this.signer.did });
    if (!seal.ok || seal.seal.seq !== this.entries.length + 1 || seal.seal.prev !== last.hash || message.contextId !== this.id) {
      this.set("left", `My agent left: ${seal.ok ? "a message does not follow the one before it" : seal.reason}`);
      return { act: "broken_seal" };
    }
    const heard = screen(textOf(message));
    const data = dataOf(message) || {};
    const entry = { message, hash: seal.hash, from: "lab", text: heard.text, data, sealed: true, notes: heard.findings.map((f) => ({ kind: "caught", ...f, text: `${f.name}: “${f.evidence}”` })) };
    this.entries.push(entry);
    this.findings = [...(this.findings || []), ...heard.findings];
    if (data.act === "offer" && this.sane(data.offer)) {
      this.offer = { terms: data.offer, hash: seal.hash, final: Boolean(data.final), message, missing: Array.isArray(data.missing) ? data.missing : this.offer?.missing || [] };
    }
    if (data.act === "bill" || data.act === "receipt") this.compare(entry);
    this.onChange(this);
    return data;
  }

  /** An offer must be for what was asked, with a sensible price and dates. */
  sane(o) {
    return Boolean(o) && Number.isInteger(o.total) && o.total > 0 && o.all_in === true && /^\d{4}-\d\d-\d\d$/.test(o.date) && /^\d\d:\d\d$/.test(o.time)
      && !Number.isNaN(Date.parse(o.reports_by)) && Array.isArray(o.tests) && o.tests.length > 0 && o.tests.every((t) => this.need.tests.includes(t));
  }

  compare(entry) {
    const { promise, terms } = entry.data;
    const found = promise === this.accepted?.hash ? breaches(this.accepted.terms, terms) : [{ term: "offer", text: "It names an offer I did not accept." }];
    if (!found.length) {
      entry.notes.push({ kind: "kept", text: entry.data.act === "bill" ? "The bill matches the promise, to the rupee." : "The receipt matches the promise." });
      return;
    }
    entry.notes.push(...found.map((b) => ({ kind: "broken", text: b.text })));
    if (promise === this.accepted?.hash) this.proof = makeProof(this.accepted.message, entry.message);
    this.set("broken", found[0].text);
  }

  // --- Deciding, one turn at a time --------------------------------------------------------

  /** What my agent's model decides from. Only its "say" and "total" can ever leave. */
  facts(extra = {}) {
    const { budget, rivals = [], priority, wishes } = this.secrets(this);
    const n = this.need;
    const t = this.offer?.terms;
    return {
      patient_needs: { tests: n.tests.map(testName), how: { home: `home visit in PIN ${n.pin}`, walk_in: "at the lab", any: `home visit in PIN ${n.pin}, or at the lab` }[n.mode], first_day: readableDate(n.date_from), last_day: readableDate(n.date_to) },
      private: { limit: budget || "none", priority, wishes: wishes || "none", other_offers: rivals.flatMap((r) => r.totals.map((total) => ({ total }))) },
      standing_offer: t ? { total: t.total, when: `${readableDate(t.date)}, ${t.time}`, how: t.mode === "home" ? "home visit" : "at the lab", all_reports_by: t.reports_by, lab_says_final: this.offer.final, tests_not_done: this.offer.missing.map(testName) } : null,
      caught_by_filter: (this.findings || []).map((f) => `${f.name}: ${f.evidence}`),
      conversation: this.entries.slice(-10).map((e) => `${e.from === "me" ? "You" : "Lab"}: ${e.text.slice(0, 600)}`),
      ...extra,
    };
  }

  /** Why some words may not leave; "" when they may. The visitor sees what was held back. */
  problemSaying(d) {
    if (typeof d.say !== "string" || !d.say.trim() || d.say.length > 600) return "say must hold one to three short sentences.";
    const held = leaks(d.say, this.secrets(this), this.openAmounts(d.total));
    if (!held.length) return "";
    this.note({ kind: "held", text: `Stopped my agent from sending something: ${held.join("; ")}.` });
    return `say cannot be sent: ${held.join("; ")}.`;
  }

  problem(d, moves) {
    if (!moves.includes(d.move)) return `move must be one of ${moves.join(", ")}.`;
    if (d.move === "leave") return "";
    if (d.move === "settle") return this.offer ? "" : "There is no standing offer to settle on.";
    if (d.move === "counter") {
      if (!this.offer) return "There is no offer to counter yet. Use say.";
      if (!Number.isInteger(d.total) || d.total < 1) return "total must be whole rupees.";
      if (d.total >= this.offer.terms.total) return `total must be below the standing offer, ${this.offer.terms.total}.`;
      const { budget } = this.secrets(this);
      if (budget && d.total > budget) return "total is above the patient's limit.";
      if (!numbersIn(d.say).includes(d.total)) return `say must name your price, ${d.total}.`;
    }
    return this.problemSaying(d);
  }

  openAmounts(total) {
    return [this.offer?.terms.total, total].filter(Number.isInteger);
  }

  note(note) {
    const entry = this.entries.at(-1);
    if (entry) entry.notes.push(note);
    this.onChange(this);
  }

  /** Mark tricks my agent's model named, but only where its quote is really in the message. */
  mark(tricks) {
    const entry = this.entries.at(-1);
    if (entry?.from !== "lab" || !Array.isArray(tricks)) return;
    const flat = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    for (const t of tricks.slice(0, 4)) {
      const quote = flat(t?.quote);
      if (quote.length < 6 || typeof t.what !== "string" || !flat(entry.text).includes(quote)) continue;
      const finding = { id: "judged", name: t.what.slice(0, 60), evidence: String(t.quote).slice(0, 200) };
      this.findings.push(finding);
      entry.notes.push({ kind: "caught", ...finding, text: `${finding.name}: “${finding.evidence}”` });
    }
  }

  async deliver(d) {
    const data = d.move === "counter" ? { act: "counter", total: d.total, offer: this.offer.hash } : { act: "ask" };
    return this.send(d.say.trim(), data, { why: d.why });
  }

  /** Talk until the model settles or leaves. :param turns: The most messages it may send. */
  async bargain(need, { turns = 6 } = {}) {
    this.need = need;
    this.set("talking");
    const first = await this.mind.open(this.facts(), (d) => this.problemSaying(d));
    const { test_names: _names, ...codes } = need;
    await this.send(first.say.trim(), { act: "request", need: codes }, { why: first.why });
    for (let left = turns - 1; this.state === "talking"; left -= 1) {
      const moves = left > 0 ? ["counter", "say", "settle", "leave"] : ["settle", "leave"];
      const d = await this.mind.next(this.facts({ messages_left: Math.max(left, 0), moves_allowed: moves }), (x) => this.problem(x, moves));
      this.mark(d.tricks);
      this.why = String(d.why || "").slice(0, 300);
      if (d.move === "settle") this.set("standing");
      else if (d.move === "leave") { this.offer = null; this.set("left", this.why || "My agent ended this talk."); }
      else await this.deliver(d);
    }
  }

  /** Put the visitor's own instruction to the lab, in the agent's words. */
  async obey(patientSays) {
    const moves = ["counter", "say"];
    const d = await this.mind.obey(this.facts({ patient_says: patientSays }), (x) => this.problem(x, moves));
    return this.deliver(d);
  }

  /** Accept the standing offer. The lab must seal its bill before any counter is opened. */
  async accept() {
    if (!this.offer) return { act: "refused", reason: "There is no offer to accept." };
    this.accepted = { ...this.offer };
    this.set("accepting");
    const { terms, hash } = this.accepted;
    const words = await this.mind.accept(this.facts(), (d) => this.problemSaying(d) || (numbersIn(d.say).includes(terms.total) ? "" : `say must name the total, ${terms.total}.`));
    const reply = await this.send(words.say.trim(), { act: "accept", promise: hash, total: terms.total }, { why: words.why });
    if (this.state === "broken" || this.state === "left") return reply;
    if (reply.act === "bill") {
      const url = urlOf(this.entries.at(-1).message);
      // The counter must be on the lab's own domain, the one whose key sealed the bill.
      if (!url || new URL(url).origin !== this.lab.origin) this.set("left", "My agent left: the counter is not on the lab's own site.");
      else { this.counterUrl = url; this.set("counter"); }
    } else {
      this.set("no_offer", reply.reason || "The lab did not hold the slot.");
    }
    return reply;
  }

  /** Look for what happened at the counter: a receipt, or a cancelled booking. */
  async refresh() {
    if (!this.task || this.state !== "counter") return;
    const task = await this.client.getTask(this.task.id);
    if (task.status.state === this.task.state) return;
    this.task.state = task.status.state;
    const data = await this.take(task.status.message);
    if (data.act === "receipt" && this.state !== "broken") {
      this.reference = data.reference;
      this.set("booked");
    } else if (this.state === "counter") {
      this.set("no_offer", "Closed at the counter. Nothing was booked.");
    }
  }
}
