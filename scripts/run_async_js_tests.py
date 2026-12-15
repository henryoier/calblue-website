#!/usr/bin/env python3
"""Run DOM-free Auth/session/identity/verification doubles with an existing runtime.

macOS uses the JavaScriptCore diagnostic. CI uses its preinstalled Node runtime.
These are mocks, not browser modules, real Auth, SMTP or database verification.
"""

import json
import shutil
import subprocess
import sys

from run_js_tests import ROOT, strip_modules


SOURCES = [
    "app/js/session.js",
    "app/tests/session.logic.js",
    "app/tests/session.live.test.js",
    "app/js/supabase.js",
    "app/tests/supabase.logic.js",
    "app/tests/supabase.test.js",
    "app/js/auth.js",
    "app/tests/auth.logic.js",
    "app/tests/auth.test.js",
    "app/js/identity.js",
    "app/tests/identity.logic.js",
    "app/tests/identity.data.test.js",
    "app/js/verification.js",
    "app/tests/verification.logic.js",
    "app/tests/verification.data.test.js",
    "app/js/pickup.js",
    "app/tests/pickup.logic.js",
    "app/tests/pickup.data.test.js",
    "app/tests/pickup.sessions.data.test.js",
    "app/js/drafts.js",
    "app/tests/drafts.logic.js",
    "app/js/sessions.js",
    "app/tests/sessions.logic.js",
    "app/tests/sessions.data.test.js",
    "app/js/league.js",
    "app/tests/league.logic.js",
    "app/js/presets.js",
    "app/tests/presets.logic.js",
    "app/js/admins.js",
    "app/tests/admins.data.test.js",
    "app/js/photographers.js",
    "app/tests/photographers.logic.js",
    "app/js/gallery.js",
    "app/tests/gallery.logic.js",
    "app/js/photo-files.js",
    "app/tests/photo-files.logic.js",
    "app/js/photo-upload.js",
    "app/tests/photo-upload.logic.js",
    "app/js/fees.js",
    "app/tests/fees.logic.js",
    "app/tests/fees.data.test.js",
]

HARNESS = """
const tests = [];
let current;
function testAsync(name, fn) { tests.push({name, fn}); }
function test(name, fn) { testAsync(name, (t) => { current = t; fn(); }); }
function assert(condition, message) { current.assert(condition, message); }
function equal(actual, expected, message) { current.equal(actual, expected, message); }
const supabase = { configurationIsUsable, createClientProvider };
const auth = { safeReturnTo, allowedRedirectUrl, normalizeEmail, parseAuthCallback, createAuthFlow, get PASSWORD_LIMITS() { return PASSWORD_LIMITS; } };
"""

