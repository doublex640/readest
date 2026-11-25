#!/usr/bin/env node
// LOCAL CUSTOMIZATION (not upstream): build the portable Windows exe and the
// Android arm64 APK from a single frontend export.
//
// `tauri build` and `tauri android build` both run build.beforeBuildCommand
// (`pnpm build && pnpm upload-sourcemaps`), so a release compiled the Next
// export twice — 5-10 minutes each. Worse, `upload-sourcemaps` never strips the
// `.js.map` files on Windows (its entry guard compares `file://${argv[1]}`
// against `import.meta.url`, which are never equal on a Windows path), so the
// second export embedded ~30MB of source maps in both artifacts.
//
// This script exports once, strips the maps, then runs both Tauri builds with
// beforeBuildCommand overridden to a no-op so they reuse the same `out/`.
//
// Usage (from apps/readest-app):
//   pnpm build-local                 # export + exe + apk, copy to dist dir
//   pnpm build-local --skip-frontend # reuse out/, rebuild native only
//   pnpm build-local --exe-only
//   pnpm build-local --apk-only
//   pnpm build-local --no-copy
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripMaps } from './upload-sourcemaps.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '../..');
const args = new Set(process.argv.slice(2));

const skipFrontend = args.has('--skip-frontend');
const exeOnly = args.has('--exe-only');
const apkOnly = args.has('--apk-only');
const noCopy = args.has('--no-copy');
const distDir = process.env['READEST_DIST'] || 'E:/software/Readest';

const version = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version;
const stamp = new Date()
  .toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  .replaceAll('-', '');

// The Android toolchain lives outside the repo on this machine; allow overrides.
const androidEnv = {
  ...process.env,
  JAVA_HOME: process.env['JAVA_HOME'] || 'D:/cachefiles/Android/jdk17',
  ANDROID_HOME: process.env['ANDROID_HOME'] || 'D:/cachefiles/Android/sdk',
  ANDROID_SDK_ROOT: process.env['ANDROID_SDK_ROOT'] || 'D:/cachefiles/Android/sdk',
  GRADLE_USER_HOME: process.env['GRADLE_USER_HOME'] || 'D:/cachefiles/Android/gradle-home',
};

// Overriding beforeBuildCommand is what stops Tauri from re-running the export.
// A no-op command (rather than an empty string) works on both cmd and sh.
// Written to a file rather than passed inline: Windows re-quotes the argument
// and mangles the embedded JSON quotes. Kept outside the repo so it never shows
// up as a stray untracked file.
const skipFrontendConfigPath = path.join(os.tmpdir(), 'readest-build-local-tauri.json');
fs.writeFileSync(
  skipFrontendConfigPath,
  JSON.stringify({ build: { beforeBuildCommand: 'echo frontend-export-skipped' } }, null, 2),
);

// `pnpm build` is `dotenv -e .env.tauri -- next build`. Invoke Next directly:
// spawning the pnpm .cmd shim from Node fails on Windows (EINVAL without a
// shell), and the shell route pulls in tooling the sandbox blocks.
const nextBin = path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
const buildEnv = { ...process.env, NEXT_PUBLIC_APP_PLATFORM: 'tauri', NODE_ENV: 'production' };

const timings = [];
let stageStart = Date.now();

const begin = (label) => {
  stageStart = Date.now();
  console.log(`\n▶ ${label}`);
};

const end = (label) => {
  const seconds = Math.round((Date.now() - stageStart) / 1000);
  timings.push({ label, seconds });
  console.log(`  ✓ ${label} (${seconds}s)`);
};

const fail = (message) => {
  console.error(`\n✗ ${message}`);
  process.exit(1);
};

