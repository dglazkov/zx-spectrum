// The page test's parts for keeping the machine: save slots, snapshots, rewind, a breakpoint, the settings. A change
// here runs only these.

import { readFileSync } from 'node:fs';
import { group, pause } from '../../../crux/chrome/harness.ts';
import { assert, open, ready, screen, until, wait } from '../harness.mjs';

const test = group('state', { covers: ['web/src/state/saves.ts'], why: 'what the page keeps of the machine, across reloads' });

test('save slots: F2 keeps the machine, F4 puts it back, after a reload too, with the game’s tape in the deck', { covers: ['web/src/state/saves.ts', 'web/src/ui/game.ts'] }, async ({ page }) => {
  await open(page, { query: '?game=4293', storage: { loading: 'accelerated' } });
  assert(await until(page, () => window.zx.emulator.peek(0x5800) === 0x4f && !window.zx.emulator.tape.state().playing, null, { step: 200, max: 20_000 }), 'the game did not load');
  await page.evaluate(() => window.zx.emulator.poke(0x8000, 0x5a));
  await page.mouse.click(5, 300);
  await page.keyboard.press('F2');
  assert(await until(page, () => document.querySelectorAll('.slot.filled').length === 1, null, { step: 100, max: 5_000 }), 'the quick slot is not filled');
  await page.evaluate(() => window.zx.emulator.poke(0x8000, 0));
  await page.keyboard.press('F4');
  assert(await until(page, () => window.zx.emulator.peek(0x8000) === 0x5a, null, { step: 100, max: 5_000 }), 'F4 did not put it back');
  // Another visit: the link loads the game afresh; F4 brings back the moment, the tape where it was.
  await page.reload();
  await ready(page);
  assert(await until(page, () => window.zx.emulator.tape.state().playing, null, { step: 200, max: 10_000 }), 'the game did not load again');
  await page.mouse.click(5, 300);
  await page.keyboard.press('F4');
  assert(await until(page, () => window.zx.emulator.peek(0x8000) === 0x5a, null, { step: 100, max: 5_000 }), 'the slot did not come back after a reload');
  const after = await page.evaluate(() => ({ slots: document.querySelectorAll('.slot.filled').length, tape: window.zx.emulator.tape.state() }));
  assert(after.slots === 1 && after.tape.loaded && after.tape.position > 30, JSON.stringify(after));
  return `tape at ${after.tape.position.toFixed(1)} s`;
});

// Chrome's own refusal: the origin's quota set to a byte, so that a save's transaction aborts as it commits.
for (const [lang, name, quick, numbered] of [
  ['en', 'English', 'Saved in the quick slot while this page is open: this browser’s storage is full.', 'Saved in slot 2 while this page is open: this browser’s storage is full.'],
  ['ru', 'Russian', 'Сохранено в быструю ячейку, пока открыта эта страница: хранилище браузера заполнено.', 'Сохранено в ячейку 2, пока открыта эта страница: хранилище браузера заполнено.'],
])
  test(`with storage full, a save says so in ${name}, and lasts while the page is open`, { covers: ['web/src/state/saves.ts', 'web/src/ui/game.ts', 'web/src/i18n'] }, async ({ page }) => {
    await open(page, { query: `?lang=${lang}&game=4293` });
    assert(await until(page, () => document.querySelector('[data-slot="2"] .slot-save') !== null, null, { step: 100, max: 5_000 }), 'no slots to save in');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Storage.overrideQuotaForOrigin', { origin: new URL(page.url()).origin, quotaSize: 1 });
    const says = (text) => until(page, (wanted) => [...document.querySelectorAll('.toast-text')].some((t) => t.textContent === wanted), text, { step: 100, max: 5_000 });
    const toasts = () => page.evaluate(() => [...document.querySelectorAll('.toast-text')].map((t) => t.textContent).join(' | '));
    await page.evaluate(() => window.zx.emulator.poke(0x8000, 0x5a));
    await page.mouse.click(5, 300);
    await page.keyboard.press('F2');
    assert(await says(quick), `the quick slot’s save says: ${await toasts()}`);
    await page.click('[data-slot="2"] .slot-save');
    assert(await says(numbered), `slot 2’s save says: ${await toasts()}`);
    await page.evaluate(() => window.zx.emulator.poke(0x8000, 0));
    await page.keyboard.press('F4');
    assert(await until(page, () => window.zx.emulator.peek(0x8000) === 0x5a, null, { step: 100, max: 5_000 }), 'F4 did not put it back');
    return quick;
  });

