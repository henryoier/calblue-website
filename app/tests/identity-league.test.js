// My identity and the NCCSF league: the league's record of a player is a template for a new
// identity, and nothing more (the owner's rule of 2026-12-09). An account with no identity picks
// itself in the league's lists; the form opens filled in with the league's name and photo; once
// saved, the identity is the person's own and the league is not shown again.
// With invented players. Every operation is an injected double; no account, database or other
// site is contacted.
import { identityLeague } from "../views/identity-league.js";
import { identityView } from "../views/identity.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle } from "./sessions.test.js";
import { leagueTestService, leagueTestPhoto } from "./league-picker.test.js";
import { TEST_PICTURES } from "./pictures.js";

const TEMPLATE_NOTE = "Filled in from your record in the NCCSF league: your name and your league photo. Change anything you like, add the rest, and save.";
const LEAGUE_PICTURE = "This is your photo from the league. Choose a picture to use your own instead.";

// ---- The block ------------------------------------------------------------------------------------

async function withBlock(setup, run) {
  const previousFocus = document.activeElement;
  const root = document.createElement("div"); document.body.append(root);
  const league = setup.league === undefined ? leagueTestService() : setup.league;
  const block = identityLeague(root, { league, ...setup.options });
  const view = { root, league, block,
    picker: () => root.querySelector("[data-league]"),
    async pick(team, ref) {
      root.querySelector('[data-league-action="open"]').click(); await sessionTestSettle();
      const select = root.querySelector("[data-league-team]");
      select.value = String(team); select.dispatchEvent(new Event("change", { bubbles: true })); await sessionTestSettle();
      root.querySelector(`[data-league-player="${ref}"]`).click(); await sessionTestSettle();
    } };
  try { await run(view); }
  finally {
    block.dispose(); root.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[identity league] nothing is shown until the page offers the league, and nothing is read until the picker is opened", async (t) => {
  await withBlock({}, async (view) => {
    await sessionTestSettle();
    t.equal(view.root.childNodes.length, 0);
    view.block.offer();
    t.equal(view.picker().dataset.league, "closed");
    t.equal(view.root.querySelector('[data-league-action="open"]').textContent, "Find yourself in the league");
    t.equal(view.root.querySelector("h2, h3"), null, "no heading of its own: it stands inside Your player identity");
    await sessionTestSettle();
    t.equal(view.league.calls.links.length + view.league.calls.lists.length, 0, "nothing is read for a closed picker");
    // Offered again while it is there, an open picker stays as it is.
    view.root.querySelector('[data-league-action="open"]').click(); await sessionTestSettle();
    t.equal(view.picker().dataset.league, "open");
    view.block.offer();
    t.equal(view.picker().dataset.league, "open");
    view.block.hide();
    t.equal(view.root.childNodes.length, 0);
    view.block.hide();
    t.equal(view.root.childNodes.length, 0);
    view.block.offer();
    t.equal(view.picker().dataset.league, "closed", "offered afresh, it is closed");
  });
});

testAsync("[identity league] tapping oneself tells the page who was picked, and saves nothing", async (t) => {
  const picks = [];
  await withBlock({ options: { onPick: (player) => picks.push(player) } }, async (view) => {
    view.block.offer();
    await view.pick(701, "nccsf:12345");
    t.equal(JSON.stringify(picks), JSON.stringify([{ ref: "nccsf:12345", name: "Sam Example", photo: leagueTestPhoto(12345), extension: "jpg" }]));
    t.equal(view.league.calls.link.length + view.league.calls.unlink.length, 0, "the block writes nothing");
  });
});

testAsync("[identity league] without the league's lists nothing is offered; a page that was left is told nothing", async (t) => {
  for (const league of [null, {}, { lists: async () => ({ teams: [] }) }]) {
    await withBlock({ league }, async (view) => {
      view.block.offer();
      t.equal(view.root.childNodes.length, 0);
    });
  }
  const picks = [];
  let current = true;
  await withBlock({ options: { isCurrent: () => current, onPick: (player) => picks.push(player) } }, async (view) => {
    view.block.offer();
    view.root.querySelector('[data-league-action="open"]').click(); await sessionTestSettle();
    const select = view.root.querySelector("[data-league-team]");
    select.value = "701"; select.dispatchEvent(new Event("change", { bubbles: true })); await sessionTestSettle();
    current = false;
    view.root.querySelector('[data-league-player="nccsf:12345"]').click(); await sessionTestSettle();
    t.equal(picks.length, 0);
  });
  const root = document.createElement("div"); document.body.append(root);
  try {
    const block = identityLeague(root, { league: leagueTestService() });
    block.offer();
    t.assert(root.childNodes.length > 0);
    block.dispose();
    t.equal(root.childNodes.length, 0, "nothing is left after the page is left");
  } finally { root.remove(); }
});

