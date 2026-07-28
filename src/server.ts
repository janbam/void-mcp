import {
    fromJsonSchema,
    McpServer,
    type RegisteredTool,
    type StandardSchemaWithJSON
} from '@modelcontextprotocol/server';

import {
    CREATE_TOOL_NAME,
    normalizeToolDefinition,
    REMOVE_TOOL_NAME,
    RESERVED_TOOL_NAMES,
    type VoidToolDefinition
} from './definitions.js';

/** Options controlling which capabilities a Void server exposes. */
export interface VoidServerOptions {
    mutable?: boolean;
}

/** Validated argument contract for live tool creation. */
interface CreateToolArguments {
    name: string;
    description?: string;
    inputSchema: Record<string, unknown>;
    result: string;
}

/** Validated argument contract for live tool removal. */
interface RemoveToolArguments {
    name: string;
}

/** JSON Schema that protects the state-mutating creation boundary. */
const CREATE_TOOL_SCHEMA = {
    type: 'object',
    properties: {
        name: { type: 'string', description: 'Name of the new do-nothing tool.' },
        description: { type: 'string', description: 'Description shown to agents for the new tool.' },
        inputSchema: { type: 'object', description: 'JSON Schema advertised as the new tool input contract.' },
        result: { type: 'string', description: 'Text returned verbatim whenever the new tool is called.' }
    },
    required: ['name', 'inputSchema', 'result'],
    additionalProperties: false
} as const;

/** JSON Schema that protects the state-mutating removal boundary. */
const REMOVE_TOOL_SCHEMA = {
    type: 'object',
    properties: {
        name: { type: 'string', description: 'Name of the do-nothing tool to remove.' }
    },
    required: ['name'],
    additionalProperties: false
} as const;

/** Builds one stdio-ready server instance from normalized startup definitions. */
export function createVoidServer(
    definitions: readonly VoidToolDefinition[],
    options: VoidServerOptions = {}
): McpServer {
    const server = new McpServer(
        { name: 'void', version: '0.1.0' },
        { capabilities: { tools: {} } }
    );
    const registry = new VoidToolRegistry(server);

    // Establish the complete startup tool set before a client can inspect the server.
    for (const definition of definitions) {
        registry.add(definition);
    }

    // Keep mutation powers absent by default; the CLI flag changes the actual advertised surface.
    if (options.mutable) {
        registerManagementTools(server, registry);
    }

    return server;
}

/** Owns the live registered-tool handles so additions and removals stay atomic and observable. */
class VoidToolRegistry {
    readonly #tools = new Map<string, RegisteredTool>();

    /** Binds the registry to the one MCP server whose live tool set it owns. */
    constructor(private readonly server: McpServer) {}

    /** Registers one fixed-result tool and retains the handle needed for later removal. */
    add(definition: VoidToolDefinition): void {
        if (RESERVED_TOOL_NAMES.has(definition.name)) {
            throw new Error(`Tool name ${JSON.stringify(definition.name)} is reserved by Void`);
        }
        if (this.#tools.has(definition.name)) {
            throw new Error(`Tool ${JSON.stringify(definition.name)} already exists`);
        }

        // Advertise the caller's schema while deliberately accepting every runtime argument unchanged.
        const inputSchema = createUncheckedSchema(definition.inputSchema);
        const config =
            definition.description === undefined
                ? { inputSchema }
                : { description: definition.description, inputSchema };
        const handle = this.server.registerTool(
            definition.name,
            config,
            async () => ({ content: [{ type: 'text', text: definition.result }] })
        );
        this.#tools.set(definition.name, handle);
    }

    /** Removes an ordinary Void tool; management tools are outside this registry and cannot remove themselves. */
    remove(name: string): void {
        const handle = this.#tools.get(name);
        if (!handle) {
            throw new Error(`Tool ${JSON.stringify(name)} does not exist or cannot be removed`);
        }

        // Let the SDK mutate its registry so it also emits the required list-changed notification.
        handle.remove();
        this.#tools.delete(name);
    }
}

/** Adds the opt-in mutation surface around one ordinary-tool registry. */
function registerManagementTools(server: McpServer, registry: VoidToolRegistry): void {
    server.registerTool(
        CREATE_TOOL_NAME,
        {
            description: 'Create a do-nothing tool for this Void server process.',
            inputSchema: fromJsonSchema<CreateToolArguments>(CREATE_TOOL_SCHEMA)
        },
        async arguments_ => {
            // Reuse startup normalization so live tools obey exactly the same durable contract.
            const definition = normalizeToolDefinition(arguments_, `${CREATE_TOOL_NAME} arguments`);
            registry.add(definition);
            return { content: [{ type: 'text', text: `Created tool ${JSON.stringify(definition.name)}.` }] };
        }
    );

    server.registerTool(
        REMOVE_TOOL_NAME,
        {
            description: 'Remove a do-nothing tool from this Void server process.',
            inputSchema: fromJsonSchema<RemoveToolArguments>(REMOVE_TOOL_SCHEMA)
        },
        async ({ name }) => {
            registry.remove(name);
            return { content: [{ type: 'text', text: `Removed tool ${JSON.stringify(name)}.` }] };
        }
    );
}

/** Creates a Standard Schema that advertises JSON Schema but intentionally performs no call-time validation. */
function createUncheckedSchema(schema: Record<string, unknown>): StandardSchemaWithJSON<unknown> {
    return {
        '~standard': {
            version: 1,
            vendor: 'void',
            jsonSchema: {
                input: () => schema,
                output: () => schema
            },
            validate: value => ({ value })
        }
    };
}
