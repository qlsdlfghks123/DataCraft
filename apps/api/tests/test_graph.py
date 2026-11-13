"""Graph validation: ports, cycles, execution order and schema inference.

The first half checks named cases. The second half states the rules as
properties and lets Hypothesis search for graphs that break them. The search
is derandomized, so every run tries the same graphs.
"""

from __future__ import annotations

import datetime as dt
import itertools
from collections.abc import Callable
from typing import Any

import polars as pl
import pytest
from hypothesis import HealthCheck, assume, given, settings
from hypothesis import strategies as st

from app.domain.graph import (
    CYCLE_CODE,
    INVALID_CODE,
    CompiledGraph,
    GraphAnalysis,
    GraphValidationError,
    SourceUnavailable,
    analyze_graph,
    compile_graph,
    find_cycles,
    topological_order,
)
from app.domain.nodes import (
    INPUT_PORT,
    NODE_INPUT_PORTS,
    POLARS_DTYPES,
    ColumnSchema,
    TableSchema,
    build,
    collect,
    infer_schema,
)
from app.domain.pipeline import GraphSettings, PipelineGraph
from app.services.parsing import LogicalType

VERSION = "11111111-1111-4111-8111-111111111111"
SALES = TableSchema.of(("id", "integer"), ("region", "string"), ("amount", "integer"))

PROPERTY = settings(
    max_examples=200,
    deadline=None,
    derandomize=True,
    database=None,
    suppress_health_check=[HealthCheck.too_slow, HealthCheck.data_too_large],
)
#: Properties that execute Polars plans are slower per example.
EXECUTION_PROPERTY = settings(PROPERTY, max_examples=120)

EdgeSpec = tuple[str, str] | tuple[str, str, str]


def resolve(version_id: str) -> TableSchema:
    if version_id != VERSION:
        raise SourceUnavailable("원본 데이터셋 버전을 찾을 수 없습니다.")
    return SALES


def src(node_id: str) -> dict[str, Any]:
    return {"id": node_id, "type": "source", "params": {"dataset_version_id": VERSION}}


def step(node_id: str) -> dict[str, Any]:
    """A node that accepts any input and passes its columns through."""
    return {"id": node_id, "type": "drop_duplicates", "params": {}}


def out(node_id: str) -> dict[str, Any]:
    return {"id": node_id, "type": "output", "params": {"dataset_name": "결과"}}


def edge_docs(edges: list[EdgeSpec]) -> list[dict[str, str]]:
    return [
        {
            "source": edge[0],
            "target": edge[1],
            "target_handle": edge[2] if len(edge) == 3 else "input",
        }
        for edge in edges
    ]


def graph(nodes: list[dict[str, Any]], edges: list[EdgeSpec]) -> PipelineGraph:
    return PipelineGraph.model_validate(
        {"schema_version": 1, "nodes": nodes, "edges": edge_docs(edges)}
    )


def analyze(nodes: list[dict[str, Any]], edges: list[EdgeSpec]) -> GraphAnalysis:
    return analyze_graph(graph(nodes, edges), resolve)


def issue_set(analysis: GraphAnalysis) -> set[tuple[str, str | None, str | None]]:
    return {(issue.code, issue.node_id, issue.field) for issue in analysis.issues}


def cycle_issues(analysis: GraphAnalysis) -> list[tuple[str | None, str]]:
    return [(i.node_id, i.message) for i in analysis.issues if i.code == CYCLE_CODE]


# --- valid graphs -----------------------------------------------------------


def test_valid_chain_is_typed_and_ordered() -> None:
    analysis = analyze(
        [out("o"), step("b"), step("a"), src("s")],
        [("b", "o"), ("a", "b"), ("s", "a")],
    )

    assert analysis.valid
    assert analysis.issues == []
    assert analysis.order == ["s", "a", "b", "o"]
    assert set(analysis.compiled) == {"s", "a", "b", "o"}
    assert analysis.compiled["o"].schema == SALES
    assert analysis.compiled["b"].inputs == {"input": "a"}
    assert analysis.sources == [("s", VERSION)]


def test_compile_returns_nodes_in_execution_order() -> None:
    compiled = compile_graph(
        graph([out("o"), src("s"), step("a")], [("a", "o"), ("s", "a")]), resolve
    )

    assert [item.node.id for item in compiled.order] == ["s", "a", "o"]
    assert compiled.output.node.id == "o"
    assert compiled.node("a").schema == SALES


