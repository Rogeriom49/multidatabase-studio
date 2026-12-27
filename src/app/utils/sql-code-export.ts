export type CopyLanguageId =
  | "delphi_text"
  | "delphi_str"
  | "csharp_verbatim"
  | "csharp_sb"
  | "java_textblock"
  | "java_sb"
  | "js_ts"
  | "python"
  | "php_nowdoc"
  | "go_raw"
  | "rust_raw"
  | "sql_minified";

export interface CopyLanguageOption {
  id: CopyLanguageId;
  label: string;
}

export const COPY_LANGUAGES: CopyLanguageOption[] = [
  { id: "delphi_text", label: "Delphi (SQL.Text)" },
  { id: "delphi_str", label: "Delphi (String)" },
  { id: "csharp_verbatim", label: "C# (@\"...\")" },
  { id: "csharp_sb", label: "C# (StringBuilder)" },
  { id: "java_textblock", label: "Java (Text Block)" },
  { id: "java_sb", label: "Java (StringBuilder)" },
  { id: "js_ts", label: "JavaScript / TypeScript" },
  { id: "python", label: "Python" },
  { id: "php_nowdoc", label: "PHP (Nowdoc)" },
  { id: "go_raw", label: "Go" },
  { id: "rust_raw", label: "Rust" },
  { id: "sql_minified", label: "SQL (1 linha)" },
];

const STORAGE_KEY = "multidatabase_studio_copy_lang_v1";

export function loadSavedCopyLanguage(): CopyLanguageId {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as string | null;
    if (saved === "delphi_add") return "delphi_text";
    if (saved && COPY_LANGUAGES.some((l) => l.id === saved)) {
      return saved as CopyLanguageId;
    }
  } catch {
    // Ignora caso localStorage esteja indisponível
  }
  return "delphi_text";
}

export function saveCopyLanguage(id: CopyLanguageId): void {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Ignora
  }
}

function escapeDoubleQuotes(line: string): string {
  return line.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeSingleQuotesPascal(line: string): string {
  return line.replace(/'/g, "''");
}

function hasSqlLineComment(line: string): boolean {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1] ?? "";
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === "-" && next === "-") {
      return true;
    }
  }
  return false;
}

function minifySql(raw: string): string {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  let lastWasSpace = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1] ?? "";

    // Comentário de linha --
    if (!inSingle && !inDouble && ch === "-" && next === "-") {
      while (i < raw.length && raw[i] !== "\n") i++;
      if (!lastWasSpace && out.length > 0) {
        out += " ";
        lastWasSpace = true;
      }
      continue;
    }

    // Comentário de bloco /* ... */
    if (!inSingle && !inDouble && ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
      if (!lastWasSpace && out.length > 0) {
        out += " ";
        lastWasSpace = true;
      }
      continue;
    }

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      out += ch;
      lastWasSpace = false;
      continue;
    }

    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ch;
      lastWasSpace = false;
      continue;
    }

    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (!lastWasSpace && out.length > 0) {
        out += " ";
        lastWasSpace = true;
      }
      continue;
    }

    out += ch;
    lastWasSpace = false;
  }

  return out.trim();
}

/**
 * Converte uma consulta SQL para um literal/trecho de código idiomático
 * na linguagem de programação escolhida.
 */
