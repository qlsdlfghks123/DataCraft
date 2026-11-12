"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  Background,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Connection,
} from "@xyflow/react";
import { ChevronLeft, CircleCheck, TriangleAlert } from "lucide-react";

import "@xyflow/react/dist/style.css";

import { ErrorNotice } from "@/components/error-notice";
import {
  FLOW_NODE_TYPE,
  fromFlow,
  toFlowEdges,
  toFlowNodes,
  toGraphEdges,
  type FlowEdge,
  type FlowNode,
} from "@/components/pipelines/flow";
import { NodeCard, NodeIssuesContext } from "@/components/pipelines/node-card";
import {
  DropDuplicatesForm,
  FillNullForm,
  FilterForm,
  GroupByForm,
  OutputForm,
  SelectForm,
  SourceForm,
} from "@/components/pipelines/node-forms";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, toApiError } from "@/lib/api/client";
import {
  getPipeline,
  runPipeline,
  updatePipeline,
  validateGraph,
} from "@/lib/api/pipelines";
import { useApiQuery } from "@/lib/api/use-api-query";
import { formatNumber } from "@/lib/format";
import {
  NODE_TYPES,
  createNode,
  inputColumns,
  inputOf,
  nodeSummary,
  nodeTypeInfo,
  semanticKey,
  setNodeInput,
  wouldCreateCycle,
} from "@/lib/pipeline/model";
import type {
  GraphIssue,
  GraphNode,
  GraphNodeType,
  NullComparisonPolicy,
  Pipeline,
  PipelineRun,
} from "@/lib/types/api";

const NODE_COMPONENTS = { [FLOW_NODE_TYPE]: NodeCard };
const VALIDATION_DELAY_MS = 400;
const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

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

type RunState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "done"; run: PipelineRun }
  | { kind: "failed"; error: ApiError };

