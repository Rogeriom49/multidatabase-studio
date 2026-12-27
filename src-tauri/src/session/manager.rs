use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::RwLock;
use uuid::Uuid;

use crate::core::adapter::{AdapterRegistry, DatabaseAdapter};
use crate::core::types::{QueryExecutionData, QueryResultPage};
use crate::error::{AppError, AppResult};
use crate::storage::sqlite::ResolvedConnectionConfig;

struct CachedExecution {
    execution_id: String,
    data: QueryExecutionData,
}

struct ActiveTabSession {
    connection_id: String,
    adapter: Arc<dyn DatabaseAdapter>,
    last_execution: Option<CachedExecution>,
}

/// Gerenciador isolado de sessões:
/// - Abas de Editor possuem conexão dedicada (preserva transações manuais e estado de sessão).
/// - Health Check / Metadados usam conexão administrativa separada (nunca bloqueada por queries lentas).
#[derive(Default)]
pub struct SessionManager {
    tab_sessions: RwLock<HashMap<String, ActiveTabSession>>,
    admin_sessions: RwLock<HashMap<String, Arc<dyn DatabaseAdapter>>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Garante e retorna o adapter dedicado de uma aba do editor,
    /// reconectando automaticamente se a conexão ociosa foi encerrada por firewall WAN/VPN.
    pub async fn get_or_open_tab(
        &self,
        tab_id: &str,
        cfg: &ResolvedConnectionConfig,
    ) -> AppResult<Arc<dyn DatabaseAdapter>> {
        let existing_adapter = {
            let tabs = self.tab_sessions.read().await;
            tabs.get(tab_id)
                .filter(|s| s.connection_id == cfg.profile.id)
                .map(|s| s.adapter.clone())
        };

        if let Some(adapter) = existing_adapter {
            if tokio::time::timeout(Duration::from_secs(4), adapter.ping())
                .await
                .map(|r| r.is_ok())
                .unwrap_or(false)
            {
                return Ok(adapter);
            }
            tracing::info!("Conexão ociosa da aba {tab_id} caiu; reconectando automaticamente...");
        }

        // Fecha sessão anterior da aba caso o usuário tenha trocado a conexão vinculada
        let previous = {
            let mut tabs = self.tab_sessions.write().await;
            tabs.remove(tab_id)
        };
        if let Some(prev) = previous {
            let _ = tokio::time::timeout(Duration::from_secs(2), prev.adapter.close()).await;
        }

        let adapter = AdapterRegistry::connect(cfg).await?;
        let mut tabs = self.tab_sessions.write().await;
        tabs.insert(
            tab_id.to_string(),
            ActiveTabSession {
                connection_id: cfg.profile.id.clone(),
                adapter: adapter.clone(),
                last_execution: None,
            },
        );
        Ok(adapter)
    }

    pub async fn close_tab(&self, tab_id: &str) -> AppResult<()> {
        let removed = {
            let mut tabs = self.tab_sessions.write().await;
            tabs.remove(tab_id)
        };
        if let Some(session) = removed {
            let _ = tokio::time::timeout(Duration::from_secs(2), session.adapter.close()).await;
        }
        Ok(())
    }

    /// Garante e retorna a conexão administrativa isolada para monitoramento e metadados.
    pub async fn get_or_open_admin(
        &self,
        cfg: &ResolvedConnectionConfig,
    ) -> AppResult<Arc<dyn DatabaseAdapter>> {
        {
            let admins = self.admin_sessions.read().await;
            if let Some(existing) = admins.get(&cfg.profile.id) {
                if existing.ping().await.is_ok() {
                    return Ok(existing.clone());
                }
            }
        }

        // Reconecta se a conexão admin caiu ou ainda não existe
        let adapter = AdapterRegistry::connect(cfg).await?;
        let old = {
            let mut admins = self.admin_sessions.write().await;
            admins.insert(cfg.profile.id.clone(), adapter.clone())
        };
        if let Some(prev) = old {
            let _ = tokio::time::timeout(Duration::from_secs(2), prev.close()).await;
        }

        Ok(adapter)
    }

