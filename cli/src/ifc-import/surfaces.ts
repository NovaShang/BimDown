/**
 * Horizontal elements → BimDown polygons: slabs (floor / roof / base slab),
 * roofs (footprint + slope estimate), ceilings and stair landings. The
 * outline is the body's plan silhouette, so voids web-ifc cut through the
 * slab come back as holes.
 */
import { numberOf } from './names.js';
import type { ImportContext, OutEl, AttrValue, Geometry, Position2 } from './context.js';
import type { TypeCatalog } from './element-types.js';
import { type PlanPolygon, type WorldMesh, clipToRing, footprint, mergeMeshes, overlapArea, roofSlopes, withBounds } from './geometry.js';
import { elementMaterial, layerSet } from './materials.js';
import { extrusion } from './representation.js';
import { type V2, polygonArea, r3 } from './math.js';
import { enumValue, num } from './model.js';

const MIN_AREA = 0.05; // m²: smaller pieces are slivers of the silhouette

/** GeoJSON polygon: outer ring clockwise, holes counter-clockwise, rings closed. */
export function polygonGeometry(poly: PlanPolygon): Geometry {
  const ring = (pts: V2[], cw: boolean): Position2[] => {
    let r = pts.map(p => [r3(p.x), r3(p.y)] as Position2);
    if ((polygonArea(pts) < 0) !== cw) r = r.reverse();
    r.push([r[0][0], r[0][1]]);
    return r;
  };
  return { type: 'Polygon', coordinates: [ring(poly.outer, true), ...poly.holes.map(h => ring(h, false))] };
}

/** Plan pieces of a body, largest first, without slivers. */
export function pieces(mesh: WorldMesh): PlanPolygon[] {
  return footprint(mesh).filter(p => p.area >= MIN_AREA);
}

/** Thickness of a horizontal body: layer set, a vertical extrusion's depth, or the z extent. */
function slabThickness(ctx: ImportContext, id: number, mesh: WorldMesh): number {
  const ls = layerSet(ctx.model, id);
  if (ls) return ls.total;
  const ex = extrusion(ctx.model, id);
  if (ex && Math.abs(ex.dir.z) > 0.95 && ex.depth > 0.01) return ex.depth;
  return mesh.max.z - mesh.min.z;
}

export type SlabTable = 'slab' | 'structure_slab' | 'foundation' | 'roof' | 'stair_landing';

/**
 * One IFC slab (or slab-like body) → one row per plan piece. `top` anchored:
 * slab base_offset is the top face, foundations hang down from it too.
 */
export function convertSlab(ctx: ImportContext, types: TypeCatalog, id: number, table: SlabTable, extra: Record<string, AttrValue> = {}): OutEl[] {
  const { model } = ctx;
  const mesh = ctx.mesh(id);
  if (!mesh) { ctx.skip(id, 'no body geometry'); return []; }
  const polys = pieces(mesh);
  if (polys.length === 0) { ctx.skip(id, 'no plan footprint'); return []; }
  const level = ctx.levelOf(id, mesh.min.z);
  const thickness = slabThickness(ctx, id, mesh);
  // Sheets a few mm thick are paving / terrain helpers, not building slabs
  if (thickness < 0.005 && table !== 'roof') { ctx.skip(id, 'thinner than 5 mm (helper or terrain sheet)'); return []; }
  const ls = layerSet(model, id);
  const out: OutEl[] = [];
  if (polys.length > 1) ctx.note(`${ctx.label(id) ?? id}: ${polys.length} separate pieces imported as separate ${table} rows`);
  for (const poly of polys) {
    const attrs: Record<string, AttrValue> = { number: numberOf(ctx, id), ...extra };
    const props: Record<string, unknown> = {};
    const top = mesh.max.z - ctx.elevation(level);
    if (table === 'roof') {
      Object.assign(attrs, roofShape(mesh, thickness));
      props.base_offset = r3(mesh.min.z - ctx.elevation(level));
    } else {
      if (Math.abs(top) >= 0.0005) props.base_offset = r3(top);
      attrs.thickness = r3(thickness);
    }
    if (table === 'foundation') attrs.kind = attrs.kind ?? 'raft';
    if (ls && (table === 'slab' || table === 'structure_slab' || table === 'roof')) {
      // IFC layers stack upward from the reference plane when the sense is positive;
      // BimDown seq 1 is the top face.
      const inOrder = ls.usage?.sense === 'NEGATIVE';
      attrs.type_id = types.ensure(table === 'roof' ? 'roof_type' : 'slab_type', ls, ctx.label(model.typeOf.get(id) ?? 0) ?? ctx.label(id), inOrder);
      if (Math.abs(thickness - ls.total) < 0.0005) attrs.thickness = undefined;
    } else {
      attrs.material = elementMaterial(model, id) ?? (table === 'foundation' ? 'concrete' : undefined);
    }
    out.push(ctx.add(table, id, level, attrs, polygonGeometry(poly), props));
  }
  return out;
}

