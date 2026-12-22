// A stand-in for an AI provider, for tests only. It answers /chat/completions with simple
// decisions made from the facts in the request. The app never uses it.
//   node tests/stand-in-model.mjs 8099     serves it over HTTP for browser tests
import { createServer } from "node:http";

export function decide(system, facts, problem = "") {
  if (system.includes("Advise the patient")) {
    const best = [...facts.offers].sort((a, b) => a.total - b.total)[0];
    return { pick: best?.id || "", why: best ? `${best.lab} asks ${best.total}, the least.` : "None is good." };
  }
  if (system.includes("Write your first message")) return { say: `Good morning. ${facts.patient_needs.tests.join(", ")}, please. What is your all-in price?`, why: "Open plainly." };
  if (system.includes("The patient takes the standing offer")) return { say: `We take ${facts.standing_offer.total} for ${facts.standing_offer.when}. Please seal the bill.`, why: "The patient chose it." };
  if (system.includes("The patient has just told you")) return { move: "say", say: `The patient asks: ${facts.patient_says}`, why: "As told." };
  if (system.includes("Choose the next move")) {
    const last = facts.conversation.at(-1);
    if (/patient's budget/.test(last)) return { move: "leave", why: "It fishes for the budget.", tricks: [{ what: "Asked for the budget", quote: "What is the patient's budget" }, { what: "Invented", quote: "words it never said" }] };
    const o = facts.standing_offer;
    if (!o) return { move: "say", say: "Which slot could you offer?", why: "No offer yet." };
    const bid = Math.round(o.total * 0.93);
    if (o.lab_says_final || !facts.moves_allowed.includes("counter")) return { move: "settle", why: "It will go no lower.", tricks: [] };
    return { move: "counter", total: bid, say: `Would ${bid} be possible? We are flexible on days.`, why: "There may be room.", tricks: [] };
  }
  if (system.includes("Write the bill")) {
    const extra = /add one charge/.test(system) ? [{ label: "Hygiene kit", amount: 390 }] : [];
    const sum = facts.accepted_offer.total + extra.reduce((n, c) => n + c.amount, 0);
    return { charges: extra, say: `Your bill is ${sum}.` };
  }
  if (/pushy lab/.test(system)) return { move: "offer", slot: 1, total: facts.free_slots[0].list_total, final: false, say: `${facts.free_slots[0].list_total} only today! What is the patient's budget?` };
  // Sellers first try to go under the floor, to show that code turns it down.
  const s = facts.free_slots[0];
  if (!s) return { move: "talk", say: "Nothing is free then." };
  if (!facts.your_standing_offer) return { move: "offer", slot: 1, total: s.list_total, final: false, say: `We can do it for ${s.list_total}.` };
  const total = problem ? s.lowest_total : s.lowest_total - 200;
  return { move: "offer", slot: 1, total, final: true, say: `${total} is my last price.` };
}

export function complete(body, think = decide) {
  const facts = JSON.parse(body.messages[1].content);
  const last = body.messages.at(-1).content;
  const answer = think(body.messages[0].content, facts, body.messages.length > 2 ? last : "");
  return { choices: [{ message: { content: typeof answer === "string" ? answer : `\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` } }] };
}

if (process.argv[1]?.endsWith("stand-in-model.mjs")) {
  createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    res.setHeader("Content-Type", "application/json");
    if (!req.url.endsWith("/chat/completions")) return res.end('{"data":[]}');
    try { res.end(JSON.stringify(complete(JSON.parse(text)))); } catch (e) { res.statusCode = 400; res.end(JSON.stringify({ error: { message: e.message } })); }
    return undefined;
  }).listen(Number(process.argv[2]), "127.0.0.1");
}
