import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assert } from 'chai';
import { isArazzoSpecification1Element } from '@speclynx/apidom-ns-arazzo-1';
import { isOpenApi3_0Element } from '@speclynx/apidom-ns-openapi-3-0';
import { url } from '@speclynx/apidom-reference/configuration/empty';

import {
  DocumentRegistry,
  ArazzoDocument,
  OpenAPIDocument,
  ArazzoRunnerError,
  DocumentLoadError,
  DocumentRegistryProvider,
  ArazzoDocumentRegistryProvider,
  OpenAPIOperationExtractor,
  type APIDocument,
} from '../../src/index.ts';
import InvalidEntryDocumentError from '../../src/errors/InvalidEntryDocumentError.ts';
import UnmatchedProviderError from '../../src/errors/UnmatchedProviderError.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.join(__dirname, '..', 'fixtures', 'petstore-order-workflow.arazzo.yaml');
const openapiFixturePath = path.join(__dirname, '..', 'fixtures', 'petstore.openapi.json');
const externalPathItemFixturePath = path.join(
  __dirname,
  '..',
  'fixtures',
  'external-pathitem',
  'workflow.arazzo.yaml',
);

describe('DocumentRegistry', function () {
  context('acquireEntryDocument', function () {
    specify('should acquire and return an ArazzoDocument', async function () {
      const registry = new DocumentRegistry();
      const doc = await registry.acquireEntryDocument(fixturePath);

      assert.instanceOf(doc, ArazzoDocument);
    });

    specify('should mark the document as entry', async function () {
      const registry = new DocumentRegistry();
      const doc = await registry.acquireEntryDocument(fixturePath);

      assert.isTrue(doc.isEntry);
    });

    specify('should set the entry document on the registry', async function () {
      const registry = new DocumentRegistry();
      await registry.acquireEntryDocument(fixturePath);

      assert.instanceOf(registry.entryDocument, ArazzoDocument);
      assert.isTrue(registry.entryDocument!.isEntry);
    });

    specify('should contain Arazzo specification in parseResult', async function () {
      const registry = new DocumentRegistry();
      const doc = await registry.acquireEntryDocument(fixturePath);

      assert.isTrue(isArazzoSpecification1Element(doc.parseResult.api));
    });

    specify('should build a workflow index', async function () {
      const registry = new DocumentRegistry();
      const doc = await registry.acquireEntryDocument(fixturePath);

      assert.deepEqual(Object.fromEntries(doc.workflowIndex), {
        authenticateAndOrderPet: '/workflows/0',
      });
    });
  });

  context('acquire', function () {
    specify('should return cached document on second call', async function () {
      const registry = new DocumentRegistry();
      const doc1 = await registry.acquireEntryDocument(fixturePath);
      const doc2 = await registry.acquire(fixturePath);

      assert.strictEqual(doc1, doc2);
    });

    context('given concurrent calls for a document that is still loading', function () {
      /**
       * Delegates to the Arazzo provider and counts how often it loads.
       */
      class CountingProvider extends DocumentRegistryProvider {
        readonly #inner = new ArazzoDocumentRegistryProvider();

        loads = 0;

        async canProvide(uri: string): Promise<boolean> {
          return this.#inner.canProvide(uri);
        }

        async provide(uri: string): Promise<APIDocument> {
          this.loads += 1;
          return this.#inner.provide(uri);
        }
      }

      specify('should load the document once and share it', async function () {
        const provider = new CountingProvider();
        const registry = new DocumentRegistry({ providers: [provider] });

        const [doc1, doc2, doc3] = await Promise.all([
          registry.acquire(fixturePath),
          registry.acquire(path.relative(process.cwd(), fixturePath)),
          registry.acquireEntryDocument(fixturePath),
        ]);

        assert.strictEqual(provider.loads, 1);
        assert.strictEqual(doc1, doc2);
        assert.strictEqual(doc1, doc3);
      });

      specify(
        'should load again after clear() instead of sharing the earlier load',
        async function () {
          const provider = new CountingProvider();
          const registry = new DocumentRegistry({ providers: [provider] });

          const before = registry.acquire(fixturePath);
          registry.clear();
          const after = registry.acquire(fixturePath);

          assert.notStrictEqual(await before, await after);
          assert.strictEqual(provider.loads, 2);
        },
      );

      specify('should share a failed load with every waiting call', async function () {
        const providerError = new UnmatchedProviderError('provider failed');
        let loads = 0;
        class FailingProvider extends DocumentRegistryProvider {
          async canProvide(): Promise<boolean> {
            return true;
          }

          async provide(): Promise<APIDocument> {
            loads += 1;
            throw providerError;
          }
        }
        const registry = new DocumentRegistry({ providers: [new FailingProvider()] });

        const results = await Promise.allSettled([
          registry.acquire(fixturePath),
          registry.acquire(fixturePath),
        ]);

        assert.strictEqual(loads, 1);
        assert.deepEqual(
          results.map((result) => (result.status === 'rejected' ? result.reason : result.value)),
          [providerError, providerError],
        );
      });
    });

    context('given relative file system path', function () {
      // relative to the working directory mocha runs from
      const relativePath = path.relative(process.cwd(), fixturePath);

      specify('should resolve the path against the working directory', async function () {
        const registry = new DocumentRegistry();
        const doc = await registry.acquireEntryDocument(relativePath);

        assert.instanceOf(doc, ArazzoDocument);
        assert.strictEqual(doc.uri, fixturePath);
      });

      specify('should share the cache entry with the absolute path', async function () {
        const registry = new DocumentRegistry();
        const doc1 = await registry.acquireEntryDocument(relativePath);
        const doc2 = await registry.acquire(fixturePath);

        assert.strictEqual(doc1, doc2);
      });

      specify('should find the cached document by relative and absolute path', async function () {
        const registry = new DocumentRegistry();
        const doc = await registry.acquireEntryDocument(relativePath);

        assert.strictEqual(await registry.acquire(relativePath), doc);
        assert.strictEqual(await registry.acquire(fixturePath), doc);
      });

      specify('should resolve source descriptions against the document', async function () {
        const registry = new DocumentRegistry();
        const entryDoc = await registry.acquireEntryDocument(relativePath);
        const sourceURI = entryDoc.resolveSourceDescriptionURI('petstoreAPI');

        assert.strictEqual(sourceURI, openapiFixturePath);

        const openapiDoc = await registry.acquire(sourceURI!);
        assert.instanceOf(openapiDoc, OpenAPIDocument);
      });
    });

    context(
      'given relative path from a working directory with URI-reserved characters',
      function () {
        specify('should resolve the path and its source descriptions', async function () {
          const cwd = process.cwd();
          // ordinary in a directory name, reserved in a URI
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arazzo#100%-'));
          for (const name of ['petstore-order-workflow.arazzo.yaml', 'petstore.openapi.json']) {
            fs.copyFileSync(path.join(__dirname, '..', 'fixtures', name), path.join(tmpDir, name));
          }
          process.chdir(tmpDir);

          try {
            const registry = new DocumentRegistry();
            const entryDoc = await registry.acquireEntryDocument(
              'petstore-order-workflow.arazzo.yaml',
            );

            assert.strictEqual(
              entryDoc.uri,
              url.fromFileSystemPath(path.join(tmpDir, 'petstore-order-workflow.arazzo.yaml')),
            );

            const sourceURI = entryDoc.resolveSourceDescriptionURI('petstoreAPI');
            assert.strictEqual(
              sourceURI,
              url.fromFileSystemPath(path.join(tmpDir, 'petstore.openapi.json')),
            );

            const openapiDoc = await registry.acquire(sourceURI!);
            assert.instanceOf(openapiDoc, OpenAPIDocument);
          } finally {
            process.chdir(cwd);
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
        });
      },
    );

    context('given entry document with OpenAPI source description', function () {
      specify('should acquire OpenAPI source document', async function () {
        const registry = new DocumentRegistry();
        const entryDoc = await registry.acquireEntryDocument(fixturePath);
        const sourceURI = entryDoc.resolveSourceDescriptionURI('petstoreAPI');
        const sourceDoc = await registry.acquire(sourceURI!);

        assert.instanceOf(sourceDoc, OpenAPIDocument);
      });

      specify('should contain OpenAPI specification in parseResult', async function () {
        const registry = new DocumentRegistry();
        const entryDoc = await registry.acquireEntryDocument(fixturePath);
        const sourceURI = entryDoc.resolveSourceDescriptionURI('petstoreAPI')!;
        const sourceDoc = await registry.acquire(sourceURI);

        assert.isTrue(isOpenApi3_0Element(sourceDoc.parseResult.api));
      });

      specify('should build an operation index', async function () {
        const registry = new DocumentRegistry();
        const entryDoc = await registry.acquireEntryDocument(fixturePath);
        const sourceURI = entryDoc.resolveSourceDescriptionURI('petstoreAPI');
        const sourceDoc = (await registry.acquire(sourceURI!)) as OpenAPIDocument;

        assert.deepEqual(Object.fromEntries(sourceDoc.operationIndex), {
          updatePet: '/paths/~1pet/put',
          addPet: '/paths/~1pet/post',
          findPetsByStatus: '/paths/~1pet~1findByStatus/get',
          findPetsByTags: '/paths/~1pet~1findByTags/get',
          getPetById: '/paths/~1pet~1{petId}/get',
          updatePetWithForm: '/paths/~1pet~1{petId}/post',
          deletePet: '/paths/~1pet~1{petId}/delete',
          uploadFile: '/paths/~1pet~1{petId}~1uploadImage/post',
          getInventory: '/paths/~1store~1inventory/get',
          placeOrder: '/paths/~1store~1order/post',
          getOrderById: '/paths/~1store~1order~1{orderId}/get',
          deleteOrder: '/paths/~1store~1order~1{orderId}/delete',
          createUser: '/paths/~1user/post',
          createUsersWithListInput: '/paths/~1user~1createWithList/post',
          loginUser: '/paths/~1user~1login/get',
          logoutUser: '/paths/~1user~1logout/get',
          getUserByName: '/paths/~1user~1{username}/get',
          updateUser: '/paths/~1user~1{username}/put',
          deleteUser: '/paths/~1user~1{username}/delete',
        });
      });
    });
  });

  context('operation locations', function () {
    specify('should escape OpenAPI 3.2 method tokens in the JSON Pointer', async function () {
      const document = (await new DocumentRegistry().acquire(
        path.join(__dirname, '..', 'fixtures', 'openapi-3-2', 'escaped-methods.openapi.yaml'),
      )) as OpenAPIDocument;
      const extractor = new OpenAPIOperationExtractor();
      const locate = (operationId: string) =>
        document.locationOf(extractor.extract(document, operationId)).jsonPointer;

      assert.strictEqual(locate('syncNextToRef'), '/paths/~1a/additionalOperations/SYNC~01');
      assert.strictEqual(
        locate('moveInDefinition'),
        '/components/pathItems/B/additionalOperations/MOVE~02',
      );
    });
  });

  context('canLoad', function () {
    specify('should tell whether a provider loads the source type', function () {
      const registry = new DocumentRegistry();

      assert.isTrue(registry.canLoad('openapi'));
      assert.isTrue(registry.canLoad('arazzo'));
      assert.isFalse(registry.canLoad('asyncapi'));
    });

    specify('should allow a source that declares no type', function () {
      const registry = new DocumentRegistry({ providers: [new ArazzoDocumentRegistryProvider()] });

      assert.isTrue(registry.canLoad(undefined));
    });

    specify('should allow any type for a provider that declares none', function () {
      class AnyProvider extends DocumentRegistryProvider {
        async canProvide(): Promise<boolean> {
          return true;
        }

        async provide(): Promise<APIDocument> {
          throw new Error('not loaded in this test');
        }
      }
      const registry = new DocumentRegistry({ providers: [new AnyProvider()] });

      assert.isTrue(registry.canLoad('asyncapi'));
    });
  });

  context('resolveSourceDescriptionURI', function () {
    specify('should resolve known source description to absolute path', async function () {
      const registry = new DocumentRegistry();
      const entryDoc = await registry.acquireEntryDocument(fixturePath);
      const sourceURI = entryDoc.resolveSourceDescriptionURI('petstoreAPI');

      assert.strictEqual(sourceURI, openapiFixturePath);
    });

    specify('should return undefined for unknown source description', async function () {
      const registry = new DocumentRegistry();
      const entryDoc = await registry.acquireEntryDocument(fixturePath);
      const sourceURI = entryDoc.resolveSourceDescriptionURI('nonExistent');

      assert.isUndefined(sourceURI);
    });
  });

  context('acquireEntryDocument with non-Arazzo document', function () {
    specify('should throw InvalidEntryDocumentError', async function () {
      const registry = new DocumentRegistry();

      try {
        await registry.acquireEntryDocument(openapiFixturePath);
        assert.fail('Expected InvalidEntryDocumentError to be thrown');
      } catch (error) {
        assert.instanceOf(error, InvalidEntryDocumentError);
      }
    });
  });

  context('acquire with unsupported document', function () {
    specify('should throw UnmatchedProviderError', async function () {
      const registry = new DocumentRegistry();
      const unsupportedPath = path.join(__dirname, '..', 'fixtures', 'unsupported.txt');

      try {
        await registry.acquire(unsupportedPath);
        assert.fail('Expected UnmatchedProviderError to be thrown');
      } catch (error) {
        assert.instanceOf(error, UnmatchedProviderError);
      }
    });
  });

  context('acquire with unreadable document', function () {
    const missingPath = path.join(__dirname, '..', 'fixtures', 'missing.arazzo.yaml');
    const missingSourcePath = path.join(__dirname, '..', 'fixtures', 'missing.openapi.json');
    const unresolvableRefPath = path.join(
      __dirname,
      '..',
      'fixtures',
      'unresolvable-ref.openapi.json',
    );

    /**
     * Runs a promise expected to reject and returns what it rejected with.
     */
    const captureRejection = async (promise: Promise<unknown>): Promise<unknown> => {
      try {
        await promise;
      } catch (error) {
        return error;
      }
      return assert.fail('expected promise to reject, but it resolved');
    };

    specify('should throw DocumentLoadError for the entry document', async function () {
      const registry = new DocumentRegistry();

      const error = await captureRejection(registry.acquireEntryDocument(missingPath));

      assert.instanceOf(error, DocumentLoadError);
      assert.strictEqual((error as DocumentLoadError).uri, url.fromFileSystemPath(missingPath));
      assert.instanceOf((error as DocumentLoadError).cause, Error);
      assert.notInstanceOf((error as DocumentLoadError).cause, ArazzoRunnerError);
    });

    specify('should throw DocumentLoadError for a source description', async function () {
      const registry = new DocumentRegistry();
      await registry.acquireEntryDocument(fixturePath);

      const error = await captureRejection(registry.acquire(missingSourcePath));

      assert.instanceOf(error, DocumentLoadError);
      assert.strictEqual(
        (error as DocumentLoadError).uri,
        url.fromFileSystemPath(missingSourcePath),
      );
      assert.instanceOf((error as DocumentLoadError).cause, Error);
    });

    specify('should throw DocumentLoadError for an unresolvable reference', async function () {
      const registry = new DocumentRegistry();

      const error = await captureRejection(registry.acquire(unresolvableRefPath));

      assert.instanceOf(error, DocumentLoadError);
      assert.strictEqual(
        (error as DocumentLoadError).uri,
        url.fromFileSystemPath(unresolvableRefPath),
      );
      assert.instanceOf((error as DocumentLoadError).cause, Error);
      assert.notInstanceOf((error as DocumentLoadError).cause, ArazzoRunnerError);
    });

    specify('should pass a runner error from a provider through unwrapped', async function () {
      const providerError = new UnmatchedProviderError('provider failed');
      class FailingProvider extends DocumentRegistryProvider {
        async canProvide(): Promise<boolean> {
          return true;
        }

        async provide(): Promise<APIDocument> {
          throw providerError;
        }
      }
      const registry = new DocumentRegistry({ providers: [new FailingProvider()] });

      const error = await captureRejection(registry.acquire(fixturePath));

      assert.strictEqual(error, providerError);
    });

    specify('should retry a failed load on the next call', async function () {
      let attempts = 0;
      class FlakyProvider extends DocumentRegistryProvider {
        readonly #inner = new ArazzoDocumentRegistryProvider();

        async canProvide(uri: string): Promise<boolean> {
          return this.#inner.canProvide(uri);
        }

        async provide(uri: string): Promise<APIDocument> {
          attempts += 1;
          if (attempts === 1) throw new Error('transient failure');
          return this.#inner.provide(uri);
        }
      }
      const registry = new DocumentRegistry({ providers: [new FlakyProvider()] });

      const error = await captureRejection(registry.acquire(fixturePath));
      const document = await registry.acquire(fixturePath);

      assert.instanceOf(error, DocumentLoadError);
      assert.instanceOf(document, ArazzoDocument);
      assert.strictEqual(attempts, 2);
    });

    specify('should keep the registry usable', async function () {
      const registry = new DocumentRegistry();

      const error = await captureRejection(registry.acquireEntryDocument(missingPath));
      const document = await registry.acquireEntryDocument(fixturePath);

      assert.instanceOf(error, DocumentLoadError);
      assert.strictEqual(registry.entryDocument, document);
    });
  });

  context('clear', function () {
    specify('should remove all documents', async function () {
      const registry = new DocumentRegistry();
      await registry.acquireEntryDocument(fixturePath);

      registry.clear();

      assert.isUndefined(registry.entryDocument);
    });
  });

  context('given OpenAPI source with external PathItem $ref', function () {
    specify(
      'should include operations from external path item in operation index',
      async function () {
        const registry = new DocumentRegistry();
        const entryDoc = await registry.acquireEntryDocument(externalPathItemFixturePath);
        const sourceURI = entryDoc.resolveSourceDescriptionURI('testAPI')!;
        const sourceDoc = (await registry.acquire(sourceURI)) as OpenAPIDocument;

        assert.deepEqual(Object.fromEntries(sourceDoc.operationIndex), {
          listPets: '/paths/~1pets/get',
          createPet: '/paths/~1pets/post',
          getPetById: '/paths/~1pets~1{petId}/get',
        });
      },
    );
  });
});
