import nodeModule from 'node:module';
import { pathToFileURL } from 'node:url';

import {
  isModuleNotFound,
  isRedirected,
  isRedirectedImporter,
  type RedirectData,
} from './hooks.ts';

/**
 * Packages whose imports in a JavaScript configuration resolve to the copies the
 * CLI runs with: a package name, or a whole scope as `@scope/*`.
 */
export const REDIRECTED_PACKAGES = ['@usearazzo/*'] as const;

export const loadError = (absPath: string, error: unknown): Error => {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`failed to load configuration file ${absPath}: ${message}`, { cause: error });
};

// while a JavaScript configuration loads, its imports of the toolkit's packages
// resolve as if imported from this file: they work when the project has not
// installed them (npx), and give the module instances the CLI runs with.
// Returns a function that removes the redirect where Node.js allows it.
export const redirectToolkitImports = (): (() => void) => {
  const data: RedirectData = { baseURL: import.meta.url, packages: REDIRECTED_PACKAGES };

  // Node.js >= 22.15: synchronous, in-thread hooks that can be deregistered
  if (typeof nodeModule.registerHooks === 'function') {
    const hooks = nodeModule.registerHooks({
      resolve: (specifier, context, nextResolve) => {
        if (isRedirected(specifier, data.packages) && isRedirectedImporter(context.parentURL)) {
          try {
            return nextResolve(specifier, { ...context, parentURL: data.baseURL });
          } catch (error: unknown) {
            // the CLI does not have the package: resolve it as the importer asked
            if (!isModuleNotFound(error)) throw error;
          }
        }
        return nextResolve(specifier, context);
      },
    });
    return () => hooks.deregister();
  }

  // older Node.js: hooks on the loader thread, which stay registered. They only
  // redirect the project's own imports of the toolkit's packages, to where the
  // CLI resolves the same specifiers anyway.
  nodeModule.register(new URL('./hooks.mjs', import.meta.url), import.meta.url, { data });
  return () => {};
};

export const importConfig = async (absPath: string): Promise<unknown> => {
  // the redirect stays until the default export has settled: a CommonJS
  // configuration exporting a promise imports the toolkit's packages after an
  // async gap
  const removeRedirect = redirectToolkitImports();
  try {
    let namespace: Record<string, unknown>;
    try {
      namespace = await import(pathToFileURL(absPath).href);
    } catch (error: unknown) {
      throw loadError(absPath, error);
    }
    // a CommonJS module's default export is its module.exports
    if (!('default' in namespace)) {
      throw new Error(`invalid configuration file ${absPath}: expected a default export`);
    }
    try {
      const value: unknown = await namespace.default;
      // TypeScript/Babel CommonJS output: `exports.default` with `__esModule`
      if (
        typeof value === 'object' &&
        value !== null &&
        '__esModule' in value &&
        value.__esModule === true &&
        'default' in value
      ) {
        return await value.default;
      }
      return value;
    } catch (error: unknown) {
      throw loadError(absPath, error);
    }
  } finally {
    removeRedirect();
  }
};
