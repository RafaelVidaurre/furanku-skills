// Gestures shared by the viewers. Trackpad and mouse: a two-finger slide pans, a pinch zooms. A
// trackpad pinch arrives as a wheel event with ctrlKey set (Chrome, Firefox, Edge); Safari sends
// gesture events instead. A mouse wheel pans too; Ctrl/⌘ with the wheel zooms. Touch: one finger
// drags, two fingers pinch (usePointerGestures).
import { useEffect, useRef } from './core.js';

/** The zoom factor of a pinch or Ctrl/⌘ wheel step; one mouse notch is a gentle step, not a jump. */
export const wheelZoom = (e) => Math.exp(-Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode === 1 ? 16 : 1))) * 0.01);
/** How far a two-finger slide (or a plain wheel) moves the picture, in pixels. */
export const wheelPan = (e) => {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  // Shift with a vertical mouse wheel scrolls sideways, as everywhere else.
  return e.shiftKey && !e.deltaX ? [e.deltaY * k, 0] : [e.deltaX * k, e.deltaY * k];
};

// Fingers on any gesture surface. iOS Safari reports a touch pinch twice, as pointers and as
// gesture events; while fingers are down the pointers own it, so the picture moves once.
let touches = 0;
let touchEnded = -Infinity;
/** Whether a touch just happened: a double tap a browser also reports as dblclick is handled once. */
export const touchedRecently = () => touches > 0 || performance.now() - touchEnded < 600;

/** Safari's trackpad pinch: calls `zoom(factor, event)` with the change since the last step. */
export function pinchHandlers(zoom) {
  let last = 1;
  return {
    gesturestart: (e) => { e.preventDefault(); last = 1; },
    gesturechange: (e) => { e.preventDefault(); if (touches === 0) zoom(e.scale / last, e); last = e.scale; },
  };
}

/** A view of a zoomable surface: image point p is drawn at `x + p * scale` in the surface. */
export const zoomView = (v, factor, cx, cy, min = 0.05, max = 32) => {
  const scale = Math.min(max, Math.max(min, v.scale * factor));
  const k = scale / v.scale;
  return { scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
};

const TAP_SLOP = 6;
const TAP_MS = 500;
const DOUBLE_TAP_MS = 320;

/**
 * Pointer gestures on a surface whose picture has a `{ scale, x, y }` view. One pointer drags: it
 * pans, or calls `drag(event)` when given (a divider). Two pointers pinch: the picture zooms around
 * their midpoint and follows it. When a finger lifts or lands mid-gesture the gesture continues
 * from where the picture is, so it never jumps. A press that does not move is a tap; two quick
 * taps of a finger are a double tap (a mouse has dblclick). Options, read on every event:
 *   view() the current view, or null before the picture is ready; setView(v); min, max zoom;
 *   pan (default true); drag(e); tap(e); doubleTap(e);
 *   ignore: a selector of controls inside the surface that keep their own pointer handling.
 */
export function usePointerGestures(ref, options) {
  const opts = useRef(options);
  opts.current = options;
  // The gesture outlives renders: every step of it sets the view, which renders again.
  const state = useRef(null);
  if (!state.current) state.current = { points: new Map(), seq: null, anchor: null, lastTap: null };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const g = state.current;
    const points = g.points;
    const local = (p) => { const r = el.getBoundingClientRect(); return { x: p.x - r.left, y: p.y - r.top }; };
    const restart = () => {
      const o = opts.current;
      const view = o.view();
      const list = [...points.values()];
      if (!view || list.length === 0) { g.anchor = null; return; }
      if (list.length === 1) g.anchor = { view, at: local(list[0]) };
      else {
        const [a, b] = list;
        g.anchor = { view, at: local({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), span: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
      }
    };
    const down = (e) => {
      const o = opts.current;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (o.ignore && e.target.closest(o.ignore)) return;
      el.setPointerCapture?.(e.pointerId);
      points.set(e.pointerId, { x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' });
      if (e.pointerType === 'touch') touches++;
      if (points.size === 1) g.seq = { start: { x: e.clientX, y: e.clientY }, t: performance.now(), moved: false, multi: false, touch: e.pointerType === 'touch' };
      else if (g.seq) g.seq.multi = true;
      restart();
    };
    const move = (e) => {
      if (!points.has(e.pointerId)) return;
      points.set(e.pointerId, { ...points.get(e.pointerId), x: e.clientX, y: e.clientY });
      const o = opts.current;
      if (g.seq && !g.seq.moved && Math.hypot(e.clientX - g.seq.start.x, e.clientY - g.seq.start.y) > TAP_SLOP) g.seq.moved = true;
      if (points.size >= 2) {
        if (!g.anchor?.span) return;
        const [a, b] = [...points.values()];
        const at = local({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        const v = g.anchor.view;
        const scale = Math.min(o.max ?? 32, Math.max(o.min ?? 0.05, v.scale * (Math.hypot(a.x - b.x, a.y - b.y) / g.anchor.span)));
        const k = scale / v.scale;
        o.setView({ scale, x: at.x - (g.anchor.at.x - v.x) * k, y: at.y - (g.anchor.at.y - v.y) * k });
        return;
      }
      if (!g.seq?.moved) return;
      // A divider follows one finger only; after a pinch the finger left behind pans.
      if (o.drag) { if (!g.seq.multi) o.drag(e); }
      else if (o.pan !== false && g.anchor && !g.anchor.span) {
        const at = local({ x: e.clientX, y: e.clientY });
        o.setView({ ...g.anchor.view, x: g.anchor.view.x + at.x - g.anchor.at.x, y: g.anchor.view.y + at.y - g.anchor.at.y });
      }
    };
    const up = (e, cancelled) => {
      const point = points.get(e.pointerId);
      if (!point) return;
      points.delete(e.pointerId);
      if (point.touch) { touches = Math.max(0, touches - 1); touchEnded = performance.now(); }
      if (points.size > 0) { restart(); return; }
      const o = opts.current;
      const press = g.seq;
      g.seq = null;
      g.anchor = null;
      if (cancelled || !press || press.moved || press.multi || performance.now() - press.t > TAP_MS) return;
      const now = performance.now();
      if (press.touch && o.doubleTap && g.lastTap && now - g.lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - g.lastTap.x, e.clientY - g.lastTap.y) < 30) {
        g.lastTap = null;
        o.doubleTap(e);
        return;
      }
      g.lastTap = { t: now, x: e.clientX, y: e.clientY };
      o.tap?.(e);
    };
    const onUp = (e) => up(e, false);
    const onCancel = (e) => up(e, true);
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
    };
  });
  // A surface that goes away mid-gesture lets its fingers go.
  useEffect(() => () => {
    for (const p of state.current.points.values()) if (p.touch) touches = Math.max(0, touches - 1);
    state.current.points.clear();
  }, []);
}
