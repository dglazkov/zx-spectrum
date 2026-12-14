// The library: the ZXDB searched through ZXInfo, and a shelf of loved games to start from, each a card with its
// loading screen. Choosing one hands it to the page, which fetches the file and loads it.

import featured from '../library/featured.json';
import { choose, Unloadable } from '../library/choose';
import { entryOf, search, type ZxEntry, type ZxHit } from '../library/zxinfo';
import { m, textOf, type Msg } from '../i18n/i18n';
import { h } from './dom';
import { icon } from './icons';

export interface Library {
  readonly el: HTMLElement;
  /** Shows a card as loading (0–1), done (null), or failed (a message). */
  progress(id: string, value: number | null | string): void;
}

/** The shelf: loved games, recorded from the ZXDB (tools/featured.mjs). */
export const SHELF: readonly ZxEntry[] = (featured.entries as ZxHit[]).map(entryOf);

/** A card's badge: the machine, where a 48K will not do (a game for the 128 alone, the +3, the Pentagon); none otherwise. */
export function machineBadge(m: string | null): string | null {
  const name = (m ?? '').replace(/^ZX-Spectrum\s*/, '').replace('128 ', '');
  if (!name || /48K|16K/.test(name)) return null;
  return name;
}

export function createLibrary(onPick: (entry: ZxEntry, from: 'shelf' | 'search') => void): Library {
  const cards = new Map<string, HTMLElement>();

  const card = (entry: ZxEntry, from: 'shelf' | 'search'): HTMLElement => {
    let why: Msg | null = null;
    try {
      choose(entry);
    } catch (e) {
      if (e instanceof Unloadable) why = e.words;
      else throw e;
    }
    const picture = entry.screen
      ? h('img', { src: entry.screen, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', onerror: (e: Event) => (e.target as HTMLElement).replaceWith(placeholder(entry)) })
      : placeholder(entry);
    const el = h(
      'button',
      { type: 'button', class: `card${why ? ' card-off' : ''}`, 'data-id': entry.id, title: why ?? m('Load {title}', { title: entry.title }) },
      h('div', { class: 'card-picture' }, picture, h('div', { class: 'card-load' }, icon('play'), h('span', {}, why ? m('Not here') : m('Load'))), h('div', { class: 'card-bar' })),
      h('div', { class: 'card-text', translate: 'no' }, h('div', { class: 'card-title' }, entry.title), h('div', { class: 'card-meta' }, [entry.year, entry.publisher].filter(Boolean).join(' · ') || ' ')),
      machineBadge(entry.machine) ? h('span', { class: 'card-machine' }, machineBadge(entry.machine)) : null,
    );
    el.addEventListener('click', () => {
      if (!why) onPick(entry, from);
    });
    cards.set(entry.id, el);
    return el;
  };

  const grid = h('div', { class: 'cards' });
  const heading = h('h3', { class: 'library-heading' }, m('From the shelf'));
  const status = h('p', { class: 'library-status', role: 'status' });
  const more = h('button', { type: 'button', class: 'btn more', hidden: true }, m('More'));
  const input = h('input', { type: 'search', class: 'search', placeholder: m('Search the ZXDB: Saboteur, Ultimate, 1985…'), 'aria-label': m('Search the ZXDB'), enterkeyhint: 'search', spellcheck: 'false', autocomplete: 'off' });
  const form = h('form', { class: 'search-form', role: 'search' }, icon('search'), input);

  let query = '';
  let page = 0;
  let shown = 0;
  let controller: AbortController | null = null;

  const showShelf = () => {
    heading.replaceChildren(textOf(m('From the shelf')));
    status.textContent = '';
    status.classList.remove('error');
    grid.replaceChildren(...SHELF.map((e) => card(e, 'shelf')));
    more.hidden = true;
  };

  const run = async (text: string, append: boolean) => {
    controller?.abort();
    controller = new AbortController();
    if (!append) {
      page = 0;
      shown = 0;
      heading.textContent = `“${text}”`;
      status.replaceChildren(textOf(m('Searching…')));
      grid.classList.add('waiting');
    }
    const signal = controller.signal;
    try {
      // The games the archive may hand out; and, beside them, how many more the ZXDB knows that it may not.
      const [result, all] = await Promise.all([search(text, { offset: page, size: 24, signal }), append ? null : search(text, { size: 1, availableOnly: false, signal }).catch(() => null)]);
      if (!append) grid.replaceChildren();
      grid.append(...result.entries.map((e) => card(e, 'search')));
      page += 1;
      shown += result.entries.length;
      const hidden = all ? all.total - result.total : 0;
      status.classList.remove('error');
      status.replaceChildren(
        textOf(result.total ? m('{n} found.', { n: result.total.toLocaleString() }) : m('Nothing found to load. ZXDB knows games by their titles, their authors and their publishers.')),
        hidden > 0
          ? h(
              'span',
              { class: 'library-hidden' },
              ' ',
              hidden === 1
                ? m('{n} more is in the ZXDB but not in the archive to load: their rights holders asked for them not to be handed out (Ultimate’s among them).', { n: hidden.toLocaleString(), count: hidden })
                : m('{n} more are in the ZXDB but not in the archive to load: their rights holders asked for them not to be handed out (Ultimate’s among them).', { n: hidden.toLocaleString(), count: hidden }),
            )
          : '',
      );
      more.hidden = shown >= result.total || result.entries.length === 0;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      if (!append) grid.replaceChildren();
      const again = h('button', { type: 'button', class: 'btn' }, m('Try again'));
      again.addEventListener('click', () => run(text, append));
      status.classList.add('error');
      status.replaceChildren(h('strong', {}, m('The ZXDB could not be reached')), ' ', h('span', {}, m('({why}). The shelf still works: clear the search to go back to it.', { why: (e as Error).message })), ' ', again);
    } finally {
      grid.classList.remove('waiting');
    }
  };

  let timer = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    query = input.value.trim();
    if (!query) {
      controller?.abort();
      showShelf();
      return;
    }
    timer = window.setTimeout(() => run(query, false), 350);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(timer);
    query = input.value.trim();
    if (query) run(query, false);
    else showShelf();
  });
  more.addEventListener('click', () => run(query, true));

  const el = h(
    'section',
    { class: 'panel library', 'aria-label': m('Library') },
    h('header', { class: 'panel-head' }, h('h2', {}, m('Library')), h('a', { class: 'panel-note', href: 'https://zxinfo.dk', target: '_blank', rel: 'noopener' }, 'ZXDB · ZXInfo')),
    form,
    heading,
    status,
    grid,
    more,
  );
  showShelf();

  return {
    el,
    progress(id, value) {
      const c = cards.get(id);
      if (!c) return;
      c.classList.toggle('loading', typeof value === 'number');
      c.classList.toggle('failed', typeof value === 'string');
      if (typeof value === 'number') c.style.setProperty('--progress', value.toFixed(3));
      if (typeof value === 'string') c.title = value;
    },
  };
}

/** A card's picture when the archive has none: the title on a Spectrum-ish ground. */
function placeholder(entry: ZxEntry): HTMLElement {
  const hue = [...entry.title].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 7;
  return h('div', { class: `card-placeholder p${hue + 1}` }, h('span', {}, entry.title));
}
