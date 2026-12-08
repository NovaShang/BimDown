/**
 * Vertical extent of a vertical_span element (spec csv-schema/base/vertical_span.yaml):
 *   bottom = base level elevation + base_offset
 *   top    = top level elevation + top_offset, where a blank (or unknown) top_level_id
 *            means the level immediately above the base level.
 * `height` is computed from the two; it is only read as a fallback when there is no
 * level to anchor the top to (a blank top_level_id on the highest level).
 *
 * Shared with the editor (editor/src/geometry/verticalSpan.ts): keep it import-free.
 */

type SpanAttrs = { top_level_id?: string; top_offset?: string | number; base_offset?: string | number; height?: string | number };

const num = (v: string | number | undefined): number => {
  const n = typeof v === 'number' ? v : parseFloat(v ?? '');
  return Number.isFinite(n) ? n : 0;
};

/** Elevation of the level immediately above `baseElevation`, or undefined on the top level. */
export function levelAbove(baseElevation: number, elevations: Iterable<number>): number | undefined {
  let best: number | undefined;
  for (const e of elevations) if (e > baseElevation + 1e-6 && (best === undefined || e < best)) best = e;
  return best;
}

/** Absolute top of a vertical-span element whose base level sits at `baseLevelElevation`. */
export function spanTop(attrs: SpanAttrs, baseLevelElevation: number, levelElevations: Map<string, number>): number | undefined {
  const explicit = attrs.top_level_id ? levelElevations.get(attrs.top_level_id) : undefined;
  const topLevel = explicit ?? levelAbove(baseLevelElevation, levelElevations.values());
  return topLevel === undefined ? undefined : topLevel + num(attrs.top_offset);
}

/**
 * Base offset and height of a vertical-span element. When the top cannot be resolved,
 * the height is `attrs.height` (if positive) or `fallbackHeight`. Never below 0.01.
 */
export function verticalSpan(
  attrs: SpanAttrs,
  baseLevelElevation: number,
  levelElevations: Map<string, number>,
  fallbackHeight: number,
): { height: number; baseOffset: number; resolved: boolean } {
  const baseOffset = num(attrs.base_offset);
  const top = spanTop(attrs, baseLevelElevation, levelElevations);
  if (top !== undefined) return { height: Math.max(top - (baseLevelElevation + baseOffset), 0.01), baseOffset, resolved: true };
  const h = num(attrs.height);
  return { height: h > 0 ? h : fallbackHeight, baseOffset, resolved: false };
}
