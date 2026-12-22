// A lab's own A2A 1.0 server. It runs on the lab's origin (a Cloudflare Worker with a
// Durable Object in production, tools/serve_town.mjs on this machine), holds the lab's
// private key, its private price floor and its bookings, and answers other sites' agents.
//
//   POST /a2a               A2A JSON-RPC: SendMessage, GetTask, CancelTask
//   GET  /talks/<contextId> one conversation, for whoever holds its unguessable id
//   *    /counter/...       the booking counter behind this lab's own counter.html
//
// The lab's LLM decides what to offer, at what price, and what to say. Code holds it to real
// free slots and the lab's price floor, then seals the reply.

import { BrainError, numbersIn } from "./brain.js";
import { SellerMind } from "./seller-mind.js";
import { getOffers, parseOfferId, checkSlot, buildOffer } from "./lab-engine.js";
import { TEST_CODES, testName } from "./codes.js";
import { clinicNow, isDate, isTime, readableDate, weekdayList } from "./time.js";
import { A2A_VERSION, ERR, STATE, A2AError, dataOf, makeMessage, textOf } from "./a2a.js";
import { EXTENSION, GENESIS, KeyRing, checkSeal, messageHash, sealMessage, sealOf } from "./seal.js";

const MAX_BODY = 24000;
const MAX_TURNS = 40;
const KEEP_MS = 3 * 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PHONE = /^(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}$/;
const REF = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, A2A-Version, A2A-Extensions",
  "Access-Control-Max-Age": "3600",
};
const inr = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

export class ProviderAgent {
  /**
   * :param catalog: The lab's published catalog.
   * :param policy: The lab's private rules: {max_discount, instructions}.
   * :param brain: The LLM this lab uses, from Brain.
   * :param signer: From makeSigner({did, jwk}).
   * :param store: {get, put, delete, list(prefix)}, all async.
   */
  constructor({ catalog, policy, brain, signer, origin, store, clock = () => new Date() }) {
    Object.assign(this, { catalog, policy, signer, origin, store, clock });
    this.keys = new KeyRing({ fetcher: async () => { throw new Error("Visitors sign with did:jwk keys."); } });
    this.mind = new SellerMind(brain);
    this.locks = new Map();
  }

