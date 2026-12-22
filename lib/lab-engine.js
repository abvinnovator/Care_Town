// A lab's own booking rules, driven by its published catalog.
//
// This is the provider's business logic, not the model's. It decides which slots exist,
// what they cost, which areas the home-collection route reaches on which days, how long
// each report takes, and what to counter-offer when a request does not fit. The lab's
// page, its bridge reads and its booking window all call these same functions, so the
// lab gives every caller the same answer.

import { testName } from "./codes.js";
import {
  isDate, isTime, toMinutes, fromMinutes, addDays, daysBetween, weekday,
  readableDate, readableMoment, weekdayList,
} from "./time.js";

export const MODES = ["home", "walk_in"];
const OFFER_RE = /^([a-z][a-z0-9-]{1,30})\/(\d{4}-\d{2}-\d{2})\/(\d{4})\/(home-(\d{6})|walk_in)\/([A-Z0-9_]+(?:\+[A-Z0-9_]+)*)$/;
const MAX_OFFERS = 4;
const MAX_COUNTER_OFFERS = 3;
const DEFAULT_DAYS = 3;

/**
 * Make the offer id for one slot. The id says everything needed to check the offer
 * again: provider, date, time, mode, area and tests.
 *
 * :param providerId: The lab's id from its catalog.
 * :param slot: {date, time, mode, pin, tests}.
 * :return: Such as "sunrise/2026-12-16/0715/home-500075/HBA1C+LIPID_FASTING+TSH".
 */
export function makeOfferId(providerId, slot) {
  const mode = slot.mode === "home" ? `home-${slot.pin}` : "walk_in";
  const tests = [...slot.tests].sort().join("+");
  return `${providerId}/${slot.date}/${slot.time.replace(":", "")}/${mode}/${tests}`;
}

/**
 * Read an offer id back into its parts.
 *
 * :param id: An offer id.
 * :return: {provider, date, time, mode, pin, tests}, or null when it is not an offer id.
 */
export function parseOfferId(id) {
  const match = OFFER_RE.exec(String(id || "").trim());
  if (!match) {
    return null;
  }
  const time = `${match[3].slice(0, 2)}:${match[3].slice(2)}`;
  if (!isDate(match[2]) || !isTime(time)) {
    return null;
  }
  return {
    provider: match[1],
    date: match[2],
    time,
    mode: match[5] ? "home" : "walk_in",
    pin: match[5] || null,
    tests: match[6].split("+"),
  };
}

/**
 * Work out the price of a set of tests from the catalog.
 *
 * :param catalog: The lab's catalog.
 * :param tests: Test codes the lab offers.
 * :param mode: "home" or "walk_in".
 * :return: {lines: [{code, name, price}], fee, total}.
 */
export function priceOf(catalog, tests, mode) {
  const lines = [...tests].sort().map((code) => ({
    code,
    name: testName(code),
    price: catalog.tests[code].price,
  }));
  const fee = mode === "home" ? catalog.home_collection.fee : 0;
  const total = lines.reduce((sum, line) => sum + line.price, 0) + fee;
  return { lines, fee, total };
}

/**
 * Format rupees the way the page shows them.
 *
 * :param amount: Whole rupees.
 * :return: Such as "₹1,400".
 */
export function rupees(amount) {
  return `₹${amount.toLocaleString("en-IN")}`;
}

/**
 * Combine the fasting rules of several tests: the longest minimum and shortest maximum.
 *
 * :param catalog: The lab's catalog.
 * :param tests: Test codes.
 * :return: [minHours, maxHours], or null when no test needs fasting.
 */
export function fastingWindow(catalog, tests) {
  let min = 0;
  let max = Infinity;
  let any = false;
  for (const code of tests) {
    const rule = catalog.tests[code]?.fasting_hours;
    if (rule) {
      any = true;
      min = Math.max(min, rule[0]);
      max = Math.min(max, rule[1]);
    }
  }
  return any ? [min, max] : null;
}

/**
 * Check one slot against every rule of the lab: tests, area, day, hours, fasting cut-off,
 * how far ahead, and how many places are left.
 *
 * :param catalog: The lab's catalog.
 * :param slot: {date, time, mode, pin, tests}.
 * :param now: {date, time, minutes} in clinic time.
 * :param bookings: The lab's current bookings, each with offer_id and status.
 * :return: {ok: true} or {ok: false, reason, rule}.
 */
