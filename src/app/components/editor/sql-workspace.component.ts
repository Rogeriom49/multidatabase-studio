import {
  AfterViewInit,
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ViewChild,
  effect,
  inject,
  signal,
} from "@angular/core";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
} from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import {
  acceptCompletion,
  autocompletion,
  completionKeymap,
  startCompletion,
} from "@codemirror/autocomplete";
import { MSSQL, MySQL, PostgreSQL, StandardSQL, sql as sqlLang } from "@codemirror/lang-sql";
import { oneDark } from "@codemirror/theme-one-dark";
import { setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { MatButtonModule } from "@angular/material/button";
import { MatTabsModule } from "@angular/material/tabs";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { MatDialog, MatDialogModule } from "@angular/material/dialog";
import type {
  ColumnSchema,
  ConnectionProfile,
  ProcedureSummary,
  QueryHistoryRecord,
  SqlDiagnostic,
  TableSummary,
  WorkspaceTab,
} from "../../models/db.models";
import { TauriApiService } from "../../services/tauri-api.service";
import { SettingsService, comboToCodeMirrorKey } from "../../services/settings.service";
import { ThemeService } from "../../services/theme.service";
import { WorkspaceService } from "../../services/workspace.service";
import { createSqlCompletionSource } from "../../utils/sql-autocomplete";
import { formatSql } from "../../utils/sql-formatter";
import {
  extractSqlParams,
  type SqlParamEntry,
  type SqlParamValueType,
} from "../../utils/sql-params";
import { ConfirmDangerDialogComponent } from "../dialogs/confirm-danger-dialog.component";
import { SqlParamsDialogComponent } from "../dialogs/sql-params-dialog.component";
import { ResultGridComponent } from "../results/result-grid.component";

const darkEditorOverrides = EditorView.theme(
  {
    "&": {
      backgroundColor: "var(--app-code-bg)",
    },
    ".cm-gutters": {
      backgroundColor: "var(--app-code-bg)",
      borderRight: "1px solid var(--app-border)",
      color: "var(--app-text-subtle)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "var(--app-surface-hover)",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(255, 255, 255, 0.025)",
    },
  },
  { dark: true },
);

const lightEditorTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "var(--app-bg)",
      color: "var(--app-text)",
    },
    ".cm-gutters": {
      backgroundColor: "var(--app-surface)",
      color: "var(--app-text-subtle)",
      borderRight: "1px solid var(--app-border)",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(37, 99, 235, 0.045)",
    },
    ".cm-cursor": {
      borderLeftColor: "var(--app-accent)",
    },
  },
  { dark: false },
);

