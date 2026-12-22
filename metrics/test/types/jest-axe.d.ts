/**
 * Types for jest-axe 11, which ships none. @types/jest-axe is not used: it
 * pins axe-core 3.x types, while jest-axe 11 runs axe-core 4.
 */
declare module 'jest-axe' {
  import type { AxeResults, RunOptions } from 'axe-core';

  export type JestAxe = (html: Element | string, options?: RunOptions) => Promise<AxeResults>;
  export const axe: JestAxe;
  export function configureAxe(options?: RunOptions): JestAxe;
  export const toHaveNoViolations: {
    toHaveNoViolations(results: AxeResults): { pass: boolean; message(): string };
  };
}

declare namespace jest {
  interface Matchers<R> {
    toHaveNoViolations(): R;
  }
}
