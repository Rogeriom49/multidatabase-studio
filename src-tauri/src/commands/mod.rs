use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::State;
use zeroize::Zeroizing;

use crate::analyzer::{analyze_hybrid, analyze_offline, AnalysisReport};
use crate::core::adapter::AdapterRegistry;
use crate::core::capabilities::DriverCapabilities;
use crate::core::types::{
    ColumnSchema, KillTargetRequest, ProcedureSummary, QueryResultPage, SessionInfo,
    TableDependency, TableSummary, TriggerSummary,
};
use crate::drivers::firebird::resolve_fbclient_path;
use crate::error::{explain_native_error, AppError, AppResult, FriendlyDbError};
use crate::file_dialog;
use crate::port_probe::{probe_host_databases, DetectedService};
use crate::session::manager::SessionManager;
use crate::storage::sqlite::{
    ConnectionProfile, CreateFolderInput, EngineKind, FolderRecord, KillAuditRecord, LocalStorage,
    QueryHistoryRecord, ResolvedConnectionConfig, SaveConnectionInput, UpdateFolderInput,
    WorkspaceTree,
};

pub struct AppState {
    pub storage: LocalStorage,
    pub sessions: SessionManager,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionTestResult {
    pub success: bool,
    pub latency_ms: Option<u64>,
    pub server_version: Option<String>,
    pub error: Option<FriendlyDbError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthSnapshot {
    pub connection_id: String,
    pub server_version: String,
    pub self_session_id: String,
    pub latency_ms: u64,
    pub capabilities: DriverCapabilities,
    pub sessions: Vec<SessionInfo>,
    pub active_count: usize,
    pub total_count: usize,
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FirebirdClientDetection {
    pub detected_path: String,
    pub exists_on_disk: bool,
}

#[tauri::command]
pub fn get_workspace_tree(state: State<'_, AppState>) -> AppResult<WorkspaceTree> {
    state.storage.get_workspace_tree()
}

#[tauri::command]
pub fn create_folder(
    state: State<'_, AppState>,
    input: CreateFolderInput,
) -> AppResult<FolderRecord> {
    state.storage.create_folder(input)
}

#[tauri::command]
pub fn update_folder(
    state: State<'_, AppState>,
    input: UpdateFolderInput,
) -> AppResult<FolderRecord> {
    state.storage.update_folder(input)
}

#[tauri::command]
pub fn delete_folder(state: State<'_, AppState>, folder_id: String) -> AppResult<()> {
    state.storage.delete_folder(&folder_id)
}

#[tauri::command]
pub async fn save_connection(
    state: State<'_, AppState>,
    input: SaveConnectionInput,
) -> AppResult<ConnectionProfile> {
    let saved = state.storage.save_connection(input)?;
    // Fecha sessões antigas para refletir novas credenciais/host
    state.sessions.invalidate_connection(&saved.id).await;
    Ok(saved)
}

#[tauri::command]
pub async fn delete_connection(
    state: State<'_, AppState>,
    connection_id: String,
) -> AppResult<()> {
    state.sessions.invalidate_connection(&connection_id).await;
    state.storage.delete_connection(&connection_id)
}

#[tauri::command]
pub fn get_engine_capabilities(engine: EngineKind) -> DriverCapabilities {
    DriverCapabilities::for_engine(engine)
}

#[tauri::command]
pub fn detect_firebird_client(custom_path: Option<String>) -> FirebirdClientDetection {
    match resolve_fbclient_path(custom_path.as_deref()) {
        Ok(p) => {
            let exists = p.exists();
            FirebirdClientDetection {
                detected_path: p.to_string_lossy().to_string(),
                exists_on_disk: exists,
            }
        }
        Err(e) => FirebirdClientDetection {
            detected_path: e.to_string(),
            exists_on_disk: false,
        },
    }
}

#[tauri::command]
pub async fn pick_local_file(
    title: String,
    filter_name: String,
    extensions: Vec<String>,
) -> AppResult<Option<String>> {
    file_dialog::pick_local_file(title, filter_name, extensions).await
}

#[tauri::command]
pub async fn detect_host_databases(
    host: String,
    custom_port: Option<u16>,
) -> AppResult<Vec<DetectedService>> {
    probe_host_databases(&host, custom_port).await
}

/// Descobre os bancos de dados existentes no servidor (PostgreSQL, MySQL/MariaDB, SQL Server)
/// usando host/porta/credenciais já preenchidos no formulário de conexão.
#[tauri::command]
pub async fn list_server_databases(
    state: State<'_, AppState>,
    input: SaveConnectionInput,
) -> AppResult<Vec<String>> {
    if input.host.trim().is_empty() {
        return Err(AppError::Validation(
            "Informe o Host / IP antes de buscar bancos no servidor.".into(),
        ));
    }

    let password = match (&input.password, &input.id) {
        (Some(pw), _) => Zeroizing::new(pw.clone()),
        (None, Some(existing_id)) if !existing_id.trim().is_empty() => {
            state.storage.resolve_connection(existing_id)?.password
        }
        _ => Zeroizing::new(String::new()),
    };

    let ssh_secret = match (&input.ssh_secret, &input.id) {
        (Some(pw), _) => Zeroizing::new(pw.clone()),
        (None, Some(existing_id)) if !existing_id.trim().is_empty() => {
            state.storage.resolve_connection(existing_id)?.ssh_secret
        }
        _ => Zeroizing::new(String::new()),
    };

    let default_admin_db = match input.engine {
        EngineKind::Postgres => "postgres".to_string(),
        EngineKind::Mssql => "master".to_string(),
        EngineKind::Mysql => "information_schema".to_string(),
        EngineKind::Firebird => {
            return Err(AppError::Unsupported(
                "No Firebird utilize o botão 'Procurar .FDB' para selecionar o arquivo de banco de dados."
                    .into(),
            ));
        }
    };

    let cfg = ResolvedConnectionConfig {
        profile: ConnectionProfile {
            id: input.id.unwrap_or_else(|| "discover-dbs".into()),
            folder_id: input.folder_id,
            name: input.name,
            engine: input.engine,
            environment_tag: input.environment_tag,
            host: input.host.trim().to_string(),
            port: input.port,
            database_name: default_admin_db,
            username: input.username.trim().to_string(),
            has_password: !password.is_empty(),
            has_ssh_secret: !ssh_secret.is_empty(),
            ssl_mode: input.ssl_mode,
            extra_options: input.extra_options,
            created_at: String::new(),
            updated_at: String::new(),
        },
        password,
        ssh_secret,
    };

    let adapter = AdapterRegistry::connect(&cfg).await?;
    let sql = match input.engine {
        EngineKind::Postgres => {
            "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname"
        }
        EngineKind::Mysql => "SHOW DATABASES",
        EngineKind::Mssql => "SELECT name FROM sys.databases WHERE state = 0 ORDER BY name",
        EngineKind::Firebird => unreachable!(),
    };

    let exec_res = adapter.execute_query(sql).await;
    let _ = adapter.close().await;

    let data = exec_res?;
    let names = data
        .rows
        .into_iter()
        .filter_map(|row| match row.into_iter().next() {
            Some(crate::core::types::CellValue::Text(s)) => Some(s),
            _ => None,
        })
        .collect();

    Ok(names)
}

#[tauri::command]
pub async fn test_connection_by_id(
    state: State<'_, AppState>,
    connection_id: String,
) -> AppResult<ConnectionTestResult> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    Ok(run_connection_test(&cfg).await)
}

#[tauri::command]
pub async fn connect_database(
    state: State<'_, AppState>,
    connection_id: String,
) -> AppResult<ConnectionTestResult> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    match state.sessions.get_or_open_admin(&cfg).await {
        Ok(adapter) => {
            let latency = adapter.ping().await.ok();
            let version = adapter.server_version().await.ok();
            Ok(ConnectionTestResult {
                success: true,
                latency_ms: latency,
                server_version: version,
                error: None,
            })
        }
        Err(err) => Ok(ConnectionTestResult {
            success: false,
            latency_ms: None,
            server_version: None,
            error: Some(explain_native_error(
                cfg.profile.engine.as_str(),
                &err.to_string(),
                None,
            )),
        }),
    }
}

#[tauri::command]
pub async fn disconnect_database(
    state: State<'_, AppState>,
    connection_id: String,
) -> AppResult<()> {
    state.sessions.invalidate_connection(&connection_id).await;
    Ok(())
}

#[tauri::command]
pub fn set_app_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<(), String> {
    let clamped = if scale.is_finite() {
        scale.clamp(0.80, 1.40)
    } else {
        1.0
    };
    window
        .set_zoom(clamped)
        .map_err(|e| format!("Falha ao ajustar escala da interface: {e}"))
}

#[tauri::command]
pub async fn test_connection_input(
    state: State<'_, AppState>,
    input: SaveConnectionInput,
) -> AppResult<ConnectionTestResult> {
    let password = match (&input.password, &input.id) {
        (Some(pw), _) => Zeroizing::new(pw.clone()),
        (None, Some(existing_id)) if !existing_id.trim().is_empty() => {
            state.storage.resolve_connection(existing_id)?.password
        }
        _ => Zeroizing::new(String::new()),
    };
    let ssh_secret = match (&input.ssh_secret, &input.id) {
        (Some(pw), _) => Zeroizing::new(pw.clone()),
        (None, Some(existing_id)) if !existing_id.trim().is_empty() => {
            state.storage.resolve_connection(existing_id)?.ssh_secret
        }
        _ => Zeroizing::new(String::new()),
    };

    let cfg = ResolvedConnectionConfig {
        profile: ConnectionProfile {
            id: input.id.unwrap_or_else(|| "test-preview".into()),
            folder_id: input.folder_id,
            name: input.name,
            engine: input.engine,
            environment_tag: input.environment_tag,
            host: input.host,
            port: input.port,
            database_name: input.database_name,
            username: input.username,
            has_password: !password.is_empty(),
            has_ssh_secret: !ssh_secret.is_empty(),
            ssl_mode: input.ssl_mode,
            extra_options: input.extra_options,
            created_at: String::new(),
            updated_at: String::new(),
        },
        password,
        ssh_secret,
    };

    Ok(run_connection_test(&cfg).await)
}

async fn run_connection_test(cfg: &ResolvedConnectionConfig) -> ConnectionTestResult {
    match AdapterRegistry::connect(cfg).await {
        Ok(adapter) => {
            let latency = adapter.ping().await.ok();
            let version = adapter.server_version().await.ok();
            let _ = adapter.close().await;
            ConnectionTestResult {
                success: true,
                latency_ms: latency,
                server_version: version,
                error: None,
            }
        }
        Err(err) => ConnectionTestResult {
            success: false,
            latency_ms: None,
            server_version: None,
            error: Some(explain_native_error(
                cfg.profile.engine.as_str(),
                &err.to_string(),
                None,
            )),
        },
    }
}

#[tauri::command]
pub async fn open_tab_session(
    state: State<'_, AppState>,
    tab_id: String,
    connection_id: String,
) -> AppResult<String> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_tab(&tab_id, &cfg).await?;
    adapter.server_version().await
}

