"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
} from "@xyflow/react";
import {
  CircleCheck,
  CircleDot,
  CircleX,
  Maximize,
  Play,
  Save,
  Trash2,
  TriangleAlert,
  Workflow,
} from "lucide-react";
import { cn } from "cn";

import "@xyflow/react/dist/style.css";

import {
  AssistantPanel,
  type AssistantAnswer,
  type ContextChip,
} from "@/components/assistant/assistant-panel";
import { AssistantToggle, useAssistantOpen } from "@/components/assistant/assistant-toggle";
import {
  GraphProposalCard,
  GraphProposalError,
} from "@/components/assistant/graph-proposal-card";
import { ErrorNotice } from "@/components/error-notice";
import { NodeIcon } from "@/lib/pipeline/icons";
import {
  FLOW_NODE_TYPE,
  fromFlow,
  toFlowEdges,
  toFlowNodes,
  type FlowEdge,
  type FlowNode,
} from "@/components/pipelines/flow";
import {
  NodeCard,
  NodeIssuesContext,
  NodeRowsContext,
  OutdatedSourcesContext,
  SourceNamesContext,
} from "@/components/pipelines/node-card";
import {
  CastForm,
  CleanTextForm,
  ComputeForm,
  DropDuplicatesForm,
  DropNullForm,
  FillNullForm,
  FilterForm,
  GroupByForm,
  JoinForm,
  OutputForm,
  ParseDateForm,
  RenameForm,
  PivotForm,
  SelectForm,
  SortForm,
  SourceForm,
  UnionForm,
  WindowForm,
} from "@/components/pipelines/node-forms";
import { CheckForm } from "@/components/pipelines/expectation-rules";
import { RunPanel } from "@/components/pipelines/run-panel";
import {
  MAX_UNDO,
  describeUndo,
  removalOf,
  undoDiscardsEdits,
  undoEntry,
  type Removal,
  type UndoEntry,
} from "@/components/pipelines/undo";
import { ValidationPanel } from "@/components/pipelines/validation-panel";
import { DraftNotice, LeaveGuard } from "@/components/unsaved-changes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { askPipeline, previewPipelineContext } from "@/lib/api/assistant";
import { ApiError, toApiError } from "@/lib/api/client";
import {
  cancelRun,
  countNodeRows,
  getPipeline,
  getSourceVersions,
  listRuns,
  retryRun,
  runPipeline,
  updatePipeline,
  validateGraph,
} from "@/lib/api/pipelines";
import { listDatasets } from "@/lib/api/datasets";
import { useApiQuery } from "@/lib/api/use-api-query";
import { draftKey } from "@/lib/drafts";
import { useDraft } from "@/lib/use-draft";
import {
  GRAPH_SETTING_LABELS,
  FIRST_HANDLE,
  INPUT_HANDLE,
  LEFT_HANDLE,
  NODE_TYPES,
  NULL_COMPARISON_LABELS,
  RIGHT_HANDLE,
  SECOND_HANDLE,
  addNode as addGraphNode,
  applyProposal,
  autoLayout,
  connectableSources,
  inputColumns,
  upstreamSources,
  inputOf,
  nodeSummary,
  nodeTypeInfo,
  normalizeSettings,
  semanticKey,
  setNodeInput,
  wouldCreateCycle,
} from "@/lib/pipeline/model";
import { rowCountChange, rowCountLine } from "@/lib/pipeline/row-counts";
import {
  changesBreakColumns,
  describeColumnChanges,
  outdatedSources,
  sourceNamesOf,
  sourceVersionKey,
  withLatestSources,
} from "@/lib/pipeline/sources";
import { RUN_POLL_INTERVAL_MS, activeRun } from "@/lib/pipeline/runs";
import { isIncomplete } from "@/lib/pipeline/validation";
import type {
  AssistantTurn,
  GraphIssue,
  GraphNode,
  GraphNodeType,
  NodeRowCounts,
  NullComparisonPolicy,
  Pipeline,
  PipelineAssistantRequest,
  PipelineGraph,
  PipelineProposal,
  SchemaColumn,
  SourceVersion,
} from "@/lib/types/api";
import { NATIVE_SELECT_CLASS } from "@/lib/ui/native-select";
import { useResolvedTheme } from "@/lib/use-theme";

const NODE_COMPONENTS = { [FLOW_NODE_TYPE]: NodeCard };
const FIT_VIEW_OPTIONS = { padding: 0.2, maxZoom: 1 };
const VALIDATION_DELAY_MS = 400;
const SELECT_CLASS = `${NATIVE_SELECT_CLASS} w-full`;

/** React Flow colors from the app tokens (its stylesheet reads these variables). */
const CANVAS_STYLE = {
  "--xy-background-pattern-dots-color-default": "var(--border)",
  "--xy-edge-stroke-default": "var(--muted-foreground)",
  "--xy-edge-stroke-selected-default": "var(--primary)",
  "--xy-handle-background-color-default": "var(--muted-foreground)",
  "--xy-handle-border-color-default": "var(--card)",
  "--xy-controls-button-background-color-default": "var(--card)",
  "--xy-controls-button-border-color-default": "var(--border)",
  // Without a "-default" suffix these win over React Flow's dark defaults, so
  // the canvas and its controls use the app tokens in both themes (ADR-041).
  "--xy-background-color": "transparent",
  "--xy-controls-button-background-color": "var(--card)",
  "--xy-controls-button-background-color-hover": "var(--muted)",
  "--xy-controls-button-color": "var(--foreground)",
  "--xy-controls-button-color-hover": "var(--foreground)",
  "--xy-controls-button-border-color": "var(--border)",
  "--xy-attribution-background-color": "transparent",
} as React.CSSProperties;

