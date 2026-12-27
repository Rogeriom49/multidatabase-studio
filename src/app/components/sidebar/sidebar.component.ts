import { Component, computed, inject, signal } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatDialog, MatDialogModule } from "@angular/material/dialog";
import { MatSnackBar, MatSnackBarModule } from "@angular/material/snack-bar";
import {
  ENGINE_META,
  type ConnectionProfile,
  type FolderRecord,
} from "../../models/db.models";
import { TauriApiService } from "../../services/tauri-api.service";
import { ThemeService } from "../../services/theme.service";
import { WorkspaceService, type ConnectionStatus } from "../../services/workspace.service";
import { FolderDialogComponent } from "../dialogs/folder-dialog.component";
import { ConnectionDialogComponent } from "../dialogs/connection-dialog.component";
import { SettingsDialogComponent } from "../dialogs/settings-dialog.component";
import { ConnectionExplorerComponent } from "./connection-explorer.component";

@Component({
  selector: "app-sidebar",
  standalone: true,
  imports: [
    NgTemplateOutlet,
    FormsModule,
    MatButtonModule,
    MatTooltipModule,
    MatDialogModule,
    MatSnackBarModule,
    ConnectionExplorerComponent,
  ],
  template: `
    <aside class="sidebar" [style.width.px]="sidebarWidth()">
      <div
        class="sidebar-resizer"
        title="Arraste para redimensionar a barra lateral"
        (mousedown)="startResizeSidebar($event)"
      ></div>

      <!-- Cabeçalho limpo estilo workstation nativa -->
      <div class="brand-header">
        <div class="brand-left">
          <span class="brand-title">Conexões</span>
          <span class="conn-count">{{ workspace.connections().length }}</span>
        </div>
        <div class="header-actions">
          <button
            type="button"
            class="hdr-icon-btn"
            matTooltip="Nova pasta / agrupamento"
            (click)="openFolderDialog(null, null)"
          >
            <i class="fa-solid fa-folder-plus" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="hdr-icon-btn primary"
            matTooltip="Nova conexão"
            (click)="openConnectionDialog(null, null)"
          >
            <i class="fa-solid fa-plus" aria-hidden="true"></i>
          </button>
        </div>
      </div>

      <!-- Busca discreta -->
      <div class="controls">
        <div class="search-wrap">
          <i class="fa-solid fa-magnifying-glass search-ic" aria-hidden="true"></i>
          <input
            type="text"
            [ngModel]="search()"
            (ngModelChange)="search.set($event)"
            placeholder="Buscar conexão, host..."
          />
        </div>
      </div>

      <!-- Árvore hierárquica -->
      <div class="tree-scroll">
        @if (workspace.folders().length === 0 && workspace.connections().length === 0) {
          <div class="empty-state">
            <i class="fa-solid fa-database empty-ic" aria-hidden="true"></i>
            <div class="empty-title">Nenhuma conexão cadastrada</div>
            <div class="empty-sub">
              Crie pastas (ex.: Cliente X, Produção) e adicione seus bancos Firebird, PostgreSQL,
              MySQL ou SQL Server.
            </div>
          </div>
        } @else {
          <ng-container
            *ngTemplateOutlet="treeBranch; context: { parentId: null, depth: 0 }"
          ></ng-container>
        }
      </div>

      <!-- Template recursivo da árvore -->
      <ng-template #treeBranch let-parentId="parentId" let-depth="depth">
        @for (folder of foldersByParent(parentId); track folder.id) {
          <div class="folder-block">
            <div class="tree-row folder-row" [style.padding-left.px]="depth * 14 + 6">
              <button type="button" class="row-main" (click)="toggleFolder(folder.id)">
                <i
                  class="fa-solid chev"
                  [class.fa-chevron-down]="isFolderOpen(folder.id)"
                  [class.fa-chevron-right]="!isFolderOpen(folder.id)"
                  aria-hidden="true"
                ></i>
                <i
                  class="fa-solid folder-icon"
                  [class.fa-folder-open]="isFolderOpen(folder.id)"
                  [class.fa-folder]="!isFolderOpen(folder.id)"
                  [style.color]="folder.color || 'var(--app-accent)'"
                  aria-hidden="true"
                ></i>
                <span class="truncate">{{ folder.name }}</span>
              </button>

              <div class="row-actions">
                <button
                  type="button"
                  matTooltip="Nova conexão nesta pasta"
                  (click)="openConnectionDialog(null, folder.id)"
                >
                  <i class="fa-solid fa-plus" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  matTooltip="Nova subpasta"
                  (click)="openFolderDialog(null, folder.id)"
                >
                  <i class="fa-solid fa-folder-plus" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  matTooltip="Editar pasta"
                  (click)="openFolderDialog(folder, folder.parent_id)"
                >
                  <i class="fa-solid fa-pen" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  class="danger"
                  matTooltip="Excluir pasta"
                  (click)="deleteFolder(folder)"
                >
                  <i class="fa-solid fa-trash" aria-hidden="true"></i>
                </button>
              </div>
            </div>

            @if (isFolderOpen(folder.id)) {
              <ng-container
                *ngTemplateOutlet="treeBranch; context: { parentId: folder.id, depth: depth + 1 }"
              ></ng-container>
            }
          </div>
        }

        @for (conn of connectionsByFolder(parentId); track conn.id) {
          @let status = workspace.getConnectionStatus(conn.id);
          <div class="conn-block">
            <div
              class="tree-row conn-row"
              [class.is-connected]="status === 'connected'"
              [style.padding-left.px]="depth * 14 + 4"
            >
              <button
                type="button"
                class="chev-btn"
                matTooltip="Expandir / recolher objetos do banco"
                (click)="toggleConnectionExplorer(conn)"
              >
                <i
                  class="fa-solid chev"
                  [class.fa-chevron-down]="expandedConns()[conn.id]"
                  [class.fa-chevron-right]="!expandedConns()[conn.id]"
                  aria-hidden="true"
                ></i>
              </button>

              <button
                type="button"
                class="row-main"
                [title]="connectionTooltip(conn, status)"
                (click)="toggleConnectionExplorer(conn)"
              >
                <span class="engine-badge-wrap" [matTooltip]="statusLabel(conn.id, status)">
                  <span class="engine-badge" [class]="engineMeta[conn.engine].badgeClass">
                    {{ engineMeta[conn.engine].short }}
                  </span>
                  <span class="conn-status-dot" [class]="status"></span>
                </span>
                <div class="conn-info">
                  <div class="conn-top">
                    <span class="truncate">{{ conn.name }}</span>
                    <span class="env-badge" [class]="envClass(conn.environment_tag)">
                      {{ envLabel(conn.environment_tag) }}
                    </span>
                  </div>
                  <div class="conn-host">{{ conn.host }}:{{ conn.port }}</div>
                </div>
              </button>

              <div class="conn-primary-actions">
                <button
                  type="button"
                  class="conn-action-btn"
                  [class.connected]="status === 'connected'"
                  [class.connecting]="status === 'connecting'"
                  [class.error]="status === 'error'"
                  [disabled]="status === 'connecting'"
                  [matTooltip]="
                    status === 'connected'
                      ? 'Desconectar do banco'
                      : status === 'connecting'
                        ? 'Conectando...'
                        : 'Conectar ao banco'
                  "
                  (click)="toggleConnect(conn, $event)"
                >
                  @if (status === 'connecting') {
                    <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                  } @else if (status === 'connected') {
                    <i class="fa-solid fa-plug-circle-xmark" aria-hidden="true"></i>
                  } @else {
                    <i class="fa-solid fa-plug" aria-hidden="true"></i>
                  }
                </button>

                <button
                  type="button"
                  class="conn-action-btn sql-open-btn"
                  matTooltip="Abrir novo Editor SQL em branco"
                  (click)="openBlankSqlEditor(conn, $event)"
                >
                  <i class="fa-solid fa-terminal" aria-hidden="true"></i>
                </button>
              </div>

              <div class="row-actions conn-extra-actions">
                <button
                  type="button"
                  matTooltip="Monitoramento de Saúde & Sessões"
                  (click)="workspace.openTab(conn, 'health')"
                >
                  <i class="fa-solid fa-heart-pulse" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  matTooltip="Editar conexão"
                  (click)="openConnectionDialog(conn, conn.folder_id)"
                >
                  <i class="fa-solid fa-pen" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  class="danger"
                  matTooltip="Remover conexão"
                  (click)="deleteConnection(conn)"
                >
                  <i class="fa-solid fa-trash" aria-hidden="true"></i>
                </button>
              </div>
            </div>

            @if (expandedConns()[conn.id]) {
              <app-connection-explorer [connection]="conn" [depth]="depth"></app-connection-explorer>
            }
          </div>
        }
      </ng-template>
      <!-- Rodapé: Configurações (Temas e Atalhos) -->
      <div class="sidebar-footer">
        <button
          type="button"
          class="settings-btn"
          matTooltip="Configurar temas e atalhos de teclado"
          (click)="openSettingsDialog()"
        >
          <div class="settings-left">
            <i class="fa-solid fa-gear settings-icon" aria-hidden="true"></i>
            <div class="settings-meta">
              <span class="settings-title">Configurações</span>
              <span class="settings-sub">
                <span
                  class="theme-dot"
                  [style.background]="themeService.currentTheme().previewAccent"
                ></span>
                {{ themeService.currentTheme().name }} · Atalhos
              </span>
            </div>
          </div>
          <i class="fa-solid fa-chevron-right settings-chev" aria-hidden="true"></i>
        </button>
      </div>
    </aside>
  `,
  styles: [`
    .sidebar {
      position: relative;
      height: 100%;
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      background: var(--app-surface);
      border-right: 1px solid var(--app-border);
    }

    .sidebar-resizer {
      position: absolute;
      top: 0;
      right: 0;
      width: 6px;
      height: 100%;
      cursor: col-resize;
      z-index: 20;

      &:hover {
        background: var(--app-accent);
        opacity: 0.55;
      }
    }

    .brand-header {
      height: 40px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 10px 0 14px;
      border-bottom: 1px solid var(--app-border);
    }

    .brand-left {
      display: flex;
      align-items: center;
      gap: 7px;
    }

    .brand-title {
      font-size: 12.5px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: var(--app-text);
    }

    .conn-count {
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
      padding: 0 6px;
      border-radius: 99px;
      background: var(--app-surface-2);
      color: var(--app-text-muted);
    }

    .header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .hdr-icon-btn {
      width: 28px;
      height: 28px;
      padding: 0;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--app-text-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 0.12s ease, color 0.12s ease;

      i {
        font-size: 13px;
      }

      &:hover {
        background: var(--app-surface-2);
        color: var(--app-text);
      }

      &.primary {
        background: var(--app-accent-soft);
        color: var(--app-accent);

        &:hover {
          background: var(--app-accent);
          color: #ffffff;
        }
      }
    }

    .controls {
      padding: 8px 10px;
      border-bottom: 1px solid var(--app-border);
    }

    .search-wrap {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 5px 9px;
      border-radius: 7px;
      border: 1px solid var(--app-border);
      background: var(--app-bg);

      &:focus-within {
        border-color: var(--app-accent);
      }

      .search-ic {
        font-size: 12px;
        color: var(--app-text-subtle);
      }

      input {
        flex: 1;
        min-width: 0;
        border: none;
        background: transparent;
        color: var(--app-text);
        font-size: 12px;
        outline: none;

        &::placeholder {
          color: var(--app-text-subtle);
        }
      }
    }

    .tree-scroll {
      flex: 1;
      overflow-y: auto;
      padding: 6px;
    }

    .empty-state {
      text-align: center;
      padding: 32px 14px;
      color: var(--app-text-muted);

      .empty-ic {
        font-size: 28px;
        opacity: 0.45;
      }

      .empty-title {
        margin-top: 8px;
        font-size: 12px;
        font-weight: 600;
        color: var(--app-text);
      }

      .empty-sub {
        margin-top: 4px;
        font-size: 11px;
        color: var(--app-text-subtle);
      }
    }

    .tree-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-radius: 6px;
      padding-top: 5px;
      padding-bottom: 5px;
      padding-right: 4px;

      &:hover {
        background: var(--app-surface-hover);

        .row-actions {
          opacity: 1;
        }

        .conn-extra-actions {
          display: flex;
        }
      }
    }

    .engine-badge-wrap {
      position: relative;
      display: inline-flex;
      flex-shrink: 0;
    }

    .conn-status-dot {
      position: absolute;
      right: -3px;
      bottom: -3px;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      border: 1.5px solid var(--app-surface);
      background: var(--app-text-subtle);
      transition: background 0.16s ease, box-shadow 0.16s ease;

      &.connected {
        background: var(--app-success);
        box-shadow: 0 0 0 1px var(--app-success-soft);
      }

      &.connecting {
        background: var(--app-warn);
        animation: pulse-dot 1s ease-in-out infinite;
      }

      &.error {
        background: var(--app-danger);
      }

      &.disconnected {
        background: var(--app-surface-2);
        border-color: var(--app-text-subtle);
      }
    }

    @keyframes pulse-dot {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.35; }
    }

    .conn-primary-actions {
      display: flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
      margin-left: 4px;
    }

    .conn-action-btn {
      width: 22px;
      height: 22px;
      padding: 0;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--app-text-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 0.12s ease, color 0.12s ease;

      i {
        font-size: 11.5px;
      }

      &:hover:not(:disabled) {
        background: var(--app-surface-2);
        color: var(--app-accent);
      }

      &.connected {
        color: var(--app-success);

        &:hover:not(:disabled) {
          background: var(--app-danger-soft);
          color: var(--app-danger);
        }
      }

      &.connecting {
        color: var(--app-warn);
        cursor: wait;
      }

      &.error {
        color: var(--app-danger);
      }

      &.sql-open-btn:hover:not(:disabled) {
        background: var(--app-accent-soft);
        color: var(--app-accent);
      }
    }

    .conn-extra-actions {
      display: none;
      margin-left: 1px;
    }

    .chev-btn {
      width: 20px;
      height: 20px;
      border: none;
      background: transparent;
      padding: 0;
      margin-right: 2px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 4px;
      color: var(--app-text-subtle);
      flex-shrink: 0;

      &:hover {
        background: var(--app-surface-2);
        color: var(--app-text);
      }
    }

    .chev {
      font-size: 10px;
      width: 12px;
      color: var(--app-text-subtle);
      flex-shrink: 0;
    }

    .folder-icon {
      font-size: 13px;
      width: 15px;
      flex-shrink: 0;
    }

    .row-main {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 7px;
      border: none;
      background: transparent;
      color: var(--app-text);
      font-size: 12px;
      cursor: pointer;
      text-align: left;
      padding: 0;
    }

    .conn-info {
      min-width: 0;
      flex: 1;
    }

    .conn-top {
      display: flex;
      align-items: center;
      gap: 5px;
      font-weight: 500;
    }

    .conn-host {
      font-size: 10px;
      color: var(--app-text-subtle);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .truncate {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .row-actions {
      display: flex;
      align-items: center;
      gap: 1px;
      opacity: 0;
      transition: opacity 0.12s ease;
      flex-shrink: 0;

      button {
        width: 22px;
        height: 22px;
        padding: 0;
        border: none;
        background: transparent;
        color: var(--app-text-muted);
        border-radius: 4px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;

        i {
          font-size: 11.5px;
        }

        &:hover {
          background: var(--app-surface-2);
          color: var(--app-accent);
        }

        &.danger:hover {
          color: var(--app-danger);
        }
      }
    }

    .sidebar-footer {
      flex-shrink: 0;
      padding: 8px;
      border-top: 1px solid var(--app-border);
      background: var(--app-surface);
    }

    .settings-btn {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 9px;
      border: 1px solid transparent;
      border-radius: 7px;
      background: transparent;
      color: var(--app-text);
      text-align: left;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;

      &:hover {
        background: var(--app-surface-hover);
        border-color: var(--app-border);

        .settings-icon,
        .settings-chev {
          color: var(--app-text);
        }
      }
    }

    .settings-left {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
      flex: 1;
    }

    .settings-icon {
      font-size: 15px;
      width: 18px;
      height: 18px;
      color: var(--app-text-muted);
      flex-shrink: 0;
      transition: color 0.12s ease;
    }

    .settings-meta {
      display: flex;
      flex-direction: column;
      min-width: 0;
      line-height: 1.25;
    }

    .settings-title {
      font-size: 12px;
      font-weight: 500;
      color: var(--app-text);
    }

    .settings-sub {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 10.5px;
      color: var(--app-text-subtle);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .theme-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    .settings-chev {
      font-size: 11px;
      width: 14px;
      color: var(--app-text-subtle);
      flex-shrink: 0;
      transition: color 0.12s ease;
    }
  `],
})
export class SidebarComponent {
  readonly workspace = inject(WorkspaceService);
  readonly themeService = inject(ThemeService);
  private readonly api = inject(TauriApiService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);

