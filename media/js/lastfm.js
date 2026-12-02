import { LASTFM_API_KEY, LASTFM_USERNAME } from "./data.js?v=20261128j";

// Latest track from Last.fm's public `user.getrecenttracks` API — the free,
// read-only source for the now rail's "currently listening to" line. Returns
// null when unreachable or unconfigured so the board silently falls back to
// curated listening items.

const ENDPOINT = "https://ws.audioscrobbler.com/2.0/";
const TTL = 20_000;

const STORAGE_KEY = "media:lastfm:last-track";
let saved = null;
try {
  const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
  if (parsed?.name) saved = { ...parsed, playing: false };
} catch {}
let cache = { at: 0, value: saved };

export async function loadNowPlaying() {
  if (Date.now() - cache.at < TTL) return cache.value;
  let value = null;
  if (LASTFM_API_KEY && LASTFM_USERNAME) {
    try {
      const params = new URLSearchParams({
        method: "user.getrecenttracks",
        user: LASTFM_USERNAME,
        api_key: LASTFM_API_KEY,
        format: "json",
        limit: "1"
      });
      const response = await fetch(`${ENDPOINT}?${params}`);
      if (response.ok) {
        const data = await response.json();
        const raw = data && data.recenttracks && data.recenttracks.track;
        const first = Array.isArray(raw) ? raw[0] : raw;
        if (first && first.name) {
          const artist = first.artist && first.artist["#text"];
          value = {
            playing: String(first["@attr"]?.nowplaying) === "true",
            playedAt: Number(first.date?.uts) > 0 ? Number(first.date.uts) * 1000 : null,
            observedAt: Date.now(),
            name: String(first.name),
            artists: artist ? [String(artist)] : [],
            url: typeof first.url === "string" ? first.url : ""
          };
        }
      }
    } catch {
      /* offline or rate-limited — stay quiet */
    }
  }
  if (value) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...value, playing: false, playedAt: value.playedAt || value.observedAt })); } catch {}
  } else if (cache.value) {
    value = { ...cache.value, playing: false, playedAt: cache.value.playedAt || cache.value.observedAt || null };
  }
  cache = { at: Date.now(), value };
  return value;
}
