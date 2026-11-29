#!/usr/bin/env node
// Git LFS for a project's content binaries: the person's decision, never a side effect of installing.
// Without flags it proposes rules and changes nothing; --apply writes them to .gitattributes in one
// marked block; --remove takes that block out. Files already committed stay as they are until the
// project renormalizes them, which this script never does.
// Usage: node lfs.mjs [--project <dir>] [--folder <path>]... [--engine] [--apply | --remove]
// Prints one JSON summary on stdout.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

export const EXTENSIONS = ['glb', 'gltf', 'bin', 'fbx', 'obj', 'blend', 'png', 'jpg', 'jpeg', 'webp', 'exr', 'psd', 'wav', 'ogg', 'mp4', 'webm', 'zip'];
const START = '# >>> jam toolkit: content binaries in Git LFS';
const END = '# <<< jam toolkit';
const run = (command, args, cwd) => spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120000 });
const ok = (result) => !result.error && result.status === 0;
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

function projectRoot(given) {
  if (given) return resolve(given);
  const top = run('git', ['rev-parse', '--show-toplevel'], process.cwd());
  return ok(top) ? top.stdout.trim() : process.cwd();
}

// The folders that hold content: --folder, else the delivered and scanned folders of jam.config.json.
function contentFolders(root, given) {
  if (given.length) return given.map((folder) => folder.replace(/\\/g, '/').replace(/\/+$/, ''));
  const config = readJson(join(root, 'jam.config.json'));
  const roots = config?.roots;
  if (!roots) return [];
  const folders = [...new Set([roots.delivered, ...(roots.scan ?? [])].filter(Boolean))];
  return folders.filter((folder, _, all) => !all.some((other) => other !== folder && folder.startsWith(`${other}/`)));
}

// The engine adapter's own binary formats, as the installed toolkit reports them. They cover the whole repository.
function engineGlobs(root) {
  const config = readJson(join(root, 'jam.config.json'));
  const toolkit = join(root, config?.toolkit ?? 'tools/jam', 'jam.mjs');
  if (!existsSync(toolkit)) return { globs: [], note: 'no jam toolkit in this project, so no engine formats' };
  const asked = run(process.execPath, [toolkit, 'engine', 'facts', 'binaries.lfs', '--json', '--root', root], root);
  if (!ok(asked)) return { globs: [], note: 'the engine adapter names no binary formats' };
  try { const value = JSON.parse(asked.stdout); return { globs: Array.isArray(value) ? value : [], note: null }; } catch { return { globs: [], note: 'the engine adapter answered something unreadable' }; }
}

function existingRules(text) {
  const inBlock = new RegExp(`${START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`);
  const outside = text.replace(inBlock, '');
  return outside.split('\n').map((line) => line.trim()).filter((line) => /\bfilter=lfs\b/.test(line));
}

// The project's own lines stay as they are; jam's block is replaced, added at the end, or taken out.
function writeBlock(file, lines) {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = text.replace(new RegExp(`${escape(START)}[\\s\\S]*?${escape(END)}\\n?`), '').trimEnd();
  const block = `${START}\n${lines.join('\n')}\n${END}\n`;
  const next = lines.length === 0 ? (body ? `${body}\n` : '') : body ? `${body}\n\n${block}` : block;
  if (next !== text) writeFileSync(file, next);
  return next !== text;
}

function main() {
  const { values: o } = parseArgs({ options: { project: { type: 'string' }, folder: { type: 'string', multiple: true }, engine: { type: 'boolean' }, apply: { type: 'boolean' }, remove: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (o.help) { console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 8).join('\n')); return; }
  if (o.apply && o.remove) throw new Error('--apply and --remove: choose one');
  const root = projectRoot(o.project);
  if (!ok(run('git', ['rev-parse', '--git-dir'], root))) throw new Error(`${root} is not a Git repository`);
  const file = join(root, '.gitattributes');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const folders = contentFolders(root, o.folder ?? []);
  const engine = o.engine ? engineGlobs(root) : { globs: [], note: 'not asked (--engine adds the engine adapter\'s formats, for the whole repository)' };
  const proposed = [
    ...folders.flatMap((folder) => EXTENSIONS.map((ext) => `${folder}/**/*.${ext} filter=lfs diff=lfs merge=lfs -text`)),
    ...engine.globs.map((glob) => `${glob} filter=lfs diff=lfs merge=lfs -text`),
  ];
  const patterns = [...folders.flatMap((folder) => EXTENSIONS.map((ext) => `:(glob)${folder}/**/*.${ext}`)), ...engine.globs.map((glob) => `:(glob)**/${glob}`)];
  const committed = patterns.length ? run('git', ['ls-files', '--', ...patterns], root) : null;
  const summary = {
    project: root,
    gitLfs: ok(run('git', ['lfs', 'version'], root)) ? 'installed' : 'not installed (macOS: brew install git-lfs; Windows: winget install GitHub.GitLFS; Linux: your package manager), then git lfs install',
    existingRules: existingRules(text),
    folders,
    engine: { globs: engine.globs, ...(engine.note ? { note: engine.note } : {}) },
    proposed,
    alreadyCommitted: committed && ok(committed) ? committed.stdout.split('\n').filter(Boolean).length : 0,
  };
  if (!folders.length && !engine.globs.length) summary.note = 'nothing to propose: name content folders with --folder, or set up jam.config.json';
  if (o.apply) {
    if (!proposed.length) throw new Error('nothing to apply: name content folders with --folder');
    summary.written = writeBlock(file, proposed) ? 'added to .gitattributes' : 'already in .gitattributes';
    summary.next = ['New and changed files matching the rules are stored in LFS from now on; files already committed stay as they are unless the person chooses to run "git add --renormalize ." and commit', 'Commit .gitattributes when the person wants it versioned'];
  } else if (o.remove) summary.written = writeBlock(file, []) ? 'removed from .gitattributes' : 'no jam block in .gitattributes';
  else summary.written = 'nothing (a proposal; --apply writes it once the person agrees)';
  console.log(JSON.stringify(summary, null, 2));
}

try { main(); } catch (error) { console.error(`jam-setup lfs: ${error.message}`); process.exitCode = 1; }
