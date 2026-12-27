use std::time::Instant;

use async_trait::async_trait;
use mysql_async::prelude::*;
use mysql_async::{OptsBuilder, Pool, PoolConstraints, PoolOpts, SslOpts, Value};

use crate::core::adapter::DatabaseAdapter;
use crate::core::types::{
    CellValue, ColumnMeta, ColumnSchema, KillAction, KillSafetyGuard, KillTargetRequest,
    PrepareInspectResult, ProcedureSummary, QueryExecutionData, SessionInfo, TableDependency,
    TableSummary, TriggerSummary,
};
use crate::error::{AppError, AppResult};
use crate::storage::sqlite::{EngineKind, ResolvedConnectionConfig};

pub struct MysqlAdapter {
    pool: Pool,
    database_name: String,
}

impl MysqlAdapter {
    pub async fn connect(cfg: &ResolvedConnectionConfig) -> AppResult<Self> {
        let mut opts = OptsBuilder::default()
            .ip_or_hostname(cfg.profile.host.clone())
            .tcp_port(cfg.profile.port)
            .db_name(Some(cfg.profile.database_name.clone()))
            .user(Some(cfg.profile.username.clone()))
            .pool_opts(PoolOpts::default().with_constraints(
                PoolConstraints::new(1, 1).expect("valid constraints"),
            ));

        if !cfg.password.is_empty() {
            opts = opts.pass(Some(cfg.password.as_str().to_string()));
        }

        let ssl_mode = cfg.profile.ssl_mode.to_lowercase();
        if ssl_mode != "disable" && ssl_mode != "prefer" {
            let mut ssl_opts = SslOpts::default();
            if let Some(ca_path) = cfg
                .profile
                .extra_options
                .ssl_ca_cert_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                ssl_opts = ssl_opts.with_root_certs(vec![std::path::PathBuf::from(ca_path).into()]);
            }
            if cfg
                .profile
                .extra_options
                .trust_server_certificate
                .unwrap_or(ssl_mode != "verify-full")
            {
                ssl_opts = ssl_opts
                    .with_danger_accept_invalid_certs(true)
                    .with_danger_skip_domain_validation(true);
            }
            opts = opts.ssl_opts(ssl_opts);
        }

        let pool = Pool::new(opts);
        // Valida conexão imediata
        let mut conn = pool
            .get_conn()
            .await
            .map_err(|e| AppError::Connection(format!("MySQL/MariaDB: {e}")))?;
        let _: Option<i32> = conn
            .query_first("SELECT 1")
            .await
            .map_err(|e| AppError::Connection(format!("MySQL/MariaDB ping: {e}")))?;
        drop(conn);

        Ok(Self {
            pool,
            database_name: cfg.profile.database_name.clone(),
        })
    }

    fn value_to_cell(val: Value) -> CellValue {
        match val {
            Value::NULL => CellValue::Null,
            Value::Int(v) => CellValue::Number(v.to_string()),
            Value::UInt(v) => CellValue::Number(v.to_string()),
            Value::Float(v) => CellValue::Number(v.to_string()),
            Value::Double(v) => CellValue::Number(v.to_string()),
            Value::Bytes(bytes) => match String::from_utf8(bytes.clone()) {
                Ok(text) => CellValue::Text(text),
                Err(_) => CellValue::from_bytes(&bytes),
            },
            Value::Date(y, m, d, h, min, s, us) => {
                if h == 0 && min == 0 && s == 0 && us == 0 {
                    CellValue::DateTime(format!("{y:04}-{m:02}-{d:02}"))
                } else if us == 0 {
                    CellValue::DateTime(format!("{y:04}-{m:02}-{d:02} {h:02}:{min:02}:{s:02}"))
                } else {
                    CellValue::DateTime(format!(
                        "{y:04}-{m:02}-{d:02} {h:02}:{min:02}:{s:02}.{us:06}"
                    ))
                }
            }
            Value::Time(neg, days, h, m, s, us) => {
                let sign = if neg { "-" } else { "" };
                let total_hours = days * 24 + u32::from(h);
                if us == 0 {
                    CellValue::DateTime(format!("{sign}{total_hours:02}:{m:02}:{s:02}"))
                } else {
                    CellValue::DateTime(format!("{sign}{total_hours:02}:{m:02}:{s:02}.{us:06}"))
                }
            }
        }
    }
}

