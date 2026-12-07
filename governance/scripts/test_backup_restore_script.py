#!/usr/bin/env python3
"""Tests for scripts/ops/backup-restore.sh. Run with: python3 -m unittest discover -s governance/scripts -p "test_*.py"."""

import hashlib
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "ops" / "backup-restore.sh"

FORBIDDEN_PATTERNS = (
    "qemu-system",
    "libvirt",
    "seed.sh",
)

SECRET_PATTERNS = (
    re.compile(r"PGPASSWORD\s*=\s*['\"]?[^$\s'\"]+"),
    re.compile(r"postgres(?:ql)?://[^:\s]+:[^@\s$]+@"),
    re.compile(r"Authorization:\s*Bearer\s+(?!\$\{?SCAFFOLDRY_TOKEN\}?)[A-Za-z0-9._-]{8,}"),
)


def run_script(args, env_overrides=None, drop_keys=()):
    env = os.environ.copy()
    for key in drop_keys:
        env.pop(key, None)
    if env_overrides:
        env.update(env_overrides)
    return subprocess.run(
        [str(SCRIPT), *args],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )


class BackupRestoreScriptTests(unittest.TestCase):
    def test_script_exists_is_executable_and_passes_bash_syntax_check(self):
        self.assertTrue(SCRIPT.is_file(), f"Missing script: {SCRIPT}")
        self.assertTrue(os.access(SCRIPT, os.X_OK), f"Script must be executable: {SCRIPT}")
        syntax = subprocess.run(["bash", "-n", str(SCRIPT)], capture_output=True, text=True, check=False)
        self.assertEqual(syntax.returncode, 0, f"bash -n failed: {syntax.stderr}")

    def test_help_lists_supported_modes(self):
        result = run_script(["--help"])
        self.assertEqual(result.returncode, 0, result.stderr)
        for token in ("backup", "restore", "verify-checksum", "verify-ledger", "--dry-run", "DATABASE_URL"):
            self.assertIn(token, result.stdout)

    def test_backup_dry_run_requires_database_url(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            out_file = Path(tmpdir) / "backup.dump"
            result = run_script(["backup", str(out_file), "--dry-run"], drop_keys=("DATABASE_URL",))
            self.assertNotEqual(result.returncode, 0, "backup must fail when DATABASE_URL is unset")
            self.assertIn("DATABASE_URL", result.stderr)

    def test_backup_dry_run_prints_plan_without_leaking_credentials_or_writing_files(self):
        secret = "SYNTHETIC_DB_SECRET_991"
        url = f"postgres://operator:{secret}@db.internal:5432/scaffoldry"
        with tempfile.TemporaryDirectory() as tmpdir:
            out_file = Path(tmpdir) / "scaffoldry.dump"
            for argv in (["backup", str(out_file), "--dry-run"], ["--dry-run", "backup", str(out_file)]):
                with self.subTest(argv=argv):
                    result = run_script(argv, env_overrides={"DATABASE_URL": url})
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIn("pg_dump", result.stdout)
                    self.assertIn("--format=custom", result.stdout)
                    self.assertIn("sha256sum", result.stdout)
                    self.assertNotIn(secret, result.stdout + result.stderr)
                    self.assertFalse(out_file.exists(), "--dry-run must not write the dump file")
                    self.assertFalse(Path(f"{out_file}.sha256").exists(), "--dry-run must not write the checksum file")

    def test_restore_dry_run_requires_database_url(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            dump_file = Path(tmpdir) / "scaffoldry.dump"
            dump_file.write_bytes(b"placeholder")
            result = run_script(["restore", str(dump_file), "--dry-run"], drop_keys=("DATABASE_URL",))
            self.assertNotEqual(result.returncode, 0, "restore must fail when DATABASE_URL is unset")
            self.assertIn("DATABASE_URL", result.stderr)

    def test_restore_dry_run_prints_pg_restore_without_leaking_credentials(self):
        secret = "SYNTHETIC_RESTORE_SECRET_442"
        url = f"postgres://operator:{secret}@db.internal:5432/scaffoldry_restore"
        with tempfile.TemporaryDirectory() as tmpdir:
            dump_file = Path(tmpdir) / "scaffoldry.dump"
            dump_file.write_bytes(b"placeholder")
            result = run_script(["restore", str(dump_file), "--dry-run"], env_overrides={"DATABASE_URL": url})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("pg_restore", result.stdout)
            self.assertIn("--exit-on-error", result.stdout)
            self.assertNotIn(secret, result.stdout + result.stderr)

    def test_verify_checksum_accepts_intact_file_and_rejects_tampered_file(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            dump_file = Path(tmpdir) / "scaffoldry.dump"
            payload = b"PGDMP-synthetic-custom-backup-payload\n"
            dump_file.write_bytes(payload)
            digest = hashlib.sha256(payload).hexdigest()
            checksum_file = Path(f"{dump_file}.sha256")
            checksum_file.write_text(f"{digest}  {dump_file.name}\n", encoding="utf-8")

            dry = run_script(["verify-checksum", str(dump_file), "--dry-run"])
            self.assertEqual(dry.returncode, 0, dry.stderr)
            self.assertIn("sha256sum", dry.stdout)

            ok = run_script(["verify-checksum", str(dump_file)])
            self.assertEqual(ok.returncode, 0, ok.stderr)

            # Control: tampering a single byte must fail verification.
            dump_file.write_bytes(payload + b"X")
            tampered = run_script(["verify-checksum", str(dump_file)])
            self.assertNotEqual(tampered.returncode, 0, "Tampered dump must fail SHA-256 verification")

    def test_verify_ledger_dry_run_requires_token_and_targets_admin_verify_route(self):
        missing = run_script(["verify-ledger", "--dry-run"], drop_keys=("SCAFFOLDRY_TOKEN",))
        self.assertNotEqual(missing.returncode, 0, "verify-ledger must fail when SCAFFOLDRY_TOKEN is unset")
        self.assertIn("SCAFFOLDRY_TOKEN", missing.stderr)

        token = "SYNTHETIC_ADMIN_TOKEN_7788"
        ok = run_script(
            ["verify-ledger", "--dry-run"],
            env_overrides={
                "SCAFFOLDRY_API_URL": "http://127.0.0.1:8080",
                "SCAFFOLDRY_TOKEN": token,
            },
        )
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertIn("POST", ok.stdout)
        self.assertIn("/api/v1/admin/ledger/verify", ok.stdout)
        self.assertNotIn(token, ok.stdout + ok.stderr)

    def test_unknown_command_fails_cleanly(self):
        result = run_script(["unknown-mode"])
        self.assertNotEqual(result.returncode, 0)

    def test_script_contains_no_forbidden_patterns_or_hardcoded_secrets(self):
        content = SCRIPT.read_text(encoding="utf-8")
        for pattern in FORBIDDEN_PATTERNS:
            self.assertNotIn(pattern, content, f"Forbidden pattern '{pattern}' found in {SCRIPT}")
        for regex in SECRET_PATTERNS:
            self.assertIsNone(regex.search(content), f"Possible hardcoded secret matched {regex.pattern} in {SCRIPT}")


if __name__ == "__main__":
    unittest.main()
