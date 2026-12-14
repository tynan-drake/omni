"use client";

import { canvasLegendMembers, type CanvasLegendRole } from "@/lib/canvas-legend";

import { connectionCamera } from "@/lib/connection-camera";

import { searchArrivalPoint } from "@/lib/search-flight";
import { neutralizePurple } from "@/lib/color-utils";

import { useEffect, useMemo, useRef, useState } from "react";
import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import "d3-transition";
import {
  computeOrbNudge,
  publishScale,
  registerCanvasController,
  springCameraEase,
  VIEWPORT_INSET,
  ZOOM_MAX,
  ZOOM_MIN,
} from "@/lib/canvas-controller";
import {
  resolveWheelGesture,
  resolveZoomWheelDelta,
} from "@/lib/canvas-gestures";
import { getEdgeEls, getOrbEls } from "@/lib/registry";
import { mergeSelection, rectsIntersect, selectionRect } from "@/lib/selection";
import {
  animateSplitFormation,
  getPositions,
  onSimTick,
  restorePositions,
  setBridgeLayouts,
  syncGraph,
  stageSearchPosition,
} from "@/lib/simulation";
import {
  makeSplitBudPlans,
  SPLIT_STAGE,
  SPLIT_TIMING,
} from "@/lib/split-formation";
import { orbSize, useGraph } from "@/store/graph";
import { useUi } from "@/store/ui";
import { Orb, ORB_SIZE_SCALE } from "./Orb";
import { EdgeLayer } from "./EdgeLayer";
import DiscoveryLens from "./DiscoveryLens";
import MitosisSurface from "./MitosisSurface";

