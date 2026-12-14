import { NextRequest, NextResponse } from "next/server";
import { getAlbums, getAlbumTracks, getArtist, getTopTracks } from "@/lib/deezer";
import { cacheGet, cacheSet } from "@/lib/cache";
import type { PlaylistMode, PlaylistTrack } from "@/lib/types";

interface TrackPool {
  artistId: number;
  artistName: string;
  tracks: PlaylistTrack[];
}

interface RawTrackPool {
  artistId: number;
  artistName: string;
  popular: PlaylistTrack[];
  deep?: PlaylistTrack[];
}

const normTitle = (t: string) =>
  t
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/(feat|ft)\..*/, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();

function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Build (and cache) the unshuffled track pool for one artist, then slice/shuffle
 * for the requested mode.
 */
async function buildPool(id: number, mode: PlaylistMode): Promise<TrackPool> {
  const cacheKey = `tracks-raw-${id}`;
  let raw = await cacheGet<RawTrackPool>(cacheKey);

  if (!raw || (mode !== "popular" && !raw.deep)) {
    const [artist, top] = raw
      ? [{ name: raw.artistName }, null]
      : await Promise.all([getArtist(id), getTopTracks(id, 10)]);
    const popular: PlaylistTrack[] = raw
      ? raw.popular
      : (top ?? []).map((t) => ({ ...t, artistId: id, artistName: artist.name }));

    let deep = raw?.deep;
    if (mode !== "popular" && !deep) {
      const topTitles = new Set(popular.map((t) => normTitle(t.title)));
      const albums = (await getAlbums(id))
        .filter((a) => a.record_type === "album")
        .slice(0, 4);
      const albumTracks = await Promise.all(
        albums.map(async (a) => {
          try {
            const tracks = await getAlbumTracks(a.id);
            return tracks.map((t) => ({ ...t, albumTitle: a.title, cover: a.cover_medium }));
          } catch {
            return [];
          }
        })
      );
      const seen = new Set<string>();
      deep = albumTracks
        .flat()
        .filter((t) => {
          const key = normTitle(t.title);
          if (!key || topTitles.has(key) || seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map((t) => ({ ...t, artistId: id, artistName: artist.name }));
    }

    raw = { artistId: id, artistName: artist.name, popular, ...(deep ? { deep } : {}) };
    await cacheSet(cacheKey, raw);
  }

  let tracks: PlaylistTrack[];
  if (mode === "popular") {
    tracks = raw.popular.slice(0, 15);
  } else {
    const deep = shuffled(raw.deep ?? []);
    if (mode === "deep") {
      tracks = deep.slice(0, 15);
    } else {
      tracks = [];
      for (let i = 0; i < 8; i++) {
        if (raw.popular[i]) tracks.push(raw.popular[i]);
        if (deep[i]) tracks.push(deep[i]);
      }
    }
  }

  return { artistId: raw.artistId, artistName: raw.artistName, tracks };
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const id = parseInt(params.get("id") ?? "", 10);
  const mode = (params.get("mode") ?? "mixed") as PlaylistMode;
  if (!Number.isFinite(id) || !["popular", "deep", "mixed"].includes(mode)) {
    return NextResponse.json({ error: "bad params" }, { status: 400 });
  }

  try {
    const pool = await buildPool(id, mode);
    return NextResponse.json(pool);
  } catch (err) {
    console.error(`[/api/tracks ${id}]`, err);
    return NextResponse.json({ error: "track pool failed" }, { status: 502 });
  }
}
