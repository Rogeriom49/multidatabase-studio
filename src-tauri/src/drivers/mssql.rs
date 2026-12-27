use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use tiberius::{AuthMethod, Client, ColumnData, Config, EncryptionLevel};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

use crate::core::adapter::DatabaseAdapter;
use crate::core::types::{
    CellValue, ColumnMeta, ColumnSchema, KillSafetyGuard, KillTargetRequest, PrepareInspectResult,
    ProcedureSummary, QueryExecutionData, SessionInfo, TableDependency, TableSummary,
    TriggerSummary,
};
use crate::error::{AppError, AppResult};
use crate::storage::sqlite::{EngineKind, ResolvedConnectionConfig};

pub struct MssqlAdapter {
    client: Mutex<Client<Compat<TcpStream>>>,
}

impl MssqlAdapter {
    pub async fn connect(cfg: &ResolvedConnectionConfig) -> AppResult<Self> {
        let mut config = Config::new();
        config.host(&cfg.profile.host);
        config.port(cfg.profile.port);
        config.database(&cfg.profile.database_name);
        config.application_name("MultiDatabase Studio");
        config.authentication(AuthMethod::sql_server(
            &cfg.profile.username,
            cfg.password.as_str(),
        ));

        let ssl_mode = cfg.profile.ssl_mode.to_lowercase();
        if ssl_mode == "disable" {
            config.encryption(EncryptionLevel::Off);
        } else {
            config.encryption(EncryptionLevel::Required);
            if cfg
                .profile
                .extra_options
                .trust_server_certificate
                .unwrap_or(ssl_mode != "verify-full")
            {
                config.trust_cert();
            }
        }

        let timeout = Duration::from_secs(
            cfg.profile.extra_options.connect_timeout_secs.unwrap_or(10),
        );

        let tcp = tokio::time::timeout(timeout, TcpStream::connect(config.get_addr()))
            .await
            .map_err(|_| AppError::Connection("SQL Server: tempo limite de conexão esgotado.".into()))?
            .map_err(|e| AppError::Connection(format!("SQL Server TCP: {e}")))?;

        tcp.set_nodelay(true)
            .map_err(|e| AppError::Connection(format!("SQL Server nodelay: {e}")))?;

        // Habilita TCP Keepalive para resistir a firewalls WAN/VPN em sessões ociosas
        let sock_ref = socket2::SockRef::from(&tcp);
        let ka = socket2::TcpKeepalive::new()
            .with_time(Duration::from_secs(30))
            .with_interval(Duration::from_secs(10));
        let _ = sock_ref.set_tcp_keepalive(&ka);

        let client = Client::connect(config, tcp.compat_write())
            .await
            .map_err(|e| AppError::Connection(format!("SQL Server TDS: {e}")))?;

        Ok(Self {
            client: Mutex::new(client),
        })
    }

