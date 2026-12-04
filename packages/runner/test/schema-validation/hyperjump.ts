import type { Hyperjump, HyperjumpErrors } from '../../src/schema-validation/hyperjump/index.ts';

// by a name held in a variable, so the library's own declarations stay out
// of the type check: they do not pass the strict settings this package
// compiles with
const DRAFT_2020_12 = '@hyperjump/json-schema/draft-2020-12';
const ERRORS = '@hyperjump/json-schema-errors';

/**
 * Loads the JSON Schema 2020-12 dialect of `@hyperjump/json-schema`, as an
 * application would import it.
 */
export const loadHyperjump = async (): Promise<Hyperjump> =>
  (await import(DRAFT_2020_12)) as Hyperjump;

/**
 * Loads `@hyperjump/json-schema-errors`, as an application would import it.
 */
export const loadHyperjumpErrors = async (): Promise<HyperjumpErrors> =>
  (await import(ERRORS)) as HyperjumpErrors;
