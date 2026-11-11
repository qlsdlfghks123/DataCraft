import { TypeBadge } from "@/components/datasets/type-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatNumber, formatPercent } from "@/lib/format";
import type { Column } from "@/lib/types/api";

type SchemaTableProps = {
  columns: Column[];
  rowCount: number;
};

/** Column names, types and missing-value counts of one dataset version. */
export function SchemaTable({ columns, rowCount }: SchemaTableProps) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <caption className="sr-only">열 목록과 자료형, 결측값 수</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-12 text-right">
              순서
            </TableHead>
            <TableHead scope="col">열 이름</TableHead>
            <TableHead scope="col">원래 이름</TableHead>
            <TableHead scope="col">자료형</TableHead>
            <TableHead scope="col" className="text-right">
              결측값
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {columns.map((column) => (
            <TableRow key={column.name}>
              <TableCell className="text-right text-muted-foreground tabular-nums">
                {column.position}
              </TableCell>
              <TableCell className="font-medium">{column.name}</TableCell>
              <TableCell className="text-muted-foreground">
                {column.original_name === column.name ? (
                  <span aria-label="이름이 바뀌지 않음">—</span>
                ) : column.original_name === "" ? (
                  <span className="italic">이름 없음</span>
                ) : (
                  column.original_name
                )}
              </TableCell>
              <TableCell>
                <TypeBadge type={column.type} />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatNumber(column.null_count)}
                <span className="ml-1 text-muted-foreground">
                  ({formatPercent(column.null_count, rowCount)})
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
