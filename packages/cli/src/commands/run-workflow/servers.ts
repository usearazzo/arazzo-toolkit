import { InvalidArgumentError } from 'commander';
import { mergeDeepRight } from 'ramda';
import type { ArazzoDocument } from '@usearazzo/runner';

/**
 * One `--server` value: the server of the source description named `source`, or
 * of the whole run when there is no `source`.
 */
export interface ServerOption {
  source?: string;
  url: string;
}

type ExecuteOptions = Record<string, Record<string, unknown>>;

// `name=url` when a source description name (the characters the Arazzo
// Specification allows in one) comes before the first `=`; a URL with a scheme
// has a `:` there, so a bare URL with a query string stays bare
const namedServerPattern = /^([A-Za-z0-9_-]+)=(.*)$/s;

export const parseServerOption = (
  value: string,
  previous: readonly ServerOption[] = [],
): ServerOption[] => {
  const match = namedServerPattern.exec(value);
  const server: ServerOption = match ? { source: match[1], url: match[2] } : { url: value };
  if (server.url === '') {
    throw new InvalidArgumentError('needs a URL.');
  }
  // an error rather than "the last one wins", as for --inputs
  if (previous.some((other) => other.source === server.source)) {
    throw new InvalidArgumentError(
      server.source === undefined
        ? 'a URL for the whole run can be given only once.'
        : `source description "${server.source}" is given more than once.`,
    );
  }
  return [...previous, server];
};

// the runner has no server for a whole run: its servers are per source
// description, in the `executeOptions` entry of each name. A bare URL therefore
// becomes the server of every OpenAPI source description of the entry document,
// and a named one, more specific, wins over it. Both are laid over the
// configuration's entries, keeping the rest of them (securities, serverVariables).
export const withServers = (
  document: ArazzoDocument,
  executeOptions: ExecuteOptions,
  servers: readonly ServerOption[],
): ExecuteOptions => {
  const bare = servers.find((server) => server.source === undefined);
  const named = servers.filter((server) => server.source !== undefined);
  const everySource =
    bare === undefined
      ? []
      : [...document.sourceDescriptionIndex.keys()].filter(
          (name) =>
            document.resolveSourceDescriptionURI(name) !== undefined &&
            document.resolveSourceDescriptionField(name, 'type') !== 'arazzo',
        );

  const overrides: ExecuteOptions = Object.fromEntries([
    ...everySource.map((name) => [name, { server: bare?.url }]),
    ...named.map((server) => [server.source, { server: server.url }]),
  ]);
  return mergeDeepRight(executeOptions, overrides) as ExecuteOptions;
};
