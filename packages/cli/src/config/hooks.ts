import type { InitializeHook, ResolveHook } from 'node:module';

/**
 * Data passed to the hooks: the URL imports are redirected to resolve from, and
 * the packages they are redirected for.
 */
export interface RedirectData {
  baseURL: string;
  packages: readonly string[];
}

// an entry is a package name or a whole scope (`@scope/*`); a bare specifier
// matches it with or without a subpath
export const isRedirected = (specifier: string, packages: readonly string[]): boolean =>
  packages.some((entry) =>
    entry.endsWith('/*')
      ? specifier.startsWith(entry.slice(0, -1))
      : specifier === entry || specifier.startsWith(`${entry}/`),
  );

// the hooks below are the asynchronous ones `module.register` runs on its loader
// thread, for Node.js versions without `module.registerHooks`; javascript.ts holds
// the synchronous equivalent
let data: RedirectData = { baseURL: '', packages: [] };

export const initialize: InitializeHook<RedirectData> = (redirectData) => {
  data = redirectData;
};

export const resolve: ResolveHook = async (specifier, context, nextResolve) => {
  if (isRedirected(specifier, data.packages)) {
    try {
      return await nextResolve(specifier, { ...context, parentURL: data.baseURL });
    } catch {
      // the CLI cannot resolve it either: resolve it as the importer asked
    }
  }
  return nextResolve(specifier, context);
};
