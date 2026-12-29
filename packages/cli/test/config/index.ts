import { expect } from 'chai';
import fs from 'node:fs';
import nodeModule from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { defaultLanguageServiceContext } from '@usearazzo/validator';
import { HyperjumpSchemaValidator } from '@usearazzo/runner/schema-validation/hyperjump';

import { loadConfig } from '../../src/config/index.ts';
import { isRedirectedImporter } from '../../src/config/redirect.ts';

describe('loadConfig', function () {
  context('given a JavaScript configuration importing a toolkit package', function () {
    let dir: string;

    beforeEach(function () {
      // no node_modules above the temporary directory: the import only resolves
      // through the redirect to the CLI's own copy
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-redirect-'));
    });

    afterEach(function () {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    specify('should resolve it to the module instance the CLI runs with', async function () {
      const config = path.join(dir, 'usearazzo.config.mjs');
      fs.writeFileSync(
        config,
        "import { defaultLanguageServiceContext } from '@usearazzo/validator';\n" +
          'export default { validator: { languageService: defaultLanguageServiceContext } };\n',
      );

      const { validator } = await loadConfig({ config });

      expect(validator?.languageService).to.equal(defaultLanguageServiceContext);
    });

    specify('should resolve a dynamic import in a CommonJS configuration', async function () {
      const config = path.join(dir, 'usearazzo.config.cjs');
      fs.writeFileSync(
        config,
        "module.exports = import('@usearazzo/validator').then((validator) => ({\n" +
          '  validator: { languageService: validator.defaultLanguageServiceContext },\n' +
          '}));\n',
      );

      const { validator } = await loadConfig({ config });

      expect(validator?.languageService).to.equal(defaultLanguageServiceContext);
    });

    specify('should resolve an import made after an async gap', async function () {
      const config = path.join(dir, 'usearazzo.config.cjs');
      fs.writeFileSync(
        config,
        'module.exports = (async () => {\n' +
          '  await new Promise((resolve) => setTimeout(resolve, 10));\n' +
          "  const validator = await import('@usearazzo/validator');\n" +
          '  return { validator: { languageService: validator.defaultLanguageServiceContext } };\n' +
          '})();\n',
      );

      const { validator } = await loadConfig({ config });

      expect(validator?.languageService).to.equal(defaultLanguageServiceContext);
    });

    specify('should resolve the packages an input validator is built from', async function () {
      const config = path.join(dir, 'usearazzo.config.mjs');
      fs.writeFileSync(
        config,
        "import { HyperjumpSchemaValidator } from '@usearazzo/runner/schema-validation/hyperjump';\n" +
          "import * as hyperjump from '@hyperjump/json-schema/draft-2020-12';\n" +
          "import * as hyperjumpErrors from '@hyperjump/json-schema-errors';\n" +
          'export default { runner: { load: {\n' +
          '  inputsValidator: new HyperjumpSchemaValidator(hyperjump, hyperjumpErrors),\n' +
          '} } };\n',
      );

      const { runner } = await loadConfig({ config });

      expect(runner?.load?.inputsValidator).to.be.instanceOf(HyperjumpSchemaValidator);
    });

    specify('should report a subpath the package does not export', async function () {
      const config = path.join(dir, 'usearazzo.config.mjs');
      fs.writeFileSync(config, "import '@usearazzo/validator/internal';\nexport default {};\n");

      let error: unknown;
      try {
        await loadConfig({ config });
      } catch (e: unknown) {
        error = e;
      }

      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message)
        .to.include('\'./internal\' is not defined by "exports"')
        .and.not.include('Cannot find package');
      expect((error as Error).cause).to.have.property('code', 'ERR_PACKAGE_PATH_NOT_EXPORTED');
    });

    specify('should name the configuration as importer of a missing package', async function () {
      const config = path.join(dir, 'usearazzo.config.mjs');
      fs.writeFileSync(config, "import '@usearazzo/nope';\nexport default {};\n");

      let error: unknown;
      try {
        await loadConfig({ config });
      } catch (e: unknown) {
        error = e;
      }

      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message)
        .to.include(`Cannot find package '@usearazzo/nope' imported from ${config}`)
        .and.not.include(path.join('packages', 'cli', 'src'));
    });
  });

  context('given a Node.js without module.registerHooks', function () {
    const { registerHooks } = nodeModule;
    let dir: string;

    beforeEach(function () {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-no-hooks-'));
      Object.assign(nodeModule, { registerHooks: undefined });
    });

    afterEach(function () {
      Object.assign(nodeModule, { registerHooks });
      fs.rmSync(dir, { recursive: true, force: true });
    });

    specify('should load a JavaScript configuration', async function () {
      const config = path.join(dir, 'usearazzo.config.mjs');
      fs.writeFileSync(config, 'export default { runner: { execute: { maxSteps: 3 } } };\n');

      const { runner } = await loadConfig({ config });

      expect(runner).to.deep.equal({ execute: { maxSteps: 3 } });
    });

    specify('should resolve a toolkit package from the project', async function () {
      const config = path.join(dir, 'usearazzo.config.mjs');
      fs.writeFileSync(config, "import '@usearazzo/runner';\nexport default {};\n");

      let error: unknown;
      try {
        await loadConfig({ config });
      } catch (e: unknown) {
        error = e;
      }

      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message).to.include("Cannot find package '@usearazzo/runner'");
    });
  });

  context('given a CommonJS configuration compiled from an ES module', function () {
    specify('should use its exports.default', async function () {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-esmodule-'));
      try {
        const config = path.join(dir, 'usearazzo.config.cjs');
        fs.writeFileSync(
          config,
          "Object.defineProperty(exports, '__esModule', { value: true });\n" +
            'exports.default = { validator: {} };\n',
        );

        expect(await loadConfig({ config })).to.deep.equal({ validator: {} });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe('isRedirectedImporter', function () {
  specify('should redirect imports made by a project file', function () {
    expect(isRedirectedImporter('file:///project/usearazzo.config.mjs')).to.be.true;
  });

  specify('should not redirect imports made by a file under node_modules', function () {
    expect(isRedirectedImporter('file:///project/node_modules/@usearazzo/validator/src/index.mjs'))
      .to.be.false;
  });

  specify('should not redirect imports without an importer', function () {
    expect(isRedirectedImporter(undefined)).to.be.false;
  });
});
