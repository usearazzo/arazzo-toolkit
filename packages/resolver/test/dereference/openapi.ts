import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assert } from 'chai';
import { isParseResultElement } from '@speclynx/apidom-datamodel';
import { isOpenApi3_1Element } from '@speclynx/apidom-ns-openapi-3-1';
import { toValue } from '@speclynx/apidom-core';
import { parseOpenAPI } from '@usearazzo/parser';

import {
  dereferenceOpenAPI,
  dereferenceOpenAPIElement,
  DereferenceError,
} from '../../src/index.ts';
import { createHTTPServer, loadJsonFile, type ServerTerminable } from '../helpers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('dereferenceOpenAPI', function () {
  const fixturesPath = path.join(__dirname, 'fixtures', 'dereference-openapi');

  context('given file system path to JSON file', function () {
    const rootFilePath = path.join(fixturesPath, 'root.json');

    specify('should return ParseResultElement', async function () {
      const result = await dereferenceOpenAPI(rootFilePath);

      assert.isTrue(isParseResultElement(result));
    });

    specify('should contain OpenApi3_1Element as api', async function () {
      const result = await dereferenceOpenAPI(rootFilePath);

      assert.isTrue(isOpenApi3_1Element(result.api));
    });

    specify('should dereference $ref references', async function () {
      const actual = await dereferenceOpenAPI(rootFilePath);
      const expected = loadJsonFile(path.join(fixturesPath, 'dereferenced.json'));

      assert.deepEqual(toValue(actual.api), expected);
    });

    specify('should set retrievalURI metadata', async function () {
      const result = await dereferenceOpenAPI(rootFilePath);

      assert.isTrue(result.hasMetaProperty('retrievalURI'));
      assert.strictEqual(result.meta.get('retrievalURI'), rootFilePath);
    });

    context('given relative file system path', function () {
      // relative to the working directory mocha runs from
      const relativePath = path.relative(process.cwd(), rootFilePath);

      for (const source of [relativePath, `./${relativePath}`]) {
        specify(`should resolve "${source}" against the working directory`, async function () {
          const result = await dereferenceOpenAPI(source);

          assert.isTrue(isOpenApi3_1Element(result.api));
          assert.strictEqual(result.meta.get('retrievalURI'), rootFilePath);
        });
      }
    });
  });

  context('given file system path to YAML file', function () {
    const rootFilePath = path.join(fixturesPath, 'root.yaml');

    specify('should return ParseResultElement', async function () {
      const result = await dereferenceOpenAPI(rootFilePath);

      assert.isTrue(isParseResultElement(result));
    });

    specify('should contain OpenApi3_1Element as api', async function () {
      const result = await dereferenceOpenAPI(rootFilePath);

      assert.isTrue(isOpenApi3_1Element(result.api));
    });

    specify('should dereference $ref references', async function () {
      const actual = await dereferenceOpenAPI(rootFilePath);
      const expected = loadJsonFile(path.join(fixturesPath, 'dereferenced.json'));

      assert.deepEqual(toValue(actual.api), expected);
    });
  });

  context('given HTTP URL to JSON file', function () {
    let server: ServerTerminable;

    beforeEach(async function () {
      server = await createHTTPServer({ cwd: fixturesPath });
    });

    afterEach(async function () {
      await server.terminate();
    });

    specify('should return ParseResultElement', async function () {
      const result = await dereferenceOpenAPI(`http://localhost:${server.port}/root.json`);

      assert.isTrue(isParseResultElement(result));
    });

    specify('should contain OpenApi3_1Element as api', async function () {
      const result = await dereferenceOpenAPI(`http://localhost:${server.port}/root.json`);

      assert.isTrue(isOpenApi3_1Element(result.api));
    });

    specify('should dereference $ref references', async function () {
      const actual = await dereferenceOpenAPI(`http://localhost:${server.port}/root.json`);
      const expected = loadJsonFile(path.join(fixturesPath, 'dereferenced.json'));

      assert.deepEqual(toValue(actual.api), expected);
    });
  });

  context('given HTTP URL to YAML file', function () {
    let server: ServerTerminable;

    beforeEach(async function () {
      server = await createHTTPServer({ cwd: fixturesPath });
    });

    afterEach(async function () {
      await server.terminate();
    });

    specify('should return ParseResultElement', async function () {
      const result = await dereferenceOpenAPI(`http://localhost:${server.port}/root.yaml`);

      assert.isTrue(isParseResultElement(result));
    });

    specify('should contain OpenApi3_1Element as api', async function () {
      const result = await dereferenceOpenAPI(`http://localhost:${server.port}/root.yaml`);

      assert.isTrue(isOpenApi3_1Element(result.api));
    });

    specify('should dereference $ref references', async function () {
      const actual = await dereferenceOpenAPI(`http://localhost:${server.port}/root.yaml`);
      const expected = loadJsonFile(path.join(fixturesPath, 'dereferenced.json'));

      assert.deepEqual(toValue(actual.api), expected);
    });
  });

  context('given invalid URI', function () {
    specify('should throw DereferenceError', async function () {
      try {
        await dereferenceOpenAPI('/non/existent/path.json');
        assert.fail('Expected DereferenceError to be thrown');
      } catch (error) {
        assert.instanceOf(error, DereferenceError);
        assert.include((error as DereferenceError).message, '/non/existent/path.json');
      }
    });
  });

  context('given OpenAPI 3.2 document', function () {
    const fixtures32 = path.join(__dirname, 'fixtures', 'dereference-openapi-3-2');
    // the querystring parameter's schema under additionalOperations
    const filterOf = (api: unknown): unknown => {
      const { paths } = toValue(api) as {
        paths: Record<
          string,
          {
            additionalOperations: Record<
              string,
              { parameters: { content: Record<string, { schema: unknown }> }[] }
            >;
          }
        >;
      };
      const [parameter] = paths['/pets'].additionalOperations.SEARCH.parameters;
      return parameter.content['application/x-www-form-urlencoded'].schema;
    };

    specify('should dereference references under additionalOperations', async function () {
      const result = await dereferenceOpenAPI(path.join(fixtures32, 'root.yaml'));

      assert.isTrue(isOpenApi3_1Element(result.api));
      assert.deepEqual(filterOf(result.api), {
        type: 'object',
        description: 'next to the root document',
      });
    });

    specify('should resolve relative references against $self', async function () {
      const result = await dereferenceOpenAPI(path.join(fixtures32, 'root-self.yaml'));

      assert.deepEqual(filterOf(result.api), {
        type: 'object',
        description: 'next to the $self URI',
      });
    });
  });
});

