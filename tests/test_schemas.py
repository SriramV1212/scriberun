from __future__ import annotations

import json
import uuid

import pytest
from pydantic import ValidationError

from conftest import FIXTURES, make_report, strip_defaults, v2_fields, v3_fields
from scriberun.schemas import FileNote, RunReport


def validate(data: dict) -> RunReport:
    return RunReport.model_validate(data)


def test_valid_report_round_trips() -> None:
    data = make_report()
    report = validate(data)
    dumped = report.model_dump(mode="json")
    # Everything sent is preserved; optional version 2 fields come back empty.
    assert RunReport.model_validate(dumped) == report
    assert strip_defaults(dumped) == strip_defaults({**data, "schema_version": 1})
    assert dumped["behavior_changes"][0]["node_ids"] == []
    assert dumped["behavior_changes"][0]["interactions"] == []
    assert dumped["nodes"][0]["relations"] == []
    assert dumped["nodes"][0]["group"] is None
    assert dumped["nodes"][0]["source_refs"][0]["role"] is None
    assert dumped["verification"] == [{**data["verification"][0], "evidence": None}]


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
        validate(make_report(schema_version=4))
    with pytest.raises(ValidationError):
        validate(make_report(schema_version=0))


def test_summary_is_bounded_and_nonblank() -> None:
    with pytest.raises(ValidationError):
        validate(make_report(summary="x" * 4001))
    with pytest.raises(ValidationError):
        validate(make_report(summary="   "))


def test_title_is_optional_short_and_nonblank() -> None:
    assert validate(make_report()).title is None, "older reports have no title"
    assert validate(make_report(title="  Retry failed webhook deliveries ")).title == (
        "Retry failed webhook deliveries"
    )
    with pytest.raises(ValidationError):
        validate(make_report(title="x" * 101))
    with pytest.raises(ValidationError):
        validate(make_report(title="   "))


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


# -- version 2: additive fields ------------------------------------------------------------------


def test_stored_version_1_report_still_validates_with_empty_new_fields() -> None:
    stored = json.loads((FIXTURES / "report_v1_stored.json").read_text())
    report = validate(stored)
    assert report.schema_version == 1
    assert report.review_guide.start_here == []
    assert report.review_guide.next_actions == []
    assert report.file_notes == []
    assert report.invariants == []
    assert report.behavior_changes[0].node_ids == []
    assert report.verification[0].evidence is None
    assert report.behavior_changes[0].interactions == []
    assert report.nodes[0].relations == []
    assert report.nodes[0].group is None
    # Nothing from the stored report is lost or rewritten.
    assert strip_defaults(report.model_dump(mode="json")) == strip_defaults(stored)


def test_new_reports_default_to_version_3() -> None:
    data = make_report()
    del data["schema_version"]
    assert validate(data).schema_version == 3


def test_version_2_fields_round_trip() -> None:
    data = make_report(**v2_fields())
    data["behavior_changes"][0]["node_ids"] = ["node-2"]
    data["verification"][0]["evidence"] = "3 passed"
    report = validate(data)
    assert report.review_guide.start_here[0].priority == "high"
    assert report.file_notes[1].change is None
    assert report.file_notes[1].group == "Tests"
    assert RunReport.model_validate(report.model_dump(mode="json")) == report


def test_review_priority_defaults_to_medium_and_must_be_known() -> None:
    data = make_report(**v2_fields())
    del data["review_guide"]["start_here"][0]["priority"]
    assert validate(data).review_guide.start_here[0].priority == "medium"
    data["review_guide"]["start_here"][0]["priority"] = "urgent"
    with pytest.raises(ValidationError):
        validate(data)


def test_behavior_change_must_reference_known_nodes() -> None:
    data = make_report()
    data["behavior_changes"][0]["node_ids"] = ["ghost"]
    with pytest.raises(ValidationError, match="unknown node 'ghost'"):
        validate(data)


def test_duplicate_file_note_paths_rejected() -> None:
    data = make_report(**v2_fields())
    data["file_notes"].append({"path": "greeter.py", "role": "Again."})
    with pytest.raises(ValidationError, match="duplicate id 'greeter.py' in file_notes"):
        validate(data)


