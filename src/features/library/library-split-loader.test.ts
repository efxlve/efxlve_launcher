import { describe, expect, it } from "vitest";
import { S } from "../../core/state";
import { setLanguage, t } from "../../i18n";
import * as loader from "./library-split-loader";

describe("Split lazy loader", () => {
  it("keeps the active language label and typed query in the first frame", async () => {
    await setLanguage("tr");
    try {
      S.view = "library";
      S.epicViewMode = "split";
      S.splitSearchQuery = "";
      loader.queueSplitTreeFilter("yakuza");
      expect(S.splitSearchQuery).toBe("yakuza");
      loader.syncSplitTreeFilter("");
      expect(S.splitSearchQuery).toBe("");
      const html = loader.renderSplitLibrary([], "");
      expect(html).toContain(`aria-label="${t("nav.library")}"`);
      expect(html).toContain('aria-label="Kütüphane"');
    } finally {
      await setLanguage("en");
    }
  });
});
