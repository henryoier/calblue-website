import { typedSearch, TYPED_SEARCH_MS } from "../views/typed-search.js";
import { html, mount } from "../js/dom.js";
import { testAsync } from "./runner.js";

// Native DOM tests for searching while typing. The clock is the test's own: nothing waits.
function typedFixture() {
  const root = document.createElement("div");
  mount(root, html`<label>Name <input id="typed-q" type="search"></label><label>Other <input id="typed-other" type="text"></label>`);
  document.body.append(root);
  const timers = new Map();
  const delays = [];
  const runs = [];
  let next = 1;
  const control = typedSearch(root, "#typed-q", (text, field) => runs.push({ text, field }), {
    later: (task, ms) => { const id = next; next += 1; timers.set(id, task); delays.push(ms); return id; },
    cancelLater: (id) => { timers.delete(id); },
  });
  const field = root.querySelector("#typed-q");
  return { root, field, other: root.querySelector("#typed-other"), runs, delays, timers, control,
    type(text, target = field, kind = "input") {
      target.value = text;
      target.dispatchEvent(new Event(kind, { bubbles: true }));
    },
    // The pause after the last key is over.
    elapse() { const tasks = [...timers.values()]; timers.clear(); for (const task of tasks) task(); },
    dispose() { control.dispose(); root.remove(); } };
}

testAsync("[typed search] one search for a burst of keys, a moment after the last one, with what the field holds then", async (t) => {
  const view = typedFixture();
  try {
    t.equal(TYPED_SEARCH_MS, 300);
    view.type("a"); view.type("ab"); view.type("abc");
    t.equal(view.timers.size, 1, "each key puts off the search; one is waiting");
    t.equal(view.delays.join(","), "300,300,300");
    t.equal(view.runs.length, 0, "nothing is searched for while the keys come");
    view.elapse();
    t.equal(view.runs.length, 1);
    t.equal(view.runs[0].text, "abc");
    t.equal(view.runs[0].field, view.field);
    view.elapse();
    t.equal(view.runs.length, 1, "one pause, one search");
    // The search is for what the field holds when the pause ends.
    view.type("abcd");
    view.field.value = "abcde";
    view.elapse();
    t.equal(view.runs[1].text, "abcde");
    t.equal(view.field.value, "abcde", "the field is never written to");
  } finally { view.dispose(); }
});

testAsync("[typed search] another field searches for nothing, and the end of a composition counts as typing", async (t) => {
  const view = typedFixture();
  try {
    view.type("something", view.other);
    t.equal(view.timers.size, 0);
    // An input method hands over a character: Chinese typed as pinyin, or a phone's suggested word.
    view.type("秦", view.field, "compositionend");
    t.equal(view.timers.size, 1);
    view.elapse();
    t.equal(view.runs.length, 1);
    t.equal(view.runs[0].text, "秦");
    // Other events in the field are not typing.
    for (const kind of ["focus", "blur", "keydown", "change", "compositionstart"]) view.field.dispatchEvent(new Event(kind, { bubbles: true }));
    t.equal(view.timers.size, 0);
  } finally { view.dispose(); }
});

testAsync("[typed search] a field that left the page is not searched for, and cancel and dispose drop a waiting search", async (t) => {
  const gone = typedFixture();
  try {
    gone.type("abc");
    gone.field.remove();
    gone.elapse();
    t.equal(gone.runs.length, 0, "the screen drew the field again: what was typed into the old one is gone");
  } finally { gone.dispose(); }
  const view = typedFixture();
  try {
    view.type("abc");
    view.control.cancel();
    t.equal(view.timers.size, 0);
    view.control.cancel();
    view.elapse();
    t.equal(view.runs.length, 0);
    view.type("abcd");
    t.equal(view.timers.size, 1, "cancelling one search does not stop the next");
    view.control.dispose();
    t.equal(view.timers.size, 0, "leaving drops the search that was waiting");
    view.type("abcde");
    t.equal(view.timers.size, 0, "and nothing is listened for afterwards");
    view.control.dispose();
    t.equal(view.runs.length, 0);
  } finally { view.dispose(); }
});

testAsync("[typed search] left to itself it uses the browser's clock", async (t) => {
  const root = document.createElement("div");
  mount(root, html`<label>Name <input id="typed-real" type="search"></label>`);
  document.body.append(root);
  const runs = [];
  const control = typedSearch(root, "#typed-real", (text) => runs.push(text), { delay: 0 });
  try {
    const field = root.querySelector("#typed-real");
    field.value = "ab";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    t.equal(runs.length, 0, "never in the same moment as the key");
    for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    t.equal(runs.join("|"), "ab");
  } finally { control.dispose(); root.remove(); }
});
