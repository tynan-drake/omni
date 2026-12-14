import type { CSSProperties } from "react";

const LENS_STYLE = {
  "--lens-blur": "6px",
  "--lens-focus": "44%",
  "--lens-falloff": "79%",
  "--lens-width": "65%",
  "--lens-height": "67.5%",
} as CSSProperties;

/** Viewport-fixed lens: the world moves beneath it; interface controls stay sharp. */
export default function DiscoveryLens() {
  return (
    <div
      aria-hidden="true"
      data-discovery-lens
      style={LENS_STYLE}
      className="pointer-events-none absolute inset-0 z-10 backdrop-blur-(--lens-blur) [mask-image:radial-gradient(ellipse_var(--lens-width)_var(--lens-height)_at_center,transparent_var(--lens-focus),black_var(--lens-falloff))]"
    />
  );
}
