# CalBlue public launch plan

## Recommended architecture

Use a club-owned GitHub repository connected to static hosting. The browser receives HTML, CSS, JavaScript, and images directly from the hosting edge network.

```text
Maintainers → GitHub repository → automatic deployment → public HTTPS website
                       ↓
                 preview/review
```

There is no application server or database to patch in the first release. This is the simplest reliable architecture for a team profile, news, links, and contact information. The public SWPL and NCCSF schedules are imported at build time and deployed as static JSON, so visitors do not depend on cross-origin requests to either league.

## Accounts and ownership

Create every account in the club's name, not under a company identity or one member's personal account.

1. Create a GitHub organization for CalBlue and a repository named `calblue-website`.
2. Create a hosting account. GitHub Pages is sufficient; Cloudflare Pages or Netlify are good alternatives.
3. Register the domain through a club-owned registrar account. Cloudflare Registrar or Porkbun are reasonable options.
4. Keep recovery codes and registrar credentials in a shared password manager.
5. Assign at least two trusted owners. Require two-factor authentication for every administrator.

Suggested roles:

| Role | Access |
| --- | --- |
| Club owner | Domain, billing, hosting, GitHub organization owner |
| Site maintainer | GitHub write access and hosting deployment access |
| Content contributor | Pull requests only; no domain or billing access |
| Viewer | No administration access |

Never share a single password among maintainers. Invite each person by their own account.

## Domain and DNS

The registered production domain is `calbluefc.com`.

After registration:

1. Add the domain in the selected hosting dashboard.
2. Copy the exact DNS records supplied by the host into the registrar's DNS settings.
3. Add both the root domain and `www` version; redirect one to the other.
4. Enable automatic HTTPS and force HTTPS redirects.
5. Turn on registrar lock, two-factor authentication, and automatic renewal.
6. Add the chosen domain to the site's metadata, sitemap, and analytics configuration.

Domain registration usually costs roughly $10–$35 USD per year depending on the extension. Static hosting can remain free at this traffic level.

## Initial publication with GitHub Pages

1. Create a new repository outside all company codebases.
2. Copy this project into it and push the `main` branch.
3. Open **Settings → Pages** in GitHub.
4. Under **Build and deployment**, choose **GitHub Actions**.
5. The included workflow deploys every accepted change to `main`.
6. Add the custom domain under **Settings → Pages** after DNS is ready.
7. Enable **Enforce HTTPS**.

Each proposed change should use a branch and pull request. GitHub Actions produces the public release after the change is reviewed and merged.

## Schedule refresh and Pages artifact handoff

Scheduled deployments refresh the official SWPL and NCCSF JSON, rebuild the news
feed, and run `scripts/build_homepage_schedule.py` before validating and uploading
the site. This writes the match strip, match center and poster from the current
snapshots into `index.html`. The strip and card use the same earliest fixture
across both leagues, or the most recent published score when no fixture is
scheduled. If neither is available, both point readers to the schedule without
claiming a match. Only upcoming dates can supply a poster. The browser refreshes
both views together; if neither feed loads, the generated snapshot stays visible.

For a local preview, refresh the public snapshots and run:

```bash
python3 scripts/build_news.py
python3 scripts/build_homepage_schedule.py
python3 scripts/check_site.py
python3 -m http.server 8093 --bind 127.0.0.1
```

The next-match card plus four following dates are ordered across both leagues.
Completed/cancelled fixtures and elapsed Pacific dates are excluded. A newly
published or rescheduled fixture can appear before artwork is available. Artwork
with an obsolete printed date is retained under `archivedFixtures` in the poster
manifest and is not selected for the homepage.

The November 7, 2026 run uploaded its Pages artifact successfully, then the
deploy action's artifact listing returned zero artifacts. The deployment now
checks visibility of that exact upload before attempting publication, with a
bounded wait and a clear failure if the artifact remains unavailable.

That check alone was not enough. On November 25, 2026 it saw the upload in both
listings, and the deploy action, one second later, again found no artifact. If
the deploy step fails, the workflow now waits 30 seconds and tries the
publication once more, with the same upload from the same run. A second failure
fails the run. It never substitutes an older run's artifact, never rebuilds
between the two attempts and never tries more than twice.

After publication, `scripts/verify_public_homepage.py` checks the public HTTPS
page against the generated match strip, match card and poster, allowing a bounded wait for
edge propagation. A mismatched public page makes the workflow fail with a clear
verification error. After merging a deployment fix, also review the browser
display; an uploaded artifact alone does not establish that visitors see the
current match.

## Content workflow

For the first release, edit copy and links in `index.html`, replace images in `assets/`, and submit a pull request. This keeps all history reviewable and makes rollback easy.

Recommended repository rules:

- Protect the `main` branch.
- Require one approval before merge.
- Prevent force pushes and branch deletion.
- Restrict deployment settings to owners.
- Never commit passwords, API keys, private rosters, medical information, or financial data.

If several nontechnical contributors need frequent updates, add a hosted content management system later. CloudCannon is a straightforward option for static HTML; Sanity or Contentful fit a larger news/archive site. Keep the GitHub repository as the source of truth where possible.

## Database decision

No database is needed for the current site. A database would add backups, access controls, schema migrations, privacy obligations, and ongoing security maintenance without providing meaningful benefit yet.

Store announcements as reviewed static content. The public schedule importers validate CalBlue's official SWPL profile and NCCSF team ID, then emit `data/swpl.json` and `data/nccsf.json` during deployment. Introduce a managed data service only if CalBlue later needs features such as player accounts, registration, payments, private availability tracking, or a large searchable match archive. Private player operations should be a separate authenticated system, not part of the public website.

## Contact form

The initial mail link has no backend and no stored personal data. Confirm that `calblue1996@gmail.com` should receive public inquiries before launch.

If a web form is required later, use a managed form endpoint or a small serverless function with spam protection. Publish a privacy notice that explains what is collected, why, who receives it, and how long it is retained.

## Ongoing maintenance

| Frequency | Task |
| --- | --- |
| After every change | Review the preview, test mobile layout, check links, merge via pull request |
| Monthly | Check contact route, fixtures, broken links, and admin membership |
| Quarterly | Review public content, privacy exposure, analytics, and account recovery access |
| Annually | Renew domain, review billing, rotate recovery codes, archive old seasons |

Static hosting handles operating systems, web servers, TLS certificates, and global delivery. The club maintains only content, access, the domain, and source code.

## Launch checklist

- Approve club name, history, logo treatment, and public copy.
- Confirm that every player photo/name is approved for public use.
- Replace the placeholder email address.
- Add confirmed current fixtures and social links.
- Select and register the domain.
- Create the independent GitHub organization and hosting account.
- Enable two-factor authentication and add a second club owner.
- Test phone, tablet, and desktop views.
- Check keyboard navigation, contrast, and image alternative text.
- Publish, enable HTTPS, and verify both `www` and root URLs.
- Update or retire the old Google Site after the new domain is stable.
