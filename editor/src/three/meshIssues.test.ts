import { describe, expect, it } from 'vitest';
import { meshIssueWarnings, reportMeshIssue } from './meshIssues.ts';
import type { ProjectData } from '../types.ts';
import en from '../i18n/en.json';

describe('mesh issue warnings', () => {
  it('a misplaced GLB kept on a row with no geometry says so, not "showing its own geometry"', () => {
    const layer = { csvRows: new Map([['rl-1', { id: 'rl-1', mesh_file: 'mesh/rl-1.glb' }], ['sl-1', { id: 'sl-1', mesh_file: 'mesh/sl-1.glb' }]]) };
    const project = { floors: new Map(), globalLayers: [layer] } as unknown as ProjectData;
    reportMeshIssue('global:rl-1', 'mesh/rl-1.glb', 'misplaced');
    reportMeshIssue('global:sl-1', 'mesh/sl-1.glb', 'mismatch');
    const w = meshIssueWarnings(project);
    expect(w.map(x => [x.ids[0], x.text])).toEqual([['rl-1', 'warnings.meshMisplaced'], ['sl-1', 'warnings.meshMismatch']]);
    expect((en as Record<string, string>)['warnings.meshMisplaced']).toMatch(/no geometry of its own; shown as is/);
  });
});
