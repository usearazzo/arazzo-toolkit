import { expect } from 'chai';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

import { supportsBuiltInValidator } from '../../../src/commands/run-workflow/action.ts';
import { maskSecrets, toMaskedJSON } from '../../../src/commands/run-workflow/output.ts';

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
const withoutDurations = (stdout: string): string => stdout.replace(/\(\d+ ms/g, '(N ms');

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
      expect(lines[7]).to.equal('✔ completed  2 steps, 3 checks  (N ms)');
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
      expect(stdout).to.match(
        /\n✖ failed {2}2 steps \(1 failed\), 3 checks \(1 failed\) {2}\(\d+ ms\)\n/,
      );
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
        /\n✖ failed {2}1 step \(1 failed\), 1 check \(1 failed\) {2}\(\d+ ms\)\nOutputs: none\n$/,
      );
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
          '\n✔ ended  2 steps (1 failed), 2 checks (1 failed)  (N ms)\n',
        );
      });
    });

    it('should leave out the checks when no criterion was evaluated', async function () {
      const ok = http.createServer((req, res) => {
        res.writeHead(200).end();
      });
      await withServer(ok, async (origin) => {
        const { stdout } = await run([summary, '-w', 'unchecked', '--server', origin]);
        expect(withoutDurations(stdout)).to.include('\n✔ completed  1 step  (N ms)\n');
      });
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
        '      200 OK  (N ms, 19 bytes)',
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
        '      200 OK  (N ms, 35 bytes)',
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
        "      ✔ $response.body#/status == 'available'\n\n✔ completed  2 steps",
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
      expect(stdout).to.match(/\n {6}401 Unauthorized {2}\(\d+ ms, 2 bytes\)\n/);
      const summary = stdout.slice(stdout.lastIndexOf('✖ failed'));
      expect(summary).to.match(
        /^✖ failed {2}1 step \(1 failed\), 1 check \(1 failed\) {2}\(\d+ ms\)\nOutputs: none\n$/,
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
      const statusLine = lines.find((line) => line.includes('200 OK'));
      expect(stepLine).to.match(ansi);
      expect(statusLine).to.match(ansi);
      // the time and the size are dim, as the other durations are
      expect(statusLine).to.match(/\[2m\(\d+ ms, 19 bytes\)/);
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
      expect(stdout).to.include(`\n      GET ${api}/pets\n      X-Limit: 5\n`);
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
        expect(stdout).to.include('\n✖ failed  2 steps (1 failed), 3 checks (1 failed)');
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
        expect(withoutDurations(stdout).split('\n').slice(1)).to.deep.equal([
          `  ✖ getPet  GET ${origin}/pets/1  (N ms)`,
          '      ✖ $statusCode == 200  ($statusCode = 500)',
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

  describe('maskSecrets', function () {
    const maskOf = (credential: unknown) =>
      maskSecrets({ api: { securities: { authorized: { scheme: credential } } } });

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

    it('should mask a security scheme named as a member of a credential', function () {
      const authorized = { username: 'key-1', password: 'key-2', token: { value: 'key-3' } };
      const mask = maskSecrets({ api: { securities: { authorized } } });
      expect(mask('key-1 key-2 key-3')).to.equal('REDACTED REDACTED REDACTED');
    });
  });

  describe('toMaskedJSON', function () {
    it('should mask values and leave keys as they are', function () {
      const authorized = { one: 'petName', two: 'status' };
      const mask = maskSecrets({ api: { securities: { authorized } } });
      const result = { outputs: { petName: 'petName', status: 'a status' } };
      expect(JSON.parse(toMaskedJSON(result, mask))).to.deep.equal({
        outputs: { petName: 'REDACTED', status: 'a REDACTED' },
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
        expect(stdout).to.include('lookUp\\x1b[2K ');
        expect(stdout).to.include('✖ getPet\\x1b[1A\\n✔ completed  GET ');
        expect(withoutDurations(stdout)).to.include('      200 OK\\x1b]0;x\\x07  (N ms, 1 byte)\n');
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
    it('should use the built-in validator only where Set has intersection', function () {
      expect(supportsBuiltInValidator({})).to.equal(false);
      expect(supportsBuiltInValidator({ intersection: () => {} })).to.equal(true);
    });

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

      it('should run with one warning when it is not installed', async function () {
        const { stderr, code } = await runWith('ERR_MODULE_NOT_FOUND', '{}', []);
        expect(code).to.equal(0);
        expect(stderr).to.equal(
          'Warning: inputs are not validated: the packages of the built-in validator are not installed: no browser\n',
        );
      });

      it('should fail with exit code 2 for any other error', async function () {
        const { stderr, code } = await runWith('ERR_OTHER', '{}', []);
        expect(code).to.equal(2);
        expect(stderr).to.equal('Error: no browser\n');
        expect(requests).to.be.empty;
      });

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
        const { stdout } = await run([...args, `petstore=${api}/named`, '--server', api]);
        expect(stdout).to.include(`first  GET ${api}/named/pets/1`);
        const other = await run([...args, `petstore=${api}`, '--server', `${api}/bare`]);
        expect(other.stdout).to.include(`second  GET ${api}/bare/pets/2`);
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
        expect(stdout).to.include('✔ completed');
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
