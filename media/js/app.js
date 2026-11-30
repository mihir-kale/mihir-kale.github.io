import { isPromotionalTitle, loadArticles, loadEntries, loadFeeds, loadMarks, loadSuggestions, saveEntry, deleteEntry, normalizeItem, SUPABASE_URL, SUPABASE_ANON_KEY, LASTFM_USERNAME, MEDIA_TYPES, TYPE_LABELS, GROUP_LABELS, MEDIA_TYPE_TO_GROUP, LISTS, LIST_LABELS, TOGGLE_LISTS, COVER_TYPES } from "./data.js?v=20261129n";
import { resolveCover } from "./covers.js?v=20261128j";
import { signIn, signOut, getSession } from "./auth.js?v=20261128j";
import { loadNowPlaying } from "./lastfm.js?v=20261129ab";

// Cover art is disabled for now. The resolver and gallery/masonry code below
// are retained but never run.
const COVER_ART_ENABLED = false;
document.documentElement.dataset.covers = COVER_ART_ENABLED ? "on" : "off";

// Live Last.fm line in the left-column "currently" section.
const LIVE_LISTENING = true;

const searchInput = document.getElementById("search");
const authEl = document.getElementById("auth");
const themeToggle = document.getElementById("themeToggle");
const helpToggle = document.getElementById("helpToggle");
const indexScroll = document.getElementById("indexScroll");
const galleryScroll = document.getElementById("galleryScroll");

const THEME_KEY = "media:theme:v1";

// One global "currently" block sits above the medium sections. Favorites and
// on-my-shelf are capped per medium so no single type dominates the column.
const GROUP_ORDER = ["books", "essays", "movies", "music", "podcasts"];
const MEDIUM_LIMIT = 6;


const REST = `${SUPABASE_URL}/rest/v1`;
const WRITE_HEADERS = {
  apikey: SUPABASE_ANON_KEY,
  Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
  "Content-Type": "application/json"
};

const state = {
  items: [],
  articles: [],
  query: "",
  selectedMediaId: null,
  session: null,
  suggestions: [],
  dismissed: new Set(),
  promoted: new Set(),
  nowPlaying: null
};

const DISMISS_KEY = "media:dismissed:v1";
const PROMOTE_KEY = "media:promoted:v1";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isHttpUrl(url) {
  return /^https?:\/\//i.test(url || "");
}

function consumed(item) {
  return item.consumed ? new Date(`${item.consumed}T00:00:00`).getTime() : -Infinity;
}

function ordered(items) {
  return [...items].sort(
    (a, b) =>
      Number(b.spotlight) - Number(a.spotlight) ||
      consumed(b) - consumed(a) ||
      (b.year || 0) - (a.year || 0) ||
      a.title.localeCompare(b.title)
  );
}

function matches(item, query) {
  if (!query) return true;
  const haystack = [item.title, item.creator, (item.tags || []).join(" "), item.year, TYPE_LABELS[item.mediaType], item.topic]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

function readDismissed() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DISMISS_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}
function persistDismissed() {
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...state.dismissed])); } catch {}
}
function readPromoted() {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROMOTE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}
function persistPromoted() {
  try { localStorage.setItem(PROMOTE_KEY, JSON.stringify([...state.promoted])); } catch {}
}

function effectiveList(item) {
  if (item.source === "feed" && state.promoted.has(item.id)) return "recommend";
  return item.list;
}

// ---------------- filtering ----------------
function filteredItems() {
  const query = state.query.trim().toLowerCase();
  const pool = state.items.concat(state.suggestions || []);
  const out = [];
  for (const item of ordered(pool)) {
    if (state.dismissed.has(item.id)) continue;
    const lst = effectiveList(item);
    if (lst !== "recommend") continue;
    if (!matches(item, query)) continue;
    out.push(item);
  }
  return out;
}

function currentItems() {
  const query = state.query.trim().toLowerCase();
  return state.items.filter((item) => {
    if (effectiveList(item) !== "now") return false;
    if (state.dismissed.has(item.id)) return false;
    if (query && !matches(item, query)) return false;
    return true;
  });
}

function matchesArticle(article, query) {
  if (!query) return true;
  return [article.title, article.source].filter(Boolean).join(" ").toLowerCase().includes(query);
}

function groupedByMedium(list) {
  const query = state.query.trim().toLowerCase();
  const pool = state.items.concat(state.suggestions || []);
  const groups = new Map();
  const add = (group, value) => {
    if (!groups.has(group)) groups.set(group, []);
    const bucket = groups.get(group);
    if (bucket.length < MEDIUM_LIMIT) bucket.push(value);
  };

  const candidates = list === "reviewed"
    ? [...state.items].sort((a, b) => (Date.parse(b.reviewedAt || "") || 0) - (Date.parse(a.reviewedAt || "") || 0) || (consumed(b) || 0) - (consumed(a) || 0))
    : ordered(pool);
  for (const item of candidates) {
    if (state.dismissed.has(item.id)) continue;
    const itemList = effectiveList(item);
    if (list === "reviewed") {
      if (!item.microreview || !item.microreview.trim()) continue;
    } else if (itemList !== list) continue;
    // Unpromoted legacy feed rows belong to the stream, not curated shelves.
    if (item.source === "feed" && itemList !== "recommend" && list !== "reviewed") continue;
    if (query && !matches(item, query)) continue;
    const group = MEDIA_TYPE_TO_GROUP[item.mediaType];
    if (group) add(group, { kind: "entry", item });
  }

  return groups;
}

