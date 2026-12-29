import os from 'node:os';
import { InvalidArgumentError, Option } from 'commander';

// --format, shared by validate and run-workflow: a format alone is printed to stdout,
// and one given as name=file is written to that file

// a format and where it goes: stdout without a file
export interface FormatSpec {
  readonly name: string;
  readonly file?: string;
}

// the names are checked here, as commander's choices() would replace the parser and
// know nothing of =file. The first = ends the name, so a file name can have more.
export const parseFormat =
  (names: readonly string[]) =>
  (value: string, previous: readonly FormatSpec[] = []): FormatSpec[] => {
    const at = value.indexOf('=');
    const name = at === -1 ? value : value.slice(0, at);
    if (!names.includes(name)) {
      throw new InvalidArgumentError(
        `Allowed formats are ${names.join(', ')}. To write one to a file, give it as <format>=<file>.`,
      );
    }
    if (at === -1) return [...previous, { name }];
    const file = value.slice(at + 1);
    if (file === '' || file === '-') {
      throw new InvalidArgumentError(
        `Give a file as ${name}=<file>, or ${name} alone to print to stdout.`,
      );
    }
    // shells differ on whether they expand a ~ that follows an =
    return [...previous, { name, file: file.replace(/^~(?=\/)/, () => os.homedir()) }];
  };

export const formatOption = (names: readonly string[], defaultFormat: string): Option =>
  // the default is left to stdoutFormat: one set here would count as given
  new Option(
    '-f, --format <format[=file]>',
    `output format: ${names.join(' or ')}. Alone, it is what stdout shows (default: ${defaultFormat}); with =file, it is written to that file as well (repeatable)`,
  ).argParser(parseFormat(names));

// a removed option, not in the help: it says what to use instead
export const removedOption = (flags: string): Option =>
  new Option(flags)
    .argParser(() => {
      throw new InvalidArgumentError('It was removed: use --format <format>=<file>.');
    })
    .hideHelp();

// the one format stdout shows: two of them would mix into output nothing can read
export const stdoutFormat = (
  specs: readonly FormatSpec[],
  { json, defaultFormat }: { json?: boolean; defaultFormat: string },
): string => {
  const names = new Set(specs.filter(({ file }) => file === undefined).map(({ name }) => name));
  if (json) names.add('json');
  if (names.size > 1) {
    throw new Error(
      `stdout shows one format, but got ${[...names].join(' and ')}: write the others to a file with --format <format>=<file>`,
    );
  }
  const [name = defaultFormat] = names;
  return name;
};
