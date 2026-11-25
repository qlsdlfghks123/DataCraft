import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ValidationPanel } from "@/components/pipelines/validation-panel";
import { ApiError } from "@/lib/api/client";
import type { ApiQuery } from "@/lib/api/use-api-query";
import type { GraphValidation, PipelineGraph } from "@/lib/types/api";

const GRAPH: PipelineGraph = {
  schema_version: 1,
  nodes: [
    { id: "out", type: "output", params: { dataset_name: "정리된 매출" } },
    { id: "src", type: "source", params: { dataset_version_id: null } },
    { id: "big", type: "filter", params: { column: "amount", operator: "gt", value: 1 } },
  ],
  edges: [
    { source: "src", target: "big", target_handle: "input" },
    { source: "big", target: "out", target_handle: "input" },
  ],
};

const COLUMNS = [
  { name: "id", type: "integer" },
  { name: "amount", type: "float" },
] as const;

function query(overrides: Partial<ApiQuery<GraphValidation>>): ApiQuery<GraphValidation> {
  return { data: null, error: null, isLoading: false, reload: () => {}, ...overrides };
}

function result(overrides: Partial<GraphValidation>): GraphValidation {
  return {
    valid: false,
    issues: [],
    output_columns: [],
    node_schemas: {},
    execution_order: ["src", "big", "out"],
    ...overrides,
  };
}

function rows() {
  const table = screen.getByRole("table", { name: /노드별 검증 결과/ });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
}

