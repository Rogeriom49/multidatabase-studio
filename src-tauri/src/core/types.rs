use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::storage::sqlite::EngineKind;

/// Valor normalizado de célula para trafegar com segurança entre Rust e TypeScript
/// sem perder precisão de BIGINT / INT128 / DECIMAL no Number do JavaScript.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum CellValue {
    Null,
    Bool(bool),
    Number(String),
    Text(String),
    DateTime(String),
    Json(String),
    Binary { byte_len: usize, preview: String },
}

impl CellValue {
    pub fn from_bytes(bytes: &[u8]) -> Self {
        let preview_len = bytes.len().min(16);
        let hex: String = bytes[..preview_len]
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<Vec<_>>()
            .join(" ");
        let preview = if bytes.len() > preview_len {
            format!("0x{hex}… ({} bytes)", bytes.len())
        } else {
            format!("0x{hex}")
        };
        CellValue::Binary {
            byte_len: bytes.len(),
            preview,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnMeta {
    pub name: String,
    pub data_type: String,
}

/// Resultado completo mantido no buffer da aba no backend (nunca enviado inteiro de uma vez à UI).
#[derive(Debug, Clone)]
pub struct QueryExecutionData {
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<CellValue>>,
    pub affected_rows: Option<u64>,
    pub duration_ms: u64,
    pub message: String,
}

/// Página leve trafegada pelo IPC Tauri para o grid virtualizado.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryResultPage {
    pub execution_id: String,
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<CellValue>>,
    pub offset: usize,
    pub limit: usize,
    pub total_rows: usize,
    pub affected_rows: Option<u64>,
    pub duration_ms: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableStorageHint {
    pub table_name: String,
    pub approx_rows: Option<u64>,
    pub pointer_pages: u64,
    pub full_scan: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrepareInspectResult {
    pub valid: bool,
    pub plan_text: Option<String>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub result_columns: Vec<ColumnMeta>,
    pub table_hints: Vec<TableStorageHint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableSummary {
    pub schema: Option<String>,
    pub name: String,
    pub table_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnSchema {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub is_primary_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcedureSummary {
    pub schema: Option<String>,
    pub name: String,
    pub routine_type: String,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TriggerSummary {
    pub schema: Option<String>,
    pub name: String,
    pub table_name: String,
    pub timing_event: String,
    pub is_active: bool,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableDependency {
    /// "references" (esta tabela depende de) ou "referenced_by" (usada por outro objeto)
    pub direction: String,
    pub object_type: String,
    pub object_name: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInfo {
    pub session_id: String,
    pub statement_id: Option<String>,
    pub username: String,
    pub database_name: Option<String>,
    pub client_addr: Option<String>,
    pub application_name: Option<String>,
    pub state: String,
    pub duration_secs: Option<i64>,
    pub wait_event: Option<String>,
    pub current_query: Option<String>,
    pub is_self: bool,
    pub is_system: bool,
    pub can_cancel_query: bool,
    pub can_terminate: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KillAction {
    CancelQuery,
    TerminateSession,
}

impl KillAction {
    pub fn as_str(&self) -> &'static str {
        match self {
            KillAction::CancelQuery => "cancel_query",
            KillAction::TerminateSession => "terminate_session",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KillTargetRequest {
    pub session_id: String,
    pub statement_id: Option<String>,
    pub action: KillAction,
    pub target_user: Option<String>,
    pub target_query: Option<String>,
}

/// Validador central de segurança no backend para impedir auto-kill,
/// derrubada de processos críticos do SGBD ou SQL Injection no comando KILL.
pub struct KillSafetyGuard;

impl KillSafetyGuard {
    pub fn validate(
        engine: EngineKind,
        self_session_id: &str,
        target: &KillTargetRequest,
        known_session: Option<&SessionInfo>,
    ) -> AppResult<i64> {
        let raw_id = match target.action {
            KillAction::CancelQuery if engine == EngineKind::Firebird => target
                .statement_id
                .as_deref()
                .ok_or_else(|| {
                    AppError::Validation(
                        "No Firebird, cancelar uma query exige um MON$STATEMENT_ID ativo.".into(),
                    )
                })?,
            _ => target.session_id.as_str(),
        };

        let parsed_id: i64 = raw_id.trim().parse().map_err(|_| {
            AppError::SecurityBlocked(format!(
                "Identificador de sessão inválido ('{raw_id}'). Apenas inteiros estritos são permitidos."
            ))
        })?;

        if parsed_id <= 0 {
            return Err(AppError::SecurityBlocked(
                "Identificador de sessão deve ser um inteiro positivo.".into(),
            ));
        }

        if target.session_id.trim() == self_session_id.trim() {
            return Err(AppError::SecurityBlocked(
                "Operação bloqueada: não é permitido encerrar a própria sessão de monitoramento do aplicativo."
                    .into(),
            ));
        }

        if let Some(info) = known_session {
            if info.is_self {
                return Err(AppError::SecurityBlocked(
                    "Operação bloqueada: sessão pertence ao próprio monitor.".into(),
                ));
            }
            if info.is_system {
                return Err(AppError::SecurityBlocked(
                    "Operação bloqueada: processo interno/crítico do SGBD não pode ser encerrado."
                        .into(),
                ));
            }
        }

        // Regra rígida adicional do SQL Server (SPIDs 1..=50 são internos do sistema)
        if engine == EngineKind::Mssql && parsed_id <= 50 {
            return Err(AppError::SecurityBlocked(format!(
                "Operação bloqueada: SPID {parsed_id} é reservado a processos internos do SQL Server (SPID <= 50)."
            )));
        }

        if engine == EngineKind::Mssql && target.action == KillAction::CancelQuery {
            return Err(AppError::Unsupported(
                "SQL Server não suporta cancelar apenas a query via SQL; utilize 'Encerrar Sessão' (KILL)."
                    .into(),
            ));
        }

        Ok(parsed_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kill_guard_blocks_self_system_spid_and_injection() {
        // Auto-kill bloqueado
        let req_self = KillTargetRequest {
            session_id: "1234".into(),
            statement_id: None,
            action: KillAction::TerminateSession,
            target_user: None,
            target_query: None,
        };
        assert!(KillSafetyGuard::validate(EngineKind::Postgres, "1234", &req_self, None).is_err());

        // SQL Injection bloqueado
        let req_inj = KillTargetRequest {
            session_id: "55; DROP TABLE users;".into(),
            statement_id: None,
            action: KillAction::TerminateSession,
            target_user: None,
            target_query: None,
        };
        assert!(KillSafetyGuard::validate(EngineKind::Mssql, "99", &req_inj, None).is_err());

        // SPID <= 50 no SQL Server bloqueado
        let req_spid = KillTargetRequest {
            session_id: "42".into(),
            statement_id: None,
            action: KillAction::TerminateSession,
            target_user: None,
            target_query: None,
        };
        assert!(KillSafetyGuard::validate(EngineKind::Mssql, "99", &req_spid, None).is_err());

        // Processo de sistema marcado em SessionInfo bloqueado
        let sys_info = SessionInfo {
            session_id: "88".into(),
            statement_id: None,
            username: "system".into(),
            database_name: None,
            client_addr: None,
            application_name: None,
            state: "active".into(),
            duration_secs: Some(10),
            wait_event: None,
            current_query: None,
            is_self: false,
            is_system: true,
            can_cancel_query: false,
            can_terminate: false,
        };
        let req_sys = KillTargetRequest {
            session_id: "88".into(),
            statement_id: None,
            action: KillAction::TerminateSession,
            target_user: None,
            target_query: None,
        };
        assert!(
            KillSafetyGuard::validate(EngineKind::Firebird, "10", &req_sys, Some(&sys_info))
                .is_err()
        );

        // Kill válido permitido
        let req_ok = KillTargetRequest {
            session_id: "77".into(),
            statement_id: None,
            action: KillAction::TerminateSession,
            target_user: Some("app_user".into()),
            target_query: None,
        };
        assert_eq!(
            KillSafetyGuard::validate(EngineKind::Mssql, "99", &req_ok, None).unwrap(),
            77
        );
    }
}
