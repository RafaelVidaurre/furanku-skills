// Reads an Aseprite file (.aseprite / .ase) in the page, for projects that keep sprites in
// Aseprite's own format (the kind is optional: nothing uses it until a project links such a file): every frame composited from its visible
// layers, frame durations, and tags as clips. Follows the published file format
// (github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md). Supported: RGBA, grayscale and
// indexed sprites; raw, linked and compressed cels; layer and cel opacity; groups; z-index.
// Blend modes other than normal are drawn as normal and named in `warnings`; tilemap cels are
// skipped and named there too.

const inflate = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());

/**
 * `exclude`: a regular expression; a layer whose name, or the name of a group above it, matches is
 * not drawn (a project's convention for reference backdrops, guides and the like).
 * `pick(tags, frameCount)`: the frame indexes to draw (default every frame). Cels are inflated only
 * for the frames drawn, so a card that needs one frame does not decode a whole animation.
 */
export async function decodeAseprite(buffer, { exclude, pick } = {}) {
  const skip = exclude ? new RegExp(exclude) : null;
  const v = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  if (buffer.byteLength < 128 || v.getUint16(4, true) !== 0xa5e0) throw new Error('Not an Aseprite file');
  const frameCount = v.getUint16(6, true);
  const width = v.getUint16(8, true);
  const height = v.getUint16(10, true);
  const depth = v.getUint16(12, true);
  const headerFlags = v.getUint32(14, true);
  const transparentIndex = u8[28];
  if (![32, 16, 8].includes(depth)) throw new Error(`Unsupported color depth ${depth}`);
  const layerOpacityValid = (headerFlags & 1) !== 0;
  const str = (at) => { const n = v.getUint16(at, true); return { value: new TextDecoder().decode(u8.subarray(at + 2, at + 2 + n)), end: at + 2 + n }; };

  const layers = [];
  const palette = [];
  const tags = [];
  const warnings = new Set();
  const frames = []; // { duration, cels: [{ layer, x, y, opacity, z, w, h, pixels }] }
  let at = 128;
  for (let f = 0; f < frameCount; f++) {
    const start = at;
    const size = v.getUint32(at, true);
    if (v.getUint16(at + 4, true) !== 0xf1fa) throw new Error(`Frame ${f} has a bad header`);
    const oldChunks = v.getUint16(at + 6, true);
    const duration = v.getUint16(at + 8, true) || 100;
    const newChunks = v.getUint32(at + 12, true);
    const chunks = newChunks || oldChunks;
    const cels = [];
    at += 16;
    for (let c = 0; c < chunks; c++) {
      const csize = v.getUint32(at, true);
      const type = v.getUint16(at + 4, true);
      const d = at + 6;
      if (type === 0x2004) {
        const flags = v.getUint16(d, true);
        const ltype = v.getUint16(d + 2, true);
        const level = v.getUint16(d + 4, true);
        const blend = v.getUint16(d + 10, true);
        const opacity = layerOpacityValid ? u8[d + 12] : 255;
        layers.push({ flags, type: ltype, level, blend, opacity, name: str(d + 16).value });
      } else if (type === 0x2005) {
        const layer = v.getUint16(d, true);
        const x = v.getInt16(d + 2, true); const y = v.getInt16(d + 4, true);
        const opacity = u8[d + 6];
        const ctype = v.getUint16(d + 7, true);
        const z = v.getInt16(d + 9, true);
        const body = d + 16;
        if (ctype === 0 || ctype === 2) {
          const w = v.getUint16(body, true); const h = v.getUint16(body + 2, true);
          const raw = u8.subarray(body + 4, at + csize);
          cels.push({ layer, x, y, opacity, z, w, h, raw, compressed: ctype === 2 });
        } else if (ctype === 1) {
          cels.push({ layer, x, y, opacity, z, link: v.getUint16(body, true) });
        } else if (ctype === 3) warnings.add('tilemap layers are not drawn');
      } else if (type === 0x2018) {
        const n = v.getUint16(d, true);
        let p = d + 10;
        const dirs = ['forward', 'reverse', 'pingpong', 'pingpong_reverse'];
        for (let i = 0; i < n; i++) {
          const from = v.getUint16(p, true); const to = v.getUint16(p + 2, true); const dir = u8[p + 4];
          const name = str(p + 17);
          tags.push({ name: name.value, from, to, ...(dir > 0 && dirs[dir] ? { direction: dirs[dir] } : {}) });
          p = name.end;
        }
      } else if (type === 0x2019) {
        const first = v.getUint32(d + 4, true); const last = v.getUint32(d + 8, true);
        let p = d + 20;
        for (let i = first; i <= last; i++) {
          const flags = v.getUint16(p, true);
          palette[i] = [u8[p + 2], u8[p + 3], u8[p + 4], u8[p + 5]];
          p += 6;
          if (flags & 1) p = str(p).end;
        }
      } else if (type === 0x0004 && palette.length === 0) {
        const packets = v.getUint16(d, true);
        let p = d + 2; let index = 0;
        for (let k = 0; k < packets; k++) {
          index += u8[p]; const n = u8[p + 1] || 256; p += 2;
          for (let i = 0; i < n; i++, index++, p += 3) palette[index] = [u8[p], u8[p + 1], u8[p + 2], 255];
        }
      }
      at += csize;
    }
    frames.push({ duration, cels });
    at = start + size;
  }

  // A layer shows when it and every group above it are visible; reference layers never show.
  const visible = layers.map((layer, i) => {
    if (!(layer.flags & 1) || (layer.flags & 64) || layer.type !== 0 || skip?.test(layer.name)) return false;
    let level = layer.level;
    for (let j = i - 1; j >= 0 && level > 0; j--) if (layers[j].level < level) { if (!(layers[j].flags & 1) || skip?.test(layers[j].name)) return false; level = layers[j].level; }
    return true;
  });
  const rgba = (cel, i, background) => {
    if (depth === 32) return [cel.pixels[i * 4], cel.pixels[i * 4 + 1], cel.pixels[i * 4 + 2], cel.pixels[i * 4 + 3]];
    if (depth === 16) return [cel.pixels[i * 2], cel.pixels[i * 2], cel.pixels[i * 2], cel.pixels[i * 2 + 1]];
    const index = cel.pixels[i];
    if (index === transparentIndex && !background) return [0, 0, 0, 0];
    return palette[index] ?? [0, 0, 0, 0];
  };
  const wanted = new Set(pick ? pick(tags, frames.length) : frames.map((_, f) => f));
  const pixelsOf = async (cel) => (cel.pixels ??= cel.compressed ? await inflate(cel.raw) : cel.raw.slice());
  const out = [];
  for (const [f, frame] of frames.entries()) {
    if (!wanted.has(f)) { out.push({ duration: frame.duration, image: null, index: f }); continue; }
    const image = new ImageData(width, height);
    const px = image.data;
    // A linked cel draws its source cel (same layer, an earlier frame); each source inflates once.
    const cels = frame.cels.map((cel) => ({ src: cel.link != null ? frames[cel.link]?.cels.find((c) => c.layer === cel.layer && c.raw) : cel, layer: cel.layer, z: cel.z }))
      .filter((cel) => cel.src?.raw && visible[cel.layer])
      .sort((a, b) => (a.layer + a.z) - (b.layer + b.z) || a.z - b.z);
    for (const { src, layer: index } of cels) {
      const cel = { ...src, pixels: await pixelsOf(src) };
      const layer = layers[index];
      if (layer.blend !== 0) warnings.add(`layer "${layer.name}" uses a blend mode drawn here as normal`);
      const k = (cel.opacity / 255) * (layer.opacity / 255);
      const background = (layer.flags & 8) !== 0;
      for (let cy = 0; cy < cel.h; cy++) {
        const y = cel.y + cy; if (y < 0 || y >= height) continue;
        for (let cx = 0; cx < cel.w; cx++) {
          const x = cel.x + cx; if (x < 0 || x >= width) continue;
          const [r, g, b, a] = rgba(cel, cy * cel.w + cx, background);
          const sa = (a / 255) * k; if (sa <= 0) continue;
          const o = (y * width + x) * 4;
          const da = px[o + 3] / 255;
          const oa = sa + da * (1 - sa);
          px[o] = (r * sa + px[o] * da * (1 - sa)) / oa;
          px[o + 1] = (g * sa + px[o + 1] * da * (1 - sa)) / oa;
          px[o + 2] = (b * sa + px[o + 2] * da * (1 - sa)) / oa;
          px[o + 3] = oa * 255;
        }
      }
    }
    out.push({ duration: frame.duration, image, index: f });
  }
  return { width, height, frames: out, tags, warnings: [...warnings] };
}

