// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

import { configureChrome, launchRecentGame } from "./overlay-chrome";

function configure(): void {
  configureChrome({
    context: () => ({ appName: "", title: "" }),
    launcherMode: () => true,
    visibleTabs: () => [],
    allTabs: () => [],
    isWidgetOpen: () => false,
    isWidgetPinned: () => false,
  });
}

beforeEach(() => {
  configure();
  vi.mocked(invoke).mockClear();
});

describe("overlay recent-game launch", () => {
  it("launches an itch.io game through itch_launch with a numeric game id", async () => {
    await launchRecentGame("itch::123456");
    expect(invoke).toHaveBeenCalledWith("itch_launch", { gameId: 123456 });
  });

  it("refuses a malformed itch.io id instead of calling another store's launcher", async () => {
    await launchRecentGame("itch::not-a-number");
    expect(invoke).not.toHaveBeenCalledWith("itch_launch", expect.anything());
    expect(invoke).toHaveBeenCalledWith("overlay_show_launcher");
    expect(invoke).toHaveBeenCalledWith("overlay_hide");
  });
});