// ---------------- index rendering ----------------
function externalLink(className, text, href) {
  const link = el("a", className, text);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function listeningTime(track) {
  if (track.playing) return "right now";
  if (!track.playedAt) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - track.playedAt) / 60000));
  if (minutes === 0) return "just now";
  if (minutes < 60) return minutes + (minutes === 1 ? " minute ago" : " minutes ago");
  const hours = Math.floor(minutes / 60);
  return hours + (hours === 1 ? " hour ago" : " hours ago");
}

function nowPlayingNode() {
  const line = el("div", "entry-line now-line");
  const track = state.nowPlaying;
  const profileUrl = `https://www.last.fm/user/${LASTFM_USERNAME}`;
  if (track && track.name) {
    const artists = (track.artists || []).filter(Boolean).join(", ");
    const label = artists ? `${artists}’s ${track.name}` : track.name;
    const title = isHttpUrl(track.url)
      ? externalLink("media-title now-title", label, track.url)
      : el("span", "media-title now-title", label);
    const time = listeningTime(track);
    const meta = externalLink("entry-meta now-source", "music", profileUrl);
    if (time) {
      meta.replaceChildren();
      meta.setAttribute("aria-label", "music, " + time);
      const flip = el("span", "music-flip");
      const music = el("span", "music-flip-label", "music");
      const timing = el("span", "music-flip-time", time);
      flip.setAttribute("aria-hidden", "true");
      flip.append(music, timing);
      meta.append(flip);
    }
    line.append(title, meta);
  } else {
    line.append(externalLink("media-title now-title now-link", "last.fm", profileUrl), el("span", "entry-meta", "music"));
  }
  return line;
}

// A real review can be revealed inline. Until one exists the marker is inert.
function addReviewMarker(line, review) {
  const title = line.firstElementChild;
  if (!title) return;
  const heading = el("div", "review-title-row");
  title.replaceWith(heading);
  heading.append(title);
  const value = typeof review === "string" ? review.trim() : "";
  const marker = el(value ? "button" : "span", "review-marker", ">>>");
  if (value) {
    marker.type = "button";
    marker.setAttribute("aria-label", "show microreview");
    marker.setAttribute("aria-expanded", "false");
    const text = el("p", "microreview", value);
    text.hidden = true;
    marker.addEventListener("click", () => {
      text.hidden = !text.hidden;
      marker.setAttribute("aria-expanded", String(!text.hidden));
      marker.setAttribute("aria-label", text.hidden ? "show microreview" : "hide microreview");
    });
    line.append(text);
  } else {
    marker.classList.add("review-marker--empty");
    marker.title = "no microreview yet";
    marker.setAttribute("aria-label", "no microreview yet");
  }
  heading.append(marker);
}

function createCurrentEntry(item) {
  const entry = el("div", "media-entry now-entry");
  const line = el("div", "entry-line");
  const label = item.creator ? `${item.creator}’s ${item.title}` : item.title;
  const medium = {
    fiction: "book",
    "non-fiction": "book",
    "short-fiction": "essay",
    "short-non-fiction": "essay",
    film: "film",
    album: "music",
    podcast: "podcast"
  }[item.mediaType] || item.mediaType;
  line.append(el("span", "media-title now-title", label));
  if (medium) line.append(el("span", "entry-meta", medium));
  entry.append(line);
  return entry;
}

function createEntry(item) {
  const entry = el("div", "media-entry");
  entry.dataset.id = item.id;
  entry.dataset.selected = String(state.selectedMediaId === item.id);

  const line = el("div", "entry-line");
  const titleBtn = el("button", "media-title", item.title);
  titleBtn.type = "button";
  titleBtn.setAttribute("aria-pressed", String(state.selectedMediaId === item.id));
  titleBtn.addEventListener("click", () => selectFromIndex(item.id));
  line.append(titleBtn);
  if (item.creator) {
    line.append(el("span", "entry-meta", item.creator));
  }
  addReviewMarker(line, item.microreview);
  entry.append(line);
  return entry;
}

function createArticleItem(article) {
  const row = el("div", "media-entry article-entry");
  const line = el("div", "entry-line");
  const label = article.title || article.url;
  const title = isHttpUrl(article.url)
    ? externalLink("media-title", label, article.url)
    : el("span", "media-title", label);
  line.append(title);
  if (article.source) line.append(el("span", "entry-meta", article.source));
  row.append(line);
  return row;
}

// One-pixel grid tracks allow each section to end independently.
function sizeIndexSection(section) {
  const span = Math.max(1, Math.ceil(section.getBoundingClientRect().height + 24));
  const value = "span " + span;
  if (section.style.gridRowEnd !== value) section.style.gridRowEnd = value;
}
const indexMasonryObserver = new ResizeObserver((entries) => {
  for (const entry of entries) sizeIndexSection(entry.target);
});

