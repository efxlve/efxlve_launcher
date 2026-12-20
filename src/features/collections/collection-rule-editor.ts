/**
 * Smart collection rule builder modal.
 *
 * Renders into the shared `#collection-root` slot (which the focus engine
 * already treats as the top overlay). Draft state lives in `S` so the shared
 * close path can reset it. Every control edits the draft in place; the preview
 * shows how many library games match the complete rule set.
 */

import { COLLECTION_ICONS, collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import {
  compileCollectionRules,
  defaultOpForField,
  defaultValuesFor,
  isRuleConditionComplete,
  normalizeCollectionRules,
  ruleOpsForField,
  RULE_FIELDS,
  type CollectionRules,
  type RuleCondition,
  type RuleField,
  type RuleOp,
  type RuleValue,
} from "../../core/collection-rules";
import { collectionRoot } from "../../core/dom";
import { icon } from "../../core/icons";
import { uniqueStoreSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { esc } from "../../core/utils";
import { epicSaveCollection } from "../../epic";
import { t } from "../../i18n";
import { closeCollectionModal, loadEpicCollections } from "./collections-view";
import { summaryMatchesCompiledRules } from "./collection-rule-facts";
import {
  ruleConditionText,
  ruleFieldLabel,
  ruleOpLabel,
  ruleValueLabel,
  ruleValueOptions,
  type RuleValueOption,
} from "./collection-rule-text";

function freshCondition(field: RuleField = "genre"): RuleCondition {
  const op = defaultOpForField(field);
  return { field, op, values: defaultValuesFor(field, op) };
}

function cloneRules(rules: CollectionRules | null | undefined): CollectionRules {
  if (!rules) return { v: 1, all: [freshCondition()] };
  return { v: 1, all: rules.all.map((cond) => ({ field: cond.field, op: cond.op, values: [...cond.values] })) };
}

/** Unselected value chips shown before "Show all"; long lists stay tidy. */
const RULE_CHIP_PREVIEW = 8;
/** Conditions whose value chip list is expanded to every option. */
const expandedChipGroups = new Set<number>();

export function openRuleEditorForNew(prefill?: CollectionRules | null): void {
  expandedChipGroups.clear();
  S.ruleEditorOpen = true;
  S.ruleEditorEditingId = null;
  S.ruleEditorName = "";
  S.ruleEditorMarker = "sparkles";
  const normalized = normalizeCollectionRules(prefill);
  S.ruleEditorRules = normalized ? cloneRules(normalized) : { v: 1, all: [freshCondition()] };
  renderRuleEditor();
  collectionRoot?.querySelector<HTMLInputElement>("#rule-name-input")?.focus();
}

export function openRuleEditorForCollection(colId: string): void {
  const col = S.epicCollections.find((c) => c.id === colId);
  if (!col) return;
  expandedChipGroups.clear();
  S.ruleEditorOpen = true;
  S.ruleEditorEditingId = col.id;
  S.ruleEditorName = col.name;
  S.ruleEditorMarker = isCollectionIcon(col.emoji) ? col.emoji : "sparkles";
  const normalized = normalizeCollectionRules(col.rules);
  S.ruleEditorRules = normalized ? cloneRules(normalized) : { v: 1, all: [freshCondition()] };
  renderRuleEditor();
  collectionRoot?.querySelector<HTMLInputElement>("#rule-name-input")?.focus();
}

function ruleChipsHtml(index: number, cond: RuleCondition, field: RuleField): string {
  const selectedKeys = new Set(cond.values.map((value) => String(value).toLowerCase()));
  const selected: RuleValueOption[] = [];
  const unselected: RuleValueOption[] = [];
  const seen = new Set<string>();
  for (const option of ruleValueOptions(field)) {
    const key = option.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (selectedKeys.has(key)) selected.push(option);
    else unselected.push(option);
  }
  // Keep selected values that the cached option list does not cover visible.
  for (const value of cond.values) {
    const raw = String(value);
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push({ value: raw, label: ruleValueLabel(field, raw) });
  }
  if (selected.length === 0 && unselected.length === 0) {
    return `<span class="rule-hint">${esc(t("col.ruleNoValues"))}</span>`;
  }
  const expanded = expandedChipGroups.has(index);
  const visibleUnselected = expanded ? unselected : unselected.slice(0, RULE_CHIP_PREVIEW);
  const hiddenCount = unselected.length - visibleUnselected.length;
  const chip = (option: RuleValueOption): string => {
    const on = selectedKeys.has(option.value.toLowerCase());
    const count = option.count !== undefined ? ` <span class="rule-chip-count">${option.count}</span>` : "";
    return `<button type="button" class="rule-chip${on ? " is-on" : ""}" data-rule-chip="${index}" data-value="${esc(option.value)}" aria-pressed="${on}">${esc(option.label)}${count}</button>`;
  };
  const more = unselected.length > RULE_CHIP_PREVIEW
    ? `<button type="button" class="rule-chip-more" data-rule-chips-more="${index}" aria-expanded="${expanded}">${icon(expanded ? "chevron-up" : "chevron-down", 12)}<span>${esc(t(expanded ? "drawer.readLess" : "profile.showAll"))}</span>${expanded ? "" : `<span class="rule-chip-more-count tabular-nums">+${hiddenCount}</span>`}</button>`
    : "";
  return `<div class="rule-chips${expanded ? " is-expanded" : ""}" role="group" aria-label="${esc(ruleFieldLabel(field))}">${[...selected, ...visibleUnselected].map(chip).join("")}${more}</div>`;
}

function ruleValueControlHtml(index: number, cond: RuleCondition): string {
  if (cond.field === "installed" || cond.field === "favorite" || cond.field === "update") {
    const current = cond.values[0] !== false;
    return `<select class="settings-select rule-value-select" data-rule-bool="${index}" aria-label="${esc(t("col.ruleValue"))}">
      <option value="true"${current ? " selected" : ""}>${esc(t("col.boolTrue"))}</option>
      <option value="false"${!current ? " selected" : ""}>${esc(t("col.boolFalse"))}</option>
    </select>`;
  }
  if (cond.field === "rating") {
    if (cond.op === "none") return `<span class="rule-hint">${esc(t("col.ruleRatingNoneHint"))}</span>`;
    if (cond.op === "gte" || cond.op === "lt") {
      const raw = cond.values[0];
      const value = raw === undefined || raw === "" ? "" : String(raw);
      return `<input type="number" class="input rule-num" data-rule-rating="${index}" min="1" max="100" step="1" value="${esc(value)}" placeholder="80" aria-label="${esc(t("col.ruleRatingValue"))}" /><span class="rule-unit">/ 100</span>`;
    }
    return ruleChipsHtml(index, cond, "rating");
  }
  if (cond.field === "year") {
    if (cond.op === "between") {
      const from = Number(cond.values[0]) > 0 ? String(cond.values[0]) : "";
      const to = Number(cond.values[1]) > 0 ? String(cond.values[1]) : "";
      return `<input type="number" class="input rule-num" data-rule-year="${index}:0" min="1970" max="2100" value="${esc(from)}" placeholder="${esc(t("col.ruleYearFromPh"))}" aria-label="${esc(t("col.ruleYearFromPh"))}" />
        <span class="rule-range-sep">–</span>
        <input type="number" class="input rule-num" data-rule-year="${index}:1" min="1970" max="2100" value="${esc(to)}" placeholder="${esc(t("col.ruleYearToPh"))}" aria-label="${esc(t("col.ruleYearToPh"))}" />`;
    }
    return ruleChipsHtml(index, cond, "year");
  }
  if (cond.field === "title") {
    // Semicolon-separated so a comma in a real title ("Papers, Please")
    // stays part of the same search phrase.
    return `<input type="text" class="input rule-title-input" data-rule-title="${index}" value="${esc(cond.values.map((value) => String(value)).join("; "))}" placeholder="${esc(t("col.ruleTitlePlaceholder"))}" autocomplete="off" spellcheck="false" />`;
  }
  return ruleChipsHtml(index, cond, cond.field);
}

function ruleConditionRowHtml(cond: RuleCondition, index: number): string {
  const complete = isRuleConditionComplete(cond);
  const ops = ruleOpsForField(cond.field);
  const opSelect = ops.length > 1
    ? `<select class="settings-select rule-op-select" data-rule-op="${index}" aria-label="${esc(t("col.ruleOperator"))}">
        ${ops.map((op) => `<option value="${op}"${op === cond.op ? " selected" : ""}>${esc(ruleOpLabel(op))}</option>`).join("")}
      </select>`
    : "";
  return `
    <div class="rule-cond${complete ? "" : " is-incomplete"}" data-rule-index="${index}">
      <div class="rule-cond-top">
        <span class="rule-cond-index tabular-nums" aria-hidden="true">${index + 1}</span>
        <select class="settings-select rule-field-select" data-rule-field="${index}" aria-label="${esc(t("col.ruleField"))}">
          ${RULE_FIELDS.map((field) => `<option value="${field}"${field === cond.field ? " selected" : ""}>${esc(ruleFieldLabel(field))}</option>`).join("")}
        </select>
        ${opSelect}
        <button type="button" class="icon-btn rule-remove-btn" data-rule-remove="${index}" title="${esc(t("col.ruleRemoveCondition"))}" aria-label="${esc(t("col.ruleRemoveCondition"))}">${icon("x", 14)}</button>
      </div>
      <div class="rule-cond-values">${ruleValueControlHtml(index, cond)}</div>
    </div>`;
}

function rulePreviewHtml(): string {
  const rules = S.ruleEditorRules;
  if (rules.all.length === 0) {
    return `<div class="rule-preview-head"><span class="rule-preview-count rule-preview-hint">${esc(t("col.ruleNoConditions"))}</span></div>`;
  }
  if (rules.all.some((cond) => !isRuleConditionComplete(cond))) {
    return `<div class="rule-preview-head"><span class="rule-preview-count rule-preview-hint">${esc(t("col.ruleIncompleteHint"))}</span></div>`;
  }
  const compiled = compileCollectionRules(rules);
  const matches = uniqueStoreSummaries().filter((summary) => summaryMatchesCompiledRules(compiled, summary));
  const shown = matches.slice(0, 12);
  const more = matches.length > shown.length
    ? `<span class="rule-preview-more">${esc(t("col.rulePreviewMore", { count: matches.length - shown.length }))}</span>`
    : "";
  const list = matches.length > 0
    ? shown.map((summary) => `<span class="rule-preview-game" title="${esc(summary.title)}">${esc(summary.title)}</span>`).join("") + more
    : `<span class="rule-preview-more">${esc(t("col.noMatch"))}</span>`;
  return `
    <div class="rule-preview-head">
      <span class="rule-preview-count tabular-nums">${esc(t("col.rulePreviewCount", { count: matches.length }))}</span>
    </div>
    <div class="rule-preview-summary">${esc(rules.all.map(ruleConditionText).join(" · "))}</div>
    <div class="rule-preview-list">${list}</div>`;
}

let previewTimer = 0;

function updateRulePreviewDom(): void {
  const el = document.getElementById("rule-preview");
  if (el) el.innerHTML = rulePreviewHtml();
}

/** Coalesces keystrokes in text/number fields into one library scan. */
function scheduleRulePreviewUpdate(): void {
  if (previewTimer) window.clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => {
    previewTimer = 0;
    updateRulePreviewDom();
  }, 100);
}

function refreshRuleRowCompleteness(index: number): void {
  const row = collectionRoot?.querySelector<HTMLElement>(`.rule-cond[data-rule-index="${index}"]`);
  const cond = S.ruleEditorRules.all[index];
  if (!row || !cond) return;
  row.classList.toggle("is-incomplete", !isRuleConditionComplete(cond));
}

function focusSelector(selector: string): void {
  window.requestAnimationFrame(() => {
    try {
      collectionRoot?.querySelector<HTMLElement>(selector)?.focus();
    } catch {
      // A value with characters that cannot be expressed in a selector: skip focus.
    }
  });
}

function wireRuleEditor(): void {
  const root = collectionRoot;
  if (!root) return;

  const nameInput = root.querySelector<HTMLInputElement>("#rule-name-input");
  nameInput?.addEventListener("input", () => {
    S.ruleEditorName = nameInput.value;
  });

  root.querySelectorAll<HTMLButtonElement>("[data-rule-marker]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      const name = btn.dataset.ruleMarker;
      if (!name) return;
      S.ruleEditorMarker = name;
      const display = root.querySelector<HTMLElement>("#rule-marker-display");
      if (display) display.innerHTML = collectionMarker(name, 20);
      root.querySelectorAll<HTMLButtonElement>("[data-rule-marker]").forEach((other) => {
        other.classList.toggle("active", other.dataset.ruleMarker === name);
      });
      const details = btn.closest<HTMLDetailsElement>("details");
      if (details) details.open = false;
    });
  });

  root.querySelectorAll<HTMLSelectElement>("[data-rule-field]").forEach((select) => {
    select.addEventListener("change", () => {
      const index = Number(select.dataset.ruleField);
      const cond = S.ruleEditorRules.all[index];
      if (!cond) return;
      const field = select.value as RuleField;
      cond.field = field;
      cond.op = defaultOpForField(field);
      cond.values = defaultValuesFor(field, cond.op);
      renderRuleEditor(`[data-rule-field="${index}"]`);
    });
  });

  root.querySelectorAll<HTMLSelectElement>("[data-rule-op]").forEach((select) => {
    select.addEventListener("change", () => {
      const index = Number(select.dataset.ruleOp);
      const cond = S.ruleEditorRules.all[index];
      if (!cond) return;
      const op = select.value as RuleOp;
      const previous = cond.values[0];
      cond.op = op;
      if (cond.field === "rating" && (op === "gte" || op === "lt") && typeof previous === "number" && previous > 0) {
        cond.values = [previous];
      } else {
        cond.values = defaultValuesFor(cond.field, op);
      }
      renderRuleEditor(`[data-rule-op="${index}"]`);
    });
  });

  root.querySelectorAll<HTMLSelectElement>("[data-rule-bool]").forEach((select) => {
    select.addEventListener("change", () => {
      const index = Number(select.dataset.ruleBool);
      const cond = S.ruleEditorRules.all[index];
      if (!cond) return;
      cond.values = [select.value === "true"];
      renderRuleEditor(`[data-rule-bool="${index}"]`);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-rule-chip]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const index = Number(chip.dataset.ruleChip);
      const cond = S.ruleEditorRules.all[index];
      const value = chip.dataset.value ?? "";
      if (!cond || !value) return;
      const key = value.toLowerCase();
      const at = cond.values.findIndex((entry) => String(entry).toLowerCase() === key);
      if (at >= 0) cond.values.splice(at, 1);
      else cond.values.push(value);
      const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(value)
        : value.replace(/["\\]/g, "\\$&");
      renderRuleEditor(`[data-rule-chip="${index}"][data-value="${escaped}"]`);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-rule-chips-more]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const index = Number(btn.dataset.ruleChipsMore);
      if (!Number.isInteger(index)) return;
      if (expandedChipGroups.has(index)) expandedChipGroups.delete(index);
      else expandedChipGroups.add(index);
      renderRuleEditor(`[data-rule-chips-more="${index}"]`);
    });
  });

  root.querySelectorAll<HTMLInputElement>("[data-rule-year]").forEach((input) => {
    input.addEventListener("input", () => {
      const [indexRaw, slotRaw] = (input.dataset.ruleYear || "").split(":");
      const index = Number(indexRaw);
      const cond = S.ruleEditorRules.all[index];
      if (!cond) return;
      if (cond.values.length < 2) cond.values = [cond.values[0] ?? "", cond.values[1] ?? ""];
      const slot = Number(slotRaw);
      const raw = input.value.trim();
      const num = Number(raw);
      cond.values[slot] = raw === "" || !Number.isFinite(num) ? "" : num;
      refreshRuleRowCompleteness(index);
      scheduleRulePreviewUpdate();
    });
  });

  root.querySelectorAll<HTMLInputElement>("[data-rule-title]").forEach((input) => {
    input.addEventListener("input", () => {
      const index = Number(input.dataset.ruleTitle);
      const cond = S.ruleEditorRules.all[index];
      if (!cond) return;
      cond.values = input.value.split(";").map((part) => part.trim()).filter(Boolean);
      refreshRuleRowCompleteness(index);
      scheduleRulePreviewUpdate();
    });
  });

  root.querySelectorAll<HTMLInputElement>("[data-rule-rating]").forEach((input) => {
    input.addEventListener("input", () => {
      const index = Number(input.dataset.ruleRating);
      const cond = S.ruleEditorRules.all[index];
      if (!cond) return;
      const raw = input.value.trim();
      const num = Number(raw);
      cond.values = raw === "" || !Number.isFinite(num) ? [] : [num];
      refreshRuleRowCompleteness(index);
      scheduleRulePreviewUpdate();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-rule-add]").forEach((btn) => {
    btn.addEventListener("click", () => {
      S.ruleEditorRules.all.push(freshCondition("genre"));
      const index = S.ruleEditorRules.all.length - 1;
      renderRuleEditor(`[data-rule-field="${index}"]`);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-rule-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const index = Number(btn.dataset.ruleRemove);
      if (!Number.isInteger(index)) return;
      expandedChipGroups.clear();
      S.ruleEditorRules.all.splice(index, 1);
      renderRuleEditor();
    });
  });
}

