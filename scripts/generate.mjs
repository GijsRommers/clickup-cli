import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

const specs = {
  v2: 'https://developer.clickup.com/openapi/clickup-api-v2-reference.json',
  v3: 'https://developer.clickup.com/openapi/ClickUp_PUBLIC_API_V3.yaml',
};

const aliases = {
  'get-authorized-user': ['account', 'me'],
  'get-authorized-teams': ['workspace', 'list'],
  'get-filtered-team-tasks': ['task', 'search'],
  'get-chat-channels': ['chat', 'channels'],
  'get-chat-messages': ['chat', 'messages'],
  'get-chat-message-replies': ['chat', 'replies'],
  'get-chat-channel-members': ['chat', 'members'],
  'create-chat-message': ['chat', 'send'],
  'create-direct-message-chat-channel': ['chat', 'dm'],
  'create-reply-message': ['chat', 'reply'],
  'search-docs-public': ['doc', 'list'],
  'create-doc-public': ['doc', 'create'],
  'get-doc-public': ['doc', 'get'],
};

function commandGroup(name, operation) {
  if (aliases[name]) return aliases[name];
  const tag = operation.tags?.[0] ?? 'api';
  const group = tag.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '')
    .replace(/(?<!s)s$/, '');
  const [verb, ...parts] = name.split('-');
  if (parts.join('-') === group) return [group, verb];
  if (verb === 'get' && parts.join('-') === `${group}s`) return [group, 'list'];
  return [group, name];
}

// v2 points some schemas into paths. Move those targets into components.schemas
// so Forge can resolve them, sharing one component per target.
function movePathRefs(spec) {
  const schemas = (spec.components ??= {}).schemas ??= {};
  const moved = new Map();
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.$ref === 'string' && value.$ref.startsWith('#/paths/')) {
      const pointer = value.$ref;
      if (!moved.has(pointer)) {
        const segments = decodeURIComponent(pointer.slice(2)).split('/')
          .map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
        const target = segments.reduce((node, key) => node && Object.hasOwn(node, key) ? node[key] : undefined, spec);
        if (target === undefined) throw new Error(`Missing schema target ${pointer}`);
        let index = moved.size + 1;
        while (Object.hasOwn(schemas, `PathSchema${index}`)) index++;
        const name = `PathSchema${index}`;
        moved.set(pointer, name);
        schemas[name] = structuredClone(target);
        visit(schemas[name]);
      }
      value.$ref = `#/components/schemas/${moved.get(pointer)}`;
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(spec);
}

// These routes publish a path parameter and a query parameter both named
// team_id (with inconsistent casing). Change the positional label only.
function distinguishTimeEntryWorkspace(spec) {
  for (const [path, item] of Object.entries(spec.paths)) {
    if (!/^\/v2\/team\/\{team_id\}\/time_entries(?:\/|$)/i.test(path)) continue;
    for (const operation of Object.values(item)) {
      for (const parameter of operation.parameters ?? []) {
        if (parameter.in === 'path' && parameter.name.toLowerCase() === 'team_id') {
          parameter.name = 'workspace_id';
        }
      }
    }
    delete spec.paths[path];
    spec.paths[path.replace(/\{team_id\}/i, '{workspace_id}')] = item;
  }
}

async function generateVersion(version, url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`ClickUp ${version} spec returned HTTP ${response.status}`);
  const spec = await response.json();
  movePathRefs(spec);
  if (version === 'v2') distinguishTimeEntryWorkspace(spec);
  const result = spawnSync(process.platform === 'win32' ? 'forge.cmd' : 'forge',
    ['inspect', 'methods', '-'], {
      input: JSON.stringify(spec), encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'],
      shell: process.platform === 'win32',
    });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Forge could not resolve the ${version} spec`);
  const methods = JSON.parse(result.stdout);
  return methods.filter(method => !method.hidden).map(({ group, name, method, path, deprecated }) => {
    const pathItem = spec.paths[path];
    const operation = pathItem[method.toLowerCase()];
    const parameters = new Map([...(pathItem.parameters ?? []), ...(operation.parameters ?? [])]
      .map(parameter => [`${parameter.in}:${parameter.name}`, parameter]));
    const query = [...parameters.values()].filter(parameter => parameter.in === 'query')
      .map(({ name, required, schema, description }) => ({
        name, type: schema?.type ?? spec.components?.schemas?.[schema?.$ref?.split('/').at(-1)]?.type ?? 'string',
        ...(required ? { required } : {}), ...(description?.includes(`${name}[]=`) ? { brackets: true } : {}),
      }));
    const operationName = [...group, name].join('-');
    const [resource, action] = commandGroup(operationName, operation);
    return {
      name: operationName, resource, action, version, method,
      path: version === 'v2' ? `/api${path}` : path,
      summary: operation.summary,
      auth: (operation.security ?? spec.security ?? []).length > 0,
      query,
      ...(deprecated ? { deprecated } : {}),
      ...(operation.requestBody ? {
        body: { required: !!operation.requestBody.required, formats: Object.keys(operation.requestBody.content) },
      } : {}),
    };
  });
}

const commands = (await Promise.all(Object.entries(specs).map(([version, url]) => generateVersion(version, url)))).flat();
const names = new Set();
const aliasesByResource = new Set();
for (const command of commands) {
  const key = `${command.version}:${command.name}`;
  if (names.has(key)) throw new Error(`Duplicate Forge command ${key}`);
  names.add(key);
  const alias = `${command.resource} ${command.action}`;
  if (aliasesByResource.has(alias)) throw new Error(`Duplicate grouped command ${alias}`);
  aliasesByResource.add(alias);
}
commands.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
await writeFile(new URL('../src/commands.json', import.meta.url), `${JSON.stringify(commands, null, 2)}\n`);
console.log(`Generated ${commands.length} ClickUp commands with Forge.`);