@Component({
  selector: "app-sql-workspace",
  standalone: true,
  imports: [
    MatButtonModule,
    MatTabsModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    MatDialogModule,
    ResultGridComponent,
  ],
  template: `
    <div class="workspace-shell">
      <!-- Toolbar enxuta estilo workstation -->
      <div class="editor-toolbar">
        <div class="toolbar-group">
          <button
            type="button"
            class="run-btn"
            [class.prod-run]="isProd"
            [disabled]="tab.isRunning"
            [matTooltip]="'Executar SQL (' + settings.shortcuts().execute_sql + ')'"
            (click)="handleRunClick()"
          >
            @if (tab.isRunning) {
              <mat-spinner diameter="13"></mat-spinner>
            } @else {
              <i class="fa-solid fa-play" aria-hidden="true"></i>
            }
            Executar
          </button>

          <button
            type="button"
            class="tool-btn"
            [disabled]="tab.isAnalyzing"
            [matTooltip]="
              'Validar sintaxe, objetos, tipos e plano via PREPARE sem executar (' +
              settings.shortcuts().validate_sql +
              ')'
            "
            (click)="handleOnlineValidate()"
          >
            @if (tab.isAnalyzing) {
              <mat-spinner diameter="13"></mat-spinner>
            } @else {
              <i class="fa-solid fa-list-check" aria-hidden="true"></i>
            }
            Validar (PREPARE)
          </button>

          <button
            type="button"
            class="tool-btn"
            [matTooltip]="'Formatar e indentar SQL (' + settings.shortcuts().format_sql + ')'"
            (click)="handleFormatSql()"
          >
            <i class="fa-solid fa-align-left" aria-hidden="true"></i>
            Formatar
          </button>

          <span class="sep"></span>

          <button
            type="button"
            class="tool-btn"
            [class.active]="sideDrawer() === 'tables'"
            (click)="toggleTablesDrawer()"
          >
            <i class="fa-solid fa-table" aria-hidden="true"></i>
            Tabelas
          </button>

          <button
            type="button"
            class="tool-btn"
            [class.active]="sideDrawer() === 'history'"
            (click)="toggleHistoryDrawer()"
          >
            <i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i>
            Histórico
          </button>
        </div>

        <div class="toolbar-group">
          @if (isProd) {
            <span class="prod-pill">
              <span class="prod-dot"></span>
              Produção
            </span>
          }

          <button
            type="button"
            class="diag-pill"
            (click)="selectedBottomTab.set(1)"
            matTooltip="Ver diagnósticos do Analisador SQL"
          >
            @if (errorCount > 0) {
              <span class="err">
                <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
                {{ errorCount }} erro(s)
              </span>
            } @else if (warnCount > 0) {
              <span class="warn">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                {{ warnCount }} alerta(s)
              </span>
            } @else {
              <span class="ok">
                <i class="fa-solid fa-check" aria-hidden="true"></i>
                SQL válido
              </span>
            }

            @if (tab.analysis?.validated_online) {
              <span class="online-tag">PREPARE</span>
            }
          </button>
        </div>
      </div>

      <!-- Corpo principal + Splitter horizontal arrastável + Drawer opcional -->
      <div class="workspace-body">
        <div class="editor-and-bottom">
          <div class="cm-container" [style.height.%]="editorHeightPct()">
            <div #editorHost class="cm-host"></div>
          </div>

          <div
            class="h-splitter"
            title="Arraste para redimensionar a área do editor e dos resultados"
            (mousedown)="startResizeEditor($event)"
          ></div>

          <div class="bottom-pane">
            <mat-tab-group
              class="bottom-tabs"
              [selectedIndex]="selectedBottomTab()"
              (selectedIndexChange)="selectedBottomTab.set($event)"
              animationDuration="120ms"
            >
              <!-- ABA 1: RESULTADOS -->
              <mat-tab label="Resultados">
                <div class="tab-panel">
                  @if (tab.error) {
                    <div class="exec-error">
                      <div class="exec-error-title">
                        <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
                        Erro na execução da consulta
                      </div>
                      <pre>{{ tab.error }}</pre>
                    </div>
                  } @else if (tab.resultPage) {
                    <app-result-grid
                      [page]="tab.resultPage"
                      [sourceSql]="tab.sql"
                      [loadingPage]="loadingPage()"
                      (pageChange)="onChangePage($event)"
                    ></app-result-grid>
                  } @else {
                    <div class="empty-hint">
                      Pressione <kbd>{{ settings.shortcuts().execute_sql }}</kbd> ou clique em
                      <strong>Executar</strong> para rodar a consulta.
                    </div>
                  }
                </div>
              </mat-tab>

              <!-- ABA 2: ANALISADOR SQL -->
              <mat-tab>
                <ng-template mat-tab-label>
                  <span>Analisador SQL</span>
                  @if (diagCount > 0) {
                    <span class="tab-badge" [class.err]="errorCount > 0">
                      {{ diagCount }}
                    </span>
                  }
                </ng-template>
                <div class="tab-panel scroll-pad">
                  @if (!tab.analysis || tab.analysis.diagnostics.length === 0) {
                    <div class="empty-hint col">
                      <i class="fa-solid fa-circle-check ok-big" aria-hidden="true"></i>
                      <div>Nenhum problema encontrado no analisador SQL.</div>
                      <div class="sub">
                        Clique em "Validar no Banco (PREPARE)" para checar existência de tabelas,
                        colunas, tipos e plano de execução real.
                      </div>
                    </div>
                  } @else {
                    <div class="diag-list">
                      @for (d of tab.analysis.diagnostics; track $index) {
                        <div class="diag-card" [class]="d.severity">
                          <div class="diag-top">
                            <div class="diag-msg">
                              <i
                                class="fa-solid"
                                [class.fa-circle-exclamation]="d.severity === 'error'"
                                [class.fa-triangle-exclamation]="d.severity === 'warning'"
                                [class.fa-circle-info]="d.severity !== 'error' && d.severity !== 'warning'"
                                aria-hidden="true"
                              ></i>
                              <span>{{ d.message }}</span>
                            </div>
                            <div class="diag-tags">
                              @if (d.line) {
                                <span class="tag">Linha {{ d.line }}</span>
                              }
                              <span class="tag">{{ d.source }} • {{ d.code }}</span>
                            </div>
                          </div>
                          @if (d.suggestion) {
                            <div class="diag-fix">
                              <strong>Como corrigir:</strong> {{ d.suggestion }}
                            </div>
                          }
                        </div>
                      }
                    </div>
                  }
                </div>
              </mat-tab>

              <!-- ABA 3: PLANO DE EXECUÇÃO -->
              <mat-tab label="Plano de Execução">
                <div class="tab-panel scroll-pad">
                  @if (tab.analysis?.plan_text; as plan) {
                    <pre class="plan-box">{{ plan }}</pre>
                  } @else {
                    <div class="empty-hint">
                      Clique em <strong>Validar no Banco (PREPARE)</strong> para inspecionar o plano
                      de execução sem executar a query.
                    </div>
                  }
                </div>
              </mat-tab>
            </mat-tab-group>
          </div>
        </div>

        <!-- Drawer Lateral: Tabelas ou Histórico -->
        @if (sideDrawer() !== 'none') {
          <div class="side-drawer">
            <div class="drawer-header">
              <span>
                {{ sideDrawer() === 'tables' ? 'Catálogo de Tabelas' : 'Histórico de Queries' }}
              </span>
              <button mat-icon-button (click)="sideDrawer.set('none')" aria-label="Fechar painel">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>

            @if (sideDrawer() === 'tables') {
              <div class="drawer-body">
                @if (loadingTables()) {
                  <div class="drawer-loading">
                    <mat-spinner diameter="18"></mat-spinner>
                    Carregando catálogo...
                  </div>
                } @else {
                  @for (t of drawerTables(); track tableKey(t)) {
                    <button
                      type="button"
                      class="drawer-table-btn"
                      [class.selected]="selectedDrawerTable() === tableKey(t)"
                      (click)="selectDrawerTable(t)"
                    >
                      <span class="mono-truncate">{{ tableKey(t) }}</span>
                      <span class="type-tag">{{ t.table_type }}</span>
                    </button>

                    @if (selectedDrawerTable() === tableKey(t) && drawerColumns().length > 0) {
                      <div class="drawer-cols">
                        @for (col of drawerColumns(); track col.name) {
                          <div class="drawer-col-row">
                            <span class="mono-truncate col-inline">
                              @if (col.is_primary_key) {
                                <i class="fa-solid fa-key pk-ic" aria-hidden="true"></i>
                              }
                              {{ col.name }}
                            </span>
                            <span class="type-tag">{{ col.data_type }}</span>
                          </div>
                        }
                      </div>
                    }
                  } @empty {
                    <div class="drawer-empty">Nenhuma tabela encontrada.</div>
                  }
                }
              </div>
            } @else {
              <div class="drawer-body">
                @for (h of historyItems(); track h.id) {
                  <button type="button" class="history-card" (click)="replaceEditorText(h.sql_text)">
                    <div class="history-meta">
                      <span [class]="h.status === 'ok' ? 'ok' : 'err'">
                        {{ h.status.toUpperCase() }} • {{ h.duration_ms }} ms
                      </span>
                      <span>{{ formatTime(h.executed_at) }}</span>
                    </div>
                    <div class="history-sql">{{ h.sql_text }}</div>
                  </button>
                } @empty {
                  <div class="drawer-empty">Histórico vazio.</div>
                }
              </div>
            }
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      width: 100%;
      overflow: hidden;
    }

    .workspace-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      overflow: hidden;
    }

    .editor-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--app-border);
      background: var(--app-bg);
    }

    .toolbar-group {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .run-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 28px;
      padding: 0 12px 0 10px;
      border: none;
      border-radius: 6px;
      background: var(--app-accent);
      color: #ffffff;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: filter 0.12s ease;

      i {
        font-size: 11px;
      }

      &:hover:not(:disabled) {
        filter: brightness(1.08);
      }

      &:disabled {
        opacity: 0.5;
        cursor: default;
      }

      &.prod-run {
        background: var(--app-danger);
      }
    }

    .tool-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--app-border);
      background: transparent;
      color: var(--app-text-muted);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.12s ease, color 0.12s ease;

      i {
        font-size: 12px;
      }

      &:hover:not(:disabled) {
        background: var(--app-surface-hover);
        color: var(--app-text);
      }

      &.active {
        background: var(--app-accent-soft);
        border-color: var(--app-accent);
        color: var(--app-accent);
      }

      &:disabled {
        opacity: 0.5;
      }
    }

    .sep {
      width: 1px;
      height: 16px;
      background: var(--app-border-strong);
      margin: 0 2px;
    }

    .prod-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 9px;
      border-radius: 6px;
      background: var(--app-danger-soft);
      color: var(--app-danger);
      font-size: 11px;
      font-weight: 600;

      .prod-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--app-danger);
      }
    }

    .diag-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--app-border);
      background: transparent;
      font-size: 11.5px;
      cursor: pointer;

      &:hover {
        background: var(--app-surface-hover);
      }

      span {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-weight: 500;
      }

      i {
        font-size: 12px;
      }

      .err { color: var(--app-danger); }
      .warn { color: var(--app-warn); }
      .ok { color: var(--app-success); }

      .online-tag {
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--app-accent-soft);
        color: var(--app-accent);
        font-size: 9.5px;
        font-weight: 600;
      }
    }

    .workspace-body {
      flex: 1;
      min-height: 0;
      display: flex;
      overflow: hidden;
    }

    .editor-and-bottom {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .cm-container {
      min-height: 120px;
      flex-shrink: 0;
      background: var(--app-code-bg);
    }

    .h-splitter {
      height: 5px;
      flex-shrink: 0;
      cursor: row-resize;
      background: var(--app-border);
      transition: background 0.12s ease;

      &:hover {
        background: var(--app-accent);
      }
    }

    .cm-host {
      height: 100%;
      width: 100%;
    }

    .bottom-pane {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      background: var(--app-bg);
    }

    .bottom-tabs {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }

    :host ::ng-deep .bottom-tabs .mat-mdc-tab-body-wrapper {
      flex: 1;
      min-height: 0;
      height: 100%;
    }

    :host ::ng-deep .bottom-tabs .mat-mdc-tab-body {
      height: 100%;
    }

    :host ::ng-deep .bottom-tabs .mat-mdc-tab-body-content {
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .tab-panel {
      flex: 1;
      min-height: 0;
      height: 100%;
      overflow: hidden;
      display: flex;
      flex-direction: column;

      &.scroll-pad {
        overflow-y: auto;
        padding: 12px;
      }
    }

    .tab-badge {
      margin-left: 6px;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      background: var(--app-warn-soft);
      color: var(--app-warn);

      &.err {
        background: var(--app-danger-soft);
        color: var(--app-danger);
      }
    }

    .exec-error {
      margin: 14px;
      padding: 14px;
      border-radius: 8px;
      border: 1px solid var(--app-danger);
      background: var(--app-danger-soft);
      color: var(--app-danger);
      font-size: 12px;

      .exec-error-title {
        display: flex;
        align-items: center;
        gap: 6px;
        font-weight: 700;
      }

      pre {
        margin: 8px 0 0;
        white-space: pre-wrap;
        font-family: 'JetBrains Mono', Consolas, monospace;
        font-size: 11.5px;
        color: var(--app-text);
      }
    }

    .empty-hint {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      color: var(--app-text-muted);
      font-size: 12px;
      text-align: center;

      &.col {
        flex-direction: column;
      }

      .ok-big {
        font-size: 26px;
        color: var(--app-success);
        margin-bottom: 6px;
      }

      .sub {
        font-size: 11px;
        color: var(--app-text-subtle);
      }

      kbd {
        padding: 2px 6px;
        border-radius: 4px;
        background: var(--app-surface-2);
        border: 1px solid var(--app-border-strong);
        font-family: 'JetBrains Mono', Consolas, monospace;
        font-size: 11px;
      }
    }

    .diag-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .diag-card {
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      font-size: 12px;

      &.error {
        border-color: var(--app-danger);
        background: var(--app-danger-soft);
      }
      &.warning {
        border-color: var(--app-warn);
        background: var(--app-warn-soft);
      }
      &.info {
        border-color: var(--app-accent);
        background: var(--app-accent-soft);
      }

      .diag-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
      }

      .diag-msg {
        display: flex;
        align-items: center;
        gap: 7px;
        font-weight: 600;
        color: var(--app-text);

        i {
          font-size: 13.5px;
          flex-shrink: 0;
        }
      }

      .diag-tags {
        display: flex;
        gap: 4px;
        flex-shrink: 0;

        .tag {
          padding: 2px 6px;
          border-radius: 4px;
          background: var(--app-surface);
          color: var(--app-text-muted);
          font-family: 'JetBrains Mono', Consolas, monospace;
          font-size: 10px;
        }
      }

      .diag-fix {
        margin-top: 8px;
        padding: 6px 10px;
        border-radius: 6px;
        background: var(--app-surface);
        color: var(--app-success);
        font-size: 11.5px;
      }
    }

    .plan-box {
      margin: 0;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
      color: var(--app-accent);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
    }

    .side-drawer {
      width: 280px;
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      border-left: 1px solid var(--app-border);
      background: var(--app-surface);
    }

    .drawer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 8px 6px 12px;
      border-bottom: 1px solid var(--app-border);
      font-size: 12px;
      font-weight: 600;
    }

    .drawer-body {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .drawer-loading,
    .drawer-empty {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 24px 8px;
      font-size: 12px;
      color: var(--app-text-muted);
    }

    .drawer-table-btn {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 8px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--app-text);
      font-size: 11px;
      cursor: pointer;

      &:hover { background: var(--app-surface-hover); }
      &.selected {
        background: var(--app-accent-soft);
        color: var(--app-accent);
      }
    }

    .drawer-cols {
      margin-left: 10px;
      padding-left: 8px;
      border-left: 1px solid var(--app-border-strong);
      display: flex;
      flex-direction: column;
      gap: 3px;
      margin-bottom: 6px;
    }

    .drawer-col-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--app-text-muted);
    }

    .col-inline {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }

    .pk-ic {
      font-size: 9.5px;
      color: var(--app-warn);
    }

    .mono-truncate {
      font-family: 'JetBrains Mono', Consolas, monospace;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .type-tag {
      font-size: 9.5px;
      color: var(--app-text-subtle);
      flex-shrink: 0;
    }

    .history-card {
      width: 100%;
      padding: 8px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
      color: var(--app-text);
      text-align: left;
      cursor: pointer;

      &:hover {
        border-color: var(--app-accent);
      }

      .history-meta {
        display: flex;
        justify-content: space-between;
        font-size: 10px;
        color: var(--app-text-subtle);
        margin-bottom: 4px;

        .ok { color: var(--app-success); font-weight: 600; }
        .err { color: var(--app-danger); font-weight: 600; }
      }

      .history-sql {
        font-family: 'JetBrains Mono', Consolas, monospace;
        font-size: 11px;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
    }
  `],
})
export class SqlWorkspaceComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input({ required: true }) tab!: WorkspaceTab;
  @Input({ required: true }) connection!: ConnectionProfile;

  @ViewChild("editorHost") editorHost!: ElementRef<HTMLDivElement>;

  private readonly api = inject(TauriApiService);
  private readonly workspace = inject(WorkspaceService);
  private readonly themeService = inject(ThemeService);
  readonly settings = inject(SettingsService);
  private readonly dialog = inject(MatDialog);

  readonly selectedBottomTab = signal(0);
  readonly editorHeightPct = signal(42);
  readonly loadingPage = signal(false);
  readonly sideDrawer = signal<"none" | "tables" | "history">("none");
  readonly drawerTables = signal<TableSummary[]>([]);
  readonly loadingTables = signal(false);
  readonly selectedDrawerTable = signal<string | null>(null);
  readonly drawerColumns = signal<ColumnSchema[]>([]);
  readonly historyItems = signal<QueryHistoryRecord[]>([]);

  private view: EditorView | null = null;
  private themeCompartment = new Compartment();
  private keymapCompartment = new Compartment();
  private lintTimer: number | undefined;
  private mountedTabKey = "";

  // Memória de valores de parâmetros `:nome` preenchidos na aba
  private savedParamValues = new Map<string, { value: string; type: SqlParamValueType }>();

  // Catálogo em memória para autocomplete em tempo real
  private catalogTables: TableSummary[] = [];
  private catalogProcs: ProcedureSummary[] = [];
  private catalogCols = new Map<string, ColumnSchema[]>();
  private pendingCols = new Set<string>();

  constructor() {
    // Atualiza o tema claro/escuro do CodeMirror instantaneamente ao trocar o tema do app
    effect(() => {
      const isDark = this.themeService.isDark();
      if (this.view) {
        this.view.dispatch({
          effects: this.themeCompartment.reconfigure(
            isDark ? [oneDark, darkEditorOverrides] : lightEditorTheme,
          ),
        });
      }
    });

    // Atualiza os atalhos do editor em tempo real ao editar nas Configurações
    effect(() => {
      this.settings.shortcuts();
      if (this.view) {
        this.view.dispatch({
          effects: this.keymapCompartment.reconfigure(this.buildShortcutKeymap()),
        });
      }
    });
  }

  get isProd(): boolean {
    return this.connection.environment_tag.toLowerCase().includes("prod");
  }

  get diagCount(): number {
    return this.tab.analysis?.diagnostics.length ?? 0;
  }

  get errorCount(): number {
    return this.tab.analysis?.diagnostics.filter((d) => d.severity === "error").length ?? 0;
  }

  get warnCount(): number {
    return this.tab.analysis?.diagnostics.filter((d) => d.severity === "warning").length ?? 0;
  }

  ngAfterViewInit(): void {
    this.mountEditor();
    void this.loadCatalogForAutocomplete();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if ((changes["tab"] || changes["connection"]) && this.editorHost) {
      const nextKey = `${this.tab.id}:${this.connection.id}:${this.connection.engine}`;
      if (nextKey !== this.mountedTabKey) {
        this.mountEditor();
        void this.loadCatalogForAutocomplete();
      }
    }
  }

  ngOnDestroy(): void {
    if (this.lintTimer !== undefined) window.clearTimeout(this.lintTimer);
    this.view?.destroy();
    this.view = null;
  }

  private async loadCatalogForAutocomplete(): Promise<void> {
    this.catalogTables = [];
    this.catalogProcs = [];
    this.catalogCols.clear();
    this.pendingCols.clear();

    const [tbls, procs] = await Promise.all([
      this.api.listTables(this.connection.id).catch(() => [] as TableSummary[]),
      this.api.listProcedures(this.connection.id).catch(() => [] as ProcedureSummary[]),
    ]);
    this.catalogTables = tbls;
    this.catalogProcs = procs;
  }

  private mountEditor(): void {
    this.view?.destroy();
    this.mountedTabKey = `${this.tab.id}:${this.connection.id}:${this.connection.engine}`;

    const dialect =
      this.connection.engine === "postgres"
        ? PostgreSQL
        : this.connection.engine === "mysql"
          ? MySQL
          : this.connection.engine === "mssql"
            ? MSSQL
            : StandardSQL;

    const sqlCompletion = createSqlCompletionSource(() => ({
      engine: this.connection.engine,
      tables: this.catalogTables,
      procedures: this.catalogProcs,
      columnsByTable: this.catalogCols,
      requestColumnsForTable: (tbl: TableSummary) => {
        const key = tbl.name.toUpperCase();
        if (this.pendingCols.has(key) || this.catalogCols.has(key)) return;
        this.pendingCols.add(key);
        this.api
          .listColumns(this.connection.id, tbl.schema, tbl.name)
          .then((cols) => this.catalogCols.set(key, cols))
          .catch(() => {})
          .finally(() => this.pendingCols.delete(key));
      },
    }));

    const state = EditorState.create({
      doc: this.tab.sql,
      extensions: [
        this.themeCompartment.of(
          this.themeService.isDark() ? [oneDark, darkEditorOverrides] : lightEditorTheme,
        ),
        history(),
        sqlLang({ dialect }),
        autocompletion({
          activateOnTyping: true,
          maxRenderedOptions: 25,
          override: [sqlCompletion],
        }),
        EditorState.tabSize.of(2),
        indentUnit.of("  "),
        EditorView.lineWrapping,
        this.keymapCompartment.of(this.buildShortcutKeymap()),
        keymap.of([
          {
            key: "Tab",
            run: (view) => this.handleEditorTab(view),
            shift: (view) => {
              indentLess(view);
              return true;
            },
          },
          ...completionKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const val = update.state.doc.toString();
            this.workspace.updateTabSql(this.tab.id, val);
            this.scheduleOfflineAnalysis(val);
          }
        }),
      ],
    });

    this.view = new EditorView({
      state,
      parent: this.editorHost.nativeElement,
    });

    this.scheduleOfflineAnalysis(this.tab.sql);
  }

  private scheduleOfflineAnalysis(sqlText: string): void {
    if (this.lintTimer !== undefined) window.clearTimeout(this.lintTimer);
    this.lintTimer = window.setTimeout(async () => {
      try {
        const report = await this.api.analyzeSqlOffline(this.connection.engine, sqlText);
        this.workspace.patchTab(this.tab.id, { analysis: report });
        this.applyDiagnostics(report.diagnostics);
      } catch {
        // Ignora erro transitório
      }
    }, 320);
  }

  private applyDiagnostics(diags: SqlDiagnostic[]): void {
    if (!this.view) return;
    const doc = this.view.state.doc;
    const cmDiags: CmDiagnostic[] = diags
      .filter((d) => d.severity !== "info")
      .map((d) => {
        const lineNum = Math.min(Math.max(d.line ?? 1, 1), doc.lines);
        const lineObj = doc.line(lineNum);
        return {
          from: lineObj.from,
          to: lineObj.to,
          severity: d.severity === "error" ? "error" : "warning",
          message: d.suggestion ? `${d.message}\nComo corrigir: ${d.suggestion}` : d.message,
        };
      });
    this.view.dispatch(setDiagnostics(this.view.state, cmDiags));
  }

  private handleEditorTab(view: EditorView): boolean {
    if (acceptCompletion(view)) {
      return true;
    }

    const { state } = view;
    const doc = state.doc;
    const ranges = state.selection.ranges;

    const shouldIndentLines = ranges.some((r) => {
      if (r.empty) return false;
      const startLine = doc.lineAt(r.from);
      const endLine = doc.lineAt(r.to);
      if (startLine.number !== endLine.number) return true;
      return r.from === startLine.from && r.to === startLine.to;
    });

    if (shouldIndentLines) {
      indentMore(view);
      return true;
    }

    const tabWidth = state.tabSize;
    const tx = state.changeByRange((range) => {
      const line = doc.lineAt(range.from);
      const col = range.from - line.from;
      const spacesCount = tabWidth - (col % tabWidth);
      const insert = " ".repeat(spacesCount);
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + spacesCount),
      };
    });
    view.dispatch(tx, { scrollIntoView: true, userEvent: "input.indent" });
    return true;
  }

  private buildShortcutKeymap() {
    const sc = this.settings.shortcuts();
    const bindings: { key: string; run: (view: EditorView) => boolean }[] = [];

    const execKey = comboToCodeMirrorKey(sc.execute_sql);
    if (execKey) {
      bindings.push({
        key: execKey,
        run: () => {
          void this.handleRunClick();
          return true;
        },
      });
    }

    const fmtKey = comboToCodeMirrorKey(sc.format_sql);
    if (fmtKey) {
      bindings.push({
        key: fmtKey,
        run: () => {
          this.handleFormatSql();
          return true;
        },
      });
    }

    const valKey = comboToCodeMirrorKey(sc.validate_sql);
    if (valKey) {
      bindings.push({
        key: valKey,
        run: () => {
          void this.handleOnlineValidate();
          return true;
        },
      });
    }

    const compKey = comboToCodeMirrorKey(sc.trigger_autocomplete);
    if (compKey) {
      bindings.push({
        key: compKey,
        run: (view) => startCompletion(view),
      });
    }

    return keymap.of(bindings);
  }

  handleFormatSql(): void {
    const raw = this.currentSql();
    if (!raw.trim()) return;
    const formatted = formatSql(raw);
    if (formatted !== raw) {
      this.replaceEditorText(formatted);
    }
  }

  private currentSql(): string {
    return this.view ? this.view.state.doc.toString() : this.tab.sql;
  }

  private async resolveParamsIfNeeded(
    sqlText: string,
    actionLabel: string,
  ): Promise<string | null> {
    const params = extractSqlParams(sqlText, this.savedParamValues);
    if (params.length === 0) {
      return sqlText;
    }

    const ref = this.dialog.open(SqlParamsDialogComponent, {
      width: "600px",
      maxWidth: "94vw",
      data: {
        sql: sqlText,
        params,
        actionLabel,
      },
    });

    const result = await new Promise<{ entries: SqlParamEntry[]; resolvedSql: string } | undefined>(
      (resolve) => {
        ref.afterClosed().subscribe(resolve);
      },
    );

    if (!result) return null;

    for (const entry of result.entries) {
      this.savedParamValues.set(entry.name.toLowerCase(), {
        value: entry.value,
        type: entry.type,
      });
    }

    return result.resolvedSql;
  }

  async handleRunClick(): Promise<void> {
    const rawSql = this.currentSql();
    if (!rawSql.trim()) return;

    const sqlToRun = await this.resolveParamsIfNeeded(rawSql, "Executar");
    if (sqlToRun === null) return;

    const report = await this.api.analyzeSqlOffline(this.connection.engine, sqlToRun);
    this.workspace.patchTab(this.tab.id, { analysis: report });
    this.applyDiagnostics(report.diagnostics);

    if (report.requires_danger_confirmation) {
      const ref = this.dialog.open(ConfirmDangerDialogComponent, {
        width: "560px",
        data: {
          title: "Confirmação de Segurança — Comando de Alto Risco",
          subtitle: `Conexão: ${this.connection.name} (${this.connection.environment_tag})`,
          bullets: report.diagnostics
            .filter((d) => d.category === "safety")
            .map((d) => d.message),
          codePreview: sqlToRun,
          confirmLabel: "Executar Mesmo Assim",
          cancelLabel: "Cancelar (Recomendado)",
        },
      });
      ref.afterClosed().subscribe((confirmed) => {
        if (confirmed) void this.executeActual(sqlToRun);
      });
      return;
    }

    await this.executeActual(sqlToRun);
  }

  private async executeActual(sqlText: string): Promise<void> {
    this.workspace.patchTab(this.tab.id, { isRunning: true, error: null });
    try {
      const page = await this.api.executeTabQuery(this.tab.id, this.connection.id, sqlText, 200);
      this.workspace.patchTab(this.tab.id, { isRunning: false, resultPage: page, error: null });
      this.selectedBottomTab.set(0);
    } catch (err) {
      this.workspace.patchTab(this.tab.id, { isRunning: false, error: String(err) });
      this.selectedBottomTab.set(0);
    }
  }

  async handleOnlineValidate(): Promise<void> {
    const rawSql = this.currentSql();
    if (!rawSql.trim()) return;

    const sqlToValidate = await this.resolveParamsIfNeeded(rawSql, "Validar (PREPARE)");
    if (sqlToValidate === null) return;

    this.workspace.patchTab(this.tab.id, { isAnalyzing: true, error: null });
    try {
      const report = await this.api.analyzeSqlOnline(
        this.tab.id,
        this.connection.id,
        sqlToValidate,
      );
      this.workspace.patchTab(this.tab.id, { isAnalyzing: false, analysis: report });
      this.applyDiagnostics(report.diagnostics);
      this.selectedBottomTab.set(
        report.diagnostics.length > 0 ? 1 : report.plan_text ? 2 : 1,
      );
    } catch (err) {
      this.workspace.patchTab(this.tab.id, { isAnalyzing: false, error: String(err) });
    }
  }

  async onChangePage(nextOffset: number): Promise<void> {
    if (!this.tab.resultPage) return;
    this.loadingPage.set(true);
    try {
      const next = await this.api.fetchResultPage(
        this.tab.id,
        this.tab.resultPage.execution_id,
        nextOffset,
        this.tab.resultPage.limit,
      );
      this.workspace.patchTab(this.tab.id, { resultPage: next });
    } catch (err) {
      this.workspace.patchTab(this.tab.id, { error: String(err) });
    } finally {
      this.loadingPage.set(false);
    }
  }

  async toggleTablesDrawer(): Promise<void> {
    if (this.sideDrawer() === "tables") {
      this.sideDrawer.set("none");
      return;
    }
    this.sideDrawer.set("tables");
    this.loadingTables.set(true);
    try {
      const list = await this.api.listTables(this.connection.id);
      this.drawerTables.set(list);
    } catch (err) {
      this.workspace.patchTab(this.tab.id, { error: String(err) });
    } finally {
      this.loadingTables.set(false);
    }
  }

  async toggleHistoryDrawer(): Promise<void> {
    if (this.sideDrawer() === "history") {
      this.sideDrawer.set("none");
      return;
    }
    this.sideDrawer.set("history");
    try {
      const list = await this.api.listQueryHistory(this.connection.id, 40);
      this.historyItems.set(list);
    } catch {
      this.historyItems.set([]);
    }
  }

  tableKey(t: TableSummary): string {
    return t.schema ? `${t.schema}.${t.name}` : t.name;
  }

  async selectDrawerTable(t: TableSummary): Promise<void> {
    const key = this.tableKey(t);
    this.selectedDrawerTable.set(key);
    try {
      const cols = await this.api.listColumns(this.connection.id, t.schema, t.name);
      this.drawerColumns.set(cols);
    } catch {
      this.drawerColumns.set([]);
    }
  }

  replaceEditorText(sqlText: string): void {
    if (this.view) {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: sqlText },
      });
    }
    this.workspace.updateTabSql(this.tab.id, sqlText);
  }

  formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString();
  }

  startResizeEditor(event: MouseEvent): void {
    event.preventDefault();
    const container = (event.currentTarget as HTMLElement).parentElement;
    if (!container) return;
    const rect = container.getBoundingClientRect();

    const onMove = (ev: MouseEvent) => {
      const pct = ((ev.clientY - rect.top) / rect.height) * 100;
      this.editorHeightPct.set(Math.min(Math.max(Math.round(pct), 20), 75));
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }
}
