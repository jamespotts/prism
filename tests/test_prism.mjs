import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const indexPath = path.resolve(__dirname, '..', 'index.html');
const indexUrl = pathToFileURL(indexPath).href;
const shotsDir = path.resolve(__dirname, '..','shots');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message || 'Assertion failed');
}
function assertEqual(actual, expected, message) {
  if (actual!== expected) {
    throw new Error(`${message || 'assertEqual failed'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL: ${name} - ${error && error.message? error.message : String(error)}`);
  }
}

async function waitPRISM(page) {
  await page.waitForFunction(
    () =>!!(window.PRISM && typeof window.PRISM.state === 'function' && Array.isArray(window.PRISM.LEVELS) && window.PRISM.debug),
    undefined,
    { timeout: 15000 }
  );
}

async function waitScreen(page, screen, timeout = 10000) {
  await page.waitForFunction(
    (expected) => window.PRISM.state().screen === expected,
    screen,
    { timeout }
  );
}

async function getState(page) {
  return page.evaluate(() => window.PRISM.state());
}

async function reloadPage(page) {
  await page.goto(indexUrl, { waitUntil: 'load' });
  await waitPRISM(page);
}

async function startGame(page) {
  await page.click('#startBtn');
  await waitScreen(page, 'playing', 10000);
}

async function takeShot(page, filename) {
  fs.mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: path.join(shotsDir, filename) });
}