// ---- Inside My identity ------------------------------------------------------------------------

const IDENTITY_SELF = "c0250000-0000-4000-8000-000000000201";
function leagueIdentityRow(overrides = {}) {
  return { id: IDENTITY_SELF, display_name: "Demo Member", verification_status: "pending", is_public: false,
    default_positions: [], preferred_number: null, avatar: null, chinese_name: null, legal_name: null, date_of_birth: null,
    jersey_size: null, wechat_id: null, phone: null, emergency_contact_name: null, emergency_contact_phone: null,
    medical_notes: null, verification_note: null, ...overrides };
}
// The identity service of an account: `own` is its identity, or null. `state` is what the record
// lacks and the league photo it holds, as profileState answers; left out, the service has no such read.
function leaguePageService({ own = null, state, createFails = null } = {}) {
  const service = { own, created: [], updated: [], reads: 0, lists: 0,
    async list() { service.lists += 1; return { own: service.own ? { ...service.own } : null, children: [] }; },
    async load() { return { ...service.own }; },
    async create(kind, values) {
      service.created.push({ kind, values });
      if (createFails) throw Object.assign(new Error(createFails), { code: createFails });
      service.own = leagueIdentityRow({ ...values });
      return { ...service.own };
    },
    async update(id, values) { service.updated.push({ id, values }); service.own = { ...service.own, ...values }; return { ...service.own }; } };
  if (state !== undefined) service.profileState = async () => { service.reads += 1; return typeof state === "function" ? state(service) : state; };
  return service;
}
async function withIdentityPage(options, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  // This page refuses pictures from other sites, and a picture that fails is taken off its avatar
  // (views/avatar.js). Here the failure is kept from the page, so that the address can be read.
  main.addEventListener("error", (event) => { if (event.target?.nodeName === "IMG") event.stopPropagation(); }, true);
  const cleanup = identityView(main, options);
  try { await sessionTestSettle(); await sessionTestSettle(); await run(main); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}
async function pickOnPage(main, team, ref) {
  main.querySelector('[data-identity-league] [data-league-action="open"]').click(); await sessionTestSettle();
  const select = main.querySelector("[data-league-team]");
  select.value = String(team); select.dispatchEvent(new Event("change", { bubbles: true })); await sessionTestSettle();
  main.querySelector(`[data-league-player="${ref}"]`).click(); await sessionTestSettle(); await sessionTestSettle();
}
async function submitPage(main) {
  main.querySelector("[data-identity-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await sessionTestSettle(); await sessionTestSettle(); await sessionTestSettle();
}
const face = (root) => root?.querySelector(".app-avatar img")?.getAttribute("src") || null;
const cardFace = (main) => face(main.querySelector(".app-identity-card"));
const formFace = (main) => face(main.querySelector("[data-identity-picture-preview]"));
const pictureSays = (main) => main.querySelector("[data-identity-picture-status]").textContent;

testAsync("[identity league] with no identity yet, My identity offers the league first and typing by hand second; with the option off, only typing", async (t) => {
  const league = leagueTestService({ mine: null });
  await withIdentityPage({ service: leaguePageService(), league }, async (main) => {
    const block = main.querySelector("[data-identity-league]");
    t.equal(block.closest("section").querySelector("h2").textContent, "Your player identity", "no section of its own");
    t.equal(block.querySelector("[data-league]").dataset.league, "closed");
    t.equal(block.querySelector('[data-league-action="open"]').textContent, "Find yourself in the league");
    const byHand = main.querySelector('[data-identity-action="create-self"]');
    t.equal(byHand.textContent, "Create my identity");
    t.assert(Boolean(block.compareDocumentPosition(byHand) & Node.DOCUMENT_POSITION_FOLLOWING), "the league comes first");
    t.equal(league.calls.links.length + league.calls.lists.length, 0, "nothing is asked until the picker is opened");
    // The form that creates the identity by hand and the league's lists do not stand side by side.
    byHand.click();
    await sessionTestSettle();
    t.equal(block.childNodes.length, 0, "the league steps aside while the form is open");
    t.equal(main.querySelector("[data-identity-template]"), null, "typed by hand, the form says nothing of the league");
    t.equal(main.querySelector("#identity-display_name").value, "");
    main.querySelector('[data-identity-action="cancel"]').click();
    await sessionTestSettle();
    t.equal(block.querySelector("[data-league]").dataset.league, "closed", "and comes back when it is closed");
  });
  await withIdentityPage({ service: leaguePageService() }, async (main) => {
    t.equal(main.querySelector("[data-identity-league]").childNodes.length, 0);
    t.assert(Boolean(main.querySelector('[data-identity-action="create-self"]')));
  });
});

testAsync("[identity league] tapping oneself opens the form for a new identity, filled in with the league's name and photo; nothing is saved yet", async (t) => {
  const league = leagueTestService({ mine: null });
  const service = leaguePageService();
  await withIdentityPage({ service, league }, async (main) => {
    await pickOnPage(main, 701, "nccsf:12345");
    const form = main.querySelector("[data-identity-form]");
    t.assert(Boolean(form), "the form is open");
    t.equal(main.querySelector("[data-identity-detail] h2").textContent, "Create my identity");
    t.equal(main.querySelector("[data-identity-template]").textContent, TEMPLATE_NOTE);
    t.equal(main.querySelector("#identity-display_name").value, "Sam Example");
    t.equal(formFace(main), leagueTestPhoto(12345), "the league's photo is the picture");
    t.equal(pictureSays(main), LEAGUE_PICTURE);
    t.equal(main.querySelector('[data-identity-action="remove-picture"]').hidden, true, "there is no picture of their own to remove");
    t.equal(document.activeElement, main.querySelector("[data-identity-detail]"), "the form has the keyboard");
    t.equal(service.created.length + league.calls.link.length, 0, "nothing is saved by tapping");
    t.equal(main.querySelector("[data-identity-league]").childNodes.length, 0, "the league's lists step aside while the form is open");
    // Taken back: nothing was made, and the league is offered again.
    main.querySelector('[data-identity-action="cancel"]').click();
    await sessionTestSettle();
    t.equal(main.querySelector("[data-identity-form]"), null);
    t.equal(main.querySelector("[data-identity-league] [data-league]").dataset.league, "closed");
    t.equal(service.created.length + league.calls.link.length, 0);
    t.equal(service.lists, 1, "the list is not read again");
  });
});

testAsync("[identity league] saving that form creates the identity, then puts the league's photo on record: the card shows it, and the league is not shown again", async (t) => {
  const league = leagueTestService({ mine: null });
  const service = leaguePageService({ state: (double) => ({ id: double.own?.id || null, missing: [], leaguePhoto: league.calls.link.length > 0,
    photo: league.calls.link.length > 0 ? leagueTestPhoto(12345) : null }) });
  await withIdentityPage({ service, league }, async (main) => {
    await pickOnPage(main, 701, "nccsf:12345");
    await submitPage(main);
    t.equal(service.created.length, 1);
    t.equal(service.created[0].kind, "self");
    t.equal(service.created[0].values.display_name, "Sam Example");
    t.equal(service.created[0].values.avatar ?? null, null, "the league's photo is not sent as a picture of their own");
    t.equal(league.calls.link.length, 1, "its address is put on record");
    t.equal(`${league.calls.link[0][0]} ${league.calls.link[0][1]}`, "nccsf:12345 jpg");
    // The page shows the identity, with the league's photo, and says what happened.
    t.equal(main.querySelector("[data-identity-form]"), null);
    t.equal(main.querySelector(".app-identity-card h3").textContent, "Sam Example");
    t.equal(cardFace(main), leagueTestPhoto(12345));
    const status = main.querySelector("[data-identity-status]");
    t.equal(status.textContent, "The player identity was created. Open it to review the saved details.");
    t.equal(document.activeElement, status);
    t.equal(main.querySelector("[data-identity-error]").hidden, true);
    // From here on the identity is the person's own: the league is not shown.
    t.equal(main.querySelector("[data-identity-league]").childNodes.length, 0);
    t.equal(main.querySelector('[data-identity-action="create-self"]'), null);
    t.assert(!main.textContent.includes("Linked to"), "nothing is said about a link");
    t.equal(league.calls.unlink.length, 0);
    t.equal(service.lists, 1, "the list is not read again: the answer is shown");
  });
});

testAsync("[identity league] the form is the person's own: a changed name is what is saved, and with a picture of their own nothing of the league is kept", async (t) => {
  const league = leagueTestService({ mine: null });
  const service = leaguePageService();
  await withIdentityPage({ service, league, makePicture: async () => TEST_PICTURES.B }, async (main) => {
    await pickOnPage(main, 701, "nccsf:12345");
    main.querySelector("#identity-display_name").value = "Sami Example";
    const input = main.querySelector("#identity-avatar");
    Object.defineProperty(input, "files", { value: [{ name: "photo.jpg", type: "image/jpeg", size: 1000 }], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await sessionTestSettle();
    t.equal(formFace(main), TEST_PICTURES.B, "their own picture takes the league photo's place");
    t.equal(pictureSays(main), "The picture is ready. Save to keep it.");
    t.equal(main.querySelector('[data-identity-action="remove-picture"]').hidden, false);
    // Taking their own picture away again brings the league's photo back.
    main.querySelector('[data-identity-action="remove-picture"]').click();
    t.equal(formFace(main), leagueTestPhoto(12345));
    t.equal(pictureSays(main), LEAGUE_PICTURE);
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await sessionTestSettle();
    await submitPage(main);
    t.equal(service.created.length, 1);
    t.equal(service.created[0].values.display_name, "Sami Example");
    t.equal(service.created[0].values.avatar, TEST_PICTURES.B);
    t.equal(league.calls.link.length, 0, "nothing of the league's is put on record");
    t.equal(cardFace(main), TEST_PICTURES.B);
    t.equal(main.querySelector("[data-identity-status]").textContent, "The player identity was created. Open it to review the saved details.");
  });
});

testAsync("[identity league] where five things are asked for, the league's photo is the picture, and the other three are still asked for", async (t) => {
  const league = leagueTestService({ mine: null });
  const five = ["display_name", "avatar", "date_of_birth", "phone", "preferred_number"];
  const service = leaguePageService({ state: (double) => double.own
    ? { id: double.own.id, missing: [], leaguePhoto: true, photo: leagueTestPhoto(12345) } : { id: null, missing: five, leaguePhoto: false, photo: null } });
  await withIdentityPage({ service, league, simple: true, required: true }, async (main) => {
    t.equal(main.querySelector("[data-identity-missing]").hidden, true, "an account with no identity is not told what one would lack");
    await pickOnPage(main, 701, "nccsf:12345");
    await submitPage(main);
    t.equal(service.created.length, 0);
    t.equal([...main.querySelectorAll("[data-identity-form] [data-field-error]")].filter((output) => !output.hidden)
      .map((output) => output.dataset.fieldError).join(","), "date_of_birth,phone,preferred_number", "no picture is asked for: the league's photo is one");
    main.querySelector("#identity-date_of_birth").value = "1994-05-06";
    main.querySelector("#identity-phone").value = "650 555 0100";
    main.querySelector("#identity-preferred_number").value = "9";
    await submitPage(main);
    t.equal(service.created.length, 1);
    const sent = service.created[0].values;
    t.equal(`${sent.display_name} | ${sent.date_of_birth} | ${sent.phone} | ${sent.preferred_number}`, "Sam Example | 1994-05-06 | 650 555 0100 | 9");
    t.equal(league.calls.link.length, 1);
    t.equal(cardFace(main), leagueTestPhoto(12345));
    t.equal(main.querySelector("[data-identity-missing]").hidden, true, "nothing is missing");
  });
  // Typed by hand, without the league: a picture is asked for.
  const byHand = leaguePageService({ state: { id: null, missing: five, leaguePhoto: false, photo: null } });
  await withIdentityPage({ service: byHand, league: leagueTestService({ mine: null }), simple: true, required: true }, async (main) => {
    main.querySelector('[data-identity-action="create-self"]').click();
    await sessionTestSettle();
    main.querySelector("#identity-display_name").value = "Demo Member";
    await submitPage(main);
    t.equal(byHand.created.length, 0);
    t.equal(main.querySelector('[data-field-error="avatar"]').hidden, false);
  });
});

testAsync("[identity league] a league photo that could not be put on record is said, and the identity exists; an identity that could not be created keeps the form", async (t) => {
  const league = leagueTestService({ mine: null, fail: { link: "taken" } });
  const service = leaguePageService();
  await withIdentityPage({ service, league }, async (main) => {
    await pickOnPage(main, 701, "nccsf:12345");
    await submitPage(main);
    t.equal(service.created.length, 1);
    t.equal(main.querySelector(".app-identity-card h3").textContent, "Sam Example", "the identity exists and is shown");
    t.equal(cardFace(main), null, "with the name's characters");
    const failure = main.querySelector("[data-identity-error]");
    t.equal(failure.textContent, "Your identity was created, but your league photo could not be added. Open your identity and choose a picture.");
    t.equal(failure.hidden, false);
    t.equal(document.activeElement, failure);
    t.equal(main.querySelector("[data-identity-status]").textContent, "");
  });
  const refused = leagueTestService({ mine: null });
  const failing = leaguePageService({ createFails: "identity_exists" });
  await withIdentityPage({ service: failing, league: refused }, async (main) => {
    await pickOnPage(main, 701, "nccsf:12345");
    await submitPage(main);
    t.equal(main.querySelector("[data-identity-error]").textContent,
      "Your account already has a player identity. Reload your identities to open the existing record.");
    t.equal(refused.calls.link.length, 0, "nothing of the league's is put on record for an identity that was not made");
    t.assert(Boolean(main.querySelector("[data-identity-form]")), "the form stays");
    t.equal(main.querySelector(".app-identity-card"), null);
  });
});

testAsync("[identity league] an account that has an identity is not shown the league; its card and its form show the league's photo the record holds, unless it has a picture of its own", async (t) => {
  const photo = leagueTestPhoto(12345);
  // The league's photo on record, and no picture of their own.
  const league = leagueTestService();
  const service = leaguePageService({ own: leagueIdentityRow(), state: { id: IDENTITY_SELF, missing: [], leaguePhoto: true, photo } });
  await withIdentityPage({ service, league }, async (main) => {
    t.equal(main.querySelector("[data-identity-league]").childNodes.length, 0, "no league block");
    t.equal(league.calls.links.length + league.calls.lists.length, 0, "and nothing is read from the league");
    t.equal(service.reads, 1);
    t.equal(cardFace(main), photo);
    main.querySelector('[data-identity-action="open"]').click();
    await sessionTestSettle();
    t.equal(formFace(main), photo);
    t.equal(pictureSays(main), LEAGUE_PICTURE);
    t.equal(main.querySelector("[data-identity-template]"), null, "an identity that exists is not filled in from the league");
    t.equal(main.querySelector('[data-identity-action="remove-picture"]').hidden, true);
  });
  // A picture of their own comes first, on the card and in the form.
  const own = leaguePageService({ own: leagueIdentityRow({ avatar: TEST_PICTURES.A }), state: { id: IDENTITY_SELF, missing: [], leaguePhoto: true, photo } });
  await withIdentityPage({ service: own, league: leagueTestService() }, async (main) => {
    t.equal(cardFace(main), TEST_PICTURES.A);
    main.querySelector('[data-identity-action="open"]').click();
    await sessionTestSettle();
    t.equal(formFace(main), TEST_PICTURES.A);
    t.equal(pictureSays(main), "");
    // Taken away, the league's photo is what will show.
    main.querySelector('[data-identity-action="remove-picture"]').click();
    t.equal(formFace(main), photo);
    t.equal(pictureSays(main), "The picture will be removed when you save.");
  });
  // No league photo on record, a record that could not be read, a service without that read,
  // and an answer that is not an address: the name's characters.
  for (const state of [{ id: IDENTITY_SELF, missing: [], leaguePhoto: false, photo: null }, () => { throw new Error("offline"); }, undefined,
    { id: IDENTITY_SELF, missing: [], leaguePhoto: true, photo: 7 }]) {
    await withIdentityPage({ service: leaguePageService({ own: leagueIdentityRow(), state }), league: leagueTestService() }, async (main) => {
      t.equal(cardFace(main), null);
      t.equal(main.querySelector(".app-identity-card .app-avatar").dataset.initials, "DM");
      main.querySelector('[data-identity-action="open"]').click();
      await sessionTestSettle();
      t.equal(formFace(main), null);
      t.equal(pictureSays(main), "");
    });
  }
  // Without the league option the photo on record still shows: the lists show it too.
  await withIdentityPage({ service: leaguePageService({ own: leagueIdentityRow(), state: { id: IDENTITY_SELF, missing: [], leaguePhoto: true, photo } }) },
    async (main) => { t.equal(cardFace(main), photo); });
});

testAsync("[identity league] leaving My identity clears the league's lists with the rest", async (t) => {
  const league = leagueTestService({ mine: null });
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = identityView(main, { service: leaguePageService(), league });
  try {
    await sessionTestSettle(); await sessionTestSettle();
    t.assert(Boolean(main.querySelector("[data-identity-league] [data-league]")), "the league is offered");
    cleanup();
    t.equal(main.querySelector("[data-league]"), null);
    t.equal(main.textContent.trim(), "");
  } finally { main.remove(); }
});