    fn column_data_to_cell(val: ColumnData<'_>) -> CellValue {
        match val {
            ColumnData::U8(Some(v)) => CellValue::Number(v.to_string()),
            ColumnData::I16(Some(v)) => CellValue::Number(v.to_string()),
            ColumnData::I32(Some(v)) => CellValue::Number(v.to_string()),
            ColumnData::I64(Some(v)) => CellValue::Number(v.to_string()),
            ColumnData::F32(Some(v)) => CellValue::Number(v.to_string()),
            ColumnData::F64(Some(v)) => CellValue::Number(v.to_string()),
            ColumnData::Bit(Some(v)) => CellValue::Bool(v),
            ColumnData::String(Some(v)) => CellValue::Text(v.into_owned()),
            ColumnData::Guid(Some(v)) => CellValue::Text(v.to_string()),
            ColumnData::Binary(Some(v)) => CellValue::from_bytes(&v),
            ColumnData::Numeric(Some(v)) => {
                let dec = rust_decimal::Decimal::from_i128_with_scale(v.value(), u32::from(v.scale()));
                CellValue::Number(dec.to_string())
            }
            ColumnData::Xml(Some(v)) => CellValue::Text(v.into_owned().into_string()),
            ColumnData::DateTime(Some(dt)) => {
                let base = NaiveDate::from_ymd_opt(1900, 1, 1).unwrap().and_hms_opt(0, 0, 0).unwrap();
                let secs = i64::from(dt.days()) * 86_400 + (i64::from(dt.seconds_fragments()) / 300);
                let result = base + chrono::Duration::seconds(secs);
                CellValue::DateTime(result.format("%Y-%m-%d %H:%M:%S").to_string())
            }
            ColumnData::SmallDateTime(Some(dt)) => {
                let base = NaiveDate::from_ymd_opt(1900, 1, 1).unwrap().and_hms_opt(0, 0, 0).unwrap();
                let result = base
                    + chrono::Duration::days(i64::from(dt.days()))
                    + chrono::Duration::minutes(i64::from(dt.seconds_fragments()));
                CellValue::DateTime(result.format("%Y-%m-%d %H:%M:%S").to_string())
            }
            ColumnData::DateTime2(Some(dt)) => {
                let d = NaiveDate::from_num_days_from_ce_opt(dt.date().days() as i32 + 1)
                    .unwrap_or_else(|| NaiveDate::from_ymd_opt(1970, 1, 1).unwrap());
                let t = NaiveTime::from_num_seconds_from_midnight_opt(
                    (dt.time().increments() / 10u64.pow(dt.time().scale() as u32)) as u32,
                    0,
                )
                .unwrap_or_else(|| NaiveTime::from_hms_opt(0, 0, 0).unwrap());
                CellValue::DateTime(NaiveDateTime::new(d, t).format("%Y-%m-%d %H:%M:%S").to_string())
            }
            ColumnData::Date(Some(d)) => {
                let nd = NaiveDate::from_num_days_from_ce_opt(d.days() as i32 + 1)
                    .unwrap_or_else(|| NaiveDate::from_ymd_opt(1970, 1, 1).unwrap());
                CellValue::DateTime(nd.format("%Y-%m-%d").to_string())
            }
            ColumnData::Time(Some(t)) => {
                let secs = (t.increments() / 10u64.pow(t.scale() as u32)) as u32;
                let nt = NaiveTime::from_num_seconds_from_midnight_opt(secs, 0)
                    .unwrap_or_else(|| NaiveTime::from_hms_opt(0, 0, 0).unwrap());
                CellValue::DateTime(nt.format("%H:%M:%S").to_string())
            }
            ColumnData::DateTimeOffset(Some(dto)) => {
                let d = NaiveDate::from_num_days_from_ce_opt(dto.datetime2().date().days() as i32 + 1)
                    .unwrap_or_else(|| NaiveDate::from_ymd_opt(1970, 1, 1).unwrap());
                let secs = (dto.datetime2().time().increments()
                    / 10u64.pow(dto.datetime2().time().scale() as u32)) as u32;
                let t = NaiveTime::from_num_seconds_from_midnight_opt(secs, 0)
                    .unwrap_or_else(|| NaiveTime::from_hms_opt(0, 0, 0).unwrap());
                let off_h = dto.offset() / 60;
                let off_m = (dto.offset() % 60).abs();
                CellValue::DateTime(format!(
                    "{} {:+03}:{:02}",
                    NaiveDateTime::new(d, t).format("%Y-%m-%d %H:%M:%S"),
                    off_h,
                    off_m
                ))
            }
            _ => CellValue::Null,
        }
    }
}

#[async_trait]
impl DatabaseAdapter for MssqlAdapter {
    fn engine(&self) -> EngineKind {
        EngineKind::Mssql
    }

    async fn ping(&self) -> AppResult<u64> {
        let start = Instant::now();
        let mut client = self.client.lock().await;
        client
            .simple_query("SELECT 1")
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
            .into_first_result()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(start.elapsed().as_millis() as u64)
    }

