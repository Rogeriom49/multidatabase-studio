use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::{AppError, AppResult};
use crate::storage::sqlite::EngineKind;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedService {
    pub engine: EngineKind,
    pub port: u16,
    pub latency_ms: u64,
    pub banner: Option<String>,
    pub confirmed_by_handshake: bool,
}

const DEFAULT_DB_PORTS: [u16; 4] = [3050, 5432, 3306, 1433];

/// Verifica em paralelo as portas padrão (3050, 5432, 3306, 1433) + porta customizada opcional
/// em um host/IP, identificando qual SGBD responde em cada porta aberta via handshake leve.
pub async fn probe_host_databases(
    host: &str,
    custom_port: Option<u16>,
) -> AppResult<Vec<DetectedService>> {
    let clean_host = host.trim();
    if clean_host.is_empty() {
        return Err(AppError::Validation(
            "Informe um Host ou IP para detectar SGBDs.".into(),
        ));
    }

    let mut ports = BTreeSet::new();
    for p in DEFAULT_DB_PORTS {
        ports.insert(p);
    }
    if let Some(cp) = custom_port.filter(|&p| p > 0) {
        ports.insert(cp);
    }

    let mut handles = Vec::with_capacity(ports.len());
    for port in ports {
        let h = clean_host.to_string();
        handles.push(tokio::spawn(async move { probe_single_port(&h, port).await }));
    }

    let mut results = Vec::new();
    for handle in handles {
        if let Ok(Some(svc)) = handle.await {
            results.push(svc);
        }
    }

    results.sort_by_key(|s| s.port);
    Ok(results)
}

async fn probe_single_port(host: &str, port: u16) -> Option<DetectedService> {
    let addr = format!("{host}:{port}");
    let start = Instant::now();
    let connect_timeout = Duration::from_millis(1500);

    let mut stream = tokio::time::timeout(connect_timeout, TcpStream::connect(&addr))
        .await
        .ok()?
        .ok()?;
    let latency_ms = start.elapsed().as_millis() as u64;

    // 1. MySQL / MariaDB envia banner imediatamente após o TCP connect (server-first)
    let mut initial_buf = [0u8; 256];
    if let Ok(Ok(n)) = tokio::time::timeout(
        Duration::from_millis(220),
        stream.read(&mut initial_buf),
    )
    .await
    {
        if n >= 5 {
            if let Some(banner) = parse_mysql_greeting(&initial_buf[..n]) {
                return Some(DetectedService {
                    engine: EngineKind::Mysql,
                    port,
                    latency_ms,
                    banner: Some(banner),
                    confirmed_by_handshake: true,
                });
            }
        }
    }

    // 2. Ordem inteligente de sondagem conforme porta padrão (mais rápido)
    let probe_order: Vec<EngineKind> = match port {
        3050 => vec![EngineKind::Firebird, EngineKind::Postgres, EngineKind::Mssql],
        5432 => vec![EngineKind::Postgres, EngineKind::Firebird, EngineKind::Mssql],
        1433 => vec![EngineKind::Mssql, EngineKind::Postgres, EngineKind::Firebird],
        _ => vec![EngineKind::Firebird, EngineKind::Postgres, EngineKind::Mssql],
    };

    for candidate in probe_order {
        let detected = match candidate {
            EngineKind::Postgres => probe_postgres(&addr).await,
            EngineKind::Mssql => probe_mssql(&addr).await,
            EngineKind::Firebird => probe_firebird(&addr).await,
            EngineKind::Mysql => None,
        };
        if let Some(banner) = detected {
            return Some(DetectedService {
                engine: candidate,
                port,
                latency_ms,
                banner: Some(banner),
                confirmed_by_handshake: true,
            });
        }
    }

    // Fallback: porta aberta em porta padrão conhecida, mesmo sem banner explícito
    let guessed = match port {
        3050 => Some(EngineKind::Firebird),
        5432 => Some(EngineKind::Postgres),
        3306 => Some(EngineKind::Mysql),
        1433 => Some(EngineKind::Mssql),
        _ => None,
    }?;

    Some(DetectedService {
        engine: guessed,
        port,
        latency_ms,
        banner: Some("Porta TCP aberta (handshake não identificado)".into()),
        confirmed_by_handshake: false,
    })
}

/// Pacote inicial do MySQL/MariaDB: 3 bytes len + 1 byte seq (0x00) + protocol version (0x0a) + versão terminada em 0x00.
fn parse_mysql_greeting(buf: &[u8]) -> Option<String> {
    if buf.len() > 6 && buf[3] == 0x00 && buf[4] == 0x0a {
        let rest = &buf[5..];
        if let Some(nul) = rest.iter().position(|&b| b == 0) {
            if let Ok(ver) = std::str::from_utf8(&rest[..nul]) {
                if !ver.is_empty() {
                    return Some(format!("MySQL/MariaDB {ver}"));
                }
            }
        }
        return Some("MySQL / MariaDB".into());
    }
    None
}

