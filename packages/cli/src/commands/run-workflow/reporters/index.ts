import stylish from './stylish.ts';
import json from './json.ts';
import type { RunReporterFactory } from './types.ts';

// the reporters of a run, by the name --format has for them
export const reporters: Record<string, RunReporterFactory> = {
  stylish,
  json,
};

export const defaultFormat = 'stylish';

export const formatChoices = Object.keys(reporters);
