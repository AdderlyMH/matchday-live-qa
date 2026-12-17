/** Validates values against the committed schema files with Ajv (JSON Schema draft 2020-12). */
import Ajv2020 from 'ajv/dist/2020';
import type { ErrorObject, ValidateFunction } from 'ajv';
import { INFO_KEYWORD } from './info';
import { readSchemaDir } from './schema-files';
import { SCHEMAS_DIR } from './paths';

export interface ValidationResult {
  valid: boolean;
  /** One line per error: `<instance path> <message>`. */
  errors: string[];
}

function describe(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((e) => {
    const where = e.instancePath === '' ? '(root)' : e.instancePath;
    const extra =
      e.keyword === 'additionalProperties'
        ? ` (${String((e.params as { additionalProperty?: string }).additionalProperty)})`
        : '';
    return `${where} ${e.message ?? e.keyword}${extra}`;
  });
}

/** Every schema in a schemas folder, compiled once, by name (`live-sim.ws.event`, with or without `.json`). */
export class SchemaValidator {
  private readonly compiled = new Map<string, ValidateFunction>();

  constructor(dir: string = SCHEMAS_DIR) {
    // strict: an unknown keyword in a generated schema is an error, not ignored.
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    ajv.addKeyword(INFO_KEYWORD);
    for (const [file, text] of readSchemaDir(dir)) {
      this.compiled.set(file.replace(/\.json$/, ''), ajv.compile(JSON.parse(text) as object));
    }
  }

  names(): string[] {
    return [...this.compiled.keys()].sort();
  }

  has(name: string): boolean {
    return this.compiled.has(name.replace(/\.json$/, ''));
  }

  validate(name: string, value: unknown): ValidationResult {
    const fn = this.compiled.get(name.replace(/\.json$/, ''));
    if (!fn) throw new Error(`no schema ${name} in contracts/schemas`);
    const valid = fn(value);
    return { valid, errors: valid ? [] : describe(fn.errors) };
  }
}