async function startXvfbIfNeeded() {
  if (process.env.DISPLAY) return { display: process.env.DISPLAY, child: null };
  let child;
  try {
    child = spawn('Xvfb', [':99', '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
  } catch {
    return { display: null, child: null };
  }
  for (let i = 0; i < 50; i++) {
    if (fs.existsSync('/tmp/.X11-unix/X99')) {
      process.env.DISPLAY = ':99';
      return { display: ':99', child };
    }
    await new Promise(r => setTimeout(r, 100));
  }
  return { display: null, child };
}

async function main() {
  let browser = null;
  const pageErrors = [];
  const consoleErrors = [];

  let xvfb = null;
  try {
    xvfb = await startXvfbIfNeeded();
    browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      headless: xvfb.display? false : true,
      args: xvfb.display? ['--no-sandbox', '--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox']
    });

    const context = await browser.newContext({ viewport: { width: 960, height: 640 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => {
      pageErrors.push(error && error.message? error.message : String(error));
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    fs.mkdirSync(shotsDir, { recursive: true });

    await check('static source: self-contained, no external assets, audio strings present', async () => {
      assert(fs.existsSync(indexPath), `index.html not found at ${indexPath}`);
      const source = fs.readFileSync(indexPath, 'utf8');
      assert(!source.includes('http://'),'source contains http:// URL');
      assert(!source.includes('https://'),'source contains https:// URL');
      assert(!/<script\b[^>]*\bsrc\s*=/i.test(source), 'external <script src> found');
      assert(!/<link\b[^>]*\bhref\s*=/i.test(source), 'external <link href> found');
      assert(!/\bfetch\s*\(/.test(source), 'fetch( found in source');
      assert(!/import\s+[^;\n]*from\s+['\"]https?:\/\//.test(source),'remote module import found');
      assert(!/from\s+['\"]https?:\/\//.test(source),'remote import specifier found');
      assert(/<style\b/i.test(source), 'inline <style> missing');
      assert(/<script\b(?![^>]*\bsrc\s*=)/i.test(source), 'inline <script> missing');
      assert(source.includes('AudioContext'), 'AudioContext string missing');
      assert(source.includes('DynamicsCompressor'), 'DynamicsCompressor string missing');
      assert(source.includes('createGain'), 'createGain string missing');
      for (const id of ['game','score', 'lives', 'levelLabel', 'combo','startBtn', 'pauseBtn','muteBtn', 'fullscreenBtn', 'overlay']) {
        assert(source.includes(`id=\"${id}\"`) || source.includes(`id='${id}'`), `id \"${id}\" missing from source`);
      }
    });

    await reloadPage(page);

    await check('PRISM API shape and LEVELS contract', async () => {
      const data = await page.evaluate(() => ({
        version: window.PRISM.version,
        levels: window.PRISM.LEVELS,
        debugMethods: Object.keys(window.PRISM.debug || {}),
        hasStart: typeof window.PRISM.start === 'function',
        hasState: typeof window.PRISM.state === 'function'
      }));
      assertEqual(typeof data.version,'string', 'PRISM.version must be a string');
      assert(data.version.length > 0, 'PRISM.version must be non-empty');
      assert(data.hasStart, 'PRISM.start must be a function');
      assert(data.hasState, 'PRISM.state must be a function');
      assert(Array.isArray(data.levels), 'PRISM.LEVELS must be an array');
      assertEqual(data.levels.length, 5, 'PRISM.LEVELS must have exactly 5 levels');
      let sawA = false;
      let sawR = false;
      for (const level of data.levels) {
        assertEqual(typeof level.name,'string', 'level.name must be a string');
        assert(level.name.length > 0, 'level.name must be non-empty');
        assert(Array.isArray(level.rows), 'PRISM.LEVELS must be an array');
        assert(level.rows.length > 0, 'level.rows must be non-empty');
        const width = level.rows[0].length;
        assertEqual(width, 10, 'level rows must be 10 chars long');
        let nonDot = 0;
        for (const row of level.rows) {
          assertEqual(typeof row,'string', 'level row must be a string');
          assertEqual(row.length, width, 'level rows must be equal length');
          for (const ch of row) {
            assert('.NAR'.includes(ch), `invalid level cell ${JSON.stringify(ch)}`);
            if (ch!== '.') nonDot += 1;
            if (ch === 'A') sawA = true;
            if (ch === 'R') sawR = true;
          }
        }
        assert(nonDot >= 10, `level ${level.name} must have at least 10 non-dot cells, got ${nonDot}`);
      }
      assert(sawA, 'at least one level must contain A');
      assert(sawR, 'at least one level must contain R');
      for (const method of ['setLives','setScore','setLevel', 'launch', 'dropBall', 'breakBrick', 'breakAllBricks','spawnPowerup', 'applyPowerup', 'getBricks', 'titleBricks']) {
        assert(data.debugMethods.includes(method), `PRISM.debug.${method} missing`);
      }
    });

    await check('initial title state and DOM elements', async () => {
      const dom = await page.evaluate(() => {
        const ids = ['game','score', 'lives', 'levelLabel', 'combo','startBtn', 'pauseBtn','muteBtn', 'fullscreenBtn', 'overlay'];
        const found = {};
        for (const id of ids) {
          const el = document.getElementById(id);
          found[id] =!!el;
          if (id === 'game') found.gameTag = el? el.tagName : null;
        }
        return found;
      });
      for (const id of ['game','score', 'lives', 'levelLabel', 'combo','startBtn', 'pauseBtn','muteBtn', 'fullscreenBtn', 'overlay']) {
        assert(dom[id], `#${id} missing from DOM`);
      }
      assertEqual(dom.gameTag, 'CANVAS', '#game must be a canvas element');
      const state = await getState(page);
      for (const key of ['screen','score', 'lives', 'level', 'combo','multiplier', 'bricksRemaining', 'ballCount', 'paused','muted', 'paddleWidth','slowmo', 'wide']) {
        assert(key in state, `state missing key ${key}`);
      }
      assertEqual(state.screen, 'title', 'initial screen must be title');
      assertEqual(state.lives, 3, 'initial lives must be 3');
      assertEqual(state.level, 1, 'initial level must be 1');
      assertEqual(state.ballCount, 0, 'initial ballCount must be 0');
      assert(Number.isInteger(state.multiplier) && state.multiplier >= 1 && state.multiplier <= 5,'multiplier must be integer 1..5');
      assert(['title','shatter', 'playing', 'paused', 'gameover', 'victory'].includes(state.screen),'screen value invalid');
    });

    await check('title rendering: WebGL2, title bricks, screenshot variance', async () => {
      await takeShot(page, 'title.png');
      const webgl = await page.evaluate(() => {
        const canvas = document.getElementById('game');
        return!!canvas &&!!canvas.getContext('webgl2') && typeof window.PRISM.state === 'function';
      });
      assert(webgl, 'WebGL2 context must be obtainable from #game and PRISM.state must exist');
      const titleBricks = await page.evaluate(() => window.PRISM.debug.titleBricks());
      assert(typeof titleBricks === 'number', 'debug.titleBricks() must return a number');
      assert(titleBricks > 0, 'titleBricks() must be > 0 on title screen');
      const buffer = fs.readFileSync(path.join(shotsDir, 'title.png'));
      assert(buffer.length > 2000, `title screenshot too small (${buffer.length} bytes), likely blank`);
      const distinct = new Set(buffer).size;
      assert(distinct > 25, `title screenshot lacks pixel variance (distinct bytes ${distinct})`);
    });

    await check('start button: shatter then playing with ball serving', async () => {
      await page.click('#startBtn');
      // Poll for shatter transition; implementation may pass through it quickly,
      // so accept shatter or already-playing, then require title bricks to clear.
      await page.waitForFunction(
        () => ['shatter', 'playing'].includes(window.PRISM.state().screen),
        undefined,
        { timeout: 5000 }
      );
      await page.waitForFunction(
        () => window.PRISM.debug.titleBricks() === 0,
        undefined,
        { timeout: 6000 }
      );
      await waitScreen(page, 'playing', 10000);
      const state = await getState(page);
      assert(state.bricksRemaining > 0, 'playing state must have bricksRemaining > 0');
      assertEqual(state.ballCount, 1, 'playing state after shatter must have ballCount 1');
    });

    await check('launch produces gameplay screenshot differing from title', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.launch());
      await page.waitForFunction(
        () => window.PRISM.state().screen === 'playing' && window.PRISM.state().ballCount >= 1,
        undefined,
        { timeout: 5000 }
      );
      const state = await getState(page);
      assertEqual(state.screen, 'playing','screen must remain playing after launch');
      assert(state.ballCount >= 1, 'ballCount must be >= 1 after launch');
      await takeShot(page, 'gameplay.png');
      const titleBuffer = fs.readFileSync(path.join(shotsDir, 'title.png'));
      const gameplayBuffer = fs.readFileSync(path.join(shotsDir, 'gameplay.png'));
      assert(gameplayBuffer.length > 2000, 'gameplay screenshot too small');
      assert(!titleBuffer.equals(gameplayBuffer), 'gameplay screenshot must differ byte-wise from title screenshot');
    });

    await check('debug.breakBrick on a remaining brick', async () => {
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array while playing');
      for (const key of ['col', 'row', 'type', 'hp']) {
        assert(key in bricks[0], `getBricks entry missing ${key}`);
      }
      const target = bricks[0];
      const before = await getState(page);
      const result = await page.evaluate(({ col, row }) => window.PRISM.debug.breakBrick(col, row), target);
      assertEqual(result, true, 'breakBrick on a valid remaining brick must return true');
      await page.waitForFunction(
        (vals) => {
          const s = window.PRISM.state();
          return s.bricksRemaining === vals.beforeBricks - 1 && s.score > vals.beforeScore;
        },
        { beforeBricks: before.bricksRemaining, beforeScore: before.score },
        { timeout: 5000 }
      );
    });

    await check('applyPowerup: wide, multi, warp, pulse', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.launch());

      const wideBaseline = (await getState(page)).paddleWidth;
      await page.evaluate(() => window.PRISM.debug.applyPowerup('wide'));
      await page.waitForFunction(
        (baseline) => window.PRISM.state().paddleWidth > baseline,
        wideBaseline,
        { timeout: 5000 }
      );

      const ballBefore = (await getState(page)).ballCount;
      await page.evaluate(() => window.PRISM.debug.applyPowerup('multi'));
      await page.waitForFunction(
        (before) => {
          const count = window.PRISM.state().ballCount;
          return count > before && count <= 6;
        },
        ballBefore,
        { timeout: 5000 }
      );

      await page.evaluate(() => window.PRISM.debug.applyPowerup('warp'));
      await page.waitForFunction(
        () => window.PRISM.state().slowmo === true,
        undefined,
        { timeout: 5000 }
      );

      const bricksBefore = (await getState(page)).bricksRemaining;
      await page.evaluate(() => window.PRISM.debug.applyPowerup('pulse'));
      await page.waitForFunction(
        (before) => window.PRISM.state().bricksRemaining <= before,
        bricksBefore,
        { timeout: 5000 }
      );
    });

    await check('spawnPowerup wide is caught while paddle stays still', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.launch());
      const baseline = (await getState(page)).paddleWidth;
      await page.evaluate(() => window.PRISM.debug.spawnPowerup('wide'));
      await page.waitForFunction(
        (base) => window.PRISM.state().paddleWidth > base,
        baseline,
        { timeout: 8000 }
      );
    });

    await check('pause and mute buttons toggle state', async () => {
      await reloadPage(page);
      await startGame(page);

      await page.click('#pauseBtn');
      await page.waitForFunction(
        () => window.PRISM.state().paused === true && window.PRISM.state().screen === 'paused',
        undefined,
        { timeout: 5000 }
      );
      await page.click('#pauseBtn');
      await page.waitForFunction(
        () => window.PRISM.state().paused === false && window.PRISM.state().screen === 'playing',
        undefined,
        { timeout: 5000 }
      );

      await page.click('#muteBtn');
      await page.waitForFunction(() => window.PRISM.state().muted === true, undefined, { timeout: 5000 });
      await page.click('#muteBtn');
      await page.waitForFunction(() => window.PRISM.state().muted === false, undefined, { timeout: 5000 });
    });

    await check('Space starts from title and mouse move over canvas does not throw', async () => {
      await reloadPage(page);
      await waitScreen(page, 'title', 5000);
      await page.keyboard.press('Space');
      await waitScreen(page, 'playing', 10000);
      const errorsBefore = pageErrors.length;
      const box = await page.locator('#game').boundingBox();
      assert(box, 'canvas bounding box unavailable');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 10);
      await page.waitForFunction(() => window.PRISM.state().screen === 'playing', undefined, { timeout: 5000 });
      assertEqual(pageErrors.length, errorsBefore,'mouse move over canvas produced a pageerror');
    });

    await check('gameover: setLives(1) then dropBall', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.setLives(1));
      assertEqual((await getState(page)).lives, 1,'setLives(1) must set lives to 1');
      await page.evaluate(() => window.PRISM.debug.dropBall());
      let waited = true;
      try {
        await waitScreen(page, 'gameover', 6000);
      } catch {
        waited = false;
      }
      try {
        await takeShot(page, 'gameover.png');
      } catch {
        // Screenshot attempt itself failing should not hide the state assertion below.
      }
      assert(waited,'screen did not become gameover within 6s after dropBall with 1 life');
      assertEqual((await getState(page)).screen, 'gameover', 'final screen must be gameover');
    });

    await check('victory: setLevel(4) then breakAllBricks', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.setLevel(4));
      await page.waitForFunction(() => window.PRISM.state().level === 5, undefined, { timeout: 5000 });
      await page.evaluate(() => window.PRISM.debug.breakAllBricks());
      let waited = true;
      try {
        await waitScreen(page, 'victory', 6000);
      } catch {
        waited = false;
      }
      try {
        await takeShot(page, 'victory.png');
      } catch {
        // Screenshot attempt itself failing should not hide the state assertion below.
      }
      assert(waited,'screen did not become victory within 6s after breakAllBricks on level 5');
      assertEqual((await getState(page)).screen, 'victory', 'final screen must be victory');
    });

    await check('no pageerrors and no console errors during suite', async () => {
      const filteredConsoleErrors = consoleErrors.filter((text) =>!/autoplay/i.test(text));
      assertEqual(pageErrors.length, 0, `pageerrors occurred: ${pageErrors.join(' | ')}`);
      assertEqual(filteredConsoleErrors.length, 0, `console errors occurred: ${filteredConsoleErrors.join(' | ')}`);
    });
  } catch (error) {
    failed += 1;
    console.log(`FAIL: setup - ${error && error.message? error.message : String(error)}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (xvfb && xvfb.child) { try { xvfb.child.kill(); } catch {} }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0? 0 : 1;
}

await main();