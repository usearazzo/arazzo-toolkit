import { expect } from 'chai';

import { BANNER, shouldShowBanner } from '../src/banner.ts';

describe('shouldShowBanner', function () {
  const width = Math.max(...BANNER.split('\n').map((line) => [...line].length));

  it('should show the banner on a terminal as wide as the banner', function () {
    expect(shouldShowBanner({ isTTY: true, columns: width })).to.equal(true);
    expect(shouldShowBanner({ isTTY: true, columns: 200 })).to.equal(true);
  });

  it('should not show the banner when stdout is not a terminal', function () {
    expect(shouldShowBanner({ isTTY: false, columns: 200 })).to.equal(false);
    expect(shouldShowBanner({ columns: 200 })).to.equal(false);
  });

  it('should not show the banner on a terminal narrower than the banner', function () {
    expect(shouldShowBanner({ isTTY: true, columns: width - 1 })).to.equal(false);
  });

  it('should not show the banner when the width is unknown', function () {
    expect(shouldShowBanner({ isTTY: true })).to.equal(false);
  });

  it('should not show the banner with USEARAZZO_BANNER=false', function () {
    const terminal = { isTTY: true, columns: 200 };
    expect(shouldShowBanner(terminal, { USEARAZZO_BANNER: 'false' })).to.equal(false);
    expect(shouldShowBanner(terminal, { USEARAZZO_BANNER: 'true' })).to.equal(true);
    expect(shouldShowBanner(terminal, {})).to.equal(true);
  });
});
