// My identity: creating one's own identity from a league player, and linking one that exists,
// with invented players.
// Every operation is an injected double; no account, database or other site is contacted.
import { identityLeague } from "../views/identity-league.js";
import { identityView } from "../views/identity.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle } from "./sessions.test.js";
import { leagueTestService, leagueTestPhoto, LEAGUE_TEST_ME } from "./league-picker.test.js";
import { TEST_PICTURES } from "./pictures.js";

async function withBlock(setup, run) {
  const previousFocus = document.activeElement;
  const root = document.createElement("div"); document.body.append(root);
  const league = setup.league === undefined ? leagueTestService() : setup.league;
  const block = identityLeague(root, { league, ...setup.options });
  const view = { root, league, block,
    button: (action) => root.querySelector(`[data-identity-league="${action}"]`),
    status: () => root.querySelector("[data-identity-league-status]"),
    picker: () => root.querySelector("[data-league]"),
    text: () => root.textContent.replace(/\s+/g, " ").trim(),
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

testAsync("[identity league] nothing is shown or asked until the member's own identity is known", async (t) => {
  await withBlock({}, async (view) => {
    await sessionTestSettle();
    t.equal(view.root.childNodes.length, 0);
    t.equal(view.league.calls.links.length, 0);
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.league.calls.links.length, 1);
    t.equal(view.picker().dataset.league, "closed");
    t.equal(view.root.querySelector("h2, h3"), null, "no heading of its own: it stands inside Your player identity");
    view.block.hide();
    t.equal(view.root.childNodes.length, 0);
  });
});

// ---- An account with no identity yet -------------------------------------------------------------

function creating(setup = {}) {
  const calls = { create: [], created: [], busy: [] };
  const saved = { id: "c0250000-0000-4000-8000-000000000201", display_name: "Sam Example", verification_status: "pending", is_public: false,
    default_positions: [], preferred_number: null };
  return { calls, saved, options: {
    createIdentity: async (...args) => { calls.create.push(args); if (setup.fail) throw Object.assign(new Error(setup.fail), { code: setup.fail }); return saved; },
    onCreated: (outcome) => calls.created.push(outcome), onBusy: (busy) => calls.busy.push(busy) } };
}

testAsync("[identity league] with no identity yet, the picker is offered and nothing is asked until it is opened", async (t) => {
  const made = creating();
  await withBlock({ options: made.options }, async (view) => {
    view.block.offer();
    await sessionTestSettle();
    t.equal(view.picker().dataset.league, "closed");
    t.equal(view.root.querySelector("[data-identity-league-state]").dataset.identityLeagueState, "create");
    t.equal(view.league.calls.links.length + view.league.calls.lists.length, 0);
    t.equal(view.button("unlink"), null);
    view.block.offer();
    t.equal(view.picker().dataset.league, "closed", "offered twice is offered once");
  });
  // Without a way to create an identity there is nothing to offer.
  await withBlock({}, async (view) => {
    view.block.offer();
    await sessionTestSettle();
    t.equal(view.root.childNodes.length, 0);
  });
});

testAsync("[identity league] tapping oneself creates the identity with the league's name, links it, and tells the page", async (t) => {
  const made = creating();
  await withBlock({ options: made.options }, async (view) => {
    view.block.offer();
    await view.pick(701, "nccsf:12345");
    t.equal(made.calls.create.length, 1);
    t.equal(made.calls.create[0][0], "Sam Example", "the name as the league has it");
    t.assert(made.calls.create[0][1].signal instanceof AbortSignal, "the request can be given up");
    t.equal(view.league.calls.link.length, 1);
    t.equal(JSON.stringify(view.league.calls.link[0].slice(0, 2)), JSON.stringify(["nccsf:12345", "jpg"]));
    t.equal(JSON.stringify(made.calls.busy), JSON.stringify([true, false]));
    t.equal(made.calls.created.length, 1);
    t.equal(made.calls.created[0].identity, made.saved);
    t.equal(made.calls.created[0].linked, true);
    t.equal(made.calls.created[0].problem, null);
    // The block itself now shows the link of the identity that exists.
    t.assert(view.text().includes("Linked to your record in the NCCSF league."), view.text());
    t.equal(view.button("unlink").textContent, "Remove the link");
    t.equal(view.root.querySelector(".app-avatar").dataset.initials, "SE");
    t.equal(view.picker(), null);
  });
});

testAsync("[identity league] an identity that could not be created is not linked, and the picker is offered again", async (t) => {
  const made = creating({ fail: "identity_exists" });
  await withBlock({ options: made.options }, async (view) => {
    view.block.offer();
    await view.pick(701, "nccsf:12345");
    t.equal(made.calls.create.length, 1);
    t.equal(view.league.calls.link.length, 0, "nothing is linked");
    t.equal(made.calls.created.length, 1);
    t.equal(made.calls.created[0].identity, null);
    t.equal(made.calls.created[0].linked, false);
    t.equal(made.calls.created[0].problem.code, "identity_exists", "the page is given the error to put into words");
    t.equal(view.picker().dataset.league, "closed");
    t.equal(view.status().textContent, "");
    t.equal(JSON.stringify(made.calls.busy), JSON.stringify([true, false]));
  });
});

testAsync("[identity league] an identity that was created but could not be linked is reported as created, with the reason", async (t) => {
  const made = creating();
  await withBlock({ league: leagueTestService({ mine: null, fail: { link: "taken" } }), options: made.options }, async (view) => {
    view.block.offer();
    await view.pick(701, "nccsf:12345");
    t.equal(made.calls.created.length, 1);
    t.equal(made.calls.created[0].identity, made.saved);
    t.equal(made.calls.created[0].linked, false);
    t.equal(made.calls.created[0].problem, "Another account is already linked to that league player. If that is you, tell an organiser.");
    t.equal(view.picker().dataset.league, "closed", "the identity exists and is not linked: linking is offered");
    t.equal(view.root.querySelector("[data-identity-league-state]").dataset.identityLeagueState, "unlinked");
  });
});

testAsync("[identity league] while the identity is being created the buttons wait, and a page that was left is told nothing", async (t) => {
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const made = creating();
  const create = made.options.createIdentity;
  made.options.createIdentity = async (...args) => { await slow; return create(...args); };
  let shown = true;
  made.options.isCurrent = () => shown;
  await withBlock({ options: made.options }, async (view) => {
    view.block.offer();
    await view.pick(701, "nccsf:12345");
    t.equal(view.status().textContent, "Creating your identity from your league record…");
    t.assert([...view.root.querySelectorAll("button")].every((button) => button.disabled), "every button waits");
    t.equal(JSON.stringify(made.calls.busy), JSON.stringify([true]));
    shown = false;
    release();
    await sessionTestSettle();
    t.equal(made.calls.created.length, 0, "the page that was left is not told");
    t.equal(view.league.calls.link.length, 0);
    t.equal(JSON.stringify(made.calls.busy), JSON.stringify([true, false]));
  });
});

testAsync("[identity league] an account with no identity of its own has nothing to link", async (t) => {
  await withBlock({ league: leagueTestService({ mine: null }) }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.root.childNodes.length, 0);
  });
});

