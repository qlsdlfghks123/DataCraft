import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  GraphProposalCard,
  GraphProposalError,
} from "@/components/assistant/graph-proposal-card";
import { semanticKey } from "@/lib/pipeline/model";
import type { GraphChanges, PipelineGraph, PipelineProposal } from "@/lib/types/api";

const CANVAS_CHANGED =
  "질문한 뒤 캔버스가 바뀌었습니다. 적용하면 그 뒤의 변경은 사라집니다";

// source -> filter -> drop_duplicates -> output
const GRAPH: PipelineGraph = {
  schema_version: 1,
  nodes: [
    { id: "source_1", type: "source", params: { dataset_version_id: "v1" } },
    { id: "filter_1", type: "filter", params: { column: "역", operator: "eq", value: "서울" } },
    { id: "drop_duplicates_1", type: "drop_duplicates", params: { subset: null } },
    { id: "output_1", type: "output", params: { dataset_name: "서울 승객" } },
  ],
  edges: [
    { source: "source_1", target: "filter_1", target_handle: "input" },
    { source: "filter_1", target: "drop_duplicates_1", target_handle: "input" },
    { source: "drop_duplicates_1", target: "output_1", target_handle: "input" },
  ],
  settings: { on_null_comparison: "exclude" },
};

const NO_CHANGES: GraphChanges = {
  added: [],
  removed: [],
  changed: [],
  edges_added: 0,
  edges_removed: 0,
  settings_changed: [],
};

function proposal(
  changes: Partial<GraphChanges> = {},
  overrides: Partial<PipelineProposal> = {},
): PipelineProposal {
  return {
    graph: GRAPH,
    changes: {
      ...NO_CHANGES,
      added: [{ id: "drop_duplicates_1", type: "drop_duplicates" }],
      edges_added: 2,
      edges_removed: 1,
      ...changes,
    },
    validation: {
      valid: true,
      issues: [],
      node_schemas: {},
      execution_order: ["source_1", "filter_1", "drop_duplicates_1", "output_1"],
      output_columns: [],
    },
    ...overrides,
  };
}

function renderCard(
  value: PipelineProposal = proposal(),
  keys: { askedKey?: string; currentKey?: string } = {},
) {
  const onApply = vi.fn();
  const props = {
    proposal: value,
    askedKey: keys.askedKey ?? "asked",
    currentKey: keys.currentKey ?? keys.askedKey ?? "asked",
    onApply,
  };
  const view = render(<GraphProposalCard {...props} />);
  return { ...view, onApply, props };
}

const card = (container: HTMLElement) => container.firstElementChild as HTMLElement;

