import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeGlb } from '../ifc-import/glb.js';
import { glbBounds, glbJson } from '../utils/glb-bounds.js';
import { meshWarnings } from './meshes.js';
import { validateStairs } from './stairs.js';

const testDir = join(__dirname, 'test-meshes');
const fc = (features: unknown[]) => JSON.stringify({ type: 'FeatureCollection', features });

/** A GLB box in the glTF frame (x, z, -y of BimDown), metres. */
function box(min: number[], max: number[]): Uint8Array {
  const positions = new Float32Array(8 * 3);
  for (let k = 0; k < 8; k++) {
    positions[k * 3] = k & 1 ? max[0] : min[0];
    positions[k * 3 + 1] = k & 2 ? max[1] : min[1];
    positions[k * 3 + 2] = k & 4 ? max[2] : min[2];
  }
  return encodeGlb({ positions, primitives: [{ indices: new Uint32Array([0, 1, 2, 1, 3, 2]), color: [1, 1, 1, 1] }] });
}

function setup(files: Record<string, string | Uint8Array>) {
  for (const d of ['global', 'lv-1', 'mesh']) mkdirSync(join(testDir, d), { recursive: true });
  writeFileSync(join(testDir, 'project_metadata.json'), JSON.stringify({ format_version: 2, units: 'm' }));
  writeFileSync(join(testDir, 'global', 'level.csv'), 'id,number,name,elevation\nlv-1,1,L1,0\n');
  for (const [path, data] of Object.entries(files)) writeFileSync(join(testDir, path), data);
}

describe('GLB bounds', () => {
  it('reads POSITION min/max through node transforms', () => {
    const glb = box([-1, 0, -2], [1, 3, 2]);
    expect(glbBounds(glb)).toEqual({ min: [-1, 0, -2], max: [1, 3, 2] });
    // Re-pack with a translated, 90°-rotated (about +Y) node
    const json = glbJson(glb);
    json.nodes[0].translation = [10, 0, -5];
    json.nodes[0].rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    const text = new TextEncoder().encode(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4, ' '));
    const oldLen = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
    const bin = glb.subarray(20 + oldLen);
    const out = new Uint8Array(20 + text.length + bin.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
    dv.setUint32(12, text.length, true); dv.setUint32(16, 0x4e4f534a, true);
    out.set(text, 20); out.set(bin, 20 + text.length);
    const b = glbBounds(out)!;
    expect(b.min.map(v => +v.toFixed(6))).toEqual([8, 0, -6]);
    expect(b.max.map(v => +v.toFixed(6))).toEqual([12, 3, -4]);
    expect(glbBounds(new TextEncoder().encode('not a glb'))).toBeNull();
  });
});

describe('mesh_file placement and elements with no geometry', () => {
  beforeEach(() => { if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true }); });
  afterEach(() => { if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true }); });

  it('warns on a world GLB away from its element, or centred on the origin for a row with no geometry', () => {
    setup({
      // slab at x 20..24, y 10..14: glTF z = -y
      'mesh/ok.glb': box([20, 0, -14], [24, 0.2, -10]),
      'mesh/centred.glb': box([-2, -0.1, -2], [2, 0.1, 2]),
      'mesh/rail.glb': box([5, 0, -9], [8, 1, -8]),
      'mesh/eq.glb': box([-0.5, 0, -0.5], [0.5, 1, 0.5]),
      'lv-1/slab.csv': 'id,number,mesh_file,thickness\nsl-1,,mesh/ok.glb,0.2\nsl-2,,mesh/centred.glb,0.2\n',
      'lv-1/slab.geojson': fc(['sl-1', 'sl-2'].map(id => ({ type: 'Feature', properties: { id }, geometry: { type: 'Polygon', coordinates: [[[20, 10], [24, 10], [24, 14], [20, 14], [20, 10]]] } }))),
      'global/railing.csv': 'id,number,mesh_file,height\nrl-1,,mesh/centred.glb,\nrl-2,,mesh/rail.glb,\n',
      // point elements are local to their insertion point: not checked
      'lv-1/equipment.csv': 'id,number,mesh_file\neq-1,,mesh/eq.glb\n',
      'lv-1/equipment.geojson': fc([{ type: 'Feature', properties: { id: 'eq-1' }, geometry: { type: 'Point', coordinates: [30, 30, 0] } }]),
    });
    const w = meshWarnings(testDir);
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/^global\/railing\.csv:2 {2}rl-1 {2}mesh_file "mesh\/centred\.glb" is not where .*no geometry of its own/);
    expect(w[1]).toMatch(/^lv-1\/slab\.csv:3 {2}sl-2 .*element at \(22, 12\); viewers show the element's own geometry instead/);
  });

  it('warns on a stair row with no geometry unless it has a mesh_file', () => {
    setup({
      'lv-1/stair.csv': 'id,number,mesh_file,top_level_id,width,step_count\nst-1,,,,1.2,9\nst-2,,mesh/x.glb,,1.2,9\n',
    });
    const { warnings } = validateStairs(testDir);
    expect(warnings).toEqual(['lv-1/stair.csv:2  st-1  no geometry: a stair needs a LineString in stair.geojson (or stair_run rows hosted on it)']);
  });
});
