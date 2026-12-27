import { Component, HostListener, inject, signal } from "@angular/core";
import { MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatTabsModule } from "@angular/material/tabs";
import { MatButtonModule } from "@angular/material/button";
import { MatSnackBar, MatSnackBarModule } from "@angular/material/snack-bar";
import { ThemeService } from "../../services/theme.service";
import {
  SettingsService,
  keyboardEventToCombo,
  type ShortcutActionId,
} from "../../services/settings.service";

@Component({
  selector: "app-settings-dialog",
  standalone: true,
  imports: [
    MatDialogModule,
    MatTabsModule,
    MatButtonModule,
    MatSnackBarModule,
  ],
  template: `
    <div class="dialog-header">
      <div class="header-title">
        <i class="fa-solid fa-sliders header-ic" aria-hidden="true"></i>
        <div>
          <h2 mat-dialog-title>Configurações</h2>
          <p class="subtitle">Personalize a aparência e os atalhos de teclado da aplicação.</p>
        </div>
      </div>
      <button mat-icon-button mat-dialog-close aria-label="Fechar">
        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
      </button>
    </div>

    <mat-dialog-content class="dialog-body">
      <mat-tab-group animationDuration="120ms">
        <!-- ABA 1: TEMAS -->
        <mat-tab label="Temas">
          <div class="tab-inner">
            <div class="group-label">Temas Escuros</div>
            <div class="theme-grid">
              @for (t of darkThemes; track t.id) {
                <button
                  type="button"
                  class="theme-card"
                  [class.selected]="themeService.currentThemeId() === t.id"
                  (click)="themeService.setTheme(t.id)"
                >
                  <div class="mini-window" [style.background]="t.previewBg">
                    <div class="mini-side" [style.background]="t.previewSurface">
                      <span class="mini-bar"></span>
                      <span class="mini-bar short"></span>
                      <span class="mini-bar accent" [style.background]="t.previewAccent"></span>
                    </div>
                    <div class="mini-main">
                      <div class="mini-top" [style.background]="t.previewSurface"></div>
                      <div class="mini-lines">
                        <span class="mini-line" [style.background]="t.previewAccent"></span>
                        <span class="mini-line muted"></span>
                      </div>
                    </div>
                  </div>
                  <div class="card-footer">
                    <div>
                      <div class="card-name">{{ t.name }}</div>
                      <div class="card-desc">{{ t.description }}</div>
                    </div>
                    @if (themeService.currentThemeId() === t.id) {
                      <i class="fa-solid fa-circle-check check-icon" aria-hidden="true"></i>
                    }
                  </div>
                </button>
              }
            </div>

            <div class="group-label mt">Temas Claros</div>
            <div class="theme-grid">
              @for (t of lightThemes; track t.id) {
                <button
                  type="button"
                  class="theme-card"
                  [class.selected]="themeService.currentThemeId() === t.id"
                  (click)="themeService.setTheme(t.id)"
                >
                  <div class="mini-window light" [style.background]="t.previewBg">
                    <div class="mini-side" [style.background]="t.previewSurface">
                      <span class="mini-bar"></span>
                      <span class="mini-bar short"></span>
                      <span class="mini-bar accent" [style.background]="t.previewAccent"></span>
                    </div>
                    <div class="mini-main">
                      <div class="mini-top" [style.background]="t.previewSurface"></div>
                      <div class="mini-lines">
                        <span class="mini-line" [style.background]="t.previewAccent"></span>
                        <span class="mini-line muted"></span>
                      </div>
                    </div>
                  </div>
                  <div class="card-footer">
                    <div>
                      <div class="card-name">{{ t.name }}</div>
                      <div class="card-desc">{{ t.description }}</div>
                    </div>
                    @if (themeService.currentThemeId() === t.id) {
                      <i class="fa-solid fa-circle-check check-icon" aria-hidden="true"></i>
                    }
                  </div>
                </button>
              }
            </div>
          </div>
        </mat-tab>

        <!-- ABA 2: ATALHOS DE TECLADO -->
        <mat-tab label="Atalhos">
          <div class="tab-inner">
            <div class="shortcuts-intro">
              <span>
                Clique em um atalho e pressione a nova combinação de teclas desejada (pressione
                <kbd>Esc</kbd> para cancelar a captura).
              </span>
              <button mat-stroked-button type="button" (click)="restoreDefaults()">
                <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                Restaurar Padrões
              </button>
            </div>

            <div class="shortcuts-list">
              @for (def of settings.definitions; track def.id) {
                @let isRecording = recordingId() === def.id;
                <div class="shortcut-row" [class.recording]="isRecording">
                  <div class="shortcut-meta">
                    <div class="s-label">{{ def.label }}</div>
                    <div class="s-desc">{{ def.description }}</div>
                  </div>

                  <div class="shortcut-control">
                    <button
                      type="button"
                      class="key-recorder"
                      [class.active]="isRecording"
                      (click)="toggleRecording(def.id)"
                    >
                      @if (isRecording) {
                        <span class="rec-pulse">Pressione o atalho...</span>
                      } @else {
                        <span class="key-combo">{{ settings.shortcuts()[def.id] }}</span>
                      }
                    </button>
                  </div>
                </div>
              }
            </div>
          </div>
        </mat-tab>
      </mat-tab-group>
    </mat-dialog-content>

    <mat-dialog-actions align="end" class="dialog-footer">
      <button mat-flat-button color="primary" mat-dialog-close>Concluir</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .dialog-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      padding: 14px 16px 10px 22px;
      border-bottom: 1px solid var(--app-border);

      .header-title {
        display: flex;
        align-items: center;
        gap: 10px;

        .header-ic {
          font-size: 16px;
          color: var(--app-accent);
        }
      }

      h2 {
        margin: 0;
        padding: 0;
        font-size: 15.5px;
        font-weight: 600;
      }

      .subtitle {
        margin: 2px 0 0;
        font-size: 11.5px;
        color: var(--app-text-muted);
      }
    }

    .dialog-body {
      padding: 8px 20px 16px !important;
      max-height: 70vh;
    }

    .tab-inner {
      padding-top: 16px;
    }

    .group-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--app-text-subtle);
      margin-bottom: 10px;

      &.mt {
        margin-top: 18px;
      }
    }

    .theme-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 10px;
    }

    .theme-card {
      display: flex;
      flex-direction: column;
      padding: 8px;
      border-radius: 10px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-bg);
      text-align: left;
      cursor: pointer;
      transition: border-color 0.14s ease, transform 0.12s ease;

      &:hover {
        border-color: var(--app-accent);
      }

      &.selected {
        border-color: var(--app-accent);
        box-shadow: 0 0 0 1px var(--app-accent);
      }
    }

    .mini-window {
      height: 54px;
      border-radius: 6px;
      border: 1px solid rgba(128, 128, 128, 0.22);
      display: flex;
      overflow: hidden;
      margin-bottom: 8px;
    }

    .mini-side {
      width: 30%;
      padding: 7px 6px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      border-right: 1px solid rgba(128, 128, 128, 0.18);
    }

    .mini-bar {
      height: 4px;
      width: 85%;
      border-radius: 2px;
      background: rgba(148, 163, 184, 0.35);

      &.short { width: 60%; }
      &.accent { width: 75%; }
    }

    .mini-main {
      flex: 1;
      display: flex;
      flex-direction: column;
    }

    .mini-top {
      height: 12px;
      border-bottom: 1px solid rgba(128, 128, 128, 0.16);
    }

    .mini-lines {
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .mini-line {
      height: 4px;
      width: 55%;
      border-radius: 2px;

      &.muted {
        width: 78%;
        background: rgba(148, 163, 184, 0.28);
      }
    }

    .card-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;

      .card-name {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--app-text);
      }

      .card-desc {
        font-size: 10.5px;
        color: var(--app-text-muted);
      }

      .check-icon {
        font-size: 15px;
        color: var(--app-accent);
        flex-shrink: 0;
      }
    }

    .shortcuts-intro {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
      font-size: 11.5px;
      color: var(--app-text-muted);

      kbd {
        padding: 1px 5px;
        border-radius: 4px;
        border: 1px solid var(--app-border-strong);
        background: var(--app-surface-2);
        font-family: 'JetBrains Mono', Consolas, monospace;
        font-size: 10px;
      }
    }

    .shortcuts-list {
      display: flex;
      flex-direction: column;
      border: 1px solid var(--app-border);
      border-radius: 10px;
      overflow: hidden;
      background: var(--app-bg);
    }

    .shortcut-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 11px 14px;
      border-bottom: 1px solid var(--app-border);

      &:last-child {
        border-bottom: none;
      }

      &.recording {
        background: var(--app-accent-soft);
      }
    }

    .shortcut-meta {
      min-width: 0;

      .s-label {
        font-size: 12.5px;
        font-weight: 500;
        color: var(--app-text);
      }

      .s-desc {
        margin-top: 2px;
        font-size: 11px;
        color: var(--app-text-muted);
      }
    }

    .key-recorder {
      min-width: 140px;
      height: 32px;
      padding: 0 12px;
      border-radius: 7px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface);
      color: var(--app-text);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      transition: border-color 0.12s ease, background 0.12s ease;

      &:hover {
        border-color: var(--app-accent);
      }

      &.active {
        border-color: var(--app-accent);
        background: var(--app-accent);
        color: #ffffff;
      }
    }

    .dialog-footer {
      padding: 10px 20px !important;
      border-top: 1px solid var(--app-border);
    }
  `],
})
export class SettingsDialogComponent {
  readonly themeService = inject(ThemeService);
  readonly settings = inject(SettingsService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly dialogRef = inject(MatDialogRef<SettingsDialogComponent>);

  readonly recordingId = signal<ShortcutActionId | null>(null);

  get darkThemes() {
    return this.themeService.themes.filter((t) => t.isDark);
  }

  get lightThemes() {
    return this.themeService.themes.filter((t) => !t.isDark);
  }

  toggleRecording(id: ShortcutActionId): void {
    const next = this.recordingId() === id ? null : id;
    this.recordingId.set(next);
    this.dialogRef.disableClose = next !== null;
  }

  @HostListener("window:keydown", ["$event"])
  onKeyCapture(event: KeyboardEvent): void {
    const activeId = this.recordingId();
    if (!activeId) return;

    event.preventDefault();
    event.stopPropagation();

    if (event.key === "Escape") {
      this.recordingId.set(null);
      this.dialogRef.disableClose = false;
      return;
    }

    const combo = keyboardEventToCombo(event);
    if (!combo) return;

    // Alerta se outra ação já usar exatamente a mesma combinação
    const conflict = this.settings.definitions.find(
      (d) =>
        d.id !== activeId &&
        this.settings.shortcuts()[d.id].toLowerCase() === combo.toLowerCase(),
    );

    this.settings.setShortcut(activeId, combo);
    this.recordingId.set(null);
    this.dialogRef.disableClose = false;

    if (conflict) {
      this.snackBar.open(
        `Atalho "${combo}" salvo (atenção: também está em "${conflict.label}").`,
        "OK",
        { duration: 3200 },
      );
    }
  }

  restoreDefaults(): void {
    this.settings.resetDefaults();
    this.recordingId.set(null);
    this.dialogRef.disableClose = false;
    this.snackBar.open("Atalhos restaurados para o padrão.", "OK", { duration: 2200 });
  }
}
