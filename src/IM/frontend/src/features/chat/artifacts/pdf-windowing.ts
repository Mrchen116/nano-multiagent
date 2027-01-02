/** Geometry and viewport-window helpers for `PdfArtifactView`. */

export const PDF_RENDER_WINDOW_MARGIN = "900px 0px";

/** Pick the PDF page covering the largest visible area inside `scrollport`.
 *
 * Uses visible intersection area rather than full-page intersection ratio so zoomed
 * pages (150%–400%) or narrow sidebars always track the page actually filling the viewport.
 * Equal-area ties break by proximity to the scrollport's vertical center.
 */
export function resolveMostVisiblePdfPage(scrollport: HTMLElement): number | null {
  const spRect = scrollport.getBoundingClientRect();
  if (spRect.width <= 0 || spRect.height <= 0) return null;

  const pages = scrollport.querySelectorAll<HTMLElement>("[data-pdf-page]");
  if (pages.length === 0) return null;

  const spCenterY = spRect.top + spRect.height / 2;
  let bestAreaPage: number | null = null;
  let bestArea = 0;
  let bestAreaCenterDist = Number.POSITIVE_INFINITY;

  let bestVerticalPage: number | null = null;
  let bestVertical = 0;
  let bestVerticalCenterDist = Number.POSITIVE_INFINITY;

  for (const el of pages) {
    const pageNum = Number(el.dataset.pdfPage);
    if (!Number.isInteger(pageNum) || pageNum < 1) continue;
    const r = el.getBoundingClientRect();
    const overlapH = Math.max(0, Math.min(spRect.bottom, r.bottom) - Math.max(spRect.top, r.top));
    if (overlapH <= 0) continue;

    const centerDist = Math.abs(r.top + r.height / 2 - spCenterY);
    const overlapW = Math.max(0, Math.min(spRect.right, r.right) - Math.max(spRect.left, r.left));

    if (overlapW > 0) {
      const area = overlapW * overlapH;
      if (area > bestArea + 1 || (Math.abs(area - bestArea) <= 1 && centerDist < bestAreaCenterDist)) {
        bestArea = area;
        bestAreaCenterDist = centerDist;
        bestAreaPage = pageNum;
      }
    }

    if (
      overlapH > bestVertical + 1 ||
      (Math.abs(overlapH - bestVertical) <= 1 && centerDist < bestVerticalCenterDist)
    ) {
      bestVertical = overlapH;
      bestVerticalCenterDist = centerDist;
      bestVerticalPage = pageNum;
    }
  }

  return bestAreaPage ?? bestVerticalPage;
}

/** Compute the bounded set of 1-based PDF page numbers that should stay rendered. */
export function computeRenderedPdfPages(
  numPages: number,
  observedPages: ReadonlySet<number>,
  currentPage: number,
  jumpPage: number | null,
): Set<number> {
  const next = new Set<number>();
  if (numPages <= 0) return next;
  for (const p of observedPages) {
    if (p >= 1 && p <= numPages) next.add(p);
  }
  for (const p of [currentPage - 1, currentPage, currentPage + 1]) {
    if (p >= 1 && p <= numPages) next.add(p);
  }
  if (jumpPage !== null && jumpPage >= 1 && jumpPage <= numPages) {
    next.add(jumpPage);
  }
  return next;
}
