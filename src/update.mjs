import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const repo = 'GijsRommers/clickup-cli';
const releaseUrl = `https://api.github.com/repos/${repo}/releases/latest`;

function assetName(platform, arch) {
  const os = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[platform];
  if (!os || !['x64', 'arm64'].includes(arch) || (platform === 'win32' && arch !== 'x64')) {
    throw new Error(`No ClickUp CLI release binary for ${platform}/${arch}.`);
  }
  return `clickup-${os}-${arch}${platform === 'win32' ? '.exe' : ''}`;
}

function installTarget(env) {
  if (globalThis.Bun?.isStandaloneExecutable) return process.execPath;
  const directory = process.platform === 'win32'
    ? join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'clickup-cli')
    : join(homedir(), '.local', 'bin');
  return resolve(env.CLICKUP_INSTALL_DIR || directory, process.platform === 'win32' ? 'clickup.exe' : 'clickup');
}

function laterVersion(latest, current) {
  if (!/^v\d+\.\d+\.\d+$/.test(latest)) throw new Error('GitHub returned an unexpected release version.');
  const target = latest.slice(1).split('.').map(Number);
  const installed = current.split('.').map(Number);
  const difference = target.map((value, index) => value - installed[index]).find(value => value !== 0);
  return difference > 0;
}

function replaceAfterExit(candidate, target, staging) {
  const quote = value => `'${value.replaceAll("'", "''")}'`;
  const script = `
$ErrorActionPreference = 'Stop'
Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue
try {
  if (Test-Path -LiteralPath ${quote(target)}) {
    [System.IO.File]::Replace(${quote(candidate)}, ${quote(target)}, $null)
  } else {
    Move-Item -LiteralPath ${quote(candidate)} -Destination ${quote(target)}
  }
} finally {
  Remove-Item -LiteralPath ${quote(staging)} -Recurse -Force
}
`;
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export async function update(currentVersion, { fetchImpl, env, stdout, check }) {
  const response = await fetchImpl(releaseUrl, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Could not check the latest ClickUp CLI release (HTTP ${response.status}).`);
  const release = await response.json();
  const tag = release.tag_name;
  if (!laterVersion(tag, currentVersion)) {
    stdout.write(`ClickUp CLI ${currentVersion} is up to date.\n`);
    return;
  }
  if (check) {
    stdout.write(`ClickUp CLI ${tag} is available. Run clickup update to install it.\n`);
    return;
  }
  const name = assetName(process.platform, process.arch);
  const asset = release.assets.find(asset => asset.name === name);
  if (!asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest ?? '')) {
    throw new Error(`Release ${tag} has no verified checksum for ${name}.`);
  }
  const download = await fetchImpl(`https://github.com/${repo}/releases/download/${tag}/${name}`, {
    signal: AbortSignal.timeout(90_000),
  });
  if (!download.ok) throw new Error(`Could not download ${name} (HTTP ${download.status}).`);
  const bytes = Buffer.from(await download.arrayBuffer());
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (digest !== asset.digest) throw new Error('Downloaded ClickUp CLI binary checksum does not match GitHub.');

  const target = installTarget(env);
  await mkdir(dirname(target), { recursive: true });
  const staging = await mkdtemp(join(dirname(target), '.clickup-update-'));
  const candidate = join(staging, name);
  let deferred = false;
  try {
    await writeFile(candidate, bytes, { mode: 0o755, flag: 'wx' });
    if (process.platform === 'darwin') {
      const sign = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', candidate], { stdio: 'ignore' });
      if (sign.status !== 0) throw new Error('Could not sign the updated macOS executable locally.');
    }
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 15_000 });
    if (probe.status !== 0 || probe.stdout.trim() !== `clickup ${tag.slice(1)}`) {
      throw new Error('The downloaded binary did not report the expected ClickUp CLI version.');
    }
    if (process.platform === 'win32' && globalThis.Bun?.isStandaloneExecutable) {
      await replaceAfterExit(candidate, target, staging);
      deferred = true;
      stdout.write(`ClickUp CLI ${tag} will be installed at ${target} when this command exits.\n`);
    } else {
      await rename(candidate, target);
      stdout.write(`Updated ClickUp CLI to ${tag} at ${target}.\n`);
    }
  } finally {
    if (!deferred) await rm(staging, { recursive: true, force: true });
  }
}