@pytest.mark.parametrize("path", ["/etc/passwd", "../secrets", "~/x", "C:\\Windows", "a\x00b"])
def test_version_2_paths_must_be_repo_relative(path: str) -> None:
    for build in (
        lambda: {"file_notes": [{"path": path, "role": "x"}]},
        lambda: {"review_guide": {"start_here": [{"path": path, "why": "x"}]}},
    ):
        with pytest.raises(ValidationError):
            validate(make_report(**build()))


def test_a_file_role_may_list_the_main_responsibilities_up_to_600_characters() -> None:
    role = "Reads events (`consume_events()`)\nSkips duplicates (`is_duplicate()`)\n" + "x" * 500
    report = validate(make_report(file_notes=[{"path": "a.py", "role": role[:600]}]))
    assert report.file_notes[0].role == role[:600]
    # A directory note and a context file keep their short limit.
    with pytest.raises(ValidationError):
        validate(make_report(directory_notes=[{"path": "src", "role": "x" * 301}]))
    # The tool schema says it is the file itself, in backticked names, not an inventory.
    schema = FileNote.model_json_schema()["properties"]["role"]
    assert schema["maxLength"] == 600
    assert "backticks" in schema["description"]


def test_version_2_fields_are_bounded_and_strict() -> None:
    note = {"path": "a.py", "role": "x"}
    with pytest.raises(ValidationError):
        validate(make_report(file_notes=[{**note, "path": f"f{i}.py"} for i in range(301)]))
    with pytest.raises(ValidationError):
        validate(make_report(file_notes=[{**note, "role": "x" * 601}]))
    with pytest.raises(ValidationError):
        validate(make_report(file_notes=[{**note, "group": "g" * 61}]))
    with pytest.raises(ValidationError):
        validate(make_report(file_notes=[{**note, "lines": "1-5"}]))
    with pytest.raises(ValidationError):
        validate(make_report(invariants=["rule"] * 16))
    with pytest.raises(ValidationError):
        validate(
            make_report(
                review_guide={"start_here": [{"path": f"f{i}.py", "why": "x"} for i in range(9)]}
            )
        )
    with pytest.raises(ValidationError):
        validate(make_report(review_guide={"next_actions": ["do"] * 11}))


# -- components and interactions -----------------------------------------------------------------


def structured() -> dict:
    """A report that groups its nodes, labels their relations and lists interactions."""
    data = make_report(**v2_fields())
    data["nodes"][0]["group"] = "Greeting"
    data["nodes"][1]["group"] = "Greeting"
    data["nodes"][0]["relations"] = [{"target": "node-2", "label": "exports"}]
    data["nodes"][1]["source_refs"][0]["role"] = "Holds the new validation branch."
    data["behavior_changes"][0]["node_ids"] = ["node-2"]
    data["behavior_changes"][0]["interactions"] = [
        {"source": "node-1", "target": "node-2", "action": "calls greet(name)", "phase": "both"},
        {"source": "node-2", "target": "node-2", "action": "raises ValueError for ''"},
    ]
    return data


def test_groups_relations_roles_and_interactions_round_trip() -> None:
    report = validate(structured())
    assert report.nodes[0].group == "Greeting"
    assert report.nodes[0].relations[0].label == "exports"
    assert report.nodes[1].source_refs[0].role == "Holds the new validation branch."
    first, second = report.behavior_changes[0].interactions
    assert (first.source, first.target, first.phase) == ("node-1", "node-2", "both")
    assert second.phase == "after"  # the default: something the change introduced
    assert RunReport.model_validate(report.model_dump(mode="json")) == report


def test_relations_must_point_at_another_known_node() -> None:
    data = structured()
    data["nodes"][0]["relations"] = [{"target": "ghost", "label": "calls"}]
    with pytest.raises(ValidationError, match="relation to unknown node 'ghost'"):
        validate(data)
    data["nodes"][0]["relations"] = [{"target": "node-1", "label": "calls"}]
    with pytest.raises(ValidationError, match="relation to itself"):
        validate(data)


@pytest.mark.parametrize("end", ["source", "target"])
def test_interactions_must_reference_known_nodes(end: str) -> None:
    data = structured()
    data["behavior_changes"][0]["interactions"][0][end] = "ghost"
    with pytest.raises(ValidationError, match="interaction with unknown node 'ghost'"):
        validate(data)


