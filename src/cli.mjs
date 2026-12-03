import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import commands from './commands.json' with { type: 'json' };

const options = {
  help: { type: 'boolean', short: 'h' },
  query: { type: 'string', multiple: true },
  json: { type: 'string' },
  'body-file': { type: 'string' },
  field: { type: 'string', multiple: true },
  file: { type: 'string', multiple: true },
};

const flags = `  --query NAME=VALUE   Set a query parameter (repeatable)
  --json JSON          Send a JSON request body
  --body-file PATH    Read JSON from a file, or use - for stdin
  --field NAME=VALUE  Set a form field (repeatable)
  --file NAME=PATH    Attach a file to a multipart form (repeatable)
  --help, -h          Show command help`;

function pathParameters(command) {
  return Array.from(command.path.matchAll(/\{([^}]+)\}/g), match => match[1]);
}

function usage(command) {
  return ['clickup', command.name, ...pathParameters(command).map(name => `<${name}>`)].join(' ');
}

function help(command) {
  if (!command) {
    return `Usage: clickup <command> [arguments] [options]\n       clickup commands [filter]\n\n${flags}\n\nSet CLICKUP_API_TOKEN to your personal ClickUp API token.`;
  }
  const query = command.query.map(({ name, required, array }) =>
    `  ${name}${array ? ' (array)' : ''}${required ? ' (required)' : ''}`);
  return [
    `Usage: ${usage(command)} [options]`, `${command.summary ?? command.name}\n${command.method} ${command.path}`,
    query.length ? `Query parameters:\n${query.join('\n')}` : '',
    command.body ? `Body${command.body.required ? ' (required)' : ''}: ${command.body.formats.join(', ')}` : '', flags,
  ].filter(Boolean).join('\n\n');
}

function parsePair(argument, option) {
  const separator = argument.indexOf('=');
  if (separator <= 0) throw new Error(`${option} expects NAME=VALUE.`);
  return [argument.slice(0, separator), argument.slice(separator + 1)];
}

function requestUrl(command, positionals, query) {
  const params = pathParameters(command);
  if (params.length !== positionals.length) throw new Error(`Usage: ${usage(command)} [options]`);
  if (positionals.some(value => !value || value === '.' || value === '..')) {
    throw new Error('Path arguments must be nonempty and cannot be dot segments.');
  }
  let index = 0;
  const endpoint = command.path.replace(/\{[^}]+\}/g, () => encodeURIComponent(positionals[index++]));
  const url = new URL(endpoint, 'https://api.clickup.com');
  for (const argument of query) {
    const [name, value] = parsePair(argument, '--query');
    const known = command.query.some(parameter =>
      parameter.name === name || (parameter.array && `${parameter.name}[]` === name));
    if (!known) throw new Error(`Unknown query parameter: ${name}`);
    url.searchParams.append(name, value);
  }
  for (const { name, required, array } of command.query) {
    if (required && !url.searchParams.has(name) && !(array && url.searchParams.has(`${name}[]`))) {
      throw new Error(`Missing --query ${name}=VALUE.`);
    }
  }
  return url;
}

async function requestBody(command, values, headers, stdin) {
  const fields = values.field ?? [];
  const files = values.file ?? [];
  const hasForm = fields.length > 0 || files.length > 0;
  const hasJson = values.json !== undefined || values['body-file'] !== undefined;
  if ((hasJson && hasForm) || (values.json !== undefined && values['body-file'] !== undefined)) {
    throw new Error('Choose one body source: --json, --body-file, or form flags.');
  }
  if (!hasForm && !hasJson) {
    if (command.body?.required) throw new Error('This command requires a request body. See --help for formats.');
    return;
  }
  const formats = command.body?.formats ?? [];
  if (hasJson) {
    if (!formats.includes('application/json')) throw new Error('This command does not accept a JSON body.');
    const file = values['body-file'];
    const body = values.json ?? (file === '-' ? await text(stdin) : await readFile(file, 'utf8'));
    try { JSON.parse(body); } catch { throw new Error('Request body must be valid JSON.'); }
    headers.set('Content-Type', 'application/json');
    return body;
  }
  if (formats.includes('multipart/form-data')) {
    const form = new FormData();
    for (const field of fields) form.append(...parsePair(field, '--field'));
    for (const argument of files) {
      const [name, path] = parsePair(argument, '--file');
      form.append(name, await openAsBlob(path), basename(path));
    }
    return form;
  }
  if (formats.includes('application/x-www-form-urlencoded') && files.length === 0) {
    return new URLSearchParams(fields.map(field => parsePair(field, '--field')));
  }
  throw new Error('This command does not accept those form flags.');
}

export async function run(args, {
  fetchImpl = fetch, env = process.env, stdin = process.stdin, stdout = process.stdout,
} = {}) {
  const { positionals, values } = parseArgs({ args, options, allowPositionals: true });
  const [name, ...parameters] = positionals;
  if (!name) {
    stdout.write(`${help()}\n`);
    return;
  }
  if (name === 'commands') {
    if (parameters.length > 1) throw new Error('Usage: clickup commands [filter]');
    const filter = parameters[0]?.toLowerCase() ?? '';
    for (const command of commands) {
      if (`${command.name} ${command.version} ${command.summary}`.toLowerCase().includes(filter)) {
        stdout.write(`${command.name.padEnd(46)} ${command.version}  ${command.summary ?? ''}\n`);
      }
    }
    return;
  }
  const matches = commands.filter(command => command.name === name || `${command.version}:${command.name}` === name);
  if (matches.length > 1) throw new Error(`Use ${matches.map(command => `${command.version}:${name}`).join(' or ')}.`);
  const [command] = matches;
  if (!command) throw new Error(`Unknown command: ${name}. Run clickup commands to list available commands.`);
  if (values.help) {
    stdout.write(`${help(command)}\n`);
    return;
  }
  const url = requestUrl(command, parameters, values.query ?? []);
  const headers = new Headers({ Accept: 'application/json' });
  if (command.auth) {
    const token = env.CLICKUP_API_TOKEN?.trim();
    if (!token) throw new Error('Set CLICKUP_API_TOKEN to your personal ClickUp API token.');
    headers.set('Authorization', token);
  }
  const body = await requestBody(command, values, headers, stdin);
  const response = await fetchImpl(url, {
    method: command.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`ClickUp returned HTTP ${response.status} for ${command.name}.`);
  const result = await response.text();
  if (result) stdout.write(result.endsWith('\n') ? result : `${result}\n`);
}