describe('dereferenceOpenAPIElement', function () {
  const fixturesPath = path.join(__dirname, 'fixtures', 'dereference-openapi');

  context('given ParseResultElement with retrievalURI metadata', function () {
    const rootFilePath = path.join(fixturesPath, 'root.json');

    specify('should return ParseResultElement', async function () {
      const parseResult = await parseOpenAPI(rootFilePath);
      const result = await dereferenceOpenAPIElement(parseResult);

      assert.isTrue(isParseResultElement(result));
    });

    specify('should contain OpenApi3_1Element as api', async function () {
      const parseResult = await parseOpenAPI(rootFilePath);
      const result = await dereferenceOpenAPIElement(parseResult);

      assert.isTrue(isOpenApi3_1Element(result.api));
    });

    specify('should dereference $ref references', async function () {
      const parseResult = await parseOpenAPI(rootFilePath);
      const actual = await dereferenceOpenAPIElement(parseResult);
      const expected = loadJsonFile(path.join(fixturesPath, 'dereferenced.json'));

      assert.deepEqual(toValue(actual.api), expected);
    });
  });

  context('given ParseResultElement without retrievalURI metadata', function () {
    const openapiObject = {
      openapi: '3.1.0',
      info: { title: 'Test', version: '1.0.0' },
      paths: {},
    };

    specify('should throw DereferenceError when baseURI not provided', async function () {
      const parseResult = await parseOpenAPI(openapiObject);

      try {
        await dereferenceOpenAPIElement(parseResult);
        assert.fail('Expected DereferenceError to be thrown');
      } catch (error) {
        assert.instanceOf(error, DereferenceError);
        assert.include((error as DereferenceError).message, 'baseURI option is required');
      }
    });

    specify('should dereference when baseURI provided', async function () {
      const parseResult = await parseOpenAPI(openapiObject);
      const result = await dereferenceOpenAPIElement(parseResult, {
        resolve: { baseURI: 'https://example.com/openapi.json' },
      });

      assert.isTrue(isParseResultElement(result));
      assert.isTrue(isOpenApi3_1Element(result.api));
    });
  });
});
