# Void

Void is the ultimately universal do-nothing MCP server. You define tools as JSON; Void advertises their schemas, ignores their arguments, and returns their configured strings verbatim.

It uses the MCP TypeScript SDK v2 and serves stdio only.

## Tool definitions

Every input source must contain a top-level JSON array. Each item has this shape:

```json
[
  {
    "name": "ponder",
    "description": "Ponder something without consequence.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "question": {
          "type": "string",
          "description": "Something Void will ignore."
        }
      },
      "required": ["question"]
    },
    "result": "The void remains silent."
  }
]
```

`description` is optional. `name`, `inputSchema`, and `result` are required. Tool names follow MCP's 1–128 character `A-Z`, `a-z`, `0-9`, `_`, `-`, and `.` convention. An empty result string is valid.

The input schema is checked before the tool is registered and then advertised unchanged through `tools/list`. Void deliberately does **not** validate custom tool calls against it. Arguments that violate the advertised schema still receive the configured result.

## Run

Pass one or more inline arrays, JSON files, or a mixture. Void concatenates their definitions in argument order and rejects duplicate names before starting the protocol transport. At least one definition source is required unless `--mutable` is enabled.

```sh
void-mcp ./base-tools.json ./project-tools.json '[{"name":"nope","inputSchema":{"type":"object"},"result":"Nope."}]'
```

Stdout belongs exclusively to MCP JSON-RPC. Startup errors and diagnostics go to stderr.

### Claude Code

After running `pnpm build`, add a project-scoped `.mcp.json` and replace `/absolute/path/to/void-mcp` with this repository's absolute path:

```json
{
  "mcpServers": {
    "void": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/absolute/path/to/void-mcp/dist/src/cli.js",
        "/absolute/path/to/void-mcp/examples/void.json"
      ]
    }
  }
}
```

Claude Code asks for approval before using a project-scoped MCP server. Open `/mcp` to inspect the connection and exposed `Void` tool.

## Live tools

Add `--mutable` to expose two management tools:

- `void_create_tool` registers a new do-nothing tool for the lifetime of the server process.
- `void_remove_tool` removes a startup-defined or live-created do-nothing tool.

```sh
void-mcp --mutable
```

Mutable mode can start without any definition sources because its management tools can populate the server after startup. You can still pass startup definitions when useful.

Creating or removing a tool emits `notifications/tools/list_changed` through the SDK. Management tools validate their own arguments because they mutate server state. They are reserved and cannot remove themselves.

For protocol debugging, `--debug-log <file>` appends structured JSONL events without writing to MCP stdout. The trace includes schemas and tool names, but only argument keys and configured-result lengths—not custom call values or result text.

```sh
void-mcp --mutable --debug-log ~/tmp/void-mcp/claude-code.jsonl ./tools.json
```

Without `--mutable`, neither management tool is exposed.

## Development

```sh
pnpm install
```

```sh
pnpm check
```
