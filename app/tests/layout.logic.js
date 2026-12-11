export function layoutLogicTests(layout, t) {
  const { visibleNavItems } = layout;
  const paths = (state) => visibleNavItems(state).map((item) => item.path).join(",");

  t.test("signed-out navigation exposes only public routes", () => {
    t.equal(paths({ authenticated: false, roles: [] }), "/,/games");
  });

  t.test("signed-in accounts without roles can manage their identity", () => {
    t.equal(paths({ authenticated: true, roles: [] }), "/,/games,/identity,/manage/pickup");
  });

  t.test("player, coach, and referee roles do not expose administration", () => {
    for (const role of ["player", "coach", "referee"]) {
      t.equal(paths({ authenticated: true, roles: [role] }), "/,/games,/identity,/manage/pickup");
    }
  });

  t.test("treasurer has no club-wide payments access under released RLS", () => {
    t.equal(
      paths({ authenticated: true, roles: ["treasurer"] }),
      "/,/games,/identity,/manage/pickup",
    );
  });

  t.test("admin sees every operational destination", () => {
    t.equal(
      paths({ authenticated: true, roles: ["admin"] }),
      "/,/games,/identity,/manage/pickup,/admin/verify,/admin/payments,/admin/audit,/admin/clubs",
    );
  });

  t.test("developer has no member-data or audit access under released RLS", () => {
    t.equal(
      paths({ authenticated: true, roles: ["developer"] }),
      "/,/games,/identity,/manage/pickup",
    );
  });

  t.test("malformed or non-exact roles cannot show administration", () => {
    for (const roles of [null, "admin", ["ADMIN"], [" admin "], ["admin", 1], ["organiser"]]) {
      t.equal(paths({ authenticated: true, roles }), "/,/games,/identity,/manage/pickup");
    }
  });

  t.test("signed-out state ignores stale role claims", () => {
    t.equal(paths({ authenticated: false, roles: ["admin"] }), "/,/games");
  });

  t.test("where the photographers' pages are on, Photos is in the menu of a photographer and of an admin, and of nobody else", () => {
    const on = (state) => paths({ sessionsEnabled: true, photographersEnabled: true, ...state });
    t.equal(on({ authenticated: false, roles: [] }), "/sessions");
    t.equal(on({ authenticated: false, roles: ["photographer"] }), "/sessions", "a stale role shows nothing more");
    for (const roles of [[], ["player"], ["treasurer"], ["developer"], null, "photographer", ["PHOTOGRAPHER"], ["photographer", 1]]) {
      t.equal(on({ authenticated: true, roles }), "/sessions,/identity", JSON.stringify(roles));
    }
    t.equal(on({ authenticated: true, roles: ["photographer"] }), "/sessions,/identity,/photos");
    t.equal(on({ authenticated: true, roles: ["player", "photographer"] }), "/sessions,/identity,/photos");
    t.equal(on({ authenticated: true, roles: ["admin"] }), "/sessions,/identity,/photos,/manage", "an admin may do what photographers do");
    t.equal(on({ authenticated: true, roles: ["admin", "photographer"] }), "/sessions,/identity,/photos,/manage");
    t.equal(visibleNavItems({ authenticated: true, roles: ["admin"], sessionsEnabled: true, photographersEnabled: true })
      .map((item) => item.label).join("|"), "Sessions|My identity|Photos|Manage");
    // Switched off, or without the session screens, the role shows nothing.
    t.equal(paths({ authenticated: true, roles: ["photographer"], sessionsEnabled: true }), "/sessions,/identity");
    t.equal(paths({ authenticated: true, roles: ["photographer"], sessionsEnabled: true, photographersEnabled: "yes" }), "/sessions,/identity");
    t.equal(paths({ authenticated: true, roles: ["photographer"], photographersEnabled: true }), "/,/games,/identity,/manage/pickup");
  });

  t.test("with the session screens on, the menu is short and has no Home: two entries for a member, and Manage as the third for an admin", () => {
    t.equal(paths({ authenticated: false, roles: [], sessionsEnabled: true }), "/sessions");
    t.equal(paths({ authenticated: false, roles: ["admin"], sessionsEnabled: true }), "/sessions", "a stale role shows nothing more");
    for (const roles of [[], ["player"], ["treasurer"], ["developer"], null, "admin", ["ADMIN"], [" admin "], ["admin", 1], ["organiser"]]) {
      t.equal(paths({ authenticated: true, roles, sessionsEnabled: true }), "/sessions,/identity", JSON.stringify(roles));
    }
    for (const roles of [["admin"], ["admin", "treasurer"], ["player", "admin"]]) {
      t.equal(paths({ authenticated: true, roles, sessionsEnabled: true }), "/sessions,/identity,/manage", JSON.stringify(roles));
    }
    const labels = visibleNavItems({ authenticated: true, roles: ["admin"], sessionsEnabled: true }).map((item) => item.label).join("|");
    t.equal(labels, "Sessions|My identity|Manage");
    // Only the switch itself turns the short menu on.
    for (const sessionsEnabled of [false, "true", 1, null, undefined]) {
      t.equal(paths({ authenticated: true, roles: ["admin"], sessionsEnabled }),
        "/,/games,/identity,/manage/pickup,/admin/verify,/admin/payments,/admin/audit,/admin/clubs", String(sessionsEnabled));
    }
  });

  t.test("a page belongs to one menu entry: a session to Sessions, what an organiser or admin opens to Manage", () => {
    const section = (path) => layout.navSection(path, true);
    for (const path of ["/manage", "/manage/pickup", "/manage/drafts", "/sessions/run", "/admin/attendance", "/admin/fees",
      "/admin/admins", "/admin/verify", "/admin/payments", "/sessions/c0340000-0000-4000-8000-000000000001/check-in"]) {
      t.equal(section(path), "/manage", path);
    }
    // The first page is the list of sessions.
    for (const path of ["/", "/sessions", "/games", "/sessions/c0340000-0000-4000-8000-000000000001"]) t.equal(section(path), "/sessions", path);
    for (const path of ["/identity", "/sign-in", "/sign-out", "/somewhere-else"]) t.equal(section(path), path, path);
    // A page whose address only begins like another is not that page.
    t.equal(section("/sessions-old"), "/sessions-old");
    t.equal(section("/management"), "/management");
    t.equal(section("/sessions/run/extra"), "/sessions");
    // With the session screens off the menu holds its pages itself.
    for (const path of ["/", "/manage/pickup", "/admin/verify", "/games"]) t.equal(layout.navSection(path, false), path, path);
    // An album's page belongs to Photos.
    t.equal(section("/photos/c0490000-0000-4000-8000-000000000001"), "/photos");
    t.equal(section("/photos"), "/photos");
    t.equal(layout.navSection("/photos/c0490000-0000-4000-8000-000000000001", false), "/photos/c0490000-0000-4000-8000-000000000001");
    t.equal(layout.navSection(null, true), null);
  });
}