// Keep the form node across archive refreshes so typing and focus are preserved.
let recommendationCell;
function buildRecommendationCell() {
  if (recommendationCell) return recommendationCell;
  const section = el("section", "media-type-section recommendation-section");
  const disclosure = el("details", "recommendation-disclosure");
  disclosure.append(el("summary", "recommendation-summary media-type-heading", "recommend me something"));
  const form = el("form", "recommendation-form");
  const author = el("input", "recommendation-input");
  author.type = "text"; author.placeholder = "author"; author.maxLength = 200;
  author.setAttribute("aria-label", "author");
  const title = el("input", "recommendation-input");
  title.type = "text"; title.placeholder = "title"; title.maxLength = 200;
  title.setAttribute("aria-label", "title");
  const category = el("select", "recommendation-input");
  category.required = true;
  category.setAttribute("aria-label", "category");
  const prompt = el("option", null, "category");
  prompt.value = ""; prompt.disabled = true; prompt.selected = true;
  category.append(prompt);
  // Use the visible archive groups, retaining compatible inbox storage types.
  const suggestionTypes = { books: "fiction", essays: "short-non-fiction", movies: "film", music: "album", podcasts: "podcast" };
  for (const group of GROUP_ORDER) {
    const option = el("option", null, GROUP_LABELS[group].toLowerCase());
    option.value = group; category.append(option);
  }
  const send = el("button", "recommendation-send", "send");
  send.type = "submit";
  const status = el("p", "recommendation-status");
  status.setAttribute("role", "status");
  form.append(author, title, category, send, status);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const a = author.value.trim(), t = title.value.trim();
    if (!GROUP_ORDER.includes(category.value) || (!a && !t)) {
      status.textContent = "choose a category and enter an author or title";
      return;
    }
    send.disabled = true;
    status.textContent = "sending…";
    try {
      // Existing inbox requires a nonempty title; author-only suggestions use
      // the author as the display title, with the original author in notes.
      const response = await fetch(REST + "/media_suggestions", {
        method: "POST",
        headers: { ...WRITE_HEADERS, Prefer: "return=minimal" },
        body: JSON.stringify({ media_type: suggestionTypes[category.value], title: t || a,
          notes: ["category: " + GROUP_LABELS[category.value].toLowerCase(), a ? "author: " + a + (t ? "" : " (author-only recommendation)") : ""].filter(Boolean).join("\n") })
      });
      if (!response.ok) throw new Error("submission failed");
      form.reset();
      status.textContent = "sent — thank you!";
    } catch {
      status.textContent = "could not send; please try again";
    } finally {
      send.disabled = false;
    }
  });
  disclosure.append(form);
  section.append(disclosure);
  recommendationCell = section;
  return section;
}

// Move the sidebar to the bottom of the archive only on mobile.
const mobileWall = window.matchMedia("(max-width: 640px)");
const wallPanel = document.getElementById("streamPanel");
const wallPage = document.querySelector(".media-page");
function placeMobileWall() {
  if (!wallPanel || !wallPage) return;
  if (mobileWall.matches) {
    if (indexScroll.lastElementChild !== wallPanel) indexScroll.append(wallPanel);
    wallPanel.style.gridRowEnd = "";
  } else if (wallPanel.parentElement !== wallPage) {
    wallPage.append(wallPanel);
  }
}
mobileWall.addEventListener("change", placeMobileWall);

function renderIndex(items) {
  const focused = recommendationCell?.contains(document.activeElement) ? document.activeElement : null;
  indexMasonryObserver.disconnect();
  if (wallPanel?.parentElement === indexScroll) wallPage.append(wallPanel);
  indexScroll.replaceChildren();

  const currentSection = el("section", "media-type-section current-section");
  currentSection.append(el("h2", "media-type-heading", "currently"));
  if (LIVE_LISTENING) currentSection.append(nowPlayingNode());
  const current = currentItems();
  for (const item of current) currentSection.append(createCurrentEntry(item));
  if (!LIVE_LISTENING && !current.length) currentSection.append(el("p", "empty-msg", "nothing here yet"));
  indexScroll.append(currentSection);

  const favorites = groupedByMedium("recommend");
  const reviewed = groupedByMedium("reviewed");
  const groups = GROUP_ORDER;
  for (const group of groups) {
    const section = el("section", "media-type-section");
    section.append(el("h2", "media-type-heading", (GROUP_LABELS[group] || group).toLowerCase()));

    const favoriteItems = favorites.get(group) || [];
    if (favoriteItems.length) {
      section.append(el("h3", "subsection-heading", "favorites"));
      for (const value of favoriteItems) section.append(createEntry(value.item));
    }

    const reviewedItems = reviewed.get(group) || [];
    section.append(el("h3", "subsection-heading", "reviewed recently"));
    for (const value of reviewedItems) section.append(createEntry(value.item));
    indexScroll.append(section);
  }
  indexScroll.append(buildRecommendationCell());
  placeMobileWall();
  if (focused) focused.focus({ preventScroll: true });
  for (const section of indexScroll.children) {
    if (section === wallPanel) continue;
    sizeIndexSection(section);
    indexMasonryObserver.observe(section);
  }
}

// ---------------- gallery rendering + masonry ----------------
let galleryNodes = new Map(); // id -> button
let galleryItemOrder = []; // ids
let masonryTimer = null;

function colCount(width) {
  if (width >= 1100) return 7;
  if (width >= 700) return 6;
  if (width >= 400) return 5;
  return 3;
}