export function checkSlot(catalog, slot, now, bookings = []) {
  for (const code of slot.tests) {
    if (!catalog.tests[code]) {
      return no("test", `${catalog.provider.name} does not do ${testName(code)} (${code}).`);
    }
  }
  if (!MODES.includes(slot.mode)) {
    return no("mode", "Choose home collection or a walk-in visit.");
  }
  if (!isDate(slot.date) || !isTime(slot.time)) {
    return no("format", "Give the date as YYYY-MM-DD and the time as HH:MM.");
  }
  const start = toMinutes(slot.date, slot.time);
  const rules = catalog.rules;
  if (start - now.minutes < rules.min_lead_minutes) {
    const hours = Math.round(rules.min_lead_minutes / 60);
    return no("lead", `${catalog.provider.name} needs at least ${hours} hours' notice.`);
  }
  if (daysBetween(now.date, slot.date) > rules.horizon_days) {
    return no("horizon", `${catalog.provider.name} books up to ${rules.horizon_days} days ahead.`);
  }
  const day = weekday(slot.date);
  const fasting = fastingWindow(catalog, slot.tests);
  if (fasting && slot.time > rules.fasting_sample_cutoff) {
    return no("fasting_cutoff", `Fasting samples are taken only until ${rules.fasting_sample_cutoff}.`);
  }
  if (slot.mode === "home") {
    const home = catalog.home_collection;
    if (!/^\d{6}$/.test(String(slot.pin || ""))) {
      return no("pin", "Home collection needs a 6-digit PIN code.");
    }
    const routeDays = home.routes[slot.pin];
    if (!routeDays) {
      return no("area", `${catalog.provider.name}'s home collection does not reach PIN ${slot.pin}. Areas: ${Object.keys(home.routes).join(", ")}.`);
    }
    if (!routeDays.includes(day)) {
      return no("route_day", `No home collection in ${slot.pin} on ${readableDate(slot.date)}: the route visits ${slot.pin} on ${weekdayList(routeDays)}.`);
    }
    if (!home.slots.includes(slot.time)) {
      return no("slot", `Home collection slots are ${home.slots.join(", ")}.`);
    }
    if (placesTaken(catalog, slot, bookings) >= home.capacity) {
      return no("full", `The ${slot.time} home collection on ${readableDate(slot.date)} is taken.`);
    }
    return { ok: true };
  }
  const walk = catalog.walk_in;
  if (!walk.days.includes(day)) {
    return no("closed", `${catalog.provider.name} is closed on ${readableDate(slot.date)}. Open ${weekdayList(walk.days)}.`);
  }
  if (slot.time < walk.open || slot.time >= walk.close) {
    return no("hours", `Walk-in hours are ${walk.open} to ${walk.close}.`);
  }
  const offset = toMinutes(slot.date, slot.time) - toMinutes(slot.date, walk.open);
  if (offset % walk.slot_minutes !== 0) {
    return no("slot", `Walk-in slots start every ${walk.slot_minutes} minutes from ${walk.open}.`);
  }
  if (placesTaken(catalog, slot, bookings) >= walk.capacity) {
    return no("full", `The ${slot.time} walk-in slot on ${readableDate(slot.date)} is full.`);
  }
  return { ok: true };
}

/**
 * Describe one bookable slot as an offer: price, preparation and when each report is ready.
 *
 * :param catalog: The lab's catalog.
 * :param slot: {date, time, mode, pin, tests}, already checked.
 * :return: The offer.
 */
export function buildOffer(catalog, slot) {
  const start = toMinutes(slot.date, slot.time);
  const price = priceOf(catalog, slot.tests, slot.mode);
  const fasting = fastingWindow(catalog, slot.tests);
  const reports = [...slot.tests].sort().map((code) => {
    const ready = start + catalog.tests[code].turnaround_hours * 60;
    return { code, name: testName(code), ready_at: fromMinutes(ready), ready_readable: readableMoment(ready) };
  });
  const offer = {
    offer_id: makeOfferId(catalog.provider.id, slot),
    provider: catalog.provider.id,
    provider_name: catalog.provider.name,
    mode: slot.mode,
    pin: slot.mode === "home" ? slot.pin : null,
    date: slot.date,
    time: slot.time,
    when: `${readableDate(slot.date)}, ${slot.time}`,
    tests: [...slot.tests].sort(),
    price_lines: price.lines.map((l) => ({ ...l, price_text: rupees(l.price) })),
    home_fee: price.fee,
    total: price.total,
    total_text: rupees(price.total),
    reports,
    all_reports_ready: reports.reduce((a, r) => (toMinutes(r.ready_at.date, r.ready_at.time) > toMinutes(a.date, a.time) ? r.ready_at : a), reports[0].ready_at),
    prep: null,
  };
  if (fasting) {
    const latestMeal = fromMinutes(start - fasting[0] * 60);
    const earliestMeal = fromMinutes(start - fasting[1] * 60);
    offer.prep = {
      fasting_hours: fasting,
      last_meal_between: [earliestMeal, latestMeal],
      text: `Fast ${fasting[0]}–${fasting[1]} hours before the sample: finish your last meal between ${earliestMeal.time} and ${latestMeal.time} on ${readableDate(latestMeal.date)}. ${catalog.prep_note || ""}`.trim(),
    };
  }
  return offer;
}

/**
 * Answer an offer request: the best slots that fit, why other days or modes do not fit,
 * and counter-offers when nothing fits as asked.
 *
 * :param catalog: The lab's catalog.
 * :param query: {tests, pin, date_from, date_to, mode, time_from, time_to}.
 * :param now: {date, time, minutes} in clinic time.
 * :param bookings: The lab's current bookings.
 * :return: {ok, provider, offers, counter_offers, not_possible, tests_not_offered, today}.
 */
