/**
 * World-frame `mesh_file` GLBs that are not where their element is (spec
 * readme, "mesh_file GLBs"), by the same rule as the editor's 3D view
 * (mesh-check.ts): typically pre-spec exports written around their own centre.
 * Mesh rows and point elements are local to their insertion point: not checked.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverLayout, listFiles } from '../utils/fs.js';
import { readCsv } from '../utils/csv.js';
import { parseGeoJsonFile, type BimDownFeature } from '../utils/geojson.js';
import { UNIT_TO_M, projectUnits } from '../utils/units.js';
import { glbBounds } from '../utils/glb-bounds.js';
import { meshBoxMatches, pointsBounds, type Vec3 } from '../mesh-check.js';

const POINT_TABLES = new Set(['column', 'structure_column', 'equipment', 'terminal', 'mep_node', 'furniture']);

const fmt = (n: number) => String(+n.toFixed(2));

/** Plan points the editor measures an element by: line ends, polygon outer ring. */
function planPoints(f: BimDownFeature | undefined): { x: number; y: number }[] {
  const g = f?.geometry;
  if (g?.type === 'LineString' && g.coordinates.length > 0) {
    const a = g.coordinates[0], b = g.coordinates[g.coordinates.length - 1];
    return [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }];
  }
  if (g?.type === 'Polygon') return (g.coordinates[0] ?? []).map(p => ({ x: p[0], y: p[1] }));
  return [];
}

export function meshWarnings(dir: string): string[] {
  const warnings: string[] = [];
  const upm = 1 / (UNIT_TO_M[projectUnits(dir)] ?? 1);
  const boxes = new Map<string, { min: Vec3; max: Vec3 } | null>();
  const boxOf = (file: string) => {
    if (!boxes.has(file)) {
      let box = null;
      try {
        const b = glbBounds(readFileSync(join(dir, file)));
        if (b) box = { min: b.min.map(v => v * upm) as Vec3, max: b.max.map(v => v * upm) as Vec3 };
      } catch { /* unreadable: reported elsewhere or left to viewers */ }
      boxes.set(file, box);
    }
    return boxes.get(file)!;
  };

  const layout = discoverLayout(dir);
  for (const d of [{ name: 'global', path: layout.globalDir }, ...layout.levelDirs]) {
    for (const f of listFiles(d.path)) {
      if (!f.endsWith('.csv')) continue;
      const table = f.slice(0, -4);
      if (table === 'mesh' || POINT_TABLES.has(table)) continue;
      let rows: Record<string, string>[];
      try { rows = readCsv(join(d.path, f)).rows; } catch { continue; }
      if (!rows.some(r => r.mesh_file?.trim())) continue;
      const feats = new Map<string, BimDownFeature>();
      const gj = join(d.path, `${table}.geojson`);
      if (existsSync(gj)) {
        try { for (const ft of parseGeoJsonFile(gj).features) if (ft.properties?.id) feats.set(String(ft.properties.id), ft); } catch { /* reported by validate */ }
      }
      rows.forEach((row, i) => {
        const file = row.mesh_file?.trim();
        if (!file || !existsSync(join(dir, file))) return;
        const feat = feats.get(row.id);
        if (feat?.geometry?.type === 'Point') return;
        const box = boxOf(file);
        if (!box) return;
        const own = pointsBounds(planPoints(feat));
        if (meshBoxMatches(own, box, upm)) return;
        const c = [0, 1, 2].map(k => (box.min[k] + box.max[k]) / 2);
        const glb = `GLB centred at (${fmt(c[0])}, ${fmt(-c[2])})`;
        const at = `${d.name}/${f}:${i + 2}  ${row.id}  mesh_file "${file}" is not where the element is (old export?)`;
        warnings.push(own
          ? `${at}: ${glb}, element at (${fmt((own.minX + own.maxX) / 2)}, ${fmt((own.minY + own.maxY) / 2)}); viewers show the element's own geometry instead`
          : row.host_id
            ? `${at}: ${glb}; viewers show the element's own geometry instead`
            : `${at}: ${glb}, and the row has no geometry of its own; viewers show the GLB as is, likely misplaced`);
      });
    }
  }
  return warnings;
}
