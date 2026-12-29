import stylish from './stylish.ts';
import json from './json.ts';
import type { RunFormatterFactory } from './types.ts';

// the formatters of a run, by the name --format has for them
export const formatters: Record<string, RunFormatterFactory> = {
  stylish,
  json,
};

export const defaultFormat = 'stylish';

export const formatChoices = Object.keys(formatters);
