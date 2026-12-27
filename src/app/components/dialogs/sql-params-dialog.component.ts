import { Component, computed, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatButtonModule } from "@angular/material/button";
import {
  applySqlParams,
  type SqlParamEntry,
  type SqlParamValueType,
} from "../../utils/sql-params";

export interface SqlParamsDialogData {
  sql: string;
  params: SqlParamEntry[];
  actionLabel?: string;
}

@Component({
  selector: "app-sql-params-dialog",
  standalone: true,
  imports: [FormsModule, MatDialogModule, MatButtonModule],
  template: `
    <div class="dialog-header">
      <div>
        <h2 mat-dialog-title>Parâmetros da Consulta</h2>
        <p class="subtitle">
          Preencha {{ entries().length }} {{ entries().length === 1 ? 'parâmetro' : 'parâmetros' }}
          antes de {{ (data.actionLabel || 'executar').toLowerCase() }}.
        </p>
      </div>
      <button mat-icon-button mat-dialog-close aria-label="Fechar">
        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
      </button>
    </div>

    <mat-dialog-content class="dialog-body">
      <div class="params-list">
        @for (item of entries(); track item.name; let idx = $index) {
          <div class="param-row">
            <div class="param-name-col">
              <span class="param-badge">:{{ item.name }}</span>
              @if (item.occurrences > 1) {
                <span class="occ-count">{{ item.occurrences }}x</span>
              }
            </div>

            <input
              type="text"
              class="param-input"
              [disabled]="item.type === 'null'"
              [ngModel]="item.value"
              (ngModelChange)="updateValue(idx, $event)"
              [placeholder]="placeholderFor(item.type)"
              [attr.autofocus]="idx === 0 ? true : null"
              (keydown.enter)="confirm()"
            />

            <div class="fa-select-wrap">
              <select
                class="type-select"
                [ngModel]="item.type"
                (ngModelChange)="updateType(idx, $event)"
                title="Tipo de formatação do parâmetro no SQL"
              >
                <option value="auto">Auto</option>
                <option value="text">Texto ('...')</option>
                <option value="number">Número</option>
                <option value="null">NULL</option>
                <option value="raw">SQL livre</option>
              </select>
              <i class="fa-solid fa-chevron-down select-chevron" aria-hidden="true"></i>
            </div>
          </div>
        }
      </div>

      <div class="preview-block">
        <div class="preview-label">SQL resultante</div>
        <pre class="preview-code">{{ resolvedSql() }}</pre>
      </div>
    </mat-dialog-content>

    <mat-dialog-actions align="end" class="dialog-footer">
      <button mat-button mat-dialog-close>Cancelar</button>
      <button mat-flat-button color="primary" (click)="confirm()">
        <i class="fa-solid fa-play" aria-hidden="true"></i>
        {{ data.actionLabel || 'Executar' }}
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
        font-size: 11.5px;
        color: var(--app-text-muted);
      }
    }

    .dialog-body {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 16px 22px !important;
      max-height: 68vh;
    }

    .params-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .param-row {
      display: grid;
      grid-template-columns: minmax(130px, 180px) 1fr 118px;
      align-items: center;
      gap: 8px;
    }

    .param-name-col {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .param-badge {
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 12px;
      font-weight: 600;
      color: var(--app-accent);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .occ-count {
      font-size: 10px;
      padding: 0 5px;
      border-radius: 99px;
      background: var(--app-surface-2);
      color: var(--app-text-subtle);
      flex-shrink: 0;
    }

    .param-input {
      height: 34px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-code-bg);
      color: var(--app-text);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 12px;
      outline: none;

      &:focus {
        border-color: var(--app-accent);
      }

      &:disabled {
        opacity: 0.45;
      }
    }

    .type-select {
      height: 34px;
      padding: 0 8px;
      border-radius: 7px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-surface-2);
      color: var(--app-text);
      font-size: 11.5px;
      outline: none;
    }

    .preview-block {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .preview-label {
      font-size: 11px;
      font-weight: 500;
      color: var(--app-text-muted);
    }

    .preview-code {
      margin: 0;
      max-height: 140px;
      overflow: auto;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
      color: var(--app-text);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 11.5px;
      line-height: 1.5;
      white-space: pre-wrap;
    }

    .dialog-footer {
      padding: 10px 20px !important;
      border-top: 1px solid var(--app-border);
    }
  `],
})
export class SqlParamsDialogComponent {
  readonly data = inject<SqlParamsDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<SqlParamsDialogComponent>);

  readonly entries = signal<SqlParamEntry[]>(
    this.data.params.map((p) => ({ ...p })),
  );

  readonly resolvedSql = computed(() => applySqlParams(this.data.sql, this.entries()));

  placeholderFor(type: SqlParamValueType): string {
    switch (type) {
      case "null":
        return "NULL";
      case "number":
        return "Ex.: 42 ou 19.90";
      case "text":
        return "Ex.: 00123 ou Maria";
      case "raw":
        return "Ex.: CURRENT_DATE ou 1, 2, 3";
      default:
        return "Valor (vazio = NULL)";
    }
  }

  updateValue(idx: number, value: string): void {
    this.entries.update((list) =>
      list.map((item, i) => (i === idx ? { ...item, value } : item)),
    );
  }

  updateType(idx: number, type: SqlParamValueType): void {
    this.entries.update((list) =>
      list.map((item, i) => (i === idx ? { ...item, type } : item)),
    );
  }

  confirm(): void {
    this.dialogRef.close({
      entries: this.entries(),
      resolvedSql: this.resolvedSql(),
    });
  }
}
