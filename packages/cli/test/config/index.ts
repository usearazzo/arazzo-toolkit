import { expect } from 'chai';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { defaultLanguageServiceContext } from '@usearazzo/validator';

import { loadConfig } from '../../src/config/index.ts';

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
          'export default { languageService: defaultLanguageServiceContext };\n',
      );

      const { languageService } = await loadConfig({ config });

      expect(languageService).to.equal(defaultLanguageServiceContext);
    });

    specify('should resolve a dynamic import in a CommonJS configuration', async function () {
      const config = path.join(dir, 'usearazzo.config.cjs');
      fs.writeFileSync(
        config,
        "module.exports = import('@usearazzo/validator').then((validator) => ({\n" +
          '  languageService: validator.defaultLanguageServiceContext,\n' +
          '}));\n',
      );

      const { languageService } = await loadConfig({ config });

      expect(languageService).to.equal(defaultLanguageServiceContext);
    });
  });
});
