// What this lab shares with other agent sites through its action bridge: public facts and
// slot rules, read-only, for every site. Offers that bind the lab come from /a2a, sealed.
import { LabActions } from "../js/lab-actions.js";
import { LabFacts } from "../js/lab-facts.js";

export function registerActions(actions) {
  const shared = { availability: "bridge", callerOrigins: ["*"] };
  actions.register(LabActions.info(() => LabFacts.info(), shared));
  actions.register(LabActions.offers((args) => LabFacts.offers(args), shared));
}
