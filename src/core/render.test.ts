import { describe, expect, it } from "vitest";
import { rememberViewHtml, rememberedViewHtml } from "./render";

describe("view html memory", () => {
  it("keeps the markup the page was last built from", () => {
    // The Media Studio writes its gallery outside the main render loop; the
    // next main render has to know that the DOM already matches.
    rememberViewHtml("<div>page</div>");
    expect(rememberedViewHtml()).toBe("<div>page</div>");
  });

  it("can be cleared on a view change", () => {
    rememberViewHtml("<div>page</div>");
    rememberViewHtml(null);
    expect(rememberedViewHtml()).toBeNull();
  });
});
