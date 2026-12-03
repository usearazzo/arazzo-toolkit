import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assert } from 'chai';

import {
  DocumentRegistry,
  ArazzoDocument,
  WorkflowExecutor,
  StepExecutor,
  OpenAPIOperationExecutor,
  type HTTPClient,
  type OpenAPIOperationRequest,
} from '../../src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.join(__dirname, '..', 'fixtures');
const entryPath = path.join(fixturesPath, 'workflow-input-defaults.arazzo.yaml');

/**
 * A canned response recipe the stub transport materializes into a fresh WHATWG
 * Response per call (a Response body is single-use, so each call needs its own).
 */
type CannedResponse = { status: number; statusText: string; body: unknown };

const okResponse: CannedResponse = { status: 200, statusText: 'OK', body: {} };
const serverErrorResponse: CannedResponse = {
  status: 500,
  statusText: 'Internal Server Error',
  body: {},
};

describe('WorkflowExecutor input defaults', function () {
  let registry: DocumentRegistry;
  let entry: ArazzoDocument;

  before(async function () {
    registry = new DocumentRegistry();
    entry = await registry.acquireEntryDocument(entryPath);
  });

  /**
   * Builds a workflow executor whose stub transport answers the nth request
   * with the nth of `responses`, repeating the last one, and records the sent
   * requests as `calls`.
   */
  const makeExecutor = (
    responses: readonly CannedResponse[] = [okResponse],
  ): { executor: WorkflowExecutor; calls: OpenAPIOperationRequest[] } => {
    const calls: OpenAPIOperationRequest[] = [];
    const httpClient: HTTPClient = async (request) => {
      const canned = responses[Math.min(calls.length, responses.length - 1)];
      calls.push(request);
      return new Response(JSON.stringify(canned.body), {
        status: canned.status,
        statusText: canned.statusText,
        headers: { 'content-type': 'application/json' },
      });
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
    });
    return { executor, calls };
  };

  context('given the workflow that is run', function () {
    specify('should fill in the default of an input that was not given', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('echoInputs');

      assert.strictEqual(result.outputs.status, 'available');
      assert.strictEqual(result.outputs.limit, 10);
    });

    specify('should keep an input that was given', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('echoInputs', {
        inputs: { status: 'sold', limit: 0 },
      });

      assert.strictEqual(result.outputs.status, 'sold');
      // a falsy value is still a given one.
      assert.strictEqual(result.outputs.limit, 0);
    });

    specify('should treat an explicit null as given', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('echoInputs', { inputs: { status: null } });

      assert.isNull(result.outputs.status);
    });

    specify('should treat an undefined value as not given', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('echoInputs', { inputs: { status: undefined } });

      assert.strictEqual(result.outputs.status, 'available');
    });

    specify('should leave an input without a default absent', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('echoInputs');

      assert.isUndefined(result.outputs.note);
    });

    specify('should not change the inputs object it was given', async function () {
      const { executor } = makeExecutor();
      const inputs = { note: 'mine' };

      await executor.execute('echoInputs', { inputs });

      assert.deepEqual(inputs, { note: 'mine' });
    });

    specify('should pass inputs through for a workflow without a schema', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('withoutSchema', { inputs: { anything: 1 } });

      assert.strictEqual(result.outputs.anything, 1);
    });
  });

  context('given the defaults a run reports', function () {
    specify('should report the defaults it filled in as inputDefaults', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('echoInputs', { inputs: { note: 'mine' } });

      // what was given is not reported, only what came from the document.
      assert.deepEqual(result.inputDefaults, { status: 'available', limit: 10 });
    });

    specify('should report no inputDefaults when every default was given', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('echoInputs', {
        inputs: { status: 'sold', limit: 1 },
      });

      assert.notProperty(result, 'inputDefaults');
    });

    specify('should report no inputDefaults for a workflow without defaults', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('withoutSchema', { inputs: { anything: 1 } });

      assert.notProperty(result, 'inputDefaults');
    });

    specify('should report a default filled into a given object under its name', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('nestedInputs', {
        inputs: { paging: { limit: 5 } },
      });

      assert.deepEqual(result.inputDefaults, {
        paging: { offset: 0 },
        filter: { status: 'available' },
      });
    });

    specify('should report the defaults of a called workflow on its own result', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('callsEcho');

      // callsEcho has no defaults of its own; the workflow it calls does, and
      // was given `limit`.
      assert.notProperty(result, 'inputDefaults');
      assert.deepEqual(result.steps[0].subWorkflows?.[0].inputDefaults, { status: 'available' });
    });

    specify('should report the defaults of a dependency and a transfer target', async function () {
      const { executor } = makeExecutor();

      const dependent = await executor.execute('dependsOnEcho');
      const transferred = await executor.execute('transfersToEcho');

      assert.deepEqual(dependent.dependencies?.[0].inputDefaults, {
        status: 'available',
        limit: 10,
      });
      assert.deepEqual(transferred.transferredTo?.inputDefaults, {
        status: 'available',
        limit: 10,
      });
    });
  });

  context('given a default behind a reference or allOf', function () {
    specify('should find a default behind a reference', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('referencedInputs');

      assert.strictEqual(result.outputs.limit, 50);
    });

    specify('should find defaults in a schema of an OpenAPI 3.1 document', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('openAPISchemaInputs');

      // through its allOf, and with its own default over the member's.
      assert.strictEqual(result.outputs.tenant, 'main');
      assert.strictEqual(result.outputs.status, 'available');
    });

    specify(
      'should not see defaults behind a reference with properties beside it',
      async function () {
        const { executor } = makeExecutor();

        const result = await executor.execute('referenceWithSiblings');

        // the normalizer lets the keyword beside the reference replace the one
        // behind it.
        assert.strictEqual(result.outputs.extra, 'beside');
        assert.isUndefined(result.outputs.limit);
      },
    );

    specify('should find defaults declared through allOf', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('allOfInputs');

      assert.strictEqual(result.outputs.fromMember, 'member');
      // a member that is itself a reference.
      assert.strictEqual(result.outputs.limit, 50);
      // an allOf inside the property's own schema.
      assert.strictEqual(result.outputs.viaPropertyAllOf, 'nested-member');
    });

    specify('should prefer an earlier allOf member, and the schema itself', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('allOfInputs');

      assert.strictEqual(result.outputs.overridden, 'first');
      assert.strictEqual(result.outputs.ownWins, 'own');
    });

    specify('should take a schema that is a member twice where it comes first', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('repeatedAllOfMember');

      // the wrapped schema's 50 comes before the 20 between its two places.
      assert.strictEqual(result.outputs.limit, 50);
    });

    specify('should not apply a default of the inputs schema itself', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('rootDefault');

      assert.isUndefined(result.outputs.limit);
    });
  });

  context('given a schema that refers to itself', function () {
    specify('should fill in defaults down to where the schema repeats', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('recursiveInputs', {
        inputs: { root: { child: { child: {} } } },
      });

      // the normalizer cuts a reference back into a schema it is already
      // inside, so nothing below that point is known to have a default.
      assert.deepEqual(result.outputs.tree, { label: 'node', child: { child: {} } });
    });
  });

  context('given a default beside a reference back into its schema', function () {
    specify('should not apply it', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('recursiveInputs', { inputs: { root: {} } });

      // `child` is declared as that reference with a default beside it; the
      // normalizer cuts the reference and its siblings together.
      assert.deepEqual(result.outputs.tree, { label: 'node' });
    });
  });

  context('given an object input', function () {
    specify('should fill in the missing members of an object that was given', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('nestedInputs', {
        inputs: { paging: { limit: 5 } },
      });

      assert.deepEqual(result.outputs.paging, { limit: 5, offset: 0 });
    });

    specify('should not change an object it was given', async function () {
      const { executor } = makeExecutor();
      const paging = { limit: 5 };

      await executor.execute('nestedInputs', { inputs: { paging } });

      assert.deepEqual(paging, { limit: 5 });
    });

    specify('should not create an object that was not given', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('nestedInputs');

      assert.isUndefined(result.outputs.paging);
    });

    specify('should use an object default as written', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('nestedInputs');

      // the default is the value; its own members' defaults do not rewrite it.
      assert.deepEqual(result.outputs.filter, { status: 'available' });
    });
  });

  context('given a default under a conditional keyword', function () {
    specify('should not apply a default from oneOf, anyOf or then', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('conditionalInputs', { inputs: { mode: 'fast' } });

      assert.strictEqual(result.outputs.mode, 'fast');
      assert.isUndefined(result.outputs.retries);
      assert.isUndefined(result.outputs.timeout);
    });

    specify('should not apply a default from else or not', async function () {
      const { executor } = makeExecutor();

      // `mode` is not "fast", so `else` is the branch that holds.
      const result = await executor.execute('conditionalInputs', { inputs: { mode: 'slow' } });

      assert.isUndefined(result.outputs.timeout);
      assert.isUndefined(result.outputs.never);
    });

    specify('should leave an input whose only defaults are in oneOf absent', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('conditionalInputs');

      assert.isUndefined(result.outputs.mode);
    });
  });

  context('given a workflow entered from another one', function () {
    specify('should fill in the defaults of a called workflow', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('callsEcho');

      assert.strictEqual(result.outputs.childStatus, 'available');
    });

    specify(
      'should keep the default when a mapped parameter resolves to nothing',
      async function () {
        const { executor } = makeExecutor();

        const result = await executor.execute('passesStatusOn');

        assert.strictEqual(result.outputs.childStatus, 'available');
      },
    );

    specify('should pass a mapped parameter that resolves to a value', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('passesStatusOn', { inputs: { status: 'sold' } });

      assert.strictEqual(result.outputs.childStatus, 'sold');
    });

    specify('should record the inputs a called workflow ran with', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('callsEcho');

      // the mapped input as passed, the other as its default.
      assert.strictEqual(result.outputs.recordedLimit, 25);
      assert.strictEqual(result.outputs.recordedStatus, 'available');
    });

    specify('should fill in the defaults of a dependsOn prerequisite', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('dependsOnEcho');

      assert.strictEqual(result.outputs.dependencyStatus, 'available');
      assert.strictEqual(result.outputs.recordedStatus, 'available');
    });

    specify('should keep a dependencyInputs entry over the default', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('dependsOnEcho', {
        dependencyInputs: { echoInputs: { status: 'pending' } },
      });

      assert.strictEqual(result.outputs.dependencyStatus, 'pending');
      assert.strictEqual(result.outputs.recordedStatus, 'pending');
    });

    specify('should fill in the defaults of a goto transfer target', async function () {
      const { executor } = makeExecutor();

      const result = await executor.execute('transfersToEcho');

      assert.strictEqual(result.status, 'transferred');
      assert.deepEqual(result.transferredTo?.outputs, {
        status: 'available',
        limit: 10,
        note: 'transferred',
      });
    });

    specify('should fill in the defaults of a retry reference', async function () {
      // the failing call, the reference's own step, then the call again.
      const { executor } = makeExecutor([serverErrorResponse, okResponse, okResponse]);

      const result = await executor.execute('retryReferencesEcho');

      assert.strictEqual(result.status, 'completed');
      assert.deepEqual(result.steps[0].retryReferences?.[0].subWorkflow?.outputs, {
        status: 'available',
        limit: 10,
        note: 'repair',
      });
      assert.strictEqual(result.outputs.recordedStatus, 'available');
      assert.strictEqual(result.outputs.recordedNote, 'repair');
    });

    specify(
      'should record the defaults a retry reference without parameters ran on',
      async function () {
        // the first call's step, the failing call, the reference's own step,
        // then the call again.
        const { executor } = makeExecutor([
          okResponse,
          serverErrorResponse,
          okResponse,
          okResponse,
        ]);

        const result = await executor.execute('retryReferenceAfterCall');

        // not the earlier call's "sold": inputs and outputs describe one run.
        assert.strictEqual(result.outputs.recordedStatus, 'available');
        assert.strictEqual(result.outputs.lastStatus, 'available');
      },
    );
  });
});