function createGalleryItem(item) {
  const btn = el("button", "gallery-item");
  btn.type = "button";
  btn.dataset.id = item.id;
  btn.setAttribute("aria-label", item.title);
  btn.setAttribute("aria-pressed", String(state.selectedMediaId === item.id));
  btn.dataset.selected = String(state.selectedMediaId === item.id);
  btn.addEventListener("click", () => selectFromGallery(item.id));

  // cover image
  const img = document.createElement("img");
  img.className = "cover-image";
  img.alt = item.title;
  img.loading = "lazy";
  img.decoding = "async";
  img.addEventListener("load", () => {
    // update aspect ratio and schedule recompute
    if (img.naturalWidth && img.naturalHeight) {
      aspectRatios.set(item.id, img.naturalWidth / img.naturalHeight);
      scheduleMasonry();
    }
  });
  img.addEventListener("error", () => {
    btn.remove();
    galleryNodes.delete(item.id);
    galleryItemOrder = galleryItemOrder.filter((id) => id !== item.id);
    scheduleMasonry();
  });
  btn.append(img);

  // resolve cover async; items without cover art are removed from the gallery wall
  resolveCover(item).then((url) => {
    if (!url) {
      btn.remove();
      galleryNodes.delete(item.id);
      galleryItemOrder = galleryItemOrder.filter((id) => id !== item.id);
      scheduleMasonry();
      return;
    }
    if (img.isConnected) img.src = url;
  });

  return btn;
}

const aspectRatios = new Map(); // id -> ratio

function scheduleMasonry() {
  if (!COVER_ART_ENABLED || masonryTimer) return;
  masonryTimer = setTimeout(() => {
    masonryTimer = null;
    doMasonry();
  }, 80);
}

function doMasonry() {
  const container = galleryScroll;
  const width = container.clientWidth;
  const cols = colCount(width);
  const contentWidth = Math.max(0, width - 40);
  const colWidth = cols > 0 ? (contentWidth - (cols - 1) * 16) / cols : contentWidth;
  // ensure column containers
  let columnsWrap = container.querySelector(".gallery-columns");
  if (!columnsWrap || columnsWrap.dataset.cols !== String(cols)) {
    columnsWrap = el("div", "gallery-columns");
    columnsWrap.dataset.cols = String(cols);
    container.replaceChildren(columnsWrap);
    for (let i = 0; i < cols; i++) {
      const c = el("div", "gallery-col");
      columnsWrap.append(c);
    }
  }
  const colEls = [...columnsWrap.querySelectorAll(".gallery-col")];
  colEls.forEach((c) => c.replaceChildren());
  const heights = new Array(cols).fill(0);
  for (const id of galleryItemOrder) {
    const node = galleryNodes.get(id);
    if (!node) continue;
    const ratio = aspectRatios.get(id) || 2 / 3;
    const imgHeight = colWidth > 0 ? colWidth / ratio : 0;
    let target = 0;
    for (let i = 1; i < cols; i++) {
      if (heights[i] < heights[target]) target = i;
    }
    colEls[target].append(node);
    heights[target] += imgHeight + 16;
  }
  if (!galleryItemOrder.length) {
    const msg = el("p", "empty-msg", "No works found.");
    container.replaceChildren(msg);
  }
  // clear any leftover grid placement styles
  galleryNodes.forEach((node) => {
    node.style.gridRow = "";
    node.style.gridColumn = "";
  });
}

let filteredCache = [];

function renderGallery(items) {
  filteredCache = items;
  if (!COVER_ART_ENABLED) {
    // Keep the gallery code intact; clear this node so renderShelf can fill it.
    galleryNodes = new Map();
    galleryItemOrder = [];
    galleryScroll.replaceChildren();
    return;
  }
  galleryNodes = new Map();
  galleryItemOrder = items.map((i) => i.id);
  // create nodes
  const nodes = new Map();
  for (const item of items) {
    nodes.set(item.id, createGalleryItem(item));
  }
  galleryNodes = nodes;
  // reset aspect ratios for new items? keep existing
  if (!items.length) {
    galleryScroll.replaceChildren(el("p", "empty-msg", "No works found."));
    return;
  }
  doMasonry();
}

function renderShelf() {
  galleryScroll.replaceChildren();
  if (!state.articles.length) {
    galleryScroll.append(el("p", "empty-msg", "Nothing on the shelf yet."));
    return;
  }
  for (const article of state.articles) {
    const row = el("div", "shelf-item");
    const line = el("div", "shelf-line");
    const label = article.title || article.url;
    if (isHttpUrl(article.url)) {
      const link = el("a", "shelf-title", label);
      link.href = article.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      line.append(link);
    } else {
      line.append(el("span", "shelf-title", label));
    }
    if (article.source) {
      line.append(el("span", "shelf-meta", article.source));
    }
    row.append(line);
    galleryScroll.append(row);
  }
}

