use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use native_tls::TlsConnector;
use postgres_native_tls::MakeTlsConnector;
use tokio_postgres::types::{FromSql, Type};
use tokio_postgres::{Client, Config, NoTls, Row, SimpleQueryMessage};
use uuid::Uuid;

use crate::core::adapter::DatabaseAdapter;
use crate::core::types::{
    CellValue, ColumnMeta, ColumnSchema, KillAction, KillSafetyGuard, KillTargetRequest,
    PrepareInspectResult, ProcedureSummary, QueryExecutionData, SessionInfo, TableDependency,
    TableSummary, TriggerSummary,
};
use crate::error::{AppError, AppResult};
use crate::storage::sqlite::{EngineKind, ResolvedConnectionConfig};

/// Wrapper genérico para ler qualquer tipo PostgreSQL não mapeado explicitamente
/// (ex.: NUMERIC, ENUMs, CIDR, INET, INTERVAL) sem falhar na deserialização.
struct RawPgBytes(Option<Vec<u8>>);

impl<'a> FromSql<'a> for RawPgBytes {
    fn from_sql(_ty: &Type, raw: &'a [u8]) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(RawPgBytes(Some(raw.to_vec())))
    }

    fn from_sql_null(_ty: &Type) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(RawPgBytes(None))
    }

    fn accepts(_ty: &Type) -> bool {
        true
    }
}

pub struct PostgresAdapter {
    client: Client,
    connection_task: tokio::sync::Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl PostgresAdapter {
    pub async fn connect(cfg: &ResolvedConnectionConfig) -> AppResult<Self> {
        let mut pg_cfg = Config::new();
        pg_cfg
            .host(&cfg.profile.host)
            .port(cfg.profile.port)
            .dbname(&cfg.profile.database_name)
            .user(&cfg.profile.username)
            .application_name("MultiDatabase Studio")
            .keepalives(true)
            .keepalives_idle(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(
                cfg.profile.extra_options.connect_timeout_secs.unwrap_or(10),
            ));

        if !cfg.password.is_empty() {
            pg_cfg.password(cfg.password.as_str());
        }

        let ssl_mode = cfg.profile.ssl_mode.to_lowercase();
        let (client, handle) = if ssl_mode == "disable" {
            let (client, connection) = pg_cfg
                .connect(NoTls)
                .await
                .map_err(|e| AppError::Connection(format!("PostgreSQL: {e}")))?;
            let handle = tokio::spawn(async move {
                let _ = connection.await;
            });
            (client, handle)
        } else {
            let mut tls_builder = TlsConnector::builder();
            if let Some(ca_path) = cfg
                .profile
                .extra_options
                .ssl_ca_cert_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let pem = std::fs::read(ca_path).map_err(|e| {
                    AppError::Connection(format!("Certificado CA '{ca_path}': {e}"))
                })?;
                let cert = native_tls::Certificate::from_pem(&pem).map_err(|e| {
                    AppError::Connection(format!("Certificado CA PEM inválido: {e}"))
                })?;
                tls_builder.add_root_certificate(cert);
            }
            if cfg
                .profile
                .extra_options
                .trust_server_certificate
                .unwrap_or(ssl_mode != "verify-full")
            {
                tls_builder.danger_accept_invalid_certs(true);
                tls_builder.danger_accept_invalid_hostnames(true);
            }
            let connector = tls_builder
                .build()
                .map_err(|e| AppError::Connection(format!("TLS PostgreSQL: {e}")))?;
            let tls = MakeTlsConnector::new(connector);

            match pg_cfg.connect(tls).await {
                Ok((client, connection)) => {
                    let handle = tokio::spawn(async move {
                        let _ = connection.await;
                    });
                    (client, handle)
                }
                Err(tls_err) if ssl_mode == "prefer" => {
                    // Fallback para conexão sem TLS quando ssl_mode = prefer
                    let (client, connection) = pg_cfg
                        .connect(NoTls)
                        .await
                        .map_err(|_| AppError::Connection(format!("PostgreSQL: {tls_err}")))?;
                    let handle = tokio::spawn(async move {
                        let _ = connection.await;
                    });
                    (client, handle)
                }
                Err(e) => return Err(AppError::Connection(format!("PostgreSQL: {e}"))),
            }
        };

        Ok(Self {
            client,
            connection_task: tokio::sync::Mutex::new(Some(handle)),
        })
    }

