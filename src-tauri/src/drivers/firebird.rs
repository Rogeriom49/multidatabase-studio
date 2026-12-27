use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use async_trait::async_trait;
use rsfbclient::prelude::*;
use rsfbclient::{charset, Charset, Column, Row, SqlType, Transaction};
use tokio::sync::{mpsc, oneshot};

use crate::core::adapter::DatabaseAdapter;
use crate::core::types::{
    CellValue, ColumnMeta, ColumnSchema, KillAction, KillSafetyGuard, KillTargetRequest,
    PrepareInspectResult, ProcedureSummary, QueryExecutionData, SessionInfo, TableDependency,
    TableStorageHint, TableSummary, TriggerSummary,
};
use crate::error::{AppError, AppResult};
use crate::storage::sqlite::{EngineKind, ResolvedConnectionConfig};

enum FbCommand {
    Ping(oneshot::Sender<AppResult<u64>>),
    ServerVersion(oneshot::Sender<AppResult<String>>),
    CurrentSessionId(oneshot::Sender<AppResult<String>>),
    ExecuteQuery {
        sql: String,
        reply: oneshot::Sender<AppResult<QueryExecutionData>>,
    },
    PrepareAndPlan {
        sql: String,
        reply: oneshot::Sender<AppResult<PrepareInspectResult>>,
    },
    ListTables(oneshot::Sender<AppResult<Vec<TableSummary>>>),
    ListColumns {
        table: String,
        reply: oneshot::Sender<AppResult<Vec<ColumnSchema>>>,
    },
    ListProcedures(oneshot::Sender<AppResult<Vec<ProcedureSummary>>>),
    ListTriggers {
        table: Option<String>,
        reply: oneshot::Sender<AppResult<Vec<TriggerSummary>>>,
    },
    ListTableDependencies {
        table: String,
        reply: oneshot::Sender<AppResult<Vec<TableDependency>>>,
    },
    ListActiveSessions(oneshot::Sender<AppResult<Vec<SessionInfo>>>),
    KillSession {
        target: KillTargetRequest,
        reply: oneshot::Sender<AppResult<String>>,
    },
    Close(oneshot::Sender<AppResult<()>>),
}

/// Adapter Firebird (3.0 a 5.0) usando thread OS dedicada por sessão com `fbclient.dll` carregada dinamicamente.
/// Garante isolamento de FFI C, nunca bloqueia o runtime tokio e realiza COMMIT explícito a cada leitura MON$.
pub struct FirebirdAdapter {
    tx: mpsc::UnboundedSender<FbCommand>,
}

