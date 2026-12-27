interface Token {
  kind: "word" | "string" | "comment" | "symbol" | "param" | "whitespace";
  value: string;
}

const UPPERCASE_KEYWORDS = new Set([
  "SELECT",
  "DISTINCT",
  "FIRST",
  "SKIP",
  "TOP",
  "FROM",
  "WHERE",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "NULL",
  "TRUE",
  "FALSE",
  "LIKE",
  "ILIKE",
  "CONTAINING",
  "STARTING",
  "WITH",
  "BETWEEN",
  "EXISTS",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "OUTER",
  "CROSS",
  "JOIN",
  "ON",
  "AS",
  "GROUP",
  "BY",
  "HAVING",
  "ORDER",
  "ASC",
  "DESC",
  "LIMIT",
  "OFFSET",
  "ROWS",
  "TO",
  "FETCH",
  "NEXT",
  "ONLY",
  "UNION",
  "ALL",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "RETURNING",
  "MATCHING",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "CREATE",
  "ALTER",
  "DROP",
  "TABLE",
  "VIEW",
  "INDEX",
  "EXECUTE",
  "BLOCK",
  "PROCEDURE",
  "DECLARE",
  "VARIABLE",
  "BEGIN",
  "SUSPEND",
  "WHILE",
  "DO",
  "IF",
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
]);

function tokenizeSql(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : "";

    // Whitespace
    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < len && /\s/.test(sql[j])) j++;
      tokens.push({ kind: "whitespace", value: sql.slice(i, j) });
      i = j;
      continue;
    }

    // Comentário de linha --
    if (ch === "-" && next === "-") {
      let j = i + 2;
      while (j < len && sql[j] !== "\n") j++;
      tokens.push({ kind: "comment", value: sql.slice(i, j) });
      i = j;
      continue;
    }

    // Comentário de bloco /* ... */
    if (ch === "/" && next === "*") {
      let j = i + 2;
      while (j + 1 < len && !(sql[j] === "*" && sql[j + 1] === "/")) j++;
      j = Math.min(j + 2, len);
      tokens.push({ kind: "comment", value: sql.slice(i, j) });
      i = j;
      continue;
    }

    // String '...'
    if (ch === "'") {
      let j = i + 1;
      while (j < len) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      tokens.push({ kind: "string", value: sql.slice(i, j) });
      i = j;
      continue;
    }

    // Identificador com aspas duplas "..."
    if (ch === '"') {
      let j = i + 1;
      while (j < len) {
        if (sql[j] === '"') {
          j++;
          break;
        }
        j++;
      }
      tokens.push({ kind: "string", value: sql.slice(i, j) });
      i = j;
      continue;
    }

    // Cast :: ou atribuição :=
    if (ch === ":" && (next === ":" || next === "=")) {
      tokens.push({ kind: "symbol", value: ch + next });
      i += 2;
      continue;
    }

    // Parâmetro nomeado :param
    if (ch === ":" && /[A-Za-z_]/.test(next)) {
      let j = i + 2;
      while (j < len && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      tokens.push({ kind: "param", value: sql.slice(i, j) });
      i = j;
      continue;
    }

    // Operadores compostos <= >= <> != ||
    if (
      (ch === "<" && (next === "=" || next === ">")) ||
      (ch === ">" && next === "=") ||
      (ch === "!" && next === "=") ||
      (ch === "|" && next === "|")
    ) {
      tokens.push({ kind: "symbol", value: ch + next });
      i += 2;
      continue;
    }

    // Palavra / número
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      tokens.push({ kind: "word", value: sql.slice(i, j) });
      i = j;
      continue;
    }

    tokens.push({ kind: "symbol", value: ch });
    i++;
  }

  return tokens;
}

/**
 * Formatador SQL multi-dialeto (Firebird 3+, PostgreSQL, MySQL, SQL Server)
 * que preserva strings, comentários, casts `::` e parâmetros `:nome`.
 */
