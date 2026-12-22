// Mounts the lab's assistant in its page.
import { TOWN } from "./js/catalog-data.js";
import { loadTabByokSetup } from "./runtime/byok.js";
import { AiSetup } from "./js/lib/ai-setup.js";

export class AssistantMount {
  static GREETING = "I can tell you our tests, prices, report times and fasting rules, find free home-collection or walk-in slots, and take you to the counter to book one.";

  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
        ...(await AssistantMount.inference()),
      });
      const { engine } = booted;
      const needsKey = !engine.mockLLM && !engine.publisherFundedLLM && !AssistantMount.usingTownModel && (!engine.byokKey || engine.byokKey === "demo");
      status.textContent = needsKey
        ? "The desk's assistant needs your AI provider key: add it in AI model settings below. The rest of the page works without it."
        : AssistantMount.usingTownModel
        ? "Assistant connected, on a free shared model. You can use your own AI provider in AI model settings."
        : "Assistant connected to this page.";
      const first = document.querySelector("#ns-msgs .ns-msg.bot");
      if (first && !needsKey) {
        first.textContent = AssistantMount.GREETING;
      }
      return engine;
    } catch (error) {
      status.textContent = "The assistant could not load. You can still use the page directly.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Use the town's free, rate-limited model when the visitor has set up no provider of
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
    AiSetup.installRetry(window, { onWait: AssistantMount.showWait });
    const setup = loadTabByokSetup();
    if (setup.key) {
      // The visitor's own key: send it to its own provider, with a model that provider has.
      const fixed = await AiSetup.resolve(setup);
      for (const note of fixed.notes || []) {
        console.info(`Lab AI setup: ${note}`);
      }
      delete fixed.notes;
      return fixed;
    }
    if (!TOWN.inference_url) {
      return {};
    }
    AssistantMount.usingTownModel = true;
    return { byokKey: TOWN.inference_token, router: TOWN.inference_url };
  }
}

if (typeof window !== "undefined") {
  await AssistantMount.start();
}
