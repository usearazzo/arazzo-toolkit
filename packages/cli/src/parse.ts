import { InvalidArgumentError } from 'commander';
import { parse, YAMLParseError } from 'yaml';

// parsers for text that can hold secrets, such as a configuration or inputs. A
// parser's messages quote the text around an error: the errors thrown here say
// where it is, and carry neither the message nor the parser's error as their
// `cause`, which is printed too.

/**
 * Parses YAML, or JSON, which YAML reads too. `source` says where the text came from
 * and starts the error message: `configuration file /repo/.usearazzo.yaml is not
 * valid YAML or JSON at line 2, column 13 (BLOCK_AS_IMPLICIT_KEY)`.
 */
export const parseYAML = (text: string, source: string): unknown => {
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
  throw new Error(`${source} is not valid YAML or JSON${position}`);
};

/**
 * Parses JSON only. `source` starts the error message as for {@link parseYAML}, and
 * `hint`, when given, ends it in parentheses: `--inputs is not valid JSON at position
 * 11 (a file whose name starts with "{" is given as ./{name})`.
 */
export const parseJSON = (text: string, source: string, hint?: string): unknown => {
  let position = '';
  try {
    return JSON.parse(text);
  } catch (error: unknown) {
    const match = /in JSON( at position \d+)(?: \(line \d+ column \d+\))?$/.exec(String(error));
    if (match) [, position] = match;
  }
  throw new Error(`${source} is not valid JSON${position}${hint ? ` (${hint})` : ''}`);
};

// the value of an option that counts something: --max-problems, --timeout, --max-steps
export const parsePositiveInteger = (value: string): number => {
  const parsed = Number.parseInt(value, 10);
  if (!/^\d+$/.test(value) || parsed < 1) {
    throw new InvalidArgumentError('must be a positive integer.');
  }
  return parsed;
};