def test_order_breaks_ties_by_document_position() -> None:
    assert topological_order(["c", "a", "b"], {}) == ["c", "a", "b"]
    assert topological_order(["c", "a", "b"], {"c": {"b"}}) == ["a", "b", "c"]
    # The order does not depend on how the dependencies happen to be listed.
    assert topological_order(["x", "y", "z"], {"z": ["y", "x"], "y": ["x"]}) == ["x", "y", "z"]


# --- cycles -----------------------------------------------------------------


def test_cycle_is_reported_even_when_its_closing_edge_targets_a_wired_port() -> None:
    # Regression: ``b -> a`` used to be discarded as a second connection to
    # a's input before cycles were looked for, so the cycle went unnamed.
    analysis = analyze(
        [src("s"), step("a"), step("b"), out("o")],
        [("s", "a"), ("a", "b"), ("b", "o"), ("b", "a")],
    )

    assert not analysis.valid
    assert analysis.has_cycle
    assert analysis.order is None
    assert cycle_issues(analysis) == [
        ("a", "노드 연결이 순환합니다: a → b → a. 이 중 연결 하나를 끊어 주세요.")
    ]
    assert (INVALID_CODE, "a", "input") in issue_set(analysis)
    with pytest.raises(GraphValidationError) as error:
        compile_graph(
            graph(
                [src("s"), step("a"), step("b"), out("o")],
                [("s", "a"), ("a", "b"), ("b", "o"), ("b", "a")],
            ),
            resolve,
        )
    assert error.value.has_cycle


def test_each_cycle_is_reported_once_with_its_path() -> None:
    analysis = analyze(
        [src("s"), out("o"), step("a"), step("b"), step("c"), step("d"), step("e")],
        [("s", "o"), ("a", "b"), ("b", "a"), ("c", "d"), ("d", "e"), ("e", "c")],
    )

    assert cycle_issues(analysis) == [
        ("a", "노드 연결이 순환합니다: a → b → a. 이 중 연결 하나를 끊어 주세요."),
        ("c", "노드 연결이 순환합니다: c → d → e → c. 이 중 연결 하나를 끊어 주세요."),
    ]


def test_long_cycle_path_is_shortened_in_the_message() -> None:
    ids = [f"n{index}" for index in range(12)]
    edges: list[EdgeSpec] = [(a, b) for a, b in zip(ids, [*ids[1:], ids[0]], strict=True)]

    ((node_id, message),) = cycle_issues(analyze([step(i) for i in ids], edges))

    assert node_id == "n0"
    assert "n0 → n1 → n2" in message
    assert "…" in message
    assert message.count("→") < len(ids)


def test_self_loop_is_a_cycle() -> None:
    analysis = analyze([src("s"), step("a"), out("o")], [("s", "a"), ("a", "o"), ("a", "a")])

    assert (CYCLE_CODE, "a", None) in issue_set(analysis)
    assert analysis.has_cycle
    assert analysis.order is None


def test_nodes_outside_a_cycle_are_still_typed() -> None:
    analysis = analyze(
        [src("s"), step("f"), out("o"), step("a"), step("b")],
        [("s", "f"), ("f", "o"), ("a", "b"), ("b", "a")],
    )

    assert not analysis.valid
    assert set(analysis.compiled) == {"s", "f", "o"}
    assert analysis.compiled["o"].schema == SALES


def test_nodes_after_a_cycle_are_neither_typed_nor_blamed() -> None:
    analysis = analyze(
        [src("s"), step("a"), step("b"), step("c"), out("o")],
        [("a", "b"), ("b", "a"), ("b", "c"), ("c", "o")],
    )

    assert set(analysis.compiled) == {"s"}
    assert {issue.node_id for issue in analysis.issues} == {"a", "s"}


def test_find_cycles_lists_separate_loops_in_document_order() -> None:
    ids = ["a", "b", "c", "d", "e"]
    edges = [("d", "e"), ("e", "d"), ("a", "b"), ("b", "c"), ("c", "a"), ("c", "d")]

    assert find_cycles(ids, edges) == [["a", "b", "c"], ["d", "e"]]
    assert find_cycles(ids, [("a", "b"), ("b", "c"), ("a", "c")]) == []
    assert find_cycles(ids, [("a", "a")]) == []


# --- ports ------------------------------------------------------------------


def test_an_input_port_accepts_exactly_one_connection() -> None:
    analysis = analyze(
        [src("s"), src("t"), step("a"), out("o")],
        [("s", "a"), ("t", "a"), ("a", "o")],
    )

    assert (INVALID_CODE, "a", "input") in issue_set(analysis)
    # The second source feeds nothing, which is its own problem.
    assert (INVALID_CODE, "t", None) in issue_set(analysis)
    assert not analysis.has_cycle


