// App-shell composition. Dependencies can be injected for browser-only tests;
// production always uses the configured SDK and the single session store.
import { getClient, isConfigured } from "./supabase.js";
import { createAuthFlow, safeReturnTo } from "./auth.js";
import { createIdentityService } from "./identity.js";
import { createVerificationService } from "./verification.js";
import { createPickupService } from "./pickup.js";
import { createSessionService, createSessionPeopleService } from "./sessions.js?v=20261218a";
import { createFeeService } from "./fees.js";
import { sessionDeviceFromPage } from "./device.js";
import { createAdminService } from "./admins.js";
import { createPhotographerService } from "./photographers.js";
import { createGalleryService, galleryLoadGames } from "./gallery.js";
import { draftLoadFixtures } from "./drafts.js";
import { createLeagueService } from "./league.js";
import { ACCOUNT_LISTS_ENABLED, TEAM_WAITING_ENABLED, FIXTURE_SOURCES, LEAGUE_LINK_ENABLED, LEAGUE_SOURCE, MEDIA_BASE_URL, PASSWORD_SIGN_IN_ENABLED, PHOTOGRAPHERS_ENABLED,
  PROFILE_REQUIRED_ENABLED, SESSIONS_ENABLED,
  SESSION_FINISH_ENABLED, SESSION_PRESETS_ENABLED, SIGN_IN_CODE_ENABLED } from "../config.js";
import { createPresetService } from "./presets.js";
import { shareToolsFromPage } from "./share.js";
import * as defaultSession from "./session.js";
import { createRouter, navigate, buildHash } from "./router.js";
import { renderLayout, renderLoading, renderError, renderAccessDenied, renderConnectionStatus } from "./layout.js";
import { homeView } from "../views/home.js";
import { notFoundView } from "../views/not-found.js";
import { signInView } from "../views/sign-in.js";
import { identityView } from "../views/identity.js";
import { verificationView } from "../views/verification.js";
import { pickupView } from "../views/pickup.js";
import { sessionsView, sessionDetailView } from "../views/sessions.js?v=20261218a";
import { sessionPoster } from "../views/session-poster.js";
import { sessionsRunView, sessionCheckInView } from "../views/session-run.js?v=20261218a";
import { feesView, attendanceView } from "../views/session-admin.js";
import { adminsView } from "../views/admins.js";
import { photosView } from "../views/photos.js";
import { albumView } from "../views/album.js";
import { photographersView } from "../views/photographers.js";
import { sessionDraftsView } from "../views/session-drafts.js";
import { placeholderView } from "../views/placeholder.js";

