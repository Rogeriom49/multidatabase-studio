import { Injectable, effect, inject, signal } from "@angular/core";
import { TauriApiService } from "./tauri-api.service";

export type ShortcutActionId =
  | "execute_sql"
  | "format_sql"
  | "validate_sql"
  | "trigger_autocomplete"
  | "new_sql_tab";

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  description: string;
  defaultKey: string;
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  {
    id: "execute_sql",
    label: "Executar consulta SQL",
    description: "Executa o SQL da aba ativa (abre parâmetros se houver :nome)",
    defaultKey: "Ctrl+Enter",
  },
  {
    id: "format_sql",
    label: "Formatar SQL",
    description: "Indenta e padroniza cláusulas e palavras-chave SQL",
    defaultKey: "Shift+Alt+F",
  },
  {
    id: "validate_sql",
    label: "Validar no Banco (PREPARE)",
    description: "Valida sintaxe, objetos, tipos e plano de execução sem executar",
    defaultKey: "Ctrl+Shift+V",
  },
  {
    id: "trigger_autocomplete",
    label: "Abrir Autocomplete",
    description: "Exibe sugestões de tabelas, colunas e comandos SQL",
    defaultKey: "Ctrl+Space",
  },
  {
    id: "new_sql_tab",
    label: "Nova aba SQL",
    description: "Abre uma nova aba na conexão atualmente ativa",
    defaultKey: "Ctrl+T",
  },
];

const STORAGE_KEY = "multidatabase_studio_shortcuts_v1";
const UI_FONT_STORAGE_KEY = "multidatabase_studio_ui_font_pct_v1";
const EDITOR_FONT_STORAGE_KEY = "multidatabase_studio_editor_font_px_v1";

export const UI_FONT_MIN = 85;
export const UI_FONT_MAX = 135;
export const UI_FONT_STEP = 5;
export const UI_FONT_DEFAULT = 100;

export const EDITOR_FONT_MIN = 10;
export const EDITOR_FONT_MAX = 24;
export const EDITOR_FONT_STEP = 1;
export const EDITOR_FONT_DEFAULT = 13;

export type ShortcutMap = Record<ShortcutActionId, string>;

function buildDefaultMap(): ShortcutMap {
  return {
    execute_sql: "Ctrl+Enter",
    format_sql: "Shift+Alt+F",
    validate_sql: "Ctrl+Shift+V",
    trigger_autocomplete: "Ctrl+Space",
    new_sql_tab: "Ctrl+T",
  };
}

/**
 * Normaliza um KeyboardEvent para string legível padronizada (ex.: "Ctrl+Shift+F", "Shift+Alt+F").
 */
export function keyboardEventToCombo(event: KeyboardEvent): string | null {
  const key = event.key;
  if (["Control", "Shift", "Alt", "Meta"].includes(key)) {
    return null;
  }

  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("Ctrl");
  if (event.shiftKey) parts.push("Shift");
  if (event.altKey) parts.push("Alt");

  let normalizedKey = key;
  if (key === " ") normalizedKey = "Space";
  else if (key.length === 1) normalizedKey = key.toUpperCase();

  // Evita teclas simples de digitação sem modificador (exceto F1..F12)
  const isFunctionKey = /^F([1-9]|1[0-2])$/i.test(normalizedKey);
  if (parts.length === 0 && !isFunctionKey) {
    return null;
  }

  parts.push(normalizedKey);
  return parts.join("+");
}

/**
 * Converte nossa string legível (ex.: "Ctrl+Shift+V" ou "Shift+Alt+F")
 * para a notação de keymap do CodeMirror 6 (ex.: "Mod-Shift-v", "Shift-Alt-f", "Mod-Enter").
 */
export function comboToCodeMirrorKey(combo: string): string {
  const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return "";

  const mods: string[] = [];
  let mainKey = parts[parts.length - 1];

  for (let i = 0; i < parts.length - 1; i++) {
    const m = parts[i].toLowerCase();
    if (m === "ctrl" || m === "mod" || m === "cmd") mods.push("Mod");
    else if (m === "shift") mods.push("Shift");
    else if (m === "alt") mods.push("Alt");
  }

  if (mainKey.length === 1) {
    mainKey = mainKey.toLowerCase();
  }

  return [...mods, mainKey].join("-");
}

