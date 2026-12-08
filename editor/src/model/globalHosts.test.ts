import { describe, it, expect } from 'vitest';
import * as WebIFC from 'web-ifc';
import '../elements/registerAll.ts';
import { loadProject } from '../utils/loader.ts';
import { memoryDataSource, fc } from '../test/memoryDataSource.ts';
import { bimdownKeys, countTypes, indexStep } from '../test/ifcStep.ts';
import { buildIfc } from '../export/exportIfc.ts';
import { buildGeometryContext } from '../adapters/svg/buildContext.ts';
import { getElementModule } from '../elements/registry.ts';
import { collectWallOpenings } from '../elements/_lineWallShared.tsx';
import { roomPolygonFromCtx } from '../annotation/rooms.ts';
import { projectWarnings } from '../warnings/modelWarnings.ts';
import { parseFloorLayers } from './parse.ts';
import { foreignHostedIndex, globalElementBase, globalLinesOnLevel, parseLevelLayers } from './globalHosts.ts';
import type { LineElement } from './elements.ts';
import type { ProjectData } from '../types.ts';

const line = (id: string, a: number[], b: number[], props: Record<string, unknown> = {}) =>
  ({ type: 'Feature', properties: { id, ...props }, geometry: { type: 'LineString', coordinates: [a, b] } });

/**
 * Two storeys (+ roof level): gw-1 in global/ stands on lv-1 and lv-2 (lv-1 → lv-3),
 * gw-2 only on lv-2. lv-1: a door in gw-1 and a 6 × 4 room closed by it; lv-2: a
 * window in gw-1 (sill 0.9 above lv-2).
 */
function files(): Record<string, string> {
  const walls = [line('w-2', [6, 0], [6, 4]), line('w-3', [6, 4], [0, 4]), line('w-4', [0, 4], [0, 0])];
  return {
    'project_metadata.json': JSON.stringify({ format_version: '3.0', units: 'm', spatial_z: 'absolute' }),
    'global/level.csv': 'id,number,name,elevation\nlv-1,1,L1,-0.15\nlv-2,2,L2,3.5\nlv-3,3,Roof,7\n',
    'global/wall.csv': 'id,base_level_id,top_level_id,thickness,material\ngw-1,lv-1,lv-3,0.25,concrete\ngw-2,lv-2,lv-3,0.2,concrete\n',
    'global/wall.geojson': fc([line('gw-1', [0, 0], [6, 0]), line('gw-2', [3, 0], [3, 4])]),
    'lv-1/wall.csv': 'id,thickness,material\nw-2,0.2,brick\nw-3,0.2,brick\nw-4,0.2,brick\n',
    'lv-1/wall.geojson': fc(walls),
    'lv-1/door.csv': 'id,number,host_id,position,width,height,base_offset,operation\nd-1,D1,gw-1,3,0.9,2.1,0,single_swing\n',
    'lv-1/space.csv': 'id,number,x,y,name\nsp-1,101,1.5,2,Office\n',
    'lv-2/wall.csv': 'id,thickness,material\nw-2,0.2,brick\nw-3,0.2,brick\nw-4,0.2,brick\n',
    'lv-2/wall.geojson': fc(walls),
    'lv-2/window.csv': 'id,number,host_id,position,width,height,base_offset\nwn-1,W1,gw-1,1.5,1.2,1.2,0.9\n',
  };
}

const load = () => loadProject(memoryDataSource(files()));
const ctxFor = (project: ProjectData, levelId: string) => {
  const level = project.levels.find(l => l.id === levelId)!;
  const elements = parseLevelLayers(project, project.floors.get(levelId)!.layers);
  return {
    elements,
    ctx: buildGeometryContext({
      level, allLevels: project.levels, allElements: new Map(elements.map(e => [e.id, e])),
      levelGlobals: globalLinesOnLevel(project, levelId),
    }),
  };
};

