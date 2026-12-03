import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';

const service = 'clickup-cli';
const account = 'personal-api-token';
const keychainItem = ['-s', service, '-a', account];
const secretAttributes = ['service', service, 'account', account];

function credentialCommand(command, args, input) {
  return spawnSync(command, args, { input, encoding: 'utf8', timeout: 15_000 });
}

function storedToken() {
  if (process.platform === 'darwin') {
    const result = credentialCommand('/usr/bin/security', ['find-generic-password', ...keychainItem, '-w']);
    if (result.status === 0) return result.stdout.trim();
    if (result.status !== 44) throw new Error('Could not read the macOS Keychain. Unlock it or set CLICKUP_API_TOKEN.');
  } else if (process.platform === 'linux') {
    const result = credentialCommand('secret-tool', ['lookup', ...secretAttributes]);
    if (result.status === 0) return result.stdout.trim();
  }
}

export function activeToken(env) {
  const override = env.CLICKUP_API_TOKEN?.trim();
  if (override) return { token: override, source: 'CLICKUP_API_TOKEN' };
  const token = storedToken();
  if (token) return { token, source: process.platform === 'darwin' ? 'macOS Keychain' : 'Secret Service' };
  throw new Error('Run clickup auth login or set CLICKUP_API_TOKEN to your personal ClickUp API token.');
}

function saveToken(token) {
  if (process.platform === 'darwin') {
    // Feed the Keychain command over stdin so the token never appears in argv.
    const hex = Buffer.from(token).toString('hex');
    const result = credentialCommand('/usr/bin/security', ['-i'],
      `add-generic-password -s ${service} -a ${account} -U -X ${hex}\n`);
    if (result.status === 0 && storedToken() === token) return;
    throw new Error('Could not save the ClickUp token in the macOS Keychain.');
  }
  const result = credentialCommand('secret-tool', ['store', '--label=ClickUp CLI', ...secretAttributes], token);
  if (result.status !== 0) throw new Error('Could not save the token in Secret Service. Start a credential store or set CLICKUP_API_TOKEN.');
}

function removeStoredToken() {
  if (!storedToken()) return;
  const result = process.platform === 'darwin'
    ? credentialCommand('/usr/bin/security', ['delete-generic-password', ...keychainItem])
    : credentialCommand('secret-tool', ['clear', ...secretAttributes]);
  if (result.status !== 0) throw new Error('Could not remove the saved ClickUp token.');
}

async function promptToken(stdin, stderr) {
  if (!stdin.isTTY) throw new Error('Run clickup auth login in a terminal, or pipe the token to clickup auth login --stdin.');
  const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const reader = createInterface({ input: stdin, output: muted, terminal: true, historySize: 0 });
  reader.on('SIGINT', () => reader.close());
  stderr.write('ClickUp personal API token: ');
  try {
    for await (const line of reader) return line;
    throw new Error('Login cancelled.');
  } finally {
    reader.close();
    stderr.write('\n');
  }
}

async function verifyToken(token, fetchImpl) {
  const response = await fetchImpl('https://api.clickup.com/api/v2/user', {
    headers: { Accept: 'application/json', Authorization: token },
    redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`ClickUp could not verify the token (HTTP ${response.status}).`);
  const { user } = await response.json();
  if (!user?.id) throw new Error('ClickUp did not return an authenticated user.');
  return user.username || String(user.id);
}

const authHelp = `Usage: clickup auth login [--stdin]
       clickup auth status
       clickup auth logout

Login saves a personal API token in macOS Keychain or Linux Secret Service.
CLICKUP_API_TOKEN overrides a saved token and works on all platforms.`;

export async function auth(args, values, { fetchImpl, env, stdin, stdout, stderr }) {
  const [action] = args;
  if (args.length > 1 || (action && !['login', 'status', 'logout'].includes(action))) throw new Error(authHelp);
  if (!action || values.help) {
    stdout.write(`${authHelp}\n`);
    return;
  }
  if (values.stdin && action !== 'login') throw new Error('--stdin applies only to clickup auth login.');
  if (action === 'status') {
    const { token, source } = activeToken(env);
    const username = await verifyToken(token, fetchImpl);
    stdout.write(`Authenticated as ${username} via ${source}.\n`);
    return;
  }
  if (action === 'logout') {
    removeStoredToken();
    stdout.write('No saved ClickUp token remains.\n');
    if (env.CLICKUP_API_TOKEN?.trim()) stdout.write('CLICKUP_API_TOKEN is still set in this shell.\n');
    return;
  }
  if (!['darwin', 'linux'].includes(process.platform)) throw new Error('Set CLICKUP_API_TOKEN on this platform.');
  const token = (values.stdin ? await text(stdin) : await promptToken(stdin, stderr)).trim();
  if (!/^pk_[A-Za-z0-9_-]+$/.test(token)) throw new Error('Enter a ClickUp personal API token beginning with pk_.');
  const username = await verifyToken(token, fetchImpl);
  saveToken(token);
  stdout.write(`Saved the token for ${username}.\n`);
  if (env.CLICKUP_API_TOKEN?.trim()) stdout.write('CLICKUP_API_TOKEN takes precedence over the saved token.\n');
}
