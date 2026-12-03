/*
 * CalBlue language switch: the pages as written (English), or Chinese.
 *
 * The pages and scripts are written in English and stay the only source of the site's text and
 * structure. For a visitor who reads Chinese, this script swaps each piece of text for its entry
 * in i18n/zh.js, which is keyed by the English text itself. There is no second set of pages and
 * no build step.
 *
 * Which language: `?lang=zh` or `?lang=en` in the address wins and is remembered; otherwise the
 * remembered choice; otherwise the browser's first language (Chinese if it starts with "zh").
 *
 * What is translated: text, and the aria-label, alt, title and placeholder attributes, in the page
 * and in whatever scripts add later. An entry is looked up in this order:
 *   1. blocks:   an element whose pieces of text are translated together (a sentence with a link
 *                in it, a heading with a line break), so the Chinese can order its words freely;
 *   2. text:     one piece of text, anywhere; an entry may differ by where it stands;
 *   3. lists:    "Win · Home · Abronzino Cup": each item on its own; an item with no Chinese stays;
 *   4. patterns: text with a date, a name or a number in it.
 * Text with no entry stays as written. Anything inside translate="no" is left alone.
 * Rendered text is never read back as data by this script; scripts that do so must read before
 * they insert (home-gallery.js reads a parsed copy of gallery.html, not the live page).
 *
 * One dictionary per page: the public pages load i18n/zh.js, the members app loads i18n/zh-app.js.
 * Both set window.CALBLUE_ZH.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'calblue.lang';
  const LANGUAGES = Object.freeze({
    en: Object.freeze({ tag: 'en', label: 'English', hint: 'Switch to English' }),
    zh: Object.freeze({ tag: 'zh-Hans', label: '中文', hint: '切换到中文' }),
  });
  const ATTRIBUTES = ['aria-label', 'alt', 'title', 'placeholder'];
  // Keep in step with scripts/check_i18n.py, which reads the pages the way this script does.
  const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'SVG', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'CODE', 'PRE']);
  const HEADINGS = new Set(['H1', 'H2', 'H3', 'H4']);
  const BLOCK_DEPTH = 4;   // how many elements above a piece of text a block may start
  const BLOCK_PIECES = 24; // a block has at most this many pieces of text
  const SEPARATOR = '\u241E';
  const LIST_SEPARATORS = [' · ', ' • ', ' | '];   // keep in step with scripts/check_i18n.py
  const REVEAL_AFTER_MS = 3000;

  const root = document.documentElement;
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const squash = (value) => String(value).replace(/\s+/g, ' ').trim();

  const language = (value) => {
    const text = String(value || '').trim().toLowerCase();
    if (text === 'en' || text.startsWith('en-') || text.startsWith('en_')) return 'en';
    if (text === 'zh' || text.startsWith('zh-') || text.startsWith('zh_') || text === 'cn') return 'zh';
    return null;
  };
  const readStored = () => {
    try { return language(window.localStorage.getItem(STORAGE_KEY)); } catch (error) { return null; }
  };
  const writeStored = (id) => {
    try { window.localStorage.setItem(STORAGE_KEY, id); } catch (error) { /* the address still carries the choice */ }
  };

  const dictionary = window.CALBLUE_ZH && typeof window.CALBLUE_ZH === 'object' ? window.CALBLUE_ZH : null;
  const requested = language(new URLSearchParams(window.location.search).get('lang'));
  const browser = language((window.navigator.languages && window.navigator.languages[0]) || window.navigator.language) || 'en';
  let active = requested || readStored() || browser;
  if (active === 'zh' && !dictionary) active = 'en';   // nothing to translate with: the pages as written
  if (requested) writeStored(requested);
  const other = active === 'zh' ? 'en' : 'zh';

  root.setAttribute('lang', LANGUAGES[active].tag);
  root.dataset.lang = active;

  // ---------------------------------------------------------------------------------------------
  // The dictionary.

  const entries = (dictionary && dictionary.text) || {};
  const tables = (dictionary && dictionary.tables) || {};
  const blocks = new Map();
  const blockPieces = new Set();
  for (const block of (dictionary && dictionary.blocks) || []) {
    if (!block || !Array.isArray(block.en) || !Array.isArray(block.zh)) continue;
    if (block.en.length < 2 || block.en.length !== block.zh.length) continue;
    const pieces = block.en.map(squash);
    blocks.set(pieces.join(SEPARATOR), block.zh.map(String));
    pieces.forEach((piece) => blockPieces.add(piece));
  }
  const patterns = [];
  for (const pattern of (dictionary && dictionary.patterns) || []) {
    try {
      patterns.push([new RegExp(pattern.match), String(pattern.zh)]);
    } catch (error) { /* a pattern that does not compile translates nothing */ }
  }

  const within = (element, scope) => {
    try { return Boolean(element && element.closest(scope)); } catch (error) { return false; }
  };

  // A pattern's Chinese: $1 is what the first group matched; {t:$1} is that text translated when
  // it has an entry; {month:$1} is that text looked up in the table "month".
  const fill = (template, match, element, depth) => template.replace(/\{(\w+):\$(\d)\}|\$(\d)/g, (whole, table, tableIndex, index) => {
    const value = match[Number(table ? tableIndex : index)];
    if (value === undefined) return '';
    if (!table) return value;
    if (table === 't') {
      const translated = lookup(squash(value), element, depth);
      return translated === null ? value : translated;
    }
    return tables[table] && own(tables[table], value) ? String(tables[table][value]) : value;
  });

  /** The Chinese for one piece of English text where it stands, or null when it has none. */
  function lookup(text, element, depth = 0) {
    if (!text) return null;
    if (own(entries, text)) {
      const entry = entries[text];
      if (typeof entry === 'string') return entry;
      if (!entry || typeof entry !== 'object') return null;
      for (const scope of Object.keys(entry)) {
        if (scope && typeof entry[scope] === 'string' && within(element, scope)) return entry[scope];
      }
      return typeof entry[''] === 'string' ? entry[''] : null;
    }
    if (depth > 3) return null;
    for (const separator of LIST_SEPARATORS) {
      if (!text.includes(separator)) continue;
      let changed = false;
      const items = text.split(separator).map((item) => {
        const chinese = lookup(item, element, depth + 1);
        if (chinese === null) return item;
        changed = true;
        return chinese;
      });
      if (changed) return items.join(separator);
    }
    for (const [expression, template] of patterns) {
      const match = expression.exec(text);
      if (!match) continue;
      const chinese = fill(template, match, element, depth + 1);
      if (chinese !== text) return chinese;   // a pattern whose parts all stayed in English translated nothing
    }
    return null;
  }

  // ---------------------------------------------------------------------------------------------
  // The page.

  const textState = new WeakMap();        // text node -> { english, chinese }
  const attributeState = new WeakMap();   // element -> { name: { english, chinese } }

  const skippedHere = (element) => SKIPPED_TAGS.has(String(element.nodeName).toUpperCase())
    || element.getAttribute('translate') === 'no';
  const skipped = (element) => {
    for (let current = element; current && current.nodeType === 1; current = current.parentNode) {
      if (skippedHere(current)) return true;
    }
    return false;
  };

  // The English of a piece of text, also after this script replaced it.
  const english = (node) => {
    const known = textState.get(node);
    return known && node.data === known.chinese ? known.english : squash(node.data);
  };
  // A heading that now holds Chinese is marked, so lang.css can set it for Chinese type and leave
  // headings that stay in English (a club's name, a player's name) as designed.
  const markHeading = (node) => {
    let element = node.parentNode;
    for (let level = 0; level < 6 && element && element.nodeType === 1; level += 1) {
      if (HEADINGS.has(String(element.nodeName).toUpperCase())) {
        if (!element.hasAttribute('data-zh')) element.setAttribute('data-zh', '');
        return;
      }
      element = element.parentNode;
    }
  };
  const write = (node, text, chinese) => {
    textState.set(node, { english: text, chinese });
    if (node.data !== chinese) node.data = chinese;
    markHeading(node);
  };

  // The pieces of text inside an element, in order; null when there are too many for a block.
  const pieces = (element) => {
    const found = [];
    const visit = (parent) => {
      const children = parent.childNodes;
      for (let index = 0; index < children.length; index += 1) {
        const child = children[index];
        if (child.nodeType === 3) {
          // A piece this script emptied (its Chinese is "") still counts as a piece.
          if (squash(child.data) || textState.has(child)) found.push(child);
          if (found.length > BLOCK_PIECES) return false;
        } else if (child.nodeType === 1 && !skippedHere(child) && !visit(child)) {
          return false;
        }
      }
      return true;
    };
    return visit(element) ? found : null;
  };

  const translateBlock = (node) => {
    let element = node.parentNode;
    for (let level = 0; level < BLOCK_DEPTH && element && element.nodeType === 1; level += 1) {
      const nodes = pieces(element);
      if (!nodes) return false;   // elements further up only hold more
      const chinese = nodes.length > 1 ? blocks.get(nodes.map(english).join(SEPARATOR)) : null;
      if (chinese) {
        nodes.forEach((piece, index) => write(piece, english(piece), chinese[index]));
        return true;
      }
      element = element.parentNode;
    }
    return false;
  };

  const translateText = (node, parentChecked = false) => {
    const parent = node.parentNode;
    if (!parent || parent.nodeType !== 1 || (!parentChecked && skipped(parent))) return;
    const known = textState.get(node);
    if (known && node.data === known.chinese) return;   // this script's own writing
    const text = squash(node.data);
    if (!text) return;
    if (blockPieces.has(text) && translateBlock(node)) return;
    const chinese = lookup(text, parent);
    if (chinese !== null) write(node, text, chinese);
  };

  const translateAttribute = (element, name, elementChecked = false) => {
    if (!elementChecked && skipped(element)) return;
    const value = element.getAttribute(name);
    if (value === null || value === '') return;
    const known = (attributeState.get(element) || {})[name];
    if (known && value === known.chinese) return;
    const text = squash(value);
    const chinese = lookup(text, element);
    if (chinese === null) return;
    const record = attributeState.get(element) || {};
    record[name] = { english: text, chinese };
    attributeState.set(element, record);
    if (value !== chinese) element.setAttribute(name, chinese);
  };

  const walk = (element) => {
    for (const name of ATTRIBUTES) {
      if (element.hasAttribute(name)) translateAttribute(element, name, true);
    }
    const children = element.childNodes;
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      if (child.nodeType === 3) translateText(child, true);
      else if (child.nodeType === 1 && !skippedHere(child)) walk(child);
    }
  };

  const translateTree = (node) => {
    if (node.nodeType === 3) translateText(node);
    else if (node.nodeType === 1 && !skipped(node)) walk(node);
  };

  const onChanges = (records) => {
    for (const record of records) {
      if (record.type === 'childList') {
        for (let index = 0; index < record.addedNodes.length; index += 1) translateTree(record.addedNodes[index]);
      } else if (record.type === 'characterData') {
        translateTree(record.target);
      } else if (record.type === 'attributes') {
        translateAttribute(record.target, record.attributeName);
      }
    }
  };

  // ---------------------------------------------------------------------------------------------
  // The switch: a link to this same page in the other language.

  const addressFor = (id) => {
    const url = new URL(window.location.href);
    url.searchParams.set('lang', id);
    return url.toString();
  };

  const switchLink = (place) => {
    const link = document.createElement('a');
    link.className = `lang-switch lang-switch-${place}`;
    link.setAttribute('data-lang-switch', other);
    link.setAttribute('translate', 'no');
    link.setAttribute('lang', LANGUAGES[other].tag);
    link.setAttribute('hreflang', LANGUAGES[other].tag);
    link.setAttribute('aria-label', LANGUAGES[other].hint);
    link.setAttribute('href', addressFor(other));
    link.textContent = LANGUAGES[other].label;
    return link;
  };

  // A page whose menu is drawn by a script says where the switch goes:
  // <html data-lang-switch-in="a selector">. The switch becomes the last thing in that element, and
  // is put back whenever the script draws the element again.
  const place = root.getAttribute('data-lang-switch-in');
  const placeSwitch = () => {
    let host = null;
    try { host = document.querySelector(place); } catch (error) { return; }
    if (!host || host.querySelector('[data-lang-switch]')) return;
    const link = switchLink('placed');
    if (/^(UL|OL)$/.test(String(host.nodeName).toUpperCase())) {
      const item = document.createElement('li');
      item.className = 'lang-switch-item';
      item.append(link);
      host.append(item);
    } else {
      host.append(link);
    }
  };

  const buildSwitch = () => {
    if (!dictionary || !document.body) return;
    if (place) {
      placeSwitch();
      if (typeof window.MutationObserver === 'function') {
        new window.MutationObserver(placeSwitch).observe(document.body, { subtree: true, childList: true });
      }
      return;
    }
    if (document.querySelector('[data-lang-switch]')) return;
    const nav = document.querySelector('.site-nav');
    if (!nav) {
      document.body.append(switchLink('floating'));
      return;
    }
    // In the menu, before the call-to-action button when the menu ends with one, so the button stays last.
    const last = nav.lastElementChild;
    if (last && last.classList && last.classList.contains('button')) nav.insertBefore(switchLink('menu'), last);
    else nav.append(switchLink('menu'));
    // On a narrow screen the menu is folded away, so the switch also stands beside the menu button.
    // lang.css shows one of the two.
    const toggle = document.querySelector('[data-menu-toggle]');
    if (toggle && toggle.parentNode) toggle.parentNode.insertBefore(switchLink('bar'), toggle);
  };

  // ---------------------------------------------------------------------------------------------
  // Start.

  let revealed = active !== 'zh';
  const reveal = () => {
    if (revealed) return;
    revealed = true;
    root.classList.remove('lang-pending');
  };
  if (!revealed) {
    // lang.css keeps the page out of sight for the moment the English would otherwise show.
    root.classList.add('lang-pending');
    window.setTimeout(reveal, REVEAL_AFTER_MS);
  }

  const start = () => {
    try {
      if (active === 'zh') {
        translateTree(root);
        if (typeof window.MutationObserver === 'function') {
          new window.MutationObserver(onChanges).observe(root, {
            subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES,
          });
        }
      }
      buildSwitch();
    } finally {
      reveal();
    }
  };

  window.CalBlueLang = Object.freeze({
    current: () => active,
    languages: LANGUAGES,
    addressFor,
    /** The Chinese for a piece of English text when the page is in Chinese; otherwise the text. */
    t: (text) => {
      if (active !== 'zh') return text;
      const chinese = lookup(squash(text), null);
      return chinese === null ? text : chinese;
    },
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
