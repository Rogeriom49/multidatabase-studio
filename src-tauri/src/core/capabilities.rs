use serde::{Deserialize, Serialize};

use crate::storage::sqlite::EngineKind;

/// Feature flags declarativas por SGBD para evitar gambiarras `if engine == ...` na UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriverCapabilities {
    pub engine: EngineKind,
    pub display_name: String,
    pub supports_cancel_query: bool,
    pub supports_terminate_session: bool,
    pub supports_explain_plan: bool,
    pub supports_prepare_inspect: bool,
    pub supports_schemas: bool,
    pub requires_explicit_tx_for_monitor: bool,
    pub default_port: u16,
    pub monitor_notes: String,
}

impl DriverCapabilities {
    pub fn for_engine(engine: EngineKind) -> Self {
        match engine {
            EngineKind::Firebird => Self {
                engine,
                display_name: "Firebird (3.0–5.0)".into(),
                supports_cancel_query: true,
                supports_terminate_session: true,
                supports_explain_plan: true,
                supports_prepare_inspect: true,
                supports_schemas: false,
                requires_explicit_tx_for_monitor: true,
                default_port: 3050,
                monitor_notes: "Leituras em MON$ renovam snapshot via COMMIT automático. Em servidores Classic, evite intervalos de polling abaixo de 3s.".into(),
            },
            EngineKind::Postgres => Self {
                engine,
                display_name: "PostgreSQL".into(),
                supports_cancel_query: true,
                supports_terminate_session: true,
                supports_explain_plan: true,
                supports_prepare_inspect: true,
                supports_schemas: true,
                requires_explicit_tx_for_monitor: false,
                default_port: 5432,
                monitor_notes: "Requer pg_read_all_stats para ver outras sessões e pg_signal_backend (ou superuser) para encerrar sessões de outros usuários.".into(),
            },
            EngineKind::Mysql => Self {
                engine,
                display_name: "MySQL / MariaDB".into(),
                supports_cancel_query: true,
                supports_terminate_session: true,
                supports_explain_plan: true,
                supports_prepare_inspect: true,
                supports_schemas: true,
                requires_explicit_tx_for_monitor: false,
                default_port: 3306,
                monitor_notes: "Usa performance_schema.processlist quando disponível (lock-free no MySQL 8.0.22+) com fallback para information_schema.PROCESSLIST.".into(),
            },
            EngineKind::Mssql => Self {
                engine,
                display_name: "SQL Server".into(),
                supports_cancel_query: false,
                supports_terminate_session: true,
                supports_explain_plan: true,
                supports_prepare_inspect: true,
                supports_schemas: true,
                requires_explicit_tx_for_monitor: false,
                default_port: 1433,
                monitor_notes: "SQL Server não possui cancelamento isolado de query via SQL; KILL encerra a sessão inteira e inicia rollback. Sessões com SPID <= 50 são bloqueadas.".into(),
            },
        }
    }
}
