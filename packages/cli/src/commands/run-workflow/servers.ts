import { mergeDeepRight } from 'ramda';
import type { ArazzoDocument } from '@usearazzo/runner';

/**
 * One `--server` value: the server of the source description named `source`, or
 * of every OpenAPI source description of the entry document when there is no
 * `source`.
 */
export interface ServerOption {
  source?: string;
  url: string;
}

type ExecuteOptions = Record<string, Record<string, unknown>>;

const isArazzoSource = (document: ArazzoDocument, name: string): boolean =>
  document.resolveSourceDescriptionField(name, 'type') === 'arazzo';

// `name=url` when a source description of the document has that name, which can
// hold any character, else a bare URL: one with a query string has a `=` as well
export const readServers = (
  document: ArazzoDocument,
  values: readonly string[],
): ServerOption[] => {
  const servers: ServerOption[] = [];
  for (const value of values) {
    const [name] = value.split('=', 1);
    const isNamed = value.includes('=') && document.sourceDescriptionIndex.has(name);
    const server: ServerOption = isNamed
      ? { source: name, url: value.slice(name.length + 1) }
      : { url: value };
    if (isNamed && server.url === '') {
      throw new Error(`--server "${value}" needs a URL`);
    }
    if (!isNamed && !URL.canParse(value)) {
      const names = [...document.sourceDescriptionIndex.keys()].join(', ');
      throw new Error(
        `--server "${value}" is neither a URL nor source=url with a source description of the document (${names || 'it has none'})`,
      );
    }
    // an error rather than "the last one wins", as for --inputs
    if (servers.some((other) => other.source === server.source)) {
      throw new Error(
        isNamed
          ? `--server for source description "${name}" is given more than once`
          : '--server with a URL for every OpenAPI source description of the document can be given only once',
      );
    }
    servers.push(server);
  }
  return servers;
};

// the source descriptions a bare URL does not cover: the runner takes servers for
// the OpenAPI source descriptions of the entry document only
export const uncoveredSources = (
  document: ArazzoDocument,
  servers: readonly ServerOption[],
): string[] =>
  servers.some((server) => server.source === undefined)
    ? [...document.sourceDescriptionIndex.keys()].filter((name) => isArazzoSource(document, name))
    : [];

// the runner's servers are per source description, in the `executeOptions` entry
// of each name. A bare URL therefore becomes the server of every OpenAPI source
// description of the entry document, and a named one, more specific, wins over it.
// Both are laid over the configuration's entries, keeping the rest of them
// (securities, serverVariables).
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
            !isArazzoSource(document, name),
        );

  const overrides: ExecuteOptions = Object.fromEntries([
    ...everySource.map((name) => [name, { server: bare?.url }]),
    ...named.map((server) => [server.source, { server: server.url }]),
  ]);
  return mergeDeepRight(executeOptions, overrides) as ExecuteOptions;
};
