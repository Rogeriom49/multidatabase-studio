import { Injectable, computed, inject, signal } from "@angular/core";
import type {
  ConnectionProfile,
  FolderRecord,
  TabViewMode,
  WorkspaceTab,
} from "../models/db.models";
import { TauriApiService } from "./tauri-api.service";

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error";

@Injectable({ providedIn: "root" })
export class WorkspaceService {
  private readonly api = inject(TauriApiService);

  readonly folders = signal<FolderRecord[]>([]);
  readonly connections = signal<ConnectionProfile[]>([]);
  readonly isLoadingTree = signal(false);
  readonly treeError = signal<string | null>(null);

  readonly connectionStates = signal<Record<string, ConnectionStatus>>({});
  readonly connectionErrors = signal<Record<string, string | null>>({});

  readonly tabs = signal<WorkspaceTab[]>([]);
  readonly activeTabId = signal<string | null>(null);

  readonly activeTab = computed<WorkspaceTab | null>(() => {
    const id = this.activeTabId();
    return this.tabs().find((t) => t.id === id) ?? null;
  });

  readonly activeConnection = computed<ConnectionProfile | null>(() => {
    const tab = this.activeTab();
    if (!tab) return null;
    return this.connections().find((c) => c.id === tab.connectionId) ?? null;
  });

  async loadTree(): Promise<void> {
    this.isLoadingTree.set(true);
    this.treeError.set(null);
    try {
      const tree = await this.api.getWorkspaceTree();
      this.folders.set(tree.folders);
      this.connections.set(tree.connections);
    } catch (err) {
      this.treeError.set(String(err));
    } finally {
      this.isLoadingTree.set(false);
    }
  }

  openTab(
    connection: ConnectionProfile,
    viewMode: TabViewMode = "sql",
    initialSql?: string,
    customTitle?: string,
  ): void {
    const currentTabs = this.tabs();
    if (viewMode === "health") {
      const existing = currentTabs.find(
        (t) => t.connectionId === connection.id && t.viewMode === "health",
      );
      if (existing) {
        this.activeTabId.set(existing.id);
        return;
      }
    }

    const id = `tab-${crypto.randomUUID()}`;
    const countForConn = currentTabs.filter((t) => t.connectionId === connection.id).length;
    const suffix = countForConn > 0 ? ` #${countForConn + 1}` : "";

    const newTab: WorkspaceTab = {
      id,
      connectionId: connection.id,
      title: customTitle ?? `${connection.name}${suffix}`,
      viewMode,
      sql: initialSql ?? "",
      resultPage: null,
      analysis: null,
      isRunning: false,
      isAnalyzing: false,
      error: null,
    };

    this.tabs.set([...currentTabs, newTab]);
    this.activeTabId.set(id);
  }

  async closeTab(tabId: string): Promise<void> {
    try {
      await this.api.closeTabSession(tabId);
    } catch {
      // Ignora caso aba ainda não tenha aberto sessão no backend
    }

    const current = this.tabs();
    const idx = current.findIndex((t) => t.id === tabId);
    const nextTabs = current.filter((t) => t.id !== tabId);
    this.tabs.set(nextTabs);

    if (this.activeTabId() === tabId) {
      if (nextTabs.length === 0) {
        this.activeTabId.set(null);
      } else {
        this.activeTabId.set(nextTabs[Math.max(0, idx - 1)].id);
      }
    }
  }

  setActiveTab(tabId: string): void {
    this.activeTabId.set(tabId);
  }

  setTabViewMode(tabId: string, mode: TabViewMode): void {
    this.patchTab(tabId, { viewMode: mode });
  }

  updateTabSql(tabId: string, sql: string): void {
    this.patchTab(tabId, { sql });
  }

  patchTab(tabId: string, patch: Partial<WorkspaceTab>): void {
    this.tabs.update((list) =>
      list.map((t) => (t.id === tabId ? { ...t, ...patch } : t)),
    );
  }

  getConnectionById(id: string): ConnectionProfile | undefined {
    return this.connections().find((c) => c.id === id);
  }

  getConnectionStatus(id: string): ConnectionStatus {
    return this.connectionStates()[id] ?? "disconnected";
  }

  getConnectionError(id: string): string | null {
    return this.connectionErrors()[id] ?? null;
  }

  markConnected(id: string): void {
    this.connectionStates.update((m) => ({ ...m, [id]: "connected" }));
    this.connectionErrors.update((m) => ({ ...m, [id]: null }));
  }

  async connectDatabase(
    conn: ConnectionProfile,
  ): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
    this.connectionStates.update((m) => ({ ...m, [conn.id]: "connecting" }));
    this.connectionErrors.update((m) => ({ ...m, [conn.id]: null }));
    try {
      const res = await this.api.connectDatabase(conn.id);
      if (res.success) {
        this.connectionStates.update((m) => ({ ...m, [conn.id]: "connected" }));
        return { ok: true, latencyMs: res.latency_ms ?? undefined };
      }
      const msg = res.error?.explanation || res.error?.raw_message || "Falha ao conectar.";
      this.connectionStates.update((m) => ({ ...m, [conn.id]: "error" }));
      this.connectionErrors.update((m) => ({ ...m, [conn.id]: msg }));
      return { ok: false, error: msg };
    } catch (err) {
      const msg = String(err);
      this.connectionStates.update((m) => ({ ...m, [conn.id]: "error" }));
      this.connectionErrors.update((m) => ({ ...m, [conn.id]: msg }));
      return { ok: false, error: msg };
    }
  }

  async disconnectDatabase(connectionId: string): Promise<void> {
    try {
      await this.api.disconnectDatabase(connectionId);
    } finally {
      this.connectionStates.update((m) => ({ ...m, [connectionId]: "disconnected" }));
      this.connectionErrors.update((m) => ({ ...m, [connectionId]: null }));
    }
  }
}
