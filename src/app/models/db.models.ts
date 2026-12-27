export type EngineKind = "firebird" | "postgres" | "mysql" | "mssql";

export interface FolderRecord {
  id: string;
  parent_id: string | null;
  name: string;
  color: string | null;
  sort_order: number;
  created_at: string;
}

export interface SshTunnelConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  auth_method: "password" | "private_key" | string;
  private_key_path?: string | null;
}

export interface ConnectionExtraOptions {
  fbclient_path?: string | null;
  charset?: string | null;
  role?: string | null;
  trust_server_certificate?: boolean | null;
  ssl_ca_cert_path?: string | null;
  connect_timeout_secs?: number | null;
  firebird_classic_mode?: boolean | null;
  ssh_tunnel?: SshTunnelConfig | null;
}

export interface ConnectionProfile {
  id: string;
  folder_id: string | null;
  name: string;
  engine: EngineKind;
  environment_tag: string;
  host: string;
  port: number;
  database_name: string;
  username: string;
  has_password: boolean;
  has_ssh_secret?: boolean;
  ssl_mode: string;
  extra_options: ConnectionExtraOptions;
  created_at: string;
  updated_at: string;
}

export interface SaveConnectionInput {
  id?: string | null;
  folder_id: string | null;
  name: string;
  engine: EngineKind;
  environment_tag: string;
  host: string;
  port: number;
  database_name: string;
  username: string;
  password: string | null;
  ssh_secret?: string | null;
  ssl_mode: string;
  extra_options: ConnectionExtraOptions;
}

export interface WorkspaceTree {
  folders: FolderRecord[];
  connections: ConnectionProfile[];
}

export interface DriverCapabilities {
  engine: EngineKind;
  display_name: string;
  supports_cancel_query: boolean;
  supports_terminate_session: boolean;
  supports_explain_plan: boolean;
  supports_prepare_inspect: boolean;
  supports_schemas: boolean;
  requires_explicit_tx_for_monitor: boolean;
  default_port: number;
  monitor_notes: string;
}

export interface FriendlyDbError {
  code: string | null;
  raw_message: string;
  explanation: string;
  suggestion: string | null;
}

export interface ConnectionTestResult {
  success: boolean;
  latency_ms: number | null;
  server_version: string | null;
  error: FriendlyDbError | null;
}

export interface FirebirdClientDetection {
  detected_path: string;
  exists_on_disk: boolean;
}

export interface DetectedService {
  engine: EngineKind;
  port: number;
  latency_ms: number;
  banner: string | null;
  confirmed_by_handshake: boolean;
}

export type CellValue =
  | { kind: "null" }
  | { kind: "bool"; value: boolean }
  | { kind: "number"; value: string }
  | { kind: "text"; value: string }
  | { kind: "datetime"; value: string }
  | { kind: "json"; value: string }
  | { kind: "binary"; value: { byte_len: number; preview: string } };

export interface ColumnMeta {
  name: string;
  data_type: string;
}

export interface QueryResultPage {
  execution_id: string;
  columns: ColumnMeta[];
  rows: CellValue[][];
  offset: number;
  limit: number;
  total_rows: number;
  affected_rows: number | null;
  duration_ms: number;
  message: string;
}

export type DiagnosticSeverity = "error" | "warning" | "info";
export type DiagnosticCategory = "syntax" | "safety" | "dialect" | "performance" | "database";

export interface SqlDiagnostic {
  severity: DiagnosticSeverity;
  category: DiagnosticCategory;
  code: string;
  line: number | null;
  column: number | null;
  message: string;
  suggestion: string | null;
  source: "offline" | "database";
}

export type ImpactLevel = "low" | "moderate" | "high" | "critical";

export interface TableStorageHint {
  table_name: string;
  approx_rows: number | null;
  pointer_pages: number;
  full_scan: boolean;
}

export interface ImpactEstimate {
  level: ImpactLevel;
  score: number;
  label: string;
  summary: string;
  estimated_cost: number | null;
  estimated_rows: number | null;
  full_scan_count: number;
  sort_count: number;
  nested_loop_count: number;
  table_hints: TableStorageHint[];
  factors: string[];
  history_hint: string | null;
}

export interface AnalysisReport {
  engine: EngineKind;
  diagnostics: SqlDiagnostic[];
  has_errors: boolean;
  requires_danger_confirmation: boolean;
  validated_online: boolean;
  plan_text: string | null;
  result_columns: ColumnMeta[];
  impact: ImpactEstimate | null;
}

export interface TableSummary {
  schema: string | null;
  name: string;
  table_type: string;
}

export interface ColumnSchema {
  name: string;
  data_type: string;
  nullable: boolean;
  is_primary_key: boolean;
}

export interface ProcedureSummary {
  schema: string | null;
  name: string;
  routine_type: string;
  source: string | null;
}

export interface TriggerSummary {
  schema: string | null;
  name: string;
  table_name: string;
  timing_event: string;
  is_active: boolean;
  source: string | null;
}

export interface TableDependency {
  direction: "references" | "referenced_by" | string;
  object_type: string;
  object_name: string;
  detail: string;
}

export interface QueryHistoryRecord {
  id: string;
  connection_id: string;
  sql_text: string;
  executed_at: string;
  duration_ms: number;
  status: string;
  error_message: string | null;
}

