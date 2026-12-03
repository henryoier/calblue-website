# CalBlue public website

A standalone, dependency-free public site for CalBlue Soccer Club. It is deliberately separate from company codebases and can be hosted from any static hosting provider.

## Preview locally

```bash
cd /Users/shengqin/calblue-website
python3 -m http.server 8080
```

Open `http://localhost:8080`.

For simultaneous desktop and mobile review, open `http://localhost:8080/design-preview.html`. The preview can switch pages and compare the preserved **Classic** site with all three redesigns: **Codex Stadium**, **Muse Pro Stadium**, and **Claude — Floodlight**.

The on-site design picker remembers a visitor's choice. You can also link directly to a design with `?design=classic`, `?design=codex-pro`, `?design=musecode-pro`, or `?design=floodlight`.

Or run the included helper:

```bash
./serve.sh
```

Validate the site before publishing:

```bash
python3 scripts/check_site.py
```

## Chinese version

Every page can be read in Chinese. `i18n/lang.js` decides the language when a page loads: `?lang=zh` or `?lang=en` in the address (remembered for later visits), otherwise the remembered choice, otherwise Chinese when the browser's first language is Chinese. The menu carries a link to the same page in the other language; on a narrow screen it stands beside the menu button.

The pages stay written in English, once. For a reader of Chinese the script swaps each piece of text, and each `aria-label`, `alt`, `title` and `placeholder`, for its entry in `i18n/zh.js`, also in what the page's scripts render later. Text with no entry stays in English. Anything inside `translate="no"` is left alone.

After changing text on a page:

```bash
python3 scripts/check_i18n.py          # lists English text with no Chinese
python3 scripts/check_i18n.py --list   # the same, as lines to paste into i18n/zh.js
```

Add each line to `"text"` in `i18n/zh.js` with its Chinese, or to `"keep"` when it is a name that stays in English. A sentence with a link in it, or a heading with a line break, goes into `"blocks"`; text with a date or a number in it goes into `"patterns"`. A list such as `Win · Home · Abronzino Cup` needs no entry: it is translated item by item, and a name in it stays. A name on a page (a player, a club, a match's title in a heading) is marked `translate="no"` in the HTML, as the player cards and the album headings are; a name with a fixed shape, such as `CalBlue vs Hunters`, is covered by `"names"`. The file's header explains each. What the site's scripts draw (fixtures, dates, news cards) is held to `i18n/tests/samples.json`: a string a script can produce, and the Chinese it must become. `tests/test_check_i18n.py` fails while a page has English text that is neither translated nor kept, and the "Check app foundation" workflow runs the script in a real browser (`i18n/tests/`, also at `http://localhost:8080/i18n/tests/`).

Two limits: link previews in chat apps read a page's title and description from the HTML itself, so they stay in English; and hand-written news posts are shown as written.

### The members app in Chinese

The members app (`app/`) uses the same switch with its own dictionary, `i18n/zh-app.js`. The link to the other language is the last item of the app's menu, and a choice made on the public site carries over. Nothing in the app's screens is written twice: `i18n/lang.js` swaps what they draw.

The app draws most of its text with a name, a number or a date in it, so most of that dictionary is patterns: `"^Cancel (.+)'s place$"` becomes `"取消 $1 的报名"`. Names of people, teams and fields, and what an organiser typed, stay as written.

What keeps it complete: while the app's browser tests run (`app/tests/`), `app/tests/zh.recorder.js` notes every piece of text the screens show, and the last test (`app/tests/zh.guard.js`) fails for text with no Chinese, listing each piece as a line to paste into `i18n/zh-app.js`. It holds the suites named in `ZH_SUITES` to this; a suite joins the list when its screens are translated. Text that is test data (an invented player or field) is listed in `FIXTURE_DATA` there. `i18n/tests/app-samples.json` holds sentences with their exact Chinese.

## Supabase daily activity

The separate **Supabase daily activity** workflow makes a small anonymous,
read-only database request to both the website and verification-test projects
daily at 16:23 UTC after merge to `main`. It changes no data or billing and is
best-effort activity, not guaranteed prevention of free-plan pausing. See the
[daily activity guide](supabase/daily-activity.md) for safety boundaries, manual
runs, failure notifications and how to disable it.

## Club news feed

The homepage "Latest" section and `news.html` render `data/news.json`, which `scripts/build_news.py` assembles from sources already in the repository, newest first:

- published wins and draws in `data/swpl.json` and `data/nccsf.json` (with the matching gallery album when one exists); losses are not announced and stay on the competition pages,
- match albums in `gallery.html`,
- the next fixture that has match-day posters in `data/matchday-posters.json` (one preview card, including any storylines),
- hand-written posts in `data/news-posts.json` (title, summary, body paragraphs, image; they open on `news.html?post=<slug>`),
- Instagram posts in `data/instagram.json`,
- newly registered players from `data/roster-history.json`: `scripts/sync_rosters.py` records when each player first appears on each league roster; the squad present when the history was created is the seeded season squad and is never announced, later arrivals become one "Squad" card per league per day. The history is committed; a scheduled deployment that notices a new player dates them to that deploy until a maintainer runs the roster sync locally and commits.

The deploy workflow rebuilds the feed after the schedule syncs, so results appear within the six-hour cycle. After editing posts locally run `python3 scripts/build_news.py`; `tests/test_build_news.py` fails when the committed feed is stale.

Instagram does not serve posts to anonymous readers, so `scripts/sync_instagram.py` needs credentials. The deploy workflow runs it on every deployment when the `IG_ACCESS_TOKEN` repository secret is set (an Instagram API token for the club's professional account, valid for 60 days), and falls back to the committed `data/instagram.json` when the secret is missing or the API call fails. A maintainer can also run it locally and commit the output. It accepts an Instagram API access token for the club account (`--token`), a saved API response (`--source-file`), or a list of public post URLs (`--post-urls`, one per line, using Instagram's public embed page for each post). It stores only caption, permalink, timestamp and one image per post under `assets/news/instagram/`.

That token lasts 60 days. `.github/workflows/instagram-token-refresh.yml` runs `scripts/refresh_instagram_token.py` every Sunday and Wednesday (and on demand) to extend it by another 60 days while it is still valid, so it does not need replacing on a calendar. The run fails when Instagram refuses the token, for example after a password change, after the app's access is removed, or once the token has expired; a failed run means a maintainer has to generate a new token in the Meta App Dashboard and paste it into the `IG_ACCESS_TOKEN` secret. A token pasted less than 24 hours earlier cannot be refreshed yet, so one failed run right after replacing it is expected. Instagram can answer a refresh with a different token string. The workflow stores it when a `SECRETS_WRITE_TOKEN` secret exists (a token allowed to write this repository's Actions secrets). Otherwise it leaves the stored token in place and says so in a notice; that is not a failure, because the stored token keeps working (a refresh on November 25, 2026 returned a different string, and the stored one went on reading posts).

