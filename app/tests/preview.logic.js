export function previewLogicTests(preview, t) {
  function storage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return { values,
      getItem: (key) => (values.has(key) ? values.get(key) : null),
      setItem: (key, value) => { values.set(key, String(value)); },
      removeItem: (key) => { values.delete(key); } };
  }
  const refusing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); },
    removeItem() { throw new Error("denied"); } };

  t.test("the page address asks for the preview with one exact word, or asks for nothing", () => {
    t.equal(preview.previewRequest("?preview=sessions"), "on");
    t.equal(preview.previewRequest("?a=1&preview=sessions&b=2"), "on");
    t.equal(preview.previewRequest("?preview=off"), "off");
    for (const nothing of ["", "?", "?preview", "?preview=", "?preview=Sessions", "?preview=on", "?preview=1",
      "?previews=sessions", "?x=preview=sessions", null, undefined, 7, {}]) {
      t.equal(preview.previewRequest(nothing), null, String(nothing));
    }
    t.equal(preview.PREVIEW_KEY, "calblue.preview.sessions");
  });

  t.test("the preview is remembered in this browser until it is turned off", () => {
    const browser = storage();
    t.equal(preview.sessionsPreview({ search: "", storage: browser }), false);
    t.equal(preview.sessionsPreview({ search: "?preview=sessions", storage: browser }), true);
    t.equal(browser.values.get("calblue.preview.sessions"), "on");
    t.equal(preview.sessionsPreview({ search: "", storage: browser }), true, "remembered after the address is cleaned");
    t.equal(preview.sessionsPreview({ search: "?preview=off", storage: browser }), false);
    t.equal(browser.values.has("calblue.preview.sessions"), false);
    t.equal(preview.sessionsPreview({ search: "", storage: browser }), false);
    t.equal(preview.sessionsPreview({ search: "", storage: storage({ "calblue.preview.sessions": "yes" }) }), false);
    t.equal(preview.sessionsPreview(), false);
  });

  t.test("a browser that refuses storage has the preview for one page load and never breaks", () => {
    t.equal(preview.sessionsPreview({ search: "?preview=sessions", storage: refusing }), true);
    t.equal(preview.sessionsPreview({ search: "?preview=sessions", storage: null }), true);
    t.equal(preview.sessionsPreview({ search: "", storage: refusing }), false);
    t.equal(preview.sessionsPreview({ search: "?preview=off", storage: refusing }), false);
    const hostile = { get localStorage() { throw new Error("denied"); }, get location() { throw new Error("denied"); } };
    t.equal(preview.sessionsPreviewFromPage(hostile).on, false);
  });

  t.test("ending the preview forgets it and loads the app again without it", () => {
    const page = (search, stored) => {
      const moves = [];
      return { moves, localStorage: storage(stored ? { "calblue.preview.sessions": "on" } : {}),
        location: { search, pathname: "/app/", hash: "#/sessions",
          replace: (address) => moves.push(["replace", address]), reload: () => moves.push(["reload"]) } };
    };
    const linked = page("?preview=sessions", false);
    const fromLink = preview.sessionsPreviewFromPage(linked);
    t.equal(fromLink.on, true);
    fromLink.end();
    t.equal(linked.localStorage.values.size, 0);
    t.equal(JSON.stringify(linked.moves), JSON.stringify([["replace", "/app/#/"]]));

    const remembered = page("", true);
    const fromStorage = preview.sessionsPreviewFromPage(remembered);
    t.equal(fromStorage.on, true);
    fromStorage.end();
    t.equal(remembered.localStorage.values.size, 0);
    t.equal(remembered.location.hash, "#/");
    t.equal(JSON.stringify(remembered.moves), JSON.stringify([["reload"]]));

    t.equal(preview.sessionsPreviewFromPage(page("", false)).on, false);
  });
}