def test_structured_fields_are_bounded_and_strict() -> None:
    data = structured()
    data["behavior_changes"][0]["interactions"][0]["phase"] = "sometimes"
    with pytest.raises(ValidationError):
        validate(data)

    data = structured()
    data["nodes"][0]["relations"] = [{"target": "node-2", "label": "x" * 61}]
    with pytest.raises(ValidationError):
        validate(data)

    data = structured()
    data["nodes"][0]["relations"] = [{"target": "node-2", "label": "calls"}] * 21
    with pytest.raises(ValidationError):
        validate(data)

    data = structured()
    step = data["behavior_changes"][0]["interactions"][0]
    data["behavior_changes"][0]["interactions"] = [step] * 41
    with pytest.raises(ValidationError):
        validate(data)

    data = structured()
    data["nodes"][0]["group"] = "g" * 61
    with pytest.raises(ValidationError):
        validate(data)

    data = structured()
    data["behavior_changes"][0]["interactions"][0]["line"] = 12
    with pytest.raises(ValidationError):
        validate(data)


# -- file-level explanations ---------------------------------------------------------------------


def explained() -> dict:
    """A report that explains files by their logic changes, folders and unchanged context."""
    data = make_report(**v2_fields())
    data["file_notes"][0].update(
        {
            "significance": "behavior",
            "why": "Empty names produced a broken greeting.",
            "logic_changes": [
                {
                    "title": "Empty names are rejected",
                    "before": "Any string was formatted into the greeting.",
                    "after": "An empty name raises ValueError before formatting.",
                    "why": "Callers could not tell bad input from a greeting.",
                    "consequences": "Callers that passed '' now get an exception.",
                    "symbols": ["greet"],
                    "anchors": ['raise ValueError("name must not be empty")'],
                }
            ],
            "related": [{"path": "cli.py", "how": "Calls greet() with user input."}],
            "review": "Check every caller handles ValueError.",
        }
    )
    data["file_notes"][1]["significance"] = "supporting"
    data["directory_notes"] = [
        {"path": "tests", "role": "Unit tests.", "contribution": "Covers the empty name."}
    ]
    data["context_files"] = [
        {"path": "cli.py", "role": "Command-line entry point.", "relevance": "Calls greet()."}
    ]
    data["review_guide"]["items"] = [
        {
            "title": "Callers that pass an empty name now fail",
            "why": "greet('') used to return a string; it now raises.",
            "check": "Search for callers that may pass user input unchecked.",
            "path": "greeter.py",
            "symbol": "greet",
            "high": True,
        }
    ]
    data["behavior_changes"][0]["paths"] = ["greeter.py", "cli.py"]
    return data


def test_file_explanations_round_trip() -> None:
    report = validate(explained())
    note = report.file_notes[0]
    assert note.significance == "behavior"
    change = note.logic_changes[0]
    assert change.significance == "behavior"  # the default
    assert change.anchors == ['raise ValueError("name must not be empty")']
    assert note.related[0].path == "cli.py"
    assert report.context_files[0].relevance == "Calls greet()."
    assert report.directory_notes[0].contribution == "Covers the empty name."
    assert report.review_guide.items[0].high is True
    assert report.behavior_changes[0].paths == ["greeter.py", "cli.py"]
    assert RunReport.model_validate(report.model_dump(mode="json")) == report


def test_file_explanation_defaults() -> None:
    data = make_report(**v2_fields())
    data["file_notes"][0]["logic_changes"] = [{"title": "New check", "after": "Checks."}]
    data["review_guide"]["items"] = [{"title": "t", "why": "w", "check": "c", "path": "greeter.py"}]
    report = validate(data)
    assert report.file_notes[0].significance is None
    assert report.file_notes[0].logic_changes[0].before is None
    assert report.review_guide.items[0].high is False
    assert report.directory_notes == [] and report.context_files == []


def test_context_files_must_be_unchanged_files() -> None:
    data = explained()
    data["context_files"].append({"path": "greeter.py", "role": "r", "relevance": "x"})
    with pytest.raises(ValidationError, match="both file_notes and context_files"):
        validate(data)


def test_duplicate_directory_and_context_paths_rejected() -> None:
    data = explained()
    data["directory_notes"].append({"path": "tests", "role": "again"})
    with pytest.raises(ValidationError, match="duplicate id 'tests' in directory_notes"):
        validate(data)
    data = explained()
    data["context_files"].append(dict(data["context_files"][0]))
    with pytest.raises(ValidationError, match="duplicate id 'cli.py' in context_files"):
        validate(data)


