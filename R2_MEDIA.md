# Cloudflare R2 gallery media

All gallery thumbnails, covers, backgrounds, social previews, and full-resolution lightbox images load from:

`https://pub-b8191960f89b4ae5905ae36de27a508e.r2.dev`

No R2 credentials are included in the website or repository.

## Two kinds of albums

**The 19 albums of before** were added by a pull request each, with the steps below. Their pages,
their cards on `gallery.html` and their photo counts are written into the repository.

**The albums photographers add** (since December 2026) are made in the members app: a
photographer creates an album, uploads photos from the browser and publishes it
([app/photos.md](app/photos.md)). Nothing is committed for such an album. It reaches the site in
two ways:

1. **At once, when a page is opened.** `gallery-albums.js` asks the club's database, as any
   visitor, for the published albums. `gallery.html` shows each in the section of its
   competition, among that section's albums by its day, and the section counts it. A section
   names the competitions it holds in `data-gallery-competitions` (names divided by `|`; a name
   that ends with `*` holds every competition that begins so). The first name is the section's
   own: a card there does not name that competition again. **A competition the page has no
   section for gets a section of its own**, named after it as it was typed, above the page's
   own: a new season or cup needs nothing written. An album that names no competition stands
   in a first section, "Latest albums".
   `gallery-album.html?album=<folder>` shows any one album. A page of an album of before also
   follows the database when an admin removed a photo of it.
2. **At the next deploy** (every six hours, hourly on match weekends, and on every push).
   `scripts/build_gallery_albums.py` writes, into the copy that is published:
   `gallery-<folder>.html` for each such album, with the album's title, description and cover in
   the page itself, so that a link shared in a chat shows them; the albums' cards on
   `gallery.html`, placed and counted as the script places them; their pages in `sitemap.xml`;
   and `data/gallery-albums.json`, from which
   `scripts/build_news.py` makes a "Photos: …" card for each album and links a result to the
   album of its game. Without an answer from the database the list that was published last is
   built again. The step cannot fail the deploy.

**The database starts a deploy itself** when what the site writes of a published album changes:
when it is published or taken down, or its title, competition, day, cover or credit changes
([migration 0025](supabase/0025-gallery-site-build.md)). GitHub runs the deploy's schedule hours
late; this way an album's card in the news and its own page follow its publication by a few
minutes. A photo that is added or removed starts no deploy: the number of photos the news names
follows at the next deploy of any kind.

An album that is taken down is gone from the gallery at once, and its own page is gone after the
next deploy, which taking it down starts.

## Photos from a shared Drive folder

A photographer can hand over the link of a Google Drive folder instead of choosing files
(migration 0022, [supabase/0022-gallery-imports.md](supabase/0022-gallery-imports.md)). The
folder's photos are then put into the album by an importer, in the background.

- **What runs.** `.github/workflows/import-gallery-photos.yml`. It asks the database whether an
  import waits, as any visitor could ask. Only when one does, it installs Pillow and runs
  `scripts/import_gallery_photos.py`. A run without work takes a few seconds. No step can fail
  the run; what went wrong is a warning on the run's page.
- **What starts it.** The database, at the moment an import is asked for (migration 0023,
  [supabase/0023-gallery-import-trigger.md](supabase/0023-gallery-import-trigger.md)): it
  sends GitHub the request that runs the workflow. The workflow also has a schedule of ten
  minutes, but GitHub runs that hours late (on 2026-12-11 not once in the workflow's first two
  hours), so imports do not wait for it. The schedule is what takes up an import that was left
  unfinished, some hours later; stopping such an import and pasting the link again is the
  quick way.
- **What the importer does with a photo** is what a photographer's browser does: a JPEG keeps its
  picture data byte for byte and loses what is beside the picture; a PNG, a HEIC or a WebP is
  saved as a JPEG of its size; a small copy is made; both go into the bucket through links the
  database signs. It takes the folder's own files, in the order of their names, and not what is
  in folders inside it. A file over 40 MB, or one that is not a picture, is named on the album's
  page as not added.
- **What it holds.** Three repository secrets, read by the one step that imports:
  `GALLERY_IMPORT_TOKEN`, which lets it take imports from the database (the database keeps its
  SHA-256); `GOOGLE_DRIVE_SERVICE_ACCOUNT`, the key file of a service account of the club's
  Google Cloud project, with which it signs in to Drive; and `GOOGLE_DRIVE_API_KEY`, a Google
  API key that may use the Drive API, for when signing in fails. The service account has no role
  in the project and is given no file: signed in or with the key, the importer reads folders
  that are shared with "Anyone with the link", and nothing else. It asks Google for leave to
  read only (`drive.readonly`). It holds no account of the site and not the bucket's key.
- **Its log is public**, as every workflow log of this repository is. It prints counts and
  reasons: no folder, no file name, no link.
- **Switching it on** is section 4 of the guide: the token's hash into the database, the two
  secrets into the repository. **Switching it off at once:** delete the row of
  `gallery_importer` in the database. Nobody can then ask for an import, and the importer is
  let in nowhere.
- **The folder must be shared with "Anyone with the link".** A folder that is not is reported on
  the album's page: the import failed, with what to do in Drive.