#[tauri::command]
pub async fn close_tab_session(state: State<'_, AppState>, tab_id: String) -> AppResult<()> {
    state.sessions.close_tab(&tab_id).await
}

#[tauri::command]
pub async fn execute_tab_query(
    state: State<'_, AppState>,
    tab_id: String,
    connection_id: String,
    sql: String,
    page_size: Option<usize>,
) -> AppResult<QueryResultPage> {
    if sql.trim().is_empty() {
        return Err(AppError::Validation("Informe uma consulta SQL para executar.".into()));
    }
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_tab(&tab_id, &cfg).await?;

    match adapter.execute_query(&sql).await {
        Ok(data) => {
            let _ = state.storage.record_query_history(
                &connection_id,
                &sql,
                data.duration_ms as i64,
                "ok",
                None,
            );
            state
                .sessions
                .store_execution_and_page(&tab_id, data, page_size.unwrap_or(200))
                .await
        }
        Err(err) => {
            let msg = err.to_string();
            let _ = state
                .storage
                .record_query_history(&connection_id, &sql, 0, "error", Some(&msg));
            let friendly = explain_native_error(cfg.profile.engine.as_str(), &msg, None);
            Err(AppError::Database(format!(
                "{} — {} | Dica: {}",
                friendly.explanation,
                friendly.raw_message,
                friendly.suggestion.unwrap_or_default()
            )))
        }
    }
}

