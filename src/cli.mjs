import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { activeToken, auth } from './auth.mjs';
import commands from './commands.json' with { type: 'json' };
import packageInfo from '../package.json' with { type: 'json' };
import { update } from './update.mjs';

const options = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
  check: { type: 'boolean' },
  stdin: { type: 'boolean' },
  query: { type: 'string', multiple: true },
  body: { type: 'string' },
  'content-type': { type: 'string' },
  json: { type: 'string' },
  'body-file': { type: 'string' },
  field: { type: 'string', multiple: true },
  file: { type: 'string', multiple: true },
};

const flags = `  --query NAME=VALUE   Set a query parameter (repeatable)
  --body JSON|@FILE   Send JSON inline or read it from a file (- for stdin)
  --content-type TYPE Select the request body format
  --json JSON          Send a JSON request body
  --body-file PATH    Read JSON from a file, or use - for stdin
  --field NAME=VALUE  Set a form field (repeatable)
  --file NAME=PATH    Attach a file to a multipart form (repeatable)
  --help, -h          Show command help`;

function pathParameters(command) {
  return Array.from(command.path.matchAll(/\{([^}]+)\}/g), match => match[1]);
}

function usage(command, name = `${command.resource} ${command.action}`) {
  return ['clickup', name, ...pathParameters(command).map(name => `<${name}>`)].join(' ');
}

const flagName = value => value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replaceAll('_', '-').toLowerCase();
const resources = [...new Set(commands.map(command => command.resource))].sort();

function help(command, name) {
  if (!command) {
    return `Usage: clickup <resource> <action> [arguments] [options]\n       clickup commands [filter]\n       clickup auth <login|status|logout>\n       clickup update\n       clickup --version\n\nResources:\n  ${resources.join('\n  ')}\n\nRun clickup <resource> --help for actions.`;
  }
  const query = command.query.map(({ name, required, type }) =>
    `  --${flagName(name)} <${type}>${required ? ' (required)' : ''}`);
  return [
    `Usage: ${usage(command, name)} [options]`, `${command.summary ?? command.name}\n${command.method} ${command.path}`,
    query.length ? `Query parameters:\n${query.join('\n')}` : '',
    command.body ? `Body${command.body.required ? ' (required)' : ''}: ${command.body.formats.join(', ')}` : '', flags,
  ].filter(Boolean).join('\n\n');
}

function queryOptions(command, args) {
  const named = new Map();
  for (const parameter of command.query) {
    for (const name of [parameter.name, flagName(parameter.name)]) {
      if (!Object.hasOwn(options, name)) named.set(name, parameter);
    }
  }
  const boolean = new Set([...named].filter(([, parameter]) => parameter.type === 'boolean').map(([name]) => name));
  const normalized = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') {
      normalized.push(...args.slice(index));
      break;
    }
    if (boolean.has(arg.slice(2)) && arg.startsWith('--') && !['true', 'false'].includes(args[index + 1])) {
      normalized.push(`${arg}=true`);
    } else normalized.push(arg);
  }
  return { named, normalized };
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
    const parameter = command.query.find(parameter =>
      parameter.name === name || (parameter.type === 'array' && `${parameter.name}[]` === name));
    if (!parameter) throw new Error(`Unknown query parameter: ${name}`);
    if (parameter.type === 'boolean' && !['true', 'false'].includes(value)) throw new Error(`${name} expects true or false.`);
    if (['integer', 'number'].includes(parameter.type)) {
      const number = Number(value);
      if (!value.trim() || !Number.isFinite(number) || (parameter.type === 'integer' && !Number.isInteger(number))) {
        throw new Error(`${name} expects a value of type ${parameter.type}.`);
      }
    }
    url.searchParams.append(parameter.brackets ? `${parameter.name}[]` : name, value);
  }
  for (const { name, required, type } of command.query) {
    if (required && !url.searchParams.has(name) && !(type === 'array' && url.searchParams.has(`${name}[]`))) {
      throw new Error(`Missing --query ${name}=VALUE.`);
    }
  }
  return url;
}

