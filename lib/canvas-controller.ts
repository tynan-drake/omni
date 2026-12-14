"use client";

import type { ArtistRef } from "./types";

/**
 * Imperative bridge to the mounted Canvas viewport, so shortcuts, the command
 * palette, and popups can drive zoom/pan without prop-drilling. The Canvas
 * registers real implementations on mount; everything is a no-op before that.
 */

export interface ViewportTransform {
  x: number;
  y: number;
  k: number;
}

interface CanvasController {
  revealArtist: (artist: ArtistRef) => Promise<void>;
  adoptDiscovery: (nodeId: number, x: number, y: number, size: number) => void;
  frameConnection: (sourceId: number, offset: { x: number; y: number; size: number }) => () => void;
  fitAll: () => void;
  fitNodes: (ids: number[]) => void;
  flyTo: (nodeId: number) => void;
  nudgeTo: (nodeId: number) => void;
  zoomBy: (factor: number) => void;
  /** Zoom to an absolute scale, keeping the viewport centre fixed. */
  zoomTo: (k: number) => void;
  getTransform: () => ViewportTransform;
}

let impl: CanvasController = {
  revealArtist: async () => {},
  adoptDiscovery: () => {},
  frameConnection: () => () => {},
  fitAll: () => {},
  fitNodes: () => {},
  flyTo: () => {},
  nudgeTo: () => {},
  zoomBy: () => {},
  zoomTo: () => {},
  getTransform: () => ({ x: 0, y: 0, k: 1 }),
};

export function registerCanvasController(c: CanvasController): void {
  impl = c;
}

export const canvas = {
  revealArtist: (artist: ArtistRef) => impl.revealArtist(artist),
  adoptDiscovery: (nodeId: number, x: number, y: number, size: number) => impl.adoptDiscovery(nodeId, x, y, size),
  frameConnection: (sourceId: number, offset: { x: number; y: number; size: number }) => impl.frameConnection(sourceId, offset),
  fitAll: () => impl.fitAll(),
  fitNodes: (ids: number[]) => impl.fitNodes(ids),
  flyTo: (id: number) => impl.flyTo(id),
  nudgeTo: (id: number) => impl.nudgeTo(id),
  zoomBy: (f: number) => impl.zoomBy(f),
  zoomTo: (k: number) => impl.zoomTo(k),
  getTransform: () => impl.getTransform(),
};

/** Space for Home, the navigation dock, and viewport controls. */
export const VIEWPORT_INSET = { left: 20, top: 76, right: 20, bottom: 100 };

/** Hard limits, shared by the d3 zoom behaviour and the zoom bar readout. */
export const ZOOM_MIN = 0.15;
export const ZOOM_MAX = 2.5;

// --- zoom level subscription ----------------------------------------------
// The zoom bar needs a live scale readout, but the transform lives outside
// React (d3 writes it straight to the DOM every frame). Canvas publishes each
// new scale here and subscribers re-render only when the rounded value moves.

let currentScale = 1;
const scaleListeners = new Set<(k: number) => void>();

export function publishScale(k: number): void {
  if (k === currentScale) return;
  currentScale = k;
  for (const fn of scaleListeners) fn(k);
}

export function getScale(): number {
  return currentScale;
}

export function subscribeScale(fn: (k: number) => void): () => void {
  scaleListeners.add(fn);
  return () => scaleListeners.delete(fn);
}

/**
 * Analytical critically-damped spring curve on [0, 1]:
 * zero velocity at t=0 (no stiff launch jolt), quick responsive glide,
 * and a long, weightless settle into rest.
 */
const SPRING_OMEGA = 6.5;
const SPRING_NORM = 1 - (1 + SPRING_OMEGA) * Math.exp(-SPRING_OMEGA);

export function springCameraEase(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return (1 - (1 + SPRING_OMEGA * t) * Math.exp(-SPRING_OMEGA * t)) / SPRING_NORM;
}

/**
 * Compute a gentle, dynamic pan delta when clicking an orb:
 * pulls ~45% of the way toward center (preserving spatial context),
 * while guaranteeing enough edge clearance for the radial action menu.
 */
export function computeOrbNudge(
  sx: number,
  sy: number,
  width: number,
  height: number,
  centerX: number,
  centerY: number
): { shiftX: number; shiftY: number } | null {
  if (!width || !height) return null;
  const dx = centerX - sx;
  const dy = centerY - sy;
  if (Math.hypot(dx, dy) < 18) return null;

  let targetSx = sx + dx * 0.45;
  let targetSy = sy + dy * 0.45;

  const marginX = Math.min(175, width * 0.32);
  const marginTop = Math.min(185, height * 0.32);
  const marginBottom = Math.min(205, height * 0.34);
  targetSx = Math.min(Math.max(targetSx, marginX), width - marginX);
  targetSy = Math.min(Math.max(targetSy, marginTop), height - marginBottom);

  const shiftX = targetSx - sx;
  const shiftY = targetSy - sy;
  if (Math.hypot(shiftX, shiftY) < 4) return null;
  return { shiftX, shiftY };
}
