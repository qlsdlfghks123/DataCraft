import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  DropNullForm,
  JoinForm,
  RenameForm,
  SortForm,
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