#[async_trait]
impl DatabaseAdapter for MysqlAdapter {
    fn engine(&self) -> EngineKind {
        EngineKind::Mysql
    }

    async fn ping(&self) -> AppResult<u64> {
        let start = Instant::now();
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        conn.ping()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(start.elapsed().as_millis() as u64)
    }

    async fn server_version(&self) -> AppResult<String> {
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        let ver: Option<String> = conn
            .query_first("SELECT VERSION()")
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(ver.unwrap_or_else(|| "MySQL/MariaDB".into()))
    }

    async fn current_session_id(&self) -> AppResult<String> {
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        let id: Option<u64> = conn
            .query_first("SELECT CONNECTION_ID()")
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(id.unwrap_or(0).to_string())
    }

    async fn execute_query(&self, sql: &str) -> AppResult<QueryExecutionData> {
        let start = Instant::now();
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut result = conn
            .query_iter(sql)
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let columns: Vec<ColumnMeta> = result
            .columns_ref()
            .iter()
            .map(|c| ColumnMeta {
                name: c.name_str().to_string(),
                data_type: format!("{:?}", c.column_type()),
            })
            .collect();

        if columns.is_empty() {
            let affected = result.affected_rows();
            let _ = result.drop_result().await;
            return Ok(QueryExecutionData {
                columns: vec![],
                rows: vec![],
                affected_rows: Some(affected),
                duration_ms: start.elapsed().as_millis() as u64,
                message: format!("Comando executado com sucesso. {affected} linha(s) afetada(s)."),
            });
        }

        let rows: Vec<Vec<CellValue>> = result
            .map(|row: mysql_async::Row| {
                row.unwrap()
                    .into_iter()
                    .map(Self::value_to_cell)
                    .collect::<Vec<_>>()
            })
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let count = rows.len();
        Ok(QueryExecutionData {
            columns,
            rows,
            affected_rows: None,
            duration_ms: start.elapsed().as_millis() as u64,
            message: format!("{count} linha(s) retornada(s)."),
        })
    }

    async fn prepare_and_plan(&self, sql: &str) -> AppResult<PrepareInspectResult> {
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        match conn.prep(sql).await {
            Ok(stmt) => {
                let result_columns = stmt
                    .columns()
                    .iter()
                    .map(|c| ColumnMeta {
                        name: c.name_str().to_string(),
                        data_type: format!("{:?}", c.column_type()),
                    })
                    .collect();

                let _ = conn.close(stmt).await;

                let trimmed = sql.trim().trim_end_matches(';');
                let upper = trimmed.to_uppercase();
                let can_explain = upper.starts_with("SELECT")
                    || upper.starts_with("WITH")
                    || upper.starts_with("UPDATE")
                    || upper.starts_with("DELETE")
                    || upper.starts_with("INSERT");

                let plan_text = if can_explain {
                    let explain_sql = format!("EXPLAIN FORMAT=JSON {trimmed}");
                    match conn.query_first::<String, _>(explain_sql).await {
                        Ok(Some(json_plan)) => Some(json_plan),
                        _ => None,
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
                let code = match &e {
                    mysql_async::Error::Server(se) => Some(se.code.to_string()),
                    _ => None,
                };
                Ok(PrepareInspectResult {
                    valid: false,
                    plan_text: None,
                    error_code: code,
                    error_message: Some(e.to_string()),
                    result_columns: vec![],
                    table_hints: vec![],
                })
            }
        }
    }

    async fn list_tables(&self) -> AppResult<Vec<TableSummary>> {
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let rows: Vec<(String, String, String)> = conn
            .exec(
                "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
                 FROM information_schema.TABLES
                 WHERE TABLE_SCHEMA = ?
                 ORDER BY TABLE_NAME",
                (&self.database_name,),
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|(schema, name, table_type)| TableSummary {
                schema: Some(schema),
                name,
                table_type,
            })
            .collect())
    }

    async fn list_columns(&self, schema: Option<&str>, table: &str) -> AppResult<Vec<ColumnSchema>> {
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        let db = schema.unwrap_or(&self.database_name);

        let rows: Vec<(String, String, String, String)> = conn
            .exec(
                "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY
                 FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
                 ORDER BY ORDINAL_POSITION",
                (db, table),
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|(name, data_type, nullable, key)| ColumnSchema {
                name,
                data_type,
                nullable: nullable.eq_ignore_ascii_case("YES"),
                is_primary_key: key.eq_ignore_ascii_case("PRI"),
            })
            .collect())
    }

