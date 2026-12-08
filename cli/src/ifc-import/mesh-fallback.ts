/**
 * Mesh fallback: products that found no BimDown table (proxies, site
 * furniture, trees, parking, chargers, skylights in roofs, loose plates …)
 * keep their real geometry as a `mesh` row + `mesh/<id>.glb`.
 *
 * Coordinate convention (spec/csv-schema/mesh.yaml): the GLB holds the
 * element in a local glTF frame (Y up, meters; local plan (lx, ly, lz) is
 * stored as (lx, lz, -ly)); the row places it: `x`, `y`, `z` the local
 * origin (z absolute, like level elevations; `level_id` only names the
 * storey), `rotation` degrees CCW about +Z. The local origin is the bottom centre of the body's
 * box in that frame; the frame turns with the product placement, so
 * repeated objects (trees, parking bays) share one GLB file.
 */
import type { ImportContext, OutEl } from './context.js';
import { loadRenderMeshes, type RenderMesh } from './geometry.js';
import { encodeGlb } from './glb.js';
import { r3 } from './math.js';

/** Classes never kept as meshes: voids, helpers, ports, fixings. */
const NEVER = /^Ifc(Opening|VirtualElement|DistributionPort|Space$|Annotation|Grid|Fastener|MechanicalFastener|DiscreteAccessory|Reinforc|Tendon|VoidingFeature|SurfaceFeature)/;
/** Skip reasons that are not losses (the element is represented otherwise, or is a helper). */
const NOT_LOST = /^(filled by|same cut|same outline|thinner than|no body geometry|no geometry|no placement|no axes)/;

/** All GLBs of one import together (browser memory, upload size). */
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

const CATEGORY: [RegExp, string][] = [
  [/^IfcBuildingElementProxy$/, 'Generic Models'],
  [/^Ifc(FurnishingElement|Furniture|SystemFurnitureElement)$/, 'Furniture'],
  [/^IfcGeographicElement$/, 'Site'],
  [/^IfcWindow$/, 'Windows'],
  [/^IfcDoor$/, 'Doors'],
  [/^IfcTransportElement$/, 'Specialty Equipment'],
  [/^IfcCovering$/, 'Coverings'],
  [/^IfcPlate$/, 'Plates'],
  [/^IfcMember$/, 'Structural Framing'],
  [/^IfcRailing$/, 'Railings'],
  [/^IfcStair/, 'Stairs'],
  [/^IfcRamp/, 'Ramps'],
  [/^IfcSlab$/, 'Floors'],
  [/^IfcRoof$/, 'Roofs'],
  [/^IfcWall/, 'Walls'],
  [/^IfcColumn$/, 'Columns'],
  [/^IfcBeam$/, 'Structural Framing'],
  [/^IfcCableSegment$/, 'Cable'],
];

function category(ctx: ImportContext, id: number): string {
  const { model } = ctx;
  // Revit exports carry the category in a property ("Category" / "Kategorie" in Other / Sonstige)
  const own = model.prop(id, /./, 'Category') ?? model.prop(id, /./, 'Kategorie');
  if (typeof own === 'string' && own.trim()) return own.trim();
  const cls = model.className(id);
  for (const [re, c] of CATEGORY) if (re.test(cls)) return c;
  return cls.replace(/^Ifc/, '');
}

/** Elements still without a BimDown row once every converter has run. */
export function meshCandidates(ctx: ImportContext, ids: number[]): number[] {
  return ids.filter(id => {
    if (ctx.bySrc.get(id)?.length || ctx.consumed.has(id)) return false;
    if (NEVER.test(ctx.model.className(id))) return false;
    const why = ctx.skipped.get(id);
    return !(why && NOT_LOST.test(why));
  });
}

/** FNV-1a over the GLB bytes: identical local meshes share one file. */
function hash(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193);
    h2 = Math.imul(h2 ^ bytes[i], 0x5bd1e995);
  }
  return `${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}:${bytes.length}`;
}