test('saves a snapshot, and loads one dropped on the page', async ({ page }) => {
  await open(page);
  await wait(page, 2000);
  await page.evaluate(() => window.zx.emulator.poke(0x8000, 0x5a));
  const files = [];
  for (const format of ['z80', 'szx', 'sna']) {
    await page.getByRole('button', { name: 'Snapshot' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: `Save as .${format}` }).click();
    const file = await download;
    files.push({ name: file.suggestedFilename(), bytes: readFileSync(await file.path()) });
  }
  assert(files.every((f, i) => f.name.endsWith(['.z80', '.szx', '.sna'][i]) && f.bytes.length > 300), files.map((f) => `${f.name} ${f.bytes.length}`).join(', '));
  for (const f of files) {
    await page.evaluate(() => window.zx.emulator.poke(0x8000, 0));
    await page.evaluate(
      ([b64, name]) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], name));
        window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt }));
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, cancelable: true }));
      },
      [f.bytes.toString('base64'), f.name],
    );
    await page.waitForFunction(() => window.zx.emulator.peek(0x8000) === 0x5a);
  }
  await wait(page, 500);
  const text = (await screen(page)).split('\n')[23];
  assert(text.includes('Sinclair Research'), `after the snapshots: ${JSON.stringify(text)}`);
  return files.map((f) => `${f.name} ${f.bytes.length} bytes`).join(', ');
});

test('rewinds: a moment every half second, its picture shown while choosing, and the machine put back to it', { covers: ['web/src/state/rewind.ts', 'web/src/ui/timeline.ts', 'web/src/ui/osd.ts', 'crux/wasm/Cargo.toml', 'crux/wasm/src', 'scripts/build-wasm.sh'] }, async ({ page }) => {
  await open(page);
  await wait(page, 4000);
  const before = await page.evaluate(() => ({ moments: window.zx.app.rewind.length, history: window.zx.app.history, first: Array.from(window.zx.app.rewind.list()[0].colours).reduce((a, b) => a + b, 0) }));
  assert(before.moments >= 7, `${before.moments} moments after 4 s`);
  // The first moment's colours were read before the module's memory grew (making the moments' reader grows it).
  assert(before.first > 1000, `the first moment's colours count ${before.first} pixels`);
  // Something to go back from: LOAD typed on the bottom line.
  await page.mouse.click(5, 300);
  await page.keyboard.press('j');
  await wait(page, 2000);
  assert((await screen(page)).split('\n')[23].startsWith('LOAD'), 'LOAD was not typed');
  await page.focus('.timeline-track');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
  const chosen = await page.evaluate(() => {
    const app = window.zx.app;
    const list = app.rewind.list();
    const m = list[list.length - 7];
    const picture = window.zx.emulator.statePicture(m.state);
    // What is on the screen now is the moment's picture, not the machine's.
    const p = window.zx.renderer.readPixels();
    return { previewing: !!app.preview, frame: m.frame, picture: picture && Array.from(picture.subarray(23 * 8 * 352 + 48 * 352 + 48, 23 * 8 * 352 + 48 * 352 + 100)), drawn: p.width > 0 };
  });
  const osd = await page.evaluate(() => ({ kind: document.querySelector('.osd')?.dataset.kind, hidden: document.querySelector('.osd')?.hidden, drained: document.body.classList.contains('previewing') }));
  await page.keyboard.press('Enter');
  const after = await page.evaluate(() => ({ history: window.zx.app.history, bottom: window.zx.emulator.screenText().split('\n')[23], frame: Array.from(window.zx.emulator.frame().subarray(23 * 8 * 352 + 48 * 352 + 48, 23 * 8 * 352 + 48 * 352 + 100)) }));
  assert(chosen.previewing, 'no moment shown while choosing');
  assert(osd.kind === 'preview' && !osd.hidden && osd.drained, `the screen while previewing: ${JSON.stringify(osd)}`);
  assert(after.history === chosen.frame && after.history < before.history + 100, `history ${before.history} → ${after.history}`);
  assert(!after.bottom.startsWith('LOAD'), `after going back the bottom line reads ${JSON.stringify(after.bottom)}`);
  assert(JSON.stringify(after.frame) === JSON.stringify(chosen.picture), 'the picture after going back is not the moment’s');
  return `back to frame ${after.history}`;
});

