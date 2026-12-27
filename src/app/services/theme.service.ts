import { Injectable, computed, effect, signal } from "@angular/core";
import { APP_THEMES, type AppThemeId, type AppThemeOption } from "../models/db.models";

const STORAGE_KEY = "multidatabase_studio_theme";

@Injectable({ providedIn: "root" })
export class ThemeService {
  readonly themes = APP_THEMES;

  private readonly themeIdSignal = signal<AppThemeId>(this.loadInitialTheme());

  readonly currentThemeId = this.themeIdSignal.asReadonly();

  readonly currentTheme = computed<AppThemeOption>(
    () =>
      this.themes.find((t) => t.id === this.themeIdSignal()) ?? this.themes[0],
  );

  readonly isDark = computed<boolean>(() => this.currentTheme().isDark);

  constructor() {
    effect(() => {
      const id = this.themeIdSignal();
      document.documentElement.setAttribute("data-theme", id);
      try {
        localStorage.setItem(STORAGE_KEY, id);
      } catch {
        // Ignora caso localStorage esteja bloqueado
      }
    });
  }

  setTheme(id: AppThemeId): void {
    this.themeIdSignal.set(id);
  }

  private loadInitialTheme(): AppThemeId {
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as AppThemeId | null;
      if (saved && APP_THEMES.some((t) => t.id === saved)) {
        return saved;
      }
    } catch {
      // Fallback
    }
    return "graphite-studio";
  }
}