  readonly engineMeta = ENGINE_META;
  readonly search = signal("");
  readonly sidebarWidth = signal(300);
  readonly expandedFolders = signal<Record<string, boolean>>({});
  readonly expandedConns = signal<Record<string, boolean>>({});

  readonly filteredConnections = computed(() => {
    const q = this.search().trim().toLowerCase();
    const list = this.workspace.connections();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.host.toLowerCase().includes(q) ||
        c.database_name.toLowerCase().includes(q) ||
        c.engine.toLowerCase().includes(q) ||
        c.environment_tag.toLowerCase().includes(q),
    );
  });

  foldersByParent(parentId: string | null): FolderRecord[] {
    return this.workspace.folders().filter((f) => f.parent_id === parentId);
  }

  connectionsByFolder(folderId: string | null): ConnectionProfile[] {
    return this.filteredConnections().filter((c) => c.folder_id === folderId);
  }

  isFolderOpen(id: string): boolean {
    return this.expandedFolders()[id] ?? true;
  }

  toggleFolder(id: string): void {
    this.expandedFolders.update((m) => ({ ...m, [id]: !(m[id] ?? true) }));
  }

  statusLabel(connId: string, status: ConnectionStatus): string {
    switch (status) {
      case "connected":
        return "Conectado";
      case "connecting":
        return "Conectando...";
      case "error":
        return `Erro: ${this.workspace.getConnectionError(connId) || "falha ao conectar"}`;
      default:
        return "Desconectado";
    }
  }

  connectionTooltip(conn: ConnectionProfile, status: ConnectionStatus): string {
    return `${conn.name} (${this.engineMeta[conn.engine].label}) — ${conn.host}:${conn.port}/${conn.database_name} [${this.statusLabel(conn.id, status)}]`;
  }

  async toggleConnect(conn: ConnectionProfile, event: MouseEvent): Promise<void> {
    event.stopPropagation();
    const status = this.workspace.getConnectionStatus(conn.id);
    if (status === "connected") {
      await this.workspace.disconnectDatabase(conn.id);
      this.expandedConns.update((m) => ({ ...m, [conn.id]: false }));
      this.snackBar.open(`Desconectado de "${conn.name}".`, "OK", { duration: 2000 });
      return;
    }

    const res = await this.workspace.connectDatabase(conn);
    if (res.ok) {
      this.expandedConns.update((m) => ({ ...m, [conn.id]: true }));
      const ms = res.latencyMs !== undefined ? ` (${res.latencyMs} ms)` : "";
      this.snackBar.open(`Conectado a "${conn.name}"${ms}.`, "OK", { duration: 2200 });
    } else {
      this.snackBar.open(
        `Erro ao conectar em "${conn.name}": ${res.error || "verifique host e credenciais"}`,
        "OK",
        { duration: 4000 },
      );
    }
  }

  async toggleConnectionExplorer(conn: ConnectionProfile): Promise<void> {
    const isOpen = !!this.expandedConns()[conn.id];
    if (isOpen) {
      this.expandedConns.update((m) => ({ ...m, [conn.id]: false }));
      return;
    }

    const status = this.workspace.getConnectionStatus(conn.id);
    if (status !== "connected") {
      const res = await this.workspace.connectDatabase(conn);
      if (!res.ok) {
        this.snackBar.open(
          `Erro ao conectar em "${conn.name}": ${res.error || "verifique host e credenciais"}`,
          "OK",
          { duration: 4000 },
        );
        return;
      }
    }

    this.expandedConns.update((m) => ({ ...m, [conn.id]: true }));
  }

  openBlankSqlEditor(conn: ConnectionProfile, event: MouseEvent): void {
    event.stopPropagation();
    this.workspace.openTab(conn, "sql", "");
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

  startResizeSidebar(event: MouseEvent): void {
    event.preventDefault();
    const startX = event.clientX;
    const startW = this.sidebarWidth();
    const onMove = (ev: MouseEvent) => {
      this.sidebarWidth.set(Math.min(Math.max(startW + (ev.clientX - startX), 240), 560));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  openFolderDialog(editingFolder: FolderRecord | null, defaultParentId: string | null): void {
    const ref = this.dialog.open(FolderDialogComponent, {
      width: "440px",
      data: {
        folders: this.workspace.folders(),
        editingFolder,
        defaultParentId,
      },
    });
    ref.afterClosed().subscribe((saved) => {
      if (saved) void this.workspace.loadTree();
    });
  }

  openConnectionDialog(
    editingConnection: ConnectionProfile | null,
    defaultFolderId: string | null,
  ): void {
    const ref = this.dialog.open(ConnectionDialogComponent, {
      width: "680px",
      maxWidth: "95vw",
      data: {
        folders: this.workspace.folders(),
        editingConnection,
        defaultFolderId,
      },
    });
    ref.afterClosed().subscribe((saved) => {
      if (saved) void this.workspace.loadTree();
    });
  }

  async deleteFolder(folder: FolderRecord): Promise<void> {
    if (
      !window.confirm(
        `Excluir o agrupamento "${folder.name}"? Subpastas serão removidas e conexões voltarão para a raiz.`,
      )
    ) {
      return;
    }
    await this.api.deleteFolder(folder.id);
    await this.workspace.loadTree();
  }

  openSettingsDialog(): void {
    this.dialog.open(SettingsDialogComponent, {
      width: "640px",
      maxWidth: "94vw",
    });
  }

  async deleteConnection(conn: ConnectionProfile): Promise<void> {
    if (!window.confirm(`Remover a conexão "${conn.name}"?`)) return;
    await this.api.deleteConnection(conn.id);
    await this.workspace.loadTree();
  }
}