def test_the_same_connection_twice_is_rejected() -> None:
    analysis = analyze([src("s"), out("o")], [("s", "o"), ("s", "o")])

    assert issue_set(analysis) == {(INVALID_CODE, "o", "input")}


def test_missing_input_is_reported_at_the_port() -> None:
    analysis = analyze([src("s"), step("a"), out("o")], [("s", "a")])

    assert (INVALID_CODE, "o", "input") in issue_set(analysis)
    assert (INVALID_CODE, "a", None) in issue_set(analysis)
    assert set(analysis.compiled) == {"s", "a"}


def test_a_source_has_no_input_port() -> None:
    analysis = analyze([src("s"), src("t"), out("o")], [("s", "t"), ("t", "o")])

    assert (INVALID_CODE, "t", "input") in issue_set(analysis)


def test_unknown_port_names_are_rejected() -> None:
    analysis = analyze([src("s"), out("o")], [("s", "o", "left")])

    assert (INVALID_CODE, "o", "left") in issue_set(analysis)
    assert (INVALID_CODE, "o", "input") in issue_set(analysis)


def test_output_cannot_feed_another_node() -> None:
    analysis = analyze([src("s"), out("o"), step("a")], [("s", "o"), ("o", "a")])

    assert (INVALID_CODE, "o", None) in issue_set(analysis)


def test_every_result_must_be_used() -> None:
    analysis = analyze(
        [src("s"), step("used"), step("unused"), out("o")],
        [("s", "used"), ("s", "unused"), ("used", "o")],
    )

    assert issue_set(analysis) == {(INVALID_CODE, "unused", None)}
    # Fan-out itself is fine: both branches were typed.
    assert set(analysis.compiled) == {"s", "used", "unused", "o"}


def test_exactly_one_output_and_at_least_one_source() -> None:
    two_outputs = analyze([src("s"), out("o"), out("p")], [("s", "o"), ("s", "p")])
    assert (INVALID_CODE, None, None) in issue_set(two_outputs)

    no_source = analyze([out("o")], [])
    assert len([i for i in no_source.issues if i.node_id is None]) == 1

    assert analyze([], []).issues[0].node_id is None


def test_duplicate_node_ids_and_dangling_edges() -> None:
    duplicate = analyze([src("s"), src("s"), out("o")], [("s", "o")])
    assert (INVALID_CODE, "s", None) in issue_set(duplicate)

    dangling = analyze([src("s"), out("o")], [("s", "o"), ("ghost", "o"), ("s", "ghost")])
    assert [i.node_id for i in dangling.issues] == [None, None]


# --- parameters and schemas -------------------------------------------------


def test_a_column_removed_upstream_is_reported_where_it_is_used() -> None:
    analysis = analyze(
        [
            src("s"),
            {"id": "keep", "type": "select", "params": {"columns": ["id", "region"]}},
            {
                "id": "f",
                "type": "filter",
                "params": {"column": "amount", "operator": "gt", "value": 0},
            },
            out("o"),
        ],
        [("s", "keep"), ("keep", "f"), ("f", "o")],
    )

    assert issue_set(analysis) == {(INVALID_CODE, "f", "column")}
    assert set(analysis.compiled) == {"s", "keep"}
    assert analysis.compiled["keep"].schema == TableSchema.of(
        ("id", "integer"), ("region", "string")
    )


@pytest.mark.parametrize(
    ("node", "field"),
    [
        ({"type": "source", "params": {}}, "dataset_version_id"),
        ({"type": "select", "params": {}}, "columns"),
        ({"type": "filter", "params": {}}, "column"),
        ({"type": "filter", "params": {"column": "amount", "operator": "gt"}}, "value"),
        ({"type": "fill_null", "params": {"column": "amount"}}, "value"),
        ({"type": "drop_duplicates", "params": {"subset": []}}, "subset"),
        ({"type": "group_by", "params": {}}, "keys"),
        ({"type": "group_by", "params": {"keys": ["region"]}}, "aggregations"),
        ({"type": "output", "params": {}}, "dataset_name"),
    ],
    ids=lambda value: value if isinstance(value, str) else value["type"],
)
def test_required_parameters_are_checked_before_running(node: dict[str, Any], field: str) -> None:
    node_type = node["type"]
    nodes: list[dict[str, Any]]
    edges: list[EdgeSpec]
    if node_type == "source":
        nodes, edges = [{"id": "x", **node}, out("o")], [("x", "o")]
    elif node_type == "output":
        nodes, edges = [src("s"), {"id": "x", **node}], [("s", "x")]
    else:
        nodes, edges = [src("s"), {"id": "x", **node}, out("o")], [("s", "x"), ("x", "o")]

    analysis = analyze(nodes, edges)

    assert issue_set(analysis) == {(INVALID_CODE, "x", field)}
    assert "x" not in analysis.compiled


