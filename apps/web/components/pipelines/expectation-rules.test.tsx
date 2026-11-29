import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CheckForm, ExpectationRulesEditor } from "@/components/pipelines/expectation-rules";
import type { GraphNode, SchemaColumn } from "@/lib/types/api";

const api = vi.hoisted(() => ({
  getExpectations: vi.fn(),
  saveExpectations: vi.fn(),
  checkExpectations: vi.fn(),
}));
vi.mock("@/lib/api/expectations", () => api);

const COLUMNS: SchemaColumn[] = [
  { name: "id", type: "integer" },
  { name: "region", type: "string" },
  { name: "amount", type: "decimal" },
];

type CheckNode = Extract<GraphNode, { type: "check" }>;

function checkNode(params: CheckNode["params"]): CheckNode {
  return { id: "check_1", type: "check", params };
}

beforeEach(() => {
  api.getExpectations.mockReset();
});

describe("ExpectationRulesEditor", () => {
  it("adds a rule of each kind with its settings still to make", () => {
    const onChange = vi.fn();
    render(<ExpectationRulesEditor rules={[]} columns={COLUMNS} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "값의 범위" }));

    expect(onChange).toHaveBeenLastCalledWith([
      { kind: "range", column: "", min: null, max: null },
    ]);
  });

  it("offers only columns a range can be checked on, and sets its bounds", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ExpectationRulesEditor
        rules={[{ kind: "range", column: "", min: null, max: null }]}
        columns={COLUMNS}
        onChange={onChange}
      />,
    );
    const column = screen.getByLabelText("열") as HTMLSelectElement;
    expect([...column.options].map((option) => option.value)).toEqual(["", "id", "amount"]);

    fireEvent.change(column, { target: { value: "amount" } });
    const chosen = onChange.mock.lastCall?.[0];
    rerender(<ExpectationRulesEditor rules={chosen} columns={COLUMNS} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("최솟값 (이상)"), { target: { value: "0" } });

    expect(onChange).toHaveBeenLastCalledWith([
      { kind: "range", column: "amount", min: "0", max: null },
    ]);
  });

  it("says when a rule reads a column the input does not have", () => {
    render(
      <ExpectationRulesEditor
        rules={[{ kind: "not_null", column: "gone" }]}
        columns={COLUMNS}
        onChange={() => {}}
      />,
    );

    expect(screen.getByText("‘gone’ 열이 데이터에 없습니다.")).toBeTruthy();
  });

  it("removes a rule", () => {
    const onChange = vi.fn();
    render(
      <ExpectationRulesEditor
        rules={[
          { kind: "not_null", column: "id" },
          { kind: "unique", columns: ["id"] },
        ]}
        columns={COLUMNS}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "규칙 1 삭제" }));

    expect(onChange).toHaveBeenLastCalledWith([{ kind: "unique", columns: ["id"] }]);
  });
});

describe("CheckForm", () => {
  it("chooses what happens when a rule fails", () => {
    const onChange = vi.fn();
    render(
      <CheckForm
        node={checkNode({ rules: [], on_fail: "stop" })}
        columns={COLUMNS}
        sources={[]}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("규칙이 맞지 않으면"), {
      target: { value: "warn" },
    });

    expect(onChange).toHaveBeenLastCalledWith({ rules: [], on_fail: "warn" });
  });

  it("brings in the saved rules of an upstream dataset, once each", async () => {
    api.getExpectations.mockResolvedValue({
      dataset_id: "d1",
      rules: [
        { kind: "not_null", column: "id" },
        { kind: "unique", columns: ["id"] },
      ],
      updated_at: "2026-11-29T00:00:00+00:00",
    });
    const onChange = vi.fn();
    render(
      <CheckForm
        node={checkNode({ rules: [{ kind: "not_null", column: "id" }], on_fail: "warn" })}
        columns={COLUMNS}
        sources={[{ datasetId: "d1", name: "월별 매출" }]}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "월별 매출의 규칙" }));

    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith({
        rules: [
          { kind: "not_null", column: "id" },
          { kind: "unique", columns: ["id"] },
        ],
        on_fail: "warn",
      }),
    );
    expect(api.getExpectations).toHaveBeenCalledWith("d1");
    expect(await screen.findByText("‘월별 매출’의 저장된 규칙 1개를 가져왔습니다.")).toBeTruthy();
  });

  it("says when the dataset has no saved rules", async () => {
    api.getExpectations.mockResolvedValue({ dataset_id: "d1", rules: [], updated_at: null });
    const onChange = vi.fn();
    render(
      <CheckForm
        node={checkNode({ rules: [], on_fail: "stop" })}
        columns={COLUMNS}
        sources={[{ datasetId: "d1", name: "월별 매출" }]}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "월별 매출의 규칙" }));

    expect(await screen.findByText("‘월별 매출’에 저장된 규칙이 없습니다.")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });
});
