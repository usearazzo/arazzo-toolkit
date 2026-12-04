import fs from 'node:fs';
import path from 'node:path';
import { parse, YAMLParseError } from 'yaml';
import { isPlainObject } from 'ramda-adjunct';

// inputs hold secrets, and the parsers' messages quote the text around an error:
// the errors below say where it is, and carry neither the message nor the parser's
// error as their `cause`, which is printed too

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

const readFile = (value: string): unknown => {
  const absPath = path.resolve(value);
  let text: string;
  try {
    text = fs.readFileSync(absPath, 'utf-8');
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to read inputs file ${absPath}: ${message}`, { cause: error });
  }
  let position = '';
  try {
    // without the parser's warnings, which quote the text as well
    return parse(text, { logLevel: 'error' });
  } catch (error: unknown) {
    // an error of another class (an unresolved alias) has no position
    if (error instanceof YAMLParseError && error.linePos) {
      const [{ line, col }] = error.linePos;
      position = ` at line ${line}, column ${col} (${error.code})`;
    }
  }
  throw new Error(`inputs file ${absPath} is not valid YAML or JSON${position}`);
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