def test_unknown_source_version_is_reported_at_the_source() -> None:
    nodes = [
        {
            "id": "s",
            "type": "source",
            "params": {"dataset_version_id": "22222222-2222-4222-8222-222222222222"},
        },
        out("o"),
    ]

    analysis = analyze(nodes, [("s", "o")])

    assert issue_set(analysis) == {(INVALID_CODE, "s", "dataset_version_id")}
    assert analysis.compiled == {}


# --- properties: order and cycles -------------------------------------------


@st.composite
def digraphs(draw: st.DrawFn) -> tuple[list[str], list[tuple[str, str]]]:
    ids = [f"n{index}" for index in range(draw(st.integers(1, 9)))]
    pairs = st.tuples(st.sampled_from(ids), st.sampled_from(ids))
    return ids, draw(st.lists(pairs, max_size=18))


def reachability(ids: list[str], edges: list[tuple[str, str]]) -> dict[str, set[str]]:
    """Reference written differently from the code under test: path closure."""
    reach = {node: {target for source, target in edges if source == node} for node in ids}
    changed = True
    while changed:
        changed = False
        for node in ids:
            wider = set().union(*(reach[mid] for mid in reach[node])) - reach[node]
            if wider:
                reach[node] |= wider
                changed = True
    return reach


def reaches_itself(ids: list[str], edges: list[tuple[str, str]]) -> bool:
    reach = reachability(ids, edges)
    return any(node in reach[node] for node in ids)


def dependencies_of(edges: list[tuple[str, str]]) -> dict[str, set[str]]:
    dependencies: dict[str, set[str]] = {}
    for source, target in edges:
        dependencies.setdefault(target, set()).add(source)
    return dependencies


@PROPERTY
@given(digraphs())
def test_property_order_exists_exactly_for_acyclic_graphs(
    case: tuple[list[str], list[tuple[str, str]]],
) -> None:
    ids, edges = case

    order = topological_order(ids, dependencies_of(edges))

    if reaches_itself(ids, edges):
        assert order is None
        return
    assert order is not None
    assert sorted(order) == sorted(ids)
    position = {node: index for index, node in enumerate(order)}
    assert all(position[source] < position[target] for source, target in edges)
    # Deterministic: listing the same edges differently changes nothing.
    assert topological_order(ids, dependencies_of(edges[::-1])) == order


@PROPERTY
@given(digraphs())
def test_property_reported_cycles_are_real_and_complete(
    case: tuple[list[str], list[tuple[str, str]]],
) -> None:
    ids, edges = case
    proper = [(source, target) for source, target in edges if source != target]

    cycles = find_cycles(ids, edges)

    for path in cycles:
        assert len(path) >= 2
        assert len(set(path)) == len(path)
        # Every step of the path, and the step back to its start, is an edge.
        assert all(pair in proper for pair in zip(path, [*path[1:], path[0]], strict=True))

    # Nodes that can reach one another form a group; each group that contains
    # a loop is reported exactly once, starting at its first node.
    reach = reachability(ids, proper)
    groups = {
        frozenset(other for other in ids if other in reach[node] and node in reach[other])
        for node in ids
        if node in reach[node]
    }
    assert len(cycles) == len(groups)
    assert {next(group for group in groups if path[0] in group) for path in cycles} == groups
    for path in cycles:
        group = next(group for group in groups if path[0] in group)
        assert set(path) <= group
        assert path[0] == min(group, key=ids.index)
    assert [path[0] for path in cycles] == sorted((path[0] for path in cycles), key=ids.index)


# --- properties: whole documents --------------------------------------------

PASS_THROUGH: dict[str, dict[str, Any]] = {
    "source": {"dataset_version_id": VERSION},
    "select": {"columns": ["id", "region", "amount"]},
    "filter": {"column": "id", "operator": "not_null"},
    "fill_null": {"column": "amount", "value": 0},
    "drop_duplicates": {},
    "group_by": {
        "keys": ["id", "region", "amount"],
        "aggregations": [{"function": "count", "alias": "n"}],
    },
    "sort": {"keys": [{"column": "id"}, {"column": "amount", "descending": True}]},
    "drop_null": {},
    "join": {"how": "full", "keys": [{"left": "id", "right": "id"}]},
    "output": {"dataset_name": "결과"},
}
#: Types with the single port "input" that keep the ``SALES`` columns.
MIDDLE_TYPES = sorted(set(PASS_THROUGH) - {"source", "output", "join"})
HANDLES = ["input", "input", "input", "left", "right", "other"]


