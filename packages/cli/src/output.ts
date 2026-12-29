import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CONFIG_FILENAMES } from './config/discovery.ts';
import { stripAnsi } from './terminal.ts';

// where the commands write and what they say when that fails: shared by validate and
// run-workflow

// the local filesystem path of the input, or undefined for an http(s) URL
export const toInputPath = (source: string): string | undefined => {
  if (/^https?:/i.test(source)) {
    return undefined;
  }
  return /^file:/i.test(source) ? fileURLToPath(source) : path.resolve(source);
};

// the root reason of a read failure (ENOENT, HTTP 404, ...) sits several `cause`
// levels below ValidateError, so the whole chain is walked; a message already
// contained in the text so far is skipped. A connection refused on every address of a
// host is an AggregateError without a message: its errors have the reasons
export const errorMessage = (error: unknown): string => {
  let message = error instanceof Error ? error.message : String(error);
  let cause = error instanceof Error ? error.cause : undefined;
  while (cause instanceof Error) {
    const reasons: string[] =
      cause.message === '' && cause instanceof AggregateError
        ? cause.errors.map(errorMessage)
        : [cause.message];
    const added = reasons.filter((reason) => !message.includes(reason));
    if (added.length > 0) {
      message = `${message}: ${added.join('; ')}`;
    }
    cause = cause.cause;
  }
  return message;
};

const isSameFile = (a: fs.Stats, b: fs.Stats): boolean =>
  // ino can be 0 on some network filesystems, which would make every file the same
  a.ino !== 0 && a.dev === b.dev && a.ino === b.ino;

// the local paths the document can be read from, none for an http(s) URL. The loader
// percent-decodes a path as it does a URL, so my%20doc.yaml is my doc.yaml too. What
// cannot be mapped to a path is left to the loading of the document to report
const documentPaths = (document: string): string[] =>
  [
    () => toInputPath(document),
    () => fileURLToPath(new URL(document, pathToFileURL(`${process.cwd()}${path.sep}`))),
  ].flatMap((toPath) => {
    try {
      return toPath() ?? [];
    } catch {
      return [];
    }
  });

// the file at a path, following links, or undefined when there is none
const statFile = (file: string): fs.Stats | undefined => {
  try {
    return fs.statSync(path.resolve(file));
  } catch {
    return undefined;
  }
};

// throws when the files of --format cannot be written as given, before the command does
// anything: a run sends requests, and must not end without the report it was asked for.
// Each file can be written, is the file of one format only, and is neither stdout nor a
// file the command reads: the document, the inputs file, the configuration file named
// with --config, or one in the working directory, which is found there whether it is the
// one used or one ignored.
//
// files are compared by identity, not by path, as links and case-insensitive filesystems
// give one file several paths. A file that does not exist has no identity, so it is
// created for the check and removed after it.
//
// not covered: a source description of the document, as those are not tracked here.
export const checkOutputFiles = (
  files: readonly string[],
  { document, inputs, config }: { document: string; inputs?: string; config?: string },
): void => {
  const read = (
    [
      ['the document', documentPaths(document)],
      ['the inputs file', inputs === undefined ? [] : [inputs]],
      ['the configuration file', [...(config === undefined ? [] : [config]), ...CONFIG_FILENAMES]],
    ] as const
  ).flatMap(([what, paths]) =>
    paths.flatMap((readPath) => {
      const stat = statFile(readPath);
      return stat ? [{ what, stat }] : [];
    }),
  );
  const taken = [{ what: 'stdout', stat: fs.fstatSync(1) }, ...read];
  const created: string[] = [];
  try {
    for (const file of files) {
      const absPath = path.resolve(file);
      let stat = statFile(absPath);
      const same = taken.find((other) => stat && isSameFile(other.stat, stat));
      if (same) throw new Error(`a --format file must differ from ${same.what}: ${absPath}`);
      try {
        if (stat === undefined) {
          fs.closeSync(fs.openSync(absPath, 'a'));
          // the target of a link rather than the link
          created.push(fs.realpathSync(absPath));
          stat = fs.statSync(absPath);
        } else if (stat.isDirectory()) {
          throw new Error('it is a directory');
        } else {
          // not opened, as that would wake the reader of a named pipe
          fs.accessSync(absPath, fs.constants.W_OK);
        }
      } catch (error: unknown) {
        throw new Error(`failed to write ${absPath}: ${errorMessage(error)}`, { cause: error });
      }
      taken.push({ what: 'that of another --format', stat });
    }
  } finally {
    for (const file of created) fs.rmSync(file, { force: true });
  }
};

// writes to stdout, or to a file without colour. The file is opened on the first write,
// so a format that writes at the end only leaves none behind for a run that did not
// finish; written synchronously, so nothing waits to be flushed when the process ends.
// A file that cannot be written is said once, to onFailure, and written no more.
export const destination = (
  file: string | undefined,
  onFailure: (message: string) => void,
): ((text: string) => void) => {
  if (file === undefined) return (text) => process.stdout.write(text);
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
