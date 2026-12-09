import { expect } from 'chai';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import ora from 'ora';
import { ArazzoRunner, Redactor, type ArazzoRunnerEvent, type HTTPClient } from '@usearazzo/runner';

import Masking from '../../../src/commands/run-workflow/masking.ts';
import LiveProgress from '../../../src/commands/run-workflow/progress.ts';
import { stripAnsi } from '../../../src/terminal.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.resolve(__dirname, '..', '..', 'fixtures', 'commands', 'run-workflow');
const document = path.join(fixtures, 'live-progress.arazzo.yaml');

// collects what a spinner draws; not a terminal, so ora hooks no stream of the process
class Collector extends Writable {
  text = '';
  override _write(chunk: Buffer, _encoding: string, callback: () => void): void {
    this.text += chunk.toString();
    callback();
  }
}

// a spinner that draws nothing: the line is read from LiveProgress.text
const offSpinner = () => ora({ isEnabled: false, stream: new Collector() });

interface Recorded {
  lines: string[];
  progress: LiveProgress;
}

// runs the main workflow of the fixture with a clock that moves only when told: every
// request takes 3 s, pet 1 is found and pet 2 is not, and the retry waits are recorded
// 4 s into the wait without waiting
const runRecorded = async (progress?: LiveProgress): Promise<Recorded> => {
  let clock = 0;
  const lines: string[] = [];
  const live =
    progress ??
    new LiveProgress({ masking: Masking.off(), spinner: offSpinner(), now: () => clock });
  const record = (label: string): void => {
    lines.push(`${label}: ${stripAnsi(live.text)}`);
  };
  const httpClient: HTTPClient = async (request) => {
    clock += 3000;
    record('request in flight');
    const found = request.url.endsWith('/pets/1');
    return new Response(JSON.stringify(found ? { name: 'Rex' } : {}), {
      status: found ? 200 : 404,
      headers: { 'content-type': 'application/json' },
    });
  };
  const sleep = async (): Promise<void> => {
    clock += 4000;
    record('retry wait');
  };
  const observer = (event: ArazzoRunnerEvent): void => {
    live.observer(event);
    if (['step:start', 'step:settled', 'retry:wait', 'document:load:start'].includes(event.type)) {
      record(event.type);
    }
  };
  const runner = await ArazzoRunner.load(document, { httpClient, observer, sleep });
  await runner.execute('main');
  return { lines, progress: live };
};

describe('LiveProgress', function () {
  it('should show what is in flight as the run goes on', async function () {
    const { lines, progress } = await runRecorded();

    expect(lines.filter((line) => !line.startsWith('document:load'))).to.deep.equal([
      'step:start: Step called',
      'step:start: Step called › getPet',
      'request in flight: Step called › getPet  GET /pets/{petId}  3 s',
      'step:settled: Step called  3 s',
      'step:settled: ',
      'step:start: Step flaky',
      'request in flight: Step flaky  GET /pets/{petId}  3 s',
      'retry:wait: Step flaky  attempt 2 in 7 s',
      'retry wait: Step flaky  attempt 2 in 3 s',
      'request in flight: Step flaky  attempt 2  GET /pets/{petId}  3 s',
      'step:settled: ',
    ]);
    expect(progress.text).to.equal('');
  });

  it('should show the document that loads', async function () {
    const { lines } = await runRecorded();

    expect(lines).to.include(`document:load:start: Loading ${document}`);
  });

  it('should leave out the seconds of a step that has run for less than one', function () {
    const progress = new LiveProgress({
      masking: Masking.off(),
      spinner: offSpinner(),
      now: () => 999,
    });
    progress.observer({ type: 'step:start', stepId: 'login' } as unknown as ArazzoRunnerEvent);

    expect(stripAnsi(progress.text)).to.equal('Step login');
  });

  it('should mask the secrets of a URL it shows', function () {
    const masking = new Masking({ executeOptions: {}, redactor: new Redactor() });
    const progress = new LiveProgress({ masking, spinner: offSpinner() });
    progress.observer({
      type: 'document:load:start',
      uri: 'https://alice:hunter2@example.com/doc.yaml?token=s3cr3t&v=2',
    } as unknown as ArazzoRunnerEvent);

    expect(progress.text)
      .to.include('v=2')
      .and.not.match(/s3cr3t|hunter2/);
  });

  it('should write control characters of an id visibly', function () {
    const progress = new LiveProgress({ masking: Masking.off(), spinner: offSpinner() });
    progress.observer({ type: 'step:start', stepId: 'a\x1b[2Kb' } as unknown as ArazzoRunnerEvent);

    expect(stripAnsi(progress.text)).to.equal('Step a\\x1b[2Kb');
  });

  it('should draw nothing where the spinner is off', async function () {
    const stream = new Collector();
    const spinner = ora({ isEnabled: false, stream });
    await runRecorded(new LiveProgress({ masking: Masking.off(), spinner }));

    expect(stream.text).to.equal('');
  });

  it('should stop drawing once the run has ended', async function () {
    const stream = new Collector();
    const spinner = ora({ isEnabled: true, stream, discardStdin: false, hideCursor: false });
    await runRecorded(new LiveProgress({ masking: Masking.off(), spinner }));

    expect(stream.text).to.include('Step');
    expect(spinner.isSpinning).to.equal(false);
  });

  it('should not stop the run when the line cannot be drawn', async function () {
    const spinner = ora({ isEnabled: true, stream: new Collector(), discardStdin: false });
    spinner.start = () => {
      throw new Error('cannot draw');
    };
    const { lines } = await runRecorded(new LiveProgress({ masking: Masking.off(), spinner }));

    expect(lines.at(-1)).to.equal('step:settled: ');
  });
});
