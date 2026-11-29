import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  CastForm,
  CleanTextForm,
  ComputeForm,
  DropNullForm,
  JoinForm,
  ParseDateForm,
  PivotForm,
  RenameForm,
  SortForm,
  UnionForm,
  WindowForm,
  unionDifference,
} from "@/components/pipelines/node-forms";
import type { GraphNode, SchemaColumn } from "@/lib/types/api";

const ORDERS: SchemaColumn[] = [
  { name: "order_id", type: "integer" },
  { name: "product_id", type: "integer" },
  { name: "qty", type: "integer" },
];
const PRODUCTS: SchemaColumn[] = [
  { name: "product_id", type: "integer" },
  { name: "name", type: "string" },
];

type NodeOf<T extends GraphNode["type"]> = Extract<GraphNode, { type: T }>;

function select(label: string | RegExp): HTMLSelectElement {
  return screen.getByLabelText(label) as HTMLSelectElement;
}

describe("JoinForm", () => {
  const node: NodeOf<"join"> = {
    id: "join_1",
    type: "join",
    params: { how: "inner", keys: [], right_suffix: "_right" },
  };

  it("asks for both inputs before keys can be chosen", () => {
    render(<JoinForm node={node} leftColumns={ORDERS} rightColumns={null} onChange={() => {}} />);

    expect(screen.getByText(/왼쪽과 오른쪽 입력을 모두 연결/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "키 추가" })).toBeNull();
    // The join type can already be chosen.
    expect(select("남길 행").value).toBe("inner");
  });

  it("adds a key and fills in the right column of the same name", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <JoinForm node={node} leftColumns={ORDERS} rightColumns={PRODUCTS} onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "키 추가" }));
    expect(onChange).toHaveBeenLastCalledWith({
      how: "inner",
      keys: [{ left: "", right: "" }],
      right_suffix: "_right",
    });

    const withKey = { ...node, params: { ...node.params, keys: [{ left: "", right: "" }] } };
    rerender(
      <JoinForm
        node={withKey}
        leftColumns={ORDERS}
        rightColumns={PRODUCTS}
        onChange={onChange}
      />,
    );
    const key = screen.getByRole("group", { name: "키 1" });
    // Each side offers only its own columns.
    expect(
      within(within(key).getByLabelText("오른쪽 열")).queryByRole("option", { name: /qty/ }),
    ).toBeNull();
    fireEvent.change(within(key).getByLabelText("왼쪽 열"), {
      target: { value: "product_id" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      how: "inner",
      keys: [{ left: "product_id", right: "product_id" }],
      right_suffix: "_right",
    });

    // A column that exists on the left only leaves the right side open.
    fireEvent.change(within(key).getByLabelText("왼쪽 열"), { target: { value: "qty" } });
    expect(onChange).toHaveBeenLastCalledWith({
      how: "inner",
      keys: [{ left: "qty", right: "" }],
      right_suffix: "_right",
    });
  });

  it("changes the join type and the suffix without losing the keys", () => {
    const onChange = vi.fn();
    const keyed = {
      ...node,
      params: { ...node.params, keys: [{ left: "product_id", right: "product_id" }] },
    };
    render(
      <JoinForm node={keyed} leftColumns={ORDERS} rightColumns={PRODUCTS} onChange={onChange} />,
    );

    fireEvent.change(select("남길 행"), { target: { value: "left" } });
    expect(onChange).toHaveBeenLastCalledWith({
      how: "left",
      keys: [{ left: "product_id", right: "product_id" }],
      right_suffix: "_right",
    });

    fireEvent.change(screen.getByLabelText("이름이 겹치는 오른쪽 열에 붙일 말"), {
      target: { value: "_p" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      how: "inner",
      keys: [{ left: "product_id", right: "product_id" }],
      right_suffix: "_p",
    });

    fireEvent.click(screen.getByRole("button", { name: "이 키 삭제" }));
    expect(onChange).toHaveBeenLastCalledWith({ how: "inner", keys: [], right_suffix: "_right" });
  });
});

