import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { minimizeTrait } from './traits.config.js';

// the patched text of every swagger-client file a patch in
// swagger-client-patches/ touches, keyed by the installed file's path: the
// patches apply, in order, to scratch copies of those files, so the installed
// package is never modified. See swagger-client-patches/BUILDING.md.
const patchSwaggerClient = () => {
  const root = path.dirname(createRequire(import.meta.url).resolve('swagger-client/package.json'));
  const directory = path.resolve('./config/webpack/swagger-client-patches');
  const patches = fs
    .readdirSync(directory)
    .filter((file) => file.endsWith('.patch'))
    .sort()
    .map((file) => path.join(directory, file));
  const touched = new Set(
    patches.flatMap((patch) =>
      [...fs.readFileSync(patch, 'utf8').matchAll(/^\+\+\+ b\/(.+)$/gm)].map(([, file]) => file),
    ),
  );
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'swagger-client-patches-'));
  try {
    for (const file of touched) {
      fs.mkdirSync(path.dirname(path.join(scratch, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(scratch, file));
    }
    execFileSync('git', ['apply', ...patches], { cwd: scratch, stdio: 'inherit' });
    return Object.fromEntries(
      [...touched].map((file) => [
        path.join(root, file),
        fs.readFileSync(path.join(scratch, file), 'utf8'),
      ]),
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

const patchedFiles = patchSwaggerClient();

// packages the runner itself depends on: resolved at runtime from the runner's
// dependencies instead of bundled twice. ramda and ramda-adjunct are newer than
// swagger-client declares (0.32 vs ^0.30, 6 vs ^5); the bundled code only calls
// has, identity, mergeDeepRight and uniqWith, and isNonEmptyString and
// isPlainObject, which behave the same in both
const sharedWithRunner = new Set([
  '@swaggerexpert/cookie',
  '@swaggerexpert/media-types',
  'openapi-path-templating',
  'ramda',
  'ramda-adjunct',
]);

// externalize SpecLynx ApiDOM and the packages shared with the runner — resolved
// at runtime by the consumer. Externals match the request as written, before
// resolve.alias, so redirects happen here.
const externalizeShared = (type) => {
  // redirect swagger-api ApiDOM to SpecLynx ApiDOM at build time
  const apidomRedirects = {
    '@swagger-api/apidom-error': '@speclynx/apidom-error',
    '@swagger-api/apidom-reference/configuration/empty':
      '@speclynx/apidom-reference/configuration/empty',
  };

  return function ({ request }, callback) {
    const target = apidomRedirects[request] ?? request;
    if (target && (target.startsWith('@speclynx/') || sharedWithRunner.has(target))) {
      return callback(null, `${type} ${target}`);
    }
    callback();
  };
};

const swaggerClientExecuteES = {
  mode: 'production',
  entry: ['./config/webpack/swagger-client-entry.js'],
  target: 'browserslist:isomorphic-production',
  experiments: {
    outputModule: true,
  },
  performance: {
    hints: false,
  },
  output: {
    path: path.resolve('./src/vendor'),
    filename: 'swagger-client.mjs',
    module: true,
    library: {
      type: 'module',
    },
  },
  resolve: {
    extensions: ['.mjs', '.js'],
    fallback: {
      fs: false,
      path: false,
      module: false,
    },
  },
  externals: [externalizeShared('module')],
  module: {
    rules: [
      {
        enforce: 'pre',
        include: Object.keys(patchedFiles),
        use: {
          loader: path.resolve('./config/webpack/swagger-client-patch-loader.cjs'),
          options: { files: patchedFiles },
        },
      },
      {
        test: /\.js$/,
        include: [path.resolve('./node_modules/swagger-client')],
        use: {
          loader: 'babel-loader',
          options: {
            babelrc: true,
            rootMode: 'upward',
          },
        },
      },
    ],
  },
  ...minimizeTrait,
};

const swaggerClientExecuteCJS = {
  ...swaggerClientExecuteES,
  experiments: {
    outputModule: false,
  },
  output: {
    path: path.resolve('./src/vendor'),
    filename: 'swagger-client.cjs',
    module: false,
    chunkFormat: 'commonjs',
    library: {
      type: 'commonjs2',
    },
  },
  // keep node builtins (buffer) external, as the ES build does, instead of bundling polyfills
  externalsPresets: {
    node: true,
  },
  externals: [externalizeShared('commonjs')],
};

export default [swaggerClientExecuteES, swaggerClientExecuteCJS];
