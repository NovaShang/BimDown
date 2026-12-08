/**
 * Project thumbnail: the plan of the level the editor opens on (ground floor
 * with walls or rooms), drawn small on a transparent background — geometry
 * only (no text, grids or annotations), dark ink so a host app can invert it
 * for a dark theme. `hash` changes only when the picture would, so a caller
 * uploads it only then. Null for a model with nothing to draw.
 */
import type { ProjectData } from '../types.ts';
import type { Point } from '../model/elements.ts';
import { pickStartLevel } from '../state/startLevel.ts';
import { buildPlanDrawing, itemsBounds } from './drawing/plan.ts';
import { tint } from './drawing/color.ts';
import { DASH_MM } from './drawing/pdfPaint.ts';
import type { DrawingLayer } from './drawing/layers.ts';
import type { Box, DrawItem } from './drawing/types.ts';

/** Bump when the drawing style changes, so every thumbnail is redrawn. */
const STYLE_VERSION = 1;
/** Pixels per paper millimetre for pens and dashes. */
const PX_PER_MM = 2.6;

export interface ThumbnailOptions {
  width?: number;
  height?: number;
  /** Margin around the plan, px. */
  padding?: number;
  /** Level to draw; default the one the editor opens on. */
  levelId?: string;
}

export interface PlanThumbnail {
  levelId: string;
  items: DrawItem[];
  layers: Map<string, DrawingLayer>;
  bounds: Box;
  width: number;
  height: number;
  padding: number;
  /** Content hash of the picture (short, URL-safe). */
  hash: string;
}

/** Plan items worth a thumbnail: geometry, no labels or CAD-only lines. */
function drawable(items: DrawItem[]): DrawItem[] {
  return items.filter(it => !it.dxfOnly && it.kind !== 'text' && (it.kind !== 'path' || it.pts.length >= 2));
}

/** 2 × 32-bit FNV-1a, base 36: stable across runs and platforms. */
export function hashString(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193 + 0x1000);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

function signature(t: Omit<PlanThumbnail, 'hash'>): string {
  const n = (v: number) => (Math.round(v * 1000) / 1000).toString();
  const pt = (p: Point) => `${n(p.x)},${n(p.y)}`;
  const parts: string[] = [`v${STYLE_VERSION}|${t.width}x${t.height}+${t.padding}`];
  for (const it of t.items) {
    const layer = t.layers.get(it.layer);
    const pen = `${it.color ?? layer?.color ?? ''}/${it.weight ?? layer?.weight ?? ''}/${it.dash ?? layer?.dash ?? ''}/${it.halftone ? 1 : 0}`;
    switch (it.kind) {
      case 'path': parts.push(`p${pen}${it.closed ? 'c' : ''}${it.fill ?? ''}${it.noStroke ? 'n' : ''}:${it.pts.map(pt).join(' ')}`); break;
      case 'circle': parts.push(`c${pen}${it.fill ?? ''}${it.noStroke ? 'n' : ''}:${pt(it.center)} ${n(it.radius)}`); break;
      case 'arc': parts.push(`a${pen}:${pt(it.center)} ${n(it.radius)} ${n(it.start)} ${n(it.end)}`); break;
    }
  }
  return parts.join('\n');
}

/** What the thumbnail shows, or null when the model has nothing to draw. */
export function planThumbnail(project: ProjectData, opts: ThumbnailOptions = {}): PlanThumbnail | null {
  const levelId = opts.levelId ?? pickStartLevel(project);
  if (!levelId) return null;
  const drawing = buildPlanDrawing({ project, levelId, grids: [], discipline: 'all', annotators: [] }, 100);
  if (!drawing) return null;
  const items = drawable(drawing.items);
  const bounds = itemsBounds(items);
  if (!items.length || !bounds) return null;
  const base = {
    levelId, items, layers: drawing.layers, bounds,
    width: opts.width ?? 720, height: opts.height ?? 320, padding: opts.padding ?? 16,
  };
  return { ...base, hash: hashString(signature(base)) };
}

