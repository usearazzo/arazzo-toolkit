import type { CommanderError } from 'commander';

// how a command fails: what it says, and the code it exits with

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
