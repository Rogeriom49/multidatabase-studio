import { Component, Input, OnInit, computed, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatDialog, MatDialogModule } from "@angular/material/dialog";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import type {
  ColumnSchema,
  ConnectionProfile,
  ProcedureSummary,
  TableDependency,
  TableSummary,
  TriggerSummary,
} from "../../models/db.models";
import { TauriApiService } from "../../services/tauri-api.service";
import { WorkspaceService } from "../../services/workspace.service";
import { SourceViewerDialogComponent } from "../dialogs/source-viewer-dialog.component";

interface TableDetailsCache {
  loading: boolean;
  error: string | null;
  columns: ColumnSchema[];
  triggers: TriggerSummary[];
  dependencies: TableDependency[];
}

@Component({
  selector: "app-connection-explorer",
  standalone: true,
  imports: [
    FormsModule,
    MatButtonModule,
    MatTooltipModule,
    MatDialogModule,
    MatProgressSpinnerModule,
  ],
  template: `
    <div class="explorer" [style.padding-left.px]="baseIndent">
      <div class="explorer-header">
        <span>OBJETOS DO BANCO</span>
        <button
          type="button"
          class="mini-icon-btn"
          matTooltip="Recarregar tabelas, procedures e triggers"
          (click)="loadRoot()"
        >
          <i class="fa-solid fa-arrows-rotate" [class.fa-spin]="loadingRoot()" aria-hidden="true"></i>
        </button>
      </div>

      @if (rootError()) {
        <div class="err-msg">{{ rootError() }}</div>
      }

      @if (loadingRoot() && tables().length === 0) {
        <div class="loading-row">
          <mat-spinner diameter="14"></mat-spinner>
          <span>Carregando objetos...</span>
        </div>
      } @else {
        <!-- TABELAS / VIEWS -->
        <button type="button" class="section-row" (click)="tablesOpen.set(!tablesOpen())">
          <i
            class="fa-solid chev"
            [class.fa-chevron-down]="tablesOpen()"
            [class.fa-chevron-right]="!tablesOpen()"
            aria-hidden="true"
          ></i>
          <i class="fa-solid fa-table sec-icon sky" aria-hidden="true"></i>
          <span>Tabelas / Views</span>
          <span class="count-pill">{{ tables().length }}</span>
        </button>

        @if (tablesOpen()) {
          <div class="section-content">
            @if (tables().length > 8) {
              <input
                type="text"
                class="filter-input"
                [ngModel]="tableFilter()"
                (ngModelChange)="tableFilter.set($event)"
                placeholder="Filtrar tabelas..."
              />
            }

            @for (t of filteredTables(); track tableKey(t)) {
              <div class="table-item">
                <div class="table-row">
                  <button
                    type="button"
                    class="table-toggle"
                    [title]="tableKey(t)"
                    (click)="toggleTable(t)"
                  >
                    <i
                      class="fa-solid chev"
                      [class.fa-chevron-down]="expandedTables()[tableKey(t)]"
                      [class.fa-chevron-right]="!expandedTables()[tableKey(t)]"
                      aria-hidden="true"
                    ></i>
                    <i class="fa-solid fa-table-cells obj-icon" aria-hidden="true"></i>
                    <span class="mono-truncate">{{ tableKey(t) }}</span>
                  </button>
                  <button
                    type="button"
                    class="quick-play"
                    matTooltip="Abrir SELECT nesta tabela"
                    (click)="openSelectForTable(t)"
                  >
                    <i class="fa-solid fa-play" aria-hidden="true"></i>
                  </button>
                </div>

                @if (expandedTables()[tableKey(t)]) {
                  @let detail = tableDetails()[tableKey(t)];
                  <div class="table-sub">
                    @if (detail?.loading) {
                      <div class="loading-row">
                        <mat-spinner diameter="12"></mat-spinner>
                        <span>Carregando...</span>
                      </div>
                    } @else if (detail?.error) {
                      <div class="err-msg">{{ detail?.error }}</div>
                    } @else {
                      <!-- CAMPOS -->
                      <button
                        type="button"
                        class="sub-header"
                        (click)="toggleSub(tableKey(t) + ':cols')"
                      >
                        <i
                          class="fa-solid chev-sm"
                          [class.fa-chevron-down]="expandedSub()[tableKey(t) + ':cols']"
                          [class.fa-chevron-right]="!expandedSub()[tableKey(t) + ':cols']"
                          aria-hidden="true"
                        ></i>
                        <i class="fa-solid fa-table-columns sub-icon sky" aria-hidden="true"></i>
                        <span>Campos ({{ detail?.columns?.length ?? 0 }})</span>
                      </button>

                      @if (expandedSub()[tableKey(t) + ':cols']) {
                        <div class="sub-list">
                          @for (col of detail?.columns ?? []; track col.name) {
                            <div
                              class="col-row"
                              [title]="col.name + ' (' + col.data_type + ') ' + (col.nullable ? 'NULL' : 'NOT NULL')"
                            >
                              <span class="col-name">
                                @if (col.is_primary_key) {
                                  <i class="fa-solid fa-key pk-icon" aria-hidden="true"></i>
                                }
                                <span class="mono-truncate">{{ col.name }}</span>
                              </span>
                              <span class="col-type">
                                {{ col.data_type }}{{ !col.nullable ? '*' : '' }}
                              </span>
                            </div>
                          }
                        </div>
                      }

                      <!-- TRIGGERS DA TABELA -->
                      <button
                        type="button"
                        class="sub-header"
                        (click)="toggleSub(tableKey(t) + ':trigs')"
                      >
                        <i
                          class="fa-solid chev-sm"
                          [class.fa-chevron-down]="expandedSub()[tableKey(t) + ':trigs']"
                          [class.fa-chevron-right]="!expandedSub()[tableKey(t) + ':trigs']"
                          aria-hidden="true"
                        ></i>
                        <i class="fa-solid fa-bolt sub-icon warn" aria-hidden="true"></i>
                        <span>Triggers ({{ detail?.triggers?.length ?? 0 }})</span>
                      </button>

                      @if (expandedSub()[tableKey(t) + ':trigs']) {
                        <div class="sub-list">
                          @for (tr of detail?.triggers ?? []; track tr.name) {
                            <button type="button" class="leaf-btn" (click)="openTriggerSource(tr)">
                              <span class="mono-truncate">{{ tr.name }}</span>
                              <span class="status-tag" [class.on]="tr.is_active">
                                {{ tr.is_active ? 'ON' : 'OFF' }}
                              </span>
                            </button>
                          } @empty {
                            <div class="empty-note">Nenhuma trigger</div>
                          }
                        </div>
                      }

                      <!-- DEPENDÊNCIAS -->
                      <button
                        type="button"
                        class="sub-header"
                        (click)="toggleSub(tableKey(t) + ':deps')"
                      >
                        <i
                          class="fa-solid chev-sm"
                          [class.fa-chevron-down]="expandedSub()[tableKey(t) + ':deps']"
                          [class.fa-chevron-right]="!expandedSub()[tableKey(t) + ':deps']"
                          aria-hidden="true"
                        ></i>
                        <i class="fa-solid fa-diagram-project sub-icon purple" aria-hidden="true"></i>
                        <span>Dependências ({{ detail?.dependencies?.length ?? 0 }})</span>
                      </button>

                      @if (expandedSub()[tableKey(t) + ':deps']) {
                        <div class="sub-list">
                          @for (dep of detail?.dependencies ?? []; track $index) {
                            <div class="dep-card" [title]="dep.object_name + ' — ' + dep.detail">
                              <div class="dep-top">
                                <i
                                  class="fa-solid dep-arrow"
                                  [class.out]="dep.direction === 'references'"
                                  [class.fa-arrow-right]="dep.direction === 'references'"
                                  [class.fa-arrow-left]="dep.direction !== 'references'"
                                  aria-hidden="true"
                                ></i>
                                <span class="mono-truncate">{{ dep.object_name }}</span>
                              </div>
                              <div class="dep-meta">
                                {{ dep.direction === 'references' ? 'Usa' : 'Usada por' }} •
                                {{ dep.object_type }}
                              </div>
                            </div>
                          } @empty {
                            <div class="empty-note">Nenhuma dependência</div>
                          }
                        </div>
                      }
                    }
                  </div>
                }
              </div>
            }
          </div>
        }

        <!-- STORED PROCEDURES (carregamento lazy para boa performance em WAN) -->
        <button type="button" class="section-row" (click)="toggleProcedures()">
          <i
            class="fa-solid chev"
            [class.fa-chevron-down]="procsOpen()"
            [class.fa-chevron-right]="!procsOpen()"
            aria-hidden="true"
          ></i>
          <i class="fa-solid fa-code sec-icon success" aria-hidden="true"></i>
          <span>Stored Procedures</span>
          <span class="count-pill">
            {{ procsLoaded() ? procedures().length : '…' }}
          </span>
        </button>

        @if (procsOpen()) {
          <div class="section-content">
            @if (loadingProcs()) {
              <div class="loading-row">
                <mat-spinner diameter="12"></mat-spinner>
                <span>Carregando procedures...</span>
              </div>
            } @else {
              @for (p of procedures(); track (p.schema ?? '') + '.' + p.name) {
                <button type="button" class="leaf-btn padded" (click)="openProcSource(p)">
                  <span class="mono-truncate">{{ p.schema ? p.schema + '.' + p.name : p.name }}</span>
                  <span class="col-type">{{ p.routine_type }}</span>
                </button>
              } @empty {
                <div class="empty-note padded">Nenhuma procedure encontrada</div>
              }
            }
          </div>
        }

        <!-- TRIGGERS GERAIS (carregamento lazy para boa performance em WAN) -->
        <button type="button" class="section-row" (click)="toggleTriggers()">
          <i
            class="fa-solid chev"
            [class.fa-chevron-down]="triggersOpen()"
            [class.fa-chevron-right]="!triggersOpen()"
            aria-hidden="true"
          ></i>
          <i class="fa-solid fa-bolt sec-icon warn" aria-hidden="true"></i>
          <span>Triggers</span>
          <span class="count-pill">
            {{ triggersLoaded() ? triggers().length : '…' }}
          </span>
        </button>

        @if (triggersOpen()) {
          <div class="section-content">
            @if (loadingTriggers()) {
              <div class="loading-row">
                <mat-spinner diameter="12"></mat-spinner>
                <span>Carregando triggers...</span>
              </div>
            } @else {
              @for (tr of triggers(); track tr.table_name + '.' + tr.name) {
                <button type="button" class="leaf-btn padded" (click)="openTriggerSource(tr)">
                  <div class="trig-meta">
                    <div class="mono-truncate">{{ tr.name }}</div>
                    <div class="trig-sub">{{ tr.table_name }} • {{ tr.timing_event }}</div>
                  </div>
                  <span class="status-tag" [class.on]="tr.is_active">
                    {{ tr.is_active ? 'ON' : 'OFF' }}
                  </span>
                </button>
              } @empty {
                <div class="empty-note padded">Nenhuma trigger encontrada</div>
              }
            }
          </div>
        }
      }
    </div>
  `,
  styles: [`
    .explorer {
      padding-right: 8px;
      padding-bottom: 6px;
      user-select: none;
    }

    .explorer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10px;
      letter-spacing: 0.05em;
      color: var(--app-text-subtle);
      padding: 4px 0;
    }

    .mini-icon-btn {
      width: 22px;
      height: 22px;
      padding: 0;
      border: none;
      background: transparent;
      color: var(--app-text-muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 4px;

      i {
        font-size: 11px;
      }

      &:hover {
        background: var(--app-surface-hover);
        color: var(--app-accent);
      }
    }

    .err-msg {
      padding: 6px;
      border-radius: 6px;
      background: var(--app-danger-soft);
      color: var(--app-danger);
      font-size: 10px;
      margin-bottom: 4px;
    }

    .loading-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 0;
      font-size: 11px;
      color: var(--app-text-muted);
    }

    .section-row {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 4px 4px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--app-text);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      text-align: left;

      &:hover {
        background: var(--app-surface-hover);
      }
    }

    .chev {
      font-size: 9.5px;
      width: 12px;
      color: var(--app-text-subtle);
      flex-shrink: 0;
    }

    .chev-sm {
      font-size: 8.5px;
      width: 11px;
      color: var(--app-text-subtle);
      flex-shrink: 0;
    }

    .sec-icon {
      font-size: 12px;
      width: 14px;
      flex-shrink: 0;
    }

    .sky { color: var(--app-accent); }
    .success { color: var(--app-success); }
    .warn { color: var(--app-warn); }
    .purple { color: var(--app-purple); }

    .count-pill {
      margin-left: auto;
      padding: 0 6px;
      border-radius: 999px;
      background: var(--app-surface-2);
      color: var(--app-text-muted);
      font-size: 10px;
    }

    .section-content {
      padding-left: 10px;
    }

    .filter-input {
      width: 100%;
      margin: 4px 0;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-code-bg);
      color: var(--app-text);
      font-size: 11px;
      outline: none;

      &:focus {
        border-color: var(--app-accent);
      }
    }

    .table-row {
      display: flex;
      align-items: center;
      border-radius: 5px;

      &:hover {
        background: var(--app-surface-hover);

        .quick-play {
          opacity: 1;
        }
      }
    }

    .table-toggle {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 3px 4px;
      border: none;
      background: transparent;
      color: var(--app-text);
      font-size: 11px;
      cursor: pointer;
      text-align: left;
    }

    .obj-icon {
      font-size: 11px;
      width: 13px;
      color: var(--app-text-muted);
      flex-shrink: 0;
    }

    .quick-play {
      opacity: 0;
      width: 20px;
      height: 20px;
      padding: 0;
      border: none;
      background: transparent;
      color: var(--app-success);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 4px;

      i {
        font-size: 10px;
      }
    }

    .table-sub {
      margin-left: 12px;
      padding-left: 8px;
      border-left: 1px solid var(--app-border-strong);
    }

    .sub-header {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 2px 0;
      border: none;
      background: transparent;
      color: var(--app-text-muted);
      font-size: 10.5px;
      font-weight: 500;
      cursor: pointer;
      text-align: left;

      &:hover {
        color: var(--app-text);
      }
    }

    .sub-icon {
      font-size: 11px;
      width: 13px;
    }

    .sub-list {
      padding-left: 12px;
      padding-bottom: 3px;
    }

    .col-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 1.5px 0;
      font-size: 10.5px;
    }

    .col-name {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      min-width: 0;
      color: var(--app-text);
    }

    .pk-icon {
      font-size: 9.5px;
      width: 11px;
      color: var(--app-warn);
      flex-shrink: 0;
    }

    .col-type {
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 9.5px;
      color: var(--app-text-subtle);
      flex-shrink: 0;
    }

    .mono-truncate {
      font-family: 'JetBrains Mono', Consolas, monospace;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .leaf-btn {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 3px 5px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--app-text);
      font-size: 11px;
      cursor: pointer;
      text-align: left;

      &:hover {
        background: var(--app-surface-hover);
      }

      &.padded {
        padding-left: 8px;
      }
    }

    .trig-meta {
      min-width: 0;
      flex: 1;
    }

    .trig-sub {
      font-size: 9.5px;
      color: var(--app-text-subtle);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .status-tag {
      font-size: 9px;
      font-weight: 700;
      color: var(--app-text-subtle);

      &.on {
        color: var(--app-success);
      }
    }

    .dep-card {
      padding: 4px 6px;
      margin: 2px 0;
      border-radius: 5px;
      background: var(--app-code-bg);
      font-size: 10px;

      .dep-top {
        display: flex;
        align-items: center;
        gap: 4px;
        color: var(--app-text);
      }

      .dep-arrow {
        font-size: 10px;
        width: 12px;
        color: var(--app-purple);

        &.out {
          color: var(--app-accent);
        }
      }

      .dep-meta {
        padding-left: 16px;
        font-size: 9px;
        color: var(--app-text-subtle);
      }
    }

    .empty-note {
      font-size: 10px;
      font-style: italic;
      color: var(--app-text-subtle);
      padding: 2px 0;

      &.padded {
        padding-left: 8px;
      }
    }
  `],
})
export class ConnectionExplorerComponent implements OnInit {
  @Input({ required: true }) connection!: ConnectionProfile;
  @Input() depth = 0;

