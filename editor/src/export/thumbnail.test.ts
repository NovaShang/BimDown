import { describe, it, expect } from 'vitest';
import '../elements/registerAll.ts';
import { loadProject } from '../utils/loader.ts';
import { memoryDataSource, fc } from '../test/memoryDataSource.ts';
import { hashString, paintThumbnail, planThumbnail, thumbnailTransform, type ThumbnailContext } from './thumbnail.ts';

const line = (id: string, a: number[], b: number[]) =>
  ({ type: 'Feature', properties: { id }, geometry: { type: 'LineString', coordinates: [a, b] } });

const base = {
  'project_metadata.json': JSON.stringify({ format_version: '3.0', units: 'm', spatial_z: 'absolute' }),
  'global/level.csv': 'id,number,name,elevation\nlv-1,1,L1,0\nlv-2,2,L2,3\n',
  'global/grid.csv': 'id,number,start_x,start_y,end_x,end_y\ngr-1,1,0,10,0,-10\ngr-2,A,-10,0,10,0\n',
};
const walls = (x = 4) => ({
  'lv-1/wall.csv': 'id,number,thickness\nw-1,,0.2\nw-2,,0.2\n',
  'lv-1/wall.geojson': fc([line('w-1', [0, 0], [x, 0]), line('w-2', [x, 0], [x, 3])]),
  'lv-1/space.csv': 'id,number,name,x,y\nsp-1,101,Living,2,1.5\n',
});
const open = async (files: Record<string, string>) => loadProject(memoryDataSource(files));

function recorder() {
  const calls: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : (...args: unknown[]) => { calls.push(`${k}(${args.map(a => (typeof a === 'number' ? a.toFixed(1) : String(a))).join(',')})`); }),
    set: (t, k: string, v) => { t[k] = v; return true; },
  });
  return { ctx: ctx as unknown as ThumbnailContext, calls };
}

describe('plan thumbnail', () => {
  it('is null for an empty project (grids alone are not a picture)', async () => {
    expect(planThumbnail(await open(base))).toBeNull();
  });

  it('draws the start level, without text or grids', async () => {
    const t = planThumbnail(await open({ ...base, ...walls() }))!;
    expect(t.levelId).toBe('lv-1');
    expect(t.items.length).toBeGreaterThan(0);
    expect(t.items.some(i => i.kind === 'text')).toBe(false);
    expect(t.items.some(i => i.layer.startsWith('S-GRID'))).toBe(false);
    // Bounds hug the walls (~4 × 3 m), not the 20 m grids
    expect(t.bounds.maxX - t.bounds.minX).toBeLessThan(5);
    expect(t.hash).toMatch(/^[a-z0-9]+$/);
  });

  it('hash is stable and follows the geometry', async () => {
    const a = planThumbnail(await open({ ...base, ...walls() }))!;
    const b = planThumbnail(await open({ ...base, ...walls() }))!;
    const c = planThumbnail(await open({ ...base, ...walls(5) }))!;
    expect(a.hash).toBe(b.hash);
    expect(c.hash).not.toBe(a.hash);
    expect(planThumbnail(await open({ ...base, ...walls() }), { width: 400 })!.hash).not.toBe(a.hash);
  });

  it('fits the plan centred with Y down', () => {
    const { X, Y, s } = thumbnailTransform({ minX: 0, minY: 0, maxX: 10, maxY: 5 }, 220, 120, 10);
    expect(s).toBe(20);
    expect(X({ x: 0, y: 0 })).toBe(10);
    expect(X({ x: 10, y: 0 })).toBe(210);
    expect(Y({ x: 0, y: 5 })).toBe(10);
    expect(Y({ x: 0, y: 0 })).toBe(110);
  });

  it('paints every item inside the canvas', async () => {
    const t = planThumbnail(await open({ ...base, ...walls() }))!;
    const { ctx, calls } = recorder();
    paintThumbnail(ctx, t);
    expect(calls[0]).toBe(`clearRect(0.0,0.0,${t.width.toFixed(1)},${t.height.toFixed(1)})`);
    expect(calls.filter(c => c.startsWith('beginPath'))).toHaveLength(t.items.length);
    for (const c of calls.filter(c => c.startsWith('moveTo') || c.startsWith('lineTo'))) {
      const [x, y] = c.slice(7, -1).split(',').map(Number);
      expect(x).toBeGreaterThanOrEqual(t.padding - 0.1);
      expect(x).toBeLessThanOrEqual(t.width - t.padding + 0.1);
      expect(y).toBeGreaterThanOrEqual(t.padding - 0.1);
      expect(y).toBeLessThanOrEqual(t.height - t.padding + 0.1);
    }
  });

  it('hashString is deterministic', () => {
    expect(hashString('abc')).toBe(hashString('abc'));
    expect(hashString('abc')).not.toBe(hashString('abd'));
  });
});