describe("SortForm", () => {
  const node: NodeOf<"sort"> = {
    id: "sort_1",
    type: "sort",
    params: { keys: [{ column: "qty", descending: false }], nulls: "last" },
  };

  it("edits keys, direction and the placement of empty values", () => {
    const onChange = vi.fn();
    render(<SortForm node={node} columns={ORDERS} onChange={onChange} />);

    fireEvent.change(select("방향"), { target: { value: "desc" } });
    expect(onChange).toHaveBeenLastCalledWith({
      keys: [{ column: "qty", descending: true }],
      nulls: "last",
    });

    fireEvent.click(screen.getByRole("button", { name: "정렬 기준 추가" }));
    expect(onChange).toHaveBeenLastCalledWith({
      keys: [
        { column: "qty", descending: false },
        { column: "", descending: false },
      ],
      nulls: "last",
    });

    fireEvent.change(select("빈 값의 위치"), { target: { value: "first" } });
    expect(onChange).toHaveBeenLastCalledWith({
      keys: [{ column: "qty", descending: false }],
      nulls: "first",
    });
  });

  it("needs an input before columns can be chosen", () => {
    render(<SortForm node={node} columns={null} onChange={() => {}} />);

    expect(screen.getByText(/입력을 연결하고 앞 단계의 문제를 해결하면/)).toBeTruthy();
  });
});

describe("RenameForm", () => {
  it("adds, edits and removes a rename", () => {
    const onChange = vi.fn();
    const node: NodeOf<"rename"> = {
      id: "rename_1",
      type: "rename",
      params: { renames: [{ column: "qty", new_name: "" }] },
    };
    render(<RenameForm node={node} columns={ORDERS} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("새 이름"), { target: { value: "수량" } });
    expect(onChange).toHaveBeenLastCalledWith({
      renames: [{ column: "qty", new_name: "수량" }],
    });

    fireEvent.click(screen.getByRole("button", { name: "바꿀 열 추가" }));
    expect(onChange).toHaveBeenLastCalledWith({
      renames: [
        { column: "qty", new_name: "" },
        { column: "", new_name: "" },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "이 변경 삭제" }));
    expect(onChange).toHaveBeenLastCalledWith({ renames: [] });
  });
});

describe("DropNullForm", () => {
  it("switches between every column and chosen columns", () => {
    const onChange = vi.fn();
    const node: NodeOf<"drop_null"> = {
      id: "drop_null_1",
      type: "drop_null",
      params: { subset: null },
    };
    const { rerender } = render(
      <DropNullForm node={node} columns={ORDERS} onChange={onChange} />,
    );
    expect(screen.queryByRole("group", { name: "빈 값을 확인할 열" })).toBeNull();

    fireEvent.click(screen.getByLabelText(/어느 열이든 빈 값이 있으면/));
    expect(onChange).toHaveBeenLastCalledWith({ subset: [] });

    rerender(
      <DropNullForm
        node={{ ...node, params: { subset: [] } }}
        columns={ORDERS}
        onChange={onChange}
      />,
    );
    fireEvent.click(
      within(screen.getByRole("group", { name: "빈 값을 확인할 열" })).getByLabelText(/qty/),
    );
    expect(onChange).toHaveBeenLastCalledWith({ subset: ["qty"] });
  });
});

const MIXED: SchemaColumn[] = [
  { name: "price", type: "string" },
  { name: "qty", type: "integer" },
  { name: "rate", type: "decimal" },
  { name: "day", type: "date" },
];

