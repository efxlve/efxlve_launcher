import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("couch pointer sync", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.resetModules();
  });

  it("targets the old and new storefront labels explicitly on tab switch", async () => {
    vi.resetModules();
    const { S } = await import("../../core/state");
    const pointer = await import("./couch-pointer");
    S.isFullscreen = true;
    S.gamepadPolling = true;
    S.view = "store";
    S.activeStore = "epic";

    pointer.syncCouchPointer();
    expect(invoke).toHaveBeenCalledWith("couch_pointer_action", {
      view: "store",
      action: "show",
      dx: 0,
      dy: 0,
      store: "epic",
    });

    invoke.mockClear();
    S.activeStore = "gog";
    pointer.syncCouchPointer();
    expect(invoke).toHaveBeenCalledWith("couch_pointer_action", {
      view: "store",
      action: "hide",
      dx: 0,
      dy: 0,
      store: "epic",
    });
    expect(invoke).toHaveBeenCalledWith("couch_pointer_action", {
      view: "store",
      action: "show",
      dx: 0,
      dy: 0,
      store: "gog",
    });
  });

  it("retries show on the child-shown event and moves the cursor with the active store id", async () => {
    vi.resetModules();
    let showAttempts = 0;
    invoke.mockImplementation((command: string, args: { action?: string }) => {
      if (command !== "couch_pointer_action") return Promise.resolve(undefined);
      if (args.action === "show" && showAttempts++ === 0) {
        return Promise.reject(new Error("no_pointer_child"));
      }
      return Promise.resolve(undefined);
    });
    const { S } = await import("../../core/state");
    const pointer = await import("./couch-pointer");
    S.isFullscreen = true;
    S.gamepadPolling = true;
    S.view = "store";
    S.activeStore = "gog";

    pointer.syncCouchPointer();
    await Promise.resolve();
    await Promise.resolve();
    invoke.mockClear();

    window.dispatchEvent(new Event("efxlve-pointer-sync"));
    expect(invoke).toHaveBeenCalledWith("couch_pointer_action", {
      view: "store",
      action: "show",
      dx: 0,
      dy: 0,
      store: "gog",
    });

    invoke.mockClear();
    pointer.moveCouchPointer(12, -9);
    expect(invoke).toHaveBeenCalledWith("couch_pointer_action", {
      view: "store",
      action: "move",
      dx: 12,
      dy: -9,
      store: "gog",
    });
  });
});
