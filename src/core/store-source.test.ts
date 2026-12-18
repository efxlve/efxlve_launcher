import { describe, expect, it } from "vitest";
import { isCompanionKey, sourceOfKey } from "./selectors";

describe("library key sources", () => {
  it("maps a Rockstar key to the Rockstar store instead of Epic", () => {
    expect(sourceOfKey("rockstar::gta5")).toBe("rockstar");
    expect(isCompanionKey("rockstar::gta5")).toBe(true);
  });

  it("keeps every prefixed store distinct", () => {
    expect(sourceOfKey("steam::10")).toBe("steam");
    expect(sourceOfKey("epic::Ginger")).toBe("epic");
    expect(sourceOfKey("gog::1")).toBe("gog");
    expect(sourceOfKey("amazon::1")).toBe("amazon");
    expect(sourceOfKey("itch::1")).toBe("itch");
    expect(sourceOfKey("custom::1")).toBe("custom");
    expect(sourceOfKey("ea::1")).toBe("ea");
    expect(sourceOfKey("ubisoft::1")).toBe("ubisoft");
    expect(sourceOfKey("xbox::1")).toBe("xbox");
    expect(sourceOfKey("battlenet::wow")).toBe("battlenet");
    expect(sourceOfKey("riot::1")).toBe("riot");
  });
});
