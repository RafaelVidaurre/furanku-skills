// <model-thumb src version files>: model thumbnails rendered by one shared offscreen WebGL renderer,
// lazily (near the viewport), one at a time, cancellable, and cached by the file's version token
// and the renderer version.

const RENDER_VERSION = 'thumb-v3-fit-256';
const MEM_LIMIT = 300;
const mem = new Map();
let renderer = null, scene, camera;
const queue = [];
let running = false;

let dbp = null;
function db() {
  dbp ??= new Promise((ok) => {
    try {
      const r = indexedDB.open('catalog-thumbs', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('thumbs');
      r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
    } catch { ok(null); }
  });
  return dbp;
}
async function idbGet(k) { const d = await db(); if (!d) return null; return new Promise((ok) => { const r = d.transaction('thumbs').objectStore('thumbs').get(k); r.onsuccess = () => ok(r.result ?? null); r.onerror = () => ok(null); }); }
async function idbPut(k, v) { const d = await db(); if (!d) return; try { d.transaction('thumbs', 'readwrite').objectStore('thumbs').put(v, k); } catch {} }
function remember(k, v) { mem.delete(k); mem.set(k, v); if (mem.size > MEM_LIMIT) mem.delete(mem.keys().next().value); }

function setup(THREE) {
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
  renderer.setSize(256, 256, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  scene = new THREE.Scene();
  scene.background = new THREE.Color('#15181c');
  scene.add(new THREE.HemisphereLight('#e4ecff', '#2a2218', 1.6));
  const d = new THREE.DirectionalLight('#fff', 2.2); d.position.set(2, 3, 2); scene.add(d);
  camera = new THREE.PerspectiveCamera(32, 1, 0.01, 100);
}

function dispose(obj) {
  obj.traverse((o) => { o.geometry?.dispose(); for (const m of [].concat(o.material ?? [])) { for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) m[k]?.dispose(); m.dispose(); } });
}

async function render({ src, files, version }, signal) {
  const key = `${RENDER_VERSION}:${version}`;
  if (mem.has(key)) return mem.get(key);
  const cached = await idbGet(key);
  if (cached) { remember(key, cached); return cached; }
  if (signal.aborted) return null;
  // Only a near-viewport cache miss needs the 3D libraries.
  const [THREE, { loadModel }] = await Promise.all([import('three'), import('./model-load.js')]);
  if (signal.aborted) return null;
  const gltf = await loadModel({ url: src, files }, signal);
  const obj = gltf.scene;
  if (signal.aborted) { dispose(obj); return null; }
  if (!renderer) setup(THREE);
  scene.add(obj);
  const b = new THREE.Box3().setFromObject(obj);
  const c = b.getCenter(new THREE.Vector3()); const size = b.getSize(new THREE.Vector3()).length() || 1;
  camera.near = size / 100; camera.far = size * 20; camera.updateProjectionMatrix();
  // Fit the bounding sphere with padding, including tall and wide silhouettes.
  const distance = (size / 2) / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.12;
  camera.position.copy(new THREE.Vector3(0.62, 0.3, 0.95).normalize().multiplyScalar(distance).add(c)); camera.lookAt(c);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/webp', 0.86);
  scene.remove(obj);
  dispose(obj);
  remember(key, url); idbPut(key, url);
  return url;
}

async function pump() {
  if (running) return;
  running = true;
  while (queue.length) {
    const { el, signal } = queue.shift();
    if (signal.aborted) continue;
    try { const url = await render(el, signal); if (url && !signal.aborted) el.show(url); }
    catch (e) { if (!signal.aborted && e.name !== 'AbortError') el.fail(); }
  }
  running = false;
}

const io = new IntersectionObserver((entries) => {
  for (const { target: el, isIntersecting } of entries) {
    if (!isIntersecting || el.queued || !el.ctrl || el.ctrl.signal.aborted) continue;
    el.queued = true;
    io.unobserve(el);
    queue.push({ el, signal: el.ctrl.signal });
    pump();
  }
}, { rootMargin: '160px' });

class ModelThumb extends HTMLElement {
  static get observedAttributes() { return ['src', 'version', 'files']; }
  connectedCallback() { this.start(); }
  attributeChangedCallback() { if (this.isConnected) this.start(); }
  start() {
    this.stop();
    this.src = this.getAttribute('src'); this.version = this.getAttribute('version');
    try { this.files = JSON.parse(this.getAttribute('files') ?? 'null') ?? undefined; } catch { this.files = undefined; }
    if (!this.src || !this.version) return;
    this.queued = false; this.ctrl = new AbortController();
    const hit = mem.get(`${RENDER_VERSION}:${this.version}`);
    if (hit) return this.show(hit);
    this.innerHTML = '';
    io.observe(this);
  }
  stop() { this.ctrl?.abort(); io.unobserve(this); }
  disconnectedCallback() { this.stop(); }
  show(url) { const img = document.createElement('img'); img.alt = ''; img.src = url; this.replaceChildren(img); }
  fail() { this.replaceChildren(); this.classList.add('failed'); this.title = 'Model preview unavailable'; }
}
customElements.define('model-thumb', ModelThumb);

