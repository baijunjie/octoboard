import type { PlatformAdapter } from "../platform";

/** Where the webview's own context menu stays: it is how text is copied and pasted there. */
const NATIVE_MENU = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

/** xterm's hidden textarea belongs to the terminal's editing menu. */
export function usesNativeEditing(target: EventTarget | null): boolean {
  return target instanceof Element && !target.closest(".xterm") && target.closest(NATIVE_MENU) !== null;
}

/**
 * Suppresses the webview's right-click menu, whose Back / Reload / Inspect entries make the window
 * look like a web page. Only in the desktop shell: a browser tab keeps its own menu wherever the UI
 * does not offer one itself (the rows and headers that carry an action menu open it on right-click).
 */
export function suppressNativeContextMenu(platform: PlatformAdapter): void {
  if (platform.kind !== "tauri") return;
  document.addEventListener("contextmenu", (event) => {
    if (usesNativeEditing(event.target)) return;
    event.preventDefault();
  });
}
