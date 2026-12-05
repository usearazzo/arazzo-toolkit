import { InvalidArgumentError } from 'commander';

import stylish from './stylish.ts';
import json from './json.ts';
import type { RunReporterFactory } from './types.ts';

// the reporters of a run, by name. stdout has stylish, or json with --json; each
// --reporter adds one that writes to a file.
export const reporters: Record<string, RunReporterFactory> = {
  stylish,
  json,
};

export const reporterNames = Object.keys(reporters);

// a reporter and where it writes: stdout without a file
export interface ReporterSpec {
  readonly name: string;
  readonly file?: string;
}

// `name=file`, collected over repeated --reporter options. A reporter always writes to
// a file: stdout belongs to stylish or --json
export const parseReporter = (
  value: string,
  previous: readonly ReporterSpec[] = [],
): ReporterSpec[] => {
  const at = value.indexOf('=');
  const name = at === -1 ? value : value.slice(0, at);
  const file = value.slice(at + 1);
  if (!Object.hasOwn(reporters, name)) {
    throw new InvalidArgumentError(`Allowed reporters are ${reporterNames.join(', ')}.`);
  }
  if (at === -1 || file === '') {
    throw new InvalidArgumentError(`A reporter writes to a file: give it as ${name}=<file>.`);
  }
  return [...previous, { name, file }];
};
