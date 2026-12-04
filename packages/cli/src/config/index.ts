import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { isPlainObject } from 'ramda-adjunct';
import type { LanguageServiceContext } from '@usearazzo/validator';

import { discover, isJavaScript } from './discovery.ts';
import { importConfig, loadError } from './javascript.ts';
import { checkShape, configShape } from './shape.ts';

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

const isJsConfigOffByEnv = (): boolean =>
  ['false', '0'].includes((process.env.USEARAZZO_JS_CONFIG ?? '').toLowerCase());

const readConfig = (absPath: string): unknown => {
  try {
    return parse(fs.readFileSync(absPath, 'utf-8'));
  } catch (error: unknown) {
    throw loadError(absPath, error);
  }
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
