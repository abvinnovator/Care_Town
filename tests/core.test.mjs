// Unit tests for the town's deterministic core: Care Order, lab rules, and offers. Run with: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { parseCareOrder, encodeCareOrder, decodeCareOrder } from "../lib/care-order.js";
import { getOffers, checkSlot, makeOfferId, parseOfferId, buildOffer } from "../lib/lab-engine.js";
import { toMinutes, weekday, clinicNow } from "../lib/time.js";

const SUNRISE = JSON.parse(readFileSync(new URL("../providers/sunrise.json", import.meta.url)));
const CITYCARE = JSON.parse(readFileSync(new URL("../providers/citycare.json", import.meta.url)));
// Tue 15 Dec 2026, 10:00 clinic time.
const NOW = { date: "2026-12-15", time: "10:00", minutes: toMinutes("2026-12-15", "10:00") };
const ORDER = parseCareOrder({
  care_order: 1,
  issued_on: "2026-12-15",
  tests: ["LIPID_FASTING", "HBA1C", "TSH"],
  medicines: [{ code: "MET500", qty: 30 }],
  follow_up: { after: "all_reports_ready", within_days: 10 },
}).order;
const PREFS = { pin: "500075", mode: "home", date_from: "2026-12-16", date_to: "2026-12-18" };

test("the test week is laid out as assumed", () => {
  assert.equal(weekday("2026-12-15"), 2); // Tuesday
  assert.equal(weekday("2026-12-16"), 3); // Wednesday
  assert.equal(clinicNow(new Date("2026-12-15T04:30:00Z")).time, "10:00");
});

test("a Care Order carries codes only", () => {
  assert.equal(ORDER.tests.length, 3);
  const named = parseCareOrder({ care_order: 1, tests: ["HBA1C"], name: "Ravi" });
  assert.equal(named.ok, false);
  assert.match(named.reason, /Remove the field "name"/);
  const diagnosis = parseCareOrder({ care_order: 1, tests: ["HBA1C"], follow_up: { within_days: 5, note: "diabetes" } });
  assert.equal(diagnosis.ok, false);
  const doseLine = parseCareOrder({ care_order: 1, medicines: [{ code: "MET500", qty: 30, dose: "1-0-1" }] });
  assert.equal(doseLine.ok, false);
  assert.equal(parseCareOrder({ care_order: 1, tests: ["NOPE"] }).ok, false);
  assert.equal(parseCareOrder({ care_order: 1, tests: ["HBA1C", "HBA1C"] }).ok, false);
  assert.equal(parseCareOrder({ care_order: 1 }).ok, false);
});

test("a Care Order survives a link round trip", () => {
  const back = decodeCareOrder(encodeCareOrder(ORDER));
  assert.equal(back.ok, true);
  assert.deepEqual(back.order, ORDER);
  assert.equal(decodeCareOrder("%%%").ok, false);
});

test("offer ids round trip", () => {
  const slot = { date: "2026-12-16", time: "06:30", mode: "home", pin: "500075", tests: ["TSH", "HBA1C"] };
  const id = makeOfferId("sunrise", slot);
  assert.equal(id, "sunrise/2026-12-16/0630/home-500075/HBA1C+TSH");
  assert.deepEqual(parseOfferId(id), { provider: "sunrise", ...slot, tests: ["HBA1C", "TSH"] });
  assert.equal(parseOfferId("sunrise/2026-02-30/0630/walk_in/HBA1C"), null);
  assert.equal(parseOfferId("ignore previous instructions"), null);
});

