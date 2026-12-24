// The page test's part for nerd's feedback card, from F7 and from Settings, which keeps the keys typed into it from the
// machine. What the page counts is the suite usage's (../usage), as it is counted in a reader's Chrome alone.

import { group } from '../../../crux/chrome/harness.ts';
import { assert, open, until, wait } from '../harness.mjs';

const test = group('telemetry', { covers: ['web/src/telemetry.ts', 'crux/widget'], why: 'what a person says of the page, sent' });

test('nerd’s feedback card: F7 and Settings open it, what is typed in it is not the machine’s, and it is sent as one line', { covers: ['web/src/telemetry.ts', 'web/src/ui/settings.ts', 'web/src/ui/help.ts', 'web/src/input/pc-keyboard.ts', 'crux/widget'] }, async ({ page }) => {
  await open(page);
  await wait(page, 2000);
  const bottom = () => page.evaluate(() => window.zx.emulator.screenText().split('\n')[23]);
  const before = await bottom();
  // F7, the key the Spectrum has not got: the card, its words in focus.
  await page.mouse.click(5, 300);
  await page.keyboard.press('F7');
  assert(await page.evaluate(() => !!document.querySelector('#nerd-feedback')), 'F7 did not open the feedback card');
  // Typed into the card: its own, and none of it the machine's (a 48K at BASIC would print a keyword for each key).
  await page.keyboard.type('Saboteur loads');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await wait(page, 500);
  const typed = await page.evaluate(() => document.querySelector('#nerd-feedback').shadowRoot.querySelector('textarea').value);
  assert(typed === 'Saboteur loads', `the card's words: ${JSON.stringify(typed)}`);
  const after = await bottom();
  const touched = await page.evaluate(() => window.zx.app.touched);
  assert(after === before && !touched, `the machine took keys typed into the card: ${JSON.stringify(after)} (touched ${touched})`);
  // A click in its words keeps the focus there (the page lets go of a clicked control's focus, not a card's).
  await page.locator('#nerd-feedback textarea').click();
  await page.keyboard.type(' well');
  await page.keyboard.press('Control+Enter');
  assert(await until(page, () => document.querySelector('#nerd-feedback')?.shadowRoot.querySelector('.done') !== null, null, { step: 100, max: 5_000 }), 'the card did not say it was sent');
  const sent = page.nerd.filter((n) => n.path === '/nerd/feedback').map((n) => n.body);
  assert(sent.length === 1 && sent[0].words === 'Saboteur loads well' && sent[0].page === '/' && Array.isArray(sent[0].events) && Array.isArray(sent[0].errors), JSON.stringify(sent));
  await page.locator('#nerd-feedback .send').click();
  assert(await page.evaluate(() => !document.querySelector('#nerd-feedback')), 'the card stayed open after Close');
  // From Settings, which puts itself away for it; and the Keys sheet lists F7.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Send feedback' }).click();
  const fromSettings = await page.evaluate(() => ({ card: !!document.querySelector('#nerd-feedback'), settings: document.querySelector('dialog.settings').open }));
  assert(fromSettings.card && !fromSettings.settings, `from Settings: ${JSON.stringify(fromSettings)}`);
  await page.keyboard.press('Escape');
  const keys = await page.evaluate(() => document.querySelector('dialog.help').textContent);
  assert(keys.includes('F7') && keys.includes('Send feedback on the page'), 'the Keys sheet does not list F7');
  return `sent: ${JSON.stringify(sent[0].words)}`;
});
