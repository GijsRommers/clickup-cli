import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { run } from '../src/cli.mjs';

const env = { CLICKUP_API_TOKEN: 'test-token' };
const discard = { write() {} };

test('grouped v2 commands pass named boolean and repeated array flags', async () => {
  const output = [];
  await run(['task', 'list', 'list-123', '--statuses', 'open', '--statuses=in progress', '--subtasks', '--include-closed=false'], {
    env,
    stdout: { write: value => output.push(value) },
    async fetchImpl(url, request) {
      assert.equal(url.origin, 'https://api.clickup.com');
      assert.equal(url.pathname, '/api/v2/list/list-123/task');
      assert.deepEqual(url.searchParams.getAll('statuses[]'), ['open', 'in progress']);
      assert.equal(url.searchParams.get('subtasks'), 'true');
      assert.equal(url.searchParams.get('include_closed'), 'false');
      assert.equal(request.headers.get('authorization'), 'test-token');
      return Response.json({ tasks: [] });
    },
  });
  assert.deepEqual(output, ['{"tasks":[]}\n']);
});

test('v3 Chat accepts a JSON message from stdin and reports rejected sends without retrying', async () => {
  const payload = '{"type":"message","content":"Hello"}';
  let requests = 0;
  await assert.rejects(run(['chat', 'send', '123', 'channel-456', '--body', '-'], {
    env,
    stdin: Readable.from([payload]),
    stdout: discard,
    async fetchImpl(url, request) {
      requests++;
      assert.equal(url.pathname, '/api/v3/workspaces/123/chat/channels/channel-456/messages');
      assert.equal(request.method, 'POST');
      assert.equal(request.headers.get('content-type'), 'application/json');
      assert.equal(request.body, payload);
      assert.equal(request.redirect, 'error');
      return new Response('rate limited', { status: 429 });
    },
  }), /HTTP 429/);
  assert.equal(requests, 1);
});

test('auth status validates the environment token without printing it', async () => {
  const output = [];
  await run(['auth', 'status'], {
    env,
    stdout: { write: value => output.push(value) },
    async fetchImpl(url, request) {
      assert.equal(url, 'https://api.clickup.com/api/v2/user');
      assert.equal(request.headers.Authorization, 'test-token');
      return Response.json({ user: { id: 1, username: 'Test User' } });
    },
  });
  assert.deepEqual(output, ['Authenticated as Test User via CLICKUP_API_TOKEN.\n']);
});

test('update refuses a binary whose digest differs from the release digest', async () => {
  const os = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[process.platform];
  const name = `clickup-${os}-${process.arch}${os === 'windows' ? '.exe' : ''}`;
  if (!os || !['x64', 'arm64'].includes(process.arch) || (os === 'windows' && process.arch !== 'x64')) return;
  await assert.rejects(run(['update'], {
    stdout: discard,
    async fetchImpl(url) {
      if (url.startsWith('https://api.github.com/')) {
        return Response.json({ tag_name: 'v99.0.0', assets: [{ name, digest: `sha256:${'0'.repeat(64)}` }] });
      }
      assert.ok(url.endsWith(`/v99.0.0/${name}`));
      return new Response('invalid binary');
    },
  }), /checksum does not match/);
});
