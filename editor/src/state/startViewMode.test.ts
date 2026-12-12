import { describe, it, expect, beforeEach, vi } from 'vitest';
import { editorReducer, initialState } from './editorReducer.ts';
import type { EditorState } from './editorTypes.ts';
import type { LayerData, ProjectData } from '../types.ts';
import { hasModelContent, loadViewModePref, saveViewModePref } from './startViewMode.ts';

const layer = (tableName: string, rows = 0): LayerData => ({
  discipline: 'architecture', tableName, geojsonContent: '',
  csvRows: new Map(Array.from({ length: rows }, (_, i) => [`w-${i}`, { id: `w-${i}` }])) as LayerData['csvRows'],
});

const project = (rows: number): ProjectData => ({
  levels: [{ id: 'lv-1', number: '1', name: 'L1', elevation: 0 }],
  floors: new Map([['lv-1', { levelId: 'lv-1', levelName: 'L1', layers: [layer('wall', rows)] }]]),
  globalLayers: [], mepSystems: [], metadata: { format_version: '1' },
} as unknown as ProjectData);

const load = (s: EditorState, p: ProjectData, model = 'm', viewMode?: '2d' | '3d') =>
  editorReducer(s, { type: 'SET_PROJECT', model, project: p, grids: [], viewMode });

describe('start view mode', () => {
  it('opens a model with elements in 3D, an empty one in 2D', () => {
    expect(hasModelContent(project(0))).toBe(false);
    const gridOnly = { ...project(0), globalLayers: [{ ...layer('grid', 2), discipline: 'reference' }] } as ProjectData;
    expect(hasModelContent(gridOnly)).toBe(false);
    const built = load(initialState, project(3));
    expect(built.viewMode).toBe('3d');
    expect(built.activeTool).toBe('orbit');
    expect(load(initialState, project(0)).viewMode).toBe('2d');
  });

  it("keeps the user's remembered pick and an explicit viewMode", () => {
    expect(load({ ...initialState, viewModePref: '2d' }, project(3)).viewMode).toBe('2d');
    expect(load({ ...initialState, viewModePref: '3d' }, project(0)).viewMode).toBe('3d');
    expect(load(initialState, project(3), 'demo', '2d').viewMode).toBe('2d');
  });

  it('a reload of the same model keeps the current view', () => {
    let s = load(initialState, project(3));
    s = editorReducer(s, { type: 'SET_VIEW_MODE', mode: '2d' });
    s = load(s, project(4));
    expect(s.viewMode).toBe('2d');
  });

  it('only an explicit switch is remembered', () => {
    let s = load(initialState, project(3));
    s = editorReducer(s, { type: 'SET_VIEW_MODE', mode: '2d' });
    expect(s.viewModePref).toBeNull();
    s = editorReducer(s, { type: 'SET_VIEW_MODE', mode: '2d', explicit: true });
    expect(s.viewModePref).toBe('2d');
  });
});

describe('SHOW_MODEL_3D (after an AI run built the model)', () => {
  it('goes to 3D once there is something to see', () => {
    let s = load(initialState, project(0));
    expect(editorReducer(s, { type: 'SHOW_MODEL_3D' }).viewMode).toBe('2d');
    s = load(s, project(2));
    expect(editorReducer(s, { type: 'SHOW_MODEL_3D' }).viewMode).toBe('3d');
  });

  it("leaves the user's pick and an active drawing tool alone", () => {
    const s = load(initialState, project(0));
    const built = load(s, project(2));
    expect(editorReducer({ ...built, viewModePref: '2d' }, { type: 'SHOW_MODEL_3D' }).viewMode).toBe('2d');
    const drawing = editorReducer(built, { type: 'SET_TOOL', tool: 'draw_line' });
    expect(editorReducer(drawing, { type: 'SHOW_MODEL_3D' }).viewMode).toBe('2d');
  });
});

describe('authoring tools in 3D', () => {
  it('switch the view to 2D; view tools stay in 3D', () => {
    const s = load(initialState, project(3));
    expect(s.viewMode).toBe('3d');
    const drawn = editorReducer(s, { type: 'SET_TOOL', tool: 'draw_line' });
    expect(drawn.viewMode).toBe('2d');
    expect(drawn.activeTool).toBe('draw_line');
    expect(drawn.viewModePref).toBeNull();
    for (const tool of ['select', 'orbit', 'pan', 'rotate'] as const) {
      expect(editorReducer(s, { type: 'SET_TOOL', tool }).viewMode).toBe('3d');
    }
  });
});

describe('remembered pick storage', () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } });
  });
  it('round-trips per key', () => {
    expect(loadViewModePref('project:a')).toBeNull();
    saveViewModePref('project:a', '2d');
    expect(loadViewModePref('project:a')).toBe('2d');
    expect(loadViewModePref('project:b')).toBeNull();
    expect(loadViewModePref(undefined)).toBeNull();
  });
});
