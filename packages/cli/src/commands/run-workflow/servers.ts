import { mergeDeepRight } from 'ramda';
import type { ArazzoDocument } from '@usearazzo/runner';

import { parseURL } from './url.ts';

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

// `localhost:8080` is a URL too, of the scheme `localhost:`
const isHTTP = (url: string): boolean => /^https?:\/\//i.test(url);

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
    // the next option, taken as the value left out: not quoted, as it can hold the inputs
    if (!isNamed && value.startsWith('-')) {
      throw new Error('--server needs a value: an option follows it');
    }
    // not parsed: it can be the template of a server the description declares
    if (isNamed && !isHTTP(server.url)) {
      throw new Error(`--server "${value}" needs an HTTP(S) URL`);
    }
    if (!isNamed && !(isHTTP(value) && parseURL(value))) {
      const names = [...document.sourceDescriptionIndex.keys()].join(', ');
      throw new Error(
        `--server "${value}" is neither an HTTP(S) URL nor source=url with a source description of the document (${names || 'it has none'})`,
      );
    }
    // the runner takes servers for OpenAPI documents it can load only
    if (isNamed && isArazzoSource(document, name)) {
      throw new Error(
        `--server for source description "${name}": it is an Arazzo document, whose own source descriptions have the servers`,
      );
    }
    if (isNamed && document.resolveSourceDescriptionURI(name) === undefined) {
      throw new Error(`--server for source description "${name}": it has no URL to load it from`);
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

// the source descriptions whose workflows a bare URL may not cover: the runner takes
// servers for the OpenAPI documents the entry document names, and these may use others
export const uncoveredSources = (
  document: ArazzoDocument,
  servers: readonly ServerOption[],
): string[] =>
  servers.some((server) => server.source === undefined)
    ? [...document.sourceDescriptionIndex.keys()].filter((name) => isArazzoSource(document, name))
    : [];

// the runner's servers are per source description, in the `executeOptions` entry
// of each name. A bare URL therefore becomes the server of every OpenAPI document
// the entry document names, and a named one, more specific, wins over it. Both are
// laid over the configuration's entries, keeping the rest of them (securities,
// serverVariables).
export const withServers = (
  document: ArazzoDocument,
  executeOptions: ExecuteOptions,
  servers: readonly ServerOption[],
): ExecuteOptions => {
  const bare = servers.find((server) => server.source === undefined);
  const named = servers.filter((server) => server.source !== undefined);
  const sources = [...document.sourceDescriptionIndex.keys()].filter(
    (name) =>
      document.resolveSourceDescriptionURI(name) !== undefined && !isArazzoSource(document, name),
  );
  // several names can point at one OpenAPI document. One entry serves all of them,
  // and a second one would be an error for a step that reaches the document without
  // such a name: a new entry is made only for a document that has none, or beside a
  // named server, which the other names must not get.
  const isCovered = (name: string): boolean => {
    const uri = document.resolveSourceDescriptionURI(name);
    const names = sources.filter((other) => document.resolveSourceDescriptionURI(other) === uri);
    if (names.some((other) => named.some((server) => server.source === other))) return true;
    const configured = names.filter((other) => Object.hasOwn(executeOptions, other));
    return configured.length > 0 ? configured.includes(name) : name === names[0];
  };
  const everySource = bare === undefined ? [] : sources.filter(isCovered);

  const overrides: ExecuteOptions = Object.fromEntries([
    ...everySource.map((name) => [name, { server: bare?.url }]),
    ...named.map((server) => [server.source, { server: server.url }]),
  ]);
  return mergeDeepRight(executeOptions, overrides) as ExecuteOptions;
};
