import { Component, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatSelectModule } from "@angular/material/select";
import { MatButtonModule } from "@angular/material/button";
import type { FolderRecord } from "../../models/db.models";
import { TauriApiService } from "../../services/tauri-api.service";

export interface FolderDialogData {
  folders: FolderRecord[];
  editingFolder: FolderRecord | null;
  defaultParentId: string | null;
}

@Component({
  selector: "app-folder-dialog",
  standalone: true,
  imports: [
    FormsModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
  ],
  template: `
    <div class="dialog-header">
      <h2 mat-dialog-title>
        {{ data.editingFolder ? 'Editar Agrupamento / Pasta' : 'Novo Agrupamento / Pasta' }}
      </h2>
      <button mat-icon-button mat-dialog-close aria-label="Fechar">
        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
      </button>
    </div>

    <mat-dialog-content class="form-body">
      <mat-form-field appearance="outline" class="full-width">
        <mat-label>Nome do Agrupamento</mat-label>
        <input
          matInput
          [(ngModel)]="name"
          placeholder="Ex.: Cliente Alpha, Produção, Homologação"
          (keydown.enter)="save()"
          cdkFocusInitial
        />
      </mat-form-field>

      <mat-form-field appearance="outline" class="full-width">
        <mat-label>Pasta Pai (Opcional)</mat-label>
        <mat-select [(ngModel)]="parentId">
          <mat-option value="">(Raiz)</mat-option>
          @for (f of availableParents; track f.id) {
            <mat-option [value]="f.id">{{ f.name }}</mat-option>
          }
        </mat-select>
      </mat-form-field>

      <div class="color-section">
        <span class="label">Cor do agrupamento</span>
        <div class="color-dots">
          @for (c of colors; track c) {
            <button
              type="button"
              class="color-dot"
              [class.selected]="color === c"
              [style.background]="c"
              (click)="color = c"
            ></button>
          }
        </div>
      </div>

      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>Cancelar</button>
      <button mat-flat-button color="primary" [disabled]="saving()" (click)="save()">
        {{ saving() ? 'Salvando...' : 'Salvar' }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [`
    .dialog-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px 8px 20px;
      border-bottom: 1px solid var(--app-border);

      h2 {
        margin: 0;
        padding: 0;
        font-size: 15px;
        font-weight: 600;
      }
    }

    .form-body {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding-top: 16px !important;
      min-width: 380px;
    }

    .full-width {
      width: 100%;
    }

    .color-section {
      display: flex;
      flex-direction: column;
      gap: 8px;

      .label {
        font-size: 12px;
        color: var(--app-text-muted);
      }

      .color-dots {
        display: flex;
        gap: 10px;
      }

      .color-dot {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        border: 2px solid transparent;
        cursor: pointer;
        transition: transform 0.12s ease;

        &.selected {
          border-color: var(--app-text);
          transform: scale(1.15);
        }
      }
    }

    .error-box {
      padding: 8px 12px;
      border-radius: 6px;
      background: var(--app-danger-soft);
      color: var(--app-danger);
      font-size: 12px;
    }
  `],
})
export class FolderDialogComponent {
  readonly data = inject<FolderDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<FolderDialogComponent>);
  private readonly api = inject(TauriApiService);

  readonly colors = ["#38bdf8", "#ef4444", "#f59e0b", "#10b981", "#a855f7", "#ec4899", "#64748b"];
  readonly availableParents = this.data.folders.filter(
    (f) => f.id !== this.data.editingFolder?.id,
  );

  name = this.data.editingFolder?.name ?? "";
  parentId = this.data.editingFolder?.parent_id ?? this.data.defaultParentId ?? "";
  color = this.data.editingFolder?.color ?? "#38bdf8";

  readonly saving = signal(false);
  readonly error = signal<string | null>(null);

  async save(): Promise<void> {
    if (!this.name.trim()) {
      this.error.set("Informe o nome do agrupamento.");
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      if (this.data.editingFolder) {
        await this.api.updateFolder({
          id: this.data.editingFolder.id,
          parent_id: this.parentId || null,
          name: this.name.trim(),
          color: this.color,
        });
      } else {
        await this.api.createFolder({
          parent_id: this.parentId || null,
          name: this.name.trim(),
          color: this.color,
        });
      }
      this.dialogRef.close(true);
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.saving.set(false);
    }
  }
}