/** Roof shape from the upward faces: flat, shed, gable or hip, with the mean slope. */
function roofShape(mesh: WorldMesh, thickness: number): Record<string, AttrValue> {
  const s = roofSlopes(mesh);
  if (s.flatShare > 0.8 || s.slopeDeg < 2) return { roof_type: 'flat', slope: undefined, thickness: r3(mesh.max.z - mesh.min.z) };
  const roofType = s.directions <= 1 ? 'shed' : s.directions === 2 ? 'gable' : 'hip';
  // A pitched body's z extent is the rise plus the slab: keep the measured slab thickness.
  const t = thickness < (mesh.max.z - mesh.min.z) * 0.9 ? thickness : 0.25;
  return { roof_type: roofType, slope: Math.round(s.slopeDeg * 10) / 10, thickness: r3(t) };
}

/** IfcRoof: its own body, else the union of its slab parts (which are consumed). */
export function convertRoof(ctx: ImportContext, types: TypeCatalog, id: number): OutEl[] {
  const parts = ctx.model.parts.get(id) ?? [];
  if (!ctx.mesh(id) && parts.length) {
    const merged = mergeMeshes(parts.map(p => ctx.mesh(p)).filter((m): m is WorldMesh => !!m));
    if (merged) ctx.meshes.set(id, merged);
    // The layered type of the first part stands for the roof
    const first = parts.find(p => ctx.model.material.has(p));
    if (first && !ctx.model.material.has(id)) ctx.model.material.set(id, ctx.model.material.get(first)!);
  }
  for (const p of parts) ctx.consume(p, id);
  const rows = convertSlab(ctx, types, id, 'roof');
  // A glazed roof (skylight, Dachverglasung) is plates and members: the flat roof
  // polygon stays for plans, areas and exports, the 3D shows its real panes and frames.
  if (parts.length && parts.every(p => /^Ifc(Plate|Member)$/.test(ctx.model.className(p)))) {
    for (const r of rows) ctx.worldMeshes.set(r, parts);
  }
  return rows;
}

/** IfcSlab flavour from its PredefinedType (or its type's). */
export function slabKind(ctx: ImportContext, id: number): string {
  const l = ctx.model.line(id);
  const t = ctx.model.typeOf.get(id);
  const own = enumValue(l?.PredefinedType);
  const fromType = t ? enumValue(ctx.model.line(t)?.PredefinedType) : null;
  return (own && own !== 'NOTDEFINED' && own !== 'USERDEFINED' ? own : fromType) ?? 'FLOOR';
}

/** IfcCovering CEILING → ceiling (polygon at its underside). */
export function convertCeiling(ctx: ImportContext, id: number): OutEl[] {
  const mesh = ctx.mesh(id);
  if (!mesh) { ctx.skip(id, 'no body geometry'); return []; }
  const level = ctx.levelOf(id, mesh.min.z);
  return pieces(mesh).map(poly => ctx.add('ceiling', id, level, {
    number: numberOf(ctx, id), material: elementMaterial(ctx.model, id) ?? 'gypsum',
    // Underside = level + base_offset + height_offset (editor default drop -0.3 m), so pin the drop to 0.
  }, polygonGeometry(poly), { base_offset: r3(mesh.min.z - ctx.elevation(level)), height_offset: 0 }));
}

/** Tables an opening Polygon can be hosted on. */
export const SLAB_OPENING_HOSTS = new Set(['slab', 'structure_slab', 'roof']);

const ringOf = (ring: Position2[]): V2[] => ring.slice(0, -1).map(([x, y]) => ({ x, y }));

/**
 * An IfcOpeningElement through a slab or roof → an `opening` Polygon hosted on
 * the slab / roof row it falls in (skylights, shafts, stair holes). A hole
 * web-ifc already cut into the host outline for it moves to the opening, so
 * the void is stored once and stays editable.
 */