#[tauri::command]
pub async fn fetch_result_page(
    state: State<'_, AppState>,
    tab_id: String,
    execution_id: String,
    offset: usize,
    limit: usize,
) -> AppResult<QueryResultPage> {
    state
        .sessions
        .fetch_cached_page(&tab_id, &execution_id, offset, limit)
        .await
}

#[tauri::command]
pub fn list_query_history(
    state: State<'_, AppState>,
    connection_id: String,
    limit: Option<usize>,
) -> AppResult<Vec<QueryHistoryRecord>> {
    state
        .storage
        .list_query_history(&connection_id, limit.unwrap_or(50))
}

#[tauri::command]
pub async fn list_tables(
    state: State<'_, AppState>,
    connection_id: String,
) -> AppResult<Vec<TableSummary>> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_admin(&cfg).await?;
    adapter.list_tables().await
}

#[tauri::command]
pub async fn list_columns(
    state: State<'_, AppState>,
    connection_id: String,
    schema: Option<String>,
    table: String,
) -> AppResult<Vec<ColumnSchema>> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_admin(&cfg).await?;
    adapter.list_columns(schema.as_deref(), &table).await
}

#[tauri::command]
pub async fn list_procedures(
    state: State<'_, AppState>,
    connection_id: String,
) -> AppResult<Vec<ProcedureSummary>> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_admin(&cfg).await?;
    adapter.list_procedures().await
}

