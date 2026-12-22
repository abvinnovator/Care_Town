// The Care Order: what a doctor's desk hands the patient, as codes only.
//
// A Care Order lists tests, medicines with quantities, and a follow-up rule. It has no
// name, no phone, no diagnosis and no free text, so it can travel through agents and
// QR codes without carrying anything personal. Parsing is strict: an unknown field is
// refused, not dropped, so nobody can smuggle a name in through an extra key.

import { TEST_CODES, MEDICINE_CODES } from "./codes.js";
import { isDate } from "./time.js";

export const CARE_ORDER_VERSION = 1;
const TOP_KEYS = new Set(["care_order", "id", "issued_by", "issued_on", "tests", "medicines", "follow_up"]);
const FOLLOW_UP_KEYS = new Set(["with", "after", "within_days"]);
const MEDICINE_KEYS = new Set(["code", "qty"]);
const FOLLOW_UP_AFTER = ["all_reports_ready"];
const ID_RE = /^CO-[A-Z0-9]{4,8}$/;

/**
 * Check and normalise a Care Order.
 *
 * :param input: The order as an object, or JSON text.
 * :return: {ok: true, order} or {ok: false, reason}.
 */
export function parseCareOrder(input) {
  let raw = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return refuse("This is not a Care Order: it is not valid JSON.");
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return refuse("This is not a Care Order.");
  }
  for (const key of Object.keys(raw)) {
    if (!TOP_KEYS.has(key)) {
      return refuse(`A Care Order carries codes only. Remove the field "${key}".`);
    }
  }
  if (raw.care_order !== CARE_ORDER_VERSION) {
    return refuse(`Only Care Order version ${CARE_ORDER_VERSION} is supported.`);
  }
  if (raw.id != null && !ID_RE.test(String(raw.id))) {
    return refuse("The Care Order id must look like CO-7Q4M.");
  }
  if (raw.issued_on != null && !isDate(raw.issued_on)) {
    return refuse("issued_on must be a date such as 2026-12-15.");
  }
  if (raw.issued_by != null && !isHttpUrl(raw.issued_by)) {
    return refuse("issued_by must be the issuing desk's https address.");
  }
  const tests = raw.tests ?? [];
  if (!Array.isArray(tests) || tests.length > 12) {
    return refuse("tests must be a list of up to 12 test codes.");
  }
  for (const code of tests) {
    if (!TEST_CODES.includes(code)) {
      return refuse(`Unknown test code "${code}". Known codes: ${TEST_CODES.join(", ")}.`);
    }
  }
  const medicines = raw.medicines ?? [];
  if (!Array.isArray(medicines) || medicines.length > 12) {
    return refuse("medicines must be a list of up to 12 items.");
  }
  const cleanMedicines = [];
  for (const item of medicines) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return refuse("Each medicine must be {code, qty}.");
    }
    for (const key of Object.keys(item)) {
      if (!MEDICINE_KEYS.has(key)) {
        return refuse(`A medicine line carries code and qty only. Remove "${key}".`);
      }
    }
    if (!MEDICINE_CODES.includes(item.code)) {
      return refuse(`Unknown medicine code "${item.code}". Known codes: ${MEDICINE_CODES.join(", ")}.`);
    }
    if (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > 365) {
      return refuse(`The quantity of ${item.code} must be a whole number from 1 to 365.`);
    }
    cleanMedicines.push({ code: item.code, qty: item.qty });
  }
  let followUp = null;
  if (raw.follow_up !== undefined && raw.follow_up !== null) {
    const f = raw.follow_up;
    if (typeof f !== "object" || Array.isArray(f)) {
      return refuse("follow_up must be {with, after, within_days}.");
    }
    for (const key of Object.keys(f)) {
      if (!FOLLOW_UP_KEYS.has(key)) {
        return refuse(`follow_up carries with, after and within_days only. Remove "${key}".`);
      }
    }
    if (f.with != null && !isHttpUrl(f.with)) {
      return refuse("follow_up.with must be the clinic desk's address.");
    }
    if (f.after !== undefined && !FOLLOW_UP_AFTER.includes(f.after)) {
      return refuse(`follow_up.after must be one of: ${FOLLOW_UP_AFTER.join(", ")}.`);
    }
    if (!Number.isInteger(f.within_days) || f.within_days < 1 || f.within_days > 90) {
      return refuse("follow_up.within_days must be a whole number from 1 to 90.");
    }
    followUp = { with: f.with || null, after: f.after || "all_reports_ready", within_days: f.within_days };
  }
  if (tests.length === 0 && cleanMedicines.length === 0 && !followUp) {
    return refuse("The Care Order is empty.");
  }
  if (new Set(tests).size !== tests.length) {
    return refuse("A test code is listed twice.");
  }
  if (new Set(cleanMedicines.map((m) => m.code)).size !== cleanMedicines.length) {
    return refuse("A medicine code is listed twice.");
  }
  return {
    ok: true,
    order: {
      care_order: CARE_ORDER_VERSION,
      id: raw.id || null,
      issued_by: raw.issued_by || null,
      issued_on: raw.issued_on || null,
      tests: [...tests],
      medicines: cleanMedicines,
      follow_up: followUp,
    },
  };
}

/**
 * Encode a Care Order for a link or QR code (base64url JSON).
 *
 * :param order: A parsed Care Order.
 * :return: The encoded text.
 */
export function encodeCareOrder(order) {
  const json = JSON.stringify(order);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decode and check a Care Order from a link or QR code.
 *
 * :param text: The base64url text.
 * :return: {ok: true, order} or {ok: false, reason}.
 */
export function decodeCareOrder(text) {
  try {
    const b64 = String(text).replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return parseCareOrder(new TextDecoder().decode(bytes));
  } catch {
    return refuse("This Care Order link is damaged.");
  }
}

function refuse(reason) {
  return { ok: false, reason };
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}
