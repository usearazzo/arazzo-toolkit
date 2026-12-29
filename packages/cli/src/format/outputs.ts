import fs from 'node:fs';
import path from 'node:path';

import { stripAnsi } from '../terminal.ts';
import { checkOutputFiles, statStdout, type ReadFiles } from './files.ts';
import { stdoutFormat, type FormatSpec } from './option.ts';

// writes to stdout, or to a file without colour. The file is opened on the first write,
// so a format that writes at the end only leaves none behind for a run that did not
// finish; written synchronously, so nothing waits to be flushed when the process ends.
// A file that cannot be written is said once, to onFailure, and written no more.
const destination = (
  file: string | undefined,
  onFailure: (message: string) => void,
): ((text: string) => void) => {
  if (file === undefined) {
    const isFile = statStdout()?.isFile();
    return (text) => {
      try {
        // the stream leaves out what a full disk has no room for, and does not say so
        if (isFile) fs.writeFileSync(1, text);
        else process.stdout.write(text);
      } catch (error: unknown) {
        // thrown by Node.js 18 where later ones emit it, to the listener in cli.ts
        process.stdout.emit('error', error);
      }
    };
  }
  const absPath = path.resolve(file);
  let fd: number | undefined;
  let failed = false;
  return (text) => {
    if (failed) return;
    try {
      fd ??= fs.openSync(absPath, 'w');
      // unlike writeSync, goes on after a write that was cut short
      fs.writeFileSync(fd, stripAnsi(text));
    } catch (error: unknown) {
      failed = true;
      const message = error instanceof Error ? error.message : String(error);
      onFailure(`failed to write ${absPath}: ${message}`);
    }
  };
};

export interface FormatOutputsOptions {
  // --json, shorthand for --format json
  readonly json?: boolean;
  readonly defaultFormat: string;
  readonly reads: ReadFiles;
  // says on stderr what could not be written
  readonly onFailure: (message: string) => void;
}

// one format and where its text goes
export interface FormatOutput {
  readonly name: string;
  readonly write: (text: string) => void;
}

// where the formats of one command go: the one stdout shows, then those with a file. Made
// before the command does anything, as it throws when they cannot be written as given.
export default class FormatOutputs implements Iterable<FormatOutput> {
  // the format stdout shows
  readonly printed: string;
  readonly #outputs: readonly FormatOutput[];
  readonly #onFailure: (message: string) => void;
  #failed = false;

  constructor(
    specs: readonly FormatSpec[],
    { json, defaultFormat, reads, onFailure }: FormatOutputsOptions,
  ) {
    this.#onFailure = onFailure;
    this.printed = stdoutFormat(specs, { json, defaultFormat });
    const toFiles = specs.filter(({ file }) => file !== undefined);
    checkOutputFiles(
      toFiles.flatMap(({ file }) => file ?? []),
      reads,
    );
    this.#outputs = [{ name: this.printed }, ...toFiles].map(({ name, file }: FormatSpec) => ({
      name,
      write: destination(file, (message) => this.fail(message)),
    }));
  }

  // whether an output is missing or incomplete, which fails the command: a CI job would
  // go on without the report it asked for
  get failed(): boolean {
    return this.#failed;
  }

  // one output that fails leaves the others
  fail(message: string): void {
    this.#failed = true;
    this.#onFailure(message);
  }

  [Symbol.iterator](): Iterator<FormatOutput> {
    return this.#outputs[Symbol.iterator]();
  }
}
