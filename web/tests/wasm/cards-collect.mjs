// What `nerd test cards` collects before it chooses (tests/wasm/cards.mjs): each test's part, by the name nerd's reporter
// gives it, and its spec, a line of JSON each in $CARDS_COLLECT. Vitest's reporter interface (onTestCaseResult).
import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../..', import.meta.url));

export default class CardsCollect {
  onTestCaseResult(test) {
    const part = test.fullName.replace(/ > /g, ' › ');
    appendFileSync(process.env.CARDS_COLLECT, `${JSON.stringify({ part, file: relative(repository, test.module.moduleId) })}\n`);
  }
}
