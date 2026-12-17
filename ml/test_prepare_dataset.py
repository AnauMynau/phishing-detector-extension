"""Synthetic vectors only test validation and splitting, not model performance."""
import json
from pathlib import Path
import unittest
from prepare_dataset import validate_rows, split_by_group

SCHEMA = json.loads(Path(__file__).with_name("feature-schema.json").read_text(encoding="utf-8"))


def row(index, label="legitimate", group=None):
    return {
        "kind": "labeled_observation", "sampleId": f"unit-{index}", "siteGroup": group or f"group-{index}",
        "featureSchemaVersion": SCHEMA["version"], "featureNames": [item["name"] for item in SCHEMA["features"]],
        "features": [max(0, item["min"]) for item in SCHEMA["features"]], "label": label,
        "provenance": {"type": "independent_label", "source": "unit-test-only",
                       "collectedAt": "2026-11-27T00:00:00Z", "labelledAt": "2026-11-27T00:01:00Z"}
    }


class PreparationTests(unittest.TestCase):
    def test_valid_schema_and_stripped_extras(self):
        item = row(1)
        item["url"] = "URL_SECRET"
        item["provenance"]["rawHtml"] = "HTML_SECRET"
        validated = validate_rows([item], SCHEMA)
        self.assertEqual(validated[0]["label"], "legitimate")
        self.assertNotIn("SECRET", json.dumps(validated))

    def test_fixtures_unlabelled_and_rule_labels_are_rejected(self):
        for changes in ({"kind": "authored_fixture_feature_smoke"}, {"label": None},
                        {"provenance": {"type": "rule_output"}}):
            item = row(1)
            item.update(changes)
            with self.assertRaises(ValueError):
                validate_rows([item], SCHEMA)

    def test_schema_order_and_bounds(self):
        for changes in ({"featureSchemaVersion": "future"}, {"featureNames": ["wrong"]},
                        {"features": []}, {"features": [True] * len(SCHEMA["features"])},
                        {"features": [999999] * len(SCHEMA["features"])}):
            item = row(1)
            item.update(changes)
            with self.assertRaises(ValueError):
                validate_rows([item], SCHEMA)

    def test_duplicates_urls_and_naive_timestamps(self):
        with self.assertRaises(ValueError):
            validate_rows([row(1), row(1)], SCHEMA)
        for field in ("sampleId", "siteGroup"):
            item = row(1)
            item[field] = "https://site.test/path?secret=value"
            with self.assertRaises(ValueError):
                validate_rows([item], SCHEMA)
        item = row(1)
        item["provenance"]["collectedAt"] = "2026-11-27T00:00:00"
        with self.assertRaises(ValueError):
            validate_rows([item], SCHEMA)

    def test_group_split_deterministic_and_no_group_overlap(self):
        rows = validate_rows([row(1, group="a"), row(2, group="a"), row(3, group="b"),
                              row(4, "phishing", "c"), row(5, "phishing", "d")], SCHEMA)
        train, test = split_by_group(rows, 0.5, 42)
        self.assertEqual((train, test), split_by_group(list(reversed(rows)), 0.5, 42))
        self.assertFalse({item["siteGroup"] for item in train} & {item["siteGroup"] for item in test})
        self.assertEqual({item["label"] for item in train}, {"legitimate", "phishing"})
        self.assertEqual({item["label"] for item in test}, {"legitimate", "phishing"})

    def test_insufficient_groups_fail_without_splitting_same_site_visits(self):
        rows = validate_rows([row(1, group="a"), row(2, "phishing", "b")], SCHEMA)
        with self.assertRaises(ValueError):
            split_by_group(rows)
        with self.assertRaises(ValueError):
            split_by_group(rows, 1.0)


if __name__ == "__main__":
    unittest.main()
