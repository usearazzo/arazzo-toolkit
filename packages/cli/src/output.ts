import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

// true when writing to outputPath would clobber the file at inputPath. Resolved
// path strings are compared first; when the output already exists, filesystem
// identity (device + inode) is compared too, so a symlink, hard link, or
// case-insensitive-filesystem alias (Arazzo.yaml vs arazzo.yaml) to the input
// is caught even though the path strings differ. statSync follows symlinks, so
// an output symlink pointing at the input resolves to the input's inode. When
// the output does not exist there is nothing on disk to alias, so the string
// compare is authoritative. ino is only trusted when non-zero (it can be 0 on
// some Windows/network filesystems, which would otherwise alias every file).
//
// not covered: an output path matching a source description rather than the
// entry document — the resolved source descriptions are not tracked here.
export const wouldOverwriteInput = (outputPath: string, inputPath: string): boolean => {
  const resolvedOutput = path.resolve(outputPath);
  const resolvedInput = path.resolve(inputPath);
  if (resolvedOutput === resolvedInput) {
    return true;
  }
  try {
    const outputStat = fs.statSync(resolvedOutput);
    const inputStat = fs.statSync(resolvedInput);
    return (
      outputStat.ino !== 0 && outputStat.dev === inputStat.dev && outputStat.ino === inputStat.ino
    );
  } catch {
    // output (or input) is absent or not statable — no on-disk alias possible
    return false;
  }
};

// writes to stdout, or to a file without colour. The file is opened on the first write,
// so a reporter that writes at the end only leaves none behind for a run that did not
// finish; written synchronously, so nothing waits to be flushed when the process ends.
// A file that cannot be written is said once, to onFailure, and written no more: the
// caller decides whether that fails the command or is a warning.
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
      fs.writeSync(fd, stripAnsi(text));
    } catch (error: unknown) {
      failed = true;
      const message = error instanceof Error ? error.message : String(error);
      onFailure(`failed to write ${absPath}: ${message}`);
    }
  };
};
