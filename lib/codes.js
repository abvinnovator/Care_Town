// The town's shared vocabulary: test and medicine codes.
//
// A Care Order names items only by these codes, so it never needs a diagnosis or free
// text. Names here are for people to read. Nothing here is medical advice: there are no
// doses, no indications and no interpretations of results.

export const TESTS = Object.freeze({
  LIPID_FASTING: { name: "Lipid profile (fasting)", sample: "blood" },
  FBS: { name: "Fasting blood sugar", sample: "blood" },
  HBA1C: { name: "HbA1c", sample: "blood" },
  TSH: { name: "Thyroid stimulating hormone (TSH)", sample: "blood" },
  CBC: { name: "Complete blood count", sample: "blood" },
  CREATININE: { name: "Serum creatinine", sample: "blood" },
  VITD: { name: "Vitamin D (25-OH)", sample: "blood" },
  URINE_RE: { name: "Urine routine", sample: "urine" },
});

export const MEDICINES = Object.freeze({
  MET500: { name: "Metformin 500 mg tablet" },
  ATV10: { name: "Atorvastatin 10 mg tablet" },
  TEL40: { name: "Telmisartan 40 mg tablet" },
  AML5: { name: "Amlodipine 5 mg tablet" },
  LEVO50: { name: "Levothyroxine 50 mcg tablet" },
});

export const TEST_CODES = Object.freeze(Object.keys(TESTS));
export const MEDICINE_CODES = Object.freeze(Object.keys(MEDICINES));

/**
 * Give the readable name of a test code.
 *
 * :param code: A test code.
 * :return: Its name, or the code when unknown.
 */
export function testName(code) {
  return TESTS[code]?.name || code;
}

/**
 * Give the readable name of a medicine code.
 *
 * :param code: A medicine code.
 * :return: Its name, or the code when unknown.
 */
export function medicineName(code) {
  return MEDICINES[code]?.name || code;
}
