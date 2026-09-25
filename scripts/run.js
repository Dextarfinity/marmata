#!/usr/bin/env node
/**
 * Runs a project binary with a corrected environment.
 *
 * Why this exists
 * ---------------
 * Editors and agent tooling that are themselves Electron apps (VS Code, Claude
 * Code, Cursor) export ELECTRON_RUN_AS_NODE=1 into their integrated terminals.
 * A child `electron .` inherits it, boots in plain-Node mode, and dies on the
 * first GUI call:
 *
 *     TypeError: Cannot read properties of undefined (reading 'setApplicationMenu')
 *
 * Nothing is wrong with the app — the variable simply has to be removed before
 * Electron starts. Doing that inside main.js is too late, so every launch goes
 * through here instead.
 *
 * Usage
 * -----
 *   node scripts/run.js [KEY=VALUE ...] <binary> [args ...]
 *
 * Leading KEY=VALUE pairs are added to the child environment, which is how the
 * npm scripts pass MARMATA_* settings without needing cross-env:
 *
 *   node scripts/run.js electron .
 *   node scripts/run.js MARMATA_APP_ONLY=1 python -m uvicorn app.main:app
 *
 * Binaries are resolved to a real executable and spawned WITHOUT a shell, so
 * arguments are passed as a proper argv array — no quoting surprises and no
 * argument-injection risk (Node's DEP0190).
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// Must never reach a GUI Electron process.
const STRIP = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE'];

const ROOT = path.join(__dirname, '..');

const argv = process.argv.slice(2);
const env = { ...process.env };
STRIP.forEach((key) => delete env[key]);

// Leading KEY=VALUE pairs become environment variables for the child.
while (argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0])) {
  const pair = argv.shift();
  const eq = pair.indexOf('=');
  env[pair.slice(0, eq)] = pair.slice(eq + 1);
}

const bin = argv.shift();
if (!bin) {
  console.error('scripts/run.js: no binary given.\n  usage: node scripts/run.js [KEY=VALUE ...] <binary> [args ...]');
  process.exit(2);
}

/** Locate an executable on PATH ourselves, so we never need shell resolution. */
function which(cmd) {
  if (cmd.includes(path.sep) || path.isAbsolute(cmd)) {
    return fs.existsSync(cmd) ? cmd : null;
  }
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** A locally installed npm package's JS entry point, run via node directly. */
function localPackageEntry(name) {
  try {
    const pkgPath = require.resolve(path.join(name, 'package.json'), { paths: [ROOT] });
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin && pkg.bin[name];
    if (!rel) return null;
    const entry = path.join(path.dirname(pkgPath), rel);
    return fs.existsSync(entry) ? entry : null;
  } catch (_) {
    return null;
  }
}

function resolve(name) {
  // Electron exports its executable path — more reliable than the .bin shim,
  // which re-enters Node and would reinstate the very problem we are avoiding.
  if (name === 'electron') {
    try {
      const exe = require('electron');
      if (typeof exe === 'string' && fs.existsSync(exe)) return { command: exe, args: argv };
    } catch (_) { /* fall through */ }
  }

  // Local node package (electron-builder, cap, ...): run its JS with this Node.
  const entry = localPackageEntry(name);
  if (entry) return { command: process.execPath, args: [entry, ...argv] };

  // Otherwise a real executable on PATH (python, ...).
  const exe = which(name);
  if (exe) {
    // .cmd/.bat cannot be spawned directly on Windows; route through cmd.exe
    // with verbatim arguments so we keep control of quoting.
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
      const line = [exe, ...argv].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
      return {
        command: process.env.ComSpec || 'cmd.exe',
        args: ['/d', '/s', '/c', line],
        windowsVerbatimArguments: true,
      };
    }
    return { command: exe, args: argv };
  }

  return null;
}

const target = resolve(bin);
if (!target) {
  console.error(`scripts/run.js: could not find "${bin}" in node_modules or on PATH.`);
  process.exit(127);
}

const child = spawn(target.command, target.args, {
  cwd: process.cwd(),
  env,
  stdio: 'inherit',
  windowsVerbatimArguments: target.windowsVerbatimArguments || undefined,
});

child.on('error', (err) => {
  console.error(`scripts/run.js: could not start "${bin}": ${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code === null ? 1 : code);
});