    async fn server_version(&self) -> AppResult<String> {
        let mut client = self.client.lock().await;
        let row = client
            .simple_query("SELECT @@VERSION")
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
            .into_row()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let ver = row
            .and_then(|r| r.get::<&str, _>(0).map(|s| s.lines().next().unwrap_or(s).to_string()))
            .unwrap_or_else(|| "Microsoft SQL Server".into());
        Ok(ver)
    }

    async fn current_session_id(&self) -> AppResult<String> {
        let mut client = self.client.lock().await;
        let row = client
            .simple_query("SELECT CAST(@@SPID AS INT)")
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
            .into_row()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let spid = row.and_then(|r| r.get::<i32, _>(0)).unwrap_or(0);
        Ok(spid.to_string())
    }

    async fn execute_query(&self, sql: &str) -> AppResult<QueryExecutionData> {
        let start = Instant::now();
        let mut client = self.client.lock().await;

        let stream = client
            .simple_query(sql)
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let result_sets = stream
            .into_results()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut columns = Vec::new();
        let mut rows = Vec::new();

        if let Some(first_set) = result_sets.into_iter().find(|rs| !rs.is_empty()) {
            if let Some(first_row) = first_set.first() {
                columns = first_row
                    .columns()
                    .iter()
                    .map(|c| ColumnMeta {
                        name: c.name().to_string(),
                        data_type: format!("{:?}", c.column_type()),
                    })
                    .collect();
            }

            for row in first_set {
                let vals = row
                    .into_iter()
                    .map(Self::column_data_to_cell)
                    .collect::<Vec<_>>();
                rows.push(vals);
            }
        }

        let count = rows.len();
        Ok(QueryExecutionData {
            message: if columns.is_empty() {
                "Comando executado com sucesso no SQL Server.".into()
            } else {
                format!("{count} linha(s) retornada(s).")
            },
            columns,
            rows,
            affected_rows: None,
            duration_ms: start.elapsed().as_millis() as u64,
        })
    }

