// The proofs page: the public shelf, the visitor's own proofs, and a checker that runs
// entirely in this browser.
import { TOWN } from "./town-data.js";
import { KeyRing } from "./lib/seal.js";
import { dataOf } from "./lib/a2a.js";
import { checkProof } from "./lib/proof.js";
import { el, short } from "./lib/talk-view.js";

const $ = (s) => document.querySelector(s);
const inr = (n) => `₹${Number(n).toLocaleString("en-IN")}`;
const keys = new KeyRing();
let run = 0;

async function check() {
  const mine = ++run;
  const text = $("#proof-box").value.trim();
  if (!text) { $("#proof-steps").replaceChildren(); $("#versus").hidden = true; return; }
  let proof = null;
  let result;
  try {
    proof = JSON.parse(text);
    result = await checkProof(proof, { keys });
  } catch {
    result = { ok: false, steps: [{ name: "It can be read", ok: false, detail: "This is not valid JSON." }], breaches: [] };
  }
  if (mine !== run) return;
  $("#proof-steps").replaceChildren(
    ...result.steps.map((s) => el("li", { class: s.ok ? "" : "bad" }, el("span", { "aria-hidden": "true" }, s.ok ? "✓" : "✗"), el("div", {}, s.name, el("small", {}, s.detail.replace(/did:web:\S+/g, short))))),
    el("li", { class: result.ok ? "" : "bad" }, el("span", {}, ""), el("strong", {}, result.ok ? `Proven. ${short(result.did)} broke its promise.` : "Not proven. This shows nothing about anyone.")));
  const promise = dataOf(proof?.promised)?.offer;
  const later = dataOf(proof?.delivered)?.terms;
  const box = $("#versus");
  box.hidden = !(promise && later);
  if (!box.hidden) {
    const side = (title, t, worse, words) => el("div", {}, el("h3", {}, title), el("p", { class: `figure${worse ? " worse" : ""}` }, inr(t.total)), el("p", {}, `“${words}”`), ...(t.extra || []).map((x) => el("p", { class: "worse" }, `${x.label}: ${inr(x.amount)}`)));
    const words = (m) => m.parts.find((p) => p.text)?.text || "";
    box.replaceChildren(side("What it promised", promise, false, words(proof.promised)), side("What it asked for later", later, later.total > promise.total, words(proof.delivered)));
  }
}

function show(proof) {
  $("#proof-box").value = JSON.stringify(proof, null, 2);
  check();
  $("#check").scrollIntoView({ block: "start" });
}

async function start() {
  let own = [];
  try { own = JSON.parse(localStorage.getItem("pakka:v1") || "{}").proofs || []; } catch { /* No saved book. */ }
  let shelf = [];
  let line = "";
  try {
    const response = await fetch(`${TOWN.gate}/proofs`);
    shelf = (await response.json()).proofs;
  } catch { line = "The public shelf did not answer. You can still check a proof below."; }
  const rows = [
    ...own.map((p) => ({ title: p.name, detail: `${p.text} In your own book${p.filed ? ", and on the shelf" : ""}.`, proof: p.proof })),
    ...shelf.filter((s) => !own.some((o) => JSON.stringify(o.proof.delivered) === JSON.stringify(s.proof.delivered))).map((s) => ({ title: short(s.did), detail: `Filed ${new Date(s.filed_at).toLocaleString()}.`, proof: s.proof })),
  ];
  $("#shelf").replaceChildren(...(rows.length ? rows.map((r) => el("li", {}, el("div", {}, el("strong", {}, r.title), el("br"), r.detail), el("button", { type: "button", class: "quiet", onclick: () => show(r.proof) }, "Check it")))
    : [el("li", {}, line || "No broken promises here yet. To see one made, send your agent out and take the cheapest offer.")]));
  $("#proof-box").addEventListener("input", check);
  if (location.hash === "#mine" && own.length) show(own[0].proof);
}

start();
