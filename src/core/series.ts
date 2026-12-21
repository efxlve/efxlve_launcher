/**
 * Game series detection shared by the library and its collections rail.
 *
 * IGDB collections are the primary source (collections first, then franchises).
 * A player's custom sort title overrides them, and the title heuristic
 * (shared franchise prefix, trailing "… of (the) X") covers games IGDB has not
 * described yet. Everything here is pure so the grouping rules stay testable
 * without the renderer or Tauri.
 */

export const SERIES_ID_PREFIX = "series:";

/** Virtual collection id for a series row in the library filter. */
export function seriesCollectionId(slug: string): string {
  return `${SERIES_ID_PREFIX}${slug}`;
}

export function isSeriesCollectionId(id: string | null | undefined): id is string {
  return !!id && id.startsWith(SERIES_ID_PREFIX);
}

/** The series slug behind a virtual collection id, or empty for any other id. */
export function seriesKeyFromCollectionId(id: string | null | undefined): string {
  return isSeriesCollectionId(id) ? id.slice(SERIES_ID_PREFIX.length) : "";
}

/* ---------- Title keys and franchise-prefix heuristic ---------- */

const ROMAN_TO_ARABIC: Record<string, string> = {
  XX: "20",
  XIX: "19",
  XVIII: "18",
  XVII: "17",
  XVI: "16",
  XV: "15",
  XIV: "14",
  XIII: "13",
  XII: "12",
  XI: "11",
  X: "10",
  IX: "9",
  VIII: "8",
  VII: "7",
  VI: "6",
  V: "5",
  IV: "4",
  III: "3",
  II: "2",
  I: "1",
};

const SERIES_MARKER_RE = /\b(?:part|episode|act|chapter|vol|volume|book|season)\s+$/i;
const PRONOUN_PREFIX_RE =
  /\b(?:am|was|were|if|as|than|and|or|nor|but|before|after|until|when|while|where|who|what|why|how)\s+$/i;