    fn extract_cell(row: &Row, idx: usize) -> CellValue {
        let col_type = row.columns()[idx].type_();

        match *col_type {
            Type::BOOL => match row.try_get::<_, Option<bool>>(idx) {
                Ok(Some(v)) => CellValue::Bool(v),
                Ok(None) => CellValue::Null,
                Err(_) => CellValue::Null,
            },
            Type::INT2 => match row.try_get::<_, Option<i16>>(idx) {
                Ok(Some(v)) => CellValue::Number(v.to_string()),
                _ => CellValue::Null,
            },
            Type::INT4 => match row.try_get::<_, Option<i32>>(idx) {
                Ok(Some(v)) => CellValue::Number(v.to_string()),
                _ => CellValue::Null,
            },
            Type::INT8 => match row.try_get::<_, Option<i64>>(idx) {
                Ok(Some(v)) => CellValue::Number(v.to_string()),
                _ => CellValue::Null,
            },
            Type::FLOAT4 => match row.try_get::<_, Option<f32>>(idx) {
                Ok(Some(v)) => CellValue::Number(v.to_string()),
                _ => CellValue::Null,
            },
            Type::FLOAT8 => match row.try_get::<_, Option<f64>>(idx) {
                Ok(Some(v)) => CellValue::Number(v.to_string()),
                _ => CellValue::Null,
            },
            Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN => {
                match row.try_get::<_, Option<String>>(idx) {
                    Ok(Some(v)) => CellValue::Text(v),
                    _ => CellValue::Null,
                }
            }
            Type::UUID => match row.try_get::<_, Option<Uuid>>(idx) {
                Ok(Some(v)) => CellValue::Text(v.to_string()),
                _ => CellValue::Null,
            },
            Type::JSON | Type::JSONB => match row.try_get::<_, Option<serde_json::Value>>(idx) {
                Ok(Some(v)) => CellValue::Json(v.to_string()),
                _ => CellValue::Null,
            },
            Type::TIMESTAMP => match row.try_get::<_, Option<NaiveDateTime>>(idx) {
                Ok(Some(v)) => CellValue::DateTime(v.format("%Y-%m-%d %H:%M:%S%.f").to_string()),
                _ => CellValue::Null,
            },
            Type::TIMESTAMPTZ => match row.try_get::<_, Option<chrono::DateTime<chrono::Utc>>>(idx) {
                Ok(Some(v)) => CellValue::DateTime(v.to_rfc3339()),
                _ => CellValue::Null,
            },
            Type::DATE => match row.try_get::<_, Option<NaiveDate>>(idx) {
                Ok(Some(v)) => CellValue::DateTime(v.format("%Y-%m-%d").to_string()),
                _ => CellValue::Null,
            },
            Type::TIME => match row.try_get::<_, Option<NaiveTime>>(idx) {
                Ok(Some(v)) => CellValue::DateTime(v.format("%H:%M:%S%.f").to_string()),
                _ => CellValue::Null,
            },
            Type::BYTEA => match row.try_get::<_, Option<Vec<u8>>>(idx) {
                Ok(Some(v)) => CellValue::from_bytes(&v),
                _ => CellValue::Null,
            },
            _ => match row.try_get::<_, RawPgBytes>(idx) {
                Ok(RawPgBytes(Some(bytes))) => match String::from_utf8(bytes.clone()) {
                    Ok(s) => CellValue::Text(s),
                    Err(_) => CellValue::from_bytes(&bytes),
                },
                _ => CellValue::Null,
            },
        }
    }
}

#[async_trait]
impl DatabaseAdapter for PostgresAdapter {
    fn engine(&self) -> EngineKind {
        EngineKind::Postgres
    }

    async fn ping(&self) -> AppResult<u64> {
        let start = Instant::now();
        self.client
            .simple_query("SELECT 1")
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(start.elapsed().as_millis() as u64)
    }

    async fn server_version(&self) -> AppResult<String> {
        let row = self
            .client
            .query_one("SELECT version()", &[])
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(row.get::<_, String>(0))
    }

    async fn current_session_id(&self) -> AppResult<String> {
        let row = self
            .client
            .query_one("SELECT pg_backend_pid()", &[])
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(row.get::<_, i32>(0).to_string())
    }

