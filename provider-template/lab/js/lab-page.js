// The lab's page: its rate card, a slot finder, and the way to its counter. The page's
// buttons and the assistant's actions call the same methods.
import { CATALOG } from "./catalog-data.js";
import { LabFacts } from "./lab-facts.js";
import { rupees } from "./lib/lab-engine.js";
import { testName } from "./lib/codes.js";
import { clinicNow, readableDate, weekdayList, addDays } from "./lib/time.js";
import { el } from "./lib/talk-view.js";

const $ = (s) => document.querySelector(s);

export class App {
  static start() {
    const { home_collection: home, walk_in: walk, rules } = CATALOG;
    $("#tests-body").replaceChildren(...Object.entries(CATALOG.tests).map(([code, t]) => el("tr", {},
      el("th", { scope: "row" }, testName(code)), el("td", { class: "num" }, rupees(t.price)), el("td", {}, `${t.turnaround_hours} h`),
      el("td", {}, t.fasting_hours ? `Fast ${t.fasting_hours[0]}–${t.fasting_hours[1]} h` : "Nothing"))));
    $("#home-fee").textContent = home.fee ? rupees(home.fee) : "free";
    $("#home-slots").textContent = home.slots.join(", ");
    $("#home-areas").replaceChildren(...Object.entries(home.routes).map(([pin, days]) => el("li", {}, `PIN ${pin}: ${weekdayList(days)}`)));
    $("#walk-hours").textContent = `Walk in ${weekdayList(walk.days)}, ${walk.open} to ${walk.close}.`;
    $("#fasting-cutoff").textContent = rules.fasting_sample_cutoff;
    $("#prep-note").textContent = CATALOG.prep_note || "";
    $("#find-tests").replaceChildren(...Object.keys(CATALOG.tests).map((code) => el("label", {}, el("input", { type: "checkbox", name: "tests", value: code }), testName(code))));
    const today = clinicNow().date;
    $("#find-date").value = $("#find-date").min = addDays(today, 1);
    let talks = [];
    try { talks = JSON.parse(localStorage.getItem("lab-talks") || "[]"); } catch { /* None saved. */ }
    $("#my-talks").replaceChildren(...(talks.length ? talks.map((t) => el("li", {}, el("a", { href: `talk.html#${t.id}` }, `Talk of ${new Date(t.at).toLocaleString()}`))) : [el("li", { class: "muted" }, "None yet. When an agent brings you here, the talk is listed.")]));
    $("#find-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const f = event.target.elements;
      App.show(LabFacts.offers({ tests: [...document.querySelectorAll("input[name=tests]:checked")].map((b) => b.value), pin: f.pin.value.trim() || undefined, mode: f.mode.value, date_from: f.date.value, date_to: f.date.value }));
    });
  }

  static show(result) {
    const box = $("#find-results");
    $("#book-line").textContent = "";
    if (!result.ok) { box.replaceChildren(el("p", { class: "field-error" }, result.reason)); return; }
    box.replaceChildren(
      ...result.offers.map((o) => App.card(o)),
      ...result.not_possible.map((r) => el("p", { class: "muted" }, r)),
      ...result.counter_offers.map((o) => App.card(o, o.why)),
      ...(result.tests_not_offered.length ? [el("p", { class: "muted" }, `We do not do: ${result.tests_not_offered.map((t) => t.name).join(", ")}.`)] : []));
  }

  static card(offer, why = "") {
    return el("article", { class: "offer" },
      el("div", {}, el("h3", {}, `${offer.when}, ${offer.mode === "home" ? `home visit in ${offer.pin}` : "walk in"}`), why ? el("p", { class: "strong" }, why) : null,
        el("p", {}, offer.tests.map(testName).join(", ")), offer.prep ? el("p", { class: "muted" }, offer.prep.text) : null),
      el("div", { class: "offer-end" }, el("p", { class: "figure" }, rupees(offer.total)), el("button", { type: "button", onclick: () => App.startBooking(offer.offer_id) }, "Take this slot")));
  }

  /** Hold one slot at the lab's counter. The visitor goes there by a link and confirms. */
  static async startBooking(offerId) {
    const line = $("#book-line");
    try {
      const response = await fetch("/counter/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ offer_id: offerId }) });
      const reply = await response.json();
      if (!response.ok) { line.textContent = reply.error; return { ok: false, reason: reply.error }; }
      line.replaceChildren("Your slot is waiting. ", el("a", { href: reply.counter }, "Go to the counter to confirm it"));
      line.scrollIntoView({ block: "center" });
      return { ok: true, status: "Nothing is booked yet. The page now shows a link to the counter, where the visitor types the patient's details and confirms.", counter: reply.counter };
    } catch {
      line.textContent = "The counter did not answer. Nothing is booked.";
      return { ok: false, reason: line.textContent };
    }
  }
}

if (typeof document !== "undefined" && $("#lab-page")) App.start();