/** What an unsaved pipeline draft keeps (`lib/drafts.ts`). */
type PipelineDraft = { name: string; graph: PipelineGraph };

const ASSISTANT_NOTE =
  "데이터 행은 보내지 않습니다. 그래프 안의 필터 값도 함께 보냅니다. ‘데이터셋 열 정보’를 꺼도 그래프와 검증 문제에 나오는 열 이름은 보냅니다.";

/**
 * An answer of the AI assistant as this screen keeps it: the checked proposal
 * (or why there is none) and `semanticKey` of the graph the question was
 * asked about, so the card can tell when the canvas changed since.
 */
type ProposalPayload = {
  proposal: PipelineProposal | null;
  error: string | null;
  askedKey: string;
};

/** True when a key press is meant for a text field, not for the canvas. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function PipelineEditorScreen() {
  const { id } = useParams<{ id: string }>();
  const pipeline = useApiQuery(`pipeline:${id}`, (signal) => getPipeline(id, signal));

  if (pipeline.error) {
    return (
      <ErrorNotice
        title={
          pipeline.error.status === 404
            ? "파이프라인을 찾을 수 없습니다"
            : "파이프라인을 불러오지 못했습니다"
        }
        error={pipeline.error}
        onRetry={pipeline.error.status === 404 ? undefined : pipeline.reload}
      />
    );
  }
  if (pipeline.data === null) {
    return (
      <p role="status" className="py-16 text-center text-sm text-muted-foreground">
        파이프라인을 불러오는 중입니다…
      </p>
    );
  }
  return (
    <ReactFlowProvider>
      {/* Remount when another pipeline is opened so no state leaks between them. */}
      <PipelineEditor key={pipeline.data.id} initial={pipeline.data} />
    </ReactFlowProvider>
  );
}