/** Plan heading of a product's placement (degrees CCW, 0.01° steps). */
function heading(ctx: ImportContext, id: number): number {
  const m = ctx.model.productMatrix(id);
  if (!m || Math.hypot(m[0], m[1]) < 1e-6) return 0;
  const deg = Math.round((Math.atan2(m[1], m[0]) * 180) / Math.PI * 100) / 100;
  return Math.abs(deg) < 0.01 || Math.abs(Math.abs(deg) - 360) < 0.01 ? 0 : deg;
}

/** Local GLB (glTF frame) of a world render mesh turned by -`deg`, and the local origin in world. */
function toLocal(rm: RenderMesh, deg: number) {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const n = rm.positions.length / 3;
  const lx = new Float64Array(n), ly = new Float64Array(n), lz = new Float64Array(n);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity;
  for (let i = 0; i < n; i++) {
    const x = rm.positions[i * 3], y = rm.positions[i * 3 + 1], z = rm.positions[i * 3 + 2];
    // rotate by -a
    const u = x * c + y * s, v = -x * s + y * c;
    lx[i] = u; ly[i] = v; lz[i] = z;
    if (u < x0) x0 = u; if (u > x1) x1 = u;
    if (v < y0) y0 = v; if (v > y1) y1 = v;
    if (z < z0) z0 = z;
  }
  // Origin on a mm grid so equal bodies give equal local coordinates
  const ou = Math.round(((x0 + x1) / 2) * 1000) / 1000, ov = Math.round(((y0 + y1) / 2) * 1000) / 1000, oz = Math.round(z0 * 1000) / 1000;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const q = (v: number) => Math.round(v * 1e4) / 1e4 + 0; // 0.1 mm grid, no -0
  for (let i = 0; i < n; i++) {
    const px = q(lx[i] - ou), py = q(ly[i] - ov), pz = q(lz[i] - oz);
    positions[i * 3] = px; positions[i * 3 + 1] = pz; positions[i * 3 + 2] = -py;
    const nx = rm.normals[i * 3], ny = rm.normals[i * 3 + 1], nz = rm.normals[i * 3 + 2];
    const nu = nx * c + ny * s, nv = -nx * s + ny * c;
    normals[i * 3] = q(nu); normals[i * 3 + 1] = q(nz); normals[i * 3 + 2] = q(-nv);
  }
  // Back to world: rotate the local origin by +a
  return { positions, normals, origin: { x: ou * c - ov * s, y: ou * s + ov * c, z: oz } };
}

/** One GLB in the world frame (spec: glTF (X, Y, Z) = BimDown (x, z, -y), absolute z) from several render meshes. */
function encodeWorld(parts: RenderMesh[]): Uint8Array {
  const n = parts.reduce((a, m) => a + m.positions.length / 3, 0);
  const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3);
  const byColor = new Map<string, { color: [number, number, number, number]; idx: number[] }>();
  const q = (v: number) => Math.round(v * 1e4) / 1e4 + 0;
  let base = 0;
  for (const m of parts) {
    const k = m.positions.length / 3;
    for (let i = 0; i < k; i++) {
      const o = (base + i) * 3;
      positions[o] = q(m.positions[i * 3]); positions[o + 1] = q(m.positions[i * 3 + 2]); positions[o + 2] = q(-m.positions[i * 3 + 1]);
      normals[o] = q(m.normals[i * 3]); normals[o + 1] = q(m.normals[i * 3 + 2]); normals[o + 2] = q(-m.normals[i * 3 + 1]);
    }
    for (const g of m.groups) {
      const key = g.color.map(v => v.toFixed(3)).join(',');
      let p = byColor.get(key);
      if (!p) byColor.set(key, p = { color: g.color, idx: [] });
      for (let i = g.start; i < g.start + g.count; i++) p.idx.push(m.indices[i] + base);
    }
    base += k;
  }
  return encodeGlb({ positions, normals, primitives: [...byColor.values()].map(p => ({ color: p.color, indices: new Uint32Array(p.idx) })) });
}

