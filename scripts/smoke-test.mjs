// The libraries and the CLI on the Node.js that runs this file, after `npm run build:es`
// and `npm run build:cjs`: for versions Mocha does not run on. Only `test` of node:test,
// as 18.0 has no `describe`, `it` or hooks.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(root, 'packages/cli/test/fixtures/commands');
const validDocument = path.join(fixtures, 'validate/arazzo-full-valid.yaml');
const major = Number.parseInt(process.versions.node, 10);

const usearazzo = (...args) =>
  new Promise((resolve) => {
    const bin = path.join(root, 'packages/cli/bin/usearazzo.mjs');
    execFile(process.execPath, [bin, ...args], (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });

// an API that answers every request alike and keeps what it was sent, and a directory
const withServer = async (run) => {
  const bodies = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    bodies.push(body);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ token: 't', name: 'Rex', status: 'available' }));
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-smoke-'));
  try {
    await run({ url: `http://127.0.0.1:${server.address().port}`, bodies, directory });
  } finally {
    server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
};

if (major < 18) {
  test('the CLI names the Node.js version it needs', async () => {
    const { code, stderr } = await usearazzo('validate', validDocument);

    assert.match(stderr, /usearazzo needs Node\.js 18 or newer/);
    assert.equal(code, 2);
  });
} else {
  const require = createRequire(import.meta.url);
  for (const entry of [
    'parser',
    'resolver',
    'validator',
    'runner',
    'runner/observability/logging',
    'runner/observability/stream',
    'runner/observability/opentelemetry',
    'runner/schema-validation/hyperjump',
  ]) {
    test(`@usearazzo/${entry} loads as an ES module and as CommonJS`, async () => {
      await import(`@usearazzo/${entry}`);
      require(`@usearazzo/${entry}`);
    });
  }

  test('validate passes a valid document', async () => {
    const { code, stdout, stderr } = await usearazzo('validate', validDocument);

    assert.match(stdout, /No problems found/);
    assert.equal(code, 0, stderr);
  });

  test('validate fails an invalid document', async () => {
    const { code, stdout } = await usearazzo(
      'validate',
      path.join(fixtures, 'validate/arazzo-full-invalid.yaml'),
    );

    assert.match(stdout, /error/);
    assert.equal(code, 1);
  });

  const adoptPet = path.join(fixtures, 'run-workflow/adopt-pet.arazzo.yaml');

  test('run-workflow completes with the inputs and signal of a JavaScript configuration', async () => {
    await withServer(async ({ url, bodies, directory }) => {
      const config = path.join(directory, 'usearazzo.config.mjs');
      const inputs = { username: 'u', password: 'p', petId: 7 };
      fs.writeFileSync(
        config,
        `const { signal } = new AbortController();
export default { runner: { execute: { signal, inputs: ${JSON.stringify(inputs)} } } };\n`,
      );

      const { code, stdout, stderr } = await usearazzo(
        ...['run-workflow', adoptPet, '-w', 'adoptPet', '--config', config, '--server', url],
      );

      assert.match(stdout, /adoptPet completed/, stderr);
      assert.equal(code, 0);
      assert.deepEqual(JSON.parse(bodies[0]), { username: 'u', password: 'p' });
    });
  });

  test('run-workflow stops at invalid inputs', async () => {
    const { code, stderr } = await usearazzo(
      ...['run-workflow', adoptPet, '-w', 'adoptPet', '--inputs', '{}'],
    );

    assert.match(stderr, /Missing required properties: username, password, and petId/);
    assert.equal(code, 2);
  });

  // swagger-client builds a part an Encoding Object applies to on File, which is no
  // global in Node.js 18
  test('run-workflow sends a multipart body with an encoded part', async () => {
    await withServer(async ({ url, bodies, directory }) => {
      const openapi = {
        openapi: '3.1.0',
        info: { title: 'Uploads', version: '1.0.0' },
        servers: [{ url }],
        paths: {
          '/uploads': {
            post: {
              operationId: 'upload',
              requestBody: {
                content: {
                  'multipart/form-data': {
                    schema: { type: 'object', properties: { pet: { type: 'object' } } },
                    encoding: { pet: { contentType: 'application/json' } },
                  },
                },
              },
              responses: { 200: { description: 'Uploaded' } },
            },
          },
        },
      };
      const step = {
        stepId: 'upload',
        operationId: 'upload',
        requestBody: { contentType: 'multipart/form-data', payload: { pet: { name: 'Rex' } } },
        successCriteria: [{ condition: '$statusCode == 200' }],
      };
      const arazzo = {
        arazzo: '1.0.1',
        info: { title: 'Upload', version: '1.0.0' },
        sourceDescriptions: [{ name: 'uploads', url: './openapi.json', type: 'openapi' }],
        workflows: [{ workflowId: 'upload', steps: [step] }],
      };
      const document = path.join(directory, 'arazzo.json');
      fs.writeFileSync(path.join(directory, 'openapi.json'), JSON.stringify(openapi));
      fs.writeFileSync(document, JSON.stringify(arazzo));

      const { code, stderr } = await usearazzo('run-workflow', document, '-w', 'upload');

      assert.equal(code, 0, stderr);
      assert.match(bodies[0], /name="pet"; filename="blob"\r\nContent-Type: application\/json/i);
      assert.match(bodies[0], /\{"name":"Rex"\}/);
    });
  });
}
