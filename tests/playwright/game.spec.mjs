import { expect, noScroll, picture, sound, test } from './page.mjs';

const state = p => p.evaluate(() => window.PRISM.state());
const screen = async p => (await state(p)).screen;
const press = (p, hasTouch, id) => hasTouch ? p.locator(id).tap() : p.locator(id).click();
// Straight to a level, past the title's 1.4 seconds of breaking letters
const at = (p, level = 0) => p.evaluate(n => window.PRISM.debug.setLevel(n), level);
// The paddle and the first ball, which the game keeps as plain globals
const table = p => p.evaluate(() => ({ paddle: window.paddle.x, x: window.balls[0]?.x, y: window.balls[0]?.y, held: window.balls[0]?.stuck }));

test('it opens on its title, drawn and silent', async ({ game }, info) => {
  expect(await screen(game)).toBe('title');
  await expect(game.locator('#startBtn')).toBeVisible();
  await picture(game, info, 'title');
  expect((await sound(game)).running).toBe(false);
});

test('Start breaks the title, begins level 1 and starts the sound', async ({ game, hasTouch }, info) => {
  await press(game, hasTouch, '#startBtn');
  await expect.poll(async () => (await sound(game)).made).toBe(1);
  await expect.poll(() => screen(game)).toBe('playing');
  expect(await state(game)).toMatchObject({ score: 0, lives: 3, level: 1, ballCount: 1 });
  await picture(game, info, 'playing');
});

test('all five levels are drawn, with every brick', async ({ game }, info) => {
  for (const [i, bricks] of (await game.evaluate(() => window.PRISM.LEVELS.map(l => l.rows.join('').replaceAll('.', '').length))).entries()) {
    await at(game, i);
    expect(await state(game)).toMatchObject({ level: i + 1, bricksRemaining: bricks });
    await picture(game, info, 'level ' + (i + 1));
  }
});

test('a press moves the paddle there and launches the ball, and the ball breaks bricks', async ({ game, hasTouch }) => {
  await at(game);
  const { width, height } = game.viewportSize(), x = width * 0.3, y = height * 0.8;
  await (hasTouch ? game.touchscreen.tap(x, y) : game.mouse.click(x, y));
  await expect.poll(async () => (await table(game)).held).toBe(false);
  await expect.poll(async () => Math.abs((await table(game)).paddle - 960 * 0.3)).toBeLessThan(12);
  await expect.poll(async () => (await state(game)).score).toBeGreaterThan(0);
});

test('the arrow keys move the paddle', async ({ game }) => {
  await at(game);
  await game.keyboard.down('ArrowRight');
  await expect.poll(async () => (await table(game)).paddle).toBeGreaterThan(560);
  await game.keyboard.up('ArrowRight');
  await game.keyboard.down('KeyA');
  await expect.poll(async () => (await table(game)).paddle).toBeLessThan(400);
  await game.keyboard.up('KeyA');
});

test('Pause holds the ball still and lets it go on, and Mute switches', async ({ game, hasTouch }) => {
  await at(game);
  await game.evaluate(() => window.PRISM.debug.launch());
  await press(game, hasTouch, '#pauseBtn');
  expect(await screen(game)).toBe('paused');
  const held = await table(game);
  await game.waitForTimeout(500);
  expect(await table(game)).toEqual(held);
  await press(game, hasTouch, '#pauseBtn');
  await expect.poll(async () => (await table(game)).y).not.toBe(held.y);
  await press(game, hasTouch, '#muteBtn');
  expect((await state(game)).muted).toBe(true);
  await expect(game.locator('#muteBtn')).toHaveText('Unmute');
});

test('three lost balls end the game, clearing level 5 wins it, and Start begins again', async ({ game, hasTouch }, info) => {
  await at(game);
  for (const lives of [2, 1, 0]) {
    await game.evaluate(() => window.PRISM.debug.dropBall());
    expect((await state(game)).lives).toBe(lives);
  }
  await expect(game.locator('#overlayTitle')).toHaveText('GAME OVER');
  await picture(game, info, 'game over');
  await at(game, 4);
  await game.evaluate(() => window.PRISM.debug.breakAllBricks());
  await expect(game.locator('#overlayTitle')).toHaveText('VICTORY');
  await picture(game, info, 'victory');
  await press(game, hasTouch, '#startBtn');
  await expect.poll(() => screen(game)).toBe('playing');
  expect(await state(game)).toMatchObject({ score: 0, lives: 3, level: 1 });
});

test('it fills any screen without scrolling, with every button on it', async ({ game }) => {
  await at(game);
  // Everything is measured in one look; what's wrong is listed by name.
  const wrong = (w, h) => game.evaluate(([w, h]) => {
    const list = [], near = (a, b) => Math.abs(a - b) <= 1, g = document.getElementById('game').getBoundingClientRect();
    if (!near(g.width, w) || !near(g.height, h)) list.push(`picture ${g.width}x${g.height}`);
    for (const e of document.querySelectorAll('#hud span, #controls button')) {
      const q = e.getBoundingClientRect();
      if (q.left < -1 || q.top < -1 || q.right > w + 1 || q.bottom > h + 1) list.push(`${e.id} is off the screen`);
    }
    return list;
  }, [w, h]);
  for (const [width, height] of [[390, 844], [844, 390], [834, 1194], [1280, 720]]) {
    await game.setViewportSize({ width, height });
    await expect.poll(() => wrong(width, height), { message: `${width}x${height}` }).toEqual([]);
    expect(await noScroll(game)).toBe(true);
  }
});

// With a long score and combo, which take the most room
for (const [name, width, height] of [['a small phone', 320, 568], ['a phone', 390, 844], ['a large phone', 430, 932], ['a small phone on its side', 667, 375], ['a phone on its side', 844, 390], ['a tablet', 834, 1194]]) {
  test(`score, lives, level and combo are clear of the buttons and the bricks on ${name}`, async ({ game }, info) => {
    await game.setViewportSize({ width, height });
    await at(game);
    await game.evaluate(() => { window.combo = 125; window.PRISM.debug.setScore(123450); });
    await picture(game, info, name);
    expect(await game.evaluate(() => {
      const list = [], hits = (q, r) => q.left < r.right && r.left < q.right && q.top < r.bottom && r.top < q.bottom;
      const bricks = innerHeight * 110 / 640; // where the top row begins
      for (const s of document.querySelectorAll('#hud span')) {
        const r = s.getBoundingClientRect();
        if (r.left < 0 || r.right > innerWidth) list.push(`${s.id} is off the screen`);
        if (r.bottom > bricks) list.push(`${s.id} covers the bricks`);
        for (const b of document.querySelectorAll('#controls button')) if (hits(b.getBoundingClientRect(), r)) list.push(`${b.id} covers ${s.id}`);
      }
      return list;
    })).toEqual([]);
  });
}
