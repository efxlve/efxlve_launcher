/**
 * The launcher's back/forward stack, as pure functions.
 *
 * A game page is a drawer over a page, so one entry is a page plus the optional
 * game page covering it. `nav.ts` owns the cursor, the DOM and the view restore;
 * this module only decides what the stack becomes, which keeps the rules testable
 * without a window.
 */

import type { EpicFilter, SettingsSection, View } from "./types";

/** One point the player can return to. */
export interface NavHistoryItem {
  view: View;
  appName?: string | null;
  collectionId?: string | null;
  filter?: EpicFilter;
  settingsSection?: SettingsSection | null;
}

/** Entries plus the cursor: `entries[index]` is the point on screen. */
export interface NavHistory {
  entries: NavHistoryItem[];
  index: number;
}

/** A copy with absent optional fields written as null, so two entries compare. */
function normalized(item: NavHistoryItem): NavHistoryItem {
  return {
    view: item.view,
    appName: item.appName || null,
    collectionId: item.collectionId ?? null,
    filter: item.filter,
    settingsSection: item.settingsSection ?? null,
  };
}

/** True when both describe the same screen: page, open drawer and page options. */
function sameNavEntry(a: NavHistoryItem, b: NavHistoryItem): boolean {
  const left = normalized(a);
  const right = normalized(b);
  return (
    left.view === right.view &&
    left.appName === right.appName &&
    left.collectionId === right.collectionId &&
    (left.filter ?? null) === (right.filter ?? null) &&
    left.settingsSection === right.settingsSection
  );
}

/**
 * The stack after a navigation. Null means the cursor already describes that
 * screen, so nothing was pushed. A real push drops the forward entries.
 */
export function pushNavEntry(stack: NavHistory, item: NavHistoryItem): NavHistory | null {
  const current = stack.entries[stack.index];
  const next = normalized(item);
  if (current && sameNavEntry(current, next)) return null;
  const entries = stack.entries.slice(0, stack.index + 1);
  entries.push(next);
  return { entries, index: entries.length - 1 };
}

/**
 * The stack after the screen at the cursor is replaced in place.
 *
 * Used when an app page is switched off under the reader: replacing keeps Back
 * pointing at the page before the app instead of reopening a page that no
 * longer exists.
 */
export function replaceNavEntry(stack: NavHistory, item: NavHistoryItem): NavHistory {
  const next = normalized(item);
  const entries = stack.entries.slice();
  if (stack.index > 0 && sameNavEntry(entries[stack.index - 1], next)) {
    entries.splice(stack.index, 1);
    return { entries, index: stack.index - 1 };
  }
  entries[stack.index] = next;
  return { entries, index: stack.index };
}

/**
 * The stack after the game page at the cursor closes.
 *
 * The drawer covers a page, so the cursor belongs on that page without a drawer,
 * not one entry back: stepping back landed on the previous game page, which left
 * the next Back doing nothing and the next Forward reopening a closed page.
 */
export function closeNavDrawer(stack: NavHistory): NavHistory {
  const open = stack.entries[stack.index];
  if (!open?.appName) return stack;
  let index = stack.index;
  const page: NavHistoryItem = { ...open, appName: null };
  const entries = stack.entries.slice();
  entries[index] = page;
  // Game pages opened from the same page collapse onto it: only one of them can
  // be the page the player sees now.
  while (index > 0 && entries[index - 1].appName && entries[index - 1].view === page.view) {
    entries.splice(index - 1, 1);
    index -= 1;
  }
  // The page under the drawer is already the previous entry in the common case.
  if (index > 0 && sameNavEntry(entries[index - 1], page)) {
    entries.splice(index, 1);
    index -= 1;
  }
  return { entries, index };
}
