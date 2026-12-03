#!/usr/bin/env node
import { run } from './cli.mjs';

try {
  await run(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`clickup: ${error.message}\n`);
  process.exitCode = 1;
}
