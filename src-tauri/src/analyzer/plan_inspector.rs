use crate::analyzer::{DiagnosticCategory, DiagnosticSeverity, SqlDiagnostic};
use crate::storage::sqlite::EngineKind;

/// Inspeciona o plano de execução retornado pelo SGBD (EXPLAIN / PLAN / SHOWPLAN)
/// para detectar sinais clássicos de gargalo de performance (Full Table Scan).
pub fn inspect_plan(engine: EngineKind, plan_text: &str) -> Vec<SqlDiagnostic> {
    let mut diags = Vec::new();
    let upper = plan_text.to_uppercase();

    match engine {
        EngineKind::Firebird => {
            if upper.contains(" NATURAL") || upper.contains("FULL SCAN") {
                diags.push(SqlDiagnostic {
                    severity: DiagnosticSeverity::Warning,
                    category: DiagnosticCategory::Performance,
                    code: "PERF_FB_PLAN_NATURAL".into(),
                    line: None,
                    column: None,
                    message: "Plano de execução Firebird usa 'NATURAL / Full Scan' (leitura sequencial completa da tabela).".into(),
                    suggestion: Some("Avalie criar índices nas colunas utilizadas no WHERE, JOIN ou ORDER BY.".into()),
                    source: "database".into(),
                });
            }
        }
        EngineKind::Postgres => {
            if upper.contains("SEQ SCAN") {
                diags.push(SqlDiagnostic {
                    severity: DiagnosticSeverity::Warning,
                    category: DiagnosticCategory::Performance,
                    code: "PERF_PG_SEQ_SCAN".into(),
                    line: None,
                    column: None,
                    message: "Plano PostgreSQL indica 'Seq Scan' (leitura sequencial da tabela).".into(),
                    suggestion: Some("Para tabelas grandes, verifique se há índice adequado nas colunas do filtro/JOIN e se as estatísticas (ANALYZE) estão atualizadas.".into()),
                    source: "database".into(),
                });
            }
        }
        EngineKind::Mysql => {
            if plan_text.contains("\"access_type\": \"ALL\"") || upper.contains("TYPE: ALL") {
                diags.push(SqlDiagnostic {
                    severity: DiagnosticSeverity::Warning,
                    category: DiagnosticCategory::Performance,
                    code: "PERF_MYSQL_FULL_SCAN".into(),
                    line: None,
                    column: None,
                    message: "Plano MySQL/MariaDB indica 'access_type: ALL' (Full Table Scan).".into(),
                    suggestion: Some("Adicione índice nas colunas de filtragem/junção ou evite funções sobre colunas indexadas no WHERE.".into()),
                    source: "database".into(),
                });
            }
        }
        EngineKind::Mssql => {
            if upper.contains("TABLE SCAN") || upper.contains("CLUSTERED INDEX SCAN") {
                diags.push(SqlDiagnostic {
                    severity: DiagnosticSeverity::Warning,
                    category: DiagnosticCategory::Performance,
                    code: "PERF_MSSQL_SCAN".into(),
                    line: None,
                    column: None,
                    message: "Plano SQL Server indica Table Scan / Clustered Index Scan.".into(),
                    suggestion: Some("Considere criar um índice Non-Clustered cobrindo as colunas do WHERE (SARGable) e SELECT.".into()),
                    source: "database".into(),
                });
            }
        }
    }

    diags
}
