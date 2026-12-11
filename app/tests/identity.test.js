import { identityView } from "../views/identity.js";
import { identityToday } from "../js/identity.js";
import { testAsync } from "./runner.js";
import { TEST_PICTURES } from "./pictures.js";

// Browser-only DOM tests. Every identity operation below is an injected local
// double; no SDK, account, profile, or database is contacted.
const SELF_ID = "c0250000-0000-4000-8000-000000000201";
const CHILD_ID = "c0250000-0000-4000-8000-000000000202";
const tickIdentity = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settleIdentity() { await tickIdentity(); await tickIdentity(); }
function deferredIdentity() {
  let resolve; let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function identityRow(id = SELF_ID, overrides = {}) {
  return {
    id, display_name: id === SELF_ID ? "Demo Member" : "Demo Child", verification_status: "pending",
    is_public: false, default_positions: ["CM"], preferred_number: 0,
    legal_name: "PRIVATE LEGAL NAME", date_of_birth: "2000-01-03", jersey_size: "M",
    emergency_contact_name: "PRIVATE CONTACT", emergency_contact_phone: "PRIVATE PHONE",
    medical_notes: "PRIVATE MEDICAL NOTES", verification_note: null, ...overrides,
  };
}
function identityService(overrides = {}) {
  const calls = { list: [], load: [], create: [], update: [] };
  const service = {
    calls,
    async list(options) { calls.list.push(options); return { own: null, children: [] }; },
    async load(id, options) { calls.load.push({ id, ...options }); return identityRow(id); },
    async create(kind, values, options) {
      calls.create.push({ kind, values, ...options });
      return identityRow(kind === "self" ? SELF_ID : CHILD_ID, { ...values, verification_status: "pending" });
    },
    async update(id, values, options) { calls.update.push({ id, values, ...options }); return identityRow(id, values); },
    ...overrides,
  };
  return service;
}
async function withIdentity(options, run) {
  const originalFocus = document.activeElement;
  const main = document.createElement("main");
  main.className = "app-main";
  document.body.append(main);
  const service = options?.service || identityService();
  const cleanup = identityView(main, { service, ...options });
  const fixture = {
    main, service, cleanup,
    button: (action) => main.querySelector(`[data-identity-action="${action}"]`),
    input: (name) => main.querySelector(`[name="${name}"]`),
    form: () => main.querySelector("[data-identity-form]"),
    status: () => main.querySelector("[data-identity-status]"),
    error: () => main.querySelector("[data-identity-error]"),
  };
  try { await settleIdentity(); await run(fixture); }
  finally {
    cleanup(); main.remove();
    if (originalFocus?.isConnected && typeof originalFocus.focus === "function") originalFocus.focus();
  }
}
function submitIdentity(form) {
  const event = new Event("submit", { bubbles: true, cancelable: true });
  form.dispatchEvent(event);
  return event;
}

testAsync("[identity] the short page: the heading, the person's own identity, and a form of names, picture and contact; the rest is under More details", async (t) => {
  const service = identityService({ list: async () => ({ own: identityRow(), children: [] }) });
  await withIdentity({ service, simple: true }, async (view) => {
    // The page starts with its heading: no card of explanations.
    const header = view.main.querySelector("header");
    t.equal(header.textContent.replace(/\s+/g, " ").trim(), "My identity");
    t.equal(header.classList.contains("app-state"), false);
    t.equal(view.main.querySelector(".app-eyebrow"), null);
    // The identity is its picture and its name: no verification state, positions, number or roster state.
    const card = view.main.querySelector(".app-identity-card");
    t.equal(card.querySelector("h3").textContent, "Demo Member");
    t.equal(card.querySelector(".app-identity-badge"), null);
    t.assert(!card.textContent.includes("Positions:") && !card.textContent.includes("roster"), card.textContent);
    // An account with no child is not shown a section for children.
    t.equal(view.main.querySelector("#identity-children-title"), null);
    t.equal(view.button("create-child"), null);
    // The panel for the form takes no room until an identity is opened.
    const panel = view.main.querySelector("[data-identity-detail]");
    t.equal(panel.hidden, true);
    // Reading the list again is not offered while the list is there; its button stands after everything else.
    const list = view.main.querySelector("[data-identity-list]");
    const toolbar = view.main.querySelector(".app-identity-toolbar");
    t.equal(toolbar.hidden, true);
    t.assert(toolbar.contains(view.button("reload")));
    t.assert(Boolean(list.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING), "after the list");

    view.button("open").click();
    await settleIdentity();
    t.equal(panel.hidden, false);
    const more = view.form().querySelector("[data-identity-more]");
    const names = (root) => [...root.querySelectorAll("input[name], textarea[name]")].map((field) => field.name).join(",");
    t.equal(more.open, false);
    t.equal(more.querySelector("summary").textContent, "More details");
    t.equal(names(more), "legal_name,date_of_birth,default_positions,preferred_number,jersey_size,"
      + "emergency_contact_name,emergency_contact_phone,medical_notes,is_public");
    t.equal(names(view.form()).split(",").filter((name) => !names(more).split(",").includes(name)).join(","),
      "display_name,chinese_name,wechat_id,phone");
    t.equal(view.form().querySelector("[data-identity-picture]").closest("details"), null, "the picture is not folded away");
    // Who sees the private details is said where those details are.
    t.assert(more.textContent.includes("Private details are available to the person"), more.textContent.slice(0, 200));
    t.equal(view.input("legal_name").value, "PRIVATE LEGAL NAME", "what is folded away is still filled in");
    // A number the browser itself refuses, in a folded field: the part opens, so that the browser
    // can point at the field. Nothing is sent.
    view.input("preferred_number").value = "500";
    submitIdentity(view.form());
    await settleIdentity();
    t.equal(more.open, true);
    t.equal(service.calls.update.length, 0);
    // A problem the app finds in a folded field opens the part too, and puts the keyboard in the field.
    more.open = false;
    view.input("preferred_number").value = "7";
    view.input("default_positions").value = "x".repeat(400);
    submitIdentity(view.form());
    await settleIdentity();
    t.equal(service.calls.update.length, 0);
    t.equal(more.open, true);
    t.equal(document.activeElement, view.input("default_positions"));
  });
  // A list that cannot be read: the short page says so and offers to read it again.
  const failing = identityService({ list: async () => { throw new Error("offline"); } });
  await withIdentity({ service: failing, simple: true }, async (view) => {
    t.equal(view.main.querySelector(".app-identity-toolbar").hidden, false);
    t.equal(view.button("reload").disabled, false);
    t.assert(view.main.querySelector("[data-identity-list]").textContent.includes("Reload identities"));
  });
  // An account that manages a child still has the child's identity on the short page.
  const parent = identityService({ list: async () => ({ own: identityRow(), children: [identityRow(CHILD_ID)] }) });
  await withIdentity({ service: parent, simple: true }, async (view) => {
    t.equal(view.main.querySelector("#identity-children-title").textContent, "Children you manage");
    t.equal(view.main.querySelectorAll(".app-identity-card").length, 2);
  });
  // Without `simple` the page is the long one, as it was.
  await withIdentity({ service: identityService({ list: async () => ({ own: identityRow(), children: [] }) }) }, async (view) => {
    t.equal(view.main.querySelector("header").classList.contains("app-state"), true);
    t.equal(view.main.querySelector("#identity-children-title").textContent, "Children you manage");
    t.equal(view.main.querySelector("[data-identity-detail]").hidden, false);
    t.equal(view.main.querySelector(".app-identity-toolbar").hidden, false);
    t.assert(view.main.querySelector(".app-identity-card").textContent.includes("Positions:"));
    view.button("open").click();
    await settleIdentity();
    t.equal(view.form().querySelector("[data-identity-more]"), null);
    t.equal([...view.form().querySelectorAll("input[name], textarea[name]")].map((field) => field.name).join(","),
      "display_name,chinese_name,legal_name,date_of_birth,default_positions,preferred_number,jersey_size,wechat_id,phone,"
      + "emergency_contact_name,emergency_contact_phone,medical_notes,is_public");
  });
});

testAsync("[identity view] member and guardian decision notes are private, escaped and read-only", async (t) => {
  const reason = '<img src=x onerror="alert(1)"> Please confirm your name.';
  for (const id of [SELF_ID, CHILD_ID]) {
    const record = identityRow(id, { verification_status: "rejected", verification_note: reason });
    const service = identityService({
      list: async () => ({ own: id === SELF_ID ? record : null, children: id === CHILD_ID ? [record] : [] }),
      load: async () => record,
    });
    await withIdentity({ service }, async (view) => {
      t.assert(!view.main.textContent.includes(reason), "summary must not include the private decision note");
      view.button("open").click();
      await settleIdentity();
      const note = view.main.querySelector("[data-identity-verification-note]");
      t.assert(note.textContent.includes(reason));
      t.assert(note.textContent.includes("Reason not approved"));
      t.equal(note.querySelector("img"), null);
      t.equal(view.input("verification_note"), null);
      submitIdentity(view.form());
      await settleIdentity();
      t.equal(service.calls.update.length, 1);
      t.assert(!Object.prototype.hasOwnProperty.call(service.calls.update[0].values, "verification_note"));
      t.assert(!view.main.textContent.includes(reason), "closing the editor clears its private note");
    });
  }
});

testAsync("[identity view] starts with summaries, one-self creation and guardian child controls", async (t) => {
  await withIdentity({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "My identity");
    t.equal(view.service.calls.list.length, 1);
    t.equal(view.service.calls.load.length, 0, "initial list must not load private details");
    t.equal(view.form(), null);
    t.assert(view.button("create-self"));
    t.assert(view.button("create-child"));
    t.assert(view.main.textContent.includes("No child identities"));
    t.assert(view.main.textContent.includes("does not change your account name"));
    t.assert(view.main.textContent.includes("Pickup and training do not require identity verification"));
    t.assert(view.main.textContent.includes("verified identity and competition approval"));
    t.assert(view.main.textContent.includes("Players with their own account also need the player role"));
  });
});