- **When Drive turns the importer away.** Read with an API key alone, a machine that has read
  files for about three minutes is refused (HTTP 403 and a page for people) for longer than six
  minutes: measured on 2026-12-11, in seven runs of seven. The importer asks for a file again
  after 5, 30 and 90 seconds, and never passes a photo over for such a reason. If Drive stays
  closed, it puts what is ready and leaves the import as it is; a run takes it up again once the
  database has not heard of it for ten minutes, and goes on with the next file, so the photos
  keep the order of their names. A run that was handed nothing ends the import as failed
  ("Google Drive did not answer"); pasting the link again goes on where it stopped.
- **Signed in, Drive does not turn the importer away like that.** Measured on 2026-12-11:
  three runners, signed in, each read for ten minutes as the importer reads (256 to 276 files,
  2.1 GB and more each) and were refused nothing. So the importer signs in as the service
  account, and a large folder arrives in one run: the same day a folder of 159 photos (1.3 GB)
  was imported on production in 7 minutes, 21 seconds after it was asked for. Should signing in
  fail (the key file was deleted in Google Cloud, or Google is not reached), the importer says
  so in its log, reads with the API key, and the folder arrives in parts: about fifty photos,
  then a pause of ten minutes and more.
- **To replace the service account's key:** in Google Cloud, IAM and admin, Service accounts,
  the account `calblue-gallery-import`, Keys: add a JSON key, put the file's text into the
  secret `GOOGLE_DRIVE_SERVICE_ACCOUNT`, then delete the old key there.

The rest of this page is about the first kind.

## Prepare the Drive originals

Add the shared **CalBlue Medias** folder as a shortcut in **My Drive**. Wait for Google Drive for Desktop to expose the complete folder under `~/Library/CloudStorage/GoogleDrive-henryoier@gmail.com/My Drive/`.

## Install the media tools

```bash
python3 -m venv .venv-media
.venv-media/bin/pip install --upgrade pip
.venv-media/bin/pip install --index-url https://pypi.org/simple -r scripts/media-requirements.txt
```

## Build each album

The builder numbers images by filename, corrects orientation, creates 1200px thumbnails, and preserves the original pixel dimensions for full-resolution copies.

```bash
.venv-media/bin/python scripts/build_r2_album.py \
  --slug tiger \
  --source "/path/to/CB vs Tiger" \
  --expected 135
```

Repeat with `sfu`, `hehe`, and `nbh`, using expected counts of 24, 66, and 58. The website currently contains the first 28 still photos from the BTG source folder, so build that album with both `--limit 28` and `--expected 28`.

The 2026 UPSL California Cup albums use `upsl-athletico`, `upsl-bay-area`, and `upsl-san-ramon`, with expected counts of 34, 32, and 51 unique photos. The San Ramon Drive folder contains duplicate `(1)` copies, so remove exact duplicates from the build input before generating that album. Generated files are placed under `.media-build/gallery/<slug>/{thumb,full}/` and excluded from Git.

The 2026 Kylin Cup albums use `kylin-aurora`, `kylin-dallas-group`, `kylin-kirin`, and `kylin-dallas-third`, with expected counts of 44, 41, 28, and 14 photos. The 30 source videos remain linked from Drive; only still photographs are processed for the web gallery.

## Configure R2 credentials locally

The September 13, 2026 SWPL season opener against SF Glens uses `swpl-sf-glens` with 99 photos. The [original Drive album](https://drive.google.com/drive/folders/13ABmOL8_1zxd6nJBmlN2sKnrf3S-F5dp) supplies photos `001`–`061`; confirm its complete listing because the initial folder view exposes only 50 of the 61 files. The [additional photo source](https://drive.google.com/drive/folders/1oVoJz4RIPLmQNDp4gOO4v9sr9u5SK_dv) supplies 38 HEIC still photos, appended as `062`–`099`. Its seven MOV videos are excluded from the website.

Keep the existing `001`–`061` thumbnail and full-resolution URLs unchanged. Build additional still photos in an isolated staging directory, number them starting at `062`, and upload only the new objects; do not rebuild or overwrite the first batch. Deduplicate against the original photos before assigning new numbers. The archive now contains 654 still photographs across 13 albums.

```bash
.venv-media/bin/python scripts/build_r2_album.py \
  --slug swpl-sf-glens --source "/path/to/additional-still-photos" \
  --output .media-build/swpl-glens-additions --expected 38 --start-index 62
.venv-media/bin/python scripts/upload_r2_media.py \
  --source .media-build/swpl-glens-additions --dry-run
```

After checking that the upload lists only `062`–`099`, repeat the upload command without `--dry-run`. The builder accepts still-image extensions only and strips original metadata when encoding web JPEGs.

Create an R2 API token limited to Object Read & Write access for the media bucket. Copy the provided example and fill it in locally; never commit or share this file:

```bash
cp .env.r2.example .env.r2
chmod 600 .env.r2
```

Set `R2_ACCOUNT_ID`, `R2_BUCKET`, `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY` inside `.env.r2`.

## Upload

```bash
.venv-media/bin/python scripts/upload_r2_media.py --dry-run
.venv-media/bin/python scripts/upload_r2_media.py
```

Objects use stable paths such as:

```text
gallery/tiger/thumb/001.jpg
gallery/tiger/full/001.jpg
gallery/btg/thumb/001.jpg
gallery/btg/full/001.jpg
```

Full-resolution album images load only when a visitor opens the lightbox. The repository does not contain gallery image copies, so verify every uploaded R2 object before deploying website changes.
