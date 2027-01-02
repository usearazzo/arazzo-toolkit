import { expect } from 'chai';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';

import { errorMessage } from '../../../src/errors.ts';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(__dirname, '..', '..', '..', 'bin', 'usearazzo.mjs');
const fixtures = path.resolve(__dirname, '..', '..', 'fixtures', 'commands', 'validate');
const validYAML = path.join(fixtures, 'arazzo-full-valid.yaml');
const validJSON = path.join(fixtures, 'arazzo-full-valid.json');
const invalidYAML = path.join(fixtures, 'arazzo-full-invalid.yaml');
const invalidJSON = path.join(fixtures, 'arazzo-invalid.json');
const warningsYAML = path.join(fixtures, 'arazzo-warnings.yaml');
const schemaInvalidYAML = path.join(fixtures, 'arazzo-schema-invalid.yaml');

// force NO_COLOR so the stylish formatter's chalk output is deterministic. CI
// sets FORCE_COLOR, which overrides NO_COLOR (and makes Node warn on stderr), so
// both inherited color variables are dropped first.
const baseEnv = { ...process.env };
delete baseEnv.FORCE_COLOR;
delete baseEnv.NO_COLOR;
const env = { ...baseEnv, NO_COLOR: '1' };

// every run gets an empty working directory by default, so a configuration file
// lying around in the package directory can never leak into a test
let emptyCwd: string;

interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

const run = (args: string[], cwd = emptyCwd): Promise<{ stdout: string; stderr: string }> => {
  return execFileAsync('node', [bin, 'validate', ...args], { env, cwd });
};

const runExpectFailure = async (args: string[], cwd = emptyCwd): Promise<RunResult> => {
  try {
    await execFileAsync('node', [bin, 'validate', ...args], { env, cwd });
  } catch (error: unknown) {
    const e = error as RunResult;
    return { stdout: e.stdout, stderr: e.stderr, code: e.code };
  }
  throw new Error('Expected command to fail');
};

