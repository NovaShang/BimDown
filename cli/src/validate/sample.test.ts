import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { validate } from './index.js';
import { validateStairs } from './stairs.js';
import { meshWarnings } from './meshes.js';

const RAC = join(import.meta.dirname, '..', '..', '..', 'sample_data', 'rac_advanced');

// The Revit sample is the fixture for CLI and editor tests: keep it valid
// (scripts/fix-rac-advanced.mjs repaired the raw export).
describe('sample_data/rac_advanced', () => {
  it('validates with no issues', () => {
    expect(validate(RAC)).toEqual([]);
  }, 60_000);

  // Known export gaps that need a Revit re-export, reported as warnings (not
  // issues): stairs without a path and pre-spec GLBs centred on their own origin.
  // Update when the sample is re-exported.
  it('warns about its stairs without geometry and misplaced GLBs', () => {
    expect(validateStairs(RAC).warnings.filter(w => w.includes('stair.csv') && w.includes('no geometry'))).toHaveLength(5);
    const mesh = meshWarnings(RAC);
    expect(mesh.map(w => w.split('  ')[1]).sort()).toEqual(['cl-7', 'ro-6', 'sl-1', ...[1, 2, 3, 4, 5, 6, 7, 8].map(i => `rl-${i}`)].sort());
  }, 60_000);
});
