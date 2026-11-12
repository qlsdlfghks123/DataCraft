"""Graph compilation: structure checks, topological order and schema inference.

``analyze_graph`` inspects a parsed ``PipelineGraph`` and reports every issue
it can find together with the schema of each node it could infer.
``compile_graph`` is the strict form used before execution: it returns the
ordered, fully typed graph or raises ``GraphValidationError``.
Nothing is executed here.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field

from app.domain.nodes import (
    INPUT_PORT,
    NODE_INPUT_PORTS,
    NodeValidationError,
    TableSchema,
    infer_schema,
)
from app.domain.pipeline import Node, OutputNode, PipelineGraph, SourceNode

CYCLE_CODE = "PIPELINE_CYCLE"
INVALID_CODE = "PIPELINE_INVALID"

#: Returns the schema of a dataset version, or raises ``SourceUnavailable``.
SourceResolver = Callable[[str], TableSchema]


class SourceUnavailable(Exception):
    """The dataset version of a source node cannot be used. ``message`` is user-facing."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class GraphIssue:
    code: str
    message: str
    node_id: str | None = None
    field: str | None = None


class GraphValidationError(Exception):
    def __init__(self, issues: list[GraphIssue]) -> None:
        super().__init__(f"{len(issues)} graph issue(s)")
        self.issues = issues

    @property
    def has_cycle(self) -> bool:
        return any(issue.code == CYCLE_CODE for issue in self.issues)


@dataclass(frozen=True)
class CompiledNode:
    node: Node
    #: Input port -> id of the node feeding it.
    inputs: dict[str, str]
    schema: TableSchema


@dataclass(frozen=True)
class CompiledGraph:
    #: Nodes in execution order (every node after the nodes it reads from).
    order: list[CompiledNode]
    output: CompiledNode
    #: ``(node id, dataset version id)`` of every source node, in execution order.
    sources: list[tuple[str, str]] = field(default_factory=list)

    def node(self, node_id: str) -> CompiledNode:
        for compiled in self.order:
            if compiled.node.id == node_id:
                return compiled
        raise KeyError(node_id)


@dataclass(frozen=True)
class GraphAnalysis:
    """Everything known about a graph, valid or not."""

    issues: list[GraphIssue]
    #: Execution order, or ``None`` when the graph has a cycle.
    order: list[str] | None
    #: Nodes whose schema could be inferred, keyed by node id.
    compiled: dict[str, CompiledNode]
    sources: list[tuple[str, str]]

    @property
    def valid(self) -> bool:
        return not self.issues


def _structure_issues(graph: PipelineGraph) -> tuple[list[GraphIssue], dict[str, dict[str, str]]]:
    """Check ids, edges and ports. Returns the issues and each node's input wiring."""
    issues: list[GraphIssue] = []
    nodes: dict[str, Node] = {}
    for node in graph.nodes:
        if node.id in nodes:
            issues.append(
                GraphIssue(INVALID_CODE, f"노드 ID ‘{node.id}’이(가) 중복됩니다.", node.id)
            )
        nodes[node.id] = node
    if not nodes:
        issues.append(GraphIssue(INVALID_CODE, "노드가 하나도 없습니다."))
        return issues, {}

    wiring: dict[str, dict[str, str]] = {node_id: {} for node_id in nodes}
    outgoing: dict[str, int] = dict.fromkeys(nodes, 0)
    for edge in graph.edges:
        if edge.source not in nodes or edge.target not in nodes:
            issues.append(
                GraphIssue(INVALID_CODE, "존재하지 않는 노드를 가리키는 연결이 있습니다.")
            )
            continue
        if edge.source == edge.target:
            issues.append(
                GraphIssue(CYCLE_CODE, "노드를 자기 자신에게 연결할 수 없습니다.", edge.target)
            )
            continue
        target = nodes[edge.target]
        if edge.target_handle not in NODE_INPUT_PORTS[target.type]:
            issues.append(
                GraphIssue(
                    INVALID_CODE,
                    "이 노드에는 해당 입력 단자가 없습니다.",
                    edge.target,
                    edge.target_handle,
                )
            )
            continue
        if edge.target_handle in wiring[edge.target]:
            issues.append(
                GraphIssue(
                    INVALID_CODE,
                    "입력 하나에는 연결을 하나만 할 수 있습니다.",
                    edge.target,
                    edge.target_handle,
                )
            )
            continue
        wiring[edge.target][edge.target_handle] = edge.source
        outgoing[edge.source] += 1

    for node in nodes.values():
        for port in NODE_INPUT_PORTS[node.type]:
            if port not in wiring[node.id]:
                issues.append(
                    GraphIssue(INVALID_CODE, "입력이 연결되지 않았습니다.", node.id, port)
                )
        if isinstance(node, OutputNode):
            if outgoing[node.id]:
                issues.append(
                    GraphIssue(INVALID_CODE, "결과 저장 노드 뒤에는 연결할 수 없습니다.", node.id)
                )
        elif outgoing[node.id] == 0:
            issues.append(
                GraphIssue(INVALID_CODE, "이 노드의 결과가 어디에도 쓰이지 않습니다.", node.id)
            )

    output_count = sum(1 for node in nodes.values() if isinstance(node, OutputNode))
    if output_count == 0:
        issues.append(GraphIssue(INVALID_CODE, "결과 저장 노드가 필요합니다."))
    elif output_count > 1:
        issues.append(GraphIssue(INVALID_CODE, "결과 저장 노드는 하나만 둘 수 있습니다."))
    if not any(isinstance(node, SourceNode) for node in nodes.values()):
        issues.append(GraphIssue(INVALID_CODE, "데이터 원본 노드가 필요합니다."))
    return issues, wiring