testAsync("[identity league] not linked yet: the picker is offered, closed", async (t) => {
  await withBlock({}, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.picker().dataset.league, "closed");
    t.equal(view.button("unlink"), null);
    t.equal(view.status().textContent, "");
    t.equal(view.league.calls.lists.length, 0, "the league's lists are fetched only when the picker is opened");
  });
});

testAsync("[identity league] a member with a picture of their own keeps it: the block shows it and says so", async (t) => {
  const picture = TEST_PICTURES.A;
  await withBlock({}, async (view) => {
    view.block.show("Demo Member", picture);
    await sessionTestSettle();
    await view.pick(701, "nccsf:12345");
    t.equal(view.league.calls.link.length, 1);
    t.equal(view.status().textContent, "Linked. Your own picture stays beside your name on the session lists.");
    t.assert(view.text().includes("Linked to your record in the NCCSF league. Your own picture shows beside your name on the session lists."), view.text());
    t.equal(view.root.querySelector(".app-avatar img").getAttribute("src"), picture, "their own picture, not the league's photo");
    // The avatar then holds the league's photo; this page fetches nothing from another site, so
    // the photo may already have been taken away, leaving the initials.
    const leaguePhoto = () => {
      const image = view.root.querySelector(".app-avatar img");
      return !image || image.getAttribute("src") === leagueTestPhoto(12345, "jpg");
    };
    // Without the picture, the league's photo and its sentence again.
    view.block.show("Demo Member", null);
    await sessionTestSettle();
    t.assert(view.text().includes("Your league photo shows beside your name on the session lists."), view.text());
    t.assert(leaguePhoto(), "the league's photo, not a picture of their own");
    // What is not a picture an identity can keep is not shown as one.
    view.block.show("Demo Member", "https://photos.example.invalid/custom.jpg");
    await sessionTestSettle();
    t.assert(view.text().includes("Your league photo shows beside your name on the session lists."), view.text());
    t.assert(leaguePhoto(), "an address that is no picture of their own is not shown");
  });
});

