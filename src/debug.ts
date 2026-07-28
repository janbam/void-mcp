import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import type { VoidTrace } from './server.js';

/** One append-only JSONL trace session and its resolved output path. */
export interface DebugTrace {
    path: string;
    trace: VoidTrace;
}

/** Creates an append-only JSONL trace without ever writing diagnostics to MCP stdout. */
export function createDebugTrace(path: string): DebugTrace {
    const resolvedPath = resolve(path);
    const session = `${process.pid}-${Date.now()}`;

    // Prepare one explicit diagnostic sink before the protocol transport starts.
    mkdirSync(dirname(resolvedPath), { recursive: true });

    const line = (event: string, details: Readonly<Record<string, unknown>> = {}) =>
        `${JSON.stringify({ timestamp: new Date().toISOString(), session, pid: process.pid, event, ...details })}\n`;

    // Prove the configured sink is writable before allowing a debug-launched server to start.
    appendFileSync(resolvedPath, line('trace_started'), 'utf8');
    let reportedWriteFailure = false;
    const trace: VoidTrace = (event, details) => {
        try {
            appendFileSync(resolvedPath, line(event, details), 'utf8');
        } catch (error) {
            // Degrade diagnostics only; a later disk failure must not rewrite MCP behavior.
            if (!reportedWriteFailure) {
                reportedWriteFailure = true;
                try {
                    process.stderr.write(`void-mcp: debug trace write failed: ${errorMessage(error)}\n`);
                } catch {
                    // A broken diagnostic sink and stderr still do not outrank the protocol.
                }
            }
        }
    };
    return { path: resolvedPath, trace };
}

/** Converts an unknown filesystem failure into a bounded stderr diagnostic. */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