impl FirebirdAdapter {
    pub async fn connect(cfg: &ResolvedConnectionConfig) -> AppResult<Self> {
        let cfg_clone = cfg.clone();
        let (ready_tx, ready_rx) = oneshot::channel::<AppResult<()>>();
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<FbCommand>();

        std::thread::Builder::new()
            .name(format!("fb-worker-{}", &cfg.profile.id[..8.min(cfg.profile.id.len())]))
            .spawn(move || {
                let dll_path = match resolve_fbclient_path(
                    cfg_clone.profile.extra_options.fbclient_path.as_deref(),
                ) {
                    Ok(p) => p,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };

                prepare_windows_dll_search_path(&dll_path);

                let selected_charset = resolve_charset(
                    cfg_clone.profile.extra_options.charset.as_deref(),
                );

                let mut builder = rsfbclient::builder_native()
                    .with_dyn_load(dll_path.to_string_lossy().to_string())
                    .with_remote();

                builder
                    .host(&cfg_clone.profile.host)
                    .port(cfg_clone.profile.port)
                    .db_name(&cfg_clone.profile.database_name)
                    .user(&cfg_clone.profile.username)
                    .pass(cfg_clone.password.as_str())
                    .charset(selected_charset);

                if let Some(role) = cfg_clone
                    .profile
                    .extra_options
                    .role
                    .as_deref()
                    .filter(|r| !r.trim().is_empty())
                {
                    builder.role(role);
                }

                let mut conn = match builder.connect() {
                    Ok(c) => c,
                    Err(e) => {
                        let _ = ready_tx.send(Err(AppError::Connection(format!(
                            "Firebird ({}): {e}",
                            dll_path.display()
                        ))));
                        return;
                    }
                };

                let _ = ready_tx.send(Ok(()));

                while let Some(cmd) = cmd_rx.blocking_recv() {
                    match cmd {
                        FbCommand::Ping(reply) => {
                            let start = Instant::now();
                            let res = conn
                                .query_first::<_, (i32,)>("SELECT 1 FROM RDB$DATABASE", ())
                                .map(|_| start.elapsed().as_millis() as u64)
                                .map_err(|e| AppError::Database(e.to_string()));
                            let _ = reply.send(res);
                        }
                        FbCommand::ServerVersion(reply) => {
                            let res = conn
                                .query_first::<_, (String,)>(
                                    "SELECT RDB$GET_CONTEXT('SYSTEM', 'ENGINE_VERSION') FROM RDB$DATABASE",
                                    (),
                                )
                                .map(|opt| {
                                    opt.map(|(v,)| format!("Firebird {v}"))
                                        .unwrap_or_else(|| "Firebird 3.0+".into())
                                })
                                .map_err(|e| AppError::Database(e.to_string()));
                            let _ = reply.send(res);
                        }
                        FbCommand::CurrentSessionId(reply) => {
                            let res = conn
                                .query_first::<_, (i64,)>(
                                    "SELECT CURRENT_CONNECTION FROM RDB$DATABASE",
                                    (),
                                )
                                .map(|opt| {
                                    opt.map(|(id,)| id.to_string())
                                        .unwrap_or_else(|| "0".into())
                                })
                                .map_err(|e| AppError::Database(e.to_string()));
                            let _ = reply.send(res);
                        }
                        FbCommand::ExecuteQuery { sql, reply } => {
                            let start = Instant::now();
                            let trimmed = sql.trim().trim_end_matches(';');
                            let upper = trimmed.to_uppercase();
                            let returns_rows = upper.starts_with("SELECT")
                                || upper.starts_with("WITH")
                                || upper.contains(" RETURNING ");

                            let res = if returns_rows {
                                conn.query::<_, Row>(trimmed, ())
                                    .map(|rows_raw| build_fb_rows_result(rows_raw, start))
                                    .map_err(|e| AppError::Database(e.to_string()))
                            } else {
                                conn.execute(trimmed, ())
                                    .map(|affected| QueryExecutionData {
                                        columns: vec![],
                                        rows: vec![],
                                        affected_rows: Some(affected as u64),
                                        duration_ms: start.elapsed().as_millis() as u64,
                                        message: format!(
                                            "Comando executado com sucesso no Firebird. {affected} linha(s) afetada(s)."
                                        ),
                                    })
                                    .map_err(|e| AppError::Database(e.to_string()))
                            };
                            let _ = reply.send(res);
                        }
                        FbCommand::PrepareAndPlan { sql, reply } => {
                            let trimmed = sql.trim().trim_end_matches(';');
                            let prep_outcome: Result<Result<(), String>, AppError> = {
                                match Transaction::new(
                                    &mut conn,
                                    TransactionConfiguration::default(),
                                ) {
                                    Ok(mut tr) => {
                                        let prep_result = tr
                                            .prepare(trimmed, false)
                                            .map(|_| ())
                                            .map_err(|e| e.to_string());
                                        // Finaliza imediatamente para nunca segurar OAT
                                        let _ = tr.rollback();
                                        Ok(prep_result)
                                    }
                                    Err(e) => Err(AppError::Database(e.to_string())),
                                }
                            };

                            let res = match prep_outcome {
                                Ok(Ok(())) => {
                                    let plan_text = fetch_firebird_execution_plan(
                                        &dll_path,
                                        &cfg_clone,
                                        trimmed,
                                    );
                                    let mut table_hints = Vec::new();
                                    if let Some(ref plan) = plan_text {
                                        for (tbl, is_full) in extract_fb_plan_tables(plan) {
                                            if let Ok(Some((pages, stats))) = conn
                                                .query_first::<_, (Option<i64>, Option<f64>)>(
                                                    "SELECT
                                                        (SELECT COUNT(*) FROM RDB$PAGES p
                                                         WHERE p.RDB$RELATION_ID = r.RDB$RELATION_ID
                                                           AND p.RDB$PAGE_TYPE = 4),
                                                        (SELECT FIRST 1 i.RDB$STATISTICS
                                                         FROM RDB$RELATION_CONSTRAINTS rc
                                                         JOIN RDB$INDICES i ON i.RDB$INDEX_NAME = rc.RDB$INDEX_NAME
                                                         WHERE rc.RDB$RELATION_NAME = r.RDB$RELATION_NAME
                                                           AND rc.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY'
                                                           AND i.RDB$STATISTICS > 0)
                                                     FROM RDB$RELATIONS r
                                                     WHERE TRIM(r.RDB$RELATION_NAME) = ?",
                                                    (tbl.to_uppercase(),),
                                                )
                                            {
                                                let pointer_pages =
                                                    pages.unwrap_or(0).max(0) as u64;
                                                let approx_rows = stats.and_then(|s| {
                                                    if s > 0.0 && s.is_finite() {
                                                        Some((1.0 / s).round() as u64)
                                                    } else {
                                                        None
                                                    }
                                                });
                                                table_hints.push(TableStorageHint {
                                                    table_name: tbl,
                                                    approx_rows,
                                                    pointer_pages,
                                                    full_scan: is_full,
                                                });
                                            }
                                        }
                                    }
                                    Ok(PrepareInspectResult {
                                        valid: true,
                                        plan_text,
                                        error_code: None,
                                        error_message: None,
                                        result_columns: vec![],
                                        table_hints,
                                    })
                                }
                                Ok(Err(err_msg)) => Ok(PrepareInspectResult {
                                    valid: false,
                                    plan_text: None,
                                    error_code: None,
                                    error_message: Some(err_msg),
                                    result_columns: vec![],
                                    table_hints: vec![],
                                }),
                                Err(e) => Err(e),
                            };
                            let _ = reply.send(res);
                        }
                        FbCommand::ListTables(reply) => {
                            let res = conn
                                .query::<_, (String, i16)>(
                                    "SELECT TRIM(RDB$RELATION_NAME), COALESCE(RDB$RELATION_TYPE, 0)
                                     FROM RDB$RELATIONS
                                     WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0
                                     ORDER BY 1",
                                    (),
                                )
                                .map(|rows| {
                                    rows.into_iter()
                                        .map(|(name, rel_type)| TableSummary {
                                            schema: None,
                                            name,
                                            table_type: if rel_type == 1 {
                                                "VIEW".into()
                                            } else {
                                                "TABLE".into()
                                            },
                                        })
                                        .collect()
                                })
                                .map_err(|e| AppError::Database(e.to_string()));
                            let _ = reply.send(res);
                        }
                        FbCommand::ListColumns { table, reply } => {
                            let res = conn
                                .query::<_, (String, i16, i16, i16)>(
                                    "SELECT TRIM(rf.RDB$FIELD_NAME),
                                            COALESCE(f.RDB$FIELD_TYPE, 0),
                                            COALESCE(rf.RDB$NULL_FLAG, 0),
                                            CASE WHEN EXISTS (
                                                SELECT 1
                                                FROM RDB$RELATION_CONSTRAINTS rc
                                                JOIN RDB$INDEX_SEGMENTS iseg ON iseg.RDB$INDEX_NAME = rc.RDB$INDEX_NAME
                                                WHERE rc.RDB$RELATION_NAME = rf.RDB$RELATION_NAME
                                                  AND rc.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY'
                                                  AND iseg.RDB$FIELD_NAME = rf.RDB$FIELD_NAME
                                            ) THEN 1 ELSE 0 END
                                     FROM RDB$RELATION_FIELDS rf
                                     JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = rf.RDB$FIELD_SOURCE
                                     WHERE TRIM(rf.RDB$RELATION_NAME) = ?
                                     ORDER BY rf.RDB$FIELD_POSITION",
                                    (table.to_uppercase(),),
                                )
                                .map(|rows| {
                                    rows.into_iter()
                                        .map(|(name, ftype, null_flag, is_pk)| ColumnSchema {
                                            name,
                                            data_type: fb_field_type_label(ftype),
                                            nullable: null_flag == 0,
                                            is_primary_key: is_pk == 1,
                                        })
                                        .collect()
                                })
                                .map_err(|e| AppError::Database(e.to_string()));
                            let _ = reply.send(res);
                        }
                        FbCommand::ListProcedures(reply) => {
                            let res = conn
                                .query::<_, (String, Option<String>)>(
                                    "SELECT TRIM(RDB$PROCEDURE_NAME),
                                            CAST(SUBSTRING(RDB$PROCEDURE_SOURCE FROM 1 FOR 16000) AS VARCHAR(16000))
                                     FROM RDB$PROCEDURES
                                     WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0
                                     ORDER BY 1",
                                    (),
                                )
                                .map(|rows| {
                                    rows.into_iter()
                                        .map(|(name, source)| ProcedureSummary {
                                            schema: None,
                                            name,
                                            routine_type: "PROCEDURE".into(),
                                            source: source.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                                        })
                                        .collect()
                                })
                                .map_err(|e| AppError::Database(e.to_string()));
                            let _ = reply.send(res);
                        }
                        FbCommand::ListTriggers { table, reply } => {
                            type FbTrigRow = (String, String, i64, i16, Option<String>);
                            let raw_res = if let Some(tbl) = table {
                                conn.query::<_, FbTrigRow>(
                                    "SELECT TRIM(RDB$TRIGGER_NAME),
                                            TRIM(COALESCE(RDB$RELATION_NAME, '')),
                                            CAST(COALESCE(RDB$TRIGGER_TYPE, 0) AS BIGINT),
                                            COALESCE(RDB$TRIGGER_INACTIVE, 0),
                                            CAST(SUBSTRING(RDB$TRIGGER_SOURCE FROM 1 FOR 16000) AS VARCHAR(16000))
                                     FROM RDB$TRIGGERS
                                     WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0
                                       AND TRIM(COALESCE(RDB$RELATION_NAME, '')) = ?
                                     ORDER BY 1",
                                    (tbl.to_uppercase(),),
                                )
                            } else {
                                conn.query::<_, FbTrigRow>(
                                    "SELECT TRIM(RDB$TRIGGER_NAME),
                                            TRIM(COALESCE(RDB$RELATION_NAME, '')),
                                            CAST(COALESCE(RDB$TRIGGER_TYPE, 0) AS BIGINT),
                                            COALESCE(RDB$TRIGGER_INACTIVE, 0),
                                            CAST(SUBSTRING(RDB$TRIGGER_SOURCE FROM 1 FOR 16000) AS VARCHAR(16000))
                                     FROM RDB$TRIGGERS
                                     WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0
                                     ORDER BY 2, 1",
                                    (),
                                )
                            };

                            let res = raw_res
                                .map(|rows| {
                                    rows.into_iter()
                                        .map(|(name, rel_name, ttype, inactive, source)| TriggerSummary {
                                            schema: None,
                                            name,
                                            table_name: rel_name,
                                            timing_event: fb_trigger_type_label(ttype),
                                            is_active: inactive == 0,
                                            source: source.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                                        })
                                        .collect()
                                })
                                .map_err(|e| AppError::Database(e.to_string()));
                            let _ = reply.send(res);
                        }
                        FbCommand::ListTableDependencies { table, reply } => {
                            let target = table.to_uppercase();
                            let mut deps: Vec<TableDependency> = Vec::new();

                            // 1. FKs de saída (esta tabela referencia outra)
                            if let Ok(rows) = conn.query::<_, (String, String)>(
                                "SELECT TRIM(rc.RDB$CONSTRAINT_NAME),
                                        TRIM(rc2.RDB$RELATION_NAME)
                                 FROM RDB$RELATION_CONSTRAINTS rc
                                 JOIN RDB$REF_CONSTRAINTS refc ON refc.RDB$CONSTRAINT_NAME = rc.RDB$CONSTRAINT_NAME
                                 JOIN RDB$RELATION_CONSTRAINTS rc2 ON rc2.RDB$CONSTRAINT_NAME = refc.RDB$CONST_NAME_UQ
                                 WHERE TRIM(rc.RDB$RELATION_NAME) = ?
                                   AND rc.RDB$CONSTRAINT_TYPE = 'FOREIGN KEY'
                                 ORDER BY 2, 1",
                                (target.clone(),),
                            ) {
                                for (fk_name, target_tbl) in rows {
                                    deps.push(TableDependency {
                                        direction: "references".into(),
                                        object_type: "TABLE (FK)".into(),
                                        object_name: target_tbl,
                                        detail: format!("Foreign Key: {fk_name}"),
                                    });
                                }
                            }

                            // 2. FKs de entrada (outras tabelas referenciam esta)
                            if let Ok(rows) = conn.query::<_, (String, String)>(
                                "SELECT TRIM(rc.RDB$CONSTRAINT_NAME),
                                        TRIM(rc.RDB$RELATION_NAME)
                                 FROM RDB$RELATION_CONSTRAINTS rc
                                 JOIN RDB$REF_CONSTRAINTS refc ON refc.RDB$CONSTRAINT_NAME = rc.RDB$CONSTRAINT_NAME
                                 JOIN RDB$RELATION_CONSTRAINTS rc2 ON rc2.RDB$CONSTRAINT_NAME = refc.RDB$CONST_NAME_UQ
                                 WHERE TRIM(rc2.RDB$RELATION_NAME) = ?
                                   AND rc.RDB$CONSTRAINT_TYPE = 'FOREIGN KEY'
                                 ORDER BY 2, 1",
                                (target.clone(),),
                            ) {
                                for (fk_name, child_tbl) in rows {
                                    deps.push(TableDependency {
                                        direction: "referenced_by".into(),
                                        object_type: "TABLE (FK)".into(),
                                        object_name: child_tbl,
                                        detail: format!("Referenciada via FK: {fk_name}"),
                                    });
                                }
                            }

                            // 3. Dependências estruturais em RDB$DEPENDENCIES (Views, Triggers, Procedures, etc.)
                            if let Ok(rows) = conn.query::<_, (String, i16)>(
                                "SELECT DISTINCT TRIM(RDB$DEPENDENT_NAME),
                                        COALESCE(RDB$DEPENDENT_TYPE, 0)
                                 FROM RDB$DEPENDENCIES
                                 WHERE TRIM(RDB$DEPENDED_ON_NAME) = ?
                                 ORDER BY 2, 1",
                                (target,),
                            ) {
                                for (dep_name, dep_type) in rows {
                                    deps.push(TableDependency {
                                        direction: "referenced_by".into(),
                                        object_type: fb_object_type_label(dep_type),
                                        object_name: dep_name,
                                        detail: "Dependência direta (RDB$DEPENDENCIES)".into(),
                                    });
                                }
                            }

                            let _ = reply.send(Ok(deps));
                        }
                        FbCommand::ListActiveSessions(reply) => {
                            let self_id = conn
                                .query_first::<_, (i64,)>(
                                    "SELECT CURRENT_CONNECTION FROM RDB$DATABASE",
                                    (),
                                )
                                .map(|opt| {
                                    opt.map(|(id,)| id.to_string())
                                        .unwrap_or_else(|| "0".into())
                                })
                                .map_err(|e| AppError::Database(e.to_string()));

                            let res = match self_id {
                                Ok(self_id) => {
                                    match Transaction::new(
                                        &mut conn,
                                        TransactionConfiguration::default(),
                                    ) {
                                        Ok(mut tr) => {
                                            let query_res =
                                                tr.query::<_, FbMonRow>(FB_MON_SESSIONS_SQL, ());
                                            // Obrigatório: COMMIT para renovar snapshot MON$ e não segurar OAT
                                            let commit_res = tr.commit();
                                            match (query_res, commit_res) {
                                                (Ok(rows), Ok(())) => Ok(map_fb_sessions(
                                                    rows,
                                                    &self_id,
                                                    &cfg_clone.profile.database_name,
                                                )),
                                                (Err(e), _) => Err(AppError::Database(e.to_string())),
                                                (_, Err(e)) => Err(AppError::Database(format!(
                                                    "COMMIT monitoramento Firebird: {e}"
                                                ))),
                                            }
                                        }
                                        Err(e) => Err(AppError::Database(e.to_string())),
                                    }
                                }
                                Err(e) => Err(e),
                            };
                            let _ = reply.send(res);
                        }
                        FbCommand::KillSession { target, reply } => {
                            let self_id = conn
                                .query_first::<_, (i64,)>(
                                    "SELECT CURRENT_CONNECTION FROM RDB$DATABASE",
                                    (),
                                )
                                .map(|opt| {
                                    opt.map(|(id,)| id.to_string())
                                        .unwrap_or_else(|| "0".into())
                                })
                                .map_err(|e| AppError::Database(e.to_string()));

                            let res = match self_id {
                                Ok(self_id) => {
                                    // Snapshot rápido para validar MON$SYSTEM_FLAG antes do kill
                                    let known_sessions = Transaction::new(
                                        &mut conn,
                                        TransactionConfiguration::default(),
                                    )
                                    .ok()
                                    .and_then(|mut tr| {
                                        let rows =
                                            tr.query::<_, FbMonRow>(FB_MON_SESSIONS_SQL, ()).ok();
                                        let _ = tr.commit();
                                        rows.map(|r| {
                                            map_fb_sessions(
                                                r,
                                                &self_id,
                                                &cfg_clone.profile.database_name,
                                            )
                                        })
                                    });

                                    let known = known_sessions.as_ref().and_then(|list| {
                                        list.iter().find(|s| s.session_id == target.session_id)
                                    });

                                    match KillSafetyGuard::validate(
                                        EngineKind::Firebird,
                                        &self_id,
                                        &target,
                                        known,
                                    ) {
                                        Ok(id) => match Transaction::new(
                                            &mut conn,
                                            TransactionConfiguration::default(),
                                        ) {
                                            Ok(mut tr) => {
                                                let exec_res = match target.action {
                                                    KillAction::CancelQuery => tr
                                                        .execute(
                                                            "DELETE FROM MON$STATEMENTS WHERE MON$STATEMENT_ID = ?",
                                                            (id,),
                                                        )
                                                        .map(|_| {
                                                            format!("Cancelamento enviado para MON$STATEMENT_ID {id}")
                                                        }),
                                                    KillAction::TerminateSession => tr
                                                        .execute(
                                                            "DELETE FROM MON$ATTACHMENTS WHERE MON$ATTACHMENT_ID = ? AND COALESCE(MON$SYSTEM_FLAG, 0) = 0",
                                                            (id,),
                                                        )
                                                        .map(|_| {
                                                            format!("Encerramento enviado para MON$ATTACHMENT_ID {id}")
                                                        }),
                                                };
                                                match exec_res {
                                                    Ok(label) => tr
                                                        .commit()
                                                        .map(|_| {
                                                            format!(
                                                                "{label} (confirmado via COMMIT)."
                                                            )
                                                        })
                                                        .map_err(|e| {
                                                            AppError::Database(format!(
                                                                "Falha ao confirmar kill no Firebird: {e}"
                                                            ))
                                                        }),
                                                    Err(e) => {
                                                        let _ = tr.rollback();
                                                        Err(AppError::Database(e.to_string()))
                                                    }
                                                }
                                            }
                                            Err(e) => Err(AppError::Database(e.to_string())),
                                        },
                                        Err(e) => Err(e),
                                    }
                                }
                                Err(e) => Err(e),
                            };
                            let _ = reply.send(res);
                        }
                        FbCommand::Close(reply) => {
                            let res = conn
                                .close()
                                .map_err(|e| AppError::Database(e.to_string()));
                            let _ = reply.send(res);
                            break;
                        }
                    }
                }
            })
            .map_err(|e| AppError::Connection(format!("Falha ao iniciar worker Firebird: {e}")))?;

        ready_rx
            .await
            .map_err(|_| AppError::Connection("Worker Firebird encerrou inesperadamente.".into()))??;

        Ok(Self { tx: cmd_tx })
    }