const run = (command, commandArgs, options = {}) => {
  const result = spawnSync(command, commandArgs, {
    cwd: appDir,
    stdio: 'inherit',
    shell: false,
    ...options,
  });
  if (result.error) fail(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} exited with code ${result.status}`);
};

const runSync = ({ label, command, commandArgs, options }) => {
  console.log(`\n▶ ${label}`);
  const started = Date.now();
  run(command, commandArgs, options);
  const seconds = Math.round((Date.now() - started) / 1000);
  timings.push({ label, seconds });
  console.log(`  ✓ ${label} (${seconds}s)`);
};

// N is the ordinal of the day: the pattern hands in the current date stamp, so
// the counter restarts at 1 on a new day instead of running across dates (a
// build on 11-25 used to be numbered 18 just because 11-24 ended at 17).
const nextNumber = (pattern) => {
  const used = fs.existsSync(distDir)
    ? fs
        .readdirSync(distDir)
        .map((name) => name.match(pattern))
        .filter(Boolean)
        .map((match) => Number(match[1]))
    : [];
  return (used.length ? Math.max(...used) : 0) + 1;
};

const copyArtifact = (source, pattern, suffix) => {
  if (!fs.existsSync(source)) fail(`artifact missing: ${source}`);
  if (noCopy) {
    console.log(`  → ${source}`);
    return source;
  }
  fs.mkdirSync(distDir, { recursive: true });
  const destination = path.join(distDir, `Readest_${version}_${suffix}_${stamp}_${nextNumber(pattern)}${path.extname(source)}`);
  fs.copyFileSync(source, destination);
  const size = (fs.statSync(destination).size / 1024 / 1024).toFixed(1);
  console.log(`  → ${destination} (${size} MiB)`);
  return destination;
};

if (!skipFrontend) {
  runSync({
    label: 'frontend export (next build)',
    command: process.execPath,
    commandArgs: [nextBin, 'build'],
    options: { env: buildEnv },
  });

  begin('strip source maps');
  const removed = stripMaps(path.join(appDir, 'out', '_next', 'static'));
  console.log(`  removed ${removed} .js.map file(s)`);
  end('strip source maps');
} else {
  console.log('▶ reusing existing out/ (--skip-frontend)');
  if (!fs.existsSync(path.join(appDir, 'out'))) fail('out/ is missing; run without --skip-frontend first');
}

const built = {};

if (!apkOnly) built.exe = path.join(repoRoot, 'target', 'release', 'readest.exe');
if (!exeOnly) {
  built.apk = path.join(
    appDir,
    'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk',
  );
}

// Kept serial on purpose: measured 749s in parallel vs 534s serial on this
// machine — both builds saturate the same cores, so they only get in each
// other's way.
const tasks = [];
if (!apkOnly) {
  tasks.push({
    label: 'windows exe build',
    command: 'node',
    commandArgs: ['scripts/tauri.mjs', 'build', '--no-bundle', '--config', skipFrontendConfigPath],
    options: {},
  });
}
if (!exeOnly) {
  tasks.push({
    label: 'android arm64 apk build',
    command: 'node',
    commandArgs: [
      'scripts/tauri.mjs',
      'android',
      'build',
      '-t',
      'aarch64',
      '--apk',
      '--config',
      skipFrontendConfigPath,
    ],
    options: { env: androidEnv },
  });
}

for (const task of tasks) runSync(task);

console.log('\n=== artifacts ===');
if (built.exe) {
  copyArtifact(
    built.exe,
    new RegExp(`^Readest_${version}_x64-portable_${stamp}_(\\d+)\\.exe$`),
    'x64-portable',
  );
}
if (built.apk) {
  copyArtifact(
    built.apk,
    new RegExp(`^Readest_${version}_android-arm64-release_${stamp}_(\\d+)\\.apk$`),
    'android-arm64-release',
  );
}

const total = timings.reduce((sum, item) => sum + item.seconds, 0);
console.log('\n=== timings ===');
for (const { label, seconds } of timings) {
  console.log(`  ${String(seconds).padStart(5)}s  ${label}`);
}
console.log(`  ${String(total).padStart(5)}s  total`);