function PipelineEditor({ initial }: { initial: Pipeline }) {
  const nameId = useId();
  const policyId = useId();
  const inputSelectId = useId();
  const undoNoteId = useId();
  const initialGraph = initial.current_revision.graph;
  const { fitView } = useReactFlow();
  const theme = useResolvedTheme();

  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(
    toFlowNodes(initialGraph),
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(
    toFlowEdges(initialGraph.edges),
  );
  const [name, setName] = useState(initial.name);
  const [policy, setPolicy] = useState<NullComparisonPolicy>(
    initialGraph.settings?.on_null_comparison ?? "exclude",
  );
  const [revisionNumber, setRevisionNumber] = useState(
    initial.current_revision.revision_number,
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  // Runs: the one this screen started is shown in full; a request in flight
  // (start, cancel, retry) blocks the buttons that would send another.
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  const [runRequest, setRunRequest] = useState<"start" | "cancel" | "retry" | null>(null);
  const [runError, setRunError] = useState<ApiError | null>(null);
  // Removals and applied AI proposals, newest last, for "실행 취소".
  const [undoEntries, setUndoEntries] = useState<UndoEntry[]>([]);
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const [assistantOpen, setAssistantOpen] = useAssistantOpen();
  const [includeColumns, setIncludeColumns] = useState(true);

  const graph = useMemo(
    () => fromFlow(nodes, edges, { on_null_comparison: policy }),
    [nodes, edges, policy],
  );
  const graphEdges = graph.edges;
  // The content of the graph without its layout.
  const graphKey = useMemo(() => semanticKey(graph), [graph]);
  const currentKey = useMemo(() => JSON.stringify({ name, graph }), [name, graph]);
  const [savedKey, setSavedKey] = useState(currentKey);
  const dirty = currentKey !== savedKey;
  const draft = useDraft<PipelineDraft>({
    storageKey: draftKey("pipeline", initial.id),
    payload: { name, graph },
    dirty,
    base: `revision-${revisionNumber}`,
  });

  // Validation follows the content of the graph, not its layout.
  const validationKey = useDebounced(graphKey, VALIDATION_DELAY_MS);
  const validation = useApiQuery(`validate:${initial.id}:${validationKey}`, (signal) =>
    validateGraph(initial.id, graph, signal),
  );
  const issues: GraphIssue[] = useMemo(
    () => validation.data?.issues ?? [],
    [validation.data],
  );
  const nodeSchemas = useMemo(
    () => validation.data?.node_schemas ?? {},
    [validation.data],
  );
  const issuesByNode = useMemo(() => {
    const grouped = new Map<string, GraphIssue[]>();
    for (const issue of issues) {
      if (issue.node_id) {
        grouped.set(issue.node_id, [...(grouped.get(issue.node_id) ?? []), issue]);
      }
    }
    return grouped;
  }, [issues]);
  const valid = validation.data?.valid === true && !validation.isLoading;

  const runs = useApiQuery(`runs:${initial.id}`, (signal) => listRuns(initial.id, signal));
  const reloadRuns = runs.reload;
  const unfinishedRun = runs.data ? activeRun(runs.data.items) : null;
  useEffect(() => {
    // While a run is unfinished, ask again shortly after each answer arrives.
    if (unfinishedRun === null) {
      return;
    }
    const timer = setTimeout(reloadRuns, RUN_POLL_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [runs.data, unfinishedRun, reloadRuns]);

  // The version each source reads and whether a newer one exists (T40). Asked
  // again whenever a source points at another version.
  const sourcesKey = sourceVersionKey(graph);
  const sourceVersions = useApiQuery(
    `source-versions:${initial.id}:${sourcesKey}`,
    async (signal) => ({
      key: sourcesKey,
      items: (await getSourceVersions(initial.id, graph, signal)).items,
    }),
  );
  // Only an answer for the sources as they are now; never a stale one.
  const sourceItems: SourceVersion[] = useMemo(
    () =>
      sourceVersions.data !== null && sourceVersions.data.key === sourcesKey
        ? sourceVersions.data.items
        : [],
    [sourceVersions.data, sourcesKey],
  );
  const outdated = useMemo(() => outdatedSources(sourceItems), [sourceItems]);
  const outdatedByNode = useMemo(
    () =>
      new Map(
        outdated.map((item) => [item.node_id, item.latest_version_number ?? 0] as const),
      ),
    [outdated],
  );

  // Names for source nodes, so two sources can be told apart: the latest
  // version of every dataset, and the version each source reads (also an
  // older one).
  const datasets = useApiQuery("pipeline-dataset-names", (signal) =>
    listDatasets({ limit: 1000 }, signal),
  );
  const sourceNames = useMemo(
    () =>
      new Map([
        ...(datasets.data?.items ?? []).flatMap((item) =>
          item.latest_version ? [[item.latest_version.id, item.name] as const] : [],
        ),
        ...sourceNamesOf(sourceVersions.data?.items ?? []),
      ]),
    [datasets.data, sourceVersions.data],
  );

  const selected = nodes.find((node) => node.selected)?.data.node ?? null;

  // Rows in and out of the selected node (T30), once what feeds it is typed.
  // The answer carries the key it was asked for, so counts of another node or
  // of an older graph are never shown as this one's (T27).
  const rowsReady =
    selected !== null &&
    (selected.type === "source"
      ? nodeSchemas[selected.id] !== undefined
      : nodeTypeInfo(selected.type).inputs.some((port) => {
          const feeding = inputOf(graphEdges, selected.id, port.handle);
          return feeding !== null && nodeSchemas[feeding] !== undefined;
        }));
  const rowsKey =
    selected !== null && rowsReady
      ? `rows:${initial.id}:${selected.id}:${validationKey}`
      : null;
  const rowCounts = useApiQuery(rowsKey, async (signal) => ({
    key: rowsKey,
    counts: await countNodeRows(initial.id, graph, selected?.id ?? "", signal),
  }));
  const currentRows =
    selected !== null && rowCounts.data !== null && rowCounts.data.key === rowsKey
      ? rowCounts.data.counts
      : null;
  const rowsForCard = useMemo(
    () =>
      selected !== null && currentRows !== null
        ? { nodeId: selected.id, text: rowCountLine(selected.type, currentRows) }
        : null,
    [selected, currentRows],
  );

  function restoreDraft() {
    const restored = draft.takePending();
    if (restored === null) {
      return;
    }
    setName(restored.name);
    setPolicy(restored.graph.settings?.on_null_comparison ?? "exclude");
    setNodes(toFlowNodes(restored.graph));
    setEdges(toFlowEdges(restored.graph.edges));
    setUndoEntries([]);
  }

  /** Leaves without saving: forgets the draft and shows the saved pipeline again. */
  function discardEdits() {
    draft.discard();
    const saved = JSON.parse(savedKey) as PipelineDraft;
    setName(saved.name);
    setPolicy(saved.graph.settings?.on_null_comparison ?? "exclude");
    setNodes(toFlowNodes(saved.graph));
    setEdges(toFlowEdges(saved.graph.edges));
    setUndoEntries([]);
  }

  function remember(entry: UndoEntry) {
    setUndoEntries((current) => [...current, entry].slice(-MAX_UNDO));
  }

  function rememberRemoval(removal: Removal) {
    if (removal.nodes.length > 0 || removal.edges.length > 0) {
      remember({ kind: "removal", removal });
    }
  }

  function undo() {
    const last = undoEntries.at(-1);
    if (last === undefined) {
      return;
    }
    const restored = undoEntry(nodes, edges, last);
    setNodes(restored.nodes);
    setEdges(restored.edges);
    if (restored.settings !== undefined) {
      setPolicy(normalizeSettings(restored.settings).on_null_comparison);
    }
    setUndoEntries((current) => current.slice(0, -1));
  }

  /**
   * "캔버스에 적용": the proposal replaces the canvas as an unsaved change
   * (kept as a draft like any edit). Nothing is saved or run, and one undo
   * step puts the canvas from before back, settings included.
   */
  function applyAssistantGraph(proposed: PipelineGraph) {
    const next = applyProposal(graph, proposed);
    const appliedKey = semanticKey(next);
    if (appliedKey === graphKey) {
      // Already on the canvas: no change, and no undo step for it.
      return;
    }
    remember({
      kind: "replace",
      nodes,
      edges,
      settings: { on_null_comparison: policy },
      appliedKey,
    });
    const selectedId = selected?.id ?? null;
    setNodes(
      toFlowNodes(next).map((node) => ({ ...node, selected: node.id === selectedId })),
    );
    setEdges(toFlowEdges(next.edges));
    setPolicy(normalizeSettings(next.settings).on_null_comparison);
    // Show the whole proposal, also the nodes placed beside the old ones
    // (React Flow fits once the new nodes are measured).
    void fitView(FIT_VIEW_OPTIONS);
  }

  /**
   * "모든 원본을 최신 버전으로" (T40): every outdated source reads the latest
   * version of its dataset. An unsaved change like any edit: the graph is
   * validated again, and one undo step puts the old versions back.
   */
  function moveSourcesToLatest() {
    const next = withLatestSources(graph, sourceItems);
    const movedKey = semanticKey(next);
    if (movedKey === graphKey) {
      return;
    }
    remember({
      kind: "replace",
      nodes,
      edges,
      settings: { on_null_comparison: policy },
      appliedKey: movedKey,
      reason: "sources",
    });
    const params = new Map(next.nodes.map((node) => [node.id, node] as const));
    setNodes((current) =>
      current.map((item) => {
        const moved = params.get(item.id);
        return moved !== undefined && moved !== item.data.node
          ? { ...item, data: { node: moved } }
          : item;
      }),
    );
  }

  /** The body of a question (and of its preview): the canvas as it is now, saved or not. */
  function assistantRequest(
    question: string,
    history: AssistantTurn[],
  ): PipelineAssistantRequest {
    return {
      question,
      history,
      graph,
      include_columns: includeColumns,
      selected_node_id: selected?.id ?? null,
    };
  }

  async function askAssistant(
    question: string,
    history: AssistantTurn[],
    signal: AbortSignal,
  ): Promise<AssistantAnswer> {
    const request = assistantRequest(question, history);
    // The proposal is about this graph; its card compares it with the canvas.
    const askedKey = semanticKey(request.graph);
    const answer = await askPipeline(request, signal);
    const payload: ProposalPayload = {
      proposal: answer.proposal,
      error: answer.proposal_error,
      askedKey,
    };
    return { reply: answer.reply, usage: answer.usage, payload };
  }

  function renderProposal(answer: AssistantAnswer) {
    const payload = answer.payload as ProposalPayload;
    if (payload.proposal !== null) {
      return (
        <GraphProposalCard
          proposal={payload.proposal}
          askedKey={payload.askedKey}
          currentKey={graphKey}
          onApply={applyAssistantGraph}
        />
      );
    }
    return payload.error !== null ? <GraphProposalError message={payload.error} /> : null;
  }

  const chips: ContextChip[] = [
    { id: "columns", label: "데이터셋 열 정보", on: includeColumns },
    // The whole graph is proposed, so the current one always goes with a question.
    { id: "graph", label: "현재 그래프", on: true, locked: true },
  ];

  const lastUndo = undoEntries.at(-1) ?? null;
  // Undoing an applied proposal the canvas no longer matches would also throw
  // away what was edited after it; that is only done from the button.
  const undoLosesEdits = lastUndo !== null && undoDiscardsEdits(lastUndo, graphKey);

  const undoFromKeyboard = useEffectEvent((event: KeyboardEvent) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z" &&
      !isTyping(event.target) &&
      undoEntries.length > 0
    ) {
      event.preventDefault();
      if (undoLosesEdits) {
        // Nothing changes; the keyboard goes to the button beside the warning.
        undoButtonRef.current?.focus();
        return;
      }
      undo();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => undoFromKeyboard(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const selectNode = useCallback(
    (nodeId: string) =>
      setNodes((current) =>
        current.map((node) => ({ ...node, selected: node.id === nodeId })),
      ),
    [setNodes],
  );

  /**
   * Adds a node from the palette. With a node selected, the new node goes
   * right behind it, connected (`addNode` in `lib/pipeline/model.ts`).
   */
  function addNode(type: GraphNodeType) {
    const added = addGraphNode(graph, type, selected?.id ?? null);
    const before = new Map(graph.nodes.map((node) => [node.id, node.position]));
    const moved = new Map(
      added.graph.nodes.flatMap((node) => {
        const old = before.get(node.id);
        return node.position && old && (old.x !== node.position.x || old.y !== node.position.y)
          ? [[node.id, node.position] as const]
          : [];
      }),
    );
    const created = added.graph.nodes.find((node) => node.id === added.nodeId) as GraphNode;
    setNodes((current) => [
      ...current.map((item) => ({
        ...item,
        selected: false,
        position: moved.get(item.id) ?? item.position,
      })),
      {
        id: created.id,
        type: FLOW_NODE_TYPE,
        position: created.position ?? { x: 0, y: 0 },
        data: { node: created },
        selected: true,
      },
    ]);
    setEdges(toFlowEdges(added.graph.edges));
  }

  /** "자동 정렬": lays the nodes out in the order data flows, then shows them all. */
  function arrange() {
    const laidOut = new Map(
      autoLayout(graph).nodes.map((node) => [node.id, node.position ?? { x: 0, y: 0 }]),
    );
    const changes = nodes.some((node) => {
      const target = laidOut.get(node.id);
      return (
        target !== undefined &&
        (Math.round(node.position.x) !== target.x || Math.round(node.position.y) !== target.y)
      );
    });
    if (changes) {
      remember({
        kind: "layout",
        positions: new Map(nodes.map((node) => [node.id, node.position])),
      });
      setNodes((current) =>
        current.map((node) => ({ ...node, position: laidOut.get(node.id) ?? node.position })),
      );
    }
    void fitView(FIT_VIEW_OPTIONS);
  }

  function updateParams(nodeId: string, params: GraphNode["params"]) {
    setNodes((current) =>
      current.map((item) =>
        item.id === nodeId
          ? { ...item, data: { node: { ...item.data.node, params } as GraphNode } }
          : item,
      ),
    );
  }

  function deleteNode(nodeId: string) {
    rememberRemoval(removalOf(nodes, edges, [nodeId]));
    setNodes((current) => current.filter((node) => node.id !== nodeId));
    setEdges((current) =>
      current.filter((edge) => edge.source !== nodeId && edge.target !== nodeId),
    );
  }

  function connect(source: string | null, target: string, handle: string) {
    setEdges(toFlowEdges(setNodeInput(graphEdges, target, source, handle)));
  }

  function onConnect(connection: Connection) {
    if (connection.source && connection.target) {
      connect(
        connection.source,
        connection.target,
        connection.targetHandle ?? INPUT_HANDLE,
      );
    }
  }

  async function save(): Promise<boolean> {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await updatePipeline(initial.id, { name, graph });
      setRevisionNumber(saved.current_revision.revision_number);
      setName(saved.name);
      setSavedKey(JSON.stringify({ name: saved.name, graph }));
      return true;
    } catch (error) {
      setSaveError(toApiError(error));
      return false;
    } finally {
      setSaving(false);
    }
  }

  /** Sends one run request; the run list then shows what became of it. */
  async function requestRun(
    kind: "start" | "cancel" | "retry",
    send: () => Promise<{ id: string }>,
  ) {
    setRunRequest(kind);
    setRunError(null);
    try {
      const run = await send();
      if (kind !== "cancel") {
        setFocusRunId(run.id);
      }
    } catch (error) {
      setRunError(toApiError(error));
    } finally {
      setRunRequest(null);
      reloadRuns();
    }
  }

  async function run() {
    if (dirty && !(await save())) {
      return;
    }
    await requestRun("start", () => runPipeline(initial.id));
  }

  const busy = saving || runRequest !== null;
  const runBlocked = !valid || busy || unfinishedRun !== null;

  return (
    <NodeIssuesContext.Provider value={issuesByNode}>
      <NodeRowsContext.Provider value={rowsForCard}>
      <OutdatedSourcesContext.Provider value={outdatedByNode}>
      <SourceNamesContext.Provider value={sourceNames}>
      {/* Wider than the page column: the canvas needs the room (see layout.tsx). */}
      <div
        data-editor-layout=""
        className={cn(
          "grid w-[calc(100cqw-4rem)] max-w-[104rem] grid-cols-[minmax(0,1fr)] items-start gap-6 self-center",
          // The assistant docks as a column from 1280px, from the top of the
          // screen down; below, it is a sheet.
          assistantOpen && "xl:grid-cols-[minmax(0,1fr)_24rem]",
        )}
      >
      <div className="flex min-w-0 flex-col gap-6">
        <nav aria-label="현재 위치">
          <ol className="flex items-center gap-1 text-xs text-muted-foreground">
            <li className="flex items-center gap-1">
              <Link
                href="/pipelines"
                className="rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                파이프라인 목록
              </Link>
              <span aria-hidden="true">/</span>
            </li>
            <li aria-current="page" className="truncate text-foreground">
              {initial.name}
            </li>
          </ol>
        </nav>

        <LeaveGuard
          dirty={dirty}
          canSave={name.trim().length > 0 && !busy}
          onSave={save}
          onDiscard={discardEdits}
        />
        {draft.pending ? (
          <DraftNotice
            savedAt={draft.pending.savedAt}
            outdated={draft.pendingIsOutdated}
            onRestore={restoreDraft}
            onDismiss={draft.dismissPending}
          />
        ) : null}

        <header className="-mt-3 flex flex-wrap items-end gap-4 border-b border-border pb-5">
          <div className="flex min-w-64 flex-1 flex-col gap-1.5">
            <Label htmlFor={nameId} className="text-xs text-muted-foreground">
              파이프라인 이름
            </Label>
            <Input
              id={nameId}
              value={name}
              maxLength={200}
              className="h-10 text-lg font-semibold md:text-lg"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex w-56 flex-col gap-1.5">
            <Label htmlFor={policyId} className="text-xs text-muted-foreground">
              {GRAPH_SETTING_LABELS.on_null_comparison}
            </Label>
            <select
              id={policyId}
              value={policy}
              className={cn(SELECT_CLASS, "h-10")}
              onChange={(event) => setPolicy(event.target.value as NullComparisonPolicy)}
            >
              <option value="exclude">{NULL_COMPARISON_LABELS.exclude}</option>
              <option value="include">{NULL_COMPARISON_LABELS.include}</option>
            </select>
          </div>
          <p
            className={cn(
              "flex items-center gap-1.5 pb-2.5 text-sm",
              dirty ? "text-warning" : "text-muted-foreground",
            )}
            aria-live="polite"
          >
            {dirty ? (
              <CircleDot aria-hidden="true" className="size-3.5 shrink-0" />
            ) : (
              <CircleCheck aria-hidden="true" className="size-3.5 shrink-0" />
            )}
            <span>
              리비전 {revisionNumber}
              {dirty ? " · 저장하지 않은 변경 있음" : " · 저장됨"}
            </span>
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="lg"
              disabled={!dirty || busy}
              onClick={() => void save()}
            >
              <Save aria-hidden="true" data-icon="inline-start" />
              {saving ? "저장 중…" : "저장"}
            </Button>
            <Button size="lg" disabled={runBlocked} onClick={() => void run()}>
              <Play aria-hidden="true" data-icon="inline-start" />
              {runRequest === "start" || unfinishedRun !== null
                ? "실행 중…"
                : dirty
                  ? "저장 후 실행"
                  : "실행"}
            </Button>
            <AssistantToggle open={assistantOpen} onOpenChange={setAssistantOpen} />
          </div>
        </header>

        {saveError ? (
          <ErrorNotice title="파이프라인을 저장하지 못했습니다" error={saveError} />
        ) : null}

        {outdated.length > 0 ? (
          <SourceUpdates items={outdated} onMove={moveSourcesToLatest} />
        ) : null}

        <div
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_22rem] overflow-hidden rounded-2xl border border-border/60 bg-card",
            // Beside the docked assistant the canvas keeps a usable width: the
            // node settings go under it until there is room for three columns.
            assistantOpen && "xl:grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[minmax(0,1fr)_22rem]",
          )}
        >
          <div className="flex min-w-0 flex-col">
            <section
              aria-labelledby="palette-heading"
              className="relative flex flex-col gap-2 border-b border-border px-3 py-2.5"
            >
              <h2 id="palette-heading" className="text-xs font-medium text-muted-foreground">
                노드 추가
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {NODE_TYPES.map((info) => (
                  <Button
                    key={info.type}
                    variant="outline"
                    size="sm"
                    title={info.description}
                    onClick={() => addNode(info.type)}
                  >
                    <NodeIcon type={info.type} className="text-muted-foreground" />
                    {info.label}
                  </Button>
                ))}
              </div>
              {lastUndo !== null ? (
                <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
                  <span
                    id={undoNoteId}
                    className={undoLosesEdits ? "text-warning" : undefined}
                  >
                    {describeUndo(lastUndo, graphKey)}
                  </span>
                  <Button
                    ref={undoButtonRef}
                    variant="outline"
                    size="sm"
                    onClick={undo}
                    aria-describedby={undoLosesEdits ? undoNoteId : undefined}
                    aria-keyshortcuts={undoLosesEdits ? undefined : "Control+Z"}
                  >
                    실행 취소
                  </Button>
                  {undoLosesEdits ? null : (
                    <span className="text-xs text-muted-foreground">Ctrl+Z</span>
                  )}
                </div>
              ) : null}
              {/* Last in the DOM so Tab goes from these tools straight to the canvas. */}
              <div className="absolute top-1.5 right-3 flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={nodes.length === 0}
                  title="데이터가 흐르는 순서대로 왼쪽에서 오른쪽으로 노드를 늘어놓습니다."
                  onClick={arrange}
                >
                  자동 정렬
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={nodes.length === 0}
                  title="모든 노드가 보이도록 캔버스를 맞춥니다."
                  onClick={() => void fitView(FIT_VIEW_OPTIONS)}
                >
                  <Maximize aria-hidden="true" data-icon="inline-start" />
                  화면에 맞추기
                </Button>
              </div>
            </section>
            <section
              aria-label="파이프라인 캔버스"
              className="min-h-[36rem] flex-1 bg-background"
              style={CANVAS_STYLE}
            >
              <ReactFlow
                // The library's own dark defaults (controls, attribution) in
                // the dark theme (ADR-041); the colors above still come from tokens.
                colorMode={theme}
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_COMPONENTS}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                isValidConnection={(connection) =>
                  Boolean(connection.source && connection.target) &&
                  !wouldCreateCycle(
                    graphEdges.filter(
                      (edge) =>
                        !(
                          edge.target === connection.target &&
                          (edge.target_handle ?? INPUT_HANDLE) ===
                            (connection.targetHandle ?? INPUT_HANDLE)
                        ),
                    ),
                    connection.source as string,
                    connection.target as string,
                  )
                }
                deleteKeyCode={["Backspace", "Delete"]}
                onBeforeDelete={async (going) => {
                  rememberRemoval(
                    removalOf(
                      nodes,
                      edges,
                      going.nodes.map((node) => node.id),
                      going.edges.map((edge) => edge.id),
                    ),
                  );
                  return true;
                }}
                fitView
                fitViewOptions={FIT_VIEW_OPTIONS}
              >
                <Background variant={BackgroundVariant.Dots} gap={16} size={1.25} />
                <Controls showInteractive={false} />
              </ReactFlow>
            </section>
            <p className="border-t border-border px-3 py-2 text-xs leading-relaxed text-muted-foreground">
              노드를 선택한 채로 추가하면 그 노드 바로 뒤에 연결해 넣습니다. 노드의
              오른쪽 점을 다음 노드의 왼쪽 점으로 끌어 연결할 수도 있고, 키보드로는
              노드를 선택한 뒤 ‘노드 설정’의 ‘입력 연결’에서 고를 수 있습니다. 결합
              노드는 왼쪽 점이 두 개입니다(위: 왼쪽 입력, 아래: 오른쪽 입력). 행 이어 붙이기도 위가 첫 번째, 아래가 두 번째 입력입니다. 실행 취소는 Ctrl+Z입니다.
            </p>
          </div>

          <section
            aria-labelledby="properties-heading"
            className={cn(
              "flex flex-col gap-3 border-l border-border p-4",
              assistantOpen && "xl:border-t xl:border-l-0 2xl:border-t-0 2xl:border-l",
            )}
          >
            <h2 id="properties-heading" className="text-xs font-medium text-muted-foreground">
              노드 설정
            </h2>
            {selected === null ? (
              <p className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
                <Workflow aria-hidden="true" className="size-5" />
                캔버스에서 노드를 선택하면 여기에서 설정할 수 있습니다.
              </p>
            ) : (
              <>
                <p className="flex items-center gap-2 text-base font-medium">
                  <NodeIcon type={selected.type} className="size-4 shrink-0 text-muted-foreground" />
                  {nodeTypeInfo(selected.type).label}
                  <span className="text-xs font-normal text-muted-foreground">{selected.id}</span>
                </p>
                <NodeRows
                  type={selected.type}
                  asked={rowsKey !== null}
                  counts={currentRows}
                  loading={rowCounts.isLoading}
                  error={rowCounts.error}
                  onRetry={rowCounts.reload}
                />
                {nodeTypeInfo(selected.type).inputs.map((port) => {
                  const single = nodeTypeInfo(selected.type).inputs.length === 1;
                  const selectId = `${inputSelectId}-${port.handle}`;
                  return (
                    <div key={port.handle} className="flex flex-col gap-1.5">
                      <Label htmlFor={selectId}>
                        {single ? "입력 연결" : `${port.label} 연결`}
                      </Label>
                      <select
                        id={selectId}
                        value={inputOf(graphEdges, selected.id, port.handle) ?? ""}
                        className={SELECT_CLASS}
                        onChange={(event) =>
                          connect(event.target.value || null, selected.id, port.handle)
                        }
                      >
                        <option value="">연결 안 함</option>
                        {connectableSources(graph, selected.id, port.handle).map(
                          (candidate) => (
                            <option key={candidate.id} value={candidate.id}>
                              {nodeTypeInfo(candidate.type).label} ·{" "}
                              {nodeSummary(candidate, sourceNames)}
                            </option>
                          ),
                        )}
                      </select>
                    </div>
                  );
                })}
                <NodeForm
                  key={selected.id}
                  node={selected}
                  graph={graph}
                  nodeSchemas={nodeSchemas}
                  sourceVersion={
                    sourceItems.find((item) => item.node_id === selected.id) ?? null
                  }
                  sourceItems={sourceItems}
                  onChange={(params) => updateParams(selected.id, params)}
                />
                {(issuesByNode.get(selected.id) ?? []).map((issue, index) =>
                  isIncomplete(issue) ? (
                    <p key={index} className="flex items-start gap-1.5 text-sm text-warning">
                      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                      <span>설정 필요: {issue.message}</span>
                    </p>
                  ) : (
                    <p key={index} role="alert" className="flex items-start gap-1.5 text-sm text-destructive">
                      <CircleX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                      <span>{issue.message}</span>
                    </p>
                  ),
                )}
                <Button
                  variant="destructive"
                  size="sm"
                  className="mt-2 self-start"
                  onClick={() => deleteNode(selected.id)}
                >
                  <Trash2 aria-hidden="true" data-icon="inline-start" />
                  노드 삭제
                </Button>
              </>
            )}
          </section>
        </div>

        <ValidationPanel
          graph={graph}
          validation={validation}
          sourceNames={sourceNames}
          onSelectNode={selectNode}
        />

        <RunPanel
          runs={runs}
          focusRunId={focusRunId}
          busy={busy}
          actionError={runError}
          onCancel={(runId) => void requestRun("cancel", () => cancelRun(runId))}
          onRetry={(runId) => void requestRun("retry", () => retryRun(runId))}
        />
      </div>
      {/* Always mounted: a waiting question and the proposals survive closing. */}
      <AssistantPanel
        open={assistantOpen}
        scope={`pipeline:${initial.id}`}
        chips={chips}
        onToggleChip={(id) => {
          if (id === "columns") {
            setIncludeColumns((current) => !current);
          }
        }}
        ask={askAssistant}
        preview={async (question, history) =>
          previewPipelineContext(assistantRequest(question, history))
        }
        renderProposal={renderProposal}
        note={ASSISTANT_NOTE}
        onClose={() => setAssistantOpen(false)}
        className="xl:col-start-2 xl:row-start-1"
      />
      </div>
      </SourceNamesContext.Provider>
      </OutdatedSourcesContext.Provider>
      </NodeRowsContext.Provider>
    </NodeIssuesContext.Provider>
  );
}

/**
 * The row counts of the selected node in its settings (T30). Nothing is
 * asked before what feeds the node is set up.
 */
function NodeRows({
  type,
  asked,
  counts,
  loading,
  error,
  onRetry,
}: {
  type: GraphNodeType;
  asked: boolean;
  counts: NodeRowCounts | null;
  loading: boolean;
  error: ApiError | null;
  onRetry: () => void;
}) {
  if (!asked) {
    return (
      <p className="text-xs text-muted-foreground">
        앞 단계를 설정하면 이 노드의 입력·출력 행 수를 셉니다.
      </p>
    );
  }
  if (error !== null) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>행 수를 세지 못했습니다: {error.message}</span>
        <Button variant="outline" size="xs" onClick={onRetry}>
          다시 세기
        </Button>
      </p>
    );
  }
  if (counts === null || loading) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        행 수를 세는 중…
      </p>
    );
  }
  const change = rowCountChange(type, counts);
  return (
    <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
      <span className="font-medium text-foreground">행 수</span> {rowCountLine(type, counts)}
      {change ? ` · ${change}` : ""}
    </p>
  );
}

