from __future__ import annotations

import json
import re
import subprocess
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from mcp import Client
from mcp.server.mcpserver.exceptions import ToolError  # noqa: F401  (documents error type)

from conftest import make_report
from scriberun.adapter import INSTRUCTIONS, build_server, detect_repository, resolve_api_url
from scriberun.schemas import RepositoryRef, RunReport

pytestmark = pytest.mark.anyio

REPO = RepositoryRef(path="/work/sample-repo", name="sample-repo")


class FakeResponse:
    def __init__(self, status_code: int, payload: Any = None) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self) -> Any:
        if self._payload is None:
            raise ValueError("no json")
        return self._payload


@pytest.fixture
def posted(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    def fake_post(url: str, **kwargs: Any) -> FakeResponse:
        calls.append({"url": url, **kwargs})
        return FakeResponse(200, {"status": "created"})

    monkeypatch.setattr(httpx, "post", fake_post)
    # The informational coverage check reads the run's files; by default there is no such run.
    monkeypatch.setattr(httpx, "get", lambda *_, **__: FakeResponse(404))
    return calls


def observed_files(monkeypatch: pytest.MonkeyPatch, listing: dict[str, Any] | Exception) -> None:
    def fake_get(url: str, **_: Any) -> FakeResponse:
        assert url.endswith("/files")
        if isinstance(listing, Exception):
            raise listing
        return FakeResponse(200, listing)

    monkeypatch.setattr(httpx, "get", fake_get)


def listing_of(*paths: str, truncated: bool = False) -> dict[str, Any]:
    return {
        "files": [{"path": p} for p in paths],
        "total_changed": len(paths),
        "truncated": truncated,
        "taken_at": "2026-12-06T00:00:00Z",
    }


async def call_record_run(arguments: dict[str, Any]) -> tuple[bool, str]:
    server = build_server("http://127.0.0.1:8000", REPO)
    async with Client(server) as client:
        result = await client.call_tool("record_run", arguments)
    text = "".join(getattr(c, "text", "") for c in result.content)
    return bool(result.is_error), text


@pytest.mark.parametrize(
    "url",
    ["http://example.com:8000", "http://192.168.1.5:8000", "file:///etc/passwd", "ftp://localhost"],
)
def test_api_url_must_be_loopback(url: str) -> None:
    with pytest.raises(ValueError, match="loopback"):
        resolve_api_url(url)


@pytest.mark.parametrize(
    "url", ["http://127.0.0.1:8000/", "http://localhost:9000", "http://[::1]:8000"]
)
def test_loopback_api_urls_accepted(url: str) -> None:
    assert resolve_api_url(url) == url.rstrip("/")


def test_api_url_defaults_and_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SCRIBERUN_API_URL", raising=False)
    assert resolve_api_url() == "http://127.0.0.1:8000"
    monkeypatch.setenv("SCRIBERUN_API_URL", "http://localhost:9001")
    assert resolve_api_url() == "http://localhost:9001"


def test_detect_repository_uses_git_toplevel(tmp_path: Path) -> None:
    repo = tmp_path / "my-project"
    (repo / "src" / "deep").mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    found = detect_repository(repo / "src" / "deep")
    assert found.path == str(repo.resolve())
    assert found.name == "my-project"


def test_detect_repository_falls_back_to_directory(tmp_path: Path) -> None:
    plain = tmp_path / "not-a-repo"
    plain.mkdir()
    found = detect_repository(plain)
    assert found.path == str(plain.resolve()) and found.name == "not-a-repo"


def test_detect_repository_prefers_claude_project_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = tmp_path / "from-env"
    project.mkdir()
    monkeypatch.setenv("CLAUDE_PROJECT_DIR", str(project))
    assert detect_repository().name == "from-env"


async def test_record_run_posts_report_and_repository(posted: list[dict[str, Any]]) -> None:
    run_id = str(uuid.uuid4())
    is_error, text = await call_record_run({"run_id": run_id, "report": make_report(run_id)})
    assert not is_error, text
    assert "created" in text and run_id in text
    assert len(posted) == 1 and posted[0]["url"] == "http://127.0.0.1:8000/api/reports"
    import json

    body = json.loads(posted[0]["content"])
    assert body["repository"] == {"path": "/work/sample-repo", "name": "sample-repo"}
    assert body["report"]["run_id"] == run_id


async def test_tool_input_schema_exposes_report_shape() -> None:
    async with Client(build_server("http://127.0.0.1:8000", REPO)) as client:
        tools = (await client.list_tools()).tools
    assert sorted(t.name for t in tools) == ["get_run_changes", "record_run"]
    schema = next(t for t in tools if t.name == "record_run").input_schema
    assert set(schema["required"]) == {"run_id", "report"}
    assert "task_status" in str(schema)
    # Version 2 fields are offered to the model, and none of them is required.
    report_schema = schema["$defs"]["RunReport"]
    assert {"review_guide", "file_notes", "invariants"} <= set(report_schema["properties"])
    assert set(report_schema["required"]) == {"run_id", "task_status", "summary"}
    assert {"group", "relations"} <= set(schema["$defs"]["Node"]["properties"])
    # Fields replaced in version 3 are hidden from Claude (still accepted by the backend).
    assert "BehaviorChange" not in schema["$defs"] and "ReviewFocus" not in schema["$defs"]
    assert not {"behavior_changes", "schema_version"} & set(report_schema["properties"])
    assert "related_node_ids" not in schema["$defs"]["Node"]["properties"]
    assert "start_here" not in schema["$defs"]["ReviewGuide"]["properties"]
    assert "role" in schema["$defs"]["SourceRef"]["properties"]
    # File-level explanations: logic changes linked to the diff by snippets, not line numbers.
    assert {"directory_notes", "context_files"} <= set(report_schema["properties"])
    file_note = schema["$defs"]["FileNote"]
    assert {"significance", "why", "logic_changes", "related", "review"} <= set(
        file_note["properties"]
    )
    assert set(file_note["required"]) == {"path", "role"}
    logic = schema["$defs"]["LogicChange"]
    assert set(logic["required"]) == {"title", "after"}
    assert not {"line", "lines", "line_number", "start_line"} & set(logic["properties"])
    assert "items" in schema["$defs"]["ReviewGuide"]["properties"]
    # Version 3: operations and impacts that share ids with nodes, all optional.
    assert {"operations", "impacts"} <= set(report_schema["properties"])
    operation = schema["$defs"]["Operation"]
    assert set(operation["required"]) == {"id", "title", "summary"}
    assert {"before", "after", "flow", "node_ids", "paths"} <= set(operation["properties"])
    assert {"kind", "data", "condition"} <= set(schema["$defs"]["Interaction"]["properties"])
    assert "status" in schema["$defs"]["Node"]["properties"]
    assert set(schema["$defs"]["Impact"]["required"]) == {"category", "summary"}


async def test_get_run_changes_schema_needs_only_the_run_id() -> None:
    async with Client(build_server("http://127.0.0.1:8000", REPO)) as client:
        tools = (await client.list_tools()).tools
    tool = next(t for t in tools if t.name == "get_run_changes")
    assert tool.input_schema["required"] == ["run_id"]
    assert set(tool.input_schema["properties"]) == {"run_id", "path", "part"}
    assert "optional" in (tool.description or "").lower()


# Claude Code cuts an MCP server's instructions (and tool descriptions) at 4,096 characters (v2.1.296
# and later) without telling anyone, so what comes after the cut never reaches Claude.
CLAUDE_CODE_LIMIT = 4096
INSTRUCTIONS_BUDGET = 3500


def reporting_guidance() -> str:
    """Everything Claude is told about the report: the instructions and every field description."""
    schema = json.dumps(RunReport.model_json_schema())
    descriptions = re.findall(r'"description": "((?:[^"\\]|\\.)*)"', schema)
    return " ".join([INSTRUCTIONS, *map(json.loads, (f'"{d}"' for d in descriptions))]).lower()


async def test_instructions_fit_what_claude_code_keeps() -> None:
    async with Client(build_server("http://127.0.0.1:8000", REPO)) as client:
        delivered = client.instructions
        tools = (await client.list_tools()).tools
    assert delivered == INSTRUCTIONS
    assert len(INSTRUCTIONS) <= INSTRUCTIONS_BUDGET < CLAUDE_CODE_LIMIT
    for tool in tools:
        assert len(tool.description or "") <= INSTRUCTIONS_BUDGET, tool.name
    # The sections the developer reads first come first, so a cut would take the least important.
    opening = INSTRUCTIONS[:900]
    for name in ("impacts", "review_guide.next_actions", "limitations", "file_notes"):
        assert name in opening, name


def test_instructions_say_what_the_file_does_without_overclaiming() -> None:
    guidance = reporting_guidance()
    for phrase in (
        "whatever this task changed in it",
        "must stay true if the edit is undone",
        "one specific sentence",
        "3 to 5 at most",
        "in backticks",
        "never invent names",
        "do not imply you know the rest",
        "do not read more of it just to write this",
    ):
        assert phrase in guidance, phrase


def test_instructions_state_the_reporting_principles() -> None:
    guidance = reporting_guidance()
    for phrase in (
        "significance, not by lines changed",
        "frontend versus backend",
        "frontend changes are not cosmetic",
        "authentication",
        "idempotency",
        "never drop a significant one",
        "one short line",
        "context_files",
        "call get_run_changes",
        "skip both when you already know your changes",
        "about six",
        "title and summary only",
        "analysis incomplete:",
        "one for every changed file, never only the important ones",
        "lightweight file list",
        "fetch a single diff only when you need it",
        "specific even for helpers",
        "depth follows technical significance, not file type",
        "give every note one",
        "the effect on behavior",
        "never 'improved error handling'",
        "never files that just share a change",
        "add them whenever such an interaction exists",
        "one item per distinct mechanism",
        "not one per file",
        "never a required action, deferred work or a failed check already in verification",
        "are not incomplete",
        "is a next action, never a limitation",
        "do not repeat it elsewhere",
        "no dashes or bullet characters",
        "say each thing once",
        "unchanged nodes",
        "failure path",
        "leave out when the title already says it",
        "only when you need them to explain significant behavior that spans several files",
        "one short technical point per line",
        "not a repeat of the summary",
        "not how it was built or what you ran",
        "most important first, one short sentence each",
        "short and specific beats complete",
        "every command in backticks",
        "about fifteen words",
        "only areas really affected, each linked to the files",
        "never commit, review or continue",
    ):
        assert phrase in guidance, phrase


async def test_invalid_report_is_a_tool_error_and_never_posted(
    posted: list[dict[str, Any]],
) -> None:
    run_id = str(uuid.uuid4())
    bad = make_report(run_id, task_status="nope")
    is_error, text = await call_record_run({"run_id": run_id, "report": bad})
    assert is_error and "task_status" in text
    assert posted == []


async def test_mismatched_run_ids_are_rejected(posted: list[dict[str, Any]]) -> None:
    report = make_report(uuid.uuid4())
    is_error, text = await call_record_run({"run_id": str(uuid.uuid4()), "report": report})
    assert is_error and "does not match" in text
    assert posted == []


async def test_unreachable_api_is_a_clear_tool_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_: Any, **__: Any) -> None:
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(httpx, "post", boom)
    run_id = str(uuid.uuid4())
    is_error, text = await call_record_run({"run_id": run_id, "report": make_report(run_id)})
    assert is_error and "not reachable" in text and "not saved" in text


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        (
            FakeResponse(
                422, {"detail": [{"loc": ["body", "report", "summary"], "msg": "too long"}]}
            ),
            "report.summary",
        ),
        (FakeResponse(409, {"detail": "x"}), "another repository"),
        (FakeResponse(500, None), "HTTP 500"),
    ],
)
async def test_api_errors_are_surfaced(
    monkeypatch: pytest.MonkeyPatch, response: FakeResponse, expected: str
) -> None:
    monkeypatch.setattr(httpx, "post", lambda *_, **__: response)
    run_id = str(uuid.uuid4())
    is_error, text = await call_record_run({"run_id": run_id, "report": make_report(run_id)})
    assert is_error and expected in text