function renderStream() {
  const stream = document.getElementById("streamEntries");
  if (!stream) return;
  const query = state.query.trim().toLowerCase();
  const seen = new Set();
  const publicationCounts = new Map();
  const feedItems = state.items.filter(item => item.source === "feed" && effectiveList(item) !== "recommend");
  const latestPodcasts = new Map();
  for (const item of feedItems) {
    if (item.mediaType !== "podcast") continue;
    const key = (item.creator || item.tags?.[0] || item.id).trim().toLowerCase();
    const previous = latestPodcasts.get(key);
    const published = Date.parse(item.publishedAt || item.consumed || "") || 0;
    const previousPublished = previous ? Date.parse(previous.publishedAt || previous.consumed || "") || 0 : -Infinity;
    if (!previous || published > previousPublished) latestPodcasts.set(key, item);
  }
  const latestIds = new Set([...latestPodcasts.values()].map(item => item.id));
  const podcastSources = new Set(feedItems.filter(item => item.mediaType === "podcast").map(item => item.creator.trim().toLowerCase()).filter(Boolean));
  const articles = state.articles.filter(article => !podcastSources.has((article.source || "").trim().toLowerCase())).concat(feedItems
    .filter(item => item.mediaType !== "podcast" || latestIds.has(item.id))
    .map(item => ({ id: item.id, title: item.title, source: item.creator, url: item.url })));
  const visible = [];
  for (const article of articles) {
    if (state.dismissed.has(article.id) || !matchesArticle(article, query) || isPromotionalTitle(article.title)) continue;
    const key = article.url || article.title;
    if (seen.has(key)) continue;
    const publication = (article.source || "unknown").trim().toLowerCase().replace(/^the\s+/, "").replace(/\s+/g, " ");
    const count = publicationCounts.get(publication) || 0;
    if (count >= 3) continue;
    seen.add(key);
    publicationCounts.set(publication, count + 1);
    visible.push(article);
  }
  const signature = JSON.stringify(visible.map(a => [a.id, a.title, a.source, a.url]));
  if (stream.dataset.signature === signature) return;
  stream.dataset.signature = signature;
  const list = el("div", "stream-ticker-list");
  for (const article of visible) {
    const url = isHttpUrl(article.url) && !/^https?:\/\/(?:www\.)?removepaywall\.com(?:\/|$)/i.test(article.url)
      ? "https://removepaywall.com/" + article.url
      : article.url;
    list.append(createArticleItem({ ...article, url }));
  }
  if (!visible.length) list.append(el("p", "empty-msg", "nothing here yet"));
  stream.replaceChildren(list);
  stream.scrollTop = 0;
}

