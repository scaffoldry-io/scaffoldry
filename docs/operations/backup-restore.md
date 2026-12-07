# PostgreSQL backup and restore

PostgreSQL holds every institutional record, configuration setting, and the SHA-256 `governance_ledger`. This runbook shows how to take a verified logical backup, restore it into a clean database, verify the ledger hash chain, and record a measured recovery drill.

## What to back up and what to keep separate

- **PostgreSQL database**: Contains all tables, records, app manifests, and `governance_ledger`.
- **Files directory (`SCAFFOLDRY_FILES_DIR`)**: If file uploads are enabled, copy this directory **after** `pg_dump` finishes. Blobs are written before their database references commit, so copying the directory second ensures every referenced blob is present.
- **Master key (`SCAFFOLDRY_MASTER_KEY_FILE`)**: Never store the secrets master key inside the database backup archive. Keep the master key in separate custody as described in [master-key.md](master-key.md).

## Take a logical backup

Set `DATABASE_URL` in your shell environment. Never write database passwords into scripts or commit them to Git.

1. Preview the backup commands first:

```sh
export DATABASE_URL="postgres://operator@db.internal:5432/scaffoldry"
scripts/ops/backup-restore.sh backup /var/backups/scaffoldry/scaffoldry-2026-12-07.dump --dry-run
```

2. Run the custom-format dump and create the SHA-256 sidecar checksum:

```sh
scripts/ops/backup-restore.sh backup /var/backups/scaffoldry/scaffoldry-2026-12-07.dump
```

The script runs `pg_dump --format=custom --no-owner --no-privileges` and writes `/var/backups/scaffoldry/scaffoldry-2026-12-07.dump.sha256`.

3. Verify the checksum before moving the file off-machine:

```sh
scripts/ops/backup-restore.sh verify-checksum /var/backups/scaffoldry/scaffoldry-2026-12-07.dump
```

## Encrypt, upload, and retain backups

- **Encrypt before upload**: Encrypt the dump archive and any `SCAFFOLDRY_FILES_DIR` archive before copying them to off-machine object storage (for example, using `age` or institutional KMS-backed GPG). Store the `.sha256` checksum alongside the encrypted artifact so operators can verify the decrypted dump before restoring.
- **Restrict local permissions**: Keep local staging directories readable only by the backup service account (`chmod 700`).
- **Set retention by policy**: Keep daily backups for at least 30 days and monthly snapshots for at least 12 months, or longer when required by institutional records policy or an active legal hold.
- **Test restores on a schedule**: A backup you have not restored is unverified. Run a restore drill into a clean target database at least once before a pilot and once per quarter afterward.

## Restore into a clean target database

Never restore directly over a live production database. Always restore into a newly created empty database and switch traffic only after verification passes.

1. Decrypt the backup archive into a clean local directory and check its SHA-256 digest:

```sh
scripts/ops/backup-restore.sh verify-checksum /var/backups/scaffoldry/scaffoldry-2026-12-07.dump
```

2. Create a clean target PostgreSQL database (for example `scaffoldry_restore`) and point `DATABASE_URL` to it:

```sh
createdb scaffoldry_restore
export DATABASE_URL="postgres://operator@db.internal:5432/scaffoldry_restore"
```

3. Preview the restore command, then run it:

```sh
scripts/ops/backup-restore.sh restore /var/backups/scaffoldry/scaffoldry-2026-12-07.dump --dry-run
scripts/ops/backup-restore.sh restore /var/backups/scaffoldry/scaffoldry-2026-12-07.dump
```

The script verifies the `.sha256` sidecar file if present and runs `pg_restore --format=custom --no-owner --no-privileges --exit-on-error`.

4. If your deployment stores attachments or secrets, restore `SCAFFOLDRY_FILES_DIR` and mount the matching `SCAFFOLDRY_MASTER_KEY_FILE`.

5. Start `scaffoldry-server` against the restored `DATABASE_URL` and check readiness:

```sh
curl --fail --silent --show-error http://127.0.0.1:8080/readyz
```

Confirm the response is `{"status":"ready"}`.

## Verify `governance_ledger` hash-chain integrity

After the server reports ready, verify the entire cryptographic SHA-256 chain from genesis through the head block.

1. Set a Platform Admin or compliance bearer token in `SCAFFOLDRY_TOKEN` and run the verification helper:

```sh
export SCAFFOLDRY_API_URL="http://127.0.0.1:8080"
export SCAFFOLDRY_TOKEN="<platform-admin-or-compliance-token>"
scripts/ops/backup-restore.sh verify-ledger
```

This command calls `POST /api/v1/admin/ledger/verify`, which walks every row of `governance_ledger` and returns:

```json
{
  "valid": true,
  "entries": 1240,
  "head_hash": "<sha256-hex>",
  "first_bad_sequence": null,
  "detail": null
}
```

The server also exposes `POST /api/v1/governance/ledger/verify`, which walks the chain and returns `"verified": true`, `total_entries`, and `head_hash`.

2. Confirm three facts before signing off the restore:
   - `"valid"` is `true` and `"first_bad_sequence"` is `null`.
   - `entries` matches the pre-backup ledger entry count.
   - `head_hash` matches the last recorded pre-backup `head_hash`.

## Measure and record RTO and RPO

This repository does not ship synthetic Recovery Time Objective (RTO) or Recovery Point Objective (RPO) numbers. Run a real drill on your pilot hardware and record the measured results before entering a pilot.

- **RPO (maximum data loss window)**: Measure the elapsed time between your scheduled backup timestamp and the simulated failure timestamp. Daily backups give an RPO of up to 24 hours.
- **RTO (time to restore service)**: Start a stopwatch when `createdb` begins. Stop the stopwatch only after `GET /readyz` returns `ready` and `POST /api/v1/admin/ledger/verify` returns `"valid": true`.

Record each drill in your institution's operational log using this table:

| Drill date (UTC) | Operator | Dump size | Archive SHA-256 (first 12 hex) | Measured RPO | Measured RTO | Ledger entries | Ledger `head_hash` (first 12 hex) | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| YYYY-MM-DD | name | MB | `000000000000` | e.g. 24h | e.g. 4m 18s | `0` | `000000000000` | Pass / Fail |