    /// Fecha todas as sessões (abas e admin) associadas a uma conexão editada ou removida.
    pub async fn invalidate_connection(&self, connection_id: &str) {
        let mut to_close: Vec<Arc<dyn DatabaseAdapter>> = Vec::new();
        {
            let mut tabs = self.tab_sessions.write().await;
            let matching_keys: Vec<String> = tabs
                .iter()
                .filter(|(_, s)| s.connection_id == connection_id)
                .map(|(k, _)| k.clone())
                .collect();
            for key in matching_keys {
                if let Some(s) = tabs.remove(&key) {
                    to_close.push(s.adapter);
                }
            }
        }
        {
            let mut admins = self.admin_sessions.write().await;
            if let Some(a) = admins.remove(connection_id) {
                to_close.push(a);
            }
        }
        for adapter in to_close {
            let _ = tokio::time::timeout(Duration::from_secs(2), adapter.close()).await;
        }
    }

    /// Salva o resultado completo no buffer da aba e retorna apenas a primeira página ao frontend.
    pub async fn store_execution_and_page(
        &self,
        tab_id: &str,
        data: QueryExecutionData,
        page_size: usize,
    ) -> AppResult<QueryResultPage> {
        let execution_id = Uuid::new_v4().to_string();
        let limit = page_size.clamp(25, 2000);
        let page = build_page(&execution_id, &data, 0, limit);

        let mut tabs = self.tab_sessions.write().await;
        if let Some(session) = tabs.get_mut(tab_id) {
            session.last_execution = Some(CachedExecution { execution_id, data });
        }

        Ok(page)
    }

    /// Lê uma fatia do resultado já em cache na aba (sem re-executar no banco).
    pub async fn fetch_cached_page(
        &self,
        tab_id: &str,
        execution_id: &str,
        offset: usize,
        limit: usize,
    ) -> AppResult<QueryResultPage> {
        let tabs = self.tab_sessions.read().await;
        let session = tabs
            .get(tab_id)
            .ok_or_else(|| AppError::NotFound("Sessão da aba não encontrada.".into()))?;
        let cached = session
            .last_execution
            .as_ref()
            .filter(|c| c.execution_id == execution_id)
            .ok_or_else(|| AppError::NotFound("Resultado paginado expirado; execute novamente.".into()))?;

        let safe_limit = limit.clamp(25, 2000);
        Ok(build_page(&cached.execution_id, &cached.data, offset, safe_limit))
    }

    /// Encerramento gracioso de todas as conexões ativas no fechamento do aplicativo.
    pub async fn close_all(&self) {
        let mut adapters: Vec<Arc<dyn DatabaseAdapter>> = Vec::new();
        {
            let mut tabs = self.tab_sessions.write().await;
            for (_, s) in tabs.drain() {
                adapters.push(s.adapter);
            }
        }
        {
            let mut admins = self.admin_sessions.write().await;
            for (_, a) in admins.drain() {
                adapters.push(a);
            }
        }

        let handles = adapters.into_iter().map(|a| async move {
            let _ = tokio::time::timeout(Duration::from_secs(2), a.close()).await;
        });

        for fut in handles {
            fut.await;
        }
    }
}

fn build_page(
    execution_id: &str,
    data: &QueryExecutionData,
    offset: usize,
    limit: usize,
) -> QueryResultPage {
    let total_rows = data.rows.len();
    let start = offset.min(total_rows);
    let end = (start + limit).min(total_rows);

    QueryResultPage {
        execution_id: execution_id.to_string(),
        columns: data.columns.clone(),
        rows: data.rows[start..end].to_vec(),
        offset: start,
        limit,
        total_rows,
        affected_rows: data.affected_rows,
        duration_ms: data.duration_ms,
        message: data.message.clone(),
    }
}
