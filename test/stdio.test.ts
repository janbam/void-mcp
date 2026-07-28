import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

/** Minimal valid schema for stdio transport fixtures. */
const EMPTY_INPUT_SCHEMA = { type: 'object', properties: {} };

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
        args: [resolve('dist/src/cli.js'), '--mutable', '[]'],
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
