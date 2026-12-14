// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { configureChrome, patchTopbarStatus, shellHtml } from "./overlay-chrome";

function configure(): void {
  configureChrome({
    context: () => ({ appName: "steam::1", title: "Test Game" }),
    launcherMode: () => false,
    visibleTabs: () => [],
    allTabs: () => [],
    isWidgetOpen: () => false,
    isWidgetPinned: () => false,
  });
}

describe("overlay shell", () => {
  it("refuses to render before its modules are configured", () => {
    expect(() => shellHtml()).toThrow("overlay chrome rendered before configuration");
  });

  it("renders the shell after configuration", () => {
    configure();
    const html = shellHtml();
    expect(html).toContain('id="ov-shell"');
    expect(html).toContain('id="ov-lightbox"');
  });
});

describe("overlay topbar now-playing pill", () => {
  it("sits between Recently Played and the widget tabs", () => {
    configure();
    document.body.innerHTML = shellHtml();
    const pill = document.getElementById("ov-topbar-mini-media")!;
    const recent = document.getElementById("ov-topbar-recent-wrap")!;
    const tabs = document.getElementById("ov-topbar-widgets")!;
    expect(recent.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pill.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    patchTopbarStatus({
      mediaActive: true,
      mediaPlaying: true,
      mediaTitle: "Bad Romance",
      mediaArtist: "Lady Gaga",
      mediaArt: "https://i.scdn.co/image/abc",
      mediaProgress: 0.25,
      mediaCanNext: true,
      musicWidgetOpen: false,
    });

    expect(pill.hidden).toBe(false);
    expect(pill.classList.contains("is-playing")).toBe(true);
    expect(pill.querySelector(".ov-topbar-mini-title")?.textContent).toBe("Bad Romance");
    expect(pill.querySelector<HTMLElement>(".ov-topbar-mini-artist")?.textContent).toBe("Lady Gaga");
    expect(pill.querySelector<HTMLImageElement>("#ov-topbar-mini-art")?.getAttribute("src")).toBe(
      "https://i.scdn.co/image/abc",
    );
    expect(pill.querySelector<HTMLElement>("#ov-topbar-mini-fill")?.style.width).toBe("25%");
    expect(pill.querySelector<HTMLButtonElement>('[data-ov="topbar-media-next"]')?.hidden).toBe(false);
  });

  it("hides the artist line and the position rule when the source has neither", () => {
    configure();
    document.body.innerHTML = shellHtml();
    const pill = document.getElementById("ov-topbar-mini-media")!;

    patchTopbarStatus({
      mediaActive: true,
      mediaPlaying: false,
      mediaTitle: "A live stream",
      mediaCanNext: false,
      musicWidgetOpen: false,
    });

    expect(pill.querySelector<HTMLElement>(".ov-topbar-mini-artist")?.hidden).toBe(true);
    expect(pill.querySelector<HTMLElement>("#ov-topbar-mini-progress")?.hidden).toBe(true);
    expect(pill.querySelector<HTMLElement>("#ov-topbar-mini-note")?.hidden).toBe(false);
  });
});
