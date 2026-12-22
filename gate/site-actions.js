// What Pakka's page lets its help desk agent do. Each action calls the same method as the
// page's own buttons, and every word to a lab passes the same guard.
import { App } from "./js/app.js";
import { TEST_CODES } from "./js/lib/codes.js";

const DATE = { type: "string", minLength: 10, maxLength: 10 };
const LAB = { type: "string", minLength: 3, maxLength: 40, description: "The lab id from get_talks." };

class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "get_talks",
      description: "Read what the visitor needs, every lab's talk (state, offer, tricks caught, proven broken promises), the agent's advice and what is settled.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.summary(),
    });
    actions.register({
      name: "set_need",
      description: "Change what to look for. Only the fields given change. Use only tests the visitor names; never suggest one.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          tests: { type: "array", minItems: 1, maxItems: 8, items: { type: "string", enum: [...TEST_CODES] } },
          pin: { type: "string", minLength: 6, maxLength: 6 },
          date_from: { ...DATE, description: "First day, YYYY-MM-DD, after today." },
          date_to: { ...DATE, description: "Last day, YYYY-MM-DD." },
          mode: { type: "string", enum: ["home", "walk_in", "any"] },
          mornings_only: { type: "boolean" },
          priority: { type: "string", enum: ["cheapest", "soonest"] },
          wishes: { type: "string", maxLength: 300, description: "Anything else the visitor wants kept in mind, such as early mornings." },
          budget: { type: "integer", minimum: 100, maximum: 100000, description: "The visitor's private limit in rupees. No lab is ever told." },
        },
      },
      execute: (args) => App.page.setNeed(args),
    });
    actions.register({
      name: "start_talks",
      description: "Find labs' agents, ask the visitor on a card which may be contacted, then bargain with them over A2A. Returns every talk's result. Takes a minute or more.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.startTalks(),
    });
    actions.register({
      name: "say_to_lab",
      description: "Say one more thing to one lab whose offer stands: a question, or a lower price with total. Never include the visitor's limit, a name, a phone number, an address or another lab's price. Returns the lab's reply.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["lab", "words"],
        properties: { lab: LAB, words: { type: "string", minLength: 2, maxLength: 400, description: "What to say, politely, in one or two sentences." }, total: { type: "integer", minimum: 1, maximum: 100000, description: "The all-in price asked for, when bargaining." } },
      },
      execute: (args) => App.page.sayToLab({ total: null, ...args }),
    });
    actions.register({
      name: "accept_offer",
      description: "Take one lab's standing offer, only when the visitor asks to. The visitor confirms first. The lab must then seal a matching bill before its counter opens.",
      effect: "irreversible",
      inputSchema: { type: "object", additionalProperties: false, required: ["lab"], properties: { lab: LAB } },
      execute: (args) => App.page.accept(args.lab),
    });
  }
}

export const registerActions = SiteActions.registerActions;