testAsync("[identity view] lists omit sensitive fields and escape names and positions", async (t) => {
  const name = '<img src=x onerror="alert(1)"> Demo';
  const service = identityService({ list: async () => ({
    own: identityRow(SELF_ID, { display_name: name, default_positions: ["<script>CM</script>"] }),
    children: [identityRow(CHILD_ID)],
  }) });
  await withIdentity({ service }, async (view) => {
    t.equal(view.button("create-self"), null, "an existing self identity must not offer another self create");
    t.equal(view.main.querySelectorAll('[data-identity-action="open"]').length, 2);
    t.assert(view.main.textContent.includes(name));
    t.equal(view.main.querySelector("img, script"), null);
    for (const privateValue of ["PRIVATE LEGAL NAME", "2000-01-03", "PRIVATE CONTACT", "PRIVATE PHONE", "PRIVATE MEDICAL NOTES"]) {
      t.assert(!view.main.textContent.includes(privateValue), "summary must omit " + privateValue);
    }
    t.equal(view.main.querySelector("input, textarea"), null);
  });
});

testAsync("[identity view] opening an identity loads one private editor with protected fields", async (t) => {
  const service = identityService({ list: async () => ({ own: identityRow(), children: [] }) });
  await withIdentity({ service }, async (view) => {
    view.button("open").click();
    await settleIdentity();
    t.equal(service.calls.load.length, 1);
    t.equal(service.calls.load[0].id, SELF_ID);
    t.equal(view.input("legal_name").value, "PRIVATE LEGAL NAME");
    t.equal(view.input("medical_notes").value, "PRIVATE MEDICAL NOTES");
    t.equal(view.input("date_of_birth").value, "2000-01-03", "the date of birth is there to correct");
    t.equal(view.input("date_of_birth").type, "date");
    t.equal(view.input("date_of_birth").max, identityToday());
    t.equal(view.main.querySelector("[data-identity-dob]"), null, "no read-only copy");
    t.equal(view.input("verification_status"), null);
    t.equal(view.input("verification_note"), null);
    t.equal(view.main.querySelector("[data-identity-verification]").textContent, "Pending verification");
    t.assert(!/only an administrator can correct|read-only/i.test(view.form().textContent), "nothing says the date cannot be corrected");
    t.assert(view.main.textContent.includes("Correct it here if it is wrong or missing."));
    t.assert(view.main.textContent.includes("Authorized match staff"));
    t.equal(document.activeElement, view.main.querySelector("[data-identity-detail]"));
  });
});

testAsync("[identity view] private field contents remain text, not executable markup", async (t) => {
  const payload = '</textarea><img src=x onerror="alert(1)">';
  const row = identityRow(SELF_ID, { legal_name: payload, medical_notes: payload, emergency_contact_name: payload });
  await withIdentity({ service: identityService({ list: async () => ({ own: row, children: [] }), load: async () => row }) }, async (view) => {
    view.button("open").click(); await settleIdentity();
    for (const name of ["legal_name", "medical_notes", "emergency_contact_name"]) {
      t.equal(view.input(name).value, payload);
    }
    t.equal(view.main.querySelector("img, script"), null);
    t.equal(view.main.querySelectorAll("textarea").length, 1);
  });
});

testAsync("[identity view] creation validates and passes only permitted fields with the chosen kind", async (t) => {
  for (const kind of ["self", "child"]) {
    await withIdentity({}, async (view) => {
      view.button(kind === "self" ? "create-self" : "create-child").click();
      t.assert(view.input("date_of_birth"));
      t.equal(view.input("date_of_birth").max, identityToday());
      t.assert(!view.input("is_public").checked, "public visibility starts opt-out");
      view.input("display_name").value = "  Demo Identity  ";
      view.input("default_positions").value = "CM, CF, CM";
      view.input("preferred_number").value = "0";
      view.input("date_of_birth").value = kind === "self" ? "2000-01-01" : "2020-01-01";
      const injected = document.createElement("input");
      injected.name = "verification_status"; injected.value = "verified"; view.form().append(injected);
      t.assert(submitIdentity(view.form()).defaultPrevented);
      await settleIdentity();
      const call = view.service.calls.create[0];
      t.equal(call.kind, kind);
      t.equal(call.values.display_name, "Demo Identity");
      t.equal(call.values.default_positions.join(","), "CM,CF");
      t.equal(call.values.preferred_number, 0);
      t.equal(call.values.is_public, false);
      for (const forbidden of ["id", "account_id", "guardian_account_id", "verification_status", "verification_note", "claim_code", "payer_account_id"]) {
        t.assert(!(forbidden in call.values), "UI must omit " + forbidden);
      }
      t.equal(view.form(), null, "success closes and clears private fields");
      t.assert(view.status().textContent.includes("was created"));
      t.equal(view.service.calls.list.length, 1, "successful save uses returned safe summary, not another request");
    });
  }
});

testAsync("[identity view] invalid names and known minor self-creation never call the service", async (t) => {
  await withIdentity({}, async (view) => {
    view.button("create-self").click();
    view.input("display_name").value = "   ";
    submitIdentity(view.form());
    await settleIdentity();
    t.equal(view.service.calls.create.length, 0);
    t.equal(view.input("display_name").getAttribute("aria-invalid"), "true");
    t.equal(document.activeElement, view.input("display_name"));
    view.input("display_name").value = "Demo";
    view.input("date_of_birth").value = identityToday();
    submitIdentity(view.form());
    await settleIdentity();
    t.equal(view.service.calls.create.length, 0);
    t.assert(!view.error().hidden);
    t.equal(view.input("date_of_birth").getAttribute("aria-invalid"), "true");
  });
});

testAsync("[identity view] public roster guidance distinguishes pending and verified identities", async (t) => {
  for (const verification_status of ["pending", "verified"]) {
    const row = identityRow(SELF_ID, { verification_status, is_public: true });
    await withIdentity({ service: identityService({ list: async () => ({ own: row, children: [] }), load: async () => row }) }, async (view) => {
      view.button("open").click(); await settleIdentity();
      t.assert(view.input("is_public").checked);
      t.assert(view.main.textContent.includes("player's ID, display name, preferred number, positions, and photo"));
      const state = view.main.querySelector("[data-identity-public-state]");
      t.assert(state.textContent.includes(verification_status === "verified" ? "available" : "not publicly available until"));
      t.assert(view.main.textContent.includes("does not update the website's current player directory"));
      view.input("is_public").checked = false;
      view.input("is_public").dispatchEvent(new Event("change", { bubbles: true }));
      t.assert(state.textContent.includes("excludes this identity from the public roster data view"));
      view.input("is_public").checked = true;
      view.input("is_public").dispatchEvent(new Event("change", { bubbles: true }));
      t.assert(state.textContent.includes(verification_status === "verified" ? "immediately" : "will not be publicly available until verified"));
    });
  }
});