describe("CastForm", () => {
  const node: NodeOf<"cast"> = {
    id: "cast_1",
    type: "cast",
    params: { column: "", to: null, scale: 2, on_error: "null" },
  };

  it("offers only the conversions the column's type allows", () => {
    const onChange = vi.fn();
    const { rerender } = render(<CastForm node={node} columns={MIXED} onChange={onChange} />);

    fireEvent.change(select("열"), { target: { value: "day" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...node.params, column: "day", to: null });

    rerender(
      <CastForm node={{ ...node, params: { ...node.params, column: "day" } }} columns={MIXED} onChange={onChange} />,
    );
    const options = [...select("바꿀 자료형").options].map((option) => option.textContent);
    expect(options).toEqual(["자료형 선택", "날짜·시간", "문자열"]);
  });

  it("asks for the scale of a decimal and what to do with values that do not convert", () => {
    const onChange = vi.fn();
    render(
      <CastForm
        node={{ ...node, params: { ...node.params, column: "price", to: "decimal" } }}
        columns={MIXED}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("소수점 아래 자릿수"), { target: { value: "4" } });
    expect(onChange).toHaveBeenLastCalledWith({ column: "price", to: "decimal", scale: 4, on_error: "null" });
    fireEvent.change(select("바꿀 수 없는 값"), { target: { value: "fail" } });
    expect(onChange).toHaveBeenLastCalledWith({ column: "price", to: "decimal", scale: 2, on_error: "fail" });
    expect(screen.getByText(/앞뒤 공백을 지운 뒤 불러오기와 같은 규칙/)).toBeTruthy();
  });
});

describe("CleanTextForm", () => {
  const node: NodeOf<"clean_text"> = {
    id: "clean_text_1",
    type: "clean_text",
    params: {
      columns: [],
      remove_characters: "",
      trim: true,
      collapse_spaces: false,
      case: "keep",
      blank_to_null: false,
    },
  };

  it("lists only text columns and sets each step", () => {
    const onChange = vi.fn();
    render(<CleanTextForm node={node} columns={MIXED} onChange={onChange} />);

    const group = screen.getByRole("group", { name: "정리할 문자열 열" });
    expect(within(group).getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(within(group).getByLabelText(/^price/));
    expect(onChange).toHaveBeenLastCalledWith({ ...node.params, columns: ["price"] });
    fireEvent.change(screen.getByLabelText("지울 글자"), { target: { value: ",원" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...node.params, remove_characters: ",원" });
    fireEvent.click(screen.getByLabelText("정리한 뒤 빈 글자는 빈 값으로"));
    expect(onChange).toHaveBeenLastCalledWith({ ...node.params, blank_to_null: true });
    fireEvent.change(select("영문 대소문자"), { target: { value: "upper" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...node.params, case: "upper" });
  });
});

describe("ParseDateForm", () => {
  it("picks a text column, a format and where the result goes", () => {
    const node: NodeOf<"parse_date"> = {
      id: "parse_date_1",
      type: "parse_date",
      params: { column: "", format: null, new_column: "", on_error: "null" },
    };
    const onChange = vi.fn();
    render(<ParseDateForm node={node} columns={MIXED} onChange={onChange} />);

    const columns = [...select("문자열 열").options].map((option) => option.value);
    expect(columns).toEqual(["", "price"]);
    expect(screen.getByRole("option", { name: "YYYY년 MM월 DD일 · 예: 2026년 1월 31일" })).toBeTruthy();
    fireEvent.change(select("날짜 형식"), { target: { value: "YYYYMMDD" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...node.params, format: "YYYYMMDD" });
    fireEvent.change(screen.getByLabelText("결과를 넣을 새 열 (선택)"), { target: { value: "day2" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...node.params, new_column: "day2" });
  });
});

describe("ComputeForm", () => {
  const node: NodeOf<"compute"> = {
    id: "compute_1",
    type: "compute",
    params: {
      new_column: "",
      operation: "add",
      left: "",
      right_column: "",
      right_value: null,
      separator: "",
    },
  };

  it("uses numeric columns for arithmetic and a typed value on the right", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ComputeForm node={node} columns={MIXED} onChange={onChange} />);

    expect([...select("왼쪽 열").options].map((option) => option.value)).toEqual(["", "qty", "rate"]);
    fireEvent.change(select("오른쪽"), { target: { value: "value" } });

    const withLeft = { ...node, params: { ...node.params, left: "rate" } };
    rerender(<ComputeForm node={withLeft} columns={MIXED} onChange={onChange} />);
    // A decimal keeps every digit: the value goes as text.
    fireEvent.change(screen.getByLabelText("값"), { target: { value: "0.125" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...withLeft.params, right_value: "0.125" });
    fireEvent.change(screen.getByLabelText("새 열 이름"), { target: { value: "total" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...withLeft.params, new_column: "total" });
  });

  it("joins any columns as text with a separator", () => {
    const onChange = vi.fn();
    render(
      <ComputeForm
        node={{ ...node, params: { ...node.params, operation: "concat" } }}
        columns={MIXED}
        onChange={onChange}
      />,
    );

    expect([...select("왼쪽 열").options].map((option) => option.value)).toEqual([
      "",
      "price",
      "qty",
      "rate",
      "day",
    ]);
    fireEvent.change(screen.getByLabelText("사이에 넣을 글자 (선택)"), { target: { value: "-" } });
    expect(onChange).toHaveBeenLastCalledWith({
      ...node.params,
      operation: "concat",
      separator: "-",
    });
  });
});
describe("UnionForm (T41)", () => {
  const node: NodeOf<"union"> = {
    id: "union_1",
    type: "union",
    params: { columns: "all", source_column: "", first_label: "1", second_label: "2" },
  };
  const TEXT_QTY: SchemaColumn[] = [
    { name: "order_id", type: "integer" },
    { name: "qty", type: "string" },
    { name: "channel", type: "string" },
  ];

  it("says which columns only one input has and which types differ", () => {
    expect(unionDifference(ORDERS, TEXT_QTY)).toEqual({
      onlyFirst: ["product_id"],
      onlySecond: ["channel"],
      typeConflicts: ["qty"],
    });
    render(
      <UnionForm node={node} firstColumns={ORDERS} secondColumns={TEXT_QTY} onChange={() => {}} />,
    );
    expect(screen.getByText("첫 번째에만 있는 열: product_id")).toBeTruthy();
    expect(screen.getByText("두 번째에만 있는 열: channel")).toBeTruthy();
    expect(screen.getByText("자료형이 다른 열: qty")).toBeTruthy();
  });

  it("asks for both inputs before comparing columns", () => {
    render(<UnionForm node={node} firstColumns={ORDERS} secondColumns={null} onChange={() => {}} />);
    expect(screen.getByText(/두 입력을 모두 연결하면/)).toBeTruthy();
  });

  it("asks for the labels only once a source column is named", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <UnionForm node={node} firstColumns={null} secondColumns={null} onChange={onChange} />,
    );
    expect(screen.queryByLabelText("첫 번째 입력의 값")).toBeNull();

    fireEvent.change(screen.getByLabelText("출처 열 이름 (선택)"), { target: { value: "월" } });
    expect(onChange).toHaveBeenLastCalledWith({
      columns: "all",
      source_column: "월",
      first_label: "1",
      second_label: "2",
    });

    rerender(
      <UnionForm
        node={{ ...node, params: { ...node.params, source_column: "월" } }}
        firstColumns={null}
        secondColumns={null}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("두 번째 입력의 값"), { target: { value: "2월" } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ source_column: "월", second_label: "2월" }),
    );
    fireEvent.change(select("남길 열"), { target: { value: "common" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ columns: "common" }));
  });
});

const SALES: SchemaColumn[] = [
  { name: "region", type: "string" },
  { name: "month", type: "string" },
  { name: "ratio", type: "float" },
  { name: "amount", type: "integer" },
];

describe("PivotForm (T45)", () => {
  const node: NodeOf<"pivot"> = {
    id: "pivot_1",
    type: "pivot",
    params: { index: ["region"], pivot_column: "", values: [], function: "sum", value_column: "" },
  };

  it("offers only columns whose values can become columns", () => {
    render(<PivotForm node={node} columns={SALES} onChange={() => {}} />);
    const options = Array.from(select("열로 펼칠 열").options).map((option) => option.value);
    // Not the float column, and not a column kept as rows.
    expect(options).toEqual(["", "month", "amount"]);
    expect(screen.getByText(/펼칠 값을 추가할 수 있습니다/)).toBeTruthy();
  });

  it("adds several values at once with proposed column names", () => {
    const onChange = vi.fn();
    render(
      <PivotForm
        node={{
          ...node,
          params: { ...node.params, pivot_column: "month", value_column: "amount" },
        }}
        columns={SALES}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("펼칠 값 추가"), {
      target: { value: "1월, 2월, 1월" },
    });
    fireEvent.click(screen.getByRole("button", { name: "추가" }));

    expect(onChange).toHaveBeenLastCalledWith({
      index: ["region"],
      pivot_column: "month",
      function: "sum",
      value_column: "amount",
      values: [
        { value: "1월", name: "amount_1월" },
        { value: "2월", name: "amount_2월" },
      ],
    });
  });

  it("renames proposed names with the value column and keeps names typed by hand", () => {
    const onChange = vi.fn();
    render(
      <PivotForm
        node={{
          ...node,
          params: {
            ...node.params,
            pivot_column: "month",
            value_column: "amount",
            values: [
              { value: "1월", name: "amount_1월" },
              { value: "2월", name: "february" },
            ],
          },
        }}
        columns={SALES}
        onChange={onChange}
      />,
    );

    fireEvent.change(select("값 열"), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        value_column: "",
        values: [
          { value: "1월", name: "행수_1월" },
          { value: "2월", name: "february" },
        ],
      }),
    );
    // Sums take numbers only.
    expect(Array.from(select("값 열").options).map((option) => option.value)).toEqual([
      "",
      "ratio",
      "amount",
    ]);
  });
});

describe("WindowForm (T45)", () => {
  const node: NodeOf<"window"> = {
    id: "window_1",
    type: "window",
    params: {
      partition_by: [],
      order_by: [],
      calculations: [
        { function: "cumulative_sum", column: "", new_column: "", descending: true },
      ],
    },
  };

  it("proposes a name from the column and calculation until one is typed", () => {
    const onChange = vi.fn();
    const { rerender } = render(<WindowForm node={node} columns={SALES} onChange={onChange} />);

    fireEvent.change(select("열"), { target: { value: "amount" } });
    const chosen = onChange.mock.lastCall?.[0] as NodeOf<"window">["params"];
    expect(chosen.calculations?.[0]).toEqual({
      function: "cumulative_sum",
      column: "amount",
      new_column: "amount_누계",
      descending: true,
    });

    rerender(<WindowForm node={{ ...node, params: chosen }} columns={SALES} onChange={onChange} />);
    fireEvent.change(select("계산"), { target: { value: "rank" } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        calculations: [
          { function: "rank", column: "amount", new_column: "amount_순위", descending: true },
        ],
      }),
    );
  });

  it("warns that running totals need an order and offers it", () => {
    const onChange = vi.fn();
    render(<WindowForm node={node} columns={SALES} onChange={onChange} />);

    expect(screen.getByText(/이 순서로 앞의 행을 읽습니다/).className).toContain("text-warning");
    // Numbers only for a running total.
    expect(Array.from(select("열").options).map((option) => option.value)).toEqual([
      "",
      "ratio",
      "amount",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "순서 기준 추가" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ order_by: [{ column: "", descending: false }] }),
    );
  });

  it("asks which end ranks first only for a rank", () => {
    const rank: NodeOf<"window"> = {
      ...node,
      params: {
        ...node.params,
        calculations: [{ function: "rank", column: "amount", new_column: "r", descending: true }],
      },
    };
    const onChange = vi.fn();
    render(<WindowForm node={rank} columns={SALES} onChange={onChange} />);

    fireEvent.change(select("1위"), { target: { value: "asc" } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        calculations: [{ function: "rank", column: "amount", new_column: "r", descending: false }],
      }),
    );
    expect(screen.getByText(/이 순서로 앞의 행을 읽습니다/).className).not.toContain(
      "text-warning",
    );
  });
});
