use crate::analyzer::{DiagnosticCategory, DiagnosticSeverity, SqlDiagnostic};
use crate::storage::sqlite::EngineKind;

/// Executa regras léxicas rápidas de segurança, balanceamento, dialeto e performance estática.
pub fn run_static_rules(engine: EngineKind, sql: &str) -> (Vec<SqlDiagnostic>, bool) {
    let mut diags = Vec::new();
    let mut danger = false;

    // 1. Balanceamento de parênteses e aspas simples (ignora comentários -- e /* */)
    check_delimiters(sql, &mut diags);

    // Normaliza removendo literais string e comentários para evitar falsos positivos nas palavras-chave
    let stripped = strip_comments_and_strings(sql);
    let upper = stripped.to_uppercase();

    // 2. Comandos destrutivos de DDL
    if contains_word_sequence(&upper, &["DROP", "TABLE"])
        || contains_word_sequence(&upper, &["DROP", "DATABASE"])
        || contains_word_sequence(&upper, &["DROP", "SCHEMA"])
    {
        danger = true;
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Warning,
            category: DiagnosticCategory::Safety,
            code: "SAFETY_DESTRUCTIVE_DROP".into(),
            line: find_keyword_line(sql, "DROP"),
            column: None,
            message: "Comando destrutivo DROP detectado — remove permanentemente a estrutura e os dados.".into(),
            suggestion: Some("Confirme se está conectado ao ambiente correto e se possui backup antes de executar.".into()),
            source: "offline".into(),
        });
    }

    if has_standalone_word(&upper, "TRUNCATE") {
        danger = true;
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Warning,
            category: DiagnosticCategory::Safety,
            code: "SAFETY_TRUNCATE".into(),
            line: find_keyword_line(sql, "TRUNCATE"),
            column: None,
            message: "Comando TRUNCATE detectado — apaga todos os registros da tabela sem filtro.".into(),
            suggestion: Some("Verifique o ambiente alvo; em muitos SGBDs TRUNCATE ignora triggers e pode não ser revertível.".into()),
            source: "offline".into(),
        });
    }

    // 3. Tautologia em WHERE (ex.: WHERE 1=1 ou WHERE TRUE) em UPDATE/DELETE
    if (has_standalone_word(&upper, "UPDATE") || has_standalone_word(&upper, "DELETE"))
        && (upper.contains("WHERE 1=1")
            || upper.contains("WHERE 1 = 1")
            || upper.contains("WHERE TRUE"))
    {
        danger = true;
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Warning,
            category: DiagnosticCategory::Safety,
            code: "SAFETY_TAUTOLOGICAL_WHERE".into(),
            line: find_keyword_line(sql, "WHERE"),
            column: None,
            message: "Cláusula WHERE tautológica (ex.: WHERE 1=1) em comando de escrita afetará todas as linhas.".into(),
            suggestion: Some("Substitua por um predicado restritivo específico (ex.: chave primária ou filtro de domínio).".into()),
            source: "offline".into(),
        });
    }

    // 4. Divergências de Dialeto por SGBD
    if has_standalone_word(&upper, "LIMIT")
        && matches!(engine, EngineKind::Firebird | EngineKind::Mssql)
    {
        let suggestion = match engine {
            EngineKind::Firebird => {
                "No Firebird use 'SELECT FIRST N SKIP M ...' ou '... ROWS 1 TO N' (ou 'FETCH FIRST N ROWS ONLY' no Firebird 3+)."
            }
            EngineKind::Mssql => {
                "No SQL Server use 'SELECT TOP N ...' ou 'ORDER BY ... OFFSET 0 ROWS FETCH NEXT N ROWS ONLY'."
            }
            _ => "",
        };
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Error,
            category: DiagnosticCategory::Dialect,
            code: "DIALECT_LIMIT_UNSUPPORTED".into(),
            line: find_keyword_line(sql, "LIMIT"),
            column: None,
            message: format!(
                "A cláusula LIMIT não é suportada no dialeto {}.",
                engine.as_str().to_uppercase()
            ),
            suggestion: Some(suggestion.into()),
            source: "offline".into(),
        });
    }

    if contains_word_sequence(&upper, &["SELECT", "TOP"]) && engine != EngineKind::Mssql {
        let suggestion = match engine {
            EngineKind::Firebird => "No Firebird substitua TOP N por 'SELECT FIRST N ...' ou 'FETCH FIRST N ROWS ONLY'.",
            _ => "Substitua TOP N pela cláusula 'LIMIT N' ao final da consulta.",
        };
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Error,
            category: DiagnosticCategory::Dialect,
            code: "DIALECT_TOP_UNSUPPORTED".into(),
            line: find_keyword_line(sql, "TOP"),
            column: None,
            message: format!(
                "A sintaxe 'SELECT TOP N' é específica do SQL Server e inválida em {}.",
                engine.as_str().to_uppercase()
            ),
            suggestion: Some(suggestion.into()),
            source: "offline".into(),
        });
    }

    if contains_word_sequence(&upper, &["SELECT", "FIRST"]) && engine != EngineKind::Firebird {
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Error,
            category: DiagnosticCategory::Dialect,
            code: "DIALECT_FIRST_UNSUPPORTED".into(),
            line: find_keyword_line(sql, "FIRST"),
            column: None,
            message: format!(
                "A sintaxe 'SELECT FIRST N' é exclusiva do Firebird e não funciona em {}.",
                engine.as_str().to_uppercase()
            ),
            suggestion: Some(match engine {
                EngineKind::Mssql => "Use 'SELECT TOP N ...' no SQL Server.".into(),
                _ => "Use 'LIMIT N' ao final da consulta.".into(),
            }),
            source: "offline".into(),
        });
    }

    if has_standalone_word(&upper, "ILIKE") && engine != EngineKind::Postgres {
        let suggestion = match engine {
            EngineKind::Firebird => "No Firebird use o operador 'CONTAINING' ou 'LOWER(col) LIKE LOWER(...)'.".into(),
            EngineKind::Mysql => "No MySQL/MariaDB use 'LIKE' (case-insensitive em collations _ci) ou 'LOWER(col) LIKE ...'.".into(),
            EngineKind::Mssql => "No SQL Server use 'LIKE' com collation CI ou 'LOWER(col) LIKE LOWER(...)'.".into(),
            _ => String::new(),
        };
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Error,
            category: DiagnosticCategory::Dialect,
            code: "DIALECT_ILIKE_UNSUPPORTED".into(),
            line: find_keyword_line(sql, "ILIKE"),
            column: None,
            message: format!(
                "O operador ILIKE é específico do PostgreSQL e não existe em {}.",
                engine.as_str().to_uppercase()
            ),
            suggestion: Some(suggestion),
            source: "offline".into(),
        });
    }

    if upper.contains("IFNULL(") && matches!(engine, EngineKind::Postgres | EngineKind::Mssql | EngineKind::Firebird) {
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Warning,
            category: DiagnosticCategory::Dialect,
            code: "DIALECT_IFNULL_PORTABILITY".into(),
            line: find_keyword_line(sql, "IFNULL"),
            column: None,
            message: "A função IFNULL() é do MySQL/SQLite e pode falhar neste SGBD.".into(),
            suggestion: Some("Substitua por COALESCE(valor, padrao), que segue o padrão ANSI SQL em todos os 4 SGBDs.".into()),
            source: "offline".into(),
        });
    }

    if upper.contains("ISNULL(") && engine != EngineKind::Mssql {
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Warning,
            category: DiagnosticCategory::Dialect,
            code: "DIALECT_ISNULL_PORTABILITY".into(),
            line: find_keyword_line(sql, "ISNULL"),
            column: None,
            message: "ISNULL(a, b) com 2 argumentos é específico do SQL Server.".into(),
            suggestion: Some("Substitua por COALESCE(a, b) para compatibilidade universal.".into()),
            source: "offline".into(),
        });
    }

    // 5. Performance estática (heurísticas leves)
    if contains_word_sequence(&upper, &["SELECT", "*"]) {
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Info,
            category: DiagnosticCategory::Performance,
            code: "PERF_SELECT_STAR".into(),
            line: find_keyword_line(sql, "SELECT"),
            column: None,
            message: "Uso de 'SELECT *' transfere todas as colunas (incluindo BLOBs/TEXT grandes) e impede Index-Only Scans.".into(),
            suggestion: Some("Liste explicitamente apenas as colunas necessárias para melhorar performance e previsibilidade.".into()),
            source: "offline".into(),
        });
    }

    if sql.to_uppercase().contains("LIKE '%") {
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Info,
            category: DiagnosticCategory::Performance,
            code: "PERF_LEADING_WILDCARD".into(),
            line: find_keyword_line(sql, "LIKE"),
            column: None,
            message: "Padrão LIKE com curinga inicial ('%...') normalmente impede o uso de índices B-Tree.".into(),
            suggestion: Some("Se a tabela for grande, avalie filtro por prefixo ('valor%'), índice trigram/full-text ou índice funcional.".into()),
            source: "offline".into(),
        });
    }

    (diags, danger)
}

