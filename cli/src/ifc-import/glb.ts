/**
 * Minimal binary glTF 2.0 (GLB) writer: one mesh, one primitive per colour,
 * float32 positions + normals, uint32 indices, unlit-ish PBR materials
 * (double sided, alpha blended when translucent). No dependencies.
 */

export interface GlbPrimitive {
  /** Indices into the shared vertex arrays. */
  indices: Uint32Array;
  /** Base colour, sRGB 0..1 with alpha. */
  color: [number, number, number, number];
}

export interface GlbMesh {
  /** xyz triples, glTF frame (Y up, meters). */
  positions: Float32Array;
  normals?: Float32Array;
  primitives: GlbPrimitive[];
  name?: string;
}

const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const FLOAT = 5126;
const UNSIGNED_INT = 5125;

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const pad4 = (n: number) => (n + 3) & ~3;

export function encodeGlb(mesh: GlbMesh): Uint8Array {
  const { positions, normals } = mesh;
  const prims = mesh.primitives.filter(p => p.indices.length >= 3);
  const nv = positions.length / 3;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  const posBytes = positions.byteLength;
  const nrmBytes = normals ? normals.byteLength : 0;
  const idxBytes = prims.reduce((s, p) => s + p.indices.byteLength, 0);
  const binLength = pad4(posBytes + nrmBytes + idxBytes);
  const bin = new Uint8Array(binLength);
  bin.set(new Uint8Array(positions.buffer, positions.byteOffset, posBytes), 0);
  if (normals) bin.set(new Uint8Array(normals.buffer, normals.byteOffset, nrmBytes), posBytes);
  const idxStart = posBytes + nrmBytes;

  const bufferViews: Record<string, unknown>[] = [
    { buffer: 0, byteOffset: 0, byteLength: posBytes, target: ARRAY_BUFFER },
  ];
  const accessors: Record<string, unknown>[] = [
    { bufferView: 0, componentType: FLOAT, count: nv, type: 'VEC3', min, max },
  ];
  const attributes: Record<string, number> = { POSITION: 0 };
  if (normals) {
    bufferViews.push({ buffer: 0, byteOffset: posBytes, byteLength: nrmBytes, target: ARRAY_BUFFER });
    accessors.push({ bufferView: 1, componentType: FLOAT, count: nv, type: 'VEC3' });
    attributes.NORMAL = 1;
  }
  const idxView = bufferViews.length;
  bufferViews.push({ buffer: 0, byteOffset: idxStart, byteLength: idxBytes, target: ELEMENT_ARRAY_BUFFER });

  const materials: Record<string, unknown>[] = [];
  const materialOf = new Map<string, number>();
  const primitives: Record<string, unknown>[] = [];
  let off = 0;
  for (const p of prims) {
    bin.set(new Uint8Array(p.indices.buffer, p.indices.byteOffset, p.indices.byteLength), idxStart + off);
    const acc = accessors.length;
    accessors.push({ bufferView: idxView, byteOffset: off, componentType: UNSIGNED_INT, count: p.indices.length, type: 'SCALAR' });
    off += p.indices.byteLength;
    const [r, g, b, a] = p.color;
    const key = [r, g, b, a].map(v => v.toFixed(3)).join(',');
    let mat = materialOf.get(key);
    if (mat === undefined) {
      mat = materials.length;
      materialOf.set(key, mat);
      const alpha = Math.max(0, Math.min(1, a));
      materials.push({
        pbrMetallicRoughness: { baseColorFactor: [toLinear(r), toLinear(g), toLinear(b), alpha].map(v => Math.round(v * 1e4) / 1e4), metallicFactor: 0, roughnessFactor: 0.9 },
        doubleSided: true,
        ...(alpha < 0.99 ? { alphaMode: 'BLEND' } : {}),
      });
    }
    primitives.push({ attributes, indices: acc, material: mat, mode: 4 });
  }

  const json = {
    asset: { version: '2.0', generator: 'bimdown import-ifc' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, ...(mesh.name ? { name: mesh.name } : {}) }],
    meshes: [{ primitives }],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLength }],
  };
  const jsonText = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = pad4(jsonText.length);
  const total = 12 + 8 + jsonLength + 8 + binLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLength, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonText, 20);
  out.fill(0x20, 20 + jsonText.length, 20 + jsonLength);
  const binAt = 20 + jsonLength;
  dv.setUint32(binAt, binLength, true);
  dv.setUint32(binAt + 4, 0x004e4942, true); // 'BIN\0'
  out.set(bin, binAt + 8);
  return out;
}