testAsync("[identity view] the date of birth can be corrected: it is checked first, and sent only when it was changed", async (t) => {
  const service = identityService({ list: async () => ({ own: identityRow(), children: [identityRow(CHILD_ID, { date_of_birth: "2016-05-06" })] }) });
  await withIdentity({ service }, async (view) => {
    view.button("open").click(); await settleIdentity();
    // A minor's date for one's own identity is refused in the form, and nothing is sent.
    view.input("date_of_birth").value = identityToday();
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 0);
    t.equal(view.input("date_of_birth").getAttribute("aria-invalid"), "true");
    t.assert(view.main.querySelector('[data-field-error="date_of_birth"]').textContent.includes("A guardian must manage a minor's identity."));
    // A corrected date is sent with the rest, for one's own identity.
    view.input("date_of_birth").value = "1999-12-31";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 1);
    t.equal(service.calls.update[0].id, SELF_ID);
    t.equal(service.calls.update[0].values.date_of_birth, "1999-12-31");
    t.equal(service.calls.update[0].kind, "self");
    t.equal(view.status().textContent, "Your changes were saved.");
    // Taken away: the form's checks turn an empty date into none, and that is what is sent.
    view.button("open").click(); await settleIdentity();
    view.input("date_of_birth").value = "";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 2);
    t.assert("date_of_birth" in service.calls.update[1].values, "the change is sent");
    t.equal(service.calls.update[1].values.date_of_birth, null);
    // A child's identity: a minor's date is accepted, and the service is told it is a child's.
    [...view.main.querySelectorAll('[data-identity-action="open"]')].find((button) => button.dataset.identityId === CHILD_ID).click();
    await settleIdentity();
    view.input("date_of_birth").value = "2016-05-07";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 3);
    t.equal(service.calls.update[2].id, CHILD_ID);
    t.equal(service.calls.update[2].values.date_of_birth, "2016-05-07");
    t.equal(service.calls.update[2].kind, "child");
  });
});

testAsync("[identity view] a date of birth the database refuses is shown on its field, and the form can be corrected", async (t) => {
  const service = identityService({ list: async () => ({ own: identityRow(), children: [] }),
    update: async () => { throw Object.assign(new Error("invalid_identity"), { code: "invalid_identity",
      fields: { date_of_birth: "A guardian must manage a minor's identity." } }); } });
  await withIdentity({ service }, async (view) => {
    view.button("open").click(); await settleIdentity();
    view.input("date_of_birth").value = "1999-12-31";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(view.input("date_of_birth").getAttribute("aria-invalid"), "true");
    t.equal(view.form().querySelector("fieldset").disabled, false, "the form stays open to correct");
    t.equal(view.form().querySelector("[data-identity-recovery]").hidden, true, "nothing was saved, so nothing to check");
    t.assert(!view.error().hidden);
  });
});

// ---- The picture, the Chinese name and the contact (migration 0010) -------------------------------

// A picture as the page makes one: a real, small JPEG as a data address (tests/pictures.js).
const identityPictureOf = (letter = "A") => TEST_PICTURES[letter];
// Chooses a photo the way a browser's file chooser does: the field holds the file, then says it changed.
function chooseIdentityPhoto(view, file = { name: "photo.jpg", type: "image/jpeg", size: 1000 }) {
  const input = view.main.querySelector("#identity-avatar");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
const identityPreview = (view) => view.main.querySelector("[data-identity-picture-preview] .app-avatar");
const identityPictureStatus = (view) => view.main.querySelector("[data-identity-picture-status]").textContent;

testAsync("[identity view] the form has a Chinese name, a picture, a WeChat ID and a phone number, and says who sees each", async (t) => {
  const row = identityRow(SELF_ID, { avatar: identityPictureOf(), chinese_name: "示例", wechat_id: "demo_member", phone: "+1 (650) 555-0100" });
  const service = identityService({ list: async () => ({ own: row, children: [] }), load: async () => row });
  await withIdentity({ service }, async (view) => {
    view.button("open").click(); await settleIdentity();
    t.equal(view.input("chinese_name").value, "示例");
    t.equal(view.input("wechat_id").value, "demo_member");
    t.equal(view.input("phone").value, "+1 (650) 555-0100");
    t.equal(view.input("phone").type, "tel");
    t.equal([view.input("chinese_name").maxLength, view.input("wechat_id").maxLength, view.input("phone").maxLength].join(), "40,40,40");
    for (const [name, label] of [["chinese_name", "Chinese name (optional)"], ["wechat_id", "WeChat ID (optional)"], ["phone", "Phone number (optional)"]]) {
      t.equal(view.form().querySelector(`label[for="identity-${name}"]`).textContent, label);
    }
    t.equal(view.form().querySelector("#identity-chinese_name-help").textContent, "Shown under the name on sign-up lists.");
    for (const name of ["wechat_id", "phone"]) {
      t.equal(view.form().querySelector(`#identity-${name}-help`).textContent,
        "Seen only by whoever manages this identity and the club's administrators.");
    }
    // The picture: what lists will show, the two buttons, and a field for the photo that is not on show.
    t.equal(identityPreview(view).querySelector("img").getAttribute("src"), identityPictureOf());
    t.equal(identityPreview(view).dataset.initials, "DM");
    t.equal(view.button("choose-picture").textContent, "Choose a picture");
    t.equal(view.button("remove-picture").hidden, false);
    const input = view.form().querySelector("#identity-avatar");
    t.equal([input.type, input.getAttribute("accept"), input.hidden, input.name].join("|"), "file|image/*|true|");
    t.equal(view.form().querySelector('label[for="identity-avatar"]').textContent, "Picture (optional)");
    t.assert(view.form().querySelector("#identity-avatar-help").textContent.includes("the photo you choose is not uploaded"));
    t.equal(identityPictureStatus(view), "");
    // Chinese name stands right after the display name, contact before the emergency contact.
    const order = [...view.form().querySelectorAll("input[name], textarea[name]")].map((control) => control.name);
    t.equal(order.join(), "display_name,chinese_name,legal_name,date_of_birth,default_positions,preferred_number,jersey_size,"
      + "wechat_id,phone,emergency_contact_name,emergency_contact_phone,medical_notes,is_public");
  });
});

testAsync("[identity view] the list shows each identity's picture and Chinese name", async (t) => {
  const own = identityRow(SELF_ID, { avatar: identityPictureOf(), chinese_name: '<i>示例</i>' });
  const child = identityRow(CHILD_ID, { avatar: "https://photos.example.invalid/custom.jpg", chinese_name: "  " });
  const service = identityService({ list: async () => ({ own, children: [child] }) });
  await withIdentity({ service }, async (view) => {
    const cards = [...view.main.querySelectorAll(".app-identity-card")];
    t.equal(cards.length, 2);
    t.equal(cards[0].querySelector(".app-avatar img").getAttribute("src"), identityPictureOf());
    t.equal(cards[0].querySelector("[data-identity-alias]").textContent, "<i>示例</i>", "what was typed stays text");
    t.equal(cards[0].querySelector("i"), null);
    t.equal(cards[0].querySelector("[data-identity-alias]").getAttribute("translate"), "no");
    t.equal(cards[0].querySelector("h3").textContent, "Demo Member");
    // Without a picture of its own: the characters. What is not a small JPEG is never shown.
    t.equal(cards[1].querySelector(".app-avatar img"), null);
    t.equal(cards[1].querySelector(".app-avatar").dataset.initials, "DC");
    t.equal(cards[1].querySelector("[data-identity-alias]"), null);
  });
});

testAsync("[identity view] a picture that cannot be shown is taken away, and the characters show", async (t) => {
  // It has the form of a picture and holds none: the letters are not a JPEG.
  const broken = "data:image/jpeg;base64," + "A".repeat(377);
  const service = identityService({ list: async () => ({ own: identityRow(SELF_ID, { avatar: broken }), children: [] }) });
  await withIdentity({ service }, async (view) => {
    const avatar = view.main.querySelector(".app-identity-card .app-avatar");
    // A browser says so itself when it cannot decode a picture, usually before this test looks.
    // Where pictures are not decoded at all, the same event is sent by hand.
    for (let waited = 0; waited < 40 && avatar.querySelector("img"); waited += 1) await tickIdentity();
    avatar.querySelector("img")?.dispatchEvent(new Event("error"));
    t.equal(avatar.querySelector("img"), null, "the picture is gone");
    t.equal(avatar.dataset.initials, "DM", "the characters are what is left");
  });
});

testAsync("[identity view] Choose a picture opens the browser's own chooser; the photo is made small, shown, and saved with the form", async (t) => {
  const asked = [];
  const made = deferredIdentity();
  const service = identityService({ list: async () => ({ own: identityRow(), children: [] }) });
  await withIdentity({ service, makePicture: (file) => { asked.push(file); return made.promise; } }, async (view) => {
    view.button("open").click(); await settleIdentity();
    t.equal(identityPreview(view).querySelector("img"), null, "no picture yet: the characters");
    t.equal(view.button("remove-picture").hidden, true);
    let opened = 0;
    view.main.querySelector("#identity-avatar").click = () => { opened += 1; };
    view.button("choose-picture").click();
    t.equal(opened, 1);
    const file = { name: "photo.jpg", type: "image/jpeg", size: 1000 };
    chooseIdentityPhoto(view, file);
    t.equal(identityPictureStatus(view), "Preparing the picture…");
    t.equal(asked[0], file, "the page's own maker is given the chosen file");
    made.resolve(identityPictureOf("B")); await settleIdentity();
    t.equal(identityPreview(view).querySelector("img").getAttribute("src"), identityPictureOf("B"));
    t.equal(identityPictureStatus(view), "The picture is ready. Save to keep it.");
    t.equal(view.button("remove-picture").hidden, false);
    t.equal(service.calls.update.length, 0, "nothing is saved until the form is");
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 1);
    t.equal(service.calls.update[0].values.avatar, identityPictureOf("B"));
    t.equal(view.form(), null);
    t.equal(view.main.querySelector(".app-identity-card .app-avatar img").getAttribute("src"), identityPictureOf("B"), "the saved picture is on the card");
  });
});

