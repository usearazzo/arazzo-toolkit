import nodeModule from 'node:module';
import { pathToFileURL } from 'node:url';

import { isRedirected, type RedirectData } from './hooks.ts';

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
  nodeModule.register(new URL('./hooks.mjs', import.meta.url), import.meta.url, { data });
  return () => {};
};

export const importConfig = async (absPath: string): Promise<unknown> => {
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
