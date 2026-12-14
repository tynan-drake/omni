"use client";

import { useEffect, useRef } from "react";
import { canvas as canvasController } from "@/lib/canvas-controller";
import { loadMitosisImage } from "@/lib/mitosis-assets";
import { getPositions } from "@/lib/simulation";
import { SPLIT_TIMING } from "@/lib/split-formation";
import type { GraphNode } from "@/lib/types";
import type { SplitFormationState } from "@/store/ui";

const MAX_BUDS = 12;
const ATLAS_COLUMNS = 4;
const ATLAS_ROWS = 4;
const ATLAS_CELL = 256;
const ATLAS_WIDTH = ATLAS_COLUMNS * ATLAS_CELL;
const ATLAS_HEIGHT = ATLAS_ROWS * ATLAS_CELL;
const GLOW_MARGIN_PX = 84;

const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
uniform vec4 u_bounds;

void main() {
  vec2 pos = mix(u_bounds.xy, u_bounds.zw, a_position);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

#define MAX_BUDS ${MAX_BUDS}

uniform vec2 u_resolution;
uniform float u_dpr;
uniform vec4 u_params; // x: progress, y: growth, z: membraneBlend * growth, w: handoff
uniform int u_childCount;
uniform vec4 u_parent; // x, y, r, directionSign
uniform vec2 u_parentRadii;
uniform vec4 u_children[MAX_BUDS]; // x, y, r, invChildDiameter
uniform vec4 u_childGeo[MAX_BUDS]; // dirX, dirY, radiusX, radiusY
uniform float u_childReveal[MAX_BUDS];
uniform vec4 u_sourceRect;
uniform vec4 u_childRects[MAX_BUDS];
uniform sampler2D u_atlas;

out vec4 outColor;

float saturate(float value) {
  return clamp(value, 0.0, 1.0);
}

float smoothMin(float a, float b, float radius) {
  float h = saturate(0.5 + 0.5 * (b - a) / max(radius, 0.0001));
  return mix(b, a, h) - radius * h * (1.0 - h);
}

float ellipseDistance(vec2 point, vec2 center, vec2 axis, vec2 radii) {
  vec2 delta = point - center;
  vec2 local = vec2(dot(delta, axis), delta.y * axis.x - delta.x * axis.y);
  return (length(local / radii) - 1.0) * min(radii.x, radii.y);
}

vec4 atlasSample(vec4 rect, vec2 uv) {
  vec2 safeUv = clamp(uv, vec2(0.015), vec2(0.985));
  return texture(u_atlas, rect.xy + safeUv * rect.zw);
}

void main() {
  vec2 point = vec2(
    gl_FragCoord.x / u_dpr,
    u_resolution.y - gl_FragCoord.y / u_dpr
  );

  float progress = u_params.x;
  float growth = u_params.y;
  float blendRadius = u_params.z;
  float handoff = u_params.w;

  vec2 parentAxis = vec2(u_parent.w, 0.0);
  float parentDistance = ellipseDistance(point, u_parent.xy, parentAxis, u_parentRadii);
  float distance = parentDistance;

  float childDistances[MAX_BUDS];
  for (int index = 0; index < MAX_BUDS; index += 1) {
    if (index >= u_childCount) break;
    vec4 child = u_children[index];
    vec4 geo = u_childGeo[index];
    float childDistance = ellipseDistance(point, child.xy, geo.xy, geo.zw);
    childDistances[index] = childDistance;
    distance = smoothMin(distance, childDistance, blendRadius);
  }

  // Compute screen-space normal gradient via hardware derivatives before discard.
  vec2 gradient = vec2(dFdx(distance), -dFdy(distance)) * (3.0 * u_dpr);

  float surface = 1.0 - smoothstep(-1.5, 2.0, distance);
  float glow = exp(-max(distance, 0.0) / 13.0) * 0.2;
  if (surface + glow < 0.002) discard;

  vec2 parentUv = (point - u_parent.xy) / (u_parentRadii * 2.0) + 0.5;
  float parentWeight = exp(-max(parentDistance, 0.0) / 22.0) *
    exp(-length(parentUv - 0.5) * 1.55);
  vec3 accumulated = atlasSample(u_sourceRect, parentUv).rgb * parentWeight;
  float totalWeight = parentWeight;

  for (int index = 0; index < MAX_BUDS; index += 1) {
    if (index >= u_childCount) break;
    vec4 child = u_children[index];
    vec4 geo = u_childGeo[index];
    vec2 uv = (point - child.xy) * child.w + 0.5;
    float weight = growth * exp(-max(childDistances[index], 0.0) / 18.0) *
      exp(-length(uv - 0.5) * 1.4);
    if (weight < 0.001) continue;
    float reveal = u_childReveal[index];
    float flow = (1.0 - reveal) * sin((uv.y + progress * 1.8) * 12.0) * 0.018;
    vec2 flowingUv = uv + geo.xy * flow;
    vec3 inheritedImage = atlasSample(u_sourceRect, flowingUv).rgb;
    vec3 destinationImage = atlasSample(u_childRects[index], uv).rgb;
    vec3 lobeImage = mix(inheritedImage, destinationImage, reveal);
    accumulated += lobeImage * weight;
    totalWeight += weight;
  }

  vec3 color = accumulated / max(totalWeight, 0.0001);
  float edge = exp(-abs(distance) * 0.22);
  float innerDepth = smoothstep(-u_parent.z * 0.76, 0.0, distance);
  vec2 normal = normalize(gradient + vec2(0.0001));
  float lensLight = pow(saturate(dot(normal, normalize(vec2(-0.55, -0.84))) * 0.5 + 0.5), 3.0);
  color *= mix(0.84, 1.08, 1.0 - innerDepth);
  color += vec3(0.3) * lensLight * 0.34;
  color += vec3(0.25) * edge * 0.42;
  color += vec3(0.86) * edge * lensLight * 0.58;

  float alpha = max(surface, glow) * handoff;
  outColor = vec4(color, alpha);
}
`;

interface MitosisSurfaceProps {
  formation: SplitFormationState | null;
  parent: GraphNode | null;
  buds: GraphNode[];
}

interface GlState {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  texture: WebGLTexture;
  atlasCanvas: HTMLCanvasElement;
  atlasCtx: CanvasRenderingContext2D;
  locations: {
    bounds: WebGLUniformLocation | null;
    resolution: WebGLUniformLocation | null;
    dpr: WebGLUniformLocation | null;
    params: WebGLUniformLocation | null;
    childCount: WebGLUniformLocation | null;
    parent: WebGLUniformLocation | null;
    parentRadii: WebGLUniformLocation | null;
    children: WebGLUniformLocation | null;
    childGeo: WebGLUniformLocation | null;
    childReveal: WebGLUniformLocation | null;
    sourceRect: WebGLUniformLocation | null;
    childRects: WebGLUniformLocation | null;
    atlas: WebGLUniformLocation | null;
  };
  childData: Float32Array;
  childGeo: Float32Array;
  childReveal: Float32Array;
  childRects: Float32Array;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Unable to create mitosis shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) ?? "Unknown shader error";
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("Unable to create mitosis program");
  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? "Unable to link mitosis shader");
  }
  return program;
}

function drawCover(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  size: number
): void {
  const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  context.drawImage(image, x + (size - width) / 2, y + (size - height) / 2, width, height);
}

function atlasRect(index: number): [number, number, number, number] {
  return [
    (index % ATLAS_COLUMNS) / ATLAS_COLUMNS,
    Math.floor(index / ATLAS_COLUMNS) / ATLAS_ROWS,
    1 / ATLAS_COLUMNS,
    1 / ATLAS_ROWS,
  ];
}

function initGl(surface: HTMLCanvasElement): GlState | null {
  const gl = surface.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: "high-performance",
  });
  if (!gl) return null;

  const program = createProgram(gl);
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    gl.STATIC_DRAW
  );
  const positionLocation = gl.getAttribLocation(program, "a_position");
  gl.enableVertexAttribArray(positionLocation);
  gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

  const texture = gl.createTexture();
  if (!texture) return null;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  // Pre-allocate texture storage once so per-split uploads use fast texSubImage2D.
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    ATLAS_WIDTH,
    ATLAS_HEIGHT,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null
  );

  const atlasCanvas = document.createElement("canvas");
  atlasCanvas.width = ATLAS_WIDTH;
  atlasCanvas.height = ATLAS_HEIGHT;
  const atlasCtx = atlasCanvas.getContext("2d");
  if (!atlasCtx) return null;

  const locations = {
    bounds: gl.getUniformLocation(program, "u_bounds"),
    resolution: gl.getUniformLocation(program, "u_resolution"),
    dpr: gl.getUniformLocation(program, "u_dpr"),
    params: gl.getUniformLocation(program, "u_params"),
    childCount: gl.getUniformLocation(program, "u_childCount"),
    parent: gl.getUniformLocation(program, "u_parent"),
    parentRadii: gl.getUniformLocation(program, "u_parentRadii"),
    children: gl.getUniformLocation(program, "u_children[0]"),
    childGeo: gl.getUniformLocation(program, "u_childGeo[0]"),
    childReveal: gl.getUniformLocation(program, "u_childReveal[0]"),
    sourceRect: gl.getUniformLocation(program, "u_sourceRect"),
    childRects: gl.getUniformLocation(program, "u_childRects[0]"),
    atlas: gl.getUniformLocation(program, "u_atlas"),
  };

  gl.uniform1i(locations.atlas, 0);
  gl.uniform4fv(locations.sourceRect, atlasRect(0));
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  return {
    gl,
    program,
    texture,
    atlasCanvas,
    atlasCtx,
    locations,
    childData: new Float32Array(MAX_BUDS * 4),
    childGeo: new Float32Array(MAX_BUDS * 4),
    childReveal: new Float32Array(MAX_BUDS),
    childRects: new Float32Array(MAX_BUDS * 4),
  };
}

export default function MitosisSurface({
  formation,
  parent,
  buds,
}: MitosisSurfaceProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<GlState | null>(null);
  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const budsRef = useRef(buds);
  const parentRef = useRef(parent);

  useEffect(() => {
    budsRef.current = buds;
    parentRef.current = parent;
  }, [buds, parent]);

  // Pre-warm WebGL2 context + compiled shader on idle and track canvas size via ResizeObserver.
  useEffect(() => {
    const surface = ref.current;
    if (!surface) return;

    const syncSize = (width: number, height: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { width, height, dpr };
      const pixelWidth = Math.max(1, Math.round(width * dpr));
      const pixelHeight = Math.max(1, Math.round(height * dpr));
      if (surface.width !== pixelWidth || surface.height !== pixelHeight) {
        surface.width = pixelWidth;
        surface.height = pixelHeight;
      }
    };

    const observer = new ResizeObserver(([entry]) => {
      syncSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(surface);

    const warmup = () => {
      if (glRef.current || !ref.current) return;
      try {
        glRef.current = initGl(ref.current);
      } catch (error) {
        console.warn("mitosis surface unavailable", error);
      }
    };
    const idleId =
      typeof window.requestIdleCallback === "function"
        ? window.requestIdleCallback(warmup, { timeout: 1500 })
        : window.setTimeout(warmup, 200);

    return () => {
      observer.disconnect();
      if (typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      } else {
        window.clearTimeout(idleId);
      }
      const state = glRef.current;
      if (state) {
        state.gl.deleteTexture(state.texture);
        state.gl.deleteProgram(state.program);
        glRef.current = null;
      }
    };
  }, []);

  const formationId = formation?.id ?? null;
  const startedAt = formation?.startedAt ?? 0;
  const parentId = formation?.parentId ?? 0;
  const direction = formation?.direction ?? "forward";

  useEffect(() => {
    const surface = ref.current;
    if (!surface || formationId === null) return;
    const activeParent = parentRef.current;
    if (!activeParent) return;

    const root = surface.closest<HTMLElement>(".canvas-root");
    let animationFrame = 0;
    let cancelled = false;

    void (async () => {
      try {
        let state = glRef.current;
        if (!state) {
          state = initGl(surface);
          glRef.current = state;
        }
        if (!state) return;

        const visibleChildren = budsRef.current.slice(0, MAX_BUDS);
        const sources = [
          activeParent.picture,
          ...visibleChildren.map((child) => child.picture),
        ];
        const images = await Promise.all(sources.map(loadMitosisImage));
        if (cancelled) return;

        const { gl, atlasCtx, atlasCanvas, locations, childData, childGeo, childReveal, childRects } = state;
        atlasCtx.clearRect(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);
        images.forEach((image, index) => {
          const column = index % ATLAS_COLUMNS;
          const row = Math.floor(index / ATLAS_COLUMNS);
          drawCover(atlasCtx, image, column * ATLAS_CELL, row * ATLAS_CELL, ATLAS_CELL);
        });

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, state.texture);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlasCanvas);

        childRects.fill(0);
        visibleChildren.forEach((_, index) => {
          childRects.set(atlasRect(index + 1), index * 4);
        });
        gl.uniform4fv(locations.childRects, childRects);
        gl.uniform1i(locations.childCount, visibleChildren.length);

        surface.style.visibility = "visible";
        if (root) {
          root.dataset.mitosisId = String(formationId);
          root.classList.add("is-mitosis-rendering");
        }

        const dirSign = direction === "back" ? -1 : 1;
        const childCount = visibleChildren.length;
        const maxIndex = Math.max(childCount - 1, 1);

        const draw = (now: number) => {
          if (cancelled) return;
          const { width, height, dpr } = sizeRef.current;
          if (!width || !height) {
            animationFrame = requestAnimationFrame(draw);
            return;
          }

          const positions = getPositions();
          const parentPosition = positions.get(parentId);
          if (!parentPosition) {
            animationFrame = requestAnimationFrame(draw);
            return;
          }

          const transform = canvasController.getTransform();
          const progress = clamp01((now - startedAt) / SPLIT_TIMING.physicsHandoff);
          const tension = Math.sin(clamp01(progress / 0.56) * Math.PI);
          const growth = smoothstep(0.055, 0.44, progress);
          const membraneBlend = 52 + (7 - 52) * smoothstep(0.48, 0.72, progress);
          const stretch = (1 - smoothstep(0.52, 0.78, progress)) * growth;
          const handoff = 1 - smoothstep(0.76, 0.92, progress);

          const px = parentPosition.x * transform.k + transform.x;
          const py = parentPosition.y * transform.k + transform.y;
          const pr = parentPosition.r * transform.k;
          const parentRx = pr * (1 + tension * 0.105);
          const parentRy = pr * (1 - tension * 0.055);

          let minX = px - parentRx - GLOW_MARGIN_PX;
          let maxX = px + parentRx + GLOW_MARGIN_PX;
          let minY = py - parentRy - GLOW_MARGIN_PX;
          let maxY = py + parentRy + GLOW_MARGIN_PX;

          for (let index = 0; index < childCount; index += 1) {
            const child = visibleChildren[index];
            const position = positions.get(child.id) ?? parentPosition;
            const cx = position.x * transform.k + transform.x;
            const cy = position.y * transform.k + transform.y;
            const cr = position.r * transform.k;

            const dx = cx - px + 0.0001;
            const dy = cy - py + 0.0001;
            const invLen = 1 / Math.hypot(dx, dy);
            const dirX = dx * invLen;
            const dirY = dy * invLen;

            const rx = Math.max(cr * growth * (1 + stretch * 0.42), 0.001);
            const ry = Math.max(cr * growth * (1 - stretch * 0.24), 0.001);
            const invDiam = 1 / Math.max(cr * growth * 2, 0.001);

            const base = index * 4;
            childData[base] = cx;
            childData[base + 1] = cy;
            childData[base + 2] = cr;
            childData[base + 3] = invDiam;

            childGeo[base] = dirX;
            childGeo[base + 1] = dirY;
            childGeo[base + 2] = rx;
            childGeo[base + 3] = ry;

            const phase = index / maxIndex;
            childReveal[index] = smoothstep(0.39 + phase * 0.035, 0.7 + phase * 0.025, progress);

            const extent = Math.max(rx, ry) + GLOW_MARGIN_PX;
            if (cx - extent < minX) minX = cx - extent;
            if (cx + extent > maxX) maxX = cx + extent;
            if (cy - extent < minY) minY = cy - extent;
            if (cy + extent > maxY) maxY = cy + extent;
          }

          // Clamp screen-space bounding box to viewport and convert to NDC.
          const ndcMinX = Math.max(-1, (minX / width) * 2 - 1);
          const ndcMaxX = Math.min(1, (maxX / width) * 2 - 1);
          const ndcMinY = Math.max(-1, 1 - (maxY / height) * 2);
          const ndcMaxY = Math.min(1, 1 - (minY / height) * 2);

          gl.viewport(0, 0, surface.width, surface.height);
          gl.clear(gl.COLOR_BUFFER_BIT);

          if (ndcMinX < ndcMaxX && ndcMinY < ndcMaxY) {
            gl.uniform4f(locations.bounds, ndcMinX, ndcMinY, ndcMaxX, ndcMaxY);
            gl.uniform2f(locations.resolution, width, height);
            gl.uniform1f(locations.dpr, dpr);
            gl.uniform4f(locations.params, progress, growth, membraneBlend * growth, handoff);
            gl.uniform4f(locations.parent, px, py, pr, dirSign);
            gl.uniform2f(locations.parentRadii, parentRx, parentRy);
            gl.uniform4fv(locations.children, childData);
            gl.uniform4fv(locations.childGeo, childGeo);
            gl.uniform1fv(locations.childReveal, childReveal);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }

          animationFrame = requestAnimationFrame(draw);
        };
        animationFrame = requestAnimationFrame(draw);
      } catch (error) {
        console.warn("mitosis surface unavailable", error);
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(animationFrame);
      surface.style.visibility = "hidden";
      if (glRef.current) {
        glRef.current.gl.clear(glRef.current.gl.COLOR_BUFFER_BIT);
      }
      if (root?.dataset.mitosisId === String(formationId)) {
        delete root.dataset.mitosisId;
        root.classList.remove("is-mitosis-rendering");
      }
    };
  }, [direction, formationId, parentId, startedAt]);

  return (
    <canvas
      ref={ref}
      className="mitosis-surface"
      aria-hidden="true"
      style={{ visibility: "hidden" }}
    />
  );
}
