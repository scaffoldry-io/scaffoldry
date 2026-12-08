#!/usr/bin/env bash
set -euo pipefail

# Scaffoldry PostgreSQL logical backup, restore, checksum, and ledger check.
# Reads DATABASE_URL, SCAFFOLDRY_API_URL, and SCAFFOLDRY_TOKEN from the environment.
# Never stores credentials in this script.

usage() {
  cat <<'EOF'
Usage:
  scripts/ops/backup-restore.sh [--dry-run] <command> [arguments]

Commands:
  backup <output_file>                      Run pg_dump --format=custom and write <output_file>.sha256
  restore <input_file>                      Verify sidecar checksum if present and run pg_restore into DATABASE_URL
  verify-checksum <dump_file> [sha_file]    Verify a dump archive against its SHA-256 checksum file
  verify-ledger                             Call POST /api/v1/admin/ledger/verify on a running Scaffoldry server

Options:
  --dry-run                                 Print the planned commands without running them or writing files
  -h, --help                                Show this help text

Environment variables:
  DATABASE_URL                              PostgreSQL connection string for backup and restore
  SCAFFOLDRY_API_URL                        Base URL of the running server (default: http://127.0.0.1:8080)
  SCAFFOLDRY_TOKEN                          Platform Admin or compliance bearer token for verify-ledger
EOF
}

die() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command not found in PATH: $1"
}

require_env() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    die "Environment variable $name must be set."
  fi
}

DRY_RUN=0
POSITIONAL=()

for arg in "$@"; do
  case "$arg" in
    --dry-run)
      DRY_RUN=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      POSITIONAL+=("$arg")
      ;;
  esac
done

if [[ ${#POSITIONAL[@]} -eq 0 ]]; then
  usage >&2
  exit 1
fi

COMMAND="${POSITIONAL[0]}"
ARGS=("${POSITIONAL[@]:1}")

cmd_backup() {
  if [[ ${#ARGS[@]} -ne 1 ]]; then
    die "Usage: backup-restore.sh [--dry-run] backup <output_file>"
  fi
  require_env "DATABASE_URL"

  local output_file="${ARGS[0]}"
  local checksum_file="${output_file}.sha256"
  local out_dir
  local out_base
  out_dir="$(dirname "$output_file")"
  out_base="$(basename "$output_file")"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] mkdir -p %q\n' "$out_dir"
    printf '[dry-run] pg_dump --format=custom --no-owner --no-privileges --file=%q "$DATABASE_URL"\n' "$output_file"
    printf '[dry-run] (cd %q && sha256sum %q) > %q\n' "$out_dir" "$out_base" "$checksum_file"
    return 0
  fi

  require_cmd pg_dump
  require_cmd sha256sum

  mkdir -p "$out_dir"
  pg_dump \
    --format=custom \
    --no-owner \
    --no-privileges \
    --file="$output_file" \
    "$DATABASE_URL"

  (
    cd "$out_dir"
    sha256sum "$out_base"
  ) > "$checksum_file"

  printf 'Backup written: %s\n' "$output_file"
  printf 'Checksum written: %s\n' "$checksum_file"
}

cmd_verify_checksum() {
  if [[ ${#ARGS[@]} -lt 1 || ${#ARGS[@]} -gt 2 ]]; then
    die "Usage: backup-restore.sh [--dry-run] verify-checksum <dump_file> [checksum_file]"
  fi

  local dump_file="${ARGS[0]}"
  local checksum_file="${ARGS[1]:-${dump_file}.sha256}"
  local dump_dir
  dump_dir="$(dirname "$dump_file")"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] (cd %q && sha256sum --check %q)\n' "$dump_dir" "$checksum_file"
    return 0
  fi

  require_cmd sha256sum
  [[ -f "$dump_file" ]] || die "Dump file not found: $dump_file"
  [[ -f "$checksum_file" ]] || die "Checksum file not found: $checksum_file"

  local abs_checksum
  abs_checksum="$(cd "$(dirname "$checksum_file")" && pwd)/$(basename "$checksum_file")"

  (
    cd "$dump_dir"
    sha256sum --check "$abs_checksum"
  )
}

cmd_restore() {
  if [[ ${#ARGS[@]} -ne 1 ]]; then
    die "Usage: backup-restore.sh [--dry-run] restore <input_file>"
  fi
  require_env "DATABASE_URL"

  local input_file="${ARGS[0]}"
  local checksum_file="${input_file}.sha256"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    if [[ -f "$checksum_file" ]]; then
      printf '[dry-run] verify-checksum %q %q\n' "$input_file" "$checksum_file"
    fi
    printf '[dry-run] pg_restore --format=custom --no-owner --no-privileges --exit-on-error --dbname="$DATABASE_URL" %q\n' "$input_file"
    return 0
  fi

  require_cmd pg_restore
  [[ -f "$input_file" ]] || die "Dump file not found: $input_file"

  if [[ -f "$checksum_file" ]]; then
    ARGS=("$input_file" "$checksum_file")
    cmd_verify_checksum
  fi

  pg_restore \
    --format=custom \
    --no-owner \
    --no-privileges \
    --exit-on-error \
    --dbname="$DATABASE_URL" \
    "$input_file"

  printf 'Restore completed into target database.\n'
  printf 'Next: start scaffoldry-server against the target database and run verify-ledger.\n'
}

cmd_verify_ledger() {
  if [[ ${#ARGS[@]} -ne 0 ]]; then
    die "Usage: backup-restore.sh [--dry-run] verify-ledger"
  fi
  require_env "SCAFFOLDRY_TOKEN"

  local base_url="${SCAFFOLDRY_API_URL:-http://127.0.0.1:8080}"
  local verify_url="${base_url%/}/api/v1/admin/ledger/verify"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[dry-run] curl --fail --silent --show-error -X POST -H "Authorization: Bearer $SCAFFOLDRY_TOKEN" %q\n' "$verify_url"
    return 0
  fi

  require_cmd curl
  local response
  response="$(curl \
    --fail \
    --silent \
    --show-error \
    -X POST \
    -H "Authorization: Bearer ${SCAFFOLDRY_TOKEN}" \
    "$verify_url")"

  printf '%s\n' "$response"
  if ! printf '%s' "$response" | grep -Eq '(^|[,{[:space:]])"valid"[[:space:]]*:[[:space:]]*true'; then
    die "Governance ledger verification reported an invalid chain."
  fi
}

case "$COMMAND" in
  backup)
    cmd_backup
    ;;
  restore)
    cmd_restore
    ;;
  verify-checksum)
    cmd_verify_checksum
    ;;
  verify-ledger)
    cmd_verify_ledger
    ;;
  *)
    die "Unknown command: $COMMAND. Run with --help for usage."
    ;;
esac
