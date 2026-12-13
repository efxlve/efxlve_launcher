/**
 * Cloud-gaming controller pass-through policy.
 *
 * When a cloud streaming webview (GeForce NOW or Xbox Cloud Gaming) is on
 * screen and no launcher modal, command palette or couch overlay covers it,
 * the launcher yields the gamepad so every stick and button press reaches the
 * remote game uninterrupted.
 */

export function isCloudGamingView(view: string): boolean {
  return view === "geforcenow" || view === "xboxcloud";
}

export interface CloudPassthroughState {
  view: string;
  hasTopOverlay: boolean;
  couchMenuOpen: boolean;
  couchControlsOpen: boolean;
  keyboardOpen: boolean;
  paletteOpen: boolean;
}

export function shouldYieldControllerToCloud(state: CloudPassthroughState): boolean {
  return (
    isCloudGamingView(state.view) &&
    !state.hasTopOverlay &&
    !state.couchMenuOpen &&
    !state.couchControlsOpen &&
    !state.keyboardOpen &&
    !state.paletteOpen
  );
}
