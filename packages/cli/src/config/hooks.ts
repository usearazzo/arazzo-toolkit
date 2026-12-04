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

// only imports made by the project's own files are redirected: a package under
// node_modules (the toolkit's packages importing each other) resolves its
// dependencies from where it is installed, and an entry point has no importer
export const isRedirectedImporter = (parentURL: string | undefined): boolean =>
  parentURL !== undefined && !new URL(parentURL).pathname.includes('/node_modules/');

// redirect only when the CLI does not have the package; any other error (a
// subpath the package does not export) is the importer's to see
export const isModuleNotFound = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | null)?.code === 'ERR_MODULE_NOT_FOUND';

// the hooks below are the asynchronous ones `module.register` runs on its loader
// thread, for Node.js versions without `module.registerHooks`; javascript.ts holds
// the synchronous equivalent
let data: RedirectData = { baseURL: '', packages: [] };

export const initialize: InitializeHook<RedirectData> = (redirectData) => {
  data = redirectData;
};

export const resolve: ResolveHook = async (specifier, context, nextResolve) => {
  // nextResolve copies the context it is given onto this one, so the redirect
  // overwrites context.parentURL: keep the importer's own
  const { parentURL } = context;
  if (isRedirected(specifier, data.packages) && isRedirectedImporter(parentURL)) {
    try {
      return await nextResolve(specifier, { ...context, parentURL: data.baseURL });
    } catch (error: unknown) {
      // the CLI does not have the package: resolve it as the importer asked
      if (!isModuleNotFound(error)) throw error;
    }
  }
  return nextResolve(specifier, { ...context, parentURL });
};
