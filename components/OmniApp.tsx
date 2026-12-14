"use client";

import dynamic from "next/dynamic";
import { useState, type ComponentType } from "react";
import { useUi } from "@/store/ui";
import { useGraph } from "@/store/graph";
import Canvas from "./Canvas";
import CanvasContextMenu from "./CanvasContextMenu";
import CanvasPersistence from "./CanvasPersistence";
import Landing from "./Landing";
import NowPlaying from "./NowPlaying";
import OrbMenu from "./OrbMenu";
import LinkedOrb from "./LinkedOrb";
import Shortcuts from "./Shortcuts";
import Sidebar from "./Sidebar";
import Toast from "./Toast";
import ZoomBar from "./ZoomBar";

const PlaylistBuilder = dynamic(() => import("./PlaylistBuilder"), { ssr: false });
const CommandPalette = dynamic(() => import("./CommandPalette"), { ssr: false });
const ShortcutsOverlay = dynamic(() => import("./ShortcutsOverlay"), { ssr: false });

/** Defer loading a modal chunk until first open, then keep it mounted for exit animations. */
function LazyModal({ open, Component }: { open: boolean; Component: ComponentType }) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return mounted ? <Component /> : null;
}

export default function OmniApp() {
  const hasNodes = useGraph((s) => s.order.length > 0);
  const discoveryOpen = useUi((s) => s.discoveryOpen);
  const playlistOpen = useUi((s) => s.playlistOpen);
  const paletteOpen = useUi((s) => s.paletteOpen);
  const shortcutsOpen = useUi((s) => s.shortcutsOpen);

  return (
    <>
      <CanvasPersistence />
      <div className={discoveryOpen ? "exploration-is-hidden" : undefined} inert={discoveryOpen}>
        <Canvas />
        <CanvasContextMenu />
        <OrbMenu />
        <LazyModal open={playlistOpen} Component={PlaylistBuilder} />
        <LazyModal open={paletteOpen} Component={CommandPalette} />
        <LazyModal open={shortcutsOpen} Component={ShortcutsOverlay} />
        <Sidebar />
        {hasNodes && <ZoomBar />}
      </div>
      {!discoveryOpen && <LinkedOrb />}
      <NowPlaying />
      <Landing />
      <Toast />
      <Shortcuts />
    </>
  );
}
