/**
 * Bounding box of a binary glTF (GLB) from its JSON chunk only: POSITION
 * accessor min/max (required by glTF 2.0) through the node transforms of the
 * default scene. glTF frame (metres, +Y up). Null when the file can't be read.
 */

type Mat4 = number[]; // column-major, as glTF

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  }
  return out;
}

interface GltfNode {
  mesh?: number; children?: number[]; matrix?: number[];
  translation?: number[]; rotation?: number[]; scale?: number[];
}

function nodeMatrix(n: GltfNode): Mat4 {
  if (n.matrix?.length === 16) return n.matrix;
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

export function glbJson(buf: Uint8Array): any | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) return null; // 'glTF'
  const len = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4e4f534a || 20 + len > buf.byteLength) return null; // 'JSON'
  try { return JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + len))); } catch { return null; }
}

export function glbBounds(buf: Uint8Array): { min: [number, number, number]; max: [number, number, number] } | null {
  const gltf = glbJson(buf);
  if (!gltf) return null;
  const nodes: GltfNode[] = gltf.nodes ?? [];
  const scene = gltf.scenes?.[gltf.scene ?? 0];
  const roots: number[] = scene?.nodes ?? nodes.map((_, i) => i);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const visit = (i: number, parent: Mat4, depth: number) => {
    const n = nodes[i];
    if (!n || depth > 64) return;
    const m = mul(parent, nodeMatrix(n));
    for (const p of n.mesh !== undefined ? gltf.meshes?.[n.mesh]?.primitives ?? [] : []) {
      const a = gltf.accessors?.[p.attributes?.POSITION];
      if (!a?.min || !a?.max) continue;
      for (let k = 0; k < 8; k++) {
        const v = [k & 1 ? a.max[0] : a.min[0], k & 2 ? a.max[1] : a.min[1], k & 4 ? a.max[2] : a.min[2]];
        for (let r = 0; r < 3; r++) {
          const w = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r];
          if (w < min[r]) min[r] = w;
          if (w > max[r]) max[r] = w;
        }
      }
    }
    for (const c of n.children ?? []) visit(c, m, depth + 1);
  };
  for (const r of roots) visit(r, IDENTITY, 0);
  if (!Number.isFinite(min[0])) return null;
  return { min: min as [number, number, number], max: max as [number, number, number] };
}
