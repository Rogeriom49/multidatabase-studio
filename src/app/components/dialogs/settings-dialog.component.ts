import { Component, HostListener, inject, signal } from "@angular/core";
import { MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatTabsModule } from "@angular/material/tabs";
import { MatButtonModule } from "@angular/material/button";
import { MatSnackBar, MatSnackBarModule } from "@angular/material/snack-bar";
import { ThemeService } from "../../services/theme.service";
import {
  EDITOR_FONT_MAX,
  EDITOR_FONT_MIN,
  SettingsService,
  UI_FONT_MAX,
  UI_FONT_MIN,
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
          <p class="subtitle">Personalize temas, tamanho da fonte e atalhos de teclado.</p>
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

        <!-- ABA 2: FONTE -->
        <mat-tab label="Fonte">
          <div class="tab-inner">
            <div class="font-card">
              <div class="font-row">
                <div class="font-meta">
                  <div class="s-label">Fonte da Aplicação (Escala Global)</div>
                  <div class="s-desc">
                    Ajusta o tamanho de textos, menus, barra lateral e grades em toda a interface.
                  </div>
                </div>
                <div class="stepper">
                  <button
                    type="button"
                    class="step-btn"
                    [disabled]="settings.uiFontPercent() <= uiFontMin"
                    (click)="settings.decreaseUiFont()"
                    aria-label="Diminuir fonte da aplicação"
                  >
                    <i class="fa-solid fa-minus" aria-hidden="true"></i>
                  </button>
                  <span class="step-value">{{ settings.uiFontPercent() }}%</span>
                  <button
                    type="button"
                    class="step-btn"
                    [disabled]="settings.uiFontPercent() >= uiFontMax"
                    (click)="settings.increaseUiFont()"
                    aria-label="Aumentar fonte da aplicação"
                  >
                    <i class="fa-solid fa-plus" aria-hidden="true"></i>
                  </button>
                </div>
              </div>

              <div class="preset-chips">
                @for (p of uiPresets; track p.value) {
                  <button
                    type="button"
                    class="preset-chip"
                    [class.active]="settings.uiFontPercent() === p.value"
                    (click)="settings.setUiFontPercent(p.value)"
                  >
                    {{ p.label }} ({{ p.value }}%)
                  </button>
                }
              </div>
            </div>

            <div class="font-card">
              <div class="font-row">
                <div class="font-meta">
                  <div class="s-label">Fonte do Editor SQL</div>
                  <div class="s-desc">
                    Ajusta independentemente o tamanho da fonte monoespaçada no editor de consultas.
                  </div>
                </div>
                <div class="stepper">
                  <button
                    type="button"
                    class="step-btn"
                    [disabled]="settings.editorFontSize() <= editorFontMin"
                    (click)="settings.decreaseEditorFont()"
                    aria-label="Diminuir fonte do editor SQL"
                  >
                    <i class="fa-solid fa-minus" aria-hidden="true"></i>
                  </button>
                  <span class="step-value">{{ settings.editorFontSize() }} px</span>
                  <button
                    type="button"
                    class="step-btn"
                    [disabled]="settings.editorFontSize() >= editorFontMax"
                    (click)="settings.increaseEditorFont()"
                    aria-label="Aumentar fonte do editor SQL"
                  >
                    <i class="fa-solid fa-plus" aria-hidden="true"></i>
                  </button>
                </div>
              </div>

              <div class="code-preview" [style.font-size.px]="settings.editorFontSize()">
                <span class="kw">SELECT</span> c.CLI_CODIGO, c.CLI_NOME
                <span class="kw">FROM</span> CLIENTE c
                <span class="kw">WHERE</span> c.CLI_CODIGO = <span class="param">:codigo</span>;
              </div>
            </div>

            <div class="font-reset-row">
              <button mat-stroked-button type="button" (click)="restoreTypography()">
                <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                Restaurar Tamanho Padrão
              </button>
            </div>
          </div>
        </mat-tab>

        <!-- ABA 3: ATALHOS DE TECLADO -->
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

        <!-- ABA 4: SOBRE -->
        <mat-tab label="Sobre">
          <div class="tab-inner">
            <div class="about-hero">
              <div class="about-brand">
                <div class="about-logo">
                  <i class="fa-solid fa-database" aria-hidden="true"></i>
                </div>
                <div>
                  <div class="about-title-row">
                    <span class="about-name">MultiDatabase Studio</span>
                    <span class="about-version">v{{ appVersion }}</span>
                  </div>
                  <div class="about-tagline">
                    Conector universal de banco de dados desktop focado em produtividade, análise
                    de SQL e monitoramento seguro.
                  </div>
                </div>
              </div>

              <div class="about-engines">
                <span class="engine-badge fb">FB</span>
                <span class="engine-label">Firebird 3–5</span>
                <span class="engine-sep">·</span>
                <span class="engine-badge pg">PG</span>
                <span class="engine-label">PostgreSQL</span>
                <span class="engine-sep">·</span>
                <span class="engine-badge my">MY</span>
                <span class="engine-label">MySQL / MariaDB</span>
                <span class="engine-sep">·</span>
                <span class="engine-badge ms">MS</span>
                <span class="engine-label">SQL Server</span>
              </div>
            </div>

            <div class="about-features">
              @for (feat of aboutFeatures; track feat.title) {
                <div class="feature-item">
                  <div class="feature-ic">
                    <i [class]="feat.icon" aria-hidden="true"></i>
                  </div>
                  <div class="feature-body">
                    <div class="feature-title">{{ feat.title }}</div>
                    <div class="feature-desc">{{ feat.description }}</div>
                  </div>
                </div>
              }
            </div>

            <div class="about-footer-meta">
              <span>Rust + Tauri v2 · Angular 19 + Material · CodeMirror 6</span>
              <span>Licença MIT</span>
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

    .font-card {
      padding: 14px;
      border-radius: 10px;
      border: 1px solid var(--app-border);
      background: var(--app-bg);
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin-bottom: 12px;
    }

    .font-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
    }

    .font-meta {
      min-width: 0;

      .s-label {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--app-text);
      }

      .s-desc {
        margin-top: 2px;
        font-size: 11px;
        color: var(--app-text-muted);
      }
    }

    .stepper {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px;
      border-radius: 8px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface);
      flex-shrink: 0;
    }

    .step-btn {
      width: 28px;
      height: 28px;
      padding: 0;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--app-text);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;

      i {
        font-size: 11px;
      }

      &:hover:not(:disabled) {
        background: var(--app-surface-2);
        color: var(--app-accent);
      }

      &:disabled {
        opacity: 0.35;
        cursor: default;
      }
    }

    .step-value {
      min-width: 56px;
      text-align: center;
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 12px;
      font-weight: 600;
      color: var(--app-text);
      font-variant-numeric: tabular-nums;
    }

    .preset-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .preset-chip {
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface);
      color: var(--app-text-muted);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;

      &:hover {
        color: var(--app-text);
        border-color: var(--app-accent);
      }

      &.active {
        border-color: var(--app-accent);
        background: var(--app-accent-soft);
        color: var(--app-accent);
        font-weight: 600;
      }
    }

    .code-preview {
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
      color: var(--app-text);
      font-family: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
      line-height: 1.5;

      .kw {
        color: var(--app-accent);
        font-weight: 600;
      }

      .param {
        color: var(--app-purple);
      }
    }

    .font-reset-row {
      display: flex;
      justify-content: flex-end;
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

    .about-hero {
      padding: 14px;
      border-radius: 10px;
      border: 1px solid var(--app-border);
      background: var(--app-bg);
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin-bottom: 12px;
    }

    .about-brand {
      display: flex;
      align-items: flex-start;
      gap: 12px;
    }

    .about-logo {
      width: 38px;
      height: 38px;
      border-radius: 9px;
      background: var(--app-accent-soft);
      color: var(--app-accent);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;

      i {
        font-size: 16px;
      }
    }

    .about-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .about-name {
      font-size: 14px;
      font-weight: 600;
      color: var(--app-text);
    }

    .about-version {
      padding: 1px 7px;
      border-radius: 99px;
      background: var(--app-surface-2);
      border: 1px solid var(--app-border-strong);
      color: var(--app-accent);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 10.5px;
      font-weight: 600;
    }

    .about-tagline {
      margin-top: 3px;
      font-size: 11.5px;
      line-height: 1.45;
      color: var(--app-text-muted);
    }

    .about-engines {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding-top: 10px;
      border-top: 1px solid var(--app-border);
    }

    .engine-label {
      font-size: 11px;
      color: var(--app-text-muted);
    }

    .engine-sep {
      color: var(--app-text-subtle);
      margin: 0 2px;
    }

    .about-features {
      display: flex;
      flex-direction: column;
      border: 1px solid var(--app-border);
      border-radius: 10px;
      overflow: hidden;
      background: var(--app-bg);
    }

    .feature-item {
      display: flex;
      align-items: flex-start;
      gap: 11px;
      padding: 10px 13px;
      border-bottom: 1px solid var(--app-border);

      &:last-child {
        border-bottom: none;
      }
    }

    .feature-ic {
      width: 26px;
      height: 26px;
      border-radius: 7px;
      background: var(--app-surface-2);
      color: var(--app-accent);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      margin-top: 1px;

      i {
        font-size: 12px;
      }
    }

    .feature-body {
      min-width: 0;
    }

    .feature-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--app-text);
    }

    .feature-desc {
      margin-top: 2px;
      font-size: 11px;
      line-height: 1.45;
      color: var(--app-text-muted);
    }

    .about-footer-meta {
      margin-top: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 10.5px;
      color: var(--app-text-subtle);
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
  readonly uiFontMin = UI_FONT_MIN;
  readonly uiFontMax = UI_FONT_MAX;
  readonly editorFontMin = EDITOR_FONT_MIN;
  readonly editorFontMax = EDITOR_FONT_MAX;
  readonly appVersion = "1.0.2";
  readonly aboutFeatures = [
    {
      icon: "fa-solid fa-shield-halved",
      title: "Conexões Hierárquicas, SSH e Cofre Seguro",
      description:
        "Pastas com cores, status ao vivo (conectar/desconectar), senhas criptografadas com AES-256-GCM + OS Keyring, Túnel SSH nativo, TLS com CA customizado, detecção de SGBD na rede e busca de bancos no servidor.",
    },
    {
      icon: "fa-solid fa-diagram-project",
      title: "Explorador de Objetos do Banco",
      description:
        "Navegação por tabelas/views, colunas e chaves primárias, stored procedures, triggers (com código-fonte) e dependências entre tabelas.",
    },
    {
      icon: "fa-solid fa-code",
      title: "Editor SQL Produtivo & Exportação para Código",
      description:
        "Autocomplete inteligente, formatador SQL, parâmetros nomeados (:param), execução segura por seleção, atalhos personalizáveis e cópia formatada para Delphi (SQL.Text/String), C#, Java, JS/TS, Python, PHP, Go e Rust.",
    },
    {
      icon: "fa-solid fa-gauge-high",
      title: "Analisador Híbrido, Plano de Execução e Impacto",
      description:
        "Lint offline em tempo real, validação online sem execução (PREPARE/EXPLAIN), plano detalhado inclusive no Firebird (Explained Plan + Clássico) e estimador de impacto (Baixo a Crítico) com referência histórica.",
    },
    {
      icon: "fa-solid fa-heart-pulse",
      title: "Grade de Resultados & Monitor de Saúde",
      description:
        "Resultados paginados com redimensionamento de colunas e exportação Normal, CSV, INSERT e UPDATE (com seletor de chave WHERE), além de monitoramento isolado de sessões com filtro por banco e Kill seguro auditado.",
    },
  ];
  readonly uiPresets = [
    { label: "Compacta", value: 90 },
    { label: "Padrão", value: 100 },
    { label: "Média", value: 110 },
    { label: "Grande", value: 120 },
    { label: "Extra", value: 130 },
  ];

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

  restoreTypography(): void {
    this.settings.resetTypography();
    this.snackBar.open("Tamanho da fonte restaurado para o padrão.", "OK", { duration: 2200 });
  }

  restoreDefaults(): void {
    this.settings.resetDefaults();
    this.recordingId.set(null);
    this.dialogRef.disableClose = false;
    this.snackBar.open("Atalhos restaurados para o padrão.", "OK", { duration: 2200 });
  }
}
