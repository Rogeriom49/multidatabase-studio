export type SqlParamValueType = "auto" | "text" | "number" | "null" | "raw";

export interface SqlParamEntry {
  name: string;
  value: string;
  type: SqlParamValueType;
  occurrences: number;
}

interface ParamSpan {
  name: string;
  start: number;
  end: number;
}

function extractDeclaredPsqlVariables(sql: string): Set<string> {
  const declared = new Set<string>();
  const regex = /\bDECLARE\s+(?:VARIABLE\s+)?([A-Za-z_][A-Za-z0-9_$]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(sql)) !== null) {
    declared.add(match[1].toUpperCase());
  }
  return declared;
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Percorre o SQL com análise léxica real para localizar parâmetros nomeados `:nome`,
 * ignorando strings ('...'), identificadores ("..."), comentários (-- e /* *\/),
 * casts do PostgreSQL (::tipo), atribuições (:=) e variáveis declaradas em PSQL.
 */
export function findSqlParamSpans(sql: string): ParamSpan[] {
  const spans: ParamSpan[] = [];
  const declaredVars = extractDeclaredPsqlVariables(sql);

  let i = 0;
  const len = sql.length;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : "";

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      i++;
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    if (inSingleQuote) {
      if (ch === "'") {
        if (next === "'") {
          i += 2;
          continue;
        }
        inSingleQuote = false;
      }
      i++;
      continue;
    }

    if (inDoubleQuote) {
      if (ch === '"') {
        if (next === '"') {
          i += 2;
          continue;
        }
        inDoubleQuote = false;
      }
      i++;
      continue;
    }

    // Início de comentários ou literais
    if (ch === "-" && next === "-") {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      i++;
      continue;
    }

    // Ignora cast PostgreSQL `::`
    if (ch === ":" && next === ":") {
      i += 2;
      continue;
    }

    // Detecta `:parametro` (não precedido por letra/dígito/`_`/`:` e seguido por início de identificador)
    if (ch === ":" && isIdentStart(next)) {
      const prev = i > 0 ? sql[i - 1] : "";
      if (prev !== ":" && !isIdentPart(prev)) {
        let end = i + 2;
        while (end < len && isIdentPart(sql[end])) {
          end++;
        }
        const name = sql.slice(i + 1, end);
        if (!declaredVars.has(name.toUpperCase())) {
          spans.push({ name, start: i, end });
        }
        i = end;
        continue;
      }
    }

    i++;
  }

  return spans;
}

/**
 * Extrai a lista deduplicada de parâmetros na ordem de aparição no SQL.
 */
export function extractSqlParams(
  sql: string,
  previousValues?: Map<string, { value: string; type: SqlParamValueType }>,
): SqlParamEntry[] {
  const spans = findSqlParamSpans(sql);
  const byLower = new Map<string, SqlParamEntry>();
  const ordered: SqlParamEntry[] = [];

  for (const span of spans) {
    const key = span.name.toLowerCase();
    const existing = byLower.get(key);
    if (existing) {
      existing.occurrences += 1;
    } else {
      const saved = previousValues?.get(key);
      const entry: SqlParamEntry = {
        name: span.name,
        value: saved?.value ?? "",
        type: saved?.type ?? "auto",
        occurrences: 1,
      };
      byLower.set(key, entry);
      ordered.push(entry);
    }
  }

  return ordered;
}

export function formatParamValueAsSql(value: string, type: SqlParamValueType): string {
  if (type === "null") return "NULL";
  if (type === "raw") return value.trim() || "NULL";

  if (type === "number") {
    const trimmed = value.trim();
    return trimmed === "" ? "NULL" : trimmed;
  }

  if (type === "text") {
    return `'${value.replace(/'/g, "''")}'`;
  }

  // Modo "auto": infere NULL, número, booleano ou string escapada
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.toUpperCase() === "NULL") {
    return "NULL";
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.toUpperCase() === "TRUE" || trimmed.toUpperCase() === "FALSE") {
    return trimmed.toUpperCase();
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Substitui todas as ocorrências léxicas de `:nome` pelos valores formatados,
 * sem tocar em strings, comentários ou `::casts`.
 */
export function applySqlParams(sql: string, entries: SqlParamEntry[]): string {
  const spans = findSqlParamSpans(sql);
  if (spans.length === 0) return sql;

  const lookup = new Map<string, SqlParamEntry>();
  for (const entry of entries) {
    lookup.set(entry.name.toLowerCase(), entry);
  }

  let out = "";
  let cursor = 0;
  for (const span of spans) {
    out += sql.slice(cursor, span.start);
    const entry = lookup.get(span.name.toLowerCase());
    if (entry) {
      out += formatParamValueAsSql(entry.value, entry.type);
    } else {
      out += sql.slice(span.start, span.end);
    }
    cursor = span.end;
  }
  out += sql.slice(cursor);
  return out;
}