function PipelineEditor({ initial }: { initial: Pipeline }) {
  const nameId = useId();
  const policyId = useId();
  const inputSelectId = useId();
  const initialGraph = initial.current_revision.graph;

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
  const [runState, setRunState] = useState<RunState>({ kind: "idle" });

  const graph = useMemo(
    () => fromFlow(nodes, edges, { on_null_comparison: policy }),
    [nodes, edges, policy],
  );
  const graphEdges = graph.edges;
  const currentKey = useMemo(() => JSON.stringify({ name, graph }), [name, graph]);
  const [savedKey, setSavedKey] = useState(currentKey);
  const dirty = currentKey !== savedKey;

  // Validation follows the content of the graph, not its layout.
  const validationKey = useDebounced(semanticKey(graph), VALIDATION_DELAY_MS);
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

  const selected = nodes.find((node) => node.selected)?.data.node ?? null;

  useEffect(() => {
    if (!dirty) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const selectNode = useCallback(
    (nodeId: string) =>
      setNodes((current) =>
        current.map((node) => ({ ...node, selected: node.id === nodeId })),
      ),
    [setNodes],
  );

  function addNode(type: GraphNodeType) {
    const rightmost = nodes.reduce<FlowNode | null>(
      (best, node) => (best === null || node.position.x > best.position.x ? node : best),
      null,
    );
    const position = rightmost
      ? { x: rightmost.position.x + 260, y: rightmost.position.y }
      : { x: 0, y: 0 };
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
    setNodes((current) => current.filter((node) => node.id !== nodeId));
    setEdges((current) =>
      current.filter((edge) => edge.source !== nodeId && edge.target !== nodeId),
    );
  }

  function connect(source: string | null, target: string) {
    setEdges(toFlowEdges(setNodeInput(graphEdges, target, source)));
  }

  function onConnect(connection: Connection) {
    if (connection.source && connection.target) {
      connect(connection.source, connection.target);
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

  async function run() {
    setRunState({ kind: "running" });
    if (dirty && !(await save())) {
      setRunState({ kind: "idle" });
      return;
    }
    try {
      setRunState({ kind: "done", run: await runPipeline(initial.id) });
    } catch (error) {
      setRunState({ kind: "failed", error: toApiError(error) });
    }
  }

  const busy = saving || runState.kind === "running";

  return (
    <NodeIssuesContext.Provider value={issuesByNode}>
      <Link
        href="/pipelines"
        className="inline-flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        파이프라인 목록
      </Link>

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
          <Label htmlFor={policyId}>빈 값과의 비교</Label>
          <select
            id={policyId}
            value={policy}
            className={SELECT_CLASS}
            onChange={(event) => setPolicy(event.target.value as NullComparisonPolicy)}
          >
            <option value="exclude">빈 값인 행은 제외</option>
            <option value="include">빈 값인 행은 유지</option>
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
          <Button disabled={!valid || busy} onClick={() => void run()}>
            {runState.kind === "running" ? "실행 중…" : dirty ? "저장 후 실행" : "실행"}
          </Button>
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
        <p className="text-xs leading-relaxed text-muted-foreground">
          노드의 오른쪽 점을 다음 노드의 왼쪽 점으로 끌어 연결합니다. 키보드로는
          노드를 선택한 뒤 ‘노드 설정’의 ‘입력 연결’에서 고를 수 있습니다.
        </p>
      </section>

      <div className="grid grid-cols-[minmax(0,1fr)_20rem] gap-4">
        <section
          aria-label="파이프라인 캔버스"
          className="h-[34rem] overflow-hidden rounded-xl border border-border"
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
                      (edge.target_handle ?? "input") ===
                        (connection.targetHandle ?? "input")
                    ),
                ),
                connection.source as string,
                connection.target as string,
              )
            }
            deleteKeyCode={["Backspace", "Delete"]}
            fitView
            fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </section>

        <section
          aria-labelledby="properties-heading"
          className="flex max-h-[34rem] flex-col gap-3 overflow-y-auto"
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
              {nodeTypeInfo(selected.type).hasInput ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={inputSelectId}>입력 연결</Label>
                  <select
                    id={inputSelectId}
                    value={inputOf(graphEdges, selected.id) ?? ""}
                    className={SELECT_CLASS}
                    onChange={(event) => connect(event.target.value || null, selected.id)}
                  >
                    <option value="">연결 안 함</option>
                    {graph.nodes
                      .filter(
                        (candidate) =>
                          candidate.id !== selected.id &&
                          nodeTypeInfo(candidate.type).hasOutput &&
                          !wouldCreateCycle(
                            toGraphEdges(edges).filter(
                              (edge) => edge.target !== selected.id,
                            ),
                            candidate.id,
                            selected.id,
                          ),
                      )
                      .map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {nodeTypeInfo(candidate.type).label} · {nodeSummary(candidate)}
                        </option>
                      ))}
                  </select>
                </div>
              ) : null}
              <NodeForm
                key={selected.id}
                node={selected}
                columns={inputColumns(selected.id, graphEdges, nodeSchemas)}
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

      <section aria-labelledby="validation-heading" className="flex flex-col gap-2">
        <h2 id="validation-heading" className="flex items-center gap-2 text-sm font-semibold">
          검증 결과
          {validation.error ? (
            <Badge variant="destructive">확인 실패</Badge>
          ) : validation.isLoading || validation.data === null ? (
            <Badge variant="outline">확인 중</Badge>
          ) : valid ? (
            <Badge variant="secondary">실행 가능</Badge>
          ) : (
            <Badge variant="destructive">문제 {issues.length}개</Badge>
          )}
        </h2>
        {validation.error ? (
          <ErrorNotice
            title="검증하지 못했습니다"
            error={validation.error}
            onRetry={validation.reload}
          />
        ) : issues.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm">
            {issues.map((issue, index) => (
              <li key={index} className="flex items-start gap-2">
                <TriangleAlert
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-destructive"
                />
                {issue.node_id ? (
                  <button
                    type="button"
                    className="rounded-sm text-left underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    onClick={() => selectNode(issue.node_id as string)}
                  >
                    <span className="font-medium">{issue.node_id}</span>: {issue.message}
                  </button>
                ) : (
                  <span>{issue.message}</span>
                )}
              </li>
            ))}
          </ul>
        ) : valid && validation.data ? (
          <p className="text-sm text-muted-foreground">
            결과 열 {validation.data.output_columns.length}개:{" "}
            {validation.data.output_columns.map((column) => column.name).join(", ")}
          </p>
        ) : null}
      </section>

      {runState.kind === "failed" ? (
        <ErrorNotice title="파이프라인을 실행하지 못했습니다" error={runState.error} />
      ) : null}
      {runState.kind === "done" ? (
        <Alert role="status">
          <CircleCheck aria-hidden="true" />
          <AlertTitle>실행을 마쳤습니다</AlertTitle>
          <AlertDescription>
            <p>
              결과 {formatNumber(runState.run.row_count ?? 0)}행 · 리비전{" "}
              {runState.run.revision_number}
              {runState.run.reused_existing_version
                ? " · 이전 결과와 같아 새 버전을 만들지 않았습니다"
                : " · 새 버전으로 저장했습니다"}
            </p>
            {runState.run.output_dataset_id ? (
              <Link
                href={`/datasets/${runState.run.output_dataset_id}`}
                className={`${buttonVariants({ variant: "outline", size: "sm" })} mt-2`}
              >
                결과 데이터셋 열기
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
    </NodeIssuesContext.Provider>
  );
}

function NodeForm({
  node,
  columns,
  onChange,
}: {
  node: GraphNode;
  columns: ReturnType<typeof inputColumns>;
  onChange: (params: GraphNode["params"]) => void;
}) {
  switch (node.type) {
    case "source":
      return <SourceForm node={node} columns={columns} onChange={onChange} />;
    case "select":
      return <SelectForm node={node} columns={columns} onChange={onChange} />;
    case "filter":
      return <FilterForm node={node} columns={columns} onChange={onChange} />;
    case "fill_null":
      return <FillNullForm node={node} columns={columns} onChange={onChange} />;
    case "drop_duplicates":
      return <DropDuplicatesForm node={node} columns={columns} onChange={onChange} />;
    case "group_by":
      return <GroupByForm node={node} columns={columns} onChange={onChange} />;
    case "output":
      return <OutputForm node={node} columns={columns} onChange={onChange} />;
  }
}
