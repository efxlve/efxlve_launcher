/**
 * Optional Windows relay that lets the embedded Discord page load when the
 * network blocks Discord (poisoned DNS + SNI DPI, for example in Türkiye).
 *
 * The Rust backend downloads the pinned ByeDPI proxy binary when the setting is
 * enabled, starts it as a loopback SOCKS5 proxy plus our HTTP CONNECT/DoH relay,
 * then writes the PAC URL into WebView2's browser arguments at startup.
 * WebView2 reads those switches once, so a toggle change only applies on the
 * next launcher start.
 */

import { invoke } from "@tauri-apps/api/core";
import { S } from "../../core/state";

export interface DiscordAccessStatus {
  supported: boolean;
  enabled: boolean;
  active: boolean;
  restartRequired: boolean;
  error: string | null;
  profile?: string | null;
  probeOk?: boolean | null;
}

export const discordAccessStatus = () => invoke<DiscordAccessStatus>("discord_access_status");

export const discordAccessSet = (enabled: boolean, reprobe = false) =>
  invoke<DiscordAccessStatus>("discord_access_set", { enabled, reprobe });

/** Copies a backend status into the shared state the Social row reads. */
export function applyDiscordAccessStatus(status: DiscordAccessStatus): void {
  S.discordAccessEnabled = status.enabled;
  S.discordAccessActive = status.active;
  S.discordAccessError = status.error ?? "";
}
