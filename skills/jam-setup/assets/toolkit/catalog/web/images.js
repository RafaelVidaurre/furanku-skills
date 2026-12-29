// Large images reach the page as smaller copies the server makes (`?w=`, see the server's
// imageCopies.ts): a tile gets a thumbnail, a viewer a copy about as wide as it shows the picture,
// and the original only once zoom asks for more pixels than the copy holds. Pictures the page has
// shown stay here, decoded, so going back to one shows it at once.
import { retryRead, useEffect, useState } from './core.js';

const WIDTHS = [256, 1024, 2048];
export const THUMB_WIDTH = WIDTHS[0];

/** `url` asking for its copy `width` pixels wide; null asks for the original. Only media addresses have copies. */
export const copyUrl = (url, width) => (width && /^\/media\//.test(url) && !/[?&]file=/.test(url) ? `${url}${url.includes('?') ? '&' : '?'}w=${width}` : url);
/** The smallest copy width that holds `pixels` across, or null when only the original does. */
export const widthFor = (pixels) => WIDTHS.find((w) => w >= pixels) ?? null;

// Loaded pictures by address and width, least recently used first. A picture on screen is held
// and never let go; the rest are let go oldest first once they pass the budget.
const loaded = new Map();
const BUDGET = 96 * 1024 * 1024;
let kept = 0;
const trim = () => {
  for (const [key, record] of loaded) {
    if (kept <= BUDGET) return;
    if (!record.picture || record.users > 0) continue;
    URL.revokeObjectURL(record.picture.src);
    kept -= record.picture.bytes;
    loaded.delete(key);
  }
};

async function fetchPicture(url, width) {
  const { response, blob } = await retryRead(async () => {
    try {
      const response = await fetch(copyUrl(url, width), { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
      return { response, blob: await response.blob() };
    } catch (error) {
      // A broken connection can interrupt either headers or body. Decode errors are final.
      if (error instanceof TypeError || error.name === 'TimeoutError') throw Object.assign(new Error('Image transfer interrupted'), { status: 0 });
      throw error;
    }
  });
  const source = (response.headers.get('x-source-size') ?? '').split('x').map(Number);
  const src = URL.createObjectURL(blob);
  const image = new Image();
  image.src = src;
  try { await image.decode(); } catch (e) { URL.revokeObjectURL(src); throw e; }
  const [w, h] = source.length === 2 && source.every((n) => n > 0) ? source : [image.naturalWidth, image.naturalHeight];
  // `pixels`: how many the picture holds across; equal to `w` for the original.
  return { url, src, w, h, pixels: image.naturalWidth, bytes: blob.size, image };
}

/** The picture of `url` at `width` (null: the original): `{ src, w, h, pixels }`, `w`×`h` being the original's size. */
export function loadImage(url, width = null) {
  const key = `${width ?? 'full'} ${url}`;
  let record = loaded.get(key);
  if (record) { loaded.delete(key); loaded.set(key, record); return record.promise; }
  record = { users: 0, picture: null };
  record.promise = fetchPicture(url, width).then((picture) => {
    picture.record = record;
    record.picture = picture;
    kept += picture.bytes;
    trim();
    return picture;
  }, (error) => { loaded.delete(key); throw error; });
  loaded.set(key, record);
  return record.promise;
}

/** Load ahead, quietly: a picture the reviewer is likely to open next. */
export const preloadImage = (url, width) => { loadImage(url, width).catch(() => {}); };

/** The loaded picture of `url` holding the most pixels, or null. */
function bestLoaded(url) {
  let best = null;
  for (const { picture } of loaded.values()) if (picture?.url === url && (!best || picture.pixels > best.pixels)) best = picture;
  return best;
}
const sharpEnough = (picture, width) => !!picture && (picture.pixels >= picture.w || (width != null && picture.pixels >= width));

/**
 * The picture of `url` to draw `pixels` device pixels across (undefined: not measured yet, so
 * nothing is fetched). The best one already loaded shows at once; a sharper one replaces it when
 * it arrives. Changing `retry` tries a failed load again.
 */
export function useImage(url, pixels, retry = 0) {
  const [state, set] = useState(() => ({ url, picture: url ? bestLoaded(url) : null, error: null }));
  const current = state.url === url ? state : { url, picture: url ? bestLoaded(url) : null, error: null };
  const width = pixels === undefined ? undefined : widthFor(pixels);
  const enough = sharpEnough(current.picture, width);
  useEffect(() => {
    if (!url || enough || width === undefined) return;
    let live = true;
    loadImage(url, width).then(
      (picture) => live && set((s) => {
        const shown = s.url === url ? s.picture : bestLoaded(url);
        return { url, picture: shown && shown.pixels >= picture.pixels ? shown : picture, error: null };
      }),
      (error) => live && set((s) => (s.url === url && s.picture ? s : { url, picture: null, error })));
    return () => { live = false; };
  }, [url, width, enough, retry]);
  // The picture on screen is not let go.
  useEffect(() => {
    const record = current.picture?.record;
    if (!record) return;
    record.users++;
    return () => { record.users--; trim(); };
  }, [current.picture]);
  // `loading`: a sharper picture is on its way (the one shown may already be drawn).
  return { ...current, loading: !!url && !enough && width !== undefined && !current.error };
}