export function renderRuleEditor(focus?: string): void {
  if (!collectionRoot) return;
  if (previewTimer) {
    window.clearTimeout(previewTimer);
    previewTimer = 0;
  }
  // Rebuilding the modal must not jump the scrolled rule body to the top or
  // fold an open marker palette.
  const previousBody = collectionRoot.querySelector<HTMLElement>(".rule-body");
  const scrollTop = previousBody?.scrollTop ?? 0;
  const markerOpen = collectionRoot.querySelector<HTMLDetailsElement>(".rule-marker-box")?.open ?? false;
  const isEditing = Boolean(S.ruleEditorEditingId);
  const rules = S.ruleEditorRules;
  const conditionsHtml = rules.all.length > 0
    ? rules.all.map((cond, index) => ruleConditionRowHtml(cond, index)).join("")
    : "";
  collectionRoot.innerHTML = `
    <div class="col-modal-backdrop" data-act="col-modal-backdrop">
      <div class="col-modal-card rule-editor" role="dialog" aria-modal="true" aria-label="${esc(t(isEditing ? "col.ruleEditTitle" : "col.ruleNewTitle"))}">
        <div class="col-modal-header">
          <h2>${isEditing ? t("col.ruleEditTitle") : t("col.ruleNewTitle")}</h2>
          <button class="col-modal-close" data-act="close-col-modal" title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
        </div>
        <div class="col-modal-body rule-body">
          <div class="rule-main">
            <div class="rule-head-row">
              <details class="rule-marker-box">
                <summary class="rule-marker-btn" title="${esc(t("col.pickIcon"))}" aria-label="${esc(t("col.pickIcon"))}">
                  <span id="rule-marker-display">${isCollectionIcon(S.ruleEditorMarker) ? collectionMarker(S.ruleEditorMarker, 20) : icon("sparkles", 20)}</span>
                </summary>
                <div class="rule-marker-palette" role="group" aria-label="${esc(t("col.pickIcon"))}">
                  ${COLLECTION_ICONS.map((name) => `<button type="button" class="col-marker-item${S.ruleEditorMarker === name ? " active" : ""}" data-rule-marker="${name}" title="${name}">${icon(name, 16)}</button>`).join("")}
                </div>
              </details>
              <input id="rule-name-input" class="text-input rule-name-input" placeholder="${esc(t("col.namePlaceholder"))}" value="${esc(S.ruleEditorName)}" autocomplete="off" spellcheck="false" />
            </div>
            <div class="rule-conditions-head">
              <span class="rule-conditions-title">${icon("sparkles", 13)} <span>${esc(t("col.ruleConditions"))}</span></span>
              <span class="rule-conditions-hint">${esc(t("col.ruleAndHint"))}</span>
            </div>
            <div class="rule-conditions" id="rule-conditions">${conditionsHtml}</div>
            <button type="button" class="rule-add-btn" data-rule-add="1">${icon("plus", 13)} <span>${esc(t("col.ruleAddCondition"))}</span></button>
          </div>
          <aside class="rule-preview" id="rule-preview" aria-live="polite">${rulePreviewHtml()}</aside>
        </div>
        <div class="col-modal-footer rule-foot">
          <div class="col-footer-left">
            ${isEditing ? `<button type="button" class="btn ghost small" data-act="snapshot-smart-collection" data-col-id="${esc(S.ruleEditorEditingId ?? "")}" title="${esc(t("col.snapshotHint"))}">${icon("copy", 13)} ${esc(t("col.snapshot"))}</button>` : ""}
          </div>
          <span class="col-footer-spacer"></span>
          <div class="col-footer-right">
            <button type="button" class="btn ghost" data-act="close-col-modal">${t("common.cancelShort")}</button>
            <button type="button" class="btn primary" data-act="rule-save-btn">${isEditing ? t("col.saveChanges") : t("col.create")}</button>
          </div>
        </div>
      </div>
    </div>`;
  const body = collectionRoot.querySelector<HTMLElement>(".rule-body");
  if (body) body.scrollTop = scrollTop;
  const marker = collectionRoot.querySelector<HTMLDetailsElement>(".rule-marker-box");
  if (marker) marker.open = markerOpen;
  wireRuleEditor();
  if (focus) focusSelector(focus);
}