testAsync("[identity view] the picture is sent only when it changed, and Remove takes it away", async (t) => {
  const row = identityRow(SELF_ID, { avatar: identityPictureOf() });
  const service = identityService({ list: async () => ({ own: row, children: [] }), load: async () => row });
  await withIdentity({ service, makePicture: async () => identityPictureOf() }, async (view) => {
    view.button("open").click(); await settleIdentity();
    view.input("display_name").value = "Changed name";
    submitIdentity(view.form()); await settleIdentity();
    t.assert(!("avatar" in service.calls.update[0].values), "a picture that was not touched is not sent");
    // The same picture chosen again is no change either.
    view.button("open").click(); await settleIdentity();
    chooseIdentityPhoto(view); await settleIdentity();
    submitIdentity(view.form()); await settleIdentity();
    t.assert(!("avatar" in service.calls.update[1].values));
    // Remove: said at once, done when the form is saved.
    view.button("open").click(); await settleIdentity();
    view.button("remove-picture").click();
    t.equal(identityPreview(view).querySelector("img"), null);
    t.equal(identityPictureStatus(view), "The picture will be removed when you save.");
    t.equal(view.button("remove-picture").hidden, true);
    t.equal(document.activeElement, view.button("choose-picture"));
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update[2].values.avatar, null);
    t.equal(Object.prototype.hasOwnProperty.call(service.calls.update[2].values, "avatar"), true);
  });
});

testAsync("[identity view] a photo that cannot be used says so, and the form keeps the picture it had", async (t) => {
  const row = identityRow(SELF_ID, { avatar: identityPictureOf() });
  for (const makePicture of [async () => { throw Object.assign(new Error("unreadable"), { code: "unreadable" }); },
    async () => "data:image/png;base64,AAAA", async () => "https://photos.example.invalid/custom.jpg", async () => null, () => 7]) {
    const service = identityService({ list: async () => ({ own: row, children: [] }), load: async () => row });
    await withIdentity({ service, makePicture }, async (view) => {
      view.button("open").click(); await settleIdentity();
      chooseIdentityPhoto(view); await settleIdentity();
      const problem = view.form().querySelector('[data-field-error="avatar"]');
      t.equal(problem.textContent, "This picture could not be used. Choose another one.");
      t.equal(problem.hidden, false);
      t.equal(identityPreview(view).querySelector("img").getAttribute("src"), identityPictureOf(), "the picture it had");
      t.equal(identityPictureStatus(view), "");
      t.equal(document.activeElement, view.button("choose-picture"));
      t.equal(view.main.querySelector("#identity-avatar").value, "", "the same photo can be chosen again");
      // The form still saves, without touching the picture.
      submitIdentity(view.form()); await settleIdentity();
      t.equal(service.calls.update.length, 1);
      t.assert(!("avatar" in service.calls.update[0].values));
    });
  }
});

testAsync("[identity view] a slow photo cannot replace a later choice, or a picture that was removed since", async (t) => {
  const first = deferredIdentity();
  const second = deferredIdentity();
  const queue = [first, second];
  const service = identityService({ list: async () => ({ own: identityRow(), children: [] }) });
  await withIdentity({ service, makePicture: () => queue.shift().promise }, async (view) => {
    view.button("open").click(); await settleIdentity();
    chooseIdentityPhoto(view);
    chooseIdentityPhoto(view);
    second.resolve(identityPictureOf("B")); await settleIdentity();
    first.resolve(identityPictureOf("A")); await settleIdentity();
    t.equal(identityPreview(view).querySelector("img").getAttribute("src"), identityPictureOf("B"), "the later choice stays");
    // Removed while a photo is still being prepared: it stays removed.
    const late = deferredIdentity();
    queue.push(late);
    chooseIdentityPhoto(view);
    view.button("remove-picture").click();
    late.resolve(identityPictureOf("C")); await settleIdentity();
    t.equal(identityPreview(view).querySelector("img"), null);
    submitIdentity(view.form()); await settleIdentity();
    t.assert(!("avatar" in service.calls.update[0].values), "there was none and there is none: nothing to send");
  });
  // A photo that arrives after the form was closed changes nothing.
  const lost = deferredIdentity();
  await withIdentity({ service: identityService({ list: async () => ({ own: identityRow(), children: [] }) }), makePicture: () => lost.promise }, async (view) => {
    view.button("open").click(); await settleIdentity();
    chooseIdentityPhoto(view);
    view.button("cancel").click();
    lost.resolve(identityPictureOf("D")); await settleIdentity();
    t.equal(view.form(), null);
    t.equal(view.main.querySelector("[data-identity-picture-preview]"), null);
  });
});

testAsync("[identity view] a new identity can have a picture, a Chinese name and contact from the start", async (t) => {
  await withIdentity({ makePicture: async () => identityPictureOf("E") }, async (view) => {
    view.button("create-self").click();
    t.equal(view.button("remove-picture").hidden, true);
    view.input("display_name").value = "Demo Identity";
    view.input("chinese_name").value = " 示例 ";
    view.input("wechat_id").value = " demo_member ";
    view.input("phone").value = " 650 555 0100 ";
    chooseIdentityPhoto(view); await settleIdentity();
    submitIdentity(view.form()); await settleIdentity();
    const values = view.service.calls.create[0].values;
    t.equal([values.chinese_name, values.wechat_id, values.phone, values.avatar].join("|"), ["示例", "demo_member", "650 555 0100", identityPictureOf("E")].join("|"));
  });
  // Left empty, each is sent as nothing.
  await withIdentity({}, async (view) => {
    view.button("create-child").click();
    view.input("display_name").value = "Demo Child";
    submitIdentity(view.form()); await settleIdentity();
    const values = view.service.calls.create[0].values;
    t.equal(JSON.stringify([values.chinese_name, values.wechat_id, values.phone, values.avatar]), "[null,null,null,null]");
  });
});

