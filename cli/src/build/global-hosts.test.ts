import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from './index.js';
import { standsOnLevel } from '../vertical-span.js';

// Two storeys: a multi-storey wall in global/ (lv-1 up to lv-3) closes a room on
// lv-1 and hosts a lv-1 door given by host_x / host_y.
const testDir = join(__dirname, 'test-global-hosts');
const line = (id: string, a: number[], b: number[]) => ({
  type: 'Feature', properties: { id }, geometry: { type: 'LineString', coordinates: [a, b] },
});
const fc = (features: unknown[]) => JSON.stringify({ type: 'FeatureCollection', features });

function setup() {
  const lv = join(testDir, 'lv-1');
  const global = join(testDir, 'global');
  mkdirSync(global, { recursive: true });
  mkdirSync(lv, { recursive: true });
  writeFileSync(join(testDir, 'project_metadata.json'), JSON.stringify({ format_version: '3.0', units: 'm', spatial_z: 'absolute' }));
  writeFileSync(join(global, 'level.csv'), 'id,number,name,elevation\nlv-1,1,L1,0\nlv-2,2,L2,3.5\nlv-3,3,L3,7\n');
  writeFileSync(join(global, 'wall.csv'), 'id,base_level_id,top_level_id,thickness\nw-1,lv-1,lv-3,0.2\n');
  writeFileSync(join(global, 'wall.geojson'), fc([line('w-1', [0, 0], [6, 0])]));
  const walls = [line('w-2', [6, 0], [6, 4]), line('w-3', [6, 4], [0, 4]), line('w-4', [0, 4], [0, 0])];
  writeFileSync(join(lv, 'wall.geojson'), fc(walls));
  writeFileSync(join(lv, 'wall.csv'), 'id,thickness\n' + walls.map((w) => `${w.properties.id},0.2`).join('\n') + '\n');
  writeFileSync(join(lv, 'space.csv'), 'id,number,x,y,name\nsp-1,101,3,2,Office\n');
  writeFileSync(join(lv, 'door.csv'), 'id,number,host_x,host_y,width,height\nd-1,,3,0,0.9,2.1\n');
  return lv;
}

describe('build — doors and rooms on a multi-storey wall of global/', () => {
  beforeEach(() => { if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true }); });
  afterEach(() => { if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true }); });

  it('hosts the level door on the global wall and closes the room against it', () => {
    const lv = setup();
    const result = build(testDir);
    expect(result.issues).toEqual([]);
    expect(result.roomIssues).toEqual([]);
    const door = readFileSync(join(lv, 'door.csv'), 'utf-8');
    expect(door).toMatch(/^id,host_id,position/);
    expect(door).toContain('d-1,w-1,3.0000');
    const space = JSON.parse(readFileSync(join(lv, 'space.geojson'), 'utf-8'));
    const ring = space.features[0].geometry.coordinates[0] as number[][];
    expect(Math.min(...ring.map((p) => p[1]))).toBe(0); // bounded by the global wall
  });
});

describe('standsOnLevel', () => {
  const elev = new Map([['lv-1', 0], ['lv-2', 3.5], ['lv-3', 7]]);
  it('counts base <= level < top', () => {
    const wall = { base_level_id: 'lv-1', top_level_id: 'lv-3' };
    expect(standsOnLevel(wall, 0, elev)).toBe(true);
    expect(standsOnLevel(wall, 3.5, elev)).toBe(true);
    expect(standsOnLevel(wall, 7, elev)).toBe(false); // ends at lv-3's floor
    expect(standsOnLevel({ base_level_id: 'lv-2' }, 0, elev)).toBe(false);
  });
  it('measures a blank base from the lowest level', () => {
    expect(standsOnLevel({ top_level_id: 'lv-3' }, 0, elev)).toBe(true);
    expect(standsOnLevel({ top_level_id: 'lv-2', top_offset: 1 }, 3.5, elev)).toBe(true);
    expect(standsOnLevel({ top_level_id: 'lv-2' }, 3.5, elev)).toBe(false);
  });
});
