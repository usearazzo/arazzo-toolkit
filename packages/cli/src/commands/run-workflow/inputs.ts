import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { isPlainObject } from 'ramda-adjunct';

const parseJSON = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `--inputs is not valid JSON: ${message} (a file whose name starts with "{" is given as ./{name})`,
      { cause: error },
    );
  }
};

const readFile = (value: string): unknown => {
  const absPath = path.resolve(value);
  try {
    return parse(fs.readFileSync(absPath, 'utf-8'));
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to read inputs file ${absPath}: ${message}`, { cause: error });
  }
};

// a value starting with `{` is a JSON object, anything else the path of a JSON or
// YAML file: a JSON typo then fails as JSON rather than as a missing file. JSON
// that starts with `{` and parses is an object.
export const readInputs = (value: string): Record<string, unknown> => {
  if (value.startsWith('{')) {
    return parseJSON(value) as Record<string, unknown>;
  }
  const inputs = readFile(value);
  if (!isPlainObject(inputs)) {
    throw new Error(`invalid inputs file ${path.resolve(value)}: expected a mapping`);
  }
  return inputs as Record<string, unknown>;
};
