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

  it("waits for a busy setup/probe before showing the restart reminder, restart button and retest button", () => {
    S.discordAccessEnabled = true;
    S.discordAccessActive = false;
    S.discordAccessBusy = true;
    const busy = renderDiscordAccessNotices();
    expect(busy).toContain("testing connection");
    expect(busy).not.toContain("Restart the launcher");
    expect(busy).not.toContain('data-act="restart-launcher"');
    expect(busy).not.toContain('data-act="reprobe-discord-access"');

    S.discordAccessBusy = false;
    const idle = renderDiscordAccessNotices();
    expect(idle).toContain("Restart the launcher");
    expect(idle).toContain('class="btn primary small" data-act="restart-launcher"');
    expect(idle).toContain('data-act="reprobe-discord-access"');
  });

  it("shows the restart button when turning an active relay off and hides it when already in sync", () => {
    S.discordAccessEnabled = false;
    S.discordAccessActive = true;
    const turningOff = renderDiscordAccessNotices();
    expect(turningOff).toContain("Restart the launcher");
    expect(turningOff).toContain('class="btn primary small" data-act="restart-launcher"');
    expect(turningOff).not.toContain('data-act="reprobe-discord-access"');

    S.discordAccessEnabled = true;
    S.discordAccessActive = true;
    const active = renderDiscordAccessNotices();
    expect(active).not.toContain("Restart the launcher");
    expect(active).not.toContain('data-act="restart-launcher"');
    expect(active).toContain('data-act="reprobe-discord-access"');
  });

  it("keeps the restart button secondary when a startup error requires Repair", () => {
    S.discordAccessEnabled = true;
    S.discordAccessActive = false;
    S.discordAccessError = "@t:settings.discordAccessNeedRepair";
    const html = renderDiscordAccessNotices();
    expect(html).toContain('data-act="repair-discord-access"');
    expect(html).toContain('class="btn ghost small" data-act="restart-launcher"');
  });
});