testAsync("[identity league] tapping oneself links at once, and the page then shows the link", async (t) => {
  await withBlock({}, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    await view.pick(701, "nccsf:12345");
    t.equal(view.league.calls.link.length, 1);
    t.equal(view.league.calls.link[0][0], "nccsf:12345");
    t.equal(view.league.calls.link[0][1], "jpg");
    t.equal(view.picker(), null, "the picker is gone");
    t.assert(view.text().includes("Linked to your record in the NCCSF league."), view.text());
    t.equal(view.status().textContent, "Linked. Your league photo now shows beside your name on the session lists.");
    t.equal(view.status().getAttribute("role"), "status");
    t.equal(document.activeElement, view.status(), "the result has the focus");
    t.equal(view.button("unlink").textContent, "Remove the link");
    t.equal(view.root.querySelector(".app-avatar").dataset.initials, "DM", "the member's own initials stay under the photo");
  });
});

testAsync("[identity league] already linked: the link is shown, and Remove the link takes it away", async (t) => {
  const league = leagueTestService({ mine: { playerId: LEAGUE_TEST_ME, ref: "nccsf:12345", photo: leagueTestPhoto(12345) }, taken: ["nccsf:12345"] });
  await withBlock({ league }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.picker(), null);
    t.equal(view.status().textContent, "");
    view.button("unlink").click();
    await sessionTestSettle();
    t.equal(league.calls.unlink.length, 1);
    t.equal(league.calls.unlink[0][0], null, "one's own link: no player is named");
    t.equal(view.status().textContent, "The link is removed.");
    t.equal(view.picker().dataset.league, "closed", "the picker is offered again");
    t.equal(view.button("unlink"), null);
  });
});

testAsync("[identity league] a league player somebody else holds is refused in plain words, and nothing changes", async (t) => {
  for (const [code, sentence] of [
    ["taken", "Another account is already linked to that league player. If that is you, tell an organiser."],
    ["no_identity", "Create your identity first."],
    ["access_denied", "Sign in again to change the link."],
    ["unconfirmed", "We could not confirm that the link was saved. Reload and check before trying again."],
    ["load_failed", "The link could not be saved. Check your connection and try again."],
    ["something_new", "The link could not be saved. Check your connection and try again."]]) {
    await withBlock({ league: leagueTestService({ fail: { link: code } }) }, async (view) => {
      view.block.show("Demo Member");
      await sessionTestSettle();
      await view.pick(701, "nccsf:12345");
      t.equal(view.status().textContent, sentence, code);
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(view.status().className, "app-error");
      t.equal(view.picker().dataset.league, "closed", "still not linked: the picker is offered");
      t.equal(view.button("unlink"), null);
    });
  }
});

