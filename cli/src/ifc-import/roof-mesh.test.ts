import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as W from 'web-ifc';
import { importIfc } from './index.js';
import { fixtureIfc } from './fixture.test-util.js';
import { encodeGlb } from './glb.js';
import { build } from '../build/index.js';
import { readCsv } from '../utils/csv.js';

let api: W.IfcAPI;
beforeAll(async () => {
  api = new W.IfcAPI();
  await api.Init();
  api.SetLogLevel(W.LogLevel.LOG_LEVEL_OFF);
});

const enc = (s: string) => new TextEncoder().encode(s);

function writeProject(files: Record<string, string | Uint8Array>): string {
  const dir = mkdtempSync(join(tmpdir(), 'bd-ifc-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  return dir;
}

function rows(files: Record<string, string>, path: string): Record<string, string>[] {
  const dir = writeProject({ [path]: files[path] ?? '' });
  try { return readCsv(join(dir, path)).rows; } finally { rmSync(dir, { recursive: true, force: true }); }
}

function features(files: Record<string, string>, path: string): { properties: Record<string, unknown>; geometry: { coordinates: number[][][] } }[] {
  return JSON.parse(files[path]).features;
}

/** GLB → JSON chunk + positions (glTF frame). */
function readGlb(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  expect(dv.getUint32(0, true)).toBe(0x46546c67);
  expect(dv.getUint32(8, true)).toBe(b.length);
  const jl = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + jl)));
  const bin = b.subarray(28 + jl);
  const acc = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
  const view = json.bufferViews[acc.bufferView];
  const pos = new Float32Array(bin.slice(view.byteOffset, view.byteOffset + acc.count * 12).buffer);
  return { json, pos };
}

const walls = [{ from: [0, 0] as [number, number], to: [10000, 0] as [number, number], thickness: 200 }];

// A flat roof (0..10 × 0..8 m, z 3.0–3.3) with a skylight opening filled by a
// window, a second opening whose body is written in storey coordinates inside
// the roof's placement (offset counted twice), and two equal proxies, the
// second turned 90°.
const roofed = fixtureIfc({
  walls,
  upperStorey: 3000,
  extra: ({ add, guid, box, placeAt, shape, storey }) => {
    const roofPl = placeAt(1000, 0, 1, 0, storey, 3000);
    const roof = add(`IFCROOF(${guid('roof')},$,'Basic Roof:Flat 300:9001',$,$,${roofPl},${shape([box(4000, 4000, 10000, 8000, 300)])},$,.FLAT_ROOF.)`);
    // Skylight opening: world x 2.5–3.5, y 2.5–3.5, through the roof
    const op1 = add(`IFCOPENINGELEMENT(${guid('rop1')},$,'Skylight opening',$,$,${placeAt(0, 0, 1, 0, storey, 2900)},${shape([box(3000, 3000, 1000, 1000, 500)])},$)`);
    add(`IFCRELVOIDSELEMENT(${guid('rvoid1')},$,$,$,${roof},${op1})`);
    const win = add(`IFCWINDOW(${guid('skylight')},$,'M_Skylight:1000 x 1000mm:9002',$,$,${placeAt(0, 0, 1, 0, storey, 3300)},${shape([box(3000, 3000, 1000, 1000, 150)])},$,150.,1000.)`);
    add(`IFCRELFILLSELEMENT(${guid('rfill1')},$,$,$,${op1},${win})`);
    // Misplaced: placed like the roof (1, 0, 3) but the body repeats it → world centre (8, 5), z 6.0
    const op2 = add(`IFCOPENINGELEMENT(${guid('rop2')},$,'Shaft opening',$,$,${placeAt(1000, 0, 1, 0, storey, 3000)},${shape([box(7000, 5000, 1000, 1000, 300, 3000)])},$)`);
    add(`IFCRELVOIDSELEMENT(${guid('rvoid2')},$,$,$,${roof},${op2})`);
    const p1 = add(`IFCBUILDINGELEMENTPROXY(${guid('proxy1')},$,'Charger:Type A:9003',$,$,${placeAt(12000, 2000)},${shape([box(0, 0, 1000, 500, 800)])},$,$)`);
    const p2 = add(`IFCBUILDINGELEMENTPROXY(${guid('proxy2')},$,'Charger:Type A:9004',$,$,${placeAt(12000, 6000, 0, 1)},${shape([box(0, 0, 1000, 500, 800)])},$,$)`);
    return [roof, win, p1, p2];
  },
});

