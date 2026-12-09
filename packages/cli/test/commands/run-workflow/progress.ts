import { expect } from 'chai';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import ora from 'ora';
import { ArazzoRunner, Redactor, type ArazzoRunnerEvent, type HTTPClient } from '@usearazzo/runner';

import Masking from '../../../src/commands/run-workflow/masking.ts';
import LiveProgress, { shouldShowProgress } from '../../../src/commands/run-workflow/progress.ts';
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

// an event with only the members LiveProgress reads
const event = (type: string, members: object): ArazzoRunnerEvent =>
  ({ type, ...members }) as unknown as ArazzoRunnerEvent;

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

  it('should show a document that loads while a step is in flight', async function () {
    const { lines } = await runRecorded();

    const source = path.join(fixtures, 'petstore.openapi.yaml');
    expect(lines).to.include(`document:load:start: Step called › getPet  loading ${source}`);
  });

  it('should keep the step a retry action references while the workflow it runs goes on', function () {
    const progress = new LiveProgress({ masking: Masking.off(), spinner: offSpinner() });
    progress.observer(event('step:start', { stepId: 'flaky' }));
    progress.observer(event('retry:reference:start', { id: 'prepare' }));
    progress.observer(event('step:start', { stepId: 'login' }));

    expect(stripAnsi(progress.text)).to.equal('Step flaky › prepare › login');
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

    // getPet within called, called, and flaky
    expect(lines.filter((line) => line.startsWith('step:settled'))).to.have.length(3);
    expect(spinner.isSpinning).to.equal(false);
  });

  it('should not draw again once stopped, with a step still in flight', function () {
    const stream = new Collector();
    const spinner = ora({ isEnabled: true, stream, discardStdin: false, hideCursor: false });
    const progress = new LiveProgress({ masking: Masking.off(), spinner });
    progress.observer(event('step:start', { stepId: 'login' }));
    expect(spinner.isSpinning).to.equal(true);

    progress.stop();
    const drawn = stream.text;
    // a run that is cancelled can still report, until the process ends
    progress.observer(event('step:start', { stepId: 'logout' }));

    expect(spinner.isSpinning).to.equal(false);
    expect(stream.text).to.equal(drawn);
  });

  it('should not show a load that failed once its step has settled', function () {
    const progress = new LiveProgress({ masking: Masking.off(), spinner: offSpinner() });
    progress.observer(event('step:start', { stepId: 'getPet' }));
    // a load that fails settles with no event
    progress.observer(event('document:load:start', { uri: 'https://example.com/missing.yaml' }));
    progress.observer(event('step:settled', { stepId: 'getPet' }));

    expect(progress.text).to.equal('');
  });

  it('should show the load that started last while two are loading', function () {
    const progress = new LiveProgress({ masking: Masking.off(), spinner: offSpinner() });
    progress.observer(event('document:load:start', { uri: 'first.yaml' }));
    progress.observer(event('document:load:start', { uri: 'second.yaml' }));
    progress.observer(event('document:load:settled', { uri: 'second.yaml' }));

    expect(stripAnsi(progress.text)).to.equal('Loading first.yaml');
  });

  it('should count the seconds of a referenced step from its start', function () {
    let clock = 0;
    const progress = new LiveProgress({
      masking: Masking.off(),
      spinner: offSpinner(),
      now: () => clock,
    });
    progress.observer(event('step:start', { stepId: 'flaky' }));
    clock = 10_000;
    progress.observer(event('retry:reference:start', { id: 'login' }));
    expect(stripAnsi(progress.text)).to.equal('Step flaky › login');

    clock = 11_500;
    expect(stripAnsi(progress.text)).to.equal('Step flaky › login  1 s');

    progress.observer(event('retry:reference:settled', { id: 'login' }));
    expect(stripAnsi(progress.text)).to.equal('Step flaky');
  });
});

describe('shouldShowProgress', function () {
  it('should show the line by default', function () {
    expect(shouldShowProgress(undefined, {})).to.equal(true);
  });

  it('should not show it with --no-progress', function () {
    expect(shouldShowProgress(false, {})).to.equal(false);
  });

  it('should not show it with USEARAZZO_PROGRESS=false', function () {
    expect(shouldShowProgress(undefined, { USEARAZZO_PROGRESS: 'false' })).to.equal(false);
  });

  it('should show it with any other USEARAZZO_PROGRESS value', function () {
    expect(shouldShowProgress(undefined, { USEARAZZO_PROGRESS: 'true' })).to.equal(true);
  });
});