test('a breakpoint stops the machine, and the inspector shows where, disassembled', { covers: ['web/src/ui/inspector.ts', 'web/src/ui/settings.ts'] }, async ({ page }) => {
  await open(page);
  await wait(page, 2000);
  await page.locator('button[title="Settings"]').click();
  await page.fill('.inspector input[aria-label="Breakpoint address, in hex"]', '0038');
  await page.locator('.inspector button', { hasText: 'Break at' }).click();
  await page.keyboard.press('Escape');
  await wait(page, 200);
  const stopped = await page.evaluate(() => ({ pc: window.zx.emulator.registers().pc, at: window.zx.emulator.breakpoint, speed: window.zx.app.scheduler.speed, open: document.querySelector('dialog.settings').open, code: document.querySelector('.dump.code')?.textContent ?? '' }));
  assert(stopped.pc === 0x38 && stopped.at === 0x38 && stopped.speed === 'pause', JSON.stringify(stopped));
  assert(stopped.open && /▶ 0038 +F5 +PUSH AF/.test(stopped.code), stopped.code.split('\n')[0]);
  const f0 = await page.evaluate(() => window.zx.emulator.frameCount);
  await page.locator('.inspector .bp').click();
  await page.locator('.inspector button', { hasText: 'Run' }).click();
  await page.keyboard.press('Escape');
  await wait(page, 1000);
  const ran = (await page.evaluate(() => window.zx.emulator.frameCount)) - f0;
  assert(ran >= 45, `${ran} frames after Run`);
  return stopped.code.split('\n')[0].trim();
});

test('the keyboard button is lit while the keyboard shows, puts it away and brings it back, and is remembered', { covers: ['web/src/keyboard/keyboard.ts', 'web/src/state/settings.ts', 'web/src/ui/icons.ts', 'web/src/style.css'] }, async ({ page }) => {
  await open(page);
  const state = () =>
    page.evaluate(() => ({
      pressed: document.querySelector('.tools button:has(.icon-keyboard)').getAttribute('aria-pressed'),
      lit: getComputedStyle(document.querySelector('.tools button:has(.icon-keyboard)')).color,
      shown: getComputedStyle(document.querySelector('.keyboard-wrap')).display !== 'none',
    }));
  const on = await state();
  assert(on.pressed === 'true' && on.shown, `at first: ${JSON.stringify(on)}`);
  await page.click('.tools button:has(.icon-keyboard)');
  const off = await state();
  assert(off.pressed === 'false' && !off.shown && off.lit !== on.lit, `put away: ${JSON.stringify(off)}, lit ${on.lit} before`);
  await page.reload();
  await page.waitForSelector('body[data-ready]', { state: 'attached' });
  const remembered = await state();
  assert(remembered.pressed === 'false' && !remembered.shown, `after a reload: ${JSON.stringify(remembered)}`);
  await page.click('.tools button:has(.icon-keyboard)');
  const back = await state();
  assert(back.pressed === 'true' && back.shown && back.lit === on.lit, `brought back: ${JSON.stringify(back)}`);
  return `lit ${on.lit}, put away ${off.lit}`;
});

test('remembers its settings across a reload', { covers: ['web/src/state/settings.ts', 'web/src/ui/settings.ts'] }, async ({ page }) => {
  await open(page);
  await page.locator('.display .seg', { hasText: 'Sharp' }).click();
  await page.reload();
  await page.waitForSelector('body[data-ready]', { state: 'attached' });
  const display = await page.evaluate(() => document.body.dataset.display);
  assert(display === 'sharp', `display ${display} after a reload`);
});

