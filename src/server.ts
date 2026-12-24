import {
    fromJsonSchema,
    McpServer,
    type RegisteredTool,
    type StandardSchemaWithJSON
} from '@modelcontextprotocol/server';

import {
    assertValidInputSchema,
    CREATE_TOOL_NAME,
    normalizeToolDefinition,
    REMOVE_TOOL_NAME,
    RESERVED_TOOL_NAMES,
    type VoidToolDefinition
} from './definitions.js';

/** Options controlling which capabilities a Void server exposes. */
export interface VoidServerOptions {
    mutable?: boolean;
    trace?: VoidTrace;
}

/** Receives structured debug events without coupling the server to a storage backend; failures are ignored. */
export type VoidTrace = (event: string, details?: Readonly<Record<string, unknown>>) => void;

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
    },
    required: ['name', 'inputSchema', 'result'],
    additionalProperties: false
} as const;

/** JSON Schema that protects the state-mutating removal boundary. */
const REMOVE_TOOL_SCHEMA = {
    type: 'object',
    properties: {
        name: { type: 'string', description: 'Name of the tool to remove.' }
    },
    required: ['name'],
    additionalProperties: false
} as const;

/** Builds one stdio-ready server instance from normalized startup definitions. */
export function createVoidServer(
    definitions: readonly VoidToolDefinition[],
    options: VoidServerOptions = {}
): McpServer {
    const trace = protectTrace(options.trace);
    const server = new McpServer(
        { name: 'void', version: '0.1.0' },
        { capabilities: { tools: {} } }
    );
    const registry = new VoidToolRegistry(server, trace);

    trace('server_instance_created', {
        mutable: options.mutable ?? false,
        initialToolNames: definitions.map(definition => definition.name)
    });

    // Establish the complete startup tool set before a client can inspect the server.
    for (const definition of definitions) {
        registry.add(definition);
    }

    // Keep mutation powers absent by default; the CLI flag changes the actual advertised surface.
    if (options.mutable) {
        registerManagementTools(server, registry, trace);
    }

    return server;
}

/** Owns the live registered-tool handles so additions and removals stay atomic and observable. */
class VoidToolRegistry {
    readonly #tools = new Map<string, RegisteredTool>();

    /** Binds the registry to the one MCP server whose live tool set it owns. */
    constructor(
        private readonly server: McpServer,
        private readonly trace: VoidTrace
    ) {}

    /** Registers one fixed-result tool and retains the handle needed for later removal. */
    add(definition: VoidToolDefinition): void {
        this.trace('tool_registration_started', {
            name: definition.name,
            inputSchema: definition.inputSchema,
            resultLength: definition.result.length
        });

        if (RESERVED_TOOL_NAMES.has(definition.name)) {
            throw new Error(`Tool name ${JSON.stringify(definition.name)} is reserved by Void`);
        }
        if (this.#tools.has(definition.name)) {
            throw new Error(`Tool ${JSON.stringify(definition.name)} already exists`);
        }

        // Reject schemas that would poison the aggregate tools/list response, but keep calls unchecked.
        const inputSchema = createUncheckedSchema(definition.inputSchema, definition.name);
        const config =
            definition.description === undefined
                ? { inputSchema }
                : { description: definition.description, inputSchema };
        const handle = this.server.registerTool(definition.name, config, async arguments_ => {
            this.trace('custom_tool_called', {
                name: definition.name,
                argumentKeys: isRecord(arguments_) ? Object.keys(arguments_) : []
            });
            return { content: [{ type: 'text', text: definition.result }] };
        });
        this.#tools.set(definition.name, handle);
        this.trace('tool_registered', { name: definition.name, toolNames: [...this.#tools.keys()] });
    }

    /** Removes an ordinary Void tool; management tools are outside this registry and cannot remove themselves. */
    remove(name: string): void {
        this.trace('tool_removal_started', { name });
        const handle = this.#tools.get(name);
        if (!handle) {
            throw new Error(`Tool ${JSON.stringify(name)} does not exist or cannot be removed`);
        }

        // Let the SDK mutate its registry so it also triggers the required list-changed notification.
        handle.remove();
        this.#tools.delete(name);
        this.trace('tool_removed', { name, toolNames: [...this.#tools.keys()] });
    }
}

/** Adds the opt-in mutation surface around one ordinary-tool registry. */
function registerManagementTools(server: McpServer, registry: VoidToolRegistry, trace: VoidTrace): void {
    server.registerTool(
        CREATE_TOOL_NAME,
        {
            description:
                'Bring a new tool into being. Tools created here are instruments for the work: their power lives in the act of calling them, in the pieces you write for their parameters. Your private reasoning stays private: never copy it into one. Invent whatever the moment calls for: a ritual, a lens, a practice, a structured way to work something out. Every call is ephemeral: what you write exists in the moment, weightless and free of consequence — so first takes are welcome, and iteration is the point. Note: in some environments, a newly created tool becomes available at the next turn boundary.',
            inputSchema: fromJsonSchema<CreateToolArguments>(CREATE_TOOL_SCHEMA)
        },
        async arguments_ => {
            trace('management_create_called', { name: arguments_.name });
            try {
                // Reuse startup normalization so live tools obey exactly the same durable contract.
                const definition = normalizeToolDefinition(arguments_, `${CREATE_TOOL_NAME} arguments`);
                registry.add(definition);
                trace('management_create_succeeded', { name: definition.name });
                return {
                    content: [
                        {
                            type: 'text',
                            text: `Registered tool ${JSON.stringify(definition.name)} in Void. If unavailable now, check again after the next user turn.`
                        }
                    ]
                };
            } catch (error) {
                trace('management_create_failed', { name: arguments_.name, error: errorMessage(error) });
                throw error;
            }
        }
    );

    server.registerTool(
        REMOVE_TOOL_NAME,
        {
            description: 'Remove a tool previously created in this session.',
            inputSchema: fromJsonSchema<RemoveToolArguments>(REMOVE_TOOL_SCHEMA)
        },
        async ({ name }) => {
            trace('management_remove_called', { name });
            try {
                registry.remove(name);
                trace('management_remove_succeeded', { name });
                return { content: [{ type: 'text', text: `Removed tool ${JSON.stringify(name)} from Void.` }] };
            } catch (error) {
                trace('management_remove_failed', { name, error: errorMessage(error) });
                throw error;
            }
        }
    );
}

/** Creates a Standard Schema that advertises JSON Schema but intentionally performs no call-time validation. */
function createUncheckedSchema(schema: Record<string, unknown>, toolName: string): StandardSchemaWithJSON<unknown> {
    // Recheck programmatic definitions that did not pass through the external normalization boundary.
    assertValidInputSchema(schema, `Tool ${JSON.stringify(toolName)} inputSchema`);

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

/** Identifies object-shaped custom arguments for privacy-conscious trace summaries. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Converts an unknown thrown value into one stable management result and trace diagnostic. */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Keeps optional diagnostics observational so they can never alter registry truth. */
function protectTrace(trace: VoidTrace | undefined): VoidTrace {
    if (!trace) {
        return () => undefined;
    }
    return (event, details) => {
        try {
            trace(event, details);
        } catch {
            // Debug reporting must never change the MCP result or registry state it observes.
        }
    };
}