def node_doc(node_id: str, node_type: str) -> dict[str, Any]:
    params = dict(PASS_THROUGH[node_type])
    if node_type == "join":
        # A suffix of its own, so joins can be nested without name clashes.
        params["right_suffix"] = f"_{node_id}"
    return {"id": node_id, "type": node_type, "params": params}


@st.composite
def documents(draw: st.DrawFn) -> dict[str, Any]:
    """A correct graph with a few random edits, so both valid and broken graphs occur.

    The base is a chain, optionally with a second source joined in. Every
    node's parameters fit the ``SALES`` columns and keep them, so whether the
    document is valid depends on its structure alone.
    """
    middle = draw(st.lists(st.sampled_from(MIDDLE_TYPES), max_size=5))
    types = ["source", *middle, "output"]
    nodes: list[dict[str, Any]] = [
        node_doc(f"n{index}", node_type) for index, node_type in enumerate(types)
    ]
    edges = [
        {"source": f"n{index}", "target": f"n{index + 1}", "target_handle": "input"}
        for index in range(len(types) - 1)
    ]
    if draw(st.booleans()):
        # Splice a join into one connection and feed its other side from a new source.
        spliced = edges[draw(st.integers(0, len(edges) - 1))]
        left, right = draw(st.permutations(["left", "right"]))
        nodes += [node_doc("j0", "join"), node_doc("s1", "source")]
        edges += [
            {"source": spliced["source"], "target": "j0", "target_handle": left},
            {"source": "s1", "target": "j0", "target_handle": right},
        ]
        spliced["source"] = "j0"
    for _ in range(draw(st.integers(0, 3))):
        ids: list[str] = [node["id"] for node in nodes]
        edit = draw(st.sampled_from(["add_edge", "drop_edge", "add_node", "retarget", "repeat_id"]))
        if edit == "add_edge":
            edges.append(
                {
                    "source": draw(st.sampled_from([*ids, "ghost"])),
                    "target": draw(st.sampled_from(ids)),
                    "target_handle": draw(st.sampled_from(HANDLES)),
                }
            )
        elif edit == "drop_edge" and edges:
            edges.pop(draw(st.integers(0, len(edges) - 1)))
        elif edit == "add_node":
            node_type = draw(st.sampled_from(sorted(PASS_THROUGH)))
            nodes.append(node_doc(f"n{len(nodes)}", node_type))
        elif edit == "retarget" and edges:
            edges[draw(st.integers(0, len(edges) - 1))]["target"] = draw(st.sampled_from(ids))
        elif edit == "repeat_id":
            nodes.append({**draw(st.sampled_from(nodes))})
    return {
        "schema_version": 1,
        "nodes": draw(st.permutations(nodes)),
        "edges": draw(st.permutations(edges)),
    }


def structurally_valid(document: dict[str, Any]) -> bool:
    """The structure rules, restated independently of the implementation."""
    nodes, edges = document["nodes"], document["edges"]
    types = {node["id"]: node["type"] for node in nodes}
    if len(types) != len(nodes) or not nodes:
        return False
    if any(edge["source"] not in types or edge["target"] not in types for edge in edges):
        return False
    for node_id, node_type in types.items():
        incoming = sorted(edge["target_handle"] for edge in edges if edge["target"] == node_id)
        if incoming != sorted(NODE_INPUT_PORTS[node_type]):
            return False
        outgoing = sum(1 for edge in edges if edge["source"] == node_id)
        if (outgoing == 0) != (node_type == "output"):
            return False
    kinds = list(types.values())
    if kinds.count("output") != 1 or "source" not in kinds:
        return False
    return not reaches_itself(list(types), [(edge["source"], edge["target"]) for edge in edges])


def known_edges(document: dict[str, Any]) -> list[tuple[str, str]]:
    ids = {node["id"] for node in document["nodes"]}
    return [
        (edge["source"], edge["target"])
        for edge in document["edges"]
        if edge["source"] in ids and edge["target"] in ids
    ]


@PROPERTY
@given(documents())
def test_property_any_cycle_is_rejected_as_a_cycle(document: dict[str, Any]) -> None:
    parsed = PipelineGraph.model_validate(document)
    cyclic = reaches_itself([node["id"] for node in document["nodes"]], known_edges(document))

    analysis = analyze_graph(parsed, resolve)

    assert analysis.has_cycle == cyclic
    assert (analysis.order is None) == cyclic
    if cyclic:
        assert not analysis.valid
        with pytest.raises(GraphValidationError) as error:
            compile_graph(parsed, resolve)
        assert error.value.has_cycle


