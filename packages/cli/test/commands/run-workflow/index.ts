import { expect } from 'chai';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(__dirname, '..', '..', '..', 'bin', 'usearazzo.mjs');
const fixtures = path.resolve(__dirname, '..', '..', 'fixtures', 'commands', 'run-workflow');
const document = path.join(fixtures, 'adopt-pet.arazzo.yaml');

// force NO_COLOR so the stylish output is deterministic; see validate's tests
const baseEnv = { ...process.env };
delete baseEnv.FORCE_COLOR;
delete baseEnv.NO_COLOR;
const env = { ...baseEnv, NO_COLOR: '1' };

const inputs = { username: 'alice', password: 'secret', petId: 1 };
const inline = (value: Record<string, unknown>): string => JSON.stringify(value);
// durations vary from run to run
const withoutDurations = (stdout: string): string => stdout.replace(/\(\d+ ms\)/g, '(N ms)');

interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
}

// a small pet store: a login that returns a token, and a pet lookup that needs it.
// Pet 1 is available, every other pet is sold.
const requests: RecordedRequest[] = [];
const petstore: http.RequestListener = (req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
    const json = (status: number, value: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.method === 'POST' && req.url === '/api/login') {
      const { password } = JSON.parse(body || '{}');
      json(password === 'secret' ? 200 : 401, password === 'secret' ? { token: 'tok-123' } : {});
      return;
    }
    const pet = /^\/api\/pets\/(\w+)$/.exec(req.url ?? '');
    if (req.method === 'GET' && pet) {
      if (req.headers.authorization !== 'tok-123') {
        json(401, {});
        return;
      }
      json(
        200,
        pet[1] === '1' ? { name: 'Rex', status: 'available' } : { name: 'Tom', status: 'sold' },
      );
      return;
    }
    json(404, {});
  });
};

