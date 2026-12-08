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

  // The 2026-12 re-export has stair geometry (sketched stairs rebuilt from their
  // treads) and every GLB placed per the spec.
  it('has stair geometry and no misplaced GLBs', () => {
    expect(validateStairs(RAC).warnings.filter(w => w.includes('no geometry'))).toEqual([]);
    expect(meshWarnings(RAC)).toEqual([]);
  }, 60_000);
});