export interface SessionInfo {
  session_id: string;
  statement_id: string | null;
  username: string;
  database_name: string | null;
  client_addr: string | null;
  application_name: string | null;
  state: string;
  duration_secs: number | null;
  wait_event: string | null;
  current_query: string | null;
  is_self: boolean;
  is_system: boolean;
  can_cancel_query: boolean;
  can_terminate: boolean;
}

export interface HealthSnapshot {
  connection_id: string;
  server_version: string;
  self_session_id: string;
  latency_ms: number;
  capabilities: DriverCapabilities;
  sessions: SessionInfo[];
  active_count: number;
  total_count: number;
  fetched_at: string;
}

export type KillAction = "cancel_query" | "terminate_session";

export interface KillTargetRequest {
  session_id: string;
  statement_id: string | null;
  action: KillAction;
  target_user: string | null;
  target_query: string | null;
}

export interface KillAuditRecord {
  id: string;
  connection_id: string;
  target_session_id: string;
  target_user: string | null;
  target_query: string | null;
  action_type: string;
  executed_at: string;
  result: string;
}

export type TabViewMode = "sql" | "health";

export interface WorkspaceTab {
  id: string;
  connectionId: string;
  title: string;
  viewMode: TabViewMode;
  sql: string;
  resultPage: QueryResultPage | null;
  analysis: AnalysisReport | null;
  isRunning: boolean;
  isAnalyzing: boolean;
  error: string | null;
}

export type AppThemeId =
  | "graphite-studio"
  | "espresso-dark"
  | "nordic-slate"
  | "ink-obsidian"
  | "studio-light"
  | "linen-paper";

export interface AppThemeOption {
  id: AppThemeId;
  name: string;
  description: string;
  isDark: boolean;
  previewBg: string;
  previewSurface: string;
  previewAccent: string;
}

export const APP_THEMES: AppThemeOption[] = [
  {
    id: "graphite-studio",
    name: "Graphite Studio",
    description: "Grafite neutro, estilo workstation",
    isDark: true,
    previewBg: "#16171a",
    previewSurface: "#1c1e22",
    previewAccent: "#5b8def",
  },
  {
    id: "espresso-dark",
    name: "Espresso",
    description: "Carvão quente com terracota suave",
    isDark: true,
    previewBg: "#181615",
    previewSurface: "#201d1b",
    previewAccent: "#d97757",
  },
  {
    id: "nordic-slate",
    name: "Nordic Sage",
    description: "Cinza nórdico mate com sálvia",
    isDark: true,
    previewBg: "#1c2026",
    previewSurface: "#232830",
    previewAccent: "#5eb89b",
  },
  {
    id: "ink-obsidian",
    name: "Obsidian Ink",
    description: "Contraste alto com lavanda discreta",
    isDark: true,
    previewBg: "#111214",
    previewSurface: "#17181c",
    previewAccent: "#9d8df1",
  },
  {
    id: "studio-light",
    name: "Studio Light",
    description: "Claro limpo, superfícies neutras",
    isDark: false,
    previewBg: "#ffffff",
    previewSurface: "#f5f6f8",
    previewAccent: "#2563eb",
  },
  {
    id: "linen-paper",
    name: "Linen Paper",
    description: "Papel quente, confortável p/ leitura",
    isDark: false,
    previewBg: "#fdfcf9",
    previewSurface: "#f5f1ea",
    previewAccent: "#b45309",
  },
];

export const ENGINE_META: Record<
  EngineKind,
  {
    label: string;
    short: string;
    badgeClass: string;
    defaultPort: number;
    sampleQuery: string;
  }
> = {
  firebird: {
    label: "Firebird (3.0–5.0)",
    short: "FB",
    badgeClass: "fb",
    defaultPort: 3050,
    sampleQuery:
      "-- Firebird 3.0–5.0\nSELECT FIRST 20\n  TRIM(RDB$RELATION_NAME) AS tabela\nFROM RDB$RELATIONS\nWHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0\nORDER BY 1;",
  },
  postgres: {
    label: "PostgreSQL",
    short: "PG",
    badgeClass: "pg",
    defaultPort: 5432,
    sampleQuery:
      "-- PostgreSQL\nSELECT table_schema, table_name, table_type\nFROM information_schema.tables\nWHERE table_schema NOT IN ('pg_catalog', 'information_schema')\nORDER BY 1, 2\nLIMIT 20;",
  },
  mysql: {
    label: "MySQL / MariaDB",
    short: "MY",
    badgeClass: "my",
    defaultPort: 3306,
    sampleQuery:
      "-- MySQL / MariaDB\nSELECT TABLE_SCHEMA, TABLE_NAME, ENGINE, TABLE_ROWS\nFROM information_schema.TABLES\nWHERE TABLE_SCHEMA = DATABASE()\nORDER BY TABLE_NAME\nLIMIT 20;",
  },
  mssql: {
    label: "SQL Server",
    short: "MS",
    badgeClass: "ms",
    defaultPort: 1433,
    sampleQuery:
      "-- SQL Server\nSELECT TOP 20\n  TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE\nFROM INFORMATION_SCHEMA.TABLES\nORDER BY TABLE_SCHEMA, TABLE_NAME;",
  },
};