## Match-day posters

The homepage poster block follows the next fixture that has artwork in `data/matchday-posters.json`. Each fixture ships two no-photo designs under `assets/matchday/2026-fall/` (a distinctive per-game style and the classic navy/gold/cream layout, both 1296×1616 WebP with the SWPL and Pacific Premier League marks). `swpl-schedule.js` picks one of the two at random on every visit; append `?poster=1` or `?poster=2` to the homepage URL to force a design for review. Fixtures without artwork (for example NCCSF games) are skipped, and the block hides itself when nothing upcoming has a poster.

Manifest keys are `YYYY-MM-DD-<opponent-slug>`, so a fixture whose date or opponent changes in the official feed needs its posters regenerated and re-keyed. `tests/test_matchday_posters.py` fails when the manifest and `data/swpl.json` drift apart or a listed file is missing; `tests/test_matchday_poster.js` covers the rotation logic (run with `node` or `osascript -l JavaScript`). Posters are rendered outside this repository with the club's Pillow poster pipeline; the source scripts live with the poster review set.

## Official schedule sync

The homepage match center merges CalBlue's official SWPL profile with its 2026 NCCSF Fall League schedule:

```bash
curl --fail --silent --show-error --location \
  --header 'User-Agent: CalBlueScheduleSync/1.0 (+https://calbluefc.com/)' \
  'https://pacific.swplsoccer.com/teams/calblue-fc' \
  | python3 scripts/sync_swpl.py --source-file -

nccsf_sync_dir=$(mktemp -d)
curl --fail --silent --show-error --location \
  --output "$nccsf_sync_dir/games.json" \
  'https://nccsf.org/en/league/game?a=ag&lid=36'
curl --fail --silent --show-error --location \
  --output "$nccsf_sync_dir/teams.html" \
  'https://nccsf.org/en/league/team?a=teams&lid=36'
python3 scripts/sync_nccsf.py \
  --source-file "$nccsf_sync_dir/games.json" \
  --teams-file "$nccsf_sync_dir/teams.html"
rm -rf "$nccsf_sync_dir"
```

