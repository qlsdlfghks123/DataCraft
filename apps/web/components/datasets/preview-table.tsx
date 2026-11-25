import { TypeBadge } from "@/components/datasets/type-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { describeCell } from "@/lib/format";
import type { Cell, Preview } from "@/lib/types/api";
import { cn } from "@/lib/utils";

type PreviewTableProps = {
  columns: Preview["columns"];
  rows: Cell[][];
  /** Zero-based index of the first row, used for the row number column. */
  offset: number;
  caption: string;
  /** 1-based row numbers to show instead of counting from `offset` (rows picked out of order). */
  rowNumbers?: readonly number[];
  /** A column to mark, for rows shown because of it. */
  highlightColumn?: string | null;
};

/**
 * Renders rows as plain text. Cell values are always inserted as React text
 * nodes, so markup or formulas inside the data are shown literally and never
 * interpreted.
 */
export function PreviewTable({
  columns,
  rows,
  offset,
  caption,
  rowNumbers,
  highlightColumn = null,
}: PreviewTableProps) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <caption className="sr-only">{caption}</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-16 text-right">
              <span className="sr-only">행 번호</span>
              <span aria-hidden="true">#</span>
            </TableHead>
            {columns.map((column, columnIndex) => (
              // A query result may repeat a column name, so the position is the key.
              <TableHead
                key={columnIndex}
                scope="col"
                className={cn("align-bottom", column.name === highlightColumn && "bg-muted")}
              >
                <span className="block font-medium text-foreground">
                  {column.name}
                  {column.name === highlightColumn ? (
                    <span className="sr-only"> (확인할 열)</span>
                  ) : null}
                </span>
                <span className="mt-1 block pb-1">
                  <TypeBadge type={column.type} />
                </span>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, rowIndex) => (
            <TableRow key={rowNumbers?.[rowIndex] ?? offset + rowIndex}>
              <TableCell className="text-right text-muted-foreground tabular-nums">
                {rowNumbers?.[rowIndex] ?? offset + rowIndex + 1}
              </TableCell>
              {columns.map((column, columnIndex) => {
                const cell = describeCell(row[columnIndex] ?? null, column.type);
                return (
                  <TableCell
                    key={columnIndex}
                    title={cell.kind === "value" ? cell.text : undefined}
                    className={cn(
                      "max-w-80 truncate",
                      cell.numeric && "text-right tabular-nums",
                      cell.kind === "empty" && "text-muted-foreground italic",
                      column.name === highlightColumn && "bg-muted font-medium",
                    )}
                  >
                    {cell.text}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