export function createApp({ root = document, session = defaultSession, loadClient = getClient,
  configured = isConfigured, authFlow = createAuthFlow(), createIdentity = createIdentityService,
  createVerification = createVerificationService, createPickup = createPickupService,
  createSessions = createSessionService, createSessionPeople = createSessionPeopleService,
  createFees = createFeeService, sessionsEnabled: sessionsForEveryone = SESSIONS_ENABLED, preview = null,
  sessionDevice = sessionDeviceFromPage(), createAdmins = createAdminService,
  loadFixtures = ({ signal } = {}) => draftLoadFixtures((url, init) => fetch(url, init), FIXTURE_SOURCES, { signal }),
  signInCode = SIGN_IN_CODE_ENABLED, passwordSignIn = PASSWORD_SIGN_IN_ENABLED, leagueLink = LEAGUE_LINK_ENABLED,
  createLeague = (options) => createLeagueService({ fetcher: (url, init) => fetch(url, init), url: LEAGUE_SOURCE, ...options }),
  sessionPresets = SESSION_PRESETS_ENABLED, createPresets = createPresetService, sessionFinish = SESSION_FINISH_ENABLED,
  profileRequired = PROFILE_REQUIRED_ENABLED, accountLists = ACCOUNT_LISTS_ENABLED, teamWaiting = TEAM_WAITING_ENABLED,
  photographers = PHOTOGRAPHERS_ENABLED, createPhotographers = createPhotographerService,
  createGallery = createGalleryService, mediaBase = MEDIA_BASE_URL,
  // The club's recent games, for the form of a new album: from the schedules the public site publishes.
  loadGames = ({ signal } = {}) => galleryLoadGames((url, init) => fetch(url, init), FIXTURE_SOURCES, { signal }),
  // What makes a photo ready and puts it into the bucket: only tests hand in their own.
  albumTools = {},
  shareTools = () => shareToolsFromPage(globalThis, { poster: sessionPoster }) } = {}) {
  // The session screens are shown when they are switched on for everyone, or when this browser
  // asked to preview them (js/preview.js). Either way the database decides what an account may do.
  const previewing = sessionsForEveryone !== true && preview?.on === true;
  const sessionsEnabled = sessionsForEveryone === true || previewing;
  // Linking to a league player is part of the session screens: on for everyone when it is switched
  // on, and in a preview.
  const leagueEnabled = sessionsEnabled && (leagueLink === true || previewing);
  // Presets need migration 0008. They are shown when they are switched on, or in the preview.
  const presetsEnabled = sessionsEnabled && (sessionPresets === true || previewing);
  // Finishing each session, with its charges, is a part of the session screens that the first
  // version leaves switched off (app/config.js).
  const finishEnabled = sessionsEnabled && sessionFinish === true;
  // The photographers' pages (migration 0018) belong to the short menu of the session screens,
  // and are shown where they are switched on (app/config.js).
  const photographersEnabled = sessionsEnabled && photographers === true;
  // Creating the flow captures and removes callback credentials BEFORE getClient.
  // auth-js 2.65.0 can auto-exchange PKCE even with detectSessionInUrl: false.
  const headerEl = root.querySelector("#app-header");
  const navEl = root.querySelector("#app-nav");
  const mainEl = root.querySelector("#app");
  const footerEl = root.querySelector("#app-footer");
  const statusEl = root.querySelector("#app-status");
  const skipLink = root.querySelector("#app-skip");
  if (![headerEl, navEl, mainEl, footerEl, statusEl].every(Boolean)) {
    throw new Error("Missing app-shell landmarks.");
  }

  let client = null;
  let currentPath = "/";
  let destroyed = false;
  let initialized = false;
  let busy = false;
  let startupError = null;
  let starting = null;
  let signingOut = false;
  let signOutRequest = null;
  let didSignOut = false;
  let callbackHandled = false;
  let callbackError = "";
  let refreshing = false;
  let refreshMessage = "";
  let refreshFailed = false;
  let accessGeneration = 0;
  let accessAccount = session.getSession()?.user?.id || null;
  let navigationGeneration = 0;
  let activeIdentity = null;
  let activeVerification = null;
  let activePickup = null;
  const recordNavigation = () => { navigationGeneration += 1; };
  window.addEventListener("hashchange", recordNavigation);

  const signInHref = () => buildHash("/sign-in", {}, { returnTo: safeReturnTo(window.location.hash) });

  const placeholder = (details) => () => placeholderView(mainEl, details);

  function identityIsCurrent() {
    return Boolean(activeIdentity && currentPath === "/identity"
      && activeIdentity.context.isCurrent() && activeIdentity.client === client
      && session.isAuthenticated()
      && activeIdentity.accountId === session.getSession()?.user?.id);
  }

  function renderIdentity(_params, query, context) {
    const accountId = session.getSession()?.user?.id;
    const identityClient = client;
    activeIdentity = { accountId, client: identityClient, context };
    const service = createIdentity({ client: identityClient, accountId,
      isCurrent: () => context.isCurrent() && client === identityClient
        && session.isAuthenticated() && session.getSession()?.user?.id === accountId,
    });
    const league = leagueEnabled && identityClient && accountId
      ? createLeague({ client: identityClient, isCurrent: () => context.isCurrent() && client === identityClient
        && session.isAuthenticated() && session.getSession()?.user?.id === accountId }) : null;
    // A password for this account, where passwords are on. The password goes straight to the Auth service.
    const setPassword = passwordSignIn === true && identityClient && typeof authFlow.setPassword === "function"
      ? (password) => authFlow.setPassword(identityClient, password) : null;
    // With the session screens on, the page is the short one of the first version.
    return identityView(mainEl, { service, context, sessions: sessionsEnabled === true, simple: sessionsEnabled === true, league, setPassword,
      // What every registered player is asked for: asked on the short page, where the switch is on.
      required: sessionsEnabled === true && profileRequired === true,
      // "#/identity?finish=1&returnTo=…": sent here by a sign-up that asked for a finished profile.
      finish: query?.finish === "1", returnTo: query?.returnTo ? safeReturnTo(query.returnTo) : "",
      // Where the photographers' pages are on, the page says where to ask to become one.
      photos: photographersEnabled,
      email: session.getSession()?.user?.email || "" });
  }

  function verificationIsCurrent() {
    return Boolean(activeVerification && currentPath === "/admin/verify"
      && activeVerification.context.isCurrent());
  }

  function renderVerification(_params, _query, context) {
    const accountId = session.getSession()?.user?.id;
    const verificationClient = client;
    // Both view and service recheck admin access, including during a same-account
    // token refresh. An account switch or revoked role invalidates private work.
    const adminContext = { ...context, isCurrent: () => context.isCurrent()
      && client === verificationClient && session.isAuthenticated()
      && session.getSession()?.user?.id === accountId && session.getRoles().includes("admin") };
    activeVerification = { context: adminContext };
    const service = createVerification({ client: verificationClient, isCurrent: adminContext.isCurrent });
    return verificationView(mainEl, { service, context: adminContext });
  }

  function pickupIsCurrent() {
    return Boolean(activePickup && ["/manage", "/manage/pickup"].includes(currentPath) && activePickup.context.isCurrent());
  }

  function renderPickup(_params, _query, context) {
    const accountId = session.getSession()?.user?.id;
    const pickupClient = client;
    const roleKey = JSON.stringify(session.getRoles());
    const pickupContext = { ...context, isCurrent: () => context.isCurrent()
      && client === pickupClient && session.isAuthenticated()
      && session.getSession()?.user?.id === accountId && JSON.stringify(session.getRoles()) === roleKey };
    // With sessions switched on (migration 0006), the same screen manages every type of session.
    const service = createPickup({ client: pickupClient, isCurrent: pickupContext.isCurrent, sessions: sessionsEnabled === true });
    // Presets are the admins'. The database decides; the app only offers them to an admin.
    let presets = null;
    if (presetsEnabled && pickupClient && session.getRoles().includes("admin")) {
      try { presets = createPresets({ client: pickupClient, isCurrent: pickupContext.isCurrent }); } catch { presets = null; }
    }
    const cleanup = pickupView(mainEl, { service, context: pickupContext, sessions: sessionsEnabled === true, presets,
      admin: session.getRoles().includes("admin"), photographers: photographersEnabled });
    activePickup = { context: pickupContext, refreshAccess: cleanup.refreshAccess };
    return cleanup;
  }

  // Drafts from the schedule: the management service, bound like the management screen, and the
  // public site's schedule files. The database decides who may create a session.
  function renderDrafts(_params, _query, context) {
    const accountId = session.getSession()?.user?.id;
    const draftsClient = client;
    const roleKey = JSON.stringify(session.getRoles());
    const draftsContext = { ...context, isCurrent: () => context.isCurrent()
      && client === draftsClient && session.isAuthenticated()
      && session.getSession()?.user?.id === accountId && JSON.stringify(session.getRoles()) === roleKey };
    let service = null;
    if (draftsClient) {
      try { service = createPickup({ client: draftsClient, isCurrent: draftsContext.isCurrent, sessions: true }); } catch { service = null; }
    }
    return sessionDraftsView(mainEl, { service, context: draftsContext, loadFixtures });
  }

  // Sessions are public to read. The service is bound to the account that opened the screen,
  // so an answer that arrives after a sign-in, sign-out or account switch is dropped.
  function sessionScreen(view, extra, context) {
    const accountId = session.getSession()?.user?.id || null;
    const sessionsClient = client;
    const sessionsContext = { ...context, isCurrent: () => context.isCurrent() && client === sessionsClient
      && (session.getSession()?.user?.id || null) === accountId };
    const service = sessionsClient
      ? createSessions({ client: sessionsClient, isCurrent: sessionsContext.isCurrent, device: sessionDevice }) : null;
    const options = typeof extra === "function" ? extra(sessionsClient, sessionsContext) : extra;
    // For a signed-in member's first sign-up: the name they type becomes their player profile.
    // The identity service is made only when that happens.
    const createProfile = !sessionsClient || !accountId ? null : async (name, { signal } = {}) => {
      const profiles = createIdentity({ client: sessionsClient, accountId, isCurrent: sessionsContext.isCurrent });
      return (await profiles.create("self", { display_name: name }, { signal })).id;
    };
    // Where every registered player is asked for five things (app/config.js), signing up asks for a
    // finished profile: the session pages are told what the account's profile lacks, and send the
    // person to My identity, which sends them back. The profile is then made there, not here.
    const gated = profileRequired === true && Boolean(sessionsClient && accountId);
    // For that first sign-up too, where the profile is made here: picking oneself from the league's players.
    const league = !gated && leagueEnabled && sessionsClient && accountId
      ? createLeague({ client: sessionsClient, isCurrent: sessionsContext.isCurrent }) : null;
    const profile = gated ? {
      href: buildHash("/identity", {}, { finish: "1", returnTo: safeReturnTo(window.location.hash) }),
      state: (options) => createIdentity({ client: sessionsClient, accountId, isCurrent: sessionsContext.isCurrent }).profileState(options),
    } : null;
    // The club's own lists are for registered players (app/config.js): the pages are told, and a
    // visitor is given the way to a new account as well as to sign in. Both lead back here.
    return view(mainEl, { service, context: sessionsContext, signInHref: signInHref(),
      // The way to a new account is the sign-in page's Register tab, which is there with passwords.
      registerHref: passwordSignIn === true && typeof authFlow.createAccount === "function"
        ? buildHash("/sign-in", {}, { returnTo: safeReturnTo(window.location.hash), tab: "register" }) : "",
      accountLists: accountLists === true, teamWaiting: teamWaiting === true,
      createProfile: gated ? null : createProfile, league, profile, ...options });
  }
  // The list tells the people who run sessions how many wait to be finished only where there is a page to finish them on.
  const renderSessions = (_params, _query, context) => sessionScreen(sessionsView, { finishing: finishEnabled }, context);
  // A session's page has a Share button: the text for a chat and the address that opens the session.
  const renderSession = (params, _query, context) => sessionScreen(sessionDetailView,
    { session: params.session, share: typeof shareTools === "function" ? shareTools() : null }, context);
  const renderSessionsRun = (_params, _query, context) => sessionScreen(sessionsRunView, {}, context);
  // Finding a member and adding a guest are admin-only in the database; the helper is built for
  // admins only, and the check-in screen offers walk-ins only when the database also says admin.
  const renderCheckIn = (params, _query, context) => sessionScreen(sessionCheckInView, (sessionsClient, sessionsContext) => {
    let people = null;
    if (sessionsClient && session.getRoles().includes("admin")) {
      // Without the helper the screen still checks in and finishes; it only offers no walk-ins.
      try { people = createSessionPeople({ client: sessionsClient, isCurrent: sessionsContext.isCurrent }); } catch { people = null; }
    }
    return { session: params.session, people, finish: finishEnabled };
  }, context);

  // Admin screens: bound to this account while it holds the admin role, like player verification.
  function sessionAdminScreen(view, build, context, extra = null) {
    const accountId = session.getSession()?.user?.id;
    const adminClient = client;
    const adminContext = { ...context, isCurrent: () => context.isCurrent() && client === adminClient
      && session.isAuthenticated() && session.getSession()?.user?.id === accountId
      && session.getRoles().includes("admin") };
    let service = null;
    if (adminClient) { try { service = build({ client: adminClient, isCurrent: adminContext.isCurrent }); } catch { service = null; } }
    return view(mainEl, { service, context: adminContext, self: accountId, ...(extra ? extra(adminClient, adminContext) : {}) });
  }
  const renderAdmins = (_params, _query, context) => sessionAdminScreen(adminsView, createAdmins, context);
  // The admins' Photographers page finds accounts with the search of the Admins page.
  const renderPhotographers = (_params, _query, context) => sessionAdminScreen(photographersView, createPhotographers, context,
    (adminClient, adminContext) => {
      let accounts = null;
      if (adminClient) { try { accounts = createAdmins({ client: adminClient, isCurrent: adminContext.isCurrent }); } catch { accounts = null; } }
      return { accounts };
    });
  // Photos is every signed-in account's page: it says where the account stands, and takes its
  // request. The database decides who is a photographer; the page asks it, and not the token.
  function renderPhotos(_params, _query, context) {
    const accountId = session.getSession()?.user?.id;
    const photoClient = client;
    const photoContext = { ...context, isCurrent: () => context.isCurrent() && client === photoClient
      && session.isAuthenticated() && session.getSession()?.user?.id === accountId };
    let service = null;
    let gallery = null;
    if (photoClient) { try { service = createPhotographers({ client: photoClient, isCurrent: photoContext.isCurrent }); } catch { service = null; } }
    if (photoClient) { try { gallery = createGallery({ client: photoClient, isCurrent: photoContext.isCurrent }); } catch { gallery = null; } }
    return photosView(mainEl, { service, gallery, mediaBase, context: photoContext, loadGames });
  }
  // One album's page, where photos are added. The database decides whose album it may be.
  function renderAlbum(params, _query, context) {
    const accountId = session.getSession()?.user?.id;
    const albumClient = client;
    const albumContext = { ...context, isCurrent: () => context.isCurrent() && client === albumClient
      && session.isAuthenticated() && session.getSession()?.user?.id === accountId };
    let gallery = null;
    if (albumClient) { try { gallery = createGallery({ client: albumClient, isCurrent: albumContext.isCurrent }); } catch { gallery = null; } }
    return albumView(mainEl, { service: gallery, album: params.album, mediaBase, context: albumContext, ...albumTools });
  }
  // Attendance works out what each player owes: the fee list gives it the prices to start from.
  const renderAttendance = (_params, _query, context) => sessionAdminScreen(attendanceView, createSessions, context,
    (adminClient, adminContext) => {
      let fees = null;
      if (adminClient) { try { fees = createFees({ client: adminClient, isCurrent: adminContext.isCurrent }); } catch { fees = null; } }
      return { fees, finishing: finishEnabled };
    });
  const renderFees = (_params, _query, context) => sessionAdminScreen(feesView, createFees, context);

  const routes = [
    // With the session screens on, the app opens on the list of sessions: there is no page before it.
    sessionsEnabled === true ? { pattern: "/", title: "Sessions", view: renderSessions }
      : { pattern: "/", title: "Home", view: () => homeView(mainEl, {
        profile: session.getProfile(), roles: session.getRoles(),
        authenticated: session.isAuthenticated(), session: session.getSession(),
      }) },
    { pattern: "/sign-in", title: "Sign in", view: (_params, query, context) => signInView(mainEl, {
      authenticated: session.isAuthenticated(), signedOut: didSignOut && query.signedOut === "1",
      returnTo: safeReturnTo(query.returnTo), callbackError, context,
      // "#/sign-in?tab=register" opens the page on Register.
      firstTab: query.tab === "register" ? "register" : "",
      available: Boolean(client) && !busy,
      requestLink: async (email) => {
        const result = await authFlow.requestLink(client, email, safeReturnTo(query.returnTo));
        callbackError = "";
        return result;
      },
      // The code from the same email signs in on this page; then the person goes where they were going.
      verifyCode: signInCode === true && typeof authFlow.verifyCode === "function" ? async (email, code) => {
        const result = await authFlow.verifyCode(client, email, code, safeReturnTo(query.returnTo));
        callbackError = "";
        if (!destroyed && result?.signedIn) window.location.hash = safeReturnTo(result.returnTo);
        return result;
      } : null,
      // A password signs in on this page too. A new account may first need its address confirmed.
      signInWithPassword: passwordSignIn === true && typeof authFlow.signInWithPassword === "function" ? async (email, password) => {
        const result = await authFlow.signInWithPassword(client, email, password, safeReturnTo(query.returnTo));
        callbackError = "";
        if (!destroyed && result?.signedIn) window.location.hash = safeReturnTo(result.returnTo);
        return result;
      } : null,
      createAccount: passwordSignIn === true && typeof authFlow.createAccount === "function" ? async (email, password) => {
        const result = await authFlow.createAccount(client, email, password, safeReturnTo(query.returnTo));
        callbackError = "";
        if (!destroyed && result?.signedIn) window.location.hash = safeReturnTo(result.returnTo);
        return result;
      } : null,
      // A sign-in email's link was opened in this browser: the page shows one button, and the
      // link is used only when it is pressed. A link the service refuses is of no further use:
      // the ordinary sign-in page comes back, with the reason on top.
      linkWaiting: typeof authFlow.linkWaiting === "function" && authFlow.linkWaiting() === true,
      confirmLink: typeof authFlow.completeLink === "function" ? async () => {
        try {
          const result = await authFlow.completeLink(client);
          callbackError = "";
          if (!destroyed && result?.signedIn) window.location.hash = safeReturnTo(result.returnTo);
          return result;
        } catch (error) {
          if (!destroyed && error?.code === "link_failed") {
            callbackError = { code: "link_failed" };
            void router.render();
          }
          throw error;
        }
      } : null,
      dismissLink: typeof authFlow.dismissLink === "function" ? () => {
        authFlow.dismissLink();
        if (!destroyed) void router.render();
      } : null,
    }) },
    { pattern: "/sign-out", title: "Sign out", auth: true, view: async (_params, _query, context) => {
      signingOut = true;
      try {
        // A session event may rerender this route while the request is pending.
        if (!signOutRequest) signOutRequest = session.signOut(client);
        await signOutRequest;
        if (!session.isAuthenticated()) authFlow.clearPending();
        if (context.isCurrent() && !session.isAuthenticated()) {
          didSignOut = true;
          navigate("/sign-in", {}, { signedOut: "1" });
        }
      } finally { signingOut = false; signOutRequest = null; }
    } },
    // With sessions switched on, the old Games address shows the session list too.
    ...(sessionsEnabled === true ? [
      { pattern: "/sessions", title: "Sessions", view: renderSessions },
      // Where sessions are not finished one by one there is no such page. Its address must not
      // fall through to "/sessions/:session", which would take "run" for a session's id.
      finishEnabled ? { pattern: "/sessions/run", title: "Sessions to finish", auth: true, view: renderSessionsRun }
        : { pattern: "/sessions/run", title: "Not found", view: () => notFoundView(mainEl) },
      { pattern: "/sessions/:session", title: "Session", view: renderSession },
      { pattern: "/sessions/:session/check-in", title: "Roster", auth: true, view: renderCheckIn },
      { pattern: "/admin/attendance", title: "Attendance", auth: true, roles: ["admin"], view: renderAttendance },
      { pattern: "/admin/fees", title: "Fees", auth: true, roles: ["admin"], view: renderFees },
      { pattern: "/admin/admins", title: "Admins", auth: true, roles: ["admin"], view: renderAdmins },
      ...(photographersEnabled ? [
        { pattern: "/photos", title: "Photos", auth: true, view: renderPhotos },
        { pattern: "/photos/:album", title: "Album", auth: true, view: renderAlbum },
        { pattern: "/admin/photographers", title: "Photographers", auth: true, roles: ["admin"], view: renderPhotographers },
      ] : []),
      { pattern: "/manage/drafts", title: "Drafts from the schedule", auth: true, view: renderDrafts },
      // The menu's Manage entry opens the sessions themselves: creating and publishing them is what
      // is done there most. For an admin the page links to Attendance, Fees and Admins.
      { pattern: "/manage", title: "Manage sessions", auth: true, view: renderPickup },
      { pattern: "/games", title: "Sessions", view: renderSessions },
    ] : [
      // Anyone can reach this page from the menu: it says what is happening, in the home page's words.
      { pattern: "/games", title: "Games", view: placeholder({
        eyebrow: "Schedule", title: "Games",
        description: "Signing up for training, pickup and games here is being tried out with a small group first. It is not open to everyone yet.",
      }) },
    ]),
    { pattern: "/identity", title: "My identity", auth: true, view: renderIdentity },
    // Scoped organizers are not global JWT admins; the pickup RPCs authorize
    // their exact team grants. The signed-in entry is not an access grant.
    { pattern: "/manage/pickup", title: sessionsEnabled === true ? "Manage sessions" : "Manage pickup games", auth: true, view: renderPickup },
    { pattern: "/admin/verify", title: "Verify players", auth: true, roles: ["admin"], view: renderVerification },
    // These operational routes follow released RLS, not aspirational role names.
    // Treasurer/developer roles alone do not grant club-wide finances or audit.
    { pattern: "/admin/payments", title: "Payments", auth: true, roles: ["admin"], view: placeholder({
      eyebrow: "Finance", title: "Payments", description: "Payment recording and reconciliation will live here.", issue: 44,
    }) },
    { pattern: "/admin/audit", title: "Audit log", auth: true, roles: ["admin"], view: placeholder({
      eyebrow: "Administration", title: "Audit log", description: "Review of sensitive member-platform changes will live here.", issue: 51,
    }) },
    { pattern: "/admin/clubs", title: "Clubs and teams", auth: true, roles: ["admin"], view: placeholder({
      eyebrow: "Administration", title: "Clubs & teams", description: "Club, team, and venue management will live here.", issue: 52,
    }) },
    { pattern: "*", title: "Not found", view: () => notFoundView(mainEl) },
  ];

  function updateChrome() {
    if (destroyed) return;
    renderLayout({ headerEl, navEl, footerEl, currentPath,
      authenticated: session.isAuthenticated(), roles: session.getRoles(),
      profile: session.getProfile(), session: session.getSession(), supabaseConfigured: configured(),
      signInHref: signInHref(), refreshing, refreshMessage, refreshFailed,
      onRefreshAccess: () => { void refreshAccess(); }, sessionsEnabled, photographersEnabled, previewing,
      onEndPreview: () => { if (typeof preview?.end === "function") preview.end(); },
    });
    renderConnectionStatus(statusEl, {
      error: startupError || session.getSessionError(), busy,
      onRetry: () => { void start(); },
    });
  }

  const router = createRouter({
    routes, mountPoint: mainEl,
    getAccess: () => ({ authenticated: session.isAuthenticated(), roles: session.getRoles() }),
    onRouteChange: ({ path }) => {
      currentPath = path;
      if (path !== "/identity") activeIdentity = null;
      if (path !== "/admin/verify") activeVerification = null;
      if (path !== "/manage/pickup" && path !== "/manage") activePickup = null;
      updateChrome();
    },
    onLoading: () => renderLoading(mainEl),
    onError: () => renderError(mainEl, "This screen could not load. Try another route or reload the page."),
    onUnauthorized: (_target, access) => renderAccessDenied(mainEl, { ...access, signInHref: signInHref() }),
  });

  const unsubscribe = session.onSessionChange(() => {
    if (destroyed) return;
    if (session.isAuthenticated()) didSignOut = false;
    const nextAccount = session.getSession()?.user?.id || null;
    if (!session.isAuthenticated() || nextAccount !== accessAccount) {
      accessGeneration += 1;
      refreshing = false;
      refreshMessage = "";
      refreshFailed = false;
    }
    accessAccount = nextAccount;
    updateChrome();
    if (!initialized) return; // Resolve the saved session before showing a guard.
    // A same-account token/profile refresh must not destroy an unfinished
    // identity form. This route needs authentication, not a particular role;
    // its personal queries stay explicitly scoped and RLS is authoritative.
    // Account changes/sign-out still invalidate the private view immediately.
    // Verification drafts survive refresh only while the admin claim remains.
    if (!identityIsCurrent() && !verificationIsCurrent() && !pickupIsCurrent()
        && !(signingOut && currentPath === "/sign-out" && !session.isAuthenticated())) {
      void router.render();
    }
  });
  const skipToContent = (event) => {
    event.preventDefault(); // #app is a DOM anchor, not an application route.
    mainEl.focus();
  };
  if (skipLink) skipLink.addEventListener("click", skipToContent);

  async function refreshAccess() {
    if (refreshing || busy || signingOut || !client || !session.isAuthenticated()) return;
    const accountId = session.getSession()?.user?.id;
    const generation = ++accessGeneration;
    refreshing = true;
    refreshMessage = "Refreshing your access…";
    refreshFailed = false;
    updateChrome();
    const isCurrent = () => !destroyed && generation === accessGeneration
      && session.isAuthenticated() && session.getSession()?.user?.id === accountId;
    try {
      await session.refreshAccess(client);
      if (!isCurrent()) return;
      if (session.getSessionError()) throw new Error("Session refresh did not complete.");
      refreshMessage = "Access refreshed. Your navigation now reflects your current roles.";
    } catch (_) {
      if (!isCurrent()) return;
      refreshFailed = true;
      refreshMessage = "Your access could not be refreshed. Check your connection and try again, or sign out and sign in again.";
    } finally {
      if (isCurrent()) {
        refreshing = false;
        updateChrome();
        if (pickupIsCurrent()) await activePickup.refreshAccess?.();
        else if (!identityIsCurrent() && !verificationIsCurrent()) await router.render();
      }
    }
  }

  function start() {
    if (destroyed) return Promise.resolve();
    if (starting) return starting;
    busy = true;
    startupError = null;
    updateChrome();
    if (!initialized) renderLoading(mainEl, "Starting members app…");
    starting = (async () => {
      const requestedHash = window.location.hash;
      const requestedNavigation = navigationGeneration;
      try {
        authFlow.assertSafeToLoad();
        const loaded = await loadClient();
        if (destroyed) return;
        client = loaded;
        if (!callbackHandled) {
          const result = await authFlow.completeCallback(client);
          if (destroyed) return;
          if (result.handled) {
            callbackHandled = true;
            callbackError = result.error ? { code: result.code } : "";
            // A deliberate navigation while loading must not be overwritten.
            if (window.location.hash === requestedHash && navigationGeneration === requestedNavigation) {
              const returnTo = safeReturnTo(result.returnTo);
              const hash = result.error ? buildHash("/sign-in", {}, { returnTo }) : returnTo;
              window.history.replaceState(null, "", hash);
            }
          }
        }
        await session.initSession(client);
      } catch (error) {
        if (destroyed) return;
        startupError = error;
        client = null;
        await session.initSession(null);
      } finally {
        if (!destroyed) {
          initialized = true;
          busy = false;
          updateChrome();
          await router.render();
        }
        starting = null;
      }
    })();
    return starting;
  }

  function destroy() {
    destroyed = true;
    activeIdentity = null;
    activeVerification = null;
    activePickup = null;
    unsubscribe();
    router.destroy();
    window.removeEventListener("hashchange", recordNavigation);
    session.disposeSession();
    if (skipLink) skipLink.removeEventListener("click", skipToContent);
  }

  return { start, destroy };
}