@pytest.mark.parametrize("path", ["/etc/passwd", "../secrets", "~/x", "C:\\Windows"])
def test_file_explanation_paths_must_be_repo_relative(path: str) -> None:
    for place in ("related", "context", "directory", "item", "behavior"):
        data = explained()
        if place == "related":
            data["file_notes"][0]["related"][0]["path"] = path
        elif place == "context":
            data["context_files"][0]["path"] = path
        elif place == "directory":
            data["directory_notes"][0]["path"] = path
        elif place == "item":
            data["review_guide"]["items"][0]["path"] = path
        else:
            data["behavior_changes"][0]["paths"] = [path]
        with pytest.raises(ValidationError):
            validate(data)


def test_file_explanations_are_bounded_and_strict() -> None:
    def broken(mutate) -> None:
        data = explained()
        mutate(data)
        with pytest.raises(ValidationError):
            validate(data)

    note = lambda d: d["file_notes"][0]  # noqa: E731
    change = lambda d: note(d)["logic_changes"][0]  # noqa: E731
    broken(lambda d: note(d).update(logic_changes=[change(d)] * 9))
    broken(lambda d: note(d).update(related=[note(d)["related"][0]] * 9))
    broken(lambda d: note(d).update(significance="critical"))
    broken(lambda d: change(d).update(significance="huge"))
    broken(lambda d: change(d).update(anchors=["abc"] * 5))
    broken(lambda d: change(d).update(anchors=["x" * 161]))
    broken(lambda d: change(d).update(anchors=["ab"]))
    broken(lambda d: change(d).update(anchors=["two\nlines"]))
    broken(lambda d: change(d).update(line=12))
    broken(lambda d: change(d).update(symbols=["f"] * 7))
    broken(lambda d: change(d).pop("after"))
    broken(lambda d: d.update(directory_notes=[{"path": f"d{i}", "role": "r"} for i in range(21)]))
    broken(
        lambda d: d.update(
            context_files=[{"path": f"c{i}.py", "role": "r", "relevance": "x"} for i in range(11)]
        )
    )
    broken(lambda d: d["review_guide"].update(items=[d["review_guide"]["items"][0]] * 9))
    broken(lambda d: d["review_guide"]["items"][0].update(priority="high"))
    broken(lambda d: d["review_guide"]["items"][0].pop("check"))


# -- version 3: operations, impacts and flows ------------------------------------------------------


def test_version_3_fields_round_trip() -> None:
    data = make_report(**{**v2_fields(), **v3_fields()})
    report = validate(data)
    assert report.schema_version == 3
    dumped = report.model_dump(mode="json")
    assert strip_defaults(dumped) == strip_defaults(data)
    (operation, brief) = report.operations
    assert operation.flow and not (brief.flow or brief.before or brief.after)
    assert [step.kind for step in operation.flow] == ["call", "failure", "call"]
    assert report.impacts[0].operation_ids == ["op-1"]


def test_earlier_reports_get_empty_version_3_fields() -> None:
    for data in (make_report(), make_report(**v2_fields())):
        dumped = validate(data).model_dump(mode="json")
        assert dumped["operations"] == [] and dumped["impacts"] == []
        assert dumped["nodes"][0]["status"] is None
        assert dumped["schema_version"] == data["schema_version"]
    stored = json.loads((FIXTURES / "report_v1_stored.json").read_text())
    assert validate(stored).operations == []


def test_flow_steps_default_to_a_plain_call() -> None:
    data = make_report(**v3_fields())
    data["operations"][0]["flow"] = [{"source": "node-1", "target": "node-2", "action": "calls"}]
    step = validate(data).operations[0].flow[0]
    assert (step.kind, step.phase, step.data, step.condition) == ("call", "after", None, None)


def test_an_operation_can_say_it_is_new_or_removed_and_is_unknown_otherwise() -> None:
    data = make_report(**v3_fields())
    assert validate(data).operations[0].status is None
    data["operations"][0]["status"] = "added"
    assert validate(data).operations[0].status == "added"
    data["operations"][0]["status"] = "renamed"
    with pytest.raises(ValidationError):
        validate(data)