The deploy workflow runs both syncs every six hours, hourly through match weekends (Saturday and Sunday, until Sunday evening Pacific), and before every Pages deployment. It writes small `data/swpl.json` and `data/nccsf.json` snapshots. The homepage merges both feeds chronologically and emphasizes the next five matches; dedicated SWPL and NCCSF pages show each complete season schedule and published results.

SWPL published the full league and Abronzino Cup schedule on September 14, 2026. The sync reads CalBlue’s official team profile, which was verified against [the league-wide schedule](https://pacific.swplsoccer.com/schedule). All former preview fixtures have been retired from `data/swpl-overrides.json`; its empty `fixtures` list keeps manual-override support available without allowing obsolete previews to reappear if SWPL removes a fixture. Original image transcriptions remain in Git history. Times use Pacific Time with the correct daylight-saving offsets, and a published TBA kickoff stays undecided. Any future manual override should be deliberately reviewed; official rows replace matching overrides within the same competition, keeping league and Cup games against the same opponent separate.

The checked-in SWPL snapshot has been refreshed from the official feed for local previews. Scheduled deployments regenerate the live JSON snapshots in the deployment artifact but do not commit them back to Git, so the live site may have newer data than a checkout.

The NCCSF importer also reads the league's public **Goals & Highlights** list (`game?a=ajaxGoalList&lid=36`) and attaches published scorers to each completed result as a `goals` list (player, side, highlight flag). Scorers accumulate in `data/nccsf-goals.json` by game id, so earlier games keep their scorers if the league endpoint only lists the current week; a result whose published goals do not yet add up to its score is marked `goalsNote: "partial"`. The competition page shows scorers under each final score. NCCSF does not publish assists, and the SWPL site publishes neither scorers nor assists, so those remain club-supplied.

The NCCSF importer also reads the official team directory so every club uses its published crest, including the site’s mixed `.png`, `.jpeg`, and `.jpg` filenames. The importers only accept rows involving CalBlue and deliberately ignore contact, player, and unrelated-team data. If either official source is unavailable or changes structure, deployment stops and the previous Pages deployment remains live.

## Content to confirm before launch

Official schedule imports also retain completed games in each feed's `results` array, with numeric `score.home` and `score.away` fields. Only published scorelines on or before the check date become results; an elapsed date without a published score stays in `fixtures` with `status: "played"` and the competition page lists it as "Result pending" (never with an invented score) until the league posts it. Competition pages show published final scores inline on each completed fixture, alongside upcoming games in chronological order. The homepage remains focused on upcoming games. Results use the existing six-hour deployment sync, including score corrections. Completed SWPL rows suppress matching provisional fixtures.

- Confirm that `calblue1996@gmail.com` is the approved public contact address.
- Add confirmed league, team, training, and fixture information.
- Add official social profile URLs.
- Confirm the club's preferred legal name and approve the 1996 founding language.
- Confirm the `calbluefc.com` DNS configuration and enable HTTPS.

## Recommended publishing path

### Option A: GitHub Pages (recommended for simplicity)

1. Create a new personal/public GitHub repository such as `calblue-website`.
2. Push only this folder's contents. Do not mirror or fork an internal repository.
3. In **Settings → Pages**, select **Deploy from a branch**, `main`, and `/ (root)`.
4. Add the custom domain in Pages settings and configure the DNS records GitHub provides.
5. Enable **Enforce HTTPS** after DNS validation completes.

### Option B: Netlify

1. Import the standalone public repository into Netlify.
2. Leave the build command empty and set the publish directory to `.`.
3. The included `netlify.toml` supplies security headers and the custom 404 route.
4. Attach the custom domain and enable HTTPS.

## Independence and safety checklist

- Use a personal or club-owned repository and hosting account.
- Never copy internal source code, credentials, analytics IDs, or private member data.
- Keep roster/contact details opt-in and public-safe.
- Use a dedicated club mailbox instead of a company address.
- Grant at least two club admins access to the domain, repository, and hosting account.
- Turn on branch protection and two-factor authentication.

## Structure

```text
index.html               Main one-page site
players.html             Club-wide public player directory
roster.html              Redirect for existing roster links
competitions.html        League and tournament directory
competition-swpl.html    Complete upcoming SWPL schedule
competition-nccsf.html   Complete upcoming NCCSF Fall schedule
gallery.html             2026 match gallery across five competitions
gallery-*.html           Individual match albums backed by Cloudflare R2
styles.css                         Classic responsive visual system
designs/codex-pro.css              Codex Stadium design layer
designs/musecode-pro/theme.css     Muse Pro Stadium design
designs/floodlight/theme.css       Floodlight design
designs/floodlight/theme.js        Floodlight motion enhancements
designs/registry.js                Shared design registry
designs/switcher.js                Persistent multi-design loader and picker
designs/switcher.css               Theme-neutral picker styling
design-preview.html                Multi-page desktop/mobile review tool
i18n/lang.js             Language switch: the pages as written, or in Chinese
i18n/zh.js               The Chinese text, keyed by the English text
i18n/zh-app.js           The members app's Chinese text
i18n/lang.css            Language switch styling and adjustments for Chinese type
i18n/tests/              Browser tests for the language switch
script.js                Navigation and small UI behavior
swpl-schedule.js         Safe merged rendering for official SWPL and NCCSF fixtures
competition-schedule.js  Shared renderer for competition schedule pages
competition.css          Responsive competition schedule page styles
media-config.js          Public R2 media base URL
assets/calblue-logo-web.jpg  Web-optimized official crest sourced from the shared Drive
assets/roster/           Public face photos sourced from the roster sheet
assets/matchday/         Time-bounded match-day posters displayed on the homepage
assets/favicon.svg       Browser icon
404.html                 Branded error page
netlify.toml             Optional Netlify config
scripts/check_site.py    Dependency-free pre-deployment checks
scripts/check_i18n.py    Checks that the Chinese version covers every page's text
scripts/sync_swpl.py     Dependency-free official SWPL schedule importer
scripts/sync_nccsf.py    Dependency-free official NCCSF schedule importer
data/swpl.json           Build-time SWPL snapshot and local fallback
data/nccsf.json          Build-time NCCSF snapshot and local fallback
serve.sh                 Local preview helper
```

Gallery images are stored in Cloudflare R2 rather than in the Git repository. See [R2_MEDIA.md](R2_MEDIA.md) for the media build and upload workflow.

Competition rosters are refreshed every six hours and before deployment with `python3 scripts/sync_rosters.py`. SWPL and NCCSF pages display their official CalBlue roster snapshots from `data/rosters.json`. The Players directory combines the existing approved club players with those public competition lists, matching normalized names and explicit aliases. Newer competition seasons take precedence for each populated field (SWPL September 13, then NCCSF September 12); existing club data fills gaps, and older photos remain fallbacks. Keep `SEASON_STARTS` in the importer current when adding or changing seasons. This is a public directory; account registration will be a separate future feature. The importer retains the previous snapshot if a source is missing or malformed. Only public names, photos, positions, and shirt numbers are imported; NCCSF departed players are excluded. Existing roster URLs redirect to Players.

See [DEPLOYMENT.md](DEPLOYMENT.md) for ownership, access, DNS, publishing, maintenance, and future CMS/database guidance.

Confirmed NCCSF full-size photo URLs are stored in `data/nccsf-player-photos.json`, keyed by the official player ID. Their filenames contain unique suffixes obtained from signed-in player pages; they cannot be generated from thumbnail filenames. Roster sync reapplies these URLs and keeps each public thumbnail as a fallback. Add only verified original photo URLs for the matching player.

The members app lets a new member who plays in the NCCSF league pick themselves from the league's player lists, so that their name and photo are filled in. `scripts/sync_league.py` builds those lists, `data/nccsf-league.json`, from the league's public team pages: every team of the league, and for each player the league's id, the name as the league shows it and the address of the small photo on the league's site. A player's status with the league, type and dates are not read into the file, and a player who left a team is not listed. The repository keeps no list of players: the file is committed empty and the deploy workflow fills it. What the site already publishes is published again while it is less than 20 hours old, so the league's site is asked for its 15 pages once a day however often the workflow runs; a page that fails keeps that team's previous list, and nothing in this step can fail a deploy. `robots.txt` asks search engines to leave the file alone. When a new season starts, update `LEAGUE_ID` in `scripts/sync_nccsf.py` and `scripts/sync_league.py` together (a test holds them equal).