testAsync("[identity league] a link that cannot be loaded says so, and Try again loads it", async (t) => {
  const failures = { links: "load_failed" };
  const league = leagueTestService({ fail: failures });
  await withBlock({ league }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.assert(view.text().includes("Your league link could not be loaded."), view.text());
    t.equal(view.picker(), null);
    delete failures.links;
    view.button("reload").click();
    await sessionTestSettle();
    t.equal(view.picker().dataset.league, "closed");
    t.equal(league.calls.links.length, 2);
  });
});

testAsync("[identity league] while a change is on its way the buttons wait, and a second tap does nothing", async (t) => {
  const league = leagueTestService({ mine: { playerId: LEAGUE_TEST_ME, ref: "nccsf:12345", photo: leagueTestPhoto(12345) } });
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const unlink = league.unlink;
  league.unlink = async (...args) => { await slow; return unlink(...args); };
  await withBlock({ league }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    const button = view.button("unlink");
    button.click();
    t.equal(button.disabled, true);
    button.click();
    release();
    await sessionTestSettle();
    t.equal(league.calls.unlink.length, 1);
    t.equal(view.status().textContent, "The link is removed.");
  });
});

testAsync("[identity league] an answer for a page that is no longer shown is dropped", async (t) => {
  let shown = true;
  await withBlock({ options: { isCurrent: () => shown } }, async (view) => {
    view.block.show("Demo Member");
    shown = false;
    await sessionTestSettle();
    t.assert(view.text().includes("Loading your league link…"), "what was on the screen stays as it was");
  });
  await withBlock({ league: null }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.root.childNodes.length, 0, "without a league service there is no block");
  });
});

testAsync("[identity league] the page is told when a link is made or removed, and not when one is refused", async (t) => {
  let told = 0;
  await withBlock({ options: { onLink: () => { told += 1; } } }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(told, 0, "reading the link tells nothing");
    await view.pick(701, "nccsf:12345");
    t.equal(told, 1);
    view.button("unlink").click();
    await sessionTestSettle();
    t.equal(told, 2);
  });
  told = 0;
  await withBlock({ league: leagueTestService({ fail: { link: "taken" } }), options: { onLink: () => { told += 1; } } }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    await view.pick(701, "nccsf:12345");
    t.equal(told, 0);
  });
});

// ---- Inside My identity ------------------------------------------------------------------------

const IDENTITY_SELF = "c0250000-0000-4000-8000-000000000201";
function identityOwnService(own) {
  const row = own ? { id: IDENTITY_SELF, display_name: "Demo Member", verification_status: "pending", is_public: false,
    default_positions: ["CM"], preferred_number: 7 } : null;
  return { calls: { list: 0 },
    async list() { this.calls.list += 1; return { own: row, children: [] }; },
    async load() { throw new Error("not used"); }, async create() { throw new Error("not used"); }, async update() { throw new Error("not used"); } };
}
async function withIdentityPage(options, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = identityView(main, options);
  try { await sessionTestSettle(); await sessionTestSettle(); await run(main); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[identity league] My identity shows the league link inside Your player identity, under the member's own card", async (t) => {
  const league = leagueTestService();
  await withIdentityPage({ service: identityOwnService(true), league }, async (main) => {
    const block = main.querySelector("[data-identity-league]");
    const own = block.closest("section");
    t.equal(own.querySelector("h2").textContent, "Your player identity", "no section of its own");
    t.equal(main.querySelectorAll("h2").length, [...main.querySelectorAll("h2")].filter((h) => h.textContent !== "League photo").length, "no League photo heading");
    t.equal(block.previousElementSibling.className, "app-identity-cards", "just under the card");
    t.equal(block.querySelector("[data-league]").dataset.league, "closed");
    t.equal(league.calls.links.length, 1);
    const order = [...main.querySelectorAll("[data-identity-list], [data-identity-league], [data-identity-detail]")]
      .map((element) => Object.keys(element.dataset)[0]).join();
    t.equal(order, "identityList,identityLeague,identityDetail", "within the identities, before the private details");
  });
});

