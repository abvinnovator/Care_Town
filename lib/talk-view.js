// Draws one conversation between two agents, and the page behind any message: the exact A2A
// JSON, its seal, and a box to change a digit and watch the seal break. Used by Pakka and by
// every lab's own site, so both sides of a talk look alike.

import { checkSeal, sealOf } from "./seal.js";

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== "list" && k !== "form") node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const NOTE = { caught: "Caught", held: "Held back", broken: "Broken", kept: "Kept" };

/**
 * One line of the conversation.
 *
 * :param entry: {message, hash, from: "me"|"lab", text, by, notes}.
 * :param names: {me, lab} as shown on this site.
 */
export function entryItem(entry, names, { keys, reply = null }) {
  const seal = sealOf(entry.message);
  const mark = el("button", {
    type: "button", class: "seal", title: "See this message as it was sent, and check its seal",
    onclick: () => openWire(entry, { keys, reply }),
  }, el("span", { class: "seal-dot", "aria-hidden": "true" }), `Seal ${seal?.seq ?? ""}`, el("span", { class: "visually-hidden" }, ` of ${names[entry.from]}: open the message`));
  const item = el("li", { class: `entry entry-${entry.from}` },
    el("p", { class: "entry-who" }, names[entry.from]),
    el("p", { class: "entry-text" }, entry.text || "(no words)"),
    entry.why ? el("p", { class: "entry-why" }, el("span", { class: "visually-hidden" }, "Only you see this. "), `Thinking: ${entry.why}`) : null,
    mark);
  for (const note of entry.notes || []) {
    item.append(el("p", { class: `note note-${note.kind}` }, el("strong", {}, NOTE[note.kind] || ""), " ", note.text));
  }
  return item;
}

/** The message as it went over the wire, with its seal checked live as it is edited. */
export function openWire(entry, { keys, reply = null }) {
  const original = JSON.stringify(entry.message, null, 2);
  const seal = sealOf(entry.message);
  const verdict = el("p", { class: "verdict", role: "status" });
  const box = el("textarea", { class: "wire-json", spellcheck: false, value: original, "aria-label": "The A2A message as JSON. You can edit it." });
  const reset = el("button", { type: "button", class: "quiet", onclick: () => { box.value = original; check(); } }, "Put it back");
  let run = 0;
  const check = async () => {
    const mine = ++run;
    let result;
    try { result = await checkSeal(JSON.parse(box.value), { keys }); } catch { result = { ok: false, reason: "This is no longer valid JSON." }; }
    if (mine !== run) return;
    verdict.className = `verdict ${result.ok ? "is-good" : "is-bad"}`;
    verdict.textContent = result.ok ? `Seal intact. ${short(seal.signer)} wrote exactly this.` : `Seal broken. ${result.reason}`;
    reset.hidden = box.value === original;
  };
  box.addEventListener("input", check);
  const close = el("button", { type: "button", onclick: () => dialog.close() }, "Close");
  const dialog = el("dialog", { class: "wire", "aria-labelledby": "wire-h" },
    el("h2", { id: "wire-h" }, `Message ${seal?.seq ?? ""}, as sent`),
    el("p", {}, "This is the A2A message itself. Change any digit and see what happens to the seal."),
    verdict, box,
    el("dl", { class: "wire-facts" },
      el("dt", {}, "Written by"), el("dd", {}, short(seal?.signer)),
      el("dt", {}, "Only for"), el("dd", {}, short(seal?.audience)),
      el("dt", {}, "Follows"), el("dd", {}, seal?.seq === 1 ? "nothing, it is the first" : short(seal?.prev)),
      el("dt", {}, "Its own mark"), el("dd", {}, short(entry.hash))),
    reply ? el("details", {}, el("summary", {}, "The whole JSON-RPC request and reply"), el("pre", {}, JSON.stringify(reply, null, 2))) : null,
    el("div", { class: "wire-actions" }, close, reset));
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  close.focus();
  check();
}

export function short(value) {
  const text = String(value || "none");
  if (text.startsWith("did:web:")) return decodeURIComponent(text.slice(8));
  if (text.startsWith("did:jwk:")) return `a one-time visitor key, …${text.slice(-10)}`;
  if (text.startsWith("sha256:") && text.length > 20) return `${text.slice(7, 19)}…`;
  return text;
}
