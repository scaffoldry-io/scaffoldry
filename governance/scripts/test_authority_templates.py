#!/usr/bin/env python3
"""Tests for delegated authority matrix templates against authority.schema.json."""

import copy
import json
import os
import unittest
import uuid

import jsonschema
from referencing import Registry, Resource

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEMAS = os.path.join(HERE, "..", "schema")
FIXTURES = os.path.join(HERE, "..", "fixtures")

# Mirrors scaffoldry_core::authority::FLAGGED in crates/scaffoldry-core/src/authority.rs.
FLAGGED_CHECKS = frozenset({
    "sensitivity",
    "data_loss",
    "page_sensitivity",
    "page_dependencies",
    "rule_effects",
    "access_loosened",
    "coordinates_widened",
    "mask_weakened",
    "request_write",
    "request_sensitive",
    "request_outside_unit",
    "cross_workspace",
    "data_movement",
    "task_sensitivity",
    "webhook_sensitive",
})


def load_json(*parts):
    with open(os.path.join(*parts), "r", encoding="utf-8") as f:
        return json.load(f)


AUTHORITY_SCHEMA = load_json(SCHEMAS, "authority.schema.json")
APPROVER_SCHEMA = load_json(SCHEMAS, "approver-spec.schema.json")
REGISTRY = (
    Registry()
    .with_resource("approver-spec.schema.json", Resource.from_contents(APPROVER_SCHEMA))
    .with_resource("authority.schema.json", Resource.from_contents(AUTHORITY_SCHEMA))
)
FORMAT_CHECKER = jsonschema.FormatChecker()


def validate_def(def_name, doc):
    validator = jsonschema.Draft202012Validator(
        {"$ref": f"authority.schema.json#/$defs/{def_name}"},
        registry=REGISTRY,
        format_checker=FORMAT_CHECKER,
    )
    return [err.message for err in validator.iter_errors(doc)]


def is_valid_uuid(value):
    if not isinstance(value, str):
        return False
    try:
        uuid.UUID(value)
        return True
    except ValueError:
        return False


def validate_authority_template(doc):
    """Validates a template fixture's signals, rows, and API change payloads against authority.schema.json."""
    errors = []
    if not isinstance(doc, dict):
        return ["Template root must be a JSON object"]

    for section in ("signals", "rows", "changes"):
        items = doc.get(section)
        if not isinstance(items, list) or len(items) == 0:
            errors.append(f"Section '{section}' must be a non-empty list")

    if errors:
        return errors

    for i, sig in enumerate(doc["signals"]):
        for msg in validate_def("signal", sig):
            errors.append(f"signals[{i}]: {msg}")
        if sig.get("check_name") not in FLAGGED_CHECKS:
            errors.append(f"signals[{i}]: unknown check_name '{sig.get('check_name')}'")
        if sig.get("tier") == "Low":
            errors.append(f"signals[{i}]: signal tier cannot loosen built-in Moderate floor")

    for i, row in enumerate(doc["rows"]):
        for msg in validate_def("row", row):
            errors.append(f"rows[{i}]: {msg}")
        if not row.get("organization_id"):
            errors.append(f"rows[{i}]: organization_id is required on template rows")
        if row.get("tier") in ("Moderate", "High") and row.get("path") == "direct":
            errors.append(f"rows[{i}]: path 'direct' loosens built-in floor for {row.get('tier')}")

    for i, entry in enumerate(doc["changes"]):
        if not isinstance(entry, dict):
            errors.append(f"changes[{i}]: must be an object")
            continue
        if not is_valid_uuid(entry.get("organization_id")):
            errors.append(f"changes[{i}]: organization_id must be a valid UUID")
        reason = entry.get("reason")
        if not isinstance(reason, str) or not (1 <= len(reason.strip()) <= 500):
            errors.append(f"changes[{i}]: reason must be 1 to 500 characters")
        change = entry.get("change")
        for msg in validate_def("change", change):
            errors.append(f"changes[{i}].change: {msg}")
        if isinstance(change, dict) and change.get("kind") == "signal":
            if change.get("check_name") not in FLAGGED_CHECKS:
                errors.append(f"changes[{i}].change: unknown check_name '{change.get('check_name')}'")
            if change.get("tier") == "Low":
                errors.append(f"changes[{i}].change: signal tier cannot loosen built-in Moderate floor")
        if isinstance(change, dict) and change.get("kind") == "row":
            row = change.get("row", {})
            if row.get("tier") in ("Moderate", "High") and row.get("path") == "direct":
                errors.append(f"changes[{i}].change.row: path 'direct' loosens built-in floor")

    return errors