    async fn execute_query(&self, sql: &str) -> AppResult<QueryExecutionData> {
        let start = Instant::now();

        // Tenta protocolo estendido primeiro para preservar metadados de tipos de colunas
        match self.client.prepare(sql).await {
            Ok(stmt) => {
                if stmt.columns().is_empty() {
                    let affected = self
                        .client
                        .execute(&stmt, &[])
                        .await
                        .map_err(|e| AppError::Database(format_pg_error(&e)))?;
                    Ok(QueryExecutionData {
                        columns: vec![],
                        rows: vec![],
                        affected_rows: Some(affected),
                        duration_ms: start.elapsed().as_millis() as u64,
                        message: format!("Comando executado com sucesso. {affected} linha(s) afetada(s)."),
                    })
                } else {
                    let columns: Vec<ColumnMeta> = stmt
                        .columns()
                        .iter()
                        .map(|c| ColumnMeta {
                            name: c.name().to_string(),
                            data_type: c.type_().name().to_string(),
                        })
                        .collect();

                    let rows_raw = self
                        .client
                        .query(&stmt, &[])
                        .await
                        .map_err(|e| AppError::Database(format_pg_error(&e)))?;

                    let rows = rows_raw
                        .iter()
                        .map(|r| {
                            (0..columns.len())
                                .map(|idx| Self::extract_cell(r, idx))
                                .collect()
                        })
                        .collect::<Vec<Vec<CellValue>>>();

                    let count = rows.len();
                    Ok(QueryExecutionData {
                        columns,
                        rows,
                        affected_rows: None,
                        duration_ms: start.elapsed().as_millis() as u64,
                        message: format!("{count} linha(s) retornada(s)."),
                    })
                }
            }
            Err(prep_err) => {
                // Fallback para scripts multi-statement ou comandos que não suportam PREPARE (ex.: VACUUM, transações em lote)
                let msg_lower = prep_err.to_string().to_lowercase();
                if msg_lower.contains("multiple commands") || msg_lower.contains("cannot be prepared") {
                    let msgs = self
                        .client
                        .simple_query(sql)
                        .await
                        .map_err(|e| AppError::Database(format_pg_error(&e)))?;

                    let mut columns = Vec::new();
                    let mut rows = Vec::new();
                    let mut affected = None;

                    for m in msgs {
                        match m {
                            SimpleQueryMessage::Row(r) => {
                                if columns.is_empty() {
                                    columns = r
                                        .columns()
                                        .iter()
                                        .map(|c| ColumnMeta {
                                            name: c.name().to_string(),
                                            data_type: "text".into(),
                                        })
                                        .collect();
                                }
                                let vals = (0..r.len())
                                    .map(|i| match r.get(i) {
                                        Some(s) => CellValue::Text(s.to_string()),
                                        None => CellValue::Null,
                                    })
                                    .collect();
                                rows.push(vals);
                            }
                            SimpleQueryMessage::CommandComplete(n) => {
                                affected = Some(n);
                            }
                            _ => {}
                        }
                    }

                    Ok(QueryExecutionData {
                        message: if rows.is_empty() {
                            format!(
                                "Script executado com sucesso. {} linha(s) afetada(s).",
                                affected.unwrap_or(0)
                            )
                        } else {
                            format!("{} linha(s) retornada(s).", rows.len())
                        },
                        columns,
                        rows,
                        affected_rows: affected,
                        duration_ms: start.elapsed().as_millis() as u64,
                    })
                } else {
                    Err(AppError::Database(format_pg_error(&prep_err)))
                }
            }
        }
    }

