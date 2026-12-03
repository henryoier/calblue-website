// TEMPORARY (development only). Renders one session screen, chosen by ?shot=, with the answers the
// CI database gave (gallery-samples.json, written by `run_db_tests.py contract --save`).
import { renderLayout } from "../js/layout.js";
import { createSessionService, createSessionPeopleService } from "../js/sessions.js";
import { createFeeService } from "../js/fees.js";
import { createPickupService } from "../js/pickup.js";
import { sessionsView, sessionDetailView } from "../views/sessions.js";
import { sessionsRunView, sessionCheckInView } from "../views/session-run.js";
import { feesView, attendanceView } from "../views/session-admin.js";
import { pickupView } from "../views/pickup.js";
import { createAdminService } from "../js/admins.js";
import { adminsView } from "../views/admins.js";

const main = document.getElementById("app");
const settle = async (rounds = 8) => { for (let round = 0; round < rounds; round += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
function answering(functions = {}, tables = {}) {
  const answer = (data) => {
    const builder = { then(resolve, reject) { return Promise.resolve({ data, error: null }).then(resolve, reject); } };
    for (const step of ["abortSignal", "select", "is", "in", "ilike", "order", "limit", "insert", "single", "contains", "containedBy",
      "eq", "update"]) builder[step] = () => builder;
    return builder;
  };
  return { rpc: (name) => answer(functions[name]), from: (name) => answer(tables[name]) };
}

try {
  const { samples: S, facts } = await (await fetch("./gallery-samples.json")).json();
  const shot = new URLSearchParams(location.search).get("shot") || "list";
  // A browser window cannot be narrower than 500 px, but a photograph can. Lay the page out at the
  // photograph's width, so the height measured in a window is the height the photograph needs.
  const wide = Number(new URLSearchParams(location.search).get("w"));
  if (wide > 0) document.documentElement.style.maxWidth = `${wide}px`;
  const sessions = (functions) => createSessionService({ client: answering(functions) });
  const nothingDue = { sessions: [] };
  const phone = { get: () => facts.phone, ensure: () => facts.phone };
  const onPhone = (functions) => createSessionService({ client: answering(functions), device: phone });
  const admin = ["admin"];
  const screens = {
    "list": { path: "/sessions", roles: [], name: "Pat Example", render: () => sessionsView(main, {
      service: sessions({ list_sessions: S["list.member"], list_sessions_to_finish: nothingDue }), signInHref: "#/sign-in" }) },
    "list-signed-out": { path: "/sessions", signedOut: true, render: () => sessionsView(main, {
      service: sessions({ list_sessions: S["list.signed_out"] }), signInHref: "#/sign-in" }) },
    "session": { path: "/sessions", roles: [], name: "Sam Example", render: () => sessionDetailView(main, {
      service: sessions({ session_detail: S["detail.names"] }), session: facts.open, signInHref: "#/sign-in" }) },
    "session-parent": { path: "/sessions", roles: [], name: "Pat Example", render: () => sessionDetailView(main, {
      service: sessions({ session_detail: S["detail.parent"] }), session: facts.open, signInHref: "#/sign-in" }) },
    "session-signed-out": { path: "/sessions", signedOut: true, render: () => sessionDetailView(main, {
      service: sessions({ session_detail: S["detail.signed_out"] }), session: facts.open, signInHref: "#/sign-in" }) },
    "game": { path: "/sessions", signedOut: true, render: () => sessionDetailView(main, {
      service: onPhone({ session_detail: S["team.detail"] }), session: facts.teams, signInHref: "#/sign-in" }) },
    "list-phone": { path: "/sessions", signedOut: true, render: () => sessionsView(main, {
      service: onPhone({ list_sessions: S["team.list"] }), signInHref: "#/sign-in" }) },
    "check-in-teams": { path: "/sessions/run", roles: admin, name: "Admin Example", render: () => sessionCheckInView(main, {
      service: sessions({ session_detail: S["team.roster"] }),
      people: createSessionPeopleService({ client: answering({}, { players: S["people"] }) }), session: facts.teams }) },
    "admins": { path: "/admin/admins", roles: admin, name: "Admin Example", render: () => adminsView(main, {
      service: createAdminService({ client: answering({}, { profiles: S["admins.list"] }) }), self: facts.admin_account }),
      after: async () => {
        const search = main.querySelector("[data-admins-search]");
        search.elements.namedItem("q").value = "contract";
        search.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      } },
    "run": { path: "/sessions/run", roles: admin, name: "Admin Example", render: () => sessionsRunView(main, {
      service: sessions({ list_sessions_to_finish: S["to_finish"] }) }) },
    "check-in": { path: "/sessions/run", roles: admin, name: "Admin Example", render: () => sessionCheckInView(main, {
      service: sessions({ session_detail: S["detail.marked"], preview_session_charges: S["preview"] }),
      people: createSessionPeopleService({ client: answering({}, { players: S["people"] }) }), session: facts.played }),
      after: async () => {
        const search = main.querySelector("[data-walkin-search]");
        search.elements.namedItem("q").value = "example";
        search.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      } },
    "finish": { path: "/sessions/run", roles: admin, name: "Admin Example", render: () => sessionCheckInView(main, {
      service: sessions({ session_detail: S["detail.marked"], preview_session_charges: S["preview"] }), session: facts.played }),
      after: async () => { main.querySelector('[data-checkin-action="preview"]').click(); } },
    "finished": { path: "/sessions/run", roles: admin, name: "Admin Example", render: () => sessionCheckInView(main, {
      service: sessions({ session_detail: S["detail.finished"], preview_session_charges: S["preview.finished"] }), session: facts.played }) },
    "fees": { path: "/admin/fees", roles: admin, name: "Admin Example", render: () => feesView(main, {
      service: createFeeService({ client: answering({}, { fee_schedules: S["fees"] }) }), today: facts.today }) },
    "attendance": { path: "/admin/attendance", roles: admin, name: "Admin Example", render: () => {
      const real = sessions({ attendance_report: S["report"] });
      const cleanup = attendanceView(main, { service: { report: () => real.report(facts.from, facts.to) }, today: facts.today });
      main.querySelector("#report-from").value = facts.from; main.querySelector("#report-to").value = facts.to;
      return cleanup;
    } },
    "manage": { path: "/manage/pickup", roles: admin, name: "Admin Example", render: () => pickupView(main, { sessions: true,
      service: createPickupService({ sessions: true,
        client: answering({ pickup_game_options: S["options"], list_managed_sessions: S["managed"] }) }) }) },
    "manage-new": { path: "/manage/pickup", roles: admin, name: "Admin Example", render: () => pickupView(main, { sessions: true,
      service: createPickupService({ sessions: true,
        client: answering({ pickup_game_options: S["options"], list_managed_sessions: S["managed"] }) }) }),
      after: async () => { main.querySelector('[data-pickup-action="new"]').click(); } },
    "manage-copy": { path: "/manage/pickup", roles: admin, name: "Admin Example", render: () => pickupView(main, { sessions: true,
      service: createPickupService({ sessions: true,
        client: answering({ pickup_game_options: S["options"], list_managed_sessions: S["managed"] }) }) }),
      after: async () => { main.querySelector('[data-pickup-action="copy"]').click(); } },
  };
  const screen = screens[shot];
  if (!screen) throw new Error(`unknown shot ${shot}`);
  renderLayout({ headerEl: document.getElementById("app-header"), navEl: document.getElementById("app-nav"),
    footerEl: document.getElementById("app-footer"), currentPath: screen.path, authenticated: !screen.signedOut,
    roles: screen.roles || [], profile: screen.signedOut ? null : { displayName: screen.name }, session: null,
    supabaseConfigured: true, signInHref: "#/sign-in", sessionsEnabled: true, previewing: true });
  screen.render();
  await settle();
  if (screen.after) { await screen.after(); await settle(); }
  // Measure the page only after its fonts are in: text wraps differently before that. Reading the
  // height lays the page out, which is what starts a font download, so read, wait and read again
  // until the fonts are loaded and the height has stopped changing.
  if (document.readyState !== "complete") await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
  let height = 0;
  for (let round = 0; round < 60; round += 1) {
    const measured = document.documentElement.scrollHeight;
    await new Promise((resolve) => setTimeout(resolve, 100));
    await document.fonts.ready;
    if (document.fonts.status === "loaded" && measured === height) break;
    height = measured;
  }
  const failure = main.querySelector("[data-sessions-error]:not([hidden]), [data-pickup-status][role='alert']");
  document.body.dataset.shot = shot;
  // The page's real bottom is the bottom of its footer; report the other measures too, for the log.
  const footerBottom = Math.ceil(document.getElementById("app-footer").getBoundingClientRect().bottom + window.scrollY);
  const tall = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, footerBottom);
  const measures = `doc=${document.documentElement.scrollHeight},body=${document.body.scrollHeight},footer=${footerBottom},` +
    `window=${window.innerWidth}x${window.innerHeight}`;
  document.title = `READY ${tall} ${failure ? "ERROR " + failure.textContent.trim().slice(0, 120) : "OK"} ${measures}`;
} catch (error) {
  document.title = `FAILED ${error && error.message ? error.message : error}`;
}
