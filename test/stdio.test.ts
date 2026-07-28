import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

/** Minimal valid schema for stdio transport fixtures. */
const EMPTY_INPUT_SCHEMA = { type: 'object', properties: {} };

test('rejects malformed startup schemas before waiting for MCP input', { timeout: 2000 }, async t => {
    const malformed = JSON.stringify([
        { name: 'poison', inputSchema: { type: 'object', properties: ['not', 'a', 'map'] }, result: 'nope' }
    ]);
    const child = spawn(process.execPath, [resolve('dist/src/cli.js'), malformed], {
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(() => {
        if (child.exitCode === null) {
            child.kill();
        }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));

    // A configuration defect must terminate before stdout becomes an MCP transport.
    const [exitCode] = await once(child, 'close');
    assert.equal(exitCode, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /inputSchema is not valid JSON Schema.*properties/);
});

test('requires a definition source when mutable mode is absent', { timeout: 2000 }, async t => {
    const child = spawn(process.execPath, [resolve('dist/src/cli.js')], {
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(() => {
        if (child.exitCode === null) {
            child.kill();
        }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));

    // Preserve the fail-fast gate for a server that has no way to acquire tools later.
    const [exitCode] = await once(child, 'close');
    assert.equal(exitCode, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /At least one inline definition array or JSON file is required/);
});

test('serves tools combined from a JSON file and an inline array over real stdio', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'void-stdio-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'tools.json');
    await writeFile(file, JSON.stringify([{ name: 'from_file', inputSchema: EMPTY_INPUT_SCHEMA, result: 'file result' }]));
    const inline = JSON.stringify([{ name: 'inline', inputSchema: EMPTY_INPUT_SCHEMA, result: 'inline result' }]);

    // Launch the built executable exactly as an MCP host does, with stdout reserved for JSON-RPC.
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [resolve('dist/src/cli.js'), file, inline],
        stderr: 'pipe'
    });
    const client = new Client({ name: 'void-stdio-test', version: '1.0.0' });
    t.after(() => client.close());
    await client.connect(transport);

    const listed = await client.listTools();
    assert.deepEqual(
        listed.tools.map(tool => tool.name),
        ['from_file', 'inline']
    );
    assert.deepEqual((await client.callTool({ name: 'from_file', arguments: {} })).content, [
        { type: 'text', text: 'file result' }
    ]);
    assert.deepEqual((await client.callTool({ name: 'inline', arguments: {} })).content, [
        { type: 'text', text: 'inline result' }
    ]);
});

test('exposes management tools over stdio only when the mutable CLI flag is present', async t => {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [resolve('dist/src/cli.js'), '--mutable'],
        stderr: 'pipe'
    });
    const client = new Client({ name: 'void-mutable-stdio-test', version: '1.0.0' });
    t.after(() => client.close());
    await client.connect(transport);

    const listed = await client.listTools();
    assert.deepEqual(
        listed.tools.map(tool => tool.name),
        ['void_create_tool', 'void_remove_tool']
    );
});

test('writes opt-in debug events to JSONL without touching protocol stdout', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'void-debug-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const debugLog = join(directory, 'trace.jsonl');
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [resolve('dist/src/cli.js'), '--mutable', '--debug-log', debugLog, '[]'],
        stderr: 'pipe'
    });
    const client = new Client({ name: 'void-debug-test', version: '1.0.0' });
    t.after(() => client.close());
    await client.connect(transport);

    await client.callTool({
        name: 'void_create_tool',
        arguments: { name: 'traced', inputSchema: { type: 'object' }, result: 'OK' }
    });
    await client.callTool({ name: 'traced', arguments: { secret: 'not logged' } });

    // The trace records decision points and argument names, never argument values or fixed results.
    const events = (await readFile(debugLog, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>);
    assert.ok(events.some(event => event.event === 'stdio_serving'));
    assert.ok(events.some(event => event.event === 'tool_registered' && event.name === 'traced'));
    assert.ok(
        events.some(
            event =>
                event.event === 'custom_tool_called' &&
                event.name === 'traced' &&
                JSON.stringify(event.argumentKeys) === JSON.stringify(['secret'])
        )
    );
    assert.doesNotMatch(await readFile(debugLog, 'utf8'), /not logged|"result":"OK"/);
});
