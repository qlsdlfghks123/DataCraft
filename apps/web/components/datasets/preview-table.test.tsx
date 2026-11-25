import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PreviewTable } from "@/components/datasets/preview-table";
import { SchemaTable } from "@/components/datasets/schema-table";
import type { Cell, Column, Preview } from "@/lib/types/api";

const COLUMNS: Preview["columns"] = [
  { name: "id", type: "integer" },
  { name: "메모", type: "string" },
  { name: "active", type: "boolean" },
];

function renderTable(rows: Cell[][], offset = 0) {
  return render(
    <PreviewTable columns={COLUMNS} rows={rows} offset={offset} caption="미리보기" />,
  );
}

describe("PreviewTable", () => {
  it("renders headers with their types and one row per record", () => {
    renderTable([
      [1, "사과", true],
      [2, null, false],
    ]);

    const table = screen.getByRole("table", { name: "미리보기" });
    expect(within(table).getAllByRole("columnheader")).toHaveLength(4);
    expect(within(table).getByRole("columnheader", { name: /메모\s*문자열/ })).toBeTruthy();
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByText("사과")).toBeTruthy();
  });

  it("numbers rows from the page offset", () => {
    renderTable([[7, "x", true]], 50);

    expect(screen.getByText("51")).toBeTruthy();
  });

  it("shows markup, scripts and formulas as literal text", () => {
    const hostile = [
      '<script>window.__xss = 1</script>',
      '<img src=x onerror="window.__xss = 1">',
      "=HYPERLINK(\"http://evil.example\")",
      "javascript:alert(1)",
    ];
    const { container } = renderTable(hostile.map((text, index) => [index, text, true]));

    for (const text of hostile) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it("distinguishes missing values, empty strings and the text 'null'", () => {
    renderTable([
      [1, null, null],
      [2, "", true],
      [3, "null", false],
    ]);

    const cells = screen.getAllByText("null");
    expect(cells).toHaveLength(3);
    expect(cells.filter((cell) => cell.className.includes("italic"))).toHaveLength(2);
    expect(screen.getByText("빈 문자열").className).toContain("italic");
  });

  it("shows given row numbers and marks one column", () => {
    render(
      <PreviewTable
        columns={COLUMNS}
        rows={[
          [4, null, true],
          [9, null, false],
        ]}
        offset={0}
        rowNumbers={[4, 9]}
        highlightColumn="메모"
        caption="해당 행"
      />,
    );

    const table = screen.getByRole("table", { name: "해당 행" });
    const numbers = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(numbers).toEqual(["4", "9"]);
    expect(within(table).getByRole("columnheader", { name: /메모\s*\(확인할 열\)/ })).toBeTruthy();
    expect(
      within(table)
        .getAllByRole("cell")
        .filter((cell) => cell.className.includes("bg-muted")),
    ).toHaveLength(2);
  });

  it("renders an empty page without rows", () => {
    renderTable([]);

    expect(screen.getAllByRole("row")).toHaveLength(1);
  });
});

describe("SchemaTable", () => {
  const columns: Column[] = [
    { name: "id", original_name: "id", position: 1, type: "integer", null_count: 0 },
    {
      name: "Unit_Price",
      original_name: "Unit Price",
      position: 2,
      type: "float",
      null_count: 25,
    },
    { name: "column_3", original_name: "", position: 3, type: "string", null_count: 100 },
  ];

  it("lists columns with original names and missing-value share", () => {
    render(<SchemaTable columns={columns} rowCount={100} />);

    expect(screen.getAllByRole("row")).toHaveLength(4);
    expect(screen.getByText("Unit Price")).toBeTruthy();
    expect(screen.getByText("이름 없음")).toBeTruthy();
    expect(screen.getByText("(25%)")).toBeTruthy();
    expect(screen.getByText("(100%)")).toBeTruthy();
    expect(screen.getByText("실수")).toBeTruthy();
  });
});