def topological_order(node_ids: list[str], wiring: dict[str, dict[str, str]]) -> list[str] | None:
    """Kahn's algorithm. Returns ``None`` when the wiring contains a cycle.

    Ties are broken by the order of ``node_ids`` so the result is deterministic.
    """
    remaining = {node_id: len(set(wiring.get(node_id, {}).values())) for node_id in node_ids}
    dependents: dict[str, list[str]] = {node_id: [] for node_id in node_ids}
    for target, ports in wiring.items():
        for source in set(ports.values()):
            dependents[source].append(target)

    ready = deque(node_id for node_id in node_ids if remaining[node_id] == 0)
    order: list[str] = []
    position = {node_id: index for index, node_id in enumerate(node_ids)}
    while ready:
        current = ready.popleft()
        order.append(current)
        for dependent in sorted(dependents[current], key=position.__getitem__):
            remaining[dependent] -= 1
            if remaining[dependent] == 0:
                ready.append(dependent)
    return order if len(order) == len(node_ids) else None


def analyze_graph(graph: PipelineGraph, resolve_source: SourceResolver) -> GraphAnalysis:
    """Find every issue and infer as many node schemas as possible.

    A node is inferred only when all of its inputs were, so one problem is
    reported once (at the node that has it) and not again downstream.
    """
    issues, wiring = _structure_issues(graph)
    nodes = {node.id: node for node in graph.nodes}
    order_ids = topological_order(list(nodes), wiring) if nodes else []
    if order_ids is None:
        issues.append(GraphIssue(CYCLE_CODE, "노드 연결이 순환합니다. 순환을 끊어 주세요."))
        return GraphAnalysis(issues=issues, order=None, compiled={}, sources=[])

    compiled: dict[str, CompiledNode] = {}
    sources: list[tuple[str, str]] = []
    for node_id in order_ids:
        node = nodes[node_id]
        ports = NODE_INPUT_PORTS[node.type]
        try:
            if isinstance(node, SourceNode):
                version_id = node.params.dataset_version_id
                if version_id is None:
                    issues.append(
                        GraphIssue(
                            INVALID_CODE,
                            "원본 데이터셋을 선택해 주세요.",
                            node.id,
                            "dataset_version_id",
                        )
                    )
                    continue
                input_schemas = {INPUT_PORT: resolve_source(version_id)}
                sources.append((node.id, version_id))
            else:
                wired = wiring[node_id]
                if any(port not in wired or wired[port] not in compiled for port in ports):
                    continue
                input_schemas = {port: compiled[wired[port]].schema for port in ports}
            schema = infer_schema(node, input_schemas, graph.settings)
        except SourceUnavailable as exc:
            issues.append(GraphIssue(INVALID_CODE, exc.message, node.id, "dataset_version_id"))
            continue
        except NodeValidationError as exc:
            issues.append(GraphIssue(INVALID_CODE, exc.message, exc.node_id, exc.field))
            continue
        compiled[node_id] = CompiledNode(node=node, inputs=dict(wiring[node_id]), schema=schema)
    return GraphAnalysis(issues=issues, order=order_ids, compiled=compiled, sources=sources)


def compile_graph(graph: PipelineGraph, resolve_source: SourceResolver) -> CompiledGraph:
    """Validate ``graph`` completely, or raise ``GraphValidationError``."""
    analysis = analyze_graph(graph, resolve_source)
    if not analysis.valid or analysis.order is None:
        raise GraphValidationError(analysis.issues)
    output = next(c for c in analysis.compiled.values() if isinstance(c.node, OutputNode))
    return CompiledGraph(
        order=[analysis.compiled[node_id] for node_id in analysis.order],
        output=output,
        sources=analysis.sources,
    )