def test_references_between_operations_impacts_and_nodes_are_checked() -> None:
    def rejected(mutate, message: str) -> None:
        data = make_report(**v3_fields())
        mutate(data)
        with pytest.raises(ValidationError, match=message):
            validate(data)

    op = lambda d: d["operations"][0]  # noqa: E731
    impact = lambda d: d["impacts"][0]  # noqa: E731
    rejected(lambda d: op(d)["flow"][0].update(target="ghost"), "unknown node 'ghost'")
    rejected(lambda d: op(d).update(node_ids=["ghost"]), "unknown node 'ghost'")
    rejected(lambda d: impact(d).update(operation_ids=["op-9"]), "unknown operation 'op-9'")
    rejected(lambda d: impact(d).update(node_ids=["ghost"]), "unknown node 'ghost'")
    rejected(
        lambda d: impact(d).update(operation_ids=[], node_ids=[], paths=[]),
        "must reference an operation, node or path",
    )
    rejected(lambda d: d["operations"].append(dict(op(d))), "duplicate id 'op-1'")


def test_detailed_operations_have_no_hard_limit_but_the_total_is_bounded() -> None:
    def operations(count: int) -> list[dict]:
        return [
            {"id": f"op-{i}", "title": f"Operation {i}", "summary": "s", "after": ["a"]}
            for i in range(count)
        ]

    # Prioritizing about six is guidance in the instructions, not a reason to reject a report.
    assert len(validate(make_report(operations=operations(12))).operations) == 12
    with pytest.raises(ValidationError):
        validate(make_report(operations=operations(13)))


def test_the_realistic_example_report_is_valid() -> None:
    """The example in tests/fixtures is what a full v3 report looks like (also used in docs)."""
    data = json.loads((FIXTURES / "report_v3_example.json").read_text())
    report = validate(data)
    assert report.schema_version == 3, "Claude does not send a version; new reports are v3"
    assert report.behavior_changes == [] and report.review_guide.start_here == []
    assert {i.category for i in report.impacts} <= {
        "business_logic", "api", "security", "auth", "data", "reliability", "concurrency",
        "caching", "performance", "observability", "configuration", "architecture",
    }  # fmt: skip
    assert contained(data, report.model_dump(mode="json")), "nothing sent is lost or rewritten"


def contained(sent: object, served: object) -> bool:
    """Everything that was sent is present, unchanged, in what was served (defaults may be added)."""
    if isinstance(sent, dict):
        return isinstance(served, dict) and all(
            k in served and contained(v, served[k]) for k, v in sent.items()
        )
    if isinstance(sent, list):
        return (
            isinstance(served, list)
            and len(sent) == len(served)
            and all(contained(a, b) for a, b in zip(sent, served, strict=True))
        )
    return sent == served


def test_fields_hidden_from_claude_are_still_accepted() -> None:
    """Replaced fields are out of the model-facing schema but older reports keep validating."""
    schema = json.dumps(RunReport.model_json_schema())
    for hidden in ("behavior_changes", "start_here", "related_node_ids", "schema_version"):
        assert f'"{hidden}"' not in schema, hidden
    assert "BehaviorChange" not in schema and "ReviewFocus" not in schema
    stored = validate(json.loads((FIXTURES / "report_v1_stored.json").read_text()))
    assert stored.schema_version == 1 and stored.behavior_changes
    legacy = validate(make_report(**v2_fields()))
    assert legacy.review_guide.start_here and legacy.nodes[0].related_node_ids == ["node-2"]


@pytest.mark.parametrize("category", ["authentication", "database", "vibes"])
def test_unknown_impact_categories_are_rejected(category: str) -> None:
    data = make_report(**v3_fields())
    data["impacts"][0]["category"] = category
    with pytest.raises(ValidationError):
        validate(data)


def test_version_3_fields_are_bounded_and_strict() -> None:
    def broken(mutate) -> None:
        data = make_report(**v3_fields())
        mutate(data)
        with pytest.raises(ValidationError):
            validate(data)

    op = lambda d: d["operations"][0]  # noqa: E731
    broken(lambda d: op(d)["flow"][0].update(kind="teleport"))
    broken(lambda d: op(d).update(flow=[op(d)["flow"][0]] * 41))
    broken(lambda d: op(d).update(before=["x"] * 21))
    broken(lambda d: op(d).update(paths=["../outside.py"]))
    broken(lambda d: op(d).update(line=3))
    broken(lambda d: op(d).pop("summary"))
    broken(lambda d: d["impacts"][0].update(category="vibes"))
    broken(lambda d: d["impacts"][0].update(paths=["/abs/path.py"]))
    broken(lambda d: d.update(impacts=[d["impacts"][0]] * 13))
    broken(lambda d: d["nodes"][0].update(status="rewritten"))


