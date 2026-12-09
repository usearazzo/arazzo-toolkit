import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assert } from 'chai';

import {
  DocumentRegistry,
  ArazzoDocument,
  WorkflowExecutor,
  StepExecutor,
  OpenAPIOperationExecutor,
  ExecutionError,
  InvalidInputsError,
  InvalidSchemaError,
  SchemaDialect,
  type HTTPClient,
  type OpenAPIOperationRequest,
  type SchemaValidator,
  type SchemaViolation,
} from '../../src/index.ts';
import { HyperjumpSchemaValidator } from '../../src/schema-validation/hyperjump/index.ts';
import { loadHyperjump, loadHyperjumpErrors } from '../schema-validation/hyperjump.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.join(__dirname, '..', 'fixtures');
const entryPath = path.join(fixturesPath, 'workflow-input-validation.arazzo.yaml');

/**
 * Runs a promise expected to reject and returns the ExecutionError it rejected
 * with, so a test can assert on its `reason` and `violations`.
 */
const captureError = async (promise: Promise<unknown>): Promise<ExecutionError> => {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  assert.instanceOf(caught, ExecutionError);
  return caught as ExecutionError;
};

/**
 * Runs a promise expected to reject because the inputs fail a schema, and
 * returns the InvalidInputsError it rejected with.
 */
const captureInvalidInputs = async (promise: Promise<unknown>): Promise<InvalidInputsError> => {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  assert.instanceOf(caught, InvalidInputsError);
  return caught as InvalidInputsError;
};

