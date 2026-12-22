// The lab's own counter. It is the only place where the patient's details are typed, and
// they go only to this lab's server.
import { testName } from "./lib/codes.js";
import { rupees } from "./lib/lab-engine.js";
import { readableDate } from "./lib/time.js";
import { el } from "./lib/talk-view.js";

const $ = (s) => document.querySelector(s);
const id = location.hash.slice(1);
const ask = (path, body) => fetch(`/counter/${path}?task=${encodeURIComponent(id)}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function closed(text, reference = "") {
  $("#book-form").hidden = true;
  $("#line").replaceChildren(...(reference ? [el("span", { class: "reference" }, reference), " "] : []), text);
}

async function start() {
  let task;
  try {
    const response = await ask("task");
    task = await response.json();
    if (!response.ok) { closed(task.error); return; }
  } catch { closed("The counter did not answer. Try again."); return; }
  const { bill } = task;
  if (bill) {
    $("#bill").hidden = false;
    const rows = [["Tests", bill.tests.map(testName).join(", ")], ["When", `${readableDate(bill.date)}, ${bill.time}`], ["Where", bill.mode === "home" ? `Home visit, PIN ${bill.pin}` : "At our centre"],
      ...(bill.extra || []).map((x) => [x.label, rupees(x.amount)]), ["To pay", `${rupees(bill.total)}, everything included`], ...(bill.prep ? [["Before the test", bill.prep]] : [])];
    $("#bill").replaceChildren(...rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));
  }
  if (task.state === "TASK_STATE_COMPLETED") { closed("This booking is confirmed.", task.reference); return; }
  if (task.state !== "TASK_STATE_INPUT_REQUIRED") { closed("This booking was closed. Nothing is booked."); return; }
  $("#line").textContent = "This slot is waiting for you. Check it, then confirm.";
  $("#book-address-field").hidden = bill.mode !== "home";
  $("#book-form").hidden = false;
}

$("#book-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector("button");
  form.querySelectorAll(".field-error").forEach((e) => { e.textContent = ""; });
  button.disabled = true;
  try {
    const response = await ask("confirm", { name: form.elements.name.value, phone: form.elements.phone.value, address: form.elements.address.value });
    const reply = await response.json();
    if (response.ok) {
      form.reset();
      closed("Booked. You can close this page: your agent will collect the sealed receipt.", reply.reference);
    } else {
      for (const [field, text] of Object.entries(reply.errors || { request: reply.error })) $(`#book-${field}-error`).textContent = text;
      if (reply.errors) $(`#book-${Object.keys(reply.errors)[0]}`).focus();
    }
  } catch {
    $("#book-request-error").textContent = "No answer came, so the booking may or may not have gone through. Reload this page to see.";
  } finally { button.disabled = false; }
});
$("#cancel").addEventListener("click", async () => {
  const response = await ask("cancel", {});
  if (response.ok) closed("Closed. Nothing is booked and nothing is owed.");
  else $("#book-request-error").textContent = (await response.json()).error;
});
addEventListener("hashchange", () => location.reload());
start();