#[tauri::command]
pub async fn list_triggers(
    state: State<'_, AppState>,
    connection_id: String,
    table: Option<String>,
) -> AppResult<Vec<TriggerSummary>> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_admin(&cfg).await?;
    adapter.list_triggers(table.as_deref()).await
}

#[tauri::command]
pub async fn list_table_dependencies(
    state: State<'_, AppState>,
    connection_id: String,
    schema: Option<String>,
    table: String,
) -> AppResult<Vec<TableDependency>> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_admin(&cfg).await?;
    adapter
        .list_table_dependencies(schema.as_deref(), &table)
        .await
}

#[tauri::command]
pub fn analyze_sql_offline(engine: EngineKind, sql: String) -> AnalysisReport {
    analyze_offline(engine, &sql)
}

#[tauri::command]
pub async fn analyze_sql_online(
    state: State<'_, AppState>,
    tab_id: String,
    connection_id: String,
    sql: String,
) -> AppResult<AnalysisReport> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_tab(&tab_id, &cfg).await?;
    let mut report = analyze_hybrid(adapter, &sql).await;
    if let Some(ref mut impact) = report.impact {
        if let Ok(history) = state.storage.list_query_history(&connection_id, 60) {
            impact.history_hint = crate::analyzer::impact_estimator::build_history_hint(&sql, &history);
        }
    }
    Ok(report)
}

#[tauri::command]
pub async fn fetch_health_snapshot(
    state: State<'_, AppState>,
    connection_id: String,
) -> AppResult<HealthSnapshot> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_admin(&cfg).await?;

    let latency_ms = adapter.ping().await?;
    let server_version = adapter.server_version().await.unwrap_or_else(|_| "Desconhecida".into());
    let self_session_id = adapter.current_session_id().await?;
    let sessions = adapter.list_active_sessions().await?;

    let total_count = sessions.len();
    let active_count = sessions
        .iter()
        .filter(|s| {
            let st = s.state.to_lowercase();
            st == "active" || st == "running" || st == "executing" || st == "query"
        })
        .count();

    Ok(HealthSnapshot {
        connection_id,
        server_version,
        self_session_id,
        latency_ms,
        capabilities: adapter.capabilities(),
        sessions,
        active_count,
        total_count,
        fetched_at: Utc::now().to_rfc3339(),
    })
}

#[tauri::command]
pub async fn kill_database_session(
    state: State<'_, AppState>,
    connection_id: String,
    target: KillTargetRequest,
) -> AppResult<String> {
    let cfg = state.storage.resolve_connection(&connection_id)?;
    let adapter = state.sessions.get_or_open_admin(&cfg).await?;

    let outcome = adapter.kill_session(&target).await;
    let audit_result = match &outcome {
        Ok(msg) => format!("OK: {msg}"),
        Err(err) => format!("ERROR: {err}"),
    };

    let _ = state.storage.record_kill_audit(
        &connection_id,
        &target.session_id,
        target.target_user.as_deref(),
        target.target_query.as_deref(),
        target.action.as_str(),
        &audit_result,
    );

    outcome
}

#[tauri::command]
pub fn list_kill_audit(
    state: State<'_, AppState>,
    connection_id: String,
    limit: Option<usize>,
) -> AppResult<Vec<KillAuditRecord>> {
    state
        .storage
        .list_kill_audit(&connection_id, limit.unwrap_or(50))
}
