import { Component, computed, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatButtonModule } from "@angular/material/button";
import type { CellValue, ColumnMeta } from "../../models/db.models";

export interface UpdateBuilderDialogData {
  tableName: string;
  columns: ColumnMeta[];
  rows: CellValue[][];
}

function cellToSqlLiteral(cell: CellValue): string {
  switch (cell.kind) {
    case "null":
      return "NULL";
    case "bool":
      return cell.value ? "TRUE" : "FALSE";
    case "number":
      return cell.value;
    case "binary":
      return `NULL /* BLOB ${cell.value.byte_len} bytes */`;
    case "text":
    case "datetime":
    case "json":
      return `'${cell.value.replace(/'/g, "''")}'`;
  }
}

@Component({
  selector: "app-update-builder-dialog",
  standalone: true,
  imports: [
    FormsModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
  ],
  template: `
    <div class="dialog-header">
      <div>
        <h2 mat-dialog-title>
          Copiar como SQL UPDATE ({{ data.rows.length }} {{ data.rows.length === 1 ? 'linha' : 'linhas' }})
        </h2>
        <p class="subtitle">
          Escolha a(s) coluna(s) chave para o WHERE e os campos que entram no SET.
        </p>
      </div>
      <button mat-icon-button mat-dialog-close aria-label="Fechar">
        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
      </button>
    </div>

    <mat-dialog-content class="dialog-body">
      <mat-form-field appearance="outline" class="full-width">
        <mat-label>Tabela de Destino</mat-label>
        <input matInput [ngModel]="tableName()" (ngModelChange)="tableName.set($event)" />
      </mat-form-field>

      <div class="section">
        <div class="section-title warn">
          <i class="fa-solid fa-key" aria-hidden="true"></i>
          Chave(s) da cláusula WHERE (selecione ao menos 1):
        </div>
        <div class="chips-box">
          @for (col of data.columns; track $index) {
            <button
              type="button"
              class="col-chip"
              [class.where-active]="whereCols().has($index)"
              (click)="toggleWhere($index)"
            >
              {{ whereCols().has($index) ? '✓ ' : '' }}{{ col.name }}
            </button>
          }
        </div>
      </div>

      <div class="section">
        <div class="section-row">
          <div class="section-title accent">
            <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
            Colunas a atualizar no SET ({{ setCols().size }}):
          </div>
          <div class="quick-links">
            <button type="button" (click)="selectAllNonKey()">Todas (exceto chave)</button>
            <button type="button" (click)="clearSetCols()">Limpar</button>
          </div>
        </div>
        <div class="chips-box">
          @for (col of data.columns; track $index) {
            <button
              type="button"
              class="col-chip"
              [class.set-active]="setCols().has($index)"
              (click)="toggleSet($index)"
            >
              {{ setCols().has($index) ? '✓ ' : '' }}{{ col.name }}
            </button>
          }
        </div>
      </div>

      <div class="section">
        <div class="section-title">Prévia do SQL gerado:</div>
        @if (generatedSql()) {
          <pre class="sql-preview">{{ generatedSql() }}</pre>
        } @else {
          <div class="warn-box">
            Selecione pelo menos 1 coluna chave para o <strong>WHERE</strong> e 1 coluna para o
            <strong>SET</strong>.
          </div>
        }
      </div>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>Cancelar</button>
      <button
        mat-flat-button
        color="primary"
        [disabled]="!generatedSql()"
        (click)="copyAndClose()"
      >
        <i class="fa-regular fa-copy" aria-hidden="true"></i>
        Copiar SQL UPDATE
      </button>
    </mat-dialog-actions>
  `,
  styles: [`
    .dialog-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      padding: 14px 16px 10px 22px;
      border-bottom: 1px solid var(--app-border);

      h2 {
        margin: 0;
        padding: 0;
        font-size: 15px;
        font-weight: 600;
      }

      .subtitle {
        margin: 2px 0 0;
        font-size: 11px;
        color: var(--app-text-muted);
      }
    }

    .dialog-body {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding-top: 16px !important;
      max-height: 68vh;
    }

    .full-width {
      width: 100%;
    }

    .section {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .section-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .section-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--app-text);

      i {
        font-size: 12.5px;
      }

      &.warn { color: var(--app-warn); }
      &.accent { color: var(--app-accent); }
    }

    .quick-links {
      display: flex;
      gap: 10px;

      button {
        border: none;
        background: transparent;
        color: var(--app-accent);
        font-size: 11px;
        cursor: pointer;

        &:hover { text-decoration: underline; }
      }
    }

    .chips-box {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      max-height: 115px;
      overflow-y: auto;
      padding: 10px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
    }

    .col-chip {
      padding: 4px 9px;
      border-radius: 6px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface);
      color: var(--app-text-muted);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 11px;
      cursor: pointer;

      &:hover {
        color: var(--app-text);
      }

      &.where-active {
        border-color: var(--app-warn);
        background: var(--app-warn-soft);
        color: var(--app-warn);
        font-weight: 600;
      }

      &.set-active {
        border-color: var(--app-accent);
        background: var(--app-accent-soft);
        color: var(--app-accent);
        font-weight: 600;
      }
    }

    .sql-preview {
      margin: 0;
      max-height: 160px;
      overflow: auto;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
      color: var(--app-success);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 11px;
      line-height: 1.5;
      user-select: text;
    }

    .warn-box {
      padding: 10px;
      border-radius: 8px;
      background: var(--app-warn-soft);
      color: var(--app-warn);
      font-size: 11.5px;
    }
  `],
})
export class UpdateBuilderDialogComponent {
  readonly data = inject<UpdateBuilderDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<UpdateBuilderDialogComponent>);

  readonly tableName = signal(this.data.tableName || "tabela_destino");
  readonly whereCols = signal<Set<number>>(new Set());
  readonly setCols = signal<Set<number>>(new Set());

  readonly generatedSql = computed(() => {
    const whereArr = Array.from(this.whereCols()).sort((a, b) => a - b);
    const setArr = Array.from(this.setCols()).sort((a, b) => a - b);
    if (whereArr.length === 0 || setArr.length === 0) return "";

    const tbl = this.tableName().trim() || "tabela_destino";
    return this.data.rows
      .map((row) => {
        const setClause = setArr
          .map((cIdx) => `${this.data.columns[cIdx].name} = ${cellToSqlLiteral(row[cIdx])}`)
          .join(", ");
        const whereClause = whereArr
          .map((cIdx) => {
            const cell = row[cIdx];
            return cell.kind === "null"
              ? `${this.data.columns[cIdx].name} IS NULL`
              : `${this.data.columns[cIdx].name} = ${cellToSqlLiteral(cell)}`;
          })
          .join(" AND ");
        return `UPDATE ${tbl} SET ${setClause} WHERE ${whereClause};`;
      })
      .join("\n");
  });

  constructor() {
    let defaultKeyIdx = this.data.columns.findIndex((c) => {
      const up = c.name.toUpperCase();
      return (
        up === "ID" ||
        up === "CODIGO" ||
        up.endsWith("_ID") ||
        up.endsWith("_CODIGO") ||
        up.startsWith("ID_") ||
        up.startsWith("COD_")
      );
    });
    if (defaultKeyIdx < 0) defaultKeyIdx = 0;

    const w = new Set<number>([defaultKeyIdx]);
    const s = new Set<number>();
    this.data.columns.forEach((_, idx) => {
      if (!w.has(idx)) s.add(idx);
    });
    if (s.size === 0 && this.data.columns.length > 0) s.add(0);

    this.whereCols.set(w);
    this.setCols.set(s);
  }

  toggleWhere(idx: number): void {
    const next = new Set(this.whereCols());
    if (next.has(idx)) {
      next.delete(idx);
    } else {
      next.add(idx);
      const nextSet = new Set(this.setCols());
      nextSet.delete(idx);
      this.setCols.set(nextSet);
    }
    this.whereCols.set(next);
  }

  toggleSet(idx: number): void {
    const next = new Set(this.setCols());
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    this.setCols.set(next);
  }

  selectAllNonKey(): void {
    const next = new Set<number>();
    this.data.columns.forEach((_, idx) => {
      if (!this.whereCols().has(idx)) next.add(idx);
    });
    this.setCols.set(next);
  }

  clearSetCols(): void {
    this.setCols.set(new Set());
  }

  async copyAndClose(): Promise<void> {
    const sql = this.generatedSql();
    if (!sql) return;
    await navigator.clipboard.writeText(sql);
    this.dialogRef.close({ count: this.data.rows.length });
  }
}
