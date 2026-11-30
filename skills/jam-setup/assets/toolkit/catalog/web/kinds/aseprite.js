// The aseprite kind: sprites kept in Aseprite's own file format (.aseprite, .ase), decoded in the
// page and played by the sprite player, one clip per tag. Optional: it shows only files a project
// links. A link's `meta.tag` names the clip its viewer and card open on (else "idle", else the first);
// its `meta.excludeLayers`, a regular expression, names layers and groups the project does not draw.
import { html, useEffect, useState, Icon } from '../core.js';
import { registerMediaKind } from '../media-kinds.js';
import { SpriteViewer, SpriteThumb } from './sprite.js';
import { decodeAseprite, toClips, firstClip, asepritePoster } from '../aseprite.js';

const decoded = new Map();
function loadAseprite(url, exclude) {
  const key = `${url}\n${exclude ?? ''}`;
  if (!decoded.has(key)) {
    const job = fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`The sprite could not be loaded (${r.status})`); return r.arrayBuffer(); })
      .then((buffer) => decodeAseprite(buffer, { exclude })).then(toClips)
      .then((clips) => new Promise((ok, fail) => clips.canvas.toBlob((blob) => (blob ? ok({ ...clips, url: URL.createObjectURL(blob) }) : fail(new Error('The sprite could not be drawn'))))));
    decoded.set(key, job);
    job.catch(() => decoded.delete(key));
  }
  return decoded.get(key);
}

function useAseprite(url, exclude) {
  const [state, setState] = useState({ url, data: null, error: null });
  useEffect(() => {
    let live = true;
    setState({ url, data: null, error: null });
    loadAseprite(url, exclude).then((data) => live && setState({ url, data, error: null }), (e) => live && setState({ url, data: null, error: e.message }));
    return () => { live = false; };
  }, [url, exclude]);
  return state.url === url ? state : { url, data: null, error: null };
}

const LOADING = { fps: 1, loop: true, frames: [] };

function AsepriteViewer({ media, context, initialState, ...rest }) {
  const { data, error } = useAseprite(media.url, media.excludeLayers ?? context?.link?.meta?.excludeLayers);
  const [picked, setPicked] = useState(null);
  const [start, setStart] = useState(initialState);
  const current = data ? (data.clips.includes(picked) ? picked : firstClip(data.clips, media.tag ?? context?.link?.meta?.tag)) : null;
  const clips = data && { names: data.clips, current, pick: (name, animation) => { setStart(animation && Object.keys(animation).length ? { animation } : undefined); setPicked(name); } };
  return html`<${SpriteViewer} kind="aseprite" key=${current ?? ''} src=${data?.url ?? null} sheet=${data ? data.sheets[current] : LOADING} clips=${clips} error=${error} initialState=${start} ...${rest} />`;
}

// A card decodes only the frame it shows.
const posters = new Map();
function loadPoster(url, exclude, tag) {
  const key = `${url}\n${exclude ?? ''}\n${tag ?? ''}`;
  if (!posters.has(key)) {
    const job = fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`The sprite could not be loaded (${r.status})`); return r.arrayBuffer(); })
      .then((buffer) => asepritePoster(buffer, { exclude, tag }))
      .then((poster) => new Promise((ok, fail) => poster.canvas.toBlob((blob) => (blob ? ok({ url: URL.createObjectURL(blob), sheet: poster.sheet }) : fail(new Error('The sprite could not be drawn'))))));
    posters.set(key, job);
    job.catch(() => posters.delete(key));
  }
  return posters.get(key);
}
function AsepriteThumb({ asset }) {
  const [state, setState] = useState({ key: null, poster: null, error: null });
  const key = `${asset.url}\n${asset.excludeLayers ?? ''}\n${asset.tag ?? ''}`;
  useEffect(() => {
    let live = true;
    loadPoster(asset.url, asset.excludeLayers, asset.tag).then((poster) => live && setState({ key, poster, error: null }), (e) => live && setState({ key, poster: null, error: e.message }));
    return () => { live = false; };
  }, [key]);
  if (state.key === key && state.error) return html`<span class="thumb-failed" title=${state.error}><${Icon} name="warn" size=${16} /></span>`;
  if (state.key !== key || !state.poster) return html`<span class="thumb-loading" aria-label="Loading"></span>`;
  return html`<${SpriteThumb} asset=${{ url: state.poster.url, sheet: state.poster.sheet }} />`;
}

registerMediaKind('aseprite', {
  icon: 'M4 4h5v5H4z M11 4h5v5h-5z M4 11h5v5H4z M11 11h5v5h-5z',
  controls: ['zoom', 'animation', 'sprite'],
  viewer: AsepriteViewer,
  thumbnail: AsepriteThumb,
  capture: { renderer: 'catalog Aseprite player' },
});