testAsync("[identity view] a phone number that is not one is refused on its field before anything is sent", async (t) => {
  const service = identityService({ list: async () => ({ own: identityRow(), children: [] }) });
  await withIdentity({ service }, async (view) => {
    view.button("open").click(); await settleIdentity();
    view.input("phone").value = "call me";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 0);
    const problem = view.form().querySelector('[data-field-error="phone"]');
    t.equal(problem.textContent, "Use 5 to 40 digits. Spaces and + ( ) . - are fine.");
    t.equal(view.input("phone").getAttribute("aria-invalid"), "true");
    t.equal(document.activeElement, view.input("phone"));
    view.input("phone").value = "650.555.0100";
    view.input("wechat_id").value = "demo_member";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 1);
    t.equal(service.calls.update[0].values.phone, "650.555.0100");
    t.equal(service.calls.update[0].values.wechat_id, "demo_member");
    t.equal(service.calls.update[0].values.chinese_name, null, "an empty field is sent as nothing");
  });
});

testAsync("[identity view] a value the club's records refuse is shown on its field, and the form can be corrected", async (t) => {
  const refusals = [["phone", "Check phone number and try again."], ["wechat_id", "Check WeChat ID and try again."],
    ["chinese_name", "Check Chinese name and try again."], ["avatar", "Check picture and try again."]];
  for (const [field, sentence] of refusals) {
    const service = identityService({ list: async () => ({ own: identityRow(), children: [] }),
      update: async () => { throw { code: "invalid_identity", fields: { [field]: "PROVIDER SECRET" } }; } });
    await withIdentity({ service }, async (view) => {
      view.button("open").click(); await settleIdentity();
      submitIdentity(view.form()); await settleIdentity();
      t.equal(view.form().querySelector(`[data-field-error="${field}"]`).textContent, sentence);
      t.assert(!view.main.textContent.includes("PROVIDER SECRET"));
      t.equal(view.form().querySelector("fieldset").disabled, false, "the form can be corrected");
      t.equal(document.activeElement, field === "avatar" ? view.button("choose-picture") : view.input(field));
    });
  }
});

testAsync("[identity view] update excludes an unchanged DOB and protected metadata even when fields are injected", async (t) => {
  const service = identityService({ list: async () => ({ own: identityRow(), children: [] }) });
  await withIdentity({ service }, async (view) => {
    view.button("open").click(); await settleIdentity();
    view.input("display_name").value = "Changed name";
    for (const name of ["date_of_birth", "account_id", "is_admin", "claim_code"]) {
      const input = document.createElement("input"); input.name = name; input.value = "forged"; view.form().append(input);
    }
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 1);
    const request = service.calls.update[0];
    t.equal(request.id, SELF_ID);
    t.equal(request.values.display_name, "Changed name");
    for (const name of ["date_of_birth", "account_id", "is_admin", "claim_code"]) t.assert(!(name in request.values));
    t.assert(view.main.textContent.includes("Changed name"));
    t.equal(view.form(), null);
    t.equal(view.status().textContent, "Your changes were saved.");
  });
});

testAsync("[identity view] pending save disables controls and coalesces duplicate submits", async (t) => {
  const gate = deferredIdentity();
  let writes = 0;
  await withIdentity({ service: identityService({ create: () => { writes += 1; return gate.promise; } }) }, async (view) => {
    view.button("create-self").click(); view.input("display_name").value = "Demo";
    const form = view.form(); submitIdentity(form); submitIdentity(form);
    t.equal(writes, 1);
    t.assert(form.querySelector("fieldset").disabled);
    t.equal(form.getAttribute("aria-busy"), "true");
    t.assert(view.button("create-child").disabled);
    t.assert(view.button("reload").disabled);
    gate.resolve(identityRow()); await settleIdentity();
    t.equal(view.form(), null);
    t.equal(document.activeElement, view.status());
  });
});

testAsync("[identity view] switching identities requires deliberate local-draft cancellation", async (t) => {
  const service = identityService({ list: async () => ({ own: identityRow(), children: [identityRow(CHILD_ID)] }) });
  await withIdentity({ service }, async (view) => {
    view.button("open").click(); await settleIdentity();
    const oldForm = view.form(); const medical = view.input("medical_notes");
    medical.value = "UNSAVED PRIVATE DRAFT";
    const child = view.main.querySelector(`[data-identity-id="${CHILD_ID}"]`);
    t.assert(child.disabled); child.click();
    t.equal(service.calls.load.length, 1);
    t.equal(view.form(), oldForm);
    view.button("cancel").click();
    t.equal(medical.value, "", "discard clears detached control values");
    t.equal(view.form(), null);
    t.assert(view.status().textContent.includes("Unsaved local changes discarded"));
    t.assert(!child.disabled);
    child.click(); await settleIdentity();
    t.equal(service.calls.load[1].id, CHILD_ID);
  });
});

testAsync("[identity view] unknown save outcomes lock retry and require deliberate list reload", async (t) => {
  let writes = 0;
  const service = identityService({ create: async () => { writes += 1; throw { code: "save_unconfirmed", message: "PRIVATE PROVIDER DETAIL" }; } });
  await withIdentity({ service }, async (view) => {
    view.button("create-child").click(); view.input("display_name").value = "Child";
    const form = view.form(); const name = view.input("display_name");
    submitIdentity(form); await settleIdentity();
    t.assert(view.error().textContent.includes("could not confirm"));
    t.assert(view.error().textContent.includes("does not undo"));
    t.assert(!view.main.textContent.includes("PRIVATE PROVIDER DETAIL"));
    t.assert(form.querySelector("fieldset").disabled);
    t.equal(form.getAttribute("aria-busy"), "false");
    submitIdentity(form); t.equal(writes, 1);
    t.assert(!view.button("recover").disabled);
    view.button("recover").click(); await settleIdentity();
    t.equal(service.calls.list.length, 2);
    t.equal(writes, 1, "recovery must never retry a possibly committed create");
    t.equal(name.value, "");
    t.equal(view.form(), null);
  });
});

testAsync("[identity view] validation errors are field-scoped without rendering provider messages", async (t) => {
  const malicious = '<img src=x onerror="alert(1)"> PRIVATE';
  await withIdentity({ service: identityService({ create: async () => { throw { code: "invalid_identity", message: malicious, fields: { display_name: malicious, unknown: malicious } }; } }) }, async (view) => {
    view.button("create-self").click(); view.input("display_name").value = "Demo";
    submitIdentity(view.form()); await settleIdentity();
    t.assert(!view.form().querySelector("fieldset").disabled);
    t.equal(view.input("display_name").getAttribute("aria-invalid"), "true");
    t.equal(document.activeElement, view.input("display_name"));
    t.assert(!view.main.textContent.includes("PRIVATE"));
    t.equal(view.main.querySelector("img"), null);
  });
});

testAsync("[identity view] load errors stay actionable and stale detail loads cannot win", async (t) => {
  const gate = deferredIdentity();
  const service = identityService({
    list: async () => ({ own: identityRow(), children: [identityRow(CHILD_ID)] }),
    load: (id) => id === SELF_ID ? gate.promise : Promise.resolve(identityRow(CHILD_ID)),
  });
  await withIdentity({ service }, async (view) => {
    view.main.querySelector(`[data-identity-id="${SELF_ID}"]`).click();
    view.main.querySelector(`[data-identity-id="${CHILD_ID}"]`).click();
    await settleIdentity();
    t.equal(view.input("display_name").value, "Demo Child");
    const currentForm = view.form();
    gate.resolve(identityRow(SELF_ID, { display_name: "STALE SELF" })); await settleIdentity();
    t.equal(view.form(), currentForm);
    t.equal(view.input("display_name").value, "Demo Child");
    t.assert(!view.main.textContent.includes("STALE SELF"));
  });
  await withIdentity({ service: identityService({ list: async () => { throw new Error("PRIVATE DATABASE ERROR"); } }) }, async (view) => {
    t.assert(!view.error().hidden);
    t.assert(!view.button("reload").disabled);
    t.assert(!view.main.textContent.includes("PRIVATE DATABASE ERROR"));
  });
});

