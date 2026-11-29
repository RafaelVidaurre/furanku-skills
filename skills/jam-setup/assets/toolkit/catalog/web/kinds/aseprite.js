// The aseprite kind: sprites kept in Aseprite's own file format (.aseprite, .ase), decoded in the
// page and played by the sprite player, one clip per tag. Optional: it shows only files a project
// links. A link's `meta.tag` names the clip its viewer and card open on (else "idle", else the first).
import { html, useEffect, useState } from '../core.js';
import { registerMediaKind } from '../media-kinds.js';
import { SpriteViewer, SpriteThumb } from './sprite.js';
import { decodeAseprite, toClips, firstClip } from '../aseprite.js';

const decoded = new Map();
function loadAseprite(url) {
  if (!decoded.has(url)) {
    const job = fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`The sprite could not be loaded (${r.status})`); return r.arrayBuffer(); })
      .then(decodeAseprite).then(toClips)
      .then((clips) => new Promise((ok, fail) => clips.canvas.toBlob((blob) => (blob ? ok({ ...clips, url: URL.createObjectURL(blob) }) : fail(new Error('The sprite could not be drawn'))))));
    decoded.set(url, job);
    job.catch(() => decoded.delete(url));
  }
  return decoded.get(url);
}

function useAseprite(url) {
  const [state, setState] = useState({ url, data: null, error: null });
  useEffect(() => {
    let live = true;
    setState({ url, data: null, error: null });
    loadAseprite(url).then((data) => live && setState({ url, data, error: null }), (e) => live && setState({ url, data: null, error: e.message }));
    return () => { live = false; };
  }, [url]);
  return state.url === url ? state : { url, data: null, error: null };
}

const LOADING = { fps: 1, loop: true, frames: [] };

function AsepriteViewer({ media, context, initialState, ...rest }) {
  const { data, error } = useAseprite(media.url);
  const [picked, setPicked] = useState(null);
  const [start, setStart] = useState(initialState);
  const current = data ? (data.clips.includes(picked) ? picked : firstClip(data.clips, media.tag ?? context?.link?.meta?.tag)) : null;
  const clips = data && { names: data.clips, current, pick: (name, animation) => { setStart(animation && Object.keys(animation).length ? { animation } : undefined); setPicked(name); } };
  return html`<${SpriteViewer} kind="aseprite" key=${current ?? ''} src=${data?.url ?? null} sheet=${data ? data.sheets[current] : LOADING} clips=${clips} error=${error} initialState=${start} ...${rest} />`;
}

function AsepriteThumb({ asset }) {
  const { data, error } = useAseprite(asset.url);
  if (error) return null;
  if (!data) return html`<span class="thumb-loading"></span>`;
  return html`<${SpriteThumb} asset=${{ url: data.url, sheet: data.sheets[firstClip(data.clips, asset.tag)] }} />`;
}

registerMediaKind('aseprite', {
  icon: 'M4 4h5v5H4z M11 4h5v5h-5z M4 11h5v5H4z M11 11h5v5h-5z',
  controls: ['zoom', 'animation', 'sprite'],
  viewer: AsepriteViewer,
  thumbnail: AsepriteThumb,
  capture: { renderer: 'catalog Aseprite player' },
});
