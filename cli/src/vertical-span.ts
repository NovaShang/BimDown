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

type SpanAttrs = { base_level_id?: string; top_level_id?: string; top_offset?: string | number; base_offset?: string | number; height?: string | number };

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

/**
 * Elevation of the base level of an element in global/: its base_level_id, else the
 * lowest level (the spec requires base_level_id there; `bimdown query` hydrates a blank
 * one the same way). Undefined when there are no levels.
 */
export function globalBaseElevation(attrs: SpanAttrs, levelElevations: Map<string, number>): number | undefined {
  const explicit = attrs.base_level_id ? levelElevations.get(attrs.base_level_id) : undefined;
  if (explicit !== undefined) return explicit;
  let lowest: number | undefined;
  for (const e of levelElevations.values()) if (lowest === undefined || e < lowest) lowest = e;
  return lowest;
}

/**
 * Does a multi-storey (global/) element stand on the level at `levelElevation`:
 * bottom (base level + base_offset) at or below the level, top above it? A wall
 * ending at a level's floor doesn't divide that level's rooms or host its doors.
 * Without levels it counts everywhere. `tolerance` in project units.
 */
export function standsOnLevel(
  attrs: SpanAttrs,
  levelElevation: number,
  levelElevations: Map<string, number>,
  tolerance = 1e-6,
): boolean {
  const base = globalBaseElevation(attrs, levelElevations);
  if (base === undefined) return true;
  const bottom = base + num(attrs.base_offset);
  const top = spanTop(attrs, base, levelElevations) ?? Infinity;
  return bottom <= levelElevation + tolerance && top > levelElevation + tolerance;
}