fn check_delimiters(sql: &str, diags: &mut Vec<SqlDiagnostic>) {
    let mut in_single_quote = false;
    let mut in_line_comment = false;
    let mut in_block_comment = false;
    let mut paren_stack: Vec<(usize, usize)> = Vec::new();
    let mut quote_open_pos: Option<(usize, usize)> = None;

    let chars: Vec<char> = sql.chars().collect();
    let mut i = 0usize;
    let mut line = 1usize;
    let mut col = 1usize;

    while i < chars.len() {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();

        if ch == '\n' {
            line += 1;
            col = 1;
            in_line_comment = false;
            i += 1;
            continue;
        }

        if in_line_comment {
            col += 1;
            i += 1;
            continue;
        }

        if in_block_comment {
            if ch == '*' && next == Some('/') {
                in_block_comment = false;
                i += 2;
                col += 2;
                continue;
            }
            col += 1;
            i += 1;
            continue;
        }

        if !in_single_quote {
            if ch == '-' && next == Some('-') {
                in_line_comment = true;
                i += 2;
                col += 2;
                continue;
            }
            if ch == '/' && next == Some('*') {
                in_block_comment = true;
                i += 2;
                col += 2;
                continue;
            }
        }

        if ch == '\'' {
            if in_single_quote && next == Some('\'') {
                // Escaped single quote ''
                i += 2;
                col += 2;
                continue;
            }
            in_single_quote = !in_single_quote;
            if in_single_quote {
                quote_open_pos = Some((line, col));
            } else {
                quote_open_pos = None;
            }
        } else if !in_single_quote {
            if ch == '(' {
                paren_stack.push((line, col));
            } else if ch == ')' {
                if paren_stack.pop().is_none() {
                    diags.push(SqlDiagnostic {
                        severity: DiagnosticSeverity::Error,
                        category: DiagnosticCategory::Syntax,
                        code: "SYNTAX_UNMATCHED_CLOSE_PAREN".into(),
                        line: Some(line),
                        column: Some(col),
                        message: "Parêntese de fechamento ')' sem abertura correspondente.".into(),
                        suggestion: Some("Remova o ')' excedente ou adicione o '(' correspondente.".into()),
                        source: "offline".into(),
                    });
                }
            }
        }

        col += 1;
        i += 1;
    }

    if let Some((l, c)) = quote_open_pos {
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Error,
            category: DiagnosticCategory::Syntax,
            code: "SYNTAX_UNCLOSED_STRING".into(),
            line: Some(l),
            column: Some(c),
            message: "Literal de texto (aspas simples ') não fechado.".into(),
            suggestion: Some("Feche a string com aspas simples (') ou escape aspas internas usando ''.".into()),
            source: "offline".into(),
        });
    }

    if let Some((l, c)) = paren_stack.last().copied() {
        diags.push(SqlDiagnostic {
            severity: DiagnosticSeverity::Error,
            category: DiagnosticCategory::Syntax,
            code: "SYNTAX_UNCLOSED_PAREN".into(),
            line: Some(l),
            column: Some(c),
            message: "Parêntese '(' aberto e não fechado.".into(),
            suggestion: Some("Adicione o parêntese de fechamento ')' correspondente.".into()),
            source: "offline".into(),
        });
    }
}