// Keep the source list intact and use a non-tabbable visual repeat for a seamless loop.
function setupStreamTicker(entries) {
  const pause = document.getElementById("streamPause");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const mobile = window.matchMedia("(max-width: 640px)");
  let manualPause = false, hovered = false, last = 0, carry = 0;
  let list = null, clone = null;
  entries.addEventListener("pointerenter", () => { hovered = true; });
  entries.addEventListener("pointerleave", () => { hovered = false; });
  if (pause) pause.addEventListener("click", () => {
    manualPause = !manualPause;
    pause.textContent = manualPause ? "play" : "pause";
    pause.setAttribute("aria-pressed", String(manualPause));
  });
  function tick(now) {
    const dt = last ? Math.min(now - last, 50) : 0;
    last = now;
    const original = entries.querySelector(".stream-ticker-list:not(.stream-ticker-copy)");
    if (original !== list) {
      list = original;
      clone = null;
      carry = 0;
    }
    const height = list ? list.offsetHeight : 0;
    const enabled = !entries.hidden && !reduced.matches && !mobile.matches &&
      entries.clientHeight > 0 && height > entries.clientHeight + 1;
    if (pause) pause.hidden = !enabled;
    if (enabled && !clone) {
      clone = list.cloneNode(true);
      clone.classList.add("stream-ticker-copy");
      clone.setAttribute("aria-hidden", "true");
      clone.querySelectorAll("a, button, input, [tabindex]").forEach(node => node.tabIndex = -1);
      entries.append(clone);
    } else if (!enabled && clone) {
      if (height && entries.scrollTop >= height) entries.scrollTop %= height;
      clone.remove();
      clone = null;
      carry = 0;
    }
    if (enabled && !manualPause && !hovered && !entries.matches(":focus-within") && !document.hidden) {
      // Slow upward drift; fractional pixels accumulate for smooth motion.
      carry += dt * 0.022;
      const step = Math.floor(carry);
      if (step) {
        carry -= step;
        entries.scrollTop = (entries.scrollTop + step) % height;
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function setupStream() {
  const panel = document.getElementById("streamPanel");
  const entries = document.getElementById("streamEntries");
  const page = document.querySelector(".media-page");
  if (!panel || !entries || !page) return;
  const tabs = [...panel.querySelectorAll(".wall-tab")];
  let active = "consumptionPanel";
  try {
    const saved = localStorage.getItem("media:wall:active");
    if (saved === "" || tabs.some(tab => tab.getAttribute("aria-controls") === saved)) active = saved;
    else if (localStorage.getItem("media:stream:collapsed") === "true") active = "";
  } catch {}
  function apply() {
    const collapsed = !active;
    panel.classList.toggle("is-collapsed", collapsed);
    page.classList.toggle("stream-collapsed", collapsed);
    for (const tab of tabs) {
      const id = tab.getAttribute("aria-controls");
      const open = active === id;
      const pane = document.getElementById(id);
      if (pane) pane.hidden = !open;
      tab.setAttribute("aria-expanded", String(open));
      tab.querySelector(".wall-sign").textContent = open ? "−" : "+";
    }
    entries.hidden = active !== "consumptionPanel";
  }
  for (const tab of tabs) tab.addEventListener("click", () => {
    const id = tab.getAttribute("aria-controls");
    active = active === id ? "" : id;
    apply();
    try { localStorage.setItem("media:wall:active", active); } catch {}
  });
  apply();
  setupStreamTicker(entries);
}

function renderAll() {
  const items = filteredItems();
  filteredCache = items;
  const ids = new Set(state.items.concat(state.suggestions || []).map((i) => i.id));
  if (state.selectedMediaId && !ids.has(state.selectedMediaId)) state.selectedMediaId = null;

  renderIndex(items);
  renderStream();
  if (COVER_ART_ENABLED) renderGallery(items);
  applySelectionStyles();
}

// ---------------- selection ----------------
function applySelectionStyles() {
  // index entries
  indexScroll.querySelectorAll(".media-entry").forEach((entry) => {
    const id = entry.dataset.id;
    const sel = id === state.selectedMediaId;
    entry.dataset.selected = String(sel);
    const titleBtn = entry.querySelector(".media-title");
    if (titleBtn && titleBtn.tagName === "BUTTON") titleBtn.setAttribute("aria-pressed", String(sel));
  });
  // gallery items
  if (COVER_ART_ENABLED) {
    galleryScroll.querySelectorAll(".gallery-item").forEach((g) => {
      const id = g.dataset.id;
      const sel = id === state.selectedMediaId;
      g.dataset.selected = String(sel);
      g.setAttribute("aria-pressed", String(sel));
    });
  }
}

function isReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function scrollIfNeeded(container, targetTop, offset) {
  // targetTop: element's top relative to container content
  const viewTop = container.scrollTop;
  const viewBottom = viewTop + container.clientHeight;
  const elTop = targetTop;
  const elBottom = targetTop + 0; // for title target we just need title visible; use entry
  // We'll handle per caller with element rects
}

function completelyVisible(container, el) {
  const cRect = container.getBoundingClientRect();
  const eRect = el.getBoundingClientRect();
  return eRect.top >= cRect.top && eRect.bottom <= cRect.bottom;
}

function selectFromIndex(id) {
  state.selectedMediaId = id;
  applySelectionStyles();
  // gallery scroll (retained for cover art; unreachable while disabled)
  if (COVER_ART_ENABLED) {
    const gItem = galleryScroll.querySelector(`.gallery-item[data-id="${CSS.escape(id)}"]`);
    if (gItem && !completelyVisible(galleryScroll, gItem)) {
      const top = gItem.getBoundingClientRect().top - galleryScroll.getBoundingClientRect().top + galleryScroll.scrollTop;
      galleryScroll.scrollTo({ top: top - 20, behavior: isReducedMotion() ? "auto" : "smooth" });
    }
  }
}

function selectFromGallery(id) {
  state.selectedMediaId = id;
  applySelectionStyles();
  // index scroll: target entry title
  const entry = indexScroll.querySelector(`.media-entry[data-id="${CSS.escape(id)}"]`);
  if (entry) {
    const title = entry.querySelector(".media-title");
    const target = title || entry;
    if (!completelyVisible(indexScroll, target)) {
      const top = target.getBoundingClientRect().top - indexScroll.getBoundingClientRect().top + indexScroll.scrollTop;
      indexScroll.scrollTo({ top: top - 16, behavior: isReducedMotion() ? "auto" : "smooth" });
    }
  }
}

// ---------------- theme ----------------
function applyTheme(dark) {
  if (dark) document.documentElement.setAttribute("data-theme", "dark");
  else document.documentElement.removeAttribute("data-theme");
  if (themeToggle) {
    themeToggle.textContent = dark ? "light" : "dark";
    themeToggle.setAttribute("aria-pressed", String(dark));
  }
}
function setupTheme() {
  applyTheme(document.documentElement.getAttribute("data-theme") === "dark");
  if (!themeToggle) return;
  themeToggle.addEventListener("click", () => {
    const dark = document.documentElement.getAttribute("data-theme") !== "dark";
    applyTheme(dark);
    try { localStorage.setItem(THEME_KEY, dark ? "dark" : "light"); } catch {}
  });
}

// ---------------- auth (preserved) ----------------
let authDialog = null, authForm = null, authEmail = null, authPassword = null, authError = null, authSubmit = null;
function buildAuthDialog() {
  authDialog = el("dialog", "auth-dialog");
  authDialog.setAttribute("aria-label", "Sign in");
  authForm = el("form", "auth-form");
  authEmail = document.createElement("input"); authEmail.className = "auth-input"; authEmail.type = "email"; authEmail.autocomplete = "username"; authEmail.required = true;
  authPassword = document.createElement("input"); authPassword.className = "auth-input"; authPassword.type = "password"; authPassword.autocomplete = "current-password"; authPassword.required = true;
  authError = el("p", "auth-error", "");
  const cancel = el("button", "auth-cancel", "cancel"); cancel.type = "button";
  cancel.addEventListener("click", () => authDialog.close());
  authSubmit = el("button", "auth-submit", "sign in"); authSubmit.type = "submit";
  const row = el("div", "auth-row"); row.append(cancel, authSubmit);
  authForm.append(el("p", "auth-title", "sign in"),
    buildField("email", authEmail, "auth-field", "auth-label"),
    buildField("password", authPassword, "auth-field", "auth-label"),
    authError, row);
  authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    authError.textContent = "";
    authSubmit.disabled = true; authSubmit.textContent = "\u2026";
    try {
      state.session = await signIn(authEmail.value.trim(), authPassword.value);
      authDialog.close(); authForm.reset();
      state.suggestions = await loadSuggestions(state.session.accessToken);
      buildAuth(); renderAll();
    } catch (err) { authError.textContent = err.message; }
    finally { authSubmit.disabled = false; authSubmit.textContent = "sign in"; }
  });
  authDialog.append(authForm);
  document.body.append(authDialog);
}
function buildField(labelText, control, fieldClass = "suggest-field", labelClass = "suggest-label") {
  const label = el("label", fieldClass);
  label.append(el("span", labelClass, labelText), control);
  return label;
}
function buildAuth() {
  if (!authEl) return;
  authEl.replaceChildren();
  if (state.session) {
    authEl.append(el("span", "auth-email", state.session.email || "signed in"));
    const add = el("button", "auth-btn", "+ new"); add.type = "button";
    add.addEventListener("click", () => openEditor(null));
    const out = el("button", "auth-btn", "sign out"); out.type = "button";
    out.addEventListener("click", async () => {
      await signOut(); state.session = null; state.suggestions = [];
      buildAuth(); renderAll();
    });
    authEl.append(add, out);
  } else {
    const signin = el("button", "auth-btn", "sign in"); signin.type = "button";
    signin.addEventListener("click", () => { authError.textContent = ""; authDialog.showModal(); authEmail.focus(); });
    authEl.append(signin);
  }
}

// ---------------- editor (preserved) ----------------
let editorDialog = null, editorForm = null, editorError = null, editorTitleEl = null, editorSubmit = null, editorDelete = null, editorFields = null, editorEditing = null;
function buildEditor() {
  editorDialog = el("dialog", "editor-dialog");
  editorDialog.setAttribute("aria-label", "Edit entry");
  editorForm = el("form", "editor-form");
  const makeInput = (ph, type, req) => { const n = document.createElement("input"); n.className = "editor-input"; n.type = type || "text"; if (ph) n.placeholder = ph; if (req) n.required = true; return n; };
  const makeSelect = (entries) => { const n = document.createElement("select"); n.className = "editor-input"; for (const [v, l] of entries) { const o = document.createElement("option"); o.value = v; o.textContent = l; n.append(o); } return n; };
  const makeTextarea = (ph) => { const n = document.createElement("textarea"); n.className = "editor-input"; n.rows = 3; if (ph) n.placeholder = ph; return n; };
  const mediaType = makeSelect(MEDIA_TYPES.map((t) => [t, TYPE_LABELS[t]]));
  const title = makeInput("title", "text", true);
  const creator = makeInput("creator");
  const year = makeInput("year", "number");
  const status = makeSelect([["finished", "consumed"], ["in-progress", "in progress"], ["backlog", "on the list"]]);
  const consumed = makeInput("", "date");
  const url = makeInput("url", "url");
  const tags = makeInput("tags (comma separated)");
  const notes = makeTextarea("notes");
  const list = makeSelect(LISTS.map((id) => [id, LIST_LABELS[id]]));
  const topic = makeInput("e.g. cold war");
  const spotlight = document.createElement("input"); spotlight.type = "checkbox";
  editorFields = { mediaType, title, creator, year, status, consumed, url, tags, notes, list, topic, spotlight };
  for (const [name, control] of Object.entries(editorFields)) control.name = name;
  const grid = el("div", "editor-grid");
  grid.append(
    buildField("category", mediaType, "editor-field", "editor-label"),
    buildField("status", status, "editor-field", "editor-label"),
    buildField("title", title, "editor-field editor-span", "editor-label"),
    buildField("creator", creator, "editor-field", "editor-label"),
    buildField("year", year, "editor-field", "editor-label"),
    buildField("consumed", consumed, "editor-field", "editor-label"),
    buildField("list", list, "editor-field", "editor-label"),
    buildField("topic", topic, "editor-field", "editor-label"),
    buildField("url", url, "editor-field editor-span", "editor-label"),
    buildField("tags", tags, "editor-field editor-span", "editor-label"),
    buildField("notes", notes, "editor-field editor-span", "editor-label")
  );
  const check = el("label", "editor-check"); check.append(spotlight, el("span", null, "spotlight (pin to top)"));
  editorError = el("p", "editor-error", "");
  editorTitleEl = el("p", "editor-title", "new entry");
  const cancel = el("button", "editor-cancel", "cancel"); cancel.type = "button";
  cancel.addEventListener("click", () => editorDialog.close());
  editorDelete = el("button", "editor-delete hidden", "delete"); editorDelete.type = "button";
  editorDelete.addEventListener("click", () => deleteEntryPrompt(editorEditing));
  editorSubmit = el("button", "editor-submit", "add"); editorSubmit.type = "submit";
  const row = el("div", "editor-row"); row.append(editorDelete, cancel, editorSubmit);
  editorForm.append(editorTitleEl, grid, check, editorError, row);
  editorForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    editorError.textContent = "";
    const raw = {
      id: editorEditing ? editorEditing.id : genId(),
      mediaType: editorFields.mediaType.value,
      title: editorFields.title.value.trim(),
      creator: editorFields.creator.value.trim(),
      year: editorFields.year.value ? Number(editorFields.year.value) : null,
      status: editorFields.status.value,
      consumed: editorFields.consumed.value || null,
      url: editorFields.url.value.trim(),
      tags: editorFields.tags.value.split(",").map((s) => s.trim()).filter(Boolean),
      notes: editorFields.notes.value.trim(),
      spotlight: editorFields.spotlight.checked,
      list: editorFields.list.value,
      topic: editorFields.topic.value.trim(),
      source: editorEditing ? editorEditing.source : "manual"
    };
    let item;
    try { item = normalizeItem(raw); }
    catch (err) { editorError.textContent = err.message; return; }
    const session = await getSession();
    if (!session) { editorError.textContent = "session expired \u2014 sign in again"; return; }
    editorSubmit.disabled = true;
    try { await saveEntry(item, session.accessToken); }
    catch (err) { editorError.textContent = err.message; editorSubmit.disabled = false; return; }
    editorSubmit.disabled = false;
    const index = state.items.findIndex((x) => x.id === item.id);
    if (index >= 0) state.items[index] = item;
    else state.items.unshift(item);
    editorDialog.close();
    renderAll();
  });
  editorDialog.append(editorForm);
  document.body.append(editorDialog);
}
function genId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function openEditor(item) {
  editorEditing = item || null;
  editorError.textContent = "";
  const f = editorFields;
  f.mediaType.value = item ? item.mediaType : "non-fiction";
  f.title.value = item ? item.title : "";
  f.creator.value = item ? item.creator : "";
  f.year.value = item && item.year ? item.year : "";
  f.status.value = item ? item.status : "finished";
  f.consumed.value = item && item.consumed ? item.consumed : "";
  f.url.value = item ? item.url : "";
  f.tags.value = item ? item.tags.join(", ") : "";
  f.notes.value = item ? item.notes : "";
  f.spotlight.checked = item ? item.spotlight : false;
  f.list.value = item ? item.list : "recommend";
  f.topic.value = item ? item.topic || "" : "";
  editorDelete.classList.toggle("hidden", !item);
  editorTitleEl.textContent = item ? "edit entry" : "new entry";
  editorSubmit.textContent = item ? "save" : "add";
  editorDialog.showModal();
  f.title.focus();
}
async function deleteEntryPrompt(item) {
  if (!item) return;
  if (!window.confirm(`delete \u201C${item.title}\u201D?`)) return;
  const session = await getSession();
  if (!session) { window.alert("session expired \u2014 sign in again"); return; }
  try { await deleteEntry(item.id, session.accessToken); }
  catch (err) { window.alert(err.message); return; }
  state.items = state.items.filter((x) => x.id !== item.id);
  state.dismissed.delete(item.id);
  state.promoted.delete(item.id);
  if (editorDialog.open) editorDialog.close();
  renderAll();
}

