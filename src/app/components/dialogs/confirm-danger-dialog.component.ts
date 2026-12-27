import { Component, inject } from "@angular/core";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatButtonModule } from "@angular/material/button";

export interface ConfirmDangerDialogData {
  title: string;
  subtitle?: string;
  bullets?: string[];
  details?: Array<{ label: string; value: string }>;
  codePreview?: string;
  warningNote?: string;
  confirmLabel: string;
  cancelLabel?: string;
}

@Component({
  selector: "app-confirm-danger-dialog",
  standalone: true,
  imports: [MatDialogModule, MatButtonModule],
  template: `
    <div class="danger-header">
      <i class="fa-solid fa-shield-halved danger-ic" aria-hidden="true"></i>
      <div>
        <h2 mat-dialog-title>{{ data.title }}</h2>
        @if (data.subtitle) {
          <p class="subtitle">{{ data.subtitle }}</p>
        }
      </div>
    </div>

    <mat-dialog-content class="danger-body">
      @if (data.details?.length) {
        <div class="details-grid">
          @for (d of data.details; track d.label) {
            <div>
              <span class="detail-label">{{ d.label }}:</span>
              <strong class="detail-val">{{ d.value }}</strong>
            </div>
          }
        </div>
      }

      @if (data.bullets?.length) {
        <ul class="bullet-list">
          @for (b of data.bullets; track $index) {
            <li>{{ b }}</li>
          }
        </ul>
      }

      @if (data.codePreview) {
        <pre class="code-preview">{{ data.codePreview }}</pre>
      }

      @if (data.warningNote) {
        <div class="warn-note">{{ data.warningNote }}</div>
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>{{ data.cancelLabel || 'Cancelar' }}</button>
      <button mat-flat-button color="warn" class="danger-btn" (click)="dialogRef.close(true)">
        {{ data.confirmLabel }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [`
    .danger-header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 14px 20px;
      background: var(--app-danger-soft);
      color: var(--app-danger);
      border-bottom: 1px solid var(--app-border);

      .danger-ic {
        font-size: 18px;
      }

      h2 {
        margin: 0;
        padding: 0;
        font-size: 15px;
        font-weight: 700;
      }

      .subtitle {
        margin: 2px 0 0;
        font-size: 11px;
        color: var(--app-text-muted);
      }
    }

    .danger-body {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding-top: 14px !important;
      font-size: 12px;
    }

    .details-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      padding: 10px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);

      .detail-label {
        color: var(--app-text-muted);
        margin-right: 4px;
      }

      .detail-val {
        color: var(--app-text);
      }
    }

    .bullet-list {
      margin: 0;
      padding: 10px 10px 10px 26px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
      color: var(--app-danger);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .code-preview {
      margin: 0;
      max-height: 150px;
      overflow: auto;
      padding: 10px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
      font-family: 'JetBrains Mono', Consolas, monospace;
      font-size: 11px;
      color: var(--app-text);
      white-space: pre-wrap;
    }

    .warn-note {
      padding: 10px;
      border-radius: 8px;
      background: var(--app-warn-soft);
      color: var(--app-warn);
      font-size: 11px;
      line-height: 1.45;
    }

    .danger-btn {
      background-color: #e11d48 !important;
      color: #ffffff !important;
    }
  `],
})
export class ConfirmDangerDialogComponent {
  readonly data = inject<ConfirmDangerDialogData>(MAT_DIALOG_DATA);
  readonly dialogRef = inject(MatDialogRef<ConfirmDangerDialogComponent>);
}