const ALL = 'All frames';

/** The frame indexes a tag plays, in order. */
function sequence(tag) {
  const up = []; for (let i = tag.from; i <= tag.to; i++) up.push(i);
  const down = up.slice().reverse();
  if (tag.direction === 'reverse') return down;
  if (tag.direction === 'pingpong') return [...up, ...down.slice(1, -1)];
  if (tag.direction === 'pingpong_reverse') return [...down, ...up.slice(1, -1)];
  return up;
}

/**
 * Lays the frames out as one sheet and gives each tag (and "All frames") the catalog's sheet form
 * ({ fps, loop, frames: [{ region, duration }] }, see src/catalog/model/sheet.ts), so the sprite
 * player plays it. Frames of equal length play at their rate; mixed lengths play in milliseconds.
 */
export function toClips(decoded) {
  const { width, height, frames, tags } = decoded;
  const columns = Math.max(1, Math.ceil(Math.sqrt(frames.length)));
  const canvas = document.createElement('canvas');
  canvas.width = width * columns; canvas.height = height * Math.ceil(frames.length / columns);
  const ctx = canvas.getContext('2d');
  const regions = frames.map((frame, i) => {
    const x = (i % columns) * width; const y = Math.floor(i / columns) * height;
    ctx.putImageData(frame.image, x, y);
    return [x, y, width, height];
  });
  const sheetOf = (indexes) => {
    const ms = indexes.map((i) => frames[i].duration);
    const even = ms.every((d) => d === ms[0]);
    return even
      ? { fps: 1000 / ms[0], loop: true, frames: indexes.map((i) => ({ region: regions[i] })) }
      : { fps: 1000, loop: true, frames: indexes.map((i, k) => ({ region: regions[i], duration: ms[k] })) };
  };
  const usable = tags.filter((t) => t.from <= t.to && t.to < frames.length);
  const sheets = Object.fromEntries(usable.map((t) => [t.name, sheetOf(sequence(t))]));
  // "All frames" is offered only when no tag already plays every frame.
  const whole = usable.some((t) => t.from === 0 && t.to === frames.length - 1);
  if (!whole || usable.length === 0) sheets[ALL] = sheetOf(frames.map((_, i) => i));
  const clips = [...usable.map((t) => t.name).filter((n, i, all) => all.indexOf(n) === i), ...(sheets[ALL] ? [ALL] : [])];
  return { canvas, sheets, clips, warnings: decoded.warnings };
}

/** The clip shown first: the one asked for, else a tag called "idle", else the first tag. */
export const firstClip = (clips, wanted) =>
  clips.find((c) => c === wanted) ?? clips.find((c) => c.toLowerCase() === 'idle') ?? clips[0];

/**
 * Only the frame a card shows: the first frame of the tag asked for, else of one called "idle", else
 * of the first tag, else frame 0. Decodes that one frame, so a list of cards stays quick.
 */
export async function asepritePoster(buffer, { exclude, tag } = {}) {
  let chosen = 0;
  const decoded = await decodeAseprite(buffer, {
    exclude,
    pick: (tags) => {
      const name = firstClip(tags.map((t) => t.name), tag);
      const t = tags.find((x) => x.name === name);
      chosen = t ? (t.direction === 'reverse' || t.direction === 'pingpong_reverse' ? t.to : t.from) : 0;
      return [chosen];
    },
  });
  const canvas = document.createElement('canvas');
  canvas.width = decoded.width; canvas.height = decoded.height;
  const image = decoded.frames[chosen]?.image;
  if (image) canvas.getContext('2d').putImageData(image, 0, 0);
  return { canvas, sheet: { fps: 1, loop: true, frames: [{ region: [0, 0, decoded.width, decoded.height] }] } };
}
