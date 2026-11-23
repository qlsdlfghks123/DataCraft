import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SqlProposalCard } from "@/components/assistant/sql-proposal-card";
import type { SqlProposal } from "@/lib/types/api";

function proposal(overrides: Partial<SqlProposal> = {}): SqlProposal {
  return {
    sql: 'SELECT "역", sum("승객") AS "합계"\nFROM "승객"\nGROUP BY 1',
    valid: true,
    reason: null,
    message: null,
    tables: [{ name: "승객", dataset_id: "d1", version_id: "v1", version_number: 3 }],
    ...overrides,
  };
}

const REFUSED = proposal({
  sql: "SELECT * FROM read_csv_auto('x')",
  valid: false,
  reason: "TABLE_NOT_ALLOWED",
  message: "파일이나 함수는 테이블로 쓸 수 없습니다.",
  tables: [],
});

describe("SqlProposalCard", () => {
  it("shows the proposed SQL as fixed-width text", () => {
    const { container } = render(<SqlProposalCard proposal={proposal()} onInsert={vi.fn()} />);

    const code = container.querySelector("pre");
    expect(code).toBeTruthy();
    expect(code?.textContent).toBe('SELECT "역", sum("승객") AS "합계"\nFROM "승객"\nGROUP BY 1');
    expect(code?.className).toContain("font-mono");
  });

  it("shows markup in the SQL literally", () => {
    const { container } = render(
      <SqlProposalCard proposal={proposal({ sql: "SELECT '<b>굵게</b>'" })} onInsert={vi.fn()} />,
    );

    expect(screen.getByText("SELECT '<b>굵게</b>'")).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
  });

  it("says that the server would run the query and which datasets it reads", () => {
    render(<SqlProposalCard proposal={proposal()} onInsert={vi.fn()} />);

    expect(screen.getByText(/실행할 수 있는 쿼리입니다/)).toBeTruthy();
    expect(screen.getByText(/읽는 데이터셋: 승객 v3/)).toBeTruthy();
    expect(screen.queryByText(/실행할 수 없는 쿼리입니다/)).toBeNull();
  });

  it("explains why the server would refuse the query", () => {
    render(<SqlProposalCard proposal={REFUSED} onInsert={vi.fn()} />);

    expect(
      screen.getByText(
        "실행할 수 없는 쿼리입니다. 파일이나 함수는 테이블로 쓸 수 없습니다. 거부 사유: 허용되지 않은 테이블 참조 (TABLE_NOT_ALLOWED)",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/실행할 수 있는 쿼리입니다/)).toBeNull();
  });

  it("hands the SQL to the editor", () => {
    const onInsert = vi.fn();
    render(<SqlProposalCard proposal={proposal()} onInsert={onInsert} />);

    fireEvent.click(screen.getByRole("button", { name: "편집기에 넣기" }));

    expect(onInsert).toHaveBeenCalledTimes(1);
    expect(onInsert).toHaveBeenCalledWith('SELECT "역", sum("승객") AS "합계"\nFROM "승객"\nGROUP BY 1');
    expect(screen.getByRole("status").textContent).toBe("편집기에 넣었습니다.");
  });

  it("lets a refused query be put into the editor to fix it", () => {
    const onInsert = vi.fn();
    render(<SqlProposalCard proposal={REFUSED} onInsert={onInsert} />);

    const insert = screen.getByRole<HTMLButtonElement>("button", { name: "편집기에 넣기" });
    expect(insert.disabled).toBe(false);
    fireEvent.click(insert);

    expect(onInsert).toHaveBeenCalledWith("SELECT * FROM read_csv_auto('x')");
  });
});
