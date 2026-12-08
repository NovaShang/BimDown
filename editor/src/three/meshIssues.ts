/**
 * Mesh files the 3D view could not use (failed to load, or not where the
 * element is), reported by the 3D view and listed in the warnings panel while
 * the project still references them.
 */
import type { ModelWarning } from '../warnings/modelWarnings.ts';
import type { ProjectData } from '../types.ts';

export type MeshIssueReason = 'load' | 'mismatch' | 'nofile';

interface MeshIssue { levelId: string; id: string; file: string; reason: MeshIssueReason }

const issues = new Map<string, MeshIssue>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version++;
  for (const l of listeners) l();
}

/** `sceneId` is the 3D element id, `<levelId>:<id>` (`global:<id>` for global/). */
export function reportMeshIssue(sceneId: string, file: string, reason: MeshIssueReason): void {
  const prev = issues.get(sceneId);
  if (prev && prev.file === file && prev.reason === reason) return;
  const i = sceneId.indexOf(':');
  issues.set(sceneId, { levelId: sceneId.slice(0, i), id: sceneId.slice(i + 1), file, reason });
  changed();
}

export function subscribeMeshIssues(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export const meshIssuesVersion = () => version;

/** Warnings for the reported GLBs still referenced by `project` (same element, same file). */
export function meshIssueWarnings(project: ProjectData | null): ModelWarning[] {
  if (!project) return [];
  const out: ModelWarning[] = [];
  for (const [key, m] of issues) {
    const layers = m.levelId === 'global' ? project.globalLayers : project.floors.get(m.levelId)?.layers ?? [];
    if (!layers.some(l => l.csvRows.get(m.id)?.mesh_file === m.file)) continue;
    out.push({
      key: `mesh:${key}`, kind: 'mesh', levelId: m.levelId, ids: [m.id],
      text: m.reason === 'load' ? 'warnings.meshLoad' : m.reason === 'nofile' ? 'warnings.meshNoFile' : 'warnings.meshMismatch',
      params: { id: m.id, file: m.file },
    });
  }
  return out;
}