describe('usearazzo run-workflow', function () {
  let server: http.Server;
  let api: string;
  // every run gets an empty working directory by default, so a configuration file
  // lying around in the package directory can never leak into a test
  let emptyCwd: string;

  const run = (args: string[], cwd = emptyCwd): Promise<RunResult> =>
    new Promise((resolve) => {
      execFile('node', [bin, 'run-workflow', ...args], { env, cwd }, (error, stdout, stderr) => {
        resolve({ stdout, stderr, code: error ? (error.code as number) : 0 });
      });
    });

  const withTmpDir = async (body: (dir: string) => Promise<void>): Promise<void> => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-'));
    try {
      await body(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  before(async function () {
    emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-cwd-'));
    server = http.createServer(petstore);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });

  after(async function () {
    fs.rmSync(emptyCwd, { recursive: true, force: true });
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  beforeEach(function () {
    requests.length = 0;
  });

  describe('stylish output', function () {
    it('should report each step and its criteria, and exit 0 for a completed run', async function () {
      const { stdout, stderr, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline(inputs),
      ]);
      expect(code).to.equal(0);
      expect(stderr).to.equal('');
      const lines = withoutDurations(stdout).split('\n');
      expect(lines.slice(0, 7)).to.deep.equal([
        `adoptPet ${document}`,
        `  ✔ login  POST ${api}/login  (N ms)`,
        '      ✔ $statusCode == 200',
        `  ✔ getPet  GET ${api}/pets/1  (N ms)`,
        '      ✔ $statusCode == 200',
        "      ✔ $response.body#/status == 'available'",
        '',
      ]);
      expect(lines[7]).to.equal('✔ completed  2 passed, 0 failed, 2 steps  (N ms)');
      expect(lines.slice(8)).to.deep.equal(['Outputs: petName, token', '']);
      // stdout is a pipe here, which never shows the banner
      expect(stdout).to.not.include('██╗');
    });

    it('should show the unmet criterion and exit 1 for a failed run', async function () {
      const { stdout, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline({ ...inputs, petId: 2 }),
      ]);
      expect(code).to.equal(1);
      expect(stdout).to.match(/ {2}✖ getPet {2}GET \S+\/pets\/2 {2}\(\d+ ms\)\n/);
      expect(stdout).to.include(
        `      ✖ $response.body#/status == 'available'  ($response.body#/status = "sold")\n`,
      );
      expect(stdout).to.match(/\n✖ failed {2}1 passed, 1 failed, 2 steps {2}\(\d+ ms\)\n/);
    });

    it('should print Outputs: none when the run fails before any output is set', async function () {
      const { stdout, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline({ ...inputs, password: 'wrong' }),
      ]);
      expect(code).to.equal(1);
      expect(stdout).to.match(
        /\n✖ failed {2}0 passed, 1 failed, 1 step {2}\(\d+ ms\)\nOutputs: none\n$/,
      );
    });
  });

  describe('--json option', function () {
    it('should write the result as one JSON document', async function () {
      const { stdout, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline(inputs),
        '--json',
      ]);
      expect(code).to.equal(0);
      const result = JSON.parse(stdout);
      expect(result).to.include({ workflowId: 'adoptPet', status: 'completed' });
      // masked as the stylish output masks it
      expect(result.outputs).to.deep.equal({ petName: 'Rex', token: 'REDACTED' });
      expect(stdout).to.not.include('tok-123');
      expect(Object.keys(result)).to.have.members([
        'workflowId',
        'steps',
        'durationMs',
        'outputs',
        'status',
        'settledStatus',
      ]);
      expect(result.steps.map((step: { stepId: string }) => step.stepId)).to.deep.equal([
        'login',
        'getPet',
      ]);
    });

    it('should write the failed result with --format json and exit 1', async function () {
      const { stdout, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline({ ...inputs, petId: 2 }),
        '--format',
        'json',
      ]);
      expect(code).to.equal(1);
      expect(JSON.parse(stdout)).to.include({ status: 'failed', settledStatus: 'failed' });
    });
  });

  describe('--verbose option', function () {
    // the HTTP exchange of a step, without the response headers the server adds
    // on its own (date, connection, ...), which vary by run and Node.js version
    const exchange = (stdout: string, stepId: string): string[] => {
      const lines = withoutDurations(stdout).split('\n');
      const start = lines.findIndex((line) => line.startsWith(`  ✔ ${stepId}  `));
      const end = lines.findIndex((line, index) => index > start && /^ {0,2}\S/.test(line));
      return lines
        .slice(start, end === -1 ? undefined : end)
        .filter((line) => !/^ {6}(connection|date|keep-alive|transfer-encoding):/.test(line));
    };

    it('should show each request and response, then the criteria, with credentials masked', async function () {
      const { stdout, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline(inputs),
        '--verbose',
      ]);
      expect(code).to.equal(0);
      expect(exchange(stdout, 'login')).to.deep.equal([
        `  ✔ login  POST ${api}/login  (N ms)`,
        '',
        `      POST ${api}/login`,
        '      Content-Type: application/json',
        '      accept: application/json',
        '',
        '      {',
        '        "username": "alice",',
        '        "password": "REDACTED"',
        '      }',
        '',
        '      200 OK',
        '      content-type: application/json',
        '',
        '      {',
        '        "token": "REDACTED"',
        '      }',
        '',
        '      ✔ $statusCode == 200',
        '',
      ]);
      expect(exchange(stdout, 'getPet')).to.deep.equal([
        `  ✔ getPet  GET ${api}/pets/1  (N ms)`,
        '',
        `      GET ${api}/pets/1`,
        '      accept: application/json',
        '      Authorization: REDACTED',
        '',
        '      200 OK',
        '      content-type: application/json',
        '',
        '      {',
        '        "name": "Rex",',
        '        "status": "available"',
        '      }',
        '',
        '      ✔ $statusCode == 200',
        "      ✔ $response.body#/status == 'available'",
        '',
      ]);
      expect(stdout).to.include(
        "      ✔ $response.body#/status == 'available'\n\n✔ completed  2 passed",
      );
      expect(stdout).to.include('Outputs:\n  petName: Rex\n  token: REDACTED\n');
      expect(stdout).to.not.include('tok-123');
      expect(stdout).to.not.include('secret');
    });

    it('should leave out the outputs that were never set', async function () {
      const { stdout, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline({ ...inputs, password: 'wrong' }),
        '--verbose',
      ]);
      expect(code).to.equal(1);
      expect(stdout).to.include('      401 Unauthorized\n');
      const summary = stdout.slice(stdout.lastIndexOf('✖ failed'));
      expect(summary).to.match(
        /^✖ failed {2}0 passed, 1 failed, 1 step {2}\(\d+ ms\)\nOutputs: none\n$/,
      );
      expect(summary).to.not.include('undefined');
      expect(summary).to.not.include('REDACTED');
    });

    it('should colour the step and status lines when colour is forced', async function () {
      const stdout = await new Promise<string>((resolve) => {
        execFile(
          'node',
          [
            bin,
            'run-workflow',
            document,
            '-w',
            'adoptPet',
            '--server',
            api,
            '--inputs',
            inline(inputs),
            '--verbose',
          ],
          { env: { ...baseEnv, FORCE_COLOR: '1' }, cwd: emptyCwd },
          (_error, out) => resolve(out),
        );
      });
      // eslint-disable-next-line no-control-regex
      const ansi = /\u001b\[\d+m/;
      const lines = stdout.split('\n');
      const stepLine = lines.find((line) => line.includes('login') && line.includes('ms)'));
      const statusLine = lines.find((line) => /^ {6}\S*200 OK\S*$/.test(line));
      expect(stepLine).to.match(ansi);
      expect(statusLine).to.match(ansi);
    });

    it('should not colour anything with NO_COLOR or --no-color, even under FORCE_COLOR', async function () {
      const colourful = (extraEnv: Record<string, string>, extraArgs: string[]): Promise<string> =>
        new Promise((resolve) => {
          execFile(
            'node',
            [
              bin,
              'run-workflow',
              document,
              '-w',
              'adoptPet',
              '--server',
              api,
              '--inputs',
              inline(inputs),
              '--verbose',
              ...extraArgs,
            ],
            { env: { ...baseEnv, FORCE_COLOR: '1', ...extraEnv }, cwd: emptyCwd },
            (_error, out) => resolve(out),
          );
        });
      const escape = String.fromCharCode(27);
      expect(await colourful({}, [])).to.include(escape);
      for (const out of [
        await colourful({ NO_COLOR: '1' }, []),
        await colourful({}, ['--no-color']),
      ]) {
        expect(out).to.include('✔ completed');
        expect(out).to.not.include(escape);
      }
    });

    for (const format of [['--json'], ['--format', 'json']]) {
      it(`should fail with exit code 2 together with ${format.join(' ')}`, async function () {
        const { stdout, stderr, code } = await run([
          document,
          '--workflow-id',
          'adoptPet',
          '--server',
          api,
          '--inputs',
          inline(inputs),
          '--verbose',
          ...format,
        ]);
        expect(code).to.equal(2);
        expect(stdout).to.equal('');
        expect(stderr).to.equal('Error: --verbose applies to --format stylish\n');
        expect(requests).to.be.empty;
      });
    }
  });

  describe('--inputs option', function () {
    it('should read the inputs from a YAML file', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, 'inputs.yaml'),
          'username: alice\npassword: secret\npetId: 1\n',
        );
        const { code } = await run(
          [document, '-w', 'adoptPet', '--server', api, '--inputs', 'inputs.yaml'],
          dir,
        );
        expect(code).to.equal(0);
      });
    });

    it('should read the inputs from a JSON file', async function () {
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'inputs.json');
        fs.writeFileSync(file, inline(inputs));
        const { code } = await run([document, '-w', 'adoptPet', '--server', api, '--inputs', file]);
        expect(code).to.equal(0);
      });
    });

    it('should read a file whose name starts with "{" given as ./{name}', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '{inputs}.json'), inline(inputs));
        const { code } = await run(
          [document, '-w', 'adoptPet', '--server', api, '--inputs', './{inputs}.json'],
          dir,
        );
        expect(code).to.equal(0);
      });
    });

    it('should fail with exit code 2 when given twice', async function () {
      const { stderr, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--inputs',
        inline(inputs),
        '--inputs',
        inline(inputs),
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.include("option '--inputs <file|json>' argument");
      expect(stderr).to.include('can be given only once');
    });

    it('should fail for invalid JSON and say how to name a file starting with "{"', async function () {
      const { stderr, code } = await run([document, '-w', 'adoptPet', '--inputs', '{"petId": 7']);
      expect(code).to.equal(2);
      expect(stderr).to.match(/^Error: --inputs is not valid JSON: /);
      expect(stderr).to.include('a file whose name starts with "{" is given as ./{name}');
      expect(requests).to.be.empty;
    });

    it('should fail for a missing file', async function () {
      const { stderr, code } = await run([document, '-w', 'adoptPet', '--inputs', 'missing.yaml']);
      expect(code).to.equal(2);
      expect(stderr).to.include(
        `Error: failed to read inputs file ${path.join(emptyCwd, 'missing.yaml')}`,
      );
      expect(stderr).to.include('ENOENT');
    });

    it('should fail for a file that does not hold a mapping', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, 'inputs.yaml'), '- alice\n');
        const { stderr, code } = await run(
          [document, '-w', 'adoptPet', '--inputs', 'inputs.yaml'],
          dir,
        );
        expect(code).to.equal(2);
        expect(stderr).to.include('expected a mapping');
      });
    });
  });

  describe('input validation', function () {
    it('should stop before the first request when the inputs fail the schema', async function () {
      const { stdout, stderr, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline({ username: 'alice', password: 'secret', petId: '1' }),
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.match(/^Error: the inputs of workflow "adoptPet" fail its "inputs" schema/);
      expect(stderr).to.include('\n  /petId  Expected an integer\n');
      expect(stdout).to.not.include('login');
      expect(requests).to.be.empty;
    });

    it('should print one line per violation, with its location', async function () {
      const { stderr, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--inputs',
        '{"petId": "1", "username": 5}',
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.equal(
        'Error: the inputs of workflow "adoptPet" fail its "inputs" schema\n' +
          '  (inputs)  Missing required property: password\n' +
          '  /petId  Expected an integer\n' +
          '  /username  Expected a string\n',
      );
    });

    it('should not validate the inputs with --no-validate-inputs', async function () {
      const { code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline({ username: 'alice', password: 'secret', petId: '1' }),
        '--no-validate-inputs',
      ]);
      expect(code).to.equal(0);
      expect(requests).to.have.lengthOf(2);
    });

    it('should not validate the inputs when the configuration turns it off', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.yaml'),
          'runner:\n  execute:\n    validateInputs: false\n',
        );
        const { code } = await run(
          [
            document,
            '--workflow-id',
            'adoptPet',
            '--server',
            api,
            '--inputs',
            inline({ username: 'alice', password: 'secret', petId: '1' }),
          ],
          dir,
        );
        expect(code).to.equal(0);
      });
    });
  });

  describe('--server option', function () {
    it('should set the server of a source description by name', async function () {
      const { code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        `petstore=${api}`,
        '--inputs',
        inline(inputs),
      ]);
      expect(code).to.equal(0);
    });

    it('should let a named server win over a bare one', async function () {
      const { code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        `petstore=${api}`,
        '--server',
        'http://127.0.0.1:1/api',
        '--inputs',
        inline(inputs),
      ]);
      expect(code).to.equal(0);
    });

    it('should fail with exit code 2 for a name that is no source description', async function () {
      const { stderr, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        `petshop=${api}`,
        '--inputs',
        inline(inputs),
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.include('"petshop" names no source description');
      expect(requests).to.be.empty;
    });

    it('should fail with exit code 2 for a source description given twice', async function () {
      const { stderr, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        `petstore=${api}`,
        '--server',
        `petstore=${api}`,
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.include('source description "petstore" is given more than once');
    });
  });

  describe('configuration file', function () {
    it('should lay --inputs over the inputs and use the server of the configuration', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.json'),
          JSON.stringify({
            runner: {
              execute: {
                inputs: { ...inputs, petId: 2 },
                executeOptions: { petstore: { server: api } },
              },
            },
          }),
        );
        const { code } = await run([document, '-w', 'adoptPet', '--inputs', '{"petId": 1}'], dir);
        expect(code).to.equal(0);
        expect(requests.map((request) => request.url)).to.deep.equal(['/api/login', '/api/pets/1']);
      });
    });

    it('should let --server override the server and keep the credentials', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.json'),
          JSON.stringify({
            runner: {
              execute: {
                executeOptions: {
                  petstore: {
                    server: 'http://127.0.0.1:1/api',
                    securities: { authorized: { apiKey: 'key-1' } },
                  },
                },
              },
            },
          }),
        );
        const { code } = await run(
          [document, '-w', 'adoptPet', '--server', api, '--inputs', inline(inputs)],
          dir,
        );
        expect(code).to.equal(0);
        expect(requests.map((request) => request.headers['x-api-key'])).to.deep.equal([
          'key-1',
          'key-1',
        ]);
      });
    });

    it('should hand the observer of a JavaScript configuration every event', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, 'usearazzo.config.mjs'),
          'export default { runner: { load: { observer: (event) => {\n' +
            "  if (event.type === 'step:settled') process.stderr.write(`seen ${event.stepId}\\n`);\n" +
            '} } } };\n',
        );
        const { stdout, stderr, code } = await run(
          [document, '-w', 'adoptPet', '--server', api, '--inputs', inline(inputs)],
          dir,
        );
        expect(code).to.equal(0);
        expect(stderr).to.equal('seen login\nseen getPet\n');
        expect(stdout).to.include('✔ completed');
      });
    });

    it('should fail with exit code 2 for an unknown key under runner', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.yaml'), 'runner:\n  lod: {}\n');
        const { stderr, code } = await run([document, '-w', 'adoptPet'], dir);
        expect(code).to.equal(2);
        expect(stderr).to.equal(
          `Error: invalid configuration file ${path.join(dir, '.usearazzo.yaml')}: unknown key 'runner.lod'\n`,
        );
      });
    });

    it('should fail with exit code 2 when runner.execute is not a mapping', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.yaml'), 'runner:\n  execute: true\n');
        const { stderr, code } = await run([document, '-w', 'adoptPet'], dir);
        expect(code).to.equal(2);
        expect(stderr).to.include("'runner.execute' must be a mapping");
      });
    });
  });

  describe('errors', function () {
    it('should fail with exit code 2 for an unknown workflow id', async function () {
      const { stderr, code } = await run([document, '-w', 'adoptCat', '--server', api]);
      expect(code).to.equal(2);
      expect(stderr).to.equal(
        `Error: workflow "adoptCat" not found in Arazzo document at "${document}"\n` +
          'Workflows in the document: adoptPet\n',
      );
      expect(requests).to.be.empty;
    });

    it('should fail with exit code 2 and list the workflows without --workflow-id', async function () {
      const { stdout, stderr, code } = await run([document, '--server', api]);
      expect(code).to.equal(2);
      expect(stdout).to.equal('');
      expect(stderr).to.equal(
        'Error: a workflow id is required: give it with --workflow-id\n' +
          'Workflows in the document: adoptPet\n',
      );
      expect(requests).to.be.empty;
    });

    it('should fail with exit code 2 for --workflow-id given twice', async function () {
      const { stderr, code } = await run([document, '-w', 'adoptPet', '--workflow-id', 'other']);
      expect(code).to.equal(2);
      expect(stderr).to.include("option '-w, --workflow-id <id>' argument");
      expect(stderr).to.include('can be given only once');
    });

    it('should fail with exit code 2 for a document that does not exist', async function () {
      const { stdout, stderr, code } = await run([
        path.join(fixtures, 'missing.yaml'),
        '-w',
        'adoptPet',
      ]);
      expect(code).to.equal(2);
      expect(stdout).to.equal('');
      expect(stderr).to.match(/^Error: /);
      expect(stderr).to.include('ENOENT');
    });

    it('should fail with exit code 2 for a missing argument', async function () {
      const { stderr, code } = await run([]);
      expect(code).to.equal(2);
      expect(stderr).to.include("missing required argument 'document'");
    });

    it('should fail with exit code 2 for an unknown option', async function () {
      const { stderr, code } = await run([document, '-w', 'adoptPet', '--security', 'x']);
      expect(code).to.equal(2);
      expect(stderr).to.include('unknown option');
    });

    it('should exit 0 for --help', async function () {
      const { stdout, code } = await run(['--help']);
      expect(code).to.equal(0);
      expect(stdout).to.include('Usage: usearazzo run-workflow [options] <document>');
      expect(stdout).to.include('\nExamples:\n  usearazzo run-workflow ');
      expect(stdout).to.include('Docs: https://usearazzo.com/docs/cli/\n');
    });
  });

  describe('Ctrl-C', function () {
    it('should cancel the run and exit 130', async function () {
      // a server that never answers the login, so the run is in flight when the
      // signal arrives
      const hanging = http.createServer(() => {
        child.kill('SIGINT');
      });
      await new Promise<void>((resolve) => {
        hanging.listen(0, '127.0.0.1', resolve);
      });
      const url = `http://127.0.0.1:${(hanging.address() as AddressInfo).port}/api`;
      const child = spawn(
        'node',
        [
          bin,
          'run-workflow',
          document,
          '-w',
          'adoptPet',
          '--server',
          url,
          '--inputs',
          inline(inputs),
        ],
        { env, cwd: emptyCwd },
      );
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      try {
        const code = await new Promise<number | null>((resolve) => {
          child.on('close', resolve);
        });
        expect(code).to.equal(130);
        expect(stderr).to.equal('Error: the run was interrupted\n');
      } finally {
        hanging.closeAllConnections();
        await new Promise<void>((resolve) => {
          hanging.close(() => resolve());
        });
      }
    });
  });
});
