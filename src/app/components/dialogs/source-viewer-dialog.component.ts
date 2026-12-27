import { Component, inject } from "@angular/core";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatButtonModule } from "@angular/material/button";
import { MatSnackBar, MatSnackBarModule } from "@angular/material/snack-bar";

export interface SourceViewerDialogData {
  title: string;
  subtitle?: string;
  content: string;
  allowOpenInEditor?: boolean;
}

@Component({
  selector: "app-source-viewer-dialog",
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, MatSnackBarModule],
  template: `
    <div class="dialog-header">
      <div>
        <h2 mat-dialog-title>{{ data.title }}</h2>
        @if (data.subtitle) {
          <p class="subtitle">{{ data.subtitle }}</p>
        }
      </div>
      <button mat-icon-button mat-dialog-close aria-label="Fechar">
        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
      </button>
    </div>

    <mat-dialog-content class="code-container">
      <pre class="code-block">{{ data.content }}</pre>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button mat-stroked-button (click)="copy()">
        <i class="fa-regular fa-copy" aria-hidden="true"></i>
        Copiar
      </button>
      @if (data.allowOpenInEditor) {
        <button mat-flat-button color="primary" (click)="openInEditor()">
          <i class="fa-solid fa-terminal" aria-hidden="true"></i>
          Abrir no Editor SQL
        </button>
      }
      <button mat-button mat-dialog-close>Fechar</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .dialog-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      padding: 14px 18px 8px 20px;
      border-bottom: 1px solid var(--app-border);

      h2 {
        margin: 0;
        padding: 0;
        font-size: 15px;
        font-weight: 600;
        line-height: 1.3;
        color: var(--app-text);
      }

      .subtitle {
        margin: 2px 0 0;
        font-size: 11px;
        color: var(--app-text-muted);
      }
    }

    .code-container {
      padding: 14px 20px !important;
      max-height: 62vh;
    }

    .code-block {
      margin: 0;
      padding: 14px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-code-bg);
      color: var(--app-text);
      font-family: 'JetBrains Mono', 'Fira Code', Consolas, monospace;
      font-size: 12px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
      user-select: text;
    }
  `],
})
export class SourceViewerDialogComponent {
  readonly data = inject<SourceViewerDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<SourceViewerDialogComponent>);
  private readonly snackBar = inject(MatSnackBar);

  async copy(): Promise<void> {
    await navigator.clipboard.writeText(this.data.content);
    this.snackBar.open("Conteúdo copiado para a área de transferência.", "OK", {
      duration: 2000,
    });
  }

  openInEditor(): void {
    this.dialogRef.close({ action: "open_in_editor" });
  }
}