# -- get_run_changes -----------------------------------------------------------------------------

RUN_ID = "11111111-1111-4111-8111-111111111111"
DIFF = "--- a/greeter.py\n+++ b/greeter.py\n@@ -1,2 +1,4 @@\n+    if not n:\n"


def run_detail(**fields: Any) -> dict[str, Any]:
    return {
        "run_id": RUN_ID,
        "state": "stopped",
        "repository": {"id": "x", "name": "sample-repo", "path": REPO.path},
        "prompt": "SECRET PROMPT",
        **fields,
    }


FILES = {
    "files": [
        {
            "path": "greeter.py",
            "change_type": "modified",
            "content": "text",
            "additions": 2,
            "deletions": 0,
            "diff_truncated": False,
            "has_diff": True,
            "updated_at": "2026-12-04T10:00:00Z",
        },
        {
            "path": "logo.png",
            "change_type": "added",
            "content": "binary",
            "additions": 0,
            "deletions": 0,
            "diff_truncated": False,
            "has_diff": False,
            "updated_at": "2026-12-04T10:00:00Z",
        },
    ],
    "total_changed": 2,
    "truncated": False,
    "taken_at": "2026-12-04T10:00:00Z",
}


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """A fake read API: maps URL paths (and the path query) to responses, records requests."""
    state: dict[str, Any] = {
        "run": run_detail(),
        "files": FILES,
        "diffs": {"greeter.py": {**FILES["files"][0], "diff": DIFF}},
        "requests": [],
    }

    def fake_get(url: str, params: dict[str, str] | None = None, **_: Any) -> FakeResponse:
        path = url.removeprefix("http://127.0.0.1:8000")
        state["requests"].append((path, params))
        if path == f"/api/runs/{RUN_ID}":
            return FakeResponse(200, state["run"]) if state["run"] else FakeResponse(404, {})
        if path == f"/api/runs/{RUN_ID}/files":
            return FakeResponse(200, state["files"])
        if path == f"/api/runs/{RUN_ID}/files/diff":
            found = state["diffs"].get((params or {}).get("path"))
            return FakeResponse(200, found) if found else FakeResponse(404, {})
        return FakeResponse(404, {})

    monkeypatch.setattr(httpx, "get", fake_get)
    return state


