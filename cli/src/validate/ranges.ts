/**
 * Value range validation — catches millimeter-vs-meter mistakes.
 *
 * Any float field value > threshold is flagged as a likely unit error.
 * Field-specific thresholds override the default where needed.
 */
import type { ResolvedTable } from '../schema/types.js';
import type { CsvData } from '../utils/csv.js';
import { UNIT_TO_M } from '../utils/units.js';
import { numericFieldError } from '../build/model-checks.js';

/** Per-field max reasonable values in meters. */
const FIELD_MAX: Record<string, number> = {
  elevation: 500,       // tallest buildings ~500m
  base_offset: 100,
  top_offset: 100,
  thickness: 2,
  width: 30,
  height: 20,
  size_x: 10,
  size_y: 10,
  length: 100,
  position: 100,         // distance in meters along host wall
  start_x: 10000,      // site coordinates can be large
  start_y: 10000,
  end_x: 10000,
  end_y: 10000,
  start_z: 500,
  end_z: 500,
  step_count: 200,      // not meters, but still bounded
};

/** Default max for any float field not in FIELD_MAX. */
const DEFAULT_MAX = 1000;

/** Deep foundations (drilled piers, piles) are far thicker than any wall or slab. */
const TABLE_FIELD_MAX: Record<string, Record<string, number>> = {
  foundation: { thickness: 60 },
  foundation_type: { thickness: 60 },
  // A DXF underlay's origin may sit far from the plan (survey coordinates);
  // scale is units per pixel / point / drawing unit, not a length.
  underlay: { x: 1e7, y: 1e7, scale: 1e6 },
  // Trees, cars and long counters outgrow the 10 m section limit.
  furniture: { size_x: 30, size_y: 30 },
  furniture_type: { size_x: 30, size_y: 30 },
  // Paper millimetres and a scale denominator, not model lengths.
  sheet_viewport: { x: 1e7, y: 1e7, scale: 1e7 },
};

export function validateRanges(path: string, table: ResolvedTable, data: CsvData, units = 'm'): string[] {
  const toM = UNIT_TO_M[units] ?? 1;
  const issues: string[] = [];

  // Quantities that are not lengths (flow, load, voltage, …) are not range-checked.
  const floatFields = table.csvFields.filter(
    (f) => (f.type === 'float' || f.type === 'int') && f.name !== 'id' && f.unit !== 'none',
  );

  // Sign rules shared with the editor (thickness, widths… > 0; positions ≥ 0)
  const numericFields = table.csvFields.filter((f) => f.type === 'float' || f.type === 'int');

  for (let i = 0; i < data.rows.length; i++) {
    const row = data.rows[i];
    const rowNum = i + 2; // 1-indexed + header

    for (const field of numericFields) {
      const err = numericFieldError(field.name, row[field.name]);
      if (err) issues.push(`${path}:${rowNum}  ${field.name}=${row[field.name]} must be ${err === 'positive' ? 'greater than 0' : '0 or more'}`);
    }

    for (const field of floatFields) {
      const raw = row[field.name];
      if (raw === undefined || raw === '') continue;

      const val = Number(raw);
      if (isNaN(val)) continue;

      const max = TABLE_FIELD_MAX[table.name]?.[field.name] ?? FIELD_MAX[field.name] ?? DEFAULT_MAX;
      if (field.name !== 'step_count' && Math.abs(val) * toM > max) {
        issues.push(
          `${path}:${rowNum}  ${field.name}=${raw} is out of range for project units "${units}" (max reasonable: ${+(max / toM).toPrecision(4)} ${units}) — check the unit`,
        );
      } else if (field.name === 'step_count' && Math.abs(val) > max) {
        issues.push(`${path}:${rowNum}  ${field.name}=${raw} is out of range (max reasonable: ${max})`);
      }
    }
  }

  return issues;
}