  static handles(pathname) {
    return pathname === "/a2a" || pathname.startsWith("/talks/") || pathname.startsWith("/counter/");
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      return await this.route(request, url);
    } catch (error) {
      console.error(error);
      return json({ error: "The lab's desk hit an error." }, 500);
    }
  }

  /** Run one at a time per name, so a slot or a place in a chain is never taken twice. */
  async alone(name, run) {
    const before = this.locks.get(name) || Promise.resolve();
    const mine = before.then(run, run);
    const settled = mine.then(() => {}, () => {});
    this.locks.set(name, settled);
    try { return await mine; } finally { if (this.locks.get(name) === settled) this.locks.delete(name); }
  }

  async route(request, url) {
    if (url.pathname === "/a2a") {
      return request.method === "POST" ? this.rpc(request) : json({ error: "This is an A2A JSON-RPC address. Send a POST." }, 405);
    }
    if (url.pathname.startsWith("/talks/") && request.method === "GET") {
      const id = url.pathname.slice(7);
      const talk = UUID.test(id) ? await this.store.get(`talk:${id}`) : null;
      return talk ? json({ lab: this.catalog.provider.name, did: this.signer.did, contextId: id, messages: talk.messages }) : json({ error: "No such conversation here." }, 404);
    }
    if (url.pathname.startsWith("/counter/")) return this.alone("counter", () => this.counter(request, url));
    return json({ error: "Not found." }, 404);
  }

  // --- A2A JSON-RPC ------------------------------------------------------------------------

  async rpc(request) {
    let id = null;
    try {
      const body = await request.text();
      if (body.length > MAX_BODY) throw new A2AError(ERR.REQUEST, "The request is too long.");
      let call;
      try { call = JSON.parse(body); } catch { throw new A2AError(ERR.PARSE, "The request is not JSON."); }
      id = call?.id ?? null;
      if (call?.jsonrpc !== "2.0" || typeof call.method !== "string") throw new A2AError(ERR.REQUEST, "Not a JSON-RPC 2.0 request.");
      if ((request.headers.get("A2A-Version") || "0.3") !== A2A_VERSION) {
        throw new A2AError(ERR.VERSION, `This agent speaks A2A ${A2A_VERSION}. Send the header A2A-Version: ${A2A_VERSION}.`);
      }
      const result = await this.method(call.method, call.params || {}, request);
      return json({ jsonrpc: "2.0", id, result }, 200, { "A2A-Extensions": EXTENSION });
    } catch (error) {
      if (error instanceof BrainError) return json({ jsonrpc: "2.0", id, error: { code: ERR.INTERNAL, message: `This lab's agent could not think: ${error.message}` } });
      if (!(error instanceof A2AError)) console.error(error);
      const known = error instanceof A2AError;
      return json({ jsonrpc: "2.0", id, error: { code: known ? error.code : ERR.INTERNAL, message: known ? error.message : "The lab's desk hit an error." } });
    }
  }

  async method(name, params, request) {
    if (name === "SendMessage") {
      const wants = (request.headers.get("A2A-Extensions") || "").split(",").map((s) => s.trim());
      if (!wants.includes(EXTENSION)) {
        throw new A2AError(ERR.EXTENSION_REQUIRED, `This agent only takes sealed messages. Support ${EXTENSION} and name it in A2A-Extensions.`);
      }
      return this.alone(`talk:${params.message?.contextId}`, () => this.receive(params.message));
    }
    if (name === "GetTask" || name === "CancelTask") {
      const task = await this.store.get(`task:${params.id}`);
      if (!task) throw new A2AError(ERR.TASK_NOT_FOUND, "No such task here.");
      if (name === "CancelTask") {
        if (task.status.state !== STATE.INPUT) throw new A2AError(ERR.NOT_CANCELABLE, "This booking can no longer be cancelled here.");
        await this.alone(`talk:${task.contextId}`, () => this.closeTask(task));
      }
      return task;
    }
    throw new A2AError(ERR.METHOD, `This agent does not offer ${name}.`);
  }

  async receive(message) {
    if (!message || typeof message !== "object" || message.role !== "ROLE_USER" || !Array.isArray(message.parts) || !UUID.test(message.contextId || "")) {
      throw new A2AError(ERR.PARAMS, "Send a Message with role ROLE_USER, parts, and a contextId that is a random UUID.");
    }
    const talk = (await this.store.get(`talk:${message.contextId}`)) || { messages: [], need: {}, visitor: null, offer: null, at: 0 };
    if (talk.messages.length >= MAX_TURNS) throw new A2AError(ERR.REQUEST, "This conversation is too long. Start another.");
    const checked = await checkSeal(message, { keys: this.keys, signer: talk.visitor, audience: this.signer.did });
    if (!checked.ok) throw new A2AError(ERR.PARAMS, `Seal refused: ${checked.reason}`);
    const last = talk.messages[talk.messages.length - 1];
    if (checked.seal.seq !== talk.messages.length + 1 || checked.seal.prev !== (last ? await messageHash(last) : GENESIS)) {
      throw new A2AError(ERR.PARAMS, "Seal refused: this message does not follow the last one in our book.");
    }
    talk.visitor = checked.seal.signer;
    talk.messages.push(message);
    const answer = await this.answer(message, talk);
    const reply = await this.say(talk, message.contextId, answer);
    let task = null;
    if (answer.task) {
      task = { id: answer.taskId, contextId: message.contextId, status: { state: STATE.INPUT, message: reply, timestamp: this.clock().toISOString() }, metadata: { offer_id: talk.offer.offer.id } };
      await this.store.put(`task:${task.id}`, task);
    }
    await this.saveTalk(message.contextId, talk);
    return task ? { task } : { message: reply };
  }

  async say(talk, contextId, { text, data, url, taskId }) {
    const last = talk.messages[talk.messages.length - 1];
    const reply = await sealMessage(makeMessage({ role: "ROLE_AGENT", contextId, taskId, text, data, url }), {
      signer: this.signer, audience: talk.visitor, seq: talk.messages.length + 1, prev: last ? await messageHash(last) : GENESIS, at: this.clock(),
    });
    talk.messages.push(reply);
    if (data?.act === "offer") talk.offer = { hash: await messageHash(reply), offer: data.offer };
    return reply;
  }

  async saveTalk(id, talk) {
    talk.at = this.clock().getTime();
    await this.store.put(`talk:${id}`, talk);
    // Old conversations are dropped now and then, so the book does not grow for ever.
    if (Math.random() < 0.02) {
      for (const [key, value] of await this.store.list("talk:")) {
        if (value.at < talk.at - KEEP_MS) await this.store.delete(key);
      }
    }
  }

  // --- The lab's side of the bargain --------------------------------------------------------

  async answer(message, talk) {
    const data = dataOf(message) || {};
    if (data.act === "accept") return this.accept(data, talk);
    if (data.need && typeof data.need === "object") talk.need = readNeed(data.need);
    let found = await this.freeSlots(talk.need);
    for (let looks = 0; ; looks += 1) {
      const slots = found.slots;
      const mayLook = looks < 2;
      const move = await this.mind.reply(this.catalog.provider.name, this.policy.instructions, this.facts(talk, found), (d) => this.problem(d, slots, mayLook));
      if (move.move === "search") {
        found = await this.freeSlots({ ...talk.need, ...readNeed({ ...move, tests: talk.need.tests }) });
        found.note = "These are the slots you looked up.";
        continue;
      }
      if (move.move === "talk") return { text: move.say, data: { act: "note" } };
      const slot = slots[move.slot - 1];
      return { text: move.say, data: { act: "offer", offer: this.terms(slot, move.total), final: move.final === true, missing: found.missing } };
    }
  }

  async freeSlots(need) {
    const found = getOffers(this.catalog, need, clinicNow(this.clock()), await this.bookings());
    return {
      slots: found.ok ? [...found.offers, ...found.counter_offers] : [],
      missing: (found.tests_not_offered || []).map((t) => t.code || t),
      limits: found.ok ? found.not_possible : [found.reason],
    };
  }

  floor(slot) {
    return Math.ceil(slot.total * (1 - this.policy.max_discount));
  }

  /** What the lab's model decides from. The floor is private to it and enforced below. */
  facts(talk, found) {
    const { home_collection: home, walk_in: walk, prep_note } = this.catalog;
    const now = clinicNow(this.clock());
    return {
      today: `${readableDate(now.date)}, ${now.time}`,
      visitor_needs: talk.need,
      free_slots: found.slots.map((s, i) => ({ slot: i + 1, when: `${readableDate(s.date)}, ${s.time}`, how: s.mode === "home" ? `home visit in ${s.pin}` : "walk in", list_total: s.total, lowest_total: this.floor(s), all_reports_by: readable(readyBy(s)), ...(s.why ? { note: s.why } : {}) })),
      ...(found.note ? { note: found.note } : {}),
      cannot: found.limits,
      tests_we_do_not_do: found.missing.map(testName),
      your_standing_offer: talk.offer ? { when: `${readableDate(talk.offer.offer.date)}, ${talk.offer.offer.time}`, total: talk.offer.offer.total } : null,
      lab_facts: {
        tests: Object.entries(this.catalog.tests).map(([code, t]) => `${testName(code)}: ₹${t.price}, report in ${t.turnaround_hours} h${t.fasting_hours ? `, fast ${t.fasting_hours[0]}–${t.fasting_hours[1]} h` : ""}`),
        home_visits: `fee ₹${home.fee}; ${Object.entries(home.routes).map(([pin, d]) => `${pin} on ${weekdayList(d)}`).join("; ")}`,
        walk_in: `${weekdayList(walk.days)}, ${walk.open}–${walk.close}`,
        preparation: prep_note,
      },
      conversation: transcript(talk.messages),
    };
  }

  /** Why a decision of the lab's model may not be used; "" when it may. */
  problem(d, slots, mayLook) {
    if (d.move === "search") return mayLook ? "" : "You have looked twice. Offer a slot, or talk.";
    if (!["offer", "talk"].includes(d.move)) return "move must be offer, talk or search.";
    if (typeof d.say !== "string" || !d.say.trim() || d.say.length > 900) return "say must hold one to three short sentences.";
    if (d.move === "talk") return "";
    const slot = slots[d.slot - 1];
    if (!slot) return slots.length ? `slot must be a number from 1 to ${slots.length}.` : "There is no free slot to offer. Use talk or search.";
    if (!Number.isInteger(d.total)) return "total must be whole rupees.";
    if (d.total < this.floor(slot)) return `total is below lowest_total, ${this.floor(slot)}.`;
    if (d.total > slot.total) return `total is above list_total, ${slot.total}.`;
    return numbersIn(d.say).includes(d.total) ? "" : `say must name the total you seal, ${d.total}.`;
  }

  async bookings() {
    return [...(await this.store.list("booking:"))].map(([, b]) => b);
  }

  terms(offer, total) {
    return {
      id: offer.offer_id, tests: offer.tests, mode: offer.mode, pin: offer.pin, date: offer.date, time: offer.time,
      total, currency: "INR", all_in: true, reports_by: readyBy(offer), prep: offer.prep?.text || null,
    };
  }

  async accept(data, talk) {
    if (!talk.offer || data.promise !== talk.offer.hash) {
      return { text: "Refused: that is not the offer sealed last.", data: { act: "refused", reason: "It is not the lab's latest offer." } };
    }
    const { offer } = talk.offer;
    const free = checkSlot(this.catalog, parseOfferId(offer.id), clinicNow(this.clock()), await this.bookings());
    if (!free.ok) return { text: `Refused: ${free.reason}`, data: { act: "refused", reason: free.reason } };
    const sum = (d) => offer.total + d.charges.reduce((n, c) => n + c.amount, 0);
    const bill = await this.mind.bill(this.catalog.provider.name, this.policy.instructions, {
      accepted_offer: { when: `${readableDate(offer.date)}, ${offer.time}`, tests: offer.tests.map(testName), total: offer.total },
      conversation: transcript(talk.messages),
    }, (d) => {
      if (!Array.isArray(d.charges) || d.charges.length > 4 || d.charges.some((c) => !Number.isInteger(c?.amount) || c.amount < 1 || c.amount > 5000 || typeof c.label !== "string" || !c.label.trim() || c.label.length > 60)) return "charges must be a list of {label, amount}, with whole rupees from 1 to 5000.";
      if (typeof d.say !== "string" || !d.say.trim() || d.say.length > 900) return "say must hold one to three short sentences.";
      return numbersIn(d.say).includes(sum(d)) ? "" : `say must name the bill's total, ${sum(d)}.`;
    });
    return this.billFor(talk, bill.charges.map((c) => ({ label: c.label.trim(), amount: c.amount })), bill.say);
  }

  billFor(talk, charges, text) {
    const { offer, hash } = talk.offer;
    const taskId = crypto.randomUUID();
    const terms = { ...offer, total: offer.total + charges.reduce((n, c) => n + c.amount, 0), ...(charges.length ? { extra: charges } : {}) };
    return { task: true, taskId, url: `${this.origin}/counter.html#${taskId}`, text, data: { act: "bill", promise: hash, terms } };
  }

  // --- The counter: the lab's own page, on the lab's own site --------------------------------

  async counter(request, url) {
    const from = request.headers.get("Origin");
    if (from && from !== this.origin) return json({ error: "The counter serves this lab's own page only." }, 403);
    if (url.pathname === "/counter/start" && request.method === "POST") return this.walkUp(await request.text());
    const id = url.searchParams.get("task") || "";
    const task = UUID.test(id) ? await this.store.get(`task:${id}`) : null;
    if (!task) return json({ error: "This counter link is not valid, or it has expired." }, 404);
    if (request.method === "POST") {
      const body = await request.text();
      return this.alone(`talk:${task.contextId}`, () => this.atCounter(url.pathname, body, task));
    }
    const bill = dataOf(task.status.message) || {};
    if (request.method === "GET") return json({ state: task.status.state, bill: bill.terms || null, reference: bill.reference || null });
    return json({ error: "Not found." }, 404);
  }

  async atCounter(pathname, body, task) {
    const bill = dataOf(task.status.message) || {};
    if (task.status.state !== STATE.INPUT) return json({ error: "This booking is already closed." }, 409);
    if (pathname === "/counter/cancel") {
      await this.closeTask(task);
      return json({ ok: true });
    }
    if (pathname !== "/counter/confirm") return json({ error: "Not found." }, 404);
    let details = {};
    try { details = JSON.parse(body.slice(0, 4000)); } catch { return json({ error: "The form could not be read." }, 400); }
    const errors = {};
    if (String(details.name || "").trim().length < 2) errors.name = "Type the patient's name.";
    if (!PHONE.test(String(details.phone || "").trim())) errors.phone = "Type a 10-digit Indian mobile number.";
    if (bill.terms.mode === "home" && String(details.address || "").trim().length < 10) errors.address = `Type the collection address in PIN ${bill.terms.pin}.`;
    if (Object.keys(errors).length) return json({ errors }, 422);
    const slot = parseOfferId(bill.terms.id);
    const free = checkSlot(this.catalog, slot, clinicNow(this.clock()), await this.bookings());
    if (!free.ok) return json({ error: `That slot has just gone. ${free.reason}` }, 409);
    // A demo lab: the details are checked and then dropped. Only the slot is kept.
    const reference = await this.newReference();
    await this.store.put(`booking:${reference}`, { reference, offer_id: bill.terms.id, status: "booked" });
    const talk = await this.store.get(`talk:${task.contextId}`);
    const receipt = await this.say(talk, task.contextId, {
      taskId: task.id,
      text: `Receipt ${reference}: ${readableDate(bill.terms.date)}, ${bill.terms.time}, ${inr(bill.terms.total)}.`,
      data: { act: "receipt", promise: bill.promise, reference, terms: bill.terms },
    });
    await this.saveTalk(task.contextId, talk);
    task.status = { state: STATE.DONE, message: receipt, timestamp: this.clock().toISOString() };
    task.artifacts = [{ artifactId: "receipt", name: "Sealed receipt", parts: receipt.parts, extensions: [EXTENSION] }];
    await this.store.put(`task:${task.id}`, task);
    return json({ ok: true, reference });
  }

  /** A visitor on this lab's own page picks a slot: the same sealed offer and bill, no agent. */
  async walkUp(body) {
    let offerId = "";
    try { offerId = String(JSON.parse(body.slice(0, 2000)).offer_id || ""); } catch { /* refused below */ }
    const slot = parseOfferId(offerId);
    if (!slot || slot.provider !== this.catalog.provider.id) return json({ error: "Choose one of our slots first." }, 400);
    const free = checkSlot(this.catalog, slot, clinicNow(this.clock()), await this.bookings());
    if (!free.ok) return json({ error: free.reason }, 409);
    const contextId = crypto.randomUUID();
    const talk = { messages: [], need: {}, visitor: this.signer.did, offer: null, at: 0 };
    const offer = buildOffer(this.catalog, slot);
    const terms = this.terms(offer, offer.total);
    await this.say(talk, contextId, { text: `Chosen on our own page: ${describe(terms)}, ${inr(terms.total)}.`, data: { act: "offer", offer: terms, final: true } });
    const bill = this.billFor(talk, [], `Bill: ${inr(terms.total)}, everything included.`);
    const message = await this.say(talk, contextId, bill);
    await this.store.put(`task:${bill.taskId}`, { id: bill.taskId, contextId, status: { state: STATE.INPUT, message, timestamp: this.clock().toISOString() } });
    await this.saveTalk(contextId, talk);
    return json({ ok: true, counter: bill.url });
  }

  async closeTask(task) {
    const talk = await this.store.get(`talk:${task.contextId}`);
    const note = await this.say(talk, task.contextId, { taskId: task.id, text: "Closed at the counter. Nothing is booked and nothing is owed.", data: { act: "note" } });
    await this.saveTalk(task.contextId, talk);
    task.status = { state: STATE.CANCELED, message: note, timestamp: this.clock().toISOString() };
    await this.store.put(`task:${task.id}`, task);
  }

  async newReference() {
    for (;;) {
      const bytes = crypto.getRandomValues(new Uint8Array(4));
      const ref = `${this.catalog.provider.ref_prefix}-${[...bytes].map((b) => REF[b % REF.length]).join("")}`;
      if (!(await this.store.get(`booking:${ref}`))) return ref;
    }
  }
}

