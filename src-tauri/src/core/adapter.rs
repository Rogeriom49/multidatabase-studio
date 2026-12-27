use std::sync::Arc;

use async_trait::async_trait;

use crate::core::capabilities::DriverCapabilities;
use crate::core::types::{
    ColumnSchema, KillTargetRequest, PrepareInspectResult, ProcedureSummary, QueryExecutionData,
    SessionInfo, TableDependency, TableSummary, TriggerSummary,
};
use crate::error::AppResult;
use crate::ssh_tunnel::SshTunnelGuard;
use crate::storage::sqlite::{EngineKind, ResolvedConnectionConfig};

/// Contrato universal implementado por cada SGBD suportado.
#[async_trait]
pub trait DatabaseAdapter: Send + Sync {
    fn engine(&self) -> EngineKind;

    fn capabilities(&self) -> DriverCapabilities {
        DriverCapabilities::for_engine(self.engine())
    }

    async fn ping(&self) -> AppResult<u64>;

    async fn server_version(&self) -> AppResult<String>;

    async fn current_session_id(&self) -> AppResult<String>;

    async fn execute_query(&self, sql: &str) -> AppResult<QueryExecutionData>;

    async fn prepare_and_plan(&self, sql: &str) -> AppResult<PrepareInspectResult>;

    async fn list_tables(&self) -> AppResult<Vec<TableSummary>>;

    async fn list_columns(&self, schema: Option<&str>, table: &str) -> AppResult<Vec<ColumnSchema>>;

    async fn list_procedures(&self) -> AppResult<Vec<ProcedureSummary>>;

    async fn list_triggers(&self, table: Option<&str>) -> AppResult<Vec<TriggerSummary>>;

    async fn list_table_dependencies(
        &self,
        schema: Option<&str>,
        table: &str,
    ) -> AppResult<Vec<TableDependency>>;

    async fn list_active_sessions(&self) -> AppResult<Vec<SessionInfo>>;

    async fn kill_session(&self, target: &KillTargetRequest) -> AppResult<String>;

    async fn close(&self) -> AppResult<()>;
}

/// Wrapper transparente que mantém o Túnel SSH vivo enquanto a sessão do banco estiver ativa.
struct TunneledAdapter {
    inner: Arc<dyn DatabaseAdapter>,
    tunnel: SshTunnelGuard,
}

#[async_trait]
impl DatabaseAdapter for TunneledAdapter {
    fn engine(&self) -> EngineKind {
        self.inner.engine()
    }

    async fn ping(&self) -> AppResult<u64> {
        self.inner.ping().await
    }

    async fn server_version(&self) -> AppResult<String> {
        self.inner.server_version().await
    }

    async fn current_session_id(&self) -> AppResult<String> {
        self.inner.current_session_id().await
    }

    async fn execute_query(&self, sql: &str) -> AppResult<QueryExecutionData> {
        self.inner.execute_query(sql).await
    }

    async fn prepare_and_plan(&self, sql: &str) -> AppResult<PrepareInspectResult> {
        self.inner.prepare_and_plan(sql).await
    }

    async fn list_tables(&self) -> AppResult<Vec<TableSummary>> {
        self.inner.list_tables().await
    }

    async fn list_columns(&self, schema: Option<&str>, table: &str) -> AppResult<Vec<ColumnSchema>> {
        self.inner.list_columns(schema, table).await
    }

    async fn list_procedures(&self) -> AppResult<Vec<ProcedureSummary>> {
        self.inner.list_procedures().await
    }

    async fn list_triggers(&self, table: Option<&str>) -> AppResult<Vec<TriggerSummary>> {
        self.inner.list_triggers(table).await
    }

    async fn list_table_dependencies(
        &self,
        schema: Option<&str>,
        table: &str,
    ) -> AppResult<Vec<TableDependency>> {
        self.inner.list_table_dependencies(schema, table).await
    }

    async fn list_active_sessions(&self) -> AppResult<Vec<SessionInfo>> {
        self.inner.list_active_sessions().await
    }

    async fn kill_session(&self, target: &KillTargetRequest) -> AppResult<String> {
        self.inner.kill_session(target).await
    }

    async fn close(&self) -> AppResult<()> {
        let res = self.inner.close().await;
        self.tunnel.shutdown().await;
        res
    }
}

/// Factory central para instanciar o adapter correspondente ao SGBD escolhido,
/// encapsulando automaticamente em Túnel SSH quando configurado.
pub struct AdapterRegistry;

impl AdapterRegistry {
    pub async fn connect(config: &ResolvedConnectionConfig) -> AppResult<Arc<dyn DatabaseAdapter>> {
        let maybe_tunnel = if let Some(ssh) = config
            .profile
            .extra_options
            .ssh_tunnel
            .as_ref()
            .filter(|s| s.enabled)
        {
            let timeout = config
                .profile
                .extra_options
                .connect_timeout_secs
                .unwrap_or(15);
            let guard = SshTunnelGuard::start(
                ssh,
                config.ssh_secret.as_str(),
                &config.profile.host,
                config.profile.port,
                timeout,
            )
            .await?;
            Some(guard)
        } else {
            None
        };

        let mut effective_cfg = config.clone();
        if let Some(ref tunnel) = maybe_tunnel {
            effective_cfg.profile.host = "127.0.0.1".into();
            effective_cfg.profile.port = tunnel.local_port;
        }

        let inner: Arc<dyn DatabaseAdapter> = match effective_cfg.profile.engine {
            EngineKind::Postgres => {
                let adapter =
                    crate::drivers::postgres::PostgresAdapter::connect(&effective_cfg).await?;
                Arc::new(adapter)
            }
            EngineKind::Mysql => {
                let adapter =
                    crate::drivers::mysql::MysqlAdapter::connect(&effective_cfg).await?;
                Arc::new(adapter)
            }
            EngineKind::Mssql => {
                let adapter =
                    crate::drivers::mssql::MssqlAdapter::connect(&effective_cfg).await?;
                Arc::new(adapter)
            }
            EngineKind::Firebird => {
                let adapter =
                    crate::drivers::firebird::FirebirdAdapter::connect(&effective_cfg).await?;
                Arc::new(adapter)
            }
        };

        if let Some(tunnel) = maybe_tunnel {
            Ok(Arc::new(TunneledAdapter { inner, tunnel }))
        } else {
            Ok(inner)
        }
    }
}
