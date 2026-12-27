import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { ColumnSchema, EngineKind, ProcedureSummary, TableSummary } from "../models/db.models";

const COMMON_KEYWORDS = [
  "SELECT",
  "FROM",
  "WHERE",
  "AND",
  "OR",
  "NOT",
  "IN",
  "NOT IN",
  "EXISTS",
  "BETWEEN",
  "LIKE",
  "IS NULL",
  "IS NOT NULL",
  "ORDER BY",
  "GROUP BY",
  "HAVING",
  "INNER JOIN",
  "LEFT JOIN",
  "RIGHT JOIN",
  "FULL OUTER JOIN",
  "CROSS JOIN",
  "ON",
  "AS",
  "DISTINCT",
  "UNION",
  "UNION ALL",
  "INSERT INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE FROM",
  "CREATE TABLE",
  "ALTER TABLE",
  "DROP TABLE",
  "TRUNCATE TABLE",
  "CREATE INDEX",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "COALESCE",
  "CAST",
  "COUNT",
  "SUM",
  "AVG",
  "MIN",
  "MAX",
  "TRIM",
  "UPPER",
  "LOWER",
  "SUBSTRING",
  "CURRENT_DATE",
  "CURRENT_TIMESTAMP",
  "WITH",
  "ASC",
  "DESC",
  "NULL",
  "TRUE",
  "FALSE",
];

const ENGINE_KEYWORDS: Record<EngineKind, string[]> = {
  firebird: [
    "FIRST",
    "SKIP",
    "ROWS",
    "TO",
    "FETCH FIRST",
    "ROWS ONLY",
    "RETURNING",
    "UPDATE OR INSERT INTO",
    "MATCHING",
    "EXECUTE BLOCK",
    "EXECUTE PROCEDURE",
    "CONTAINING",
    "STARTING WITH",
    "SIMILAR TO",
    "GEN_ID",
    "NEXT VALUE FOR",
    "DATEDIFF",
    "DATEADD",
    "EXTRACT",
    "IIF",
    "LIST",
    "CURRENT_CONNECTION",
    "CURRENT_TRANSACTION",
    "RDB$DATABASE",
    "RDB$RELATIONS",
    "RDB$RELATION_FIELDS",
    "MON$ATTACHMENTS",
    "MON$STATEMENTS",
    "MON$TRANSACTIONS",
  ],
  postgres: [
    "LIMIT",
    "OFFSET",
    "ILIKE",
    "RETURNING",
    "ON CONFLICT",
    "DO UPDATE SET",
    "DO NOTHING",
    "NOW()",
    "STRING_AGG",
    "ARRAY_AGG",
    "JSONB",
    "EXPLAIN",
    "pg_stat_activity",
    "pg_backend_pid()",
  ],
  mysql: [
    "LIMIT",
    "OFFSET",
    "ON DUPLICATE KEY UPDATE",
    "REPLACE INTO",
    "SHOW TABLES",
    "SHOW DATABASES",
    "DESCRIBE",
    "GROUP_CONCAT",
    "IFNULL",
    "NOW()",
    "DATABASE()",
    "CONNECTION_ID()",
  ],
  mssql: [
    "TOP",
    "OFFSET",
    "FETCH NEXT",
    "ROWS ONLY",
    "WITH (NOLOCK)",
    "ISNULL",
    "GETDATE()",
    "DATEDIFF",
    "DATEADD",
    "STRING_AGG",
    "OUTPUT",
    "MERGE INTO",
    "sys.dm_exec_sessions",
    "sys.tables",
    "@@SPID",
  ],
};

export interface SqlCompletionCatalog {
  engine: EngineKind;
  tables: TableSummary[];
  procedures: ProcedureSummary[];
  columnsByTable: Map<string, ColumnSchema[]>;
  requestColumnsForTable: (table: TableSummary) => void;
}

