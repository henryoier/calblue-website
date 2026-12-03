// Records every piece of text the app's screens show while the suites run, and which suite
// showed it. The last test on the page (zh.guard.js) then asks that each piece has Chinese.
//
// The app's Chinese is not written into the screens: i18n/lang.js swaps each piece of text for
// its entry in i18n/zh-app.js. So what has to be known is every piece of text the screens can
// show, and the suites on this page are where the screens are driven through their states.
import { onTestStart } from "./runner.js";

// Keep in step with i18n/lang.js: the same elements are left alone, the same attributes are read.
const SKIPPED = new Set(["SCRIPT", "STYLE", "SVG", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "CODE", "PRE"]);
const ATTRIBUTES = ["aria-label", "alt", "title", "placeholder"];
const OPTIONS = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES };

const squash = (value) => String(value).replace(/\s+/g, " ").trim();
const seen = new Map();   // text -> the suites that showed it
let suite = "(page)";

function note(value) {
  const text = squash(value);
  if (!text || !/[A-Za-z]/.test(text)) return;
  let suites = seen.get(text);
  if (!suites) { suites = new Set(); seen.set(text, suites); }
  suites.add(suite);
}

const leftAlone = (element) => SKIPPED.has(element.nodeName.toUpperCase()) || element.getAttribute("translate") === "no"
  || element.id === "out";   // #out is this page's own report
function inside(node) {
  for (let element = node.nodeType === 1 ? node : node.parentNode; element && element.nodeType === 1; element = element.parentNode) {
    if (leftAlone(element)) return true;
  }
  return false;
}
function walk(node) {
  if (node.nodeType === 3) { note(node.data); return; }
  if (node.nodeType !== 1 || leftAlone(node)) return;
  for (const name of ATTRIBUTES) { if (node.hasAttribute(name)) note(node.getAttribute(name)); }
  for (const child of node.childNodes) walk(child);
}
function read(records) {
  for (const record of records) {
    if (inside(record.target)) continue;
    if (record.type === "childList") record.addedNodes.forEach(walk);
    else if (record.type === "characterData") note(record.target.data);
    else note(record.target.getAttribute(record.attributeName) || "");
  }
}

const observer = new MutationObserver(read);
observer.observe(document.documentElement, OPTIONS);

// Some suites draw a screen into an element they never put into the page, where the page's
// observer does not reach. Every screen is drawn with replaceChildren (app/js/dom.js), so the
// first drawing into such an element starts a watch on its tree.
const watched = new WeakSet();
const replaceChildren = Element.prototype.replaceChildren;
let recording = true;
Element.prototype.replaceChildren = function replaceChildrenRecorded(...nodes) {
  const result = replaceChildren.apply(this, nodes);
  if (recording) {
    const top = this.getRootNode();
    if (top !== document && !watched.has(top)) {
      watched.add(top);
      observer.observe(top, OPTIONS);
      if (!inside(this)) walk(this);
    }
  }
  return result;
};

const suiteOf = (name) => { const match = /^\[([^\]]+)\]/.exec(String(name)); return match ? match[1] : "(unnamed)"; };
onTestStart((name) => {
  if (!recording) return;
  read(observer.takeRecords());   // what the test before this one showed last
  suite = suiteOf(name);
});

/** Stops recording and returns what was shown: a Map from each piece of text to the suites that showed it. */
export function recordedText() {
  if (recording) {
    read(observer.takeRecords());
    observer.disconnect();
    Element.prototype.replaceChildren = replaceChildren;
    recording = false;
  }
  return seen;
}
