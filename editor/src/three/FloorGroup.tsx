import { memo, useMemo, useLayoutEffect, useRef, useState, Suspense } from 'react';
import { Group } from 'three';
import { createPortal } from '@react-three/fiber';
import { useEditorState, useSelectionState } from '../state/EditorContext.tsx';
import { isElementVisibleInView } from '../state/selectors.ts';
import type { CanonicalElement, LineElement } from '../model/elements.ts';
import type { Level } from '../types.ts';
import { parseFloorLayers } from '../model/parse.ts';
import { foreignHostedIndex, globalElementBase, globalLinesOnLevel, parseLevelLayers, type ForeignHostedIndex } from '../model/globalHosts.ts';
import MeshInstances from './layers/MeshInstances.tsx';
import { reportMeshIssue, type MeshIssueReason } from './meshIssues.ts';
import { getProjectUnits, unitsPerMetreOf } from '../utils/units.ts';
import { buildGeometryContext } from '../adapters/svg/buildContext.ts';
import { ElementNode3D, ElementHighlight3D } from '../adapters/r3f/ElementNode3D.tsx';
import type { GeometryContext } from '../elements/archetypes.ts';
import { buildStaticBatch, releaseStaticBatch } from './staticBatch.ts';
import { crossLevelIndex, type CrossLevelIndex } from '../model/crossLevel.ts';

interface FloorRenderData {
  levelId: string;
  elevation: number;
  elements: CanonicalElement[];
}

interface FloorCacheEntry {
  source: unknown;
  visibleLayers: Set<string>;
  discipline: string | null;
  archContext: boolean;
  viewOptions: unknown;
  /** Current level when the layer filter depends on it (all-floors pane), else ''. */
  layerScope: string;
  elevation: number;
  data: FloorRenderData | null;
}

/** Parse all floors, filter by discipline + layer visibility.
 *  For the current level, use the live document model so 3D reflects edits immediately.
 *  Each floor's result is kept until its source (floor data or document) or the
 *  visibility settings change, so switching level or editing one floor doesn't
 *  rebuild the others. `allFloors` (elevation / section pane): see `layerOn`. */
function useAllFloorsElements(allFloors: boolean): FloorRenderData[] {
  const state = useEditorState();
  const { project, visibleLayers, document: doc, documentVersion, currentLevel } = state;
  // Mutable per-component cache (a stable Map, not React state).
  const [cache] = useState(() => new Map<string, FloorCacheEntry>());

  return useMemo(() => {
    if (!project) return [];
    const result: FloorRenderData[] = [];
    const seen = new Set<string>();

    // allFloors (elevation / section pane): every floor's layers count, minus the
    // ones the user switched off on the current floor's layer list.
    const currentKeys = new Set(project.floors.get(currentLevel)?.layers.map(l => `${l.discipline}/${l.tableName}`));
    const layerOn = (key: string) => visibleLayers.has(key) || (allFloors && !currentKeys.has(key));
    const isVisible = (el: CanonicalElement) =>
      isElementVisibleInView(el, state) && layerOn(`${el.discipline}/${el.tableName}`);
    const layerScope = allFloors ? currentLevel : '';

    const floorData = (levelId: string, elevation: number, source: unknown, parse: () => CanonicalElement[]) => {
      seen.add(levelId);
      const hit = cache.get(levelId);
      if (hit && hit.source === source && hit.visibleLayers === visibleLayers && hit.elevation === elevation
        && hit.discipline === state.activeDiscipline && hit.archContext === state.showArchContext
        && hit.viewOptions === state.viewOptions && hit.layerScope === layerScope) {
        return hit.data;
      }
      const filtered = parse().filter(isVisible);
      const data = filtered.length > 0
        ? { levelId, elevation, elements: filtered.map(el => ({ ...el, id: `${levelId === '__global__' ? 'global' : levelId}:${el.id}` })) }
        : null;
      cache.set(levelId, {
        source, visibleLayers, elevation, data,
        discipline: state.activeDiscipline, archContext: state.showArchContext, viewOptions: state.viewOptions, layerScope,
      });
      return data;
    };

    // Collect all level IDs (from floors + current level if it has a document)
    const levelIds = new Set(project.floors.keys());
    if (doc && currentLevel) levelIds.add(currentLevel);

    for (const levelId of levelIds) {
      const elevation = project.levels.find(l => l.id === levelId)?.elevation ?? 0;

      // For current level with a live document, use document elements directly
      let data: FloorRenderData | null;
      if (levelId === currentLevel && doc) {
        data = floorData(levelId, elevation, doc.elements,
          () => Array.from(doc.elements.values()).filter(el => el.tableName !== 'grid'));
      } else {
        const floor = project.floors.get(levelId);
        if (!floor) continue;
        data = floorData(levelId, elevation, floor, () => parseLevelLayers(project, floor.layers));
      }
      if (data) result.push(data);
    }
    // Global layers (e.g. mesh) — not tied to a specific floor, always visible
    if (project.globalLayers.length > 0) {
      const data = floorData('__global__', 0, project.globalLayers, () => parseFloorLayers(project.globalLayers));
      if (data) result.push(data);
    }
    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);

    return result;
  // state includes activeDiscipline + showArchContext + viewOptions used by isLayerVisibleInView
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, visibleLayers, state.activeDiscipline, state.showArchContext, state.viewOptions, doc, documentVersion, currentLevel, allFloors]);
}

