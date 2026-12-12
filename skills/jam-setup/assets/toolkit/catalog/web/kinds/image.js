// The image kind: pan and zoom viewer, plain thumbnail, and side-by-side, divider and toggle
// comparison. Registered like any other kind (see media-kinds.js).
import { useContext } from 'preact/hooks';
import { html, useEffect, useRef, useState, Icon, useDialog, readPref, writePref } from '../core.js';
import { useViewer } from '../controller.js';
import { registerMediaKind } from '../media-kinds.js';
import { Msg, StageFullscreen } from '../viewers.js';
import { sideLabel, SideError } from '../compare.js';
import { SpriteCompare, SpriteThumb, SpriteViewer } from './sprite.js';
import { wheelZoom, wheelPan, pinchHandlers, usePointerGestures, touchedRecently, zoomView } from '../gestures.js';
import { TrimmedImage } from './trim.js';
import { preloadImage, useImage, widthFor } from '../images.js';
import { cropFits, CroppedImage } from './crop.js';

// ---------- 2D image: fit, zoom around pointer, pan, 1:1; controlled or uncontrolled view ----------
// Magnified, an image shows its own pixels (nearest neighbour): smoothing would blur detail it does
// not have. Shown smaller, it is smoothed unless the project's display keeps hard texels.
export function ImageViewer({ src, crop, label, view: extView, onView, viewerId, shows, onStatus, inComparison = false }) {
  const box = useRef();
  // A single image on a page whose stage can fill the screen offers that; a comparison has its own button.
  const stageFull = useContext(StageFullscreen);
  const stage = inComparison ? null : stageFull;
  const [nonce, setNonce] = useState(0);
  const [localView, setLocalView] = useState(null);
  const view = extView !== undefined ? extView : localView;
  const setView = onView ?? setLocalView;
  const [, force] = useState(0);
  useEffect(() => { const ro = new ResizeObserver(() => force((n) => n + 1)); ro.observe(box.current); return () => ro.disconnect(); }, []);
  // The picture is fetched as wide as it is drawn (see images.js); `pixels` is set below, once the
  // view is known, and the first render only measures.
  const [pixels, setPixels] = useState(undefined);
  const picture = useImage(src, pixels, nonce);
  const source = picture.picture;
  const outside = crop && source && !cropFits(crop, source.w, source.h);
  const natural = outside ? null : crop && source ? { w: crop[2], h: crop[3] } : source && { w: source.w, h: source.h };
  const failed = !source && picture.error;
  const error = outside ? `Crop lies outside the ${source.w}×${source.h} image`
    : failed ? 'Image could not be decoded or loaded' : null;
  const status = error ? 'error' : natural ? 'ready' : 'loading';
  useEffect(() => { onStatus?.(status); }, [status]);
  const fit = () => {
    if (!natural || !box.current) return null;
    const r = box.current.getBoundingClientRect();
    // Magnified, an image fits in whole steps, so each of its pixels is drawn the same size.
    const room = Math.min((r.width - 24) / natural.w, (r.height - 24) / natural.h, 4);
    const scale = room >= 1 ? Math.floor(room) : room;
    return { scale, x: (r.width - natural.w * scale) / 2, y: (r.height - natural.h * scale) / 2 };
  };
  const v = view ?? fit();
  const imageStyle = () => {
    if (!v || !natural) return 'opacity:0';
    const pixelated = v.scale > 1 ? '; image-rendering: pixelated' : '';
    const [x, y, w, h] = crop ?? [0, 0, source.w, source.h];
    const clip = crop ? `; clip-path: inset(${y}px ${source.w - x - w}px ${source.h - y - h}px ${x}px)` : '';
    // A copy is laid out at the original's size, so every position stays in the original's pixels.
    return `width: ${source.w}px; height: ${source.h}px; transform: translate(${v.x - x * v.scale}px, ${v.y - y * v.scale}px) scale(${v.scale}); opacity: 1${pixelated}${clip}`;
  };
  // How many device pixels the whole picture spans as drawn; before it is known, about the box's width.
  useEffect(() => {
    const r = box.current?.getBoundingClientRect();
    if (!r?.width) return;
    const dpr = window.devicePixelRatio || 1;
    const want = Math.ceil((v && source ? v.scale * source.w : r.width) * dpr);
    // Only a change of copy width matters: zooming within one does not render again.
    if (pixels === undefined || widthFor(want) !== widthFor(pixels)) setPixels(want);
  });
  const center = () => { const r = box.current.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
  const zoomAt = (factor, cx, cy) => { if (!v) return; const scale = Math.min(32, Math.max(0.05, v.scale * factor)); const k = scale / v.scale; setView({ scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k }); };
  const oneToOne = () => { const [cx, cy] = center(); setView({ scale: 1, x: cx - natural.w / 2, y: cy - natural.h / 2 }); };
  useEffect(() => {
    const el = box.current;
    // A trackpad's two-finger slide pans; a pinch (which arrives as a wheel event with ctrlKey) or
    // Ctrl/⌘ with a mouse wheel zooms around the pointer.
    const wheel = (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(wheelZoom(e), e.clientX - r.left, e.clientY - r.top);
      else if (v) { const [dx, dy] = wheelPan(e); setView({ ...v, x: v.x - dx, y: v.y - dy }); }
    };
    const pinch = pinchHandlers((factor, e) => { const r = el.getBoundingClientRect(); zoomAt(factor, e.clientX - r.left, e.clientY - r.top); });
    el.addEventListener('wheel', wheel, { passive: false });
    for (const [name, handler] of Object.entries(pinch)) el.addEventListener(name, handler);
    return () => { el.removeEventListener('wheel', wheel); for (const [name, handler] of Object.entries(pinch)) el.removeEventListener(name, handler); };
  });
  // A drag pans; two fingers pinch around their midpoint; a double tap (or double click) toggles
  // between the fit and actual size.
  const fitOrActual = () => (view ? setView(null) : natural && oneToOne());
  usePointerGestures(box, { view: () => v, setView, doubleTap: fitOrActual, ignore: '.viewer-tools' });
  const onKey = (e) => {
    if (e.key === '+' || e.key === '=') zoomAt(1.25, ...center());
    else if (e.key === '-') zoomAt(0.8, ...center());
    else if (e.key === '0') setView(null);
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  const stateError = outside ? error : failed ? `Failed to load ${shows?.path ?? src}` : null;
  // An agent's capture waits for the picture it asked for, not a copy shown meanwhile.
  useViewer(viewerId, () => ({ kind: 'image', status: status === 'ready' && picture.loading ? 'loading' : status, error: stateError, shows, ...(crop ? { crop } : {}), natural: natural ? { width: natural.w, height: natural.h } : null, zoom: v ? { scale: +v.scale.toFixed(4), x: Math.round(v.x), y: Math.round(v.y) } : null, controls: ['zoom'] }),
    (c) => { if (c.zoom) { if (c.zoom.fit) setView(null); else setView({ scale: c.zoom.scale ?? v?.scale ?? 1, x: c.zoom.x ?? v?.x ?? 0, y: c.zoom.y ?? v?.y ?? 0 }); return true; } return false; });
  return html`<div class="viewer viewer-2d" ref=${box} tabindex="0" data-viewer-input aria-label=${label ?? 'Image'} onDblClick=${() => { if (!touchedRecently()) fitOrActual(); }} onKeyDown=${onKey}>
    <${Msg} status=${status} error=${error} onRetry=${outside ? null : () => setNonce(nonce + 1)} />
    ${source && html`<img key=${src} src=${source.src} draggable="false" alt="" style=${imageStyle()} />`}
    ${natural && html`<div class="viewer-tools">
      <button class="tool" onClick=${() => setView(null)} title="Fit (0)">Fit</button>
      <button class="tool" onClick=${oneToOne} title="Actual size">1:1</button>
      <span class="tool-readout">${Math.round((v?.scale ?? 1) * 100)}%</span>
      ${stage && html`<button class="tool icon" onClick=${() => stage.setFull(!stage.full)} aria-label=${stage.full ? 'Exit full screen' : 'Full screen'} title=${stage.full ? 'Exit full screen' : 'Full screen'}><${Icon} name=${stage.full ? 'collapse' : 'expand'} size=${14} /></button>`}
    </div>`}
  </div>`;
}

// Image comparison: side by side (linked zoom), divider, or toggle; fullscreen keeps the mode.
// The mode and full-screen buttons sit over the bottom-left corner of the (first) image, clear of the
// viewers' own tools (top right), the toggle's side tag (top left) and the divider's handle (middle).
// The reviewer's last chosen mode is remembered in this browser and opens the next comparison.
const MODES = [['side', 'Side by side', 'sideBySide'], ['divider', 'Divider', 'split'], ['toggle', 'Toggle', 'swap']];
const MODE_PREF = 'image-compare-mode';
export function ImageCompare({ a, b, labels, mark, control }) {
  const [mode, setModeState] = useState(null);
  const [divider, setDivider] = useState(50);
  const [showB, setShowB] = useState(true);
  const stage = useContext(StageFullscreen);
  const [ownFull, setOwnFull] = useState(false);
  const full = stage ? stage.full : ownFull;
  const setFull = stage ? stage.setFull : setOwnFull;
  const [view, setView] = useState(null);
  const key = JSON.stringify([a.url, a.crop, b.url, b.crop]);
  // Toggle and divider zoom together, so flipping or switching between them keeps the detail in view.
  const [zoom, setZoom] = useState(null);
  useEffect(() => { setZoom(null); }, [key]);
  // Each side is fetched about as wide as the window shows it (see images.js); its size is the original's.
  const pixels = Math.ceil(window.innerWidth * (window.devicePixelRatio || 1) * (zoom?.scale ?? 1));
  const pictureA = useImage(a.status === 'ok' ? a.url : null, pixels);
  const pictureB = useImage(b.status === 'ok' ? b.url : null, pixels);
  const dimsOf = (side, picture) => {
    if (side.status !== 'ok') return null;
    if (!picture.picture) return picture.error ? { error: 'Image could not be decoded or loaded' } : null;
    const sourceSize = [picture.picture.w, picture.picture.h];
    if (side.crop && !cropFits(side.crop, ...sourceSize)) return { error: `Crop lies outside the ${sourceSize.join('×')} image` };
    return { sourceSize, size: side.crop?.slice(2) ?? sourceSize, src: picture.picture.src };
  };
  const dimA = dimsOf(a, pictureA);
  const dimB = dimsOf(b, pictureB);
  const both = a.status === 'ok' && b.status === 'ok' && !dimA?.error && !dimB?.error;
  const aligned = both && dimA?.size && dimB?.size && dimA.size[0] === dimB.size[0] && dimA.size[1] === dimB.size[1];
  const left = dimA?.error ? { ...a, status: 'invalid', error: dimA.error } : { ...a, sourceSize: dimA?.sourceSize, src: dimA?.src };
  const right = dimB?.error ? { ...b, status: 'invalid', error: dimB.error } : { ...b, sourceSize: dimB?.sourceSize, src: dimB?.src };
  // A pair opens in the mode the reviewer last chose in this browser, whatever its sizes; without
  // one, same-size images open on the divider and others side by side. A partial pair is side by side.
  const m = both ? control?.mode ?? mode ?? readPref(MODE_PREF, MODES.map(([k]) => k)) ?? (aligned ? 'divider' : 'side') : 'side';
  useEffect(() => { if (control?.divider != null) setDivider(Math.max(0, Math.min(100, control.divider))); if (control?.side) setShowB(control.side === 'b'); }, [control?.divider, control?.side]);
  const setMode = (x) => { setModeState(x); writePref(MODE_PREF, x); };
  // Inline, divider and toggle frames take the images' shape so neither letterboxes on a narrow
  // screen; full screen fills the window instead.
  const ratio = aligned ? `${dimA.size[0]} / ${dimA.size[1]}` : null;
  useEffect(() => {
    mark('a')(left.status !== 'ok' ? 'error' : dimA?.size && !pictureA.loading ? 'ready' : 'loading');
    mark('b')(right.status !== 'ok' ? 'error' : dimB?.size && !pictureB.loading ? 'ready' : 'loading');
  }, [left.status, right.status, !!dimA?.size, !!dimB?.size, pictureA.loading, pictureB.loading]);
  const modes = (inFull) => html`<div class="cmp-modes">
    <span role="radiogroup" aria-label="Comparison mode">${MODES.map(([k, l, icon]) => html`<button role="radio" aria-checked=${m === k} aria-label=${l} data-tip=${l} class=${m === k ? 'on' : ''} disabled=${k !== 'side' && !both} onClick=${() => setMode(k)}><${Icon} name=${icon} size=${15} /></button>`)}</span>
    <button class="full-btn" onClick=${() => setFull(!inFull)} aria-label=${inFull ? 'Exit full screen' : 'Full screen'} data-tip=${inFull ? 'Exit full screen' : 'Full screen'}><${Icon} name=${inFull ? 'collapse' : 'expand'} size=${15} /></button>
  </div>`;
  const body = (inFull) => html`<div class=${`cmp${inFull ? ' full' : ''}`}>
    ${both && !aligned && dimA?.size && dimB?.size && html`<div class="muted small cmp-dims">${dimA.size.join('×')} vs ${dimB.size.join('×')}</div>`}
    <div class="cmp-stage">
    ${m === 'side' && html`<div class="cmp-side">
      <div class="cmp-stage">${sideLabel(left, labels[0])}${left.status === 'ok' ? html`<${ImageViewer} src=${left.url} crop=${left.crop} view=${view} onView=${setView} inComparison />` : html`<${SideError} side=${left} />`}${modes(inFull)}</div>
      <div>${sideLabel(right, labels[1])}${right.status === 'ok' ? html`<${ImageViewer} src=${right.url} crop=${right.crop} view=${view} onView=${setView} inComparison />` : html`<${SideError} side=${right} />`}</div>
    </div>`}
    ${m === 'divider' && html`<${Divider} a=${left} b=${right} labels=${labels} value=${divider} onChange=${setDivider} ratio=${inFull ? null : ratio} zoom=${zoom} setZoom=${setZoom} />`}
    ${m === 'toggle' && html`<${Toggle} a=${left} b=${right} labels=${labels} showB=${showB} onFlip=${() => setShowB(!showB)} ratio=${inFull ? null : ratio} zoom=${zoom} setZoom=${setZoom} />`}
    ${m !== 'side' && modes(inFull)}
    </div>
  </div>`;
  if (stage) return body(full);
  return html`${body(false)}${full && html`<${FullScreen} onClose=${() => setFull(false)}>${body(true)}<//>`}`;
}

function FullScreen({ onClose, children }) {
  const ref = useDialog(onClose);
  return html`<div class="scrim dark fullscreen" onPointerDown=${(e) => e.target === e.currentTarget && onClose()}><div class="dialog full" ref=${ref} role="dialog" aria-modal="true" aria-label="Full screen comparison">
    <header class="dialog-h"><span class="push"></span><button class="icon-btn" onClick=${onClose} aria-label="Close full screen" autofocus><${Icon} name="x" /></button></header>
    <div class="compare-body">${children}</div></div></div>`;
}

// Drawn from the loaded picture (a copy, laid out at the original's size), once there is one.
function ComparisonImage({ side, label, style }) {
  if (!side.src) return null;
  if (!side.crop) return html`<img class="comparison-image" src=${side.src} alt=${label} draggable="false" style=${style} />`;
  return side.sourceSize ? html`<${CroppedImage} className="comparison-image" src=${side.src}
    crop=${side.crop} size=${side.sourceSize} label=${label} style=${style} />` : null;
}

// The zoom of a toggle or divider frame: at fit the picture fills the frame (`zoom` null); zoomed,
// it never leaves a gap at an edge. Returns the layer's transform, a Fit button while zoomed, and
// the +, - and 0 keys.
function useFrameZoom(box, zoom, setZoom, { tap, drag }) {
  const current = zoom ?? { scale: 1, x: 0, y: 0 };
  const settle = (v) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || v.scale <= 1.001) return setZoom(null);
    const clamp = (p, size) => Math.min(0, Math.max(size - size * v.scale, p));
    setZoom({ scale: v.scale, x: clamp(v.x, r.width), y: clamp(v.y, r.height) });
  };
  usePointerGestures(box, { view: () => current, setView: settle, min: 1, tap, drag, ignore: '.viewer-tools' });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Ctrl/⌘ with the wheel (a trackpad pinch) zooms; a slide pans once zoomed and otherwise
    // scrolls the page as usual.
    const wheel = (e) => {
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); settle(zoomView(current, wheelZoom(e), e.clientX - r.left, e.clientY - r.top, 1)); }
      else if (zoom) { e.preventDefault(); const [dx, dy] = wheelPan(e); settle({ ...current, x: current.x - dx, y: current.y - dy }); }
    };
    const pinch = pinchHandlers((factor, e) => { const r = el.getBoundingClientRect(); settle(zoomView(current, factor, e.clientX - r.left, e.clientY - r.top, 1)); });
    el.addEventListener('wheel', wheel, { passive: false });
    for (const [name, handler] of Object.entries(pinch)) el.addEventListener(name, handler);
    return () => { el.removeEventListener('wheel', wheel); for (const [name, handler] of Object.entries(pinch)) el.removeEventListener(name, handler); };
  });
  const middle = () => { const r = box.current.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
  return {
    style: zoom ? `transform: translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` : '',
    fit: zoom && html`<div class="viewer-tools"><button class="tool" onClick=${(e) => { e.stopPropagation(); setZoom(null); }} title="Fit (0)">Fit</button><span class="tool-readout">${Math.round(zoom.scale * 100)}%</span></div>`,
    key: (e) => {
      if (e.key === '+' || e.key === '=') settle(zoomView(current, 1.25, ...middle(), 1));
      else if (e.key === '-') settle(zoomView(current, 0.8, ...middle(), 1));
      else if (e.key === '0') setZoom(null);
      else return;
      e.preventDefault(); e.stopPropagation();
    },
  };
}