/** Validates and persists the rule editor draft. Returns true when saved. */
export async function saveRuleEditor(): Promise<boolean> {
  const name = S.ruleEditorName.trim();
  if (!name) {
    toast(t("col.needName"), "err");
    return false;
  }
  const rules = S.ruleEditorRules;
  if (rules.all.length === 0) {
    toast(t("col.needCondition"), "err");
    return false;
  }
  if (rules.all.some((cond) => !isRuleConditionComplete(cond))) {
    toast(t("col.ruleIncompleteToast"), "err");
    return false;
  }
  const normalized = normalizeCollectionRules({
    v: 1,
    all: rules.all.map((cond) => ({ field: cond.field, op: cond.op, values: [...cond.values] })),
  });
  if (!normalized) {
    toast(t("col.needCondition"), "err");
    return false;
  }
  // Editing an auto-detected series collection keeps its informational
  // source instead of turning it into a generic smart collection.
  const editing = S.ruleEditorEditingId
    ? S.epicCollections.find((collection) => collection.id === S.ruleEditorEditingId)
    : null;
  const source = editing?.source === "series" ? "series" : "smart";
  try {
    const saved = await epicSaveCollection(
      name,
      [],
      S.ruleEditorEditingId,
      isCollectionIcon(S.ruleEditorMarker) ? S.ruleEditorMarker : null,
      "smart",
      normalized,
      source,
    );
    toast(t("col.saved", { name: saved.name }), "ok");
    closeCollectionModal();
    await loadEpicCollections();
    return true;
  } catch (e) {
    toast(t("col.saveFailed", { msg: String(e) }), "err");
    return false;
  }
}
