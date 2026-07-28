import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadToolDefinitions } from '../src/definitions.js';

/** Minimal valid custom-tool schema shared by definition-loader cases. */
const EMPTY_INPUT_SCHEMA = { type: 'object', properties: {} };

test('concatenates inline arrays and multiple array-valued files in source order', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'void-definitions-'));
    t.after(() => rm(directory, { recursive: true, force: true }));

    // Give each source a distinct tool so the result proves both aggregation and ordering.
    const firstFile = join(directory, 'first.json');
    const secondFile = join(directory, 'second.json');
    await writeFile(
        firstFile,
        JSON.stringify([{ name: 'from_first_file', inputSchema: EMPTY_INPUT_SCHEMA, result: 'first' }])
    );
    await writeFile(
        secondFile,
        JSON.stringify([
            { name: 'from_second_file_a', inputSchema: EMPTY_INPUT_SCHEMA, result: 'second-a' },
            { name: 'from_second_file_b', inputSchema: EMPTY_INPUT_SCHEMA, result: 'second-b' }
        ])
    );

    const inline = JSON.stringify([{ name: 'inline', inputSchema: EMPTY_INPUT_SCHEMA, result: '' }]);
    const definitions = await loadToolDefinitions([firstFile, inline, secondFile]);

    assert.deepEqual(
        definitions.map(definition => definition.name),
        ['from_first_file', 'inline', 'from_second_file_a', 'from_second_file_b']
    );
    assert.equal(definitions[1]?.result, '');
});

test('rejects duplicate names across different sources', async () => {
    const first = JSON.stringify([{ name: 'same', inputSchema: EMPTY_INPUT_SCHEMA, result: 'one' }]);
    const second = JSON.stringify([{ name: 'same', inputSchema: EMPTY_INPUT_SCHEMA, result: 'two' }]);

    await assert.rejects(loadToolDefinitions([first, second]), /Tool "same" is defined more than once/);
});

test('requires object-rooted input schemas and rejects unknown definition properties', async () => {
    const wrongRoot = JSON.stringify([{ name: 'wrong', inputSchema: { type: 'string' }, result: 'nope' }]);
    const misspelled = JSON.stringify([
        { name: 'typo', inputSchema: EMPTY_INPUT_SCHEMA, result: 'nope', descrption: 'misspelled' }
    ]);

    await assert.rejects(loadToolDefinitions([wrongRoot]), /inputSchema\.type must be "object"/);
    await assert.rejects(loadToolDefinitions([misspelled]), /unknown property "descrption"/);
});

test('rejects malformed JSON Schema keywords during definition loading', async () => {
    const malformed = JSON.stringify([
        { name: 'poison', inputSchema: { type: 'object', properties: ['not', 'a', 'map'] }, result: 'nope' }
    ]);

    await assert.rejects(loadToolDefinitions([malformed]), /inputSchema is not valid JSON Schema.*properties/);
});

test('validates schemas independently when definitions reuse a JSON Schema $id', async () => {
    const sharedId = 'https://void.invalid/shared-schema';
    const definitions = JSON.stringify([
        { name: 'valid', inputSchema: { $id: sharedId, type: 'object', properties: {} }, result: 'yes' },
        { name: 'poison', inputSchema: { $id: sharedId, type: 'object', properties: [] }, result: 'nope' }
    ]);

    // The second candidate must compile itself instead of borrowing AJV's first cached validator.
    await assert.rejects(loadToolDefinitions([definitions]), /Tool "poison" inputSchema.*properties/);
});

test('rejects management tool names before the server starts', async () => {
    const reserved = JSON.stringify([
        { name: 'void_create_tool', inputSchema: EMPTY_INPUT_SCHEMA, result: 'collision' }
    ]);

    await assert.rejects(loadToolDefinitions([reserved]), /"void_create_tool" is reserved by Void/);
});
