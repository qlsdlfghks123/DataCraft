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
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
} from "@xyflow/react";
import { ChevronLeft } from "lucide-react";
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
  SourceNamesContext,
} from "@/components/pipelines/node-card";
import {
  DropDuplicatesForm,
  DropNullForm,
  FillNullForm,
  FilterForm,
  GroupByForm,
  JoinForm,
  OutputForm,
  RenameForm,
  SelectForm,
  SortForm,
  SourceForm,
} from "@/components/pipelines/node-forms";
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
  getPipeline,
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
  INPUT_HANDLE,
  LEFT_HANDLE,
  NODE_TYPES,
  NULL_COMPARISON_LABELS,
  RIGHT_HANDLE,
  applyProposal,
  connectableSources,
  createNode,
  inputColumns,
  inputOf,
  nextNodePosition,
  nodeSummary,
  nodeTypeInfo,
  normalizeSettings,
  semanticKey,
  setNodeInput,
  wouldCreateCycle,
} from "@/lib/pipeline/model";
import { RUN_POLL_INTERVAL_MS, activeRun } from "@/lib/pipeline/runs";
import type {
  AssistantTurn,
  GraphIssue,
  GraphNode,
  GraphNodeType,
  NullComparisonPolicy,
  Pipeline,
  PipelineAssistantRequest,
  PipelineGraph,
  PipelineProposal,
  SchemaColumn,
} from "@/lib/types/api";

const NODE_COMPONENTS = { [FLOW_NODE_TYPE]: NodeCard };
const FIT_VIEW_OPTIONS = { padding: 0.2, maxZoom: 1 };
const VALIDATION_DELAY_MS = 400;
const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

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

  // Names for source nodes, so two sources can be told apart. Only the latest
  // version of each dataset is listed; an older version keeps a generic label.
  const datasets = useApiQuery("pipeline-dataset-names", (signal) =>
    listDatasets({ limit: 1000 }, signal),
  );
  const sourceNames = useMemo(
    () =>
      new Map(
        (datasets.data?.items ?? []).flatMap((item) =>
          item.latest_version ? [[item.latest_version.id, item.name] as const] : [],
        ),
      ),
    [datasets.data],
  );

  const selected = nodes.find((node) => node.selected)?.data.node ?? null;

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

  function addNode(type: GraphNodeType) {
    const position = nextNodePosition(
      type,
      nodes.map((item) => ({ type: item.data.node.type, position: item.position })),
    );
    const node = createNode(
      type,
      nodes.map((item) => item.id),
      position,
    );
    setNodes((current) => [
      ...current.map((item) => ({ ...item, selected: false })),
      { id: node.id, type: FLOW_NODE_TYPE, position, data: { node }, selected: true },
    ]);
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
        <Link
          href="/pipelines"
          className="inline-flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          파이프라인 목록
        </Link>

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

        <header className="flex flex-wrap items-end gap-4 border-b border-border pb-5">
          <div className="flex min-w-64 flex-1 flex-col gap-1.5">
            <Label htmlFor={nameId}>파이프라인 이름</Label>
            <Input
              id={nameId}
              value={name}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex w-56 flex-col gap-1.5">
            <Label htmlFor={policyId}>{GRAPH_SETTING_LABELS.on_null_comparison}</Label>
            <select
              id={policyId}
              value={policy}
              className={SELECT_CLASS}
              onChange={(event) => setPolicy(event.target.value as NullComparisonPolicy)}
            >
              <option value="exclude">{NULL_COMPARISON_LABELS.exclude}</option>
              <option value="include">{NULL_COMPARISON_LABELS.include}</option>
            </select>
          </div>
          <p className="pb-1.5 text-sm text-muted-foreground" aria-live="polite">
            리비전 {revisionNumber}
            {dirty ? " · 저장하지 않은 변경 있음" : " · 저장됨"}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={!dirty || busy} onClick={() => void save()}>
              {saving ? "저장 중…" : "저장"}
            </Button>
            <Button disabled={runBlocked} onClick={() => void run()}>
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

        <section aria-labelledby="palette-heading" className="flex flex-col gap-2">
          <h2 id="palette-heading" className="text-sm font-semibold">
            노드 추가
          </h2>
          <div className="flex flex-wrap gap-2">
            {NODE_TYPES.map((info) => (
              <Button
                key={info.type}
                variant="outline"
                size="sm"
                title={info.description}
                onClick={() => addNode(info.type)}
              >
                {info.label}
              </Button>
            ))}
          </div>
          {lastUndo !== null ? (
            <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
              <span
                id={undoNoteId}
                className={undoLosesEdits ? "text-amber-700 dark:text-amber-400" : undefined}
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
          <p className="text-xs leading-relaxed text-muted-foreground">
            노드의 오른쪽 점을 다음 노드의 왼쪽 점으로 끌어 연결합니다. 키보드로는
            노드를 선택한 뒤 ‘노드 설정’의 ‘입력 연결’에서 고를 수 있습니다. 결합
            노드는 왼쪽 점이 두 개입니다(위: 왼쪽 입력, 아래: 오른쪽 입력).
          </p>
        </section>

        <div
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_22rem] gap-4",
            // Beside the docked assistant the canvas keeps a usable width: the
            // node settings go under it until there is room for three columns.
            assistantOpen && "xl:grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[minmax(0,1fr)_22rem]",
          )}
        >
          <section
            aria-label="파이프라인 캔버스"
            className="h-[36rem] overflow-hidden rounded-xl border border-border"
          >
            <ReactFlow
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
              <Background />
              <Controls showInteractive={false} />
            </ReactFlow>
          </section>

          <section
            aria-labelledby="properties-heading"
            className="flex max-h-[36rem] flex-col gap-3 overflow-y-auto pr-1"
          >
            <h2 id="properties-heading" className="text-sm font-semibold">
              노드 설정
            </h2>
            {selected === null ? (
              <p className="text-sm text-muted-foreground">
                캔버스에서 노드를 선택하면 여기에서 설정할 수 있습니다.
              </p>
            ) : (
              <>
                <p className="text-sm">
                  <span className="font-medium">{nodeTypeInfo(selected.type).label}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{selected.id}</span>
                </p>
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
                  onChange={(params) => updateParams(selected.id, params)}
                />
                {(issuesByNode.get(selected.id) ?? []).map((issue, index) => (
                  <p key={index} role="alert" className="text-sm text-destructive">
                    {issue.message}
                  </p>
                ))}
                <Button
                  variant="destructive"
                  size="sm"
                  className="self-start"
                  onClick={() => deleteNode(selected.id)}
                >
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
    </NodeIssuesContext.Provider>
  );
}

function NodeForm({
  node,
  graph,
  nodeSchemas,
  onChange,
}: {
  node: GraphNode;
  graph: PipelineGraph;
  nodeSchemas: Record<string, SchemaColumn[]>;
  onChange: (params: GraphNode["params"]) => void;
}) {
  const columnsOf = (handle: string) =>
    inputColumns(node.id, graph.edges, nodeSchemas, handle);
  const columns = columnsOf(INPUT_HANDLE);
  switch (node.type) {
    case "source":
      return <SourceForm node={node} columns={columns} onChange={onChange} />;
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
    case "output":
      return <OutputForm node={node} columns={columns} onChange={onChange} />;
  }
}
