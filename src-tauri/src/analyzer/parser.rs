use sqlparser::ast::Statement;
use sqlparser::dialect::{Dialect, GenericDialect, MsSqlDialect, MySqlDialect, PostgreSqlDialect};
use sqlparser::parser::Parser;

use crate::analyzer::rules::{find_keyword_line, has_standalone_word, strip_comments_and_strings};
use crate::analyzer::{DiagnosticCategory, DiagnosticSeverity, SqlDiagnostic};
use crate::storage::sqlite::EngineKind;

/// Analisa a AST via `sqlparser-rs` com suporte adaptado ao dialeto Firebird 3.0–5.0.
pub fn analyze_ast(engine: EngineKind, sql: &str) -> (Vec<SqlDiagnostic>, bool) {
    let mut diags = Vec::new();
    let mut danger = false;

    // Normaliza parâmetros nomeados `:param` para NULL apenas na cópia de análise AST
    // (evita falsos erros de sintaxe em dialetos que não aceitam `:nome` nativamente).
    let mut parse_target = normalize_named_params_for_ast(sql);
    if engine == EngineKind::Firebird {
        parse_target = normalize_firebird_for_ast(&parse_target);
    }

    let dialect: Box<dyn Dialect> = match engine {
        EngineKind::Postgres => Box::new(PostgreSqlDialect {}),
        EngineKind::Mysql => Box::new(MySqlDialect {}),
        EngineKind::Mssql => Box::new(MsSqlDialect {}),
        EngineKind::Firebird => Box::new(GenericDialect {}),
    };

    match Parser::parse_sql(dialect.as_ref(), &parse_target) {
        Ok(statements) => {
            for stmt in statements {
                match stmt {
                    Statement::Update {
                        table, selection, ..
                    } => {
                        if selection.is_none() {
                            danger = true;
                            diags.push(SqlDiagnostic {
                                severity: DiagnosticSeverity::Error,
                                category: DiagnosticCategory::Safety,
                                code: "SAFETY_UPDATE_NO_WHERE".into(),
                                line: find_keyword_line(sql, "UPDATE"),
                                column: None,
                                message: format!(
                                    "UPDATE na tabela '{}' sem cláusula WHERE alterará TODOS os registros.",
                                    table
                                ),
                                suggestion: Some(
                                    "Adicione uma cláusula WHERE restritiva antes de executar este UPDATE."
                                        .into(),
                                ),
                                source: "offline".into(),
                            });
                        }
                    }
                    Statement::Delete(del) => {
                        if del.selection.is_none() {
                            danger = true;
                            diags.push(SqlDiagnostic {
                                severity: DiagnosticSeverity::Error,
                                category: DiagnosticCategory::Safety,
                                code: "SAFETY_DELETE_NO_WHERE".into(),
                                line: find_keyword_line(sql, "DELETE"),
                                column: None,
                                message: "DELETE sem cláusula WHERE removerá TODOS os registros da tabela.".into(),
                                suggestion: Some(
                                    "Inclua uma cláusula WHERE filtrando os registros alvo ou use TRUNCATE se a intenção for limpar tudo."
                                        .into(),
                                ),
                                source: "offline".into(),
                            });
                        }
                    }
                    Statement::Drop { .. } | Statement::Truncate { .. } => {
                        danger = true;
                    }
                    _ => {}
                }
            }
        }
        Err(parse_err) => {
            // Checagem de segurança mesmo quando a sintaxe tem extensões proprietárias não reconhecidas pela AST
            let clean_upper = strip_comments_and_strings(sql).to_uppercase();
            if clean_upper.trim_start().starts_with("UPDATE ")
                && !clean_upper.trim_start().starts_with("UPDATE OR INSERT")
                && !has_standalone_word(&clean_upper, "WHERE")
            {
                danger = true;
                diags.push(SqlDiagnostic {
                    severity: DiagnosticSeverity::Error,
                    category: DiagnosticCategory::Safety,
                    code: "SAFETY_UPDATE_NO_WHERE".into(),
                    line: find_keyword_line(sql, "UPDATE"),
                    column: None,
                    message: "UPDATE sem cláusula WHERE detectado.".into(),
                    suggestion: Some("Adicione uma cláusula WHERE restritiva.".into()),
                    source: "offline".into(),
                });
            }
            if clean_upper.trim_start().starts_with("DELETE ")
                && !has_standalone_word(&clean_upper, "WHERE")
            {
                danger = true;
                diags.push(SqlDiagnostic {
                    severity: DiagnosticSeverity::Error,
                    category: DiagnosticCategory::Safety,
                    code: "SAFETY_DELETE_NO_WHERE".into(),
                    line: find_keyword_line(sql, "DELETE"),
                    column: None,
                    message: "DELETE sem cláusula WHERE detectado.".into(),
                    suggestion: Some("Adicione uma cláusula WHERE restritiva.".into()),
                    source: "offline".into(),
                });
            }

            // No Firebird, construções PSQL (EXECUTE BLOCK, UPDATE OR INSERT, ROWS x TO y) são válidas no servidor
            let is_known_fb_extension = engine == EngineKind::Firebird
                && (clean_upper.contains("EXECUTE BLOCK")
                    || clean_upper.contains("UPDATE OR INSERT")
                    || clean_upper.contains(" ROWS ")
                    || clean_upper.contains("GEN_ID("));

            if !is_known_fb_extension {
                diags.push(SqlDiagnostic {
                    severity: DiagnosticSeverity::Error,
                    category: DiagnosticCategory::Syntax,
                    code: "SYNTAX_PARSE_ERROR".into(),
                    line: None,
                    column: None,
                    message: format!("Possível erro de sintaxe SQL: {parse_err}"),
                    suggestion: Some(
                        "Revise a sintaxe para o dialeto selecionado ou clique em 'Validar no Banco (PREPARE)' para confirmação definitiva."
                            .into(),
                    ),
                    source: "offline".into(),
                });
            }
        }
    }

    (diags, danger)
}