    async fn call<T>(&self, build: impl FnOnce(oneshot::Sender<AppResult<T>>) -> FbCommand) -> AppResult<T> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(build(tx))
            .map_err(|_| AppError::Connection("Sessão Firebird já foi encerrada.".into()))?;
        rx.await
            .map_err(|_| AppError::Connection("Worker Firebird não respondeu.".into()))?
    }
}

#[async_trait]
impl DatabaseAdapter for FirebirdAdapter {
    fn engine(&self) -> EngineKind {
        EngineKind::Firebird
    }

    async fn ping(&self) -> AppResult<u64> {
        self.call(FbCommand::Ping).await
    }

    async fn server_version(&self) -> AppResult<String> {
        self.call(FbCommand::ServerVersion).await
    }

    async fn current_session_id(&self) -> AppResult<String> {
        self.call(FbCommand::CurrentSessionId).await
    }

    async fn execute_query(&self, sql: &str) -> AppResult<QueryExecutionData> {
        let owned = sql.to_string();
        self.call(|reply| FbCommand::ExecuteQuery { sql: owned, reply })
            .await
    }

    async fn prepare_and_plan(&self, sql: &str) -> AppResult<PrepareInspectResult> {
        let owned = sql.to_string();
        self.call(|reply| FbCommand::PrepareAndPlan { sql: owned, reply })
            .await
    }

