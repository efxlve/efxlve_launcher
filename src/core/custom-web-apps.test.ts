import { beforeEach, describe, expect, it } from "vitest";
import {
  addCustomWebApp,
  customWebAppAllowsUrl,
  isCustomWebAppId,
  loadCustomWebApps,
  MAX_CUSTOM_WEB_APPS,
  migratePromotedCustomApps,
  normalizeCustomWebAppUrl,
  removeCustomWebApp,
  updateCustomWebApp,
} from "./custom-web-apps";
import { PINNED_APPS_KEY, WEB_APP_URLS_KEY } from "./constants";

describe("custom web apps", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("validates custom ids and normalizes https urls", () => {
    expect(isCustomWebAppId("custom:netflix")).toBe(true);
    expect(isCustomWebAppId("custom:prime-video")).toBe(true);
    expect(isCustomWebAppId("custom:x")).toBe(false);
    expect(isCustomWebAppId("custom:-bad")).toBe(false);
    expect(isCustomWebAppId("twitch")).toBe(false);

    expect(normalizeCustomWebAppUrl("netflix.com")).toBe("https://netflix.com/");
    expect(normalizeCustomWebAppUrl("https://www.netflix.com/browse#top")).toBe("https://www.netflix.com/browse");
    expect(normalizeCustomWebAppUrl("http://insecure.example.com")).toBeNull();
    expect(normalizeCustomWebAppUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeCustomWebAppUrl("localhost")).toBeNull();
    expect(normalizeCustomWebAppUrl("https://user:pass@example.com/")).toBeNull();
    expect(normalizeCustomWebAppUrl("https://example.com/?token=abc&view=grid")).toBe(
      "https://example.com/?view=grid",
    );
  });

  it("adds, deduplicates, checks same-site urls, and removes custom apps", () => {
    const added = addCustomWebApp({
      name: "Netflix",
      url: "https://www.netflix.com/",
      icon: "clapperboard",
      slug: "netflix",
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.app.id).toBe("custom:netflix");
    expect(loadCustomWebApps()).toHaveLength(1);

    const dup = addCustomWebApp({ name: "Netflix 2", url: "https://www.netflix.com/" });
    expect(dup.ok).toBe(false);

    expect(customWebAppAllowsUrl("custom:netflix", "https://www.netflix.com/watch/99")).toBe(true);
    expect(customWebAppAllowsUrl("custom:netflix", "https://netflix.com/")).toBe(true);
    expect(customWebAppAllowsUrl("custom:netflix", "https://netflix.com.evil.example/")).toBe(false);

    const updated = updateCustomWebApp("custom:netflix", {
      name: "Netflix B",
      url: "https://www.netflix.com/latest",
      icon: "video",
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.app.id).toBe("custom:netflix");
      expect(updated.app.name).toBe("Netflix B");
      expect(updated.app.url).toBe("https://www.netflix.com/latest");
    }
    expect(updateCustomWebApp("custom:netflix", { name: "X", url: "http://bad.test" }).ok).toBe(
      false,
    );

    localStorage.setItem(PINNED_APPS_KEY, JSON.stringify(["spotify", "custom:netflix"]));
    expect(removeCustomWebApp("custom:netflix")).toBe(true);
    expect(loadCustomWebApps()).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(PINNED_APPS_KEY) ?? "[]")).toEqual(["spotify"]);
  });

  it("enforces the maximum custom web app cap", () => {
    for (let i = 0; i < MAX_CUSTOM_WEB_APPS; i++) {
      const res = addCustomWebApp({ name: `App ${i}`, url: `https://app${i}.example.com/` });
      expect(res.ok).toBe(true);
    }
    const overflow = addCustomWebApp({ name: "Extra", url: "https://extra.example.com/" });
    expect(overflow).toEqual({ ok: false, error: "limit" });
  });

  it("migrates previously added preset custom apps to built-ins without duplicates", () => {
    addCustomWebApp({ name: "Netflix", url: "https://www.netflix.com/", slug: "netflix" });
    addCustomWebApp({ name: "Max", url: "https://www.max.com/", slug: "max" });
    addCustomWebApp({ name: "My Wiki", url: "https://wiki.example.com/", slug: "mywiki" });
    localStorage.setItem(PINNED_APPS_KEY, JSON.stringify(["spotify", "custom:netflix", "custom:max"]));
    localStorage.setItem(
      WEB_APP_URLS_KEY,
      JSON.stringify({
        "custom:netflix": "https://www.netflix.com/watch/123",
        "custom:max": "https://play.max.com/video/watch/456",
      }),
    );

    migratePromotedCustomApps();

    expect(loadCustomWebApps().map((a) => a.id)).toEqual(["custom:mywiki"]);
    expect(JSON.parse(localStorage.getItem(PINNED_APPS_KEY) ?? "[]")).toEqual([
      "spotify",
      "netflix",
      "hbomax",
    ]);
    expect(JSON.parse(localStorage.getItem(WEB_APP_URLS_KEY) ?? "{}")).toEqual({
      netflix: "https://www.netflix.com/watch/123",
      hbomax: "https://play.max.com/video/watch/456",
    });
  });
});
