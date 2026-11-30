import { describe, expect, it } from "vitest";
import en from "../../locales/en.json";
import { TIP_GROUPS, TIP_SHORTCUTS } from "./tips-content";

describe("tips content", () => {
  it("has every translated key it points at", () => {
    const keys = new Set(Object.keys(en));
    const missing: string[] = [];
    for (const group of TIP_GROUPS) {
      if (!keys.has(group.titleKey)) missing.push(group.titleKey);
      for (const tip of group.tips) {
        if (!keys.has(tip.titleKey)) missing.push(tip.titleKey);
        if (!keys.has(tip.bodyKey)) missing.push(tip.bodyKey);
      }
    }
    for (const shortcut of TIP_SHORTCUTS) {
      if (!keys.has(shortcut.labelKey)) missing.push(shortcut.labelKey);
    }
    expect(missing).toEqual([]);
  });
});
