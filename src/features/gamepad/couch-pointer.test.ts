import { describe, expect, it } from "vitest";
import { couchPointerView } from "./couch-pointer";

describe("couchPointerView", () => {
  it("owns every non-cloud embedded page in Full Screen Mode", () => {
    expect(couchPointerView("store", true)).toBe("store");
    expect(couchPointerView("spotify", true)).toBe("spotify");
    expect(couchPointerView("netflix", true)).toBe("netflix");
    expect(couchPointerView("discord", true)).toBe("discord");
  });

  it("leaves cloud gaming and desktop pages alone", () => {
    expect(couchPointerView("geforcenow", true)).toBeNull();
    expect(couchPointerView("xboxcloud", true)).toBeNull();
    expect(couchPointerView("apps", true)).toBeNull();
    expect(couchPointerView("home", true)).toBeNull();
    expect(couchPointerView("spotify", false)).toBeNull();
  });
});
