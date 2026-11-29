import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ASSISTANT_OPEN_KEY } from "@/components/assistant/assistant-toggle";
import type { FlowEdge, FlowNode } from "@/components/pipelines/flow";
import { PipelineEditorScreen } from "@/components/pipelines/pipeline-editor";
import type {
  GraphValidation,
  Pipeline,
  PipelineAssistantAnswer,
  PipelineAssistantRequest,
  PipelineGraph,
  PipelineProposal,
} from "@/lib/types/api";

const api = vi.hoisted(() => ({
  getPipeline: vi.fn(),
  listRuns: vi.fn(),
  validateGraph: vi.fn(),
  countNodeRows: vi.fn(),
  getSourceVersions: vi.fn(),
  updatePipeline: vi.fn(),
  runPipeline: vi.fn(),
  cancelRun: vi.fn(),
  retryRun: vi.fn(),
  listDatasets: vi.fn(),
  getDataset: vi.fn(),
  getAssistantStatus: vi.fn(),
  askPipeline: vi.fn(),
  previewPipelineContext: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "p1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/api/pipelines", () => ({
  getPipeline: api.getPipeline,
  listRuns: api.listRuns,
  validateGraph: api.validateGraph,
  countNodeRows: api.countNodeRows,
  getSourceVersions: api.getSourceVersions,
  updatePipeline: api.updatePipeline,
  runPipeline: api.runPipeline,
  cancelRun: api.cancelRun,
  retryRun: api.retryRun,
}));
vi.mock("@/lib/api/datasets", () => ({
  listDatasets: api.listDatasets,
  getDataset: api.getDataset,
}));
vi.mock("@/lib/api/assistant", () => ({
  getAssistantStatus: api.getAssistantStatus,
  askPipeline: api.askPipeline,
  previewPipelineContext: api.previewPipelineContext,
}));

type StubFlowProps = {
  nodes: FlowNode[];
  edges: FlowEdge[];
  onNodesChange?: (changes: { id: string; type: "select"; selected: boolean }[]) => void;
  children?: ReactNode;
};

/**
 * React Flow needs layout that jsdom does not have. The canvas is replaced by
 * lists of what it would draw; a node's button selects it as a click would.
 */
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    ReactFlow: ({ nodes, edges, onNodesChange }: StubFlowProps) => (
      <div>
        <ul aria-label="캔버스 노드">
          {nodes.map((node) => (
            <li key={node.id} data-position={`${node.position.x},${node.position.y}`}>
              <button
                type="button"
                onClick={() => onNodesChange?.([{ id: node.id, type: "select", selected: true }])}
              >
                {node.id}
              </button>
            </li>
          ))}
        </ul>
        <ul aria-label="캔버스 연결">
          {edges.map((edge) => (
            <li key={edge.id}>{edge.id}</li>
          ))}
        </ul>
      </div>
    ),
    Background: () => null,
    Controls: () => null,
  };
});

const edge = (source: string, target: string) => ({ source, target, target_handle: "input" });

// source_1 -> filter_1 -> output_1
const GRAPH: PipelineGraph = {
  schema_version: 1,
  nodes: [
    {
      id: "source_1",
      type: "source",
      params: { dataset_version_id: "v1" },
      position: { x: 0, y: 0 },
    },
    {
      id: "filter_1",
      type: "filter",
      params: { column: "역", operator: "eq", value: "서울" },
      position: { x: 260, y: 0 },
    },
    {
      id: "output_1",
      type: "output",
      params: { dataset_name: "서울 승객" },
      position: { x: 520, y: 0 },
    },
  ],
  edges: [edge("source_1", "filter_1"), edge("filter_1", "output_1")],
  settings: { on_null_comparison: "exclude" },
};

const PIPELINE: Pipeline = {
  id: "p1",
  name: "승객 정리",
  description: "",
  created_at: "2026-11-20T00:00:00Z",
  updated_at: "2026-11-20T00:00:00Z",
  current_revision: {
    id: "r3",
    revision_number: 3,
    created_at: "2026-11-20T00:00:00Z",
    graph: GRAPH,
  },
};

const VALID: GraphValidation = {
  valid: true,
  issues: [],
  node_schemas: {},
  execution_order: ["source_1", "filter_1", "output_1"],
  output_columns: [],
};

