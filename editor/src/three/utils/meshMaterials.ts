import { Color, type Material, type Mesh, type MeshStandardMaterial, type Object3D } from 'three';

/** Deep clone with per-instance materials, so highlighting one instance leaves the others alone. */
export function cloneWithOwnMaterials(src: Object3D): Object3D {
  const copy = src.clone(true);
  copy.traverse(obj => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map(m => m.clone())
      : (mesh.material as Material).clone();
  });
  return copy;
}

const HIGHLIGHT_COLOR = new Color('#06b6d4');

/** Apply or remove the selection highlight; the GLB's own emissive comes back on removal. */
export function applyHighlight(group: Object3D, highlighted: boolean) {
  group.traverse(obj => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const mat = m as MeshStandardMaterial;
      if (!mat.emissive) continue;
      const saved = mat.userData.bdEmissive as { color: Color; intensity: number } | undefined;
      if (highlighted) {
        if (!saved) mat.userData.bdEmissive = { color: mat.emissive.clone(), intensity: mat.emissiveIntensity };
        mat.emissive.copy(HIGHLIGHT_COLOR);
        mat.emissiveIntensity = 0.4;
      } else if (saved) {
        mat.emissive.copy(saved.color);
        mat.emissiveIntensity = saved.intensity;
        delete mat.userData.bdEmissive;
      }
    }
  });
}

