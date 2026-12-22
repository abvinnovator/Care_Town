// This lab's own copy of one talk, checked message by message in the reader's browser.
import { CATALOG } from "./catalog-data.js";
import { KeyRing, checkChain, messageHash } from "./lib/seal.js";
import { textOf } from "./lib/a2a.js";
import { entryItem, short } from "./lib/talk-view.js";

const keys = new KeyRing();
const names = { me: "The visitor's agent", lab: `${CATALOG.provider.name} (us)` };
let shown = 0;

function remember(id) {
  try {
    const talks = JSON.parse(localStorage.getItem("lab-talks") || "[]").filter((t) => t.id !== id);
    localStorage.setItem("lab-talks", JSON.stringify([{ id, at: Date.now() }, ...talks].slice(0, 10)));
  } catch { /* The list is a convenience. */ }
}

async function read() {
  const id = location.hash.slice(1);
  const line = document.querySelector("#chain");
  if (!id) { line.textContent = "Open this page from a talk: the address needs its number."; return; }
  let book;
  try {
    const response = await fetch(`/talks/${encodeURIComponent(id)}`);
    book = await response.json();
    if (!response.ok) { line.textContent = "We have no such talk. Talks are kept for three days."; return; }
  } catch { line.textContent = "Our book did not open. Try again."; return; }
  if (!shown) remember(id);
  if (book.messages.length !== shown) {
    const list = document.querySelector("#talk");
    for (const message of book.messages.slice(shown)) {
      list.append(entryItem({ message, hash: await messageHash(message), from: message.role === "ROLE_USER" ? "me" : "lab", text: textOf(message), notes: [] }, names, { keys }));
    }
    shown = book.messages.length;
    const checked = await checkChain(book.messages, { keys });
    line.className = `chain ${checked.ok ? "is-good" : "is-bad"}`;
    line.textContent = checked.ok ? `${shown} messages, every seal intact. The book ends in ${short(checked.head)}, and so must the visitor's copy.` : `This book does not hold together: ${checked.reason}`;
  }
  setTimeout(read, 3000);
}

addEventListener("hashchange", () => location.reload());
read();