// The proposal puts a drop_duplicates node between the filter and the output
// and keeps rows with empty values. The server sends it without positions.
const PROPOSED: PipelineGraph = {
  schema_version: 1,
  nodes: [
    { id: "source_1", type: "source", params: { dataset_version_id: "v1" } },
    { id: "filter_1", type: "filter", params: { column: "역", operator: "eq", value: "서울" } },
    { id: "drop_duplicates_1", type: "drop_duplicates", params: { subset: null } },
    { id: "output_1", type: "output", params: { dataset_name: "서울 승객" } },
  ],
  edges: [
    edge("source_1", "filter_1"),
    edge("filter_1", "drop_duplicates_1"),
    edge("drop_duplicates_1", "output_1"),
  ],
  settings: { on_null_comparison: "include" },
};

const REPLY = "결과 저장 앞에 중복 제거를 넣었습니다.";
const DRAFT_KEY = "datacraft:draft:pipeline:p1";
const CANVAS_CHANGED =
  "질문한 뒤 캔버스가 바뀌었습니다. 적용하면 그 뒤의 변경은 사라집니다";
const DISCARDS_EDITS = "AI 제안 적용 전으로 되돌리면 적용한 뒤의 변경도 사라집니다.";

function proposal(graph: PipelineGraph = PROPOSED): PipelineProposal {
  return {
    graph,
    changes: {
      added: [{ id: "drop_duplicates_1", type: "drop_duplicates" }],
      removed: [],
      changed: [],
      edges_added: 2,
      edges_removed: 1,
      settings_changed:
        graph.settings?.on_null_comparison === "include" ? ["on_null_comparison"] : [],
    },
    validation: VALID,
  };
}

function answer(overrides: Partial<PipelineAssistantAnswer> = {}): PipelineAssistantAnswer {
  return {
    reply: REPLY,
    proposal: proposal(),
    proposal_error: null,
    usage: { input_tokens: 2100, output_tokens: 300 },
    ...overrides,
  };
}

const toggle = () => screen.getByRole<HTMLButtonElement>("button", { name: "AI 도우미" });
const panel = () => screen.getByRole("complementary", { name: "AI 도우미" });
const chip = (name: string) => within(panel()).getByRole("button", { name });
const policy = () => screen.getByLabelText<HTMLSelectElement>("빈 값과의 비교");
const revision = () => screen.getByText(/^리비전 3/);
const applyButton = () => within(panel()).getByRole("button", { name: "캔버스에 적용" });

