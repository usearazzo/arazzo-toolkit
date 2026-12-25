import nodeModule from 'node:module';
import { pathToFileURL } from 'node:url';

import { isModuleNotFound, isRedirected, isRedirectedImporter } from './redirect.ts';

/**
 * Packages whose imports in a JavaScript configuration resolve to the copies the
 * CLI runs with: a package name, or a whole scope as `@scope/*`.
 */
export const REDIRECTED_PACKAGES = [
  '@usearazzo/*',
  // the CLI's own dependencies for input validation, so a configuration can build
  // a HyperjumpSchemaValidator of its own under npx
  '@hyperjump/json-schema',
  '@hyperjump/json-schema-errors',
] as const;

export const loadError = (absPath: string, error: unknown): Error => {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`failed to load configuration file ${absPath}: ${message}`, { cause: error });
};

// while a JavaScript configuration loads, its imports of the toolkit's packages
// resolve as if imported from this file: they work when the project has not
// installed them (npx), and give the module instances the CLI runs with.
// Synchronous, in-thread hooks: the returned function removes them, so a project
// file importing a toolkit package afterwards gets the project's own copy.
export const redirectToolkitImports = (): (() => void) => {
  const hooks = nodeModule.registerHooks({
    resolve: (specifier, context, nextResolve) => {
      // nextResolve copies the context it is given onto this one, so the
      // redirect overwrites context.parentURL: keep the importer's own
      const { parentURL } = context;
      if (isRedirected(specifier, REDIRECTED_PACKAGES) && isRedirectedImporter(parentURL)) {
        try {
          return nextResolve(specifier, { ...context, parentURL: import.meta.url });
        } catch (error: unknown) {
          // the CLI does not have the package: resolve it as the importer asked
          if (!isModuleNotFound(error)) throw error;
        }
      }
      return nextResolve(specifier, { ...context, parentURL });
    },
  });
  return () => hooks.deregister();
};

export const importConfig = async (absPath: string): Promise<unknown> => {
  // since Node.js 22.15 and 23.5
  if (typeof nodeModule.registerHooks !== 'function') {
    throw new Error(
      `cannot load configuration file ${absPath}: a JavaScript configuration needs Node.js 22.15 or newer (this is ${process.versions.node}); upgrade Node.js, or use a YAML or JSON configuration file`,
    );
  }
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