// help dialog
let helpDialog = null;
function buildHelpDialog() {
  helpDialog = el("dialog", "help-dialog");
  helpDialog.setAttribute("aria-label", "What is this?");
  const body = el("div", "help-body");
  body.append(el("p", "auth-title", "what is this?"), el("p", null, "my commonplace book \u2014 a running catalogue of the fiction, non-fiction, short fiction, short non-fiction, films, music, and podcasts i've consumed, plus the things i still want to get to."));
  const close = el("button", "help-close", "close"); close.type = "button";
  close.addEventListener("click", () => helpDialog.close());
  body.append(close);
  helpDialog.append(body);
  document.body.append(helpDialog);
}
function setupHelp() {
  if (!helpToggle) return;
  buildHelpDialog();
  helpToggle.addEventListener("click", () => helpDialog.showModal());
}

async function refreshNowPlaying() {
  if (!LIVE_LISTENING) return;
  state.nowPlaying = await loadNowPlaying();
  renderAll();
}

// ---------------- init ----------------
if (searchInput) {
  searchInput.addEventListener("input", () => {
    state.query = searchInput.value;
    renderAll();
  });
}

window.addEventListener("resize", () => {
  // recompute masonry if width changed (retained for cover art)
  scheduleMasonry();
});

setupTheme();
setupStream();
setupHelp();
buildAuthDialog();
buildEditor();
buildAuth();

state.dismissed = new Set(readDismissed());
state.promoted = new Set(readPromoted());

if (LIVE_LISTENING) {
  refreshNowPlaying();
  setInterval(refreshNowPlaying, 30_000);
}

getSession().then(async (session) => {
  state.session = session;
  buildAuth();
  if (session) state.suggestions = await loadSuggestions(session.accessToken);
  renderAll();
});

Promise.all([loadEntries(), loadFeeds(), loadMarks(), loadArticles()])
  .then(([entries, feeds, marks, articles]) => {
    state.items = [...entries, ...feeds];
    state.articles = articles;
    if (marks) {
      state.dismissed = new Set(marks.filter((m) => m.dismissed).map((m) => m.item_id));
      state.promoted = new Set(marks.filter((m) => m.promoted).map((m) => m.item_id));
      persistDismissed();
      persistPromoted();
    }
    renderAll();
  })
  .catch((error) => {
    console.error(error);
    indexScroll.replaceChildren();
    indexScroll.append(el("p", "notice", error.message));
  });