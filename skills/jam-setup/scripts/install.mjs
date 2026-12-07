#!/usr/bin/env node
// Install or upgrade the jam toolkit in a project. By default only the toolkit itself: its folder and its
// Node packages, which is all the catalog and the jam command need. The asset pipeline's needs (Python
// imaging, Blender, ignore rules for jam's scratch files, the jam catalog plugin) are added with --workflows,
// or when the project already uses Jam (it has jam.config.json).
// It never changes how the repository stores files (Git LFS is lfs.mjs, run only on the person's say)
// and never creates catalog files (`jam catalog init` does, when the person wants a catalog).
// Usage: node install.mjs [--project <dir>] [--dir <toolkit folder>] [--check] [--no-deps] [--workflows] [--force]
// Prints one JSON summary on stdout; exits 2 when a required npm install failed. Never authenticates, spends or commits.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ASSETS = resolve(dirname(fileURLToPath(import.meta.url)), '../assets');
const BUNDLE = join(ASSETS, 'toolkit');
const MARKER = '.jam-toolkit.json';
const CONFIG = 'jam.config.json';
const SKIP_DIRS = new Set(['node_modules', 'test', 'test-output', '__pycache__', '.venv', '.pytest_cache']);
const SKIP_FILES = new Set(['.DS_Store', MARKER]);
const WIN = process.platform === 'win32';

const TOOLKIT_IGNORE = ['node_modules/', '.venv/', '__pycache__/'];

// How to install each prerequisite on the user's OS; the summary carries the ones that are missing.
const OS = WIN ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
const HOW = {
  node: { windows: 'winget install OpenJS.NodeJS.LTS', macos: 'brew install node', linux: 'install Node.js 24+ from https://nodejs.org or your distribution (e.g. nvm install --lts)' },
  python: { windows: 'winget install Python.Python.3.12', macos: 'brew install python@3.12', linux: 'sudo apt install python3 python3-venv (or your distribution\'s package)' },
  blender: { windows: 'winget install BlenderFoundation.Blender', macos: 'brew install --cask blender', linux: 'sudo snap install blender --classic (or https://www.blender.org/download/)' },
};
const fix = (tool, why) => ({ tool, why, os: OS, command: HOW[tool][OS] });

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const posix = (path) => path.split(sep).join('/');
const run = (command, args, options = {}) => spawnSync(command, args, { encoding: 'utf8', timeout: 600000, windowsHide: true, ...options });
const ok = (result) => !result.error && result.status === 0;
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };
const bundled = (path) => readJson(join(BUNDLE, path));

function bundleFiles() {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walk(full); }
      else if (entry.isFile() && !SKIP_FILES.has(entry.name) && !entry.name.endsWith('.pyc')) files[posix(relative(BUNDLE, full))] = sha(readFileSync(full));
    }
  };
  walk(BUNDLE);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}
const digestOf = (files) => sha(Object.entries(files).map(([path, hash]) => `${path}\0${hash}\n`).join(''));

function projectRoot(explicit) {
  if (explicit) return resolve(explicit);
  const top = run('git', ['rev-parse', '--show-toplevel']);
  return ok(top) ? resolve(top.stdout.trim()) : process.cwd();
}

// The project's configuration as it is on disk: version 2, version 1, or absent.
function readConfig(root) {
  const file = join(root, CONFIG);
  return existsSync(file) ? readJson(file) : null;
}

