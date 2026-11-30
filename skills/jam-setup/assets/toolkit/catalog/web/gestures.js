// Trackpad and mouse gestures shared by the 2D viewers: a two-finger slide pans, a pinch zooms.
// A trackpad pinch arrives as a wheel event with ctrlKey set (Chrome, Firefox, Edge); Safari sends
// gesture events instead. A mouse wheel pans too; Ctrl/⌘ with the wheel zooms.

/** The zoom factor of a pinch or Ctrl/⌘ wheel step; one mouse notch is a gentle step, not a jump. */
export const wheelZoom = (e) => Math.exp(-Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode === 1 ? 16 : 1))) * 0.01);
/** How far a two-finger slide (or a plain wheel) moves the picture, in pixels. */
export const wheelPan = (e) => {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  // Shift with a vertical mouse wheel scrolls sideways, as everywhere else.
  return e.shiftKey && !e.deltaX ? [e.deltaY * k, 0] : [e.deltaX * k, e.deltaY * k];
};

/** Safari's pinch: calls `zoom(factor, event)` with the change since the last step. */
export function pinchHandlers(zoom) {
  let last = 1;
  return {
    gesturestart: (e) => { e.preventDefault(); last = 1; },
    gesturechange: (e) => { e.preventDefault(); zoom(e.scale / last, e); last = e.scale; },
  };
}
