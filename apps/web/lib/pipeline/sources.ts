/**
 * Source versions in the pipeline editor (T40).
 *
 * A source node reads one fixed dataset version, so a run reads the same
 * data every time. When a newer version of that dataset is published (next
 * month's file, say), the editor says so and can move the sources to it in
 * one step. Moving is an ordinary unsaved edit: the graph is validated again,
 * and the user saves and runs it.
 */
import { COLUMN_TYPE_LABELS } from "@/lib/format";
import type { ColumnChange, PipelineGraph, SourceVersion } from "@/lib/types/api";

/** The version ids the source nodes read, in graph order: the key to ask again by. */
export function sourceVersionKey(graph: PipelineGraph): string {
  return graph.nodes
    .flatMap((node) =>
      node.type === "source" ? [`${node.id}=${node.params.dataset_version_id ?? ""}`] : [],
    )
    .join("|");
}

/** Sources with a newer published version, in graph order. */
export function outdatedSources(items: readonly SourceVersion[]): SourceVersion[] {
  return items.filter(
    (item) => item.state === "outdated" && item.latest_version_id !== null,
  );
}

/**
 * The graph with each outdated source moved to its latest version. Sources
 * whose node changed since the versions were asked for (another version was
 * picked) are left alone, so a stale answer never overrides a choice.
 */
export function withLatestSources(
  graph: PipelineGraph,
  items: readonly SourceVersion[],
): PipelineGraph {
  const moves = new Map(
    outdatedSources(items).map((item) => [item.node_id, item] as const),
  );
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const move = moves.get(node.id);
      if (
        node.type !== "source" ||
        move === undefined ||
        node.params.dataset_version_id !== move.version_id
      ) {
        return node;
      }
      return { ...node, params: { ...node.params, dataset_version_id: move.latest_version_id } };
    }),
  };
}

/** Dataset names by version id for every source the server knows, outdated ones included. */
export function sourceNamesOf(items: readonly SourceVersion[]): Map<string, string> {
  return new Map(
    items.flatMap((item) =>
      item.version_id !== null && item.dataset_name !== null
        ? [[item.version_id, item.dataset_name] as const]
        : [],
    ),
  );
}

function typeLabel(type: ColumnChange["before_type"]): string {
  return type === null ? "" : COLUMN_TYPE_LABELS[type];
}

/** One phrase per changed column, e.g. "‘channel’ 추가(문자열)". */
export function describeColumnChange(change: ColumnChange): string {
  switch (change.change) {
    case "added":
      return `‘${change.name}’ 추가(${typeLabel(change.after_type)})`;
    case "removed":
      return `‘${change.name}’ 없어짐`;
    case "type_changed":
      return `‘${change.name}’ ${typeLabel(change.before_type)} → ${typeLabel(change.after_type)}`;
  }
}

/** A short line on how the columns change, or that they stay the same. */
export function describeColumnChanges(changes: readonly ColumnChange[]): string {
  if (changes.length === 0) {
    return "열은 같습니다";
  }
  const shown = changes.slice(0, 3).map(describeColumnChange).join(", ");
  return changes.length > 3 ? `${shown} 외 ${changes.length - 3}개` : shown;
}

/** True when moving to the latest version takes columns away or changes their type. */
export function changesBreakColumns(changes: readonly ColumnChange[]): boolean {
  return changes.some((change) => change.change !== "added");
}
