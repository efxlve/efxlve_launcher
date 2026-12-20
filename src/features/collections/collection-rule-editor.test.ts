import { beforeEach, describe, expect, it, vi } from "vitest";

function epic(appName: string, title: string, genres: string[]) {
  return {
    appName,
    title,
    version: "1.0",
    cover: null,
    description: "",
    dlcCount: 0,
    installed: true,
    installPath: `C:\\Games\\${appName}`,
    installSize: 1024,
    installedVersion: "1.0",
    updateAvailable: false,
    genres,
  };
}

beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = '<div id="collection-root"></div>';
});

describe("smart collection rule editor", () => {
  it("renders a prefilled rule, toggles chips and adds conditions", async () => {
    const { setEpicSummaries } = await import("../../core/selectors");
    const { S } = await import("../../core/state");
    const { openRuleEditorForNew } = await import("./collection-rule-editor");
    const { collectionRoot } = await import("../../core/dom");

    setEpicSummaries([
      epic("epic:elden", "Elden Ring", ["Action", "RPG"]),
      epic("epic:tetris", "Tetris", ["Puzzle"]),
    ]);
    S.libraryDataRev++;

    openRuleEditorForNew({
      v: 1,
      all: [{ field: "genre", op: "any", values: ["Action"] }],
    });

    const root = collectionRoot!;
    expect(root.querySelector("#rule-name-input")).toBeTruthy();
    const actionChip = [...root.querySelectorAll<HTMLButtonElement>("[data-rule-chip]")]
      .find((chip) => chip.dataset.value === "Action");
    expect(actionChip?.classList.contains("is-on")).toBe(true);
    const previewBefore = root.querySelector(".rule-preview-count")?.textContent ?? "";
    expect(previewBefore.length).toBeGreaterThan(0);

    // Toggling the chip off leaves an incomplete condition and clears the match count.
    actionChip!.click();
    expect(S.ruleEditorRules.all[0].values).toEqual([]);
    const previewAfter = root.querySelector(".rule-preview-count")?.textContent ?? "";
    expect(previewAfter).not.toBe(previewBefore);

    // Picking it back on restores the preview and toggling a second genre adds it.
    const actionAgain = [...root.querySelectorAll<HTMLButtonElement>("[data-rule-chip]")]
      .find((chip) => chip.dataset.value === "Action");
    actionAgain!.click();
    const puzzleChip = [...root.querySelectorAll<HTMLButtonElement>("[data-rule-chip]")]
      .find((chip) => chip.dataset.value === "Puzzle");
    puzzleChip!.click();
    expect(S.ruleEditorRules.all[0].values).toHaveLength(2);

    // Adding a condition appends a fresh empty genre row.
    root.querySelector<HTMLButtonElement>("[data-rule-add]")!.click();
    expect(S.ruleEditorRules.all).toHaveLength(2);
    expect(S.ruleEditorRules.all[1]).toMatchObject({ field: "genre", op: "any", values: [] });

    // Switching the second condition's field resets its operator and values.
    const secondField = root.querySelector<HTMLSelectElement>('[data-rule-field="1"]')!;
    secondField.value = "installed";
    secondField.dispatchEvent(new Event("change"));
    expect(S.ruleEditorRules.all[1]).toEqual({ field: "installed", op: "is", values: [true] });

    // Removing the second condition leaves the first one.
    root.querySelector<HTMLButtonElement>('[data-rule-remove="1"]')!.click();
    expect(S.ruleEditorRules.all).toHaveLength(1);

    // Marker buttons update the draft marker in place.
    const marker = root.querySelector<HTMLButtonElement>('[data-rule-marker="heart"]')!;
    marker.click();
    expect(S.ruleEditorMarker).toBe("heart");

    // Name typing updates the draft without a re-render.
    const nameInput = root.querySelector<HTMLInputElement>("#rule-name-input")!;
    nameInput.value = "Action picks";
    nameInput.dispatchEvent(new Event("input"));
    expect(S.ruleEditorName).toBe("Action picks");
  }, 30000);

  it("edits the title condition through the single text input", async () => {
    const { S } = await import("../../core/state");
    const { openRuleEditorForNew } = await import("./collection-rule-editor");
    const { collectionRoot } = await import("../../core/dom");

    openRuleEditorForNew({ v: 1, all: [{ field: "title", op: "contains", values: ["yakuza"] }] });
    const input = collectionRoot!.querySelector<HTMLInputElement>("[data-rule-title]")!;
    input.value = "yakuza; like a dragon; Papers, Please";
    input.dispatchEvent(new Event("input"));
    expect(S.ruleEditorRules.all[0].values).toEqual(["yakuza", "like a dragon", "Papers, Please"]);
  }, 30000);

  it("keeps the selected series chip first and reveals long chip lists behind Show All", async () => {
    const { setEpicSummaries } = await import("../../core/selectors");
    const { S } = await import("../../core/state");
    const { t } = await import("../../i18n");
    const { openRuleEditorForNew } = await import("./collection-rule-editor");
    const { collectionRoot } = await import("../../core/dom");

    const summaries = [];
    for (let i = 0; i < 18; i++) {
      const series = `Series ${String(i).padStart(2, "0")}`;
      for (const suffix of ["One", "Two"]) {
        const app = `epic:game-${i}-${suffix.toLowerCase()}`;
        summaries.push(epic(app, `Title ${i} ${suffix}`, ["Action"]));
        S.gameSeries.set(app, [series]);
      }
    }
    setEpicSummaries(summaries);

    openRuleEditorForNew({ v: 1, all: [{ field: "series", op: "any", values: ["Series 17"] }] });
    const root = collectionRoot!;
    const chips = [...root.querySelectorAll<HTMLButtonElement>(".rule-chip")];
    // Selected value leads; only 8 unselected options show before "Show All".
    expect(chips[0].dataset.value).toBe("Series 17");
    expect(chips[0].classList.contains("is-on")).toBe(true);
    expect(chips.length).toBe(1 + 8);
    const more = root.querySelector<HTMLButtonElement>(".rule-chip-more")!;
    expect(more.textContent).toContain(t("profile.showAll"));
    expect(more.textContent).toContain("+9");
    expect(more.getAttribute("aria-expanded")).toBe("false");

    more.click();
    expect(root.querySelectorAll(".rule-chip").length).toBe(18);
    const collapse = root.querySelector<HTMLButtonElement>(".rule-chip-more")!;
    expect(collapse.textContent).toContain(t("drawer.readLess"));
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
  }, 30000);
});