    async fn prepare_and_plan(&self, sql: &str) -> AppResult<PrepareInspectResult> {
        let mut client = self.client.lock().await;

        // Usa SET NOEXEC ON para validar sintaxe + binding de objetos sem executar a query
        if let Ok(s) = client.simple_query("SET NOEXEC ON").await {
            let _ = s.into_results().await;
        }
        let drain_res = match client.simple_query(sql).await {
            Ok(stream) => stream.into_results().await.map(|_| ()),
            Err(e) => Err(e),
        };
        // Sempre restaurar SET NOEXEC OFF
        if let Ok(s) = client.simple_query("SET NOEXEC OFF").await {
            let _ = s.into_results().await;
        }

        match drain_res {
            Ok(()) => {
                // Tenta descrever colunas do primeiro result set (SELECTs)
                let mut result_columns = Vec::new();
                if let Ok(stream) = client
                    .query(
                        "SELECT name, system_type_name FROM sys.dm_exec_describe_first_result_set(@P1, NULL, 0) WHERE name IS NOT NULL ORDER BY column_ordinal",
                        &[&sql],
                    )
                    .await
                {
                    if let Ok(rows) = stream.into_first_result().await {
                        for r in rows {
                            result_columns.push(ColumnMeta {
                                name: r.get::<&str, _>(0).unwrap_or("").to_string(),
                                data_type: r.get::<&str, _>(1).unwrap_or("unknown").to_string(),
                            });
                        }
                    }
                }

                // Tenta extrair plano estimado via SET SHOWPLAN_TEXT ON
                let mut plan_text = None;
                let upper = sql.trim().to_uppercase();
                if upper.starts_with("SELECT")
                    || upper.starts_with("WITH")
                    || upper.starts_with("UPDATE")
                    || upper.starts_with("DELETE")
                {
                    if let Ok(s) = client.simple_query("SET SHOWPLAN_TEXT ON").await {
                        let _ = s.into_results().await;
                    }
                    if let Ok(stream) = client.simple_query(sql).await {
                        if let Ok(sets) = stream.into_results().await {
                            let lines: Vec<String> = sets
                                .into_iter()
                                .flatten()
                                .filter_map(|r| r.get::<&str, _>(0).map(|s| s.to_string()))
                                .collect();
                            if !lines.is_empty() {
                                plan_text = Some(lines.join("\n"));
                            }
                        }
                    }
                    if let Ok(s) = client.simple_query("SET SHOWPLAN_TEXT OFF").await {
                        let _ = s.into_results().await;
                    }
                }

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
                    tiberius::error::Error::Server(tok) => Some(tok.code().to_string()),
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
        let mut client = self.client.lock().await;
        let rows = client
            .simple_query(
                "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
                 FROM INFORMATION_SCHEMA.TABLES
                 ORDER BY TABLE_SCHEMA, TABLE_NAME",
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
            .into_first_result()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|r| TableSummary {
                schema: r.get::<&str, _>(0).map(|s| s.to_string()),
                name: r.get::<&str, _>(1).unwrap_or("").to_string(),
                table_type: r.get::<&str, _>(2).unwrap_or("TABLE").to_string(),
            })
            .collect())
    }

    async fn list_columns(&self, schema: Option<&str>, table: &str) -> AppResult<Vec<ColumnSchema>> {
        let mut client = self.client.lock().await;
        let schema_name = schema.unwrap_or("dbo");
        let rows = client
            .query(
                "SELECT c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE,
                        CASE WHEN kcu.COLUMN_NAME IS NOT NULL THEN 1 ELSE 0 END AS is_pk
                 FROM INFORMATION_SCHEMA.COLUMNS c
                 LEFT JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
                   ON tc.TABLE_SCHEMA = c.TABLE_SCHEMA
                  AND tc.TABLE_NAME = c.TABLE_NAME
                  AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
                 LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
                   ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
                  AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA
                  AND kcu.COLUMN_NAME = c.COLUMN_NAME
                 WHERE c.TABLE_SCHEMA = @P1 AND c.TABLE_NAME = @P2
                 ORDER BY c.ORDINAL_POSITION",
                &[&schema_name, &table],
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
            .into_first_result()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|r| ColumnSchema {
                name: r.get::<&str, _>(0).unwrap_or("").to_string(),
                data_type: r.get::<&str, _>(1).unwrap_or("").to_string(),
                nullable: r.get::<&str, _>(2).unwrap_or("YES").eq_ignore_ascii_case("YES"),
                is_primary_key: r.get::<i32, _>(3).unwrap_or(0) == 1,
            })
            .collect())
    }

