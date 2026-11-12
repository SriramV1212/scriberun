#!/usr/bin/env bash
# End-to-end check: a real Claude Code session in a DISPOSABLE repository calls the ScribeRun
# `record_run` MCP tool, and the report is persisted by the API and visible in the dashboard.
#
# Prerequisites: `docker compose up -d --build`, `uv sync --all-extras`, and `claude` logged in.
# Uses a temporary repository (never one of your projects). This makes one short, real Claude
# Code request, which counts against your Claude usage.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API_URL="${SCRIBERUN_API_URL:-http://127.0.0.1:8000}"
PYTHON="$ROOT/.venv/bin/python"

fail() { echo "FAIL: $*" >&2; exit 1; }

[ -x "$PYTHON" ] || fail "missing $PYTHON (run: uv sync --all-extras)"
command -v claude >/dev/null || fail "claude CLI not found on PATH"
curl -fsS "$API_URL/api/health" >/dev/null || fail "ScribeRun API not healthy at $API_URL (run: docker compose up -d --build)"

REPO="$(mktemp -d "${TMPDIR:-/tmp}/scriberun-sample.XXXXXX")"
echo "Disposable repository: $REPO"
cd "$REPO"
git init -q
cat > greeter.py <<'PY'
def greet(name):
    return "Hello, " + name + "!"
PY
cat > test_greeter.py <<'PY'
from greeter import greet

def test_greet():
    assert greet("Ada") == "Hello, Ada!"
PY
git add -A
git -c user.name=sample -c user.email=sample@example.invalid commit -q -m "sample repo"

# Repository-scoped MCP registration for the sample repo (Phase 2 automates this with `init`).
"$PYTHON" - "$PYTHON" "$API_URL" > .mcp.json <<'PY'
import json, sys
python, api_url = sys.argv[1:3]
print(json.dumps({"mcpServers": {"scriberun": {
    "command": python,
    "args": ["-m", "scriberun.adapter"],
    "env": {"SCRIBERUN_API_URL": api_url},
}}}, indent=2))
PY

RUN_ID="$(uuidgen | tr '[:upper:]' '[:lower:]')"
echo "Run id: $RUN_ID"

PROMPT="Edit greeter.py so greet() raises ValueError when name is empty or only whitespace. \
Do not run any commands; just make the edit. Then, as your final step, call the \
record_run MCP tool from the scriberun server with run_id \"$RUN_ID\" and a report whose \
report.run_id is the same value. Report only what you actually did: you did not run tests, \
so list no verification entries as passed. Use 'unknown' or an uncertainty note for anything \
you could not observe."

echo "Running Claude Code (non-interactive)..."
claude -p "$PROMPT" \
  --strict-mcp-config --mcp-config "$REPO/.mcp.json" \
  --allowedTools "mcp__scriberun__record_run" "Read" "Edit" \
  --permission-mode dontAsk \
  --max-turns 12 \
  --output-format json > "$REPO/claude-output.json" || fail "claude exited non-zero (see $REPO/claude-output.json)"

echo "Checking the API for the saved report..."
"$PYTHON" - "$API_URL" "$RUN_ID" "$REPO" <<'PY'
import json, sys, urllib.request, urllib.error

api, run_id, repo = sys.argv[1:4]
try:
    with urllib.request.urlopen(f"{api}/api/runs/{run_id}", timeout=5) as r:
        run = json.load(r)
except urllib.error.HTTPError as e:
    sys.exit(f"FAIL: run {run_id} not found in API (HTTP {e.code}); Claude may not have called record_run. See {repo}/claude-output.json")

report = run["report"]
if report is None:
    sys.exit("FAIL: run exists but has no report")
print("repository :", run["repository"]["name"], "->", run["repository"]["path"])
print("task_status:", report["task_status"], "(agent-reported)")
print("summary    :", report["summary"])
print("behavior_changes:", len(report["behavior_changes"]), "| nodes:", len(report["nodes"]),
      "| verification:", [v["outcome"] for v in report["verification"]])
print(f"\nPASS: report persisted. Open {api}/#/runs/{run_id}")
PY

echo "Edited file (diff against the sample commit):"
git --no-pager diff --stat
echo "Sample repo kept at $REPO (delete it when done)."
