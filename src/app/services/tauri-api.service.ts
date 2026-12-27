import { Injectable } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import type {
  AnalysisReport,
  ColumnSchema,
  ConnectionProfile,
  ConnectionTestResult,
  DetectedService,
  DriverCapabilities,
  EngineKind,
  FirebirdClientDetection,
  FolderRecord,
  HealthSnapshot,
  KillAuditRecord,
  KillTargetRequest,
  ProcedureSummary,
  QueryHistoryRecord,
  QueryResultPage,
  SaveConnectionInput,
  TableDependency,
  TableSummary,
  TriggerSummary,
  WorkspaceTree,
} from "../models/db.models";

@Injectable({ providedIn: "root" })
export class TauriApiService {
  getWorkspaceTree(): Promise<WorkspaceTree> {
    return invoke<WorkspaceTree>("get_workspace_tree");
  }

  createFolder(input: {
    parent_id: string | null;
    name: string;
    color: string | null;
  }): Promise<FolderRecord> {
    return invoke<FolderRecord>("create_folder", { input });
  }

  updateFolder(input: {
    id: string;
    parent_id: string | null;
    name: string;
    color: string | null;
  }): Promise<FolderRecord> {
    return invoke<FolderRecord>("update_folder", { input });
  }

  deleteFolder(folderId: string): Promise<void> {
    return invoke<void>("delete_folder", { folderId });
  }

  saveConnection(input: SaveConnectionInput): Promise<ConnectionProfile> {
    return invoke<ConnectionProfile>("save_connection", { input });
  }

  deleteConnection(connectionId: string): Promise<void> {
    return invoke<void>("delete_connection", { connectionId });
  }

  getEngineCapabilities(engine: EngineKind): Promise<DriverCapabilities> {
    return invoke<DriverCapabilities>("get_engine_capabilities", { engine });
  }

  detectFirebirdClient(customPath?: string | null): Promise<FirebirdClientDetection> {
    return invoke<FirebirdClientDetection>("detect_firebird_client", {
      customPath: customPath || null,
    });
  }

  pickLocalFile(
    title: string,
    filterName: string,
    extensions: string[],
  ): Promise<string | null> {
    return invoke<string | null>("pick_local_file", {
      title,
      filterName,
      extensions,
    });
  }

  detectHostDatabases(host: string, customPort?: number | null): Promise<DetectedService[]> {
    return invoke<DetectedService[]>("detect_host_databases", {
      host,
      customPort: customPort ?? null,
    });
  }

  listServerDatabases(input: SaveConnectionInput): Promise<string[]> {
    return invoke<string[]>("list_server_databases", { input });
  }

  testConnectionById(connectionId: string): Promise<ConnectionTestResult> {
    return invoke<ConnectionTestResult>("test_connection_by_id", { connectionId });
  }

  testConnectionInput(input: SaveConnectionInput): Promise<ConnectionTestResult> {
    return invoke<ConnectionTestResult>("test_connection_input", { input });
  }

  connectDatabase(connectionId: string): Promise<ConnectionTestResult> {
    return invoke<ConnectionTestResult>("connect_database", { connectionId });
  }

  disconnectDatabase(connectionId: string): Promise<void> {
    return invoke<void>("disconnect_database", { connectionId });
  }

  setAppZoom(scale: number): Promise<void> {
    return invoke<void>("set_app_zoom", { scale });
  }

  openTabSession(tabId: string, connectionId: string): Promise<string> {
    return invoke<string>("open_tab_session", { tabId, connectionId });
  }

  closeTabSession(tabId: string): Promise<void> {
    return invoke<void>("close_tab_session", { tabId });
  }

  executeTabQuery(
    tabId: string,
    connectionId: string,
    sql: string,
    pageSize = 200,
  ): Promise<QueryResultPage> {
    return invoke<QueryResultPage>("execute_tab_query", {
      tabId,
      connectionId,
      sql,
      pageSize,
    });
  }

  fetchResultPage(
    tabId: string,
    executionId: string,
    offset: number,
    limit: number,
  ): Promise<QueryResultPage> {
    return invoke<QueryResultPage>("fetch_result_page", {
      tabId,
      executionId,
      offset,
      limit,
    });
  }

  listQueryHistory(connectionId: string, limit = 40): Promise<QueryHistoryRecord[]> {
    return invoke<QueryHistoryRecord[]>("list_query_history", { connectionId, limit });
  }

  listTables(connectionId: string): Promise<TableSummary[]> {
    return invoke<TableSummary[]>("list_tables", { connectionId });
  }

  listColumns(
    connectionId: string,
    schema: string | null,
    table: string,
  ): Promise<ColumnSchema[]> {
    return invoke<ColumnSchema[]>("list_columns", { connectionId, schema, table });
  }

  listProcedures(connectionId: string): Promise<ProcedureSummary[]> {
    return invoke<ProcedureSummary[]>("list_procedures", { connectionId });
  }

  listTriggers(connectionId: string, table?: string | null): Promise<TriggerSummary[]> {
    return invoke<TriggerSummary[]>("list_triggers", {
      connectionId,
      table: table ?? null,
    });
  }

  listTableDependencies(
    connectionId: string,
    schema: string | null,
    table: string,
  ): Promise<TableDependency[]> {
    return invoke<TableDependency[]>("list_table_dependencies", {
      connectionId,
      schema,
      table,
    });
  }

  analyzeSqlOffline(engine: EngineKind, sql: string): Promise<AnalysisReport> {
    return invoke<AnalysisReport>("analyze_sql_offline", { engine, sql });
  }

  analyzeSqlOnline(
    tabId: string,
    connectionId: string,
    sql: string,
  ): Promise<AnalysisReport> {
    return invoke<AnalysisReport>("analyze_sql_online", { tabId, connectionId, sql });
  }

  fetchHealthSnapshot(connectionId: string): Promise<HealthSnapshot> {
    return invoke<HealthSnapshot>("fetch_health_snapshot", { connectionId });
  }

  killDatabaseSession(connectionId: string, target: KillTargetRequest): Promise<string> {
    return invoke<string>("kill_database_session", { connectionId, target });
  }

  listKillAudit(connectionId: string, limit = 50): Promise<KillAuditRecord[]> {
    return invoke<KillAuditRecord[]>("list_kill_audit", { connectionId, limit });
  }
}
