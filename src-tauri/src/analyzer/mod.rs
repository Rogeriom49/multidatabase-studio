pub mod impact_estimator;
pub mod parser;
pub mod plan_inspector;
pub mod rules;

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::analyzer::impact_estimator::{estimate_impact, ImpactEstimate};
use crate::core::adapter::DatabaseAdapter;
use crate::core::types::ColumnMeta;
use crate::error::explain_native_error;
use crate::storage::sqlite::EngineKind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiagnosticSeverity {
    Error,
    Warning,
    Info,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiagnosticCategory {
    Syntax,
    Safety,
    Dialect,
    Performance,
    Database,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SqlDiagnostic {
    pub severity: DiagnosticSeverity,
    pub category: DiagnosticCategory,
    pub code: String,
    pub line: Option<usize>,
    pub column: Option<usize>,
    pub message: String,
    pub suggestion: Option<String>,
    pub source: String, // "offline" | "database"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalysisReport {
    pub engine: EngineKind,
    pub diagnostics: Vec<SqlDiagnostic>,
    pub has_errors: bool,
    pub requires_danger_confirmation: bool,
    pub validated_online: bool,
    pub plan_text: Option<String>,
    pub result_columns: Vec<ColumnMeta>,
    pub impact: Option<ImpactEstimate>,
}

/// Análise instantânea offline (<10ms): léxica, dialeto, segurança e AST.
pub fn analyze_offline(engine: EngineKind, sql: &str) -> AnalysisReport {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return AnalysisReport {
            engine,
            diagnostics: vec![],
            has_errors: false,
            requires_danger_confirmation: false,
            validated_online: false,
            plan_text: None,
            result_columns: vec![],
            impact: None,
        };
    }

    let mut diagnostics = Vec::new();
    let mut requires_danger_confirmation = false;

    // 1. Verificações léxicas e heurísticas de dialeto/segurança
    let (rule_diags, rule_danger) = rules::run_static_rules(engine, trimmed);
    diagnostics.extend(rule_diags);
    requires_danger_confirmation |= rule_danger;

    // 2. Análise sintática e AST via sqlparser-rs (com camada de compatibilidade para Firebird)
    let (ast_diags, ast_danger) = parser::analyze_ast(engine, trimmed);
    for d in ast_diags {
        // Evita duplicar exatamente o mesmo código de segurança já detectado
        if !diagnostics.iter().any(|existing| existing.code == d.code) {
            diagnostics.push(d);
        }
    }
    requires_danger_confirmation |= ast_danger;

    let has_errors = diagnostics
        .iter()
        .any(|d| d.severity == DiagnosticSeverity::Error);

    AnalysisReport {
        engine,
        diagnostics,
        has_errors,
        requires_danger_confirmation,
        validated_online: false,
        plan_text: None,
        result_columns: vec![],
        impact: None,
    }
}

/// Análise híbrida completa: Offline + PREPARE/EXPLAIN no SGBD conectado + inspeção do plano.
pub async fn analyze_hybrid(adapter: Arc<dyn DatabaseAdapter>, sql: &str) -> AnalysisReport {
    let engine = adapter.engine();
    let mut report = analyze_offline(engine, sql);

    if sql.trim().is_empty() {
        return report;
    }

    match adapter.prepare_and_plan(sql).await {
        Ok(prep) => {
            report.validated_online = true;
            report.result_columns = prep.result_columns;

            if !prep.valid {
                let raw = prep
                    .error_message
                    .unwrap_or_else(|| "Erro desconhecido ao preparar consulta.".into());
                let friendly =
                    explain_native_error(engine.as_str(), &raw, prep.error_code.as_deref());

                report.diagnostics.push(SqlDiagnostic {
                    severity: DiagnosticSeverity::Error,
                    category: DiagnosticCategory::Database,
                    code: friendly.code.unwrap_or_else(|| "DB_PREPARE_ERR".into()),
                    line: extract_line_from_error(&raw),
                    column: None,
                    message: format!("{} ({})", friendly.explanation, friendly.raw_message),
                    suggestion: friendly.suggestion,
                    source: "database".into(),
                });
            } else {
                // Remove eventuais falsos positivos de parser sintático offline se o SGBD aceitou o PREPARE
                report.diagnostics.retain(|d| {
                    !(d.source == "offline" && d.category == DiagnosticCategory::Syntax)
                });

                if let Some(plan) = prep.plan_text {
                    let perf_diags = plan_inspector::inspect_plan(engine, &plan);
                    report.diagnostics.extend(perf_diags);
                    report.impact = Some(estimate_impact(
                        engine,
                        sql,
                        Some(&plan),
                        prep.table_hints,
                    ));
                    report.plan_text = Some(plan);
                } else {
                    report.impact = Some(estimate_impact(engine, sql, None, prep.table_hints));
                }
            }
        }
        Err(e) => {
            report.diagnostics.push(SqlDiagnostic {
                severity: DiagnosticSeverity::Warning,
                category: DiagnosticCategory::Database,
                code: "ONLINE_VALIDATE_UNAVAILABLE".into(),
                line: None,
                column: None,
                message: format!("Não foi possível executar validação online (PREPARE): {e}"),
                suggestion: Some(
                    "Os diagnósticos offline continuam válidos; verifique conectividade e permissões."
                        .into(),
                ),
                source: "database".into(),
            });
        }
    }

    report.has_errors = report
        .diagnostics
        .iter()
        .any(|d| d.severity == DiagnosticSeverity::Error);

    report
}

fn extract_line_from_error(msg: &str) -> Option<usize> {
    let lower = msg.to_lowercase();
    for marker in ["line ", "linha "] {
        if let Some(idx) = lower.find(marker) {
            let rest = &lower[idx + marker.len()..];
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(n) = digits.parse::<usize>() {
                if n > 0 {
                    return Some(n);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_update_and_delete_without_where() {
        let rep1 = analyze_offline(EngineKind::Postgres, "UPDATE clientes SET ativo = false;");
        assert!(rep1.requires_danger_confirmation);
        assert!(rep1.diagnostics.iter().any(|d| d.code == "SAFETY_UPDATE_NO_WHERE"));

        let rep2 = analyze_offline(EngineKind::Firebird, "DELETE FROM pedidos;");
        assert!(rep2.requires_danger_confirmation);
        assert!(rep2.diagnostics.iter().any(|d| d.code == "SAFETY_DELETE_NO_WHERE"));

        let rep3 = analyze_offline(EngineKind::Postgres, "DELETE FROM pedidos WHERE id = 10;");
        assert!(!rep3.requires_danger_confirmation);
        assert!(!rep3.has_errors);
    }

    #[test]
    fn detects_dialect_mismatches() {
        let fb_limit = analyze_offline(EngineKind::Firebird, "SELECT id FROM clientes LIMIT 10;");
        assert!(fb_limit.diagnostics.iter().any(|d| d.code == "DIALECT_LIMIT_UNSUPPORTED"));

        let mssql_limit = analyze_offline(EngineKind::Mssql, "SELECT id FROM clientes LIMIT 10;");
        assert!(mssql_limit.diagnostics.iter().any(|d| d.code == "DIALECT_LIMIT_UNSUPPORTED"));

        let pg_top = analyze_offline(EngineKind::Postgres, "SELECT TOP 10 id FROM clientes;");
        assert!(pg_top.diagnostics.iter().any(|d| d.code == "DIALECT_TOP_UNSUPPORTED"));

        let fb_valid = analyze_offline(EngineKind::Firebird, "SELECT FIRST 10 SKIP 5 id, nome FROM clientes WHERE ativo = 1;");
        assert!(!fb_valid.has_errors);

        // Parâmetros nomeados `:param` não devem gerar falso erro de sintaxe em nenhum SGBD
        for eng in [EngineKind::Firebird, EngineKind::Postgres, EngineKind::Mysql, EngineKind::Mssql] {
            let rep = analyze_offline(eng, "SELECT c.cli_codigo FROM cliente c WHERE c.cli_codigo = :cli_codigo");
            assert!(!rep.has_errors, "engine {:?} falhou com :param", eng);
        }

        // Cast PostgreSQL `::integer` continua válido
        let pg_cast = analyze_offline(EngineKind::Postgres, "SELECT id::integer FROM cliente WHERE codigo = :cod");
        assert!(!pg_cast.has_errors);
    }
}