    async fn list_procedures(&self) -> AppResult<Vec<ProcedureSummary>> {
        let mut client = self.client.lock().await;
        let rows = client
            .simple_query(
                "SELECT s.name, p.name, OBJECT_DEFINITION(p.object_id)
                 FROM sys.procedures p
                 JOIN sys.schemas s ON s.schema_id = p.schema_id
                 WHERE p.is_ms_shipped = 0
                 ORDER BY s.name, p.name",
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
            .into_first_result()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|r| ProcedureSummary {
                schema: r.get::<&str, _>(0).map(|s| s.to_string()),
                name: r.get::<&str, _>(1).unwrap_or("").to_string(),
                routine_type: "PROCEDURE".into(),
                source: r.get::<&str, _>(2).map(|s| s.to_string()),
            })
            .collect())
    }

    async fn list_triggers(&self, table: Option<&str>) -> AppResult<Vec<TriggerSummary>> {
        let mut client = self.client.lock().await;
        let rows = if let Some(tbl) = table {
            client
                .query(
                    "SELECT s.name, tr.name, t.name, CAST(tr.is_disabled AS INT), OBJECT_DEFINITION(tr.object_id)
                     FROM sys.triggers tr
                     JOIN sys.tables t ON t.object_id = tr.parent_id
                     JOIN sys.schemas s ON s.schema_id = t.schema_id
                     WHERE tr.is_ms_shipped = 0 AND t.name = @P1
                     ORDER BY tr.name",
                    &[&tbl],
                )
                .await
                .map_err(|e| AppError::Database(e.to_string()))?
                .into_first_result()
                .await
                .map_err(|e| AppError::Database(e.to_string()))?
        } else {
            client
                .simple_query(
                    "SELECT s.name, tr.name, t.name, CAST(tr.is_disabled AS INT), OBJECT_DEFINITION(tr.object_id)
                     FROM sys.triggers tr
                     JOIN sys.tables t ON t.object_id = tr.parent_id
                     JOIN sys.schemas s ON s.schema_id = t.schema_id
                     WHERE tr.is_ms_shipped = 0
                     ORDER BY t.name, tr.name",
                )
                .await
                .map_err(|e| AppError::Database(e.to_string()))?
                .into_first_result()
                .await
                .map_err(|e| AppError::Database(e.to_string()))?
        };

        Ok(rows
            .into_iter()
            .map(|r| TriggerSummary {
                schema: r.get::<&str, _>(0).map(|s| s.to_string()),
                name: r.get::<&str, _>(1).unwrap_or("").to_string(),
                table_name: r.get::<&str, _>(2).unwrap_or("").to_string(),
                timing_event: "DML TRIGGER".into(),
                is_active: r.get::<i32, _>(3).unwrap_or(0) == 0,
                source: r.get::<&str, _>(4).map(|s| s.to_string()),
            })
            .collect())
    }

    async fn list_table_dependencies(
        &self,
        schema: Option<&str>,
        table: &str,
    ) -> AppResult<Vec<TableDependency>> {
        let mut client = self.client.lock().await;
        let schema_name = schema.unwrap_or("dbo");
        let mut deps = Vec::new();

        // FKs de saída
        if let Ok(stream) = client
            .query(
                "SELECT fk.name, rs.name + '.' + rt.name
                 FROM sys.foreign_keys fk
                 JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
                 JOIN sys.schemas ps ON ps.schema_id = pt.schema_id
                 JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
                 JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
                 WHERE ps.name = @P1 AND pt.name = @P2
                 ORDER BY 2, 1",
                &[&schema_name, &table],
            )
            .await
        {
            if let Ok(rows) = stream.into_first_result().await {
                for r in rows {
                    deps.push(TableDependency {
                        direction: "references".into(),
                        object_type: "TABLE (FK)".into(),
                        object_name: r.get::<&str, _>(1).unwrap_or("").to_string(),
                        detail: format!("Foreign Key: {}", r.get::<&str, _>(0).unwrap_or("")),
                    });
                }
            }
        }

        // FKs de entrada
        if let Ok(stream) = client
            .query(
                "SELECT fk.name, ps.name + '.' + pt.name
                 FROM sys.foreign_keys fk
                 JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
                 JOIN sys.schemas ps ON ps.schema_id = pt.schema_id
                 JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
                 JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
                 WHERE rs.name = @P1 AND rt.name = @P2
                 ORDER BY 2, 1",
                &[&schema_name, &table],
            )
            .await
        {
            if let Ok(rows) = stream.into_first_result().await {
                for r in rows {
                    deps.push(TableDependency {
                        direction: "referenced_by".into(),
                        object_type: "TABLE (FK)".into(),
                        object_name: r.get::<&str, _>(1).unwrap_or("").to_string(),
                        detail: format!("Referenciada via FK: {}", r.get::<&str, _>(0).unwrap_or("")),
                    });
                }
            }
        }

        // Views, Procedures, Triggers que referenciam a tabela
        if let Ok(stream) = client
            .query(
                "SELECT DISTINCT s.name + '.' + o.name, o.type_desc
                 FROM sys.sql_expression_dependencies d
                 JOIN sys.objects o ON o.object_id = d.referencing_id
                 JOIN sys.schemas s ON s.schema_id = o.schema_id
                 WHERE d.referenced_entity_name = @P1
                 ORDER BY 2, 1",
                &[&table],
            )
            .await
        {
            if let Ok(rows) = stream.into_first_result().await {
                for r in rows {
                    deps.push(TableDependency {
                        direction: "referenced_by".into(),
                        object_type: r.get::<&str, _>(1).unwrap_or("OBJECT").to_string(),
                        object_name: r.get::<&str, _>(0).unwrap_or("").to_string(),
                        detail: "Referência em definição SQL".into(),
                    });
                }
            }
        }

        Ok(deps)
    }

    async fn list_active_sessions(&self) -> AppResult<Vec<SessionInfo>> {
        let self_spid = self.current_session_id().await?;
        let mut client = self.client.lock().await;

        let rows = client
            .simple_query(
                "SELECT CAST(s.session_id AS INT) AS sid,
                        ISNULL(s.login_name, '') AS login_name,
                        DB_NAME(s.database_id) AS db_name,
                        ISNULL(c.client_net_address, 'local') AS client_addr,
                        ISNULL(s.program_name, '') AS program_name,
                        ISNULL(r.status, s.status) AS status,
                        CAST(DATEDIFF(SECOND, ISNULL(r.start_time, s.last_request_start_time), GETDATE()) AS BIGINT) AS duration_secs,
                        r.wait_type,
                        ISNULL(t_req.text, t_conn.text) AS sql_text,
                        CAST(s.is_user_process AS INT) AS is_user_process
                 FROM sys.dm_exec_sessions s
                 LEFT JOIN sys.dm_exec_connections c ON s.session_id = c.session_id
                 LEFT JOIN sys.dm_exec_requests r ON s.session_id = r.session_id
                 OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t_req
                 OUTER APPLY sys.dm_exec_sql_text(c.most_recent_sql_handle) t_conn
                 ORDER BY CASE WHEN r.session_id IS NOT NULL THEN 0 ELSE 1 END, duration_secs DESC",
            )
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
            .into_first_result()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(rows
            .into_iter()
            .map(|r| {
                let spid = r.get::<i32, _>(0).unwrap_or(0);
                let sid = spid.to_string();
                let is_user_process = r.get::<i32, _>(9).unwrap_or(0) == 1;
                let is_self = sid == self_spid;
                let is_system = !is_user_process || spid <= 50;

                SessionInfo {
                    session_id: sid,
                    statement_id: None,
                    username: r.get::<&str, _>(1).unwrap_or("").to_string(),
                    database_name: r.get::<&str, _>(2).map(|s| s.to_string()),
                    client_addr: r.get::<&str, _>(3).map(|s| s.to_string()),
                    application_name: r.get::<&str, _>(4).map(|s| s.to_string()),
                    state: r.get::<&str, _>(5).unwrap_or("unknown").to_string(),
                    duration_secs: r.get::<i64, _>(6),
                    wait_event: r.get::<&str, _>(7).map(|s| s.to_string()),
                    current_query: r.get::<&str, _>(8).map(|s| s.to_string()),
                    is_self,
                    is_system,
                    can_cancel_query: false,
                    can_terminate: !is_self && !is_system,
                }
            })
            .collect())
    }

    async fn kill_session(&self, target: &KillTargetRequest) -> AppResult<String> {
        let self_spid = self.current_session_id().await?;
        let sessions = self.list_active_sessions().await.ok();
        let known = sessions
            .as_ref()
            .and_then(|list| list.iter().find(|s| s.session_id == target.session_id));

        let spid = KillSafetyGuard::validate(EngineKind::Mssql, &self_spid, target, known)?;
        let kill_cmd = format!("KILL {spid}");

        let mut client = self.client.lock().await;
        client
            .simple_query(&kill_cmd)
            .await
            .map_err(|e| AppError::Database(e.to_string()))?
            .into_results()
            .await
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(format!(
            "Comando 'KILL {spid}' executado. Se houver transação ativa, o SQL Server iniciará rollback automaticamente."
        ))
    }

    async fn close(&self) -> AppResult<()> {
        Ok(())
    }
}
