/** The form of the model's answer. A broken answer is rejected whole: never repaired, never asked for again. */
import { z } from 'zod';

export const PLATFORMS = ['tv-web', 'android', 'ios'] as const;

const oneLine = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/, 'must be one line');
const answerSchema = z
  .object({
    tests: z
      .array(z.object({ reason: oneLine(300), code: z.string().min(1).max(12_000) }).strict())
      .min(1)
      .max(3),
    untested: z
      .array(
        z.object({ platform: z.enum(PLATFORMS), where: oneLine(300), why: oneLine(400) }).strict(),
      )
      .max(6),
  })
  .strict();
export type BugAnswer = z.infer<typeof answerSchema>;
export type GeneratedTest = BugAnswer['tests'][number];
export type Untested = BugAnswer['untested'][number];

export const BUG_ANSWER_JSON_SCHEMA = JSON.stringify({
  ...z.toJSONSchema(answerSchema),
  $schema: undefined,
});

export function readBugAnswer(
  text: string,
): ({ ok: true } & BugAnswer) | { ok: false; problem: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'the answer is not JSON' };
  }
  const result = answerSchema.safeParse(json);
  if (result.success) return { ok: true, ...result.data };
  const issue = result.error.issues[0]!;
  return { ok: false, problem: `${issue.path.join('.') || 'answer'}: ${issue.message}` };
}
