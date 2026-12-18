# Contract versioning

One version covers every contract in `contracts/schemas`: [`CONTRACT_VERSION`](CONTRACT_VERSION), `MAJOR.MINOR.PATCH`. `npm run contracts:compat` enforces the rules below: it compares `contracts/schemas` with the same files at a base (default `origin/main`; `--base <ref>` or `--base-dir <folder>`), classifies every change, and fails when the version and the changelog do not match the worst change.

## Which way a schema travels decides the rule

Each generated file says it in `x-contract.direction`:

- **sent**: the provider sends it, a consumer reads it (WebSocket messages, HTTP responses). Narrowing what is sent is safe; widening it is not.
- **received**: a client sends it, the provider reads it (the vote request, the `/live` query). Widening what is accepted is safe; narrowing it is not.

## The rules

| Change                                                                                     | sent                      | received   |
| ------------------------------------------------------------------------------------------ | ------------------------- | ---------- |
| Property removed                                                                           | breaking                  | breaking   |
| Property renamed (same schema, or the same name in another spelling, `poll_id` / `pollId`) | breaking                  | breaking   |
| New optional property                                                                      | compatible                | compatible |
| New required property                                                                      | compatible                | breaking   |
| Property became required                                                                   | compatible                | breaking   |
| Property became optional                                                                   | breaking                  | compatible |
| Type widened (`string` -> `string \| null`, `integer` -> `number`, a fixed value -> any)   | breaking                  | compatible |
| Type narrowed (the reverse)                                                                | compatible                | breaking   |
| Type changed (`string` -> `integer`, a union -> one type)                                  | breaking                  | breaking   |
| **New enum value, or new event type** (a new branch of a discriminated union)              | **needs consumer check**  | compatible |
| Enum value or event type removed                                                           | compatible                | breaking   |
| Constraint narrowed (higher `minimum`, lower `maxLength`, a new `pattern`)                 | compatible                | breaking   |
| Constraint widened (the reverse, or `dependentRequired` dropped)                           | breaking                  | compatible |
| Pattern or format changed to another                                                       | breaking                  | breaking   |
| Unknown fields allowed (`additionalProperties: false` dropped)                             | needs consumer check      | compatible |
| Unknown fields refused                                                                     | compatible                | breaking   |
| New schema file                                                                            | compatible                | compatible |
| Schema file removed                                                                        | breaking                  | breaking   |
| Any other keyword changed                                                                  | breaking (review by hand) | breaking   |

**Needs consumer check.** A client that switches on a value (an event type, a poll state) and is strict about it breaks on a value it does not know. Our clients are meant to ignore unknown values (R-08), but that is a client's promise, not the provider's, so the change counts as breaking for the version until every consumer has been checked: tv-web, android and ios.

**"Became required" on a sent message is compatible.** The provider now always sends a field it sometimes sent; no reader loses anything. The same change on a request breaks every client that leaves the field out.

Annotations (`title`, `description`, `default`, `examples`, `x-contract`) are never changes. Loose twins (`*.loose.json`) are not compared: they are derived from the strict files.

## The version rule

| Worst change                             | Required bump |
| ---------------------------------------- | ------------- |
| breaking, or needs consumer check        | major         |
| compatible                               | minor         |
| none (docs, examples, the AsyncAPI text) | none or patch |

- A bigger bump than required is fine; a version that goes back fails.
- Every bump needs a `## <new version>` section in [CHANGELOG.md](CHANGELOG.md) that says what changed and why (for a breaking change: which consumers were updated, and when).
- The AsyncAPI documents carry the same version in `info.version` (a contracts test checks it).
- **Initial version.** When the base has no `contracts/schemas` (today's `origin/main`), every schema is new: compat says so, and only checks that `CHANGELOG.md` has a section for the current version.

## Changing a contract

1. Change the provider's zod schema (and the code that sends it).
2. `npm run contracts:generate`. Without it, the drift test and `npm run contracts:check` fail with "run npm run contracts:generate".
3. `npm run contracts:compat` shows the classified changes and the bump they need.
4. Bump `CONTRACT_VERSION` and `info.version` in both AsyncAPI documents, add the changelog section, update the worked examples.
5. Run the provider's contract tests: they replay every consumer pact and every example against the real code.

The `contracts` CI job runs compat on every pull request (against the branch it merges into) and on every push to main (against main before the push), see [README.md](README.md#what-checks-what).