async def call_changes(arguments: dict[str, Any]) -> tuple[bool, str]:
    async with Client(build_server("http://127.0.0.1:8000", REPO)) as client:
        result = await client.call_tool("get_run_changes", arguments)
    return bool(result.is_error), "".join(getattr(c, "text", "") for c in result.content)


async def test_without_a_path_it_lists_files_without_diffs(api: dict[str, Any]) -> None:
    is_error, text = await call_changes({"run_id": RUN_ID})
    assert not is_error, text
    assert "M greeter.py +2 -0" in text
    assert "A logo.png +0 -0 [binary file, no diff]" in text
    assert "if not n" not in text, "no diff text in the list"
    assert "SECRET PROMPT" not in text
    assert [p for p, _ in api["requests"]] == [f"/api/runs/{RUN_ID}", f"/api/runs/{RUN_ID}/files"]


async def test_with_a_path_it_returns_that_files_diff(api: dict[str, Any]) -> None:
    is_error, text = await call_changes({"run_id": RUN_ID, "path": "greeter.py"})
    assert not is_error, text
    assert text.startswith("greeter.py: modified, +2 -0.")
    assert "+    if not n:" in text
    assert api["requests"][-1] == (f"/api/runs/{RUN_ID}/files/diff", {"path": "greeter.py"})