export default function Canvas() {
  const containerRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const gRef = useRef<SVGGElement>(null);
  const transformRef = useRef<ZoomTransform>(zoomIdentity);
  const zoomRef = useRef<ZoomBehavior<HTMLDivElement, unknown> | null>(null);
  const reframeAfterSplitRef = useRef<((ids: number[]) => void) | null>(null);
  const marqueeRef = useRef<{
    start: { x: number; y: number };
    current: { x: number; y: number };
    initialSelection: number[];
    additive: boolean;
    pointerId: number;
    moved: boolean;
  } | null>(null);
  const ignoreBackgroundClickRef = useRef(false);
  const [marquee, setMarquee] = useState<ReturnType<typeof selectionRect> | null>(null);
  const [middlePanning, setMiddlePanning] = useState(false);
  const [discoverySeed, setDiscoverySeed] = useState<number | null>(null);

  const [legendRole, setLegendRole] = useState<CanvasLegendRole | null>(null);

  const nodes = useGraph((s) => s.nodes);
  const order = useGraph((s) => s.order);
  const edges = useGraph((s) => s.edges);
  const spawnFrom = useGraph((s) => s.spawnFrom);
  const selectedIds = useGraph((s) => s.selectedIds);
  const activeBridgeId = useGraph((s) => s.activeBridgeId);
  const bridges = useGraph((s) => s.bridges);
  const activeBridge = useGraph((s) =>
    s.activeBridgeId ? s.bridges[s.activeBridgeId] : null
  );
  const canvasTool = useUi((s) => s.canvasTool);
  const discoveryOpen = useUi((s) => s.discoveryOpen);
  const expanding = useUi((s) => s.expanding);
  const splitFormation = useUi((s) => s.splitFormation);
  const activeNodeIds = useMemo(
    () => new Set(activeBridge?.nodeIds ?? []),
    [activeBridge]
  );
  const endpointIds = useMemo(
    () => new Set(activeBridge?.endpointIds ?? []),
    [activeBridge]
  );
  const legendMembers = useMemo(() => canvasLegendMembers(nodes, edges), [nodes, edges]);
  const lineageRoles = {
    root: legendMembers.root.size > 0,
    branch: legendMembers.branch.size > 0,
    bridge: legendMembers.bridge.size > 0,
  };
  const highlightedRole = legendRole && lineageRoles[legendRole] ? legendRole : null;
  const highlightedIds = highlightedRole ? legendMembers[highlightedRole] : null;
  const legendButtonClass = "bg-(--surface) backdrop-blur-lg pointer-events-auto min-h-11 shrink-0 cursor-pointer rounded-2xl border-0 border-none px-3 text-xs! shadow-sm transition-[background-color,opacity] duration-150 hover:bg-white/10 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current aria-pressed:bg-white/15 aria-pressed:underline aria-pressed:underline-offset-4 motion-reduce:transition-none";
  const splitFormationId = splitFormation?.id ?? null;
  const splitChildIds = splitFormation?.childIds;
  const splitDirection = splitFormation?.direction ?? null;
  const splitPlans = useMemo(
    () =>
      splitFormationId !== null && splitChildIds && splitDirection
        ? makeSplitBudPlans(splitChildIds, splitDirection)
        : [],
    [splitFormationId, splitChildIds, splitDirection]
  );
  const splitPlansById = useMemo(
    () => new Map(splitPlans.map((plan) => [plan.id, plan])),
    [splitPlans]
  );
  const mitosisChildren = useMemo(
    () =>
      (splitChildIds ?? [])
        .map((id) => nodes[id])
        .filter((node): node is NonNullable<typeof node> => Boolean(node)),
    [nodes, splitChildIds]
  );

  // --- zoom / pan ---------------------------------------------------------
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const applyTransform = (t: ZoomTransform) => {
      transformRef.current = t;
      if (worldRef.current) {
        worldRef.current.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.k})`;
      }
      gRef.current?.setAttribute(
        "transform",
        `translate(${t.x},${t.y}) scale(${t.k})`
      );
      publishScale(t.k);
    };

    /** Centre of the area left over once the nav rail and bars are excluded. */
    const viewCentre = () => {
      const { width, height } = container.getBoundingClientRect();
      return {
        x: VIEWPORT_INSET.left + (width - VIEWPORT_INSET.left - VIEWPORT_INSET.right) / 2,
        y: VIEWPORT_INSET.top + (height - VIEWPORT_INSET.top - VIEWPORT_INSET.bottom) / 2,
      };
    };

    const behavior = zoom<HTMLDivElement, unknown>()
      .scaleExtent([ZOOM_MIN, ZOOM_MAX])
      .wheelDelta((event: WheelEvent) =>
        resolveZoomWheelDelta(event, container.clientHeight)
      )
      .filter((event: Event) => {
        if (event.type === "dblclick") return false;
        if (event.type === "wheel") {
          const wheelEvent = event as WheelEvent;
          return wheelEvent.ctrlKey || wheelEvent.metaKey;
        }
        if (event.type === "mousedown" && (event as MouseEvent).button === 1) {
          event.preventDefault();
          return true;
        }
        const target = event.target as Element | null;
        if (target?.closest?.(".orb, .edge-legend")) return false;
        return useUi.getState().canvasTool === "pan";
      })
      .on("zoom", (event) => applyTransform(event.transform));

    zoomRef.current = behavior;
    const sel = select(container);
    sel.call(behavior);

    let cancelSearchFlight: (() => void) | null = null;
    const onWheelPan = (event: WheelEvent) => {
      const gesture = resolveWheelGesture(event, container.clientHeight);
      if (gesture.kind === "zoom") return;
      event.preventDefault();
      if (!gesture.deltaX && !gesture.deltaY) return;
      cancelSearchFlight?.();
      sel.interrupt();
      const { k } = transformRef.current;
      sel.call(
        behavior.translateBy,
        -gesture.deltaX / k,
        -gesture.deltaY / k
      );
    };
    container.addEventListener("wheel", onWheelPan, { passive: false });

    // Start with the world origin at screen center. The stylesheet may not be
    // applied yet on first mount (rect is 0×0 in dev), so retry until sized.
    let initRaf = 0;
    const applyInitialCenter = () => {
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) {
        initRaf = requestAnimationFrame(applyInitialCenter);
        return;
      }
      const c = viewCentre();
      sel.call(behavior.transform, zoomIdentity.translate(c.x, c.y));
    };
    applyInitialCenter();

    const prefersReducedMotion = () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    /** Smoothly glide the viewport with a critically-damped spring curve. */
    const glideTo = (
      getTarget: () => ZoomTransform | null,
      durationMs: number,
      ease: (t: number) => number = springCameraEase
    ) => {
      cancelSearchFlight?.();
      sel.interrupt();
      const start = transformRef.current;
      const initialTarget = getTarget();
      if (!initialTarget) return;
      if (prefersReducedMotion() || durationMs <= 0) {
        sel.call(behavior.transform, initialTarget);
        return;
      }
      sel
        .transition()
        .duration(durationMs)
        .tween("camera-glide", () => (rawProgress) => {
          const target = getTarget() ?? initialTarget;
          const p = ease(rawProgress);
          const next = zoomIdentity
            .translate(
              start.x + (target.x - start.x) * p,
              start.y + (target.y - start.y) * p
            )
            .scale(start.k + (target.k - start.k) * p);
          sel.property("__zoom", next);
          applyTransform(next);
        });
    };

    const computeFitTransform = (onlyIds?: number[], maxScale = 1.4): ZoomTransform | null => {
      const positions = getPositions();
      if (!positions.size) return null;
      const allowed = onlyIds ? new Set(onlyIds) : null;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const [id, p] of positions) {
        if (allowed && !allowed.has(id)) continue;
        const halfWidth = Math.max(p.r, p.labelWidth / 2);
        minX = Math.min(minX, p.x - halfWidth);
        minY = Math.min(minY, p.y - p.r - 8);
        maxX = Math.max(maxX, p.x + halfWidth);
        maxY = Math.max(maxY, p.y + p.r + p.labelOffset + p.labelHeight + 8);
      }
      if (!Number.isFinite(minX)) return null;
      const { width, height } = container.getBoundingClientRect();
      const availW = width - VIEWPORT_INSET.left - VIEWPORT_INSET.right;
      const availH = height - VIEWPORT_INSET.top - VIEWPORT_INSET.bottom;
      const bw = Math.max(maxX - minX, 1);
      const bh = Math.max(maxY - minY, 1);
      const k = Math.min(
        Math.max(Math.min(availW / bw, availH / bh) * 0.9, ZOOM_MIN),
        maxScale
      );
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const c = viewCentre();
      return zoomIdentity.translate(c.x - k * cx, c.y - k * cy).scale(k);
    };

    const fit = (onlyIds?: number[]) => {
      glideTo(() => computeFitTransform(onlyIds), 920);
    };
    const fitAll = () => fit();
    const fitNodes = (ids: number[]) => fit(ids);

    reframeAfterSplitRef.current = (familyIds: number[]) => {
      // Follow the live settling physics gently so the newly expanded family
      // and surrounding canvas reframe cleanly without snapping.
      const startK = transformRef.current.k;
      const maxScale = Math.min(Math.max(startK, 1.05), 1.25);
      glideTo(() => {
        const allTarget = computeFitTransform(undefined, maxScale);
        if (!allTarget) return computeFitTransform(familyIds, maxScale);
        // If fitting the whole graph would zoom out too far, frame the new family instead.
        if (allTarget.k < 0.45 && familyIds.length > 0) {
          return computeFitTransform(familyIds, maxScale);
        }
        return allTarget;
      }, 1150);
    };

    const flyTo = (nodeId: number) => {
      glideTo(() => {
        const p = getPositions().get(nodeId);
        if (!p) return null;
        const k = Math.max(transformRef.current.k, 1);
        const c = viewCentre();
        return zoomIdentity.translate(c.x - k * p.x, c.y - k * p.y).scale(k);
      }, 950);
    };

    const nudgeTo = (nodeId: number) => {
      const p = getPositions().get(nodeId);
      if (!p) return;
      const start = transformRef.current;
      const { width, height } = container.getBoundingClientRect();
      const c = viewCentre();
      const sx = p.x * start.k + start.x;
      const sy = p.y * start.k + start.y;
      const nudge = computeOrbNudge(sx, sy, width, height, c.x, c.y);
      if (!nudge) return;

      const target = zoomIdentity
        .translate(start.x + nudge.shiftX, start.y + nudge.shiftY)
        .scale(start.k);
      glideTo(() => target, 900);
    };

    const zoomBy = (factor: number) => {
      sel.transition().duration(220).call(behavior.scaleBy, factor);
    };

    // Absolute scale, pivoting on the visible centre so the artwork under the
    // middle of the canvas stays put.
    const zoomTo = (k: number) => {
      const c = viewCentre();
      sel
        .transition()
        .duration(280)
        .call(behavior.scaleTo, Math.min(Math.max(k, ZOOM_MIN), ZOOM_MAX), [c.x, c.y]);
    };

    registerCanvasController({
      revealArtist: async (artist) => {
        cancelSearchFlight?.();
        sel.interrupt();
        const graph = useGraph.getState();
        if (!graph.nodes[artist.id]) {
          const radius = (orbSize({ kind: "seed", generation: 0 }) * ORB_SIZE_SCALE) / 2;
          const point = searchArrivalPoint(transformRef.current, container.getBoundingClientRect(), getPositions().values(), radius);
          stageSearchPosition(artist.id, point);
          setDiscoverySeed(artist.id);
          graph.addSeed({ ...artist, accent: "#a3a3a3" });
        } else graph.select(artist.id);
        await new Promise<void>((resolve) => {
          let frame = 0;
          let attempts = 0;
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            cancelAnimationFrame(frame);
            cancelSearchFlight = null;
            resolve();
          };
          cancelSearchFlight = () => { sel.interrupt(); finish(); };
          const start = () => {
            if (!useGraph.getState().nodes[artist.id]) { finish(); return; }
            const position = getPositions().get(artist.id);
            const orb = getOrbEls().get(artist.id);
            if (!position || !orb) {
              if (++attempts < 120) frame = requestAnimationFrame(start);
              else finish();
              return;
            }
            const k = Math.min(Math.max(transformRef.current.k, 0.85), 1.25);
            const center = viewCentre();
            const target = zoomIdentity.translate(center.x - k * position.x, center.y - k * position.y).scale(k);
            const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            const arrive = () => { orb.focus({ preventScroll: true }); finish(); };
            if (reduced) { sel.call(behavior.transform, target); arrive(); }
            else sel.transition().duration(1100).call(behavior.transform, target).on("end.search", arrive).on("interrupt.search cancel.search", finish);
          };
          frame = requestAnimationFrame(start);
        });
      },
      adoptDiscovery: (nodeId, x, y, size) => {
        // Keep the selected portrait's screen position and diameter at handoff.
        const diameter = orbSize({ kind: "seed", generation: 0 }) * ORB_SIZE_SCALE;
        restorePositions({ [nodeId]: { x: 0, y: 0 } });
        setDiscoverySeed(nodeId);
        sel.interrupt().call(behavior.transform, zoomIdentity.translate(x, y).scale(size / diameter));
      },
      frameConnection: (sourceId, offset) => {
        cancelSearchFlight?.();
        const orb = getOrbEls().get(sourceId)?.getBoundingClientRect();
        if (!orb) return () => {};
        const current = transformRef.current;
        const getTarget = () => {
          const latest = getOrbEls().get(sourceId)?.getBoundingClientRect() ?? orb;
          const live = transformRef.current;
          const point = getPositions().get(sourceId);
          const source = { x: point?.x ?? (latest.x + latest.width / 2 - live.x) / live.k, y: point?.y ?? (latest.y + latest.height / 2 - live.y) / live.k, radius: point?.r ?? latest.width / (2 * live.k) };
          return connectionCamera(source, { x: source.x + offset.x, y: source.y + offset.y, radius: offset.size / 2 }, container.getBoundingClientRect(), current.k);
        };
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        sel.interrupt();
        if (reduced) {
          const target = getTarget();
          sel.call(behavior.transform, zoomIdentity.translate(target.x, target.y).scale(target.k));
        } else {
          // Follow any final physics settling during the glide, without relocating nodes.
          sel.transition().duration(900).tween("connection-camera", () => progress => {
            const target = getTarget();
            const interpolated = zoomIdentity.translate(
              current.x + (target.x - current.x) * progress,
              current.y + (target.y - current.y) * progress,
            ).scale(current.k + (target.k - current.k) * progress);
            sel.property("__zoom", interpolated);
            applyTransform(interpolated);
          });
        }
        return () => { sel.interrupt(); };
      },
      fitAll,
      fitNodes,
      flyTo,
      nudgeTo,
      zoomBy,
      zoomTo,
      getTransform: () => {
        const t = transformRef.current;
        return { x: t.x, y: t.y, k: t.k };
      },
    });

    const unsubscribe = useGraph.subscribe((state, previous) => {
      if (previous.order.length && !state.order.length) setDiscoverySeed(null);
    });

    return () => {
      reframeAfterSplitRef.current = null;
      unsubscribe();
      cancelSearchFlight?.();
      sel.interrupt();
      cancelAnimationFrame(initRaf);
      container.removeEventListener("wheel", onWheelPan);
      sel.on(".zoom", null);
    };
  }, []);

  // --- graph → simulation -------------------------------------------------
  useEffect(() => {
    const positions = getPositions();
    const activeSplitChildren = new Set(splitFormation?.childIds ?? []);
    const spawnPositions = new Map<
      number,
      { x: number; y: number; exact?: boolean }
    >();
    for (const [childId, parentId] of Object.entries(spawnFrom)) {
      const p = positions.get(parentId);
      if (p) {
        const id = Number(childId);
        spawnPositions.set(id, {
          x: p.x,
          y: p.y,
          exact: activeSplitChildren.has(id),
        });
      }
    }
    syncGraph(
      order
        .filter((id) => nodes[id])
        .map((id) => ({
          id,
          r: (orbSize(nodes[id]) * ORB_SIZE_SCALE) / 2,
          name: nodes[id].name,
          hasEra: Boolean(nodes[id].era),
        })),
      edges.map((edge) => {
        const peer = ["peer", "similarity", "scene", "collaboration"].includes(
          edge.kind
        );
        return {
          from: edge.from,
          to: edge.to,
          peer,
          temporal: !peer,
        };
      }),
      spawnPositions
    );
  }, [
    nodes,
    order,
    edges,
    spawnFrom,
    splitFormation?.id,
    splitFormation?.childIds,
  ]);

  // --- lineage split choreography ---------------------------------------
  useEffect(() => {
    const formation = useUi.getState().splitFormation;
    if (!formation) return;
    const ui = useUi.getState();
    const plans = makeSplitBudPlans(formation.childIds, formation.direction);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timers: ReturnType<typeof setTimeout>[] = [];

    if (reducedMotion) {
      ui.setSplitFormationStage(formation.id, SPLIT_STAGE.settled);
    } else {
      timers.push(
        setTimeout(
          () => ui.setSplitFormationStage(formation.id, SPLIT_STAGE.budding),
          SPLIT_TIMING.budsEmerge
        ),
        setTimeout(
          () => ui.setSplitFormationStage(formation.id, SPLIT_STAGE.stretching),
          SPLIT_TIMING.necksStretch
        ),
        setTimeout(
          () => ui.setSplitFormationStage(formation.id, SPLIT_STAGE.released),
          SPLIT_TIMING.membranesRelease
        ),
        setTimeout(
          () => ui.setSplitFormationStage(formation.id, SPLIT_STAGE.settled),
          SPLIT_TIMING.dropletsSettle
        )
      );
    }

    const cancelMotion = animateSplitFormation({
      parentId: formation.parentId,
      plans,
      reducedMotion,
      onComplete: () => {
        ui.finishSplitFormation(formation.id);
        reframeAfterSplitRef.current?.([formation.parentId, ...formation.childIds]);
      },
    });

    return () => {
      timers.forEach(clearTimeout);
      cancelMotion();
    };
  }, [splitFormation?.id]);

  // Keep route placement after leaving spotlight; spotlight only changes emphasis.
  useEffect(() => {
    setBridgeLayouts(Object.values(bridges));
  }, [bridges, nodes]);

  // --- simulation tick → DOM ---------------------------------------------
  useEffect(() => {
    return onSimTick((positions) => {
      const orbEls = getOrbEls();
      for (const [id, p] of positions) {
        const el = orbEls.get(id);
        if (el) {
          el.style.transform = `translate3d(${p.x - p.r}px, ${p.y - p.r}px, 0)`;
        }
      }
      const { edges } = useGraph.getState();
      const edgeEls = getEdgeEls();
      for (const edge of edges) {
        const g = edgeEls.get(edge.id);
        if (!g) continue;
        const a = positions.get(edge.from);
        const b = positions.get(edge.to);
        if (!a || !b) continue;
        const x1 = String(a.x);
        const y1 = String(a.y);
        const x2 = String(b.x);
        const y2 = String(b.y);
        for (let i = 0; i < g.children.length; i += 1) {
          const child = g.children[i];
          if (child.tagName === "line") {
            child.setAttribute("x1", x1);
            child.setAttribute("y1", y1);
            child.setAttribute("x2", x2);
            child.setAttribute("y2", y2);
          }
        }
      }
    });
  }, []);

  // --- background click: close menus, deselect ---------------------------
  const onBackgroundClick = (e: React.MouseEvent) => {
    if (ignoreBackgroundClickRef.current) {
      ignoreBackgroundClickRef.current = false;
      return;
    }
    const target = e.target as Element;
    if (target.closest(".orb")) return;
    useUi.getState().openMenu(null);
    useUi.getState().openCanvasContextMenu(null);
    useGraph.getState().select(null);
    useGraph.getState().setActiveBridge(null);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button === 1) {
      event.currentTarget.setPointerCapture(event.pointerId);
      setMiddlePanning(true);
      return;
    }
    if (canvasTool !== "select" || event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest(".orb")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    marqueeRef.current = {
      start: { x: event.clientX, y: event.clientY },
      current: { x: event.clientX, y: event.clientY },
      initialSelection: useGraph.getState().selectedIds,
      additive: event.shiftKey,
      pointerId: event.pointerId,
      moved: false,
    };
    useUi.getState().openMenu(null);
    useUi.getState().openCanvasContextMenu(null);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = marqueeRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.current = { x: event.clientX, y: event.clientY };
    if (!active.moved) {
      if (Math.hypot(event.clientX - active.start.x, event.clientY - active.start.y) < 4) {
        return;
      }
      active.moved = true;
    }
    setMarquee(selectionRect(active.start, active.current));
  };

  const finishMarquee = (event: React.PointerEvent<HTMLDivElement>) => {
    if (middlePanning) setMiddlePanning(false);
    const active = marqueeRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    marqueeRef.current = null;
    setMarquee(null);
    if (!active.moved) return;

    const box = selectionRect(active.start, active.current);
    const matches: number[] = [];
    for (const [id, element] of getOrbEls()) {
      if (element.classList.contains("is-dimmed")) continue;
      const bounds = element.getBoundingClientRect();
      if (
        rectsIntersect(box, {
          left: bounds.left,
          top: bounds.top,
          right: bounds.right,
          bottom: bounds.bottom,
          width: bounds.width,
          height: bounds.height,
        })
      ) {
        matches.push(id);
      }
    }
    useGraph
      .getState()
      .setSelection(mergeSelection(active.initialSelection, matches, active.additive));
    ignoreBackgroundClickRef.current = true;
    requestAnimationFrame(() => {
      ignoreBackgroundClickRef.current = false;
    });
  };

  const cancelMarquee = (event: React.PointerEvent<HTMLDivElement>) => {
    setMiddlePanning(false);
    if (marqueeRef.current?.pointerId !== event.pointerId) return;
    marqueeRef.current = null;
    setMarquee(null);
  };

  const onCanvasContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const target = event.target as Element;
    if (target.closest(".orb")) return;
    const graph = useGraph.getState();
    const ui = useUi.getState();
    ui.openMenu(null);
    ui.openCanvasContextMenu({
      x: event.clientX,
      y: event.clientY,
      nodeIds: graph.selectedIds,
      target: "canvas",
    });
  };

  return (
    <div
      ref={containerRef}
      className={`canvas-root is-${canvasTool}-tool ${middlePanning ? "is-middle-panning" : ""}`}
      onClick={onBackgroundClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishMarquee}
      onPointerCancel={cancelMarquee}
      onAuxClick={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onContextMenu={onCanvasContextMenu}
    >
      <svg className="edge-svg">
        <g ref={gRef}>
          <EdgeLayer highlightedRole={highlightedRole} />
        </g>
      </svg>
      {(lineageRoles.root || lineageRoles.branch || lineageRoles.bridge) && (
        <aside
          className="edge-legend pointer-events-auto! top-4! bottom-auto! left-32! right-4 z-60! gap-2! overflow-x-auto rounded-none! p-0! sm:right-auto"
          aria-label="Highlight artists by connection type"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
        >
          {lineageRoles.root && (
            <button
              type="button"
              className={`edge-legend-item is-root ${legendButtonClass} ${highlightedRole && highlightedRole !== "root" ? "opacity-75" : "opacity-100"}`}
              aria-pressed={highlightedRole === "root"}
              title={highlightedRole === "root" ? "Clear highlight" : "Highlight roots"}
              onClick={() => setLegendRole(highlightedRole === "root" ? null : "root")}
            >
              <svg viewBox="0 0 28 8" aria-hidden="true">
                <line className="edge-legend-root-base" x1="1" y1="4" x2="27" y2="4" />
                <line className="edge-legend-root-core" x1="1" y1="4" x2="27" y2="4" />
              </svg>
              Roots
            </button>
          )}
          {lineageRoles.branch && (
            <button
              type="button"
              className={`edge-legend-item is-branch ${legendButtonClass} ${highlightedRole && highlightedRole !== "branch" ? "opacity-75" : "opacity-100"}`}
              aria-pressed={highlightedRole === "branch"}
              title={highlightedRole === "branch" ? "Clear highlight" : "Highlight branches"}
              onClick={() => setLegendRole(highlightedRole === "branch" ? null : "branch")}
            >
              <svg viewBox="0 0 28 8" aria-hidden="true">
                <line className="edge-legend-branch-guide" x1="1" y1="4" x2="27" y2="4" />
                <line className="edge-legend-branch-buds" x1="1" y1="4" x2="27" y2="4" />
              </svg>
              Branches
            </button>
          )}
          {lineageRoles.bridge && (
            <button
              type="button"
              className={`edge-legend-item is-bridge ${legendButtonClass} ${highlightedRole && highlightedRole !== "bridge" ? "opacity-75" : "opacity-100"}`}
              aria-pressed={highlightedRole === "bridge"}
              title={highlightedRole === "bridge" ? "Clear highlight" : "Highlight bridges"}
              onClick={() => setLegendRole(highlightedRole === "bridge" ? null : "bridge")}
            >
              <svg viewBox="0 0 28 8" aria-hidden="true">
                <line className="edge-legend-bridge-rail" x1="1" y1="4" x2="27" y2="4" />
                <line className="edge-legend-bridge-signal" x1="1" y1="4" x2="27" y2="4" />
              </svg>
              Bridges
            </button>
          )}
        </aside>
      )}
      <div ref={worldRef} className="world">
        {order.map((id) => {
          const node = nodes[id];
          if (!node) return null;
          const splitRole =
            splitFormation?.parentId === id
              ? "parent"
              : splitPlansById.has(id)
                ? "child"
                : null;
          const inSplit = splitRole !== null;
          return (
            <Orb
              key={id}
              node={node}
              fromDiscovery={id === discoverySeed}
              dimmed={
                highlightedIds ? !highlightedIds.has(id) : Boolean(activeBridgeId && !activeNodeIds.has(id))
              }
              selected={selectedIds.includes(id)}
              inBridge={Boolean(activeBridgeId && activeNodeIds.has(id))}
              bridgeEndpoint={Boolean(activeBridgeId && endpointIds.has(id))}
              expanding={
                Boolean(expanding[`${id}:back`]) || Boolean(expanding[`${id}:forward`])
              }
              splitRole={splitRole}
              splitStage={inSplit ? (splitFormation?.stage ?? 0) : 0}
              splitDirection={inSplit ? (splitFormation?.direction ?? null) : null}
              splitPlan={splitPlansById.get(id) ?? null}
              splitParentAccent={
                inSplit && splitFormation
                  ? neutralizePurple(nodes[splitFormation.parentId]?.accent ?? "#a3a3a3")
                  : null
              }
            />
          );
        })}
      </div>
      <MitosisSurface
        formation={splitFormation}
        parent={splitFormation ? (nodes[splitFormation.parentId] ?? null) : null}
        buds={mitosisChildren}
      />
      {order.length > 0 && !discoveryOpen && <DiscoveryLens />}
      {marquee && (
        <div
          className="selection-marquee"
          aria-hidden="true"
          style={{
            left: marquee.left,
            top: marquee.top,
            width: marquee.width,
            height: marquee.height,
          }}
        />
      )}
    </div>
  );
}
