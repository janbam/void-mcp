#!/usr/bin/env node

import { serveStdio } from '@modelcontextprotocol/server/stdio';

import { loadToolDefinitions } from './definitions.js';
import { createVoidServer } from './server.js';

/** Parsed process configuration before external definitions are loaded. */
interface CliOptions {
    mutable: boolean;
    sources: string[];
}

/** Human-facing CLI contract used by both help and startup diagnostics. */
const USAGE = `Usage: void-mcp [--mutable] <definitions-or-file> [...more-sources]

Each source is either an inline JSON array of tool definitions or a path to a
JSON file whose top level is such an array. Sources are concatenated in order.

Options:
  --mutable  Expose void_create_tool and void_remove_tool
  --help     Show this help`;

/** Parses Void's intentionally small command-line surface. */
function parseCliArguments(arguments_: readonly string[]): CliOptions | { help: true } {
    let mutable = false;
    const sources: string[] = [];

    // Separate the one capability flag from ordered definition sources.
    for (const argument of arguments_) {
        if (argument === '--help') {
            return { help: true };
        }
        if (argument === '--mutable') {
            mutable = true;
            continue;
        }
        if (argument.startsWith('-')) {
            throw new Error(`Unknown option ${JSON.stringify(argument)}`);
        }
        sources.push(argument);
    }

    if (sources.length === 0) {
        throw new Error('At least one inline definition array or JSON file is required');
    }
    return { mutable, sources };
}

/** Loads configuration completely before handing stdout to the MCP stdio transport. */
async function run(arguments_: readonly string[]): Promise<void> {
    const options = parseCliArguments(arguments_);
    if ('help' in options) {
        process.stdout.write(`${USAGE}\n`);
        return;
    }

    // Fail before serving if any source would produce a partial or incoherent tool set.
    const definitions = await loadToolDefinitions(options.sources);
    const handle = serveStdio(() => createVoidServer(definitions, { mutable: options.mutable }));

    // Give terminal-launched servers a clean shutdown path without contaminating protocol stdout.
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.once(signal, () => {
            void handle.close();
        });
    }
}

run(process.argv.slice(2)).catch(error => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`void-mcp: ${message}\n\n${USAGE}\n`);
    process.exitCode = 1;
});