describe('doors / windows and rooms on a multi-storey wall of global/', () => {
  it('finds the global walls standing on each level', async () => {
    const project = await load();
    expect(globalLinesOnLevel(project, 'lv-1').map(w => w.id)).toEqual(['gw-1']);
    expect(globalLinesOnLevel(project, 'lv-2').map(w => w.id)).toEqual(['gw-1', 'gw-2']);
    expect(globalLinesOnLevel(project, 'lv-3')).toEqual([]);
  });

  it('places the door on its global host (2D): resolved line, host thickness', async () => {
    const project = await load();
    // Without the global hosts the door has nowhere to go
    const bare = parseFloorLayers(project.floors.get('lv-1')!.layers).find(e => e.id === 'd-1') as LineElement;
    expect(bare.end).toEqual(bare.start);
    const { elements, ctx } = ctxFor(project, 'lv-1');
    const door = elements.find(e => e.id === 'd-1') as LineElement;
    expect(door.start.x).toBeCloseTo(2.55);
    expect(door.end.x).toBeCloseTo(3.45);
    const facts = getElementModule('door')!.geometry(door, ctx) as { hostThickness: number; baseY: number };
    expect(facts.hostThickness).toBeCloseTo(0.25);
    expect(facts.baseY).toBeCloseTo(-0.15);
    // The global wall drawn on lv-1 has a gap for the door, not for lv-2's window
    const gw = globalLinesOnLevel(project, 'lv-1')[0];
    const ops = collectWallOpenings({ ...gw, id: 'global:gw-1' }, ctx);
    expect(ops.map(o => o.hostedId)).toEqual(['d-1']);
  });

  it('closes the level\'s rooms against the global walls standing on it', async () => {
    const project = await load();
    const lv1 = ctxFor(project, 'lv-1');
    const poly1 = roomPolygonFromCtx(lv1.elements.find(e => e.id === 'sp-1')!, lv1.ctx)!;
    expect(poly1).not.toBeNull();
    expect(Math.min(...poly1.map(p => p.y))).toBeCloseTo(0);
    expect(Math.max(...poly1.map(p => p.x))).toBeCloseTo(6); // gw-2 (lv-2 only) doesn't split it
    expect(getElementModule('space')!.geometry(lv1.elements.find(e => e.id === 'sp-1')!, lv1.ctx)).toMatchObject({ kind: 'polygon' });
    const warnings = projectWarnings(project, 1);
    expect(warnings.filter(w => w.kind === 'unbounded_room')).toEqual([]);
  });

  it('cuts the level doors / windows into the global wall at their own level (3D)', async () => {
    const project = await load();
    const elevations = new Map(project.levels.map(l => [l.id, l.elevation] as const));
    const global = parseFloorLayers(project.globalLayers);
    const gw = global.find(e => e.id === 'gw-1') as LineElement;
    const base = globalElementBase(gw, elevations);
    expect(base).toBeCloseTo(-0.15);
    const ctx = buildGeometryContext({
      level: { id: 'global', number: '', name: '', elevation: base }, allLevels: project.levels,
      allElements: new Map(global.map(e => [e.id, e])), foreignHostedOf: foreignHostedIndex(project),
    });
    const facts = getElementModule('wall')!.geometry(gw, ctx) as { baseY: number; height: number; openings: { hostedId: string; sillHeight: number; position: number; levelId?: string }[] };
    expect(facts.baseY).toBeCloseTo(-0.15);
    expect(facts.height).toBeCloseTo(7.15);
    const byId = new Map(facts.openings.map(o => [o.hostedId, o]));
    expect(byId.get('d-1')).toMatchObject({ position: 3, levelId: 'lv-1' });
    expect(byId.get('d-1')!.sillHeight).toBeCloseTo(0);            // lv-1 + 0
    expect(byId.get('wn-1')!.sillHeight).toBeCloseTo(3.5 + 0.9 + 0.15); // lv-2 + 0.9, above the wall base
  });

  it('exports the door and window in the global wall to IFC, filling its voids', async () => {
    const project = await load();
    const data = await buildIfc(project, 'test');
    const ents = indexStep(new TextDecoder().decode(data));
    const counts = countTypes(ents);
    expect(counts.IFCDOOR).toBe(1);
    expect(counts.IFCWINDOW).toBe(1);
    expect(counts.IFCRELFILLSELEMENT).toBe(2);
    expect(counts.IFCSPACE).toBe(1);
    // Bodies at their level: door from lv-1, window from lv-2 + 0.9
    const keys = bimdownKeys(ents);
    const api = new WebIFC.IfcAPI();
    await api.Init();
    const model = api.OpenModel(data);
    const z = new Map<string, [number, number]>();
    api.StreamAllMeshes(model, (mesh: WebIFC.FlatMesh) => {
      let lo = Infinity, hi = -Infinity;
      for (let g = 0; g < mesh.geometries.size(); g++) {
        const placed = mesh.geometries.get(g);
        const geom = api.GetGeometry(model, placed.geometryExpressID);
        const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
        const m = placed.flatTransformation;
        for (let i = 0; i < v.length; i += 6) {
          const y = m[1] * v[i] + m[5] * v[i + 1] + m[9] * v[i + 2] + m[13];
          lo = Math.min(lo, y); hi = Math.max(hi, y);
        }
        geom.delete();
      }
      const key = keys.get(mesh.expressID);
      if (key) z.set(key, [lo, hi]);
    });
    api.CloseModel(model);
    expect(z.get('door:d-1')![0]).toBeCloseTo(-0.15, 3);
    expect(z.get('door:d-1')![1]).toBeCloseTo(1.95, 3);
    expect(z.get('window:wn-1')![0]).toBeCloseTo(4.4, 3);
    expect(z.get('wall:gw-1')![0]).toBeCloseTo(-0.15, 3);
    expect(z.get('wall:gw-1')![1]).toBeCloseTo(7, 3);
  });
});
