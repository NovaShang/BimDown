import { describe, it, expect } from 'vitest';
import { Mesh, BoxGeometry, MeshStandardMaterial, Group, Color } from 'three';
import type { CanonicalElement } from '../../model/elements.ts';
import { meshPlacement, elementAnchor, worldMeshMatches, planBounds } from './meshPlacement.ts';
import { applyHighlight, cloneWithOwnMaterials } from './meshMaterials.ts';

const meshRow = (attrs: Record<string, string>): CanonicalElement => ({
  geometry: 'point', id: 'ms-1', tableName: 'mesh', discipline: 'architectural',
  position: { x: parseFloat(attrs.x ?? '0'), y: parseFloat(attrs.y ?? '0') }, width: 0.3, height: 0.3, attrs,
});
const slab = (pts: [number, number][], attrs: Record<string, string> = {}): CanonicalElement => ({
  geometry: 'polygon', id: 'sl-1', tableName: 'slab', discipline: 'architectural',
  vertices: pts.map(([x, y]) => ({ x, y })), attrs: { mesh_file: 'mesh/sl-1.glb', ...attrs },
});

describe('mesh_file placement (spec "mesh_file GLBs")', () => {
  it('mesh rows: local frame at x/y/z, z absolute (level elevation not added), rotation CCW', () => {
    const p = meshPlacement(meshRow({ x: '7', y: '-7.5', z: '7.6', rotation: '90', level_id: 'lv-3' }), 7.6);
    expect(p.frame).toBe('local');
    expect(p.position).toEqual([7, 7.6, 7.5]);
    expect(p.rotationY).toBeCloseTo(Math.PI / 2);
  });

  it('point elements: local frame at the point, level elevation + base_offset', () => {
    const eq: CanonicalElement = {
      geometry: 'point', id: 'eq-1', tableName: 'equipment', discipline: 'mep',
      position: { x: 2, y: 3 }, width: 1, height: 1, attrs: { base_offset: '0.5', rotation: '30', mesh_file: 'mesh/eq-1.glb' },
    };
    const p = meshPlacement(eq, 4);
    expect(p).toMatchObject({ frame: 'local', position: [2, 4.5, -3] });
    expect(p.rotationY).toBeCloseTo(Math.PI / 6);
  });

  it('other tables: world frame, no transform; scale follows project units', () => {
    expect(meshPlacement(slab([[0, 0], [1, 0], [1, 1]]), 3)).toEqual({ frame: 'world', position: [0, 0, 0], rotationY: 0, scale: 1 });
    expect(meshPlacement(slab([[0, 0], [1, 0], [1, 1]]), 3, 1000).scale).toBe(1000);
  });

  it('placeholders go to the element, not the world origin', () => {
    expect(elementAnchor(slab([[10, 20], [14, 20], [14, 24]], { base_offset: '0.2' }), 3)).toEqual([12, 3.2, -22]);
    const unhosted: CanonicalElement = {
      geometry: 'line', id: 'rl-1', tableName: 'railing', discipline: 'architectural',
      start: { x: 0, y: 0 }, end: { x: 0, y: 0 }, strokeWidth: 0.08, attrs: {},
    };
    expect(planBounds(unhosted)).toBeNull();
    expect(elementAnchor(unhosted, 0)).toBeNull();
  });

  it('world GLB must sit on the element; a GLB centred on its own origin (old export) is rejected', () => {
    // rac_advanced sl-1: 66 x 54 m slab centred at (23.34, 3.65), top at 3.8
    const el = slab([[-9.7, -23.2], [56.4, -23.2], [56.4, 30.5], [-9.7, 30.5]]);
    const world = { min: [-9.7, 3.535, -30.5] as [number, number, number], max: [56.4, 3.8, 23.2] as [number, number, number] };
    expect(worldMeshMatches(el, world)).toBe(true);
    const centred = { min: [-33, -0.13, -27] as [number, number, number], max: [33, 0.13, 27] as [number, number, number] };
    expect(worldMeshMatches(el, centred)).toBe(false);
    // no geometry to compare with: only a GLB centred on the origin is suspicious
    const unhosted: CanonicalElement = {
      geometry: 'line', id: 'rl-1', tableName: 'railing', discipline: 'architectural',
      start: { x: 0, y: 0 }, end: { x: 0, y: 0 }, strokeWidth: 0.08, attrs: {},
    };
    expect(worldMeshMatches(unhosted, { min: [-1.55, -0.53, -4.11], max: [1.55, 0.53, 4.11] })).toBe(false);
    expect(worldMeshMatches(unhosted, { min: [10, 0, -4], max: [12, 1, -2] })).toBe(true);
  });
});

describe('mesh selection highlight', () => {
  it('only the highlighted instance changes, and its own emissive comes back', () => {
    const mat = new MeshStandardMaterial({ emissive: new Color('#330000'), emissiveIntensity: 0.7 });
    const src = new Group().add(new Mesh(new BoxGeometry(), mat));
    const a = cloneWithOwnMaterials(src), b = cloneWithOwnMaterials(src);
    const matOf = (g: typeof a) => (g.children[0] as Mesh).material as MeshStandardMaterial;
    applyHighlight(a, true);
    expect(matOf(a).emissive.getHexString()).toBe('06b6d4');
    expect(matOf(b).emissive.getHexString()).toBe('330000');
    expect(mat.emissive.getHexString()).toBe('330000');
    applyHighlight(a, true); // idempotent
    applyHighlight(a, false);
    expect(matOf(a).emissive.getHexString()).toBe('330000');
    expect(matOf(a).emissiveIntensity).toBe(0.7);
  });
});