export interface MeshFallbackResult {
  rows: OutEl[];
  /** Project-relative path → GLB bytes. */
  assets: Record<string, Uint8Array>;
}

/**
 * Keep `ids` (meshCandidates) as mesh rows with GLB files. Elements without
 * display geometry stay skipped with their reason.
 */
export function convertMeshes(ctx: ImportContext, ids: number[]): MeshFallbackResult {
  const assets: Record<string, Uint8Array> = {};
  const rows: OutEl[] = [];
  if (!ctx.tables.has('mesh') || (ids.length === 0 && ctx.worldMeshes.size === 0)) return { rows, assets };
  const meshes = loadRenderMeshes(ctx.model, ids);
  const files = new Map<string, string>(); // hash → path
  let total = 0, overBudget = 0;
  for (const id of ids) {
    const rm = meshes.get(id);
    if (!rm) continue;
    const deg = heading(ctx, id);
    const local = toLocal(rm, deg);
    // One primitive per colour
    const byColor = new Map<string, { color: [number, number, number, number]; idx: number[] }>();
    for (const g of rm.groups) {
      const key = g.color.map(v => v.toFixed(3)).join(',');
      let p = byColor.get(key);
      if (!p) byColor.set(key, p = { color: g.color, idx: [] });
      for (let i = g.start; i < g.start + g.count; i++) p.idx.push(rm.indices[i]);
    }
    const glb = encodeGlb({
      positions: local.positions, normals: local.normals,
      primitives: [...byColor.values()].map(p => ({ color: p.color, indices: new Uint32Array(p.idx) })),
    });
    const key = hash(glb);
    let path = files.get(key);
    if (!path) {
      if (total + glb.length > MAX_TOTAL_BYTES) { overBudget++; ctx.skip(id, 'mesh fallback size limit reached'); continue; }
      total += glb.length;
    }
    let minZ = Infinity;
    for (let i = 2; i < rm.positions.length; i += 3) if (rm.positions[i] < minZ) minZ = rm.positions[i];
    const level = ctx.levelOf(id, minZ);
    const el = ctx.add('mesh', id, level, {
      category: category(ctx, id),
      name: ctx.label(id),
      level_id: ctx.levels[level]?.id,
      mesh_file: '',
      x: r3(local.origin.x), y: r3(local.origin.y), z: r3(local.origin.z),
      rotation: deg || undefined,
    }, null);
    el.global = true; // mesh rows live in global/, placed on their level_id
    if (!path) {
      path = `mesh/${el.id}.glb`;
      files.set(key, path);
      assets[path] = glb;
    }
    el.attrs.mesh_file = path;
    rows.push(el);
  }
  // Rows that keep their parametric geometry but show the IFC bodies in 3D (world frame, one GLB per row)
  let worldRows = 0;
  if (ctx.worldMeshes.size) {
    const srcIds = [...new Set([...ctx.worldMeshes.values()].flat())];
    const rms = loadRenderMeshes(ctx.model, srcIds);
    for (const [el, ids] of ctx.worldMeshes) {
      const parts = ids.map(i => rms.get(i)).filter((m): m is RenderMesh => !!m);
      if (!parts.length) continue;
      const glb = encodeWorld(parts);
      if (total + glb.length > MAX_TOTAL_BYTES) { overBudget++; continue; }
      total += glb.length;
      const path = `mesh/${el.id}.glb`;
      assets[path] = glb;
      el.attrs.mesh_file = path;
      worldRows++;
    }
  }
  if (worldRows) ctx.note(`${worldRows} roofs / glazing show their IFC bodies in 3D (mesh_file, world frame)`);
  if (rows.length) ctx.note(`${rows.length} elements without a BimDown category kept as meshes (${Object.keys(assets).length - worldRows} GLB files, ${(total / 1048576).toFixed(1)} MB)`);
  if (overBudget) ctx.note(`${overBudget} more elements skipped: GLB files over ${MAX_TOTAL_BYTES / 1048576} MB in total`);
  return { rows, assets };
}
