// Which AI model this page thinks with: the visitor's own key from "AI model settings", or
// Pakka's endpoint when one is set. The help desk and the bargaining agent use the same one.
import { TOWN } from "./town-data.js";
import { loadTabByokSetup } from "../runtime/byok.js";
import { AiSetup } from "./lib/ai-setup.js";

const waiters = new Set();
/** Hear about waits for a provider's limit: f(ms, why). */
export const onAiWait = (f) => waiters.add(f);

/** {base, key, model, own} for the model to use now, or null when none is set up. */
export async function currentAi() {
  AiSetup.installRetry(window, { onWait: (ms, why) => waiters.forEach((f) => f(ms, why)) });
  const setup = loadTabByokSetup();
  if (setup.key && setup.key !== "demo") {
    const fixed = await AiSetup.resolve(setup);
    return { own: true, fixed, base: fixed.router || setup.router || TOWN.default_router, key: setup.key, model: fixed.model || setup.model || TOWN.model };
  }
  return TOWN.inference_url ? { own: false, base: TOWN.inference_url, key: TOWN.inference_token, model: TOWN.model } : null;
}
