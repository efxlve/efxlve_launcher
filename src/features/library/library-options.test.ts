import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import { applyCoverSize, applyListDensity } from "./library-options";

describe("library density applied across grouped shelves", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    S.view = "library";
    S.epicViewMode = "grid";
    S.coverSize = "compact";
    S.listDensity = "standard";
  });

  it("updates every shelf grid, not only the first one", () => {
    document.body.innerHTML = `<div id="lib-results">
      <div class="lib-groups">
        <section class="lib-group"><div class="lib-group-body"><div class="pgrid" data-cover-size="compact"></div></div></section>
        <section class="lib-group"><div class="lib-group-body"><div class="pgrid" data-cover-size="compact"></div></div></section>
        <section class="lib-group"><div class="lib-group-body"><div class="pgrid" data-cover-size="compact"></div></div></section>
      </div>
    </div>`;
    S.coverSize = "xl";
    applyCoverSize();
    const sizes = [...document.querySelectorAll<HTMLElement>("#lib-results .pgrid")].map((grid) => grid.dataset.coverSize);
    expect(sizes).toEqual(["xl", "xl", "xl"]);
  });

  it("updates every shelf list for list density", () => {
    document.body.innerHTML = `<div id="lib-results">
      <section class="lib-group"><div class="lib-group-body"><div class="lib-list" data-list-density="standard"></div></div></section>
      <section class="lib-group"><div class="lib-group-body"><div class="lib-list" data-list-density="standard"></div></div></section>
    </div>`;
    S.epicViewMode = "list";
    S.listDensity = "large";
    applyListDensity();
    const densities = [...document.querySelectorAll<HTMLElement>("#lib-results .lib-list")].map((list) => list.dataset.listDensity);
    expect(densities).toEqual(["large", "large"]);
  });
});