@PROPERTY
@given(documents())
def test_property_validity_matches_the_structure_rules(document: dict[str, Any]) -> None:
    analysis = analyze_graph(PipelineGraph.model_validate(document), resolve)

    assert analysis.valid == structurally_valid(document)
    assert all(issue.message for issue in analysis.issues)
    assert {issue.code for issue in analysis.issues} <= {CYCLE_CODE, INVALID_CODE}


@PROPERTY
@given(documents())
def test_property_execution_order_respects_every_connection(document: dict[str, Any]) -> None:
    analysis = analyze_graph(PipelineGraph.model_validate(document), resolve)
    assume(analysis.order is not None)
    order = analysis.order or []

    assert sorted(order) == sorted({node["id"] for node in document["nodes"]})
    position = {node_id: index for index, node_id in enumerate(order)}
    assert all(position[source] < position[target] for source, target in known_edges(document))
    # A node is typed only after everything it reads from.
    for node_id, compiled in analysis.compiled.items():
        assert all(source in analysis.compiled for source in compiled.inputs.values())
        assert all(position[source] < position[node_id] for source in compiled.inputs.values())


@PROPERTY
@given(documents())
def test_property_a_valid_graph_is_complete_and_connected(document: dict[str, Any]) -> None:
    parsed = PipelineGraph.model_validate(document)
    analysis = analyze_graph(parsed, resolve)
    assume(analysis.valid)

    compiled = compile_graph(parsed, resolve)

    ids = [node["id"] for node in document["nodes"]]
    assert [item.node.id for item in compiled.order] == analysis.order
    assert sorted(item.node.id for item in compiled.order) == sorted(ids)
    for item in compiled.order:
        assert tuple(item.inputs) == NODE_INPUT_PORTS[item.node.type]
    # Every node contributes to the one output.
    feeds: dict[str, set[str]] = {node_id: set() for node_id in ids}
    for item in compiled.order:
        for source in item.inputs.values():
            feeds[source].add(item.node.id)
    reached, frontier = {compiled.output.node.id}, [compiled.output.node.id]
    while frontier:
        current = frontier.pop()
        for node_id in ids:
            if current in feeds[node_id] and node_id not in reached:
                reached.add(node_id)
                frontier.append(node_id)
    assert reached == set(ids)


@PROPERTY
@given(documents(), st.randoms(use_true_random=False))
def test_property_the_verdict_does_not_depend_on_document_order(
    document: dict[str, Any], random: Any
) -> None:
    shuffled = {**document, "nodes": list(document["nodes"]), "edges": list(document["edges"])}
    random.shuffle(shuffled["nodes"])
    random.shuffle(shuffled["edges"])

    first = analyze_graph(PipelineGraph.model_validate(document), resolve)
    second = analyze_graph(PipelineGraph.model_validate(shuffled), resolve)

    assert (first.valid, first.has_cycle) == (second.valid, second.has_cycle)
    if first.valid:
        schemas = {node_id: item.schema for node_id, item in first.compiled.items()}
        assert schemas == {node_id: item.schema for node_id, item in second.compiled.items()}


# --- properties: inferred schema == executed schema --------------------------

TYPES: list[LogicalType] = ["integer", "float", "boolean", "string", "date", "datetime", "time"]
TEXT = st.text(alphabet="ab가 %_^$*.", max_size=4)
VALUES: dict[LogicalType, st.SearchStrategy[Any]] = {
    "integer": st.integers(-1000, 1000),
    "float": st.floats(-1e6, 1e6, allow_nan=False),
    "boolean": st.booleans(),
    "string": TEXT,
    "date": st.dates(dt.date(1990, 1, 1), dt.date(2090, 12, 31)),
    "datetime": st.datetimes(dt.datetime(1990, 1, 1), dt.datetime(2090, 12, 31)),
    "time": st.times(),
}
ORDERED: set[LogicalType] = {"integer", "float", "string", "date", "datetime", "time"}
NUMERIC: set[LogicalType] = {"integer", "float"}


def as_literal(value: Any) -> Any:
    """The JSON form of a value, as the editor would send it."""
    if isinstance(value, dt.datetime):
        return value.isoformat(sep=" ")
    if isinstance(value, dt.date | dt.time):
        return value.isoformat()
    return value


@st.composite
def tables(draw: st.DrawFn) -> pl.DataFrame:
    kinds = draw(st.lists(st.sampled_from(TYPES), min_size=1, max_size=5))
    rows = draw(st.integers(0, 8))
    data = {
        f"c{index}": draw(st.lists(st.none() | VALUES[kind], min_size=rows, max_size=rows))
        for index, kind in enumerate(kinds)
    }
    return pl.DataFrame(
        data, schema={f"c{index}": POLARS_DTYPES[kind] for index, kind in enumerate(kinds)}
    )


