"use client";

/**
 * Editing expectation rules (T42): the same editor serves a dataset's saved
 * rules and the pipeline's check node.
 */
import { useId, useState } from "react";
import { Plus, X } from "lucide-react";

import {
  ColumnChecklist,
  ColumnSelect,
  LiteralInput,
  SELECT_CLASS,
} from "@/components/pipelines/node-forms";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { getExpectations } from "@/lib/api/expectations";
import { toApiError } from "@/lib/api/client";
import {
  MAX_RULES,
  RULE_KIND_LABELS,
  RULE_KINDS,
  columnsForKind,
  describeRule,
  newRule,
  ruleColumnProblem,
} from "@/lib/pipeline/expectations";
import type {
  CheckOnFail,
  ExpectationKind,
  ExpectationRule,
  GraphNode,
  Scalar,
  SchemaColumn,
} from "@/lib/types/api";

function RuleFields({
  rule,
  columns,
  onChange,
}: {
  rule: ExpectationRule;
  columns: SchemaColumn[];
  onChange: (rule: ExpectationRule) => void;
}) {
  const columnId = useId();
  const minId = useId();
  const maxId = useId();
  const valuesId = useId();
  const choices = columnsForKind(rule.kind, columns);
  const typeOf = (name: string) =>
    columns.find((column) => column.name === name)?.type;

  if (rule.kind === "unique") {
    return (
      <ColumnChecklist
        legend="이 열(들)의 값 조합이 겹치지 않아야 합니다"
        selected={rule.columns ?? []}
        columns={columns}
        onChange={(names) => onChange({ ...rule, columns: names })}
      />
    );
  }
  const column = (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={columnId}>열</Label>
      <ColumnSelect
        id={columnId}
        value={rule.column ?? ""}
        columns={choices}
        onChange={(name) =>
          rule.kind === "not_null"
            ? onChange({ ...rule, column: name })
            : rule.kind === "range"
              ? onChange({ ...rule, column: name, min: null, max: null })
              : onChange({ ...rule, column: name, values: [] })
        }
      />
    </div>
  );
  if (rule.kind === "not_null") {
    return column;
  }
  const type = rule.column ? typeOf(rule.column) : undefined;
  if (rule.kind === "range") {
    return (
      <div className="flex flex-col gap-2">
        {column}
        {type ? (
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={minId}>최솟값 (이상)</Label>
              <LiteralInput
                key={`${rule.column}-min`}
                id={minId}
                type={type}
                value={rule.min}
                onChange={(value) =>
                  onChange({ ...rule, min: value as Scalar | null })
                }
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={maxId}>최댓값 (이하)</Label>
              <LiteralInput
                key={`${rule.column}-max`}
                id={maxId}
                type={type}
                value={rule.max}
                onChange={(value) =>
                  onChange({ ...rule, max: value as Scalar | null })
                }
              />
            </div>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          한쪽만 정해도 됩니다. 빈 값은 이 규칙에서 세지 않습니다.
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {column}
      {type ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={valuesId}>허용할 값</Label>
          <LiteralInput
            key={`${rule.column}-values`}
            id={valuesId}
            type={type}
            list
            value={rule.values ?? []}
            onChange={(value) =>
              onChange({ ...rule, values: Array.isArray(value) ? value : [] })
            }
          />
        </div>
      ) : null}
    </div>
  );
}

/** A list of rules with a way to add each kind. `columns` null: the table is not known yet. */
export function ExpectationRulesEditor({
  rules,
  columns,
  readOnly = false,
  onChange,
}: {
  rules: readonly ExpectationRule[];
  columns: SchemaColumn[] | null;
  /** Only list the rules (no adding, removing or editing). */
  readOnly?: boolean;
  onChange: (rules: ExpectationRule[]) => void;
}) {
  const full = rules.length >= MAX_RULES;
  const add = (kind: ExpectationKind) => onChange([...rules, newRule(kind)]);

  return (
    <div className="flex flex-col gap-3">
      {rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {readOnly
            ? "저장된 규칙이 없습니다."
            : "아직 규칙이 없습니다. 아래에서 검사할 규칙을 추가해 주세요."}
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {rules.map((rule, index) => {
            const problem = ruleColumnProblem(rule, columns);
            return (
              <li
                key={index}
                className="flex flex-col gap-2 rounded-lg border border-border p-3"
                aria-label={`규칙 ${index + 1}: ${describeRule(rule)}`}
              >
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">
                    {index + 1}. {RULE_KIND_LABELS[rule.kind]}
                  </span>
                  {readOnly ? null : (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="ml-auto"
                      aria-label={`규칙 ${index + 1} 삭제`}
                      onClick={() =>
                        onChange(rules.filter((_, other) => other !== index))
                      }
                    >
                      <X aria-hidden="true" />
                    </Button>
                  )}
                </div>
                {columns === null || readOnly ? (
                  <p className="text-xs text-muted-foreground">
                    {describeRule(rule)}
                  </p>
                ) : (
                  <RuleFields
                    rule={rule}
                    columns={columns}
                    onChange={(next) =>
                      onChange(
                        rules.map((item, other) =>
                          other === index ? next : item,
                        ),
                      )
                    }
                  />
                )}
                {problem ? (
                  <p className="text-xs text-destructive">{problem}</p>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-1.5">
          {RULE_KINDS.map((kind) => (
            <Button
              key={kind}
              variant="outline"
              size="xs"
              disabled={full}
              onClick={() => add(kind)}
            >
              <Plus aria-hidden="true" />
              {RULE_KIND_LABELS[kind]}
            </Button>
          ))}
        </div>
      )}
      {full && !readOnly ? (
        <p className="text-xs text-muted-foreground">
          규칙은 {MAX_RULES}개까지 둘 수 있습니다.
        </p>
      ) : null}
    </div>
  );
}

// --- check node ---------------------------------------------------------------

type CheckNode = Extract<GraphNode, { type: "check" }>;

export const ON_FAIL_LABELS: Record<CheckOnFail, string> = {
  stop: "실행을 멈추고 결과를 저장하지 않음",
  warn: "경고만 남기고 계속 실행",
};

/** A dataset upstream of the check node, whose saved rules can be brought in. */
export type RuleSource = { datasetId: string; name: string };

function sameRule(a: ExpectationRule, b: ExpectationRule): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function CheckForm({
  node,
  columns,
  sources,
  onChange,
}: {
  node: CheckNode;
  columns: SchemaColumn[] | null;
  sources: readonly RuleSource[];
  onChange: (params: CheckNode["params"]) => void;
}) {
  const onFailId = useId();
  const rules = (node.params.rules ?? []) as ExpectationRule[];
  const onFail = node.params.on_fail ?? "stop";
  const [importing, setImporting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function bringIn(source: RuleSource) {
    setImporting(source.datasetId);
    setNotice(null);
    try {
      const saved = await getExpectations(source.datasetId);
      const fresh = saved.rules.filter(
        (rule) => !rules.some((have) => sameRule(have, rule)),
      );
      const room = Math.max(0, MAX_RULES - rules.length);
      const added = fresh.slice(0, room);
      if (saved.rules.length === 0) {
        setNotice(`‘${source.name}’에 저장된 규칙이 없습니다.`);
      } else if (added.length === 0) {
        setNotice(
          fresh.length === 0
            ? `‘${source.name}’의 저장된 규칙이 이미 모두 있습니다.`
            : `규칙은 ${MAX_RULES}개까지 둘 수 있어 가져오지 못했습니다.`,
        );
      } else {
        onChange({ rules: [...rules, ...added], on_fail: onFail });
        setNotice(
          added.length < fresh.length
            ? `규칙 ${added.length}개를 가져왔습니다. ${MAX_RULES}개를 넘는 ${fresh.length - added.length}개는 뺐습니다.`
            : `‘${source.name}’의 저장된 규칙 ${added.length}개를 가져왔습니다.`,
        );
      }
    } catch (cause) {
      setNotice(`규칙을 가져오지 못했습니다: ${toApiError(cause).message}`);
    } finally {
      setImporting(null);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        들어온 행을 그대로 다음 단계로 넘기면서 규칙을 검사합니다. 결과에는
        규칙마다 맞지 않는 행 수만 남고, 값은 남지 않습니다.
      </p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={onFailId}>규칙이 맞지 않으면</Label>
        <select
          id={onFailId}
          value={onFail}
          className={SELECT_CLASS}
          onChange={(event) =>
            onChange({ rules, on_fail: event.target.value as CheckOnFail })
          }
        >
          {Object.entries(ON_FAIL_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {sources.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">저장된 규칙 가져오기</span>
          <div className="flex flex-wrap gap-1.5">
            {sources.map((source) => (
              <Button
                key={source.datasetId}
                variant="outline"
                size="xs"
                disabled={importing !== null}
                onClick={() => void bringIn(source)}
              >
                {importing === source.datasetId ? "가져오는 중…" : `${source.name}의 규칙`}
              </Button>
            ))}
          </div>
          {notice ? (
            <p role="status" className="text-xs text-muted-foreground">
              {notice}
            </p>
          ) : null}
        </div>
      ) : null}
      <ExpectationRulesEditor
        rules={rules}
        columns={columns}
        onChange={(next) => onChange({ rules: next, on_fail: onFail })}
      />
    </div>
  );
}
