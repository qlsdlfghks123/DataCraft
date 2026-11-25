/**
 * Row counts of the selected node (T30): how many rows reach each of its
 * inputs and how many it passes on, worked out by the server from the graph
 * on the canvas (saved or not).
 */
import { formatNumber } from "@/lib/format";
import { nodeTypeInfo } from "@/lib/pipeline/model";
import type { GraphNodeType, NodeRowCounts } from "@/lib/types/api";

function rows(value: number | null | undefined): string {
  return value === null || value === undefined ? "?행" : `${formatNumber(value)}행`;
}

/**
 * One short line, for the node's card: "입력 1,200행 → 출력 1,034행". A
 * source only has what it reads; a result says what it would store; a join
 * names both of its inputs. `?` stands for a count that is not known yet
 * (the part before it is still being set up).
 */
export function rowCountLine(type: GraphNodeType, counts: NodeRowCounts): string {
  const info = nodeTypeInfo(type);
  if (info.inputs.length === 0) {
    return `읽는 행 ${rows(counts.output_rows)}`;
  }
  const byHandle = new Map(counts.inputs.map((item) => [item.handle, item.rows]));
  const incoming =
    info.inputs.length === 1
      ? `입력 ${rows(byHandle.get(info.inputs[0].handle))}`
      : info.inputs
          .map((port) => `${port.label.replace(" 입력", "")} ${rows(byHandle.get(port.handle))}`)
          .join(" · ");
  const outgoing = info.hasOutput ? `출력 ${rows(counts.output_rows)}` : `저장 ${rows(counts.output_rows)}`;
  return `${incoming} → ${outgoing}`;
}

/**
 * How the row count changes through a single-input node, as a sentence for
 * the node settings: "234행 줄어듭니다." Null when it cannot be said (counts
 * unknown, or a node with several inputs).
 */
export function rowCountChange(type: GraphNodeType, counts: NodeRowCounts): string | null {
  const info = nodeTypeInfo(type);
  if (info.inputs.length !== 1 || counts.output_rows === null) {
    return null;
  }
  const before = counts.inputs.find((item) => item.handle === info.inputs[0].handle)?.rows;
  if (before === null || before === undefined) {
    return null;
  }
  const difference = counts.output_rows - before;
  if (difference === 0) {
    return "행 수가 그대로입니다.";
  }
  return difference < 0
    ? `${formatNumber(-difference)}행 줄어듭니다.`
    : `${formatNumber(difference)}행 늘어납니다.`;
}
