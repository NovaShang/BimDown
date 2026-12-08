/**
 * Is a world-frame `mesh_file` GLB where its element is? (spec readme,
 * "mesh_file GLBs"). Shared by `bimdown validate` and the editor's 3D view
 * (editor/src/three/utils/meshCheck.ts re-exports this file): keep it import-free.
 *
 * Boxes are in the glTF / three.js frame, project units: (x, z, -y) of BimDown.
 */

export type Vec3 = [number, number, number];

export interface PlanBounds { minX: number; minY: number; maxX: number; maxY: number }

/**
 * Plan bounds of an element's own geometry, null when it has none. CSV-only
 * rows (e.g. a railing exported without a path) come in as a point at the
 * origin, which counts as no geometry.
 */
export function pointsBounds(pts: readonly { x: number; y: number }[]): PlanBounds | null {
  if (pts.length === 0) return null;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const b = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  if (b.minX === 0 && b.maxX === 0 && b.minY === 0 && b.maxY === 0) return null;
  return b;
}

/**
 * False when a world-frame GLB box clearly is not where the element is: its
 * plan centre is away from the element's own geometry, or (no own geometry)
 * it is centred on the project origin. Catches GLBs written around their own
 * centre (pre-spec Revit exports), which would otherwise pile up at the origin.
 */
export function meshBoxMatches(own: PlanBounds | null, box: { min: Vec3; max: Vec3 }, unitsPerMetre = 1): boolean {
  const c = [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2);
  const diag = Math.hypot(...[0, 1, 2].map(i => box.max[i] - box.min[i]));
  const centredOnOrigin = Math.hypot(c[0], c[1], c[2]) <= 0.01 * diag + 0.01 * unitsPerMetre;
  if (!own) return !centredOnOrigin;
  const ex = (own.minX + own.maxX) / 2, ey = (own.minY + own.maxY) / 2;
  const refDiag = Math.hypot(own.maxX - own.minX, own.maxY - own.minY);
  // plan centre of the GLB: three (x, -z) = BimDown (x, y)
  const off = Math.hypot(c[0] - ex, -c[2] - ey);
  if (off > Math.max(unitsPerMetre, 0.2 * refDiag)) return false;
  return !(centredOnOrigin && Math.hypot(ex, ey) > unitsPerMetre);
}
