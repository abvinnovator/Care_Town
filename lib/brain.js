// One LLM call that must come back as a decision in JSON. Used by the visitor's agent in the
// browser and by each lab's agent on its own server. There is no rule-based stand-in: with
// no model there is no decision, and the caller is told why.

export class BrainError extends Error {}

export class Brain {
  /**
   * :param base: An OpenAI-compatible base URL, such as https://api.groq.com/openai/v1.
   * :param tries: How often the model may correct a decision that `check` turned down.
   */
  constructor({ base, key, model, fetcher = (...a) => globalThis.fetch(...a), tries = 3 }) {
    Object.assign(this, { base: String(base || "").replace(/\/$/, ""), key, model, fetcher, tries, calls: 0 });
  }

  /**
   * Ask for one decision.
   *
   * :param system: Who the model is and what it may answer.
   * :param facts: Plain JSON the model decides from.
   * :param check: Returns "" for a decision that may be used, or the reason it may not. The
   *     reason goes back to the model, which decides again.
   */
  async decide(system, facts, check = () => "") {
    const messages = [{ role: "system", content: `${system}\nAnswer with one JSON object and nothing else.` }, { role: "user", content: JSON.stringify(facts) }];
    let problem = "";
    for (let i = 0; i < this.tries; i += 1) {
      const text = await this.complete(messages);
      const answer = readJson(text);
      problem = answer ? check(answer) : "It was not one JSON object.";
      if (!problem) return answer;
      messages.push({ role: "assistant", content: text.slice(0, 1500) || "(empty)" }, { role: "user", content: `That cannot be used: ${problem} Decide again, as JSON.` });
    }
    throw new BrainError(`The AI model gave no usable decision. ${problem}`);
  }

  async complete(messages) {
    if (!this.base || !this.key) throw new BrainError("No AI model is set up.");
    let extras = { response_format: { type: "json_object" }, max_tokens: 1000 };
    for (;;) {
      this.calls += 1;
      let response;
      try {
        response = await this.fetcher(`${this.base}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.key}` },
          body: JSON.stringify({ model: this.model, messages, ...extras }),
        });
      } catch {
        throw new BrainError("The AI provider could not be reached.");
      }
      // Not every provider knows these two options. Ask once more without them.
      if (response.status === 400 && extras.max_tokens) { extras = {}; continue; }
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const said = (Array.isArray(body) ? body[0] : body)?.error;
        throw new BrainError(`The AI provider answered ${response.status}. ${String(said?.message || said || "").slice(0, 220)}`.trim());
      }
      const content = (await response.json()).choices?.[0]?.message?.content;
      return typeof content === "string" ? content : (content || []).map((c) => c.text || "").join("");
    }
  }
}

/** The JSON object in a model's answer, also when it is wrapped in a code fence or in words. */
export function readJson(text) {
  const s = String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "");
  for (let end = s.lastIndexOf("}"), start = s.indexOf("{"); start >= 0 && end > start; start = s.indexOf("{", start + 1)) {
    try {
      const value = JSON.parse(s.slice(start, end + 1));
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* Try from the next brace. */ }
  }
  return null;
}

/** Whole numbers written in some words, such as 1260 in "₹1,260". */
export function numbersIn(text) {
  return [...String(text || "").matchAll(/(?<![\d-])\d[\d,]*(?![\d-])/g)].map((m) => Number(m[0].replace(/,/g, "")));
}
