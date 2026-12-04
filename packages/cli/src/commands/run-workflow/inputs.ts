import fs from 'node:fs';
import path from 'node:path';
import { isPlainObject } from 'ramda-adjunct';

import { parseYAML } from '../../yaml.ts';

// inputs hold secrets, and the parser's message quotes the text around an error:
// as parseYAML's, the error thrown says where it is and nothing of the parser's own
const parseJSON = (value: string): unknown => {
  let position = '';
  try {
    return JSON.parse(value);
  } catch (error: unknown) {
    const match = /in JSON( at position \d+)(?: \(line \d+ column \d+\))?$/.exec(String(error));
    if (match) [, position] = match;
  }
  throw new Error(
    `--inputs is not valid JSON${position} (a file whose name starts with "{" is given as ./{name})`,
  );
};

// in no path anyone gives: a quote, a line break, `name: value` or a URL
const DATA = /["\r\n]|:(?: |\/\/)/;

const readFile = (value: string): unknown => {
  const absPath = path.resolve(value);
  let text: string | undefined;
  try {
    text = fs.readFileSync(absPath, 'utf-8');
  } catch (error: unknown) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (!DATA.test(value) && code !== 'ENAMETOOLONG') {
      throw new Error(`failed to read inputs file ${absPath}: ${message}`, { cause: error });
    }
  }
  // the inputs themselves, then, rather than a path: not quoted, as the file system's
  // error would
  if (text === undefined) {
    throw new Error('--inputs is neither a JSON object nor the path of a file');
  }
  return parseYAML(text, `inputs file ${absPath}`);
};

// a value starting with `{` is a JSON object, anything else the path of a JSON or
// YAML file: a JSON typo then fails as JSON rather than as a missing file. JSON
// that starts with `{` and parses is an object.
export const readInputs = (value: string): Record<string, unknown> => {
  if (value.trimStart().startsWith('{')) {
    return parseJSON(value) as Record<string, unknown>;
  }
  const inputs = readFile(value);
  if (!isPlainObject(inputs)) {
    throw new Error(`invalid inputs file ${path.resolve(value)}: expected a mapping`);
  }
  return inputs as Record<string, unknown>;
};