def test_every_changed_file_can_have_a_note_even_in_a_large_run() -> None:
    """The description asks for one note per changed file; the limit leaves room for large runs."""
    from scriberun.schemas import MAX_FILE_NOTES

    notes = [
        {"path": f"src/m{i}.py", "role": "Module.", "change": "Renamed a variable."}
        for i in range(MAX_FILE_NOTES)
    ]
    assert len(validate(make_report(file_notes=notes)).file_notes) == MAX_FILE_NOTES == 300
    with pytest.raises(ValidationError):
        validate(make_report(file_notes=[*notes, {"path": "x.py", "role": "r"}]))
    description = RunReport.model_json_schema()["properties"]["file_notes"]["description"]
    assert "every changed file" in description and "worth explaining" not in description


def test_impact_and_operation_extras_are_optional() -> None:
    """Reach, implication, checks and the one-line comparison are never required, and a report
    written before they existed validates and keeps them empty."""
    data = make_report(**v3_fields())
    for key in ("implication", "reach", "checks"):
        del data["impacts"][0][key]
    for key in ("before_summary", "after_summary"):
        del data["operations"][0][key]
    report = validate(data)
    impact, operation = report.impacts[0], report.operations[0]
    assert (impact.implication, impact.reach, impact.checks) == (None, None, [])
    assert (operation.before_summary, operation.after_summary) == (None, None)


def test_impact_and_operation_extras_round_trip() -> None:
    report = validate(make_report(**v3_fields()))
    impact, operation = report.impacts[0], report.operations[0]
    assert impact.reach == "broad" and impact.high is True, "risk and reach are separate"
    assert impact.checks[0].symbol == "greet" and impact.checks[0].path == "greeter.py"
    assert operation.after_summary == "An empty name raises ValueError."
    again = validate(json.loads(report.model_dump_json()))
    assert again.impacts[0].checks == impact.checks


def test_reach_and_risk_are_independent() -> None:
    for high, reach in [(True, "local"), (False, "broad"), (False, None)]:
        data = make_report(**v3_fields())
        data["impacts"][0].update(high=high, reach=reach)
        impact = validate(data).impacts[0]
        assert (impact.high, impact.reach) == (high, reach)


def test_impact_and_operation_extras_are_bounded_and_strict() -> None:
    def broken(mutate) -> None:
        data = make_report(**v3_fields())
        mutate(data)
        with pytest.raises(ValidationError):
            validate(data)

    impact = lambda d: d["impacts"][0]  # noqa: E731
    check = lambda d: impact(d)["checks"][0]  # noqa: E731
    broken(lambda d: impact(d).update(reach="huge"))
    broken(lambda d: impact(d).update(checks=[check(d)] * 13))
    broken(lambda d: check(d).update(path="/etc/passwd"))
    broken(lambda d: check(d).update(path="../outside.py"))
    broken(lambda d: check(d).pop("look_for"))
    broken(lambda d: check(d).update(look_for=""))
    broken(lambda d: check(d).update(line=3))
    broken(lambda d: impact(d).update(implication="x" * 1001))
    broken(lambda d: d["operations"][0].update(before_summary="x" * 301))
    broken(lambda d: d["operations"][0].update(after_summary=""))


def test_claude_is_asked_for_the_implication_only_and_none_is_required() -> None:
    """Reach, checks and the one-line comparison are still accepted and stored (older reports and
    reports written meanwhile carry them) but are not offered in the schema Claude reads."""
    defs = RunReport.model_json_schema()["$defs"]
    assert "implication" in defs["Impact"]["properties"]
    assert not {"reach", "checks"} & set(defs["Impact"]["properties"])
    assert not {"before_summary", "after_summary"} & set(defs["Operation"]["properties"])
    assert "ImpactCheck" not in defs
    assert set(defs["Impact"]["required"]) == {"category", "summary"}
    assert set(defs["Operation"]["required"]) == {"id", "title", "summary"}
