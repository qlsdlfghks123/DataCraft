"""Graph compilation: structure checks, topological order and schema inference.

``analyze_graph`` inspects a parsed ``PipelineGraph`` and reports every issue
it can find together with the schema of each node it could infer.
``compile_graph`` is the strict form used before execution: it returns the
ordered, fully typed graph or raises ``GraphValidationError``.
Nothing is executed here.

Rules checked, in this order:

* Structure - node ids are unique and every connection joins two existing
  nodes.
* Ports - each input port of a node takes exactly one connection (a source
  has no input port), an output node feeds nothing, and every other node
  feeds at least one node. A result may fan out to several nodes.
* Cycles - looked for in *every* connection of the document, including ones
  already refused by a port rule, so a loop is always named as a loop.
* Parameters and types - each node is checked against the columns that reach
  it, in execution order (``app.domain.nodes.infer_schema``).
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping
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
    #: The graph is still being set up here (nothing chosen, typed or connected
    #: yet) rather than wrong. It still blocks a run (T30).
    incomplete: bool = False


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

    @property
    def has_cycle(self) -> bool:
        return any(issue.code == CYCLE_CODE for issue in self.issues)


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
        issues.append(GraphIssue(INVALID_CODE, "노드가 하나도 없습니다.", incomplete=True))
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
                    GraphIssue(
                        INVALID_CODE, "입력이 연결되지 않았습니다.", node.id, port, incomplete=True
                    )
                )
        if isinstance(node, OutputNode):
            if outgoing[node.id]:
                issues.append(
                    GraphIssue(INVALID_CODE, "결과 저장 노드 뒤에는 연결할 수 없습니다.", node.id)
                )
        elif outgoing[node.id] == 0:
            issues.append(
                GraphIssue(
                    INVALID_CODE,
                    "이 노드의 결과가 어디에도 쓰이지 않습니다.",
                    node.id,
                    incomplete=True,
                )
            )

    output_count = sum(1 for node in nodes.values() if isinstance(node, OutputNode))
    if output_count == 0:
        issues.append(GraphIssue(INVALID_CODE, "결과 저장 노드가 필요합니다.", incomplete=True))
    elif output_count > 1:
        issues.append(GraphIssue(INVALID_CODE, "결과 저장 노드는 하나만 둘 수 있습니다."))
    if not any(isinstance(node, SourceNode) for node in nodes.values()):
        issues.append(GraphIssue(INVALID_CODE, "데이터 원본 노드가 필요합니다.", incomplete=True))
    return issues, wiring


def _orderable(node_ids: list[str], dependencies: Mapping[str, Collection[str]]) -> list[str]:
    """Kahn's algorithm: the nodes that can be ordered, in order.

    A node on a cycle, or one that depends on such a node, is left out.
    """
    position = {node_id: index for index, node_id in enumerate(node_ids)}
    needs = {node_id: set(dependencies.get(node_id, ())) for node_id in node_ids}
    dependents: dict[str, list[str]] = {node_id: [] for node_id in node_ids}
    for target in node_ids:
        for source in needs[target]:
            dependents[source].append(target)

    remaining = {node_id: len(needs[node_id]) for node_id in node_ids}
    ready = deque(node_id for node_id in node_ids if remaining[node_id] == 0)
    order: list[str] = []
    while ready:
        current = ready.popleft()
        order.append(current)
        for dependent in sorted(dependents[current], key=position.__getitem__):
            remaining[dependent] -= 1
            if remaining[dependent] == 0:
                ready.append(dependent)
    return order


def topological_order(
    node_ids: list[str], dependencies: Mapping[str, Collection[str]]
) -> list[str] | None:
    """Every node after the nodes it depends on, or ``None`` when there is a cycle.

    ``dependencies`` maps a node to the nodes it reads from. Ties are broken by
    the position in ``node_ids``, so the same graph always gives the same order.
    """
    order = _orderable(node_ids, dependencies)
    return order if len(order) == len(node_ids) else None


def _closed_path(start: str, members: set[str], successors: Mapping[str, list[str]]) -> list[str]:
    """The shortest path inside ``members`` that leaves ``start`` and returns to it."""
    previous: dict[str, str] = {}
    queue = deque([start])
    while queue:
        current = queue.popleft()
        for following in successors[current]:
            if following == start:
                path = [current]
                while path[-1] != start:
                    path.append(previous[path[-1]])
                return path[::-1]
            if following in members and following not in previous:
                previous[following] = current
                queue.append(following)
    raise AssertionError("a strongly connected group always has a closed path")  # pragma: no cover


def find_cycles(node_ids: list[str], edges: Iterable[tuple[str, str]]) -> list[list[str]]:
    """One closed path for every group of nodes that can reach one another.

    ``edges`` are ``(source, target)`` pairs between ``node_ids``. A path
    ``[a, b, c]`` means ``a -> b -> c -> a``; it starts at the group's first
    node in ``node_ids``. Self-connections are not looked at here. The groups
    are the strongly connected components (Tarjan's algorithm, iterative so a
    long chain cannot exhaust the call stack).
    """
    successors: dict[str, list[str]] = {node_id: [] for node_id in node_ids}
    for source, target in edges:
        if source != target and target not in successors[source]:
            successors[source].append(target)

    index: dict[str, int] = {}
    low: dict[str, int] = {}
    stack: list[str] = []
    on_stack: set[str] = set()
    groups: list[set[str]] = []

    def visit(node_id: str) -> Iterator[str]:
        index[node_id] = low[node_id] = len(index)
        stack.append(node_id)
        on_stack.add(node_id)
        return iter(successors[node_id])

    for root in node_ids:
        if root in index:
            continue
        work = [(root, visit(root))]
        while work:
            current, pending = work[-1]
            descended = False
            for following in pending:
                if following not in index:
                    work.append((following, visit(following)))
                    descended = True
                    break
                if following in on_stack:
                    low[current] = min(low[current], index[following])
            if descended:
                continue
            work.pop()
            if work:
                parent = work[-1][0]
                low[parent] = min(low[parent], low[current])
            if low[current] == index[current]:
                group: set[str] = set()
                while True:
                    member = stack.pop()
                    on_stack.discard(member)
                    group.add(member)
                    if member == current:
                        break
                if len(group) > 1:
                    groups.append(group)

    position = {node_id: place for place, node_id in enumerate(node_ids)}
    starts = sorted(
        ((min(group, key=position.__getitem__), group) for group in groups),
        key=lambda item: position[item[0]],
    )
    return [_closed_path(start, group, successors) for start, group in starts]


_MAX_CYCLE_NODES_IN_MESSAGE = 6


def _cycle_issue(path: list[str]) -> GraphIssue:
    shown = path[:_MAX_CYCLE_NODES_IN_MESSAGE]
    tail = [path[0]] if len(shown) == len(path) else ["…", path[0]]
    return GraphIssue(
        CYCLE_CODE,
        f"노드 연결이 순환합니다: {' → '.join([*shown, *tail])}. 이 중 연결 하나를 끊어 주세요.",
        path[0],
    )


def analyze_graph(graph: PipelineGraph, resolve_source: SourceResolver) -> GraphAnalysis:
    """Find every issue and infer as many node schemas as possible.

    A node is inferred only when all of its inputs were, so one problem is
    reported once (at the node that has it) and not again downstream. Nodes
    on a cycle, and nodes that read from one, are not inferred.
    """
    issues, wiring = _structure_issues(graph)
    nodes = {node.id: node for node in graph.nodes}
    # Every connection between existing nodes counts, also one a port rule refused.
    pairs = [
        (edge.source, edge.target)
        for edge in graph.edges
        if edge.source in nodes and edge.target in nodes and edge.source != edge.target
    ]
    issues.extend(_cycle_issue(path) for path in find_cycles(list(nodes), pairs))
    has_cycle = any(issue.code == CYCLE_CODE for issue in issues)

    dependencies: dict[str, set[str]] = {}
    for source, target in pairs:
        dependencies.setdefault(target, set()).add(source)
    order_ids = _orderable(list(nodes), dependencies)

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
                            incomplete=True,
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
            issues.append(
                GraphIssue(
                    INVALID_CODE, exc.message, exc.node_id, exc.field, incomplete=exc.incomplete
                )
            )
            continue
        compiled[node_id] = CompiledNode(
            node=node, inputs={port: wiring[node_id][port] for port in ports}, schema=schema
        )
    return GraphAnalysis(
        issues=issues,
        order=None if has_cycle else order_ids,
        compiled=compiled,
        sources=sources,
    )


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