test('pausing stops animation frames while keeping pause OSD, step, rewind preview, and gamepad updates working', { covers: ['web/src/ui/osd.ts', 'web/src/ui/inspector.ts', 'web/src/ui/timeline.ts', 'web/src/input/gamepad.ts'] }, async ({ page }) => {
  await open(page);
  await wait(page, 2000);
  await page.mouse.click(5, 300);
  await page.keyboard.press('F9');
  const pausedOsd = await page.evaluate(() => ({ kind: document.querySelector('.osd')?.dataset.kind, hidden: document.querySelector('.osd')?.hidden }));
  assert(pausedOsd.kind === 'paused' && !pausedOsd.hidden, `pause OSD immediately after F9: ${JSON.stringify(pausedOsd)}`);

  await page.evaluate(() => {
    const orig = window.requestAnimationFrame.bind(window);
    window.__rafCount = 0;
    window.requestAnimationFrame = (cb) => {
      window.__rafCount++;
      return orig(cb);
    };
  });
  const f0 = await page.evaluate(() => window.zx.emulator.frameCount);
  await wait(page, 500);
  const idle = await page.evaluate(() => ({ raf: window.__rafCount, frames: window.zx.emulator.frameCount }));
  assert(idle.raf === 0 && idle.frames === f0, `while paused for 500 ms: ${JSON.stringify(idle)} (from frame ${f0})`);

  // Opening Settings while paused shows the inspector; Step runs one instruction and refreshes it.
  await page.locator('button[title="Settings"]').click();
  const beforeStep = await page.evaluate(() => ({ t: window.zx.emulator.registers().t, regs: document.querySelector('.inspector .regs')?.textContent ?? '', code: document.querySelector('.dump.code')?.textContent ?? '' }));
  assert(beforeStep.code.length > 0, 'inspector was empty when opened while paused');
  await page.locator('.inspector button', { hasText: 'Step' }).click();
  const afterStep = await page.evaluate(() => ({ t: window.zx.emulator.registers().t, regs: document.querySelector('.inspector .regs')?.textContent ?? '', code: document.querySelector('.dump.code')?.textContent ?? '' }));
  assert(afterStep.t !== beforeStep.t && afterStep.regs !== beforeStep.regs, `Step did not update inspector while paused: ${beforeStep.t} -> ${afterStep.t}`);
  await page.keyboard.press('Escape');

  // Rewind preview while paused shows PREVIEW, then Escape restores PAUSED and stops rAF again.
  await page.focus('.timeline-track');
  await page.keyboard.press('ArrowLeft');
  const preview = await page.evaluate(() => ({ previewing: !!window.zx.app.preview, kind: document.querySelector('.osd')?.dataset.kind }));
  assert(preview.previewing && preview.kind === 'preview', `preview while paused: ${JSON.stringify(preview)}`);
  await page.keyboard.press('Escape');
  const afterPreview = await page.evaluate(() => ({ previewing: !!window.zx.app.preview, kind: document.querySelector('.osd')?.dataset.kind, hidden: document.querySelector('.osd')?.hidden }));
  assert(!afterPreview.previewing && afterPreview.kind === 'paused' && !afterPreview.hidden, `after preview while paused: ${JSON.stringify(afterPreview)}`);
  await page.evaluate(() => (window.__rafCount = 0));
  await wait(page, 500);
  const rafAfterPreview = await page.evaluate(() => window.__rafCount);
  assert(rafAfterPreview === 0, `rAF ticks after leaving preview while paused: ${rafAfterPreview}`);

  // Gamepad connect presents once even while paused.
  await page.evaluate(() => {
    const pad = { connected: true, axes: [0, 0], buttons: Array.from({ length: 16 }, () => ({ pressed: false })) };
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad] });
    window.dispatchEvent(new Event('gamepadconnected'));
  });
  const padSeen = await page.evaluate(() => window.zx.app.gamepad);
  assert(padSeen === true, 'gamepadconnected was not reflected while paused');

  // Resuming with F9 starts frames again and clears the pause OSD.
  await page.mouse.click(5, 300);
  await page.keyboard.press('F9');
  await wait(page, 500);
  const resumed = await page.evaluate(() => ({
    frames: window.zx.emulator.frameCount,
    kind: document.querySelector('.osd')?.dataset.kind,
    hidden: document.querySelector('.osd')?.hidden,
  }));
  assert(resumed.frames > f0 + 15 && resumed.kind === 'none' && resumed.hidden, `after resuming: ${JSON.stringify(resumed)} (from frame ${f0})`);
  return `0 rAF paused, Step ${beforeStep.t}->${afterStep.t}, resumed +${resumed.frames - f0} frames`;
});