describe('WorkflowExecutor input validation', function () {
  let registry: DocumentRegistry;
  let entry: ArazzoDocument;
  let hyperjumpValidator: HyperjumpSchemaValidator;

  before(async function () {
    registry = new DocumentRegistry();
    entry = await registry.acquireEntryDocument(entryPath);
    hyperjumpValidator = new HyperjumpSchemaValidator(
      await loadHyperjump(),
      await loadHyperjumpErrors(),
    );
  });

  /**
   * Builds a workflow executor with the given validator (`null` for none, the
   * hyperjump one by default), whose stub transport answers the nth request
   * with the nth of `statuses`, repeating the last one, and records the sent
   * requests as `calls`.
   */
  const makeExecutor = (
    inputsValidator: SchemaValidator | null = hyperjumpValidator,
    statuses: readonly number[] = [200],
  ): { executor: WorkflowExecutor; calls: OpenAPIOperationRequest[] } => {
    const calls: OpenAPIOperationRequest[] = [];
    const httpClient: HTTPClient = async (request) => {
      const status = statuses[Math.min(calls.length, statuses.length - 1)];
      calls.push(request);
      return new Response('{}', { status, headers: { 'content-type': 'application/json' } });
    };
    const executor = new WorkflowExecutor({
      document: entry,
      registry,
      stepExecutor: new StepExecutor({
        document: entry,
        registry,
        operationExecutor: new OpenAPIOperationExecutor({ httpClient }),
      }),
      sleep: async () => {},
      inputsValidator: inputsValidator ?? undefined,
    });
    return { executor, calls };
  };

  /**
   * A validator that records what it is asked and answers with `violations`.
   */
  const recordingValidator = (
    violations: readonly SchemaViolation[] = [],
  ): {
    validator: SchemaValidator;
    asked: { schema: unknown; value: unknown; dialect: string }[];
  } => {
    const asked: { schema: unknown; value: unknown; dialect: string }[] = [];
    const validator: SchemaValidator = {
      async validate(schema, value, { dialect }) {
        asked.push({ schema, value, dialect });
        return violations;
      },
    };
    return { validator, asked };
  };

  context('given what the validator is asked', function () {
    specify(
      'should hand it the schema, the inputs with defaults, and the dialect',
      async function () {
        const { validator, asked } = recordingValidator();
        const { executor } = makeExecutor(validator);

        await executor.execute('requiresInputs', { inputs: { username: 'u' } });

        assert.lengthOf(asked, 1);
        assert.deepEqual(asked[0].value, { username: 'u', limit: 10 });
        assert.strictEqual(asked[0].dialect, SchemaDialect.JSONSchema202012);
        // a plain value, not an element
        assert.deepEqual((asked[0].schema as { required: string[] }).required, ['username']);
      },
    );

    specify('should not ask it about a workflow without an inputs schema', async function () {
      const { validator, asked } = recordingValidator();
      const { executor } = makeExecutor(validator);

      const result = await executor.execute('withoutSchema', { inputs: { anything: 1 } });

      assert.strictEqual(result.status, 'completed');
      assert.lengthOf(asked, 0);
    });

    specify('should not ask it when the run opts out', async function () {
      const { validator, asked } = recordingValidator();
      const { executor } = makeExecutor(validator);

      await executor.execute('requiresInputs', { validateInputs: false });

      assert.lengthOf(asked, 0);
    });

    specify('should not hand it the inputs that were not given', async function () {
      const { validator, asked } = recordingValidator();
      const { executor } = makeExecutor(validator);

      await executor.execute('requiresInputs', {
        inputs: { username: 'u', paging: { offset: undefined }, nickname: undefined },
      });

      // an input that resolves to nothing is not there to be validated
      assert.deepEqual(asked[0].value, { username: 'u', paging: {}, limit: 10 });
    });

    specify('should hand it the JSON form of inputs that are not JSON', async function () {
      const { validator, asked } = recordingValidator();
      const { executor } = makeExecutor(validator);

      await executor.execute('takesDateAndFile', {
        inputs: {
          takenAt: new Date(0),
          avatar: new Blob(['x']),
          bytes: new Uint8Array(2),
          buffer: new ArrayBuffer(2),
          nested: [{ when: new Date(0) }],
        },
      });

      assert.deepEqual(asked[0].value, {
        takenAt: '1970-01-01T00:00:00.000Z',
        avatar: '[binary]',
        bytes: '[binary]',
        buffer: '[binary]',
        nested: [{ when: '1970-01-01T00:00:00.000Z' }],
      });
    });

    specify('should hand it what JSON.stringify would write for anything else', async function () {
      const { validator, asked } = recordingValidator();
      const { executor } = makeExecutor(validator);
      class Point {
        x = 1;
      }

      await executor.execute('takesDateAndFile', {
        inputs: {
          tags: ['a', undefined, (): void => {}],
          set: new Set(['a']),
          point: new Point(),
          callback: (): void => {},
        },
      });

      assert.deepEqual(asked[0].value, { tags: ['a', null, null], set: {}, point: { x: 1 } });
    });

    specify('should ask it once for every workflow the run enters', async function () {
      const { validator, asked } = recordingValidator();
      const { executor } = makeExecutor(validator);

      await executor.execute('dependsOnRequiresInputs', {
        dependencyInputs: { requiresInputs: { username: 'u' } },
      });

      // the prerequisite has a schema; the workflow that depends on it has none
      assert.lengthOf(asked, 1);
      assert.deepEqual(asked[0].value, { username: 'u', limit: 10 });
    });
  });

  context('given inputs that fail the schema', function () {
    specify('should throw invalid-inputs before any request', async function () {
      const { executor, calls } = makeExecutor();

      const error = await captureInvalidInputs(executor.execute('requiresInputs'));
      assert.strictEqual(error.workflowId, 'requiresInputs');
      assert.lengthOf(calls, 0);
    });

    specify('should carry every violation', async function () {
      const { executor } = makeExecutor();

      const error = await captureInvalidInputs(
        executor.execute('requiresInputs', { inputs: { limit: 'many', paging: { offset: -1 } } }),
      );

      assert.deepEqual(
        error.violations.map(({ instanceLocation, message }) => [instanceLocation, message]),
        [
          ['', 'Missing required property: username'],
          ['/limit', 'Expected an integer'],
          ['/paging/offset', 'Expected a number greater than or equal to 0'],
        ],
      );
      assert.match(error.message, /Missing required property: username/);
    });

    specify('should throw for a default that fails its own schema', async function () {
      const { executor, calls } = makeExecutor();

      const error = await captureInvalidInputs(executor.execute('defaultFailsSchema'));
      assert.deepEqual(error.violations[0].instanceLocation, '/limit');
      assert.lengthOf(calls, 0);
    });

    specify('should run when the inputs pass', async function () {
      const { executor, calls } = makeExecutor();

      const result = await executor.execute('requiresInputs', { inputs: { username: 'u' } });

      assert.strictEqual(result.status, 'completed');
      assert.deepEqual(result.outputs, { username: 'u', limit: 10 });
      assert.lengthOf(calls, 1);
    });

    specify(
      'should run failing inputs when the run opts out, defaults included',
      async function () {
        const { executor } = makeExecutor();

        const result = await executor.execute('requiresInputs', { validateInputs: false });

        assert.strictEqual(result.status, 'completed');
        assert.strictEqual(result.outputs.limit, 10);
      },
    );

    specify('should run failing inputs on an executor without a validator', async function () {
      const { executor } = makeExecutor(null);

      const result = await executor.execute('requiresInputs');

      assert.strictEqual(result.status, 'completed');
    });
  });

  context('given inputs that are not JSON', function () {
    specify('should validate a date and a file against a string schema', async function () {
      const { executor } = makeExecutor();
      const takenAt = new Date(0);
      const avatar = new Blob(['x']);

      const result = await executor.execute('takesDateAndFile', {
        inputs: { takenAt, avatar },
      });

      assert.strictEqual(result.status, 'completed');
      // the workflow runs with the inputs as they were given
      assert.strictEqual(result.outputs.takenAt, takenAt);
      assert.strictEqual(result.outputs.avatar, avatar);
    });

    specify('should still report one that is missing', async function () {
      const { executor } = makeExecutor();

      const error = await captureInvalidInputs(
        executor.execute('takesDateAndFile', { inputs: { takenAt: new Date(0) } }),
      );
      assert.match(error.message, /Missing required property: avatar/);
    });
  });

  context('given an optional input that is passed on', function () {
    specify('should run when the caller did not give it', async function () {
      const { executor } = makeExecutor();

      // the step maps `limit: $inputs.limit`, which resolves to nothing
      const result = await executor.execute('passesLimitOn', { inputs: { username: 'u' } });

      assert.strictEqual(result.status, 'completed');
    });

    specify('should validate it when the caller gave it', async function () {
      const { executor } = makeExecutor();

      const error = await captureInvalidInputs(
        executor.execute('passesLimitOn', { inputs: { username: 'u', limit: 'many' } }),
      );

      // the workflow that was called, with the value the step passed on
      assert.strictEqual(error.workflowId, 'requiresInputs');
      assert.deepEqual(
        error.violations.map(({ instanceLocation, message }) => [instanceLocation, message]),
        [['/limit', 'Expected an integer']],
      );
    });
  });

  context('given a validator that fails by itself', function () {
    specify('should reject with what the validator rejected with', async function () {
      const failure = new Error('the engine is not installed');
      const failing: SchemaValidator = {
        async validate() {
          throw failure;
        },
      };
      const { executor, calls } = makeExecutor(failing);

      const error: unknown = await executor
        .execute('requiresInputs', { inputs: { username: 'u' } })
        .catch((thrown: unknown) => thrown);

      // not the schema's fault, so not reported as one
      assert.strictEqual(error, failure);
      assert.lengthOf(calls, 0);
    });

    specify('should throw invalid-inputs-schema for an InvalidSchemaError', async function () {
      const cause = new InvalidSchemaError('The schema cannot be used to validate');
      const rejecting: SchemaValidator = {
        async validate() {
          throw cause;
        },
      };
      const { executor } = makeExecutor(rejecting);

      const error = await captureError(
        executor.execute('requiresInputs', { inputs: { username: 'u' } }),
      );

      assert.strictEqual(error.reason, 'invalid-inputs-schema');
      assert.strictEqual(error.cause, cause);
    });
  });

  context('given an inputs schema that cannot be used', function () {
    specify(
      'should throw invalid-inputs-schema with the validator error as cause',
      async function () {
        const { executor, calls } = makeExecutor();

        const error = await captureError(executor.execute('brokenSchema'));

        assert.strictEqual(error.reason, 'invalid-inputs-schema');
        assert.strictEqual(error.workflowId, 'brokenSchema');
        assert.instanceOf(error.cause, InvalidSchemaError);
        assert.lengthOf(calls, 0);
      },
    );

    specify('should run it when the run opts out', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('brokenSchema', { validateInputs: false });

      assert.strictEqual(result.status, 'completed');
    });
  });

  context('given a workflow entered from another one', function () {
    specify('should throw for a called workflow, naming it', async function () {
      const { executor, calls } = makeExecutor();

      const error = await captureInvalidInputs(executor.execute('callsWithoutRequired'));
      assert.strictEqual(error.workflowId, 'requiresInputs');
      assert.lengthOf(calls, 0);
    });

    specify(
      'should throw when the called workflow is entered, after earlier steps',
      async function () {
        const { executor, calls } = makeExecutor();

        const error = await captureInvalidInputs(executor.execute('callsWithoutRequiredAfterStep'));

        assert.strictEqual(error.workflowId, 'requiresInputs');
        // the values a step passes are only known when the run reaches it.
        assert.lengthOf(calls, 1);
      },
    );

    specify('should throw for a dependsOn prerequisite', async function () {
      const { executor, calls } = makeExecutor();

      const error = await captureInvalidInputs(executor.execute('dependsOnRequiresInputs'));
      assert.strictEqual(error.workflowId, 'requiresInputs');
      assert.lengthOf(calls, 0);
    });

    specify('should throw for a goto transfer target', async function () {
      const { executor, calls } = makeExecutor();

      const error = await captureInvalidInputs(executor.execute('transfersWithWrongType'));
      assert.deepEqual(
        error.violations.map(({ instanceLocation, message }) => [instanceLocation, message]),
        [['/username', 'Expected a string']],
      );
      assert.lengthOf(calls, 1);
    });

    specify('should throw for a retry reference', async function () {
      const { executor, calls } = makeExecutor(hyperjumpValidator, [500, 200]);

      const error = await captureInvalidInputs(executor.execute('retryReferenceWithoutRequired'));
      assert.strictEqual(error.workflowId, 'requiresInputs');
      assert.lengthOf(calls, 1);
    });
  });

  context('given an inputs schema with references', function () {
    specify('should require what is required beside a reference and behind it', async function () {
      const { executor } = makeExecutor();

      const error = await captureInvalidInputs(
        executor.execute('siblingsBesideReference', { inputs: { extra: 'x' } }),
      );

      assert.deepEqual(
        error.violations.map(({ instanceLocation, message }) => [instanceLocation, message]),
        [['', 'Missing required property: limit']],
      );
    });

    specify(
      'should use a schema of an OpenAPI 3.1 document that has references',
      async function () {
        const { executor } = makeExecutor();

        const result = await executor.execute('openAPI31Inputs', { inputs: { tenant: 'main' } });
        // `tenant` is a string through a reference within the OpenAPI document
        const error = await captureInvalidInputs(
          executor.execute('openAPI31Inputs', { inputs: { tenant: 42 } }),
        );

        assert.strictEqual(result.status, 'completed');
        assert.deepEqual(
          error.violations.map(({ instanceLocation, message }) => [instanceLocation, message]),
          [['/tenant', 'Expected a string']],
        );
      },
    );
  });

  // how an inputs schema is dereferenced today leaves gaps
  // (usearazzo/arazzo-toolkit#406); each is pinned as it behaves now.
  context('given the limits of a dereferenced inputs schema', function () {
    specify('should not check below a reference back into its own schema', async function () {
      const { executor } = makeExecutor();

      // `label` is a string, also one level down
      const result = await executor.execute('circularInputs', {
        inputs: { label: 'root', child: { label: 42 } },
      });

      assert.strictEqual(result.status, 'completed');
    });

    specify('should check above a reference back into its own schema', async function () {
      const { executor } = makeExecutor();

      const error = await captureInvalidInputs(
        executor.execute('circularInputs', { inputs: { label: 42 } }),
      );

      assert.deepEqual(
        error.violations.map(({ instanceLocation, message }) => [instanceLocation, message]),
        [['/label', 'Expected a string']],
      );
    });

    specify(
      'should read a schema of an OpenAPI 3.0 document as JSON Schema 2020-12',
      async function () {
        const { executor } = makeExecutor();

        // `nullable: true` in the OpenAPI 3.0 schema allows null there
        const error = await captureInvalidInputs(
          executor.execute('openAPI30Inputs', { inputs: { note: null } }),
        );
        assert.strictEqual(error.violations[0].message, 'Expected a string');
      },
    );
  });
});
