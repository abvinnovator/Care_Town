// Draws Pakka's page from the Desk and wires its buttons to it.

import { Desk, STATES, inr, moment } from "./desk.js";
import { onAiWait } from "./ai.js";
import { SAMPLE_ORDER } from "./town-data.js";
import { TEST_CODES, testName } from "./lib/codes.js";
import { decodeCareOrder } from "./lib/care-order.js";
import { el, entryItem } from "./lib/talk-view.js";
import { readableDate } from "./lib/time.js";

const $ = (s) => document.querySelector(s);

export class App {
  static page = null;
  static drawn = new Map();
  static stamped = new Set();

  static start() {
    const page = App.page = new Desk();
    page.askConsent = App.consentSheet;
    page.onChange(App.render);
    onAiWait((ms, why) => { $("#ai-wait").textContent = ms > 0 ? `Waiting ${Math.ceil(ms / 1000)} s: ${why}.` : ""; });
    App.readLink();
    App.wire();
    App.render();
  }

  static readLink() {
    const match = /[#&]co=([A-Za-z0-9_-]+)/.exec(location.hash);
    if (!match) return;
    const parsed = decodeCareOrder(match[1]);
    history.replaceState(null, "", location.pathname);
    App.error(parsed.ok ? App.page.loadOrder(parsed.order) : parsed);
  }

  static wire() {
    $("#need").addEventListener("change", () => App.error(App.page.setNeed(App.readForm())));
    $("#need").addEventListener("submit", async (event) => {
      event.preventDefault();
      const set = App.page.setNeed(App.readForm());
      App.error(set);
      if (!set.ok) return;
      const out = App.page.startTalks();
      App.follow = true;
      App.error(await out);
    });
    $("#tests-button").addEventListener("click", App.testsSheet);
    $("#load-order").addEventListener("click", App.orderSheet);
    $("#start-over").addEventListener("click", () => App.page.startOver());
    $("#emergency-ok").addEventListener("click", () => { $("#emergency").hidden = true; });
    $("#invite").addEventListener("submit", async (event) => {
      event.preventDefault();
      const line = $("#invite-line");
      line.textContent = "Reading what that site publishes…";
      const done = await App.page.invite($("#invite-domain").value);
      line.textContent = done.ok ? `${done.name} is invited. Send your agent to meet it.` : done.reason;
    });
  }

  static readForm() {
    const f = $("#need").elements;
    const budget = f.budget.value.replace(/[,\s₹]/g, "");
    return { pin: f.pin.value.trim(), date_from: f.date_from.value, date_to: f.date_to.value, mode: f.mode.value, priority: f.priority.value, wishes: f.wishes.value, budget: budget ? Number(budget) : null };
  }

  static error(result) {
    $("#need-error").textContent = result.ok ? "" : result.reason;
    if (result.field === "ai") $("#need-error").append(" ", el("a", { href: "#desk" }, "Go to AI model settings"));
  }

  // --- Drawing ----------------------------------------------------------------------------

  static render() {
    const { page } = App;
    const { need } = page.state;
    const f = $("#need").elements;
    for (const k of ["pin", "date_from", "date_to", "mode", "priority", "wishes"]) if (document.activeElement !== f[k]) f[k].value = need[k];
    if (document.activeElement !== f.budget) f.budget.value = need.budget ?? "";
    $("#tests-button").textContent = need.tests.length === 1 ? testName(need.tests[0]) : `${need.tests.length} tests`;
    $("#tests-button").title = need.tests.map(testName).join(", ");
    $("#send-agent").disabled = Boolean(page.busy);
    $("#send-agent").textContent = page.busy ? "Your agent is out…" : page.leaves.length ? "Send my agent again" : "Send my agent";
    App.renderLeaves();
    App.renderAdvice();
    App.renderSteps();
  }

  static renderLeaves() {
    const { page } = App;
    const box = $("#leaves");
    const ids = page.leaves.map((l) => `${l.lab.id}:${l.talk?.id || ""}`);
    for (const [id, node] of App.drawn) if (!ids.includes(id)) { node.remove(); App.drawn.delete(id); }
    page.leaves.forEach((leaf, i) => {
      let node = App.drawn.get(ids[i]);
      if (!node) {
        node = el("article", { class: "leaf", "aria-label": leaf.lab.name },
          el("header", { class: "leaf-top" }), el("ol", { class: "talk-list", "aria-live": "off" }), el("div", { class: "leaf-end" }));
        App.drawn.set(ids[i], node);
      }
      if (box.children[i] !== node) box.insertBefore(node, box.children[i] || null);
      App.renderLeaf(node, leaf);
    });
    const talking = page.leaves.filter((l) => l.talk?.state === "talking").length;
    const standing = page.standing().length;
    if (page.leaves.length) {
      if (App.follow) { App.follow = false; $("#book").scrollIntoView({ block: "start" }); }
      const left = page.leaves.filter((l) => l.talk?.state === "left").length;
      $("#book-line").textContent = page.leaves.some((l) => l.talk?.state === "booked") ? "Settled. Open any seal to see the message as sent."
        : talking ? `Bargaining with ${talking} agent${talking > 1 ? "s" : ""} at once.`
        : `${standing} offer${standing === 1 ? " stands" : "s stand"}.${left ? ` ${left} agent${left > 1 ? "s were" : " was"} shown the door.` : ""} Open any seal to see the message as sent.`;
    }
  }

  static renderLeaf(node, leaf) {
    const { lab, talk } = leaf;
    const [top, list, end] = node.children;
    const first = talk?.entries.find((e) => e.data.act === "offer")?.data.offer.total;
    const now = talk?.offer?.terms.total;
    const open = top.querySelector("details")?.open;
    const papers = el("details", { open: Boolean(open) },
      el("summary", {}, lab.ok ? "Its papers check out" : "Its papers do not check out"),
      el("ul", { class: "checks" }, ...lab.checks.map((c) => el("li", { class: c.ok ? "" : "bad" }, `${c.ok ? "✓" : "✗"} ${c.name}: ${c.detail}`)),
        el("li", { class: lab.proofs.length ? "bad" : "" }, lab.proofs.length ? `✗ Record: ${lab.proofs.length} proven broken promise${lab.proofs.length > 1 ? "s" : ""}. ${lab.proofs[0].text}` : "– Record: no broken promise proven. That is not the same as honest.")));
    top.replaceChildren(
      el("h3", {}, lab.name),
      el("p", { class: "leaf-site" }, new URL(lab.origin).host),
      el("p", { class: "leaf-price" }, ...(now ? [first && first !== now ? el("s", {}, inr(first)) : null, inr(now)].filter(Boolean) : ["–"])),
      el("p", { class: "leaf-state" }, talk ? STATES[talk.state] : leaf.skipped),
      papers);
    if (!talk) return;
    const names = { me: "Your agent", lab: lab.name };
    // Notes can be added to an entry after it is drawn, so redraw an entry when they change.
    talk.entries.forEach((entry, i) => {
      const mark = `${entry.hash}:${entry.notes.length}`;
      if (list.children[i]?.dataset.mark === mark) return;
      const item = entryItem(entry, names, { keys: talk.keys, reply: talk.wires.find((w) => [w.request.params?.message, w.reply.result?.message, w.reply.result?.task?.status?.message, w.reply.result?.status?.message].some((m) => m?.messageId === entry.message.messageId)) });
      item.dataset.mark = mark;
      if (list.children[i]) list.children[i].replaceWith(item);
      else list.append(item);
    });
    while (list.children.length > talk.entries.length) list.lastElementChild.remove();
    if (end.contains(document.activeElement) && end.dataset.state === talk.state) return;
    end.dataset.state = talk.state;
    end.replaceChildren(...App.leafEnd(leaf));
  }

  static leafEnd(leaf) {
    const { lab, talk } = leaf;
    const out = [];
    const theirs = el("a", { class: "leaf-link", href: `${lab.origin}/talk.html#${talk.id}`, target: "_blank", rel: "noopener" }, "See this talk on the lab's own site");
    if (["talking", "accepting"].includes(talk.state)) return [el("p", { class: "listening" }, talk.state === "accepting" ? "Waiting for a sealed bill" : talk.entries.at(-1)?.from === "me" ? `${lab.name}'s agent is thinking` : "Your agent is thinking")];
    if (talk.state === "standing" && talk.offer) {
      const t = talk.offer.terms;
      out.push(el("p", { class: "leaf-state" }, `${readableDate(t.date)}, ${t.time}. Reports by ${moment(t.reports_by)}.`));
      if (talk.reason) out.push(el("p", { class: "note note-held" }, talk.reason));
      else if (talk.why) out.push(el("p", { class: "entry-why" }, `Why it stopped here: ${talk.why}`));
      if (talk.offer.missing.length) out.push(el("p", { class: "note note-held" }, `Does not do: ${talk.offer.missing.map(testName).join(", ")}.`));
      if (App.page.review(lab.id).over) out.push(el("p", { class: "note note-held" }, "Over your limit. The lab was not told."));
      out.push(el("button", { type: "button", class: "take", onclick: () => App.take(lab.id) }, `Take ${inr(t.total)}`));
      out.push(App.tellForm(lab.id));
    }
    if (talk.state === "counter") {
      out.push(el("p", { class: "leaf-state" }, "The patient's name and phone go only to the lab, on the lab's own page."),
        el("a", { class: "counter-link", href: talk.counterUrl, target: "_blank", rel: "noopener" }, "Go to the lab's counter"),
        el("p", { class: "listening" }, "Waiting for the counter"));
    }
    if (talk.state === "booked") {
      out.push(App.stamp(leaf, "Pakka", `Kept so far. ${talk.reference}`));
      const books = el("p", { class: "leaf-state", role: "status" }, "Comparing our book with the lab's");
      App.page.compareBooks(leaf).then((same) => { books.textContent = same ? "Your book and the lab's book match, message for message." : "The lab's book differs from yours. Yours holds its seals."; }, () => { books.textContent = "The lab's book could not be read. Yours is complete."; });
      out.push(books);
    }
    if (talk.state === "broken") out.push(App.stamp(leaf, "Broken", "Proven by its own seal", true));
    if (["left", "failed", "no_offer", "released"].includes(talk.state)) out.push(el("p", { class: "leaf-state" }, talk.reason));
    if (talk.entries.length > 1) out.push(theirs);
    return out;
  }

  static stamp(leaf, word, line, broken = false) {
    const key = `${leaf.talk.id}:${word}`;
    const fresh = !App.stamped.has(key);
    App.stamped.add(key);
    return el("p", { class: `stamp${broken ? " is-broken" : ""}${fresh ? " is-new" : ""}` }, word, el("small", {}, line));
  }

  static tellForm(id) {
    const input = el("input", { name: "tell", maxLength: 300, placeholder: "Ask for ₹1,100, or an earlier visit", "aria-label": "Tell your agent what to say to this lab" });
    return el("form", { class: "push", onsubmit: async (event) => {
      event.preventDefault();
      const words = input.value;
      input.blur();
      document.activeElement?.blur();
      App.error(await App.page.tellAgent(id, words));
    } }, input, el("button", { type: "submit", class: "quiet" }, "Tell my agent"));
  }

  static renderAdvice() {
    const { page } = App;
    const box = $("#advice");
    const broken = page.leaves.find((l) => l.talk?.state === "broken");
    const { advice } = page;
    const best = page.standing().find((o) => o.id === advice?.pick);
    const settled = page.leaves.some((l) => ["accepting", "counter", "booked"].includes(l.talk?.state));
    const waiting = page.busy || page.leaves.some((l) => l.talk?.state === "talking");
    box.hidden = waiting || settled || !(advice || broken || page.advising);
    if (box.hidden) return;
    box.className = `advice${broken ? " is-broken" : ""}`;
    const parts = [];
    const buttons = [];
    if (broken) {
      const index = page.state.proofs.findIndex((p) => p.did === broken.lab.did);
      const held = page.state.proofs[index];
      parts.push(`${broken.lab.name} broke its promise before you reached its counter. ${broken.talk.reason} You typed nothing and owe nothing, and you hold the proof.`);
      buttons.push(el("a", { class: "quiet", href: "proof.html#mine", style: "text-decoration:none" }, "See the proof"));
      if (held && !held.filed) buttons.push(el("button", { type: "button", class: "quiet", onclick: () => App.fileSheet(index) }, "Warn others"));
      if (held?.filed) parts.push("It is on the public shelf now.");
    }
    if (page.advising) parts.push("Your agent is comparing the offers.");
    if (advice) parts.push(`${best ? `Your agent would take ${best.name}, ${inr(best.terms.total)}.` : "Your agent would take none of these."} ${advice.why}`);
    if (best) buttons.unshift(el("button", { type: "button", class: "primary", onclick: () => App.take(best.id) }, `Take ${inr(best.terms.total)}`));
    box.replaceChildren(el("p", {}, parts.join(" ")), el("div", { class: "advice-actions" }, ...buttons));
  }

  static renderSteps() {
    const steps = App.page.steps();
    $("#plan").hidden = !steps.length && !App.page.state.proofs.length;
    $("#steps").replaceChildren(...steps.map((s) => el("li", {}, el("p", { class: "when" }, s.when), el("div", {}, el("p", {}, el("strong", {}, s.what)), el("p", {}, s.detail)))),
      ...App.page.state.proofs.map((p) => el("li", {}, el("p", { class: "when" }, "Proof held"), el("div", {}, el("p", {}, el("strong", {}, p.name)), el("p", {}, p.text)))));
  }

  // --- Dialogs ----------------------------------------------------------------------------

  /** Open a dialog and give back what `read` returns when it is confirmed, else null. */
  static sheet(title, content, { confirm, cancel = "Cancel", read = () => true, check = () => "" }) {
    return new Promise((resolve) => {
      const error = el("p", { class: "warn", role: "alert" });
      const go = el("button", { type: "button", class: "primary", onclick: () => {
        const problem = check();
        if (problem) { error.textContent = problem; return; }
        dialog.returnValue = "yes";
        dialog.close("yes");
      } }, confirm);
      const heading = el("h2", { id: "sheet-h", tabIndex: -1 }, title);
      const dialog = el("dialog", { class: "sheet", "aria-labelledby": "sheet-h" }, heading, ...content, error,
        el("div", { class: "sheet-actions" }, go, el("button", { type: "button", class: "quiet", onclick: () => dialog.close("no") }, cancel)));
      dialog.addEventListener("close", () => { const yes = dialog.returnValue === "yes"; const value = yes ? read() : null; dialog.remove(); resolve(value); });
      document.body.append(dialog);
      dialog.showModal();
      heading.focus();
    });
  }

  static consentSheet(agents, words) {
    const boxes = agents.map((a) => el("input", { type: "checkbox", value: a.id, checked: a.ok && !a.proofs.length, disabled: !a.ok }));
    return App.sheet("Who may your agent talk to?", [
      el("p", {}, "It may tell each site you tick this, in its own words:"),
      el("blockquote", {}, words),
      el("ul", {}, ...agents.map((a, i) => el("li", {}, el("label", {}, boxes[i], el("span", {}, el("strong", {}, a.name), el("small", {}, new URL(a.origin).host),
        a.ok ? el("small", {}, "Its card is signed by this domain.") : el("small", { class: "warn" }, `Cannot be contacted: ${a.checks.find((c) => !c.ok)?.detail}`),
        a.proofs.length ? el("small", { class: "warn" }, `Broke a promise before, proven: ${a.proofs[0].text}`) : null))))),
      el("p", { class: "muted" }, "Your agent thinks with your AI provider, which sees the talks, your limit and your wishes. The labs are never sent your limit, names, phone numbers, addresses, or what another lab offered. Your wishes may come up in the talk if they matter. Each lab sees a different one-time key, so the messages do not show that you asked others. As with any website, a lab's server can still see your internet address."),
    ], {
      confirm: "Send my agent",
      read: () => boxes.filter((b) => b.checked).map((b) => b.value),
      check: () => (boxes.some((b) => b.checked) ? "" : "Tick at least one site."),
    });
  }

  static async take(id) {
    const check = App.page.review(id);
    if (check.refusal) return;
    const yes = await App.sheet(`Take this offer from ${check.leaf.lab.name}?`, [
      el("dl", { class: "wire-facts" }, ...Object.entries(check.details).flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
      check.over ? el("p", { class: "warn" }, "This is over your limit.") : null,
      el("p", {}, "Your agent will ask for a sealed bill first. Only if it matches will you be shown to the lab's counter."),
    ].filter(Boolean), { confirm: `Take ${inr(check.terms.total)}`, cancel: "Not yet" });
    if (!yes) return;
    $("#book").scrollIntoView({ block: "start" });
    const done = await App.page.accept(id);
    App.error(done.broken_promise ? { ok: true } : done); // A broken promise is told in the book.
  }

  static async testsSheet() {
    const boxes = TEST_CODES.map((code) => el("input", { type: "checkbox", value: code, checked: App.page.state.need.tests.includes(code) }));
    const tests = await App.sheet("Which tests did the doctor ask for?", [
      el("p", {}, "Tick only what is on the prescription. We cannot suggest tests."),
      el("ul", {}, ...boxes.map((b) => el("li", {}, el("label", {}, b, testName(b.value))))),
    ], { confirm: "Use these", read: () => boxes.filter((b) => b.checked).map((b) => b.value), check: () => (boxes.some((b) => b.checked) ? "" : "Tick at least one test.") });
    if (tests) App.error(App.page.setNeed({ tests }));
  }

  static async orderSheet() {
    const box = el("textarea", { "aria-label": "Care Order", value: JSON.stringify(SAMPLE_ORDER, null, 1) });
    const text = await App.sheet("Paste the doctor's Care Order", [
      el("p", {}, "A Care Order holds codes only: no name and no diagnosis. This is the sample from Lotus Clinic."), box,
    ], { confirm: "Use this order", read: () => box.value });
    if (text !== null) App.error(App.page.loadOrder(text));
  }

  static async fileSheet(index) {
    const held = App.page.state.proofs[index];
    const yes = await App.sheet("Put this proof on the public shelf?", [
      el("p", {}, `Anyone will be able to see and check that ${held.name} broke its promise.`),
      el("p", {}, "It holds the lab's two sealed messages: test codes, PIN code, slot and prices. It has no name, phone number or address, and nothing that says who you are."),
    ], { confirm: "Put it on the shelf" });
    if (yes) App.error(await App.page.fileProof(index));
  }
}

if (typeof document !== "undefined" && $("#need")) App.start();
