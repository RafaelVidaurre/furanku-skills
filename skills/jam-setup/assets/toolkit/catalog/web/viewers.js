// What every media viewer shares: the loading and error overlay, the viewer shown when media
// cannot be shown, and the one component that shows an asset of any kind by asking the registry.
import { createContext } from 'preact';
import { html } from './core.js';
import { useViewer } from './controller.js';
import { mediaKind, useMediaKinds, kindsLoading } from './media-kinds.js';

// A page whose stage can fill the screen provides `{ full, setFull }`: a viewer's full-screen button
// then enlarges the whole stage, which keeps its own navigation, instead of opening a layer of its own.
export const StageFullscreen = createContext(null);

export const Msg = ({ status, error, onRetry, name }) => html`
  ${status === 'loading' && html`<div class="viewer-msg" aria-live="polite"><span class="spin" aria-label="Loading"></span></div>`}
  ${status === 'error' && html`<div class="viewer-msg err" role="alert"><span>${error ?? `Failed to load ${name ?? ''}`}</span>${onRetry && html`<button class="btn xs" onClick=${onRetry}>Retry</button>`}</div>`}`;

// A submitted file that is not on this machine (`absent`) is a plain notice, not an error.
export function UnavailableViewer({ asset, viewerId, shows, message, reload }) {
  const error = message ?? asset?.error ?? 'Not available';
  useViewer(viewerId, () => ({ kind: asset?.kind ?? null, status: 'error', error, state: asset?.state ?? null, shows, controls: [] }), () => false);
  return asset?.state === 'absent'
    ? html`<div class="viewer"><div class="viewer-msg" role="status">${error}</div></div>`
    : html`<div class="viewer"><div class="viewer-msg err" role="alert">${error}${reload && html`<button class="btn xs" onClick=${() => location.reload()}>Reload</button>`}</div></div>`;
}

export function LoadingViewer({ viewerId, shows, kind }) {
  useViewer(viewerId, () => ({ kind, status: 'loading', error: null, shows, controls: [] }), () => false);
  return html`<div class="viewer"><${Msg} status="loading" /></div>`;
}

// Shows one piece of media with the viewer its kind registered. `media` is an asset reference or
// a submitted file: { kind, url, state?, error?, id?, path?, sha256?, version? }. Everything else
// is passed to the kind's viewer: viewerId and shows (so people and agents share its state),
// label, onStatus, context (the unit, type and link it is shown for), and a kind's own options
// such as a camera.
export function MediaViewer({ media, ...rest }) {
  useMediaKinds();
  if (!media || (media.state && media.state !== 'ok')) return html`<${UnavailableViewer} asset=${media} viewerId=${rest.viewerId} shows=${rest.shows} />`;
  const kind = mediaKind(media.kind);
  if (!kind) {
    // The kind's module may still be on its way; once nothing is loading, say that nothing shows it.
    if (kindsLoading()) return html`<${LoadingViewer} viewerId=${rest.viewerId} shows=${rest.shows} kind=${media.kind} />`;
    return html`<${UnavailableViewer} asset=${media} viewerId=${rest.viewerId} shows=${rest.shows} message=${`No viewer is registered for ${media.kind ?? 'this kind of'} media`} />`;
  }
  // A kind may keep one viewer instance across media (a model keeps its camera between parts).
  return html`<${kind.viewer} key=${kind.reuse ? `kind:${media.kind}` : media.url} media=${media} ...${rest} />`;
}
