import React, { createContext, useContext, useMemo } from 'react';
import type { CanonicalElement } from '../../model/elements.ts';
import type { Level, SystemDef } from '../../types.ts';
import type { GeometryContext } from '../../elements/archetypes.ts';
import type { TypeCatalog } from '../../model/types/catalog.ts';
import { buildGeometryContext } from './buildContext.ts';
import { useCoreEditorState } from '../../state/EditorContext.tsx';
import { crossLevelIndex } from '../../model/crossLevel.ts';
import { globalLinesOnLevel } from '../../model/globalHosts.ts';

const SVGGeometryCtx = createContext<GeometryContext | null>(null);

interface ProviderProps {
  level: Level | null;
  allLevels: Level[];
  allElements: Map<string, CanonicalElement> | null;
  mepSystems?: SystemDef[];
  types?: TypeCatalog;
  children: React.ReactNode;
}

export function SVGGeometryProvider({ level, allLevels, allElements, mepSystems, types, children }: ProviderProps) {
  // Other levels' roofs / slabs / shafts (wall top attachment, shafts).
  const core = useCoreEditorState();
  const project = core?.project;
  const docElements = core?.document?.elements;
  const currentLevel = core?.currentLevel;
  const crossLevel = useMemo(
    () => crossLevelIndex(project, docElements && currentLevel ? { levelId: currentLevel, elements: docElements } : null),
    [project, docElements, currentLevel],
  );
  // Multi-storey walls standing on this level: room bounds, hosts of its doors.
  const levelGlobals = useMemo(() => (level ? globalLinesOnLevel(project, level.id) : undefined), [project, level]);
  const ctx = useMemo(() => {
    if (!level || !allElements) return null;
    return buildGeometryContext({ level, allLevels, allElements, mepSystems, types, crossLevel, levelGlobals });
  }, [level, allLevels, allElements, mepSystems, types, crossLevel, levelGlobals]);

  return <SVGGeometryCtx.Provider value={ctx}>{children}</SVGGeometryCtx.Provider>;
}

export function useGeometryContext(): GeometryContext | null {
  return useContext(SVGGeometryCtx);
}

/**
 * Feature flag: route registered tables through new element-module pipeline.
 *
 * Defaults to ON now that all 29 tables in tableRegistry have V2 modules.
 * Set localStorage.editorPipelineV2='0' to opt back into V1 (for A/B debug).
 */
export function isPipelineV2(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage?.getItem('editorPipelineV2') !== '0';
  } catch {
    return true;
  }
}
