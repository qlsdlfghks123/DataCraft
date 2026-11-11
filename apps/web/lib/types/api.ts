/**
 * API contracts. These are aliases of the types generated from the API's
 * OpenAPI snapshot (`npm run gen:api`), so the frontend cannot drift from the
 * server without a type error.
 */
import type { components } from "./openapi";

type Schemas = components["schemas"];

export type HealthResponse = Schemas["HealthResponse"];
export type Limits = Schemas["LimitsOut"];

export type ColumnType = Schemas["ColumnOut"]["type"];
export type Column = Schemas["ColumnOut"];
export type ParseWarning = Schemas["ParseWarningOut"];
export type FileAsset = Schemas["FileAssetOut"];
export type DatasetVersion = Schemas["DatasetVersionOut"];
export type DatasetSummary = Schemas["DatasetSummaryOut"];
export type DatasetList = Schemas["DatasetListOut"];
export type DatasetDetail = Schemas["DatasetDetailOut"];
export type ImportResult = Schemas["ImportResponse"];
export type Preview = Schemas["PreviewOut"];

/** A preview cell: the API sends JSON scalars only. */
export type Cell = string | number | boolean | null;
export type CsvEncoding = "utf-8" | "cp949";