/// PostgreSQL SSLRequest (8 bytes): responde exatamente 'S' (TLS) ou 'N' (sem TLS).
async fn probe_postgres(addr: &str) -> Option<String> {
    let mut stream = tokio::time::timeout(Duration::from_millis(800), TcpStream::connect(addr))
        .await
        .ok()?
        .ok()?;
    let ssl_request: [u8; 8] = [0x00, 0x00, 0x00, 0x08, 0x04, 0xd2, 0x16, 0x2f];
    stream.write_all(&ssl_request).await.ok()?;

    let mut resp = [0u8; 4];
    let n = tokio::time::timeout(Duration::from_millis(500), stream.read(&mut resp))
        .await
        .ok()?
        .ok()?;
    if n == 1 && (resp[0] == b'S' || resp[0] == b'N') {
        let tls_label = if resp[0] == b'S' {
            "PostgreSQL (TLS disponível)"
        } else {
            "PostgreSQL (sem TLS)"
        };
        return Some(tls_label.into());
    }
    None
}

/// SQL Server TDS PreLogin mínimo: responde com header 0x04 (Tabular Result / PreLogin).
async fn probe_mssql(addr: &str) -> Option<String> {
    let mut stream = tokio::time::timeout(Duration::from_millis(800), TcpStream::connect(addr))
        .await
        .ok()?
        .ok()?;

    // TDS 7.x PreLogin packet (Header 8 bytes + VERSION option + TERMINATOR)
    let prelogin: [u8; 26] = [
        0x12, 0x01, 0x00, 0x1a, 0x00, 0x00, 0x01, 0x00, // TDS header (type=0x12, len=26)
        0x00, 0x00, 0x0b, 0x00, 0x06, // VERSION option at offset 11, len 6
        0x01, 0x00, 0x11, 0x00, 0x01, // ENCRYPTION option at offset 17, len 1
        0xff, // TERMINATOR
        0x09, 0x00, 0x00, 0x00, 0x00, 0x00, // Client version bytes
        0x00, // Encryption = OFF
    ];

    stream.write_all(&prelogin).await.ok()?;
    let mut resp = [0u8; 64];
    let n = tokio::time::timeout(Duration::from_millis(500), stream.read(&mut resp))
        .await
        .ok()?
        .ok()?;

    if n >= 8 && resp[0] == 0x04 {
        return Some("Microsoft SQL Server (TDS)".into());
    }
    None
}

/// Firebird remote wire protocol `op_connect` (opcode = 1):
/// Servidor responde com op_accept (3), op_reject (4), op_accept_data (88) ou op_cond_accept (89).
async fn probe_firebird(addr: &str) -> Option<String> {
    let mut stream = tokio::time::timeout(Duration::from_millis(800), TcpStream::connect(addr))
        .await
        .ok()?
        .ok()?;

    // Pacote XDR mínimo op_connect (1) pedindo protocolo v10/v13
    let mut pkt = Vec::with_capacity(64);
    pkt.extend_from_slice(&1u32.to_be_bytes()); // op_connect
    pkt.extend_from_slice(&19u32.to_be_bytes()); // op_attach
    pkt.extend_from_slice(&2u32.to_be_bytes()); // CONNECT_VERSION2
    pkt.extend_from_slice(&1u32.to_be_bytes()); // arch_generic
    pkt.extend_from_slice(&0u32.to_be_bytes()); // empty db path string len
    pkt.extend_from_slice(&1u32.to_be_bytes()); // 1 protocol offered
    pkt.extend_from_slice(&0u32.to_be_bytes()); // empty user id bytes len
    // Protocolo v13 (Firebird 3.0+)
    pkt.extend_from_slice(&13u32.to_be_bytes()); // version 13
    pkt.extend_from_slice(&1u32.to_be_bytes()); // arch_generic
    pkt.extend_from_slice(&1u32.to_be_bytes()); // ptype_rpc
    pkt.extend_from_slice(&5u32.to_be_bytes()); // ptype_lazy_send
    pkt.extend_from_slice(&2u32.to_be_bytes()); // weight

    stream.write_all(&pkt).await.ok()?;

    let mut resp = [0u8; 32];
    let n = tokio::time::timeout(Duration::from_millis(500), stream.read(&mut resp))
        .await
        .ok()?
        .ok()?;

    if n >= 4 {
        let opcode = u32::from_be_bytes([resp[0], resp[1], resp[2], resp[3]]);
        if matches!(opcode, 3 | 4 | 88 | 89) {
            return Some("Firebird Server (3.0–5.0)".into());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mysql_greeting_banner() {
        let mut pkt = vec![0x20, 0x00, 0x00, 0x00, 0x0a];
        pkt.extend_from_slice(b"8.0.36-MySQL\0extra");
        let parsed = parse_mysql_greeting(&pkt);
        assert_eq!(parsed.as_deref(), Some("MySQL/MariaDB 8.0.36-MySQL"));
    }
}