    async fn list_tables(&self) -> AppResult<Vec<TableSummary>> {
        self.call(FbCommand::ListTables).await
    }

    async fn list_columns(&self, _schema: Option<&str>, table: &str) -> AppResult<Vec<ColumnSchema>> {
        let owned = table.to_string();
        self.call(|reply| FbCommand::ListColumns {
            table: owned,
            reply,
        })
        .await
    }

    async fn list_procedures(&self) -> AppResult<Vec<ProcedureSummary>> {
        self.call(FbCommand::ListProcedures).await
    }

    async fn list_triggers(&self, table: Option<&str>) -> AppResult<Vec<TriggerSummary>> {
        let owned = table.map(|s| s.to_string());
        self.call(|reply| FbCommand::ListTriggers {
            table: owned,
            reply,
        })
        .await
    }

    async fn list_table_dependencies(
        &self,
        _schema: Option<&str>,
        table: &str,
    ) -> AppResult<Vec<TableDependency>> {
        let owned = table.to_string();
        self.call(|reply| FbCommand::ListTableDependencies {
            table: owned,
            reply,
        })
        .await
    }

    async fn list_active_sessions(&self) -> AppResult<Vec<SessionInfo>> {
        self.call(FbCommand::ListActiveSessions).await
    }

    async fn kill_session(&self, target: &KillTargetRequest) -> AppResult<String> {
        let owned = target.clone();
        self.call(|reply| FbCommand::KillSession {
            target: owned,
            reply,
        })
        .await
    }

