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