// Where the toolkit goes: --dir, else where this project already has it, else the shipped default.
function toolkitDir(root, explicit, config) {
  const chosen = explicit ?? (config?.version === 2 ? config.toolkit : undefined) ?? bundled('defaults/config.json').toolkit;
  const normal = posix(chosen).replace(/\/+$/, '');
  const full = resolve(root, normal);
  const inside = relative(root, full);
  if (isAbsolute(normal) || !inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error(`--dir ${chosen}: expected a folder inside the project, written relative to it (for example tools/jam)`);
  return posix(inside);
}

// Content roots: the project's own once configured, else the defaults a new configuration starts with,
// spelled as the project spells folders it already has (the toolkit's rule, so `jam setup` agrees).
async function contentRoots(root, config) {
  const { rootsOnDisk } = await import(pathToFileURL(join(BUNDLE, 'src/jam/config/spelling.ts')).href);
  const configured = config?.version === 2 ? config.roots : config?.version === 1 ? bundled('defaults/migration-v1.json').roots : bundled('defaults/config.json').roots;
  const roots = rootsOnDisk(root, configured);
  const tracked = [...new Set([roots.delivered, ...(roots.scan ?? [])])].filter((root, _, all) => !all.some((other) => other !== root && root.startsWith(`${other}/`)));
  return { scratch: roots.scratch, delivered: roots.delivered, tracked, source: config?.version === 2 ? CONFIG : 'toolkit defaults (rerun after "jam setup" if the project chooses other folders)' };
}

function inspect(dir, files) {
  const markerFile = join(dir, MARKER);
  if (!existsSync(dir)) return { state: 'absent', modified: [] };
  if (!existsSync(markerFile)) {
    const entries = readdirSync(dir).filter((name) => name !== '.DS_Store');
    return { state: entries.length ? 'foreign' : 'absent', modified: [] };
  }
  const marker = readJson(markerFile);
  const modified = [];
  for (const [path, installedHash] of Object.entries(marker.files ?? {})) {
    const target = join(dir, path);
    if (!existsSync(target)) continue;
    const currentHash = sha(readFileSync(target));
    if (currentHash !== installedHash && currentHash !== files[path]) modified.push(path);
  }
  return { state: marker.digest === digestOf(files) ? 'current' : 'outdated', marker, modified };
}
// Paths this bundle would newly take over that already hold someone else's content.
function collisions(dir, files, marker) {
  return Object.entries(files).filter(([path, hash]) => !(path in (marker?.files ?? {})) && existsSync(join(dir, path)) && sha(readFileSync(join(dir, path))) !== hash).map(([path]) => path);
}

// Project Markdown remains editable. Only an unchanged copy previously installed here is upgraded.
function installWorkflows(root, toolkit, previous) {
  const owned = { ...previous };
  const preserved = [];
  for (const kind of ['workflows', 'steps']) {
    const source = join(ASSETS, 'overmaind', kind, 'jam');
    for (const name of readdirSync(source).filter(name => name.endsWith('.md')).sort()) {
      const path = `.overmaind/${kind}/jam/${name}`;
      const target = join(root, path);
      let parent = root;
      for (const part of path.split('/')) {
        parent = join(parent, part);
        if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Cannot install ${path} through a symbolic link`);
      }
      const text = readFileSync(join(source, name), 'utf8')
        .replaceAll('tools/jam/jam.mjs,', () => JSON.stringify(toolkit + '/jam.mjs') + ',')
        .replaceAll(/^( +guide: )tools\/jam\/(.+)$/gm, (_, key, tail) => key + JSON.stringify(toolkit + '/' + tail))
        .replaceAll('`tools/jam/', () => '`' + toolkit + '/');
      const hash = sha(text);
      const current = existsSync(target) ? sha(readFileSync(target)) : null;
      if (current !== null && (previous?.[path] === undefined || (current !== hash && current !== previous[path]))) {
        preserved.push(path);
        continue;
      }
      if (current !== hash) {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text, { flag: current === null ? 'wx' : 'w' });
      }
      owned[path] = hash;
    }
  }
  return { owned, preserved };
}

function replaceBlock(file, start, end, lines) {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const block = `${start}\n${lines.join('\n')}\n${end}\n`;
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`${escape(start)}[\\s\\S]*?${escape(end)}\\n?`);
  const next = pattern.test(text) ? text.replace(pattern, block) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${block}`;
  if (next !== text) writeFileSync(file, next);
  return next !== text;
}

function readLocal(root) {
  const file = join(root, 'jam.local.json');
  return existsSync(file) ? readJson(file) : {};
}
// A path-valued command in jam.local.json is project-relative; a bare name is looked up on PATH.
const localCommand = (root, command) => (/[\\/]/.test(command) ? resolve(root, command) : command);
function writeLocal(root, patch) {
  writeJson(join(root, 'jam.local.json'), { ...readLocal(root), ...patch });
}

// Run npm inside the package (no path arguments, so nothing project-specific passes through the Windows shell).
function npmInstall(dir) {
  const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  // npm is a .cmd on Windows: run it through cmd.exe with fixed arguments (no shell option, no project path).
  const result = WIN ? run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `npm ${args.join(' ')}`], { cwd: dir }) : run('npm', args, { cwd: dir });
  if (ok(result)) {
    // The launcher installs packages itself when this stamp does not match the lockfile.
    writeFileSync(join(dir, 'node_modules', '.jam-installed'), readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    return 'installed';
  }
  const lines = `${result.error?.message ?? ''}\n${result.stderr ?? ''}`.split('\n').map((l) => l.replace(/^npm (error|ERR!) ?/, '').trim())
    .filter((l) => l && !/complete log of this run|To see a list of supported npm commands|^npm help|A complete log/i.test(l));
  return `failed: ${lines.slice(0, 4).join(' | ') || `exit ${result.status}`}`;
}

function python(root, toolkit) {
  const local = readLocal(root);
  const candidates = local.python ? [localCommand(root, local.python)] : WIN ? ['py', 'python'] : ['python3', 'python'];
  const check = 'import sys; assert sys.version_info >= (3, 10)';
  for (const command of candidates) {
    const args = command === 'py' ? ['-3'] : [];
    if (!ok(run(command, [...args, '-c', check], { cwd: root }))) continue;
    if (ok(run(command, [...args, '-c', 'import PIL, numpy'], { cwd: root }))) return { python: local.python ?? command, imaging: 'available' };
    if (local.python) return { python: local.python, imaging: `missing: install ${toolkit}/requirements.txt into ${local.python}` };
    const venv = join(root, toolkit, '.venv');
    const created = run(command, [...args, '-m', 'venv', venv]);
    const exe = join(venv, WIN ? 'Scripts/python.exe' : 'bin/python');
    if (!ok(created) || !existsSync(exe)) return { python: command, imaging: `missing: venv creation failed (${(created.stderr ?? '').trim().split('\n').pop()})` };
    const pip = run(exe, ['-m', 'pip', 'install', '--quiet', '-r', join(root, toolkit, 'requirements.txt')]);
    if (!ok(pip)) return { python: command, imaging: `missing: pip install failed (${(pip.stderr ?? '').trim().split('\n').pop()})` };
    writeLocal(root, { python: posix(relative(root, exe)) });
    return { python: posix(relative(root, exe)), imaging: 'installed in private venv' };
  }
  return { python: null, imaging: 'missing: Python 3.10+ not found (needed for turnaround cropping and the side-view check)' };
}

function blender(root) {
  const local = readLocal(root);
  if (local.blender) return { blender: local.blender, source: 'jam.local.json', runs: ok(run(localCommand(root, local.blender), ['--version'], { cwd: root, timeout: 30000 })) };
  if (ok(run('blender', ['--version'], { cwd: root, timeout: 30000 }))) return { blender: 'blender', source: 'PATH' };
  const found = [];
  if (process.platform === 'darwin') found.push('/Applications/Blender.app/Contents/MacOS/Blender');
  if (WIN) {
    const base = 'C:\\Program Files\\Blender Foundation';
    if (existsSync(base)) for (const name of readdirSync(base).sort().reverse()) found.push(join(base, name, 'blender.exe'));
  }
  const hit = found.find((path) => existsSync(path));
  if (!hit) return { blender: null, source: 'not found (optional until a Blender step is chosen)' };
  writeLocal(root, { blender: hit });
  return { blender: hit, source: 'detected and recorded in jam.local.json' };
}

// catalog.config.json version 3 lists plugins, each a name or path or { plugin, options }. For the asset pipeline
// the jam plugin is added to a version 3 file that exists; a project without one gets it from `jam catalog init`.
const pluginName = (entry) => (typeof entry === 'string' ? entry : entry?.plugin);
function addJamPlugin(root) {
  const file = join(root, 'catalog.config.json');
  if (!existsSync(file)) return 'no catalog.config.json: "jam catalog init" lists the jam plugin when the person wants a catalog';
  const config = readJsonOr(file);
  if (config?.version !== 3) return 'left as it is';
  if ((config.plugins ?? []).some((entry) => pluginName(entry) === 'jam')) return 'present';
  writeJson(file, { ...config, plugins: [...(config.plugins ?? []), 'jam'] });
  return 'added the jam plugin';
}

const MIGRATE_CATALOG = 'needs migration: run jam catalog migrate';
const readJsonOr = (file) => { try { return readJson(file); } catch { return null; } };

// Whether the catalog's files (catalog.config.json, its manifest, .catalog/) are in the formats this toolkit reads,
// as the toolkit itself answers: `jam catalog migrate --dry-run` plans no change when they are.
function catalogMigration(root, dir, toolkit, usable) {
  const command = `"node ${toolkit}/jam.mjs catalog migrate --dry-run"`;
  if (!usable) return `not checked: the toolkit's packages are not installed; run ${command} afterwards`;
  const planned = jam(root, dir, ['catalog', 'migrate', '--dry-run']);
  if (!planned.ok) return `dry run refused: ${planned.value.error?.message ?? 'no answer'}; ${command} names the files to repair`;
  return Array.isArray(planned.value.changes) && planned.value.changes.length > 0 ? MIGRATE_CATALOG : 'current';
}

// The toolkit's own command, once its packages are installed.
function jam(root, dir, args) {
  const result = run(process.execPath, [join(dir, 'jam.mjs'), ...args, '--json', '--root', root], { cwd: root, env: { ...process.env, JAM_NO_INSTALL: '1' } });
  try { return { ok: ok(result), value: JSON.parse(ok(result) ? result.stdout : result.stderr) }; }
  catch { return { ok: false, value: { error: { message: (result.stderr || result.stdout || String(result.error?.message)).trim() } } }; }
}

async function main() {
  // --no-lfs is accepted from older instructions; the installer never touches Git LFS.
  const { values: o } = parseArgs({ options: { project: { type: 'string' }, dir: { type: 'string' }, check: { type: 'boolean' }, 'no-deps': { type: 'boolean' }, recipes: { type: 'boolean' }, workflows: { type: 'boolean' }, 'no-lfs': { type: 'boolean' }, force: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (o.help) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 8).join('\n')); return; }
  const root = projectRoot(o.project);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`project directory not found: ${root}`);
  const major = Number(process.versions.node.split('.')[0]);
  const nodeOk = major >= 24;
  const before = readConfig(root);
  const toolkit = toolkitDir(root, o.dir, before);
  const dir = join(root, toolkit);
  const files = bundleFiles();
  const state = inspect(dir, files);
  const summary = { os: OS, project: root, toolkit: `${toolkit}/`, node: { version: process.versions.node, required: '24.0.0', ok: nodeOk } };

  if (o.check) {
    console.log(JSON.stringify({ ...summary, installed: state.state, locallyModified: state.modified, configuration: before === null ? 'missing' : `version ${before.version}` }, null, 2));
    return;
  }
  if (!nodeOk) throw new Error(`Node.js 24+ is required (found ${process.versions.node}); install it (${HOW.node[OS]}) and rerun`);
  if (state.state === 'foreign') throw new Error(`${toolkit}/ exists and was not installed by jam-setup; move it aside, or install elsewhere with --dir <folder>`);
  if (state.modified.length && !o.force) throw new Error(`locally edited toolkit files would be overwritten: ${state.modified.join(', ')}. Move the edits elsewhere (project recipes, adapters and providers live under jam/), or rerun with --force to discard them`);
  const taken = collisions(dir, files, state.marker);
  if (taken.length && !o.force) throw new Error(`files the toolkit now ships already exist with other content: ${taken.join(', ')}. Move them aside, or rerun with --force to replace them`);

  for (const path of Object.keys(state.marker?.files ?? {})) if (!(path in files)) rmSync(join(dir, path), { force: true });
  // Version 1 kept a second package under catalog/; its installed packages are not part of this layout.
  rmSync(join(dir, 'catalog', 'node_modules'), { recursive: true, force: true });
  for (const path of Object.keys(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); copyFileSync(join(BUNDLE, path), join(dir, path)); }
  replaceBlock(join(dir, '.gitignore'), '# >>> jam toolkit: machine-local dependencies', '# <<< jam toolkit', TOOLKIT_IGNORE);

  summary.installed = state.state === 'absent' ? 'installed' : state.state === 'current' ? 'reinstalled (unchanged)' : 'upgraded';

  // The asset pipeline is set up when asked, or kept up when the project already uses it.
  const pipeline = !!(o.workflows || o.recipes) || before !== null;
  // Moving the toolkit keeps ownership of previously installed Markdown at its project paths.
  let previousWorkflows = state.marker?.workflows;
  if (!previousWorkflows && before?.version === 2 && before.toolkit !== toolkit) {
    const oldMarker = join(root, toolkitDir(root, undefined, before), MARKER);
    if (existsSync(oldMarker)) previousWorkflows = readJson(oldMarker).workflows;
  }
  const workflows = pipeline ? installWorkflows(root, toolkit, previousWorkflows) : null;
  if (workflows) summary.workflows = { managed: Object.keys(workflows.owned).length, preserved: workflows.preserved };
  writeJson(join(dir, MARKER), { source: 'furanku-skills jam-setup', digest: digestOf(files), files, ...(workflows ? { workflows: workflows.owned } : previousWorkflows ? { workflows: previousWorkflows } : {}) });
  summary.pipeline = o.workflows ? 'set up (--workflows)' : o.recipes ? 'set up (--recipes)' : pipeline ? `kept up (${CONFIG} exists)` : 'not set up: only the toolkit (add --workflows for the asset pipeline)';
  if (o['no-deps']) summary.dependencies = 'skipped (--no-deps)';
  else summary.dependencies = { jam: npmInstall(dir), ...(pipeline ? python(root, toolkit) : {}) };
  const failed = typeof summary.dependencies === 'object' && summary.dependencies.jam !== 'installed';
  // The toolkit's own commands work once its packages match the lockfile, whoever installed them.
  const stamp = join(dir, 'node_modules', '.jam-installed');
  const usable = !failed && existsSync(stamp) && readFileSync(stamp, 'utf8') === readFileSync(join(dir, 'package-lock.json'), 'utf8');

  // Configuration: a version 1 file is upgraded by the toolkit itself; the toolkit's location is kept current.
  let config = before;
  if (config?.version === 1) {
    if (!usable) summary.configuration = `version 1: run "node ${toolkit}/jam.mjs config migrate" once the toolkit's packages are installed`;
    else {
      const migrated = jam(root, dir, ['config', 'migrate']);
      summary.configuration = migrated.ok ? { migrated: true, recipes: migrated.value.recipes, notes: migrated.value.notes } : { migrated: false, error: migrated.value.error?.message };
      config = readConfig(root);
    }
  } else summary.configuration = config === null ? 'missing' : 'version 2';
  if (config?.version === 2 && config.toolkit !== toolkit) {
    config = { ...config, toolkit };
    writeJson(join(root, CONFIG), config);
    summary.configuration = typeof summary.configuration === 'object' ? { ...summary.configuration, toolkit } : `version 2 (toolkit set to ${toolkit})`;
  }

  const hadCatalog = existsSync(join(root, 'catalog.config.json')) || existsSync(join(root, '.catalog'));
  summary.catalogMigration = hadCatalog ? catalogMigration(root, dir, toolkit, usable) : 'no catalog in this project';
  summary.lfs = 'not changed: the installer never touches Git LFS';
  if (pipeline) {
    const roots = await contentRoots(root, config);
    summary.roots = { scratch: roots.scratch, delivered: roots.delivered, from: roots.source };
    summary.gitignore = replaceBlock(join(root, '.gitignore'), '# >>> jam toolkit', '# <<< jam toolkit', [`/${roots.scratch}/`, '/jam.local.json']) ? 'updated' : 'present';
    summary.catalogConfig = addJamPlugin(root);
    summary.dcc = blender(root);
    if (usable) {
      const doctor = jam(root, dir, ['doctor']);
      summary.doctor = doctor.ok ? doctor.value : { error: doctor.value.error?.message };
    } else summary.doctor = `not run: the toolkit's packages are not installed${o['no-deps'] ? ' (--no-deps)' : ''}; run "node ${toolkit}/jam.mjs doctor" afterwards`;
  }

  const next = [];
  if (workflows?.preserved.length) next.push(`Merge the shipped definitions with the project Markdown preserved at: ${workflows.preserved.join(', ')}`);
  if (failed) next.push('Fix the failed npm install: rerun this installer after addressing the reported error');
  if (pipeline && config === null) next.push(`Create ${CONFIG}: "node ${toolkit}/jam.mjs setup" prints the choices to decide with the user, then "node ${toolkit}/jam.mjs setup --from <choices.json>"; rerun this installer with --workflows afterwards if the content folders differ from the defaults`);
  if (config?.version === 1) next.push(`Upgrade ${CONFIG}: "node ${toolkit}/jam.mjs config migrate" (add --dry-run to preview)`);
  if (summary.catalogMigration === MIGRATE_CATALOG) next.push(`Migrate the catalog's files (catalog.config.json, its manifest and .catalog/) as ${toolkit}/docs/catalog-migration.md says: "node ${toolkit}/jam.mjs catalog migrate" (add --dry-run to preview)`);
  else if (hadCatalog && summary.catalogMigration !== 'current') next.push(`Check the catalog's files: ${summary.catalogMigration}`);
  next.push(pipeline ? `Commit ${toolkit}/, .overmaind/, ${existsSync(join(root, 'jam')) ? 'jam/, ' : ''}and the .gitignore changes when the user wants them versioned` : `Commit ${toolkit}/ when the user wants it versioned`);
  const fixes = [];
  if (typeof summary.dependencies === 'object' && String(summary.dependencies.imaging).startsWith('missing') && !summary.dependencies.python) fixes.push(fix('python', 'turnaround cropping and the side-view check; rerun the installer with --workflows afterwards'));
  if (pipeline && !summary.dcc.blender) fixes.push(fix('blender', 'only for local Blender steps (mesh finishing, rigging, format conversion); rerun the installer with --workflows afterwards'));
  summary.fixes = fixes;
  summary.complete = !failed;
  summary.next = next;
  console.log(JSON.stringify(summary, null, 2));
  if (failed) process.exitCode = 2;
}

main().catch((error) => { console.error(`jam-setup install: ${error.message}`); process.exitCode = 1; });
