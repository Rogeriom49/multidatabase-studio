export interface SqlStatementSlice {
  text: string;
  from: number;
  to: number;
}

/**
 * Divide um script SQL em instruções de nível superior separadas por `;`,
 * respeitando strings ('...', "..."), comentários (-- e /* ... *\/) e blocos BEGIN...END.
 */
export function splitSqlStatements(doc: string): SqlStatementSlice[] {
  const upper = doc.toUpperCase();
  // Evita quebrar blocos procedurais (Firebird EXECUTE BLOCK / CREATE PROCEDURE / TRIGGER)
  if (/\b(EXECUTE\s+BLOCK|CREATE\s+(OR\s+ALTER\s+)?(PROCEDURE|TRIGGER|FUNCTION)|DO\s+\$\$)/i.test(upper)) {
    const trimmed = doc.trim();
    if (!trimmed) return [];
    const start = doc.indexOf(trimmed);
    return [{ text: trimmed, from: start, to: start + trimmed.length }];
  }

  const slices: SqlStatementSlice[] = [];
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let stmtStart = 0;

  const pushSlice = (rawStart: number, rawEnd: number) => {
    const raw = doc.slice(rawStart, rawEnd);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const leading = raw.indexOf(trimmed);
    slices.push({
      text: trimmed,
      from: rawStart + leading,
      to: rawStart + leading + trimmed.length,
    });
  };

  for (let i = 0; i < doc.length; i++) {
    const ch = doc[i];
    const next = doc[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (inSingle) {
      if (ch === "'" && next === "'") {
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '"' && next === '"') {
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      continue;
    }

    if (ch === ";") {
      pushSlice(stmtStart, i);
      stmtStart = i + 1;
    }
  }

  pushSlice(stmtStart, doc.length);
  return slices;
}

/**
 * Retorna a instrução SQL sob o cursor quando há múltiplas queries no editor
 * e nenhum texto está explicitamente selecionado.
 */
export function getStatementAtCursor(doc: string, cursorOffset: number): SqlStatementSlice | null {
  const statements = splitSqlStatements(doc);
  if (statements.length === 0) return null;
  if (statements.length === 1) return statements[0];

  // 1. Cursor exatamente dentro (ou imediatamente após) uma instrução
  for (const s of statements) {
    if (cursorOffset >= s.from && cursorOffset <= s.to + 1) {
      return s;
    }
  }

  // 2. Cursor em espaço em branco entre instruções: escolhe a instrução mais próxima anterior
  let preceding: SqlStatementSlice | null = null;
  for (const s of statements) {
    if (s.to <= cursorOffset) {
      preceding = s;
    } else {
      break;
    }
  }

  return preceding ?? statements[0];
}