describe("ValidationPanel", () => {
  it("lists every node in execution order with the columns it produces", () => {
    const schemas = { src: [...COLUMNS], big: [...COLUMNS], out: [...COLUMNS] };
    render(
      <ValidationPanel
        graph={GRAPH}
        validation={query({ data: result({ valid: true, node_schemas: schemas }) })}
        onSelectNode={() => {}}
      />,
    );

    expect(screen.getByText("실행 가능")).toBeTruthy();
    expect(rows()).toEqual([
      ["1", "데이터 원본데이터셋을 선택하세요", "정상", "2개id (정수), amount (실수)"],
      ["2", "행 필터amount 보다 큼 1", "정상", "2개id (정수), amount (실수)"],
      ["3", "결과 저장정리된 매출", "정상", "2개id (정수), amount (실수)"],
    ]);
  });

  it("shows the problem at its node and marks later nodes as not checked", () => {
    const data = result({
      issues: [
        {
          code: "PIPELINE_INVALID",
          message: "‘amount’ 열이 입력 데이터에 없습니다.",
          node_id: "big",
          field: "column",
          kind: "error",
        },
      ],
      node_schemas: { src: [COLUMNS[0]] },
    });
    render(
      <ValidationPanel graph={GRAPH} validation={query({ data })} onSelectNode={() => {}} />,
    );

    expect(screen.getByText("문제 1개")).toBeTruthy();
    expect(rows()).toEqual([
      ["1", "데이터 원본데이터셋을 선택하세요", "정상", "1개id (정수)"],
      ["2", "행 필터amount 보다 큼 1", "문제: ‘amount’ 열이 입력 데이터에 없습니다.", "—"],
      ["3", "결과 저장정리된 매출", "앞 단계의 문제로 확인하지 못함", "—"],
    ]);
  });

  it("shows settings still to make apart from problems", () => {
    const unset = (node_id: string | null, message: string, field: string | null = null) => ({
      code: "PIPELINE_INVALID",
      message,
      node_id,
      field,
      kind: "incomplete" as const,
    });
    const { rerender } = render(
      <ValidationPanel
        graph={GRAPH}
        validation={query({
          data: result({
            issues: [
              unset("src", "원본 데이터셋을 선택해 주세요.", "dataset_version_id"),
              unset(null, "결과 저장 노드가 필요합니다."),
            ],
          }),
        })}
        onSelectNode={() => {}}
      />,
    );

    // Nothing is wrong yet: no "문제" badge, the work left instead.
    expect(screen.queryByText(/문제 \d+개/)).toBeNull();
    expect(screen.getByText("설정 중 · 남은 설정 2개")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "파이프라인 전체의 문제" })).toBeNull();
    const left = screen.getByRole("list", { name: "파이프라인 전체의 남은 설정" });
    expect(left.textContent).toBe("설정 필요: 결과 저장 노드가 필요합니다.");
    expect(rows()).toEqual([
      ["1", "데이터 원본데이터셋을 선택하세요", "설정 필요: 원본 데이터셋을 선택해 주세요.", "—"],
      ["2", "행 필터amount 보다 큼 1", "앞 단계 설정을 마치면 확인합니다", "—"],
      ["3", "결과 저장정리된 매출", "앞 단계 설정을 마치면 확인합니다", "—"],
    ]);

    // With a real problem as well, both are counted.
    rerender(
      <ValidationPanel
        graph={GRAPH}
        validation={query({
          data: result({
            issues: [
              unset(null, "결과 저장 노드가 필요합니다."),
              {
                code: "PIPELINE_INVALID",
                message: "‘amount’ 열이 입력 데이터에 없습니다.",
                node_id: "big",
                field: "column",
                kind: "error",
              },
            ],
            node_schemas: { src: [COLUMNS[0]] },
          }),
        })}
        onSelectNode={() => {}}
      />,
    );
    expect(screen.getByText("문제 1개")).toBeTruthy();
    expect(screen.getByText("설정 필요 1개")).toBeTruthy();
    expect(rows()[1][2]).toBe("문제: ‘amount’ 열이 입력 데이터에 없습니다.");
    expect(rows()[2][2]).toBe("앞 단계의 문제로 확인하지 못함");
  });

  it("selects a node from its row", () => {
    const onSelectNode = vi.fn();
    render(
      <ValidationPanel
        graph={GRAPH}
        validation={query({ data: result({}) })}
        onSelectNode={onSelectNode}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /행 필터/ }));

    expect(onSelectNode).toHaveBeenCalledWith("big");
  });

  it("lists problems of the whole graph and hides step numbers for a cycle", () => {
    const data = result({
      execution_order: [],
      issues: [
        {
          code: "PIPELINE_INVALID",
          message: "결과 저장 노드는 하나만 둘 수 있습니다.",
          node_id: null,
          field: null,
          kind: "error",
        },
        {
          code: "PIPELINE_CYCLE",
          message: "노드 연결이 순환합니다: big → out → big. 이 중 연결 하나를 끊어 주세요.",
          node_id: "big",
          field: null,
          kind: "error",
        },
      ],
    });
    render(
      <ValidationPanel graph={GRAPH} validation={query({ data })} onSelectNode={() => {}} />,
    );

    const whole = screen.getByRole("list", { name: "파이프라인 전체의 문제" });
    expect(within(whole).getByText("결과 저장 노드는 하나만 둘 수 있습니다.")).toBeTruthy();
    expect(screen.getByText("문제 2개")).toBeTruthy();
    // Document order, no step numbers.
    expect(rows().map((cells) => cells.slice(0, 2))).toEqual([
      ["—", "결과 저장정리된 매출"],
      ["—", "데이터 원본데이터셋을 선택하세요"],
      ["—", "행 필터amount 보다 큼 1"],
    ]);
    expect(screen.getByText(/big → out → big/)).toBeTruthy();
  });

  it("shortens long column lists", () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      name: `c${index}`,
      type: "string" as const,
    }));
    render(
      <ValidationPanel
        graph={{ ...GRAPH, nodes: [GRAPH.nodes[1]], edges: [] }}
        validation={query({
          data: result({ execution_order: ["src"], node_schemas: { src: many } }),
        })}
        onSelectNode={() => {}}
      />,
    );

    expect(rows()[0][3]).toMatch(/^9개c0 \(문자열\), .*c5 \(문자열\) 외 3개$/);
  });

  it("shows loading, failure and empty states", () => {
    const { rerender } = render(
      <ValidationPanel
        graph={GRAPH}
        validation={query({ isLoading: true })}
        onSelectNode={() => {}}
      />,
    );
    expect(screen.getByText("확인 중")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();

    const reload = vi.fn();
    rerender(
      <ValidationPanel
        graph={GRAPH}
        validation={query({
          error: new ApiError({ status: 500, code: "INTERNAL_ERROR", message: "오류" }),
          reload,
        })}
        onSelectNode={() => {}}
      />,
    );
    expect(screen.getByText("확인 실패")).toBeTruthy();
    expect(screen.getByText("검증하지 못했습니다")).toBeTruthy();

    rerender(
      <ValidationPanel
        graph={{ ...GRAPH, nodes: [], edges: [] }}
        validation={query({
          data: result({
            execution_order: [],
            issues: [
              {
                code: "PIPELINE_INVALID",
                message: "노드가 하나도 없습니다.",
                node_id: null,
                field: null,
                kind: "incomplete",
              },
            ],
          }),
        })}
        onSelectNode={() => {}}
      />,
    );
    expect(screen.getByText("노드가 하나도 없습니다.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
