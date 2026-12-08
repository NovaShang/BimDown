import { describe, it, expect } from 'vitest';
import '../elements/registerAll.ts';
import { duplicateIds } from './modelWarnings.ts';
import { loadProject, rowsById } from '../utils/loader.ts';
import { memoryDataSource, fc } from '../test/memoryDataSource.ts';

const poly = (id: string, x: number) => ({ type: 'Feature', properties: { id }, geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 1, 0], [x + 1, 1], [x, 0]]] } });

describe('duplicate ids', () => {
  it('rowsById keeps the first row and records the repeat', () => {
    const dups = new Set<string>();
    const m = rowsById([{ id: 'ms-1', name: 'a' }, { id: 'ms-1', name: 'b' }, { id: 'ms-2' }], dups);
    expect(m.get('ms-1')?.name).toBe('a');
    expect([...dups]).toEqual(['ms-1']);
  });

  it('load keeps the first row / feature and warns, per table and across tables', async () => {
    const project = await loadProject(memoryDataSource({
      'project_metadata.json': JSON.stringify({ format_version: '3.0', units: 'm' }),
      'global/level.csv': 'id,number,name,elevation\nlv-1,1,L1,0\n',
      'global/mesh.csv': 'id,category,name,level_id,mesh_file,x,y,z,rotation\nms-1,Generic,A,lv-1,mesh/a.glb,0,0,0,0\nms-1,Generic,B,lv-1,mesh/b.glb,5,0,0,0\n',
      'lv-1/slab.csv': 'id,number,thickness\nsl-1,,0.2\n',
      'lv-1/slab.geojson': fc([poly('sl-1', 0)]),
      'lv-1/opening.csv': 'id,number,host_id\nsl-1,,\n',
      'lv-1/opening.geojson': fc([poly('sl-1', 0), poly('sl-1', 3)]),
    }));
    const mesh = project.globalLayers.find(l => l.tableName === 'mesh')!;
    expect(mesh.csvRows.get('ms-1')?.name).toBe('A');
    expect(mesh.duplicateIds).toEqual(['ms-1']);
    const opening = project.floors.get('lv-1')!.layers.find(l => l.tableName === 'opening')!;
    expect(JSON.parse(opening.geojsonContent).features).toHaveLength(1);

    const w = duplicateIds(project);
    expect(w.map(x => [x.levelId, x.text, x.params.id])).toEqual(expect.arrayContaining([
      ['global', 'warnings.duplicateId', 'ms-1'],
      ['lv-1', 'warnings.duplicateId', 'sl-1'],
      ['lv-1', 'warnings.duplicateIdTables', 'sl-1'],
    ]));
    expect(w.every(x => x.kind === 'duplicate_id')).toBe(true);
  });

  it('the same id on two levels is fine (ids are unique per partition)', async () => {
    const project = await loadProject(memoryDataSource({
      'project_metadata.json': JSON.stringify({ format_version: '3.0', units: 'm' }),
      'global/level.csv': 'id,number,name,elevation\nlv-1,1,L1,0\nlv-2,2,L2,3\n',
      'lv-1/slab.csv': 'id,number,thickness\nsl-1,,0.2\n',
      'lv-1/slab.geojson': fc([poly('sl-1', 0)]),
      'lv-2/slab.csv': 'id,number,thickness\nsl-1,,0.2\n',
      'lv-2/slab.geojson': fc([poly('sl-1', 0)]),
    }));
    expect(duplicateIds(project)).toEqual([]);
  });
});