function NodeForm({
  node,
  graph,
  nodeSchemas,
  sourceVersion,
  sourceItems,
  onChange,
}: {
  node: GraphNode;
  graph: PipelineGraph;
  nodeSchemas: Record<string, SchemaColumn[]>;
  /** For a source node: the version it reads and the latest one (T40). */
  sourceVersion: SourceVersion | null;
  /** What every source node reads, to offer a check node their saved rules (T42). */
  sourceItems: readonly SourceVersion[];
  onChange: (params: GraphNode["params"]) => void;
}) {
  const columnsOf = (handle: string) =>
    inputColumns(node.id, graph.edges, nodeSchemas, handle);
  const columns = columnsOf(INPUT_HANDLE);
  switch (node.type) {
    case "source":
      return (
        <SourceForm
          node={node}
          columns={columns}
          sourceVersion={sourceVersion}
          onChange={onChange}
        />
      );
    case "select":
      return <SelectForm node={node} columns={columns} onChange={onChange} />;
    case "rename":
      return <RenameForm node={node} columns={columns} onChange={onChange} />;
    case "filter":
      return <FilterForm node={node} columns={columns} onChange={onChange} />;
    case "fill_null":
      return <FillNullForm node={node} columns={columns} onChange={onChange} />;
    case "drop_null":
      return <DropNullForm node={node} columns={columns} onChange={onChange} />;
    case "drop_duplicates":
      return <DropDuplicatesForm node={node} columns={columns} onChange={onChange} />;
    case "sort":
      return <SortForm node={node} columns={columns} onChange={onChange} />;
    case "group_by":
      return <GroupByForm node={node} columns={columns} onChange={onChange} />;
    case "join":
      return (
        <JoinForm
          node={node}
          leftColumns={columnsOf(LEFT_HANDLE)}
          rightColumns={columnsOf(RIGHT_HANDLE)}
          onChange={onChange}
        />
      );
    case "cast":
      return <CastForm node={node} columns={columns} onChange={onChange} />;
    case "clean_text":
      return <CleanTextForm node={node} columns={columns} onChange={onChange} />;
    case "parse_date":
      return <ParseDateForm node={node} columns={columns} onChange={onChange} />;
    case "compute":
      return <ComputeForm node={node} columns={columns} onChange={onChange} />;
    case "union":
      return (
        <UnionForm
          node={node}
          firstColumns={columnsOf(FIRST_HANDLE)}
          secondColumns={columnsOf(SECOND_HANDLE)}
          onChange={onChange}
        />
      );
    case "check":
      return (
        <CheckForm
          node={node}
          columns={columns}
          sources={ruleSourcesOf(graph, node.id, sourceItems)}
          onChange={onChange}
        />
      );
    case "pivot":
      return <PivotForm node={node} columns={columns} onChange={onChange} />;
    case "window":
      return <WindowForm node={node} columns={columns} onChange={onChange} />;
    case "output":
      return <OutputForm node={node} columns={columns} onChange={onChange} />;
  }
}

