import { expect } from 'chai';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

// the first line of the banner, which stdout shows only on a wide terminal
const bannerLine = '██    ██ ███████ ███████';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(__dirname, '..', 'bin', 'usearazzo.mjs');
const { version } = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf-8'),
);

describe('usearazzo', function () {
  it('should print the package version with --version', async function () {
    const { stdout } = await execFileAsync('node', [bin, '--version']);
    expect(stdout).to.equal(`${version}\n`);
  });

  it('should name the Node.js version it needs on an older one', async function () {
    const older =
      "data:text/javascript,Object.defineProperty(process.versions, 'node', { value: '16.20.2' })";
    let error: { code?: number; stdout?: string; stderr?: string } = {};
    try {
      await execFileAsync('node', ['--import', older, bin, 'validate', 'a.yaml']);
    } catch (e: unknown) {
      error = e as typeof error;
    }

    expect(error.code).to.equal(2);
    expect(error.stdout).to.equal('');
    expect(error.stderr).to.equal(
      'Error: usearazzo needs Node.js 18 or newer (this is 16.20.2); upgrade Node.js\n',
    );
  });

  it('should exit with 2 for no command and for an unknown one', async function () {
    for (const [args, expected] of [
      [[], 'Usage: usearazzo'],
      [['validat'], "unknown command 'validat'"],
    ] as const) {
      const error = await execFileAsync('node', [bin, ...args]).then(
        () => undefined,
        (e: { code: number; stderr: string }) => e,
      );
      expect(error?.code).to.equal(2);
      expect(error?.stderr).to.include(expected);
    }
  });

  it('should exit with 2 when it cannot be loaded', async function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-'));
    try {
      // without the sources it imports, as a broken install
      fs.mkdirSync(path.join(dir, 'bin'));
      fs.copyFileSync(bin, path.join(dir, 'bin', 'usearazzo.mjs'));
      const error = await execFileAsync('node', [path.join(dir, 'bin', 'usearazzo.mjs')]).then(
        () => undefined,
        (e: { code: number; stderr: string }) => e,
      );
      expect(error?.code).to.equal(2);
      expect(error?.stderr).to.include('ERR_MODULE_NOT_FOUND');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('should not print the banner when stdout is not a terminal', async function () {
    for (const args of [['--help'], ['-h'], ['--version']]) {
      const { stdout } = await execFileAsync('node', [bin, ...args]);
      expect(stdout).to.not.include(bannerLine);
    }
  });

  it('should list the validate command in --help', async function () {
    const { stdout } = await execFileAsync('node', [bin, '--help']);
    expect(stdout).to.include('Usage: usearazzo');
    expect(stdout).to.match(/validate \[options\] <document>/);
  });

  it('should end --help with the links', async function () {
    const { stdout } = await execFileAsync('node', [bin, '--help']);
    expect(stdout).to.include('Docs: https://usearazzo.com/docs/cli/\n');
    expect(stdout).to.include('Issues: https://github.com/usearazzo/arazzo-toolkit/issues\n');
  });

  it('should accept --no-color', async function () {
    const { stdout } = await execFileAsync('node', [bin, '--no-color', '--help']);
    expect(stdout).to.include('--no-color');
  });

  describe('on a terminal', function () {
    // util-linux script gives the CLI a pseudo-terminal 100 columns wide; without -e
    // it exits with 0 whatever the CLI's exit code
    const onTerminal = async (command: string, env: NodeJS.ProcessEnv = {}): Promise<string> => {
      const { stdout } = await execFileAsync(
        'script',
        ['-qc', `stty cols 100; node ${bin} ${command}`, '/dev/null'],
        { env: { ...process.env, ...env } },
      );
      return stdout;
    };

    before(function () {
      if (process.platform !== 'linux') this.skip();
    });

    it('should print the banner by default, over the help of every command', async function () {
      for (const command of ['--help', 'validate --help', 'run-workflow --help']) {
        expect(await onTerminal(command)).to.include(bannerLine);
      }
    });

    it('should not print the banner with --no-banner, before or after the command name', async function () {
      // without --workflow-id, run-workflow prints the banner, then lists the ids
      const run = `run-workflow ${path.join(__dirname, 'fixtures', 'commands', 'run-workflow', 'summary.arazzo.yaml')}`;
      expect(await onTerminal(run)).to.include(bannerLine);
      expect(await onTerminal('--no-banner --help')).to.not.include(bannerLine);
      expect(await onTerminal(`--no-banner ${run}`)).to.not.include(bannerLine);
      expect(await onTerminal(`${run} --no-banner`)).to.not.include(bannerLine);
    });

    it('should not print the banner over the JSON of run-workflow', async function () {
      const run = `run-workflow ${path.join(__dirname, 'fixtures', 'commands', 'run-workflow', 'summary.arazzo.yaml')}`;
      for (const json of ['--json', '--format json']) {
        expect(await onTerminal(`${run} ${json}`)).to.not.include(bannerLine);
      }
    });

    it('should not print the banner with USEARAZZO_BANNER=false', async function () {
      const stdout = await onTerminal('--help', { USEARAZZO_BANNER: 'false' });
      expect(stdout).to.not.include(bannerLine);
    });
  });

  it('should list the run-workflow command in --help', async function () {
    const { stdout } = await execFileAsync('node', [bin, '--help']);
    expect(stdout).to.match(/run-workflow \[options\] <document>/);
  });
});