def table_schema(frame: pl.DataFrame) -> TableSchema:
    by_dtype = {dtype: kind for kind, dtype in POLARS_DTYPES.items()}
    return TableSchema(
        tuple(ColumnSchema(name, by_dtype[dtype]) for name, dtype in frame.schema.items())
    )


#: Every type with the single port "input", for the random chains below.
CHAIN_TYPES = [*MIDDLE_TYPES, "rename"]


def draw_params(draw: st.DrawFn, node_type: str, schema: TableSchema, tag: str) -> dict[str, Any]:
    """Parameters that fit ``schema``."""
    names = schema.names
    column = draw(st.sampled_from(schema.columns))
    subset = st.lists(st.sampled_from(names), min_size=1, max_size=len(names), unique=True)
    if node_type == "select":
        return {"columns": draw(subset)}
    if node_type == "filter":
        operators = ["eq", "ne", "in", "is_null", "not_null"]
        if column.type in ORDERED:
            operators += ["gt", "gte", "lt", "lte"]
        operator = draw(st.sampled_from(operators))
        params: dict[str, Any] = {"column": column.name, "operator": operator}
        if operator == "in":
            values = draw(st.lists(VALUES[column.type], min_size=1, max_size=3))
            params["value"] = [as_literal(value) for value in values]
        elif operator not in {"is_null", "not_null"}:
            params["value"] = as_literal(draw(VALUES[column.type]))
        return params
    if node_type == "fill_null":
        return {"column": column.name, "value": as_literal(draw(VALUES[column.type]))}
    if node_type in {"drop_duplicates", "drop_null"}:
        return {"subset": draw(st.none() | subset)}
    if node_type == "sort":
        return {
            "keys": [{"column": name, "descending": draw(st.booleans())} for name in draw(subset)],
            "nulls": draw(st.sampled_from(["first", "last"])),
        }
    if node_type == "rename":
        chosen = draw(subset)
        return {
            "renames": [
                {"column": name, "new_name": f"r{tag}_{index}"} for index, name in enumerate(chosen)
            ]
        }
    aggregations = []
    for index in range(draw(st.integers(1, 3))):
        target = draw(st.sampled_from(schema.columns))
        functions = ["count"]
        if target.type in NUMERIC:
            functions += ["sum", "mean"]
        if target.type in ORDERED:
            functions += ["min", "max"]
        function = draw(st.sampled_from(functions))
        whole_rows = function == "count" and draw(st.booleans())
        aggregations.append(
            {
                "function": function,
                "column": None if whole_rows else target.name,
                "alias": f"{tag}_{index}",
            }
        )
    return {"keys": draw(subset), "aggregations": aggregations}


@st.composite
def pipelines(draw: st.DrawFn) -> tuple[pl.DataFrame, dict[str, Any]]:
    """A table and a valid chain of nodes over it."""
    frame = draw(tables())
    schema = table_schema(frame)
    graph_settings = GraphSettings(on_null_comparison=draw(st.sampled_from(["exclude", "include"])))
    nodes = [src("n0")]
    for index in range(1, draw(st.integers(0, 5)) + 1):
        node_type = draw(st.sampled_from(CHAIN_TYPES))
        node = {
            "id": f"n{index}",
            "type": node_type,
            "params": draw_params(draw, node_type, schema, f"a{index}"),
        }
        parsed = PipelineGraph.model_validate(
            {"schema_version": 1, "nodes": [node], "edges": []}
        ).nodes[0]
        schema = infer_schema(parsed, {INPUT_PORT: schema}, graph_settings)
        nodes.append(node)
    nodes.append(out(f"n{len(nodes)}"))
    edges = [
        {"source": a["id"], "target": b["id"], "target_handle": "input"}
        for a, b in itertools.pairwise(nodes)
    ]
    document = {
        "schema_version": 1,
        "nodes": nodes,
        "edges": edges,
        "settings": {"on_null_comparison": graph_settings.on_null_comparison},
    }
    return frame, document


