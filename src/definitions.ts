import { readFile } from 'node:fs/promises';

import { fromJsonSchema } from '@modelcontextprotocol/server';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';

/** A Void tool advertises an input contract and always returns one fixed string. */
export interface VoidToolDefinition {
    name: string;
    description?: string;
    inputSchema: Record<string, unknown> & { type: 'object' };
    result: string;
}

/** Stable name of the opt-in tool that creates live Void tools. */
export const CREATE_TOOL_NAME = 'void_create_tool';

/** Stable name of the opt-in tool that removes live Void tools. */
export const REMOVE_TOOL_NAME = 'void_remove_tool';

/** Names owned by Void's management surface and unavailable to custom tools. */
export const RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set([CREATE_TOOL_NAME, REMOVE_TOOL_NAME]);

/** MCP's interoperable custom-tool name grammar. */
const TOOL_NAME_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/** Complete v2 definition surface; extra keys are treated as likely mistakes. */
const DEFINITION_KEYS = new Set(['name', 'description', 'inputSchema', 'result']);

/** Loads and concatenates inline definition arrays and array-valued JSON files in argument order. */
export async function loadToolDefinitions(sources: readonly string[]): Promise<VoidToolDefinition[]> {
    const definitions: VoidToolDefinition[] = [];

    // Resolve each source sequentially so CLI order remains the registration order agents observe.
    for (const [sourceIndex, source] of sources.entries()) {
        const inline = source.trimStart().startsWith('[');
        const label = inline ? `argument ${sourceIndex + 1}` : source;
        const text = inline ? source : await readDefinitionFile(source);
        const values = parseDefinitionArray(text, label);

        // Normalize every external value before it crosses into the server registry.
        for (const [definitionIndex, value] of values.entries()) {
            definitions.push(normalizeToolDefinition(value, `${label}[${definitionIndex}]`));
        }
    }

    rejectDuplicateNames(definitions);
    return definitions;
}

/** Validates one unknown value and returns the canonical definition used by the registry. */
export function normalizeToolDefinition(value: unknown, label = 'tool definition'): VoidToolDefinition {
    if (!isRecord(value)) {
        throw new Error(`${label} must be an object`);
    }

    // Reject misspelled configuration instead of silently advertising a different tool contract.
    for (const key of Object.keys(value)) {
        if (!DEFINITION_KEYS.has(key)) {
            throw new Error(`${label} has unknown property ${JSON.stringify(key)}`);
        }
    }

    const name = requireString(value.name, `${label}.name`);
    if (!TOOL_NAME_PATTERN.test(name)) {
        throw new Error(`${label}.name must contain 1-128 characters from A-Z, a-z, 0-9, _, -, and .`);
    }
    if (RESERVED_TOOL_NAMES.has(name)) {
        throw new Error(`${label}.name ${JSON.stringify(name)} is reserved by Void`);
    }

    const description = value.description === undefined ? undefined : requireString(value.description, `${label}.description`);
    const result = requireString(value.result, `${label}.result`);
    const inputSchema = requireInputSchema(value.inputSchema, `${label}.inputSchema`);

    // Compile at the external boundary so malformed startup files fail before stdio begins.
    assertValidInputSchema(inputSchema, `Tool ${JSON.stringify(name)} inputSchema`);

    return description === undefined ? { name, inputSchema, result } : { name, description, inputSchema, result };
}

/** Compiles one advertised input schema without retaining call-time validation. */
export function assertValidInputSchema(schema: Record<string, unknown>, label: string): void {
    try {
        // Isolate candidates so an earlier schema with the same $id cannot satisfy AJV's cache lookup.
        fromJsonSchema(schema, new AjvJsonSchemaValidator());
    } catch (error) {
        throw new Error(`${label} is not valid JSON Schema: ${errorMessage(error)}`, { cause: error });
    }
}

/** Reads one UTF-8 definition file while preserving its path in diagnostics. */
async function readDefinitionFile(path: string): Promise<string> {
    try {
        return await readFile(path, 'utf8');
    } catch (error) {
        throw new Error(`Cannot read definition file ${JSON.stringify(path)}: ${errorMessage(error)}`, { cause: error });
    }
}

/** Parses a source and enforces the per-source top-level array contract. */
function parseDefinitionArray(text: string, label: string): unknown[] {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (error) {
        throw new Error(`Cannot parse ${label} as JSON: ${errorMessage(error)}`, { cause: error });
    }

    if (!Array.isArray(value)) {
        throw new Error(`${label} must contain a top-level JSON array`);
    }
    return value;
}

/** Narrows an advertised schema to the object-rooted shape required for MCP tool input. */
function requireInputSchema(value: unknown, label: string): Record<string, unknown> & { type: 'object' } {
    if (!isRecord(value)) {
        throw new Error(`${label} must be a JSON Schema object`);
    }
    if (value.type !== 'object') {
        throw new Error(`${label}.type must be "object"`);
    }
    return value as Record<string, unknown> & { type: 'object' };
}

/** Rejects registry collisions across the fully concatenated startup definition set. */
function rejectDuplicateNames(definitions: readonly VoidToolDefinition[]): void {
    const names = new Set<string>();
    for (const definition of definitions) {
        if (names.has(definition.name)) {
            throw new Error(`Tool ${JSON.stringify(definition.name)} is defined more than once`);
        }
        names.add(definition.name);
    }
}

/** Requires a string while retaining the precise configuration path in the error. */
function requireString(value: unknown, label: string): string {
    if (typeof value !== 'string') {
        throw new Error(`${label} must be a string`);
    }
    return value;
}

/** Identifies plain JSON object values at the untyped configuration boundary. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Converts an unknown thrown value into a stable CLI diagnostic. */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
