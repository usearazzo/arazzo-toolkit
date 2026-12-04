import fs from 'node:fs';
import path from 'node:path';
import nodeModule from 'node:module';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { isPlainObject } from 'ramda-adjunct';
import type { LanguageServiceContext } from '@usearazzo/validator';

import { isRedirected, type RedirectData } from './config-hooks.ts';

/**
 * JavaScript configuration file names, in priority order. They come before the
 * YAML/JSON names, since only JavaScript can carry regular expressions, class
 * instances and functions.
 */
export const JS_CONFIG_FILENAMES = [
  'usearazzo.config.js',
  'usearazzo.config.mjs',
  'usearazzo.config.cjs',
] as const;

/**
 * Configuration file names discovered in the current working directory, in
 * priority order. Like Spectral's `.?spectral.(ya?ml|json)`, the leading dot of a
 * YAML/JSON name is optional and the file may be YAML or JSON (the YAML parser
 * reads both).
 */
export const CONFIG_FILENAMES = [
  ...JS_CONFIG_FILENAMES,
  '.usearazzo.yaml',
  '.usearazzo.yml',
  '.usearazzo.json',
  'usearazzo.yaml',
  'usearazzo.yml',
  'usearazzo.json',
] as const;

/**
 * Packages whose imports in a JavaScript configuration resolve to the copies the
 * CLI runs with: a package name, or a whole scope as `@scope/*`.
 */
export const REDIRECTED_PACKAGES = ['@usearazzo/*'] as const;

/**
 * The configuration of the `usearazzo` CLI: the default export of a
 * `usearazzo.config.{js,mjs,cjs}` file, or the content of a YAML/JSON one. A
 * JavaScript configuration gets editor checks from a JSDoc `@type` comment naming
 * `import('@usearazzo/cli').Config` on its default export.
 *
 * @public
 */
export interface Config {
  /**
   * Deep-merged over `@usearazzo/validator`'s `defaultLanguageServiceContext`.
   */
  languageService?: Partial<LanguageServiceContext>;
}

/**
 * Options of {@link loadConfig}, named like the command-line options they come from.
 */
export interface LoadConfigOptions {
  // an explicit configuration file, relative to the current working directory
  config?: string;
  // false turns JavaScript configuration off, as does USEARAZZO_JS_CONFIG=false|0
  jsConfig?: boolean;
}

// what a configuration key holds: 'mapping' for a mapping whose keys are not
// checked (they belong to the library it is passed to), or the shape of a
// section whose keys are checked in turn
interface ConfigShape {
  readonly [key: string]: 'mapping' | ConfigShape;
}

const configShape: ConfigShape = {
  languageService: 'mapping',
};

const checkShape = (
  value: Record<string, unknown>,
  shape: ConfigShape,
  absPath: string,
  prefix = '',
): void => {
  for (const [key, child] of Object.entries(value)) {
    const keyPath = `${prefix}${key}`;
    if (!Object.hasOwn(shape, key)) {
      throw new Error(`invalid configuration file ${absPath}: unknown key '${keyPath}'`);
    }
    if (child === undefined) {
      continue;
    }
    if (!isPlainObject(child)) {
      throw new Error(`invalid configuration file ${absPath}: '${keyPath}' must be a mapping`);
    }
    const childShape = shape[key];
    if (childShape !== 'mapping') {
      checkShape(child as Record<string, unknown>, childShape, absPath, `${keyPath}.`);
    }
  }
};

const isJavaScript = (filePath: string): boolean =>
  ['.js', '.mjs', '.cjs'].includes(path.extname(filePath));

const isJsConfigOffByEnv = (): boolean =>
  ['false', '0'].includes((process.env.USEARAZZO_JS_CONFIG ?? '').toLowerCase());

const loadError = (absPath: string, error: unknown): Error => {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`failed to load configuration file ${absPath}: ${message}`, { cause: error });
};