export function formatSqlForLanguage(rawSql: string, lang: CopyLanguageId): string {
  const normalized = rawSql.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return "";
  const lines = normalized.split("\n").map((l) => l.trimEnd());

  switch (lang) {
    case "delphi_text": {
      if (lines.length === 1) {
        return `SQL.Text := ' ${escapeSingleQuotesPascal(lines[0])} ' ;`;
      }
      const needsLineBreak = lines.slice(0, -1).some(hasSqlLineComment);
      const joiner = needsLineBreak ? " + sLineBreak +" : " +";
      const escapedLines = lines.map(escapeSingleQuotesPascal);
      const maxLen = Math.max(...escapedLines.map((l) => l.length));
      const body = escapedLines
        .map((line, idx) => {
          const quoted = `  ' ${line.padEnd(maxLen, " ")} '`;
          return idx < escapedLines.length - 1 ? `${quoted}${joiner}` : `${quoted} ;`;
        })
        .join("\n");
      return `SQL.Text :=\n${body}`;
    }

    case "delphi_str": {
      if (lines.length === 1) {
        return `' ${escapeSingleQuotesPascal(lines[0])} ' ;`;
      }
      const needsLineBreak = lines.slice(0, -1).some(hasSqlLineComment);
      const joiner = needsLineBreak ? " + sLineBreak +" : " +";
      const escapedLines = lines.map(escapeSingleQuotesPascal);
      const maxLen = Math.max(...escapedLines.map((l) => l.length));
      return escapedLines
        .map((line, idx) => {
          const quoted = `' ${line.padEnd(maxLen, " ")} '`;
          return idx < escapedLines.length - 1 ? `${quoted}${joiner}` : `${quoted} ;`;
        })
        .join("\n");
    }

    case "csharp_verbatim": {
      const escaped = normalized.replace(/"/g, '""');
      if (lines.length === 1) {
        return `const string sql = @" ${escaped} ";`;
      }
      return `const string sql = @"\n${escaped}";`;
    }

    case "csharp_sb": {
      const escapedLines = lines.map(escapeDoubleQuotes);
      const maxLen = Math.max(...escapedLines.map((l) => l.length));
      const sbLines = escapedLines.map(
        (line) => `sql.AppendLine(" ${line.padEnd(maxLen, " ")} ");`,
      );
      return ["var sql = new StringBuilder();", ...sbLines].join("\n");
    }

    case "java_textblock": {
      const escaped = normalized.replace(/"""/g, '\\"\\"\\"');
      const indented = escaped
        .split("\n")
        .map((l) => (l.length > 0 ? `    ${l}` : ""))
        .join("\n");
      return `String sql = """\n${indented}\n    """;`;
    }

    case "java_sb": {
      const escapedLines = lines.map(escapeDoubleQuotes);
      const maxLen = Math.max(...escapedLines.map((l) => l.length));
      const sbLines = escapedLines.map((line, idx) => {
        const padded = line.padEnd(maxLen, " ");
        const suffix = idx < escapedLines.length - 1 ? "\\n" : "  ";
        return `sql.append(" ${padded} ${suffix}");`;
      });
      return ["StringBuilder sql = new StringBuilder();", ...sbLines].join("\n");
    }

    case "js_ts": {
      const escaped = normalized
        .replace(/\\/g, "\\\\")
        .replace(/`/g, "\\`")
        .replace(/\$\{/g, "\\${");
      if (lines.length === 1) {
        return `const sql = \`${escaped}\`;`;
      }
      const indented = escaped
        .split("\n")
        .map((l) => (l.length > 0 ? `  ${l}` : ""))
        .join("\n");
      return `const sql = \`\n${indented}\n\`;`;
    }

    case "python": {
      const escaped = normalized.replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"');
      if (lines.length === 1) {
        return `sql = """${escaped}"""`;
      }
      return `sql = """\n${escaped}\n"""`;
    }

    case "php_nowdoc": {
      return `$sql = <<<'SQL'\n${normalized}\nSQL;`;
    }

    case "go_raw": {
      const escaped = normalized.replace(/`/g, '` + "`" + `');
      if (lines.length === 1) {
        return `const sql = \`${escaped}\``;
      }
      return `const sql = \`\n${escaped}\n\``;
    }

    case "rust_raw": {
      let hashes = "#";
      while (normalized.includes(`"${hashes}`)) {
        hashes += "#";
      }
      if (lines.length === 1) {
        return `const SQL: &str = r${hashes}"${normalized}"${hashes};`;
      }
      return `const SQL: &str = r${hashes}"\n${normalized}\n"${hashes};`;
    }

    case "sql_minified":
      return minifySql(normalized);
  }
}
