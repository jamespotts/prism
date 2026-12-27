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

async function sampleLuminances(page, points) {
  return page.evaluate((pts) => {
    const canvas = document.getElementById('game');
    const gl = canvas.getContext('webgl2');
    if (!gl) throw new Error('WebGL2 context unavailable for pixel sampling');
    return pts.map(([wx, wy]) => {
      const dx = Math.round(wx / 960 * canvas.width);
      const dyTop = Math.round(wy / 640 * canvas.height);
      const glY = canvas.height - 1 - dyTop;
      const px = new Uint8Array(4);
      gl.readPixels(dx, glY, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return 0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2];
    });
  }, points);
}

async function waitFrames(page, n) {
  await page.evaluate(async (count) => {
    for (let i = 0; i < count; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }, n);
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
      for (const method of ['setLives','setScore','setLevel', 'launch', 'dropBall', 'breakBrick', 'breakAllBricks','spawnPowerup', 'applyPowerup', 'getBricks', 'titleBricks', 'fragments', 'ejecta']) {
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

    await check('shatter: breakBrick spawns fragments and ejecta, state updates immediately', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.launch());
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array while playing');
      const target = bricks[0];
      const before = await getState(page);
      const snap = await page.evaluate(({ col, row }) => {
        const result = window.PRISM.debug.breakBrick(col, row);
        return {
          result,
          fragments: window.PRISM.debug.fragments(),
          ejecta: window.PRISM.debug.ejecta(),
          state: window.PRISM.state()
        };
      }, target);
      assertEqual(snap.result, true, 'breakBrick on a valid remaining brick must return true');
      assertEqual(snap.state.bricksRemaining, before.bricksRemaining - 1, 'bricksRemaining must drop by exactly 1 synchronously');
      assert(snap.state.score > before.score,'score must increase synchronously');
      assert(Array.isArray(snap.fragments), 'debug.fragments() must return an array');
      assert(Array.isArray(snap.ejecta), 'debug.ejecta() must return an array');
      assert(snap.fragments.length >= 3, `expected at least 3 fragments, got ${snap.fragments.length}`);
      assert(snap.ejecta.length >= 2, `expected at least 2 ejecta, got ${snap.ejecta.length}`);
      const isFiniteColor = (color) => Array.isArray(color) && color.length === 3 && color.every((v) => Number.isFinite(v));
      const centreX = 40 + target.col * 88 + 41;
      const centreY = 110 + target.row * 36 + 15;
      snap.fragments.forEach((f, i) => {
        for (const key of ['x', 'y', 'vx', 'vy', 'angle', 'angularVelocity', 'life','maxLife','size']) {
          assert(Number.isFinite(f[key]), `fragment ${i} field ${key} must be a finite number, got ${JSON.stringify(f[key])}`);
        }
        assert(f.life > 0, `fragment ${i} life must be > 0`);
        assert(f.life <= f.maxLife, `fragment ${i} life must be <= maxLife`);
        assert(f.size > 0, `fragment ${i} size must be > 0`);
        assert(f.size >= 8 && f.size <= 18, `fragment ${i} initial size must be 8..18, got ${f.size}`);
        assert(f.maxLife >= 0.55 && f.maxLife <= 0.95, `fragment ${i} maxLife must be 0.55..0.95, got ${f.maxLife}`);
        assert(f.angularVelocity >= -6 && f.angularVelocity <= 6, `fragment ${i} angularVelocity must be -6..6, got ${f.angularVelocity}`);
        assert(isFiniteColor(f.color), `fragment ${i} color must be an array of 3 finite numbers`);
        const speed = Math.hypot(f.vx, f.vy);
        assert(speed >= 80 && speed <= 260, `fragment ${i} speed must be 80..260, got ${speed}`);
        const dist = Math.hypot(f.x - centreX, f.y - centreY);
        assert(dist <= 20, `fragment ${i} must spawn within 20px of brick centre, distance ${dist}`);
      });
      snap.ejecta.forEach((e, i) => {
        for (const key of ['x', 'y', 'vx', 'vy', 'heading', 'life','maxLife','size']) {
          assert(Number.isFinite(e[key]), `ejecta ${i} field ${key} must be a finite number, got ${JSON.stringify(e[key])}`);
        }
        assert(e.life > 0, `ejecta ${i} life must be > 0`);
        assert(e.life <= e.maxLife, `ejecta ${i} life must be <= maxLife`);
        assert(e.size > 0, `ejecta ${i} size must be > 0`);
        assert(e.size >= 3 && e.size <= 6, `ejecta ${i} size must be 3..6, got ${e.size}`);
        assert(e.maxLife >= 0.30 && e.maxLife <= 0.55, `ejecta ${i} maxLife must be 0.30..0.55, got ${e.maxLife}`);
        assert(isFiniteColor(e.color), `ejecta ${i} color must be an array of 3 finite numbers`);
        const speed = Math.hypot(e.vx, e.vy);
        assert(speed >= 180 && speed <= 380, `ejecta ${i} speed must be 180..380, got ${speed}`);
      });
      const normalisedDiff = (a, b) => {
        const d = Math.abs(a - b) % (2 * Math.PI);
        return d > Math.PI? 2 * Math.PI - d : d;
      };
      let sawSeparatedPair = false;
      for (let i = 0; i < snap.ejecta.length &&!sawSeparatedPair; i++) {
        for (let j = i + 1; j < snap.ejecta.length; j++) {
          if (normalisedDiff(snap.ejecta[i].heading, snap.ejecta[j].heading) > 0.3) sawSeparatedPair = true;
        }
      }
      assert(sawSeparatedPair, 'at least one ejecta heading pair must differ by > 0.3 rad (normalised)');
      const average = (items, key) => items.reduce((sum, item) => sum + item[key], 0) / items.length;
      const firstAvgLife = average(snap.fragments, 'life');
      const firstAvgSize = average(snap.fragments,'size');
      await page.waitForTimeout(120);
      const secondFragments = await page.evaluate(() => window.PRISM.debug.fragments());
      if (secondFragments.length > 0) {
        assert(average(secondFragments, 'life') < firstAvgLife, 'average fragment life must decrease over ~120ms');
        assert(average(secondFragments,'size') < firstAvgSize, 'average fragment size must decrease over ~120ms');
      }
    });

    await check('shatter: fragments and ejecta expire and clear', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.launch());
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array while playing');
      const result = await page.evaluate(({ col, row }) => window.PRISM.debug.breakBrick(col, row), bricks[0]);
      assertEqual(result, true, 'breakBrick on a valid remaining brick must return true');
      await page.waitForFunction(
        () => window.PRISM.debug.fragments().length === 0 && window.PRISM.debug.ejecta().length === 0,
        undefined,
        { timeout: 4000 }
      );
      const counts = await page.evaluate(() => ({
        fragments: window.PRISM.debug.fragments().length,
        ejecta: window.PRISM.debug.ejecta().length
      }));
      assertEqual(counts.fragments, 0, 'fragments must expire to empty within 4s');
      assertEqual(counts.ejecta, 0, 'ejecta must expire to empty within 4s');
    });

    await check('shatter: pause freezes fragments, resume expires them', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.launch());
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array while playing');
      const result = await page.evaluate(({ col, row }) => window.PRISM.debug.breakBrick(col, row), bricks[0]);
      assertEqual(result, true, 'breakBrick on a valid remaining brick must return true');
      const captured = await page.evaluate(() => ({
        fragments: window.PRISM.debug.fragments().length,
        ejecta: window.PRISM.debug.ejecta().length
      }));
      assert(captured.fragments > 0, 'fragments must be present immediately after a break');
      assert(captured.ejecta > 0, 'ejecta must be present immediately after a break');
      await page.click('#pauseBtn');
      await waitScreen(page, 'paused', 5000);
      await page.waitForTimeout(1100);
      const frozen = await page.evaluate(() => ({
        fragments: window.PRISM.debug.fragments().length,
        ejecta: window.PRISM.debug.ejecta().length
      }));
      assertEqual(frozen.fragments, captured.fragments, 'fragment count must not change while paused');
      assertEqual(frozen.ejecta, captured.ejecta, 'ejecta count must not change while paused');
      await page.click('#pauseBtn');
      await page.waitForFunction(
        () => window.PRISM.debug.fragments().length === 0 && window.PRISM.debug.ejecta().length === 0,
        undefined,
        { timeout: 4000 }
      );
    });

    await check('shatter: cap holds under breakAllBricks', async () => {
      await reloadPage(page);
      await startGame(page);
      const first = await page.evaluate(() => {
        window.PRISM.debug.breakAllBricks();
        return {
          fragments: window.PRISM.debug.fragments(),
          ejecta: window.PRISM.debug.ejecta(),
          state: window.PRISM.state()
        };
      });
      assertEqual(first.state.level, 2, 'breakAllBricks on level 1 must advance to level 2');
      assert(first.fragments.length > 0 && first.fragments.length <= 120, `fragments after breakAllBricks must be 1..120, got ${first.fragments.length}`);
      assert(first.ejecta.length > 0 && first.ejecta.length <= 120, `ejecta after breakAllBricks must be 1..120, got ${first.ejecta.length}`);
      await page.waitForFunction(
        () => window.PRISM.debug.fragments().length === 0 && window.PRISM.debug.ejecta().length === 0,
        undefined,
        { timeout: 4000 }
      );
      const second = await page.evaluate(() => {
        window.PRISM.debug.breakAllBricks();
        return {
          fragments: window.PRISM.debug.fragments(),
          ejecta: window.PRISM.debug.ejecta(),
          state: window.PRISM.state()
        };
      });
      assertEqual(second.state.level, 3, 'breakAllBricks on level 2 must advance to level 3');
      assert(second.fragments.length > 0 && second.fragments.length <= 120, `fragments after second breakAllBricks must be 1..120, got ${second.fragments.length}`);
      assert(second.ejecta.length > 0 && second.ejecta.length <= 120, `ejecta after second breakAllBricks must be 1..120, got ${second.ejecta.length}`);
      await page.waitForFunction(
        () => window.PRISM.debug.fragments().length === 0 && window.PRISM.debug.ejecta().length === 0,
        undefined,
        { timeout: 4000 }
      );
    });

    await check('dimensionality: brick, paddle and ball shading is not flat', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.waitForTimeout(100);
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array while playing');
      const brick = bricks.find((b) => b.type === 'normal') || bricks[0];
      const cx = 40 + brick.col * 88 + 41;
      const cy = 110 + brick.row * 36 + 15;
      const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
      const brickOffsets = [-30, -20, -10, 0, 10, 20, 30];
      const brickTopPoints = brickOffsets.map((dx) => [cx + dx, cy - 11]);
      const brickBottomPoints = brickOffsets.map((dx) => [cx + dx, cy + 11]);
      const brickLuminances = await sampleLuminances(page, [...brickTopPoints,...brickBottomPoints]);
      const brickTopMean = mean(brickLuminances.slice(0, brickOffsets.length));
      const brickBottomMean = mean(brickLuminances.slice(brickOffsets.length));
      assert(brickTopMean - brickBottomMean >= 12, `brick top strip luminance ${brickTopMean} must exceed bottom strip ${brickBottomMean} by >= 12`);
      const paddleXs = [440, 460, 480, 500, 520];
      const paddleTopPoints = paddleXs.map((x) => [x, 592]);
      const paddleBottomPoints = paddleXs.map((x) => [x, 604]);
      const paddleLuminances = await sampleLuminances(page, [...paddleTopPoints,...paddleBottomPoints]);
      const paddleTopMean = mean(paddleLuminances.slice(0, paddleXs.length));
      const paddleBottomMean = mean(paddleLuminances.slice(paddleXs.length));
      assert(paddleTopMean - paddleBottomMean >= 10, `paddle top strip luminance ${paddleTopMean} must exceed bottom strip ${paddleBottomMean} by >= 10`);
      const ballLuminances = await sampleLuminances(page, [[480, 581], [487, 581], [480, 588]]);
      const ballCentre = ballLuminances[0];
      const ballEdgeMean = mean(ballLuminances.slice(1));
      assert(ballCentre - ballEdgeMean >= 12, `ball centre luminance ${ballCentre} must exceed edge mean ${ballEdgeMean} by >= 12`);
      const state = await getState(page);
      assertEqual(state.screen, 'playing','screen must remain playing after pixel sampling');
    });

    await check('dimensionality: gameplay state unchanged after start and launch', async () => {
      await reloadPage(page);
      await startGame(page);
      const before = await getState(page);
      assertEqual(before.screen, 'playing','screen must be playing after start');
      assertEqual(before.level, 1, 'level must be 1 after start');
      assertEqual(before.lives, 3, 'lives must be 3 after start');
      assertEqual(before.ballCount, 1, 'ballCount must be 1 after start');
      assertEqual(before.paddleWidth, 120, 'paddleWidth must be 120 after start');
      assert(before.bricksRemaining > 0, 'bricksRemaining must be > 0 after start');
      assertEqual(typeof before.multiplier, 'number','multiplier must be a number after start');
      await page.evaluate(() => window.PRISM.debug.launch());
      await page.waitForFunction(
        () => window.PRISM.state().screen === 'playing' && window.PRISM.state().ballCount >= 1,
        undefined,
        { timeout: 5000 }
      );
      const after = await getState(page);
      assertEqual(after.level, 1, 'level must remain 1 after launch');
      assertEqual(after.lives, 3, 'lives must remain 3 after launch');
      assert(after.bricksRemaining > 0, 'bricksRemaining must remain > 0 after launch');
      assert(after.ballCount >= 1, 'ballCount must be >= 1 after launch');
    });

    await check('dimensionality: shading remains while paused', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.waitForTimeout(100);
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array while playing');
      const brick = bricks.find((b) => b.type === 'normal') || bricks[0];
      const cx = 40 + brick.col * 88 + 41;
      const cy = 110 + brick.row * 36 + 15;
      await page.click('#pauseBtn');
      await waitScreen(page, 'paused');
      await page.waitForTimeout(100);
      const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
      const brickOffsets = [-30, -20, -10, 0, 10, 20, 30];
      const brickTopPoints = brickOffsets.map((dx) => [cx + dx, cy - 11]);
      const brickBottomPoints = brickOffsets.map((dx) => [cx + dx, cy + 11]);
      const brickLuminances = await sampleLuminances(page, [...brickTopPoints,...brickBottomPoints]);
      const brickTopMean = mean(brickLuminances.slice(0, brickOffsets.length));
      const brickBottomMean = mean(brickLuminances.slice(brickOffsets.length));
      assert(brickTopMean - brickBottomMean >= 12, `paused brick top strip luminance ${brickTopMean} must exceed bottom strip ${brickBottomMean} by >= 12`);
    });

    await check('glow: near-object glow brighter than far background, far stays dim', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.waitForTimeout(100);
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array');
      const brick = bricks.find((b) => b.col === 2 && b.row === 0);
      assert(brick, 'level 1 brick at col=2, row=0 must exist');
      const cx = 40 + brick.col * 88 + 41;
      const cy = 110 + brick.row * 36 + 15;
      const [near, far] = await sampleLuminances(page, [[cx + 44, cy], [480, 500]]);
      assert(near - far >= 12, `near-object glow luminance ${near} must exceed far background ${far} by >= 12`);
      assert(far <= 55, `far background luminance ${far} must stay <= 55`);
    });

    await check('glow: shatter glow stays local after breakBrick', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.waitForTimeout(100);
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array');
      const brick = bricks.find((b) => b.type === 'normal') || bricks[0];
      const cx = 40 + brick.col * 88 + 41;
      const cy = 110 + brick.row * 36 + 15;
      await page.evaluate(({ col, row }) => window.PRISM.debug.breakBrick(col, row), { col: brick.col, row: brick.row });
      await waitFrames(page, 2);
      const [near, far] = await sampleLuminances(page, [[cx, cy], [480, 500]]);
      const fragmentCount = await page.evaluate(() => window.PRISM.debug.fragments().length);
      assert(fragmentCount > 0, `breakBrick must spawn fragments, got ${fragmentCount}`);
      assert(near - far >= 8, `shatter glow near luminance ${near} must exceed far background ${far} by >= 8`);
    });

    await check('glow: state and bricks unchanged after start and launch', async () => {
      await reloadPage(page);
      await startGame(page);
      const before = await page.evaluate(() => window.PRISM.state());
      const beforeBrickCount = await page.evaluate(() => window.PRISM.debug.getBricks().length);
      await page.evaluate(() => window.PRISM.debug.launch());
      await page.waitForFunction(() => {
        const state = window.PRISM.state();
        return state.screen === 'playing' && state.ballCount >= 1;
      });
      const after = await page.evaluate(() => window.PRISM.state());
      const afterBrickCount = await page.evaluate(() => window.PRISM.debug.getBricks().length);
      assert(after.level === before.level, `level must be unchanged: before ${before.level}, after ${after.level}`);
      assert(after.lives === before.lives, `lives must be unchanged: before ${before.lives}, after ${after.lives}`);
      assert(after.score === before.score, `score must be unchanged: before ${before.score}, after ${after.score}`);
      assert(after.bricksRemaining === before.bricksRemaining, `bricksRemaining must be unchanged: before ${before.bricksRemaining}, after ${after.bricksRemaining}`);
      assert(afterBrickCount === beforeBrickCount, `brick count must be unchanged: before ${beforeBrickCount}, after ${afterBrickCount}`);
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

    await check('glow: background glow around stuck ball is circular', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.waitForTimeout(100);
      const horizontalPoints = [];
      const verticalPoints = [];
      for (const perp of [-3, 0, 3]) {
        horizontalPoints.push([480 - 30, 581 + perp], [480 + 30, 581 + perp]);
        verticalPoints.push([480 + perp, 581 - 30], [480 + perp, 581 + 30]);
      }
      const luminances = await sampleLuminances(page, [...horizontalPoints,...verticalPoints]);
      const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
      const horizontalMean = mean(luminances.slice(0, horizontalPoints.length));
      const verticalMean = mean(luminances.slice(horizontalPoints.length));
      assert(Math.abs(horizontalMean - verticalMean) <= 15, `horizontal glow mean ${horizontalMean} and vertical glow mean ${verticalMean} must differ by <= 15`);
    });

    await check('title: no paddle glow spotlight beneath Start button', async () => {
      await reloadPage(page);
      await waitScreen(page, 'title', 5000);
      const [spot] = await sampleLuminances(page, [[480, 610]]);
      assert(spot <= 50, `title spotlight luminance at (480, 610) must be <= 50, got ${spot}`);
    });

    await check('glow: ball glow is tight, far background stays dim', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.waitForTimeout(100);
      const [near, far] = await sampleLuminances(page, [[505, 581], [480, 521]]);
      assert(near - far >= 25, `near ball glow ${near} must exceed far background ${far} by >= 25`);
      assert(far <= 55, `far background luminance ${far} must stay <= 55`);
    });

    await check('paddle: stays centred when mouse moves during shatter intro', async () => {
      await reloadPage(page);
      await page.click('#startBtn');
      await page.mouse.move(200, 320);
      await waitScreen(page, 'playing', 10000);
      const [centred, away] = await sampleLuminances(page, [[480, 594], [200, 600]]);
      assert(centred >= 180, `paddle luminance at (480, 594) must be >= 180, got ${centred}`);
      assert(away <= 60, `luminance at (200, 600) must be <= 60, got ${away}`);
    });

    await check('shatter: fragments dissolve via alpha fade over life', async () => {
      await reloadPage(page);
      await startGame(page);
      await page.evaluate(() => window.PRISM.debug.launch());
      const bricks = await page.evaluate(() => window.PRISM.debug.getBricks());
      assert(Array.isArray(bricks) && bricks.length > 0, 'getBricks() must return a non-empty array while playing');
      const target = bricks[0];
      const result = await page.evaluate(({ col, row }) => window.PRISM.debug.breakBrick(col, row), target);
      assertEqual(result, true, 'breakBrick on a valid remaining brick must return true');
      await waitFrames(page, 2);
      const earlyFragment = await page.evaluate(() => window.PRISM.debug.fragments()[0]);
      assert(earlyFragment, 'fragments()[0] must exist immediately after breakBrick');
      const clusterAround = (x, y) => {
        const pts = [];
        for (const dx of [-2, 0, 2]) for (const dy of [-2, 0, 2]) pts.push([x + dx, y + dy]);
        return pts;
      };
      const earlyLuminances = await sampleLuminances(page, clusterAround(earlyFragment.x, earlyFragment.y));
      const early = Math.max(...earlyLuminances);
      await page.waitForFunction(() => window.PRISM.debug.fragments().some((f) => f.life / f.maxLife < 0.3), undefined, { timeout: 4000 });
      const lateFragment = await page.evaluate(() => window.PRISM.debug.fragments().find((f) => f.life / f.maxLife < 0.3));
      assert(lateFragment, 'a fragment with life/maxLife < 0.3 must exist');
      const lateLuminances = await sampleLuminances(page, clusterAround(lateFragment.x, lateFragment.y));
      const late = Math.max(...lateLuminances);
      assert(early >= 120, `early fragment luminance must be >= 120, got ${early}`);
      assert(late <= 95, `late fragment luminance must be <= 95, got ${late}`);
      assert(early - late >= 30, `fragment luminance must drop by >= 30 from early ${early} to late ${late}`);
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