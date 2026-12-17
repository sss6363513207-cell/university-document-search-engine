#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
node --test "$ROOT/engines/engine-2-search-retrieval/tests/"*.test.mjs "$ROOT/engines/engine-3-persistent-index/tests/"*.test.mjs
node "$ROOT/scripts/core-smoke.mjs"
python3 -m unittest discover -s "$ROOT/engines/engine-1-document-processing" -p 'test_*.py'
while IFS= read -r filename; do node --check "$filename"; done < <(find "$ROOT/engines" -name '*.mjs' -type f)
printf '\nCore checks passed. Frontend build and PostgreSQL integration require dependencies and a running database.\n'