async def test_large_diffs_are_read_part_by_part(api: dict[str, Any]) -> None:
    body = "".join(f"+line {i} {'x' * 80}\n" for i in range(1500))
    api["diffs"]["greeter.py"]["diff"] = "@@ -1 +1,1500 @@\n" + body
    _, first = await call_changes({"run_id": RUN_ID, "path": "greeter.py"})
    assert "Part 1 of 4." in first and "part=2" in first
    assert len(first.encode()) < 41_000
    _, second = await call_changes({"run_id": RUN_ID, "path": "greeter.py", "part": 2})
    assert "Part 2 of 4." in second and "(continuing @@ -1 +1,1500 @@)" in second
    is_error, text = await call_changes({"run_id": RUN_ID, "path": "greeter.py", "part": 5})
    assert is_error and "has 4 part(s)" in text


async def test_a_file_without_a_captured_diff_says_why(api: dict[str, Any]) -> None:
    api["diffs"]["logo.png"] = {**FILES["files"][1], "diff": None}
    is_error, text = await call_changes({"run_id": RUN_ID, "path": "logo.png"})
    assert not is_error
    assert "No diff is available: binary file, no diff." in text


async def test_a_path_outside_the_observed_changes_is_an_error(api: dict[str, Any]) -> None:
    is_error, text = await call_changes({"run_id": RUN_ID, "path": "other.py"})
    assert is_error and "not among the observed changed files" in text