describe('roof openings and the mesh fallback', () => {
  it('cuts roof openings as opening polygons hosted on the roof, once', () => {
    const { files, report } = importIfc(api, enc(roofed));
    const [roof] = rows(files, 'lv-1/roof.csv');
    const ops = rows(files, 'lv-1/opening.csv');
    expect(ops).toHaveLength(2);
    expect(ops.every(o => o.host_id === roof.id)).toBe(true);
    const rings = features(files, 'lv-1/opening.geojson').map(f => f.geometry.coordinates[0]);
    const box = (r: number[][]) => [Math.min(...r.map(p => p[0])), Math.min(...r.map(p => p[1])), Math.max(...r.map(p => p[0])), Math.max(...r.map(p => p[1]))];
    expect(rings.map(box)).toEqual(expect.arrayContaining([[2.5, 2.5, 3.5, 3.5], [6.5, 4.5, 7.5, 5.5]]));
    // The hole web-ifc cut for the skylight moved to the opening: the roof keeps its outer ring only
    expect(features(files, 'lv-1/roof.geojson')[0].geometry.coordinates).toHaveLength(1);
    expect(report.notes.some(n => /placement counted twice/.test(n))).toBe(true);
  });

  it('keeps the skylight and the proxies as mesh rows with GLB files', () => {
    const { files, assets, report } = importIfc(api, enc(roofed));
    expect(rows(files, 'lv-1/window.csv')).toHaveLength(0);
    const meshes = rows(files, 'global/mesh.csv');
    expect(meshes).toHaveLength(3);
    const sky = meshes.find(m => m.name.startsWith('M_Skylight'))!;
    // Bottom centre of the body, z absolute
    expect(sky).toMatchObject({ category: 'Windows', level_id: 'lv-1', x: '3', y: '3', z: '3.3', mesh_file: `mesh/${sky.id}.glb` });
    const chargers = meshes.filter(m => m.name.startsWith('Charger'));
    expect(chargers.map(c => [c.x, c.y, c.z, c.rotation ?? ''])).toEqual([['12', '2', '0', ''], ['12', '6', '0', '90']]);
    // Same body, turned: one shared GLB
    expect(chargers[0].mesh_file).toBe(chargers[1].mesh_file);
    expect(Object.keys(assets).sort()).toEqual([chargers[0].mesh_file, sky.mesh_file].sort());
    // Local frame: glTF Y up, origin at the bottom centre; 1 × 0.5 × 0.8 m box
    const { pos } = readGlb(assets[chargers[0].mesh_file]);
    const ext = [0, 1, 2].map(k => { const v = [...pos].filter((_, i) => i % 3 === k); return [Math.min(...v), Math.max(...v)]; });
    expect(ext[0][0]).toBeCloseTo(-0.5); expect(ext[0][1]).toBeCloseTo(0.5);
    expect(ext[1][0]).toBeCloseTo(0); expect(ext[1][1]).toBeCloseTo(0.8);
    expect(ext[2][0]).toBeCloseTo(-0.25); expect(ext[2][1]).toBeCloseTo(0.25);
    const proxies = report.classes.find(c => c.ifcClass === 'IfcBuildingElementProxy')!;
    expect(proxies).toMatchObject({ count: 2, imported: 2, tables: ['mesh'] });
    // The project, GLBs included, builds clean
    const dir = writeProject({ ...files, ...assets });
    try { expect(build(dir).issues).toEqual([]); } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('can leave the mesh fallback off', () => {
    const { files, assets, report } = importIfc(api, enc(roofed), { meshes: false });
    expect(files['global/mesh.csv']).toBeUndefined();
    expect(assets).toEqual({});
    expect(report.classes.find(c => c.ifcClass === 'IfcBuildingElementProxy')?.skipped[0]?.reason).toMatch(/proxy/);
  });
});

describe('encodeGlb', () => {
  it('writes a valid GLB with one primitive per colour', () => {
    const glb = encodeGlb({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
      primitives: [
        { indices: new Uint32Array([0, 1, 2]), color: [1, 0, 0, 1] },
        { indices: new Uint32Array([0, 2, 3]), color: [0, 0, 1, 0.5] },
      ],
    });
    expect(glb.length % 4).toBe(0);
    const { json, pos } = readGlb(glb);
    expect(json.asset.version).toBe('2.0');
    expect(json.meshes[0].primitives).toHaveLength(2);
    expect(json.materials[1].alphaMode).toBe('BLEND');
    expect(json.accessors[0]).toMatchObject({ count: 4, min: [0, 0, 0], max: [1, 1, 1] });
    expect([...pos]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });
});
