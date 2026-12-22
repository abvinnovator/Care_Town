// This lab's published facts and slot rules, for its page, its assistant and its bridge.
// The lab's server checks every booking again with the same rules.
import { CATALOG } from "./catalog-data.js";
import { getOffers, rupees } from "./lib/lab-engine.js";
import { testName } from "./lib/codes.js";
import { clinicNow, readableDate, weekdayList } from "./lib/time.js";

export class LabFacts {
  static info() {
    const { home_collection: home, walk_in: walk, rules, provider } = CATALOG;
    const today = clinicNow().date;
    return {
      lab: provider.name,
      kind: "Diagnostic lab (sample collection and reports). No medical advice.",
      today: `${readableDate(today)} (${today})`,
      address: provider.address,
      phone: provider.phone,
      tests: Object.entries(CATALOG.tests).map(([code, t]) => ({
        code, name: testName(code), price: rupees(t.price), report_in_hours: t.turnaround_hours,
        fasting_hours: t.fasting_hours ? `${t.fasting_hours[0]}–${t.fasting_hours[1]}` : "none",
      })),
      home_collection: { fee: rupees(home.fee), slots: home.slots, areas: Object.entries(home.routes).map(([pin, days]) => ({ pin, days: weekdayList(days) })) },
      walk_in: { days: weekdayList(walk.days), hours: `${walk.open}–${walk.close}` },
      rules: { fasting_samples_until: rules.fasting_sample_cutoff, book_up_to_days_ahead: rules.horizon_days, notice_hours: Math.round(rules.min_lead_minutes / 60) },
      preparation_note: CATALOG.prep_note,
    };
  }

  static offers(query) {
    return getOffers(CATALOG, query, clinicNow(), []);
  }
}