/** Datasets read by the sources upstream of `nodeId`, each once. */
function ruleSourcesOf(
  graph: PipelineGraph,
  nodeId: string,
  sourceItems: readonly SourceVersion[],
): { datasetId: string; name: string }[] {
  const seen = new Set<string>();
  const found: { datasetId: string; name: string }[] = [];
  for (const node of upstreamSources(graph, nodeId)) {
    const item = sourceItems.find((candidate) => candidate.node_id === node.id);
    if (item?.dataset_id && item.dataset_name && !seen.has(item.dataset_id)) {
      seen.add(item.dataset_id);
      found.push({ datasetId: item.dataset_id, name: item.dataset_name });
    }
  }
  return found;
}

/**
 * The notice above the canvas when sources read older versions (T40): which
 * ones, how their columns change, and one button that moves them all.
 */
function SourceUpdates({
  items,
  onMove,
}: {
  items: readonly SourceVersion[];
  onMove: () => void;
}) {
  const headingId = useId();
  const risky = items.some((item) => changesBreakColumns(item.column_changes));
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-wrap items-start gap-x-6 gap-y-3 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3"
    >
      <div className="flex min-w-64 flex-1 flex-col gap-1.5">
        <h2 id={headingId} className="flex items-center gap-1.5 text-sm font-medium">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
          원본 {items.length}개에 새 버전이 있습니다
        </h2>
        <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
          {items.map((item) => (
            <li key={item.node_id}>
              <span className="font-medium text-foreground">{item.dataset_name}</span>: 버전{" "}
              {item.version_number} → 버전 {item.latest_version_number} ·{" "}
              {describeColumnChanges(item.column_changes)}
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          {risky
            ? "없어지거나 자료형이 바뀐 열이 있습니다. 바꾼 뒤 검증 결과를 확인하세요. "
            : ""}
          바꾸면 저장하지 않은 변경이 되고, 실행 취소로 되돌릴 수 있습니다.
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={onMove}>
        모든 원본을 최신 버전으로
      </Button>
    </section>
  );
}
