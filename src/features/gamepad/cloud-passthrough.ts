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

/**
 * Escape chord checked even during cloud-gaming pass-through so couch/handheld
 * players without a keyboard can always summon the Couch Menu (or leave the
 * cloud view) via Guide or pressing View/Select + Menu/Start together.
 */
export function isCloudEscapeChord(
  mask: number,
  prevMask: number,
  btnSelect: number,
  btnStart: number,
  btnGuide: number,
): boolean {
  const guideEdge = (mask & (1 << btnGuide)) !== 0 && (prevMask & (1 << btnGuide)) === 0;
  if (guideEdge) return true;
  const chordBit = (1 << btnSelect) | (1 << btnStart);
  return (mask & chordBit) === chordBit && (prevMask & chordBit) !== chordBit;
}
