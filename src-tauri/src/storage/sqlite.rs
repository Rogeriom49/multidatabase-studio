use std::path::Path;
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::error::{AppError, AppResult};
use crate::storage::vault::CredentialVault;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineKind {
    Firebird,
    Postgres,
    Mysql,
    Mssql,
}

impl EngineKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            EngineKind::Firebird => "firebird",
            EngineKind::Postgres => "postgres",
            EngineKind::Mysql => "mysql",
            EngineKind::Mssql => "mssql",
        }
    }

    pub fn from_str(s: &str) -> AppResult<Self> {
        match s.to_lowercase().as_str() {
            "firebird" => Ok(EngineKind::Firebird),
            "postgres" | "postgresql" => Ok(EngineKind::Postgres),
            "mysql" | "mariadb" => Ok(EngineKind::Mysql),
            "mssql" | "sqlserver" => Ok(EngineKind::Mssql),
            other => Err(AppError::Validation(format!("SGBD desconhecido: {other}"))),
        }
    }

    pub fn default_port(&self) -> u16 {
        match self {
            EngineKind::Firebird => 3050,
            EngineKind::Postgres => 5432,
            EngineKind::Mysql => 3306,
            EngineKind::Mssql => 1433,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderRecord {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub color: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateFolderInput {
    pub parent_id: Option<String>,
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateFolderInput {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SshTunnelConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub username: String,
    /// "password" | "private_key"
    pub auth_method: String,
    pub private_key_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ConnectionExtraOptions {
    /// Caminho customizado para fbclient.dll (Firebird 3.0 - 5.0)
    pub fbclient_path: Option<String>,
    /// Charset do Firebird (ex.: UTF8, WIN1252, ISO8859_1)
    pub charset: Option<String>,
    /// Role do Firebird (ex.: RDB$ADMIN)
    pub role: Option<String>,
    /// Confia no certificado do servidor (útil em SQL Server / PG com self-signed cert)
    pub trust_server_certificate: Option<bool>,
    /// Caminho opcional para certificado CA (.pem/.crt) em conexões TLS verify-full
    pub ssl_ca_cert_path: Option<String>,
    /// Timeout de conexão em segundos
    pub connect_timeout_secs: Option<u64>,
    /// Se verdadeiro, exibe alerta extra no polling de Firebird Classic
    pub firebird_classic_mode: Option<bool>,
    /// Configuração opcional de Túnel SSH (Bastion / Jump Host)
    pub ssh_tunnel: Option<SshTunnelConfig>,
}

/// DTO seguro exposto ao frontend (NUNCA inclui senha em texto plano).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionProfile {
    pub id: String,
    pub folder_id: Option<String>,
    pub name: String,
    pub engine: EngineKind,
    pub environment_tag: String,
    pub host: String,
    pub port: u16,
    pub database_name: String,
    pub username: String,
    pub has_password: bool,
    pub has_ssh_secret: bool,
    pub ssl_mode: String,
    pub extra_options: ConnectionExtraOptions,
    pub created_at: String,
    pub updated_at: String,
}

/// Config interna resolvida com senha em memória protegida (apenas backend).
#[derive(Clone)]
pub struct ResolvedConnectionConfig {
    pub profile: ConnectionProfile,
    pub password: Zeroizing<String>,
    /// Senha SSH ou passphrase da chave privada (protegida com Zeroizing)
    pub ssh_secret: Zeroizing<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveConnectionInput {
    pub id: Option<String>,
    pub folder_id: Option<String>,
    pub name: String,
    pub engine: EngineKind,
    pub environment_tag: String,
    pub host: String,
    pub port: u16,
    pub database_name: String,
    pub username: String,
    /// None ao editar mantém a senha atual armazenada; Some("") limpa a senha.
    pub password: Option<String>,
    /// Senha SSH ou passphrase da chave privada; None mantém atual ao editar.
    pub ssh_secret: Option<String>,
    pub ssl_mode: String,
    pub extra_options: ConnectionExtraOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryHistoryRecord {
    pub id: String,
    pub connection_id: String,
    pub sql_text: String,
    pub executed_at: String,
    pub duration_ms: i64,
    pub status: String,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KillAuditRecord {
    pub id: String,
    pub connection_id: String,
    pub target_session_id: String,
    pub target_user: Option<String>,
    pub target_query: Option<String>,
    pub action_type: String,
    pub executed_at: String,
    pub result: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceTree {
    pub folders: Vec<FolderRecord>,
    pub connections: Vec<ConnectionProfile>,
}

pub struct LocalStorage {
    conn: Mutex<Connection>,
    vault: CredentialVault,
}

impl LocalStorage {
    pub fn open(db_path: &Path, vault: CredentialVault) -> AppResult<Self> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::Storage(format!("Falha ao criar diretório de dados: {e}")))?;
        }
        let conn = Connection::open(db_path)
            .map_err(|e| AppError::Storage(format!("Falha ao abrir SQLite local: {e}")))?;
        let storage = Self {
            conn: Mutex::new(conn),
            vault,
        };
        storage.migrate()?;
        Ok(storage)
    }

    pub fn open_in_memory(vault: CredentialVault) -> AppResult<Self> {
        let conn = Connection::open_in_memory()
            .map_err(|e| AppError::Storage(format!("Falha ao abrir SQLite em memória: {e}")))?;
        let storage = Self {
            conn: Mutex::new(conn),
            vault,
        };
        storage.migrate()?;
        Ok(storage)
    }

    fn migrate(&self) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        conn.execute_batch(
            r#"
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;

            CREATE TABLE IF NOT EXISTS folders (
                id TEXT PRIMARY KEY,
                parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                color TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS connections (
                id TEXT PRIMARY KEY,
                folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
                name TEXT NOT NULL,
                engine TEXT NOT NULL,
                environment_tag TEXT NOT NULL DEFAULT 'Desenvolvimento',
                host TEXT NOT NULL,
                port INTEGER NOT NULL,
                database_name TEXT NOT NULL,
                username TEXT NOT NULL,
                encrypted_secret TEXT,
                secret_nonce TEXT,
                ssl_mode TEXT NOT NULL DEFAULT 'prefer',
                extra_options_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS query_history (
                id TEXT PRIMARY KEY,
                connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
                sql_text TEXT NOT NULL,
                executed_at TEXT NOT NULL,
                duration_ms INTEGER NOT NULL,
                status TEXT NOT NULL,
                error_message TEXT
            );

            CREATE TABLE IF NOT EXISTS audit_kill_log (
                id TEXT PRIMARY KEY,
                connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
                target_session_id TEXT NOT NULL,
                target_user TEXT,
                target_query TEXT,
                action_type TEXT NOT NULL,
                executed_at TEXT NOT NULL,
                result TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_connections_folder ON connections(folder_id);
            CREATE INDEX IF NOT EXISTS idx_history_conn_time ON query_history(connection_id, executed_at DESC);
            CREATE INDEX IF NOT EXISTS idx_kill_audit_conn_time ON audit_kill_log(connection_id, executed_at DESC);
            "#,
        )
        .map_err(|e| AppError::Storage(format!("Falha na migração do SQLite local: {e}")))?;

        // Migração retrocompatível para segredos SSH criptografados no cofre
        let _ = conn.execute("ALTER TABLE connections ADD COLUMN encrypted_ssh_secret TEXT", []);
        let _ = conn.execute("ALTER TABLE connections ADD COLUMN ssh_secret_nonce TEXT", []);

        Ok(())
    }

    pub fn get_workspace_tree(&self) -> AppResult<WorkspaceTree> {
        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;

        let mut stmt = conn
            .prepare("SELECT id, parent_id, name, color, sort_order, created_at FROM folders ORDER BY sort_order ASC, name ASC")
            .map_err(|e| AppError::Storage(e.to_string()))?;

        let folders = stmt
            .query_map([], |row| {
                Ok(FolderRecord {
                    id: row.get(0)?,
                    parent_id: row.get(1)?,
                    name: row.get(2)?,
                    color: row.get(3)?,
                    sort_order: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| AppError::Storage(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Storage(e.to_string()))?;

        let mut cstmt = conn
            .prepare(
                "SELECT id, folder_id, name, engine, environment_tag, host, port, database_name, username, encrypted_secret, encrypted_ssh_secret, ssl_mode, extra_options_json, created_at, updated_at FROM connections ORDER BY name ASC",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;

        let mut connections = Vec::new();
        let rows = cstmt
            .query_map([], |row| {
                let engine_str: String = row.get(3)?;
                let encrypted_secret: Option<String> = row.get(9)?;
                let encrypted_ssh_secret: Option<String> = row.get(10)?;
                let extra_json: String = row.get(12)?;
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    engine_str,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, u16>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    encrypted_secret.is_some(),
                    encrypted_ssh_secret.is_some(),
                    row.get::<_, String>(11)?,
                    extra_json,
                    row.get::<_, String>(13)?,
                    row.get::<_, String>(14)?,
                ))
            })
            .map_err(|e| AppError::Storage(e.to_string()))?;

        for row in rows {
            let (
                id,
                folder_id,
                name,
                engine_str,
                environment_tag,
                host,
                port,
                database_name,
                username,
                has_password,
                has_ssh_secret,
                ssl_mode,
                extra_json,
                created_at,
                updated_at,
            ) = row.map_err(|e| AppError::Storage(e.to_string()))?;

            let extra_options = serde_json::from_str(&extra_json).unwrap_or_default();
            connections.push(ConnectionProfile {
                id,
                folder_id,
                name,
                engine: EngineKind::from_str(&engine_str)?,
                environment_tag,
                host,
                port,
                database_name,
                username,
                has_password,
                has_ssh_secret,
                ssl_mode,
                extra_options,
                created_at,
                updated_at,
            });
        }

        Ok(WorkspaceTree {
            folders,
            connections,
        })
    }

    pub fn create_folder(&self, input: CreateFolderInput) -> AppResult<FolderRecord> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(AppError::Validation("O nome do agrupamento não pode ficar vazio.".into()));
        }

        let record = FolderRecord {
            id: Uuid::new_v4().to_string(),
            parent_id: input.parent_id,
            name: name.to_string(),
            color: input.color,
            sort_order: 0,
            created_at: Utc::now().to_rfc3339(),
        };

        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO folders (id, parent_id, name, color, sort_order, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                record.id,
                record.parent_id,
                record.name,
                record.color,
                record.sort_order,
                record.created_at
            ],
        )
        .map_err(|e| AppError::Storage(format!("Falha ao criar pasta: {e}")))?;

        Ok(record)
    }

    pub fn update_folder(&self, input: UpdateFolderInput) -> AppResult<FolderRecord> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(AppError::Validation("O nome do agrupamento não pode ficar vazio.".into()));
        }
        if input.parent_id.as_deref() == Some(input.id.as_str()) {
            return Err(AppError::Validation("Uma pasta não pode ser pai dela mesma.".into()));
        }

        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        let affected = conn
            .execute(
                "UPDATE folders SET parent_id = ?1, name = ?2, color = ?3 WHERE id = ?4",
                params![input.parent_id, name, input.color, input.id],
            )
            .map_err(|e| AppError::Storage(format!("Falha ao atualizar pasta: {e}")))?;

        if affected == 0 {
            return Err(AppError::NotFound("Agrupamento não encontrado.".into()));
        }

        let record = conn
            .query_row(
                "SELECT id, parent_id, name, color, sort_order, created_at FROM folders WHERE id = ?1",
                params![input.id],
                |row| {
                    Ok(FolderRecord {
                        id: row.get(0)?,
                        parent_id: row.get(1)?,
                        name: row.get(2)?,
                        color: row.get(3)?,
                        sort_order: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;

        Ok(record)
    }

    pub fn delete_folder(&self, folder_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        let affected = conn
            .execute("DELETE FROM folders WHERE id = ?1", params![folder_id])
            .map_err(|e| AppError::Storage(format!("Falha ao remover pasta: {e}")))?;
        if affected == 0 {
            return Err(AppError::NotFound("Agrupamento não encontrado.".into()));
        }
        Ok(())
    }

    pub fn save_connection(&self, input: SaveConnectionInput) -> AppResult<ConnectionProfile> {
        if input.name.trim().is_empty() {
            return Err(AppError::Validation("Informe um nome para a conexão.".into()));
        }
        if input.host.trim().is_empty() {
            return Err(AppError::Validation("Informe o host/IP do servidor.".into()));
        }
        if input.database_name.trim().is_empty() {
            return Err(AppError::Validation("Informe o nome ou caminho do banco de dados.".into()));
        }

        let now = Utc::now().to_rfc3339();
        let extra_json = serde_json::to_string(&input.extra_options)
            .map_err(|e| AppError::Storage(e.to_string()))?;

        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;

        if let Some(existing_id) = input.id.filter(|s| !s.trim().is_empty()) {
            // Update existing connection
            let (enc_secret, nonce): (Option<String>, Option<String>) = match input.password {
                Some(ref pw) if pw.is_empty() => (None, None),
                Some(ref pw) => {
                    let (ct, n) = self.vault.encrypt(pw)?;
                    (Some(ct), Some(n))
                }
                None => {
                    // Preserva segredo atual
                    conn.query_row(
                        "SELECT encrypted_secret, secret_nonce FROM connections WHERE id = ?1",
                        params![existing_id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .map_err(|_| AppError::NotFound("Conexão não encontrada para edição.".into()))?
                }
            };

            let (enc_ssh_secret, ssh_nonce): (Option<String>, Option<String>) = match input.ssh_secret {
                Some(ref pw) if pw.is_empty() => (None, None),
                Some(ref pw) => {
                    let (ct, n) = self.vault.encrypt(pw)?;
                    (Some(ct), Some(n))
                }
                None => conn
                    .query_row(
                        "SELECT encrypted_ssh_secret, ssh_secret_nonce FROM connections WHERE id = ?1",
                        params![existing_id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .unwrap_or((None, None)),
            };

            let affected = conn
                .execute(
                    "UPDATE connections
                     SET folder_id = ?1, name = ?2, engine = ?3, environment_tag = ?4,
                         host = ?5, port = ?6, database_name = ?7, username = ?8,
                         encrypted_secret = ?9, secret_nonce = ?10,
                         encrypted_ssh_secret = ?11, ssh_secret_nonce = ?12,
                         ssl_mode = ?13, extra_options_json = ?14, updated_at = ?15
                     WHERE id = ?16",
                    params![
                        input.folder_id,
                        input.name.trim(),
                        input.engine.as_str(),
                        input.environment_tag.trim(),
                        input.host.trim(),
                        input.port,
                        input.database_name.trim(),
                        input.username.trim(),
                        enc_secret,
                        nonce,
                        enc_ssh_secret,
                        ssh_nonce,
                        input.ssl_mode.trim(),
                        extra_json,
                        now,
                        existing_id
                    ],
                )
                .map_err(|e| AppError::Storage(format!("Falha ao atualizar conexão: {e}")))?;

            if affected == 0 {
                return Err(AppError::NotFound("Conexão não encontrada.".into()));
            }
            drop(conn);
            return Ok(self.resolve_connection(&existing_id)?.profile);
        }

        // Insert new connection
        let id = Uuid::new_v4().to_string();
        let (enc_secret, nonce) = match input.password {
            Some(ref pw) if !pw.is_empty() => {
                let (ct, n) = self.vault.encrypt(pw)?;
                (Some(ct), Some(n))
            }
            _ => (None, None),
        };
        let (enc_ssh_secret, ssh_nonce) = match input.ssh_secret {
            Some(ref pw) if !pw.is_empty() => {
                let (ct, n) = self.vault.encrypt(pw)?;
                (Some(ct), Some(n))
            }
            _ => (None, None),
        };

        conn.execute(
            "INSERT INTO connections (
                id, folder_id, name, engine, environment_tag, host, port, database_name,
                username, encrypted_secret, secret_nonce, encrypted_ssh_secret, ssh_secret_nonce,
                ssl_mode, extra_options_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                id,
                input.folder_id,
                input.name.trim(),
                input.engine.as_str(),
                input.environment_tag.trim(),
                input.host.trim(),
                input.port,
                input.database_name.trim(),
                input.username.trim(),
                enc_secret,
                nonce,
                enc_ssh_secret,
                ssh_nonce,
                input.ssl_mode.trim(),
                extra_json,
                now,
                now
            ],
        )
        .map_err(|e| AppError::Storage(format!("Falha ao salvar conexão: {e}")))?;

        drop(conn);
        Ok(self.resolve_connection(&id)?.profile)
    }

    pub fn delete_connection(&self, connection_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        let affected = conn
            .execute("DELETE FROM connections WHERE id = ?1", params![connection_id])
            .map_err(|e| AppError::Storage(format!("Falha ao remover conexão: {e}")))?;
        if affected == 0 {
            return Err(AppError::NotFound("Conexão não encontrada.".into()));
        }
        Ok(())
    }

    pub fn resolve_connection(&self, connection_id: &str) -> AppResult<ResolvedConnectionConfig> {
        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        let row = conn
            .query_row(
                "SELECT id, folder_id, name, engine, environment_tag, host, port, database_name, username, encrypted_secret, secret_nonce, encrypted_ssh_secret, ssh_secret_nonce, ssl_mode, extra_options_json, created_at, updated_at FROM connections WHERE id = ?1",
                params![connection_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, u16>(6)?,
                        row.get::<_, String>(7)?,
                        row.get::<_, String>(8)?,
                        row.get::<_, Option<String>>(9)?,
                        row.get::<_, Option<String>>(10)?,
                        row.get::<_, Option<String>>(11)?,
                        row.get::<_, Option<String>>(12)?,
                        row.get::<_, String>(13)?,
                        row.get::<_, String>(14)?,
                        row.get::<_, String>(15)?,
                        row.get::<_, String>(16)?,
                    ))
                },
            )
            .map_err(|_| AppError::NotFound(format!("Conexão {connection_id} não encontrada.")))?;

        let (
            id,
            folder_id,
            name,
            engine_str,
            environment_tag,
            host,
            port,
            database_name,
            username,
            enc_secret,
            nonce,
            enc_ssh_secret,
            ssh_nonce,
            ssl_mode,
            extra_json,
            created_at,
            updated_at,
        ) = row;

        let password = match (enc_secret.as_deref(), nonce.as_deref()) {
            (Some(ct), Some(n)) => self.vault.decrypt(ct, n)?,
            _ => Zeroizing::new(String::new()),
        };
        let ssh_secret = match (enc_ssh_secret.as_deref(), ssh_nonce.as_deref()) {
            (Some(ct), Some(n)) => self.vault.decrypt(ct, n)?,
            _ => Zeroizing::new(String::new()),
        };

        let profile = ConnectionProfile {
            id,
            folder_id,
            name,
            engine: EngineKind::from_str(&engine_str)?,
            environment_tag,
            host,
            port,
            database_name,
            username,
            has_password: enc_secret.is_some(),
            has_ssh_secret: enc_ssh_secret.is_some(),
            ssl_mode,
            extra_options: serde_json::from_str(&extra_json).unwrap_or_default(),
            created_at,
            updated_at,
        };

        Ok(ResolvedConnectionConfig {
            profile,
            password,
            ssh_secret,
        })
    }

    pub fn record_query_history(
        &self,
        connection_id: &str,
        sql_text: &str,
        duration_ms: i64,
        status: &str,
        error_message: Option<&str>,
    ) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO query_history (id, connection_id, sql_text, executed_at, duration_ms, status, error_message) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                Uuid::new_v4().to_string(),
                connection_id,
                sql_text,
                Utc::now().to_rfc3339(),
                duration_ms,
                status,
                error_message
            ],
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn list_query_history(&self, connection_id: &str, limit: usize) -> AppResult<Vec<QueryHistoryRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        let mut stmt = conn
            .prepare("SELECT id, connection_id, sql_text, executed_at, duration_ms, status, error_message FROM query_history WHERE connection_id = ?1 ORDER BY executed_at DESC LIMIT ?2")
            .map_err(|e| AppError::Storage(e.to_string()))?;

        let items = stmt
            .query_map(params![connection_id, limit as i64], |row| {
                Ok(QueryHistoryRecord {
                    id: row.get(0)?,
                    connection_id: row.get(1)?,
                    sql_text: row.get(2)?,
                    executed_at: row.get(3)?,
                    duration_ms: row.get(4)?,
                    status: row.get(5)?,
                    error_message: row.get(6)?,
                })
            })
            .map_err(|e| AppError::Storage(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Storage(e.to_string()))?;

        Ok(items)
    }

    pub fn record_kill_audit(
        &self,
        connection_id: &str,
        target_session_id: &str,
        target_user: Option<&str>,
        target_query: Option<&str>,
        action_type: &str,
        result: &str,
    ) -> AppResult<KillAuditRecord> {
        let record = KillAuditRecord {
            id: Uuid::new_v4().to_string(),
            connection_id: connection_id.to_string(),
            target_session_id: target_session_id.to_string(),
            target_user: target_user.map(|s| s.to_string()),
            target_query: target_query.map(|s| s.to_string()),
            action_type: action_type.to_string(),
            executed_at: Utc::now().to_rfc3339(),
            result: result.to_string(),
        };

        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO audit_kill_log (id, connection_id, target_session_id, target_user, target_query, action_type, executed_at, result) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                record.id,
                record.connection_id,
                record.target_session_id,
                record.target_user,
                record.target_query,
                record.action_type,
                record.executed_at,
                record.result
            ],
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

        Ok(record)
    }

    pub fn list_kill_audit(&self, connection_id: &str, limit: usize) -> AppResult<Vec<KillAuditRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Storage("Mutex lock poisoned".into()))?;
        let mut stmt = conn
            .prepare("SELECT id, connection_id, target_session_id, target_user, target_query, action_type, executed_at, result FROM audit_kill_log WHERE connection_id = ?1 ORDER BY executed_at DESC LIMIT ?2")
            .map_err(|e| AppError::Storage(e.to_string()))?;

        let items = stmt
            .query_map(params![connection_id, limit as i64], |row| {
                Ok(KillAuditRecord {
                    id: row.get(0)?,
                    connection_id: row.get(1)?,
                    target_session_id: row.get(2)?,
                    target_user: row.get(3)?,
                    target_query: row.get(4)?,
                    action_type: row.get(5)?,
                    executed_at: row.get(6)?,
                    result: row.get(7)?,
                })
            })
            .map_err(|e| AppError::Storage(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Storage(e.to_string()))?;

        Ok(items)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_connections_and_secret_encryption_work() {
        let vault = CredentialVault::from_raw_key([7u8; 32]);
        let storage = LocalStorage::open_in_memory(vault).expect("open mem");

        let root = storage
            .create_folder(CreateFolderInput {
                parent_id: None,
                name: "Cliente Alpha".into(),
                color: Some("#ef4444".into()),
            })
            .expect("create root");

        let sub = storage
            .create_folder(CreateFolderInput {
                parent_id: Some(root.id.clone()),
                name: "Produção".into(),
                color: Some("#dc2626".into()),
            })
            .expect("create sub");

        let profile = storage
            .save_connection(SaveConnectionInput {
                id: None,
                folder_id: Some(sub.id.clone()),
                name: "ERP Firebird 5".into(),
                engine: EngineKind::Firebird,
                environment_tag: "Produção".into(),
                host: "10.0.0.15".into(),
                port: 3050,
                database_name: "/srv/fb/erp.fdb".into(),
                username: "SYSDBA".into(),
                password: Some("secret_fb_pass".into()),
                ssh_secret: None,
                ssl_mode: "disable".into(),
                extra_options: ConnectionExtraOptions {
                    charset: Some("UTF8".into()),
                    ..Default::default()
                },
            })
            .expect("save connection");

        assert!(profile.has_password);

        // Editar sem enviar senha preserva o segredo criptografado
        let updated = storage
            .save_connection(SaveConnectionInput {
                id: Some(profile.id.clone()),
                folder_id: Some(sub.id.clone()),
                name: "ERP Firebird 5.0 Prod".into(),
                engine: EngineKind::Firebird,
                environment_tag: "Produção".into(),
                host: "10.0.0.15".into(),
                port: 3050,
                database_name: "/srv/fb/erp.fdb".into(),
                username: "SYSDBA".into(),
                password: None,
                ssh_secret: None,
                ssl_mode: "disable".into(),
                extra_options: ConnectionExtraOptions::default(),
            })
            .expect("update connection");

        assert_eq!(updated.name, "ERP Firebird 5.0 Prod");
        let resolved = storage.resolve_connection(&profile.id).expect("resolve");
        assert_eq!(resolved.password.as_str(), "secret_fb_pass");

        let tree = storage.get_workspace_tree().expect("tree");
        assert_eq!(tree.folders.len(), 2);
        assert_eq!(tree.connections.len(), 1);

        // Remover pasta pai faz cascata nas subpastas e desvincula conexões (SET NULL)
        storage.delete_folder(&root.id).expect("delete root");
        let tree_after = storage.get_workspace_tree().expect("tree after");
        assert_eq!(tree_after.folders.len(), 0);
        assert_eq!(tree_after.connections.len(), 1);
        assert!(tree_after.connections[0].folder_id.is_none());
    }
}