    async fn prepare_and_plan(&self, sql: &str) -> AppResult<PrepareInspectResult> {
        match self.client.prepare(sql).await {
            Ok(stmt) => {
                let result_columns = stmt
                    .columns()
                    .iter()
                    .map(|c| ColumnMeta {
                        name: c.name().to_string(),
                        data_type: c.type_().name().to_string(),
                    })
                    .collect();

                // Gera EXPLAIN sem ANALYZE (não executa a query) apenas para DML/SELECT
                let trimmed = sql.trim().trim_end_matches(';');
                let upper = trimmed.to_uppercase();
                let can_explain = upper.starts_with("SELECT")
                    || upper.starts_with("WITH")
                    || upper.starts_with("UPDATE")
                    || upper.starts_with("DELETE")
                    || upper.starts_with("INSERT");

                let plan_text = if can_explain {
                    let explain_sql = format!("EXPLAIN (FORMAT TEXT) {trimmed}");
                    match self.client.query(&explain_sql, &[]).await {
                        Ok(rows) => Some(
                            rows.iter()
                                .filter_map(|r| r.try_get::<_, String>(0).ok())
                                .collect::<Vec<_>>()
                                .join("\n"),
                        ),
                        Err(_) => None,
                    }
                } else {
                    None
                };

                Ok(PrepareInspectResult {
                    valid: true,
                    plan_text,
                    error_code: None,
                    error_message: None,
                    result_columns,
                    table_hints: vec![],
                })
            }
            Err(e) => {
                let code = e.code().map(|c| c.code().to_string());
                Ok(PrepareInspectResult {
                    valid: false,
                    plan_text: None,
                    error_code: code,
                    error_message: Some(format_pg_error(&e)),
                    result_columns: vec![],
                    table_hints: vec![],
                })
            }
        }
    }

