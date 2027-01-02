import fs from 'node:fs';
import path from 'node:path';
import { isPlainObject } from 'ramda-adjunct';
import type { PartialOptions } from '@usearazzo/parser';
import type { LanguageServiceContext } from '@usearazzo/validator';
import type { ArazzoRunnerLoadOptions, WorkflowExecuteOptions } from '@usearazzo/runner';

import { parseYAML } from '../parse.ts';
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
   * The options `validate` hands to `@usearazzo/validator`; the command-line
   * options are laid over them.
   */
  validator?: {
    /**
     * Deep-merged over the validator's `defaultLanguageServiceContext`.
     */
    languageService?: PartialOptions<LanguageServiceContext>;
  };
  /**
   * The options `run-workflow` hands to `@usearazzo/runner`; the command-line
   * options are laid over them.
   */
  runner?: {
    /**
     * Options of `ArazzoRunner.load`.
     */
    load?: ArazzoRunnerLoadOptions;
    /**
     * Options of `ArazzoRunner.execute`.
     */
    execute?: WorkflowExecuteOptions;
  };
}

/**
 * Options of {@link loadConfig}, set from the `--config` and `--no-js-config`
 * command-line options.
 */
export interface LoadConfigOptions {
  // an explicit configuration file, relative to the current working directory
  config?: string;
  // false turns JavaScript configuration off, as does USEARAZZO_JS_CONFIG=false
  allowJsConfig?: boolean;
}

// only the exact values are accepted: a typo, or the empty string a missing CI
// variable expands to, must not leave JavaScript configuration on in a checkout
// that meant to turn it off
const isJsConfigOnByEnv = (): boolean => {
  const value = process.env.USEARAZZO_JS_CONFIG;
  if (value === undefined || value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new Error(`invalid USEARAZZO_JS_CONFIG value "${value}": expected true or false`);
};

const readConfig = (absPath: string): unknown => {
  let text: string;
  try {
    text = fs.readFileSync(absPath, 'utf-8');
  } catch (error: unknown) {
    throw loadError(absPath, error);
  }
  return parseYAML(text, `configuration file ${absPath}`);
};

/**
 * Loads the CLI configuration. An explicit `config` path (relative to the current
 * working directory) must exist; without one, the first of `CONFIG_FILENAMES`
 * present in the current working directory is used, and an empty configuration
 * otherwise. Parent directories are not searched.
 *
 * @throws Error - When the file cannot be read or imported, is not valid YAML or
 * JSON, has the wrong shape, or is JavaScript while JavaScript configuration is
 * off, or when `USEARAZZO_JS_CONFIG` is neither `true` nor `false`
 */
export const loadConfig = async ({
  config: configPath,
  allowJsConfig = true,
}: LoadConfigOptions = {}): Promise<Config> => {
  // the next option, taken as the value left out: not quoted, as it can hold the inputs
  if (configPath?.startsWith('-')) {
    throw new Error(
      '--config needs a value: an option follows it (a file whose name starts with "-" is given as ./{name})',
    );
  }
  const jsConfigAllowed = isJsConfigOnByEnv() && allowJsConfig;
  const absPath = configPath !== undefined ? path.resolve(configPath) : discover(jsConfigAllowed);

  if (absPath === undefined) {
    return {};
  }

  let config: unknown;
  if (isJavaScript(absPath)) {
    if (!jsConfigAllowed) {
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
  // the one option of the runner the CLI merges with its own: merging would spread
  // a string or an array into inputs
  const inputs = (config as Config).runner?.execute?.inputs;
  if (inputs !== undefined && !isPlainObject(inputs)) {
    throw new Error(
      `invalid configuration file ${absPath}: 'runner.execute.inputs' must be a mapping`,
    );
  }

  return config as Config;
};
