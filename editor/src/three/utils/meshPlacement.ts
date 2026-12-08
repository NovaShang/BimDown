/**
 * Where a `mesh_file` GLB goes in the 3D scene (spec readme, "mesh_file GLBs").
 *
 * GLBs are glTF: metres, +Y up, glTF (X, Y, Z) = BimDown (x, z, -y), which is
 * also the editor's three.js frame (scaled to project units).
 * - local: `mesh` rows and point elements. Vertices are relative to the
 *   insertion point: translate(origin) · rotateY(rotation) · vertex. A `mesh`
 *   row's z is absolute; a point element sits at level elevation + base_offset.
 * - world: every other table. Vertices are absolute project coordinates.
 */
import type { CanonicalElement } from '../../model/elements.ts';

export type Vec3 = [number, number, number];

export interface MeshPlacement {
  frame: 'local' | 'world';
  /** three.js position of the GLB origin (project units). */
  position: Vec3;
  /** Radians about +Y (BimDown rotation, CCW about +Z). */
  rotationY: number;
  /** GLB metres → project units. */
  scale: number;
}

const num = (v: string | undefined) => {
  const n = parseFloat(v ?? '');
  return Number.isFinite(n) ? n : 0;
};

export function meshPlacement(el: CanonicalElement, levelElevation: number, unitsPerMetre = 1): MeshPlacement {
  const rotationY = num(el.attrs.rotation) * Math.PI / 180;
  if (el.tableName === 'mesh') {
    // x/y/z straight from the row; z is absolute (level_id only tags the storey).
    const x = num(el.attrs.x), y = num(el.attrs.y), z = num(el.attrs.z);
    return { frame: 'local', position: [x, z, -y], rotationY, scale: unitsPerMetre };
  }
  if (el.geometry === 'point') {
    const z = levelElevation + num(el.attrs.base_offset);
    return { frame: 'local', position: [el.position.x, z, -el.position.y], rotationY, scale: unitsPerMetre };
  }
  return { frame: 'world', position: [0, 0, 0], rotationY: 0, scale: unitsPerMetre };
}

/** Plan bounds of the element's own geometry, null when it has none (e.g. an unhosted railing row). */
export function planBounds(el: CanonicalElement): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const pts = el.geometry === 'point' ? [el.position]
    : el.geometry === 'polygon' ? el.vertices
    : [el.start, el.end];
  if (pts.length === 0) return null;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const b = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  // CSV-only rows without geometry come in as a zero-length line at the origin
  if (b.minX === 0 && b.maxX === 0 && b.minY === 0 && b.maxY === 0) return null;
  return b;
}

/** three.js point to show a placeholder for the element (its own position, never the world origin). */
export function elementAnchor(el: CanonicalElement, levelElevation: number, unitsPerMetre = 1): Vec3 | null {
  const p = meshPlacement(el, levelElevation, unitsPerMetre);
  if (p.frame === 'local') return p.position;
  const b = planBounds(el);
  if (!b) return null;
  return [(b.minX + b.maxX) / 2, levelElevation + num(el.attrs.base_offset), -(b.minY + b.maxY) / 2];
}

/**
 * Sanity check for a world-frame GLB (three.js box, project units): false when
 * it clearly is not where the element is. Catches GLBs written around their
 * own centre (pre-spec Revit exports), which would otherwise pile up at the
 * project origin.
 */
export function worldMeshMatches(
  el: CanonicalElement, box: { min: Vec3; max: Vec3 }, unitsPerMetre = 1,
): boolean {
  const c: Vec3 = [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2) as Vec3;
  const size: Vec3 = [0, 1, 2].map(i => box.max[i] - box.min[i]) as Vec3;
  const diag = Math.hypot(...size);
  const centredOnOrigin = Math.hypot(...c) <= 0.01 * diag + 0.01 * unitsPerMetre;
  const b = planBounds(el);
  if (!b) return !centredOnOrigin;
  const ex = (b.minX + b.maxX) / 2, ey = (b.minY + b.maxY) / 2;
  const refDiag = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  // plan centre of the GLB: three (x, -z) = BimDown (x, y)
  const off = Math.hypot(c[0] - ex, -c[2] - ey);
  if (off > Math.max(unitsPerMetre, 0.2 * refDiag)) return false;
  return !(centredOnOrigin && Math.hypot(ex, ey) > unitsPerMetre);
}
