import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const COVER = "https://cdn.example/games/cover.jpg";
const DATA = "data:image/png;base64,AAAA";

describe("library cover cache", () => {
  beforeEach(() => {
    // `isTauri` is read once when constants.ts loads; make the next dynamic
    // import take the desktop branch.
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("paints a cached cover and keeps its source URL for a later swap", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValue([{ url: COVER, dataUrl: DATA }]);
    const { primeCachedImages, cachedImage } = await import("./picture-cache");
    const { epicArt } = await import("./game-view");

    expect(await primeCachedImages([COVER], 480)).toBe(1);
    expect(cachedImage(COVER, 480)).toBe(DATA);

    const art = epicArt({
      appName: "example",
      title: "Example",
      cover: COVER,
      installed: false,
    } as Parameters<typeof epicArt>[0]);
    expect(art).toContain(DATA);
    expect(art).toContain(`data-img-url="${COVER}"`);
  });
});