@pytest.mark.parametrize("path", ["/etc/passwd", "../secrets.txt", "~/x"])
async def test_paths_must_be_repository_relative(api: dict[str, Any], path: str) -> None:
    is_error, _ = await call_changes({"run_id": RUN_ID, "path": path})
    assert is_error
    assert not any(p.endswith("/files/diff") for p, _ in api["requests"]), "never looked up"


async def test_an_unknown_run_is_an_error(api: dict[str, Any]) -> None:
    api["run"] = None
    is_error, text = await call_changes({"run_id": RUN_ID})
    assert is_error and "has no run" in text


async def test_a_run_of_another_repository_is_never_read(api: dict[str, Any]) -> None:
    api["run"] = run_detail(repository={"id": "y", "name": "other", "path": "/work/other"})
    for arguments in ({"run_id": RUN_ID}, {"run_id": RUN_ID, "path": "greeter.py"}):
        is_error, text = await call_changes(arguments)
        assert is_error and "another repository" in text
    assert [p for p, _ in api["requests"]] == [f"/api/runs/{RUN_ID}"] * 2, "no files fetched"


async def test_earlier_runs_of_the_same_repository_can_be_read(api: dict[str, Any]) -> None:
    api["run"] = run_detail(state="stopped")
    is_error, text = await call_changes({"run_id": RUN_ID})
    assert not is_error and "Final capture at" in text


async def test_an_unreachable_api_is_a_clear_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_: Any, **__: Any) -> None:
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(httpx, "get", boom)
    is_error, text = await call_changes({"run_id": RUN_ID})
    assert is_error and "not reachable" in text


async def test_an_api_error_is_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(httpx, "get", lambda *_, **__: FakeResponse(500, None))
    is_error, text = await call_changes({"run_id": RUN_ID})
    assert is_error and "HTTP 500" in text


# -- informational coverage note (interrupted and resumed work) -----------------------------------


def report_explaining(run_id: str, *paths: str) -> dict[str, Any]:
    return make_report(run_id, file_notes=[{"path": p, "role": f"What {p} does."} for p in paths])


async def test_matching_files_add_no_note(
    posted: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id = str(uuid.uuid4())
    observed_files(monkeypatch, listing_of("a.py", "b.py"))
    is_error, text = await call_record_run(
        {"run_id": run_id, "report": report_explaining(run_id, "a.py", "b.py")}
    )
    assert not is_error and text == f"ScribeRun report created for run {run_id}."


async def test_resumed_work_is_saved_and_the_difference_is_only_reported(
    posted: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """A run that continues an interrupted one may explain files changed under the earlier prompt."""
    run_id = str(uuid.uuid4())
    observed_files(monkeypatch, listing_of("a.py", "new.py"))
    is_error, text = await call_record_run(
        {"run_id": run_id, "report": report_explaining(run_id, "a.py", "earlier.py")}
    )
    assert not is_error, "a discrepancy never rejects the report"
    assert len(posted) == 1
    assert "nothing was rejected" in text
    assert "1 explained file(s) have no change observed in this run so far: earlier.py" in text
    assert "1 observed changed file(s) have no file note: new.py" in text
    assert "final snapshot when the session stops" in text


async def test_long_lists_are_shortened(
    posted: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id = str(uuid.uuid4())
    observed_files(monkeypatch, listing_of(*[f"f{i}.py" for i in range(12)]))
    _, text = await call_record_run({"run_id": run_id, "report": make_report(run_id)})
    assert "12 observed changed file(s)" in text and "and 4 more" in text


@pytest.mark.parametrize(
    "listing",
    [
        {"files": [], "total_changed": 0, "truncated": False, "taken_at": None},
        httpx.ConnectError("refused"),
        listing_of("a.py", truncated=True),
    ],
    ids=["nothing-observed-yet", "api-unreachable", "truncated-list"],
)
async def test_no_note_without_reliable_evidence(
    posted: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch, listing: Any
) -> None:
    run_id = str(uuid.uuid4())
    observed_files(monkeypatch, listing)
    is_error, text = await call_record_run(
        {"run_id": run_id, "report": report_explaining(run_id, "a.py", "elsewhere.py")}
    )
    assert not is_error
    assert "elsewhere.py" not in text


def test_instructions_say_a_run_covers_its_own_prompt() -> None:
    assert "A run covers only the changes made since its own prompt" in INSTRUCTIONS
