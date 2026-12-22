import { assert } from 'chai';
import dedent from 'dedent';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { validate, DiagnosticSeverity, createTextDocument } from '../src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// the document is placed next to the fixtures, so that its source descriptions are parsed
const documentURI = pathToFileURL(path.join(__dirname, 'fixtures', 'rules.arazzo.yaml')).href;

const pets = '{ name: pets, type: openapi, url: ./petstore.openapi.json }';
const store = '{ name: store, type: openapi, url: ./petstore.openapi.json }';
const events = '{ name: events, type: asyncapi, url: ./pet-events.asyncapi.yaml }';

interface Rule {
  code: number;
  title: string;
  sources?: string[];
  // fields of the step under test, as YAML flow mapping entries
  invalid: string;
  valid: string;
}

const createDocument = ({ sources = [pets] }: Pick<Rule, 'sources'>, step: string) => dedent`
  arazzo: '1.1.0'
  info:
    title: Rules
    version: '1.0.0'
  sourceDescriptions: [${sources.join(', ')}]
  components:
    parameters:
      status: { name: status, in: query, value: sold }
    successActions:
      done: { name: done, type: end }
  workflows:
    - workflowId: main
      steps:
        - { stepId: tested, ${step} }
    - workflowId: other
      steps:
        - { stepId: elsewhere, workflowId: main }
`;

const validateStep = async (
  rule: Pick<Rule, 'sources'>,
  step: string,
  context?: Parameters<typeof validate>[1],
) => {
  const textDocument = createTextDocument(documentURI, createDocument(rule, step));
  const diagnostics = await validate(textDocument, context);
  return diagnostics.filter((d) => d.severity === DiagnosticSeverity.Error).map((d) => d.code);
};

// requires @speclynx/api-languageservice >= 3.1.0
const rules: Rule[] = [
  {
    code: 9050308,
    title: 'an unqualified operationId with several source descriptions',
    sources: [pets, store],
    invalid: 'operationId: addPet',
    valid: 'operationId: $sourceDescriptions.pets.addPet',
  },
  {
    code: 9050309,
    title: 'an operationPath that identifies no source description',
    invalid: `operationPath: './petstore.openapi.json#/paths/~1pet/post'`,
    valid: `operationPath: '{$sourceDescriptions.pets.url}#/paths/~1pet/post'`,
  },
  {
    code: 9050310,
    title: 'an operationId missing from its OpenAPI source description',
    invalid: 'operationId: missing',
    valid: 'operationId: addPet',
  },
  {
    code: 9050310,
    title: 'a qualified operationId missing from its OpenAPI source description',
    invalid: 'operationId: $sourceDescriptions.pets.missing',
    valid: 'operationId: $sourceDescriptions.pets.addPet',
  },
  {
    code: 9050310,
    title: 'an operationId missing from its AsyncAPI source description',
    sources: [events],
    invalid: 'operationId: missing, action: receive',
    valid: 'operationId: onPetAdopted, action: receive',
  },
  {
    code: 9050401,
    title: 'a requestBody in a step that targets a workflow',
    invalid: 'workflowId: other, requestBody: { payload: { name: Rex } }',
    valid: 'operationId: addPet, requestBody: { payload: { name: Rex } }',
  },
  {
    code: 9051102,
    title: 'a channelPath that identifies no source description',
    sources: [events],
    invalid: `channelPath: './pet-events.asyncapi.yaml#/channels/petAdopted', action: receive`,
    valid: `channelPath: '{$sourceDescriptions.events.url}#/channels/petAdopted', action: receive`,
  },
  {
    code: 9051402,
    title: 'an action in a step that targets an OpenAPI operation',
    invalid: 'operationId: addPet, action: send',
    valid: 'operationId: addPet',
  },
  {
    code: 9051403,
    title: 'a step without an action that targets an AsyncAPI operation',
    sources: [events],
    invalid: 'operationId: onPetAdopted',
    valid: 'operationId: onPetAdopted, action: receive',
  },
  {
    code: 9051403,
    title: 'a step without an action that targets an AsyncAPI channel',
    sources: [events],
    invalid: `channelPath: '{$sourceDescriptions.events.url}#/channels/petAdopted'`,
    valid: `channelPath: '{$sourceDescriptions.events.url}#/channels/petAdopted', action: receive`,
  },
  {
    code: 9051404,
    title: 'an action other than the one of the AsyncAPI operation',
    sources: [events],
    invalid: 'operationId: onPetAdopted, action: send',
    valid: 'operationId: onPetAdopted, action: receive',
  },
  {
    code: 9100103,
    title: 'a jsonpath condition that is not valid JSONPath',
    invalid:
      "operationId: addPet, successCriteria: [{ context: $response.body, type: jsonpath, condition: '$.pets[' }]",
    valid:
      "operationId: addPet, successCriteria: [{ context: $response.body, type: jsonpath, condition: '$.pets[0]' }]",
  },
  {
    code: 9140102,
    title: 'a Reusable Object reference to a missing component',
    invalid:
      'operationId: findPetsByStatus, parameters: [{ reference: $components.parameters.missing }]',
    valid:
      'operationId: findPetsByStatus, parameters: [{ reference: $components.parameters.status }]',
  },
  {
    code: 9140102,
    title: 'a Reusable Object reference to a component of another kind',
    invalid: 'operationId: addPet, onSuccess: [{ reference: $components.parameters.status }]',
    valid: 'operationId: addPet, onSuccess: [{ reference: $components.successActions.done }]',
  },
  {
    code: 9160100,
    title: 'a $steps expression that names a step of another workflow',
    invalid: 'operationId: addPet, requestBody: { payload: { id: $steps.elsewhere.outputs.id } }',
    valid: 'operationId: addPet, requestBody: { payload: { id: $steps.tested.outputs.id } }',
  },
  {
    code: 9160200,
    title: 'a $sourceDescriptions expression that names no source description',
    invalid: 'operationId: addPet, outputs: { url: $sourceDescriptions.missing.url }',
    valid: 'operationId: addPet, outputs: { url: $sourceDescriptions.pets.url }',
  },
  {
    code: 9160300,
    title: 'a $message expression in a step that targets an OpenAPI operation',
    invalid: 'operationId: addPet, outputs: { pet: $message.payload }',
    valid: 'operationId: addPet, outputs: { pet: $response.body }',
  },
];

describe('validation rules', function () {
  this.timeout(10000);

  for (const { code, title, invalid, valid, ...rule } of rules) {
    context(`given ${title}`, function () {
      specify(`should return error ${code}`, async function () {
        assert.deepEqual(await validateStep(rule, invalid), [code]);
      });

      specify('should return no errors once corrected', async function () {
        assert.deepEqual(await validateStep(rule, valid), []);
      });
    });
  }

  context('given an operationId and source descriptions that are not parsed', function () {
    specify('should not look the operationId up', async function () {
      const errors = await validateStep({}, 'operationId: missing', {
        parseContext: { arazzo: { sourceDescriptionsResolution: false } },
      });
      assert.deepEqual(errors, []);
    });
  });

  context('given an operationId and a source description that cannot be read', function () {
    specify('should not look the operationId up', async function () {
      const sources = ['{ name: pets, type: openapi, url: ./missing.openapi.json }'];
      assert.deepEqual(await validateStep({ sources }, 'operationId: missing'), []);
    });
  });
});
