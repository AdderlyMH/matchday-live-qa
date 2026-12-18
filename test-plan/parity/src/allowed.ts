/**
 * test-plan/parity/allowed-differences.yaml: the only differences between the
 * v1 and v2 traces of a scenario that may exist. Each entry names one trace
 * field, the ids it applies to (for element fields), and the exact value on
 * each side. Every entry (and every id it lists) must be seen in a run: an
 * allowed difference that no longer happens is stale and fails too.
 */
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

/** Step fields a difference can name. Element fields are written elements.<field>. */
export const STEP_FIELDS = [
  'label',
  'overlayVersion',
  'order',
  'focus',
  'focusPath',
  'announcer',
  'announced',
  'invariants',
  'requests',
  'connections',
] as const;
export const ELEMENT_FIELDS = ['present', 'tag', 'path', 'visible', 'text', 'attrs'] as const;

/**
 * The fields an allowed difference may name. Never `label` (the two runs must
 * take the same steps) and never `invariants` (a rewrite may not trade one
 * broken invariant for another).
 */
export const ALLOWABLE_FIELDS: readonly string[] = [
  ...STEP_FIELDS.filter((f) => f !== 'label' && f !== 'invariants'),
  ...ELEMENT_FIELDS.map((f) => `elements.${f}`),
];
const FIELD_NAMES = ALLOWABLE_FIELDS;

export const AllowedDifferenceSchema = z
  .strictObject({
    id: z.string().regex(/^AD-\d{3}$/, 'must be AD-<three digits>, for example AD-001'),
    platform: z.string().min(1),
    /** A trace field, as the comparer names it: overlayVersion, elements.path, ... */
    field: z.string().refine((f) => FIELD_NAMES.includes(f), {
      message: `must be one of ${FIELD_NAMES.join(', ')}`,
    }),
    /** For element fields: the shared ids it applies to. Each must be seen. */
    ids: z.array(z.string().min(1)).min(1).optional(),
    /** The exact value in the v1 trace and in the v2 trace. */
    v1: z.unknown(),
    v2: z.unknown(),
    what: z.string().min(1),
    why: z.string().min(1),
    approved_by: z.string().min(1),
  })
  .refine((d) => !d.field.startsWith('elements.') || d.ids !== undefined, {
    message: 'an element field needs ids',
    path: ['ids'],
  })
  .refine((d) => d.field.startsWith('elements.') || d.ids === undefined, {
    message: 'only element fields take ids',
    path: ['ids'],
  });
export type AllowedDifference = z.infer<typeof AllowedDifferenceSchema>;

const FileSchema = z.strictObject({ differences: z.array(AllowedDifferenceSchema) });

/** Parses the file's text; throws an Error listing the bad fields. */
export function parseAllowedDifferences(text: string, file: string): AllowedDifference[] {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    throw new Error(`${file}: not YAML (${(error as Error).message})`, { cause: error });
  }
  const parsed = FileSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`${file}: ${issues.join('; ')}`);
  }
  const seen = new Set<string>();
  for (const d of parsed.data.differences) {
    if (seen.has(d.id)) throw new Error(`${file}: ${d.id} is listed twice`);
    seen.add(d.id);
  }
  return parsed.data.differences;
}
