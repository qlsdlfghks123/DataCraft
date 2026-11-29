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
export type ImportPreview = Schemas["ImportPreviewOut"];
export type Preview = Schemas["PreviewOut"];

export type PipelineGraph = Schemas["PipelineGraph"];
export type GraphNode = PipelineGraph["nodes"][number];
export type GraphNodeType = GraphNode["type"];
export type GraphEdge = Schemas["Edge"];
export type GraphSettings = Schemas["GraphSettings"];
export type NullComparisonPolicy = NonNullable<GraphSettings["on_null_comparison"]>;
export type Aggregation = Schemas["Aggregation"];
export type FilterOperator = Schemas["FilterParams"]["operator"];
export type Rename = Schemas["Rename"];
export type SortKey = Schemas["SortKey"];
export type PivotValue = Schemas["PivotValue"];
export type WindowCalculation = Schemas["WindowCalculation"];
export type WindowFunction = NonNullable<WindowCalculation["function"]>;
export type NullPlacement = NonNullable<Schemas["SortParams"]["nulls"]>;
export type JoinKey = Schemas["JoinKey"];
export type JoinType = NonNullable<Schemas["JoinParams"]["how"]>;
export type CastTarget = NonNullable<Schemas["CastParams"]["to"]>;
export type OnConversionError = Schemas["CastParams"]["on_error"];
export type TextCase = Schemas["CleanTextParams"]["case"];
export type DateFormat = NonNullable<Schemas["ParseDateParams"]["format"]>;
export type ComputeOperation = Schemas["ComputeParams"]["operation"];
export type Scalar = boolean | number | string;
export type Pipeline = Schemas["PipelineOut"];
export type PipelineSummary = Schemas["PipelineSummaryOut"];
export type PipelineList = Schemas["PipelineListOut"];
export type PipelineRun = Schemas["RunOut"];
export type RunStatus = PipelineRun["status"];
export type RunProgress = Schemas["RunProgressOut"];
export type RecentRunList = Schemas["RecentRunListOut"];
export type GraphIssue = Schemas["GraphIssueOut"];
export type SchemaColumn = Schemas["SchemaColumnOut"];
export type GraphValidation = Schemas["ValidationOut"];
export type NodeRowCounts = Schemas["RowCountsOut"];
export type SourceVersion = Schemas["SourceVersionOut"];
export type SourceVersionList = Schemas["SourceVersionsOut"];
export type ColumnChange = Schemas["SourceColumnChangeOut"];
export type ExpectationRule = Schemas["ExpectationsOut"]["rules"][number];
export type ExpectationKind = ExpectationRule["kind"];
export type CheckOnFail = NonNullable<Schemas["CheckParams"]["on_fail"]>;
export type DatasetExpectations = Schemas["ExpectationsOut"];
export type ExpectationCheck = Schemas["ExpectationCheckOut"];
export type ExpectationResult = Schemas["RuleResultOut"];

export type SqlTable = Schemas["SqlTableOut"];
export type SqlTables = Schemas["SqlTablesOut"];
export type SqlTableRef = Schemas["SqlTableRefOut"];
export type SqlValidation = Schemas["SqlValidationOut"];
export type SqlDenyReason = NonNullable<SqlValidation["reason"]>;
export type SqlResult = Schemas["SqlResultOut"];
export type SqlCancel = Schemas["SqlCancelOut"];
export type SqlExport = Schemas["SqlExportOut"];
export type SavedQuery = Schemas["SavedQueryOut"];
export type SavedQueryList = Schemas["SavedQueryListOut"];
export type StorageUsage = Schemas["StorageUsageOut"];
export type StorageItem = Schemas["StorageItemOut"];
export type StorageKey = StorageItem["key"];
export type StorageResetPreview = Schemas["StorageResetPreviewOut"];
export type StorageResetCounts = Schemas["ResetCountsOut"];
export type StorageResetResult = Schemas["StorageResetOut"];

export type Chart = Schemas["ChartOut"];
export type ChartList = Schemas["ChartListOut"];
export type ChartSource = Schemas["ChartSourceOut"];
export type ChartConfig = Chart["config"];
export type ChartType = Chart["chart_type"];
export type BarChartConfig = Schemas["BarConfig"];
export type LineChartConfig = Schemas["LineConfig"];
export type ScatterChartConfig = Schemas["ScatterConfig"];
export type HistogramChartConfig = Schemas["HistogramConfig"];
export type ChartAggregate = Schemas["Aggregate"];
export type AggregateFunction = ChartAggregate["function"];
export type TimeBucket = BarChartConfig["time_bucket"];
export type BarSort = BarChartConfig["sort"];
export type SeriesData = Schemas["SeriesDataOut"];
export type PointsData = Schemas["PointsDataOut"];
export type BinsData = Schemas["BinsDataOut"];
export type ChartData = SeriesData | PointsData | BinsData;

export type Dashboard = Schemas["DashboardOut"];
export type DashboardWidget = Schemas["WidgetOut"];
export type DashboardWidgetInput = Schemas["WidgetIn"];
export type DashboardSummary = Schemas["DashboardSummaryOut"];
export type DashboardList = Schemas["DashboardListOut"];
export type DashboardFilter = Schemas["DashboardFilter"];
export type DashboardFilterKind = DashboardFilter["kind"];
export type FilterSelection = Schemas["FilterSelection"];
export type FilterStatus = Schemas["FilterStatusOut"];
export type WidgetData = Schemas["WidgetDataOut"];
export type FilterValues = Schemas["FilterValuesOut"];
export type WidgetDisplay = DashboardWidget["display"];
export type LatestVersionsResult = Schemas["LatestVersionsOut"];

export type QualityRules = Schemas["QualityRules"];
export type OutlierMethod = QualityRules["outlier_method"];
export type QualityReport = Schemas["QualityReportOut"];
export type QualityReportSummary = Schemas["QualityReportSummaryOut"];
export type QualityReportList = Schemas["QualityReportListOut"];
export type QualityColumn = Schemas["ColumnProfileOut"];
export type QualityFinding = Schemas["FindingOut"];
export type QualityDuplicates = Schemas["DuplicatesOut"];
export type FindingCode = QualityFinding["code"];
export type FindingRows = Schemas["FindingRowsOut"];

export type ExportFile = Schemas["ExportOut"];
export type ExportFormat = ExportFile["format"];
export type ExportList = Schemas["ExportListOut"];

export type Provenance = Schemas["ProvenanceOut"];
export type VersionComparison = Schemas["ComparisonOut"];
export type ArchiveList = Schemas["ArchiveOut"];

export type AssistantStatus = Schemas["AssistantStatusOut"];
export type AssistantState = AssistantStatus["state"];
export type AssistantTurn = Schemas["AssistantTurn"];
export type AssistantUsage = Schemas["AssistantUsageOut"];
export type ContextPreview = Schemas["ContextPreviewOut"];
export type SqlAssistantRequest = Schemas["SqlAssistantRequest"];
export type SqlAssistantAnswer = Schemas["SqlAssistantOut"];
export type SqlProposal = Schemas["SqlProposalOut"];
export type PipelineAssistantRequest = Schemas["PipelineAssistantRequest"];
export type PipelineAssistantAnswer = Schemas["PipelineAssistantOut"];
export type PipelineProposal = Schemas["PipelineProposalOut"];
export type GraphChanges = Schemas["GraphChangesOut"];
export type NodeChange = Schemas["NodeChangeOut"];

/** A preview cell: the API sends JSON scalars only. */
export type Cell = string | number | boolean | null;
export type CsvEncoding = "utf-8" | "cp949";
