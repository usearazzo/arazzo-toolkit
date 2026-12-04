// A JavaScript configuration annotated as the CLI's README shows:
// "typescript:check-published-types" type-checks it against the built types/.

/** @type {import('@usearazzo/cli').Config} */
export const config = {
  languageService: { validationContext: { jsonSchemaValidation: true } },
};

/** @type {import('@usearazzo/cli').Config} */
export const unknownKey = {
  // @ts-expect-error the type rejects a key the CLI does not know
  runnr: {},
};

/** @type {import('@usearazzo/cli').Config} */
export const nestedPartial = {
  // the language service context is merged over the defaults two levels deep
  languageService: { defaultContentLanguage: { version: '1.1.0' } },
};

export default config;