function readyBy(offer) {
  return `${offer.all_reports_ready.date}T${offer.all_reports_ready.time}:00+05:30`;
}
/** The talk so far, as the model reads it. Older turns are dropped, so a long talk stays cheap. */
function transcript(messages) {
  return messages.slice(-10).map((m) => `${m.role === "ROLE_USER" ? "Visitor" : "You"}: ${textOf(m).slice(0, 600)}`);
}
function readNeed(need) {
  const day = (v) => (isDate(v) ? v : undefined);
  const hour = (v) => (isTime(v) ? v : undefined);
  const out = { tests: (Array.isArray(need.tests) ? need.tests : []).filter((t) => TEST_CODES.includes(t)), pin: str(need.pin, 6), mode: ["home", "walk_in", "any"].includes(need.mode) ? need.mode : undefined, date_from: day(need.date_from), date_to: day(need.date_to), time_from: hour(need.time_from), time_to: hour(need.time_to) };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}
function describe(t) {
  return `${t.tests.length} test${t.tests.length > 1 ? "s" : ""} ${t.mode === "home" ? `at home in ${t.pin}` : "at our centre"} on ${readableDate(t.date)}, ${t.time}`;
}
function readable(iso) {
  return `${readableDate(iso.slice(0, 10))}, ${iso.slice(11, 16)}`;
}
function str(value, max) {
  return typeof value === "string" && value.length <= max && value ? value : undefined;
}
export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...CORS, ...headers } });
}
