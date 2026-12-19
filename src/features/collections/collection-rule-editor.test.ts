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
    input.value = "yakuza, like a dragon";
    input.dispatchEvent(new Event("input"));
    expect(S.ruleEditorRules.all[0].values).toEqual(["yakuza", "like a dragon"]);
  }, 30000);
});