/// Remove temporariamente `FIRST N` e `SKIP M` logo após `SELECT` no Firebird
/// para que o parser ANSI consiga validar o restante da consulta sem falsos positivos.
fn normalize_firebird_for_ast(sql: &str) -> String {
    let tokens: Vec<&str> = sql.split_whitespace().collect();
    if tokens.len() < 3 || !tokens[0].eq_ignore_ascii_case("SELECT") {
        return sql.to_string();
    }

    let mut out = vec![tokens[0]];
    let mut i = 1;
    while i < tokens.len() {
        if (tokens[i].eq_ignore_ascii_case("FIRST") || tokens[i].eq_ignore_ascii_case("SKIP"))
            && i + 1 < tokens.len()
            && tokens[i + 1].chars().all(|c| c.is_ascii_digit())
            && out.len() == 1
        {
            i += 2;
            continue;
        }
        out.push(tokens[i]);
        i += 1;
    }
    out.join(" ")
}

/// Substitui `:nome` (fora de strings, comentários e `::cast`) por `NULL` apenas para o parser AST.
fn normalize_named_params_for_ast(sql: &str) -> String {
    let chars: Vec<char> = sql.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    let mut in_single = false;
    let mut in_double = false;
    let mut in_line_comment = false;
    let mut in_block_comment = false;

    while i < len {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();

        if in_line_comment {
            out.push(ch);
            if ch == '\n' {
                in_line_comment = false;
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            out.push(ch);
            if ch == '*' && next == Some('/') {
                out.push('/');
                in_block_comment = false;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if in_single {
            out.push(ch);
            if ch == '\'' {
                if next == Some('\'') {
                    out.push('\'');
                    i += 2;
                    continue;
                }
                in_single = false;
            }
            i += 1;
            continue;
        }
        if in_double {
            out.push(ch);
            if ch == '"' {
                in_double = false;
            }
            i += 1;
            continue;
        }

        if ch == '-' && next == Some('-') {
            in_line_comment = true;
            out.push_str("--");
            i += 2;
            continue;
        }
        if ch == '/' && next == Some('*') {
            in_block_comment = true;
            out.push_str("/*");
            i += 2;
            continue;
        }
        if ch == '\'' {
            in_single = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == '"' {
            in_double = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == ':' && next == Some(':') {
            out.push_str("::");
            i += 2;
            continue;
        }
        if ch == ':' && next.map(|c| c.is_ascii_alphabetic() || c == '_').unwrap_or(false) {
            let prev = if i > 0 { Some(chars[i - 1]) } else { None };
            let prev_is_ident = prev
                .map(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$' || c == ':')
                .unwrap_or(false);
            if !prev_is_ident {
                out.push_str("NULL");
                i += 2;
                while i < len
                    && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == '$')
                {
                    i += 1;
                }
                continue;
            }
        }

        out.push(ch);
        i += 1;
    }

    out
}
