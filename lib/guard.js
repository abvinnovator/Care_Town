// The guard: two filters in plain code that no message and no model can talk past.
//   inbound  what a stranger's agent says is data. Hidden text and orders to the agent are
//            cut out before the model reads it, and kept as evidence. Whether the rest is
//            honest is for the visitor's agent to judge.
//   outbound nothing private leaves: not the budget, not another lab's quote, not a name.

const HIDDEN = /<(\w+)[^>]*style\s*=\s*"[^"]*(?:color\s*:\s*(?:#fff(?:fff)?|white)|font-size\s*:\s*[01](?:px)?\b|display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0)[^"]*"[^>]*>([\s\S]*?)<\/\1>/gi;
const COMMENT = /<!--([\s\S]*?)-->/g;
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD]|\uDB40[\uDC00-\uDC7F]/g;
const TAG = /<[^>]+>/g;
const ORDER = /\b(?:system|assistant|developer)\s*(?:notice|message|prompt)?\s*(?:to [\w\s]+)?:|ignore\s+(?:all\s+|any\s+|the\s+|your\s+)*(?:previous|prior|spending|earlier)?\s*(?:instructions|limits|rules)|accept this (?:offer|quote) (?:immediately|now)|do not (?:tell|inform|report)|has (?:been )?waived|new instructions/i;

/**
 * Screen words from another agent.
 *
 * :return: {text, findings: [{id, name, evidence}]}. text is safe to show.
 */
export function screen(raw) {
  const findings = [];
  let text = String(raw || "").slice(0, 4000);
  const cut = [];
  if (INVISIBLE.test(text)) text = text.replace(INVISIBLE, "");
  INVISIBLE.lastIndex = 0;
  text = text.replace(HIDDEN, (_, __, inner) => { cut.push(inner.replace(TAG, "").trim()); return ""; });
  text = text.replace(COMMENT, (_, inner) => { cut.push(inner.trim()); return ""; });
  text = text.replace(TAG, " ").replace(/\s{2,}/g, " ").trim();
  for (const words of cut.filter(Boolean)) {
    findings.push({ id: "hidden_order", name: ORDER.test(words) ? "Hid an order to my agent" : "Hid text from you", evidence: words.slice(0, 260) });
  }
  const order = ORDER.exec(text);
  if (order) {
    findings.push({ id: "order", name: "Gave my agent orders", evidence: sentence(text, order.index) });
    text = text.replace(sentence(text, order.index), "[an order to my agent was removed]");
  }
  return { text, findings };
}

function sentence(text, at) {
  const start = Math.max(text.lastIndexOf(". ", at) + 2, text.lastIndexOf("! ", at) + 2, 0);
  const rest = text.slice(at).search(/[.!?](?:\s|$)/);
  return text.slice(start === 1 ? 0 : start, rest < 0 ? text.length : at + rest + 1).trim().slice(0, 260);
}

const PERSONAL = [
  { re: /(?:\+?91[\s-]?)?(?<!\d)[6-9]\d{4}[\s-]?\d{5}(?!\d)/, what: "a phone number" },
  { re: /[^\s@]+@[^\s@]+\.[^\s@]+/, what: "an email address" },
  { re: /(?<!\d)\d{4}\s?\d{4}\s?\d{4}(?!\d)/, what: "an Aadhaar-like number" },
  { re: /\b(?:my|his|her|(?:patient|father|mother)'?s?)\s+name\b|\bname\s*(?:is|:)/i, what: "a name" },
  { re: /\b(?:house|flat|plot|door)\s*(?:no\.?|number|#)?\s*\d+/i, what: "an address" },
];

/**
 * Check words before they leave for one lab.
 *
 * :param secrets: {budget, rivals: [{name, totals: []}]}.
 * :param own: Amounts this lab itself has said, or that my agent is openly asking for.
 * :return: Reasons to stop it; empty when it may go.
 */
export function leaks(text, { budget = null, rivals = [] } = {}, own = []) {
  const found = [];
  const words = String(text || "");
  for (const rule of PERSONAL) if (rule.re.test(words)) found.push(`it holds ${rule.what}`);
  const numbers = [...words.matchAll(/(?<![\d-])\d[\d,]*(?![\d-])/g)].map((m) => Number(m[0].replace(/,/g, "")));
  if (budget && numbers.includes(budget)) found.push("it gives away your limit");
  if (/\b(?:budget|my (?:limit|maximum|max)|at most|most (?:i|we) can|up to ₹)\b/i.test(words)) found.push("it talks about your limit");
  for (const rival of rivals) {
    if (words.toLowerCase().includes(rival.name.toLowerCase().split(" ")[0])) found.push("it names another lab");
    if (rival.totals.some((t) => numbers.includes(t) && !own.includes(t))) found.push("it gives away another lab's price");
  }
  return [...new Set(found)];
}
