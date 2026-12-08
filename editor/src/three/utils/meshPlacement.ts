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
import { meshBoxMatches, pointsBounds, type PlanBounds, type Vec3 } from './meshCheck.ts';

export type { Vec3 };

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
export function planBounds(el: CanonicalElement): PlanBounds | null {
  return pointsBounds(el.geometry === 'point' ? [el.position]
    : el.geometry === 'polygon' ? el.vertices
    : [el.start, el.end]);
}

/** three.js point to show a placeholder for the element (its own position, never the world origin). */
export function elementAnchor(el: CanonicalElement, levelElevation: number, unitsPerMetre = 1): Vec3 | null {
  const p = meshPlacement(el, levelElevation, unitsPerMetre);
  if (p.frame === 'local') return p.position;
  const b = planBounds(el);
  if (!b) return null;
  return [(b.minX + b.maxX) / 2, levelElevation + num(el.attrs.base_offset), -(b.minY + b.maxY) / 2];
}

/** Sanity check for a world-frame GLB (three.js box, project units); same rule as `bimdown validate`. */
export function worldMeshMatches(
  el: CanonicalElement, box: { min: Vec3; max: Vec3 }, unitsPerMetre = 1,
): boolean {
  return meshBoxMatches(planBounds(el), box, unitsPerMetre);
}
