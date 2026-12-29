// A JavaScript configuration annotated as the CLI's README shows:
// "typescript:check-published-types" type-checks it against the built types/.

/** @type {import('@usearazzo/cli').Config} */
export const config = {
  validator: { languageService: { validationContext: { jsonSchemaValidation: true } } },
};

/** @type {import('@usearazzo/cli').Config} */
export const runner = {
  // the runner's own load and execute options, credentials included
  runner: {
    load: { captureBodies: true, observer: (event) => void event.type },
    execute: {
      inputs: { petId: 7 },
      validateInputs: false,
      executeOptions: {
        petstore: {
          server: 'http://localhost:8080/api/v3',
          securities: { authorized: { api_key: process.env.PETSTORE_API_KEY ?? '' } },
        },
      },
    },
  },
};

/** @type {import('@usearazzo/cli').Config} */
export const unknownRunnerOption = {
  runner: {
    // @ts-expect-error the runner's execute options have no such key
    execute: { input: { petId: 7 } },
  },
};

/** @type {import('@usearazzo/cli').Config} */
export const unknownKey = {
  // @ts-expect-error the type rejects a key the CLI does not know
  runnr: {},
};

/** @type {import('@usearazzo/cli').Config} */
export const movedKey = {
  // @ts-expect-error the key of earlier releases, now under validator
  languageService: {},
};

/** @type {import('@usearazzo/cli').Config} */
export const nestedPartial = {
  // the language service context is merged over the defaults two levels deep
  validator: { languageService: { defaultContentLanguage: { version: '1.1.0' } } },
};

export default config;
