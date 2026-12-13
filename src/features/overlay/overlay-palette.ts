/**
 * Lightweight in-game Quick Command Palette (`Ctrl+K`) for the overlay.
 *
 * One-way dependency: configured by `overlay.ts` through `configureOverlayPalette`
 * so the palette never imports the main shell or launcher state graph.
 */

import { icon, type IconName } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

export interface OverlayPaletteCommand {
  id: string;
  label: string;
  group: string;
  icon: IconName;
  keywords?: string;
  badge?: string;
  run: () => void;
}

interface PaletteDeps {
  commands: () => OverlayPaletteCommand[];
  isGhost: () => boolean;
  onOpen?: () => void;
}

let deps: PaletteDeps | null = null;
let open = false;
let query = "";
let selectedIdx = 0;
let currentList: OverlayPaletteCommand[] = [];
let keyWired = false;

export function configureOverlayPalette(next: PaletteDeps): void {
  deps = next;
  if (!keyWired && typeof document !== "undefined") {
    keyWired = true;
    document.addEventListener("keydown", onPaletteKeydown, true);
  }
}

export function isOverlayPaletteOpen(): boolean {
  return open;
}

/** Case-insensitive fuzzy filter with exact-prefix ranking. */
export function filterOverlayCommands(
  commands: readonly OverlayPaletteCommand[],
  rawQuery: string,
): OverlayPaletteCommand[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [...commands];
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: { cmd: OverlayPaletteCommand; score: number }[] = [];
  for (const cmd of commands) {
    const label = cmd.label.toLowerCase();
    const hay = `${label} ${cmd.group.toLowerCase()} ${(cmd.keywords ?? "").toLowerCase()}`;
    if (!tokens.every((tok) => hay.includes(tok))) continue;
    let score = 0;
    if (label.startsWith(q)) score += 3;
    else if (label.includes(q)) score += 2;
    else score += 1;
    scored.push({ cmd, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.cmd);
}

function paletteEl(): HTMLElement | null {
  return document.getElementById("ov-palette-backdrop");
}

function renderList(): void {
  const listEl = document.getElementById("ov-palette-list");
  if (!listEl) return;
  const all = deps?.commands() ?? [];
  currentList = filterOverlayCommands(all, query).slice(0, 14);
  if (selectedIdx >= currentList.length) selectedIdx = Math.max(0, currentList.length - 1);

  if (currentList.length === 0) {
    listEl.innerHTML = `<div class="ov-palette-empty">${esc(t("overlay.paletteEmpty"))}</div>`;
    return;
  }

  listEl.innerHTML = currentList
    .map(
      (cmd, idx) => `
      <button type="button" class="ov-palette-item${idx === selectedIdx ? " active" : ""}" data-ov-palette-idx="${idx}">
        <span class="ov-palette-item-ic">${icon(cmd.icon, 14)}</span>
        <span class="ov-palette-item-label">${esc(cmd.label)}</span>
        <span class="ov-palette-item-meta">${esc(cmd.badge || cmd.group)}</span>
      </button>`,
    )
    .join("");
  listEl.querySelector(".ov-palette-item.active")?.scrollIntoView({ block: "nearest" });
}

export function openOverlayPalette(): void {
  if (deps?.isGhost()) return;
  const backdrop = paletteEl();
  if (!backdrop) return;
  deps?.onOpen?.();
  open = true;
  query = "";
  selectedIdx = 0;
  backdrop.style.display = "flex";
  const input = document.getElementById("ov-palette-input") as HTMLInputElement | null;
  if (input) {
    input.value = "";
    renderList();
    requestAnimationFrame(() => input.focus());
  } else {
    renderList();
  }
}

export function closeOverlayPalette(): void {
  if (!open) return;
  open = false;
  query = "";
  selectedIdx = 0;
  const backdrop = paletteEl();
  if (backdrop) backdrop.style.display = "none";
}

export function toggleOverlayPalette(): void {
  if (open) closeOverlayPalette();
  else openOverlayPalette();
}

export function handleOverlayPaletteInput(value: string): void {
  query = value;
  selectedIdx = 0;
  renderList();
}

export function runOverlayPaletteIndex(index: number): void {
  const cmd = currentList[index];
  if (!cmd) return;
  closeOverlayPalette();
  cmd.run();
}

function onPaletteKeydown(event: KeyboardEvent): void {
  if (deps?.isGhost()) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    event.stopPropagation();
    toggleOverlayPalette();
    return;
  }
  if (!open) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeOverlayPalette();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    event.stopPropagation();
    if (currentList.length > 0) {
      selectedIdx = (selectedIdx + 1) % currentList.length;
      renderList();
    }
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    event.stopPropagation();
    if (currentList.length > 0) {
      selectedIdx = (selectedIdx - 1 + currentList.length) % currentList.length;
      renderList();
    }
  } else if (event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    runOverlayPaletteIndex(selectedIdx);
  }
}
