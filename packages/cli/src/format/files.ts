import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CONFIG_FILENAMES } from '../config/discovery.ts';
import { errorMessage } from '../errors.ts';

// the local filesystem path of the input, or undefined for an http(s) URL
const toInputPath = (source: string): string | undefined => {
  if (/^https?:/i.test(source)) {
    return undefined;
  }
  return /^file:/i.test(source) ? fileURLToPath(source) : path.resolve(source);
};

interface TakenFile {
  // absolute and without links, none for stdout
  readonly path?: string;
  // none for a file that does not exist; in bigint, as a number rounds a large ino
  readonly stat?: fs.BigIntStats;
}

// ino can be 0 on some network filesystems, which would make every file the same: only
// the path tells there
const isSameFile = (a: TakenFile, b: TakenFile): boolean =>
  (a.path !== undefined && a.path === b.path) ||
  (a.stat !== undefined &&
    b.stat !== undefined &&
    a.stat.ino !== 0n &&
    a.stat.dev === b.stat.dev &&
    a.stat.ino === b.stat.ino);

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
const statFile = (file: string): fs.BigIntStats | undefined => {
  try {
    return fs.statSync(path.resolve(file), { bigint: true });
  } catch {
    return undefined;
  }
};

// undefined where it has none: Node.js 18 cannot tell for a console on Windows
export const statStdout = (): fs.BigIntStats | undefined => {
  try {
    return fs.fstatSync(1, { bigint: true });
  } catch {
    return undefined;
  }
};

// the path with its links followed, or as it is for a file that does not exist
const realPath = (file: string): string => {
  try {
    return fs.realpathSync(path.resolve(file));
  } catch {
    return path.resolve(file);
  }
};

// what the command reads, as the user gave it: no --format file may be one of them
export interface ReadFiles {
  readonly document: string;
  readonly inputs?: string;
  readonly config?: string;
}

// throws when the files of --format cannot be written as given, before the command does
// anything: a run sends requests, and must not end without the report it was asked for.
// Each file can be written, is the file of one format only, and is neither stdout nor a
// file the command reads: the document, the inputs file, the configuration file named
// with --config, or one of the names found in the working directory, used or not, there
// or not: a report with such a name is the configuration of the next run.
//
// files are compared by identity, not by path alone, as links and case-insensitive
// filesystems give one file several paths. A file that does not exist has no identity,
// so it is created for the check and removed after it.
//
// not covered: a source description of the document, as those are not tracked here.
export const checkOutputFiles = (
  files: readonly string[],
  { document, inputs, config }: ReadFiles,
): void => {
  const read = (
    [
      ['the document', documentPaths(document)],
      ['the inputs file', inputs === undefined ? [] : [inputs]],
      ['a configuration file', [...(config === undefined ? [] : [config]), ...CONFIG_FILENAMES]],
    ] as const
  ).flatMap(([what, paths]) =>
    paths.map((readPath) => ({ what, path: realPath(readPath), stat: statFile(readPath) })),
  );
  const taken: (TakenFile & { what: string })[] = [{ what: 'stdout', stat: statStdout() }, ...read];
  const created: string[] = [];
  try {
    for (const file of files) {
      const absPath = path.resolve(file);
      const cannotWrite = (error: unknown): Error =>
        new Error(`failed to write ${absPath}: ${errorMessage(error)}`, { cause: error });
      if (statFile(absPath) === undefined) {
        try {
          fs.closeSync(fs.openSync(absPath, 'a'));
        } catch (error: unknown) {
          throw cannotWrite(error);
        }
        // the target of a link rather than the link
        created.push(fs.realpathSync(absPath));
      }
      const target = { path: realPath(absPath), stat: statFile(absPath) };
      const same = taken.find((other) => isSameFile(other, target));
      if (same) throw new Error(`a --format file must differ from ${same.what}: ${absPath}`);
      try {
        if (target.stat?.isDirectory()) {
          throw new Error('it is a directory');
        } else if (target.stat?.isSocket()) {
          // writable by its permissions, but it cannot be opened
          throw new Error('it is a socket');
        } else {
          // not opened, as that would wake the reader of a named pipe
          fs.accessSync(absPath, fs.constants.W_OK);
        }
      } catch (error: unknown) {
        throw cannotWrite(error);
      }
      taken.push({ what: 'that of another --format', ...target });
    }
  } finally {
    for (const file of created) fs.rmSync(file, { force: true });
  }
};
