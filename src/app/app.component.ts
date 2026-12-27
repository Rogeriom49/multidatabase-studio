import { Component, HostListener, OnInit, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatDialog, MatDialogModule } from "@angular/material/dialog";
import { ENGINE_META, type ConnectionProfile } from "./models/db.models";
import { SettingsService, matchesCombo } from "./services/settings.service";
import { WorkspaceService } from "./services/workspace.service";
import { SidebarComponent } from "./components/sidebar/sidebar.component";
import { SqlWorkspaceComponent } from "./components/editor/sql-workspace.component";
import { HealthMonitorComponent } from "./components/health/health-monitor.component";
import { ConnectionDialogComponent } from "./components/dialogs/connection-dialog.component";

@Component({
  selector: "app-root",
  standalone: true,
  imports: [
    MatButtonModule,
    MatTooltipModule,
    MatDialogModule,
    SidebarComponent,
    SqlWorkspaceComponent,
    HealthMonitorComponent,
  ],
  template: `
    <div class="app-layout">
      <app-sidebar></app-sidebar>

      <main class="main-area">
        <!-- Barra superior estilo IDE nativo: abas limpas + modo + tema discreto -->
        <header class="top-bar">
          <div class="tabs-strip">
            @for (tab of workspace.tabs(); track tab.id) {
              @let conn = workspace.getConnectionById(tab.connectionId);
              <div
                class="tab-item"
                [class.active]="tab.id === workspace.activeTabId()"
                (click)="workspace.setActiveTab(tab.id)"
              >
                @if (conn) {
                  <span class="engine-badge" [class]="engineMeta[conn.engine].badgeClass">
                    {{ engineMeta[conn.engine].short }}
                  </span>
                }
                <span class="tab-title">{{ tab.title }}</span>
                <button
                  type="button"
                  class="tab-close"
                  matTooltip="Fechar aba"
                  (click)="onCloseTab(tab.id, $event)"
                >
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
            }
            @if (workspace.activeConnection(); as activeConn) {
              <button
                type="button"
                class="new-tab-btn"
                [matTooltip]="'Novo Editor SQL em branco em ' + activeConn.name + ' (' + settings.shortcuts().new_sql_tab + ')'"
                (click)="workspace.openTab(activeConn, 'sql', '')"
              >
                <i class="fa-solid fa-plus" aria-hidden="true"></i>
              </button>
            }
          </div>

          <div class="top-right-controls">
            @if (workspace.activeTab(); as activeTab) {
              @if (workspace.activeConnection()) {
                <div class="segmented-switch">
                  <button
                    type="button"
                    [class.active]="activeTab.viewMode === 'sql'"
                    (click)="workspace.setTabViewMode(activeTab.id, 'sql')"
                  >
                    <i class="fa-solid fa-code" aria-hidden="true"></i>
                    SQL
                  </button>
                  <button
                    type="button"
                    [class.active]="activeTab.viewMode === 'health'"
                    (click)="workspace.setTabViewMode(activeTab.id, 'health')"
                  >
                    <i class="fa-solid fa-heart-pulse" aria-hidden="true"></i>
                    Monitor
                  </button>
                </div>
              }
            }
          </div>
        </header>

        <!-- Área de Trabalho -->
        <section class="content-pane">
          @if (workspace.activeTab(); as activeTab) {
            @if (workspace.activeConnection(); as activeConn) {
              @if (activeTab.viewMode === 'sql') {
                <app-sql-workspace [tab]="activeTab" [connection]="activeConn"></app-sql-workspace>
              } @else {
                <app-health-monitor [connection]="activeConn"></app-health-monitor>
              }
            }
          } @else {
            <!-- Tela inicial funcional e silenciosa (sem cards genéricos) -->
            <div class="hub-screen">
              <div class="hub-container">
                <div class="hub-header">
                  <div>
                    <h1>MultiDatabase</h1>
                    <p>Selecione uma conexão na barra lateral ou abra diretamente abaixo.</p>
                  </div>
                  <button mat-flat-button color="primary" (click)="openNewConnection()">
                    <i class="fa-solid fa-plus" aria-hidden="true"></i>
                    Nova conexão
                  </button>
                </div>

                @if (workspace.connections().length > 0) {
                  <div class="hub-section-label">Suas conexões</div>
                  <div class="quick-list">
                    @for (conn of workspace.connections(); track conn.id) {
                      @let status = workspace.getConnectionStatus(conn.id);
                      <div class="quick-row">
                        <div class="quick-main">
                          <span class="engine-badge-wrap">
                            <span class="engine-badge" [class]="engineMeta[conn.engine].badgeClass">
                              {{ engineMeta[conn.engine].short }}
                            </span>
                            <span class="hub-status-dot" [class]="status"></span>
                          </span>
                          <div class="quick-info">
                            <div class="quick-name">
                              <span>{{ conn.name }}</span>
                              <span class="env-badge" [class]="envClass(conn.environment_tag)">
                                {{ envLabel(conn.environment_tag) }}
                              </span>
                            </div>
                            <div class="quick-addr">
                              {{ conn.host }}:{{ conn.port }} · {{ conn.database_name }}
                            </div>
                          </div>
                        </div>

                        <div class="quick-actions">
                          <button
                            type="button"
                            class="ghost-action"
                            [class.connected-btn]="status === 'connected'"
                            [disabled]="status === 'connecting'"
                            (click)="toggleHubConnect(conn)"
                          >
                            @if (status === 'connecting') {
                              <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                            } @else if (status === 'connected') {
                              <i class="fa-solid fa-plug-circle-xmark" aria-hidden="true"></i>
                              Desconectar
                            } @else {
                              <i class="fa-solid fa-plug" aria-hidden="true"></i>
                              Conectar
                            }
                          </button>
                          <button
                            type="button"
                            class="ghost-action"
                            (click)="workspace.openTab(conn, 'sql', '')"
                          >
                            <i class="fa-solid fa-terminal" aria-hidden="true"></i>
                            Editor SQL
                          </button>
                          <button
                            type="button"
                            class="ghost-action"
                            (click)="workspace.openTab(conn, 'health')"
                          >
                            <i class="fa-solid fa-heart-pulse" aria-hidden="true"></i>
                            Monitor
                          </button>
                        </div>
                      </div>
                    }
                  </div>
                } @else {
                  <div class="hub-empty">
                    Nenhuma conexão cadastrada ainda. Clique em <strong>Nova conexão</strong> para
                    conectar em Firebird, PostgreSQL, MySQL ou SQL Server.
                  </div>
                }

                <div class="shortcuts-bar">
                  <span><kbd>{{ settings.shortcuts().execute_sql }}</kbd> Executar consulta</span>
                  <span><kbd>{{ settings.shortcuts().format_sql }}</kbd> Formatar SQL</span>
                  <span><kbd>{{ settings.shortcuts().trigger_autocomplete }}</kbd> Autocomplete</span>
                  <span><kbd>{{ settings.shortcuts().new_sql_tab }}</kbd> Nova aba SQL</span>
                </div>
              </div>
            </div>
          }
        </section>
      </main>
    </div>
  `,
  styles: [`
    .app-layout {
      display: flex;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      background: var(--app-bg);
      color: var(--app-text);
    }

    .main-area {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .top-bar {
      height: 40px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 0 10px 0 4px;
      border-bottom: 1px solid var(--app-border);
      background: var(--app-surface);
    }

    .tabs-strip {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: stretch;
      gap: 2px;
      overflow-x: auto;
      height: 100%;
    }

    .new-tab-btn {
      align-self: center;
      width: 26px;
      height: 26px;
      margin-left: 4px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--app-text-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      cursor: pointer;

      i {
        font-size: 11px;
      }

      &:hover {
        background: var(--app-surface-2);
        color: var(--app-accent);
      }
    }

    .tab-item {
      position: relative;
      display: flex;
      align-items: center;
      gap: 7px;
      max-width: 220px;
      flex-shrink: 0;
      padding: 0 10px;
      font-size: 12px;
      color: var(--app-text-muted);
      cursor: pointer;
      border-radius: 6px 6px 0 0;
      transition: background 0.12s ease, color 0.12s ease;

      &:hover {
        background: var(--app-surface-hover);
        color: var(--app-text);

        .tab-close {
          opacity: 1;
        }
      }

      &.active {
        background: var(--app-bg);
        color: var(--app-text);
        font-weight: 500;

        &::after {
          content: '';
          position: absolute;
          left: 8px;
          right: 8px;
          bottom: 0;
          height: 2px;
          border-radius: 2px 2px 0 0;
          background: var(--app-accent);
        }

        .tab-close {
          opacity: 0.7;
        }
      }

      .tab-title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .tab-close {
        opacity: 0;
        width: 18px;
        height: 18px;
        padding: 0;
        border: none;
        background: transparent;
        color: var(--app-text-muted);
        border-radius: 4px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;

        i {
          font-size: 11px;
        }

        &:hover {
          opacity: 1;
          background: var(--app-surface-2);
          color: var(--app-text);
        }
      }
    }

    .top-right-controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    .segmented-switch {
      display: inline-flex;
      padding: 2px;
      border-radius: 7px;
      background: var(--app-surface-2);
      border: 1px solid var(--app-border);

      button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--app-text-muted);
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.12s ease, color 0.12s ease;

        i {
          font-size: 12px;
        }

        &:hover {
          color: var(--app-text);
        }

        &.active {
          background: var(--app-surface);
          color: var(--app-text);
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
        }
      }
    }

    .content-pane {
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }

    // Hub inicial silencioso e prático
    .hub-screen {
      height: 100%;
      overflow-y: auto;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 56px 32px 32px;
    }

    .hub-container {
      width: 100%;
      max-width: 640px;
    }

    .hub-header {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 20px;
      border-bottom: 1px solid var(--app-border);

      h1 {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
        letter-spacing: -0.02em;
        color: var(--app-text);
      }

      p {
        margin: 4px 0 0;
        font-size: 12.5px;
        color: var(--app-text-muted);
      }
    }

    .hub-section-label {
      margin: 22px 0 10px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--app-text-subtle);
    }

    .quick-list {
      display: flex;
      flex-direction: column;
      border: 1px solid var(--app-border);
      border-radius: 10px;
      background: var(--app-surface);
      overflow: hidden;
    }

    .quick-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--app-border);
      transition: background 0.12s ease;

      &:last-child {
        border-bottom: none;
      }

      &:hover {
        background: var(--app-surface-hover);
      }
    }

    .quick-main {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 11px;
      color: var(--app-text);
      text-align: left;
      padding: 0;
    }

    .engine-badge-wrap {
      position: relative;
      display: inline-flex;
      flex-shrink: 0;
    }

    .hub-status-dot {
      position: absolute;
      right: -3px;
      bottom: -3px;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      border: 1.5px solid var(--app-surface);
      background: var(--app-surface-2);

      &.connected {
        background: var(--app-success);
      }

      &.connecting {
        background: var(--app-warn);
      }

      &.error {
        background: var(--app-danger);
      }

      &.disconnected {
        border-color: var(--app-text-subtle);
      }
    }

    .quick-info {
      min-width: 0;
      flex: 1;
    }

    .quick-name {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 500;
    }

    .quick-addr {
      margin-top: 2px;
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 11px;
      color: var(--app-text-subtle);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .quick-actions {
      display: flex;
      gap: 6px;
      flex-shrink: 0;
    }

    .ghost-action {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid var(--app-border-strong);
      background: transparent;
      color: var(--app-text-muted);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;

      i {
        font-size: 11px;
      }

      &:hover:not(:disabled) {
        background: var(--app-surface-2);
        color: var(--app-text);
      }

      &.connected-btn {
        border-color: var(--app-success);
        color: var(--app-success);

        &:hover:not(:disabled) {
          border-color: var(--app-danger);
          background: var(--app-danger-soft);
          color: var(--app-danger);
        }
      }
    }

    .hub-empty {
      margin-top: 20px;
      padding: 24px;
      border-radius: 10px;
      border: 1px dashed var(--app-border-strong);
      color: var(--app-text-muted);
      font-size: 12.5px;
      line-height: 1.5;
    }

    .shortcuts-bar {
      margin-top: 28px;
      display: flex;
      flex-wrap: wrap;
      gap: 14px 20px;
      font-size: 11px;
      color: var(--app-text-subtle);

      kbd {
        padding: 1px 5px;
        border-radius: 4px;
        border: 1px solid var(--app-border-strong);
        background: var(--app-surface);
        color: var(--app-text-muted);
        font-family: 'JetBrains Mono', Consolas, monospace;
        font-size: 10px;
      }
    }
  `],
})
export class AppComponent implements OnInit {
  readonly workspace = inject(WorkspaceService);
  readonly settings = inject(SettingsService);
  private readonly dialog = inject(MatDialog);
  readonly engineMeta = ENGINE_META;

