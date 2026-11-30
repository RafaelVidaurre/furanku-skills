// Loading a 3D model in any format the viewer reads (GLB and glTF, FBX, OBJ with its material
// libraries, STL, PLY) into { scene, animations }. The format comes from the file's own bytes.
// A model's companions (buffers, material libraries, textures) are served by name: `files` maps
// each name the model asks for to where the page reads it, and nothing else is fetched.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';

const ascii = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, Math.min(to, bytes.length)));
const text = (buf) => new TextDecoder().decode(buf).replace(/^\uFEFF/, '');

/** The format of a model from its bytes; mirrors the server's recognition. */
export function modelFormat(buf) {
  const b = new Uint8Array(buf);
  if (ascii(b, 0, 4) === 'glTF') return 'glb';
  if (ascii(b, 0, 18) === 'Kaydara FBX Binary') return 'fbx';
  if (b.length >= 84 && new DataView(buf).getUint32(80, true) * 50 + 84 === b.length) return 'stl';
  const head = text(b.subarray(0, 512));
  if (/^ply\r?\nformat /.test(head)) return 'ply';
  if (/^\s*\{/.test(head)) return 'gltf';
  if (/^\s*solid\b/.test(head)) return 'stl';
  if (/^\s*;\s*FBX /.test(head) || /^\s*FBXHeaderExtension:/m.test(head)) return 'fbx';
  return 'obj';
}

const normal = (url) => {
  const out = [];
  for (const seg of url.replace(/\\/g, '/').split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..' && out.length && out.at(-1) !== '..') out.pop(); else out.push(seg);
  }
  return out.join('/');
};
const base = (url) => url.replace(/\\/g, '/').split('/').pop();

/** A loading manager that serves each companion by the name the model asks for, and nothing else. */
function managerFor(files = {}) {
  const names = Object.keys(files);
  const byNormal = new Map(names.map((n) => [normal(n), files[n]]));
  const byBase = new Map();
  for (const n of names) byBase.set(base(n), byBase.has(base(n)) ? null : files[n]);
  const manager = new THREE.LoadingManager();
  // FBX and OBJ materials often name TGA textures.
  manager.addHandler(/\.tga$/i, new TGALoader(manager));
  manager.setURLModifier((url) => {
    if (/^(?:data|blob):/i.test(url)) return url;
    const hit = files[url] ?? byNormal.get(normal(url)) ?? byBase.get(base(url));
    // A file the model needs that is not beside it: an empty answer, never a request elsewhere.
    return hit ?? 'data:,';
  });
  // Textures of FBX and OBJ models arrive after parsing: `idle()` waits for every one, loaded or failed.
  let pending = 0;
  const waiters = [];
  const start = manager.itemStart.bind(manager), end = manager.itemEnd.bind(manager);
  manager.itemStart = (url) => { pending++; start(url); };
  manager.itemEnd = (url) => { pending--; end(url); if (pending === 0) waiters.splice(0).forEach((done) => done()); };
  manager.idle = () => (pending === 0 ? Promise.resolve() : new Promise((done) => waiters.push(done)));
  return manager;
}

async function fetchBytes(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(r.status === 404 ? 'file not found' : (await r.json().catch(() => null))?.error?.message ?? `HTTP ${r.status}`);
  return r.arrayBuffer();
}

// STL and PLY carry bare geometry: drawn in clay, or in their vertex colors. A PLY without faces is a point cloud.
function surface(geometry, points) {
  const colors = !!geometry.attributes.color;
  const color = colors ? '#ffffff' : '#b8b2a7';
  if (points) return new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.01, sizeAttenuation: true, vertexColors: colors, color }));
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, vertexColors: colors, roughness: 0.8 }));
}

const unreadable = (what, e) => new Error(`not a readable ${what} model (${e?.message ?? e})`);

/** Parse model bytes into { scene, animations }. */
export async function parseModel(buf, files, signal) {
  const manager = managerFor(files);
  const format = modelFormat(buf);
  if (format === 'glb' || format === 'gltf') {
    const what = format === 'glb' ? 'GLB' : 'glTF';
    return new Promise((ok, fail) => new GLTFLoader(manager).parse(format === 'gltf' ? text(buf) : buf, '', ok, (e) => fail(unreadable(what, e))));
  }
  if (format === 'fbx') {
    try {
      const group = new FBXLoader(manager).parse(buf, '');
      await manager.idle();
      return { scene: group, animations: group.animations ?? [] };
    } catch (e) { throw unreadable('FBX', e); }
  }
  if (format === 'stl' || format === 'ply') {
    try {
      const geometry = (format === 'stl' ? new STLLoader(manager) : new PLYLoader(manager)).parse(buf);
      const group = new THREE.Group();
      group.add(surface(geometry, format === 'ply' && geometry.index === null));
      return { scene: group, animations: [] };
    } catch (e) { throw unreadable(format.toUpperCase(), e); }
  }
  // OBJ: its first material library, read with its textures from beside it.
  const source = text(buf);
  const loader = new OBJLoader(manager);
  const lib = /^[ \t]*mtllib[ \t]+(.+?)[ \t]*$/m.exec(source)?.[1];
  if (lib && files?.[lib]) {
    try {
      const materials = new MTLLoader(manager).parse(text(await fetchBytes(files[lib], signal)), lib.slice(0, lib.replace(/\\/g, '/').lastIndexOf('/') + 1));
      materials.preload();
      loader.setMaterials(materials);
    } catch (e) { if (e.name === 'AbortError') throw e; }
  }
  let scene;
  try { scene = loader.parse(source); } catch (e) { throw unreadable('OBJ', e); }
  await manager.idle();
  return { scene, animations: [] };
}

/** Fetch and parse a model; `src` is { url, files }. */
export async function loadModel(src, signal) {
  return parseModel(await fetchBytes(src.url, signal), src.files, signal);
}
