import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { run } from '../src/cli.mjs';

const env = { CLICKUP_API_TOKEN: 'test-token' };
const discard = { write() {} };

test('v2 task requests send the personal token and preserve repeated query parameters', async () => {
  const output = [];
  await run(['get-tasks', 'list-123', '--query', 'statuses[]=open', '--query', 'statuses[]=in progress'], {
    env,
    stdout: { write: value => output.push(value) },
    async fetchImpl(url, request) {
      assert.equal(url.origin, 'https://api.clickup.com');
      assert.equal(url.pathname, '/api/v2/list/list-123/task');
      assert.deepEqual(url.searchParams.getAll('statuses[]'), ['open', 'in progress']);
      assert.equal(request.headers.get('authorization'), 'test-token');
      return Response.json({ tasks: [] });
    },
  });
  assert.deepEqual(output, ['{"tasks":[]}\n']);
});

test('v3 Chat accepts a JSON message from stdin and reports rejected sends without retrying', async () => {
  const payload = '{"type":"message","content":"Hello"}';
  let requests = 0;
  await assert.rejects(run(['create-chat-message', '123', 'channel-456', '--body-file', '-'], {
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
