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

  it("keeps network URLs out of offline paintings and reads the disk cache", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValue([{ url: COVER, dataUrl: DATA }]);
    const { cachedImage, warmImages } = await import("./picture-cache");
    const { S } = await import("./state");
    S.offlineMode = true;

    expect(cachedImage(COVER, 480)).not.toBe(COVER);
    warmImages([COVER], 480);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(vi.mocked(invoke)).toHaveBeenCalledWith("cached_images", { urls: [COVER], maxWidth: 480 });
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("cache_images", expect.anything());
    expect(cachedImage(COVER, 480)).toBe(DATA);
    S.offlineMode = false;
  });

  it("repaints network pictures blank offline and restores them online", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValue([]);
    const { handleImageConnectivityChange } = await import("./picture-cache");
    const { S } = await import("./state");
    const img = document.createElement("img");
    img.dataset.imgUrl = COVER;
    img.dataset.imgWidth = "480";
    img.src = COVER;
    document.body.appendChild(img);

    S.offlineMode = true;
    handleImageConnectivityChange();
    expect(img.getAttribute("src")).not.toBe(COVER);

    S.offlineMode = false;
    handleImageConnectivityChange();
    expect(img.getAttribute("src")).toBe(COVER);
    await new Promise((resolve) => setTimeout(resolve, 0));
    img.remove();
  });

  it("primes an offline image from disk before leaving it blank", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValue([{ url: COVER, dataUrl: DATA }]);
    const { handleImageConnectivityChange } = await import("./picture-cache");
    const { S } = await import("./state");
    const img = document.createElement("img");
    img.dataset.imgUrl = COVER;
    img.dataset.imgWidth = "480";
    img.src = COVER;
    document.body.appendChild(img);
    S.offlineMode = true;
    vi.mocked(invoke).mockClear();
    handleImageConnectivityChange();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("cached_images", {
      urls: [COVER],
      maxWidth: 480,
    });
    expect(img.getAttribute("src")).toBe(DATA);
    S.offlineMode = false;
    img.remove();
  });

  it("does not latch a failed cover fetch for the whole session", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValueOnce([{ url: COVER, dataUrl: "" }]);
    vi.mocked(invoke).mockResolvedValueOnce([{ url: COVER, dataUrl: DATA }]);
    const { handleImageConnectivityChange, warmImages } = await import("./picture-cache");
    const { S } = await import("./state");
    S.offlineMode = false;

    warmImages([COVER], 480);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(1);

    // A connectivity change clears the failure cooldown; the retry succeeds.
    handleImageConnectivityChange();
    warmImages([COVER], 480);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const cacheCalls = vi.mocked(invoke).mock.calls.filter(([command]) => command === "cache_images");
    expect(cacheCalls.length).toBeGreaterThanOrEqual(2);
  });
});
