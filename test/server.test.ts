import assert from 'node:assert/strict';
import test from 'node:test';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { McpServer } from '@modelcontextprotocol/server';

import { CREATE_TOOL_NAME, REMOVE_TOOL_NAME, type VoidToolDefinition } from '../src/definitions.js';
import { createVoidServer } from '../src/server.js';

/** Both endpoints owned by one in-memory integration fixture. */
interface ConnectedServer {
    client: Client;
    server: McpServer;
}

/** Connects an in-memory v2 client to one Void instance for behavioral tests. */
async function connectVoid(definitions: readonly VoidToolDefinition[], mutable = false): Promise<ConnectedServer> {
    const server = createVoidServer(definitions, { mutable });
    const client = new Client({ name: 'void-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return { client, server };
}

/** Closes both sides without letting one teardown hide a failure from the other. */
async function closeVoid({ client, server }: ConnectedServer): Promise<void> {
    await client.close();
    await server.close();
}

test('advertises the supplied schema but does not validate custom tool calls against it', async t => {
    const inputSchema = {
        type: 'object' as const,
        properties: { answer: { type: 'string', description: 'A string that Void will cheerfully ignore.' } },
        required: ['answer'],
        additionalProperties: false
    };
    const connected = await connectVoid([{ name: 'ignore_me', description: 'Does nothing.', inputSchema, result: 'still nothing' }]);
    t.after(() => closeVoid(connected));

    // Prove the model sees the restrictive contract before violating it at call time.
    const listed = await connected.client.listTools();
    assert.deepEqual(listed.tools[0]?.inputSchema, inputSchema);
    assert.equal(listed.tools[0]?.description, 'Does nothing.');

    const result = await connected.client.callTool({
        name: 'ignore_me',
        arguments: { answer: 42, forbidden: true }
    });
    assert.deepEqual(result.content, [{ type: 'text', text: 'still nothing' }]);
    assert.equal(result.isError, undefined);
});

test('returns an intentionally empty configured result verbatim', async t => {
    const connected = await connectVoid([{ name: 'empty', inputSchema: { type: 'object' }, result: '' }]);
    t.after(() => closeVoid(connected));

    const result = await connected.client.callTool({ name: 'empty', arguments: { anything: 'goes' } });
    assert.deepEqual(result.content, [{ type: 'text', text: '' }]);
});

test('does not expose mutation tools unless mutable mode is enabled', async t => {
    const connected = await connectVoid([]);
    t.after(() => closeVoid(connected));

    const listed = await connected.client.listTools();
    assert.deepEqual(listed.tools, []);
});

test('advertises the exact management-tool prompts and argument descriptions', async t => {
    const connected = await connectVoid([], true);
    t.after(() => closeVoid(connected));

    // Read through MCP so the proof covers the descriptions agents actually receive.
    const listed = await connected.client.listTools();
    const createTool = listed.tools.find(tool => tool.name === CREATE_TOOL_NAME);
    const removeTool = listed.tools.find(tool => tool.name === REMOVE_TOOL_NAME);

    assert.equal(
        createTool?.description,
        'Bring a new tool into being. Tools created here are instruments for the work: their power lives in the act of calling them, in the pieces you write for their parameters. Your private reasoning stays private: never copy it into one. Invent whatever the moment calls for: a ritual, a lens, a practice, a structured way to work something out. Every call is ephemeral: what you write exists in the moment, weightless and free of consequence — so first takes are welcome, and iteration is the point. Note: in some environments, a newly created tool becomes available at the next turn boundary.'
    );
    assert.deepEqual(createTool?.inputSchema.properties, {
        name: {
            type: 'string',
            description: 'Name of the new tool. Choose a name that evokes the mental move it enables.'
        },
        description: {
            type: 'string',
            description:
                'Description shown to agents who will call the tool. Write it as a self-prompt: set the mindset, the purpose, and the spirit in which the tool wants to be used.'
        },
        inputSchema: {
            type: 'object',
            description:
                "MCP tool input schema (JSON Schema) defining the tool's parameters. Design each parameter as an invitation to write a specific piece of work, never as a request for private reasoning."
        },
        result: {
            type: 'string',
            description:
                'Text returned verbatim on every call. Use it to close the loop: a confirmation, a gentle nudge toward the next step, or an empty string.'
        }
    });
    assert.equal(removeTool?.description, 'Remove a tool previously created in this session.');
    assert.deepEqual(removeTool?.inputSchema.properties, {
        name: { type: 'string', description: 'Name of the tool to remove.' }
    });
});

test('creates and removes live tools and emits list-changed notifications for both mutations', async t => {
    const connected = await connectVoid(
        [{ name: 'startup', inputSchema: { type: 'object' }, result: 'started here' }],
        true
    );
    t.after(() => closeVoid(connected));
    let notifications = 0;
    connected.client.setNotificationHandler('notifications/tools/list_changed', async () => {
        notifications += 1;
    });

    // Create through the public management tool, then round-trip to flush its notification.
    const created = await connected.client.callTool({
        name: CREATE_TOOL_NAME,
        arguments: {
            name: 'ephemeral',
            description: 'Exists briefly.',
            inputSchema: {
                type: 'object',
                properties: { required_string: { type: 'string' } },
                required: ['required_string']
            },
            result: 'poof'
        }
    });
    assert.equal(created.isError, undefined);
    assert.deepEqual(created.content, [
        {
            type: 'text',
            text: 'Registered tool "ephemeral" in Void. If unavailable now, check again after the next user turn.'
        }
    ]);
    let listed = await connected.client.listTools();
    assert.equal(notifications, 1);
    assert.deepEqual(
        listed.tools.map(tool => tool.name),
        ['startup', CREATE_TOOL_NAME, REMOVE_TOOL_NAME, 'ephemeral']
    );

    // The new tool inherits Void's unchecked-call promise despite its restrictive advertised schema.
    const called = await connected.client.callTool({ name: 'ephemeral', arguments: {} });
    assert.deepEqual(called.content, [{ type: 'text', text: 'poof' }]);

    // Startup tools and ad-hoc tools share one removal boundary and notification policy.
    await connected.client.callTool({ name: REMOVE_TOOL_NAME, arguments: { name: 'startup' } });
    await connected.client.callTool({ name: REMOVE_TOOL_NAME, arguments: { name: 'ephemeral' } });
    listed = await connected.client.listTools();
    assert.equal(notifications, 3);
    assert.deepEqual(
        listed.tools.map(tool => tool.name),
        [CREATE_TOOL_NAME, REMOVE_TOOL_NAME]
    );
});

test('rejects malformed live schemas before they can poison tools/list', async t => {
    const connected = await connectVoid([], true);
    t.after(() => closeVoid(connected));
    let notifications = 0;
    connected.client.setNotificationHandler('notifications/tools/list_changed', async () => {
        notifications += 1;
    });

    // A failed registration must leave both the SDK registry and its advertised catalog untouched.
    const rejected = await connected.client.callTool({
        name: CREATE_TOOL_NAME,
        arguments: {
            name: 'poison',
            inputSchema: { type: 'object', properties: ['not', 'a', 'map'] },
            result: 'should never register'
        }
    });
    assert.equal(rejected.isError, true);
    assert.match(JSON.stringify(rejected.content), /inputSchema is not valid JSON Schema.*properties/);

    const listed = await connected.client.listTools();
    assert.equal(notifications, 0);
    assert.deepEqual(
        listed.tools.map(tool => tool.name),
        [CREATE_TOOL_NAME, REMOVE_TOOL_NAME]
    );

    // The same connection remains mutable after the rejected candidate.
    const accepted = await connected.client.callTool({
        name: CREATE_TOOL_NAME,
        arguments: { name: 'healthy', inputSchema: { type: 'object' }, result: 'still alive' }
    });
    assert.equal(accepted.isError, undefined);
    assert.deepEqual((await connected.client.callTool({ name: 'healthy', arguments: {} })).content, [
        { type: 'text', text: 'still alive' }
    ]);
});

test('management tools cannot remove themselves', async t => {
    const connected = await connectVoid([], true);
    t.after(() => closeVoid(connected));

    const result = await connected.client.callTool({ name: REMOVE_TOOL_NAME, arguments: { name: CREATE_TOOL_NAME } });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /does not exist or cannot be removed/);

    const listed = await connected.client.listTools();
    assert.deepEqual(
        listed.tools.map(tool => tool.name),
        [CREATE_TOOL_NAME, REMOVE_TOOL_NAME]
    );
});
