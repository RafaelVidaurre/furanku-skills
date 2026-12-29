// Register the model controls, preview and plugin component at startup. Only a
// mounted viewer needs WebGL. A thumbnail can load independently of the viewer.
import { html, useEffect, useRef, useState } from '../core.js';
import { registerMediaKind } from '../media-kinds.js';
import { registerPreview } from '../previews.js';
import { LoadingViewer, UnavailableViewer } from '../viewers.js';

let viewer;
// Mount a comparison as one component, keeping both sides in their declared order.
const lazyViewer = (name) => function LazyViewer(props) {
  const [module, setModule] = useState(viewer);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (module) return;
    let live = true;
    import('./model-viewer.js').then((loaded) => {
      viewer = loaded;
      if (live) setModule(loaded);
    }, (e) => {
      if (!live) return;
      setError(e.message);
      props.onStatus?.('error');
      if (props.mark) { props.mark('a')('error'); props.mark('b')('error'); }
    });
    return () => { live = false; };
  }, []);
  if (error) return html`<${UnavailableViewer} ...${props} reload message=${`Could not load the 3D viewer. ${error}`} />`;
  if (!module) return html`<${LoadingViewer} ...${props} kind="model" />`;
  return html`<${module[name]} ...${props} />`;
};
const ModelViewer = lazyViewer('ModelViewer');
const ModelCompare = lazyViewer('ModelCompare');

function ModelThumb({ asset }) {
  const el = useRef();
  useEffect(() => {
    import('./model-thumb.js').catch(() => el.current?.classList.add('failed'));
  }, []);
  return html`<model-thumb ref=${el} src=${asset.url} files=${asset.files ? JSON.stringify(asset.files) : null} version=${asset.version ?? asset.sha256}></model-thumb>`;
}

/** What a viewer loads for a media object: its URL and the files it needs beside it. */
export const modelSrc = (media) => (media.files ? { url: media.url, files: media.files } : media.url);
// Member models in one shared space, with the optional base shown in grey.
registerPreview('assembled-mesh', (ctx) => {
  const models = ctx.members.filter((m) => m.asset.kind === 'model');
  if (!models.length) return html`<${UnavailableViewer} viewerId=${ctx.viewerId} shows=${ctx.shows} message="No member models" />`;
  return html`<${ModelViewer} srcs=${models.map((m) => modelSrc(m.asset))} ghost=${ctx.base ? [modelSrc(ctx.base)] : []} viewerId=${ctx.viewerId} shows=${ctx.shows} label=${ctx.label}
    initialCamera=${ctx.initialCamera} initialState=${ctx.initialState} />`;
});

registerMediaKind('model', {
  icon: 'M10 2l7 4v8l-7 4-7-4V6z M3 6l7 4 7-4 M10 10v8',
  controls: ['camera', 'mode', 'animation', 'isolate', 'texture'],
  // One viewer instance across parts and versions, so the camera stays where the reviewer put it.
  reuse: true,
  // Its viewer has a camera a submitter can frame a view with.
  framing: true,
  viewer: ({ media, label, ...rest }) => html`<${ModelViewer} srcs=${[modelSrc(media)]} missing=${media.missing ?? []} label=${label ?? media.id} ...${rest} />`,
  thumbnail: ModelThumb,
  compare: ModelCompare,
  capture: { renderer: () => viewer ? `catalog WebGL viewer (three.js r${viewer.revision})` : 'catalog WebGL viewer' },
  components: { ModelViewer },
});