/** Compute which levels are visible based on floor3DMode. */
function useVisibleLevels(allFloors: boolean): Set<string> {
  const { currentLevel, floor3DMode, project } = useEditorState();

  return useMemo(() => {
    if (!project) return new Set<string>();

    if (floor3DMode === 'all' || allFloors) {
      return new Set(project.levels.map(l => l.id));
    }

    const visible = new Set([currentLevel]);

    if (floor3DMode === 'current+below') {
      const sorted = [...project.levels].sort((a, b) => a.elevation - b.elevation);
      const idx = sorted.findIndex(l => l.id === currentLevel);
      if (idx > 0) visible.add(sorted[idx - 1].id);
    }

    return visible;
  }, [currentLevel, floor3DMode, project, allFloors]);
}

/** `allFloors`: ignore the 3D floor mode and show the whole building (elevation / section pane). */
export default function FloorGroup({ allFloors: forceAll = false }: { allFloors?: boolean }) {
  const allFloors = useAllFloorsElements(forceAll);
  const visibleLevels = useVisibleLevels(forceAll);
  const editorState = useEditorState();
  const { project, document: liveDoc, currentLevel } = editorState;
  const unitsPerMetre = unitsPerMetreOf(getProjectUnits(editorState));
  const mepSystems = project?.mepSystems;
  // Roofs / slabs / shafts of every level: wall tops attach across levels.
  const liveElements = liveDoc?.elements;
  const crossLevel = useMemo(
    () => crossLevelIndex(project, liveElements && currentLevel ? { levelId: currentLevel, elements: liveElements } : null),
    [project, liveElements, currentLevel],
  );
  const types = project?.types;
  // Doors / windows of the levels cut into the multi-storey walls of global/.
  const foreignHosted = useMemo(
    () => foreignHostedIndex(project, liveElements && currentLevel ? { levelId: currentLevel, elements: liveElements } : null),
    [project, liveElements, currentLevel],
  );

  // Keyed on content, so a new floors array with the same elevations keeps
  // every floor's geometry context (and its batch) intact.
  // Every project level counts (a wall's top level or a multi-storey stair's
  // repeats may have no elements of their own, so not among the floors), then the floors' own elevations.
  const levels = project?.levels;
  const elevationsKey = [...(levels ?? []).map(l => `${l.id}:${l.elevation}`), ...allFloors.map(f => `${f.levelId}:${f.elevation}`)].join('|');
  const levelElevations = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of levels ?? []) map.set(l.id, l.elevation);
    for (const f of allFloors) map.set(f.levelId, f.elevation);
    return map;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elevationsKey]);

  return (
    <group>
      {allFloors.map(({ levelId, elevation, elements }) => {
        const isVisible = levelId === '__global__' || visibleLevels.has(levelId);

        return (
          <group key={levelId} visible={isVisible}>
            <RenderElements
              elements={elements}
              levelId={levelId}
              levelElevation={elevation}
              levelElevations={levelElevations}
              mepSystems={mepSystems}
              types={types}
              crossLevel={crossLevel}
              unitsPerMetre={unitsPerMetre}
              meshLevels={levelId === '__global__' ? visibleLevels : undefined}
              levelGlobals={levelId === '__global__' ? undefined : globalLinesOnLevel(project, levelId)}
              foreignHostedOf={levelId === '__global__' ? foreignHosted : undefined}
            />
          </group>
        );
      })}
    </group>
  );
}

