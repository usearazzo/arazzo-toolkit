// The CommonJS form of a JavaScript configuration: the type comment resolves
// from a CommonJS file too.

/** @type {import('@usearazzo/cli').Config} */
module.exports = {
  languageService: { validationContext: { jsonSchemaValidation: true } },
};
