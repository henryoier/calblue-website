// Public Supabase browser configuration.
//
// Both values are intentionally public; database grants and RLS must still be configured.
// Keep the SUPABASE_ANON_KEY export name for the queued app client; its value is a
// publishable browser key, not a legacy JWT. Never put a service-role key, secret key,
// or database password here. The app-shell loader uses only these public values.
export const SUPABASE_URL = "https://rmksoklavpoartewjvus.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_E6Nev6Kb2-8WF5YC0ZNJkA_2reaQUvU";

// Pin the only external browser dependency so upgrades are explicit and
// reviewable instead of changing underneath the no-build application.
export const SUPABASE_CLIENT_VERSION = "2.45.4";

// Session sign-up, check-in and finishing (migration 0006): the Sessions page and the screens
// behind it, for everyone. On since the try-out of December 2026; the production project has
// had 0006 since December 3. While it was off, one browser could switch the screens on for
// itself with ?preview=sessions (js/preview.js); that address now opens the app as any other.
export const SESSIONS_ENABLED = true;

// Sign-in with the code from the email, for browsers that never receive the link (inside a chat
// app, for example). On since the try-out of December 2026. The project's two email templates
// must carry the code, or the form asks for a code no email holds: app/sign-in.md, "Sign-in with
// a code".
export const SIGN_IN_CODE_ENABLED = true;

// Linking an identity to the NCCSF league's record of the player, so that their name and photo are
// filled in (migration 0007). On since the try-out of December 2026: the production project has
// 0007, and the site publishes the league's player lists (app/league.md).
export const LEAGUE_LINK_ENABLED = true;
// The league's player lists the public site publishes (scripts/sync_league.py writes them).
// The address is relative to the app's page.
export const LEAGUE_SOURCE = "../data/nccsf-league.json";
// Presets on Manage sessions: what an admin types again every week, kept under a name. They need
// migration 0008 (supabase/0008-session-presets.md). On since the try-out of December 2026: the
// production project has 0008.
export const SESSION_PRESETS_ENABLED = true;
// Finishing a session one by one: the Finish section of a session's roster, which makes its
// attendance final and writes a charge for each player who played, and the "Sessions to finish"
// page. Off in the first version (the owner's request of 2026-12-08): the club counts a
// quarter's attendance and works out what everyone owes on the Attendance page, at a price for
// one session. Nothing is removed: the screens and the database's functions are kept, and
// setting this to true brings them back.
export const SESSION_FINISH_ENABLED = false;
// What the club asks of every registered player (the admins' decision of 2026-12-09): a name, a
// picture, a date of birth, a phone number and a shirt number. With this on, My identity asks for
// those five first, and does not save a person's own identity without them. The league's photo
// of a player counts as their picture. Off, the form is as it was: only the name is required.
export const PROFILE_REQUIRED_ENABLED = true;
// Whoever collects the money keeps the list (the admins' rules of 2026-12-09). A game, a training
// and the club's own teams at a pickup are for registered players: an account signs up, and a
// name without an account is for another club's team only. With this on, the pages offer a typed
// name only where a session has a team of another club, and only for such a team. Off, a typed
// name joins any list, as before. The database follows with a migration of its own.
export const ACCOUNT_LISTS_ENABLED = true;
// A full team has its own waitlist (migration 0024, the owner's ask of 2026-12-12). With this on,
// a session's page offers to wait for a team that has no place, whether or not the session has
// room elsewhere: each other club's team has a line of its own, and the club's own teams share
// one. Off, a waitlist is offered only when the whole session is full, as before. The database
// must have the migration: without it, it answers that the team is full.
export const TEAM_WAITING_ENABLED = true;
// Photographers (migrations 0018 to 0021): the Photos page, where a member asks to be a
// photographer, and where a photographer creates albums, uploads photos from the browser, chooses
// a cover and publishes; and the admins' Photographers page, where a request is answered and the
// role is given or taken away (app/photos.md). On since December 11, 2026: the production project
// has the four migrations and the media bucket's address and key, and the bucket takes uploads
// from the site. Uploading can be switched off at once without this switch: delete the row of
// gallery_storage (supabase/0020-gallery-uploads.md, section 4).
export const PHOTOGRAPHERS_ENABLED = true;
// Where the gallery's photos are served from: the club's media bucket, as the public site reads
// it (media-config.js). The Photos page draws an album's cover from here.
export const MEDIA_BASE_URL = "https://pub-b8191960f89b4ae5905ae36de27a508e.r2.dev";
// Sign-in with a password, and creating an account with one. On since the try-out of December
// 2026. The project must confirm new addresses ("Confirm email" on) and send its emails through
// a mail service that delivers: app/sign-in.md, "Sign-in with a password".
export const PASSWORD_SIGN_IN_ENABLED = true;
// The league schedules the public site publishes (its sync jobs write them). The drafts screen
// reads them to suggest the coming games. The addresses are relative to the app's page.
export const FIXTURE_SOURCES = Object.freeze([
  Object.freeze({ label: "NCCSF", url: "../data/nccsf.json" }),
  Object.freeze({ label: "SWPL", url: "../data/swpl.json" }),
]);