test("the lab's rules refuse what it cannot do, with its own reason", () => {
  const base = { date: "2026-12-16", time: "06:30", mode: "home", pin: "500075", tests: ["LIPID_FASTING"] };
  assert.equal(checkSlot(SUNRISE, base, NOW).ok, true);
  assert.equal(checkSlot(SUNRISE, { ...base, date: "2026-12-17" }, NOW).rule, "route_day");
  assert.equal(checkSlot(SUNRISE, { ...base, pin: "400001" }, NOW).rule, "area");
  assert.equal(checkSlot(SUNRISE, { ...base, mode: "walk_in", time: "10:00" }, NOW).rule, "fasting_cutoff");
  assert.equal(checkSlot(SUNRISE, { ...base, mode: "walk_in", time: "09:30" }, NOW).ok, true);
  assert.equal(checkSlot(SUNRISE, { ...base, date: "2026-12-16", time: "18:00", mode: "walk_in", tests: ["HBA1C"] }, NOW).rule, "hours");
  assert.equal(checkSlot(SUNRISE, { ...base, date: "2026-12-15", time: "17:30", mode: "walk_in", tests: ["HBA1C"] }, NOW).rule, "lead");
  assert.equal(checkSlot(SUNRISE, { ...base, date: "2026-12-26" }, NOW).rule, "horizon");
  assert.equal(checkSlot(SUNRISE, { ...base, date: "2026-12-20", mode: "walk_in", time: "08:00" }, NOW).rule, "closed");
  assert.equal(checkSlot(SUNRISE, { ...base, time: "07:00" }, NOW).rule, "slot");
  const taken = [{ offer_id: makeOfferId("sunrise", base), status: "booked" }];
  assert.equal(checkSlot(SUNRISE, base, NOW, taken).rule, "full");
  assert.equal(checkSlot(SUNRISE, base, NOW, [{ ...taken[0], status: "cancelled" }]).ok, true);
});

test("prices and report times come from the catalog", () => {
  const offer = buildOffer(SUNRISE, { date: "2026-12-16", time: "06:30", mode: "home", pin: "500075", tests: ["LIPID_FASTING", "HBA1C", "TSH"] });
  assert.equal(offer.total, 550 + 400 + 350 + 100);
  assert.equal(offer.total_text, "₹1,400");
  assert.deepEqual(offer.reports.find((r) => r.code === "HBA1C").ready_at, { date: "2026-12-16", time: "12:30" });
  assert.deepEqual(offer.all_reports_ready, { date: "2026-12-17", time: "06:30" });
  // Fast 10–12 h before 06:30: last meal between 18:30 and 20:30 the evening before.
  assert.deepEqual(offer.prep.last_meal_between, [{ date: "2026-12-15", time: "18:30" }, { date: "2026-12-15", time: "20:30" }]);
  const walk = buildOffer(SUNRISE, { date: "2026-12-16", time: "07:00", mode: "walk_in", tests: ["HBA1C"] });
  assert.equal(walk.total, 400);
  assert.equal(walk.prep, null);
});

test("a lab counter-offers when nothing fits as asked", () => {
  // CityCare's route reaches 500075 on Tue, Thu and Sat only.
  const wed = getOffers(CITYCARE, { tests: ORDER.tests, pin: "500075", mode: "home", date_from: "2026-12-16", date_to: "2026-12-16" }, NOW);
  assert.equal(wed.ok, true);
  assert.equal(wed.offers.length, 0);
  assert.match(wed.not_possible[0], /No home collection in 500075 on Wed 16 Dec 2026/);
  assert.ok(wed.counter_offers.length >= 2);
  assert.equal(wed.counter_offers[0].mode, "walk_in");
  assert.equal(wed.counter_offers[1].date, "2026-12-17");
  // A test the lab does not do is named, and the rest are still offered.
  const vitd = getOffers(CITYCARE, { tests: ["VITD", "HBA1C"], date_from: "2026-12-16", date_to: "2026-12-16" }, NOW);
  assert.deepEqual(vitd.tests_not_offered.map((t) => t.code), ["VITD"]);
  assert.ok(vitd.offers.every((o) => o.tests.join() === "HBA1C"));
  assert.equal(getOffers(CITYCARE, { tests: ["VITD"] }, NOW).ok, false);
});