pub fn strip_comments_and_strings(sql: &str) -> String {
    let mut out = String::with_capacity(sql.len());
    let chars: Vec<char> = sql.chars().collect();
    let mut i = 0;
    let mut in_quote = false;
    let mut in_line_comment = false;
    let mut in_block_comment = false;

    while i < chars.len() {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();

        if in_line_comment {
            if ch == '\n' {
                in_line_comment = false;
                out.push('\n');
            }
            i += 1;
            continue;
        }
        if in_block_comment {
            if ch == '*' && next == Some('/') {
                in_block_comment = false;
                out.push(' ');
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if in_quote {
            if ch == '\'' {
                if next == Some('\'') {
                    i += 2;
                    continue;
                }
                in_quote = false;
                out.push(' ');
            }
            i += 1;
            continue;
        }

        if ch == '-' && next == Some('-') {
            in_line_comment = true;
            i += 2;
            continue;
        }
        if ch == '/' && next == Some('*') {
            in_block_comment = true;
            i += 2;
            continue;
        }
        if ch == '\'' {
            in_quote = true;
            out.push(' ');
            i += 1;
            continue;
        }

        out.push(ch);
        i += 1;
    }
    out
}

fn tokenize_words(upper_sql: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in upper_sql.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '$' {
            current.push(ch);
        } else {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            if ch == '*' {
                tokens.push("*".into());
            }
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

pub fn has_standalone_word(upper_sql: &str, word: &str) -> bool {
    tokenize_words(upper_sql).iter().any(|t| t == word)
}

pub fn contains_word_sequence(upper_sql: &str, seq: &[&str]) -> bool {
    let tokens = tokenize_words(upper_sql);
    if tokens.len() < seq.len() {
        return false;
    }
    tokens
        .windows(seq.len())
        .any(|w| w.iter().zip(seq.iter()).all(|(a, b)| a == b))
}

pub fn find_keyword_line(sql: &str, keyword: &str) -> Option<usize> {
    let kw = keyword.to_uppercase();
    for (idx, line) in sql.lines().enumerate() {
        if line.to_uppercase().contains(&kw) {
            return Some(idx + 1);
        }
    }
    None
}