  private readonly api = inject(TauriApiService);
  private readonly workspace = inject(WorkspaceService);
  private readonly dialog = inject(MatDialog);

  readonly loadingRoot = signal(false);
  readonly rootError = signal<string | null>(null);
  readonly tables = signal<TableSummary[]>([]);
  readonly procedures = signal<ProcedureSummary[]>([]);
  readonly triggers = signal<TriggerSummary[]>([]);

  readonly tablesOpen = signal(true);
  readonly procsOpen = signal(false);
  readonly triggersOpen = signal(false);
  readonly procsLoaded = signal(false);
  readonly triggersLoaded = signal(false);
  readonly loadingProcs = signal(false);
  readonly loadingTriggers = signal(false);
  readonly tableFilter = signal("");

  readonly expandedTables = signal<Record<string, boolean>>({});
  readonly expandedSub = signal<Record<string, boolean>>({});
  readonly tableDetails = signal<Record<string, TableDetailsCache>>({});

  readonly filteredTables = computed(() => {
    const q = this.tableFilter().trim().toLowerCase();
    if (!q) return this.tables();
    return this.tables().filter(
      (t) => t.name.toLowerCase().includes(q) || (t.schema ?? "").toLowerCase().includes(q),
    );
  });

  get baseIndent(): number {
    return (this.depth + 1) * 12 + 12;
  }

