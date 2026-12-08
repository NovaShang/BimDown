import { Suspense, useMemo, useState, useEffect, useRef, Component, type ReactNode } from 'react';
import { useLoader } from '@react-three/fiber';
import { Box3, MeshBasicMaterial, BoxGeometry, type Group } from 'three';
import { GLTFLoader, OBJLoader } from 'three-stdlib';
import type { CanonicalElement } from '../../model/elements.ts';
import { useSelectionState } from '../../state/EditorContext.tsx';
import { useDataSource } from '../../utils/DataSourceContext.tsx';
import { meshPlacement, planBounds, worldMeshMatches, type MeshPlacement, type Vec3 } from '../utils/meshPlacement.ts';
import type { MeshIssueReason } from '../meshIssues.ts';
import { applyHighlight, cloneWithOwnMaterials } from '../utils/meshMaterials.ts';

interface MeshInstancesProps {
  elements: CanonicalElement[];
  levelElevation: number;
  /** Project units per metre (GLBs are in metres). */
  unitsPerMetre?: number;
  /** The GLB can't be used (failed to load, or not where the element is); with
   *  'misplaced' it is still drawn (the element has nothing else to show). */
  onFallback?: (sceneId: string, file: string, reason: MeshIssueReason) => void;
}

const PLACEHOLDER_GEO = new BoxGeometry(0.5, 0.5, 0.5);
const PLACEHOLDER_MAT = new MeshBasicMaterial({ color: '#e53935', transparent: true, opacity: 0.4 });

function LoadedMesh({ url, originalPath, onBox }: { url: string; originalPath: string; onBox: (box: Box3) => void }) {
  const ext = originalPath.split('.').pop()?.toLowerCase();
  return ext === 'obj' ? <ObjMesh url={url} onBox={onBox} /> : <GltfMesh url={url} onBox={onBox} />;
}

function GltfMesh({ url, onBox }: { url: string; onBox: (box: Box3) => void }) {
  const gltf = useLoader(GLTFLoader, url);
  const cloned = useMemo(() => cloneWithOwnMaterials(gltf.scene), [gltf]);
  useEffect(() => { onBox(new Box3().setFromObject(cloned)); }, [cloned, onBox]);
  return <primitive object={cloned} />;
}

function ObjMesh({ url, onBox }: { url: string; onBox: (box: Box3) => void }) {
  const obj = useLoader(OBJLoader, url);
  const cloned = useMemo(() => cloneWithOwnMaterials(obj), [obj]);
  useEffect(() => { onBox(new Box3().setFromObject(cloned)); }, [cloned, onBox]);
  return <primitive object={cloned} />;
}

function PlaceholderMesh({ position }: { position?: Vec3 }) {
  return <mesh geometry={PLACEHOLDER_GEO} material={PLACEHOLDER_MAT} position={position} />;
}

class MeshErrorBoundary extends Component<{ children: ReactNode; onError: () => void }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() { return { hasError: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.hasError ? null : this.props.children; }
}

/** One element's GLB, placed per the spec; reports a GLB it can't use. */
function MeshElement({ el, placement, onFallback }: {
  el: CanonicalElement;
  placement: MeshPlacement;
  onFallback?: MeshInstancesProps['onFallback'];
}) {
  const meshFile = el.attrs.mesh_file ?? '';
  const ds = useDataSource();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const groupRef = useRef<Group>(null);
  const { selectedIds, hoveredId } = useSelectionState();

  const fallbackRef = useRef(onFallback);
  useEffect(() => { fallbackRef.current = onFallback; }, [onFallback]);
  const [fail] = useState(() => (reason: MeshIssueReason) => {
    setFailed(true);
    fallbackRef.current?.(el.id, meshFile, reason);
  });

  useEffect(() => {
    if (!meshFile) { fail('nofile'); return; }
    let stale = false;
    ds.resolveUrl(meshFile).then(u => {
      if (stale) return;
      if (!u) fail('load'); else setUrl(u);
    }).catch(() => { if (!stale) fail('load'); });
    return () => { stale = true; };
  }, [meshFile, ds, fail]);

  const [loaded, setLoaded] = useState(false);
  // World-frame GLBs must sit on the element (old exports wrote them around their own centre)
  const onBox = useMemo(() => (box: Box3) => {
    setLoaded(true);
    if (placement.frame !== 'world' || box.isEmpty()) return;
    const s = placement.scale;
    const ok = worldMeshMatches(el, {
      min: [box.min.x * s, box.min.y * s, box.min.z * s],
      max: [box.max.x * s, box.max.y * s, box.max.z * s],
    }, s);
    if (ok) return;
    // Nothing parametric to fall back to (a CSV-only row, not hosted): keep the GLB as it is, with a warning
    if (!planBounds(el) && !el.hostId) fallbackRef.current?.(el.id, meshFile, 'misplaced');
    else fail('mismatch');
  }, [placement, el, fail]);

  const isHighlighted = selectedIds.has(el.id) || hoveredId === el.id;
  useEffect(() => {
    if (groupRef.current) applyHighlight(groupRef.current, isHighlighted);
  }, [isHighlighted, loaded]);

  if (failed) {
    // A mesh row has no parametric body: mark its own origin, never the world origin.
    return el.tableName === 'mesh' ? <PlaceholderMesh position={placement.position} /> : null;
  }
  if (!url) return null;

  return (
    <group ref={groupRef} position={placement.position} rotation={[0, placement.rotationY, 0]}
      scale={placement.scale} userData={{ elementId: el.id }}>
      <Suspense fallback={null}>
        <MeshErrorBoundary onError={() => fail('load')}>
          <LoadedMesh url={url} originalPath={meshFile} onBox={onBox} />
        </MeshErrorBoundary>
      </Suspense>
    </group>
  );
}

/**
 * Elements with a `mesh_file`: the GLB replaces the element's 3D, placed per
 * the spec (three/utils/meshPlacement.ts). A GLB that can't be used is
 * reported through `onFallback`; the caller then draws the element's
 * parametric geometry instead (mesh rows get a placeholder at their origin).
 * A misplaced GLB of an element with no geometry of its own stays ('misplaced').
 */
export default function MeshInstances({ elements, levelElevation, unitsPerMetre = 1, onFallback }: MeshInstancesProps) {
  const items = useMemo(
    () => elements.map(el => ({ el, placement: meshPlacement(el, levelElevation, unitsPerMetre) })),
    [elements, levelElevation, unitsPerMetre],
  );
  if (items.length === 0) return null;
  return (
    <group>
      {items.map(({ el, placement }) => (
        <MeshElement key={`${el.tableName}:${el.id}|${el.attrs.mesh_file}`} el={el} placement={placement} onFallback={onFallback} />
      ))}
    </group>
  );
}
