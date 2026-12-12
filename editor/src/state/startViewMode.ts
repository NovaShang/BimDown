/**
 * Which view (2D / 3D) a model opens in.
 *
 * A model with anything in it opens in 3D; an empty one in 2D (nothing to
 * see yet, the user is about to draw). A view the user picked for a model
 * (TopBar 2D/3D) is remembered per model key in localStorage and wins.
 * Authoring tools work in the plan: activating one in 3D goes to 2D.
 */
import type { LayerData, ProjectData } from '../types.ts';
import type { Tool, ViewMode } from './editorTypes.ts';

/** True when the model has at least one element (grids and other reference layers don't count). */
export function hasModelContent(project: ProjectData | null | undefined): boolean {
  if (!project) return false;
  const built = (l: LayerData) => l.discipline !== 'reference' && l.csvRows.size > 0;
  for (const floor of project.floors.values()) {
    if (floor.layers.some(built)) return true;
  }
  return project.globalLayers.some(built);
}

/** The view a model opens in: the user's remembered choice, else 3D unless it is empty. */
export function startViewMode(project: ProjectData, pref: ViewMode | null): ViewMode {
  return pref ?? (hasModelContent(project) ? '3d' : '2d');
}

/** Tools the 3D view keeps; any other tool activated in 3D switches to 2D. */
const TOOLS_3D = new Set<Tool>(['select', 'orbit', 'pan', 'zoom', 'relocate', 'relocate_hosted', 'rotate']);

export function toolNeeds2D(tool: Tool): boolean {
  return !TOOLS_3D.has(tool);
}

const PREF_PREFIX = 'bimdown:viewMode:';

export function loadViewModePref(key: string | undefined): ViewMode | null {
  if (!key) return null;
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(PREF_PREFIX + key) : null;
    return v === '2d' || v === '3d' ? v : null;
  } catch { return null; }
}

export function saveViewModePref(key: string | undefined, mode: ViewMode | null): void {
  if (!key || !mode) return;
  try { localStorage.setItem(PREF_PREFIX + key, mode); } catch { /* storage unavailable */ }
}