// while a JavaScript configuration loads, its imports of the toolkit's packages
// resolve as if imported from this file: they work when the project has not
// installed them (npx), and give the module instances the CLI runs with.
// Returns a function that removes the redirect where Node.js allows it.
const redirectToolkitImports = (): (() => void) => {
  const data: RedirectData = { baseURL: import.meta.url, packages: REDIRECTED_PACKAGES };

  // Node.js >= 22.15: synchronous, in-thread hooks that can be deregistered
  if (typeof nodeModule.registerHooks === 'function') {
    const hooks = nodeModule.registerHooks({
      resolve: (specifier, context, nextResolve) => {
        if (isRedirected(specifier, data.packages)) {
          try {
            return nextResolve(specifier, { ...context, parentURL: data.baseURL });
          } catch {
            // the CLI cannot resolve it either: resolve it as the importer asked
          }
        }
        return nextResolve(specifier, context);
      },
    });
    return () => hooks.deregister();
  }

  // older Node.js: hooks on the loader thread, which stay registered. They only
  // redirect to where the CLI resolves the same specifiers anyway.
  nodeModule.register(new URL('./config-hooks.mjs', import.meta.url), import.meta.url, { data });
  return () => {};
};

const importConfig = async (absPath: string): Promise<unknown> => {
  const removeRedirect = redirectToolkitImports();
  let namespace: Record<string, unknown>;
  try {
    namespace = await import(pathToFileURL(absPath).href);
  } catch (error: unknown) {
    throw loadError(absPath, error);
  } finally {
    removeRedirect();
  }
  // a CommonJS module's default export is its module.exports
  if (!('default' in namespace)) {
    throw new Error(`invalid configuration file ${absPath}: expected a default export`);
  }
  try {
    return await namespace.default;
  } catch (error: unknown) {
    throw loadError(absPath, error);
  }
};

const readConfig = (absPath: string): unknown => {
  try {
    return parse(fs.readFileSync(absPath, 'utf-8'));
  } catch (error: unknown) {
    throw loadError(absPath, error);
  }
};

// the configuration file to load among those present in the current working
// directory; reports on stderr the files it skips or ignores
const discover = (jsConfig: boolean): string | undefined => {
  const present = CONFIG_FILENAMES.filter((filename) => fs.existsSync(path.resolve(filename)));
  const skipped = jsConfig ? [] : present.filter(isJavaScript);
  const usable = present.filter((filename) => !skipped.includes(filename));

  if (skipped.length > 0) {
    process.stderr.write(
      `Warning: JavaScript configuration is turned off, skipping ${skipped.join(', ')}\n`,
    );
  }
  const [used, ...ignored] = usable;
  for (const filename of ignored) {
    process.stderr.write(`Warning: using configuration file ${used}, ignoring ${filename}\n`);
  }

  return used === undefined ? undefined : path.resolve(used);
};

/**
 * Loads the CLI configuration. An explicit `config` path (relative to the current
 * working directory) must exist; without one, the first of `CONFIG_FILENAMES`
 * present in the current working directory is used, and an empty configuration
 * otherwise. Parent directories are not searched.
 *
 * @throws Error - When the file cannot be read or imported, is not valid YAML or
 * JSON, has the wrong shape, or is JavaScript while JavaScript configuration is off
 */
export const loadConfig = async ({
  config: configPath,
  jsConfig = true,
}: LoadConfigOptions = {}): Promise<Config> => {
  const jsConfigEnabled = jsConfig && !isJsConfigOffByEnv();
  const absPath = configPath !== undefined ? path.resolve(configPath) : discover(jsConfigEnabled);

  if (absPath === undefined) {
    return {};
  }

  let config: unknown;
  if (isJavaScript(absPath)) {
    if (!jsConfigEnabled) {
      throw new Error(
        `cannot load configuration file ${absPath}: JavaScript configuration is turned off (--no-js-config or USEARAZZO_JS_CONFIG)`,
      );
    }
    config = await importConfig(absPath);
    if (!isPlainObject(config)) {
      throw new Error(`invalid configuration file ${absPath}: expected a plain object`);
    }
  } else {
    config = readConfig(absPath);
    // an empty file parses to null and means "no configuration"
    if (config === null || config === undefined) {
      return {};
    }
    if (!isPlainObject(config)) {
      throw new Error(`invalid configuration file ${absPath}: expected a mapping`);
    }
  }

  checkShape(config as Record<string, unknown>, configShape, absPath);

  return config as Config;
};