def execute(
    compiled: CompiledGraph, frame: pl.DataFrame, graph_settings: GraphSettings
) -> dict[str, pl.DataFrame]:
    """Run every node and check its result against the schema inferred for it."""
    lazy: dict[str, pl.LazyFrame] = {}
    results: dict[str, pl.DataFrame] = {}
    for item in compiled.order:
        if item.node.type == "source":
            inputs = {INPUT_PORT: frame.lazy()}
            schemas = {INPUT_PORT: item.schema}
        else:
            inputs = {port: lazy[source] for port, source in item.inputs.items()}
            schemas = {port: compiled.node(source).schema for port, source in item.inputs.items()}
        lazy[item.node.id] = build(item.node, inputs, schemas, graph_settings)
        # ``collect`` raises when the result's columns or types differ from ``item.schema``.
        results[item.node.id] = collect(lazy[item.node.id], item.schema)
    return results


def resolver_for(frame: pl.DataFrame) -> Callable[[str], TableSchema]:
    return lambda _version_id: table_schema(frame)


@EXECUTION_PROPERTY
@given(pipelines())
def test_property_every_node_produces_exactly_its_inferred_schema(
    case: tuple[pl.DataFrame, dict[str, Any]],
) -> None:
    frame, document = case
    parsed = PipelineGraph.model_validate(document)

    compiled = compile_graph(parsed, resolver_for(frame))
    results = execute(compiled, frame, parsed.settings)

    for item in compiled.order:
        result = results[item.node.id]
        assert result.columns == item.schema.names
        assert dict(result.schema) == item.schema.polars_schema()
    # Row-count rules that hold for every node of these types.
    for item in compiled.order:
        if item.node.type == "source":
            continue
        before = results[item.inputs[INPUT_PORT]].height
        after = results[item.node.id].height
        if item.node.type in {"select", "fill_null", "rename", "sort", "output"}:
            assert after == before
        else:
            assert after <= before
        if item.node.type == "fill_null":
            assert results[item.node.id][item.node.params.column].null_count() == 0


@EXECUTION_PROPERTY
@given(pipelines(), st.randoms(use_true_random=False))
def test_property_result_is_the_same_however_the_document_is_ordered(
    case: tuple[pl.DataFrame, dict[str, Any]], random: Any
) -> None:
    frame, document = case
    shuffled = {**document, "nodes": list(document["nodes"]), "edges": list(document["edges"])}
    random.shuffle(shuffled["nodes"])
    random.shuffle(shuffled["edges"])

    outputs = []
    for candidate in (document, shuffled, document):
        parsed = PipelineGraph.model_validate(candidate)
        compiled = compile_graph(parsed, resolver_for(frame))
        outputs.append(execute(compiled, frame, parsed.settings)[compiled.output.node.id])

    assert outputs[0].equals(outputs[1], null_equal=True)
    assert outputs[0].equals(outputs[2], null_equal=True)


@EXECUTION_PROPERTY
@given(pipelines(), st.data())
def test_property_breaking_a_valid_graph_is_caught_before_execution(
    case: tuple[pl.DataFrame, dict[str, Any]], data: st.DataObject
) -> None:
    frame, document = case
    nodes, edges = document["nodes"], document["edges"]
    resolver = resolver_for(frame)
    assert analyze_graph(PipelineGraph.model_validate(document), resolver).valid

    # 1. A connection back to an earlier node closes a loop.
    later = data.draw(st.integers(1, len(nodes) - 1))
    earlier = data.draw(st.integers(1, later)) if later > 0 else 0
    looped = {
        **document,
        "edges": [
            *edges,
            {
                "source": nodes[later]["id"],
                "target": nodes[earlier]["id"],
                "target_handle": "input",
            },
        ],
    }
    analysis = analyze_graph(PipelineGraph.model_validate(looped), resolver)
    assert analysis.has_cycle
    assert not analysis.valid

    # 2. Removing any connection leaves an input unconnected.
    removed = data.draw(st.integers(0, len(edges) - 1))
    cut = {**document, "edges": [edge for index, edge in enumerate(edges) if index != removed]}
    analysis = analyze_graph(PipelineGraph.model_validate(cut), resolver)
    assert (INVALID_CODE, edges[removed]["target"], "input") in issue_set(analysis)

    # 3. Columns the source no longer has are reported at the first node using them.
    renamed = TableSchema(
        tuple(
            ColumnSchema(f"zz_{column.name}", column.type) for column in table_schema(frame).columns
        )
    )
    analysis = analyze_graph(PipelineGraph.model_validate(document), lambda _id: renamed)
    uses_columns = [
        node["id"]
        for node in nodes[1:-1]
        if node["type"] not in {"drop_duplicates", "drop_null"}
        or node["params"]["subset"] is not None
    ]
    if uses_columns:
        assert not analysis.valid
        assert [issue.node_id for issue in analysis.issues] == [uses_columns[0]]
        assert uses_columns[0] not in analysis.compiled
    else:
        assert analysis.valid