testAsync("[identity league] with no identity yet, My identity offers the league first and typing by hand second; with the option off, only typing", async (t) => {
  const league = leagueTestService({ mine: null });
  await withIdentityPage({ service: identityOwnService(false), league }, async (main) => {
    const block = main.querySelector("[data-identity-league]");
    t.equal(block.closest("section").querySelector("h2").textContent, "Your player identity");
    t.equal(block.querySelector("[data-league]").dataset.league, "closed");
    t.equal(block.querySelector('[data-league-action="open"]').textContent, "Find yourself in the league");
    const byHand = main.querySelector('[data-identity-action="create-self"]');
    t.equal(byHand.textContent, "Create my identity");
    t.assert(Boolean(block.compareDocumentPosition(byHand) & Node.DOCUMENT_POSITION_FOLLOWING), "the league comes first");
    t.equal(league.calls.links.length, 0, "nothing is asked until the picker is opened");
    // The form that creates the identity by hand and the offer do not stand side by side.
    byHand.click();
    await sessionTestSettle();
    t.equal(block.childNodes.length, 0, "the offer steps aside while the form is open");
    main.querySelector('[data-identity-action="cancel"]').click();
    await sessionTestSettle();
    t.equal(block.querySelector("[data-league]").dataset.league, "closed", "and comes back when it is closed");
  });
  await withIdentityPage({ service: identityOwnService(false) }, async (main) => {
    t.equal(main.querySelector("[data-identity-league]").childNodes.length, 0);
    t.assert(Boolean(main.querySelector('[data-identity-action="create-self"]')));
  });
  await withIdentityPage({ service: identityOwnService(true) }, async (main) => {
    t.equal(main.querySelector("[data-identity-league]").childNodes.length, 0);
  });
});

async function pickOnPage(main, team, ref) {
  main.querySelector('[data-identity-league] [data-league-action="open"]').click(); await sessionTestSettle();
  const select = main.querySelector("[data-league-team]");
  select.value = String(team); select.dispatchEvent(new Event("change", { bubbles: true })); await sessionTestSettle();
  main.querySelector(`[data-league-player="${ref}"]`).click(); await sessionTestSettle(); await sessionTestSettle();
}

testAsync("[identity league] on My identity, finding yourself in the league creates your identity from the league's record", async (t) => {
  const league = leagueTestService({ mine: null });
  const service = identityOwnService(false);
  const created = [];
  service.create = async (kind, values, options) => {
    created.push([kind, values, options]);
    return { id: IDENTITY_SELF, account_id: LEAGUE_TEST_ME, guardian_account_id: null, display_name: values.display_name,
      verification_status: "pending", is_public: false, default_positions: [], preferred_number: null, legal_name: null, date_of_birth: null };
  };
  await withIdentityPage({ service, league }, async (main) => {
    await pickOnPage(main, 701, "nccsf:12345");
    t.equal(created.length, 1);
    t.equal(created[0][0], "self");
    t.equal(JSON.stringify(created[0][1]), JSON.stringify({ display_name: "Sam Example" }), "only the name: the rest is added later");
    t.equal(league.calls.link.length, 1);
    t.equal(league.calls.link[0][0], "nccsf:12345");
    // The page now has the identity, under the league's name, and says what happened.
    t.equal(main.querySelector(".app-identity-card h3").textContent, "Sam Example");
    t.equal(main.querySelector('[data-identity-action="create-self"]'), null, "nothing left to create");
    const status = main.querySelector("[data-identity-status]");
    t.equal(status.textContent, "Your identity was created from your league record. Open it to change the name or add your details.");
    t.equal(document.activeElement, status);
    t.assert(main.querySelector("[data-identity-league]").textContent.includes("Linked to your record in the NCCSF league."), "and its link");
    t.assert(Boolean(main.querySelector('[data-identity-league="unlink"]')));
    t.equal(service.calls.list, 1, "the list is not read again: the answer is shown");
  });
});

