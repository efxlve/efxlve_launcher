/**
 * Contextual Full Screen button hints.
 *
 * The bottom strip only advertises actions that exist on the current screen,
 * so a controller table-style hint never lies about X, bumpers or triggers.
 */

export type CouchHintId =
  | "select"
  | "back"
  | "favorite"
  | "pin"
  | "unpin"
  | "search"
  | "tabs"
  | "stores"
  | "pages"
  | "menu"
  | "guide"
  | "pointer"
  | "scroll";

export interface CouchHintContext {
  view: string;
  fullscreen: boolean;
  /** What the current focus ring sits on, when known. */
  focusedKind?: "game" | "app" | "app-pinned" | "other" | null;
  hasTabs?: boolean;
  embedded?: boolean;
  cloud?: boolean;
}

export function couchHintIds(ctx: CouchHintContext): CouchHintId[] {
  if (!ctx.fullscreen) {
    return ["select", "back", "favorite", "search", "tabs", "menu"];
  }
  if (ctx.view === "store") {
    return ["select", "pointer", "scroll", "back", "stores", "search", "menu"];
  }
  if (ctx.embedded) {
    if (ctx.cloud) return ["guide"];
    return ["select", "pointer", "scroll", "back", "search", "menu"];
  }
  if (ctx.view === "home") {
    return ["select", "search", "pages", "menu"];
  }
  if (ctx.view === "apps") {
    const ids: CouchHintId[] = ["select", "back"];
    if (ctx.focusedKind === "app") ids.push("pin");
    else if (ctx.focusedKind === "app-pinned") ids.push("unpin");
    ids.push("search", "pages", "menu");
    return ids;
  }
  if (ctx.view === "library") {
    return ["select", "back", "favorite", "search", "tabs", "pages", "menu"];
  }
  if (ctx.view === "downloads") {
    return ["select", "back", "pages", "menu"];
  }
  if (ctx.view === "profile" || ctx.view === "settings") {
    const ids: CouchHintId[] = ["select", "back"];
    if (ctx.hasTabs) ids.push("tabs");
    ids.push("pages", "menu");
    return ids;
  }
  return ["select", "back", "pages", "menu"];
}
