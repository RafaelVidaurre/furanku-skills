#!/usr/bin/env node
// Launcher for the jam toolkit. It uses only Node built-ins so it can run before anything is
// installed: it checks the Node version, installs the toolkit's npm packages the first time (a
// fresh clone or worktree has none), and then hands over to the command itself.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const say = (line) => process.stderr.write(`${line}\n`);

const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  say(`error: the jam toolkit needs Node.js 24 or newer; this is ${process.versions.node}`);
  say('  fix: install a current Node.js (nodejs.org, or your package manager), open a new terminal and run the command again');
  process.exit(1);
}

// Installed means: node_modules holds the versions the lockfile asks for. The stamp records the
// lockfile it was installed from, so an upgraded toolkit reinstalls once. Only this launcher and
// jam-setup's installer write it: a bare `npm ci` empties node_modules, stamp included.
const lock = join(here, 'package-lock.json');
const stamp = join(here, 'node_modules', '.jam-installed');
const wanted = existsSync(lock) ? readFileSync(lock, 'utf8') : '';
const installed = existsSync(stamp) && readFileSync(stamp, 'utf8') === wanted;
if (!installed) {
  if (process.env.JAM_NO_INSTALL === '1') {
    say('error: the jam toolkit packages are not installed');
    say('  fix: run any jam command once without JAM_NO_INSTALL: it installs them and stamps the install');
    process.exit(1);
  }
  say('jam: installing toolkit packages (first run in this checkout)...');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, [existsSync(lock) ? 'ci' : 'install', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: here,
    stdio: ['ignore', 2, 2],
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    say('error: installing the toolkit packages failed');
    say(`  fix: run "npm ci --ignore-scripts" in ${here} and read its output`);
    process.exit(1);
  }
  writeFileSync(stamp, wanted);
}

const args = process.argv.slice(2);
const commandIndex = args.findIndex((arg, index) => !arg.startsWith('-') && args[index - 1] !== '--root');
const aliases = new Map([['review', 'await-review'], ['review-replace', 'replace-review'], ['review-watch', 'watch-review'], ['sync-results', 'sync-results']]);
if (args[commandIndex] === 'pipeline' && aliases.has(args[commandIndex + 1])) {
  args.splice(commandIndex, 2, 'run', aliases.get(args[commandIndex + 1]));
  process.argv.splice(2, process.argv.length, ...args);
  await import('./src/cli/main.ts');
} else if (args[commandIndex] === 'pipeline') {
  args.splice(commandIndex, 1);
  // Only global flags before the verb belong to Jam. Pass later values through verbatim.
  for (let i = 0; i < commandIndex; i++) {
    if (args[i] === '--root') args[i++] = '--project';
  }
  process.argv.splice(2, process.argv.length, ...args);
  // A mechanical check runs inside the workflow writer's transaction. It names its exact visit
  // here so publication starts after the writer commits. Idle polls never scan runs or hash files.
  const advances = args.some(arg => ['start', 'next', 'resume', 'done'].includes(arg));
  const signals = advances ? mkdtempSync(join(tmpdir(), 'jam-settled-')) : undefined;
  try {
    if (signals) process.env.JAM_SETTLED_VISITS = signals;
    await import('./node_modules/overmaind/bin/overmaind');
    if (signals && !process.exitCode) {
      delete process.env.JAM_SETTLED_VISITS;
      for (const name of readdirSync(signals)) {
        const [run, visit] = name.split('.');
        if (!/^[a-f0-9-]{36}$/.test(run) || !/^[a-f0-9-]{36}$/.test(visit)) continue;
        try {
          const root = readFileSync(join(signals, name), 'utf8');
          const sync = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--root', root, 'run', 'sync-results', run,
            '--visit', visit, '--json'], { cwd: root, encoding: 'utf8', timeout: 120000 });
          if (sync.status !== 0) throw Error('sync command failed');
          const result = JSON.parse(sync.stdout);
          if (result.unavailable) throw Error(result.entries.find(entry => entry.status === 'unavailable').message);
        } catch (error) {
          say(`jam: workflow advanced; visit results need attention (${error.message}). Retry: jam pipeline sync-results ${run}`);
        }
      }
    }
  } finally {
    if (signals) {
      delete process.env.JAM_SETTLED_VISITS;
      rmSync(signals, { recursive: true, force: true });
    }
  }
} else {
  await import('./src/cli/main.ts');
}