export function formatSql(rawSql: string): string {
  const trimmed = rawSql.trim();
  if (!trimmed) return rawSql;

  const tokens = tokenizeSql(trimmed).filter((t) => t.kind !== "whitespace");
  if (tokens.length === 0) return rawSql;

  // Se for bloco PSQL complexo (EXECUTE BLOCK / CREATE PROCEDURE), faz apenas padronização leve de keywords
  const upperWhole = trimmed.toUpperCase();
  if (upperWhole.includes("EXECUTE BLOCK") || /\bBEGIN\b/.test(upperWhole)) {
    return rawSql
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+$/, ""))
      .join("\n");
  }

  const lines: string[] = [];
  let current = "";
  let indentLevel = 0;
  let inSelectList = false;
  let inSetList = false;

  const indentStr = (extra = 0) => "  ".repeat(Math.max(0, indentLevel + extra));

  const pushLine = () => {
    const cleaned = current.replace(/\s+$/, "");
    if (cleaned.length > 0) lines.push(cleaned);
    current = "";
  };

  const appendToken = (text: string, noLeadingSpace = false) => {
    if (!current) {
      current = text;
    } else if (
      noLeadingSpace ||
      current.endsWith("(") ||
      current.endsWith(".") ||
      current.endsWith("::") ||
      text === "," ||
      text === ")" ||
      text === "." ||
      text === ";" ||
      text === "::"
    ) {
      current += text;
    } else {
      current += " " + text;
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const up = tok.kind === "word" ? tok.value.toUpperCase() : tok.value;
    const nextTok = tokens[i + 1];
    const nextUp = nextTok && nextTok.kind === "word" ? nextTok.value.toUpperCase() : "";

    if (tok.kind === "comment") {
      if (tok.value.startsWith("--")) {
        appendToken(tok.value);
        pushLine();
        current = indentStr();
      } else {
        appendToken(tok.value);
      }
      continue;
    }

    if (tok.kind === "symbol" && tok.value === ";") {
      appendToken(";", true);
      pushLine();
      if (i + 1 < tokens.length) lines.push("");
      indentLevel = 0;
      inSelectList = false;
      inSetList = false;
      continue;
    }

    if (tok.kind === "symbol" && tok.value === "(") {
      appendToken("(");
      indentLevel++;
      continue;
    }

    if (tok.kind === "symbol" && tok.value === ")") {
      indentLevel = Math.max(0, indentLevel - 1);
      appendToken(")", true);
      continue;
    }

    // Quebra de cláusulas principais no nível atual
    if (tok.kind === "word") {
      const text = UPPERCASE_KEYWORDS.has(up) ? up : tok.value;

      // Cláusulas compostas: ORDER BY, GROUP BY, INNER/LEFT/RIGHT/FULL/CROSS JOIN, UNION ALL
      if (
        (up === "ORDER" || up === "GROUP") &&
        nextUp === "BY"
      ) {
        inSelectList = false;
        inSetList = false;
        pushLine();
        current = `${indentStr()}${up} BY`;
        i++;
        continue;
      }

      if (
        (up === "INNER" || up === "LEFT" || up === "RIGHT" || up === "FULL" || up === "CROSS") &&
        (nextUp === "JOIN" || nextUp === "OUTER")
      ) {
        inSelectList = false;
        inSetList = false;
        pushLine();
        if (nextUp === "OUTER" && tokens[i + 2]?.value.toUpperCase() === "JOIN") {
          current = `${indentStr()}${up} OUTER JOIN`;
          i += 2;
        } else {
          current = `${indentStr()}${up} JOIN`;
          i++;
        }
        continue;
      }

      if (up === "UNION") {
        inSelectList = false;
        inSetList = false;
        pushLine();
        if (nextUp === "ALL") {
          current = `${indentStr()}UNION ALL`;
          i++;
        } else {
          current = `${indentStr()}UNION`;
        }
        pushLine();
        continue;
      }

      if (up === "SELECT") {
        if (current.trim().length > 0 && !current.trim().endsWith("(")) {
          pushLine();
        }
        if (current.trim().endsWith("(")) {
          pushLine();
        }
        current = `${indentStr()}SELECT`;
        inSelectList = true;
        inSetList = false;
        // Se não for SELECT FIRST/TOP/DISTINCT, quebra linha para listar campos indentados
        if (!["FIRST", "SKIP", "TOP", "DISTINCT"].includes(nextUp)) {
          pushLine();
          current = indentStr(1);
        }
        continue;
      }

      if (
        up === "FROM" ||
        up === "WHERE" ||
        up === "HAVING" ||
        up === "JOIN" ||
        up === "LIMIT" ||
        up === "OFFSET" ||
        up === "ROWS" ||
        up === "FETCH" ||
        up === "VALUES" ||
        up === "RETURNING"
      ) {
        inSelectList = false;
        inSetList = false;
        pushLine();
        current = `${indentStr()}${text}`;
        continue;
      }

      if (up === "SET") {
        inSelectList = false;
        inSetList = true;
        pushLine();
        current = `${indentStr()}SET`;
        pushLine();
        current = indentStr(1);
        continue;
      }

      if (up === "ON" && !inSelectList) {
        pushLine();
        current = `${indentStr(1)}ON`;
        continue;
      }

      if ((up === "AND" || up === "OR") && !inSelectList && !inSetList) {
        pushLine();
        current = `${indentStr(1)}${text}`;
        continue;
      }

      appendToken(text);
      continue;
    }

    if (tok.kind === "symbol" && tok.value === ",") {
      appendToken(",", true);
      if ((inSelectList || inSetList) && indentLevel === 0) {
        pushLine();
        current = indentStr(1);
      }
      continue;
    }

    appendToken(tok.value);
  }

  pushLine();
  return lines.join("\n");
}
