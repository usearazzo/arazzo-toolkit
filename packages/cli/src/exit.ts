import type { CommanderError } from 'commander';

// exit codes of every command: it did what was asked, the document or the workflow
// failed, or the command could not do its work (usage, configuration, a file it cannot
// read or write)
export const SUCCEEDED = 0;
export const FAILED = 1;
export const COULD_NOT_RUN = 2;

// for exitOverride: a usage error exits with 2 rather than commander's 1, while --help
// and --version keep their 0. Set on every command, as one added with addCommand does
// not inherit it.
export const exitOnUsageError = (error: CommanderError): never =>
  process.exit(error.exitCode === 0 ? SUCCEEDED : COULD_NOT_RUN);