  ngOnInit(): void {
    void this.loadRoot();
  }

  tableKey(t: TableSummary): string {
    return t.schema ? `${t.schema}.${t.name}` : t.name;
  }

  async loadRoot(): Promise<void> {
    this.loadingRoot.set(true);
    this.rootError.set(null);
    this.procsLoaded.set(false);
    this.triggersLoaded.set(false);
    try {
      // Em servidores remotos/WAN carrega primeiro apenas Tabelas/Views;
      // Procedures e Triggers carregam sob demanda ao expandir a seção.
      const tbls = await this.api.listTables(this.connection.id);
      this.workspace.markConnected(this.connection.id);
      this.tables.set(tbls);
      if (this.procsOpen()) void this.loadProcedures();
      if (this.triggersOpen()) void this.loadTriggers();
    } catch (err) {
      this.rootError.set(String(err));
    } finally {
      this.loadingRoot.set(false);
    }
  }

  async toggleProcedures(): Promise<void> {
    const next = !this.procsOpen();
    this.procsOpen.set(next);
    if (next && !this.procsLoaded()) {
      await this.loadProcedures();
    }
  }

  private async loadProcedures(): Promise<void> {
    this.loadingProcs.set(true);
    try {
      const procs = await this.api.listProcedures(this.connection.id);
      this.procedures.set(procs);
      this.procsLoaded.set(true);
    } catch {
      this.procedures.set([]);
    } finally {
      this.loadingProcs.set(false);
    }
  }

