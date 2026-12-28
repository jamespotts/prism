// Opens index.html in a real browser, from a made-up address, so anything else it asks for shows up.
import { expect, test as base } from '@playwright/test';
import fs from 'node:fs';

const HTML = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const HOME = 'http://game.test/';

export { expect };
export const test = base.extend({
  // Every test fails on a console error, a script error, or a request that leaves the page.
  trouble: [async ({ page }, use) => {
    const trouble = [];
    page.on('console', m => { if (m.type() === 'error') trouble.push('console: ' + m.text()); });
    page.on('pageerror', e => trouble.push('error: ' + e.message));
    await page.addInitScript(() => { // keep every sound context the game makes, to see whether it runs
      for (const k of ['AudioContext', 'webkitAudioContext']) {
        const A = window[k];
        if (A) window[k] = class extends A { constructor(...a) { super(...a); (window.heard ??= []).push(this); } };
      }
    });
    await page.route(/^https?:/, r => {
      const url = new URL(r.request().url());
      if (url.href === HOME) return r.fulfill({ contentType: 'text/html', body: HTML });
      if (url.pathname === '/favicon.ico') return r.fulfill({ status: 204 });
      trouble.push('network: ' + url.href);
      return r.abort();
    });
    await use(trouble);
    expect(trouble, 'no console, script or network errors').toEqual([]);
  }, { auto: true }],
  game: async ({ page }, use) => {
    await page.goto(HOME);
    await page.waitForFunction(() => window.PRISM?.debug);
    await use(page);
  },
});

/* A picture of the screen, kept with the run. A blank or one-colored screen makes a tiny file, a drawn one never does. */
export async function picture(page, info, name) {
  const shot = await page.screenshot({ path: info.outputPath(name + '.png') });
  expect(shot.length, `${name} is drawn`).toBeGreaterThan(15_000);
}
export const noScroll = page => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth);
export const sound = page => page.evaluate(() => ({ made: (window.heard ?? []).length, running: (window.heard ?? []).some(c => c.state === 'running') }));
