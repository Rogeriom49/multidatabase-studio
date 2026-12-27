import {
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  inject,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatDialog, MatDialogModule } from "@angular/material/dialog";
import { MatSnackBar, MatSnackBarModule } from "@angular/material/snack-bar";
import type { CellValue, QueryResultPage } from "../../models/db.models";
import { ColumnResizer } from "../../utils/column-resizer";
import { SourceViewerDialogComponent } from "../dialogs/source-viewer-dialog.component";
import { UpdateBuilderDialogComponent } from "../dialogs/update-builder-dialog.component";

@Component({
  selector: "app-result-grid",
  standalone: true,
  imports: [
    MatButtonModule,
    MatTooltipModule,
    MatDialogModule,
    MatSnackBarModule,
  ],
  template: `
    <div class="grid-shell" tabindex="0" (keydown)="onKeyDown($event)">
      <!-- Barra de status, cópia multi-formato, expandir colunas e paginação -->
      <div class="grid-toolbar">
        <div class="toolbar-left">
          <span class="status-ok">
            <i class="fa-solid fa-table-list" aria-hidden="true"></i>
            {{ page.message }}
          </span>
          <span class="status-time">
            <i class="fa-regular fa-clock" aria-hidden="true"></i>
            {{ page.duration_ms }} ms
          </span>

          @if (page.columns.length > 0) {
            <span class="sep"></span>
            <span class="sel-label">
              {{
                selectedRows().size > 0
                  ? selectedRows().size + ' selecionada(s)'
                  : 'Copiar'
              }}
            </span>

            <div class="copy-group">
              <button
                type="button"
                matTooltip="Cópia normal tabulada (Excel / Sheets / texto)"
                (click)="copyRows('normal')"
              >
                Normal
              </button>
              <button
                type="button"
                matTooltip="Copiar linhas selecionadas em CSV"
                (click)="copyRows('csv')"
              >
                CSV
              </button>
              <button
                type="button"
                matTooltip="Copiar como comandos SQL INSERT"
                (click)="copyRows('insert')"
              >
                INSERT
              </button>
              <button
                type="button"
                class="accent-btn"
                matTooltip="Copiar como SQL UPDATE escolhendo a chave do WHERE"
                (click)="openUpdateBuilder()"
              >
                UPDATE
              </button>
            </div>
          }
        </div>

        <div class="toolbar-right">
          @if (page.columns.length > 0) {
            <button
              type="button"
              class="copy-btn"
              matTooltip="Expandir todas as colunas para exibir todo o texto (ou dê duplo clique na borda)"
              (click)="toggleExpandAll()"
            >
              <i
                class="fa-solid"
                [class.fa-compress]="resizer.isExpandedAll()"
                [class.fa-arrows-left-right]="!resizer.isExpandedAll()"
                aria-hidden="true"
              ></i>
              {{ resizer.isExpandedAll() ? 'Compactar Colunas' : 'Expandir Colunas' }}
            </button>
          }

          @if (page.columns.length > 0 && page.total_rows > page.limit) {
            <div class="pager">
              <span>
                {{ page.offset + 1 }}–{{ Math.min(page.offset + page.rows.length, page.total_rows) }}
                de {{ page.total_rows }} (Pág. {{ currentPageIdx }}/{{ totalPages }})
              </span>
              <button
                type="button"
                class="pager-btn"
                [disabled]="loadingPage || page.offset === 0"
                (click)="pageChange.emit(Math.max(0, page.offset - page.limit))"
              >
                <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                class="pager-btn"
                [disabled]="loadingPage || page.offset + page.limit >= page.total_rows"
                (click)="pageChange.emit(page.offset + page.limit)"
              >
                <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
              </button>
            </div>
          }
        </div>
      </div>

      @if (page.columns.length === 0) {
        <div class="empty-msg">{{ page.message }}</div>
      } @else {
        <!-- Área com scroll X e Y unificados e cabeçalho sticky -->
        <div class="table-scroll">
          <div class="table-inner" [style.width.px]="totalTableWidth()">
            <!-- Cabeçalho fixo -->
            <div class="grid-header">
              <div class="cell-check">
                <input
                  type="checkbox"
                  [checked]="allSelected()"
                  (change)="toggleSelectAll()"
                  title="Selecionar / desmarcar todas as linhas desta página"
                />
              </div>
              <div class="cell-idx">#</div>
              @for (col of page.columns; track $index) {
                <div
                  class="cell-head"
                  [style.width.px]="resizer.widths()[$index] || 180"
                >
                  <div class="col-title">{{ col.name }}</div>
                  <div class="col-dtype">{{ col.data_type }}</div>
                  <div
                    class="col-resize-handle"
                    title="Arraste para redimensionar ou dê duplo clique para ajustar ao texto"
                    (mousedown)="resizer.startResize($index, $event)"
                    (dblclick)="resizer.autoFitColumn($index, getColumnSamples($index))"
                  ></div>
                </div>
              }
            </div>

            <!-- Linhas da página atual (paginadas em blocos de 200 no backend) -->
            <div class="grid-body">
              @for (row of page.rows; track $index; let rIdx = $index) {
                <div
                  class="grid-row"
                  [class.alt]="rIdx % 2 === 1"
                  [class.selected]="selectedRows().has(rIdx)"
                  (click)="toggleRow(rIdx, $event)"
                >
                  <div class="cell-check" (click)="$event.stopPropagation()">
                    <input
                      type="checkbox"
                      [checked]="selectedRows().has(rIdx)"
                      (change)="toggleRow(rIdx, $event)"
                    />
                  </div>
                  <div class="cell-idx">{{ page.offset + rIdx + 1 }}</div>
                  @for (cell of row; track $index) {
                    <div
                      class="cell-data"
                      [style.width.px]="resizer.widths()[$index] || 180"
                      [title]="plainText(cell) + ' (duplo clique para ver valor completo)'"
                      (dblclick)="inspectCell(page.columns[$index].name || 'Coluna', cell, $event)"
                    >
                      @switch (cell.kind) {
                        @case ('null') {
                          <span class="val-null">NULL</span>
                        }
                        @case ('bool') {
                          <span [class]="cell.value ? 'val-true' : 'val-false'">
                            {{ cell.value }}
                          </span>
                        }
                        @case ('number') {
                          <span class="val-num">{{ cell.value }}</span>
                        }
                        @case ('datetime') {
                          <span class="val-date">{{ cell.value }}</span>
                        }
                        @case ('json') {
                          <span class="val-json">{{ cell.value }}</span>
                        }
                        @case ('binary') {
                          <span class="val-bin">{{ cell.value.preview }}</span>
                        }
                        @default {
                          <span class="val-text">{{ cell.value }}</span>
                        }
                      }
                    </div>
                  }
                </div>
              }
            </div>
          </div>
        </div>
      }
    </div>
  `,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      height: 100%;
      width: 100%;
    }

    .grid-shell {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      height: 100%;
      background: var(--app-bg);
      outline: none;
    }

    .grid-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 12px;
      border-bottom: 1px solid var(--app-border);
      background: var(--app-surface);
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
    }

    .toolbar-left,
    .toolbar-right {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    .status-ok,
    .status-time {
      display: inline-flex;
      align-items: center;
      gap: 5px;

      i {
        font-size: 12px;
      }
    }

    .status-ok {
      font-weight: 500;
      color: var(--app-text);
      i { color: var(--app-success); }
    }

    .status-time {
      color: var(--app-text-subtle);
    }

    .sep {
      width: 1px;
      height: 14px;
      background: var(--app-border-strong);
    }

    .sel-label {
      font-size: 11px;
      color: var(--app-text-muted);
    }

    .copy-group {
      display: inline-flex;
      border-radius: 6px;
      border: 1px solid var(--app-border-strong);
      overflow: hidden;
      background: var(--app-bg);

      button {
        padding: 3px 9px;
        border: none;
        border-right: 1px solid var(--app-border);
        background: transparent;
        color: var(--app-text-muted);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.1s ease, color 0.1s ease;

        &:last-child {
          border-right: none;
        }

        &:hover {
          background: var(--app-surface-hover);
          color: var(--app-text);
        }

        &.accent-btn {
          color: var(--app-accent);
        }
      }
    }

    .copy-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 9px;
      border-radius: 6px;
      border: 1px solid var(--app-border);
      background: transparent;
      color: var(--app-text-muted);
      font-size: 11px;
      cursor: pointer;

      i {
        font-size: 11.5px;
      }

      &:hover {
        background: var(--app-surface-hover);
        color: var(--app-text);
      }
    }

    .pager {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--app-text-muted);
    }

    .pager-btn {
      width: 24px;
      height: 24px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 5px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface-2);
      color: var(--app-text);
      cursor: pointer;

      i {
        font-size: 11px;
      }

      &:disabled {
        opacity: 0.35;
        cursor: default;
      }
    }

    .empty-msg {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--app-text-muted);
      font-size: 12px;
    }

    .table-scroll {
      flex: 1;
      min-height: 0;
      overflow: auto;
      user-select: none;
    }

    .table-inner {
      min-width: 100%;
    }

    .grid-header {
      position: sticky;
      top: 0;
      z-index: 6;
      display: flex;
      border-bottom: 1px solid var(--app-border-strong);
      background: var(--app-surface);
      font-size: 11px;
      font-weight: 600;
    }

    .grid-body {
      display: flex;
      flex-direction: column;
    }

    .grid-row {
      display: flex;
      align-items: center;
      height: 30px;
      border-bottom: 1px solid var(--app-border);
      font-size: 12px;
      cursor: pointer;

      &.alt {
        background: var(--app-row-alt);
      }

      &:hover {
        background: var(--app-surface-hover);
      }

      &.selected {
        background: var(--app-row-selected);
      }
    }

    .cell-check {
      width: 36px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      border-right: 1px solid var(--app-border);
      height: 100%;
    }

    .cell-idx {
      width: 48px;
      flex-shrink: 0;
      padding: 0 8px;
      text-align: right;
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 10px;
      color: var(--app-text-subtle);
      border-right: 1px solid var(--app-border);
      display: flex;
      align-items: center;
      justify-content: flex-end;
      height: 100%;
    }

    .cell-head {
      position: relative;
      flex-shrink: 0;
      padding: 6px 10px;
      border-right: 1px solid var(--app-border);
      overflow: hidden;

      .col-title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--app-text);
      }

      .col-dtype {
        font-family: 'JetBrains Mono', Consolas, monospace;
        font-size: 9.5px;
        font-weight: 400;
        color: var(--app-text-subtle);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    .cell-data {
      flex-shrink: 0;
      padding: 0 10px;
      border-right: 1px solid var(--app-border);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      height: 100%;
      display: flex;
      align-items: center;
    }

    .val-null {
      font-style: italic;
      color: var(--app-text-subtle);
    }
    .val-true { color: var(--app-success); }
    .val-false { color: var(--app-danger); }
    .val-num {
      font-family: 'JetBrains Mono', Consolas, monospace;
      color: var(--app-accent);
    }
    .val-date {
      font-family: 'JetBrains Mono', Consolas, monospace;
      color: var(--app-warn);
    }
    .val-json {
      font-family: 'JetBrains Mono', Consolas, monospace;
      color: var(--app-purple);
    }
    .val-bin {
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 10.5px;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--app-surface-2);
      color: var(--app-text-muted);
    }
    .val-text {
      color: var(--app-text);
    }
  `],
})
export class ResultGridComponent implements OnChanges {
  @Input({ required: true }) page!: QueryResultPage;
  @Input() sourceSql = "";
  @Input() loadingPage = false;
  @Output() pageChange = new EventEmitter<number>();

  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);

  readonly Math = Math;
  readonly resizer = new ColumnResizer([], 70, 960);
  readonly selectedRows = signal<Set<number>>(new Set());
  private lastClickedIdx: number | null = null;
  private lastColsKey = "";

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["page"] && this.page) {
      this.selectedRows.set(new Set());
      this.lastClickedIdx = null;
      const colsKey = `${this.page.execution_id}:${this.page.columns.map((c) => c.name).join(",")}`;
      if (colsKey !== this.lastColsKey) {
        this.lastColsKey = colsKey;
        this.resizer.resetTo(this.page.columns.map(() => 180));
      }
    }
  }

  get currentPageIdx(): number {
    return Math.floor(this.page.offset / this.page.limit) + 1;
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.page.total_rows / this.page.limit));
  }

  totalTableWidth(): number {
    const colsSum = this.resizer.widths().reduce((acc, w) => acc + (w || 180), 0);
    return 36 + 48 + colsSum;
  }

  allSelected(): boolean {
    return this.page.rows.length > 0 && this.selectedRows().size === this.page.rows.length;
  }

  toggleSelectAll(): void {
    if (this.allSelected()) {
      this.selectedRows.set(new Set());
    } else {
      this.selectedRows.set(new Set(this.page.rows.map((_, i) => i)));
    }
  }

  toggleRow(rowIdx: number, event: Event): void {
    const mouse = event as MouseEvent;
    const isShift = "shiftKey" in mouse && mouse.shiftKey;
    const isCtrl = "ctrlKey" in mouse && (mouse.ctrlKey || mouse.metaKey);

    const next = new Set(this.selectedRows());
    if (isShift && this.lastClickedIdx !== null) {
      const [start, end] =
        rowIdx >= this.lastClickedIdx ? [this.lastClickedIdx, rowIdx] : [rowIdx, this.lastClickedIdx];
      for (let i = start; i <= end; i++) next.add(i);
    } else if (isCtrl || event.type === "change") {
      if (next.has(rowIdx)) next.delete(rowIdx);
      else next.add(rowIdx);
    } else {
      if (next.size === 1 && next.has(rowIdx)) {
        next.clear();
      } else {
        next.clear();
        next.add(rowIdx);
      }
    }
    this.selectedRows.set(next);
    this.lastClickedIdx = rowIdx;
  }

  plainText(cell: CellValue): string {
    switch (cell.kind) {
      case "null":
        return "NULL";
      case "bool":
        return String(cell.value);
      case "binary":
        return cell.value.preview;
      default:
        return cell.value;
    }
  }

  getColumnSamples(colIdx: number): string[] {
    const col = this.page.columns[colIdx];
    const samples: string[] = col ? [col.name, col.data_type] : [];
    for (const row of this.page.rows) {
      if (row[colIdx]) samples.push(this.plainText(row[colIdx]));
    }
    return samples;
  }

  toggleExpandAll(): void {
    const allSamples = this.page.columns.map((_, idx) => this.getColumnSamples(idx));
    this.resizer.toggleExpandAll(allSamples);
  }

  private getTargetIndices(): number[] {
    const sel = this.selectedRows();
    if (sel.size > 0) return Array.from(sel).sort((a, b) => a - b);
    return this.page.rows.map((_, i) => i);
  }

  private inferTableName(): string {
    if (!this.sourceSql) return "tabela_destino";
    const cleaned = this.sourceSql
      .replace(/--.*$/gm, " ")
      .replace(/\/\*[\s\S]*?\*\//g, " ");
    const match = cleaned.match(/\bFROM\s+([`"\[\]\w.$]+)/i);
    return match?.[1] ? match[1].replace(/[`"\[\]]/g, "") : "tabela_destino";
  }

  private toCsvCell(cell: CellValue): string {
    if (cell.kind === "null") return "";
    const raw = this.plainText(cell);
    return /[",\r\n;]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
  }

  private toSqlLiteral(cell: CellValue): string {
    switch (cell.kind) {
      case "null":
        return "NULL";
      case "bool":
        return cell.value ? "TRUE" : "FALSE";
      case "number":
        return cell.value;
      case "binary":
        return `NULL /* BLOB ${cell.value.byte_len} bytes */`;
      default:
        return `'${cell.value.replace(/'/g, "''")}'`;
    }
  }

  async copyRows(format: "normal" | "csv" | "insert"): Promise<void> {
    const indices = this.getTargetIndices();
    if (indices.length === 0) return;

    let output = "";
    if (format === "normal") {
      const header = this.page.columns.map((c) => c.name).join("\t");
      const lines = indices.map((i) =>
        this.page.rows[i].map((c) => this.plainText(c).replace(/\r?\n/g, " ")).join("\t"),
      );
      output = [header, ...lines].join("\n");
    } else if (format === "csv") {
      const header = this.page.columns
        .map((c) => (/[",\r\n;]/.test(c.name) ? `"${c.name.replace(/"/g, '""')}"` : c.name))
        .join(",");
      const lines = indices.map((i) =>
        this.page.rows[i].map((c) => this.toCsvCell(c)).join(","),
      );
      output = [header, ...lines].join("\n");
    } else {
      const tableName = this.inferTableName();
      const cols = this.page.columns.map((c) => c.name).join(", ");
      output = indices
        .map(
          (i) =>
            `INSERT INTO ${tableName} (${cols}) VALUES (${this.page.rows[i]
              .map((c) => this.toSqlLiteral(c))
              .join(", ")});`,
        )
        .join("\n");
    }

    await navigator.clipboard.writeText(output);
    const label = format === "normal" ? "Normal (TSV)" : format.toUpperCase();
    this.snackBar.open(`${indices.length} linha(s) copiada(s) em ${label}.`, "OK", {
      duration: 2400,
    });
  }

  openUpdateBuilder(): void {
    const indices = this.getTargetIndices();
    if (indices.length === 0) return;

    const ref = this.dialog.open(UpdateBuilderDialogComponent, {
      width: "760px",
      maxWidth: "94vw",
      data: {
        tableName: this.inferTableName(),
        columns: this.page.columns,
        rows: indices.map((i) => this.page.rows[i]),
      },
    });

    ref.afterClosed().subscribe((res) => {
      if (res?.count) {
        this.snackBar.open(`${res.count} comando(s) UPDATE copiado(s).`, "OK", {
          duration: 2400,
        });
      }
    });
  }

  inspectCell(colName: string, cell: CellValue, event: MouseEvent): void {
    event.stopPropagation();
    this.dialog.open(SourceViewerDialogComponent, {
      width: "660px",
      maxWidth: "90vw",
      data: {
        title: `Valor da Coluna: ${colName}`,
        content: this.plainText(cell),
        allowOpenInEditor: false,
      },
    });
  }

  onKeyDown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c" && this.selectedRows().size > 0) {
      event.preventDefault();
      void this.copyRows("normal");
    }
  }
}
