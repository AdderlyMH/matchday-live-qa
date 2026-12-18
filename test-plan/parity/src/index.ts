/**
 * Migration parity (phase 7, R-07): the trace format, the allowed
 * differences and the comparer. The tv-web e2e harness imports this from
 * source (tsconfig paths, Jest moduleNameMapper) to write traces and to
 * check PARITY-001's flips with the same rules.
 */
export * from './allowed';
export * from './compare';
export { renderConsole, renderMarkdown } from './render';
export * from './trace';
