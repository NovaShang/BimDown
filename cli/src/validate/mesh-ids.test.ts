import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validate } from './index.js';

const testDir = join(__dirname, 'test-mesh-ids');
const poly = (id: string, x: number) => ({ type: 'Feature', properties: { id }, geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 4, 0], [x + 4, 4], [x, 4], [x, 0]]] } });
const fc = (features: unknown[]) => JSON.stringify({ type: 'FeatureCollection', features });

function setup(files: Record<string, string>) {
  for (const d of ['global', 'lv-1', 'mesh']) mkdirSync(join(testDir, d), { recursive: true });
  writeFileSync(join(testDir, 'project_metadata.json'), JSON.stringify({ format_version: '3.0', units: 'm', spatial_z: 'absolute' }));
  writeFileSync(join(testDir, 'global', 'level.csv'), 'id,number,name,elevation\nlv-1,1,L1,0\n');
  writeFileSync(join(testDir, 'mesh', 'a.glb'), 'glTF');
  for (const [path, text] of Object.entries(files)) writeFileSync(join(testDir, path), text);
}

const MESH = 'id,category,name,level_id,mesh_file,x,y,z,rotation\n';

describe('validate — duplicate ids and mesh files', () => {
  beforeEach(() => { if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true }); });
  afterEach(() => { if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true }); });

  it('reports ids repeated in one table, shared by two tables, and repeated features', () => {
    setup({
      'global/mesh.csv': MESH + 'ms-1,Generic Models,A,lv-1,mesh/a.glb,0,0,0,0\nms-1,Generic Models,B,lv-1,mesh/a.glb,1,0,0,0\n',
      'lv-1/slab.csv': 'id,number,thickness\nsl-1,,0.2\n',
      'lv-1/slab.geojson': fc([poly('sl-1', 0)]),
      'lv-1/opening.csv': 'id,number,host_id\nop-1,,sl-1\nop-1,,sl-1\n',
      'lv-1/opening.geojson': fc([poly('op-1', 1), poly('op-1', 1)]),
    });
    const issues = validate(testDir);
    expect(issues).toContainEqual(expect.stringMatching(/^global\/mesh\.csv:3 {2}duplicate id "ms-1"/));
    expect(issues).toContainEqual(expect.stringMatching(/^lv-1\/opening\.csv:3 {2}duplicate id "op-1"/));
    expect(issues).toContainEqual(expect.stringMatching(/^lv-1\/opening\.geojson.*duplicate id "op-1"/));
  });

  it('reports an id shared by two tables on one level', () => {
    setup({
      'lv-1/slab.csv': 'id,number,thickness\nsl-1,,0.2\n',
      'lv-1/slab.geojson': fc([poly('sl-1', 0)]),
      'lv-1/opening.csv': 'id,number,host_id\nsl-1,,sl-1\n',
      'lv-1/opening.geojson': fc([poly('sl-1', 1)]),
    });
    expect(validate(testDir).join('\n')).toMatch(/id "sl-1" conflicts with/);
  });

  it('reports a mesh_file that is not in the project', () => {
    setup({ 'global/mesh.csv': MESH + 'ms-1,Generic Models,A,lv-1,mesh/a.glb,0,0,0,0\nms-2,Generic Models,B,lv-1,mesh/missing.glb,0,0,0,0\n' });
    const issues = validate(testDir);
    expect(issues).toContain('global/mesh.csv:3  mesh_file "mesh/missing.glb" not found');
    expect(issues.filter(i => i.includes('mesh_file'))).toHaveLength(1);
  });
});