class AuthorityTemplateTests(unittest.TestCase):
    def test_delegated_template_exists_and_validates_against_authority_schema(self):
        path = os.path.join(FIXTURES, "authority-delegated-template.json")
        self.assertTrue(os.path.isfile(path), f"Missing template fixture: {path}")
        template = load_json(path)
        self.assertEqual(validate_authority_template(template), [])

    def test_delegated_template_relieves_central_privacy_bottleneck(self):
        template = load_json(FIXTURES, "authority-delegated-template.json")
        root_id = template["placeholders"]["institution_root_id"]
        college_id = template["placeholders"]["college_unit_id"]
        self.assertNotEqual(root_id, college_id)

        high_checks = {s["check_name"] for s in template["signals"] if s["tier"] == "High"}
        self.assertTrue({"sensitivity", "page_sensitivity", "data_loss"}.issubset(high_checks))

        # Moderate routes to department chairs walking up from the workspace.
        moderate_rows = [r for r in template["rows"] if r["organization_id"] == root_id and r["tier"] == "Moderate"]
        self.assertEqual(len(moderate_rows), 1)
        self.assertEqual(moderate_rows[0]["approver"], {"Position": {"key": "chair", "from": "Workspace", "walk_up": True}})

        # High at the college unit delegates to college-level privacy delegates rather than centralizing all volume.
        college_high = [r for r in template["rows"] if r["organization_id"] == college_id and r["tier"] == "High"]
        self.assertEqual(len(college_high), 1)
        self.assertEqual(college_high[0]["approver"], {"Position": {"key": "privacy_delegate", "from": "Workspace", "walk_up": True}})

        # Root High row stays as fallback for central units outside a college.
        root_high = [r for r in template["rows"] if r["organization_id"] == root_id and r["tier"] == "High"]
        self.assertEqual(len(root_high), 1)
        self.assertEqual(root_high[0]["approver"], {"Position": {"key": "privacy_officer", "from": "Workspace", "walk_up": True}})

    def test_signals_and_rows_match_api_change_payloads(self):
        template = load_json(FIXTURES, "authority-delegated-template.json")
        signal_changes = [
            {"organization_id": c["organization_id"], "check_name": c["change"]["check_name"], "tier": c["change"]["tier"]}
            for c in template["changes"]
            if c["change"]["kind"] == "signal"
        ]
        row_changes = [
            {"organization_id": c["organization_id"], **c["change"]["row"]}
            for c in template["changes"]
            if c["change"]["kind"] == "row"
        ]
        self.assertEqual(signal_changes, template["signals"])
        self.assertEqual(row_changes, template["rows"])

    def test_invalid_templates_are_rejected(self):
        valid = load_json(FIXTURES, "authority-delegated-template.json")

        def mutated(fn):
            clone = copy.deepcopy(valid)
            fn(clone)
            return clone

        bad_cases = {
            "invalid tier name": mutated(lambda d: d["signals"][0].update({"tier": "Critical"})),
            "approver row without approver": mutated(lambda d: d["rows"][0].pop("approver")),
            "direct row with approver": mutated(lambda d: d["rows"][0].update({"tier": "Low", "path": "direct"})),
            "invalid ApproverSpec variant": mutated(lambda d: d["rows"][0].update({"approver": {"Group": "privacy"}})),
            "invalid UUID organization_id": mutated(lambda d: d["signals"][0].update({"organization_id": "not-a-uuid"})),
            "unknown flagged check_name": mutated(lambda d: d["signals"][0].update({"check_name": "invented_check"})),
            "row loosening Moderate floor": mutated(lambda d: d["rows"][0].update({"path": "direct"}) or d["rows"][0].pop("approver", None)),
            "signal loosening Moderate floor": mutated(lambda d: d["signals"][0].update({"tier": "Low"})),
            "empty changes list": mutated(lambda d: d.update({"changes": []})),
            "invalid change payload": mutated(lambda d: d["changes"][0]["change"].update({"kind": "unknown"})),
        }

        for label, bad_doc in bad_cases.items():
            with self.subTest(case=label):
                errs = validate_authority_template(bad_doc)
                self.assertNotEqual(errs, [], f"Validator accepted invalid template: {label}")


if __name__ == "__main__":
    unittest.main()