/** Model → pixel mapping that fits the bounds, centred, Y down. */
export function thumbnailTransform(bounds: Box, width: number, height: number, padding: number) {
  const w = Math.max(bounds.maxX - bounds.minX, 1e-9);
  const h = Math.max(bounds.maxY - bounds.minY, 1e-9);
  const s = Math.min((width - 2 * padding) / w, (height - 2 * padding) / h);
  const ox = (width - w * s) / 2 - bounds.minX * s;
  const oy = (height - h * s) / 2 + bounds.maxY * s;
  return { s, X: (p: Point) => ox + p.x * s, Y: (p: Point) => oy - p.y * s };
}

/** The canvas calls the painter uses (a 2D context, or a recorder in tests). */
export type ThumbnailContext = Pick<CanvasRenderingContext2D,
  'beginPath' | 'moveTo' | 'lineTo' | 'closePath' | 'arc' | 'fill' | 'stroke' | 'setLineDash' | 'clearRect'
> & { strokeStyle: unknown; fillStyle: unknown; lineWidth: number; lineCap: CanvasLineCap; lineJoin: CanvasLineJoin };

export function paintThumbnail(ctx: ThumbnailContext, t: PlanThumbnail): void {
  const { s, X, Y } = thumbnailTransform(t.bounds, t.width, t.height, t.padding);
  ctx.clearRect(0, 0, t.width, t.height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pen = (it: DrawItem) => {
    const layer = t.layers.get(it.layer);
    const color = it.color ?? layer?.color ?? '#000000';
    ctx.strokeStyle = it.halftone ? tint(color, 0.6) : color;
    ctx.lineWidth = Math.min(2.2, Math.max(0.6, (it.weight ?? layer?.weight ?? 0.18) * PX_PER_MM));
    ctx.setLineDash(DASH_MM[it.dash ?? layer?.dash ?? 'solid'].map(v => v * PX_PER_MM));
  };
  const fill = (it: DrawItem, color: string) => { ctx.fillStyle = it.halftone ? tint(color, 0.65) : color; ctx.fill(); };
  for (const it of t.items) {
    ctx.beginPath();
    switch (it.kind) {
      case 'path': {
        ctx.moveTo(X(it.pts[0]), Y(it.pts[0]));
        for (let i = 1; i < it.pts.length; i++) ctx.lineTo(X(it.pts[i]), Y(it.pts[i]));
        if (it.closed) ctx.closePath();
        if (it.fill) fill(it, it.fill);
        if (!it.noStroke) { pen(it); ctx.stroke(); }
        break;
      }
      case 'circle':
        ctx.arc(X(it.center), Y(it.center), it.radius * s, 0, Math.PI * 2);
        if (it.fill) fill(it, it.fill);
        if (!it.noStroke) { pen(it); ctx.stroke(); }
        break;
      case 'arc':
        // Model angles are counter-clockwise with Y up: mirrored on screen
        ctx.arc(X(it.center), Y(it.center), it.radius * s, -it.start, -it.end, true);
        pen(it);
        ctx.stroke();
        break;
    }
  }
  ctx.setLineDash([]);
}

/**
 * Render the thumbnail to WebP (PNG where the browser can't encode WebP).
 * Null when the model has nothing to draw. Browser only.
 */
export async function renderPlanThumbnail(project: ProjectData, opts: ThumbnailOptions = {}): Promise<{ blob: Blob; hash: string } | null> {
  const t = planThumbnail(project, opts);
  if (!t) return null;
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(t.width, t.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    paintThumbnail(ctx as unknown as ThumbnailContext, t);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
    return { blob, hash: t.hash };
  }
  const canvas = document.createElement('canvas');
  canvas.width = t.width;
  canvas.height = t.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  paintThumbnail(ctx, t);
  const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/webp', 0.85));
  return blob ? { blob, hash: t.hash } : null;
}
