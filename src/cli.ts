#!/usr/bin/env node

import { serveStdio } from '@modelcontextprotocol/server/stdio';

import { createDebugTrace } from './debug.js';
import { loadToolDefinitions } from './definitions.js';
import { createVoidServer, type VoidTrace } from './server.js';

/** Parsed process configuration before external definitions are loaded. */
interface CliOptions {
    mutable: boolean;
    debugLog?: string;
    sources: string[];
}

/** Human-facing CLI contract used by both help and startup diagnostics. */
const USAGE = `Usage: void-mcp [--mutable] [--debug-log <file>] [definitions-or-file ...]

Each source is either an inline JSON array of tool definitions or a path to a
JSON file whose top level is such an array. Sources are concatenated in order.
At least one source is required unless --mutable is present.

Options:
  --mutable           Expose void_create_tool and void_remove_tool
  --debug-log <file>  Append structured debug events as JSONL
  --help              Show this help`;

/** Parses Void's intentionally small command-line surface. */
function parseCliArguments(arguments_: readonly string[]): CliOptions | { help: true } {
    let mutable = false;
    let debugLog: string | undefined;
    const sources: string[] = [];

    // Separate capability options from ordered definition sources without reordering either.
    for (let index = 0; index < arguments_.length; index += 1) {
        const argument = arguments_[index];
        if (argument === '--help') {
            return { help: true };
        }
        if (argument === '--mutable') {
            mutable = true;
            continue;
        }
        if (argument === '--debug-log') {
            const path = arguments_[index + 1];
            if (path === undefined || path.startsWith('-')) {
                throw new Error('--debug-log requires a file path');
            }
            debugLog = path;
            index += 1;
            continue;
        }
        if (argument === undefined) {
            continue;
        }
        if (argument.startsWith('-')) {
            throw new Error(`Unknown option ${JSON.stringify(argument)}`);
        }
        sources.push(argument);
    }

    // A mutable server can bootstrap itself through its management tools; an immutable one cannot.
    if (!mutable && sources.length === 0) {
        throw new Error('At least one inline definition array or JSON file is required');
    }
    return debugLog === undefined ? { mutable, sources } : { mutable, debugLog, sources };
}

/** Loads configuration completely before handing stdout to the MCP stdio transport. */
async function run(arguments_: readonly string[]): Promise<void> {
    const options = parseCliArguments(arguments_);
    if ('help' in options) {
        process.stdout.write(`${USAGE}\n`);
        return;
    }

    const debug = options.debugLog === undefined ? undefined : createDebugTrace(options.debugLog);
    const trace: VoidTrace = debug?.trace ?? (() => undefined);
    if (debug) {
        process.stderr.write(`void-mcp: debug trace ${debug.path}\n`);
    }
    process.once('exit', code => trace('process_exit', { code }));

    try {
        // Fail before serving if any source would produce a partial or incoherent tool set.
        const definitions = await loadToolDefinitions(options.sources);
        trace('definitions_loaded', {
            sourceCount: options.sources.length,
            toolNames: definitions.map(definition => definition.name)
        });
        const handle = serveStdio(
            () => createVoidServer(definitions, { mutable: options.mutable, trace }),
            { onerror: error => trace('transport_error', { error: error.message }) }
        );
        trace('stdio_serving');

        // Give terminal-launched servers a clean shutdown path without contaminating protocol stdout.
        for (const signal of ['SIGINT', 'SIGTERM'] as const) {
            process.once(signal, () => {
                trace('signal_received', { signal });
                void handle.close().then(
                    () => trace('stdio_closed', { signal }),
                    error => trace('stdio_close_failed', { signal, error: errorMessage(error) })
                );
            });
        }
    } catch (error) {
        trace('startup_failed', { error: errorMessage(error) });
        throw error;
    }
}

run(process.argv.slice(2)).catch(error => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`void-mcp: ${message}\n\n${USAGE}\n`);
    process.exitCode = 1;
});

/** Converts an unknown close failure into a stable trace value. */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
