use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use russh::client::{self, Handle};
use russh::keys::{key::PrivateKeyWithHashAlg, load_secret_key, ssh_key::PublicKey};
use tokio::io::copy_bidirectional;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};
use crate::storage::sqlite::SshTunnelConfig;

struct TunnelSshHandler;

#[async_trait]
impl client::Handler for TunnelSshHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &PublicKey,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

/// Túnel SSH TCP local efêmero (127.0.0.1:<porta_aleatória> -> remote_host:remote_port).
/// Permite que qualquer SGBD (inclusive Firebird via fbclient.dll) acesse servidores protegidos atrás de SSH.
pub struct SshTunnelGuard {
    pub local_port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
    session: Arc<Handle<TunnelSshHandler>>,
}

impl SshTunnelGuard {
    pub async fn start(
        ssh: &SshTunnelConfig,
        ssh_secret: &str,
        remote_db_host: &str,
        remote_db_port: u16,
        timeout_secs: u64,
    ) -> AppResult<Self> {
        if ssh.host.trim().is_empty() {
            return Err(AppError::Validation(
                "Informe o Host do servidor SSH para usar o túnel.".into(),
            ));
        }
        if ssh.username.trim().is_empty() {
            return Err(AppError::Validation(
                "Informe o Usuário SSH para usar o túnel.".into(),
            ));
        }

        let ssh_port = if ssh.port == 0 { 22 } else { ssh.port };
        let mut config = client::Config::default();
        config.keepalive_interval = Some(Duration::from_secs(20));
        config.keepalive_max = 3;
        let config = Arc::new(config);

        let timeout = Duration::from_secs(timeout_secs.max(5));
        let mut handle = tokio::time::timeout(
            timeout,
            client::connect(config, (ssh.host.trim(), ssh_port), TunnelSshHandler),
        )
        .await
        .map_err(|_| {
            AppError::Connection(format!(
                "Túnel SSH: tempo limite esgotado ao conectar em {}:{ssh_port}.",
                ssh.host
            ))
        })?
        .map_err(|e| {
            AppError::Connection(format!(
                "Túnel SSH ({}:{ssh_port}): falha na conexão: {e}",
                ssh.host
            ))
        })?;

        let authed = if ssh.auth_method.eq_ignore_ascii_case("private_key") {
            let key_path = ssh
                .private_key_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::Validation(
                        "Selecione o arquivo da chave privada SSH (.pem / id_ed25519 / id_rsa)."
                            .into(),
                    )
                })?;

            let passphrase = if ssh_secret.is_empty() {
                None
            } else {
                Some(ssh_secret)
            };

            let key_pair = load_secret_key(key_path, passphrase).map_err(|e| {
                AppError::Connection(format!(
                    "Túnel SSH: falha ao carregar chave privada '{key_path}': {e}"
                ))
            })?;

            let key_with_alg =
                PrivateKeyWithHashAlg::new(Arc::new(key_pair), None).map_err(|e| {
                    AppError::Connection(format!("Túnel SSH (algoritmo de chave): {e}"))
                })?;

            handle
                .authenticate_publickey(ssh.username.trim(), key_with_alg)
                .await
                .map_err(|e| {
                    AppError::Connection(format!("Túnel SSH (chave privada): {e}"))
                })?
        } else {
            handle
                .authenticate_password(ssh.username.trim(), ssh_secret)
                .await
                .map_err(|e| AppError::Connection(format!("Túnel SSH (senha): {e}")))?
        };

        if !authed {
            return Err(AppError::Connection(
                "Túnel SSH: autenticação rejeitada pelo servidor (verifique usuário, senha ou chave privada)."
                    .into(),
            ));
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| AppError::Connection(format!("Túnel SSH bind local: {e}")))?;
        let local_port = listener
            .local_addr()
            .map_err(|e| AppError::Connection(e.to_string()))?
            .port();

        let session = Arc::new(handle);
        let session_bg = session.clone();
        let target_host = remote_db_host.to_string();
        let target_port = u32::from(remote_db_port);
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut shutdown_rx => {
                        break;
                    }
                    accept_res = listener.accept() => {
                        match accept_res {
                            Ok((mut inbound, peer_addr)) => {
                                let sess = session_bg.clone();
                                let host = target_host.clone();
                                tokio::spawn(async move {
                                    match sess
                                        .channel_open_direct_tcpip(
                                            host,
                                            target_port,
                                            peer_addr.ip().to_string(),
                                            u32::from(peer_addr.port()),
                                        )
                                        .await
                                    {
                                        Ok(channel) => {
                                            let mut stream = channel.into_stream();
                                            let _ = copy_bidirectional(&mut inbound, &mut stream).await;
                                        }
                                        Err(err) => {
                                            tracing::warn!("Falha ao abrir canal SSH direct-tcpip: {err}");
                                        }
                                    }
                                });
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        Ok(Self {
            local_port,
            shutdown_tx: Some(shutdown_tx),
            session,
        })
    }

    pub async fn shutdown(&self) {
        let _ = self
            .session
            .disconnect(russh::Disconnect::ByApplication, "closed", "en")
            .await;
    }
}

impl Drop for SshTunnelGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}
