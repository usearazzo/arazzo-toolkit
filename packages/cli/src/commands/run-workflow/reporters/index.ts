import fs from 'node:fs';
import path from 'node:path';
import { InvalidArgumentError } from 'commander';

import stripAnsi from '../../validate/strip-ansi.ts';
import stylish from './stylish.ts';
import json from './json.ts';
import type { RunReporterFactory } from './types.ts';

export type { RunReport, RunReporter, RunReporterFactory, RunReporterOptions } from './types.ts';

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

// writes to stdout, or to a file without colour. The file is opened on the first write,
// so a reporter that writes at the end only leaves none behind for a run that did not
// finish; written synchronously, so nothing waits to be flushed when the process ends.
export const destination = (file?: string): ((text: string) => void) => {
  if (file === undefined) return (text) => process.stdout.write(text);
  const absPath = path.resolve(file);
  let fd: number | undefined;
  // after a failure, once said, the rest of the report is not written
  let failed = false;
  return (text) => {
    if (failed) return;
    try {
      fd ??= fs.openSync(absPath, 'w');
      fs.writeSync(fd, stripAnsi(text));
    } catch (error: unknown) {
      failed = true;
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`failed to write ${absPath}: ${message}`, { cause: error });
    }
  };
};
