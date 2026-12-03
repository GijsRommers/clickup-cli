# ClickUp CLI

An unofficial command-line client for the ClickUp API. Cloudflare Forge resolves ClickUp's public v2 and v3 OpenAPI specs into commands for tasks, workspaces, Chat, Docs, and more. Commands accept API parameters and write the response to standard output.

## Install

With Node.js 22 or later:

```sh
npm install -g git+https://github.com/GijsRommers/clickup-cli.git
clickup --help
```

Set `CLICKUP_API_TOKEN` in your environment to a [personal ClickUp API token](https://developer.clickup.com/docs/authentication). The CLI reads it from the environment and sends it in the `Authorization` header. Keep the token out of command arguments and source files.

## Usage

```sh
clickup commands
clickup commands chat
clickup get-authorized-teams
clickup get-task TASK_ID
clickup get-tasks LIST_ID --query 'statuses[]=open' --query 'statuses[]=in progress'
clickup get-chat-channels WORKSPACE_ID --query limit=25
clickup get-chat-messages WORKSPACE_ID CHANNEL_ID --query limit=10
```

To start a DM, use the workspace and recipient IDs returned by `get-authorized-teams`. ClickUp returns the existing conversation when those participants already have a DM.

```sh
clickup create-direct-message-chat-channel WORKSPACE_ID \
  --json '{"user_ids":["123456"]}'
clickup create-chat-message WORKSPACE_ID CHANNEL_ID \
  --json '{"type":"message","content":"Hello from ClickUp CLI"}'
```

Use `<command> --help` to see its positional arguments, query parameters, and body formats. For longer JSON bodies, pass `--body-file payload.json` or pipe JSON into `--body-file -`. The v2 task attachment endpoint accepts `--file 'attachment[0]=./report.pdf'`. Chat attachments are outside the public Chat endpoints in the published spec.

## Development

```sh
npm ci
npm test
npm run generate
```

`npm run generate` downloads and normalizes the current [ClickUp API specs](https://developer.clickup.com/docs/open-api-spec) and runs `forge inspect methods`. The generated `src/commands.json` is checked in so normal CLI installs need no spec downloads or code generation. Use `npm run build` with [Bun](https://bun.sh/) to compile a standalone `dist/clickup` binary for the current machine.