// Toggle: one frame showing one side; clicking or tapping the image (or Space/Enter on it) shows the other.
// Two fingers (or a pinch, Ctrl/⌘ with the wheel) zoom it, a drag pans once zoomed.
function Toggle({ a, b, labels, showB, onFlip, ratio, zoom, setZoom }) {
  const box = useRef();
  const [label, other] = showB ? [labels[1], labels[0]] : [labels[0], labels[1]];
  const side = showB ? b : a;
  const layer = useFrameZoom(box, zoom, setZoom, { tap: onFlip });
  return html`<div class="cmp-one">
    <div class="toggle-caps">${sideLabel(side, label)}</div>
    <div class="frame flip" ref=${box} role="button" tabindex="0" aria-pressed=${showB} aria-label=${`Showing ${label}. Show ${other}`} title=${`Show ${other}`} style=${ratio ? `aspect-ratio: ${ratio}` : ''}
      onKeyDown=${(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) onFlip(); } else layer.key(e); }}>
      <div class="zoom-layer" style=${layer.style}><${ComparisonImage} side=${side} label=${label} /></div>
      ${layer.fit}
      <span class="frame-tag" aria-hidden="true"><span class=${`ab${showB ? '' : ' on'}`}></span><span class=${`ab${showB ? ' on' : ''}`}></span>${label}</span>
      <span class="frame-hint" aria-hidden="true">${matchMedia('(pointer: coarse)').matches ? 'Tap' : 'Click'} to show ${other}</span>
    </div>
  </div>`;
}

