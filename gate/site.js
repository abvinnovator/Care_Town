// Mounts Pakka's help desk in its page, with two guards the runtime does not have:
//   1. an emergency check before any message reaches a model;
//   2. a personal-data block on every request to another site, before its consent card.
import { App } from "./js/app.js";
import { TOWN } from "./js/town-data.js";
import { currentAi, onAiWait } from "./js/ai.js";

export class AssistantMount {
  static GREETING = "I can send your agent to the labs, ask a lab a question, push for a better price, and tell you what happened. I don't give medical advice.";

  // A message like these never reaches a model: the page shows the emergency banner.
  static EMERGENCY = /\b(chest pain|heart attack|can'?t breathe|cannot breathe|not breathing|unconscious|fainted|stroke|seizure|fits|severe bleeding|bleeding heavily|suicid\w*|kill myself|overdose|poison\w*)\b|सीने में दर्द|सांस नहीं|बेहोश|ఛాతీ నొప్పి|ఊపిరి ఆడటం లేదు|స్పృహ/i;

  // Personal data must never go to another site's agent.
  static PERSONAL = [
    { re: /(?:\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/, what: "a phone number" },
    { re: /[^\s@]+@[^\s@]+\.[^\s@]+/, what: "an email address" },
    { re: /\b\d{4}\s?\d{4}\s?\d{4}\b/, what: "an Aadhaar-like number" },
    { re: /\b(my|patient'?s?|his|her|father'?s?|mother'?s?)\s+name\b|\bname\s*(is|:)/i, what: "a name" },
    { re: /\b(house|flat|plot|door)\s*(no\.?|number|#)\s*\w+/i, what: "an address" },
  ];

  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    AssistantMount.guardEmergencies();
    try {
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
        ...(await AssistantMount.inference()),
      });
      const { engine } = booted;
      AssistantMount.engine = engine;
      AssistantMount.defaultConsent = engine.onConsent;
      engine.onConsent = AssistantMount.consent;
      AssistantMount.defaultReview = engine.onActionConfirm;
      engine.onActionConfirm = AssistantMount.review;
      const needsKey = !engine.mockLLM && !engine.publisherFundedLLM && !AssistantMount.usingTownModel && (!engine.byokKey || engine.byokKey === "demo");
      status.textContent = needsKey
        ? "The help desk needs your AI provider key: add it in AI model settings below. Your agent needs one too, to bargain."
        : AssistantMount.usingTownModel ? "Help desk connected, on Pakka's model. To use your own AI provider, open AI model settings." : "Help desk connected.";
      const first = document.querySelector("#ns-msgs .ns-msg.bot");
      if (first && !needsKey) first.textContent = AssistantMount.GREETING;
      return engine;
    } catch (error) {
      status.textContent = "The help desk could not load. Everything above still works.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Before the agent takes an offer, show the same card as the page's own button. Refuse
   * when there is nothing to take, so no dialog offers a button that cannot work.
   */
  static async review(items) {
    const own = items.filter((i) => i.origin === location.origin && i.action === "accept_offer");
    if (!own.length) return AssistantMount.defaultReview(items);
    if (items.length > 1) throw new Error("Nothing ran. Take one offer at a time.");
    const check = App.page.review(own[0].arguments.lab);
    if (check.refusal) throw new Error(check.refusal);
    return AssistantMount.defaultReview(items);
  }

  /**
   * Pakka's free, rate-limited model, when the visitor has set up no provider of
   * their own (spec section 4: a publisher-funded default router). A saved setup wins.
   */
  // Say why the chat is waiting, when a free AI tier makes it wait.
  static showWait(ms, why) {
    const status = document.querySelector("#assistant-status");
    if (!status) {
      return;
    }
    if (ms > 0) {
      AssistantMount.statusBeforeWait ??= status.textContent;
      status.textContent = `Waiting ${Math.ceil(ms / 1000)} s: ${why}. The request will continue by itself.`;
    } else if (AssistantMount.statusBeforeWait != null) {
      status.textContent = AssistantMount.statusBeforeWait;
      AssistantMount.statusBeforeWait = null;
    }
  }

  static async inference() {
    onAiWait(AssistantMount.showWait);
    const ai = await currentAi();
    if (!ai) return {};
    if (!ai.own) {
      AssistantMount.usingTownModel = true;
      return { byokKey: ai.key, router: ai.base };
    }
    const { notes = [], ...fixed } = ai.fixed;
    for (const note of notes) console.info(`Pakka AI setup: ${note}`);
    return fixed;
  }

  /**
   * Before the runtime's consent card: decline requests that carry personal data. "Always
   * allow" is turned into a one-time allow, so every request is checked and shown.
   */
  static async consent(info) {
    const found = AssistantMount.PERSONAL.find((rule) => rule.re.test(String(info.requestText || "")));
    if (found) {
      document.querySelector("#assistant-status").textContent = `Held back a request to ${info.peerLabel || info.peerOrigin}: it looked like it held ${found.what}. Nothing was sent.`;
      return "decline";
    }
    const answer = AssistantMount.defaultConsent(info);
    AssistantMount.focusConsentCard();
    const decision = await answer;
    if (document.activeElement === document.body) document.querySelector("#ns-input")?.focus();
    return decision === "always" ? "allow" : decision;
  }

  static focusConsentCard() {
    const cards = document.querySelectorAll("#ns-msgs .ns-consent");
    const card = cards[cards.length - 1];
    const title = card?.querySelector(".ns-consent-title");
    if (!title) {
      return;
    }
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", title.textContent);
    title.tabIndex = -1;
    title.focus();
  }

  /**
   * Stop a message that sounds like an emergency before the runtime sends it anywhere,
   * and show the emergency banner instead.
   */
  static guardEmergencies() {
    const root = document.querySelector("#agent-app");
    const check = (event) => {
      if (event.type === "keydown" && event.key !== "Enter") {
        return;
      }
      if (event.type === "click" && !event.target.closest?.("#ns-send")) {
        return;
      }
      const input = document.querySelector("#ns-input");
      if (input && AssistantMount.EMERGENCY.test(input.value)) {
        event.preventDefault();
        event.stopPropagation();
        document.querySelector("#emergency").hidden = false;
        document.querySelector("#emergency").focus();
      }
    };
    // Capture runs on the way down, before the runtime's own listeners on the input.
    root.addEventListener("keydown", check, true);
    root.addEventListener("click", check, true);
  }
}

if (typeof window !== "undefined") {
  await AssistantMount.start();
}
