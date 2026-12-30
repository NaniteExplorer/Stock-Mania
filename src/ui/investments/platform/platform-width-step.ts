/**
 * Bar widths without inline styles (DESIGN.md bans style=): a percent snaps to the
 * nearest 5% step, rendered by `[data-w="N"]` rules in platform.module.css. The exact
 * value stays in the element's accessible label/title.
 */
export function widthStep(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  return Math.min(100, Math.max(5, Math.round(percent / 5) * 5));
}