// Divider: one finger or the mouse drags the divider (a tap places it); two fingers (or a pinch,
// Ctrl/⌘ with the wheel) zoom both sides together, and a slide pans them once zoomed.
function Divider({ a, b, labels, value, onChange, ratio, zoom, setZoom }) {
  const box = useRef();
  const set = (e) => { const r = box.current.getBoundingClientRect(); onChange(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100))); };
  const layer = useFrameZoom(box, zoom, setZoom, { tap: set, drag: set });
  return html`<div class="cmp-one"><div class="slider-caps">${sideLabel(a, labels[0])}${sideLabel(b, labels[1])}</div>
    <div class="slider" ref=${box} style=${ratio ? `aspect-ratio: ${ratio}` : ''}>
      <div class="zoom-layer" style=${layer.style}><${ComparisonImage} side=${a} label=${labels[0]} /></div>
      <div class="split-layer" style=${`clip-path: inset(0 0 0 ${value}%)`}><div class="zoom-layer" style=${layer.style}><${ComparisonImage} side=${b} label=${labels[1]} /></div></div>
      ${layer.fit}
      <div class="slider-bar" style=${`left:${value}%`}></div>
      <div class="slider-handle" role="slider" tabindex="0" aria-label=${`Divider: ${labels[0]} left, ${labels[1]} right`} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(value)} style=${`left:${value}%`}
        onKeyDown=${(e) => { const d = e.key === 'ArrowLeft' ? -5 : e.key === 'ArrowRight' ? 5 : e.key === 'Home' ? -100 : e.key === 'End' ? 100 : 0; if (d) { onChange(Math.max(0, Math.min(100, value + d))); e.preventDefault(); e.stopPropagation(); } }}></div>
    </div></div>`;
}