testAsync("[identity view] a failed detail read offers retry without exposing its error", async (t) => {
  let reads = 0;
  const service = identityService({
    list: async () => ({ own: identityRow(), children: [] }),
    load: async () => { if (++reads === 1) throw { code: "identity_unavailable", message: "PRIVATE DETAIL" }; return identityRow(); },
  });
  await withIdentity({ service }, async (view) => {
    view.button("open").click(); await settleIdentity();
    t.assert(view.error().textContent.includes("unavailable"));
    t.assert(!view.main.textContent.includes("PRIVATE DETAIL"));
    t.equal(view.form(), null);
    view.button("retry-detail").click(); await settleIdentity();
    t.assert(view.form());
    t.equal(reads, 2);
  });
});

testAsync("[identity view] cleanup aborts reads, clears private values and removes handlers", async (t) => {
  const service = identityService({ list: async () => ({ own: identityRow(), children: [] }) });
  await withIdentity({ service }, async (view) => {
    view.button("open").click(); await settleIdentity();
    const form = view.form(); const legal = view.input("legal_name"); const medical = view.input("medical_notes");
    view.cleanup(); view.cleanup();
    t.equal(legal.value, ""); t.equal(medical.value, "");
    t.equal(view.main.textContent.trim(), "");
    t.assert(service.calls.load[0].signal.aborted);
    t.assert(!submitIdentity(form).defaultPrevented, "cleanup removed its delegated handler");
    t.equal(service.calls.update.length, 0);
  });
});

testAsync("[identity view] navigation fences late list responses and never steals focus", async (t) => {
  const gate = deferredIdentity();
  let current = true;
  await withIdentity({ context: { isCurrent: () => current }, service: identityService({ list: () => gate.promise }) }, async (view) => {
    current = false;
    const next = document.createElement("button"); next.textContent = "Next route";
    view.main.replaceChildren(next); next.focus();
    gate.resolve({ own: identityRow(), children: [] }); await settleIdentity();
    t.equal(view.main.textContent, "Next route");
    t.equal(document.activeElement, next);
  });
});

testAsync("[identity view] abort fences a late save result without follow-up requests", async (t) => {
  const controller = new AbortController(); const gate = deferredIdentity();
  let signal;
  const service = identityService({ create: (_kind, _values, options) => { signal = options.signal; return gate.promise; } });
  await withIdentity({ context: { signal: controller.signal }, service }, async (view) => {
    view.button("create-self").click(); view.input("display_name").value = "OLD ACCOUNT";
    const name = view.input("display_name"); submitIdentity(view.form());
    controller.abort();
    t.assert(signal.aborted);
    t.equal(name.value, "");
    const next = document.createElement("button"); next.textContent = "New account";
    view.main.replaceChildren(next); next.focus();
    gate.resolve(identityRow(SELF_ID, { display_name: "OLD ACCOUNT" })); await settleIdentity();
    t.equal(view.main.textContent, "New account");
    t.equal(document.activeElement, next);
    t.equal(service.calls.list.length, 1, "a stale save must not trigger another account's list request");
  });
});

testAsync("[identity view] current unknown errors are unconfirmed saves, not success", async (t) => {
  for (const code of ["identity_exists", "stale_request", "unexpected_provider_code"]) {
    await withIdentity({ service: identityService({ create: async () => { throw { code, message: "PRIVATE" }; } }) }, async (view) => {
      view.button("create-self").click(); view.input("display_name").value = "Demo";
      submitIdentity(view.form()); await settleIdentity();
      t.assert(!view.error().hidden);
      t.assert(view.form().querySelector("fieldset").disabled);
      t.assert(view.button("recover"));
      t.assert(!view.main.textContent.includes("PRIVATE"));
      t.assert(!view.status().textContent.includes("saved"));
    });
  }
});

testAsync("[identity view] an empty save response cannot report success or enable blind retry", async (t) => {
  await withIdentity({ service: identityService({ create: async () => null }) }, async (view) => {
    view.button("create-self").click(); view.input("display_name").value = "Demo";
    submitIdentity(view.form()); await settleIdentity();
    t.assert(view.error().textContent.includes("could not confirm"));
    t.assert(view.form().querySelector("fieldset").disabled);
    t.assert(view.button("recover"));
    t.equal(view.button("open"), null);
  });
});

testAsync("[identity view] a stale rejected save cannot expose an error on the next route", async (t) => {
  const gate = deferredIdentity();
  let current = true;
  const service = identityService({ create: () => gate.promise });
  await withIdentity({ context: { isCurrent: () => current }, service }, async (view) => {
    view.button("create-child").click(); view.input("display_name").value = "Demo Child";
    submitIdentity(view.form());
    current = false;
    const next = document.createElement("button"); next.textContent = "Other route";
    view.main.replaceChildren(next); next.focus();
    gate.reject({ code: "save_unconfirmed", message: "PRIVATE DATABASE DETAILS" });
    await settleIdentity();
    t.equal(view.main.textContent, "Other route");
    t.equal(document.activeElement, next);
    t.equal(service.calls.list.length, 1);
  });
});

testAsync("[identity view] unavailable service and already-stale contexts never request data", async (t) => {
  await withIdentity({ service: {} }, async (view) => {
    t.assert(view.main.textContent.includes("Identity services are unavailable"));
    t.assert(view.button("reload").disabled);
    t.equal(view.form(), null);
  });
  const main = document.createElement("main"); main.textContent = "Current page";
  const service = identityService();
  const cleanup = identityView(main, { service, context: { isCurrent: () => false } });
  t.equal(main.textContent, "Current page"); t.equal(service.calls.list.length, 0); cleanup();
});

testAsync("[identity view] form labels, live states and narrow layout remain usable", async (t) => {
  await withIdentity({}, async (view) => {
    view.main.style.width = "360px";
    view.button("create-self").click();
    t.equal(view.form().getAttribute("autocomplete"), "off");
    t.assert(view.main.scrollWidth <= 360, `identity form overflowed: ${view.main.scrollWidth}px`);
    t.equal(view.status().getAttribute("role"), "status");
    t.equal(view.error().getAttribute("role"), "alert");
    for (const control of view.form().querySelectorAll("input, textarea")) {
      t.assert(view.form().querySelector(`label[for="${control.id}"]`), "every editable field needs a label");
      for (const id of (control.getAttribute("aria-describedby") || "").split(" ").filter(Boolean)) {
        t.assert(view.form().querySelector(`[id="${id}"]`), "field descriptions must exist");
      }
    }
    t.assert(parseFloat(getComputedStyle(view.input("display_name")).fontSize) >= 16);
    t.assert(parseFloat(getComputedStyle(view.button("save")).minHeight) >= 44);
  });
});

// ---- What every registered player is asked for (the admins' decision of 2026-12-09) ----------------

// A service that also says what the account's own record lacks. `state` is its answer, or a
// function of how many times it was asked.
function identityAsked(state, overrides = {}) {
  const reads = [];
  const service = identityService({
    list: async () => ({ own: identityRow(), children: [] }),
    profileState: async (options) => { reads.push(options); return typeof state === "function" ? state(reads.length) : state; },
    ...overrides });
  service.reads = reads;
  return service;
}
const identityMissingBox = (view) => view.main.querySelector("[data-identity-missing]");
const identityFieldSays = (view, name) => {
  const output = view.form().querySelector(`[data-field-error="${name}"]`);
  return output.hidden ? "" : output.textContent;
};
const identityFieldNames = (root) => [...root.querySelectorAll("input[name], textarea[name]")].map((field) => field.name).join(",");