  ngOnInit(): void {
    void this.workspace.loadTree();
  }

  @HostListener("window:keydown", ["$event"])
  onWindowKeyDown(event: KeyboardEvent): void {
    if (this.dialog.openDialogs.length > 0) return;
    if (matchesCombo(event, this.settings.shortcuts().new_sql_tab)) {
      const targetConn = this.workspace.activeConnection() ?? this.workspace.connections()[0];
      if (targetConn) {
        event.preventDefault();
        this.workspace.openTab(targetConn, "sql");
      }
    }
  }

  async toggleHubConnect(conn: ConnectionProfile): Promise<void> {
    if (this.workspace.getConnectionStatus(conn.id) === "connected") {
      await this.workspace.disconnectDatabase(conn.id);
    } else {
      await this.workspace.connectDatabase(conn);
    }
  }

  onCloseTab(tabId: string, event: MouseEvent): void {
    event.stopPropagation();
    void this.workspace.closeTab(tabId);
  }

  openNewConnection(): void {
    const ref = this.dialog.open(ConnectionDialogComponent, {
      width: "660px",
      maxWidth: "95vw",
      data: {
        folders: this.workspace.folders(),
        editingConnection: null as ConnectionProfile | null,
        defaultFolderId: null,
      },
    });
    ref.afterClosed().subscribe((saved) => {
      if (saved) void this.workspace.loadTree();
    });
  }

  envClass(tag: string): string {
    const lower = tag.toLowerCase();
    if (lower.includes("prod")) return "prod";
    if (lower.includes("homol") || lower.includes("stag")) return "hml";
    return "dev";
  }

  envLabel(tag: string): string {
    const lower = tag.toLowerCase();
    if (lower.includes("prod")) return "PROD";
    if (lower.includes("homol") || lower.includes("stag")) return "HML";
    return "DEV";
  }
}
