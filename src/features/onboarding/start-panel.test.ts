import { beforeEach, describe, expect, it } from "vitest";
import { START_PANEL_SKIPPED_KEY } from "../../core/constants";
import { skipStartPanel, startPanelHtml, startPanelSkipped } from "./start-panel";

describe("first-run start panel", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("offers the account, custom-game and store paths", () => {
    const html = startPanelHtml();
    expect(html).toContain('data-view="accounts"');
    expect(html).toContain('data-act="import-custom-games-folder"');
    expect(html).toContain('data-act="open-add-custom-game-modal"');
    expect(html).toContain('data-act="open-store"');
    expect(html).toContain('data-act="start-skip"');
  });

  it("remembers the skip across renders", () => {
    expect(startPanelSkipped()).toBe(false);
    skipStartPanel();
    expect(startPanelSkipped()).toBe(true);
    expect(localStorage.getItem(START_PANEL_SKIPPED_KEY)).toBe("true");
  });
});
