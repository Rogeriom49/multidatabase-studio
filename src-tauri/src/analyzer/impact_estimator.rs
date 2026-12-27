use serde::{Deserialize, Serialize};

use crate::core::types::TableStorageHint;
use crate::storage::sqlite::{EngineKind, QueryHistoryRecord};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImpactLevel {
    Low,
    Moderate,
    High,
    Critical,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImpactEstimate {
    pub level: ImpactLevel,
    /// Pontuação relativa de 0 a 100 (quanto maior, maior o risco de lentidão/carga).
    pub score: u8,
    pub label: String,
    pub summary: String,
    pub estimated_cost: Option<f64>,
    pub estimated_rows: Option<u64>,
    pub full_scan_count: usize,
    pub sort_count: usize,
    pub nested_loop_count: usize,
    pub table_hints: Vec<TableStorageHint>,
    pub factors: Vec<String>,
    pub history_hint: Option<String>,
}

/// Estima o impacto relativo de execução a partir do plano retornado pelo SGBD,
/// estatísticas de tabelas (ex.: Firebird) e heurísticas do texto SQL.
pub fn estimate_impact(
    engine: EngineKind,
    sql: &str,
    plan_text: Option<&str>,
    table_hints: Vec<TableStorageHint>,
) -> ImpactEstimate {
    let plan = plan_text.unwrap_or("");
    let upper_plan = plan.to_uppercase();
    let upper_sql = sql.to_uppercase();

    let mut score: i32 = 10;
    let mut factors: Vec<String> = Vec::new();
    let mut estimated_cost: Option<f64> = None;
    let mut estimated_rows: Option<u64> = None;

    let (full_scan_count, sort_count, nested_loop_count) = match engine {
        EngineKind::Postgres => {
            let (cost, rows) = parse_pg_cost_and_rows(plan);
            estimated_cost = cost;
            estimated_rows = rows;

            let seq_scans = count_occurrences(&upper_plan, "SEQ SCAN");
            let sorts = count_occurrences(&upper_plan, "SORT");
            let loops = count_occurrences(&upper_plan, "NESTED LOOP");

            if let Some(c) = cost {
                if c >= 100_000.0 {
                    score += 55;
                    factors.push(format!("Custo estimado muito elevado no PostgreSQL ({c:.1})."));
                } else if c >= 10_000.0 {
                    score += 38;
                    factors.push(format!("Custo estimado alto no PostgreSQL ({c:.1})."));
                } else if c >= 1_000.0 {
                    score += 20;
                    factors.push(format!("Custo estimado moderado no PostgreSQL ({c:.1})."));
                } else {
                    factors.push(format!("Custo estimado baixo no PostgreSQL ({c:.1})."));
                }
            }

            if let Some(r) = rows {
                if r >= 500_000 {
                    score += 25;
                    factors.push(format!("Volume estimado de ~{} linhas no resultado/estágio principal.", format_pt_int(r)));
                } else if r >= 50_000 {
                    score += 14;
                    factors.push(format!("Volume estimado de ~{} linhas.", format_pt_int(r)));
                }
            }

            if seq_scans > 0 {
                score += (seq_scans as i32 * 14).min(30);
                factors.push(format!("{seq_scans} leitura(s) sequencial(is) completa(s) (Seq Scan)."));
            }
            if sorts > 0 {
                score += (sorts as i32 * 8).min(16);
                factors.push(format!("{sorts} operação(ões) de ordenação (Sort)."));
            }
            if loops > 0 && seq_scans > 0 {
                score += 15;
                factors.push("Combinação de Nested Loop com Seq Scan pode multiplicar leituras.".into());
            }

            (seq_scans, sorts, loops)
        }

        EngineKind::Mysql => {
            let (cost, rows, full_scans, filesorts, temp_tables) = parse_mysql_json_plan(plan);
            estimated_cost = cost;
            estimated_rows = rows;

            if let Some(c) = cost {
                if c >= 50_000.0 {
                    score += 55;
                    factors.push(format!("Custo estimado muito elevado no MySQL ({c:.1})."));
                } else if c >= 5_000.0 {
                    score += 36;
                    factors.push(format!("Custo estimado alto no MySQL ({c:.1})."));
                } else if c >= 500.0 {
                    score += 18;
                    factors.push(format!("Custo estimado moderado no MySQL ({c:.1})."));
                } else {
                    factors.push(format!("Custo estimado baixo no MySQL ({c:.1})."));
                }
            }

            if let Some(r) = rows {
                if r >= 500_000 {
                    score += 25;
                    factors.push(format!("Estimativa de ~{} linhas examinadas.", format_pt_int(r)));
                } else if r >= 50_000 {
                    score += 14;
                    factors.push(format!("Estimativa de ~{} linhas examinadas.", format_pt_int(r)));
                }
            }

            if full_scans > 0 {
                score += (full_scans as i32 * 15).min(32);
                factors.push(format!("{full_scans} Full Table Scan(s) (access_type: ALL)."));
            }
            if filesorts > 0 {
                score += (filesorts as i32 * 10).min(18);
                factors.push(format!("{filesorts} ordenação(ões) em disco/memória (using_filesort)."));
            }
            if temp_tables > 0 {
                score += 12;
                factors.push("Uso de tabela temporária interna (using_temporary_table).".into());
            }

            (full_scans, filesorts, 0)
        }

        EngineKind::Mssql => {
            let full_scans = count_occurrences(&upper_plan, "TABLE SCAN")
                + count_occurrences(&upper_plan, "CLUSTERED INDEX SCAN");
            let sorts = count_occurrences(&upper_plan, "SORT(");
            let loops = count_occurrences(&upper_plan, "NESTED LOOPS");
            let lookups = count_occurrences(&upper_plan, "KEY LOOKUP")
                + count_occurrences(&upper_plan, "RID LOOKUP");

            if full_scans > 0 {
                score += (full_scans as i32 * 22).min(45);
                factors.push(format!("{full_scans} varredura(s) completa(s) (Table/Clustered Index Scan)."));
            } else if !plan.is_empty() {
                factors.push("Plano utiliza busca por índice (Seek) sem varredura completa.".into());
            }
            if sorts > 0 {
                score += (sorts as i32 * 12).min(20);
                factors.push(format!("{sorts} operação(ões) de Sort no plano estimado."));
            }
            if lookups > 0 {
                score += 10;
                factors.push(format!("{lookups} Key/RID Lookup(s) para buscar colunas fora do índice."));
            }
            if loops > 0 && full_scans > 0 {
                score += 18;
                factors.push("Nested Loops combinado com varredura completa.".into());
            }

            (full_scans, sorts, loops)
        }

        EngineKind::Firebird => {
            // Conta Full Scan no Explained Plan (preferencial) ou NATURAL no plano clássico
            let explained_scans = count_occurrences(&upper_plan, "FULL SCAN");
            let classic_scans = count_occurrences(&upper_plan, " NATURAL");
            let full_scans = if explained_scans > 0 {
                explained_scans
            } else {
                classic_scans
            };

            let sorts = count_occurrences(&upper_plan, "-> SORT")
                .max(count_occurrences(&upper_plan, "PLAN SORT"));
            let loops = count_occurrences(&upper_plan, "NESTED LOOP");
            let index_scans = count_occurrences(&upper_plan, "INDEX ")
                + count_occurrences(&upper_plan, "ACCESS BY ID");

            // Soma estimativa de linhas a partir das estatísticas de PK (RDB$INDICES) das tabelas em Full Scan
            let mut max_full_scan_rows: u64 = 0;
            let mut total_hint_rows: u64 = 0;
            let mut max_full_scan_pages: u64 = 0;

            for hint in &table_hints {
                if let Some(r) = hint.approx_rows {
                    total_hint_rows = total_hint_rows.saturating_add(r);
                    if hint.full_scan && r > max_full_scan_rows {
                        max_full_scan_rows = r;
                    }
                }
                if hint.full_scan && hint.pointer_pages > max_full_scan_pages {
                    max_full_scan_pages = hint.pointer_pages;
                }
            }

            if total_hint_rows > 0 {
                estimated_rows = Some(if max_full_scan_rows > 0 {
                    max_full_scan_rows
                } else {
                    total_hint_rows
                });
            }

            if full_scans > 0 {
                // Peso base de Full Scan calibrado pelo porte físico real da tabela no Firebird
                if max_full_scan_rows >= 500_000 || max_full_scan_pages >= 20 {
                    score += 55;
                    factors.push(format!(
                        "Full Scan (NATURAL) em tabela grande (~{} registros estimados).",
                        format_pt_int(max_full_scan_rows)
                    ));
                } else if max_full_scan_rows >= 50_000 || max_full_scan_pages >= 4 {
                    score += 36;
                    factors.push(format!(
                        "Full Scan (NATURAL) em tabela de porte médio (~{} registros estimados).",
                        format_pt_int(max_full_scan_rows)
                    ));
                } else if max_full_scan_rows > 0 {
                    score += 22;
                    factors.push(format!(
                        "Full Scan (NATURAL) em tabela pequena (~{} registros estimados).",
                        format_pt_int(max_full_scan_rows)
                    ));
                } else {
                    score += (full_scans as i32 * 20).min(40);
                    factors.push(format!("{full_scans} Full Scan(s) (NATURAL) detectado(s)."));
                }
            } else if index_scans > 0 {
                factors.push("Consulta utiliza acesso por índice no Firebird (sem Full Scan).".into());
            }

            if sorts > 0 {
                score += if max_full_scan_rows >= 50_000 { 18 } else { 10 };
                factors.push(format!("{sorts} ordenação(ões) em memória/disco (Sort)."));
            }
            if loops > 0 && full_scans > 0 {
                score += 20;
                factors.push("Nested Loop sobre Full Scan pode degradar rapidamente conforme a tabela cresce.".into());
            }

            (full_scans, sorts, loops)
        }
    };

    // Heurísticas adicionais leves do SQL quando não há restrição de linhas
    if upper_sql.contains("SELECT *") {
        score += 5;
        factors.push("Uso de SELECT * aumenta tráfego de rede e leitura de páginas/BLOBs.".into());
    }
    if upper_sql.contains("LIKE '%") || upper_sql.contains("CONTAINING ") {
        score += 8;
        factors.push("Filtro com curinga inicial (LIKE '%...' / CONTAINING) impede uso de índice B-Tree.".into());
    }
    if full_scan_count == 0
        && sort_count == 0
        && estimated_cost.map(|c| c < 500.0).unwrap_or(true)
        && factors.is_empty()
    {
        factors.push("Plano enxuto sem varreduras completas ou ordenações pesadas.".into());
    }

    let clamped = score.clamp(5, 100) as u8;
    let (level, label, summary) = match clamped {
        0..=29 => (
            ImpactLevel::Low,
            "Baixo".into(),
            "Execução esperada rápida (acesso seletivo ou baixo volume).".into(),
        ),
        30..=54 => (
            ImpactLevel::Moderate,
            "Moderado".into(),
            "Impacto moderado — atenção ao crescimento da tabela ou ordenações.".into(),
        ),
        55..=79 => (
            ImpactLevel::High,
            "Alto".into(),
            "Consulta pesada — risco de lentidão em tabelas médias/grandes ou horário de pico.".into(),
        ),
        _ => (
            ImpactLevel::Critical,
            "Crítico".into(),
            "Alto risco de gargalo de I/O, CPU ou travamento — otimize antes de rodar em produção.".into(),
        ),
    };

    ImpactEstimate {
        level,
        score: clamped,
        label,
        summary,
        estimated_cost,
        estimated_rows,
        full_scan_count,
        sort_count,
        nested_loop_count,
        table_hints,
        factors,
        history_hint: None,
    }
}

/// Cruza o SQL atual com o histórico local bem-sucedido da conexão para fornecer
/// referência real de duração anterior (sem executar a query novamente).
pub fn build_history_hint(sql: &str, history: &[QueryHistoryRecord]) -> Option<String> {
    let norm_target = normalize_sql_key(sql);
    if norm_target.is_empty() {
        return None;
    }

    let exact_matches: Vec<u64> = history
        .iter()
        .filter(|h| h.status == "ok" && normalize_sql_key(&h.sql_text) == norm_target)
        .map(|h| h.duration_ms.max(0) as u64)
        .collect();

    if !exact_matches.is_empty() {
        let last = exact_matches[0];
        if exact_matches.len() == 1 {
            return Some(format!(
                "Referência histórica: esta mesma consulta levou {} ms na última execução.",
                last
            ));
        }
        let avg = exact_matches.iter().sum::<u64>() / exact_matches.len() as u64;
        return Some(format!(
            "Referência histórica: última execução em {} ms (média de {} ms em {} execuções).",
            last,
            avg,
            exact_matches.len()
        ));
    }

    // Fallback: primeira tabela após FROM
    if let Some(table) = extract_primary_from_table(sql) {
        let table_matches: Vec<u64> = history
            .iter()
            .filter(|h| {
                h.status == "ok"
                    && extract_primary_from_table(&h.sql_text)
                        .map(|t| t.eq_ignore_ascii_case(&table))
                        .unwrap_or(false)
            })
            .map(|h| h.duration_ms.max(0) as u64)
            .collect();

        if !table_matches.is_empty() {
            let avg = table_matches.iter().sum::<u64>() / table_matches.len() as u64;
            return Some(format!(
                "Referência histórica na tabela {}: média de ~{} ms nas últimas {} consulta(s).",
                table,
                avg,
                table_matches.len()
            ));
        }
    }

    None
}

fn normalize_sql_key(sql: &str) -> String {
    sql.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_end_matches(';')
        .to_lowercase()
}

fn extract_primary_from_table(sql: &str) -> Option<String> {
    let tokens: Vec<&str> = sql.split_whitespace().collect();
    for pair in tokens.windows(2) {
        if pair[0].eq_ignore_ascii_case("FROM") {
            let cleaned = pair[1]
                .trim_matches(|c: char| matches!(c, '"' | '`' | '[' | ']' | ';' | ',' | '(' | ')'));
            if !cleaned.is_empty() && !cleaned.starts_with('(') {
                return Some(cleaned.to_string());
            }
        }
    }
    None
}

fn count_occurrences(haystack: &str, needle: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    haystack.matches(needle).count()
}

/// Extrai `cost=startup..total rows=N` da primeira linha do EXPLAIN (FORMAT TEXT) do PostgreSQL.
fn parse_pg_cost_and_rows(plan: &str) -> (Option<f64>, Option<u64>) {
    let first_line = plan.lines().next().unwrap_or("");
    let cost = first_line.find("cost=").and_then(|idx| {
        let rest = &first_line[idx + 5..];
        let token = rest.split_whitespace().next()?;
        let total_str = token.split("..").nth(1)?;
        total_str.parse::<f64>().ok()
    });
    let rows = first_line.find("rows=").and_then(|idx| {
        let rest = &first_line[idx + 5..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse::<u64>().ok()
    });
    (cost, rows)
}

/// Extrai métricas de `EXPLAIN FORMAT=JSON` do MySQL/MariaDB.
fn parse_mysql_json_plan(plan: &str) -> (Option<f64>, Option<u64>, usize, usize, usize) {
    let Ok(json) = serde_json::from_str::<serde_json::Value>(plan) else {
        let upper = plan.to_uppercase();
        let full = count_occurrences(&upper, "TYPE: ALL");
        return (None, None, full, 0, 0);
    };

    let mut cost: Option<f64> = None;
    let mut max_rows: u64 = 0;
    let mut full_scans: usize = 0;
    let mut filesorts: usize = 0;
    let mut temp_tables: usize = 0;

    fn walk(
        val: &serde_json::Value,
        cost: &mut Option<f64>,
        max_rows: &mut u64,
        full_scans: &mut usize,
        filesorts: &mut usize,
        temp_tables: &mut usize,
    ) {
        match val {
            serde_json::Value::Object(map) => {
                if cost.is_none() {
                    if let Some(c) = map.get("query_cost") {
                        *cost = c
                            .as_f64()
                            .or_else(|| c.as_str().and_then(|s| s.parse::<f64>().ok()));
                    }
                }
                if let Some(r) = map
                    .get("rows_examined_per_scan")
                    .or_else(|| map.get("rows_produced_per_join"))
                    .and_then(|v| v.as_u64())
                {
                    if r > *max_rows {
                        *max_rows = r;
                    }
                }
                if map
                    .get("access_type")
                    .and_then(|v| v.as_str())
                    .map(|s| s.eq_ignore_ascii_case("ALL"))
                    .unwrap_or(false)
                {
                    *full_scans += 1;
                }
                if map
                    .get("using_filesort")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                {
                    *filesorts += 1;
                }
                if map
                    .get("using_temporary_table")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                {
                    *temp_tables += 1;
                }
                for child in map.values() {
                    walk(child, cost, max_rows, full_scans, filesorts, temp_tables);
                }
            }
            serde_json::Value::Array(arr) => {
                for item in arr {
                    walk(item, cost, max_rows, full_scans, filesorts, temp_tables);
                }
            }
            _ => {}
        }
    }

    walk(
        &json,
        &mut cost,
        &mut max_rows,
        &mut full_scans,
        &mut filesorts,
        &mut temp_tables,
    );

    (
        cost,
        if max_rows > 0 { Some(max_rows) } else { None },
        full_scans,
        filesorts,
        temp_tables,
    )
}

fn format_pt_int(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (idx, ch) in s.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            out.push('.');
        }
        out.push(ch);
    }
    out.chars().rev().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimates_pg_seq_scan_and_index_scan() {
        let heavy_plan = "Sort  (cost=15420.50..15890.10 rows=85000 width=64)\n  ->  Seq Scan on pedidos  (cost=0.00..9400.00 rows=85000 width=64)";
        let heavy = estimate_impact(EngineKind::Postgres, "SELECT * FROM pedidos ORDER BY data", Some(heavy_plan), vec![]);
        assert!(matches!(heavy.level, ImpactLevel::High | ImpactLevel::Critical));
        assert_eq!(heavy.estimated_rows, Some(85000));
        assert_eq!(heavy.full_scan_count, 1);

        let fast_plan = "Index Scan using pk_pedidos on pedidos  (cost=0.28..8.30 rows=1 width=64)";
        let fast = estimate_impact(EngineKind::Postgres, "SELECT id FROM pedidos WHERE id = 1", Some(fast_plan), vec![]);
        assert_eq!(fast.level, ImpactLevel::Low);
        assert_eq!(fast.full_scan_count, 0);
    }

    #[test]
    fn estimates_firebird_using_table_size_hints() {
        let fb_plan = "Select Expression\n    -> Sort (record length: 120)\n        -> Table \"MOVIMENTO\" as \"M\" Full Scan";
        let big_hint = TableStorageHint {
            table_name: "MOVIMENTO".into(),
            approx_rows: Some(750_000),
            pointer_pages: 24,
            full_scan: true,
        };
        let rep = estimate_impact(
            EngineKind::Firebird,
            "SELECT m.id FROM MOVIMENTO m ORDER BY m.dt",
            Some(fb_plan),
            vec![big_hint],
        );
        assert_eq!(rep.level, ImpactLevel::Critical);
        assert_eq!(rep.estimated_rows, Some(750_000));
        assert_eq!(rep.full_scan_count, 1);
        assert_eq!(rep.sort_count, 1);
    }
}
