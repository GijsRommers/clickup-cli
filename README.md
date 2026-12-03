# ClickUp CLI

An unofficial command-line client generated from ClickUp's public v2 and v3 OpenAPI specs with Cloudflare Forge. It covers tasks, workspaces, Chat, Docs, and the other operations defined in the specs.

## Install

Standalone binaries for Linux (x64 and ARM64), macOS (Intel and Apple Silicon), and Windows (x64) are on [GitHub Releases](https://github.com/GijsRommers/clickup-cli/releases/latest). The binaries include their runtime.

**macOS and Linux**

```sh
curl -fsSLo clickup-install.sh https://github.com/GijsRommers/clickup-cli/releases/latest/download/install.sh
sh clickup-install.sh
clickup --version
```

The installer verifies the release checksum and installs to `~/.local/bin`. Set `CLICKUP_INSTALL_DIR` to use another directory. Make sure that directory is on your `PATH`.

**Windows (PowerShell)**

```powershell
$dir = Join-Path $env:LOCALAPPDATA clickup-cli
New-Item -ItemType Directory -Force $dir | Out-Null
Invoke-WebRequest https://github.com/GijsRommers/clickup-cli/releases/latest/download/clickup-windows-x64.exe -OutFile "$dir\clickup.exe"
& "$dir\clickup.exe" --version
```

Add that directory to your user PATH to run `clickup` by name. With Node.js 22 or later, you can also install from GitHub using `npm install -g git+https://github.com/GijsRommers/clickup-cli.git`.

## Authenticate

Get a [personal API token](https://developer.clickup.com/docs/authentication) from your ClickUp settings under **Apps**.

```sh
clickup auth login
clickup auth status
clickup workspace list
```

Login validates the token and stores it in macOS Keychain or Linux Secret Service (requires `secret-tool` and an unlocked keyring). The prompt hides the token. To supply it from a secret manager, pass it over stdin with `clickup auth login --stdin`. For Windows, headless Linux, and CI, set `CLICKUP_API_TOKEN` in the environment. The environment value takes precedence over a saved token. `clickup auth logout` removes the saved token from the local credential store.

## Use the CLI

```sh
clickup --help
clickup chat --help
clickup commands chat
clickup account me
clickup task get TASK_ID
clickup task list LIST_ID --statuses open --statuses 'in progress' --subtasks
clickup chat channels WORKSPACE_ID --limit 25
clickup chat messages WORKSPACE_ID CHANNEL_ID --limit 10
```

Query parameters can be passed as named flags or through repeated `--query NAME=VALUE` arguments. Boolean flags accept `--flag` or `--flag=false`. IDs in URL paths are positional and responses go to stdout as JSON. Commands such as `get-task` and `create-chat-message` remain available by their original names.

To start a DM, use the workspace and recipient IDs returned by `clickup workspace list`. ClickUp returns the existing conversation when those participants already have a DM.

```sh
clickup chat dm WORKSPACE_ID --body '{"user_ids":["123456"]}'
clickup chat send WORKSPACE_ID CHANNEL_ID --body '{"type":"message","content":"Hello"}'
clickup chat send WORKSPACE_ID CHANNEL_ID --body @message.json
```

Use `<resource> <action> --help` to see its arguments and body formats. Use `--body -` to read JSON from stdin. Select a supported format with `--content-type` when a command accepts multiple formats. The v2 task attachment endpoint accepts `--file 'attachment[0]=./report.pdf'`. Chat attachments are outside the public Chat endpoints in the published spec.

## Update

Run `clickup update --check` to check GitHub for a new version or `clickup update` to update the standalone executable. Downloads are verified against the GitHub release digest before replacement. Saved authentication is preserved. If installed through npm, rerun the npm install command to update that installation.

## Development and publishing

```sh
npm ci
npm test
npm run generate
npm run build
./dist/clickup --version
```

`npm run generate` downloads and normalizes the current [ClickUp API specs](https://developer.clickup.com/docs/open-api-spec) and runs `forge inspect methods`. The generated `src/commands.json` is checked in so normal CLI installs need no spec downloads or code generation. `npm run build` uses [Bun](https://bun.sh/) to compile a standalone executable for the current machine.

A `v*` tag that matches the version in `package.json` runs the tests, builds the release binaries, and publishes them with the installer and checksums.
