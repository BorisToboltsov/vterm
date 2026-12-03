/** Source line at the top of a Markdown preview, including a place inside tall blocks. */
export function previewTopLine(container: HTMLElement): number {
  const top = container.getBoundingClientRect().top;
  let nearest: { line: number; distance: number } | null = null;
  for (const block of container.querySelectorAll<HTMLElement>("[data-md-start][data-md-end]")) {
    const start = Number(block.dataset.mdStart);
    const end = Number(block.dataset.mdEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) continue;
    const rect = block.getBoundingClientRect();
    const height = Math.max(rect.height, 1);
    const distance = top < rect.top ? rect.top - top : top >= rect.bottom ? top - rect.bottom : 0;
    const fraction = Math.max(0, Math.min(1, (top - rect.top) / height));
    const line = Math.min(end, start + Math.floor(fraction * (end - start + 1) + 1e-6));
    if (!nearest || distance < nearest.distance) nearest = { line, distance };
    if (distance === 0) break;
  }
  return nearest?.line ?? 1;
}

/** Scroll to the block containing a source line, at the corresponding place in it. */
export function scrollPreviewToLine(container: HTMLElement, line: number): void {
  const top = container.getBoundingClientRect().top;
  let nearest: { offset: number; distance: number; span: number } | null = null;
  for (const block of container.querySelectorAll<HTMLElement>("[data-md-start][data-md-end]")) {
    const start = Number(block.dataset.mdStart);
    const end = Number(block.dataset.mdEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) continue;
    const distance = line < start ? start - line : line > end ? line - end : 0;
    const span = end - start;
    const rect = block.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (line - start) / (span + 1)));
    const offset = container.scrollTop + rect.top - top + fraction * rect.height;
    if (!nearest || distance < nearest.distance || (distance === nearest.distance && span < nearest.span)) {
      nearest = { offset, distance, span };
    }
  }
  if (nearest) container.scrollTop = nearest.offset;
}
