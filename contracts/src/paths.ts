import path from 'node:path';

/** contracts/ (this workspace). */
export const CONTRACTS_DIR = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(CONTRACTS_DIR, '..');
export const SCHEMAS_DIR = path.join(CONTRACTS_DIR, 'schemas');
export const ASYNCAPI_DIR = path.join(CONTRACTS_DIR, 'asyncapi');
export const EXAMPLES_DIR = path.join(CONTRACTS_DIR, 'examples');
export const PACTS_DIR = path.join(CONTRACTS_DIR, 'pacts');
export const VERSION_FILE = path.join(CONTRACTS_DIR, 'CONTRACT_VERSION');
export const CHANGELOG_FILE = path.join(CONTRACTS_DIR, 'CHANGELOG.md');