for (const [lang, name] of [['en', 'English'], ['ru', 'Russian']])
  test(`rewind timeline ticks never overlap in ${name} across narrow viewports, long spans, or paused resizes`, { covers: ['web/src/ui/timeline.ts', 'web/src/i18n'] }, async ({ page }) => {
    const measure = () =>
      page.evaluate(async () => {
        await document.fonts.ready;
        const ticks = [...document.querySelectorAll('.timeline-ticks .tick')]
          .filter((el) => getComputedStyle(el).display !== 'none')
          .map((el) => {
            const r = el.getBoundingClientRect();
            return { text: el.textContent, now: el.classList.contains('now'), left: r.left, right: r.right };
          });
        const overlaps = [];
        for (let i = 0; i < ticks.length; i++) {
          for (let j = i + 1; j < ticks.length; j++) {
            const a = ticks[i], b = ticks[j];
            const ov = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            if (ov >= 0) overlaps.push(`${a.text}<->${b.text}:${ov.toFixed(1)}px`);
          }
        }
        return {
          track: Math.round(document.querySelector('.timeline-track').getBoundingClientRect().width),
          count: ticks.length,
          hasNow: ticks.some((t) => t.now),
          texts: ticks.map((t) => t.text),
          overlaps,
        };
      });

    await open(page, { query: `?lang=${lang}`, storage: { display: 'tv', crop: 'tv' } });
    await wait(page, 2000);
    // Start wide and short: all baseline ticks are present, proving collisions are skipped selectively.
    await page.setViewportSize({ width: 1440, height: 900 });
    await wait(page, 600);
    const wide = await measure();
    assert(wide.hasNow && wide.count >= 4, `${lang} 1440x900 short should keep all ticks: ${JSON.stringify(wide)}`);
    assert(wide.overlaps.length === 0, `${lang} 1440x900 short overlaps: ${wide.overlaps.join(', ')}`);

    // Check short and long spans across desktop landscape-phone, narrow desktop, and upright-phone widths.
    for (const span of [null, 120, 300, 600]) {
      if (span !== null) {
        await page.evaluate((sec) => {
          const app = window.zx.app;
          const list = app.rewind.list();
          list[0].frame = app.history - Math.round(sec * window.zx.emulator.frameRate);
        }, span);
        await wait(page, 600);
      }
      for (const vp of [{ width: 844, height: 390 }, { width: 800, height: 600 }, { width: 390, height: 844 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(vp);
        await wait(page, 600);
        const r = await measure();
        assert(r.hasNow, `${lang} ${vp.width}x${vp.height} span=${span ?? 'short'} missing now tick`);
        assert(r.overlaps.length === 0, `${lang} ${vp.width}x${vp.height} span=${span ?? 'short'} track=${r.track}px overlaps: ${r.overlaps.join(', ')} (${r.texts.join(' | ')})`);
      }
    }

    // Resizing from wide to narrow while paused still redraws ticks cleanly via ResizeObserver.
    await page.mouse.click(5, 300);
    await page.keyboard.press('F9');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.runFor(50);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.clock.runFor(50);
    const pausedNarrow = await measure();
    assert(pausedNarrow.hasNow && pausedNarrow.overlaps.length === 0, `${lang} paused resize 844x390 overlaps: ${pausedNarrow.overlaps.join(', ')}`);
    return `0 overlaps across 4 viewports, 4 spans, and paused resize`;
  });
