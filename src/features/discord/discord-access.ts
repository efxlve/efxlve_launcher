/**
 * Optional Windows relay that lets the embedded Discord page load when the
 * network blocks Discord (poisoned DNS + SNI DPI, for example in Türkiye).
 *
 * The Rust backend starts a bundled ByeDPI proxy and a loopback CONNECT relay
 * that resolves Discord hostnames over DoH, then writes the PAC URL into
 * WebView2's browser arguments at startup. WebView2 reads those switches once,
 * so a toggle change only applies on the next launcher start.
 */

import { invoke } from "@tauri-apps/api/core";
import { S } from "../../core/state";

export interface DiscordAccessStatus {
  supported: boolean;
  enabled: boolean;
  active: boolean;
  restartRequired: boolean;
  error: string | null;
}

export const discordAccessStatus = () => invoke<DiscordAccessStatus>("discord_access_status");

export const discordAccessSet = (enabled: boolean) =>
  invoke<DiscordAccessStatus>("discord_access_set", { enabled });

/** Copies a backend status into the shared state the Social row reads. */
export function applyDiscordAccessStatus(status: DiscordAccessStatus): void {
  S.discordAccessEnabled = status.enabled;
  S.discordAccessActive = status.active;
  S.discordAccessError = status.error ?? "";
}
