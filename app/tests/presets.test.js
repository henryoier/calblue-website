// Presets on Manage sessions: the block that lists them, and what the management screen does with
// one. Invented sessions, names and ids; every operation is a local double.
import { presetsBlock } from "../views/presets.js";
import { pickupView } from "../views/pickup.js";
import { presetClean } from "../js/presets.js";
import { testAsync } from "./runner.js";
import { pickupTestOptions, pickupTestRow, pickupTestService, pickupTestSettle, pickupTestSubmit } from "./pickup.test.js";

const id = (number) => `c0380000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const TEAM = pickupTestOptions().teams[0].id;
// Monday December 7, 2026, 10:00 in Los Angeles: the Thursday after it is December 10.
const MONDAY = Date.parse("2026-12-07T18:00:00Z");
const failing = (code) => { const error = new Error("raw detail"); error.code = code; return error; };

export function presetTestRow(number = 1, values = {}) {
  return presetClean({ id: id(number), name: "Thursday pickup", game_type: "pickup", team_id: TEAM, venue_id: null,
    title: "Thursday pickup", field_label: "Fair Oaks Park Field 2", timezone: "America/Los_Angeles", weekday: 4,
    start_clock: "19:05", gather_minutes: 20, duration_minutes: 95, opens_minutes: null, closes_minutes: 120, capacity: 22,
    kit_color: "Black or white", notes: null, teams: [{ name: "Black", capacity: 11 }, { name: "White", capacity: 11 }],
    updated_at: "2026-12-03T05:00:00+00:00", ...values });
}

/** A double of the preset service: records each call; `fail` names a call and the code it ends with. */
export function presetTestService({ presets = [presetTestRow()], fail = {}, gates = {} } = {}) {
  const calls = { list: [], saveFrom: [], remove: [], update: [] };
  const state = { presets: [...presets] };
  const answer = async (name, value) => {
    if (gates[name]) await gates[name];
    if (fail[name]) throw failing(fail[name]);
    return value();
  };
  return { calls, state,
    list: (...args) => { calls.list.push(args); return answer("list", () => state.presets.map((preset) => ({ ...preset }))); },
    saveFrom: (session, name, options = {}) => { calls.saveFrom.push([session, name, options]); return answer("saveFrom", () => {
      const existing = state.presets.find((preset) => preset.name.toLowerCase() === name.toLowerCase());
      if (existing && !options.replace) throw failing("exists");
      const saved = presetTestRow(900 + calls.saveFrom.length, { name });
      state.presets = [...state.presets.filter((preset) => preset !== existing), saved];
      return saved;
    }); },
    remove: (preset) => { calls.remove.push([preset]); return answer("remove", () => {
      state.presets = state.presets.filter((item) => item.id !== preset);
      return { id: preset };
    }); },
    // Changes a preset where it stands: the name, and of the details what these tests look at.
    update: (preset, name, details) => { calls.update.push([preset, name, details]); return answer("update", () => {
      const current = state.presets.find((item) => item.id === preset.id);
      if (!current) throw failing("missing");
      if (state.presets.some((item) => item !== current && item.name.toLowerCase() === name.toLowerCase())) throw failing("exists");
      const saved = presetClean({ ...current, name, title: details.title, game_type: details.game_type, kit_color: details.kit_color,
        capacity: details.capacity, teams: details.teams, updated_at: "2026-12-14T06:00:00.123456+00:00" });
      state.presets = state.presets.map((item) => (item === current ? saved : item));
      return saved;
    }); } };
}

async function withBlock(setup, run) {
  const previousFocus = document.activeElement;
  const root = document.createElement("div"); root.className = "app-pickup"; document.body.append(root);
  const presets = setup.presets === undefined ? presetTestService() : setup.presets;
  const started = [];
  const block = presetsBlock(root, { presets, onStart: (draft, preset) => started.push({ draft, preset }), now: () => MONDAY, ...setup.options });
  const view = { root, presets, block, started,
    rows: () => [...root.querySelectorAll("[data-preset]")],
    button: (action, preset) => root.querySelector(`[data-presets="${action}"]${preset ? `[data-preset-id="${preset}"]` : ""}`),
    form: () => root.querySelector("[data-presets-save]"), name: () => root.querySelector("#preset-name"),
    status: () => root.querySelector("[data-presets-status]"),
    text: () => root.textContent.replace(/\s+/g, " ").trim() };
  try { await pickupTestSettle(); await run(view); }
  finally {
    block.dispose(); root.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[presets view] each preset shows its name and what it holds: type, weekday, time, place and teams", async (t) => {
  const presets = presetTestService({ presets: [presetTestRow(1), presetTestRow(2, { name: "Tuesday training", game_type: "training",
    weekday: 2, start_clock: "09:00", field_label: null, teams: [], capacity: 30 }),
  presetTestRow(3, { name: "Saturday game", game_type: "friendly", weekday: 6, start_clock: "12:30", teams: [], capacity: null })] });
  await withBlock({ presets }, async (view) => {
    t.equal(view.root.querySelector("h2").textContent, "Quick draft");
    const fold = () => view.root.querySelector("[data-presets-fold]");
    t.equal(fold().open, false);
    t.equal(fold().querySelector("#presets-title").textContent, "Manage presets");
    const shortcuts = [...view.root.querySelectorAll('[data-presets="quick"]')];
    t.equal(shortcuts.map((button) => button.textContent).join("|"), "Thursday pickup|Tuesday training|Saturday game");
    t.assert(shortcuts.every((button) => !fold().contains(button) && button.getAttribute("translate") === "no"));
    shortcuts[1].click();
    t.equal(view.started[0].preset.id, id(2));
    t.equal(view.started[0].draft.game_type, "training");
    t.equal(view.root.querySelector("[data-presets-count]").textContent, String(view.root.querySelectorAll("[data-preset]").length));
    // Opened by the admin, it stays open when it is drawn again; closed, it stays closed.
    fold().querySelector("summary").click();
    fold().open = true;   // what the browser does after the click
    view.root.querySelector('[data-presets="ask"]').click();
    t.equal(fold().open, true, "the question is shown");
    view.root.querySelector('[data-presets="keep"]').click();
    t.equal(fold().open, true, "still open: the admin opened it");
    fold().querySelector("summary").click();
    fold().open = false;
    view.root.querySelector('[data-presets="ask"]').click();
    t.equal(fold().open, true, "it opens by itself when it has something to ask");
    view.root.querySelector('[data-presets="keep"]').click();
    t.equal(fold().open, false, "and closes again, as the admin left it");
    t.assert(view.text().includes("Start a draft from one, and only the date is left to check."), view.text());
    const lines = view.rows().map((row) => row.querySelector(".app-presets-about").textContent.replace(/\s+/g, " ").trim());
    t.equal(lines.join(" | "), "Thursday pickup Pickup Every Thursday 7:05 PM Fair Oaks Park Field 2 Teams: Black 11, White 11"
      + " | Tuesday training Training Every Tuesday 9:00 AM One list, limit 30"
      + " | Saturday game Game Every Saturday 12:30 PM Fair Oaks Park Field 2 One list, no limit");
    for (const row of view.rows()) {
      t.equal(row.querySelector("strong").getAttribute("translate"), "no", "a name that was typed is not translated");
      t.equal([...row.querySelectorAll("button")].map((button) => button.textContent).join("|"), "New draft from this preset|Delete preset");
    }
    t.equal(view.rows()[0].querySelectorAll('[translate="no"]').length, 4, "the name, the field and the two team names");
    t.equal(view.status().textContent, "");
    t.equal(view.presets.calls.list.length, 1);
  });
});

testAsync("[presets view] with no preset, with the list not loading, and for an account that is not an admin", async (t) => {
  await withBlock({ presets: presetTestService({ presets: [] }) }, async (view) => {
    t.equal(view.root.querySelector("[data-presets-none]").textContent, 'No preset yet. Use "Save as a preset" on a session below.');
    t.equal(view.root.querySelectorAll("button").length, 0);
  });
  const failures = { list: "load_failed" };
  const presets = presetTestService({ fail: failures });
  await withBlock({ presets }, async (view) => {
    t.assert(view.text().includes("The presets could not be loaded."), view.text());
    delete failures.list;
    view.button("reload").click();
    await pickupTestSettle();
    t.equal(view.rows().length, 1);
  });
  await withBlock({ presets: presetTestService({ fail: { list: "access_denied" } }) }, async (view) => {
    t.equal(view.root.querySelector("[data-presets-none]").textContent, "Only admins can use presets.");
    t.equal(view.block.saveFrom(pickupTestRow(1)), false, "nothing to save a session into");
    t.equal(view.form(), null);
  });
  await withBlock({ presets: null }, async (view) => { t.equal(view.root.childNodes.length, 0, "without a preset service there is no block"); });
});

testAsync("[presets view] starting a draft hands over the preset's details for the next such weekday", async (t) => {
  await withBlock({}, async (view) => {
    view.button("start", id(1)).click();
    t.equal(view.started.length, 1);
    const { draft, preset } = view.started[0];
    t.equal(preset.name, "Thursday pickup");
    t.equal(`${draft.day} ${draft.start_time} ${draft.gather_time} ${draft.end_time} ${draft.registration_closes_at} ${draft.registration_opens_at}`,
      "2026-12-10 2026-12-11T03:05:00Z 2026-12-11T02:45:00Z 2026-12-11T04:40:00Z 2026-12-11T01:05:00Z null");
    t.equal(draft.teams.map((team) => `${team.id}:${team.name}:${team.capacity}`).join(), "null:Black:11,null:White:11");
    view.block.lock(true);
    t.equal(view.button("start", id(1)).disabled, true, "while something else is open no draft can be started");
    t.equal(view.button("ask", id(1)).disabled, false, "a preset can still be deleted");
    view.button("start", id(1)).click();
    t.equal(view.started.length, 1);
    view.block.lock(false);
    t.equal(view.button("start", id(1)).disabled, false);
  });
  await withBlock({ presets: presetTestService({ presets: [presetTestRow(1, { timezone: "Invented/Nowhere" })] }) }, async (view) => {
    view.button("start", id(1)).click();
    t.equal(view.started.length, 0);
    t.equal(view.status().textContent, "No date could be worked out for this preset. Create the session by hand.");
    t.equal(view.status().getAttribute("role"), "alert");
  });
});

testAsync("[presets view] deleting asks first; Keep changes nothing; Yes, delete removes the preset and says so", async (t) => {
  await withBlock({ presets: presetTestService({ presets: [presetTestRow(1), presetTestRow(2, { name: "Tuesday training" })] }) }, async (view) => {
    view.button("ask", id(2)).click();
    t.equal(view.rows()[1].querySelector("[data-presets-ask]").textContent, "Delete this preset?");
    t.equal([...view.rows()[1].querySelectorAll("button")].map((button) => button.textContent).join("|"), "New draft from this preset|Yes, delete|Keep");
    t.equal(document.activeElement, view.button("keep"), "the safe answer has the focus");
    view.button("keep").click();
    t.equal(view.presets.calls.remove.length, 0);
    view.button("ask", id(2)).click();
    view.button("confirm", id(2)).click();
    await pickupTestSettle();
    t.equal(JSON.stringify(view.presets.calls.remove), JSON.stringify([[id(2)]]));
    t.equal(view.rows().length, 1);
    t.equal(view.status().textContent, 'Preset "Tuesday training" deleted.');
    t.equal(document.activeElement, view.status());
    t.equal(view.presets.calls.list.length, 2, "the list was read again");
  });
  for (const [code, sentence] of [["missing", "That preset was deleted already. The list is reloaded."],
    ["access_denied", "Only admins can use presets."],
    ["unconfirmed", "We could not confirm that change. The list is reloaded; check it before trying again."],
    ["something_else", "The preset could not be deleted. Check your connection and try again."]]) {
    const presets = presetTestService({ fail: { remove: code } });
    await withBlock({ presets }, async (view) => {
      view.button("ask", id(1)).click();
      view.button("confirm", id(1)).click();
      await pickupTestSettle();
      t.equal(view.status().textContent, sentence, code);
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(presets.calls.list.length, 2, "the list is read again after a failure too");
    });
  }
});

testAsync("[presets view] keeping a session under a name: the title is offered, the name is sent, the list is read again", async (t) => {
  await withBlock({ presets: presetTestService({ presets: [] }) }, async (view) => {
    const fold = () => view.root.querySelector("[data-presets-fold]");
    t.equal(fold().open, false, "one line until something asks");
    t.equal(view.block.saveFrom(pickupTestRow(7, { title: "  Invented pickup 7  " })), true);
    t.equal(fold().open, true, "the line opens by itself to ask for the name");
    t.equal(view.form().querySelector("h3").textContent.replace(/\s+/g, " "), "Save as a preset: Invented pickup 7");
    t.equal(view.root.querySelector('label[for="preset-name"]').textContent, "Preset name");
    t.equal(view.name().value, "Invented pickup 7");
    t.equal(view.name().maxLength, 60);
    t.equal(document.activeElement, view.name());
    t.equal(view.form().querySelector('button[type="submit"]').textContent, "Save preset");
    t.assert(view.text().includes("It keeps no date and no fee."), view.text());
    view.name().value = "  Friday pickup ";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(view.presets.calls.saveFrom), JSON.stringify([[pickupTestRow(7).id, "Friday pickup", { replace: false }]]));
    t.equal(view.form(), null, "the form closes");
    t.equal(view.status().textContent, 'Preset "Friday pickup" saved.');
    t.equal(fold().open, true, "and stays open to say so");
    t.equal(view.rows().length, 1);
    t.equal(view.presets.calls.list.length, 2);
  });
  await withBlock({}, async (view) => {
    view.block.saveFrom(pickupTestRow(7, { title: "x".repeat(80) }));
    t.equal(view.name().value.length, 60, "a long title is cut to what a name may hold");
    view.button("cancel-save").click();
    t.equal(view.form(), null);
    t.equal(view.presets.calls.saveFrom.length, 0);
  });
});

testAsync("[presets view] a name that is in use is replaced only after a second, explicit press", async (t) => {
  await withBlock({}, async (view) => {
    view.block.saveFrom(pickupTestRow(7, { title: "Thursday pickup" }));
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(view.status().textContent, 'A preset named "Thursday pickup" exists. Press "Replace the preset" to put this session\'s details in its place, or change the name.');
    t.equal(view.status().getAttribute("role"), "alert");
    t.equal(view.form().querySelector('button[type="submit"]').textContent, "Replace the preset");
    t.equal(view.name().value, "Thursday pickup");
    t.equal(view.presets.calls.list.length, 1, "nothing changed, so the list is not read again");
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(view.presets.calls.saveFrom.map((call) => call[2])), JSON.stringify([{ replace: false }, { replace: true }]));
    t.equal(view.status().textContent, 'Preset "Thursday pickup" saved.');
    t.equal(view.rows().length, 1, "one preset under the name");
  });
  // Changing the name after the refusal makes it an ordinary save again.
  await withBlock({}, async (view) => {
    view.block.saveFrom(pickupTestRow(7, { title: "Thursday pickup" }));
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    view.name().value = "Thursday pickup two";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(JSON.stringify(view.presets.calls.saveFrom[1].slice(1)), JSON.stringify(["Thursday pickup two", { replace: false }]));
    t.equal(view.rows().length, 2);
  });
});

testAsync("[presets view] a name that is not one is not sent; each refusal of a save has its own sentence", async (t) => {
  await withBlock({}, async (view) => {
    view.block.saveFrom(pickupTestRow(7));
    for (const bad of ["", "   "]) {
      view.name().value = bad;
      pickupTestSubmit(view.form());
      await pickupTestSettle();
      t.equal(view.status().textContent, "Give the preset a name of 1 to 60 characters.");
      t.equal(document.activeElement, view.name());
    }
    t.equal(view.presets.calls.saveFrom.length, 0);
  });
  for (const [code, sentence, reloads] of [["full", "The list holds 40 presets and is full. Delete one first.", true],
    ["invalid", "Give the preset a name of 1 to 60 characters.", false],
    ["access_denied", "Only admins can use presets.", true],
    ["unconfirmed", "We could not confirm that change. The list is reloaded; check it before trying again.", true],
    ["busy", "A change is already in progress. Wait for its result.", false],
    ["something_else", "The preset could not be saved. Check your connection and try again.", false]]) {
    const presets = presetTestService({ presets: [], fail: { saveFrom: code } });
    await withBlock({ presets }, async (view) => {
      view.block.saveFrom(pickupTestRow(7));
      pickupTestSubmit(view.form());
      await pickupTestSettle();
      t.equal(view.status().textContent, sentence, code);
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(presets.calls.list.length, reloads ? 2 : 1, code);
    });
  }
});

testAsync("[presets view] a second press while saving sends nothing more, and a page that is gone is left alone", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const presets = presetTestService({ presets: [], gates: { saveFrom: gate } });
  await withBlock({ presets }, async (view) => {
    view.block.saveFrom(pickupTestRow(7));
    pickupTestSubmit(view.form());
    pickupTestSubmit(view.form());
    t.equal(view.form().querySelector('button[type="submit"]').disabled, true);
    t.equal(view.block.saveFrom(pickupTestRow(8)), false, "another session cannot be started meanwhile");
    release();
    await pickupTestSettle();
    t.equal(presets.calls.saveFrom.length, 1);
    t.equal(view.rows().length, 1);
  });
  let shown = true;
  const other = presetTestService({ presets: [] });
  const save = other.saveFrom;
  other.saveFrom = async (...args) => { shown = false; return save(...args); };
  await withBlock({ presets: other, options: { isCurrent: () => shown } }, async (view) => {
    view.block.saveFrom(pickupTestRow(7));
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(other.calls.list.length, 1, "nothing is read again for a page that is no longer shown");
  });
});

// ---- The management screen with presets --------------------------------------------------------

testAsync("[presets view] Edit preset is offered where a preset can be changed, and hands the preset over with its details on its next day", async (t) => {
  const edited = [];
  const onEdit = (draft, preset) => edited.push({ draft, preset });
  await withBlock({ options: { onEdit } }, async (view) => {
    t.equal([...view.rows()[0].querySelectorAll("button")].map((button) => button.textContent).join("|"),
      "New draft from this preset|Edit preset|Delete preset");
    view.button("edit", id(1)).click();
    t.equal(edited.length, 1);
    t.equal(view.started.length, 0, "no draft is started");
    t.equal(`${edited[0].preset.id} ${edited[0].preset.name} ${edited[0].preset.updated_at}`, `${id(1)} Thursday pickup 2026-12-03T05:00:00+00:00`);
    t.equal(`${edited[0].draft.day} ${edited[0].draft.start_time} ${edited[0].draft.gather_time}`, "2026-12-10 2026-12-11T03:05:00Z 2026-12-11T02:45:00Z");
    t.equal(edited[0].draft.teams.map((team) => `${team.id}:${team.name}:${team.capacity}`).join(), "null:Black:11,null:White:11");
    view.block.lock(true);
    t.equal(view.button("edit", id(1)).disabled, true, "while something else is open no preset can be opened");
    t.equal(view.button("ask", id(1)).disabled, false, "a preset can still be deleted");
    view.button("edit", id(1)).click();
    t.equal(edited.length, 1);
    view.block.lock(false);
    t.equal(view.button("edit", id(1)).disabled, false);
    // After the form changed the preset, the list is read again, with what happened under it.
    view.presets.state.presets = [presetTestRow(1, { name: "Friday pickup", weekday: 5 })];
    view.block.refresh('Preset "Friday pickup" saved.');
    await pickupTestSettle();
    t.equal(view.presets.calls.list.length, 2);
    t.equal(view.status().textContent, 'Preset "Friday pickup" saved.');
    t.equal(view.status().getAttribute("role"), "status");
    t.assert(view.rows()[0].textContent.includes("Every Friday"), view.rows()[0].textContent);
    t.equal(view.root.querySelector("[data-presets-fold]").open, true, "the block is open when it has something to say");
    view.block.refresh("That preset was deleted already. The list is reloaded.", true);
    await pickupTestSettle();
    t.equal(view.status().textContent, "That preset was deleted already. The list is reloaded.");
    t.equal(view.status().getAttribute("role"), "alert");
  });
  // Without a form to open, or with a service that cannot change a preset, there is no such button.
  await withBlock({}, async (view) => { t.equal(view.button("edit"), null); });
  const before = presetTestService(); delete before.update;
  await withBlock({ presets: before, options: { onEdit } }, async (view) => {
    t.equal(view.button("edit"), null);
    t.assert(Boolean(view.button("start", id(1))), "the rest is as it was");
  });
  // A preset whose time zone this browser does not know cannot be shown on a day.
  await withBlock({ presets: presetTestService({ presets: [presetTestRow(1, { timezone: "Invented/Nowhere" })] }), options: { onEdit } }, async (view) => {
    view.button("edit", id(1)).click();
    t.equal(edited.length, 1);
    t.equal(view.status().textContent, "No date could be worked out for this preset, so it cannot be opened here. Delete it, and save it again from a session.");
    t.equal(view.status().getAttribute("role"), "alert");
  });
});

async function withManage(setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = pickupView(main, setup);
  const view = { main,
    button: (action, row) => main.querySelector(`[data-pickup-action="${action}"]${row ? `[data-pickup-id="${row}"]` : ""}`),
    preset: (action, preset) => main.querySelector(`[data-presets="${action}"]${preset ? `[data-preset-id="${preset}"]` : ""}`),
    form: () => main.querySelector("[data-pickup-form]"), field: (name) => main.querySelector(`[data-pickup-form] [name="${name}"]`),
    error: () => main.querySelector("[data-pickup-error]") };
  try { await pickupTestSettle(); await pickupTestSettle(); await run(view); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}
const typed = (index, type, overrides = {}) => ({ ...pickupTestRow(index, overrides), game_type: type, teams: overrides.teams || [] });

testAsync("[manage sessions] with the preset service the screen lists the presets above the sessions, and each session can be kept as one", async (t) => {
  const presets = presetTestService();
  await withManage({ service: pickupTestService([typed(1, "pickup"), typed(2, "training")]), sessions: true, presets }, async (view) => {
    const block = view.main.querySelector("[data-pickup-presets]");
    t.equal(block.querySelector("#presets-title").textContent, "Manage presets");
    t.assert(block.compareDocumentPosition(view.main.querySelector("[data-pickup-list]")) & Node.DOCUMENT_POSITION_FOLLOWING, "the presets come before the list");
    t.equal(view.main.querySelectorAll('[data-pickup-action="preset"]').length, 2);
    t.equal(view.button("preset", pickupTestRow(2).id).textContent, "Save as a preset");
    view.button("preset", pickupTestRow(2).id).click();
    t.equal(block.querySelector("#preset-name").value, "Invented pickup 2");
    pickupTestSubmit(block.querySelector("[data-presets-save]"));
    await pickupTestSettle();
    t.equal(JSON.stringify(presets.calls.saveFrom), JSON.stringify([[pickupTestRow(2).id, "Invented pickup 2", { replace: false }]]));
    t.equal(view.form(), null, "keeping a session as a preset opens no session form");
  });
  for (const setup of [{ sessions: true }, { sessions: false, presets: presetTestService() }]) {
    await withManage({ service: pickupTestService([typed(1, "pickup")]), ...setup }, async (view) => {
      t.equal(view.main.querySelector("#presets-title"), null, JSON.stringify(Object.keys(setup)));
      t.equal(view.button("preset"), null);
    });
  }
});

testAsync("[manage sessions] no saved presets means no empty quick panel, not a missing schedule", async (t) => {
  await withManage({ service: pickupTestService([]), sessions: true, presets: presetTestService({ presets: [] }) }, async (view) => {
    t.equal(view.main.querySelector("[data-presets-quick]"), null);
    t.equal(view.main.querySelector("#quick-title"), null);
    t.equal(view.main.querySelector("[data-pickup-drafts]").getAttribute("href"), "#/manage/drafts");
    t.assert(!view.main.querySelector("[data-pickup-drafts]").closest("details"));
  });
});

testAsync("[manage sessions] a draft from a preset opens the form filled in, and is saved like any new draft", async (t) => {
  const saves = [];
  const service = pickupTestService([], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(900, request.type, { ...details, updated_at: "2030-06-01T11:00:00.123457Z" });
  } });
  // The preset's kick-off is far ahead whatever the day the test runs on: the draft is for a Thursday at 19:05.
  await withManage({ service, sessions: true, presets: presetTestService() }, async (view) => {
    t.equal(view.main.querySelector("[data-presets-fold]").open, false);
    const shortcut = view.preset("quick", id(1));
    t.assert(shortcut.getBoundingClientRect().height >= 44, "a touch target even when the preset manager is closed");
    shortcut.click();
    t.equal(saves.length + service.calls.transition.length, 0, "choosing a preset neither saves nor publishes");
    t.assert(view.preset("quick", id(1)).disabled, "cannot start over an open draft");
    t.equal(view.main.querySelector("[data-pickup-editor] h2").textContent, "New draft from a preset");
    const note = view.main.querySelector("[data-pickup-preset-note]").textContent;
    t.assert(/^The details come from the preset "Thursday pickup"\. Kick-off is set for \d{4}-\d{2}-\d{2} 19:05 \(America\/Los_Angeles\): check the date before saving\.$/.test(note), note);
    t.equal(view.main.querySelector("[data-pickup-copy-note]"), null);
    t.equal(view.field("game_type").value, "pickup");
    t.equal(view.field("title").value, "Thursday pickup");
    t.equal(view.field("field_label").value, "Fair Oaks Park Field 2");
    t.equal(view.field("timezone").value, "America/Los_Angeles");
    t.equal(view.field("kit_color").value, "Black or white");
    const start = view.field("start_time").value;
    t.assert(/^\d{4}-\d{2}-\d{2}T19:05$/.test(start), start);
    t.equal(new Date(`${start.slice(0, 10)}T12:00:00Z`).getUTCDay(), 4, "a Thursday");
    t.equal(view.field("gather_time").value, `${start.slice(0, 10)}T18:45`);
    t.equal(view.field("end_time").value, `${start.slice(0, 10)}T20:40`);
    t.equal(view.field("registration_closes_at").value, `${start.slice(0, 10)}T17:05`);
    t.equal(view.field("registration_opens_at").value, "");
    t.equal([...view.main.querySelectorAll("[data-pickup-team]")].map((row) =>
      `${row.dataset.teamId}:${row.querySelector("[data-team-name]").value}:${row.querySelector("[data-team-capacity]").value}`).join(), ":Black:11,:White:11");
    t.equal(view.field("capacity").value, "22");
    t.equal(view.field("capacity").readOnly, true, "with teams the limit is their sum");
    t.equal(view.preset("start", id(1)).disabled, true, "no second draft while this one is open");
    pickupTestSubmit(view.form());
    await pickupTestSettle(); await pickupTestSettle();
    t.equal(saves.length, 1);
    t.equal(saves[0].request.row, null, "a new draft, not an edit");
    t.equal(saves[0].request.type, "pickup");
    t.equal(JSON.stringify(saves[0].request.teams),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: null, name: "White", capacity: 11, outside: false }]));
    t.equal(saves[0].details.title, "Thursday pickup");
    t.equal(view.preset("start", id(1)).disabled, false, "after saving, another draft can be started");
  });
});

testAsync("[manage sessions] a preset whose team this account cannot use starts no draft, and says why", async (t) => {
  const presets = presetTestService({ presets: [presetTestRow(1, { team_id: id(777) })] });
  await withManage({ service: pickupTestService([]), sessions: true, presets }, async (view) => {
    view.preset("start", id(1)).click();
    t.equal(view.form(), null);
    t.equal(view.error().textContent, "This preset's team or venue is not available in the current options, so no draft can start from it. Save the preset again from a current session.");
  });
});

// The weekday and the clock time of an instant in Los Angeles: "Friday 20:00".
function presetTestLocal(instant) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(instant));
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return `${part("weekday")} ${part("hour")}:${part("minute")}`;
}
const presetTestNextDay = (day) => new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);

testAsync("[manage sessions] Edit preset opens the form with the preset's name and details; saving changes the preset and makes no session", async (t) => {
  const presets = presetTestService();
  const saves = [];
  const service = pickupTestService([typed(1, "pickup")], { save: async (details, request) => {
    saves.push({ details, request });
    return typed(900, request.type, details);
  } });
  await withManage({ service, sessions: true, presets }, async (view) => {
    t.equal(view.preset("edit", id(1)).textContent, "Edit preset");
    view.preset("edit", id(1)).click();
    const editor = view.main.querySelector("[data-pickup-editor]");
    t.equal(editor.hidden, false);
    t.equal(editor.querySelector("h2").textContent, "Edit preset");
    t.equal(editor.querySelector("h2 + p").textContent, "Saving changes the preset. Sessions and drafts made from it earlier stay as they are.");
    t.equal(editor.querySelector("[data-pickup-preset-edit-note]").textContent,
      "A preset keeps the weekday and the clock times, not the date. The times below are those of its next day: to move it to another weekday, pick a date on that weekday.");
    t.equal(view.main.querySelector("[data-pickup-preset-note]"), null, "this is no draft from a preset");
    // The preset's name stands first, under the legend; then the session's details, as a draft from the preset has them.
    const name = view.field("preset_name");
    t.equal(`${name.value} ${name.maxLength} ${view.main.querySelector('label[for="pickup-preset_name"]').textContent}`, "Thursday pickup 60 Preset name");
    t.equal(view.form().querySelector("fieldset").children[1], view.main.querySelector("[data-pickup-preset-name]"));
    t.equal(`${view.field("game_type").value} | ${view.field("title").value} | ${view.field("field_label").value} | ${view.field("kit_color").value}`,
      "pickup | Thursday pickup | Fair Oaks Park Field 2 | Black or white");
    const start = view.field("start_time").value;
    t.assert(/^\d{4}-\d{2}-\d{2}T19:05$/.test(start), start);
    t.equal(new Date(`${start.slice(0, 10)}T12:00:00Z`).getUTCDay(), 4, "its next Thursday");
    t.equal([...view.main.querySelectorAll("[data-pickup-team]")].map((row) =>
      `${row.dataset.teamId}:${row.querySelector("[data-team-name]").value}:${row.querySelector("[data-team-capacity]").value}`).join(), ":Black:11,:White:11");
    // What a preset does not keep is not asked for: a fee and an opponent. The address is.
    t.equal(view.field("fee_override"), null);
    t.equal(view.field("opponent"), null);
    t.assert(Boolean(view.field("address")), "the address");
    t.equal(view.form().querySelector('button[type="submit"]').textContent, "Save preset");
    t.equal(`${view.preset("edit", id(1)).disabled} ${view.preset("start", id(1)).disabled}`, "true true", "one thing at a time");
    // Another name; Friday at 20:00 with its other times; nine places in the second team; another kit.
    const friday = presetTestNextDay(start.slice(0, 10));
    name.value = "  Friday pickup ";
    view.field("start_time").value = `${friday}T20:00`;
    view.field("gather_time").value = `${friday}T19:30`;
    view.field("end_time").value = `${friday}T21:40`;
    view.field("registration_closes_at").value = `${friday}T18:00`;
    view.main.querySelectorAll("[data-team-capacity]")[1].value = "9";
    view.field("kit_color").value = "Blue";
    pickupTestSubmit(view.form());
    await pickupTestSettle(); await pickupTestSettle();
    t.equal(saves.length, 0, "no session is saved");
    t.equal(presets.calls.update.length, 1);
    const [preset, sentName, details] = presets.calls.update[0];
    t.equal(`${preset.id} ${preset.updated_at} ${sentName}`, `${id(1)} 2026-12-03T05:00:00+00:00 Friday pickup`);
    t.equal(`${details.game_type} | ${details.title} | ${details.kit_color} | ${details.capacity} | ${details.timezone}`, "pickup | Thursday pickup | Blue | 20 | America/Los_Angeles");
    t.equal(JSON.stringify(details.teams), JSON.stringify([{ name: "Black", capacity: 11, outside: false }, { name: "White", capacity: 9, outside: false }]));
    t.equal(`${presetTestLocal(details.start_time)} | ${presetTestLocal(details.gather_time)} | ${presetTestLocal(details.end_time)} | ${presetTestLocal(details.registration_closes_at)} | ${details.registration_opens_at}`,
      "Friday 20:00 | Friday 19:30 | Friday 21:40 | Friday 18:00 | null");
    t.equal(`${"fee_override" in details} ${"opponent" in details} ${"preset_name" in details} ${details.address}`, "false false false null");
    // The form is closed, and the presets are read again with what happened under them.
    t.equal(view.form(), null);
    t.equal(editor.hidden, true);
    t.equal(view.main.querySelector("[data-presets-status]").textContent, 'Preset "Friday pickup" saved.');
    t.equal(view.main.querySelector("[data-presets-status]").getAttribute("role"), "status");
    t.equal(presets.calls.list.length, 2);
    t.assert(view.main.querySelector("[data-preset]").textContent.includes("Friday pickup"), view.main.querySelector("[data-preset]").textContent);
    t.equal(`${view.preset("edit", id(1)).disabled} ${view.preset("start", id(1)).disabled}`, "false false");
    t.equal(view.main.querySelectorAll("[data-pickup-row]").length, 1, "the list of sessions is as it was");
  });
});

testAsync("[manage sessions] changing a preset: a name that is not one or is in use keeps the form open; Discard closes it and changes nothing", async (t) => {
  const presets = presetTestService({ presets: [presetTestRow(1), presetTestRow(2, { name: "Tuesday training", game_type: "training" })] });
  await withManage({ service: pickupTestService([]), sessions: true, presets }, async (view) => {
    const nameError = () => view.main.querySelector('[data-pickup-field-error="preset_name"]');
    view.preset("edit", id(1)).click();
    view.field("preset_name").value = "   ";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(presets.calls.update.length, 0, "a name that is not one is not sent");
    t.equal(view.error().textContent, "Check the preset's name before continuing.");
    t.equal(`${nameError().textContent} ${nameError().hidden}`, "Give the preset a name of 1 to 60 characters. false");
    t.equal(view.field("preset_name").getAttribute("aria-invalid"), "true");
    // A name another preset has, whatever its capitals: sent, refused, and said under the name.
    view.field("preset_name").value = "tuesday TRAINING";
    pickupTestSubmit(view.form());
    await pickupTestSettle(); await pickupTestSettle();
    t.equal(presets.calls.update.length, 1);
    t.equal(nameError().textContent, 'A preset named "tuesday TRAINING" exists. Choose another name.');
    t.assert(Boolean(view.form()), "the form stays open");
    t.equal(view.form().querySelector("fieldset").disabled, false);
    t.equal(view.field("preset_name").value, "tuesday TRAINING", "what was typed is still there");
    // A session's own checks hold here too: details without a title are not sent.
    view.field("preset_name").value = "Thursday pickup";
    view.field("title").value = "";
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(presets.calls.update.length, 1);
    t.equal(view.error().textContent, "Check the highlighted game details before continuing.");
    view.button("discard").click();
    t.equal(view.form(), null);
    t.equal(view.main.querySelector("[data-pickup-status]").textContent, "Closed without changing the preset.");
    t.equal(presets.state.presets[0].name, "Thursday pickup");
    t.equal(view.preset("edit", id(1)).disabled, false);
  });
  // A preset whose team this account cannot use is not opened, and the screen says why.
  await withManage({ service: pickupTestService([]), sessions: true, presets: presetTestService({ presets: [presetTestRow(1, { team_id: id(777) })] }) }, async (view) => {
    view.preset("edit", id(1)).click();
    t.equal(view.form(), null);
    t.equal(view.error().textContent, "This preset's team or venue is not available in the current options, so it cannot be changed here. Delete it, and save it again from a current session.");
  });
});

testAsync("[manage sessions] changing a preset: one that was changed or deleted meanwhile closes the form and reads the list again; other failures leave the form open", async (t) => {
  for (const [code, said] of [["conflict", "That preset was changed by someone else meanwhile. The list is reloaded: open it again to change it."],
    ["missing", "That preset was deleted already. The list is reloaded."],
    ["unconfirmed", "We could not confirm that change. The list is reloaded; check it before trying again."],
    ["access_denied", "Only admins can use presets."]]) {
    const presets = presetTestService({ fail: { update: code } });
    await withManage({ service: pickupTestService([]), sessions: true, presets }, async (view) => {
      view.preset("edit", id(1)).click();
      pickupTestSubmit(view.form());
      await pickupTestSettle(); await pickupTestSettle();
      t.equal(presets.calls.update.length, 1, code);
      t.equal(view.form(), null, code);
      t.equal(view.main.querySelector("[data-presets-status]").textContent, said, code);
      t.equal(view.main.querySelector("[data-presets-status]").getAttribute("role"), "alert", code);
      t.equal(presets.calls.list.length, 2, `${code}: the list is read again`);
      t.equal(view.error().textContent, "", `${code}: said once, under the presets`);
    });
  }
  for (const [code, said] of [["invalid", "The preset could not be saved with these details. Check them and try again."],
    ["busy", "A change is already in progress. Wait for its result."],
    ["load_failed", "The preset could not be saved. Check your connection and try again."]]) {
    const presets = presetTestService({ fail: { update: code } });
    await withManage({ service: pickupTestService([]), sessions: true, presets }, async (view) => {
      view.preset("edit", id(1)).click();
      pickupTestSubmit(view.form());
      await pickupTestSettle(); await pickupTestSettle();
      t.assert(Boolean(view.form()), code);
      t.equal(view.error().textContent, said, code);
      t.equal(view.form().querySelector("fieldset").disabled, false, code);
      t.equal(presets.calls.list.length, 1, `${code}: the list is not read again`);
    });
  }
  // While the change is on its way the form is locked, and a second press sends nothing more.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = presetTestService({ gates: { update: gate } });
  await withManage({ service: pickupTestService([]), sessions: true, presets: slow }, async (view) => {
    view.preset("edit", id(1)).click();
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(view.form().querySelector("fieldset").disabled, true);
    t.equal(view.main.querySelector("[data-pickup-status]").textContent, "Saving the preset…");
    pickupTestSubmit(view.form());
    await pickupTestSettle();
    t.equal(slow.calls.update.length, 1);
    release();
    await pickupTestSettle(); await pickupTestSettle();
    t.equal(view.form(), null);
    t.equal(view.main.querySelector("[data-presets-status]").textContent, 'Preset "Thursday pickup" saved.');
  });
});
