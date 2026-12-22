// Registers this lab's operations for the assistant on its own page. Only the names in
// agent-manifest.json "actions.agentTools" become tools.
import { App } from "./js/lab-page.js";
import { LabActions } from "./js/lab-actions.js";
import { LabFacts } from "./js/lab-facts.js";

export function registerActions(actions) {
  actions.register(LabActions.info(() => LabFacts.info()));
  actions.register(LabActions.offers((args) => LabFacts.offers(args)));
  actions.register({
    name: "hold_slot",
    description: "Call it only when the visitor asks to book one offer. Nothing is booked by this: it puts a link to the lab's counter on the page, where the visitor types the patient's details and confirms. Never ask for those details in the chat. Returns ok false with the lab's reason if the slot is taken.",
    effect: "write",
    inputSchema: LabActions.offerIdSchema(),
    execute: (args) => App.startBooking(args.offer_id),
  });
}
