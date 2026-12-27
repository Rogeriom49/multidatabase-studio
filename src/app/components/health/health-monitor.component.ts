import {
  Component,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  SimpleChanges,
  computed,
  inject,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatDialog, MatDialogModule } from "@angular/material/dialog";
import { MatSnackBar, MatSnackBarModule } from "@angular/material/snack-bar";
import type {
  ConnectionProfile,
  HealthSnapshot,
  KillAction,
  KillAuditRecord,
  SessionInfo,
} from "../../models/db.models";
import { TauriApiService } from "../../services/tauri-api.service";
import { WorkspaceService } from "../../services/workspace.service";
import { ColumnResizer } from "../../utils/column-resizer";
import { ConfirmDangerDialogComponent } from "../dialogs/confirm-danger-dialog.component";
import { SourceViewerDialogComponent } from "../dialogs/source-viewer-dialog.component";

@Component({
  selector: "app-health-monitor",
  standalone: true,
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatTooltipModule,
    MatDialogModule,
    MatSnackBarModule,
  ],
  template: `
    <div class="health-shell">
      <!-- Cabeçalho e KPIs -->
      <div class="health-header">
        <div class="top-row">
          <div class="title-block">
            <div class="title-icon">
              <i class="fa-solid fa-heart-pulse" aria-hidden="true"></i>
            </div>
            <div>
              <div class="title-line">
                <span>Saúde & Sessões Ativas — {{ connection.name }}</span>
                @if (snapshot(); as snap) {
                  <span class="self-tag">Minha Sessão: #{{ snap.self_session_id }}</span>
                }
              </div>
              <div class="subtitle-line">
                {{
                  snapshot()?.server_version ||
                    connection.host + ':' + connection.port + '/' + connection.database_name
                }}
              </div>
            </div>
          </div>

          <div class="actions-block">
            <div class="fa-select-wrap">
              <select
                class="poll-select"
                [ngModel]="pollIntervalMs()"
                (ngModelChange)="onPollIntervalChange($event)"
              >
                <option [ngValue]="0">Polling: Manual</option>
                <option [ngValue]="3000">Auto: 3s</option>
                <option [ngValue]="5000">Auto: 5s</option>
                <option [ngValue]="10000">Auto: 10s</option>
                <option [ngValue]="30000">Auto: 30s</option>
              </select>
              <i class="fa-solid fa-chevron-down select-chevron" aria-hidden="true"></i>
            </div>

            <button mat-stroked-button [disabled]="loading()" (click)="fetchSnapshot()">
              <i class="fa-solid fa-arrows-rotate" [class.fa-spin]="loading()" aria-hidden="true"></i>
              Atualizar
            </button>

            <button
              mat-stroked-button
              [class.active-toggle]="showAudit()"
              (click)="toggleAuditView()"
            >
              <i
                class="fa-solid"
                [class.fa-server]="showAudit()"
                [class.fa-list-check]="!showAudit()"
                aria-hidden="true"
              ></i>
              {{ showAudit() ? 'Ver Sessões' : 'Auditoria de Kills' }}
            </button>
          </div>
        </div>

        <!-- Faixa compacta de métricas (sem caixas pesadas) -->
        <div class="metrics-strip">
          <div class="metric-item">
            <span class="m-label">Conexões</span>
            <span class="m-val">{{ snapshot()?.total_count ?? '—' }}</span>
          </div>
          <span class="m-div"></span>
          <div class="metric-item">
            <span class="m-label">Ativas</span>
            <span class="m-val success">{{ snapshot()?.active_count ?? '—' }}</span>
          </div>
          <span class="m-div"></span>
          <div class="metric-item">
            <span class="m-label">Latência</span>
            <span class="m-val accent">
              {{ snapshot() ? snapshot()!.latency_ms + ' ms' : '—' }}
            </span>
          </div>
          <span class="m-div"></span>
          <div class="metric-item">
            <span class="m-label">Atualizado</span>
            <span class="m-val muted">
              {{ snapshot() ? formatTime(snapshot()!.fetched_at) : '—' }}
            </span>
          </div>
          @if (snapshot()?.capabilities?.monitor_notes; as notes) {
            <span class="m-note" [matTooltip]="notes">
              <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
              <span>{{ notes }}</span>
            </span>
          }
        </div>

        @if (
          connection.extra_options.firebird_classic_mode &&
          pollIntervalMs() > 0 &&
          pollIntervalMs() < 5000
        ) {
          <div class="warn-bar">
            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
            <span>
              Firebird Classic marcado: recomenda-se polling de 5s ou superior para evitar contenção
              no Lock Manager.
            </span>
          </div>
        }
      </div>

      @if (error()) {
        <div class="err-banner">{{ error() }}</div>
      }

      @if (showAudit()) {
        <!-- AUDITORIA DE KILLS -->
        <div class="sub-toolbar">
          <span class="muted">{{ auditLogs().length }} registro(s) de auditoria de Kill</span>
          <button
            type="button"
            class="expand-btn"
            (click)="toggleExpandAuditCols()"
          >
            <i
              class="fa-solid"
              [class.fa-compress]="auditResizer.isExpandedAll()"
              [class.fa-arrows-left-right]="!auditResizer.isExpandedAll()"
              aria-hidden="true"
            ></i>
            {{ auditResizer.isExpandedAll() ? 'Compactar Colunas' : 'Expandir Colunas' }}
          </button>
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                @for (label of auditHeaders; track label) {
                  <th [style.width.px]="auditResizer.widths()[$index]">
                    <span class="th-label">{{ label }}</span>
                    <div
                      class="col-resize-handle"
                      title="Arraste para redimensionar ou dê duplo clique para ajustar ao texto"
                      (mousedown)="auditResizer.startResize($index, $event)"
                      (dblclick)="auditResizer.autoFitColumn($index, getAuditSamples($index))"
                    ></div>
                  </th>
                }
              </tr>
            </thead>
            <tbody>
              @for (log of auditLogs(); track log.id) {
                <tr>
                  <td class="mono muted">{{ formatDateTime(log.executed_at) }}</td>
                  <td class="mono warn">{{ log.action_type }}</td>
                  <td class="mono">#{{ log.target_session_id }}</td>
                  <td>{{ log.target_user || '—' }}</td>
                  <td [title]="log.result">{{ log.result }}</td>
                </tr>
              } @empty {
                <tr>
                  <td colspan="5" class="empty-td">
                    Nenhuma ação de Kill registrada para esta conexão.
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else {
        <!-- FILTROS E SESSÕES ATIVAS -->
        <div class="sub-toolbar">
          <div class="filter-left">
            <div class="search-wrap">
              <i class="fa-solid fa-magnifying-glass search-ic" aria-hidden="true"></i>
              <input
                type="text"
                [ngModel]="filterText()"
                (ngModelChange)="filterText.set($event)"
                placeholder="Filtrar por banco, usuário, IP, PID ou SQL..."
              />
            </div>

            @if (availableDatabases().length > 1) {
              <div class="fa-select-wrap">
                <select
                  class="db-filter-select"
                  [ngModel]="selectedDatabase()"
                  (ngModelChange)="selectedDatabase.set($event)"
                  title="Filtrar sessões por banco de dados"
                >
                  <option value="">Todos os bancos ({{ availableDatabases().length }})</option>
                  @for (db of availableDatabases(); track db) {
                    <option [value]="db">{{ db }}</option>
                  }
                </select>
                <i class="fa-solid fa-chevron-down select-chevron" aria-hidden="true"></i>
              </div>
            }
          </div>

          <div class="filter-right">
            <mat-checkbox [ngModel]="onlyActive()" (ngModelChange)="onlyActive.set($event)">
              Apenas ativas
            </mat-checkbox>
            <mat-checkbox [ngModel]="hideSystem()" (ngModelChange)="hideSystem.set($event)">
              Ocultar processos de sistema
            </mat-checkbox>
            <button type="button" class="expand-btn" (click)="toggleExpandSessionCols()">
              <i
                class="fa-solid"
                [class.fa-compress]="sessionResizer.isExpandedAll()"
                [class.fa-arrows-left-right]="!sessionResizer.isExpandedAll()"
                aria-hidden="true"
              ></i>
              {{ sessionResizer.isExpandedAll() ? 'Compactar Colunas' : 'Expandir Colunas' }}
            </button>
          </div>
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                @for (col of sessionHeaders; track col.label) {
                  <th
                    [style.width.px]="sessionResizer.widths()[$index]"
                    [class.align-right]="col.right"
                  >
                    <span class="th-label">{{ col.label }}</span>
                    <div
                      class="col-resize-handle"
                      title="Arraste para redimensionar ou dê duplo clique para ajustar ao texto"
                      (mousedown)="sessionResizer.startResize($index, $event)"
                      (dblclick)="sessionResizer.autoFitColumn($index, getSessionSamples($index))"
                    ></div>
                  </th>
                }
              </tr>
            </thead>
            <tbody>
              @for (s of filteredSessions(); track s.session_id + '-' + (s.statement_id || '')) {
                <tr [class.self-row]="s.is_self" [class.sys-row]="s.is_system">
                  <td class="mono">
                    <div class="sid-cell">
                      <span>#{{ s.session_id }}</span>
                      @if (s.is_self) {
                        <span class="badge-self">ESTE APP</span>
                      }
                      @if (s.is_system) {
                        <span class="badge-sys">SISTEMA</span>
                      }
                    </div>
                  </td>
                  <td>
                    <span class="state-pill" [class.active]="isRunningState(s.state)">
                      {{ s.state }}
                    </span>
                    @if (s.wait_event) {
                      <div class="wait-sub">{{ s.wait_event }}</div>
                    }
                  </td>
                  <td class="bold">{{ s.username || '—' }}</td>
                  <td class="mono" [title]="s.database_name || ''">
                    @if (s.database_name) {
                      <span class="db-pill">{{ s.database_name }}</span>
                    } @else {
                      <span class="muted">—</span>
                    }
                  </td>
                  <td
                    [title]="(s.client_addr || 'local') + (s.application_name ? ' — ' + s.application_name : '')"
                  >
                    <div class="mono small">{{ s.client_addr || 'local' }}</div>
                    @if (s.application_name) {
                      <div class="app-sub">{{ s.application_name }}</div>
                    }
                  </td>
                  <td class="mono">{{ formatDuration(s.duration_secs) }}</td>
                  <td>
                    @if (s.current_query) {
                      <button
                        type="button"
                        class="query-link"
                        matTooltip="Clique para inspecionar SQL completo"
                        (click)="inspectSessionQuery(s)"
                      >
                        <i class="fa-solid fa-terminal" aria-hidden="true"></i>
                        <span>{{ s.current_query }}</span>
                      </button>
                    } @else {
                      <span class="muted">—</span>
                    }
                  </td>
                  <td class="align-right">
                    @if (s.is_self || s.is_system) {
                      <span class="protected-pill" matTooltip="Protegida contra encerramento">
                        <i class="fa-solid fa-lock" aria-hidden="true"></i>
                        Protegida
                      </span>
                    } @else {
                      <div class="action-btns">
                        @if (snapshot()?.capabilities?.supports_cancel_query) {
                          <button
                            type="button"
                            class="btn-cancel"
                            [disabled]="!s.can_cancel_query"
                            matTooltip="Cancela apenas a query em andamento"
                            (click)="promptKill(s, 'cancel_query')"
                          >
                            <i class="fa-solid fa-ban" aria-hidden="true"></i>
                            Cancelar
                          </button>
                        }
                        <button
                          type="button"
                          class="btn-kill"
                          [disabled]="!s.can_terminate"
                          matTooltip="Encerra a sessão forçadamente (dispara rollback)"
                          (click)="promptKill(s, 'terminate_session')"
                        >
                          <i class="fa-solid fa-power-off" aria-hidden="true"></i>
                          Kill
                        </button>
                      </div>
                    }
                  </td>
                </tr>
              } @empty {
                <tr>
                  <td colspan="8" class="empty-td">
                    {{ loading() ? 'Consultando sessões no banco...' : 'Nenhuma sessão exibida.' }}
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
  styles: [`
    .health-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      overflow: hidden;
      background: var(--app-bg);
    }

    .health-header {
      padding: 14px 16px;
      border-bottom: 1px solid var(--app-border);
      background: var(--app-surface);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .top-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .title-block {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .title-icon {
      width: 36px;
      height: 36px;
      border-radius: 10px;
      background: var(--app-success-soft);
      color: var(--app-success);
      display: flex;
      align-items: center;
      justify-content: center;

      i {
        font-size: 16px;
      }
    }

    .title-line {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 14px;
      font-weight: 600;
      color: var(--app-text);
    }

    .self-tag {
      padding: 2px 8px;
      border-radius: 5px;
      background: var(--app-accent-soft);
      color: var(--app-accent);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 10px;
    }

    .subtitle-line {
      font-size: 11px;
      color: var(--app-text-muted);
    }

    .actions-block {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .poll-select {
      height: 36px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-code-bg);
      color: var(--app-text);
      font-size: 12px;
      outline: none;
    }

    .active-toggle {
      border-color: var(--app-accent) !important;
      background: var(--app-accent-soft) !important;
      color: var(--app-accent) !important;
    }

    .metrics-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 14px;
      padding: 8px 12px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-bg);
      font-variant-numeric: tabular-nums;
    }

    .metric-item {
      display: inline-flex;
      align-items: baseline;
      gap: 7px;

      .m-label {
        font-size: 11px;
        color: var(--app-text-subtle);
      }

      .m-val {
        font-size: 14px;
        font-weight: 600;
        color: var(--app-text);

        &.success { color: var(--app-success); }
        &.accent { color: var(--app-accent); }
        &.muted { font-size: 12px; font-weight: 500; color: var(--app-text-muted); }
      }
    }

    .m-div {
      width: 1px;
      height: 16px;
      background: var(--app-border-strong);
    }

    .m-note {
      margin-left: auto;
      max-width: 440px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--app-text-subtle);

      i {
        font-size: 12px;
        flex-shrink: 0;
      }

      span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    .warn-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 6px;
      font-size: 11px;
      background: var(--app-warn-soft);
      color: var(--app-warn);

      i {
        font-size: 12.5px;
        flex-shrink: 0;
      }
    }

    .err-banner {
      margin: 10px 16px 0;
      padding: 8px 12px;
      border-radius: 8px;
      background: var(--app-danger-soft);
      color: var(--app-danger);
      font-size: 12px;
    }

    .sub-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 16px;
      border-bottom: 1px solid var(--app-border);
      font-size: 12px;
    }

    .search-wrap {
      display: flex;
      align-items: center;
      gap: 7px;
      width: 280px;
      padding: 5px 10px;
      border-radius: 8px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface);

      .search-ic {
        font-size: 12px;
        color: var(--app-text-subtle);
      }

      input {
        flex: 1;
        border: none;
        background: transparent;
        color: var(--app-text);
        font-size: 12px;
        outline: none;
      }
    }

    .filter-left {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .db-filter-select {
      height: 30px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface);
      color: var(--app-text);
      font-size: 11.5px;
      outline: none;
    }

    .db-pill {
      display: inline-block;
      padding: 1px 7px;
      border-radius: 5px;
      background: var(--app-surface-2);
      color: var(--app-accent);
      font-size: 11px;
    }

    .filter-right {
      display: flex;
      align-items: center;
      gap: 14px;
    }

    .expand-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface-2);
      color: var(--app-text);
      font-size: 11px;
      cursor: pointer;

      i {
        font-size: 11.5px;
      }

      &:hover {
        border-color: var(--app-accent);
        color: var(--app-accent);
      }
    }

    .table-wrap {
      flex: 1;
      min-height: 0;
      overflow: auto;
    }

    .data-table {
      width: max-content;
      min-width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
      text-align: left;
      font-size: 12px;

      thead {
        position: sticky;
        top: 0;
        z-index: 5;
        background: var(--app-surface);
      }

      th {
        position: relative;
        padding: 8px 12px;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        color: var(--app-text-muted);
        border-bottom: 1px solid var(--app-border-strong);
        border-right: 1px solid var(--app-border);
        user-select: none;

        .th-label {
          display: block;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      }

      td {
        padding: 8px 12px;
        border-bottom: 1px solid var(--app-border);
        border-right: 1px solid var(--app-border);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        vertical-align: middle;
      }

      tbody tr:hover {
        background: var(--app-surface-hover);
      }

      tbody tr.self-row {
        background: var(--app-accent-soft);
      }

      tbody tr.sys-row {
        opacity: 0.72;
      }
    }

    .align-right { text-align: right; }
    .mono { font-family: 'JetBrains Mono', Consolas, monospace; }
    .small { font-size: 11px; }
    .bold { font-weight: 600; }
    .muted { color: var(--app-text-muted); }
    .warn { color: var(--app-warn); }

    .sid-cell {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .badge-self {
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--app-accent-soft);
      color: var(--app-accent);
      font-size: 9px;
      font-weight: 700;
    }

    .badge-sys {
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--app-surface-2);
      color: var(--app-text-muted);
      font-size: 9px;
      font-weight: 700;
    }

    .state-pill {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      background: var(--app-surface-2);
      color: var(--app-text-muted);

      &.active {
        background: var(--app-success-soft);
        color: var(--app-success);
      }
    }

    .wait-sub {
      font-size: 10px;
      color: var(--app-warn);
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .app-sub {
      font-size: 10px;
      color: var(--app-text-subtle);
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .query-link {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 6px;
      border: none;
      background: transparent;
      color: var(--app-text);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 11px;
      cursor: pointer;
      text-align: left;
      padding: 0;

      i {
        font-size: 11.5px;
        color: var(--app-text-subtle);
        flex-shrink: 0;
      }

      span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      &:hover {
        color: var(--app-accent);
      }
    }

    .protected-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 6px;
      background: var(--app-surface-2);
      color: var(--app-text-muted);
      font-size: 10.5px;

      i {
        font-size: 10.5px;
      }
    }

    .action-btns {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .btn-cancel,
    .btn-kill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 9px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;

      i {
        font-size: 11px;
      }

      &:disabled {
        opacity: 0.35;
        cursor: default;
      }
    }

    .btn-cancel {
      border: 1px solid var(--app-warn);
      background: var(--app-warn-soft);
      color: var(--app-warn);
    }

    .btn-kill {
      border: 1px solid var(--app-danger);
      background: var(--app-danger-soft);
      color: var(--app-danger);
    }

    .empty-td {
      text-align: center;
      padding: 36px 12px !important;
      color: var(--app-text-subtle);
    }
  `],
})
export class HealthMonitorComponent implements OnInit, OnChanges, OnDestroy {
  @Input({ required: true }) connection!: ConnectionProfile;

  private readonly api = inject(TauriApiService);
  private readonly workspace = inject(WorkspaceService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);

  readonly sessionHeaders = [
    { label: "Sessão", right: false },
    { label: "Estado", right: false },
    { label: "Usuário", right: false },
    { label: "Banco", right: false },
    { label: "Origem / App", right: false },
    { label: "Tempo", right: false },
    { label: "Query Atual", right: false },
    { label: "Ações", right: true },
  ];
  readonly auditHeaders = ["Data/Hora", "Ação", "Sessão Alvo", "Usuário", "Resultado"];

  readonly sessionResizer = new ColumnResizer([140, 105, 115, 145, 240, 80, 350, 170], 75, 960);
  readonly auditResizer = new ColumnResizer([170, 140, 110, 140, 420], 80, 960);

  readonly snapshot = signal<HealthSnapshot | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly pollIntervalMs = signal(3000);
  readonly filterText = signal("");
  readonly selectedDatabase = signal("");
  readonly hideSystem = signal(true);
  readonly onlyActive = signal(false);
  readonly showAudit = signal(false);
  readonly auditLogs = signal<KillAuditRecord[]>([]);

  readonly availableDatabases = computed(() => {
    const snap = this.snapshot();
    if (!snap) return [];
    const set = new Set<string>();
    for (const s of snap.sessions) {
      if (s.database_name) set.add(s.database_name);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  });

  readonly filteredSessions = computed(() => {
    const snap = this.snapshot();
    if (!snap) return [];
    const q = this.filterText().trim().toLowerCase();
    const dbFilter = this.selectedDatabase();
    return snap.sessions.filter((s) => {
      if (this.hideSystem() && s.is_system) return false;
      if (this.onlyActive() && !this.isRunningState(s.state)) return false;
      if (dbFilter && s.database_name !== dbFilter) return false;
      if (!q) return true;
      return (
        s.session_id.toLowerCase().includes(q) ||
        s.username.toLowerCase().includes(q) ||
        (s.database_name ?? "").toLowerCase().includes(q) ||
        (s.client_addr ?? "").toLowerCase().includes(q) ||
        (s.current_query ?? "").toLowerCase().includes(q) ||
        (s.application_name ?? "").toLowerCase().includes(q)
      );
    });
  });

  private pollTimer: number | undefined;
  private inFlight = false;
  private destroyed = false;

  ngOnInit(): void {
    this.pollIntervalMs.set(this.connection.extra_options.firebird_classic_mode ? 5000 : 3000);
    this.restartPolling();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["connection"] && !changes["connection"].firstChange) {
      this.snapshot.set(null);
      this.pollIntervalMs.set(this.connection.extra_options.firebird_classic_mode ? 5000 : 3000);
      this.restartPolling();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.clearPollTimer();
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== undefined) {
      window.clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private restartPolling(): void {
    this.clearPollTimer();
    const tick = async () => {
      await this.fetchSnapshot();
      if (!this.destroyed && this.pollIntervalMs() > 0) {
        this.pollTimer = window.setTimeout(tick, this.pollIntervalMs());
      }
    };
    void tick();
  }

  onPollIntervalChange(ms: number): void {
    this.pollIntervalMs.set(Number(ms));
    this.restartPolling();
  }

  async fetchSnapshot(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    this.loading.set(true);
    try {
      const data = await this.api.fetchHealthSnapshot(this.connection.id);
      this.workspace.markConnected(this.connection.id);
      this.snapshot.set(data);
      this.error.set(null);
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.inFlight = false;
      this.loading.set(false);
    }
  }

  async toggleAuditView(): Promise<void> {
    const next = !this.showAudit();
    this.showAudit.set(next);
    if (next) {
      await this.loadAudit();
    }
  }

  private async loadAudit(): Promise<void> {
    try {
      const list = await this.api.listKillAudit(this.connection.id, 50);
      this.auditLogs.set(list);
    } catch {
      this.auditLogs.set([]);
    }
  }

  isRunningState(state: string): boolean {
    return ["active", "running", "executing", "query"].includes(state.toLowerCase());
  }

  formatDuration(secs: number | null): string {
    if (secs === null || secs < 0) return "—";
    if (secs < 60) return `${secs}s`;
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    if (m < 60) return `${m}m ${s}s`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }

  formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString();
  }

  formatDateTime(iso: string): string {
    return new Date(iso).toLocaleString();
  }

  getSessionSamples(colIdx: number): string[] {
    const out = [this.sessionHeaders[colIdx].label];
    for (const s of this.filteredSessions()) {
      if (colIdx === 0) out.push(`#${s.session_id}${s.is_self ? " ESTE APP" : ""}`);
      else if (colIdx === 1) out.push(s.wait_event ? `${s.state} ${s.wait_event}` : s.state);
      else if (colIdx === 2) out.push(s.username || "—");
      else if (colIdx === 3) out.push(s.database_name || "—");
      else if (colIdx === 4) {
        out.push(s.client_addr || "local");
        if (s.application_name) out.push(s.application_name);
      } else if (colIdx === 5) out.push(this.formatDuration(s.duration_secs));
      else if (colIdx === 6) out.push(s.current_query || "—");
      else if (colIdx === 7) out.push("Cancelar Kill");
    }
    return out;
  }

  getAuditSamples(colIdx: number): string[] {
    const out = [this.auditHeaders[colIdx]];
    for (const log of this.auditLogs()) {
      if (colIdx === 0) out.push(this.formatDateTime(log.executed_at));
      else if (colIdx === 1) out.push(log.action_type);
      else if (colIdx === 2) out.push(`#${log.target_session_id}`);
      else if (colIdx === 3) out.push(log.target_user ?? "—");
      else if (colIdx === 4) out.push(log.result);
    }
    return out;
  }

  toggleExpandSessionCols(): void {
    this.sessionResizer.toggleExpandAll(
      this.sessionHeaders.map((_, i) => this.getSessionSamples(i)),
    );
  }

  toggleExpandAuditCols(): void {
    this.auditResizer.toggleExpandAll(this.auditHeaders.map((_, i) => this.getAuditSamples(i)));
  }

  inspectSessionQuery(s: SessionInfo): void {
    if (!s.current_query) return;
    this.dialog.open(SourceViewerDialogComponent, {
      width: "720px",
      maxWidth: "92vw",
      data: {
        title: `SQL da Sessão #${s.session_id} (${s.username})`,
        subtitle: `${s.client_addr || "local"} • ${s.state}`,
        content: s.current_query,
        allowOpenInEditor: false,
      },
    });
  }

  promptKill(session: SessionInfo, action: KillAction): void {
    const ref = this.dialog.open(ConfirmDangerDialogComponent, {
      width: "540px",
      data: {
        title:
          action === "cancel_query"
            ? "Confirmar Cancelamento de Query"
            : "Confirmar Encerramento Forçado (Kill Session)",
        details: [
          { label: "Sessão", value: `#${session.session_id}` },
          { label: "Usuário", value: session.username || "—" },
          { label: "Origem", value: session.client_addr || "local" },
          { label: "Duração", value: this.formatDuration(session.duration_secs) },
        ],
        codePreview: session.current_query ?? undefined,
        warningNote:
          "Aviso sobre transações: Encerrar uma sessão com escrita em andamento não corrompe bancos ACID, mas aciona rollback automático, podendo elevar temporariamente I/O e locks até a reversão concluir. Esta ação será gravada na auditoria local.",
        confirmLabel:
          action === "cancel_query" ? "Confirmar Cancelamento" : "Confirmar Kill",
      },
    });

    ref.afterClosed().subscribe(async (confirmed) => {
      if (!confirmed) return;
      try {
        const msg = await this.api.killDatabaseSession(this.connection.id, {
          session_id: session.session_id,
          statement_id: session.statement_id,
          action,
          target_user: session.username,
          target_query: session.current_query,
        });
        this.snackBar.open(msg, "OK", { duration: 3500 });
        await this.fetchSnapshot();
        if (this.showAudit()) await this.loadAudit();
      } catch (err) {
        this.error.set(String(err));
      }
    });
  }
}
