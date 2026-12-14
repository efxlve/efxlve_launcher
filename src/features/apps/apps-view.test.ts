import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import { renderAppsPage } from "./apps-view";

describe("Apps Hub renderers", () => {
  beforeEach(() => {
    localStorage.clear();
    S.isFullscreen = true;
    S.view = "apps";
  });

  it("renders console tiles with one default focus and no hover-only controls", () => {
    const html = renderAppsPage();
    expect(html).toContain("couch-apps-page");
    expect(html).toContain("couch-app-card");
    expect(html).toContain("data-gp-default");
    expect(html.match(/data-gp-default/g)?.length).toBe(1);
    expect(html).not.toContain("app-card-top-actions");
    expect(html).not.toContain('id="apps-card-dc-badge"');
  });

  it("keeps the desktop shelf markup outside Full Screen Mode", () => {
    S.isFullscreen = false;
    const html = renderAppsPage();
    expect(html).toContain("apps-head-bar");
    expect(html).toContain("app-card-top-actions");
    expect(html).not.toContain("couch-apps-page");
  });
});