  async toggleTriggers(): Promise<void> {
    const next = !this.triggersOpen();
    this.triggersOpen.set(next);
    if (next && !this.triggersLoaded()) {
      await this.loadTriggers();
    }
  }

  private async loadTriggers(): Promise<void> {
    this.loadingTriggers.set(true);
    try {
      const trigs = await this.api.listTriggers(this.connection.id, null);
      this.triggers.set(trigs);
      this.triggersLoaded.set(true);
    } catch {
      this.triggers.set([]);
    } finally {
      this.loadingTriggers.set(false);
    }
  }

  async toggleTable(table: TableSummary): Promise<void> {
    const key = this.tableKey(table);
    const willOpen = !this.expandedTables()[key];
    this.expandedTables.update((m) => ({ ...m, [key]: willOpen }));

    if (willOpen && !this.tableDetails()[key]) {
      this.expandedSub.update((m) => ({ ...m, [`${key}:cols`]: true }));
      this.tableDetails.update((m) => ({
        ...m,
        [key]: { loading: true, error: null, columns: [], triggers: [], dependencies: [] },
      }));

      try {
        const [cols, trigs, deps] = await Promise.all([
          this.api.listColumns(this.connection.id, table.schema, table.name),
          this.api.listTriggers(this.connection.id, table.name).catch(() => [] as TriggerSummary[]),
          this.api
            .listTableDependencies(this.connection.id, table.schema, table.name)
            .catch(() => [] as TableDependency[]),
        ]);
        this.tableDetails.update((m) => ({
          ...m,
          [key]: { loading: false, error: null, columns: cols, triggers: trigs, dependencies: deps },
        }));
      } catch (err) {
        this.tableDetails.update((m) => ({
          ...m,
          [key]: {
            loading: false,
            error: String(err),
            columns: [],
            triggers: [],
            dependencies: [],
          },
        }));
      }
    }
  }