    async fn close(&self) -> AppResult<()> {
        let _ = self.call(FbCommand::Close).await;
        Ok(())
    }
}

/// Detecta automaticamente `fbclient.dll` (Firebird 5.0 -> 4.0 -> 3.0) no Windows ou usa o caminho customizado.
pub fn resolve_fbclient_path(custom: Option<&str>) -> AppResult<PathBuf> {
    if let Some(p) = custom.map(str::trim).filter(|s| !s.is_empty()) {
        let path = PathBuf::from(p);
        if path.exists() {
            return Ok(path);
        }
        return Err(AppError::Connection(format!(
            "Biblioteca Firebird customizada não encontrada em: {}",
            path.display()
        )));
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources").join("firebird").join("fbclient.dll"));
            candidates.push(dir.join("fbclient.dll"));
        }
    }

    #[cfg(target_os = "windows")]
    {
        candidates.push(PathBuf::from(r"C:\Program Files\Firebird\Firebird_5_0\fbclient.dll"));
        candidates.push(PathBuf::from(r"C:\Program Files\Firebird\Firebird_4_0\fbclient.dll"));
        candidates.push(PathBuf::from(r"C:\Program Files\Firebird\Firebird_3_0\fbclient.dll"));
        candidates.push(PathBuf::from(r"C:\Windows\System32\fbclient.dll"));
    }

    #[cfg(not(target_os = "windows"))]
    {
        candidates.push(PathBuf::from("/usr/lib/x86_64-linux-gnu/libfbclient.so.2"));
        candidates.push(PathBuf::from("/usr/lib/libfbclient.so"));
        candidates.push(PathBuf::from("/opt/firebird/lib/libfbclient.so"));
    }

    for candidate in candidates {
        if candidate.exists() {
            return Ok(candidate);
        }
    }

    // Fallback autônomo embutido (standalone em PCs sem Firebird ou VC++ Redistributable instalado)
    #[cfg(target_os = "windows")]
    {
        if let Ok(embedded) = extract_embedded_firebird_runtime() {
            return Ok(embedded);
        }
        Ok(PathBuf::from("fbclient.dll"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(PathBuf::from("libfbclient.so"))
    }
}

#[cfg(target_os = "windows")]
static FB_EXTRACT_LOCK: Mutex<()> = Mutex::new(());

#[cfg(target_os = "windows")]
const EMBEDDED_FB_FILES: &[(&str, &[u8])] = &[
    ("fbclient.dll", include_bytes!("../../resources/firebird/fbclient.dll")),
    ("msvcp140.dll", include_bytes!("../../resources/firebird/msvcp140.dll")),
    ("vcruntime140.dll", include_bytes!("../../resources/firebird/vcruntime140.dll")),
    ("zlib1.dll", include_bytes!("../../resources/firebird/zlib1.dll")),
    ("firebird.msg", include_bytes!("../../resources/firebird/firebird.msg")),
    ("firebird.conf", include_bytes!("../../resources/firebird/firebird.conf")),
    ("plugins/srp.dll", include_bytes!("../../resources/firebird/plugins/srp.dll")),
    ("plugins/chacha.dll", include_bytes!("../../resources/firebird/plugins/chacha.dll")),
    ("plugins/legacy_auth.dll", include_bytes!("../../resources/firebird/plugins/legacy_auth.dll")),
];

#[cfg(target_os = "windows")]
fn extract_embedded_firebird_runtime() -> std::io::Result<PathBuf> {
    let _guard = FB_EXTRACT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let runtime_dir = base
        .join("MultiDatabaseStudio")
        .join("runtime")
        .join("firebird-4.0");
    std::fs::create_dir_all(runtime_dir.join("plugins"))?;

    for (rel_path, bytes) in EMBEDDED_FB_FILES {
        let dest = runtime_dir.join(rel_path);
        let needs_write = match std::fs::metadata(&dest) {
            Ok(meta) => meta.len() != bytes.len() as u64,
            Err(_) => true,
        };
        if needs_write {
            std::fs::write(&dest, bytes)?;
        }
    }

    Ok(runtime_dir.join("fbclient.dll"))
}

#[cfg(target_os = "windows")]
fn prepare_windows_dll_search_path(dll_path: &Path) {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetDllDirectoryW(lpPathName: *const u16) -> i32;
    }

    if let Some(dir) = dll_path.parent() {
        if dir.exists() {
            let wide: Vec<u16> = dir
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            // SAFETY: Ponteiro válido null-terminated UTF-16 durante a chamada síncrona da API Win32.
            unsafe {
                let _ = SetDllDirectoryW(wide.as_ptr());
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn prepare_windows_dll_search_path(_dll_path: &Path) {}

#[cfg(target_os = "windows")]
fn fetch_firebird_execution_plan(
    dll_path: &Path,
    cfg: &ResolvedConnectionConfig,
    sql: &str,
) -> Option<String> {
    use std::ffi::{c_char, c_int, c_short, c_uint, c_ushort, c_void, CString};
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    type HModule = *mut c_void;
    type IscStatus = isize;
    type FbHandle = c_uint;

    #[repr(C)]
    struct IscTeb {
        db_handle: *mut FbHandle,
        tpb_len: usize,
        tpb_ptr: *const u8,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(lpLibFileName: *const u16) -> HModule;
        fn GetProcAddress(hModule: HModule, lpProcName: *const c_char) -> *const c_void;
        fn FreeLibrary(hLibModule: HModule) -> c_int;
    }

    type FnAttach = unsafe extern "C" fn(
        *mut IscStatus,
        c_short,
        *const c_char,
        *mut FbHandle,
        c_short,
        *const c_char,
    ) -> IscStatus;
    type FnDetach = unsafe extern "C" fn(*mut IscStatus, *mut FbHandle) -> IscStatus;
    type FnStartMultiple =
        unsafe extern "C" fn(*mut IscStatus, *mut FbHandle, c_short, *mut c_void) -> IscStatus;
    type FnRollback = unsafe extern "C" fn(*mut IscStatus, *mut FbHandle) -> IscStatus;
    type FnAllocStmt =
        unsafe extern "C" fn(*mut IscStatus, *mut FbHandle, *mut FbHandle) -> IscStatus;
    type FnPrepare = unsafe extern "C" fn(
        *mut IscStatus,
        *mut FbHandle,
        *mut FbHandle,
        c_ushort,
        *const c_char,
        c_ushort,
        *mut c_void,
    ) -> IscStatus;
    type FnSqlInfo = unsafe extern "C" fn(
        *mut IscStatus,
        *mut FbHandle,
        c_short,
        *const c_char,
        c_short,
        *mut c_char,
    ) -> IscStatus;
    type FnFreeStmt = unsafe extern "C" fn(*mut IscStatus, *mut FbHandle, c_ushort) -> IscStatus;

    let wide_path: Vec<u16> = dll_path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let hmod = LoadLibraryW(wide_path.as_ptr());
        if hmod.is_null() {
            return None;
        }

        macro_rules! load_sym {
            ($name:literal, $ty:ty) => {{
                let cname = CString::new($name).ok()?;
                let ptr = GetProcAddress(hmod, cname.as_ptr());
                if ptr.is_null() {
                    FreeLibrary(hmod);
                    return None;
                }
                std::mem::transmute::<*const c_void, $ty>(ptr)
            }};
        }

        let isc_attach: FnAttach = load_sym!("isc_attach_database", FnAttach);
        let isc_detach: FnDetach = load_sym!("isc_detach_database", FnDetach);
        let isc_start_multiple: FnStartMultiple = load_sym!("isc_start_multiple", FnStartMultiple);
        let isc_rollback: FnRollback = load_sym!("isc_rollback_transaction", FnRollback);
        let isc_alloc_stmt: FnAllocStmt = load_sym!("isc_dsql_allocate_statement", FnAllocStmt);
        let isc_prepare: FnPrepare = load_sym!("isc_dsql_prepare", FnPrepare);
        let isc_sql_info: FnSqlInfo = load_sym!("isc_dsql_sql_info", FnSqlInfo);
        let isc_free_stmt: FnFreeStmt = load_sym!("isc_dsql_free_statement", FnFreeStmt);

        let db_conn_str = format!(
            "{}/{}:{}",
            cfg.profile.host, cfg.profile.port, cfg.profile.database_name
        );
        let db_bytes = db_conn_str.as_bytes();
        if db_bytes.len() > i16::MAX as usize {
            FreeLibrary(hmod);
            return None;
        }

        // Monta DPB padrão Firebird (versão 1 + usuário + senha + charset + role + dialeto 3)
        let mut dpb: Vec<u8> = Vec::with_capacity(128);
        dpb.push(1); // isc_dpb_version1

        let user_bytes = cfg.profile.username.as_bytes();
        if !user_bytes.is_empty() && user_bytes.len() <= 255 {
            dpb.push(28); // isc_dpb_user_name
            dpb.push(user_bytes.len() as u8);
            dpb.extend_from_slice(user_bytes);
        }

        let pass_bytes = cfg.password.as_bytes();
        if !pass_bytes.is_empty() && pass_bytes.len() <= 255 {
            dpb.push(29); // isc_dpb_password
            dpb.push(pass_bytes.len() as u8);
            dpb.extend_from_slice(pass_bytes);
        }

        let charset_name = cfg
            .profile
            .extra_options
            .charset
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("UTF8");
        let cs_bytes = charset_name.as_bytes();
        if cs_bytes.len() <= 255 {
            dpb.push(48); // isc_dpb_lc_ctype
            dpb.push(cs_bytes.len() as u8);
            dpb.extend_from_slice(cs_bytes);
        }

        if let Some(role) = cfg
            .profile
            .extra_options
            .role
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            let rb = role.as_bytes();
            if rb.len() <= 255 {
                dpb.push(60); // isc_dpb_sql_role_name
                dpb.push(rb.len() as u8);
                dpb.extend_from_slice(rb);
            }
        }

        dpb.extend_from_slice(&[63, 1, 3]); // isc_dpb_sql_dialect = 3

        let mut status = [0 as IscStatus; 20];
        let mut db_handle: FbHandle = 0;
        let mut tr_handle: FbHandle = 0;
        let mut stmt_handle: FbHandle = 0;

        let mut result: Option<String> = None;

        if isc_attach(
            status.as_mut_ptr(),
            db_bytes.len() as c_short,
            db_bytes.as_ptr() as *const c_char,
            &mut db_handle,
            dpb.len() as c_short,
            dpb.as_ptr() as *const c_char,
        ) == 0
            && db_handle != 0
        {
            // Transação write + read_committed + rec_version + nowait (nunca executada, sempre rollback)
            let tpb: [u8; 5] = [3, 9, 15, 17, 7];
            let mut teb = IscTeb {
                db_handle: &mut db_handle,
                tpb_len: tpb.len(),
                tpb_ptr: tpb.as_ptr(),
            };

            if isc_start_multiple(
                status.as_mut_ptr(),
                &mut tr_handle,
                1,
                &mut teb as *mut IscTeb as *mut c_void,
            ) == 0
                && tr_handle != 0
            {
                if isc_alloc_stmt(status.as_mut_ptr(), &mut db_handle, &mut stmt_handle) == 0
                    && stmt_handle != 0
                {
                    let sql_bytes = sql.as_bytes();
                    if sql_bytes.len() <= u16::MAX as usize
                        && isc_prepare(
                            status.as_mut_ptr(),
                            &mut tr_handle,
                            &mut stmt_handle,
                            sql_bytes.len() as c_ushort,
                            sql_bytes.as_ptr() as *const c_char,
                            3, // SQL dialect 3
                            ptr::null_mut(),
                        ) == 0
                    {
                        // 1. Plano detalhado (Firebird 3.0–5.0: isc_info_sql_explain_plan = 26)
                        let explained = query_fb_sql_info_string(
                            isc_sql_info,
                            &mut status,
                            &mut stmt_handle,
                            26,
                        );
                        // 2. Plano clássico (isc_info_sql_get_plan = 22)
                        let legacy = query_fb_sql_info_string(
                            isc_sql_info,
                            &mut status,
                            &mut stmt_handle,
                            22,
                        );

                        result = match (explained, legacy) {
                            (Some(exp), Some(leg)) => Some(format!(
                                "=== Plano Detalhado (Firebird Explained Plan) ===\n{exp}\n\n=== Plano Clássico ===\n{leg}"
                            )),
                            (Some(exp), None) => Some(exp),
                            (None, Some(leg)) => Some(leg),
                            (None, None) => None,
                        };
                    }

                    // DSQL_drop = 2
                    let _ = isc_free_stmt(status.as_mut_ptr(), &mut stmt_handle, 2);
                }

                let _ = isc_rollback(status.as_mut_ptr(), &mut tr_handle);
            }

            let _ = isc_detach(status.as_mut_ptr(), &mut db_handle);
        }

        FreeLibrary(hmod);
        result
    }
}

#[cfg(target_os = "windows")]
unsafe fn query_fb_sql_info_string(
    isc_sql_info: unsafe extern "C" fn(
        *mut isize,
        *mut std::ffi::c_uint,
        std::ffi::c_short,
        *const std::ffi::c_char,
        std::ffi::c_short,
        *mut std::ffi::c_char,
    ) -> isize,
    status: &mut [isize; 20],
    stmt_handle: &mut std::ffi::c_uint,
    info_tag: u8,
) -> Option<String> {
    let req = [info_tag as std::ffi::c_char];
    let mut buf = vec![0u8; 16384];

    if isc_sql_info(
        status.as_mut_ptr(),
        stmt_handle,
        req.len() as std::ffi::c_short,
        req.as_ptr(),
        buf.len() as std::ffi::c_short,
        buf.as_mut_ptr() as *mut std::ffi::c_char,
    ) != 0
    {
        return None;
    }

    parse_fb_plan_buffer(&buf, info_tag)
}

#[cfg(target_os = "windows")]
fn parse_fb_plan_buffer(buf: &[u8], expected_tag: u8) -> Option<String> {
    if buf.len() < 4 || buf[0] != expected_tag {
        return None;
    }
    let len = u16::from_le_bytes([buf[1], buf[2]]) as usize;
    if len == 0 || 3 + len > buf.len() {
        return None;
    }
    let text = String::from_utf8_lossy(&buf[3..3 + len]).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Extrai nomes de tabelas e flag de Full Scan a partir do Explained Plan do Firebird 3–5.
fn extract_fb_plan_tables(plan: &str) -> Vec<(String, bool)> {
    let mut out: Vec<(String, bool)> = Vec::new();
    for line in plan.lines() {
        let Some(idx) = line.find("Table \"") else {
            continue;
        };
        let rest = &line[idx + 7..];
        let Some(end_quote) = rest.find('"') else {
            continue;
        };
        let name = rest[..end_quote].trim();
        if name.is_empty() || name.to_uppercase().starts_with("RDB$") {
            continue;
        }
        let is_full = line.to_uppercase().contains("FULL SCAN");
        if let Some(existing) = out.iter_mut().find(|(n, _)| n.eq_ignore_ascii_case(name)) {
            existing.1 |= is_full;
        } else if out.len() < 8 {
            out.push((name.to_string(), is_full));
        }
    }
    out
}

#[cfg(not(target_os = "windows"))]
fn fetch_firebird_execution_plan(
    _dll_path: &Path,
    _cfg: &ResolvedConnectionConfig,
    _sql: &str,
) -> Option<String> {
    None
}

fn resolve_charset(name: Option<&str>) -> Charset {
    match name.unwrap_or("UTF8").to_uppercase().as_str() {
        "WIN1252" | "WIN_1252" => charset::WIN_1252,
        "ISO8859_1" | "ISO_8859_1" => charset::ISO_8859_1,
        "ASCII" => charset::ASCII,
        _ => charset::UTF_8,
    }
}

fn fb_sqltype_to_cell(val: SqlType) -> CellValue {
    match val {
        SqlType::Null => CellValue::Null,
        SqlType::Text(s) => CellValue::Text(s),
        SqlType::Integer(i) => CellValue::Number(i.to_string()),
        SqlType::Floating(f) => CellValue::Number(f.to_string()),
        SqlType::Boolean(b) => CellValue::Bool(b),
        SqlType::Binary(b) => CellValue::from_bytes(&b),
        SqlType::Timestamp(dt) => CellValue::DateTime(dt.format("%Y-%m-%d %H:%M:%S%.f").to_string()),
    }
}

fn fb_col_type_name(col: &Column) -> String {
    match &col.value {
        SqlType::Null => "NULL".into(),
        SqlType::Text(_) => "VARCHAR".into(),
        SqlType::Integer(_) => "INTEGER".into(),
        SqlType::Floating(_) => "DOUBLE".into(),
        SqlType::Boolean(_) => "BOOLEAN".into(),
        SqlType::Binary(_) => "BLOB".into(),
        SqlType::Timestamp(_) => "TIMESTAMP".into(),
    }
}

type FbMonRow = (
    i64,
    Option<i64>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<i16>,
    Option<i64>,
    Option<String>,
    Option<i16>,
);

const FB_MON_SESSIONS_SQL: &str = "SELECT a.MON$ATTACHMENT_ID,
        s.MON$STATEMENT_ID,
        TRIM(COALESCE(a.MON$USER, '')),
        TRIM(COALESCE(a.MON$REMOTE_ADDRESS, 'local')),
        TRIM(COALESCE(a.MON$REMOTE_PROCESS, '')),
        COALESCE(s.MON$STATE, a.MON$STATE),
        DATEDIFF(SECOND FROM COALESCE(s.MON$TIMESTAMP, a.MON$TIMESTAMP) TO CURRENT_TIMESTAMP),
        CAST(SUBSTRING(s.MON$SQL_TEXT FROM 1 FOR 2000) AS VARCHAR(2000)),
        COALESCE(a.MON$SYSTEM_FLAG, 0)
 FROM MON$ATTACHMENTS a
 LEFT JOIN MON$STATEMENTS s
   ON s.MON$ATTACHMENT_ID = a.MON$ATTACHMENT_ID
  AND s.MON$STATE = 1
 ORDER BY COALESCE(s.MON$STATE, 0) DESC, a.MON$TIMESTAMP ASC";

fn build_fb_rows_result(rows_raw: Vec<Row>, start: Instant) -> QueryExecutionData {
    let mut columns = Vec::new();
    let mut rows = Vec::new();

    for row in rows_raw {
        if columns.is_empty() {
            columns = row
                .cols
                .iter()
                .map(|c| ColumnMeta {
                    name: c.name.clone(),
                    data_type: fb_col_type_name(c),
                })
                .collect();
        }
        let cells = row
            .cols
            .into_iter()
            .map(|c| fb_sqltype_to_cell(c.value))
            .collect();
        rows.push(cells);
    }

    let count = rows.len();
    QueryExecutionData {
        columns,
        rows,
        affected_rows: None,
        duration_ms: start.elapsed().as_millis() as u64,
        message: format!("{count} linha(s) retornada(s)."),
    }
}

fn fb_field_type_label(code: i16) -> String {
    match code {
        7 => "SMALLINT",
        8 => "INTEGER",
        10 => "FLOAT",
        12 => "DATE",
        13 => "TIME",
        14 => "CHAR",
        16 => "BIGINT",
        23 => "BOOLEAN",
        24 => "DECFLOAT(16)",
        25 => "DECFLOAT(34)",
        26 => "INT128",
        27 => "DOUBLE PRECISION",
        28 => "TIME WITH TIME ZONE",
        29 => "TIMESTAMP WITH TIME ZONE",
        35 => "TIMESTAMP",
        37 => "VARCHAR",
        261 => "BLOB",
        _ => "UNKNOWN",
    }
    .into()
}

fn fb_trigger_type_label(code: i64) -> String {
    match code {
        1 => "BEFORE INSERT",
        2 => "AFTER INSERT",
        3 => "BEFORE UPDATE",
        4 => "AFTER UPDATE",
        5 => "BEFORE DELETE",
        6 => "AFTER DELETE",
        17 => "BEFORE INSERT OR UPDATE",
        18 => "AFTER INSERT OR UPDATE",
        25 => "BEFORE INSERT OR DELETE",
        26 => "AFTER INSERT OR DELETE",
        27 => "BEFORE UPDATE OR DELETE",
        28 => "AFTER UPDATE OR DELETE",
        113 => "BEFORE INSERT/UPDATE/DELETE",
        114 => "AFTER INSERT/UPDATE/DELETE",
        8192 => "ON CONNECT",
        8193 => "ON DISCONNECT",
        8194 => "ON TRANSACTION START",
        8195 => "ON TRANSACTION COMMIT",
        8196 => "ON TRANSACTION ROLLBACK",
        _ => "CUSTOM EVENT",
    }
    .into()
}

fn fb_object_type_label(code: i16) -> String {
    match code {
        0 => "TABLE",
        1 => "VIEW",
        2 => "TRIGGER",
        3 => "COMPUTED FIELD",
        5 => "PROCEDURE",
        7 => "EXCEPTION",
        15 => "FUNCTION",
        19 => "PACKAGE",
        _ => "OBJECT",
    }
    .into()
}

fn map_fb_sessions(rows: Vec<FbMonRow>, self_id: &str, db_name: &str) -> Vec<SessionInfo> {
    let short_db = std::path::Path::new(db_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(db_name)
        .to_string();
    rows.into_iter()
        .map(
            |(att_id, stmt_id, user, addr, proc_name, state_code, duration, sql_text, sys_flag)| {
                let sid = att_id.to_string();
                let is_self = sid == self_id;
                let is_system = sys_flag.unwrap_or(0) != 0;
                let state = match state_code.unwrap_or(0) {
                    1 => "active".into(),
                    2 => "stalled".into(),
                    _ => "idle".into(),
                };

                SessionInfo {
                    session_id: sid,
                    statement_id: stmt_id.map(|id| id.to_string()),
                    username: user.unwrap_or_default(),
                    database_name: Some(short_db.clone()),
                    client_addr: addr,
                    application_name: proc_name.filter(|s| !s.is_empty()),
                    state,
                    duration_secs: duration,
                    wait_event: None,
                    current_query: sql_text.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                    is_self,
                    is_system,
                    can_cancel_query: !is_self && !is_system && stmt_id.is_some(),
                    can_terminate: !is_self && !is_system,
                }
            },
        )
        .collect()
}
