import stylish from './stylish.ts';
import json from './json.ts';
import type { RunFormatterFactory } from './types.ts';

export type { RunFormatter, RunFormatterFactory, RunFormatterOptions, RunReport } from './types.ts';

// the run-workflow output, keyed by the `--format` choice. `stylish` is the default;
// `json` is the machine-readable form.
export const formatters: Record<string, RunFormatterFactory> = {
  stylish,
  json,
};

export const defaultFormat = 'stylish';

export const formatChoices = Object.keys(formatters);