testAsync("[identity view] five things are asked for: the page lists what the identity lacks, and Complete my profile opens the form with the five first", async (t) => {
  const service = identityAsked({ id: SELF_ID, missing: ["avatar", "phone"], leaguePhoto: false });
  await withIdentity({ service, simple: true, required: true }, async (view) => {
    const box = identityMissingBox(view);
    t.equal(box.hidden, false);
    t.equal(box.getAttribute("role"), "status");
    t.equal(box.querySelector("p").textContent, "The club asks every registered player for five things. Your profile still needs:");
    t.equal([...box.querySelectorAll("li")].map((item) => `${item.dataset.identityMissingItem}=${item.textContent}`).join(" | "),
      "avatar=A picture | phone=A phone number");
    t.equal(service.reads.length, 1, "read once, after the list");
    const complete = box.querySelector("button");
    t.equal(complete.textContent, "Complete my profile");
    complete.click(); await settleIdentity();
    t.equal(service.calls.load.length, 1);
    t.equal(service.calls.load[0].id, SELF_ID, "the person's own identity is opened");
    t.equal(box.hidden, true, "while the form is open it marks the fields itself");
    // The five come first, the picture second; then the Chinese name and the WeChat ID.
    const more = view.form().querySelector("[data-identity-more]");
    const folded = identityFieldNames(more).split(",");
    t.equal(identityFieldNames(view.form()).split(",").filter((name) => !folded.includes(name)).join(","),
      "display_name,date_of_birth,phone,preferred_number,chinese_name,wechat_id");
    const front = [...view.form().querySelector(".app-identity-fields").children];
    t.equal(front.indexOf(view.form().querySelector("[data-identity-picture]")), 1, "the picture comes second");
    t.equal(folded.join(","), "legal_name,default_positions,jersey_size,emergency_contact_name,emergency_contact_phone,medical_notes,is_public");
    for (const [name, label] of [["display_name", "Display name (required)"], ["avatar", "Picture (required)"],
      ["date_of_birth", "Date of birth (required)"], ["phone", "Phone number (required)"],
      ["preferred_number", "Preferred shirt number (required)"], ["chinese_name", "Chinese name (optional)"],
      ["wechat_id", "WeChat ID (optional)"], ["legal_name", "Legal name (optional)"]]) {
      t.equal(view.form().querySelector(`label[for="identity-${name}"]`).textContent, label);
    }
    for (const name of ["date_of_birth", "phone", "preferred_number"]) {
      t.equal(view.form().querySelector(`#identity-${name}`).getAttribute("aria-required"), "true", name);
      t.equal(view.form().querySelector(`#identity-${name}`).required, false, "the page checks it, in its own words");
    }
    // Closing the form brings the list of what is missing back.
    view.button("cancel").click(); await settleIdentity();
    t.equal(box.hidden, false);
    t.equal(box.querySelectorAll("li").length, 2);
  });
});

testAsync("[identity view] five things are asked for: saving without one of them is refused under its field, and nothing is sent", async (t) => {
  const lacking = ["avatar", "date_of_birth", "phone", "preferred_number"];
  const service = identityAsked((asked) => ({ id: SELF_ID, missing: asked === 1 ? lacking : [], leaguePhoto: false }),
    { load: async (id) => identityRow(id, { date_of_birth: null, preferred_number: null }) });
  await withIdentity({ service, simple: true, required: true, makePicture: async () => identityPictureOf("C") }, async (view) => {
    t.equal(identityMissingBox(view).querySelectorAll("li").length, 4);
    view.button("open").click(); await settleIdentity();
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 0);
    t.equal(view.error().textContent, "Review the highlighted fields and try again.");
    t.equal(identityFieldSays(view, "avatar"), "Add a picture: the club asks every player for one.");
    t.equal(identityFieldSays(view, "date_of_birth"), "Enter your date of birth.");
    t.equal(identityFieldSays(view, "phone"), "Enter a phone number.");
    t.equal(identityFieldSays(view, "preferred_number"), "Enter your shirt number, from 0 to 99.");
    t.equal(identityFieldSays(view, "display_name"), "");
    t.equal(document.activeElement, view.button("choose-picture"), "the first of them takes the keyboard");
    // Three of the four: the one that is left is still refused, alone.
    chooseIdentityPhoto(view); await settleIdentity();
    view.form().querySelector("#identity-date_of_birth").value = "1994-05-06";
    view.input("phone").value = "+1 (650) 555-0100";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 0);
    t.equal(identityFieldSays(view, "avatar") + identityFieldSays(view, "date_of_birth") + identityFieldSays(view, "phone"), "");
    t.equal(identityFieldSays(view, "preferred_number"), "Enter your shirt number, from 0 to 99.");
    t.equal(document.activeElement, view.input("preferred_number"));
    // A space is not a phone number.
    view.input("preferred_number").value = "0";
    view.input("phone").value = "   ";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 0);
    t.equal(identityFieldSays(view, "phone"), "Enter a phone number.");
    // All five: saved. 0 is a shirt number.
    view.input("phone").value = "+1 (650) 555-0100";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.update.length, 1);
    const sent = service.calls.update[0].values;
    t.equal(`${sent.date_of_birth} | ${sent.phone} | ${sent.preferred_number} | ${sent.avatar === identityPictureOf("C")}`,
      "1994-05-06 | +1 (650) 555-0100 | 0 | true");
    t.equal(view.form(), null);
    t.equal(service.reads.length, 2, "what is missing is read again after a save");
    t.equal(identityMissingBox(view).hidden, true, "and nothing is listed any more");
  });
});

testAsync("[identity view] five things are asked for: the league's photo stands in for a picture, and while the record is not known no picture is asked for", async (t) => {
  const leaguePhoto = "https://nccsf.org/en/img/player/photo/123/thumb-12345.jpg";
  for (const [state, why, says] of [
    [{ id: SELF_ID, missing: [], leaguePhoto: true, photo: leaguePhoto }, "the league's photo is on record",
      "This is your photo from the league. Choose a picture to use your own instead."],
    [() => { throw new Error("offline"); }, "what is on record could not be read", ""]]) {
    const service = identityAsked(state, { load: async (id) => identityRow(id, { phone: "+1 (650) 555-0100" }) });
    await withIdentity({ service, simple: true, required: true }, async (view) => {
      t.equal(identityMissingBox(view).hidden, true, why);
      view.button("open").click(); await settleIdentity();
      t.equal(view.button("remove-picture").hidden, true, "the form holds no picture of the person's own");
      t.equal(identityPictureStatus(view), says, why);
      view.input("chinese_name").value = "示例";
      submitIdentity(view.form()); await settleIdentity();
      t.equal(service.calls.update.length, 1, why);
    });
  }
  // What the service says is taken as it is: something else than a list of names lists nothing.
  const odd = identityAsked({ id: SELF_ID, missing: "phone", leaguePhoto: false });
  await withIdentity({ service: odd, simple: true, required: true }, async (view) => {
    t.equal(identityMissingBox(view).hidden, true);
  });
  const unknown = identityAsked({ id: SELF_ID, missing: ["phone", "medical_notes", "<img src=x onerror=alert(1)>"], leaguePhoto: false });
  await withIdentity({ service: unknown, simple: true, required: true }, async (view) => {
    t.equal([...identityMissingBox(view).querySelectorAll("li")].map((item) => item.textContent).join(), "A phone number", "only the five are ever listed");
  });
});

testAsync("[identity view] five things are asked for: a new identity is created with all five", async (t) => {
  const five = ["display_name", "avatar", "date_of_birth", "phone", "preferred_number"];
  const service = identityAsked((asked) => asked === 1 ? { id: null, missing: five, leaguePhoto: false } : { id: SELF_ID, missing: [], leaguePhoto: false },
    { list: async () => ({ own: null, children: [] }) });
  await withIdentity({ service, simple: true, required: true, makePicture: async () => identityPictureOf("D") }, async (view) => {
    t.equal(identityMissingBox(view).hidden, true, "an account with no identity is told it has none, not what one would lack");
    view.button("create-self").click(); await settleIdentity();
    t.equal(view.form().querySelector('label[for="identity-phone"]').textContent, "Phone number (required)");
    view.input("display_name").value = "Demo Member";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.create.length, 0);
    t.equal([...view.form().querySelectorAll("[data-field-error]")].filter((output) => !output.hidden).map((output) => output.dataset.fieldError).join(","),
      "avatar,date_of_birth,phone,preferred_number");
    chooseIdentityPhoto(view); await settleIdentity();
    view.form().querySelector("#identity-date_of_birth").value = "1994-05-06";
    view.input("phone").value = "650 555 0100";
    view.input("preferred_number").value = "23";
    submitIdentity(view.form()); await settleIdentity();
    t.equal(service.calls.create.length, 1);
    const { kind, values } = service.calls.create[0];
    t.equal(`${kind} | ${values.display_name} | ${values.date_of_birth} | ${values.phone} | ${values.preferred_number} | ${values.avatar === identityPictureOf("D")}`,
      "self | Demo Member | 1994-05-06 | 650 555 0100 | 23 | true");
    t.equal(identityMissingBox(view).hidden, true);
  });
});