const RenderElements = memo(function RenderElements({ elements, levelId, levelElevation, levelElevations, mepSystems, types, crossLevel, unitsPerMetre, meshLevels, levelGlobals, foreignHostedOf }: {
  elements: CanonicalElement[];
  levelId: string;
  levelElevation: number;
  levelElevations: Map<string, number>;
  mepSystems?: import('../types.ts').SystemDef[];
  types?: import('../model/types/catalog.ts').TypeCatalog;
  crossLevel?: CrossLevelIndex;
  unitsPerMetre: number;
  /** Global layer: levels shown in 3D; a mesh row tagged with another level is hidden like that level's elements. */
  meshLevels?: Set<string>;
  /** Level floors: the global walls standing on the level (room bounds, door hosts). */
  levelGlobals?: LineElement[];
  /** Global layer: level doors / windows hosted on its walls. */
  foreignHostedOf?: ForeignHostedIndex;
}) {
  const allElements = useMemo(() => {
    const map = new Map<string, CanonicalElement>();
    for (const el of elements) map.set(el.id, el);
    return map;
  }, [elements]);

  // Geometry context, built once per floor render pass.
  // Global elements measure from their own base level (globalElementBase): one context per base.
  const ctxAt = useMemo(() => {
    const allLevels: Level[] = Array.from(levelElevations.entries()).map(
      ([id, elevation]) => ({ id, number: '', name: '', elevation }),
    );
    const byElevation = new Map<number, GeometryContext>();
    return (elevation: number) => {
      let c = byElevation.get(elevation);
      if (!c) {
        const level: Level = { id: levelId, number: '', name: '', elevation };
        c = buildGeometryContext({ level, allLevels, allElements, mepSystems, types, crossLevel, levelGlobals, foreignHostedOf });
        byElevation.set(elevation, c);
      }
      return c;
    };
  }, [levelId, levelElevations, allElements, mepSystems, types, crossLevel, levelGlobals, foreignHostedOf]);
  const v2Ctx = useMemo(() => ctxAt(levelElevation), [ctxAt, levelElevation]);
  const ctxOf = useMemo(() => (levelId === '__global__'
    ? (el: CanonicalElement) => ctxAt(globalElementBase(el, levelElevations))
    : () => v2Ctx), [levelId, ctxAt, v2Ctx, levelElevations]);

  // GLBs that couldn't be used (scene id|file → reason): those elements fall
  // back to their parametric geometry. Listed in the warnings panel (meshIssues.ts).
  const [meshFallbacks, setMeshFallbacks] = useState<ReadonlyMap<string, MeshIssueReason>>(new Map());
  const onMeshFallback = useMemo(() => (sceneId: string, file: string, reason: MeshIssueReason) => {
    reportMeshIssue(sceneId, file, reason);
    if (reason === 'misplaced') return; // drawn as it is: the element has nothing else to show
    setMeshFallbacks(prev => new Map(prev).set(`${sceneId}|${file}`, reason));
  }, []);

  // mesh rows and mesh_file elements go to MeshInstances (loads external .glb);
  // everything else, and elements whose GLB failed, through the V2 element-module path.
  const { meshElements: allMeshElements, v2Elements } = useMemo(() => {
    const meshEls: CanonicalElement[] = [];
    const v2Els: CanonicalElement[] = [];
    for (const el of elements) {
      const file = el.attrs.mesh_file;
      if (el.tableName === 'mesh' || (file && !meshFallbacks.has(`${el.id}|${file}`))) meshEls.push(el);
      else v2Els.push(el);
    }
    return { meshElements: meshEls, v2Elements: v2Els };
  }, [elements, meshFallbacks]);
  const meshElements = useMemo(() => (meshLevels
    ? allMeshElements.filter(el => el.tableName !== 'mesh' || !el.attrs.level_id
      || !levelElevations.has(el.attrs.level_id) || meshLevels.has(el.attrs.level_id))
    : allMeshElements), [allMeshElements, meshLevels, levelElevations]);

  // Element meshes are rendered into a detached group (never in the scene)
  // and merged into one mesh per material once committed, and again whenever
  // they change. The portal commits before this layout effect runs, so the
  // R3F objects are in place.
  const source = useMemo(() => new Group(), []);
  const batchRef = useRef<Group>(null);
  useLayoutEffect(() => {
    const root = batchRef.current;
    if (!root) return;
    const batch = buildStaticBatch(source);
    for (const o of batch.objects) root.add(o);
    return () => releaseStaticBatch(batch);
  }, [source, v2Elements, v2Ctx]);

  return (
    <>
      {createPortal(
        // tableName in the key: an id shared by two tables (a duplicate-id warning) still renders both
        v2Elements.map(el => <ElementNode3D key={`${el.tableName}:${el.id}`} element={el} ctx={ctxOf(el)} />),
        source,
      )}
      <group ref={batchRef} />
      <FloorHighlights elements={v2Elements} ctxOf={ctxOf} />
      {meshElements.length > 0 && (
        <Suspense fallback={null}>
          <MeshInstances elements={meshElements} levelElevation={levelElevation}
            unitsPerMetre={unitsPerMetre} onFallback={onMeshFallback} />
        </Suspense>
      )}
    </>
  );
});

/** Selected / hovered elements of one floor, drawn over the batched meshes. */
function FloorHighlights({ elements, ctxOf }: { elements: CanonicalElement[]; ctxOf: (el: CanonicalElement) => GeometryContext }) {
  const { selectedIds, hoveredId } = useSelectionState();
  const byId = useMemo(() => new Map(elements.map(el => [el.id, el])), [elements]);
  const ids: string[] = [];
  for (const id of selectedIds) if (byId.has(id)) ids.push(id);
  if (hoveredId && !selectedIds.has(hoveredId) && byId.has(hoveredId)) ids.push(hoveredId);
  if (ids.length === 0) return null;
  return (
    <group>
      {ids.map(id => (
        <ElementHighlight3D key={id} element={byId.get(id)!} ctx={ctxOf(byId.get(id)!)}
          selected={selectedIds.has(id)} hovered={hoveredId === id} />
      ))}
    </group>
  );
}