function canvasNodes(): string[] {
  return within(screen.getByRole("list", { name: "캔버스 노드" }))
    .queryAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

function canvasEdges(): string[] {
  return within(screen.getByRole("list", { name: "캔버스 연결" }))
    .queryAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

function positionOf(nodeId: string): string | null {
  const item = within(screen.getByRole("list", { name: "캔버스 노드" }))
    .getByRole("button", { name: nodeId })
    .closest("li");
  return item?.getAttribute("data-position") ?? null;
}

function pressCtrlZ() {
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
}

/** The request body of the latest question. */
function lastRequest(): PipelineAssistantRequest {
  const call = api.askPipeline.mock.calls.at(-1);
  expect(call).toBeTruthy();
  return (call as [PipelineAssistantRequest, AbortSignal])[0];
}

async function renderEditor() {
  render(<PipelineEditorScreen />);
  await screen.findByRole("list", { name: "캔버스 노드" });
  // The draft hook looks for an older draft once the editor is on screen.
  await waitFor(() => expect(api.validateGraph).toHaveBeenCalled());
}

async function openAssistant() {
  fireEvent.click(toggle());
  await within(panel()).findByLabelText("질문");
}

/** Asks a question in the open panel and waits for the answer to be shown. */
async function ask(question: string) {
  const asked = api.askPipeline.mock.calls.length;
  fireEvent.change(within(panel()).getByLabelText("질문"), { target: { value: question } });
  fireEvent.click(within(panel()).getByRole("button", { name: "보내기" }));
  await waitFor(() => expect(api.askPipeline).toHaveBeenCalledTimes(asked + 1));
  await within(panel()).findAllByText(REPLY);
}

beforeEach(() => {
  for (const mock of Object.values(api)) {
    mock.mockReset();
  }
  api.getPipeline.mockResolvedValue(PIPELINE);
  api.listRuns.mockResolvedValue({ items: [] });
  api.validateGraph.mockResolvedValue(VALID);
  api.getSourceVersions.mockResolvedValue({ items: [] });
  api.listDatasets.mockResolvedValue({ items: [], total: 0, offset: 0, limit: 1000 });
  api.getAssistantStatus.mockResolvedValue({ state: "ready", model: "gpt-5.4-mini" });
  api.askPipeline.mockResolvedValue(answer());
});

describe("PipelineEditor AI assistant", () => {
  it("docks the assistant beside the editor only while it is open and returns the keyboard to the toggle", async () => {
    await renderEditor();
    const layout = screen.getByRole("region", { name: "파이프라인 캔버스" }).closest(
      "[data-editor-layout]",
    );
    expect(layout).toBeTruthy();
    expect(layout?.className).not.toContain("xl:grid-cols-");
    expect(screen.queryByRole("complementary")).toBeNull();

    await openAssistant();

    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    // A 24rem column from 1280px, only while the panel is open.
    expect(layout?.className).toContain("xl:grid-cols-[minmax(0,1fr)_24rem]");
    expect(layout?.contains(panel())).toBe(true);
    expect(window.localStorage.getItem(ASSISTANT_OPEN_KEY)).toBe("true");

    const close = within(panel()).getByRole("button", { name: "닫기" });
    close.focus();
    fireEvent.click(close);

    expect(screen.queryByRole("complementary")).toBeNull();
    expect(layout?.className).not.toContain("xl:grid-cols-");
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
  });

  it("always sends the current graph and says that filter values go with it", async () => {
    await renderEditor();
    await openAssistant();

    expect(chip("데이터셋 열 정보").getAttribute("aria-pressed")).toBe("true");
    const graphChip = chip("현재 그래프");
    expect(graphChip.getAttribute("aria-pressed")).toBe("true");
    expect(graphChip.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(graphChip);
    expect(graphChip.getAttribute("aria-pressed")).toBe("true");
    expect(within(panel()).getByText(/그래프 안의 필터 값도 함께 보냅니다/)).toBeTruthy();
  });

  it("asks about the unsaved graph on the canvas, the selected node and the chosen context", async () => {
    await renderEditor();
    // Unsaved edits: another setting and a selected node.
    fireEvent.change(policy(), { target: { value: "include" } });
    fireEvent.click(screen.getByRole("button", { name: "filter_1" }));
    await openAssistant();
    fireEvent.click(chip("데이터셋 열 정보"));
    expect(chip("데이터셋 열 정보").getAttribute("aria-pressed")).toBe("false");

    await ask("중복 행을 지워 줘");

    expect(lastRequest()).toEqual({
      question: "중복 행을 지워 줘",
      history: [],
      graph: { ...GRAPH, settings: { on_null_comparison: "include" } },
      include_columns: false,
      selected_node_id: "filter_1",
    });
  });

  it("sends no selected node when none is selected", async () => {
    await renderEditor();
    await openAssistant();

    await ask("무엇을 하는 파이프라인인가요?");

    expect(lastRequest()).toMatchObject({ include_columns: true, selected_node_id: null });
  });

  it("applies a proposal as an unsaved change kept as a draft, and one Ctrl+Z undoes all of it", async () => {
    await renderEditor();
    expect(revision().textContent).toContain("저장됨");
    await openAssistant();
    await ask("중복 행을 지워 줘");

    expect(within(panel()).getByText("노드 1개 추가: 중복 제거")).toBeTruthy();
    fireEvent.click(applyButton());

    expect(canvasNodes()).toEqual(["source_1", "filter_1", "drop_duplicates_1", "output_1"]);
    expect(canvasEdges().sort()).toEqual([
      "drop_duplicates_1->output_1:input",
      "filter_1->drop_duplicates_1:input",
      "source_1->filter_1:input",
    ]);
    // Nodes the canvas had keep their places; the new one is placed beside them.
    expect(positionOf("filter_1")).toBe("260,0");
    expect(positionOf("output_1")).toBe("520,0");
    expect(positionOf("drop_duplicates_1")).toBe("780,0");
    // The graph setting comes from the proposal.
    expect(policy().value).toBe("include");
    expect(revision().textContent).toContain("저장하지 않은 변경 있음");
    expect(within(panel()).getByRole("status").textContent).toBe("캔버스에 적용했습니다.");
    expect(screen.getByText("AI 제안 적용을 되돌릴 수 있습니다")).toBeTruthy();
    // Kept in this browser like any edit (ADR-018); nothing is saved or run.
    await waitFor(() => expect(window.localStorage.getItem(DRAFT_KEY)).toContain("drop_duplicates_1"));
    expect(api.updatePipeline).not.toHaveBeenCalled();
    expect(api.runPipeline).not.toHaveBeenCalled();

    pressCtrlZ();

    expect(canvasNodes()).toEqual(["source_1", "filter_1", "output_1"]);
    expect(canvasEdges().sort()).toEqual(["filter_1->output_1:input", "source_1->filter_1:input"]);
    expect(positionOf("output_1")).toBe("520,0");
    expect(policy().value).toBe("exclude");
    expect(revision().textContent).toContain("저장됨");
    expect(screen.queryByText("AI 제안 적용을 되돌릴 수 있습니다")).toBeNull();
    expect(within(panel()).getByRole("status").textContent).toBe("");
    await waitFor(() => expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull());
  });

  it("warns when the canvas changed after the question, and the apply can still be undone", async () => {
    api.askPipeline.mockResolvedValue(
      answer({ proposal: proposal({ ...PROPOSED, settings: { on_null_comparison: "exclude" } }) }),
    );
    await renderEditor();
    await openAssistant();
    await ask("중복 행을 지워 줘");
    expect(within(panel()).queryByText(CANVAS_CHANGED)).toBeNull();

    // Edited after asking.
    fireEvent.change(policy(), { target: { value: "include" } });

    expect(within(panel()).getByText(CANVAS_CHANGED)).toBeTruthy();
    fireEvent.click(applyButton());
    expect(canvasNodes()).toContain("drop_duplicates_1");
    expect(policy().value).toBe("exclude");
    expect(within(panel()).queryByText(CANVAS_CHANGED)).toBeNull();

    pressCtrlZ();

    // Back to the canvas as it was when the proposal was applied.
    expect(canvasNodes()).toEqual(["source_1", "filter_1", "output_1"]);
    expect(policy().value).toBe("include");
    expect(within(panel()).getByText(CANVAS_CHANGED)).toBeTruthy();
  });

  it("undoes a removal made after applying first, then the apply", async () => {
    await renderEditor();
    await openAssistant();
    await ask("중복 행을 지워 줘");
    fireEvent.click(applyButton());

    fireEvent.click(screen.getByRole("button", { name: "drop_duplicates_1" }));
    fireEvent.click(screen.getByRole("button", { name: "노드 삭제" }));
    expect(canvasNodes()).toEqual(["source_1", "filter_1", "output_1"]);
    expect(screen.getByText("‘중복 제거’ 노드를 삭제했습니다.")).toBeTruthy();

    pressCtrlZ();
    // The node comes back at the end of the list: still the applied graph.
    expect(canvasNodes()).toEqual(["source_1", "filter_1", "output_1", "drop_duplicates_1"]);
    expect(screen.getByText("AI 제안 적용을 되돌릴 수 있습니다")).toBeTruthy();
    expect(screen.queryByText(DISCARDS_EDITS)).toBeNull();

    pressCtrlZ();
    expect(canvasNodes()).toEqual(["source_1", "filter_1", "output_1"]);
    expect(policy().value).toBe("exclude");
    expect(screen.queryByRole("button", { name: "실행 취소" })).toBeNull();
  });

  it("never throws away edits made after applying on Ctrl+Z; only the undo button does, after a warning", async () => {
    await renderEditor();
    await openAssistant();
    await ask("중복 행을 지워 줘");
    fireEvent.click(applyButton());
    await waitFor(() => expect(window.localStorage.getItem(DRAFT_KEY)).toContain("drop_duplicates_1"));

    // Edited after applying: a node added from the palette.
    fireEvent.click(screen.getByRole("button", { name: "정렬" }));
    expect(canvasNodes()).toContain("sort_1");
    const undoBar = screen.getByRole("button", { name: "실행 취소" });
    expect(screen.getByText(DISCARDS_EDITS)).toBeTruthy();

    pressCtrlZ();

    // Nothing is lost: the canvas, the setting and the draft stay as they are.
    expect(canvasNodes()).toEqual([
      "source_1",
      "filter_1",
      "drop_duplicates_1",
      "output_1",
      "sort_1",
    ]);
    expect(policy().value).toBe("include");
    expect(screen.getByText(DISCARDS_EDITS)).toBeTruthy();
    // The keyboard goes to the button that would do it.
    expect(document.activeElement).toBe(undoBar);
    await waitFor(() => expect(window.localStorage.getItem(DRAFT_KEY)).toContain("sort_1"));

    fireEvent.click(undoBar);

    expect(canvasNodes()).toEqual(["source_1", "filter_1", "output_1"]);
    expect(policy().value).toBe("exclude");
    expect(screen.queryByRole("button", { name: "실행 취소" })).toBeNull();
  });

  it("does not apply the same proposal twice", async () => {
    await renderEditor();
    await openAssistant();
    await ask("중복 행을 지워 줘");

    fireEvent.click(applyButton());
    expect(applyButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(applyButton());

    // One undo step, and it is the apply.
    pressCtrlZ();
    expect(canvasNodes()).toEqual(["source_1", "filter_1", "output_1"]);
    expect(screen.queryByRole("button", { name: "실행 취소" })).toBeNull();
    expect(applyButton().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("shows why a proposal cannot be applied, with nothing to apply", async () => {
    api.askPipeline.mockResolvedValue(
      answer({ proposal: null, proposal_error: "형식이 맞지 않는 제안이라 적용할 수 없습니다." }),
    );
    await renderEditor();
    await openAssistant();

    await ask("중복 행을 지워 줘");

    expect(within(panel()).getByText("형식이 맞지 않는 제안이라 적용할 수 없습니다.")).toBeTruthy();
    expect(within(panel()).queryByRole("button", { name: "캔버스에 적용" })).toBeNull();
  });

  it("shows only the reply when the answer proposes no graph", async () => {
    api.askPipeline.mockResolvedValue(answer({ proposal: null }));
    await renderEditor();
    await openAssistant();

    await ask("무엇을 하는 파이프라인인가요?");

    expect(within(panel()).queryByRole("button", { name: "캔버스에 적용" })).toBeNull();
    expect(within(panel()).queryByText(/적용할 수 없습니다/)).toBeNull();
  });
});

const SCHEMA = { source_1: [{ name: "역", type: "string" as const }] };

describe("PipelineEditor start guidance (T30)", () => {
  it("puts a node added from the palette right behind the selected node", async () => {
    await renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "source_1" }));
    fireEvent.click(screen.getByRole("button", { name: "중복 제거" }));

    // The filter and the output make room; the new node takes the source's place in the chain.
    expect(canvasEdges().sort()).toEqual(
      [
        "drop_duplicates_1->filter_1:input",
        "filter_1->output_1:input",
        "source_1->drop_duplicates_1:input",
      ].sort(),
    );
    expect(positionOf("drop_duplicates_1")).toBe("260,0");
    expect(positionOf("filter_1")).toBe("520,0");
    expect(positionOf("output_1")).toBe("780,0");
    // The new node is selected, ready to be set up.
    const settings = screen.getByRole("region", { name: "노드 설정" });
    expect(within(settings).getByText("drop_duplicates_1")).toBeTruthy();
    expect(revision().textContent).toContain("저장하지 않은 변경 있음");
  });

  it("adds an unconnected node when nothing is selected", async () => {
    await renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "정렬" }));

    expect(canvasEdges()).toHaveLength(2);
    expect(positionOf("sort_1")).toBe("780,0");
  });

  it("lays the nodes out automatically, and one undo puts them back", async () => {
    api.getPipeline.mockResolvedValue({
      ...PIPELINE,
      current_revision: {
        ...PIPELINE.current_revision,
        graph: {
          ...GRAPH,
          nodes: [
            { ...GRAPH.nodes[0], position: { x: 300, y: 400 } },
            { ...GRAPH.nodes[1], position: { x: -50, y: 10 } },
            { ...GRAPH.nodes[2], position: { x: 40, y: 900 } },
          ],
        },
      },
    });
    await renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "자동 정렬" }));

    expect(["source_1", "filter_1", "output_1"].map(positionOf)).toEqual([
      "0,0",
      "260,0",
      "520,0",
    ]);
    expect(screen.getByText("노드를 자동으로 정렬했습니다.")).toBeTruthy();
    expect(revision().textContent).toContain("저장하지 않은 변경 있음");

    pressCtrlZ();

    expect(["source_1", "filter_1", "output_1"].map(positionOf)).toEqual([
      "300,400",
      "-50,10",
      "40,900",
    ]);
    expect(revision().textContent).toContain("저장됨");
  });

  it("shows rows in and out of the selected node once what feeds it is known", async () => {
    api.validateGraph.mockResolvedValue({ ...VALID, node_schemas: SCHEMA });
    api.countNodeRows.mockResolvedValue({
      node_id: "filter_1",
      inputs: [{ handle: "input", node_id: "source_1", rows: 1200 }],
      output_rows: 1034,
    });
    await renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "filter_1" }));

    expect(await screen.findByText(/입력 1,200행 → 출력 1,034행 · 166행 줄어듭니다\./)).toBeTruthy();
    const [pipelineId, graph, nodeId] = api.countNodeRows.mock.calls.at(-1) as [
      string,
      PipelineGraph,
      string,
    ];
    expect([pipelineId, nodeId]).toEqual(["p1", "filter_1"]);
    expect(graph.nodes.map((node) => node.id)).toEqual(["source_1", "filter_1", "output_1"]);
  });

  it("does not count rows before what feeds the node is set up", async () => {
    await renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "filter_1" }));

    expect(
      await screen.findByText("앞 단계를 설정하면 이 노드의 입력·출력 행 수를 셉니다."),
    ).toBeTruthy();
    expect(api.countNodeRows).not.toHaveBeenCalled();
  });

  it("shows a setting still to make as guidance, a problem as an alert", async () => {
    api.validateGraph.mockResolvedValue({
      ...VALID,
      valid: false,
      issues: [
        {
          code: "PIPELINE_INVALID",
          message: "비교할 값 하나를 지정해 주세요.",
          node_id: "filter_1",
          field: "value",
          kind: "incomplete",
        },
        {
          code: "PIPELINE_INVALID",
          message: "‘역’ 열이 입력 데이터에 없습니다.",
          node_id: "filter_1",
          field: "column",
          kind: "error",
        },
      ],
    });
    await renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "filter_1" }));

    const settings = screen.getByRole("region", { name: "노드 설정" });
    expect(await within(settings).findByText("설정 필요: 비교할 값 하나를 지정해 주세요.")).toBeTruthy();
    expect(within(settings).getAllByRole("alert").map((item) => item.textContent)).toEqual([
      "‘역’ 열이 입력 데이터에 없습니다.",
    ]);
  });
});
describe("PipelineEditor newer source versions (T40)", () => {
  const OUTDATED = {
    node_id: "source_1",
    version_id: "v1",
    state: "outdated" as const,
    dataset_id: "d1",
    dataset_name: "승객",
    version_number: 1,
    latest_version_id: "v2",
    latest_version_number: 2,
    column_changes: [
      { name: "노선", change: "added" as const, before_type: null, after_type: "string" as const },
    ],
  };

  it("names an older source, offers its latest version, and one undo puts the old one back", async () => {
    api.getSourceVersions.mockImplementation(async (_id: string, graph: PipelineGraph) => {
      const node = graph.nodes.find((item) => item.id === "source_1");
      const version = node?.type === "source" ? node.params.dataset_version_id : null;
      return {
        items: [
          version === "v2"
            ? { ...OUTDATED, version_id: "v2", state: "current", column_changes: [] }
            : OUTDATED,
        ],
      };
    });
    await renderEditor();

    const notice = await screen.findByRole("region", { name: "원본 1개에 새 버전이 있습니다" });
    expect(within(notice).getByText(/버전 1 → 버전 2/).textContent).toContain(
      "‘노선’ 추가(문자열)",
    );

    fireEvent.click(within(notice).getByRole("button", { name: "모든 원본을 최신 버전으로" }));

    await waitFor(() =>
      expect(screen.queryByRole("region", { name: /새 버전이 있습니다/ })).toBeNull(),
    );
    expect(screen.getByText(/저장하지 않은 변경 있음/)).toBeTruthy();
    expect(screen.getByText("원본을 최신 버전으로 바꿨습니다.")).toBeTruthy();
    const moved = api.getSourceVersions.mock.calls.at(-1)?.[1] as PipelineGraph;
    expect(moved.nodes[0].params).toEqual({ dataset_version_id: "v2" });

    pressCtrlZ();

    expect(await screen.findByRole("region", { name: "원본 1개에 새 버전이 있습니다" })).toBeTruthy();
    expect(screen.getByText(/· 저장됨/)).toBeTruthy();
  });

  it("shows no notice while every source reads its latest version", async () => {
    api.getSourceVersions.mockResolvedValue({
      items: [{ ...OUTDATED, state: "current", latest_version_id: "v1", column_changes: [] }],
    });
    await renderEditor();
    await waitFor(() => expect(api.getSourceVersions).toHaveBeenCalled());

    expect(screen.queryByRole("region", { name: /새 버전이 있습니다/ })).toBeNull();
  });
});