describe("GraphProposalCard", () => {
  it("summarises the changes by the Korean names of the node types", () => {
    renderCard(proposal({ changed: [{ id: "filter_1", type: "filter" }] }));

    expect(screen.getByText("노드 1개 추가: 중복 제거")).toBeTruthy();
    expect(screen.getByText("노드 1개 변경: 행 필터")).toBeTruthy();
    expect(screen.getByText("연결 2개 추가")).toBeTruthy();
    expect(screen.getByText("연결 1개 삭제")).toBeTruthy();
    expect(screen.queryByText(/삭제됩니다/)).toBeNull();
    expect(screen.queryByText(/그래프 설정 변경/)).toBeNull();
  });

  it("counts node types that appear more than once and keeps unknown types readable", () => {
    renderCard(
      proposal({
        added: [
          { id: "filter_2", type: "filter" },
          { id: "sort_1", type: "sort" },
          { id: "filter_3", type: "filter" },
          { id: "x", type: "spread" },
        ],
        edges_added: 0,
        edges_removed: 0,
      }),
    );

    expect(screen.getByText("노드 4개 추가: 행 필터 2개, 정렬, spread")).toBeTruthy();
  });

  it("puts a warning first when nodes of the canvas would be removed", () => {
    const { container } = renderCard(
      proposal({
        removed: [
          { id: "sort_1", type: "sort" },
          { id: "rename_1", type: "rename" },
        ],
      }),
    );

    const first = card(container).firstElementChild;
    expect(first?.textContent).toBe("적용하면 노드 2개가 삭제됩니다: 정렬, 열 이름 바꾸기");
    expect(first?.className).toContain("text-destructive");
  });

  it("says which graph setting changes, with its new value", () => {
    renderCard(
      proposal(
        { settings_changed: ["on_null_comparison"] },
        { graph: { ...GRAPH, settings: { on_null_comparison: "include" } } },
      ),
    );

    expect(
      screen.getByText("그래프 설정 변경: 빈 값과의 비교 → 빈 값인 행은 유지"),
    ).toBeTruthy();
  });

  it("reads a missing settings_changed as no setting change", () => {
    const changes: GraphChanges = {
      added: [],
      removed: [],
      changed: [{ id: "filter_1", type: "filter" }],
      edges_added: 0,
      edges_removed: 0,
    };
    renderCard({ ...proposal(), changes });

    expect(screen.getByText("노드 1개 변경: 행 필터")).toBeTruthy();
    expect(screen.queryByText(/그래프 설정 변경/)).toBeNull();
  });

  it("says when the proposal changes nothing", () => {
    renderCard(proposal(NO_CHANGES));

    expect(screen.getByText("지금 그래프와 달라지는 것이 없습니다.")).toBeTruthy();
  });

  it("says that a valid proposal passed the server's check", () => {
    renderCard();

    expect(screen.getByText(/검증을 통과했습니다/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "검증 문제" })).toBeNull();
  });

  it("lists the validation issues and still lets the proposal be applied to fix by hand", () => {
    const { onApply } = renderCard(
      proposal(
        {},
        {
          validation: {
            valid: false,
            issues: [
              {
                code: "UNKNOWN_COLUMN",
                field: "column",
                message: "열 '<b>역</b>'이 입력에 없습니다.",
                node_id: "filter_1",
                kind: "error",
              },
              {
                code: "NO_OUTPUT",
                field: null,
                message: "결과 저장 노드가 필요합니다.",
                node_id: null,
                kind: "incomplete",
              },
            ],
            node_schemas: {},
            execution_order: [],
            output_columns: [],
          },
        },
      ),
    );

    expect(screen.getByText(/검증 문제 2개/)).toBeTruthy();
    const issues = screen.getByRole("list", { name: "검증 문제" });
    expect(Array.from(issues.querySelectorAll("li")).map((item) => item.textContent)).toEqual([
      "행 필터: 열 '<b>역</b>'이 입력에 없습니다.",
      "결과 저장 노드가 필요합니다.",
    ]);
    // Text only: a message is never read as markup.
    expect(issues.querySelector("b")).toBeNull();

    const apply = screen.getByRole<HTMLButtonElement>("button", { name: "캔버스에 적용" });
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith(GRAPH);
  });

  it("warns when the canvas changed", () => {
    const { rerender, props } = renderCard(proposal(), { askedKey: "before" });
    expect(screen.queryByText(CANVAS_CHANGED)).toBeNull();

    rerender(<GraphProposalCard {...props} currentKey="edited later" />);

    expect(screen.getByText(CANVAS_CHANGED)).toBeTruthy();
    // Applying is still allowed (and undoable on the canvas).
    const apply = screen.getByRole<HTMLButtonElement>("button", { name: "캔버스에 적용" });
    expect(apply.disabled).toBe(false);
  });

  it("puts the proposed graph on the canvas and says so while the canvas holds it", () => {
    const { onApply, rerender, props } = renderCard(proposal(), { askedKey: "before" });

    fireEvent.click(screen.getByRole("button", { name: "캔버스에 적용" }));

    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(GRAPH);

    // The canvas now holds the proposal: no "canvas changed" warning about it.
    rerender(<GraphProposalCard {...props} currentKey={semanticKey(GRAPH)} />);
    expect(screen.getByRole("status").textContent).toBe("캔버스에 적용했습니다.");
    expect(screen.queryByText(CANVAS_CHANGED)).toBeNull();

    // Edited after applying: the note goes, the warning comes back.
    rerender(<GraphProposalCard {...props} currentKey="edited after applying" />);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.getByText(CANVAS_CHANGED)).toBeTruthy();
  });

  it("does not apply a proposal the canvas already holds, and keeps the focus on the button", () => {
    const { onApply } = renderCard(proposal(), {
      askedKey: "before",
      currentKey: semanticKey(GRAPH),
    });

    const apply = screen.getByRole<HTMLButtonElement>("button", { name: "캔버스에 적용" });
    expect(apply.getAttribute("aria-disabled")).toBe("true");
    // Still focusable: a keyboard user who just applied it stays on the button.
    expect(apply.disabled).toBe(false);
    apply.focus();
    expect(document.activeElement).toBe(apply);

    fireEvent.click(apply);

    expect(onApply).not.toHaveBeenCalled();
  });
});

describe("GraphProposalError", () => {
  it("shows why a proposal cannot be applied, with nothing to apply", () => {
    render(<GraphProposalError message="형식이 맞지 않는 제안이라 적용할 수 없습니다." />);

    expect(screen.getByText("형식이 맞지 않는 제안이라 적용할 수 없습니다.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
