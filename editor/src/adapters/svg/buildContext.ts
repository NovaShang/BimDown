import type { CanonicalElement, LineElement } from '../../model/elements.ts';
import type { ForeignHostedIndex } from '../../model/globalHosts.ts';
import type { Level, SystemDef } from '../../types.ts';
import type { GeometryContext } from '../../elements/archetypes.ts';
import type { TypeCatalog } from '../../model/types/catalog.ts';
import { metre } from '../../annotation/geometry.ts';
import type { CrossLevelIndex } from '../../model/crossLevel.ts';

const WALL_HOSTS = new Set(['wall', 'structure_wall', 'curtain_wall']);

interface BuildGeometryContextOpts {
  level: Level;
  allLevels: Level[];
  allElements: Map<string, CanonicalElement>;
  /** Project-level MEP system definitions; default [] when project has none. */
  mepSystems?: SystemDef[];
  /** Project element types (for layered wall rendering). */
  types?: TypeCatalog;
  /** Project units per metre (1000 for mm); default: the open project's (editor), else 1. */
  unitsPerMetre?: number;
  /** Roofs / slabs / shafts of every level (wall top attachment, shafts). */
  crossLevel?: CrossLevelIndex;
  /** Global walls / room separators standing on this level (model/globalHosts.ts). */
  levelGlobals?: LineElement[];
  /** Global-element contexts: level doors / windows / openings hosted on global walls. */
  foreignHostedOf?: ForeignHostedIndex;
}

/**
 * Build a fresh GeometryContext for one render pass. Memo cache lives only
 * for the duration of this context — adapters create a new one whenever the
 * element map or level changes.
 */
export function buildGeometryContext(opts: BuildGeometryContextOpts): GeometryContext {
  const { level, allLevels, allElements, mepSystems = [], types, crossLevel, levelGlobals, foreignHostedOf } = opts;

  const levelElevations = new Map<string, number>();
  for (const l of allLevels) levelElevations.set(l.id, l.elevation);

  const memoStore = new Map<string, unknown>();

  // A door's host_id may name a global wall standing on the level.
  // (Not when the level has a wall of that id itself: ids are per level, and
  // the 3D view keys its elements `<level>:<id>`.)
  let globals: Map<string, LineElement> | null = null;
  let localHosts: Set<string> | null = null;
  const globalById = (id: string): CanonicalElement | undefined => {
    if (!levelGlobals || levelGlobals.length === 0) return undefined;
    if (!globals) globals = new Map(levelGlobals.map(g => [g.id, g]));
    if (id.startsWith('global:')) return globals.get(id.slice(7));
    if (!localHosts) {
      localHosts = new Set();
      for (const el of allElements.values()) {
        if (WALL_HOSTS.has(el.tableName) && !el.id.startsWith('global:')) localHosts.add(el.id.slice(el.id.indexOf(':') + 1));
      }
    }
    return localHosts.has(id) ? undefined : globals.get(id);
  };

  const byTableCache = new Map<string, CanonicalElement[]>();
  function elementsByTable(tableName: string, selfId?: string): CanonicalElement[] {
    let arr = byTableCache.get(tableName);
    if (!arr) {
      arr = [];
      for (const el of allElements.values()) {
        if (el.tableName === tableName) arr.push(el);
      }
      byTableCache.set(tableName, arr);
    }
    return selfId ? arr.filter(e => e.id !== selfId) : arr;
  }

  // Elements by their explicit host reference (host_id attr or hostId), in
  // map order, built on first use: one pass instead of one per host.
  let byHostRef: Map<string, { el: CanonicalElement; order: number }[]> | null = null;
  const hostedCache = new Map<string, CanonicalElement[]>();
  function hostedOf(hostId: string): CanonicalElement[] {
    let arr = hostedCache.get(hostId);
    if (arr) return arr;
    if (!byHostRef) {
      byHostRef = new Map();
      let order = 0;
      for (const el of allElements.values()) {
        const explicit = el.attrs.host_id || el.hostId;
        if (explicit) {
          let list = byHostRef.get(explicit);
          if (!list) byHostRef.set(explicit, list = []);
          list.push({ el, order });
        }
        order++;
      }
    }
    const colonIdx = hostId.indexOf(':');
    const unprefixed = colonIdx >= 0 ? hostId.substring(colonIdx + 1) : hostId;
    const matches = [...(byHostRef.get(hostId) ?? [])];
    if (unprefixed !== hostId) {
      // A global wall drawn on a level (`global:w-1`): this level's elements naming
      // w-1, unless w-1 is also one of the level's own walls (ids are per level).
      const local = hostId.startsWith('global:') ? allElements.get(unprefixed) : undefined;
      if (!local || !WALL_HOSTS.has(local.tableName)) matches.push(...(byHostRef.get(unprefixed) ?? []));
    }
    arr = matches.sort((a, b) => a.order - b.order).map(m => m.el);
    hostedCache.set(hostId, arr);
    return arr;
  }

  return {
    level,
    levelElevation: level.elevation,
    levelElevations,
    unitsPerMetre: opts.unitsPerMetre ?? metre(),
    allElements,
    elementById: id => allElements.get(id) ?? globalById(id),
    elementsByTable,
    hostedOf,
    memo<T>(key: string, factory: () => T): T {
      if (memoStore.has(key)) return memoStore.get(key) as T;
      const v = factory();
      memoStore.set(key, v);
      return v;
    },
    projectSystems: () => mepSystems,
    projectTypes: () => types,
    crossLevel,
    levelGlobals,
    foreignHostedOf,
  };
}