    async fn list_procedures(&self) -> AppResult<Vec<ProcedureSummary>> {
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let rows: Vec<(String, String, String, Option<String>)> = conn
            .exec(
                "SELECT ROUTINE_SCHEMA, ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_DEFINITION
                 FROM information_schema.ROUTINES
                 WHERE ROUTINE_SCHEMA = ?
                 ORDER BY ROUTINE_NAME",
                (&self.database_name,),
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|(schema, name, routine_type, source)| ProcedureSummary {
                schema: Some(schema),
                name,
                routine_type,
                source,
            })
            .collect())
    }

    async fn list_triggers(&self, table: Option<&str>) -> AppResult<Vec<TriggerSummary>> {
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        type MyTrigRow = (String, String, String, String, String, Option<String>);
        let rows: Vec<MyTrigRow> = if let Some(tbl) = table {
            conn.exec(
                "SELECT TRIGGER_SCHEMA, TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
                 FROM information_schema.TRIGGERS
                 WHERE TRIGGER_SCHEMA = ? AND EVENT_OBJECT_TABLE = ?
                 ORDER BY TRIGGER_NAME",
                (&self.database_name, tbl),
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
        } else {
            conn.exec(
                "SELECT TRIGGER_SCHEMA, TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
                 FROM information_schema.TRIGGERS
                 WHERE TRIGGER_SCHEMA = ?
                 ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME",
                (&self.database_name,),
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
        };

        Ok(rows
            .into_iter()
            .map(|(schema, name, table_name, timing, event, source)| TriggerSummary {
                schema: Some(schema),
                name,
                table_name,
                timing_event: format!("{timing} {event}"),
                is_active: true,
                source,
            })
            .collect())
    }

    async fn list_table_dependencies(
        &self,
        schema: Option<&str>,
        table: &str,
    ) -> AppResult<Vec<TableDependency>> {
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        let db = schema.unwrap_or(&self.database_name);
        let mut deps = Vec::new();

        // FKs de saída
        if let Ok(rows) = conn
            .exec::<(String, String, String, String), _, _>(
                "SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
                 FROM information_schema.KEY_COLUMN_USAGE
                 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
                 ORDER BY REFERENCED_TABLE_NAME, CONSTRAINT_NAME",
                (db, table),
            )
            .await
        {
            for (fk, col, ref_tbl, ref_col) in rows {
                deps.push(TableDependency {
                    direction: "references".into(),
                    object_type: "TABLE (FK)".into(),
                    object_name: ref_tbl,
                    detail: format!("{fk}: {col} → {ref_col}"),
                });
            }
        }

        // FKs de entrada
        if let Ok(rows) = conn
            .exec::<(String, String, String, String), _, _>(
                "SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, REFERENCED_COLUMN_NAME
                 FROM information_schema.KEY_COLUMN_USAGE
                 WHERE REFERENCED_TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME = ?
                 ORDER BY TABLE_NAME, CONSTRAINT_NAME",
                (db, table),
            )
            .await
        {
            for (fk, child_tbl, child_col, ref_col) in rows {
                deps.push(TableDependency {
                    direction: "referenced_by".into(),
                    object_type: "TABLE (FK)".into(),
                    object_name: child_tbl,
                    detail: format!("{fk}: {child_col} → {ref_col}"),
                });
            }
        }

        Ok(deps)
    }

    async fn list_active_sessions(&self) -> AppResult<Vec<SessionInfo>> {
        let self_id = self.current_session_id().await?;
        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        type RawProcRow = (
            u64,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<i64>,
            Option<String>,
            Option<String>,
        );

        // Prefere performance_schema.processlist (lock-free no MySQL 8.0.22+) com fallback automático
        let rows: Vec<RawProcRow> = match conn
            .query(
                "SELECT ID, USER, HOST, DB, COMMAND, TIME, STATE, INFO
                 FROM performance_schema.processlist
                 ORDER BY TIME DESC",
            )
            .await
        {
            Ok(r) => r,
            Err(_) => conn
                .query(
                    "SELECT ID, USER, HOST, DB, COMMAND, TIME, STATE, INFO
                     FROM information_schema.PROCESSLIST
                     ORDER BY TIME DESC",
                )
                .await
                .map_err(|e| AppError::Database(e.to_string()))?,
        };

        Ok(rows
            .into_iter()
            .map(|(id, user, host, db, command, time, state, info)| {
                let sid = id.to_string();
                let username = user.unwrap_or_default();
                let cmd = command.unwrap_or_default();
                let is_self = sid == self_id;
                let is_system = username.eq_ignore_ascii_case("system user")
                    || username.eq_ignore_ascii_case("event_scheduler")
                    || cmd.to_lowercase().contains("binlog dump")
                    || cmd.eq_ignore_ascii_case("daemon");

                SessionInfo {
                    session_id: sid,
                    statement_id: None,
                    username,
                    database_name: db,
                    client_addr: host,
                    application_name: None,
                    state: state.unwrap_or(cmd),
                    duration_secs: time,
                    wait_event: None,
                    current_query: info,
                    is_self,
                    is_system,
                    can_cancel_query: !is_self && !is_system,
                    can_terminate: !is_self && !is_system,
                }
            })
            .collect())
    }

    async fn kill_session(&self, target: &KillTargetRequest) -> AppResult<String> {
        let self_id = self.current_session_id().await?;
        let sessions = self.list_active_sessions().await.ok();
        let known = sessions
            .as_ref()
            .and_then(|list| list.iter().find(|s| s.session_id == target.session_id));

        let id = KillSafetyGuard::validate(EngineKind::Mysql, &self_id, target, known)?;
        let cmd = match target.action {
            KillAction::CancelQuery => format!("KILL QUERY {id}"),
            KillAction::TerminateSession => format!("KILL CONNECTION {id}"),
        };

        let mut conn = self
            .pool
            .get_conn()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        match conn.query_drop(&cmd).await {
            Ok(()) => Ok(format!("Comando '{cmd}' executado com sucesso.")),
            Err(err) => {
                // Fallback automático para AWS RDS MySQL (onde SUPER/CONNECTION_ADMIN é restrito)
                let msg = err.to_string().to_lowercase();
                if msg.contains("1095")
                    || msg.contains("1227")
                    || msg.contains("access denied")
                    || msg.contains("not owner")
                {
                    let rds_cmd = match target.action {
                        KillAction::CancelQuery => format!("CALL mysql.rds_kill_query({id})"),
                        KillAction::TerminateSession => format!("CALL mysql.rds_kill({id})"),
                    };
                    if conn.query_drop(&rds_cmd).await.is_ok() {
                        return Ok(format!(
                            "Comando AWS RDS '{rds_cmd}' executado com sucesso."
                        ));
                    }
                }
                Err(AppError::Database(err.to_string()))
            }
        }
    }

    async fn close(&self) -> AppResult<()> {
        let _ = self.pool.clone().disconnect().await;
        Ok(())
    }
}