// An image that carries a `sheet` is an animation cut from it (sprite.js): it plays, compares in
// step and shows its first frame as a thumbnail.
registerMediaKind('image', {
  icon: 'M3 4h14v12H3z M3 13l4-4 3 3 2-2 5 5',
  controls: ['zoom', 'animation', 'sprite'],
  viewer: ({ media, label, ...rest }) => media.sheet
    ? html`<${SpriteViewer} src=${media.url} sheet=${media.sheet} label=${label ?? media.id} ...${rest} />`
    : html`<${ImageViewer} src=${media.url} crop=${media.crop} label=${label ?? media.id} ...${rest} />`,
  // A tile asks for a copy about its own size; a card that fills its box, for a screen-sized one.
  thumbnail: ({ asset, size, fill }) => asset.sheet ? html`<${SpriteThumb} asset=${asset} />` : html`<${TrimmedImage} key=${JSON.stringify([asset.url, asset.crop])} src=${asset.url} crop=${asset.crop} width=${fill ? widthFor(400 * (window.devicePixelRatio || 1)) : widthFor((size ?? 64) * (window.devicePixelRatio || 1))} />`,
  // The next view's picture, as wide as the window would show it.
  preload: (media) => { if (!media.sheet) preloadImage(media.url, widthFor(window.innerWidth * (window.devicePixelRatio || 1))); },
  compare: (props) => (props.a.sheet || props.b.sheet ? html`<${SpriteCompare} ...${props} />` : html`<${ImageCompare} ...${props} />`),
  components: { ImageViewer, SpriteViewer },
});
