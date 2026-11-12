from __future__ import annotations

import uuid

import pytest
from pydantic import ValidationError

from conftest import make_report
from scriberun.schemas import RunReport


def validate(data: dict) -> RunReport:
    return RunReport.model_validate(data)


def test_valid_report_round_trips() -> None:
    data = make_report()
    report = validate(data)
    assert report.model_dump(mode="json") == data


def test_minimal_report_only_needs_status_summary_and_run_id() -> None:
    report = validate(
        {"run_id": str(uuid.uuid4()), "task_status": "unknown", "summary": "Tried something."}
    )
    assert report.nodes == [] and report.verification == []


def test_unknown_fields_are_rejected() -> None:
    with pytest.raises(ValidationError, match="extra_forbidden"):
        validate(make_report(sumary="typo"))


@pytest.mark.parametrize("status", ["done", "", "COMPLETED"])
def test_task_status_must_be_known(status: str) -> None:
    with pytest.raises(ValidationError):
        validate(make_report(task_status=status))


def test_run_id_must_be_a_uuid() -> None:
    with pytest.raises(ValidationError):
        validate(make_report(run_id="not-a-uuid"))


def test_wrong_schema_version_rejected() -> None:
    with pytest.raises(ValidationError):
        validate(make_report(schema_version=2))


def test_summary_is_bounded_and_nonblank() -> None:
    with pytest.raises(ValidationError):
        validate(make_report(summary="x" * 4001))
    with pytest.raises(ValidationError):
        validate(make_report(summary="   "))


def test_list_sizes_are_bounded() -> None:
    with pytest.raises(ValidationError):
        validate(make_report(limitations=["note"] * 26))


@pytest.mark.parametrize(
    "path", ["/etc/passwd", "../secrets", "a/../../b", "~/x", "C:\\Windows", "a\\..\\b", "a\x00b"]
)
def test_source_ref_paths_must_be_repo_relative(path: str) -> None:
    data = make_report()
    data["nodes"][0]["source_refs"] = [{"path": path}]
    with pytest.raises(ValidationError):
        validate(data)


def test_duplicate_node_ids_rejected() -> None:
    data = make_report()
    data["nodes"][1]["id"] = "node-1"
    with pytest.raises(ValidationError, match="duplicate id 'node-1'"):
        validate(data)


def test_duplicate_behavior_change_ids_rejected() -> None:
    data = make_report()
    data["behavior_changes"].append(dict(data["behavior_changes"][0]))
    with pytest.raises(ValidationError, match="duplicate id 'change-1'"):
        validate(data)


def test_unknown_parent_rejected() -> None:
    data = make_report()
    data["nodes"][1]["parent_id"] = "ghost"
    with pytest.raises(ValidationError, match="unknown parent_id 'ghost'"):
        validate(data)


def test_unknown_related_node_rejected() -> None:
    data = make_report()
    data["nodes"][0]["related_node_ids"] = ["ghost"]
    with pytest.raises(ValidationError, match="unknown node 'ghost'"):
        validate(data)


def test_parent_cycle_rejected() -> None:
    data = make_report()
    data["nodes"][0]["parent_id"] = "node-2"  # node-2's parent is already node-1
    with pytest.raises(ValidationError, match="cycle"):
        validate(data)


def test_self_parent_rejected() -> None:
    data = make_report()
    data["nodes"][0]["parent_id"] = "node-1"
    with pytest.raises(ValidationError, match="cycle"):
        validate(data)


@pytest.mark.parametrize("bad_id", ["has space", "-leading", "", "x" * 65, "a/b"])
def test_ids_must_be_slugs(bad_id: str) -> None:
    data = make_report()
    data["behavior_changes"][0]["id"] = bad_id
    with pytest.raises(ValidationError):
        validate(data)
