import { beforeEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../i18n";
import { S } from "../../core/state";
import { formatDiscordAccessError, renderDiscordAccessNotices } from "./discord-access-notes";

beforeEach(async () => {
  await setLanguage("en");
  S.discordAccessEnabled = false;
  S.discordAccessActive = false;
  S.discordAccessBusy = false;
  S.discordAccessError = "";
});

describe("Discord access settings notices", () => {
  it("shows translated backend sentences directly without the legacy wrapper", () => {
    const detail = "settings.discordAccessErrStopped";
    const message = formatDiscordAccessError(`@t:${detail}\u001fboom`);
    expect(message).toBe("The Discord relay stopped unexpectedly: boom");
    expect(message).not.toContain("could not start");

    S.discordAccessEnabled = true;
    S.discordAccessError = `@t:${detail}\u001fboom`;
    const html = renderDiscordAccessNotices();
    expect(html).toContain("The Discord relay stopped unexpectedly: boom");
    expect(html).not.toContain("The Discord relay could not start");
    expect(html).toContain('data-act="repair-discord-access"');
  });

  it("keeps the short wrapper for raw legacy error strings", () => {
    expect(formatDiscordAccessError("offline")).toBe("The Discord relay could not start: offline");
  });

  it("waits for a busy setup/probe before showing the restart reminder and retest button", () => {
    S.discordAccessEnabled = true;
    S.discordAccessActive = false;
    S.discordAccessBusy = true;
    const busy = renderDiscordAccessNotices();
    expect(busy).toContain("testing connection");
    expect(busy).not.toContain("Restart the launcher");
    expect(busy).not.toContain('data-act="reprobe-discord-access"');

    S.discordAccessBusy = false;
    const idle = renderDiscordAccessNotices();
    expect(idle).toContain("Restart the launcher");
    expect(idle).toContain('data-act="reprobe-discord-access"');
  });
});