testAsync("[identity view] five things are asked for: not of a child's identity, not on the long page, and not with the rule off", async (t) => {
  // A child's form keeps its order and asks for the name only.
  const parent = identityAsked({ id: SELF_ID, missing: [], leaguePhoto: false },
    { list: async () => ({ own: identityRow(), children: [identityRow(CHILD_ID)] }),
      load: async (id) => identityRow(id, { date_of_birth: null, preferred_number: null }) });
  await withIdentity({ service: parent, simple: true, required: true }, async (view) => {
    view.main.querySelector(`[data-identity-action="open"][data-identity-id="${CHILD_ID}"]`).click(); await settleIdentity();
    t.equal(view.form().querySelector('label[for="identity-date_of_birth"]').textContent, "Date of birth (optional)");
    t.equal(view.form().querySelector('label[for="identity-avatar"]').textContent, "Picture (optional)");
    t.equal(view.form().querySelector("#identity-phone").getAttribute("aria-required"), null);
    t.assert(view.form().querySelector("[data-identity-more]").contains(view.form().querySelector("#identity-date_of_birth")),
      "the date of birth is under More details, as before");
    submitIdentity(view.form()); await settleIdentity();
    t.equal(parent.calls.update.length, 1, "saved with the name alone");
  });
  // The long page, and the short page with the rule off: nothing is listed, and the form is as it
  // was. (The record is still read once: the card shows the league's photo it holds.)
  for (const options of [{ required: true }, { simple: true }, { simple: true, required: false }, { simple: true, required: "yes" }]) {
    const service = identityAsked({ id: SELF_ID, missing: ["phone"], leaguePhoto: false },
      { load: async (id) => identityRow(id, { date_of_birth: null }) });
    await withIdentity({ service, ...options }, async (view) => {
      const what = JSON.stringify(options);
      t.equal(identityMissingBox(view).hidden, true, what);
      t.equal(service.reads.length, 1, what);
      view.button("open").click(); await settleIdentity();
      t.equal(view.form().querySelector('label[for="identity-phone"]').textContent, "Phone number (optional)", what);
      submitIdentity(view.form()); await settleIdentity();
      t.equal(service.calls.update.length, 1, what);
    });
  }
});

testAsync("[identity view] five things are asked for: at 360px the list of what is missing fits, and its button is a full touch target", async (t) => {
  const service = identityAsked({ id: SELF_ID, missing: ["avatar", "date_of_birth", "phone", "preferred_number"], leaguePhoto: false });
  await withIdentity({ service, simple: true, required: true }, async (view) => {
    view.main.style.width = "360px";
    t.assert(view.main.scrollWidth <= 360, `the page overflowed: ${view.main.scrollWidth}px`);
    const button = identityMissingBox(view).querySelector("button");
    t.assert(parseFloat(getComputedStyle(button).minHeight) >= 44, "the button is a full touch target");
    button.click(); await settleIdentity();
    t.assert(view.main.scrollWidth <= 360, `with the form open the page overflowed: ${view.main.scrollWidth}px`);
  });
});

// ---- Sent here by a sign-up that asked for a finished profile ---------------------------------------

testAsync("[identity view] sent here to finish the profile: the person's own form opens by itself while something is missing, and a finished profile leads back", async (t) => {
  const opened = [];
  const service = identityAsked((asked) => ({ id: SELF_ID, missing: asked === 1 ? ["phone"] : [], leaguePhoto: false, photo: null }),
    { load: async (id) => { opened.push(id); return identityRow(id, { avatar: identityPictureOf("A") }); } });
  await withIdentity({ service, simple: true, required: true, finish: true, returnTo: "#/sessions/an-invented-session" }, async (view) => {
    await settleIdentity();
    t.assert(Boolean(view.form()), "the form is open without a tap");
    t.equal(opened.join(), SELF_ID, "the person's own identity, once");
    const done = view.main.querySelector("[data-identity-done]");
    t.equal(done.hidden, true, "nothing leads back while something is missing");
    view.input("phone").value = "650 555 0100";
    submitIdentity(view.form()); await settleIdentity(); await settleIdentity();
    t.equal(service.calls.update.length, 1);
    t.equal(done.hidden, false);
    t.equal(done.getAttribute("role"), "status");
    t.equal(done.querySelector("p").textContent, "Your profile is complete.");
    const back = done.querySelector("[data-identity-back]");
    t.equal(back.textContent, "Back to sign up");
    t.equal(back.getAttribute("href"), "#/sessions/an-invented-session");
    // It is a link drawn as the filled button: its words must not take a link's colour, which is the button's own.
    t.equal(getComputedStyle(back).color, "rgb(255, 255, 255)", "white words on the filled button");
    t.assert(getComputedStyle(back).backgroundColor !== "rgb(255, 255, 255)", "on a filled ground");
    t.assert(parseFloat(getComputedStyle(back).minHeight) >= 44, "a full touch target");
    t.equal(opened.length, 1, "the form does not open by itself a second time");
    t.equal(view.form(), null);
    // While a form is open the way back steps aside: an unsaved form is not left by accident.
    view.button("open").click(); await settleIdentity();
    t.equal(opened.length, 2);
    t.equal(done.hidden, true);
    view.button("cancel").click(); await settleIdentity();
    t.equal(done.hidden, false);
  });
  // Nothing missing on arrival: the way back is there at once, and no form opens.
  const whole = identityAsked({ id: SELF_ID, missing: [], leaguePhoto: false, photo: null });
  await withIdentity({ service: whole, simple: true, required: true, finish: true, returnTo: "#/sessions" }, async (view) => {
    await settleIdentity();
    t.equal(view.form(), null);
    t.equal(view.main.querySelector("[data-identity-back]").getAttribute("href"), "#/sessions");
  });
  // An account with no identity chooses how to make one: nothing opens by itself, and nothing leads back yet.
  const none = identityAsked({ id: null, missing: ["display_name", "avatar", "date_of_birth", "phone", "preferred_number"], leaguePhoto: false, photo: null },
    { list: async () => ({ own: null, children: [] }) });
  await withIdentity({ service: none, simple: true, required: true, finish: true, returnTo: "#/sessions" }, async (view) => {
    await settleIdentity();
    t.equal(view.form(), null);
    t.assert(Boolean(view.button("create-self")));
    t.equal(view.main.querySelector("[data-identity-done]").hidden, true);
  });
});

testAsync("[identity view] not sent here, or sent with an address outside the app: nothing opens by itself and nothing leads away", async (t) => {
  for (const [options, opens] of [[{}, false], [{ returnTo: "#/sessions" }, false], [{ finish: "1", returnTo: "#/sessions" }, false],
    [{ finish: true }, true], [{ finish: true, returnTo: "https://example.invalid/" }, true], [{ finish: true, returnTo: "//example.invalid" }, true],
    [{ finish: true, returnTo: 7 }, true]]) {
    for (const missing of [["phone"], []]) {
      const service = identityAsked({ id: SELF_ID, missing, leaguePhoto: false, photo: null });
      await withIdentity({ service, simple: true, required: true, ...options }, async (view) => {
        await settleIdentity();
        const what = `${JSON.stringify(options)} ${missing.length}`;
        t.equal(Boolean(view.form()), opens && missing.length > 0, what);
        t.equal(view.main.querySelector("[data-identity-done]").hidden, true, what);
        t.equal(view.main.querySelector("[data-identity-back]"), null, what);
      });
    }
  }
});

testAsync("[identity view] where the photographers' pages are on, the page says where to ask to become one", async (t) => {
  for (const simple of [true, false]) {
    await withIdentity({ photos: true, simple, sessions: true }, async (view) => {
      await settleIdentity();
      const line = view.main.querySelector("[data-identity-photos]");
      t.equal(line.textContent.replace(/\s+/g, " ").trim(), "Photos: for the club's photographers, and to ask to become one.");
      t.equal(line.querySelector("a").getAttribute("href"), "#/photos");
      t.equal(line.parentElement, view.main.querySelector(".app-identity"), "it stands at the end of the page");
      t.equal(view.main.querySelector(".app-identity").lastElementChild, line);
    });
    for (const off of [{}, { photos: false }, { photos: "yes" }]) {
      await withIdentity({ ...off, simple, sessions: true }, async (view) => {
        await settleIdentity();
        t.equal(view.main.querySelector("[data-identity-photos]"), null, JSON.stringify(off));
      });
    }
  }
});