async function requestBody(command, values, headers, stdin) {
  let formats = command.body?.formats ?? [];
  if (values['content-type']) {
    if (!formats.includes(values['content-type'])) throw new Error('Unsupported content type. See --help for formats.');
    formats = [values['content-type']];
  }
  if (values.body !== undefined) {
    if (['json', 'body-file', 'field', 'file'].some(key => values[key] !== undefined)) {
      throw new Error('--body cannot be combined with other body flags.');
    }
    const arg = values.body;
    const input = arg === '-' ? await text(stdin) : arg.startsWith('@') ? await readFile(arg.slice(1), 'utf8') : arg;
    if (formats.includes('application/json')) values.json = input;
    else {
      let payload;
      try { payload = JSON.parse(input); } catch { throw new Error('--body expects a JSON object for form data.'); }
      if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
        throw new Error('--body expects a JSON object for form data.');
      }
      values.field = [];
      values.file = [];
      for (const [key, value] of Object.entries(payload)) {
        for (const entry of Array.isArray(value) ? value : [value]) {
          if (typeof entry === 'string' && entry.startsWith('@') && formats.includes('multipart/form-data')) {
            values.file.push(`${key}=${entry.slice(1)}`);
          } else values.field.push(`${key}=${typeof entry === 'string' ? entry : JSON.stringify(entry)}`);
        }
      }
    }
  }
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
  fetchImpl = fetch, env = process.env, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr,
} = {}) {
  const [first, second] = args;
  const resourceCommands = commands.filter(command => command.resource === first);
  const grouped = resourceCommands.find(command => command.action === second);
  const direct = commands.find(command => command.name === first || `${command.version}:${command.name}` === first);
  const selected = grouped ?? direct;
  const { named, normalized } = selected ? queryOptions(selected, args) : { named: new Map(), normalized: args };
  const parsedOptions = { ...options, ...Object.fromEntries([...named.keys()].map(name => [name, { type: 'string', multiple: true }])) };
  const { positionals, values } = parseArgs({ args: normalized, options: parsedOptions, allowPositionals: true });
  const [name, ...parameters] = positionals;
  if (name === 'auth') return auth(parameters, values, { fetchImpl, env, stdin, stdout, stderr });
  if (values.stdin) throw new Error('--stdin applies only to clickup auth login.');
  if (name === 'update') {
    if (parameters.length) throw new Error('Usage: clickup update [--check]');
    if (values.help) {
      stdout.write('Usage: clickup update [--check]\n\nInstall the latest GitHub release or check for a new version.\n');
      return;
    }
    return update(packageInfo.version, { fetchImpl, env, stdout, check: values.check });
  }
  if (values.check) throw new Error('--check applies only to clickup update.');
  if (values.version) {
    stdout.write(`clickup ${packageInfo.version}\n`);
    return;
  }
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
  if (!grouped && resourceCommands.length > 0) {
    if (parameters.length && !values.help) throw new Error(`Unknown action: ${name} ${parameters[0]}. Run clickup ${name} --help.`);
    for (const command of resourceCommands.toSorted((a, b) => a.action.localeCompare(b.action))) {
      stdout.write(`${usage(command)}   ${command.summary ?? ''}\n`);
    }
    return;
  }
  const matches = grouped ? [grouped] : commands.filter(command => command.name === name || `${command.version}:${command.name}` === name);
  if (matches.length > 1) throw new Error(`Use ${matches.map(command => `${command.version}:${name}`).join(' or ')}.`);
  const [command] = matches;
  if (!command) throw new Error(`Unknown command: ${name}. Run clickup commands to list available commands.`);
  if (values.help) {
    stdout.write(`${help(command, grouped ? undefined : name)}\n`);
    return;
  }
  const query = values.query ?? [];
  for (const [flag, parameter] of named) {
    for (const value of values[flag] ?? []) query.push(`${parameter.name}=${value}`);
  }
  const url = requestUrl(command, grouped ? parameters.slice(1) : parameters, query);
  const headers = new Headers({ Accept: 'application/json' });
  if (command.auth) {
    const { token } = activeToken(env);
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
