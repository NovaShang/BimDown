import { describe, expect, it } from 'vitest';
import { resolveHeight } from './elementTo3D.ts';
import { spanHeight } from '../../schedule/quantities.ts';
import type { CanonicalElement } from '../../model/elements.ts';
import type { Level } from '../../types.ts';

const levels = (pairs: [string, number][]) => new Map(pairs);
/** Absolute [bottom, top] the 3D gives an element on `level`. */
function span(attrs: Record<string, string>, level: string, elevations: Map<string, number>, fallback = 3) {
  const e = elevations.get(level)!;
  const { height, baseOffset } = resolveHeight(attrs, e, elevations, fallback);
  return [+(e + baseOffset).toFixed(3), +(e + baseOffset + height).toFixed(3)];
}

// Levels of the DigitalHub and Duplex templates (3D audit, 2026-12).
const DIGITALHUB = levels([['lv-B1', -3.37], ['lv-1', -0.15], ['lv-2', 3.75]]);
const DUPLEX = levels([['lv-B1', -1.25], ['lv-1', 0], ['lv-2', 3.1], ['lv-3', 6.0]]);

describe('resolveHeight follows spec vertical_span', () => {
  it('blank top_level_id = the level immediately above, plus top_offset (DigitalHub w-66: two-storey facade to 8.15)', () => {
    expect(span({ base_offset: '0.15', top_offset: '4.4' }, 'lv-1', DIGITALHUB)).toEqual([0, 8.15]);
  });

  it('a short level gap is not skipped (DigitalHub basement plinth w-123 stops at 0.0)', () => {
    expect(span({ base_offset: '2.55', top_offset: '0.15' }, 'lv-B1', DIGITALHUB)).toEqual([-0.82, 0]);
  });

  it('negative top_offset lowers the top (DigitalHub lv-1 walls under beams)', () => {
    expect(span({ top_offset: '-0.25' }, 'lv-1', DIGITALHUB)).toEqual([-0.15, 3.5]);
  });

  it('Duplex parapets w-45/w-46 are 0.488 m, not storey height', () => {
    const [bottom, top] = span({ base_offset: '-0.488', top_offset: '-2.9' }, 'lv-2', DUPLEX);
    expect([bottom, top]).toEqual([2.612, 3.1]);
    expect(+(top - bottom).toFixed(3)).toBe(0.488);
  });

  it('Duplex T/FDN walls span the 1.25 m to Level 1', () => {
    expect(span({}, 'lv-B1', DUPLEX)).toEqual([-1.25, 0]);
  });

  it('Duplex Level 2 walls reach the Roof 2.9 m above (no 3 m minimum span)', () => {
    expect(span({}, 'lv-2', DUPLEX)).toEqual([3.1, 6]);
    expect(span({ top_offset: '-0.305' }, 'lv-2', DUPLEX)).toEqual([3.1, 5.695]);
  });

  it('explicit top_level_id plus top_offset', () => {
    expect(span({ top_level_id: 'lv-3', top_offset: '0.5', base_offset: '0.1' }, 'lv-1', DUPLEX)).toEqual([0.1, 6.5]);
  });

  it('an unknown top_level_id falls back to the level above', () => {
    expect(span({ top_level_id: 'lv-9' }, 'lv-1', DUPLEX)).toEqual([0, 3.1]);
  });

  it('on the highest level: height, else the fallback', () => {
    expect(span({ height: '1.1' }, 'lv-3', DUPLEX)).toEqual([6, 7.1]);
    expect(span({ top_offset: '2' }, 'lv-3', DUPLEX, 2.5)).toEqual([6, 8.5]);
  });

  it('agrees with the schedules (spanHeight)', () => {
    const lv: Level[] = [...DUPLEX].map(([id, elevation]) => ({ id, name: id, elevation }) as Level);
    const cases: [string, Record<string, string>][] = [
      ['lv-2', { base_offset: '-0.488', top_offset: '-2.9' }],
      ['lv-B1', {}],
      ['lv-1', { top_level_id: 'lv-3', top_offset: '-0.2' }],
    ];
    for (const [level, attrs] of cases) {
      const el = { id: 'w', tableName: 'wall', geometry: 'line', attrs } as unknown as CanonicalElement;
      const { height } = resolveHeight(attrs, DUPLEX.get(level)!, DUPLEX, 3);
      expect(spanHeight(el, lv.find(l => l.id === level)!, lv)).toBeCloseTo(height, 9);
    }
  });
});
