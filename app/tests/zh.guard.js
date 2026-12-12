// The last test on the page: every piece of text the screens showed in the suites below has
// Chinese in i18n/zh-app.js.
//
// When this fails after a change of wording: the failure lists each piece of text as a line to
// paste into i18n/zh-app.js. Give it its Chinese under "text"; when it carries a name, a number
// or a date, write it under "patterns" (the file's header explains how). When the text is test
// data and not the app's own words (an invented player, an invented field), it belongs in
// FIXTURE_DATA below.
import { testAsync } from "./runner.js";
import { recordedText } from "./zh.recorder.js";

/** The suites whose screens are in Chinese. A suite joins this list when its screens are translated. */
export const ZH_SUITES = Object.freeze(["layout", "home", "sign-in", "sign-in code", "sign-in code app", "sessions list",
  "session page", "messages", "sessions app", "app", "identity view", "verification view", "pickup view", "pickup app",
  "pickup sessions", "manage sessions", "check-in", "run list", "attendance", "fees", "admins", "drafts", "league picker",
  "identity league", "presets view", "avatar", "sign-in password", "password", "sign-in password app", "sign-in account",
  "session share", "sign-in link", "sign-in link app", "photos", "photographers", "albums", "album", "(unnamed)"]);

// Test data that stands on a screen by itself: invented people, sessions, fields and addresses.
// A whole piece of text must match; a sentence that only contains a name needs a pattern in the
// dictionary instead.
const FIXTURE_DATA = [
  /^CalBlue app tests$/,   // this page's own title, put back by suites that change it
  /^Invented [A-Za-z-]+( [A-Za-z-]+)?( \d+)?$/,   // Invented Player 7, Invented pickup 12, Invented Park, Invented east-coast field
  /^Invented Park, Field \d+( \()?$/,
  /^\d+ Invented Road$/,
  /^Invented Rovers vs CalBlue$/,
  /^(Other invented account game|Updated invented (game|organizer)|Refreshed invented organizer|Only the invented title changed)$/,
  /^(Choose another invented title\.|New draft saved despite a lost response|Reviewed existing fall-back instant)$/,
  /^(Updated account display|Updated administrator|Second account|New account|Changed name)$/,
  /^(First|Second) private identity$/,
  /^Fair Oaks Park Field \d+$/,
  /^(Practice field|Field closed)$/,
  /^(Thursday pickup|Tuesday training)$/,   // two sessions' titles
  /^[A-Z][a-z]+ Example:?$/,   // Sam Example; "Kim Example:" where a line has a name and nothing after it
  /^(Guest [A-Z][a-z]*|Walk In)$/,   // Guest One, Guest G
  /^(Legal )?Demo( \d+| Child| Identity| Member)$/,
  /^· (Legal Demo \d+|Invented legal name)$/,
  /^Name %_ literal$/,
  /^[A-Z]{2}(, [A-Z]{2})*$/,   // positions: CM, CF
  /^(Black|White|Visitors|Reds) \d+\/\d+$/,   // a team and how full it is
  /^[^\s@]+@[^\s@]+\.[a-z]+$/,   // an email address
  /^(· )?<(img src=x onerror|svg onload|script).*$/,   // what the suites type to see that it is shown as text
  /^Bring both shirts\.?$/,   // a session's notes
  /^(First|Second)\.$/,   // two messages of the notice suite
  /^(Replacement view|Next route|Other route|Another route|360px layout fixture)$/,
];

const LIST_SEPARATORS = [" · ", " • ", " | "];   // as in i18n/lang.js

function dictionaryFrame() {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.addEventListener("load", () => resolve(frame), { once: true });
    frame.addEventListener("error", () => reject(new Error("the app dictionary page did not load")), { once: true });
    frame.src = "../../i18n/tests/fixture-app.html?lang=zh";
    document.body.append(frame);
  });
}

export function chineseGuardTest() {
  testAsync("[language] every piece of text these suites showed has Chinese in i18n/zh-app.js", async (t) => {
    const shown = recordedText();
    const frame = await dictionaryFrame();
    try {
      const { CalBlueLang, CALBLUE_ZH } = frame.contentWindow;
      t.assert(CalBlueLang && CalBlueLang.current() === "zh", "the app dictionary page is in Chinese");
      if (!CalBlueLang || !CALBLUE_ZH) return;
      const keep = new Set(CALBLUE_ZH.keep || []);
      const names = (CALBLUE_ZH.names || []).map((name) => new RegExp(name));
      // A piece of a sentence that is translated as a whole ("blocks") has its Chinese there.
      const pieces = new Set((CALBLUE_ZH.blocks || []).flatMap((block) => block.en.map((piece) => piece.replace(/\s+/g, " ").trim())));
      const covered = (text, depth = 0) => {
        if (!/[A-Za-z]/.test(text) || keep.has(text) || pieces.has(text) || names.some((name) => name.test(text))) return true;
        if (FIXTURE_DATA.some((data) => data.test(text))) return true;
        if (depth < 3) {
          for (const separator of LIST_SEPARATORS) {
            if (text.includes(separator)) return text.split(separator).every((item) => covered(item, depth + 1));
          }
        }
        return CalBlueLang.t(text) !== text;
      };
      const missing = [];
      let later = 0;
      for (const [text, suites] of shown) {
        if (covered(text)) continue;
        if ([...suites].some((suite) => ZH_SUITES.includes(suite))) missing.push(text);
        else later += 1;
      }
      t.assert(shown.size > 200, `the suites showed ${shown.size} pieces of text; the recorder may have missed them`);
      t.equal(missing.length, 0, `${missing.length} piece(s) of text have no Chinese in i18n/zh-app.js `
        + `(${later} more are from suites that are not in ZH_SUITES yet):\n`
        + missing.slice(0, 80).map((text) => `        ${JSON.stringify(text)}: "",`).join("\n")
        + (missing.length > 80 ? `\n        … and ${missing.length - 80} more` : ""));
    } finally { frame.remove(); }
  });
}
