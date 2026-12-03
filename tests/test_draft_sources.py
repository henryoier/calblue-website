"""The drafts screen reads the public site's schedule files. Pin where they are and what they are."""

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class DraftSourcesTest(unittest.TestCase):
    def sources(self):
        config = (ROOT / "app/config.js").read_text(encoding="utf-8")
        return re.findall(r'\{ label: "([A-Z]+)", url: "([^"]+)" \}', config)

    def test_the_app_names_the_two_schedule_files_the_site_publishes(self):
        self.assertEqual(self.sources(), [("NCCSF", "../data/nccsf.json"), ("SWPL", "../data/swpl.json")])

    def test_each_file_is_next_to_the_app_and_holds_a_list_of_fixtures(self):
        for label, url in self.sources():
            with self.subTest(label=label):
                # The address is relative to the app's page, app/index.html.
                path = (ROOT / "app" / url).resolve()
                self.assertEqual(path.parent, ROOT / "data")
                data = json.loads(path.read_text(encoding="utf-8"))
                self.assertIsInstance(data, dict)
                self.assertIsInstance(data["fixtures"], list)

    def test_the_fields_the_app_needs_are_fields_the_sync_jobs_write(self):
        needed = {"status", "id", "home?.name", "away?.name", "startsAt"}
        optional = {"venue?.mapUrl", "venue?.name", "competition", "round"}
        source = (ROOT / "app/js/drafts.js").read_text(encoding="utf-8")
        self.assertEqual(set(re.findall(r"entry\.([A-Za-z]+(?:\?\.[A-Za-z]+)?)", source)), needed | optional)
        entries = []
        for _, url in self.sources():
            data = json.loads((ROOT / "app" / url).resolve().read_text(encoding="utf-8"))
            entries += data["fixtures"] + data.get("results", [])
        if not entries:
            self.skipTest("the schedule files hold no games today")
        for entry in entries:
            written = set(entry) | {f"{key}?.{inner}" for key in ("home", "away", "venue") for inner in entry.get(key) or {}}
            self.assertLessEqual(needed, written, entry.get("id"))


if __name__ == "__main__":
    unittest.main()