    async fn list_tables(&self) -> AppResult<Vec<TableSummary>> {
        let rows = self
            .client
            .query(
                "SELECT table_schema, table_name, table_type
                 FROM information_schema.tables
                 WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
                 ORDER BY table_schema, table_name",
                &[],
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|r| TableSummary {
                schema: Some(r.get(0)),
                name: r.get(1),
                table_type: r.get(2),
            })
            .collect())
    }

    async fn list_columns(&self, schema: Option<&str>, table: &str) -> AppResult<Vec<ColumnSchema>> {
        let schema_name = schema.unwrap_or("public");
        let rows = self
            .client
            .query(
                "SELECT c.column_name, c.data_type, (c.is_nullable = 'YES') AS nullable,
                        EXISTS (
                            SELECT 1 FROM information_schema.table_constraints tc
                            JOIN information_schema.key_column_usage kcu
                              ON tc.constraint_name = kcu.constraint_name
                             AND tc.table_schema = kcu.table_schema
                            WHERE tc.constraint_type = 'PRIMARY KEY'
                              AND tc.table_schema = c.table_schema
                              AND tc.table_name = c.table_name
                              AND kcu.column_name = c.column_name
                        ) AS is_pk
                 FROM information_schema.columns c
                 WHERE c.table_schema = $1 AND c.table_name = $2
                 ORDER BY c.ordinal_position",
                &[&schema_name, &table],
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|r| ColumnSchema {
                name: r.get(0),
                data_type: r.get(1),
                nullable: r.get(2),
                is_primary_key: r.get(3),
            })
            .collect())
    }

    async fn list_procedures(&self) -> AppResult<Vec<ProcedureSummary>> {
        let rows = self
            .client
            .query(
                "SELECT n.nspname,
                        p.proname,
                        CASE p.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END AS routine_type,
                        CASE WHEN p.prokind IN ('f', 'p') THEN pg_get_functiondef(p.oid) ELSE NULL END AS src
                 FROM pg_proc p
                 JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
                   AND p.prokind IN ('f', 'p')
                 ORDER BY n.nspname, p.proname",
                &[],
            )
            .await
            .map_err(|e| AppError::Database(format_pg_error(&e)))?;

        Ok(rows
            .into_iter()
            .map(|r| ProcedureSummary {
                schema: Some(r.get(0)),
                name: r.get(1),
                routine_type: r.get(2),
                source: r.get(3),
            })
            .collect())
    }

    async fn list_triggers(&self, table: Option<&str>) -> AppResult<Vec<TriggerSummary>> {
        let rows = if let Some(tbl) = table {
            self.client
                .query(
                    "SELECT n.nspname,
                            t.tgname,
                            c.relname,
                            pg_get_triggerdef(t.oid),
                            (t.tgenabled <> 'D') AS is_active
                     FROM pg_trigger t
                     JOIN pg_class c ON c.oid = t.tgrelid
                     JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE NOT t.tgisinternal
                       AND c.relname = $1
                     ORDER BY t.tgname",
                    &[&tbl],
                )
                .await
        } else {
            self.client
                .query(
                    "SELECT n.nspname,
                            t.tgname,
                            c.relname,
                            pg_get_triggerdef(t.oid),
                            (t.tgenabled <> 'D') AS is_active
                     FROM pg_trigger t
                     JOIN pg_class c ON c.oid = t.tgrelid
                     JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE NOT t.tgisinternal
                       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                     ORDER BY c.relname, t.tgname",
                    &[],
                )
                .await
        }
        .map_err(|e| AppError::Database(format_pg_error(&e)))?;

        Ok(rows
            .into_iter()
            .map(|r| {
                let def: String = r.get(3);
                TriggerSummary {
                    schema: Some(r.get(0)),
                    name: r.get(1),
                    table_name: r.get(2),
                    timing_event: extract_pg_trigger_timing(&def),
                    is_active: r.get(4),
                    source: Some(def),
                }
            })
            .collect())
    }

    async fn list_table_dependencies(
        &self,
        schema: Option<&str>,
        table: &str,
    ) -> AppResult<Vec<TableDependency>> {
        let schema_name = schema.unwrap_or("public");
        let mut deps = Vec::new();

        // FKs de saída
        if let Ok(rows) = self
            .client
            .query(
                "SELECT con.conname,
                        nsp_ref.nspname || '.' || cls_ref.relname
                 FROM pg_constraint con
                 JOIN pg_class cls ON cls.oid = con.conrelid
                 JOIN pg_namespace nsp ON nsp.oid = cls.relnamespace
                 JOIN pg_class cls_ref ON cls_ref.oid = con.confrelid
                 JOIN pg_namespace nsp_ref ON nsp_ref.oid = cls_ref.relnamespace
                 WHERE con.contype = 'f'
                   AND nsp.nspname = $1 AND cls.relname = $2
                 ORDER BY 2, 1",
                &[&schema_name, &table],
            )
            .await
        {
            for r in rows {
                deps.push(TableDependency {
                    direction: "references".into(),
                    object_type: "TABLE (FK)".into(),
                    object_name: r.get(1),
                    detail: format!("Foreign Key: {}", r.get::<_, String>(0)),
                });
            }
        }

        // FKs de entrada
        if let Ok(rows) = self
            .client
            .query(
                "SELECT con.conname,
                        nsp.nspname || '.' || cls.relname
                 FROM pg_constraint con
                 JOIN pg_class cls ON cls.oid = con.conrelid
                 JOIN pg_namespace nsp ON nsp.oid = cls.relnamespace
                 JOIN pg_class cls_ref ON cls_ref.oid = con.confrelid
                 JOIN pg_namespace nsp_ref ON nsp_ref.oid = cls_ref.relnamespace
                 WHERE con.contype = 'f'
                   AND nsp_ref.nspname = $1 AND cls_ref.relname = $2
                 ORDER BY 2, 1",
                &[&schema_name, &table],
            )
            .await
        {
            for r in rows {
                deps.push(TableDependency {
                    direction: "referenced_by".into(),
                    object_type: "TABLE (FK)".into(),
                    object_name: r.get(1),
                    detail: format!("Referenciada via FK: {}", r.get::<_, String>(0)),
                });
            }
        }

        // Views dependentes
        if let Ok(rows) = self
            .client
            .query(
                "SELECT DISTINCT dep_nsp.nspname || '.' || dep_cls.relname
                 FROM pg_depend d
                 JOIN pg_rewrite rw ON rw.oid = d.objid
                 JOIN pg_class dep_cls ON dep_cls.oid = rw.ev_class
                 JOIN pg_namespace dep_nsp ON dep_nsp.oid = dep_cls.relnamespace
                 JOIN pg_class tgt_cls ON tgt_cls.oid = d.refobjid
                 JOIN pg_namespace tgt_nsp ON tgt_nsp.oid = tgt_cls.relnamespace
                 WHERE dep_cls.relkind IN ('v', 'm')
                   AND tgt_nsp.nspname = $1 AND tgt_cls.relname = $2
                   AND dep_cls.oid <> tgt_cls.oid
                 ORDER BY 1",
                &[&schema_name, &table],
            )
            .await
        {
            for r in rows {
                deps.push(TableDependency {
                    direction: "referenced_by".into(),
                    object_type: "VIEW".into(),
                    object_name: r.get(0),
                    detail: "View depende desta tabela".into(),
                });
            }
        }

        Ok(deps)
    }

    async fn list_active_sessions(&self) -> AppResult<Vec<SessionInfo>> {
        let self_pid = self.current_session_id().await?;
        let rows = self
            .client
            .query(
                "SELECT pid,
                        COALESCE(usename, '') AS usename,
                        datname,
                        COALESCE(host(client_addr), 'local') AS client_addr,
                        COALESCE(application_name, '') AS application_name,
                        state,
                        EXTRACT(EPOCH FROM (clock_timestamp() - COALESCE(query_start, backend_start)))::bigint AS duration_secs,
                        COALESCE(wait_event_type || ':' || wait_event, '') AS wait_event,
                        query,
                        backend_type
                 FROM pg_stat_activity
                 ORDER BY (state = 'active') DESC, duration_secs DESC NULLS LAST",
                &[],
            )
            .await
            .map_err(|e| AppError::Database(format_pg_error(&e)))?;

        Ok(rows
            .into_iter()
            .map(|r| {
                let pid: i32 = r.get(0);
                let sid = pid.to_string();
                let username: String = r.get(1);
                let raw_state: Option<String> = r.get(5);
                let backend_type: Option<String> = r.get(9);
                let is_self = sid == self_pid;
                let is_system = match backend_type.as_deref() {
                    Some(bt) => bt != "client backend",
                    // Sem permissão pg_read_all_stats, workers internos do PG vêm sem usename e sem backend_type
                    None => username.is_empty(),
                };
                let state = match raw_state {
                    Some(s) if !s.is_empty() => s,
                    _ if is_system => "system".into(),
                    _ => "restrito".into(),
                };
                let wait: String = r.get(7);

                SessionInfo {
                    session_id: sid,
                    statement_id: None,
                    username,
                    database_name: r.get(2),
                    client_addr: Some(r.get(3)),
                    application_name: Some(r.get(4)),
                    state,
                    duration_secs: r.get(6),
                    wait_event: if wait.is_empty() { None } else { Some(wait) },
                    current_query: r.get(8),
                    is_self,
                    is_system,
                    can_cancel_query: !is_self && !is_system,
                    can_terminate: !is_self && !is_system,
                }
            })
            .collect())
    }

    async fn kill_session(&self, target: &KillTargetRequest) -> AppResult<String> {
        let self_pid = self.current_session_id().await?;
        let sessions = self.list_active_sessions().await.ok();
        let known = sessions
            .as_ref()
            .and_then(|list| list.iter().find(|s| s.session_id == target.session_id));

        let pid = KillSafetyGuard::validate(EngineKind::Postgres, &self_pid, target, known)? as i32;

        let (sql, label) = match target.action {
            KillAction::CancelQuery => ("SELECT pg_cancel_backend($1)", "Cancelamento de query"),
            KillAction::TerminateSession => {
                ("SELECT pg_terminate_backend($1)", "Encerramento de sessão")
            }
        };

        let row = self
            .client
            .query_one(sql, &[&pid])
            .await
            .map_err(|e| AppError::Database(format_pg_error(&e)))?;

        let ok: bool = row.get(0);
        if ok {
            Ok(format!("{label} enviado com sucesso para PID {pid}."))
        } else {
            Err(AppError::Database(format!(
                "O PostgreSQL retornou falso ao tentar executar {label} no PID {pid} (sessão já encerrada ou sem permissão)."
            )))
        }
    }

    async fn close(&self) -> AppResult<()> {
        if let Some(handle) = self.connection_task.lock().await.take() {
            handle.abort();
        }
        Ok(())
    }
}

fn extract_pg_trigger_timing(def: &str) -> String {
    let upper = def.to_uppercase();
    for marker in ["BEFORE ", "AFTER ", "INSTEAD OF "] {
        if let Some(pos) = upper.find(marker) {
            let tail = &def[pos..];
            if let Some(on_pos) = tail.to_uppercase().find(" ON ") {
                return tail[..on_pos].trim().to_string();
            }
        }
    }
    "TRIGGER".into()
}

fn format_pg_error(err: &tokio_postgres::Error) -> String {
    if let Some(db_err) = err.as_db_error() {
        let mut msg = format!("[{}] {}", db_err.code().code(), db_err.message());
        if let Some(detail) = db_err.detail() {
            msg.push_str(&format!(" | Detalhe: {detail}"));
        }
        if let Some(hint) = db_err.hint() {
            msg.push_str(&format!(" | Dica: {hint}"));
        }
        msg
    } else {
        err.to_string()
    }
}
