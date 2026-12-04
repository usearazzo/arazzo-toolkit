import { expect } from 'chai';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

// the first line of the banner, which stdout shows only on a wide terminal
const bannerLine = '██╗   ██╗███████╗███████╗';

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

  it('should list the run-workflow command in --help', async function () {
    const { stdout } = await execFileAsync('node', [bin, '--help']);
    expect(stdout).to.match(/run-workflow \[options\] <document>/);
  });
});