/** Title key: trademark marks out, standalone Roman numerals folded safely to Arabic ones. */
export function titleSortKey(title: string): string {
  const normalized = title.normalize("NFKC").replace(/[™®©]/g, "");
  return normalized
    .replace(
      /\b(XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)\b/g,
      (match, _roman: string, offset: number, full: string) => {
        if (offset === 0) return match;
        const before = full.slice(0, offset);
        const after = full.slice(offset + match.length);
        // Keep hyphenated tokens such as "X-Wing" or "V-Rally" intact.
        if (/^-[\p{L}]/u.test(after)) return match;
        if (match === "I") {
          if (SERIES_MARKER_RE.test(before)) return "1";
          if (/^\s*(?:[:\-–—(]|$)/.test(after) && !PRONOUN_PREFIX_RE.test(before)) return "1";
          return match;
        }
        return ROMAN_TO_ARABIC[match] ?? match;
      },
    )
    .replace(/\s+/g, " ")
    .trim();
}

const LEADING_ARTICLES = new Set(["the", "a", "an"]);
const SERIES_CONNECTORS = new Set(["of", "the", "and", "in", "to", "for", "on", "at", "from", "vs"]);

/** English-style case folding that never maps `I` to Turkish dotless `ı`. */
function lowerWord(value: string): string {
  return value.replace(/\u0130/g, "I").replace(/\u0131/g, "i").toLowerCase();
}

/** Lowercase words for the series heuristic, apostrophes joined so "Assassin's" stays one word. */
export function seriesWordTokens(title: string): string[] {
  const clean = lowerWord(titleSortKey(title))
    .replace(/['’ʼ`]/g, "")
    .replace(/^(?:tom clancys|sid meiers)\s+/i, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!clean) return [];
  const raw = clean.split(/\s+/);
  while (raw.length > 1 && LEADING_ARTICLES.has(raw[0])) {
    raw.shift();
  }
  return raw;
}

/**
 * Franchise prefix: up to two substantive words (bridging connector prepositions
 * like "Call of Duty" or "God of War"), stopping before numeric sequel tokens.
 */
export function seriesPrefixOfTitle(title: string): string {
  const words = seriesWordTokens(title);
  if (words.length === 0) return "";
  const out: string[] = [];
  let substantive = 0;
  for (const word of words) {
    if (out.length > 0 && /^\d+$/.test(word)) break;
    out.push(word);
    if (!SERIES_CONNECTORS.has(word)) {
      substantive++;
      if (substantive >= 2) break;
    }
  }
  while (out.length > 1 && SERIES_CONNECTORS.has(out[out.length - 1])) {
    out.pop();
  }
  return out.join(" ");
}

/** Extracts trailing "<X> of (the) <Series>" candidate ("Rise of the Tomb Raider" -> "tomb raider"). */
export function trailingOfSeriesName(title: string): string {
  const words = seriesWordTokens(title);
  if (words.length < 3) return "";
  for (let i = 1; i < words.length - 1; i++) {
    if (words[i] !== "of" && words[i] !== "from") continue;
    let start = i + 1;
    if (words[start] === "the" && start + 1 < words.length) start++;
    const tail = words.slice(start);
    if (tail.length === 0 || /^\d+$/.test(tail[0])) continue;
    const candidate = seriesPrefixOfTitle(tail.join(" "));
    if (candidate && (tail.length >= 2 || candidate.length >= 6)) {
      return candidate;
    }
  }
  return "";
}

/* ---------- Series grouping ---------- */

const MINOR_WORDS = new Set(["of", "the", "and", "in", "to", "for", "on", "at", "from", "vs", "a", "an", "or"]);

/** Display name for a heuristic/custom prefix: "call of duty" -> "Call of Duty". */
export function seriesTitleCase(prefix: string): string {
  return prefix
    .split(/\s+/)
    .filter(Boolean)
    .map((word, index) => {
      const lower = lowerWord(word);
      if (index > 0 && MINOR_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

/** Id-safe series key: "Yakuza: Like a Dragon" -> "yakuza-like-a-dragon". */
export function seriesSlug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

export interface SeriesEntry {
  appName: string;
  title: string;
  /** IGDB series names: collections first, then franchises. */
  series?: readonly string[] | null;
  /** The player's custom sort title, when set. */
  customSort?: string;
  releaseYear?: number | null;
}

export type SeriesSource = "igdb" | "custom" | "heuristic";

export interface SeriesGroup {
  /** Slug of the display name; the virtual collection id appends it to `series:`. */
  key: string;
  name: string;
  /** Where the series identity came from (an IGDB group may absorb heuristic members). */
  source: SeriesSource;
  /** One representative appName per game, ordered by release year then title. */
  games: string[];
}

function containsTokenSequence(words: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > words.length) return false;
  for (let i = 0; i + needle.length <= words.length; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (words[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function firstSeriesName(series: readonly string[] | null | undefined): string {
  for (const raw of series ?? []) {
    const name = typeof raw === "string" ? raw.trim() : "";
    if (name) return name;
  }
  return "";
}

/**
 * Groups library games into series with at least `minGames` owned entries.
 * Priority per game: custom sort name, then IGDB series, then title heuristic.
 * Heuristic members whose prefix fits an IGDB series name ("yakuza", "like a
 * dragon" inside "Yakuza: Like a Dragon") join that IGDB group.
 */
export function groupLibrarySeries(entries: readonly SeriesEntry[], minGames = 2): SeriesGroup[] {
  interface Bucket {
    key: string;
    name: string;
    source: SeriesSource;
    tokens: string[];
    /** First word of a colon/dash-titled IGDB series ("Yakuza" from "Yakuza: Like a Dragon"). */
    brand: string;
    entries: SeriesEntry[];
  }

  const unique = new Map<string, SeriesEntry>();
  for (const entry of entries) {
    if (entry.appName) unique.set(entry.appName, entry);
  }
  const all = [...unique.values()];

  const buckets: Bucket[] = [];
  const byKey = new Map<string, Bucket>();
  const ensureBucket = (name: string, source: SeriesSource): Bucket => {
    const key = seriesSlug(name) || `series-${buckets.length}`;
    let bucket = byKey.get(key);
    if (!bucket) {
      const brandMatch = name.match(/^([\p{L}\p{N}'’]+)\s*[:\-–—]/u);
      const brand = brandMatch ? (seriesWordTokens(brandMatch[1])[0] ?? "") : "";
      bucket = { key, name, source, tokens: seriesWordTokens(name), brand, entries: [] };
      byKey.set(key, bucket);
      buckets.push(bucket);
    }
    return bucket;
  };

  // Register every IGDB series first so custom and heuristic members can be
  // matched into the IGDB bucket instead of creating a near-duplicate group.
  for (const entry of all) {
    const igdb = firstSeriesName(entry.series);
    if (igdb) ensureBucket(igdb, "igdb");
  }
  // No later step creates an IGDB bucket: every IGDB series is registered
  // above, so this filtered list stays valid for every lookup.
  const igdbBuckets = buckets.filter((bucket) => bucket.source === "igdb");
  const matchIgdbBucket = (prefix: string): Bucket | null => {
    if (prefix.replace(/\s+/g, "").length < 3) return null;
    const needle = seriesWordTokens(prefix);
    if (needle.length === 0) return null;
    let best: Bucket | null = null;
    for (const bucket of igdbBuckets) {
      if (!containsTokenSequence(bucket.tokens, needle)) continue;
      if (!best || bucket.tokens.length < best.tokens.length) best = bucket;
    }
    if (best) return best;
    // A colon-titled series ("Yakuza: Like a Dragon") keeps its brand in later
    // entries ("Yakuza Kiwami 2") whose title heuristic reads a longer prefix.
    for (const bucket of igdbBuckets) {
      if (bucket.brand && bucket.brand === needle[0]) return bucket;
    }
    return null;
  };

  const pendingHeuristic: { entry: SeriesEntry; prefix: string }[] = [];

  for (const entry of all) {
    const custom = entry.customSort?.trim() || "";
    if (custom) {
      const prefix = seriesPrefixOfTitle(custom);
      if (prefix) {
        const target = matchIgdbBucket(prefix);
        (target ?? ensureBucket(seriesTitleCase(prefix), "custom")).entries.push(entry);
        continue;
      }
    }
    const igdb = firstSeriesName(entry.series);
    if (igdb) {
      ensureBucket(igdb, "igdb").entries.push(entry);
      continue;
    }
    pendingHeuristic.push({ entry, prefix: seriesPrefixOfTitle(entry.title) });
  }

  // Two-pass title heuristic: a prefix needs another game to establish it, or
  // a trailing "… of (the) X" (Rise/Shadow of the Tomb Raider) to join it.
  const prefixCounts = new Map<string, number>();
  for (const item of pendingHeuristic) {
    if (!item.prefix) continue;
    prefixCounts.set(item.prefix, (prefixCounts.get(item.prefix) ?? 0) + 1);
  }
  for (const item of pendingHeuristic) {
    let prefix = item.prefix;
    const trailing = trailingOfSeriesName(item.entry.title);
    if (trailing && trailing !== prefix && (prefixCounts.get(trailing) ?? 0) >= 1) {
      prefix = trailing;
    }
    if (!prefix) continue;
    // The prefix heuristic rarely finds "Rise of the Tomb Raider", so when the
    // series itself only exists in IGDB data, the trailing name still matches it.
    const target = matchIgdbBucket(prefix) ?? (trailing ? matchIgdbBucket(trailing) : null);
    (target ?? ensureBucket(seriesTitleCase(prefix), "heuristic")).entries.push(item.entry);
  }

  const groups: SeriesGroup[] = [];
  for (const bucket of buckets) {
    if (bucket.entries.length < Math.max(2, minGames)) continue;
    const ordered = [...bucket.entries].sort((a, b) => {
      const yearA = a.releaseYear ?? Number.POSITIVE_INFINITY;
      const yearB = b.releaseYear ?? Number.POSITIVE_INFINITY;
      if (yearA !== yearB) return yearA - yearB;
      return a.title.localeCompare(b.title);
    });
    groups.push({
      key: bucket.key,
      name: bucket.name,
      source: bucket.source,
      games: ordered.map((entry) => entry.appName),
    });
  }
  groups.sort((a, b) => b.games.length - a.games.length || a.name.localeCompare(b.name));
  return groups;
}