export function getOffers(catalog, query, now, bookings = []) {
  const wanted = [...new Set(query.tests || [])];
  if (wanted.length === 0) {
    return { ok: false, reason: "Name at least one test code." };
  }
  const testsNotOffered = wanted.filter((code) => !catalog.tests[code]);
  const tests = wanted.filter((code) => catalog.tests[code]);
  if (tests.length === 0) {
    return {
      ok: false,
      reason: `${catalog.provider.name} does none of these tests: ${wanted.join(", ")}.`,
      tests_not_offered: testsNotOffered,
    };
  }
  const from = query.date_from || addDays(now.date, 1);
  const to = query.date_to || addDays(from, DEFAULT_DAYS - 1);
  if (!isDate(from) || !isDate(to) || to < from) {
    return { ok: false, reason: "Give date_from and date_to as YYYY-MM-DD, with date_from first." };
  }
  if (daysBetween(from, to) > 13) {
    return { ok: false, reason: "Ask for at most 14 days at a time." };
  }
  const modes = query.mode && query.mode !== "any" ? [query.mode] : MODES;
  const window = { from: query.time_from || "00:00", to: query.time_to || "23:59" };
  const asked = search(catalog, { tests, pin: query.pin, from, to, modes, window }, now, bookings);
  const result = {
    ok: true,
    provider: { id: catalog.provider.id, name: catalog.provider.name },
    today: `${readableDate(now.date)} (${now.date})`,
    tests_not_offered: testsNotOffered.map((code) => ({ code, name: testName(code) })),
    offers: asked.offers.slice(0, MAX_OFFERS),
    not_possible: asked.reasons,
    counter_offers: [],
  };
  if (result.offers.length > 0) {
    return result;
  }
  // Nothing fits as asked. Offer the nearest alternatives the lab's rules allow.
  const tries = [];
  const otherModes = MODES.filter((m) => !modes.includes(m));
  if (otherModes.length) {
    tries.push({ why: `No ${label(modes[0])} fits, but a ${label(otherModes[0])} does.`, q: { tests, pin: query.pin, from, to, modes: otherModes, window } });
  }
  tries.push({ why: "Nothing fits on the days you asked; this is the next day that does.", q: { tests, pin: query.pin, from: addDays(to, 1), to: addDays(to, 5), modes, window } });
  if (query.time_from || query.time_to) {
    tries.push({ why: "Nothing fits in the hours you asked; this is outside them.", q: { tests, pin: query.pin, from, to, modes, window: { from: "00:00", to: "23:59" } } });
  }
  for (const attempt of tries) {
    const found = search(catalog, attempt.q, now, bookings);
    if (found.offers.length) {
      result.counter_offers.push({ ...found.offers[0], why: attempt.why });
    }
    if (result.counter_offers.length >= MAX_COUNTER_OFFERS) {
      break;
    }
  }
  return result;
}

/**
 * Find the first free slot for each date and mode in a range, and why others fail.
 */
function search(catalog, q, now, bookings) {
  const offers = [];
  const reasons = [];
  const seen = new Set();
  for (let date = q.from; date <= q.to; date = addDays(date, 1)) {
    for (const mode of q.modes) {
      const times = mode === "home" ? catalog.home_collection.slots : walkInTimes(catalog);
      let found = null;
      let firstFail = null;
      for (const time of times) {
        if (time < q.window.from || time > q.window.to) {
          continue;
        }
        const slot = { date, time, mode, pin: q.pin, tests: q.tests };
        const check = checkSlot(catalog, slot, now, bookings);
        if (check.ok) {
          found = buildOffer(catalog, slot);
          break;
        }
        // The cut-off and lead-time failures repeat for every later or earlier slot; keep
        // the first reason that is about the day itself.
        if (!firstFail || firstFail.rule === "lead" || firstFail.rule === "fasting_cutoff") {
          firstFail = check;
        }
      }
      if (found) {
        offers.push(found);
      } else if (firstFail && !seen.has(firstFail.reason)) {
        seen.add(firstFail.reason);
        reasons.push(firstFail.reason);
      }
    }
  }
  offers.sort((a, b) => toMinutes(a.date, a.time) - toMinutes(b.date, b.time));
  return { offers, reasons };
}

function walkInTimes(catalog) {
  const walk = catalog.walk_in;
  const times = [];
  for (let m = toMinutes("2000-01-01", walk.open); m < toMinutes("2000-01-01", walk.close); m += walk.slot_minutes) {
    times.push(fromMinutes(m).time);
  }
  return times;
}

function placesTaken(catalog, slot, bookings) {
  let taken = 0;
  for (const booking of bookings) {
    if (booking.status === "cancelled") {
      continue;
    }
    const other = parseOfferId(booking.offer_id);
    if (other && other.date === slot.date && other.time === slot.time && other.mode === slot.mode) {
      taken += 1;
    }
  }
  return taken;
}

function label(mode) {
  return mode === "home" ? "home collection" : "walk-in visit";
}

function no(rule, reason) {
  return { ok: false, rule, reason };
}
