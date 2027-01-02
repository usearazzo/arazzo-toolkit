import { expect } from 'chai';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { ArazzoRunnerEvent, WorkflowExecutionResult } from '@usearazzo/runner';

import { bodyPlaceholder, ExchangeCollector } from '../../../src/commands/run-workflow/exchange.ts';
import Masking from '../../../src/commands/run-workflow/masking.ts';
import { toJSON } from '../../../src/commands/run-workflow/formatters/json.ts';
import { sanitizeLine } from '../../../src/terminal.ts';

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
// the summary of an adoptPet run whose login fails
const noOutputsSummary = (api: string): string =>
  [
    '',
    'Summary',
    '  Workflow  adoptPet failed',
    `  Server    ${new URL(api).origin}`,
    '  Steps     1 failed, 1 total',
    '  Criteria  1 failed, 1 total',
    '  Time      N ms',
    '  Outputs   none',
    '            not set: petName, token',
    '',
  ].join('\n');
const inline = (value: Record<string, unknown>): string => JSON.stringify(value);
// durations vary from run to run
const withoutDurations = (stdout: string): string => stdout.replace(/\b\d+ ms\b/g, 'N ms');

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

  const runProgram = (args: string[], cwd = emptyCwd): Promise<RunResult> =>
    new Promise((resolve) => {
      execFile('node', [bin, ...args], { env, cwd }, (error, stdout, stderr) => {
        resolve({ stdout, stderr, code: error ? (error.code as number) : 0 });
      });
    });

  const run = (args: string[], cwd?: string): Promise<RunResult> =>
    runProgram(['run-workflow', ...args], cwd);

  const withTmpDir = async (body: (dir: string) => Promise<void>): Promise<void> => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-'));
    try {
      await body(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  // a server of the test's own, for what the pet store does not do
  const withServer = async (
    own: net.Server,
    body: (origin: string) => Promise<void>,
  ): Promise<void> => {
    await new Promise<void>((resolve) => {
      own.listen(0, '127.0.0.1', resolve);
    });
    try {
      await body(`http://127.0.0.1:${(own.address() as AddressInfo).port}`);
    } finally {
      if (own instanceof http.Server) own.closeAllConnections();
      await new Promise<void>((resolve) => {
        own.close(() => resolve());
      });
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
      expect(withoutDurations(stdout).split('\n')).to.deep.equal([
        'Running workflow adoptPet',
        `from ${document}`,
        '',
        '✔ Step login  POST /login  (N ms)',
        '  │ success criteria  ✔ $statusCode == 200',
        '',
        '✔ Step getPet  GET /pets/{petId}  (N ms)',
        '  │ success criteria  ✔ $statusCode == 200',
        "  │                   ✔ $response.body#/status == 'available'",
        '',
        'Summary',
        '  Workflow  adoptPet completed',
        `  Server    ${new URL(api).origin}`,
        '  Steps     2 passed, 2 total',
        '  Criteria  3 passed, 3 total',
        '  Time      N ms',
        '  Outputs   petName, token',
        '',
      ]);
      // stdout is a pipe here, which never shows the banner
      expect(stdout).to.not.include('██');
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
      expect(withoutDurations(stdout)).to.include(
        '\n\n✖ Step getPet  GET /pets/{petId}  (N ms)\n' +
          '  │ success criteria  ✔ $statusCode == 200\n' +
          '  │                   ✖ $response.body#/status == \'available\'  got "sold"\n\n',
      );
      // the failed step is right above the summary
      expect(stdout).to.not.include('\nFailed\n');
      expect(stdout).to.include(
        '\n  Workflow  adoptPet failed\n' +
          `  Server    ${new URL(api).origin}\n` +
          '  Steps     1 passed, 1 failed, 2 total\n' +
          '  Criteria  2 passed, 1 failed, 3 total\n',
      );
    });

    it('should print no outputs when the run fails before any output is set', async function () {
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
      const summary = withoutDurations(stdout.slice(stdout.indexOf('\nSummary\n')));
      expect(summary).to.equal(noOutputsSummary(api));
    });

    it('should show every value an unmet criterion saw', async function () {
      const { stdout } = await run([
        path.join(fixtures, 'summary.arazzo.yaml'),
        '-w',
        'severalValues',
        '--server',
        api,
      ]);
      expect(stdout).to.include(
        "\n  │ success criteria  ✖ $statusCode == 200 || $method == 'POST'" +
          '  got $statusCode = 401, $method = "GET"\n',
      );
    });

    it('should say that a value an unmet criterion reads is not set', async function () {
      const notSet = [path.join(fixtures, 'summary.arazzo.yaml'), '-w', 'notSet', '--server', api];
      const { stdout } = await run(notSet);
      expect(stdout).to.include("#/token == 'tok-123'  got not set\n");
      const json = await run([...notSet, '--json']);
      expect(JSON.parse(json.stdout).steps[0].successCriteria[0].values).to.deep.equal({});
    });
  });

  describe('summary', function () {
    const summary = path.join(fixtures, 'summary.arazzo.yaml');

    it('should count the failed step of a run that did not fail, and the last attempt only', async function () {
      let count = 0;
      const flaky = http.createServer((req, res) => {
        count += 1;
        res.writeHead(count === 1 ? 500 : 200).end();
      });
      await withServer(flaky, async (origin) => {
        const { stdout, code } = await run([summary, '-w', 'recovered', '--server', origin]);
        expect(code).to.equal(0);
        expect(count).to.equal(3);
        expect(withoutDurations(stdout)).to.include(
          '\n  Workflow  recovered ended\n' +
            `  Server    ${origin}\n` +
            '  Steps     1 passed, 1 failed, 2 total\n' +
            '  Criteria  1 passed, 1 failed, 2 total\n',
        );
      });
    });

    for (const [failures, code, steps, criteria] of [
      [2, 0, '4 passed, 4 total', '1 passed, 1 total'],
      [4, 1, '1 passed, 3 failed, 4 total', '1 failed, 1 total'],
    ] as const) {
      it(`should count the last attempt of a retried workflow only: ${steps}`, async function () {
        let count = 0;
        const flaky = http.createServer((req, res) => {
          // the prerequisite runs once, within the first attempt
          if (req.url === '/pets/2') count += 1;
          res.writeHead(count > 0 && count <= failures ? 500 : 200).end();
        });
        await withServer(flaky, async (origin) => {
          const result = await run([summary, '-w', 'retriedCalls', '--server', origin]);
          expect(result.code).to.equal(code);
          expect(count).to.equal(Math.min(failures + 1, 4));
          expect(result.stdout).to.include(`\n  Steps     ${steps}\n  Criteria  ${criteria}\n`);
          const failed = result.stdout.split('\nFailed\n')[1]?.split('\n\n')[0];
          expect(failed).to.equal(
            code === 0
              ? undefined
              : '  ✖ Step getPet of workflow flaky  $statusCode == 200  got 500\n' +
                  '  ✖ Step inner of workflow flakyCall\n' +
                  '  ✖ Step outer',
          );
        });
      });
    }

    it('should leave out the checks when no criterion was evaluated', async function () {
      const ok = http.createServer((req, res) => {
        res.writeHead(200).end();
      });
      await withServer(ok, async (origin) => {
        const { stdout } = await run([summary, '-w', 'unchecked', '--server', origin]);
        expect(withoutDurations(stdout)).to.include(
          `\n  Workflow  unchecked completed\n  Server    ${origin}\n  Steps     1 passed, 1 total\n  Time      N ms\n`,
        );
      });
    });
  });

  describe('failed steps the run goes on from', function () {
    const recovery = path.join(fixtures, 'recovery.arazzo.yaml');

    it('should show every attempt, and list the failure before the summary', async function () {
      const { stdout, code } = await run([recovery, '-w', 'main', '--server', api]);
      expect(code).to.equal(0);
      expect(withoutDurations(stdout).split('\n')).to.deep.equal([
        'Running workflow main',
        `from ${recovery}`,
        '',
        '▸ Step callPrepare  runs workflow prepare',
        '  │ ✔ Step login  POST /login  (N ms)',
        '  │   │ success criteria  ✔ $statusCode == 200',
        '',
        '↻ Step flaky  GET /pets/{petId}',
        '  │ attempt 1         ✖ $response.body#/status == \'available\'  got "sold"',
        '  │ attempt 2         ✖ $response.body#/status == \'available\'  got "sold"',
        '  │ then              failure action skipToLast: go to step last',
        '',
        '✔ Step last  GET /pets/{petId}  (N ms)',
        '',
        'Failed',
        '  ✖ Step flaky  $response.body#/status == \'available\'  got "sold"',
        '',
        'Summary',
        '  Workflow  main completed',
        `  Server    ${new URL(api).origin}`,
        '  Steps     3 passed, 1 failed, 4 total',
        '  Criteria  1 passed, 1 failed, 2 total',
        '  Time      N ms',
        '  Outputs   petName',
        '            not set: missing',
        '',
      ]);
    });

    it('should show the request and response of every attempt with --verbose', async function () {
      const { stdout } = await run([recovery, '-w', 'main', '--server', api, '--verbose']);
      const [, first, second] = withoutDurations(stdout).split(/\n {2}│ attempt \d {9}✖ failed\n/);
      for (const attempt of [first, second]) {
        expect(attempt).to.include(`  │\n  │ Request\n  │   GET ${api}/pets/2\n`);
        expect(attempt).to.include('\n  │     "status": "sold"\n');
        expect(attempt).to.include(
          '\n  │   ✖ $response.body#/status == \'available\'  got "sold"\n',
        );
      }
      expect(second).to.include(
        '\n  │\n  │ not taken         failure action again: ✔ $statusCode == 200\n' +
          '  │ then              failure action skipToLast: go to step last\n\n',
      );
      expect(stdout).to.include('\n  Outputs   petName = Rex\n            not set: missing\n');
    });

    it('should list every unmet criterion, and a step that failed without one', async function () {
      const { stdout } = await run([recovery, '-w', 'failedCall', '--server', api]);
      expect(stdout).to.include(
        '\n\nFailed\n' +
          '  ✖ Step getPet of workflow unauthorized  $statusCode == 200  got 401\n' +
          '  ✖ Step getPet of workflow unauthorized  $statusCode < 400  got 401\n' +
          '  ✖ Step called\n' +
          '\nSummary\n',
      );
    });
  });

  describe('workflows entered from another one', function () {
    const subWorkflows = path.join(fixtures, 'sub-workflows.arazzo.yaml');

    it('should say how each was entered, with its steps under it', async function () {
      let count = 0;
      const flaky = http.createServer((req, res) => {
        count += 1;
        // the first attempt of the step that is retried
        res.writeHead(count === 2 ? 500 : 200).end();
      });
      await withServer(flaky, async (origin) => {
        const { stdout, code } = await run([subWorkflows, '-w', 'main', '--server', origin]);
        expect(code).to.equal(0);
        expect(withoutDurations(stdout).split('\n').slice(2, -8)).to.deep.equal([
          '',
          '▸ Workflow prepare  runs first, as workflow main depends on it',
          '  │ ✔ Step getPet  GET /pets/{petId}  (N ms)',
          '',
          '↻ Step retried  GET /pets/{petId}',
          '  │ attempt 1         ✖ $statusCode == 200  got 500',
          '  │',
          '  │ ▸ Workflow prepare  runs before the next attempt',
          '  │   │ ✔ Step getPet  GET /pets/{petId}  (N ms)',
          '  │',
          '  │ attempt 2         ✔ $statusCode == 200',
          '',
          '▸ Step called  runs workflow prepare',
          '  │ ✔ Step getPet  GET /pets/{petId}  (N ms)',
          '  │ then              success action continue: go to workflow finish',
          '',
          '✔ Step getPet  GET /pets/{petId}  (N ms)',
        ]);
      });
    });

    for (const [verbose, label] of [
      [[], '  │ success criteria  ✖ '],
      [['--verbose'], '  │ Success criteria\n  │   ✖ '],
    ] as const) {
      it(
        `should say why a criterion cannot be evaluated ${verbose.join('')}`.trim(),
        async function () {
          const { stdout, code } = await run([
            subWorkflows,
            '-w',
            'unevaluable',
            '--server',
            api,
            ...verbose,
          ]);
          expect(code).to.equal(1);
          // the line that closes the workflow the step ran stands right under it
          expect(withoutDurations(stdout)).to.match(
            /\n {2}│ .*\n✖ Step called {2}failed {2}\(N ms\)\n/,
          );
          expect(stdout).to.include(
            `\n${label}$statusCode == 200  Runtime expression "$statusCode" is not available: `,
          );
        },
      );
    }

    it('should set off the attempts of a step that runs a workflow', async function () {
      const broken = http.createServer((req, res) => {
        res.writeHead(req.url === '/pets/2' ? 500 : 200).end();
      });
      await withServer(broken, async (origin) => {
        const { stdout } = await run([
          ...[path.join(fixtures, 'summary.arazzo.yaml'), '-w', 'flakyCall', '--server', origin],
        ]);
        const attempt = [
          '  │ ✖ Step getPet  GET /pets/{petId}  (N ms)',
          '  │   │ success criteria  ✖ $statusCode == 200  got 500',
          '  │',
        ];
        expect(withoutDurations(stdout).split('\n').slice(6, 16)).to.deep.equal([
          '▸ Step inner  runs workflow flaky',
          ...attempt,
          '  │ attempt 1         ✖ failed',
          '  │',
          ...attempt,
          '  │ attempt 2         ✖ failed',
        ]);
      });
    });

    it('should say that a step failed although its criteria were met', async function () {
      const broken = http.createServer((req, res) => {
        res.writeHead(req.url === '/pets/2' ? 500 : 200).end();
      });
      await withServer(broken, async (origin) => {
        const { stdout } = await run([
          ...[path.join(fixtures, 'summary.arazzo.yaml'), '-w', 'metButFailed', '--server', origin],
        ]);
        const called = [
          '  │ ✖ Step getPet  GET /pets/{petId}  (N ms)',
          '  │   │ success criteria  ✖ $statusCode == 200  got 500',
          '  │',
        ];
        expect(withoutDurations(stdout).split('\n').slice(3, 17)).to.deep.equal([
          // steps without a line under them follow each other without an empty line
          '✔ Step first  GET /pets/{petId}  (N ms)',
          '✔ Step second  GET /pets/{petId}  (N ms)',
          '',
          '▸ Step called  runs workflow flaky',
          ...called,
          '  │ attempt 1         ✔ 1 == 1',
          '  │                   ✖ failed',
          '  │',
          ...called,
          '  │ attempt 2         ✔ 1 == 1',
        ]);
        expect(stdout.match(/\n {2}│ {19}✖ failed\n/g)).to.have.lengthOf(2);
      });
    });
  });

  describe('actions', function () {
    const actions = path.join(fixtures, 'actions.arazzo.yaml');

    it('should show the actions taken, with their criteria', async function () {
      const { stdout, code } = await run([actions, '-w', 'stepActions', '--server', api]);
      expect(code).to.equal(0);
      expect(withoutDurations(stdout).split('\n').slice(3, -6)).to.deep.equal([
        '✔ Step first  GET /pets/{petId}  (N ms)',
        '  │ success criteria  ✔ $statusCode == 401',
        '  │ then              success action skipAhead: go to step last, when $statusCode == 401',
        '',
        '✖ Step last  GET /pets/{petId}  (N ms)',
        '  │ success criteria  ✖ $statusCode == 200  got 401',
        '  │ then              failure action giveUp: end the workflow, when $statusCode == 401',
        '',
        'Summary',
      ]);
      // the criteria of the actions are not counted
      expect(stdout).to.include('\n  Criteria  1 passed, 1 failed, 2 total\n');
    });

    it('should show those considered but not taken too with --verbose', async function () {
      const { stdout } = await run([actions, '-w', 'stepActions', '--server', api, '--verbose']);
      expect(stdout).to.include(
        '\n  │\n  │ Success criteria\n' +
          '  │   ✖ $statusCode == 200  got 401\n' +
          '  │\n' +
          '  │ not taken         failure action 1: ✖ $statusCode == 503  got 401\n' +
          '  │ then              failure action giveUp: end the workflow, when $statusCode == 401\n\n',
      );
    });

    it('should show those of the workflow and of the components', async function () {
      const { stdout } = await run([
        ...[actions, '-w', 'inheritedActions', '--server', api, '--verbose'],
      ]);
      expect(stdout).to.include(
        '\n  │ not taken         success action wasCreated: ✖ $statusCode == 201  got 401\n' +
          '  │ then              success action done: end the workflow\n',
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

    it('should leave out the outputs that were never set', async function () {
      const { stdout, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline({ ...inputs, password: 'wrong' }),
        '--json',
      ]);
      expect(code).to.equal(1);
      expect(JSON.parse(stdout).outputs).to.deep.equal({});
      expect(stdout).to.not.include('REDACTED');
    });

    it('should write the failed result and exit 1', async function () {
      const { stdout, code } = await run([
        document,
        '--workflow-id',
        'adoptPet',
        '--server',
        api,
        '--inputs',
        inline({ ...inputs, petId: 2 }),
        '--json',
      ]);
      expect(code).to.equal(1);
      expect(JSON.parse(stdout)).to.include({ status: 'failed', settledStatus: 'failed' });
    });
  });

  describe('inputs marked as secret', function () {
    const secretInputs = path.join(fixtures, 'secret-inputs.arazzo.yaml');
    const values = { pin: '7319', visitor: { badge: 'xyzzy-42' } };

    for (const format of [['--verbose'], ['--json', '--verbose']]) {
      it(`should be masked by value with ${format.join(' ')}`, async function () {
        const { stdout, code } = await run([
          ...[secretInputs, '-w', 'lookUp', '--server', api, '--inputs', inline(values)],
          ...format,
        ]);
        expect(code).to.equal(0);
        expect(requests.map(({ url }) => url)).to.deep.equal(['/api/pets/7319']);
        expect(stdout).to.not.include('7319');
        expect(stdout).to.not.include('xyzzy-42');
        expect(stdout).to.include('REDACTED');
      });
    }

    it('should be printed as they are with --no-mask-secrets', async function () {
      const { stdout } = await run([
        ...[secretInputs, '-w', 'lookUp', '--server', api, '--inputs', inline(values)],
        ...['--verbose', '--no-mask-secrets'],
      ]);
      expect(stdout).to.include('/api/pets/7319');
      expect(stdout).to.include('xyzzy-42');
    });
  });

  describe('--format option', function () {
    const adoptPetWith = (...args: string[]): string[] => [
      ...[document, '-w', 'adoptPet', '--server', api, '--inputs', inline(inputs), ...args],
    ];

    it('should print the result with --format json, as with --json', async function () {
      const { stdout, code } = await run(adoptPetWith('--format', 'json'));
      expect(code).to.equal(0);
      expect(JSON.parse(stdout)).to.include({ workflowId: 'adoptPet', status: 'completed' });
    });

    it('should fail with exit code 2 for two formats for stdout', async function () {
      const { stdout, stderr, code } = await run(adoptPetWith('-f', 'stylish', '--json'));
      expect(code).to.equal(2);
      expect(stdout).to.equal('');
      expect(stderr).to.include('stdout shows one format, but got stylish and json');
      expect(requests).to.be.empty;
    });

    it('should keep exit code 1 for a failed run and a report it cannot write', async function () {
      if (!fs.existsSync('/dev/full')) this.skip();
      const { stderr, code } = await run([
        ...[document, '-w', 'adoptPet', '--server', api],
        ...['--inputs', inline({ ...inputs, password: 'wrong' }), '-f', 'json=/dev/full'],
      ]);
      expect(code).to.equal(1);
      expect(stderr).to.include('Error: failed to write /dev/full');
    });

    it('should write the result to a file while stdout shows the progress', async function () {
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'result.json');
        const { stdout, code } = await run(adoptPetWith('--format', `json=${file}`));
        expect(code).to.equal(0);
        expect(stdout).to.include('Running workflow adoptPet');
        const result = JSON.parse(fs.readFileSync(file, 'utf-8'));
        expect(result).to.include({ workflowId: 'adoptPet', status: 'completed' });
        // masked as --json masks it
        expect(result.outputs).to.deep.equal({ petName: 'Rex', token: 'REDACTED' });
      });
    });

    it('should write each report to its own file, next to --json', async function () {
      await withTmpDir(async (dir) => {
        const [json, log] = [path.join(dir, 'result.json'), path.join(dir, 'run.log')];
        const { stdout, code } = await run(
          adoptPetWith('--json', '--format', `json=${json}`, '-f', `stylish=${log}`),
        );
        expect(code).to.equal(0);
        expect(JSON.parse(stdout)).to.include({ workflowId: 'adoptPet' });
        expect(JSON.parse(fs.readFileSync(json, 'utf-8'))).to.include({ workflowId: 'adoptPet' });
        const progress = fs.readFileSync(log, 'utf-8');
        expect(progress).to.include('Running workflow adoptPet');
        expect(progress).to.include('\nSummary\n');
      });
    });

    it('should write a file without colour, while stdout has it', async function () {
      await withTmpDir(async (dir) => {
        const log = path.join(dir, 'run.log');
        const stdout = await new Promise<string>((resolve) => {
          execFile(
            'node',
            [bin, 'run-workflow', ...adoptPetWith('--format', `stylish=${log}`)],
            { env: { ...baseEnv, FORCE_COLOR: '3' }, cwd: emptyCwd },
            (_error, out) => resolve(out),
          );
        });
        // eslint-disable-next-line no-control-regex
        const ansi = /\u001b\[/;
        expect(stdout).to.match(ansi);
        expect(fs.readFileSync(log, 'utf-8')).to.not.match(ansi);
      });
    });

    for (const [value, message] of [
      ['json=', 'Give a file as json=<file>, or json alone to print to stdout.'],
      ['xml=report.xml', 'Allowed formats are stylish, json.'],
    ]) {
      it(`should fail with exit code 2 for --format ${value}`, async function () {
        const { stderr, code } = await run(adoptPetWith('--format', value));
        expect(code).to.equal(2);
        expect(stderr).to.include(message);
        expect(requests).to.be.empty;
      });
    }

    it('should fail with exit code 2 for a file given twice', async function () {
      const { stderr, code } = await run(
        adoptPetWith('-f', 'json=report', '-f', 'stylish=./report'),
      );
      expect(code).to.equal(2);
      expect(stderr).to.equal(
        `Error: a --format file must differ from that of another --format: ${path.join(emptyCwd, 'report')}\n`,
      );
      expect(requests).to.be.empty;
    });

    it('should fail with exit code 2 for the document as a file', async function () {
      const { stderr, code } = await run(adoptPetWith('-f', `json=${document}`));
      expect(code).to.equal(2);
      expect(stderr).to.equal(
        `Error: a --format file must differ from the document: ${document}\n`,
      );
      expect(requests).to.be.empty;
    });

    it('should fail with exit code 2 for the inputs or the configuration file as a file', async function () {
      await withTmpDir(async (dir) => {
        const [inputsFile, configFile] = [path.join(dir, 'inputs.json'), path.join(dir, 'c.yaml')];
        fs.writeFileSync(inputsFile, inline(inputs));
        fs.writeFileSync(configFile, '{}');
        for (const [args, what] of [
          [['--inputs', inputsFile, '-f', `json=${inputsFile}`], 'the inputs file'],
          [['-c', configFile, '-f', `stylish=${configFile}`], 'a configuration file'],
        ] as const) {
          const { stderr, code } = await run([
            document,
            '-w',
            'adoptPet',
            '--server',
            api,
            ...args,
          ]);
          expect(code).to.equal(2);
          expect(stderr).to.include(`Error: a --format file must differ from ${what}: `);
        }
        expect(fs.readFileSync(inputsFile, 'utf-8')).to.equal(inline(inputs));
        expect(requests).to.be.empty;
      });
    });

    it('should fail with exit code 2 for a configuration file found in the working directory', async function () {
      await withTmpDir(async (dir) => {
        const configFile = path.join(dir, 'usearazzo.json');
        fs.writeFileSync(configFile, '{}');
        const { stderr, code } = await run(adoptPetWith('-f', 'stylish=usearazzo.json'), dir);
        expect(code).to.equal(2);
        expect(stderr).to.equal(
          `Error: a --format file must differ from a configuration file: ${configFile}\n`,
        );
        expect(fs.readFileSync(configFile, 'utf-8')).to.equal('{}');
      });
    });

    it('should leave a file: URL it cannot map to a path to the loading of the document', async function () {
      const { stderr, code } = await run([
        'file://example.com/x.yaml',
        '-w',
        'a',
        '-f',
        'json=r.json',
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.match(/^Error: Failed to load the document/);
      expect(stderr).to.not.include('    at ');
    });

    it('should send no request when a file cannot be written', async function () {
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'missing', 'result.json');
        const { stdout, stderr, code } = await run(adoptPetWith('-f', `json=${file}`));
        expect(code).to.equal(2);
        expect(stdout).to.equal('');
        expect(stderr).to.match(new RegExp(`^Error: failed to write ${file}: ENOENT`));
        expect(requests).to.be.empty;
      });
    });

    it('should exit with 2 when writing a file fails, and report on', async function () {
      if (!fs.existsSync('/dev/full')) this.skip();
      for (const format of ['json', 'stylish']) {
        const { stdout, stderr, code } = await run(adoptPetWith('-f', `${format}=/dev/full`));
        expect(code).to.equal(2);
        expect(stdout).to.include('\nSummary\n');
        // said once, however often stylish writes
        expect(stderr).to.match(/^Error: failed to write \/dev\/full: ENOSPC[^\n]*\n$/);
      }
    });

    // the CLI in a shell, which can redirect stdout and limit the size of a file
    const runInShell = (script: string, args: string[]): Promise<RunResult> =>
      new Promise((resolve) => {
        execFile(
          'bash',
          ['-c', script, 'bash', 'node', bin, 'run-workflow', ...args],
          { env, cwd: emptyCwd },
          (error, stdout, stderr) => {
            resolve({ stdout, stderr, code: error ? (error.code as number) : 0 });
          },
        );
      });

    it('should finish the run and its files for a stdout it cannot write', async function () {
      if (!fs.existsSync('/dev/full')) this.skip();
      await run(adoptPetWith());
      const sent = requests.length;
      requests.length = 0;
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'result.json');
        const args = adoptPetWith('-f', `json=${file}`);
        const { stderr, code } = await runInShell('"$@" > /dev/full', args);
        expect(code).to.equal(2);
        // said once, however often stylish writes
        expect(stderr).to.match(/^Error: failed to write to stdout: ENOSPC[^\n]*\n$/);
        expect(requests).to.have.lengthOf(sent);
        expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).to.include({ status: 'completed' });
      });
    });

    it('should exit with 2 for a file that is cut short', async function () {
      if (process.platform !== 'linux') this.skip();
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'result.json');
        // 1 KiB a file, and an error rather than a signal past it
        const script = `trap '' XFSZ; ulimit -f 1; "$@"`;
        const { stderr, code } = await runInShell(script, adoptPetWith('-f', `json=${file}`));
        expect(code).to.equal(2);
        expect(stderr).to.include(`Error: failed to write ${file}: EFBIG`);
        expect(fs.statSync(file).size).to.equal(1024);
      });
    });

    it('should exit with 2 for a format that fails, and report in the others', async function () {
      await withTmpDir(async (dir) => {
        // JSON has no BigInt, which an output of the workflow is here
        fs.writeFileSync(
          path.join(dir, 'usearazzo.config.mjs'),
          'export default { runner: { execute: { inputs: { big: 1n } } } };\n',
        );
        fs.writeFileSync(
          path.join(dir, 'big.arazzo.yaml'),
          `arazzo: 1.0.1
info: { title: An output that is a BigInt, version: 1.0.0 }
sourceDescriptions:
  - { name: petstore, url: '${path.join(path.dirname(document), 'petstore.openapi.yaml')}', type: openapi }
workflows:
  - workflowId: big
    steps:
      - stepId: getPet
        operationId: getPet
        parameters: [{ name: petId, in: path, value: 1 }]
    outputs: { big: $inputs.big }
`,
        );
        const { stdout, stderr, code } = await run(
          ['big.arazzo.yaml', '-w', 'big', '--server', api, '--json', '-f', 'stylish=run.log'],
          dir,
        );
        expect(code).to.equal(2);
        expect(stdout).to.equal('');
        expect(stderr).to.match(/^Error: .*BigInt\n$/);
        expect(fs.readFileSync(path.join(dir, 'run.log'), 'utf-8')).to.include('\nSummary\n');
      });
    });

    it('should send no request for a file that is a socket', async function () {
      // stderr is one here, as Node.js gives it to a child
      if (process.platform !== 'linux') this.skip();
      const { stderr, code } = await run(adoptPetWith('-f', 'json=/dev/stderr'));
      expect(code).to.equal(2);
      expect(stderr).to.equal('Error: failed to write /dev/stderr: it is a socket\n');
      expect(requests).to.be.empty;
    });

    it('should write no JSON file for a run that does not finish', async function () {
      const hanging = http.createServer(() => {});
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'result.json');
        await withServer(hanging, async (origin) => {
          const { code } = await run([
            ...[document, '-w', 'adoptPet', '--server', origin, '--inputs', inline(inputs)],
            ...['--timeout', '1000', '-f', `json=${file}`],
          ]);
          expect(code).to.equal(2);
          expect(fs.existsSync(file)).to.equal(false);
        });
      });
    });
  });

  describe('--verbose option', function () {
    // the HTTP exchange of a step, without the response headers the server adds
    // on its own (date, connection, ...), which vary by run and Node.js version
    const exchange = (stdout: string, stepId: string): string[] => {
      const lines = withoutDurations(stdout).split('\n');
      const start = lines.findIndex((line) => line.startsWith(`✔ Step ${stepId}  `));
      const end = lines.findIndex((line, index) => index > start && /^\S/.test(line));
      return lines
        .slice(start, end)
        .filter((line) => !/^ {2}│ {3}(connection|date|keep-alive|transfer-encoding):/.test(line));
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
        '✔ Step login  POST /login  (N ms)',
        '  │ Request',
        `  │   POST ${api}/login`,
        '  │   Content-Type: application/json',
        '  │   accept: application/json',
        '  │',
        '  │   {',
        '  │     "username": "alice",',
        '  │     "password": "REDACTED"',
        '  │   }',
        '  │',
        '  │ Response  N ms, 19 bytes',
        '  │   200 OK',
        '  │   content-type: application/json',
        '  │',
        '  │   {',
        '  │     "token": "REDACTED"',
        '  │   }',
        '  │',
        '  │ Success criteria',
        '  │   ✔ $statusCode == 200',
        '',
      ]);
      expect(exchange(stdout, 'getPet')).to.deep.equal([
        '✔ Step getPet  GET /pets/{petId}  (N ms)',
        '  │ Request',
        `  │   GET ${api}/pets/1`,
        '  │   accept: application/json',
        '  │   Authorization: REDACTED',
        '  │',
        '  │ Response  N ms, 35 bytes',
        '  │   200 OK',
        '  │   content-type: application/json',
        '  │',
        '  │   {',
        '  │     "name": "Rex",',
        '  │     "status": "available"',
        '  │   }',
        '  │',
        '  │ Success criteria',
        '  │   ✔ $statusCode == 200',
        "  │   ✔ $response.body#/status == 'available'",
        '',
      ]);
      expect(stdout).to.include(
        "  │   ✔ $response.body#/status == 'available'\n\nSummary\n  Workflow  adoptPet completed\n",
      );
      expect(stdout).to.include('\n  Outputs   petName = Rex\n            token = REDACTED\n');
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
      expect(withoutDurations(stdout)).to.include(
        '\n  │ Response  N ms, 2 bytes\n  │   401 Unauthorized\n',
      );
      expect(stdout).to.include('\n  │   ✖ $statusCode == 200  got 401\n');
      const summary = withoutDurations(stdout.slice(stdout.indexOf('\nSummary\n')));
      expect(summary).to.equal(noOutputsSummary(api));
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
          { env: { ...baseEnv, FORCE_COLOR: '3', COLORTERM: 'truecolor' }, cwd: emptyCwd },
          (_error, out) => resolve(out),
        );
      });
      // eslint-disable-next-line no-control-regex
      const ansi = /\u001b\[\d+m/;
      const lines = stdout.split('\n');
      const stepLine = lines.find((line) => line.includes('login') && line.includes('ms)'));
      const statusLine = lines.find((line) => line.includes('200 OK'));
      expect(stepLine).to.match(ansi);
      expect(statusLine).to.match(ansi);
      // the time and the size are dim, as the other durations are
      expect(stdout).to.match(/\[2m\d+ ms, 19 bytes/);
      // names are bold, data is green, and what is masked in it dim as well
      expect(stdout).to.include('Step \u001b[1mlogin\u001b[22m');
      const green = '\u001b[38;2;107;165;67m';
      expect(stdout).to.include(`${green}application/json`);
      expect(stdout).to.include(`${green}\u001b[2mREDACTED\u001b[22m`);
    });

    it('should colour an unmet criterion red as a whole when colour is forced', async function () {
      const colourful = (file: string, args: string[]): Promise<string> =>
        new Promise((resolve) => {
          execFile(
            'node',
            [bin, 'run-workflow', path.join(fixtures, file), '--server', api, ...args],
            { env: { ...baseEnv, FORCE_COLOR: '3', COLORTERM: 'truecolor' }, cwd: emptyCwd },
            (_error, out) => resolve(out),
          );
        });
      const red = (text: string): string => `\u001b[31m${text}\u001b[39m`;
      const green = (text: string): string => `\u001b[38;2;107;165;67m${text}\u001b[39m`;
      const dim = (text: string): string => `\u001b[2m${text}\u001b[22m`;
      const bold = (text: string): string => `\u001b[1m${text}\u001b[22m`;

      const normal = await colourful('recovery.arazzo.yaml', ['-w', 'failedCall']);
      const unmet = red('$statusCode == 200');
      expect(normal).to.include(
        `${dim('success criteria ')} ${red('✖')} ${unmet}  ${dim('got ')}${bold('401')}\n`,
      );
      expect(normal).to.include(`  ${unmet}  ${dim('got ')}${bold('401')}\n`);

      const verbose = await colourful('actions.arazzo.yaml', ['-w', 'stepActions', '--verbose']);
      expect(verbose).to.include(
        `${dim('│')}   ${red('✖')} ${unmet}  ${dim('got ')}${bold('401')}\n`,
      );
      expect(verbose).to.include(`${bold('1')}: ${red('✖')} ${red('$statusCode == 503')}  `);
      expect(verbose).to.include(`, when ${green('$statusCode == 401')}\n`);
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
        expect(out).to.include('adoptPet completed');
        expect(out).to.not.include(escape);
      }
    });
  });

  describe('--verbose option with --json', function () {
    interface ReportedExchange {
      request: { url: string };
      response: { headers?: Record<string, string>; body?: unknown };
      durationMs?: number;
    }
    interface Report {
      steps: {
        exchanges?: ReportedExchange[];
        subWorkflows?: Report[];
        retryReferences?: { subWorkflow?: Report }[];
      }[];
      dependencies?: Report[];
      transferredTo?: Report;
    }

    it('should add the exchanges of each step, one per attempt, masked', async function () {
      const { stdout, code } = await run([
        ...[path.join(fixtures, 'recovery.arazzo.yaml'), '-w', 'main', '--server', api],
        ...['--verbose', '--json'],
      ]);
      expect(code).to.equal(0);
      const [callPrepare, flaky] = (JSON.parse(stdout) as Report).steps;
      expect(callPrepare.exchanges).to.deep.equal([]);
      expect(callPrepare.subWorkflows![0].steps[0].exchanges).to.have.lengthOf(1);
      const [login] = callPrepare.subWorkflows![0].steps[0].exchanges!;
      expect(login.durationMs).to.be.above(0);
      expect(login.response.headers).to.include({ 'content-type': 'application/json' });
      delete login.durationMs;
      delete login.response.headers;
      expect(login).to.deep.equal({
        request: {
          method: 'POST',
          url: `${api}/login`,
          headers: { 'Content-Type': 'application/json', accept: 'application/json' },
          body: { username: 'alice', password: 'REDACTED' },
        },
        response: { status: 200, statusText: 'OK', body: { token: 'REDACTED' }, size: 19 },
      });
      expect(flaky.exchanges).to.have.lengthOf(2);
      for (const exchange of flaky.exchanges!) {
        expect(exchange).to.have.nested.property('request.headers.Authorization', 'REDACTED');
        expect(exchange).to.not.have.nested.property('request.body');
        expect(exchange).to.have.deep.nested.property('response.body', {
          name: 'Tom',
          status: 'sold',
        });
      }
      expect(stdout).to.not.include('tok-123');
    });

    it('should add them at their place, however a workflow was entered', async function () {
      let count = 0;
      // each response says which request it answers
      const counting = http.createServer((req, res) => {
        count += 1;
        res.writeHead(count === 2 ? 500 : 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([count]));
      });
      await withServer(counting, async (origin) => {
        const { stdout } = await run([
          ...[path.join(fixtures, 'sub-workflows.arazzo.yaml'), '-w', 'main', '--server', origin],
          ...['--verbose', '--json'],
        ]);
        const answered = (report?: Report): unknown[] =>
          report!.steps.map((step) => step.exchanges!.map((exchange) => exchange.response.body));
        const report = JSON.parse(stdout) as Report;
        const [retried, called] = report.steps;
        expect(answered(report.dependencies![0])).to.deep.equal([[[1]]]);
        expect(answered(report)).to.deep.equal([[[2], [4]], []]);
        expect(answered(retried.retryReferences![0].subWorkflow)).to.deep.equal([[[3]]]);
        expect(answered(called.subWorkflows![0])).to.deep.equal([[[5]]]);
        expect(answered(report.transferredTo)).to.deep.equal([[[6]]]);
      });
    });

    it('should add those of a prerequisite wherever the result has it', async function () {
      const { stdout } = await run([
        ...[path.join(fixtures, 'sub-workflows.arazzo.yaml'), '-w', 'shared', '--server', api],
        ...['--verbose', '--json'],
      ]);
      expect(requests.map((request) => request.url)).to.deep.equal([
        '/api/pets/1',
        '/api/pets/5',
        '/api/pets/4',
      ]);
      const report = JSON.parse(stdout) as Report;
      const [dependent, prepare] = report.dependencies!;
      for (const { steps } of [prepare, dependent.dependencies![0]]) {
        expect(steps[0].exchanges).to.have.lengthOf(1);
      }
      expect(prepare).to.deep.equal(dependent.dependencies![0]);
    });

    it('should leave out the request of a step that a retry references', async function () {
      const ok = http.createServer((req, res) => {
        res.writeHead(req.url === '/pets/999' ? 204 : 500).end();
      });
      await withServer(ok, async (origin) => {
        const { stdout } = await run([
          ...[path.join(fixtures, 'retry-reference.arazzo.yaml'), '-w', 'lookUp'],
          ...['--server', origin, '--verbose', '--json'],
        ]);
        const { exchanges } = (JSON.parse(stdout) as Report).steps[0];
        expect(exchanges!.map(({ request }) => request.url)).to.deep.equal([
          `${origin}/pets/1`,
          `${origin}/pets/1`,
        ]);
      });
    });
  });

  describe('exchanges that cannot be matched to the result', function () {
    const event = (type: string, members: object): ArazzoRunnerEvent =>
      ({ type, workflowId: 'main', ...members }) as unknown as ArazzoRunnerEvent;
    const request = event('openapi:operation:request:start', {});
    const start = event('workflow:start', { via: 'root' });
    const settled = event('workflow:settled', {});

    for (const [name, events] of Object.entries({
      'an event outside a step': [request, start, settled],
      'no events': [],
      'a missing step': [start, settled],
      'another step': [start, event('step:start', { stepId: 'other' }), settled],
    })) {
      it(`should be an error after the run, for ${name}`, function () {
        const collector = new ExchangeCollector();
        events.forEach(collector.observer);
        const result = { workflowId: 'main', steps: [{ stepId: 'getPet' }] };
        expect(() =>
          collector.addTo(result as unknown as WorkflowExecutionResult, Masking.off()),
        ).to.throw();
        expect(result.steps).to.deep.equal([{ stepId: 'getPet' }]);
      });
    }

    it('should be left out with a warning', async function () {
      await withTmpDir(async (dir) => {
        const module = path.resolve(
          ...[__dirname, '..', '..', '..', 'src', 'commands', 'run-workflow', 'exchange.mjs'],
        );
        fs.writeFileSync(
          path.join(dir, 'usearazzo.config.mjs'),
          `import { ExchangeCollector } from ${JSON.stringify(module)};\n` +
            "ExchangeCollector.prototype.addTo = () => { throw new Error('no match'); };\n" +
            'export default {};\n',
        );
        const { stdout, stderr, code } = await run(
          [
            ...[document, '-w', 'adoptPet', '--server', api, '--inputs', inline(inputs)],
            ...['--verbose', '--json'],
          ],
          dir,
        );
        expect(code).to.equal(0);
        expect(stderr).to.equal('Warning: the result has no exchanges: no match\n');
        expect(JSON.parse(stdout).steps[0]).to.include({ stepId: 'login', successful: true });
        expect(stdout).to.not.include('exchanges');
      });
    });
  });

  describe('bodyPlaceholder', function () {
    it('should stand for a body that is not text, in both formats', function () {
      expect(bodyPlaceholder(new FormData())).to.equal('<multipart body>');
      expect(bodyPlaceholder(new Blob(['abc']))).to.equal('<binary body, 3 bytes>');
      expect(bodyPlaceholder(new Uint8Array(2))).to.equal('<binary body, 2 bytes>');
      expect(bodyPlaceholder(new ReadableStream())).to.equal('<binary body>');
      for (const body of ['text', 5, undefined, null, {}, []]) {
        expect(bodyPlaceholder(body)).to.equal(undefined);
      }
    });

    for (const [name, content, placeholder] of [
      ['stand for a binary response', Buffer.from([0, 255, 1]), '<binary body, 3 bytes>'],
      ['not stand for an empty response', Buffer.alloc(0), undefined],
    ] as const) {
      it(`should ${name}, in both formats`, async function () {
        const binary = http.createServer((_req, res) => {
          res.writeHead(200, { 'content-type': 'application/octet-stream' });
          res.end(content);
        });
        await withServer(binary, async (origin) => {
          const args = [path.join(fixtures, 'summary.arazzo.yaml'), '-w', 'unchecked'];
          args.push('--server', origin, '--verbose');
          const { stdout } = await run(args);
          expect(stdout).to.include(`, ${content.length} bytes\n`);
          expect(/<binary.*>/.exec(stdout)?.[0]).to.equal(placeholder);
          const { steps } = JSON.parse((await run([...args, '--json'])).stdout);
          expect(steps[0].exchanges[0].response.size).to.equal(content.length);
          expect(steps[0].exchanges[0].response.body).to.equal(placeholder);
        });
      });
    }
  });

  describe('--no-mask-secrets option', function () {
    const adoptPet = (): string[] => [
      ...[document, '-w', 'adoptPet', '--server', api, '--inputs', inline(inputs)],
      ...['--verbose', '--no-mask-secrets'],
    ];

    it('should print every value as it is', async function () {
      const { stdout } = await run(adoptPet());
      expect(stdout).to.include('\n  │     "password": "secret"\n');
      expect(stdout).to.include('\n  │   Authorization: tok-123\n');
      expect(stdout).to.include('\n            token = tok-123\n');
      expect(stdout).to.not.include('REDACTED');
    });

    it('should do so in the JSON result', async function () {
      const { stdout } = await run([...adoptPet(), '--json']);
      const { outputs, steps } = JSON.parse(stdout);
      expect(outputs).to.deep.equal({ petName: 'Rex', token: 'tok-123' });
      expect(steps[0].exchanges[0].request.body.password).to.equal('secret');
      expect(steps[0].exchanges[0].response.body).to.deep.equal({ token: 'tok-123' });
      expect(stdout).to.not.include('REDACTED');
    });

    it('should do so for the configured credentials on stderr, with control characters escaped', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.json'),
          JSON.stringify({
            runner: {
              execute: {
                executeOptions: { echo: { securities: { authorized: { key: 's3cr3t' } } } },
              },
            },
          }),
        );
        const { stderr } = await run(
          [
            ...[path.join(fixtures, 'credentials.arazzo.yaml'), '-w', 's3cr3t\u001b[2K'],
            '--no-mask-secrets',
          ],
          dir,
        );
        expect(stderr).to.include('workflow "s3cr3t\\x1b[2K" not found');
      });
    });
  });

  describe('--timeout option', function () {
    // long enough for the document to load on a busy machine
    const timeout = '5000';
    const recovery = path.join(fixtures, 'recovery.arazzo.yaml');

    it('should cancel the request in flight', async function () {
      let closed: Promise<void> | undefined;
      const hanging = http.createServer((req) => {
        closed = new Promise((resolve) => {
          req.socket.on('close', () => resolve());
        });
      });
      await withServer(hanging, async (origin) => {
        const { stdout, stderr, code } = await run([
          ...[recovery, '-w', 'prepare', '--server', origin, '--timeout', timeout],
        ]);
        expect(code).to.equal(2);
        expect(stderr).to.equal('Error: the run timed out after 5000 ms\n');
        expect(stdout).to.include('\n✖ Step login  POST /login  (');
        await closed;
      });
    });

    it('should end the wait for a retry', async function () {
      const { stdout, stderr, code } = await run([
        ...[recovery, '-w', 'slow', '--server', api, '--timeout', timeout],
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.equal('Error: the run timed out after 5000 ms\n');
      expect(stdout).to.match(
        /\n↻ Step getPet .*\n {2}│ attempt 1 {9}✖ .* got 401\n {2}│ attempt 2 {9}✖ .* got 401\n$/,
      );
      expect(requests).to.have.lengthOf(2);
    });

    it('should end the loading of the document', async function () {
      await withServer(http.createServer(), async (origin) => {
        const started = Date.now();
        const { stdout, stderr, code } = await run([
          ...[`${origin}/adopt-pet.arazzo.yaml`, '-w', 'adoptPet', '--timeout', '2000', '--json'],
        ]);
        expect(code).to.equal(2);
        expect(stdout).to.equal('');
        expect(stderr).to.equal('Error: the run timed out after 2000 ms\n');
        // the download itself would take longer to give up
        expect(Date.now() - started).to.be.below(12000);
      });
    });

    it('should not matter to a run that ends in time', async function () {
      const { stderr, code } = await run([
        ...[recovery, '-w', 'prepare', '--server', api, '--timeout', '99999999999'],
      ]);
      expect(code).to.equal(0);
      expect(stderr).to.equal('');
    });
  });

  describe('--max-steps option', function () {
    it('should stop the run, over the value of the configuration', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.yaml'), 'runner: { load: { maxSteps: 1 } }\n');
        const args = [document, '-w', 'adoptPet', '--server', api, '--inputs', inline(inputs)];
        const configured = await run(args, dir);
        expect(configured.code).to.equal(2);
        expect(configured.stderr).to.include('exceeded its budget of 1 step attempts');
        const { code } = await run([...args, '--max-steps', '2'], dir);
        expect(code).to.equal(0);
      });
    });
  });

  for (const option of ['--timeout', '--max-steps']) {
    for (const value of ['0', '-1', '1.5', '10s', '']) {
      it(`should fail with exit code 2 for ${option} "${value}"`, async function () {
        const { stderr, code } = await run([document, '-w', 'adoptPet', option, value]);
        expect(code).to.equal(2);
        expect(stderr).to.include('must be a positive integer.');
      });
    }
  }

  describe('values that are not strings', function () {
    const integerHeader = path.join(fixtures, 'integer-header.arazzo.yaml');

    it('should print an integer header with --verbose', async function () {
      const { stdout, stderr } = await run([
        integerHeader,
        '-w',
        'lookUp',
        '--server',
        api,
        '--verbose',
      ]);
      expect(stderr).to.equal('');
      expect(stdout).to.include(`\n  │   GET ${api}/pets\n  │   X-Limit: 5\n`);
      expect(requests).to.have.lengthOf(2);
    });

    it('should finish the run when a step cannot be printed', async function () {
      await withTmpDir(async (dir) => {
        // JSON has no BigInt, and the unmet criterion of the second step prints one
        fs.writeFileSync(
          path.join(dir, 'usearazzo.config.mjs'),
          'export default { runner: { execute: { inputs: { limit: 1n } } } };\n',
        );
        const { stdout, stderr, code } = await run(
          [integerHeader, '-w', 'lookUp', '--server', api],
          dir,
        );
        expect(code).to.equal(1);
        expect(stderr).to.match(/^Warning: part of the output is missing: TypeError: .*BigInt\n$/);
        expect(stdout).to.include(
          '\n  Steps     1 passed, 1 failed, 2 total\n  Criteria  2 passed, 1 failed, 3 total\n',
        );
      });
    });
  });

  describe('retry action that references a step', function () {
    it('should show the request of the retrying step, not of the referenced one', async function () {
      // the referenced step's request fails in the transport, which ends the run
      const broken = http.createServer((req, res) => {
        if (req.url === '/pets/999') req.socket.destroy();
        else res.writeHead(500).end();
      });
      await withServer(broken, async (origin) => {
        const { stdout, code } = await run([
          path.join(fixtures, 'retry-reference.arazzo.yaml'),
          '-w',
          'lookUp',
          '--server',
          origin,
        ]);
        expect(code).to.equal(2);
        expect(withoutDurations(stdout).split('\n').slice(2)).to.deep.equal([
          '',
          '↻ Step getPet  GET /pets/{petId}',
          '  │ attempt 1         ✖ $statusCode == 200  got 500',
          '',
        ]);
      });
    });
  });

  describe('configured credentials', function () {
    const credentials = path.join(fixtures, 'credentials.arazzo.yaml');
    const querySecret = 's3cr3t-query/va lue+1';
    const headerSecret = 'cust0mer"77';

    for (const format of [[], ['--verbose'], ['--json']]) {
      it(`should be sent but never printed with ${format[0] ?? 'the default output'}`, async function () {
        const received: RecordedRequest[] = [];
        const echo = http.createServer((req, res) => {
          const { method = '', url = '', headers } = req;
          received.push({ method, url, headers });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ url, customer: headers['x-customer'] }));
        });
        await withTmpDir(async (dir) => {
          const authorized = { query: querySecret, header: { value: headerSecret } };
          fs.writeFileSync(
            path.join(dir, '.usearazzo.json'),
            JSON.stringify({
              runner: { execute: { executeOptions: { echo: { securities: { authorized } } } } },
            }),
          );
          await withServer(echo, async (origin) => {
            const { stdout, stderr, code } = await run(
              [credentials, '-w', 'echo', '--server', origin, ...format],
              dir,
            );
            expect(code).to.equal(1);
            expect(received).to.have.lengthOf(2);
            const { url, headers } = received[0];
            expect(new URL(url, origin).searchParams.get('q')).to.equal(querySecret);
            expect(headers['x-customer']).to.equal(headerSecret);
            for (const output of [stdout, stderr]) {
              expect(output).to.not.include('s3cr3t');
              expect(output).to.not.include('cust0mer');
            }
            expect(stdout).to.include('REDACTED');
            if (format[0] === '--json') {
              expect(JSON.parse(stdout).outputs).to.deep.equal({ customer: 'REDACTED' });
            }
          });
        });
      });
    }

    it('should be masked on stderr too', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.yaml'),
          'runner: { execute: { executeOptions: { echo: { securities: { authorized: {\n' +
            '  basic: { username: alice, password: 12345678 } } } } } } }\n',
        );
        const pair = Buffer.from('alice:12345678').toString('base64');
        const { stderr, code } = await run([credentials, '-w', `12345678 ${pair} x`], dir);
        expect(code).to.equal(2);
        expect(stderr).to.include('workflow "REDACTED REDACTED x" not found');
      });
    });
  });

  describe('secrets in the URL of the document', function () {
    const documents = http.createServer((req, res) => {
      const file = path.join(fixtures, path.basename(new URL(req.url!, api).pathname));
      if (!fs.existsSync(file)) res.writeHead(404);
      res.end(fs.existsSync(file) ? fs.readFileSync(file) : '');
    });

    for (const format of [[], ['--json']]) {
      it(`should never be printed with ${format[0] ?? 'the default output'}`, async function () {
        await withServer(documents, async (origin) => {
          const withUserinfo = origin.replace('://', '://alice:hunter%402@');
          for (const url of [`${origin}/NAME?token=s3cr3t%2F1&v=2`, `${withUserinfo}/NAME?v=2`]) {
            for (const [name, exitCode] of [
              ['adopt-pet.arazzo.yaml', 0],
              ['missing.yaml', 2],
            ] as const) {
              const { stdout, stderr, code } = await run([
                url.replace('NAME', name),
                '-w',
                'adoptPet',
                '--server',
                api,
                '--inputs',
                inline(inputs),
                ...format,
              ]);
              expect(code).to.equal(exitCode);
              expect(stdout + stderr)
                .to.include('REDACTED')
                .and.include('v=2')
                .and.not.match(/s3cr3t|hunter/);
            }
          }
        });
      });
    }
  });

  describe('secrets in the other URLs', function () {
    const summary = path.join(fixtures, 'summary.arazzo.yaml');
    const unreachable = 'http://bob:hunter2pw@localhost:1/api';

    it('should not be printed for --server', async function () {
      for (const url of [
        unreachable,
        `petstore=${unreachable}`,
        // neither is a server: the error quotes them
        'ws://bob:hunter2pw@localhost?token=hunter2',
        'http://bob:hunter2pw@localhost:99999?token=hunter2',
      ]) {
        const { stdout, stderr, code } = await run([summary, '-w', 'unchecked', '--server', url]);
        expect(code).to.equal(2);
        expect(stderr).to.match(/^Error: .*:\/\/REDACTED/);
        expect(stdout + stderr).to.not.include('hunter2');
      }
    });

    it('should not be printed for the server of the configuration', async function () {
      await withTmpDir(async (dir) => {
        const executeOptions = { petstore: { server: unreachable } };
        fs.writeFileSync(
          path.join(dir, '.usearazzo.json'),
          JSON.stringify({ runner: { execute: { executeOptions } } }),
        );
        const { stdout, stderr, code } = await run([summary, '-w', 'unchecked'], dir);
        expect(code).to.equal(2);
        expect(stderr).to.include('://REDACTED:REDACTED@localhost:1/api/pets/1');
        expect(stdout + stderr).to.not.include('hunter2pw');
      });
    });

    it('should not be printed for a source description that cannot be loaded', async function () {
      await withTmpDir(async (dir) => {
        for (const url of [
          'http://localhost:1/petstore.yaml?token=hunter2',
          'http://bob:hunter2@localhost:1/petstore.yaml',
        ]) {
          const file = path.join(dir, 'summary.arazzo.yaml');
          const text = fs.readFileSync(summary, 'utf-8');
          fs.writeFileSync(file, text.replace('./petstore.openapi.yaml', url));
          const { stdout, stderr, code } = await run([file, '-w', 'unchecked']);
          expect(code).to.equal(2);
          expect(stderr).to.include('localhost:1/petstore.yaml').and.include('REDACTED');
          expect(stdout + stderr).to.not.include('hunter2');
        }
      });
    });
  });

  describe('secrets in a coloured output value', function () {
    it('should not be printed', async function () {
      const name = 'My dog\nhttps://alice:hunter2pass@db.example.com/?token=abcdefgh';
      const own = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ name, status: 'available' }));
      });
      await withServer(own, async (origin) => {
        const args = [document, '-w', 'adoptPet', '--server', origin, '--verbose'];
        const stdout = await new Promise<string>((resolve) => {
          execFile(
            'node',
            [bin, 'run-workflow', ...args, '--inputs', inline(inputs)],
            { env: { ...baseEnv, FORCE_COLOR: '1' }, cwd: emptyCwd },
            (_error, out) => resolve(out),
          );
        });
        // the URL comes right after a colour code
        // eslint-disable-next-line no-control-regex
        expect(stdout).to.match(/\u001b\[[\d;]+mhttps:\/\/.*@db\.example\.com/);
        expect(stdout).to.not.match(/alice:|hunter2pass|abcdefgh/);
      });
    });
  });

  describe('Masking', function () {
    // the masking of a text by the configured credentials
    const maskOf = (credential: unknown) => {
      const masking = new Masking({
        executeOptions: { api: { securities: { authorized: { scheme: credential } } } },
      });
      return (text: string): string => masking.text(text);
    };

    it('should mask the password but not the username', function () {
      const mask = maskOf({ username: 'available', password: 'hunter2' });
      const pair = Buffer.from('available:hunter2').toString('base64');
      expect(mask(`available hunter2 ${pair}`)).to.equal('available REDACTED REDACTED');
    });

    for (const credential of [
      { username: 'key-1', password: '' },
      { username: 'key-1', password: 'x' },
      { username: 'key-1' },
    ]) {
      it(`should mask the username of ${JSON.stringify(credential)}`, function () {
        const pair = Buffer.from(`key-1:${credential.password ?? ''}`).toString('base64');
        expect(maskOf(credential)(`key-1 ${pair}`)).to.equal('REDACTED REDACTED');
      });
    }

    it('should mask the secret members of a token only', function () {
      const mask = maskOf({
        token: {
          access_token: 'access-1',
          refresh_token: 'refresh-1',
          token_type: 'Bearer',
          scope: 'pets',
          expires_in: 3600,
        },
      });
      expect(mask('Bearer access-1 refresh-1 pets 3600')).to.equal(
        'Bearer REDACTED REDACTED pets 3600',
      );
    });

    it('should mask a secret between colour codes', function () {
      const colour = '\u001b[38;5;107m';
      expect(maskOf('key-1')(`${colour}key-1${colour}`)).to.equal(`${colour}REDACTED${colour}`);
    });

    it('should mask a security scheme named as a member of a credential', function () {
      const authorized = { username: 'key-1', password: 'key-2', token: { value: 'key-3' } };
      const masking = new Masking({ executeOptions: { api: { securities: { authorized } } } });
      expect(masking.text('key-1 key-2 key-3')).to.equal('REDACTED REDACTED REDACTED');
    });

    it('should mask values and leave keys as they are', function () {
      const authorized = { one: 'petName', two: 'status' };
      const masking = new Masking({ executeOptions: { api: { securities: { authorized } } } });
      const result = { outputs: { petName: 'petName', status: 'a status' } };
      expect(masking.value(result)).to.deep.equal({
        outputs: { petName: 'REDACTED', status: 'a REDACTED' },
      });
    });
  });

  describe('sanitizeLine', function () {
    it('should escape control characters, line feeds and characters that reorder text', function () {
      expect(sanitizeLine('a\u001b[2K\nb\u202ec\u2066d\u2028e')).to.equal(
        'a\\x1b[2K\\nb\\u202ec\\u2066d\\u2028e',
      );
    });
  });

  describe('toJSON', function () {
    it('should escape the characters that reorder text', function () {
      const json = toJSON({ name: 'fdp.exe\u202e' });
      expect(json).to.equal('{\n  "name": "fdp.exe\\u202e"\n}');
      expect(JSON.parse(json)).to.deep.equal({ name: 'fdp.exe\u202e' });
    });

    it('should escape every control character', function () {
      const result = { 'a\u009b2K': 'b\u007f\u0080\u009f\u00a0' };
      const json = toJSON(result);
      expect(json).to.equal('{\n  "a\\u009b2K": "b\\u007f\\u0080\\u009f\u00a0"\n}');
      expect(JSON.parse(json)).to.deep.equal(result);
    });
  });

  describe('response without a reason phrase', function () {
    it('should show the standard one in the status line, and none in the JSON', async function () {
      const raw = net.createServer((socket) => {
        socket.on('error', () => {});
        socket.once('data', () => {
          socket.end('HTTP/1.1 404 \r\ncontent-length: 0\r\n\r\n');
        });
      });
      await withServer(raw, async (origin) => {
        const args = [path.join(fixtures, 'summary.arazzo.yaml'), '-w', 'unchecked'];
        const stylish = await run([...args, '--server', origin, '--verbose']);
        expect(stylish.stdout).to.include('  │   404 Not Found\n');
        const json = await run([...args, '--server', origin, '--verbose', '--json']);
        expect(json.stdout).to.include('"statusText": ""');
      });
    });
  });

  describe('control characters', function () {
    it('should be printed escaped, whether from the document or the API', async function () {
      const escape = String.fromCharCode(27);
      // a raw server: node:http refuses a reason phrase with an escape in it
      const raw = net.createServer((socket) => {
        socket.on('error', () => {});
        socket.once('data', () => {
          socket.end(
            `HTTP/1.1 200 OK${escape}]0;x\x07\r\ncontent-type: text/plain\r\ncontent-length: 1\r\n\r\na`,
          );
        });
      });
      await withServer(raw, async (origin) => {
        const { stdout, stderr } = await run([
          path.join(fixtures, 'control-characters.arazzo.yaml'),
          '-w',
          `lookUp${escape}[2K`,
          '--server',
          origin,
          '--verbose',
        ]);
        for (const output of [stdout, stderr]) {
          expect(output).to.not.match(/(?!\n)\p{Cc}/u);
        }
        expect(stdout).to.include('Running workflow lookUp\\x1b[2K\n');
        expect(stdout).to.include('✖ Step getPet\\x1b[1A\\n✔ completed  GET ');
        expect(withoutDurations(stdout)).to.include('  │ Response  N ms, 1 byte\n');
        expect(stdout).to.include('  │   200 OK\\x1b]0;x\\x07\n');
        expect(stdout).to.include("'\\x1b[2K\\x0d✔ completed'");
        expect(stderr).to.include('status\\x1b]0;title\\x07');
      });
    });

    it('should be escaped in the list of workflow ids', async function () {
      const { stderr } = await run([path.join(fixtures, 'control-characters.arazzo.yaml')]);
      expect(stderr).to.include('Workflows in the document: lookUp\\x1b[2K\n');
    });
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

    it('should fail with exit code 2 when given twice, without printing the value', async function () {
      const { stdout, stderr, code } = await run([
        document,
        '--inputs',
        '{"a":1}',
        '--inputs',
        '{"password":"hunter2"}',
      ]);
      expect(code).to.equal(2);
      expect(stdout).to.equal('');
      expect(stderr).to.equal('Error: --inputs can be given only once\n');
    });

    it('should not print an escape sequence of a value when given twice', async function () {
      const { stdout, stderr, code } = await run([
        document,
        '--inputs',
        '{"a":1}',
        '--inputs',
        '\u001b[31m{"a":2}',
      ]);
      expect(code).to.equal(2);
      expect(stdout).to.equal('');
      expect(stderr).to.include('can be given only once');
      expect(stderr).to.not.include('\u001b');
    });

    it('should fail for invalid JSON and say how to name a file starting with "{"', async function () {
      const { stderr, code } = await run([document, '-w', 'adoptPet', '--inputs', '{"petId": 7']);
      expect(code).to.equal(2);
      expect(stderr).to.match(/^Error: --inputs is not valid JSON at position 11 \(/);
      expect(stderr).to.include('a file whose name starts with "{" is given as ./{name}');
      expect(requests).to.be.empty;
    });

    for (const value of ['{"password": hunter2}', '{"password": "hunter2" x}']) {
      it(`should not print the value of invalid JSON: ${value}`, async function () {
        const { stderr, code } = await run([document, '-w', 'adoptPet', '--inputs', value]);
        expect(code).to.equal(2);
        expect(stderr).to.include('--inputs is not valid JSON');
        expect(stderr).to.not.include('hunter');
      });
    }

    it('should read JSON after a space or a line break', async function () {
      for (const space of [' ', '\n']) {
        const { code } = await run([
          ...[document, '-w', 'adoptPet', '--server', api, '--inputs', space + inline(inputs)],
        ]);
        expect(code).to.equal(0);
      }
    });

    for (const value of [
      '[{"password":"hunter2"}]',
      'password: hunter2',
      'username:\n  hunter2',
      'http://bob:hunter2@localhost/inputs.yaml',
      'hunter2'.repeat(40),
    ]) {
      it(`should not print a value that is no path: ${value.slice(0, 40)}`, async function () {
        const { stderr, code } = await run([document, '-w', 'adoptPet', '--inputs', value]);
        expect(code).to.equal(2);
        expect(stderr).to.equal(
          'Error: --inputs is neither a JSON object nor the path of a file\n',
        );
      });
    }

    for (const [line, position] of [
      ['password: hunter2: x', ' at line 2, column 11 (BLOCK_AS_IMPLICIT_KEY)'],
      ['password: *hunter2', ''],
    ]) {
      it(`should not print the content of an invalid file: ${line}`, async function () {
        await withTmpDir(async (dir) => {
          const file = path.join(dir, 'inputs.yaml');
          fs.writeFileSync(file, `username: alice\n${line}\n`);
          const { stderr, code } = await run([document, '-w', 'adoptPet', '--inputs', file]);
          expect(code).to.equal(2);
          expect(stderr).to.equal(
            `Error: inputs file ${file} is not valid YAML or JSON${position}\n`,
          );
        });
      });
    }

    it('should not print the content of a file the parser warns about', async function () {
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'inputs.yaml');
        fs.writeFileSync(file, 'username: alice\npassword: !hunter2 secret\npetId: 1\n');
        const { stderr, code } = await run([
          document,
          '-w',
          'adoptPet',
          '--server',
          api,
          '--inputs',
          file,
        ]);
        expect(code).to.equal(0);
        expect(stderr).to.equal('');
      });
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
    describe('when a package of the built-in validator cannot be imported', function () {
      // a configuration that makes the import fail, with inputs that fail the schema
      const runWith = async (code: string, load: string, args: string[]): Promise<RunResult> => {
        let result: RunResult | undefined;
        await withTmpDir(async (dir) => {
          fs.writeFileSync(
            path.join(dir, 'usearazzo.config.mjs'),
            "import { registerHooks } from 'node:module';\n" +
              'registerHooks({ resolve: (specifier, context, nextResolve) => {\n' +
              "  if (specifier !== '@hyperjump/browser') return nextResolve(specifier, context);\n" +
              `  throw Object.assign(new Error('no browser'), { code: '${code}' });\n` +
              '} });\n' +
              `export default { runner: { load: ${load} } };\n`,
          );
          const unchecked = inline({ ...inputs, petId: '1' });
          result = await run(
            [document, '-w', 'adoptPet', '--server', api, '--inputs', unchecked, ...args],
            dir,
          );
        });
        return result!;
      };

      // its packages are dependencies of the CLI: one that cannot be imported is a broken
      // install, not a reason to run unchecked
      for (const code of ['ERR_MODULE_NOT_FOUND', 'ERR_OTHER']) {
        it(`should fail with exit code 2 for ${code}, and say how to run without it`, async function () {
          const { stderr, code: exitCode } = await runWith(code, '{}', []);
          expect(exitCode).to.equal(2);
          expect(stderr).to.equal(
            'Error: the built-in input validator could not be loaded: no browser (reinstall @usearazzo/cli, or run with --no-validate-inputs)\n',
          );
          expect(requests).to.be.empty;
        });
      }

      it('should not matter when the built-in validator is not used', async function () {
        const own = '{ inputsValidator: { validate: async () => [] } }';
        for (const result of [
          await runWith('ERR_OTHER', '{}', ['--no-validate-inputs']),
          await runWith('ERR_OTHER', own, []),
        ]) {
          expect(result.stderr).to.equal('');
          expect(result.code).to.equal(0);
        }
      });
    });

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

    it('should print why each alternative of a choice fails, nested ones included', async function () {
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'choice.arazzo.yaml');
        const nested = 'anyOf: [{ type: integer }, { type: boolean }]';
        const choice = `anyOf: [{ type: array, minItems: 2, items: { ${nested} } }, { items: { type: 'null' } }]`;
        const text = fs.readFileSync(document, 'utf-8');
        fs.writeFileSync(
          file,
          text
            .replace('./petstore', path.join(fixtures, 'petstore'))
            .replace(/(petId:\s+)type: integer/, `$1${choice}`),
        );
        const { stderr, code } = await run([
          ...[file, '-w', 'adoptPet'],
          ...['--inputs', inline({ ...inputs, petId: ['x'] })],
        ]);
        expect(code).to.equal(2);
        expect(stderr).to.equal(
          'Error: the inputs of workflow "adoptPet" fail its "inputs" schema\n' +
            '  /petId  Expected the value to satisfy at least one of the following options\n' +
            '    - /petId  Expected an array with at least 2 items\n' +
            '      /petId/0  Expected the value to satisfy at least one of the following options\n' +
            '        - /petId/0  Expected an integer\n' +
            '        - /petId/0  Expected a boolean\n' +
            '    - /petId/0  Expected null\n',
        );
      });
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

    it('should accept a source description name with any character', async function () {
      await withTmpDir(async (dir) => {
        fs.copyFileSync(
          path.join(fixtures, 'petstore.openapi.yaml'),
          path.join(dir, 'petstore.openapi.yaml'),
        );
        const dotted = path.join(dir, 'dotted.arazzo.yaml');
        fs.writeFileSync(
          dotted,
          fs.readFileSync(document, 'utf-8').replace('name: petstore', 'name: pet.store'),
        );
        const { code } = await run([
          dotted,
          '-w',
          'adoptPet',
          '--server',
          `pet.store=${api}`,
          '--inputs',
          inline(inputs),
        ]);
        expect(code).to.equal(0);
      });
    });

    it('should take a URL with a query string as a bare one', async function () {
      const { code } = await run([
        document,
        '-w',
        'adoptPet',
        '--server',
        `${api}?a=b`,
        '--server',
        `petstore=${api}`,
        '--inputs',
        inline(inputs),
      ]);
      expect(code).to.equal(0);
    });

    it('should fail with exit code 2 for two bare URLs', async function () {
      const { stderr, code } = await run([
        document,
        '-w',
        'adoptPet',
        '--server',
        api,
        '--server',
        api,
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.include('can be given only once');
    });

    it('should name the Arazzo source descriptions a bare URL does not cover', async function () {
      const twoDocuments = path.join(fixtures, 'two-documents.arazzo.yaml');
      const { stderr, code } = await run([twoDocuments, '-w', 'lookUp', '--server', api]);
      expect(code).to.equal(0);
      expect(stderr).to.equal(
        'Warning: --server without source= covers the OpenAPI documents this document names: other OpenAPI documents used by workflows of adoption keep the servers they declare\n',
      );
      const named = await run([twoDocuments, '-w', 'lookUp', '--server', `petstore=${api}`]);
      expect(named.code).to.equal(0);
      expect(named.stderr).to.equal('');
    });

    it('should fail with exit code 2 for the name of an Arazzo source description', async function () {
      const twoDocuments = path.join(fixtures, 'two-documents.arazzo.yaml');
      const { stderr, code } = await run([
        twoDocuments,
        '-w',
        'lookUp',
        '--server',
        `adoption=${api}`,
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.equal(
        'Error: --server for source description "adoption": it is an Arazzo document, whose own source descriptions have the servers\n',
      );
      expect(requests).to.be.empty;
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
      expect(stderr).to.equal(
        `Error: --server "petshop=${api}" is neither an HTTP(S) URL nor source=url with a source description of the document (petstore)\n`,
      );
      expect(requests).to.be.empty;
    });

    describe('with two source descriptions of one OpenAPI document', function () {
      const shared = path.join(fixtures, 'shared-openapi.arazzo.yaml');
      const args = [shared, '-w', 'lookUp', '--inputs', inline(inputs), '--server'];
      const urls = ['/api/pets/1', '/api/pets/2', '/api/login', '/api/pets/1'];

      it('should use a bare URL for both, and for a sub-workflow in another document', async function () {
        const { code } = await run([...args, api]);
        expect(code).to.equal(0);
        expect(requests.map((request) => request.url)).to.deep.equal(urls);
      });

      it('should lay a bare URL over the one the configuration has an entry for', async function () {
        await withTmpDir(async (dir) => {
          const securities = { authorized: { apiKey: 'key-1' } };
          fs.writeFileSync(
            path.join(dir, '.usearazzo.json'),
            JSON.stringify({
              runner: { execute: { executeOptions: { samePetstore: { securities } } } },
            }),
          );
          const { code } = await run([...args, api], dir);
          expect(code).to.equal(0);
          expect(requests.map((request) => request.url)).to.deep.equal(urls);
          expect(requests.every((request) => request.headers['x-api-key'] === 'key-1')).to.be.true;
        });
      });

      it('should not use the server of a named one for the other', async function () {
        await run([...args, `petstore=${api}/named`, '--server', api]);
        expect(requests[0].url).to.equal('/api/named/pets/1');
        requests.length = 0;
        await run([...args, `petstore=${api}`, '--server', `${api}/bare`]);
        expect(requests[1].url).to.equal('/api/bare/pets/2');
      });
    });

    for (const value of ['localhost:8080', 'petstore=localhost:8080', 'petstore=']) {
      it(`should fail with exit code 2 for ${value}`, async function () {
        const { stderr, code } = await run([document, '-w', 'adoptPet', '--server', value]);
        expect(code).to.equal(2);
        expect(stderr).to.match(/^Error: --server "\S+" .*an HTTP\(S\) URL/);
      });
    }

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
        expect(stdout).to.include('adoptPet completed');
      });
    });

    describe('with a signal', function () {
      // a configuration whose observer does `action` when a request starts
      const runWith = async (action: string, args: string[]): Promise<RunResult> => {
        let result: RunResult | undefined;
        const hanging = http.createServer();
        await withServer(hanging, async (origin) => {
          await withTmpDir(async (dir) => {
            fs.writeFileSync(
              path.join(dir, 'usearazzo.config.mjs'),
              'const controller = new AbortController();\n' +
                'const observer = ({ type }) => {\n' +
                `  if (type === 'openapi:operation:request:start') setTimeout(() => ${action}, 100);\n` +
                '};\n' +
                'const { signal } = controller;\n' +
                'export default { runner: { load: { observer }, execute: { signal } } };\n',
            );
            result = await run(
              [
                ...[document, '-w', 'adoptPet', '--server', origin],
                '--no-validate-inputs',
                ...args,
              ],
              dir,
            );
          });
        });
        return result!;
      };

      it('should be cancelled by it, with exit code 2', async function () {
        const { stderr, code } = await runWith("controller.abort(new Error('enough'))", []);
        expect(stderr).to.equal(
          'Error: the signal of the configuration (runner.execute.signal) cancelled the run: enough\n',
        );
        expect(code).to.equal(2);
      });

      it('should not run when it is already aborted', async function () {
        await withTmpDir(async (dir) => {
          fs.writeFileSync(
            path.join(dir, 'usearazzo.config.mjs'),
            "const signal = AbortSignal.abort(new Error('enough'));\n" +
              'export default { runner: { execute: { signal } } };\n',
          );
          const { stdout, stderr, code } = await run([document, '-w', 'adoptPet'], dir);
          expect(stdout).to.equal('');
          expect(stderr).to.equal(
            'Error: the signal of the configuration (runner.execute.signal) cancelled the run: enough\n',
          );
          expect(code).to.equal(2);
        });
      });

      it('should still be cancelled by Ctrl-C and --timeout', async function () {
        const interrupted = await runWith("process.kill(process.pid, 'SIGINT')", []);
        expect(interrupted.stderr).to.equal('Error: the run was interrupted\n');
        expect(interrupted.code).to.equal(130);
        const timedOut = await runWith('{}', ['--timeout', '3000']);
        expect(timedOut.stderr).to.equal('Error: the run timed out after 3000 ms\n');
        expect(timedOut.code).to.equal(2);
      });
    });

    it('should not print the content of an invalid file', async function () {
      await withTmpDir(async (dir) => {
        const file = path.join(dir, '.usearazzo.yaml');
        fs.writeFileSync(file, 'runner:\n  password: hunter2: x\n');
        const { stderr, code } = await run([document, '-w', 'adoptPet'], dir);
        expect(code).to.equal(2);
        expect(stderr).to.equal(
          `Error: configuration file ${file} is not valid YAML or JSON at line 2, column 13 (BLOCK_AS_IMPLICIT_KEY)\n`,
        );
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

    for (const value of ['inputs.yaml', '[1, 2]']) {
      it(`should fail with exit code 2 when runner.execute.inputs is ${value}`, async function () {
        await withTmpDir(async (dir) => {
          const file = path.join(dir, '.usearazzo.yaml');
          fs.writeFileSync(file, `runner:\n  execute:\n    inputs: ${value}\n`);
          const { stderr, code } = await run([document, '-w', 'adoptPet'], dir);
          expect(code).to.equal(2);
          expect(stderr).to.equal(
            `Error: invalid configuration file ${file}: 'runner.execute.inputs' must be a mapping\n`,
          );
        });
      });
    }
  });

  describe('closed output', function () {
    it('should not stop the run', async function () {
      const child = spawn(
        'node',
        [
          ...[bin, 'run-workflow', document, '-w', 'adoptPet', '--server', api],
          ...['--inputs', inline(inputs), '--verbose'],
        ],
        { env, cwd: emptyCwd },
      );
      child.stdout.destroy();
      child.stderr.destroy();
      const code = await new Promise<number | null>((resolve) => {
        child.on('close', resolve);
      });
      expect(code).to.equal(0);
      expect(requests).to.have.lengthOf(2);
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
      const { stdout, stderr, code } = await run([
        document,
        '-w',
        'adoptPet',
        '--workflow-id',
        'other',
      ]);
      expect(code).to.equal(2);
      expect(stdout).to.equal('');
      expect(stderr).to.equal('Error: --workflow-id can be given only once\n');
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

    // the text joined to an option can be the inputs, secrets included
    for (const { arg, error } of [
      {
        arg: '--input={"password":"hunter2"}',
        error: "error: unknown option '--input'\n(Did you mean --inputs?)\n",
      },
      {
        arg: '--input:{"password":"hunter2"}',
        error: "error: unknown option '--input'\n(Did you mean --inputs?)\n",
      },
      {
        arg: '--inputs{"password":"hunter2"}',
        error: "error: unknown option '--inputs' with text joined to its name\n",
      },
      {
        arg: '--inputs {"password":"hunter2"}',
        error: "error: unknown option '--inputs' with text joined to its name\n",
      },
      { arg: '-zhunter2', error: "error: unknown option '-z'\n" },
      { arg: '-help', error: "error: unknown option '-h'\n" },
      { arg: '-\u001b[31mhunter2', error: "error: unknown option '-'\n" },
      { arg: '--verbose=hunter2', error: "error: option '--verbose' takes no value\n" },
      { arg: '--no-color=hunter2', error: "error: option '--no-color' takes no value\n" },
      { arg: '--help=hunter2', error: "error: option '--help' takes no value\n" },
    ]) {
      it(`should report an unknown option by its name only: ${JSON.stringify(arg)}`, async function () {
        const { stdout, stderr, code } = await run([document, arg]);
        expect(code).to.equal(2);
        expect(stdout).to.equal('');
        expect(stderr).to.equal(error);
      });
    }

    for (const option of ['--server', '--config']) {
      it(`should not print the option that ${option} without a value takes as one`, async function () {
        const { stdout, stderr, code } = await run([
          document,
          '-w',
          'adoptPet',
          option,
          '--inputs={"password":"hunter2"}',
        ]);
        expect(code).to.equal(2);
        expect(stdout).to.equal('');
        expect(stderr).to.include(`${option} needs a value`);
        expect(stderr).to.not.include('hunter2');
      });
    }

    it('should report an unknown option before the command name by its name only', async function () {
      const { stdout, stderr, code } = await runProgram([
        '--input={"password":"hunter2"}',
        'run-workflow',
        document,
      ]);
      expect(code).to.equal(2);
      expect(stdout).to.equal('');
      expect(stderr).to.include("unknown option '--input'");
      expect(stderr).to.not.include('hunter2');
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

    it('should stop after loading when it comes while the document loads', async function () {
      // the signal is sent while the CLI waits for the document
      const documents = http.createServer((req, res) => {
        child.kill('SIGINT');
        setTimeout(
          () => res.end(fs.readFileSync(path.join(fixtures, path.basename(req.url!)))),
          200,
        );
      });
      let child: ReturnType<typeof spawn>;
      await withServer(documents, async (origin) => {
        child = spawn(
          'node',
          // without a workflow id, an error the interruption comes before
          [bin, 'run-workflow', `${origin}/adopt-pet.arazzo.yaml`],
          { env, cwd: emptyCwd },
        );
        let stderr = '';
        child.stderr?.on('data', (chunk) => {
          stderr += chunk;
        });
        const code = await new Promise<number | null>((resolve) => {
          child.on('close', resolve);
        });
        expect(code).to.equal(130);
        expect(stderr).to.equal('Error: the run was interrupted\n');
      });
    });
  });
});