const withTmpDir = async (body: (dir: string) => Promise<void>): Promise<void> => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-'));
  try {
    await body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const codes = (stdout: string): Array<string | number> =>
  JSON.parse(stdout).map((diagnostic: { code?: string | number }) => diagnostic.code);

describe('usearazzo validate', function () {
  before(function () {
    emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-cwd-'));
  });

  after(function () {
    fs.rmSync(emptyCwd, { recursive: true, force: true });
  });

  describe('valid documents', function () {
    it('should report no problems for a valid YAML document', async function () {
      const { stdout } = await run([validYAML]);
      expect(stdout).to.equal('No problems found\n');
    });

    it('should report no problems for a valid JSON document', async function () {
      const { stdout } = await run([validJSON]);
      expect(stdout).to.equal('No problems found\n');
    });

    it('should write nothing to stderr for a valid document', async function () {
      const { stderr } = await run([validYAML]);
      expect(stderr).to.equal('');
    });
  });

  describe('invalid documents', function () {
    it('should fail with diagnostics for an invalid YAML document', async function () {
      const { stdout, code } = await runExpectFailure([invalidYAML]);
      expect(code).to.equal(1);
      expect(stdout).to.include("should always have a 'title'");
    });

    it('should fail with diagnostics for an invalid JSON document', async function () {
      const { stdout, code } = await runExpectFailure([invalidJSON]);
      expect(code).to.equal(1);
      expect(stdout).to.include("should always have a 'title'");
    });

    it('should report the file and a 1-based line:column location', async function () {
      const { stdout } = await runExpectFailure([invalidYAML]);
      const lines = stdout.split('\n');
      expect(lines[0]).to.equal(invalidYAML);
      expect(lines[1]).to.match(/^ {2}2:1-2:5\s+error\s+9010200\s+should always have a 'title'$/);
    });

    it('should align the severity column across severities', async function () {
      const { stdout } = await runExpectFailure([invalidYAML]);
      const rows = stdout.split('\n').filter((line) => /^ {2}\d/.test(line));
      const codeColumns = new Set(rows.map((row) => row.search(/\d{5,}/)));
      expect(codeColumns.size).to.equal(1);
    });

    it('should reject a document that is not an Arazzo document', async function () {
      const { stdout, code } = await runExpectFailure([
        path.join(fixtures, 'petstore.openapi.json'),
      ]);
      expect(code).to.equal(1);
      expect(stdout).to.include('not recognized as an Arazzo Specification');
    });
  });

  describe('--format option', function () {
    it('should default to the stylish formatter', async function () {
      const { stdout } = await runExpectFailure([invalidYAML]);
      expect(stdout).to.match(/✖ 22 problems \(21 errors, 1 warning\)/);
    });

    it('should render diagnostics as JSON with --format json', async function () {
      const { stdout } = await runExpectFailure([invalidYAML, '--format', 'json']);
      const diagnostics = JSON.parse(stdout);
      expect(diagnostics).to.be.an('array').with.lengthOf(22);
      expect(diagnostics[0]).to.include.keys('message', 'range', 'severity', 'code');
    });

    it('should emit an empty JSON array for a valid document', async function () {
      const { stdout } = await run([validYAML, '--format', 'json']);
      expect(JSON.parse(stdout)).to.deep.equal([]);
    });

    it('should treat --json as shorthand for --format json', async function () {
      const { stdout } = await runExpectFailure([invalidYAML, '--json']);
      expect(JSON.parse(stdout)).to.be.an('array').that.is.not.empty;
    });

    it('should accept the same format for stdout more than once', async function () {
      const { stdout } = await run([validYAML, '-f', 'json', '-f', 'json', '--json']);
      expect(JSON.parse(stdout)).to.deep.equal([]);
    });

    it('should reject two formats for stdout', async function () {
      for (const [args, named] of [
        [['--format', 'stylish', '--json'], 'stylish and json'],
        [['-f', 'json', '-f', 'stylish'], 'json and stylish'],
        [['-f', 'stylish', '-f', 'json', '--json'], 'stylish and json'],
      ] as const) {
        const { stdout, stderr, code } = await runExpectFailure([validYAML, ...args]);
        expect(code).to.equal(2);
        expect(stdout).to.equal('');
        expect(stderr).to.include(`stdout shows one format, but got ${named}`);
      }
    });

    it('should reject an unknown format', async function () {
      const { stderr, code } = await runExpectFailure([validYAML, '--format', 'bogus']);
      expect(code).to.equal(2);
      expect(stderr).to.include('Allowed formats are stylish, json.');
    });
  });

  describe('--format option with a file', function () {
    it('should write each file next to what stdout shows', async function () {
      await withTmpDir(async (dir) => {
        const [json, text] = [path.join(dir, 'a=b.json'), path.join(dir, 'report.txt')];
        const args = [invalidYAML, '-f', `json=${json}`, `--format=stylish=${text}`];
        const { stdout, stderr, code } = await runExpectFailure(args);
        expect(code).to.equal(1);
        expect(stderr).to.equal('');
        expect(stdout).to.match(/✖ 22 problems/);
        expect(fs.readFileSync(text, 'utf-8')).to.equal(stdout);
        expect(JSON.parse(fs.readFileSync(json, 'utf-8'))).to.have.lengthOf(22);
      });
    });

    it('should leave stdout to --json', async function () {
      await withTmpDir(async (dir) => {
        const file = path.join(dir, 'report.txt');
        const { stdout } = await run([validYAML, '--json', '-f', `stylish=${file}`]);
        expect(JSON.parse(stdout)).to.deep.equal([]);
        expect(fs.readFileSync(file, 'utf-8')).to.equal('No problems found\n');
      });
    });

    it('should exit with 2 for a file it cannot write, before validating', async function () {
      await withTmpDir(async (dir) => {
        const [bad, good] = [path.join(dir, 'missing', 'out.json'), path.join(dir, 'out.json')];
        const args = ['-f', `json=${good}`, '-f', `json=${bad}`];
        const { stdout, stderr, code } = await runExpectFailure([invalidYAML, ...args]);
        expect(code).to.equal(2);
        expect(stdout).to.equal('');
        expect(stderr).to.include(`Error: failed to write ${bad}`);
        expect(fs.existsSync(good)).to.equal(false);
      });
    });

    it('should exit with 1 for a document that cannot be parsed', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, 'broken.yaml'), 'arazzo: [');
        const { stdout, code } = await runExpectFailure(['broken.yaml'], dir);
        expect(code).to.equal(1);
        expect(stdout).to.include('1 problem');
      });
    });

    it('should write to a named pipe, opened once', async function () {
      if (process.platform === 'win32') this.skip();
      await withTmpDir(async (dir) => {
        // opened for the check as well, the pipe would end for its reader there
        const script = 'mkfifo p; cat p > read.json & "$@" -f json=p; code=$?; wait; exit $code';
        await execFileAsync('bash', ['-c', script, 'bash', 'node', bin, 'validate', validYAML], {
          env,
          cwd: dir,
          timeout: 20_000,
        });
        expect(fs.readFileSync(path.join(dir, 'read.json'), 'utf-8')).to.equal('[]\n');
      });
    });

    it('should keep the file for a configuration that changes the directory', async function () {
      await withTmpDir(async (dir) => {
        fs.mkdirSync(path.join(dir, 'other'));
        fs.writeFileSync(
          path.join(dir, 'usearazzo.config.mjs'),
          "process.chdir('other');\nexport default {};\n",
        );
        await run([validYAML, '-f', 'json=out.json'], dir);
        expect(fs.existsSync(path.join(dir, 'out.json'))).to.equal(true);
        expect(fs.readdirSync(path.join(dir, 'other'))).to.be.empty;
      });
    });

    it('should write the other files when writing one fails', async function () {
      // every write to it fails as on a full disk
      if (!fs.existsSync('/dev/full')) this.skip();
      await withTmpDir(async (dir) => {
        const good = path.join(dir, 'out.json');
        const args = ['-f', 'stylish=/dev/full', '-f', `json=${good}`];
        const valid = await runExpectFailure([validYAML, ...args]);
        expect(valid.code).to.equal(2);
        expect(valid.stdout).to.equal('No problems found\n');
        expect(valid.stderr).to.include('Error: failed to write /dev/full: ENOSPC');
        expect(JSON.parse(fs.readFileSync(good, 'utf-8'))).to.deep.equal([]);
        // the problems of the document come first
        expect((await runExpectFailure([invalidYAML, ...args])).code).to.equal(1);
      });
    });

    it('should reject stdout as a file', async function () {
      if (!fs.existsSync('/dev/stdout')) this.skip();
      const { stdout, stderr, code } = await runExpectFailure([
        ...[validYAML, '-f', 'json=/dev/stdout'],
      ]);
      expect(code).to.equal(2);
      expect(stdout).to.equal('');
      expect(stderr).to.include('Error: a --format file must differ from stdout');
    });

    it('should refuse to overwrite a file it reads, or an alias of it', async function () {
      await withTmpDir(async (dir) => {
        const original = fs.readFileSync(validYAML, 'utf-8');
        const file = (name: string, content: string): string => {
          fs.writeFileSync(path.join(dir, name), content);
          return path.join(dir, name);
        };
        const input = file('arazzo.yaml', original);
        const config = file('custom.yaml', '{}');
        const found = file('usearazzo.json', '{}');
        const link = path.join(dir, 'link.yaml');
        fs.symlinkSync(input, link);
        for (const [args, what] of [
          [['-f', `json=${input}`], 'the document'],
          [['-f', `json=${link}`], 'the document'],
          [['-c', config, '-f', `json=${config}`], 'a configuration file'],
          [['-f', 'json=usearazzo.json'], 'a configuration file'],
        ] as const) {
          const { stdout, stderr, code } = await runExpectFailure([input, ...args], dir);
          expect(code).to.equal(2);
          expect(stdout).to.equal('');
          expect(stderr).to.include(`Error: a --format file must differ from ${what}`);
        }
        expect(fs.readFileSync(input, 'utf-8')).to.equal(original);
        expect(fs.readFileSync(config, 'utf-8')).to.equal('{}');
        expect(fs.readFileSync(found, 'utf-8')).to.equal('{}');
      });
    });

    it('should never write ANSI color codes to a file, even under FORCE_COLOR', async function () {
      await withTmpDir(async (dir) => {
        const outFile = path.join(dir, 'report.txt');
        // non-zero exit expected: the document has errors
        await execFileAsync('node', [bin, 'validate', invalidYAML, '-f', `stylish=${outFile}`], {
          env: { ...baseEnv, FORCE_COLOR: '1' },
          cwd: emptyCwd,
        }).catch((error: unknown) => error);
        const content = fs.readFileSync(outFile, 'utf-8');
        expect(content).to.not.include(String.fromCharCode(27));
        expect(content).to.include("should always have a 'title'");
      });
    });
  });

  describe('colour', function () {
    // the stylish output of a document with errors, which exits 1
    const stylish = async (
      extraEnv: Record<string, string>,
      args: string[] = [],
    ): Promise<string> => {
      const { stdout } = await execFileAsync('node', [bin, ...args, 'validate', invalidYAML], {
        env: { ...baseEnv, FORCE_COLOR: '1', ...extraEnv },
        cwd: emptyCwd,
      }).catch((error: unknown) => error as RunResult);
      expect(stdout).to.include("should always have a 'title'");
      return stdout;
    };
    const ansi = String.fromCharCode(27);

    it('should colour the output under FORCE_COLOR', async function () {
      expect(await stylish({})).to.include(ansi);
    });

    it('should not colour the output with NO_COLOR, even under FORCE_COLOR', async function () {
      expect(await stylish({ NO_COLOR: '1' })).to.not.include(ansi);
    });

    it('should colour the output with an empty NO_COLOR', async function () {
      expect(await stylish({ NO_COLOR: '' })).to.include(ansi);
    });

    it('should not colour the output with --no-color, before or after the command name', async function () {
      expect(await stylish({}, ['--no-color'])).to.not.include(ansi);
      const { stdout } = await execFileAsync('node', [bin, 'validate', invalidYAML, '--no-color'], {
        env: { ...baseEnv, FORCE_COLOR: '1' },
        cwd: emptyCwd,
      }).catch((error: unknown) => error as RunResult);
      expect(stdout).to.include("should always have a 'title'");
      expect(stdout).to.not.include(ansi);
    });
  });

  describe('help', function () {
    it('should end with examples and the links', async function () {
      const { stdout } = await run(['--help']);
      expect(stdout).to.include('Usage: usearazzo validate [options] <document>');
      expect(stdout).to.include('\nExamples:\n  usearazzo validate ');
      expect(stdout).to.include('Docs: https://usearazzo.com/docs/cli/\n');
      expect(stdout).to.include('Issues: https://github.com/usearazzo/arazzo-toolkit/issues\n');
    });
  });

  describe('--json-schema-validation option', function () {
    it('should not run JSON Schema validation by default', async function () {
      const { stdout } = await runExpectFailure([schemaInvalidYAML, '--json']);
      expect(codes(stdout)).to.not.include('json-schema');
    });

    it('should run JSON Schema validation when enabled', async function () {
      const { stdout } = await runExpectFailure([
        schemaInvalidYAML,
        '--json-schema-validation',
        '--json',
      ]);
      expect(codes(stdout)).to.include('json-schema');
    });
  });

  describe('--max-problems option', function () {
    it('should cap the number of reported diagnostics', async function () {
      const { stdout } = await runExpectFailure([invalidYAML, '--max-problems', '1', '--json']);
      expect(JSON.parse(stdout)).to.have.lengthOf(1);
    });

    it('should note the cap in the stylish output', async function () {
      const { stdout } = await runExpectFailure([invalidYAML, '--max-problems', '2']);
      expect(stdout).to.include('(showing 2 of 22 problems)');
    });

    it('should still exit non-zero when the cap hides every error', async function () {
      // the first diagnostic in sort order is a hint; the only error comes after it
      const { stdout, code } = await runExpectFailure([
        schemaInvalidYAML,
        '--max-problems',
        '1',
        '--json',
      ]);
      expect(JSON.parse(stdout).map((d: { severity: number }) => d.severity)).to.deep.equal([4]);
      expect(code).to.equal(1);
    });

    it('should reject a value with trailing characters', async function () {
      const { stderr, code } = await runExpectFailure([validYAML, '--max-problems', '1abc']);
      expect(code).to.equal(2);
      expect(stderr).to.include('must be a positive integer');
    });

    it('should reject a non-numeric value', async function () {
      const { stderr, code } = await runExpectFailure([validYAML, '--max-problems', 'abc']);
      expect(code).to.equal(2);
      expect(stderr).to.include('must be a positive integer');
    });
  });

  describe('--fail-severity option', function () {
    it('should exit 0 for a document with only warnings by default', async function () {
      const { stdout } = await run([warningsYAML]);
      expect(stdout).to.include('⚠ 5 problems (3 warnings, 2 hints)');
    });

    it('should exit non-zero for warnings with --fail-severity warning', async function () {
      const { code } = await runExpectFailure([warningsYAML, '--fail-severity', 'warning']);
      expect(code).to.equal(1);
    });

    it('should exit non-zero for hints with --fail-severity hint', async function () {
      const { code } = await runExpectFailure([warningsYAML, '--fail-severity', 'hint']);
      expect(code).to.equal(1);
    });

    it('should reject an unknown severity', async function () {
      const { stderr, code } = await runExpectFailure([validYAML, '--fail-severity', 'bogus']);
      expect(code).to.equal(2);
      expect(stderr).to.include('Allowed choices are error, warning, info, hint');
    });
  });

  describe('configuration file', function () {
    const schemaValidationConfig = {
      validator: { languageService: { validationContext: { jsonSchemaValidation: true } } },
    };

    it('should pick up .usearazzo.yaml from the working directory', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.yaml'),
          'validator:\n  languageService:\n    validationContext:\n      jsonSchemaValidation: true\n',
        );
        const { stdout } = await runExpectFailure([schemaInvalidYAML, '--json'], dir);
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should pick up .usearazzo.json from the working directory', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.json'), JSON.stringify(schemaValidationConfig));
        const { stdout } = await runExpectFailure([schemaInvalidYAML, '--json'], dir);
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should pick up a configuration file without the leading dot', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, 'usearazzo.yml'), JSON.stringify(schemaValidationConfig));
        const { stdout } = await runExpectFailure([schemaInvalidYAML, '--json'], dir);
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should prefer .usearazzo.yaml over the other file names', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.yaml'), '{}');
        fs.writeFileSync(path.join(dir, '.usearazzo.json'), JSON.stringify(schemaValidationConfig));
        const { stdout } = await runExpectFailure([schemaInvalidYAML, '--json'], dir);
        expect(codes(stdout)).to.not.include('json-schema');
      });
    });

    it('should not search parent directories', async function () {
      await withTmpDir(async (dir) => {
        const child = path.join(dir, 'child');
        fs.mkdirSync(child);
        fs.writeFileSync(path.join(dir, '.usearazzo.json'), JSON.stringify(schemaValidationConfig));
        const { stdout } = await runExpectFailure([schemaInvalidYAML, '--json'], child);
        expect(codes(stdout)).to.not.include('json-schema');
      });
    });

    it('should load the file given by --config, relative to the working directory', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, 'custom.json'), JSON.stringify(schemaValidationConfig));
        const { stdout } = await runExpectFailure(
          [schemaInvalidYAML, '--config', 'custom.json', '--json'],
          dir,
        );
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should let --config win over a discovered configuration file', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.json'), JSON.stringify(schemaValidationConfig));
        fs.writeFileSync(path.join(dir, 'empty.yaml'), '');
        const { stdout } = await runExpectFailure(
          [schemaInvalidYAML, '-c', 'empty.yaml', '--json'],
          dir,
        );
        expect(codes(stdout)).to.not.include('json-schema');
      });
    });

    it('should pass the language service context through to the validator', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.yaml'),
          'validator:\n  languageService:\n    validationContext:\n      semanticValidation: false\n',
        );
        const { stdout } = await run([invalidYAML], dir);
        expect(stdout).to.equal('No problems found\n');
      });
    });

    it('should let --json-schema-validation override the configuration file', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.yaml'),
          'validator:\n  languageService:\n    validationContext:\n      jsonSchemaValidation: false\n',
        );
        const { stdout } = await runExpectFailure(
          [schemaInvalidYAML, '--json-schema-validation', '--json'],
          dir,
        );
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should fail when the file given by --config does not exist', async function () {
      const { stderr, code } = await runExpectFailure([validYAML, '-c', 'missing.yaml']);
      expect(code).to.equal(2);
      expect(stderr).to.include('Error: failed to load configuration file');
      expect(stderr).to.include('missing.yaml');
    });

    it('should fail for a configuration file that is not valid YAML', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.yaml'), 'validator: [\n');
        const { stderr, code } = await runExpectFailure([validYAML], dir);
        expect(code).to.equal(2);
        expect(stderr).to.include(
          `Error: configuration file ${path.join(dir, '.usearazzo.yaml')} is not valid YAML or JSON at line 2, column 1 (`,
        );
      });
    });

    it('should not print the content of an invalid configuration file', async function () {
      await withTmpDir(async (dir) => {
        const file = path.join(dir, '.usearazzo.yaml');
        fs.writeFileSync(file, 'validator:\n  password: hunter2: x\n');
        const { stderr, code } = await runExpectFailure([validYAML], dir);
        expect(code).to.equal(2);
        expect(stderr).to.equal(
          `Error: configuration file ${file} is not valid YAML or JSON at line 2, column 13 (BLOCK_AS_IMPLICIT_KEY)\n`,
        );
      });
    });

    it('should not print the content of a configuration file the parser warns about', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.yaml'),
          'validator: { languageService: { password: !hunter2 secret } }\n',
        );
        const { stderr } = await run([validYAML], dir);
        expect(stderr).to.equal('');
      });
    });

    it('should fail for a configuration file that is not a mapping', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.yaml'), '- validator\n');
        const { stderr, code } = await runExpectFailure([validYAML], dir);
        expect(code).to.equal(2);
        expect(stderr).to.include('expected a mapping');
      });
    });

    it('should fail when languageService is not a mapping', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, '.usearazzo.yaml'),
          'validator:\n  languageService: true\n',
        );
        const { stderr, code } = await runExpectFailure([validYAML], dir);
        expect(code).to.equal(2);
        expect(stderr).to.include("'validator.languageService' must be a mapping");
      });
    });
  });

  describe('JavaScript configuration file', function () {
    const schemaValidation =
      '{ validator: { languageService: { validationContext: { jsonSchemaValidation: true } } } }';
    const esm = `export default ${schemaValidation};\n`;
    const cjs = `module.exports = ${schemaValidation};\n`;

    const runIn = (
      dir: string,
      args: string[],
      extraEnv: Record<string, string> = {},
    ): Promise<RunResult> =>
      execFileAsync('node', [bin, 'validate', ...args], { env: { ...env, ...extraEnv }, cwd: dir })
        .then(({ stdout, stderr }) => ({ stdout, stderr, code: 0 }))
        .catch((error: RunResult) => ({
          stdout: error.stdout,
          stderr: error.stderr,
          code: error.code,
        }));

    it('should load usearazzo.config.mjs', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, 'usearazzo.config.mjs'), esm);
        const { stdout, stderr } = await runIn(dir, [schemaInvalidYAML, '--json']);
        expect(codes(stdout)).to.include('json-schema');
        expect(stderr).to.equal('');
      });
    });

    it('should load usearazzo.config.cjs', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, 'usearazzo.config.cjs'), cjs);
        const { stdout } = await runIn(dir, [schemaInvalidYAML, '--json']);
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should load usearazzo.config.js', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }');
        fs.writeFileSync(path.join(dir, 'usearazzo.config.js'), esm);
        const { stdout } = await runIn(dir, [schemaInvalidYAML, '--json']);
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should resolve a default export that is a promise', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(
          path.join(dir, 'usearazzo.config.cjs'),
          `module.exports = Promise.resolve(${schemaValidation});\n`,
        );
        const { stdout } = await runIn(dir, [schemaInvalidYAML, '--json']);
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should load a JavaScript file given by --config from another directory', async function () {
      await withTmpDir(async (dir) => {
        const config = path.join(dir, 'custom.mjs');
        fs.writeFileSync(config, esm);
        const { stdout } = await runIn(emptyCwd, [schemaInvalidYAML, '-c', config, '--json']);
        expect(codes(stdout)).to.include('json-schema');
      });
    });

    it('should prefer a JavaScript configuration and name every ignored file', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, 'usearazzo.config.mjs'), esm);
        fs.writeFileSync(path.join(dir, 'usearazzo.config.cjs'), 'module.exports = {};\n');
        fs.writeFileSync(path.join(dir, '.usearazzo.yaml'), '{}');
        const { stdout, stderr } = await runIn(dir, [schemaInvalidYAML, '--json']);
        expect(codes(stdout)).to.include('json-schema');
        expect(stderr.trimEnd().split('\n')).to.deep.equal([
          'Warning: using configuration file usearazzo.config.mjs, ignoring usearazzo.config.cjs',
          'Warning: using configuration file usearazzo.config.mjs, ignoring .usearazzo.yaml',
        ]);
      });
    });

    it('should warn about an ignored YAML/JSON configuration file', async function () {
      await withTmpDir(async (dir) => {
        fs.writeFileSync(path.join(dir, '.usearazzo.json'), '{}');
        fs.writeFileSync(path.join(dir, 'usearazzo.yaml'), '{}');
        const { stderr } = await runIn(dir, [validYAML]);
        expect(stderr).to.equal(
          'Warning: using configuration file .usearazzo.json, ignoring usearazzo.yaml\n',
        );
      });
    });

    describe('turned off', function () {
      it('should skip a JavaScript configuration with --no-js-config', async function () {
        await withTmpDir(async (dir) => {
          fs.writeFileSync(path.join(dir, 'usearazzo.config.mjs'), esm);
          const { stdout, stderr } = await runIn(dir, [
            schemaInvalidYAML,
            '--no-js-config',
            '--json',
          ]);
          expect(codes(stdout)).to.not.include('json-schema');
          expect(stderr).to.equal(
            'Warning: JavaScript configuration is turned off, skipping usearazzo.config.mjs\n',
          );
        });
      });

      it('should skip a JavaScript configuration with USEARAZZO_JS_CONFIG=false', async function () {
        await withTmpDir(async (dir) => {
          fs.writeFileSync(path.join(dir, 'usearazzo.config.mjs'), esm);
          const { stdout, stderr } = await runIn(dir, [schemaInvalidYAML, '--json'], {
            USEARAZZO_JS_CONFIG: 'false',
          });
          expect(codes(stdout)).to.not.include('json-schema');
          expect(stderr).to.include('skipping usearazzo.config.mjs');
        });
      });

      it('should load a JavaScript configuration with USEARAZZO_JS_CONFIG=true', async function () {
        await withTmpDir(async (dir) => {
          fs.writeFileSync(path.join(dir, 'usearazzo.config.mjs'), esm);
          const { stdout, stderr } = await runIn(dir, [schemaInvalidYAML, '--json'], {
            USEARAZZO_JS_CONFIG: 'true',
          });
          expect(codes(stdout)).to.include('json-schema');
          expect(stderr).to.equal('');
        });
      });

      for (const value of ['0', 'off', 'FALSE', '']) {
        it(`should fail for USEARAZZO_JS_CONFIG=${value}`, async function () {
          await withTmpDir(async (dir) => {
            fs.writeFileSync(path.join(dir, 'usearazzo.config.mjs'), esm);
            const { stderr, code } = await runIn(dir, [validYAML], {
              USEARAZZO_JS_CONFIG: value,
            });
            expect(code).to.equal(2);
            expect(stderr).to.equal(
              `Error: invalid USEARAZZO_JS_CONFIG value "${value}": expected true or false\n`,
            );
          });
        });
      }

      it('should still load a YAML configuration next to a skipped one', async function () {
        await withTmpDir(async (dir) => {
          fs.writeFileSync(path.join(dir, 'usearazzo.config.mjs'), 'export default {};\n');
          fs.writeFileSync(
            path.join(dir, '.usearazzo.json'),
            '{ "validator": { "languageService": { "validationContext": { "jsonSchemaValidation": true } } } }',
          );
          const { stdout, stderr } = await runIn(dir, [
            schemaInvalidYAML,
            '--no-js-config',
            '--json',
          ]);
          expect(codes(stdout)).to.include('json-schema');
          expect(stderr).to.equal(
            'Warning: JavaScript configuration is turned off, skipping usearazzo.config.mjs\n',
          );
        });
      });

      it('should write nothing to stderr when no JavaScript configuration is present', async function () {
        const { stderr } = await runIn(emptyCwd, [validYAML, '--no-js-config']);
        expect(stderr).to.equal('');
      });

      it('should fail when --config names a JavaScript file', async function () {
        await withTmpDir(async (dir) => {
          fs.writeFileSync(path.join(dir, 'custom.mjs'), esm);
          const { stderr, code } = await runIn(dir, [validYAML, '-c', 'custom.mjs'], {
            USEARAZZO_JS_CONFIG: 'false',
          });
          expect(code).to.equal(2);
          expect(stderr).to.equal(
            `Error: cannot load configuration file ${path.join(dir, 'custom.mjs')}: JavaScript configuration is turned off (--no-js-config or USEARAZZO_JS_CONFIG)\n`,
          );
        });
      });
    });

    describe('errors', function () {
      const failWith = async (source: string, expected: string): Promise<void> => {
        await withTmpDir(async (dir) => {
          const config = path.join(dir, 'usearazzo.config.mjs');
          fs.writeFileSync(config, source);
          const { stderr, code } = await runIn(dir, [validYAML]);
          expect(code).to.equal(2);
          expect(stderr).to.equal(`Error: ${expected.replace('<file>', config)}\n`);
        });
      };

      it('should fail for a default export that is not a plain object', async function () {
        await failWith(
          'export default [];\n',
          'invalid configuration file <file>: expected a plain object',
        );
      });

      it('should fail for a module without a default export', async function () {
        await failWith(
          'export const validator = {};\n',
          'invalid configuration file <file>: expected a default export',
        );
      });

      it('should fail for a module that throws while it is imported', async function () {
        await failWith(
          "throw new Error('boom');\n",
          'failed to load configuration file <file>: boom',
        );
      });

      it('should fail for a default export that is a rejected promise', async function () {
        await failWith(
          "export default Promise.reject(new Error('boom'));\n",
          'failed to load configuration file <file>: boom',
        );
      });

      it('should fail for an unknown top-level key', async function () {
        await failWith(
          'export default { validator: {}, runnr: {} };\n',
          "invalid configuration file <file>: unknown key 'runnr'",
        );
      });

      it('should fail for an unknown key under validator', async function () {
        await failWith(
          'export default { validator: { languageServices: {} } };\n',
          "invalid configuration file <file>: unknown key 'validator.languageServices'",
        );
      });

      it('should fail for an unknown top-level key in a YAML file', async function () {
        await withTmpDir(async (dir) => {
          fs.writeFileSync(path.join(dir, '.usearazzo.yaml'), 'languageService: {}\n');
          const { stderr, code } = await runIn(dir, [validYAML]);
          expect(code).to.equal(2);
          expect(stderr).to.equal(
            `Error: invalid configuration file ${path.join(dir, '.usearazzo.yaml')}: unknown key 'languageService'\n`,
          );
        });
      });
    });

    it('should resolve imports of the toolkit packages without a local install', async function () {
      await withTmpDir(async (dir) => {
        // the temporary directory has no node_modules above it, so the import only
        // resolves through the CLI's redirect
        fs.writeFileSync(
          path.join(dir, 'usearazzo.config.mjs'),
          "import { defaultLanguageServiceContext } from '@usearazzo/validator';\n" +
            'export default { validator: { languageService: { validationContext: {\n' +
            '  ...defaultLanguageServiceContext.validationContext, jsonSchemaValidation: true } } } };\n',
        );
        const { stdout, stderr } = await runIn(dir, [schemaInvalidYAML, '--json']);
        expect(stderr).to.equal('');
        expect(codes(stdout)).to.include('json-schema');
      });
    });
  });

  describe('large output', function () {
    it('should emit complete, parseable JSON well beyond the pipe buffer size', async function () {
      await withTmpDir(async (dir) => {
        // every workflow lacks a workflowId and steps, producing several diagnostics each
        const workflows = Array.from(
          { length: 300 },
          (_, i) => `  - summary: workflow ${i}\n    description: workflow ${i}\n`,
        ).join('');
        const input = path.join(dir, 'many.arazzo.yaml');
        fs.writeFileSync(
          input,
          `arazzo: 1.0.1\ninfo:\n  title: Many\n  version: 1.0.0\nsourceDescriptions:\n  - name: api\n    url: https://example.com/openapi.json\n    type: openapi\nworkflows:\n${workflows}`,
        );
        // keep the test offline: the source description URL is never fetched
        const config = path.join(dir, 'offline.yaml');
        fs.writeFileSync(
          config,
          'validator:\n  languageService:\n    parseContext:\n      arazzo:\n        sourceDescriptionsResolution: false\n',
        );
        const { stdout } = await runExpectFailure([input, '--json', '-c', config]);
        expect(stdout.length).to.be.greaterThan(65536);
        expect(JSON.parse(stdout)).to.be.an('array').with.length.greaterThan(300);
      });
    });
  });

  describe('closed output', function () {
    it('should write the files and exit with 2 for a stdout it cannot write', async function () {
      if (!fs.existsSync('/dev/full')) this.skip();
      // the problems of the document come first
      for (const [document, expected] of [
        [validYAML, 2],
        [invalidYAML, 1],
      ] as const) {
        await withTmpDir(async (dir) => {
          const file = path.join(dir, 'out.json');
          const full = fs.openSync('/dev/full', 'w');
          const child = spawn('node', [bin, 'validate', document, '-f', `json=${file}`], {
            env,
            cwd: emptyCwd,
            stdio: ['ignore', full, 'pipe'],
          });
          let stderr = '';
          child.stderr?.on('data', (chunk) => {
            stderr += chunk;
          });
          const code = await new Promise((resolve) => {
            child.on('close', resolve);
          });
          fs.closeSync(full);
          expect(code).to.equal(expected);
          expect(stderr).to.match(/^Error: failed to write to stdout: .*ENOSPC.*\n$/);
          expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).to.be.an('array');
        });
      }
    });

    it('should exit with 2 for a stdout that is cut short', async function () {
      if (process.platform !== 'linux') this.skip();
      await withTmpDir(async (dir) => {
        // 1 KiB a file, of which one byte is left, and an error rather than a signal past it
        fs.writeFileSync(path.join(dir, 'out'), ' '.repeat(1023));
        const script = `trap '' XFSZ; ulimit -f 1; "$@" >> out`;
        const error = await execFileAsync(
          'bash',
          ['-c', script, 'bash', 'node', bin, 'validate', validYAML, '--json'],
          { env, cwd: dir },
        ).catch((e: RunResult) => e as RunResult);
        expect(error).to.include({ code: 2 });
        expect(error.stderr).to.match(/^Error: failed to write to stdout: EFBIG/);
      });
    });

    it('should not change the exit code', async function () {
      const child = spawn('node', [bin, 'validate', validYAML], { env, cwd: emptyCwd });
      child.stdout.destroy();
      child.stderr.destroy();
      const code = await new Promise<number | null>((resolve) => {
        child.on('close', resolve);
      });
      expect(code).to.equal(0);
    });
  });

  describe('input URIs', function () {
    // serve the fixtures directory on an ephemeral loopback port for the duration
    // of `body`, always closing the server afterward (even if the assertion throws)
    const withServer = async (
      handler: http.RequestListener,
      body: (baseURL: string) => Promise<void>,
    ): Promise<void> => {
      const server = http.createServer(handler);
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
      });
      try {
        const { port } = server.address() as AddressInfo;
        await body(`http://127.0.0.1:${port}`);
      } finally {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
    };

    const serveFixtures: http.RequestListener = (req, res) => {
      const filePath = path.join(fixtures, new URL(req.url ?? '/', 'http://x').pathname);
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200);
      res.end(fs.readFileSync(filePath));
    };

    it('should accept a file:// URL', async function () {
      const { stdout } = await run([pathToFileURL(validYAML).href]);
      expect(stdout).to.equal('No problems found\n');
    });

    it('should accept a dotfile basename', async function () {
      await withTmpDir(async (dir) => {
        const dotfile = path.join(dir, '.arazzo.yaml');
        fs.copyFileSync(validYAML, dotfile);
        fs.copyFileSync(
          path.join(fixtures, 'petstore.openapi.json'),
          path.join(dir, 'petstore.openapi.json'),
        );
        const { stdout } = await run([dotfile]);
        expect(stdout).to.equal('No problems found\n');
      });
    });

    it('should resolve a relative path against the cwd', async function () {
      const cwd = path.dirname(fixtures);
      const relative = path.relative(cwd, invalidYAML);
      const { stdout, code } = await runExpectFailure([relative, '--json'], cwd);
      expect(code).to.equal(1);
      expect(JSON.parse(stdout)).to.have.lengthOf(22);
    });

    it('should fetch and validate a document over http', async function () {
      await withServer(serveFixtures, async (baseURL) => {
        const { stdout } = await run([`${baseURL}/arazzo-full-valid.yaml`]);
        expect(stdout).to.equal('No problems found\n');
      });
    });

    it('should fail with a clean error when an http URL 404s', async function () {
      await withServer(serveFixtures, async (baseURL) => {
        const { stderr, code } = await runExpectFailure([`${baseURL}/missing.yaml`]);
        expect(code).to.equal(2);
        expect(stderr).to.include('Error: Failed to read Arazzo Document');
      });
    });
  });

  describe('error handling', function () {
    it('should fail for a non-existent file and name the root cause', async function () {
      const { stderr, code } = await runExpectFailure([path.join(fixtures, 'nonexistent.yaml')]);
      expect(code).to.equal(2);
      expect(stderr).to.include('Error: Failed to read Arazzo Document');
      expect(stderr).to.include('ENOENT');
    });

    it('should name the reasons of a cause that has errors but no message', function () {
      const refused = ['::1', '127.0.0.1'].map((host) => new Error(`connect ECONNREFUSED ${host}`));
      const messageFor = (cause: Error): string =>
        errorMessage(new Error('fetch failed', { cause }));
      expect(messageFor(new AggregateError(refused))).to.equal(
        'fetch failed: connect ECONNREFUSED ::1; connect ECONNREFUSED 127.0.0.1',
      );
      expect(messageFor(new AggregateError(refused, 'refused'))).to.equal('fetch failed: refused');
      expect(messageFor(new Error(''))).to.equal('fetch failed');
      // the message has them already, as that of a document that cannot be downloaded
      const said = refused.map(({ message }) => message).join(', ');
      expect(errorMessage(new Error(said, { cause: new AggregateError(refused) }))).to.equal(said);
    });

    it('should fail cleanly for a file: URL with a host', async function () {
      const { stderr, code } = await runExpectFailure(['file://host/arazzo.yaml']);
      expect(code).to.equal(2);
      expect(stderr).to.match(/^Error: /);
      expect(stderr).to.not.include('    at ');
    });

    it('should reject an unknown option', async function () {
      const { stderr, code } = await runExpectFailure([validYAML, '--no-semantic-validation']);
      expect(code).to.equal(2);
      expect(stderr).to.include('unknown option');
    });

    it('should report an unknown option by its name only', async function () {
      const { stderr, code } = await runExpectFailure([
        validYAML,
        '--inputs={"password":"hunter2"}',
      ]);
      expect(code).to.equal(2);
      expect(stderr).to.include("unknown option '--inputs'");
      expect(stderr).to.not.include('hunter2');
    });
  });
});
