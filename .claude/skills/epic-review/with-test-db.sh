#!/usr/bin/env bash
# epic-review: run a database command against the test environment that is
# explicitly allowed for an epic in .claude/epic-review.local.json.
#
# Usage:
#   bash with-test-db.sh <main-repo-root> <epic-id> --check-only
#   bash with-test-db.sh <main-repo-root> <epic-id> -- <command> [args...]
#
# The command runs with DB_URL, TEST_WORKDIR, TEST_PROJECT_ID, TEST_DB_PORT and
# TEST_ENV_NAME exported. Nothing is printed except non-secret identity facts.
# No start, stop, reset, seed or migration is ever run here.
# Reads and writes nothing in the Git index or tracked files.

set -uo pipefail

fail() { echo "BLOCKED: $1" >&2; exit 3; }

[ "$#" -ge 3 ] || fail "usage: with-test-db.sh <main-root> <epic-id> --check-only | -- <command...>"
MAIN_ROOT="$1"; EPIC="$2"; shift 2
CONFIG="$MAIN_ROOT/.claude/epic-review.local.json"
[ -f "$CONFIG" ] || fail "локальна конфігурація не знайдена: тестове середовище не визначено"

# 1. Read the explicitly allowed environment for this epic (no fallback).
read -r ENV_NAME WORKDIR_REL PROJECT_ID DB_PORT < <(node -e '
  const c = require(process.argv[1]);
  const e = c.epics?.[process.argv[2]]?.testEnvironment;
  if (!e) process.exit(4);
  console.log([e.name, e.workdir, e.projectId, e.dbPort].join(" "));
' "$CONFIG" "$EPIC" 2>/dev/null) || fail "для епіку $EPIC тестове середовище не визначено (немає запису в $CONFIG)"

[ -n "$ENV_NAME" ] && [ -n "$PROJECT_ID" ] && [ -n "$DB_PORT" ] && [ -n "$WORKDIR_REL" ] || fail "неповний запис тестового середовища для $EPIC"

WORKDIR="$(cd "$MAIN_ROOT/$WORKDIR_REL" 2>/dev/null && pwd)" || fail "workdir $WORKDIR_REL не існує"

# 2. Config of the workdir must name the same project and the same DB port.
CFG_FILE="$WORKDIR/supabase/config.toml"
[ -f "$CFG_FILE" ] || fail "немає supabase/config.toml у workdir"
CFG_PROJECT="$(sed -n 's/^project_id[[:space:]]*=[[:space:]]*"\(.*\)"/\1/p' "$CFG_FILE" | head -1)"
CFG_PORT="$(awk '/^\[db\]/{d=1;next} /^\[/{d=0} d && /^port[[:space:]]*=/{gsub(/[^0-9]/,"",$0); print; exit}' "$CFG_FILE")"
[ "$CFG_PROJECT" = "$PROJECT_ID" ] || fail "project_id у workdir ($CFG_PROJECT) не збігається з дозволеним ($PROJECT_ID)"
[ "$CFG_PORT" = "$DB_PORT" ] || fail "[db] port у workdir ($CFG_PORT) не збігається з дозволеним ($DB_PORT)"

# 3. The DB container of this project must be running and publish the port.
#    Internal PostgreSQL port (5432) is not compared: only the published host port matters.
CONTAINER="supabase_db_$PROJECT_ID"
PUBLISHED="$(docker ps --filter "name=^${CONTAINER}$" --format '{{.Ports}}' 2>/dev/null)"
[ -n "$PUBLISHED" ] || fail "контейнер $CONTAINER не запущений (не запускаю автоматично)"
case "$PUBLISHED" in
  *":$DB_PORT->"*) ;;
  *) fail "контейнер $CONTAINER не публікує порт $DB_PORT" ;;
esac

# 4. Ask the CLI for the connection string of this workdir. Never print it.
TMP_DIR="${TMPDIR:-/tmp}"
STATUS_OUT="$(mktemp "$TMP_DIR/epic-review-status.XXXXXX")"
STATUS_ERR="$(mktemp "$TMP_DIR/epic-review-status-err.XXXXXX")"
trap 'rm -f "$STATUS_OUT" "$STATUS_ERR"' EXIT
if ! supabase status -o env --workdir "$WORKDIR" >"$STATUS_OUT" 2>"$STATUS_ERR"; then
  sed -E 's#(postgres(ql)?://)[^@[:space:]]*@#\1***@#g' "$STATUS_ERR" | tail -3 >&2
  fail "supabase status не вдалося виконати для workdir (стек не запущений або CLI недоступний)"
fi
DB_URL="$(sed -n 's/^DB_URL="\{0,1\}\(.*[^"]\)"\{0,1\}$/\1/p' "$STATUS_OUT" | head -1)"
if [ -z "$DB_URL" ]; then
  KEYS="$(cut -d= -f1 "$STATUS_OUT" | tr '\n' ' ')"
  fail "у виводі supabase status -o env немає DB_URL (ключі: $KEYS)"
fi

# 5. The URL must be local and point at the allowed published port.
URL_HOST="$(printf '%s' "$DB_URL" | sed -E 's#^[a-z]+://([^@]*@)?([^:/]+).*#\2#')"
URL_PORT="$(printf '%s' "$DB_URL" | sed -E 's#^[a-z]+://([^@]*@)?[^:/]+:([0-9]+).*#\2#')"
case "$URL_HOST" in localhost|127.0.0.1|::1) ;; *) fail "DB_URL не локальний (host: $URL_HOST)" ;; esac
[ "$URL_PORT" = "$DB_PORT" ] || fail "порт DB_URL ($URL_PORT) не збігається з дозволеним ($DB_PORT)"

export DB_URL TEST_ENV_NAME="$ENV_NAME" TEST_WORKDIR="$WORKDIR" TEST_PROJECT_ID="$PROJECT_ID" TEST_DB_PORT="$DB_PORT"
echo "TARGET OK: env=$ENV_NAME project=$PROJECT_ID port=$DB_PORT container=$CONTAINER" >&2

[ "${1:-}" = "--check-only" ] && exit 0
[ "${1:-}" = "--" ] || fail "очікувався розділювач -- перед командою"
shift
[ "$#" -gt 0 ] || fail "команда не вказана"
exec "$@"