function extractReferencedTables(sqlText: string): {
  aliases: Map<string, string>;
  tableNames: Set<string>;
} {
  const aliases = new Map<string, string>();
  const tableNames = new Set<string>();

  const cleaned = sqlText
    .replace(/--.*$/gm, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");

  const regex =
    /\b(?:FROM|JOIN|UPDATE|INTO)\s+([`"\[\]\w.$]+)(?:\s+(?:AS\s+)?([A-Za-z_][\w$]*))?/gi;
  const reservedAfterTable = new Set([
    "WHERE",
    "SET",
    "ON",
    "INNER",
    "LEFT",
    "RIGHT",
    "FULL",
    "CROSS",
    "JOIN",
    "ORDER",
    "GROUP",
    "HAVING",
    "LIMIT",
    "OFFSET",
    "ROWS",
    "FETCH",
    "UNION",
    "VALUES",
    "RETURNING",
  ]);

  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const rawTable = match[1].replace(/[`"\[\]]/g, "");
    const shortTable = rawTable.includes(".") ? rawTable.split(".").pop()! : rawTable;
    const upperTable = shortTable.toUpperCase();
    tableNames.add(upperTable);

    if (match[2]) {
      const candidateAlias = match[2].toUpperCase();
      if (!reservedAfterTable.has(candidateAlias)) {
        aliases.set(candidateAlias, upperTable);
      }
    }
  }

  return { aliases, tableNames };
}

export function createSqlCompletionSource(getCatalog: () => SqlCompletionCatalog) {
  return (context: CompletionContext): CompletionResult | null => {
    const catalog = getCatalog();
    const docText = context.state.doc.toString();

    const dotMatch = context.matchBefore(/[A-Za-z_][\w$]*\.[A-Za-z0-9_$]*/);
    if (dotMatch) {
      const dotPos = dotMatch.text.indexOf(".");
      const prefixIdent = dotMatch.text.slice(0, dotPos).toUpperCase();
      const colPrefix = dotMatch.text.slice(dotPos + 1).toLowerCase();
      const { aliases } = extractReferencedTables(docText);

      const resolvedTableName = aliases.get(prefixIdent) ?? prefixIdent;
      const matchedTable = catalog.tables.find(
        (t) => t.name.toUpperCase() === resolvedTableName,
      );

      if (matchedTable) {
        const key = matchedTable.name.toUpperCase();
        const cachedCols = catalog.columnsByTable.get(key);
        if (!cachedCols) {
          catalog.requestColumnsForTable(matchedTable);
        } else {
          const options: Completion[] = cachedCols
            .filter((c) => !colPrefix || c.name.toLowerCase().includes(colPrefix))
            .map((c) => ({
              label: c.name,
              type: "property",
              detail: `${c.data_type}${c.is_primary_key ? " PK" : ""}`,
              boost: c.is_primary_key ? 95 : 85,
            }));

          return {
            from: dotMatch.from + dotPos + 1,
            options,
            validFor: /^[A-Za-z0-9_$]*$/,
          };
        }
      }
    }

    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_$]*/);
    if (!word && !context.explicit) return null;

    const from = word ? word.from : context.pos;
    const typed = word ? word.text.toLowerCase() : "";

    const { tableNames } = extractReferencedTables(docText);
    for (const tblUpper of tableNames) {
      if (!catalog.columnsByTable.has(tblUpper)) {
        const found = catalog.tables.find((t) => t.name.toUpperCase() === tblUpper);
        if (found) catalog.requestColumnsForTable(found);
      }
    }

    const options: Completion[] = [];
    const seen = new Set<string>();

    for (const tblUpper of tableNames) {
      const cols = catalog.columnsByTable.get(tblUpper);
      if (!cols) continue;
      for (const c of cols) {
        const dedup = `col:${c.name.toUpperCase()}`;
        if (seen.has(dedup)) continue;
        if (typed && !c.name.toLowerCase().includes(typed)) continue;
        seen.add(dedup);
        options.push({
          label: c.name,
          type: "property",
          detail: `${tblUpper} • ${c.data_type}${c.is_primary_key ? " PK" : ""}`,
          boost: c.name.toLowerCase().startsWith(typed) ? 92 : 70,
        });
      }
    }

    for (const t of catalog.tables) {
      const full = t.schema ? `${t.schema}.${t.name}` : t.name;
      const dedup = `tbl:${full.toUpperCase()}`;
      if (seen.has(dedup)) continue;
      if (typed && !t.name.toLowerCase().includes(typed) && !full.toLowerCase().includes(typed)) {
        continue;
      }
      seen.add(dedup);
      options.push({
        label: full,
        type: "class",
        detail: t.table_type,
        boost: t.name.toLowerCase().startsWith(typed) ? 85 : 60,
      });
    }

    for (const p of catalog.procedures) {
      const full = p.schema ? `${p.schema}.${p.name}` : p.name;
      const dedup = `proc:${full.toUpperCase()}`;
      if (seen.has(dedup)) continue;
      if (typed && !p.name.toLowerCase().includes(typed)) continue;
      seen.add(dedup);
      options.push({
        label: full,
        type: "function",
        detail: p.routine_type,
        boost: 55,
      });
    }

    const allKeywords = [...ENGINE_KEYWORDS[catalog.engine], ...COMMON_KEYWORDS];
    for (const kw of allKeywords) {
      const dedup = `kw:${kw.toUpperCase()}`;
      if (seen.has(dedup)) continue;
      if (typed && !kw.toLowerCase().includes(typed)) continue;
      seen.add(dedup);
      options.push({
        label: kw,
        type: "keyword",
        detail: "SQL",
        boost: kw.toLowerCase().startsWith(typed) ? 80 : 40,
      });
    }

    if (options.length === 0) return null;

    return {
      from,
      options,
      validFor: /^[A-Za-z0-9_$]*$/,
    };
  };
}