export function matchesCombo(event: KeyboardEvent, combo: string): boolean {
  const captured = keyboardEventToCombo(event);
  if (!captured) return false;
  return captured.toLowerCase() === combo.toLowerCase();
}

@Injectable({ providedIn: "root" })
export class SettingsService {
  private readonly api = inject(TauriApiService);

  readonly definitions = SHORTCUT_DEFINITIONS;
  private readonly shortcutsSignal = signal<ShortcutMap>(this.loadInitial());
  private readonly uiFontPercentSignal = signal<number>(this.loadInitialUiFont());
  private readonly editorFontSizeSignal = signal<number>(this.loadInitialEditorFont());

  readonly shortcuts = this.shortcutsSignal.asReadonly();
  readonly uiFontPercent = this.uiFontPercentSignal.asReadonly();
  readonly editorFontSize = this.editorFontSizeSignal.asReadonly();

  constructor() {
    effect(() => {
      const current = this.shortcutsSignal();
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
      } catch {
        // Ignora caso localStorage esteja indisponível
      }
    });

    effect(() => {
      const pct = this.uiFontPercentSignal();
      try {
        localStorage.setItem(UI_FONT_STORAGE_KEY, String(pct));
      } catch {
        // Ignora
      }
      void this.api.setAppZoom(pct / 100).catch(() => {});
    });

    effect(() => {
      const px = this.editorFontSizeSignal();
      try {
        localStorage.setItem(EDITOR_FONT_STORAGE_KEY, String(px));
      } catch {
        // Ignora
      }
      document.documentElement.style.setProperty("--app-editor-font-size", `${px}px`);
    });
  }

  getShortcut(id: ShortcutActionId): string {
    return this.shortcutsSignal()[id];
  }

  setShortcut(id: ShortcutActionId, combo: string): void {
    this.shortcutsSignal.update((curr) => ({ ...curr, [id]: combo }));
  }

  resetDefaults(): void {
    this.shortcutsSignal.set(buildDefaultMap());
  }

  setUiFontPercent(pct: number): void {
    const clamped = Math.min(Math.max(Math.round(pct), UI_FONT_MIN), UI_FONT_MAX);
    this.uiFontPercentSignal.set(clamped);
  }

  increaseUiFont(): void {
    this.setUiFontPercent(this.uiFontPercentSignal() + UI_FONT_STEP);
  }

  decreaseUiFont(): void {
    this.setUiFontPercent(this.uiFontPercentSignal() - UI_FONT_STEP);
  }

  setEditorFontSize(px: number): void {
    const clamped = Math.min(Math.max(Math.round(px), EDITOR_FONT_MIN), EDITOR_FONT_MAX);
    this.editorFontSizeSignal.set(clamped);
  }

  increaseEditorFont(): void {
    this.setEditorFontSize(this.editorFontSizeSignal() + EDITOR_FONT_STEP);
  }

  decreaseEditorFont(): void {
    this.setEditorFontSize(this.editorFontSizeSignal() - EDITOR_FONT_STEP);
  }

  resetTypography(): void {
    this.uiFontPercentSignal.set(UI_FONT_DEFAULT);
    this.editorFontSizeSignal.set(EDITOR_FONT_DEFAULT);
  }

  private loadInitial(): ShortcutMap {
    const defaults = buildDefaultMap();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw) as Partial<ShortcutMap>;
      return { ...defaults, ...parsed };
    } catch {
      return defaults;
    }
  }

  private loadInitialUiFont(): number {
    try {
      const raw = Number(localStorage.getItem(UI_FONT_STORAGE_KEY));
      if (Number.isFinite(raw) && raw >= UI_FONT_MIN && raw <= UI_FONT_MAX) {
        return Math.round(raw);
      }
    } catch {
      // Ignora
    }
    return UI_FONT_DEFAULT;
  }

  private loadInitialEditorFont(): number {
    try {
      const raw = Number(localStorage.getItem(EDITOR_FONT_STORAGE_KEY));
      if (Number.isFinite(raw) && raw >= EDITOR_FONT_MIN && raw <= EDITOR_FONT_MAX) {
        return Math.round(raw);
      }
    } catch {
      // Ignora
    }
    return EDITOR_FONT_DEFAULT;
  }
}
