import fs from 'node:fs';
import path from 'node:path';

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

export const isJavaScript = (filePath: string): boolean =>
  ['.js', '.mjs', '.cjs'].includes(path.extname(filePath));

// the configuration file to load among those present in the current working
// directory; reports on stderr the files it skips or ignores
export const discover = (allowJsConfig: boolean): string | undefined => {
  const present = CONFIG_FILENAMES.filter((filename) => fs.existsSync(path.resolve(filename)));
  const skipped = allowJsConfig ? [] : present.filter(isJavaScript);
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
