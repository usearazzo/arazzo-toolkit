import { parse, YAMLParseError } from 'yaml';

/**
 * Parses the text of a YAML or JSON file that can hold secrets. The parser's
 * messages quote the text around an error: the error thrown here says where it is,
 * and carries neither the message nor the parser's error as its `cause`, which is
 * printed too.
 */
export const parseYAML = (text: string, file: string): unknown => {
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
  throw new Error(`${file} is not valid YAML or JSON${position}`);
};