RUN = """
const identity = { createIdentityService, validateIdentity, identityToday, identityPicture, identityMissing, IDENTITY_LIMITS, IDENTITY_REQUIRED };
identityLogicTests(identity, { test, assert, equal });
identityDataTests(identity, { testAsync });
const verification = { createVerificationService, validateVerificationSearch, validateVerificationDecision, VERIFICATION_LIMITS };
verificationLogicTests(verification, { test, assert, equal });
verificationDataTests(verification, { testAsync });
const pickup = { createPickupService, validatePickupDetails, pickupLocalInput, pickupLocalToInstant, PICKUP_LIMITS,
  PICKUP_SESSION_TYPES, PICKUP_TEAM_LIMITS, pickupShiftLocal, pickupTeams, pickupPresetDetails };
pickupLogicTests(pickup, { test, assert, equal });
pickupDataTests(pickup, { testAsync });
pickupSessionDataTests(pickup, { testAsync });
draftLogicTests({ DRAFT_LIMITS, DRAFT_CLUB_ZONE, draftCleanFixtures, draftLoadFixtures, draftSuggestions }, { test, assert, equal, testAsync });
const sessions = { SESSION_LIMITS, createSessionPeopleService, createSessionService, sessionActionLabel, sessionAmountDue, sessionAmountText,
  sessionAttendanceLabel, sessionAvatar, sessionChargeText, sessionChoice, sessionChineseName, sessionCleanDetail, sessionCleanList,
  sessionCleanPreview, sessionCleanReport, sessionCleanToFinish, sessionClockText, sessionClubToday,
  sessionCountsText, sessionDate, sessionDayText, sessionFeeText, sessionGuestName, sessionId, sessionListName, sessionNameOnList, sessionNamesAllowed, sessionTeamsFor,
  sessionNamePattern, sessionNotPlayedText, sessionPhoto, sessionPlacesText, sessionPlayedText,
  sessionPlayedTotal, sessionPreviewGroups, sessionProblemText, sessionQuarter, sessionReportCsv, sessionReportState,
  sessionResultText, sessionSafeUrl, sessionStateText, sessionTextParts, sessionTypeLabel,
  sessionWaitLabel, sessionWaitLines, sessionWaitTeams, sessionWaitText };
sessionLogicTests(sessions, { test, assert, equal });
sessionDataTests(sessions, { testAsync });
leagueLogicTests({ LEAGUE_LIMITS, createLeagueService, leagueCleanLists, leagueRef }, { test, assert, equal, testAsync });
presetLogicTests({ PRESET_LIMITS, createPresetService, presetClean, presetClockText, presetDraft, presetName, presetWeekday }, { test, assert, equal, testAsync });
const fees = { FEE_LIMITS, FEE_TYPES, createFeeService, feeAmount, feeDate, feeDateText, feeInForce, feeText, feeUpcoming };
feeLogicTests(fees, { test, assert, equal });
feeDataTests(fees, { testAsync });
adminDataTests({ adminSearchPattern, adminShownName, createAdminService }, { testAsync });
photographerLogicTests({ PHOTOGRAPHER_LIMITS, createPhotographerService, photographerCleanPerson, photographerCleanStatus, photographerDayText, photographerNote, photographerShownName }, { testAsync });
galleryLogicTests({ GALLERY_LIMITS, createGalleryService, galleryCleanAlbum, galleryCleanImports, galleryDay, galleryDayText, galleryDetails, galleryFolder, galleryGames, galleryLoadGames, galleryPhotoPath, galleryToday }, { testAsync });
photoFileLogicTests({ PHOTO_LIMITS, photoJpeg, photoSizeText, photoSmallSize }, { testAsync });
photoUploadLogicTests({ UPLOAD_LIMITS, createPhotoUploader, removeAlbumPhotos, uploadPut }, { testAsync });
(async () => {
  const records = [];
  for (const item of tests) {
    const record = {name: item.name, failures: []};
    records.push(record);
    const t = {
      assert(value, message) { if (!value) record.failures.push(message || 'assertion failed'); },
      equal(actual, expected, message) {
        if (actual !== expected) record.failures.push((message || 'not equal')
          + ' | expected: ' + JSON.stringify(expected) + ' | actual: ' + JSON.stringify(actual));
      }
    };
    let timer;
    try {
      await Promise.race([
        Promise.resolve().then(() => item.fn(t)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('test timed out')), 5000); })
      ]);
    } catch (error) { record.failures.push(error.message); }
    finally { clearTimeout(timer); }
  }
  process.stdout.write(JSON.stringify(records));
})().catch(() => { process.exitCode = 1; });
"""


def main():
    if sys.platform == "darwin" and shutil.which("osascript"):
        return subprocess.run([
            shutil.which("osascript"), "-l", "JavaScript",
            str(ROOT / "scripts/run_session_tests.jxa.js"), str(ROOT),
        ], timeout=60).returncode
    node = shutil.which("node")
    if not node:
        print("run_async_js_tests: no existing runtime; use macOS JavaScriptCore or open /app/tests/.")
        return 1
    script = "\n".join([HARNESS, *(strip_modules((ROOT / name).read_text()) for name in SOURCES), RUN])
    result = subprocess.run([node], input=script, text=True, capture_output=True, timeout=60)
    if result.returncode:
        print(result.stderr)
        return 1
    records = json.loads(result.stdout)
    failed = [record for record in records if record["failures"]]
    for record in failed:
        print(record["name"] + ": " + "; ".join(record["failures"]))
    print(f"run_async_js_tests: {len(records) - len(failed)}/{len(records)} passed (existing Node, Auth/data doubles)")
    print("note: browser DOM/modules, CDN, real Auth, SMTP and RLS remain separate checks.")
    return int(bool(failed) or not records)


if __name__ == "__main__":
    sys.exit(main())
