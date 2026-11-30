import { beforeEach, describe, expect, it } from "vitest";
import { START_PANEL_SKIPPED_KEY } from "../../core/constants";
import { skipStartPanel, startPanelHtml, startPanelSkipped } from "./start-panel";

describe("first-run start panel", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("offers the account, folder and store paths", () => {
    const html = startPanelHtml();
    expect(html).toContain('class="start-connect"');
    expect(html).toContain('class="start-store-logo"');
    expect(html).toContain('data-view="accounts"');
    expect(html).toContain('data-act="import-custom-games-folder"');
    expect(html).toContain('data-act="open-store"');
    expect(html).toContain('data-view="tips"');
    expect(html).toContain('data-act="start-skip"');
  });

  it("remembers the skip across renders", () => {
    expect(startPanelSkipped()).toBe(false);
    skipStartPanel();
    expect(startPanelSkipped()).toBe(true);
    expect(localStorage.getItem(START_PANEL_SKIPPED_KEY)).toBe("true");
  });
});
