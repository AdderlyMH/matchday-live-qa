# Vendored files

## `pact-schema-v4.json`

The JSON Schema of a Pact V4 file (HTTP, asynchronous and synchronous message interactions), as published by PactFlow: <https://github.com/pactflow/pact-schemas>, file `dist/pact-schema-v4.json` at commit `2676ca45a0406cc745819ff72a63bb16c3da8ad9` (2026-12-17). Licence: ISC (the repository's `package.json`; the repository has no separate licence file). SHA-256 `d1d726401a4d373d9f15c9941792204ad7ff86a1b6accdde0021920c48144cab`. Read from disk; no service is called.

The file is kept byte for byte as published (a contracts test checks the SHA-256). `contracts/src/pact-files.ts` applies two patches when it loads it, each tested (`contracts/test/pact-files.test.ts`), because the schema is stricter than the Pact V4 specification and the official implementations:

1. **`contentTypeHint` is not required on a body.** The specification marks it OPTIONAL (pact-specification, branch version-4, "Bodies"); pact-core (Rust, used by Pact JS) and Pact JVM do not write it for JSON bodies.
2. **An HTTP interaction may carry `transport`** (a string). Pact JVM 4.7 writes `"transport": "http"`, and pact-reference's V4 model has the field; the specification text does not mention it.

To update: download the file from the same path at a newer commit, update the commit, date and SHA-256 here and in `pact-files.ts`, and run `npm run test --workspace @matchday/contracts`. The patch tests fail if a patch no longer applies or is no longer needed.
