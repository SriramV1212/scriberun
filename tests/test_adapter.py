from __future__ import annotations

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
from scriberun.schemas import RepositoryRef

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
    return calls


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
    assert [t.name for t in tools] == ["record_run"]
    schema = tools[0].input_schema
    assert set(schema["required"]) == {"run_id", "report"}
    assert "task_status" in str(schema)
    # Version 2 fields are offered to the model, and none of them is required.
    report_schema = schema["$defs"]["RunReport"]
    assert {"review_guide", "file_notes", "invariants"} <= set(report_schema["properties"])
    assert set(report_schema["required"]) == {"run_id", "task_status", "summary"}
    assert {"group", "relations"} <= set(schema["$defs"]["Node"]["properties"])
    assert "interactions" in schema["$defs"]["BehaviorChange"]["properties"]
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


def test_instructions_state_the_reporting_principles() -> None:
    text = INSTRUCTIONS.lower()
    for phrase in (
        "significance, not by lines changed",
        "frontend versus backend",
        "authentication",
        "idempotency",
        "never leave a significant change out",
        "one short line",
        "context_files",
    ):
        assert phrase in text, phrase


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