export function convertSlabOpening(ctx: ImportContext, id: number, hostEls: OutEl[]): OutEl | null {
  const raw = ctx.mesh(id);
  if (!raw) { ctx.skip(id, 'no geometry'); return null; }
  const mesh = placedOpening(ctx, id, raw, hostEls);
  const fp = pieces(mesh)[0];
  if (!fp) { ctx.skip(id, 'no plan footprint'); return null; }
  let host: OutEl | null = null, cut: PlanPolygon | null = null, best = 0;
  for (const h of hostEls) {
    if (!SLAB_OPENING_HOSTS.has(h.table) || h.geometry?.type !== 'Polygon') continue;
    const parts = clipToRing({ outer: fp.outer, holes: [], area: fp.area }, ringOf(h.geometry.coordinates[0]));
    const area = parts.reduce((a, p) => a + p.area, 0);
    if (area > best) { best = area; host = h; cut = parts[0]; }
  }
  if (!host || !cut || best < MIN_AREA / 5) { ctx.skip(id, `outside its ${hostEls[0]?.table ?? 'host'} outline`); return null; }
  const outline = cut.outer;
  // The same void twice (on the roof and on its slab part, or exported twice)
  for (const o of ctx.out) {
    if (o.table !== 'opening' || o.attrs.host_id !== host.id || o.geometry?.type !== 'Polygon') continue;
    const other = ringOf(o.geometry.coordinates[0]);
    if (overlapArea(other, outline) >= 0.8 * Math.min(Math.abs(polygonArea(other)), cut.area)) {
      ctx.skip(id, 'same cut as another opening in the slab / roof');
      return null;
    }
  }
  const geom = host.geometry as { type: 'Polygon'; coordinates: Position2[][] };
  const [outer, ...holes] = geom.coordinates;
  const kept = holes.filter(h => {
    const ring = ringOf(h);
    return overlapArea(ring, outline) < 0.5 * Math.min(Math.abs(polygonArea(ring)), cut!.area);
  });
  if (kept.length !== holes.length) host.geometry = { type: 'Polygon', coordinates: [outer, ...kept] };
  const el = ctx.add('opening', id, host.level, { host_id: host.id }, polygonGeometry({ outer: outline, holes: [], area: cut.area }));
  if (host.global) el.global = true;
  return el;
}

/**
 * Some Revit exports place a roof's openings relative to the roof but write
 * their bodies in storey coordinates, so the roof's own offset counts twice
 * and the opening floats beside / above it (web-ifc then cuts nothing). An
 * opening that misses its host vertically, but meets it once that local
 * offset is taken back, is moved there.
 */
function placedOpening(ctx: ImportContext, id: number, mesh: WorldMesh, hostEls: OutEl[]): WorldMesh {
  const hostMesh = hostEls.length ? ctx.mesh(hostEls[0].src) : null;
  if (!hostMesh) return mesh;
  const meets = (z0: number, z1: number) => z1 >= hostMesh.min.z - 0.01 && z0 <= hostMesh.max.z + 0.01;
  if (meets(mesh.min.z, mesh.max.z)) return mesh;
  const { model } = ctx;
  const rel = model.ref(model.line(id)?.ObjectPlacement)?.RelativePlacement;
  const at = model.ref(rel)?.Location;
  const c = model.ref(at)?.Coordinates;
  // Only a pure shift can be taken back
  const ratios = (d: any) => (model.ref(d)?.DirectionRatios ?? []).map((v: unknown) => num(v) ?? 0);
  const along = (d: any, k: number) => { const r = ratios(d); return !model.ref(d) || r.every((v: number, i: number) => Math.abs(v - (i === k ? 1 : 0)) < 1e-6); };
  if (!Array.isArray(c) || !along(model.ref(rel)?.Axis, 2) || !along(model.ref(rel)?.RefDirection, 0)) return mesh;
  const [dx, dy, dz] = [0, 1, 2].map(i => (num(c[i]) ?? 0) * model.scale);
  if (!meets(mesh.min.z - dz, mesh.max.z - dz)) return mesh;
  const p = new Float64Array(mesh.positions);
  for (let i = 0; i < p.length; i += 3) { p[i] -= dx; p[i + 1] -= dy; p[i + 2] -= dz; }
  const note = `${ctx.label(hostEls[0].src) ?? hostEls[0].id}: opening bodies sat (${r3(dx)}, ${r3(dy)}, ${r3(dz)}) m off the host (placement counted twice); moved back`;
  if (!ctx.notes.includes(note)) ctx.note(note);
  return withBounds(p, mesh.indices);
}