testAsync("[identity league] on My identity, a creation that fails says so, and one that is not linked says that the identity exists", async (t) => {
  for (const [code, sentence] of [
    ["identity_exists", "Your account already has a player identity. Reload your identities to open the existing record."],
    ["invalid_identity", "Your name as the league has it could not be used. Use Create my identity and type your name."],
    ["save_unconfirmed", "We could not confirm whether your changes were saved. Reload your identities and check the record before trying again. Leaving this page does not undo a save already sent."]]) {
    const league = leagueTestService({ mine: null });
    const service = identityOwnService(false);
    service.create = async () => { throw Object.assign(new Error(code), { code }); };
    await withIdentityPage({ service, league }, async (main) => {
      await pickOnPage(main, 701, "nccsf:12345");
      const failure = main.querySelector("[data-identity-error]");
      t.equal(failure.textContent, sentence, code);
      t.equal(failure.hidden, false);
      t.equal(league.calls.link.length, 0);
      t.equal(main.querySelector(".app-identity-card"), null, "no identity is shown");
      t.equal(main.querySelector("[data-identity-league] [data-league]").dataset.league, "closed", "the league is offered again");
      t.equal(main.querySelector('[data-identity-action="create-self"]').disabled, false, "and so is typing by hand");
    });
  }
  const league = leagueTestService({ mine: null, fail: { link: "taken" } });
  const service = identityOwnService(false);
  service.create = async (_kind, values) => ({ id: IDENTITY_SELF, display_name: values.display_name, verification_status: "pending",
    is_public: false, default_positions: [], preferred_number: null });
  await withIdentityPage({ service, league }, async (main) => {
    await pickOnPage(main, 701, "nccsf:12345");
    t.equal(main.querySelector(".app-identity-card h3").textContent, "Sam Example", "the identity exists and is shown");
    t.equal(main.querySelector("[data-identity-error]").textContent,
      "Your identity was created, but it was not linked to your league record. Another account is already linked to that league player. If that is you, tell an organiser.");
  });
});

testAsync("[identity league] leaving My identity clears the league block with the rest", async (t) => {
  const league = leagueTestService({ mine: { playerId: LEAGUE_TEST_ME, ref: "nccsf:12345", photo: leagueTestPhoto(12345) } });
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = identityView(main, { service: identityOwnService(true), league });
  try {
    await sessionTestSettle(); await sessionTestSettle();
    t.assert(main.textContent.includes("Linked to your record in the NCCSF league."), "the link is shown");
    cleanup();
    t.equal(main.querySelector(".app-identity").childNodes.length, 0);
  } finally { cleanup(); main.remove(); }
});

testAsync("[identity league] on My identity, linking to the league takes the picture off the list of what the profile still needs", async (t) => {
  const league = leagueTestService();
  const service = identityOwnService(true);
  let reads = 0;
  // The league's photo stands in for a picture: what the record lacks follows the link.
  service.profileState = async () => {
    reads += 1;
    return league.state.mine.ref ? { id: IDENTITY_SELF, missing: [], leaguePhoto: true }
      : { id: IDENTITY_SELF, missing: ["avatar"], leaguePhoto: false };
  };
  await withIdentityPage({ service, league, simple: true, required: true }, async (main) => {
    const box = main.querySelector("[data-identity-missing]");
    t.equal([...box.querySelectorAll("li")].map((item) => item.textContent).join(), "A picture");
    t.equal(reads, 1);
    await pickOnPage(main, 701, "nccsf:12345");
    await sessionTestSettle();
    t.equal(league.calls.link.length, 1);
    t.equal(reads, 2, "what the profile lacks is read again after the link");
    t.equal(box.hidden, true, "the league's photo is the picture");
    // Removing the link brings the picture back onto the list.
    main.querySelector('[data-identity-league="unlink"]').click();
    await sessionTestSettle(); await sessionTestSettle();
    t.equal(reads, 3);
    t.equal([...box.querySelectorAll("li")].map((item) => item.textContent).join(), "A picture");
  });
});
