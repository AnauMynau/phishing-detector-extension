"""Validate independently labelled numeric observations and split by site group.

Standard library only. Does not train, fetch pages, or derive labels from rules.
"""
import argparse
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import random
import re

SCHEMA_PATH = Path(__file__).with_name("feature-schema.json")
TOKEN = re.compile(r"[A-Za-z0-9_-]{1,80}\Z")


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("Provenance timestamps must be ISO 8601 strings with a time zone.")
    try:
        parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("Invalid provenance timestamp.") from exc
    if parsed.utcoffset() is None:
        raise ValueError("Provenance timestamps require a time zone.")
    return value


def validate_rows(rows, schema):
    if not rows:
        raise ValueError("Dataset is empty.")
    names = [feature["name"] for feature in schema["features"]]
    result, sample_ids = [], set()
    for index, row in enumerate(rows, start=1):
        if not isinstance(row, dict) or row.get("kind") != "labeled_observation":
            raise ValueError(f"Row {index}: independently labelled observations required; fixtures are not training data.")
        if row.get("featureSchemaVersion") != schema["version"] or row.get("featureNames") != names:
            raise ValueError(f"Row {index}: feature schema version/order mismatch.")
        for field in ("sampleId", "siteGroup"):
            if not isinstance(row.get(field), str) or not TOKEN.fullmatch(row[field]):
                raise ValueError(f"Row {index}: {field} must be an opaque identifier, not a URL.")
        if row["sampleId"] in sample_ids:
            raise ValueError(f"Row {index}: duplicate sampleId.")
        sample_ids.add(row["sampleId"])
        if row.get("label") not in ("legitimate", "phishing"):
            raise ValueError(f"Row {index}: missing independent legitimate/phishing label.")
        values = row.get("features")
        if not isinstance(values, list) or len(values) != len(names):
            raise ValueError(f"Row {index}: incorrect feature vector length.")
        for value, feature in zip(values, schema["features"]):
            if type(value) is not int or not feature["min"] <= value <= feature["max"]:
                raise ValueError(f"Row {index}: invalid value for {feature['name']}.")
        provenance = row.get("provenance")
        if not isinstance(provenance, dict) or provenance.get("type") != "independent_label":
            raise ValueError(f"Row {index}: detector results cannot serve as independent ground truth.")
        source = provenance.get("source")
        if not isinstance(source, str) or not TOKEN.fullmatch(source):
            raise ValueError(f"Row {index}: provenance.source needs an opaque source/review identifier.")
        result.append({
            "kind": "labeled_observation", "sampleId": row["sampleId"], "siteGroup": row["siteGroup"],
            "featureSchemaVersion": schema["version"], "featureNames": names, "features": values,
            "label": row["label"], "provenance": {
                "type": "independent_label", "source": source,
                "collectedAt": timestamp(provenance.get("collectedAt")),
                "labelledAt": timestamp(provenance.get("labelledAt"))
            }
        })
    return result


def split_by_group(rows, test_fraction=0.2, seed=2026):
    if not 0 < test_fraction < 1:
        raise ValueError("test_fraction must be between 0 and 1.")
    groups = sorted({row["siteGroup"] for row in rows})
    labels = {"legitimate", "phishing"}
    for label in labels:
        if len({row["siteGroup"] for row in rows if row["label"] == label}) < 2:
            raise ValueError("Each class needs at least two independent site groups for train/test separation.")
    holdout_size = max(1, min(len(groups) - 1, math.ceil(len(groups) * test_fraction)))
    rng = random.Random(seed)
    # Pick a reproducible label-balanced group partition without fitting any model.
    for _ in range(1000):
        shuffled = groups.copy()
        rng.shuffle(shuffled)
        test_groups = set(shuffled[:holdout_size])
        train = [row for row in rows if row["siteGroup"] not in test_groups]
        test = [row for row in rows if row["siteGroup"] in test_groups]
        if {row["label"] for row in train} == labels and {row["label"] for row in test} == labels:
            return sorted(train, key=lambda row: row["sampleId"]), sorted(test, key=lambda row: row["sampleId"])
    raise ValueError("No group split retaining both classes was found. Add groups or change test_fraction; do not split visits at random.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output-dir", type=Path, help="Optional: write a group split; otherwise validate only.")
    parser.add_argument("--test-fraction", default=0.2, type=float)
    parser.add_argument("--seed", default=2026, type=int)
    args = parser.parse_args()
    try:
        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        raw = args.input.read_bytes()
        rows = validate_rows([json.loads(line) for line in raw.decode("utf-8-sig").splitlines() if line.strip()], schema)
        if args.output_dir:
            train, test = split_by_group(rows, args.test_fraction, args.seed)
            paths = [args.output_dir / name for name in ("train.jsonl", "test.jsonl", "split-manifest.json")]
            if any(path.exists() for path in paths):
                raise ValueError("Output files already exist. Use a new directory to preserve the previous split.")
            args.output_dir.mkdir(parents=True, exist_ok=True)
            for path, subset in zip(paths, (train, test)):
                path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in subset), encoding="utf-8")
            manifest = {
                "featureSchemaVersion": schema["version"], "seed": args.seed, "requestedTestGroupFraction": args.test_fraction,
                "inputSha256": hashlib.sha256(raw).hexdigest(), "trainRows": len(train), "testRows": len(test),
                "trainGroups": sorted({row["siteGroup"] for row in train}), "testGroups": sorted({row["siteGroup"] for row in test}),
                "scope": "Independent-label validation and group separation only. No model training or accuracy evaluation."
            }
            paths[2].write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
            print(f"Prepared {len(train)} train and {len(test)} test observations; site groups do not overlap. No model was trained.")
        else:
            print(f"Validated {len(rows)} independently labelled observations. No split or model was created.")
    except (OSError, ValueError, TypeError, KeyError) as error:
        parser.exit(1, f"ML preparation: {error}\n")


if __name__ == "__main__":
    main()