  toggleSub(subKey: string): void {
    this.expandedSub.update((m) => ({ ...m, [subKey]: !m[subKey] }));
  }

  openSelectForTable(table: TableSummary): void {
    const fullName = this.tableKey(table);
    const sql =
      this.connection.engine === "firebird"
        ? `SELECT FIRST 100 *\nFROM ${fullName};`
        : this.connection.engine === "mssql"
          ? `SELECT TOP 100 *\nFROM ${fullName};`
          : `SELECT *\nFROM ${fullName}\nLIMIT 100;`;
    this.workspace.openTab(this.connection, "sql", sql, `${this.connection.name} • ${table.name}`);
  }

  openProcSource(proc: ProcedureSummary): void {
    const label = proc.schema ? `${proc.schema}.${proc.name}` : proc.name;
    const source = proc.source || "-- Código-fonte indisponível ou sem permissão de leitura.";
    const ref = this.dialog.open(SourceViewerDialogComponent, {
      width: "760px",
      maxWidth: "92vw",
      data: {
        title: `${proc.routine_type}: ${label}`,
        subtitle: `${this.connection.name} (${this.connection.engine.toUpperCase()})`,
        content: source,
        allowOpenInEditor: true,
      },
    });
    ref.afterClosed().subscribe((res) => {
      if (res?.action === "open_in_editor") {
        this.workspace.openTab(this.connection, "sql", source, `${proc.routine_type}: ${label}`);
      }
    });
  }

  openTriggerSource(tr: TriggerSummary): void {
    const source = tr.source || "-- Código-fonte indisponível ou sem permissão de leitura.";
    const ref = this.dialog.open(SourceViewerDialogComponent, {
      width: "760px",
      maxWidth: "92vw",
      data: {
        title: `Trigger: ${tr.name}`,
        subtitle: `Tabela: ${tr.table_name} • ${tr.timing_event} • ${tr.is_active ? "ATIVA" : "INATIVA"}`,
        content: source,
        allowOpenInEditor: true,
      },
    });
    ref.afterClosed().subscribe((res) => {
      if (res?.action === "open_in_editor") {
        this.workspace.openTab(this.connection, "sql", source, `Trigger: ${tr.name}`);
      }
    });
  }
}
