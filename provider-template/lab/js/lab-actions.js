// The action definitions the lab's page and its bridge share, so the network's
// instructions fit both. Each caller passes the function that runs it.

import { TEST_CODES } from "./lib/codes.js";

const DATE = { type: "string", minLength: 10, maxLength: 10 };
const TIME = { type: "string", minLength: 5, maxLength: 5 };

export class LabActions {
  static info(execute, extra = {}) {
    return {
      name: "get_lab_info",
      description: "Read this lab's tests, prices, report times, fasting rules, home-collection areas and days, walk-in hours, today's date and page link.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute,
      ...extra,
    };
  }

  static offers(execute, extra = {}) {
    return {
      name: "get_offers",
      description: "Find bookable sample-collection slots under this lab's rules. Returns up to 4 offers, not_possible reasons, counter_offers with a why, and tests_not_offered.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["tests"],
        properties: {
          tests: {
            type: "array",
            minItems: 1,
            maxItems: 12,
            items: { type: "string", enum: [...TEST_CODES] },
            description: "Test codes, such as LIPID_FASTING, HBA1C, TSH.",
          },
          pin: { type: "string", minLength: 6, maxLength: 6, description: "6-digit PIN code for home collection." },
          mode: { type: "string", enum: ["home", "walk_in", "any"], description: "home collection, walk_in visit, or any. Default any." },
          date_from: { ...DATE, description: "First day, YYYY-MM-DD. Default tomorrow." },
          date_to: { ...DATE, description: "Last day, YYYY-MM-DD. Default 3 days from date_from." },
          time_from: { ...TIME, description: "Earliest time, HH:MM, if the visitor gave one." },
          time_to: { ...TIME, description: "Latest time, HH:MM, if the visitor gave one." },
        },
      },
      execute,
      ...extra,
    };
  }

  static offerIdSchema() {
    return {
      type: "object",
      additionalProperties: false,
      required: ["offer_id"],
      properties: {
        offer_id: {
          type: "string",
          minLength: 20,
          maxLength: 120,
          description: "An offer_id exactly as get_offers returned it.",
        },
      },
    };
  }
}
