import { signal } from "@angular/core";

let measureCanvas: HTMLCanvasElement | null = null;

function measureTextWidth(text: string, font = '12px Inter, "Segoe UI", sans-serif'): number {
  if (typeof document === "undefined") return text.length * 7.5;
  if (!measureCanvas) {
    measureCanvas = document.createElement("canvas");
  }
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return text.length * 7.5;
  ctx.font = font;
  return ctx.measureText(text).width;
}

/**
 * Controlador reutilizável de largura de colunas com Signals para todas as tabelas:
 * - Arrastar borda (startResize)
 * - Duplo clique na borda para auto-ajustar ao conteúdo (autoFitColumn)
 * - Expandir / Compactar todas as colunas (autoFitAll / resetWidths)
 */
export class ColumnResizer {
  private baseWidths: number[];
  private readonly minWidth: number;
  private readonly maxAutoFitWidth: number;

  readonly widths = signal<number[]>([]);
  readonly isExpandedAll = signal(false);

  constructor(initialWidths: number[], minWidth = 70, maxAutoFitWidth = 960) {
    this.baseWidths = [...initialWidths];
    this.minWidth = minWidth;
    this.maxAutoFitWidth = maxAutoFitWidth;
    this.widths.set([...initialWidths]);
  }

  resetTo(newInitialWidths: number[]): void {
    this.baseWidths = [...newInitialWidths];
    this.widths.set([...newInitialWidths]);
    this.isExpandedAll.set(false);
  }

  startResize(colIndex: number, event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const current = this.widths();
    const startWidth = current[colIndex] ?? this.baseWidths[colIndex] ?? 160;

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(this.minWidth, Math.round(startWidth + (ev.clientX - startX)));
      this.widths.update((arr) => {
        const copy = [...arr];
        copy[colIndex] = next;
        return copy;
      });
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  autoFitColumn(colIndex: number, samples: string[]): void {
    let maxPx = this.minWidth;
    for (const sample of samples) {
      if (!sample) continue;
      for (const line of sample.split(/\r?\n/)) {
        const px = measureTextWidth(line) + 34;
        if (px > maxPx) maxPx = px;
      }
    }
    const clamped = Math.min(Math.max(Math.ceil(maxPx), this.minWidth), this.maxAutoFitWidth);
    this.widths.update((arr) => {
      const copy = [...arr];
      copy[colIndex] = clamped;
      return copy;
    });
  }

  toggleExpandAll(samplesPerColumn: string[][]): void {
    if (this.isExpandedAll()) {
      this.widths.set([...this.baseWidths]);
      this.isExpandedAll.set(false);
      return;
    }

    const computed = samplesPerColumn.map((samples, idx) => {
      let maxPx = this.minWidth;
      for (const sample of samples) {
        if (!sample) continue;
        for (const line of sample.split(/\r?\n/)) {
          const px = measureTextWidth(line) + 34;
          if (px > maxPx) maxPx = px;
        }
      }
      const fallback = this.baseWidths[idx] ?? 160;
      return Math.min(
        Math.max(Math.ceil(maxPx), this.minWidth, Math.min(fallback, 110)),
        this.maxAutoFitWidth,
      );
    });

    this.widths.set(computed);
    this.isExpandedAll.set(true);
  }
}
