import { expect } from 'chai';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseFormat, stdoutFormat } from '../../src/format/option.ts';
import { checkOutputFiles } from '../../src/format/files.ts';

const parse = parseFormat(['stylish', 'json']);

describe('--format', function () {
  it('should collect formats for stdout and for files', function () {
    expect(parse('json=out.json', parse('stylish'))).to.deep.equal([
      { name: 'stylish' },
      { name: 'json', file: 'out.json' },
    ]);
  });

  it('should end the format at the first =', function () {
    for (const file of ['a=b.json', 'C:\\out\\r.json', 'x:y', 'my report.json', 'a~/b.json']) {
      expect(parse(`json=${file}`)).to.deep.equal([{ name: 'json', file }]);
    }
  });

  it('should expand the home directory', function () {
    expect(parse('json=~/out.json')).to.deep.equal([
      { name: 'json', file: `${os.homedir()}/out.json` },
    ]);
  });

  it('should reject an unknown format and show how a file is given', function () {
    for (const value of ['', 'xml', '=x', 'out.json', 'json:out.json', 'xml=out.xml']) {
      expect(() => parse(value)).to.throw(
        'Allowed formats are stylish, json. To write one to a file, give it as <format>=<file>.',
      );
    }
  });

  it('should reject a missing file, - and a directory as a file', function () {
    for (const value of ['json=', 'json=-', 'json=out/']) {
      expect(() => parse(value)).to.throw('Give a file as json=<file>, or json alone');
    }
  });

  it('should show the default on stdout when every format has a file', function () {
    const specs = parse('json=out.json');
    expect(stdoutFormat(specs, { defaultFormat: 'stylish' })).to.equal('stylish');
    expect(stdoutFormat(specs, { json: true, defaultFormat: 'stylish' })).to.equal('json');
  });

  describe('files', function () {
    let dir: string;
    const at = (name: string): string => path.join(dir, name);
    const check = (files: string[], document = at('doc.yaml')): void =>
      checkOutputFiles(files.map(at), { document });

    beforeEach(function () {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usearazzo-'));
      fs.writeFileSync(at('doc.yaml'), 'arazzo');
      fs.mkdirSync(at('real'));
      fs.symlinkSync('real', at('link'));
    });

    afterEach(function () {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('should reject one file for two formats, under any name', function () {
      fs.writeFileSync(at('a'), '');
      fs.linkSync(at('a'), at('hard'));
      fs.symlinkSync('missing', at('dangling'));
      for (const pair of [
        ['a', 'hard'],
        ['new', './new'],
        ['real/new', 'link/new'],
        ['dangling', 'missing'],
        ['missing', 'dangling'],
      ]) {
        expect(() => check(pair), pair.join()).to.throw(
          'must differ from that of another --format',
        );
      }
      expect(() => check(['a', 'new'])).to.not.throw();
    });

    it('should reject the document, under any name', function () {
      fs.mkdirSync(at('other/sub'), { recursive: true });
      fs.symlinkSync('other/sub', at('up'));
      fs.symlinkSync('doc.yaml', at('alias.yaml'));
      const document = 'the document';
      expect(() => check(['doc.yaml'])).to.throw(document);
      expect(() => check(['alias.yaml'])).to.throw(document);
      // written to alias.yaml, as path.resolve reads it, not to other/alias.yaml. Not
      // through at(), which would resolve it too
      expect(() =>
        checkOutputFiles([`${dir}/up/../alias.yaml`], { document: at('doc.yaml') }),
      ).to.throw(document);
      expect(() => check(['doc.yaml'], pathToFileURL(at('doc.yaml')).href)).to.throw(document);
      fs.renameSync(at('doc.yaml'), at('my doc.yaml'));
      expect(() => check(['my doc.yaml'], at('my%20doc.yaml'))).to.throw(document);
    });

    it('should reject the name of a configuration file that does not exist', function () {
      expect(() => checkOutputFiles(['usearazzo.json'], { document: at('doc.yaml') })).to.throw(
        'must differ from a configuration file',
      );
      expect(() => check(['usearazzo.json'])).to.not.throw();
      // through a link to the directory, or to the file
      fs.symlinkSync(process.cwd(), at('cwd'));
      fs.symlinkSync(path.resolve('usearazzo.json'), at('dangling'));
      for (const file of ['cwd/usearazzo.json', 'dangling']) {
        expect(() => check([file])).to.throw('must differ from a configuration file');
      }
      expect(fs.existsSync('usearazzo.json')).to.equal(false);
    });

    it('should tell files apart whose large inode numbers round to one', function () {
      fs.writeFileSync(at('a'), '');
      fs.writeFileSync(at('b'), '');
      const { statSync } = fs;
      fs.statSync = ((file: string, options?: fs.BigIntOptions) => {
        const ino = 2n ** 53n + (file.endsWith('b') ? 1n : 0n);
        return Object.assign(statSync(file, options)!, {
          ino: options?.bigint ? ino : Number(ino),
        });
      }) as typeof fs.statSync;
      try {
        expect(() => check(['a', 'b'], at('missing'))).to.not.throw();
      } finally {
        fs.statSync = statSync;
      }
    });

    it('should tell files apart by path where they have no inode number', function () {
      fs.writeFileSync(at('a'), '');
      fs.writeFileSync(at('b'), '');
      const { statSync } = fs;
      fs.statSync = ((file: string, options: fs.BigIntOptions) =>
        Object.assign(statSync(file, options), { ino: 0n })) as typeof fs.statSync;
      try {
        expect(() => check(['doc.yaml'])).to.throw('the document');
        expect(() => check(['a', './a'])).to.throw('that of another --format');
        expect(() => check(['new', 'new'])).to.throw('that of another --format');
        expect(() => check(['a', 'b'])).to.not.throw();
      } finally {
        fs.statSync = statSync;
      }
    });

    it('should reject a file that cannot be written', function () {
      expect(() => check(['missing/out.json'])).to.throw(
        `failed to write ${at('missing/out.json')}: ENOENT`,
      );
      expect(() => check(['real'])).to.throw(`failed to write ${at('real')}: it is a directory`);
    });

    it('should leave no file behind and change none', function () {
      fs.writeFileSync(at('old.json'), 'old');
      fs.symlinkSync('target', at('dangling'));
      const before = fs.readdirSync(dir);
      check(['old.json', 'new.json', 'dangling', 'link/new.json']);
      expect(() => check(['new.json', 'missing/out.json'])).to.throw();
      expect(fs.readdirSync(dir)).to.deep.equal(before);
      expect(fs.readdirSync(at('real'))).to.be.empty;
      expect(fs.readFileSync(at('old.json'), 'utf-8')).to.equal('old');
    });
  });
});
