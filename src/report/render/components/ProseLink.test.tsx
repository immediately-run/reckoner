// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openExternal } from '@immediately-run/sdk/openExternal';
import { TinkerableContext } from '@immediately-run/sdk/TinkerableContext';
import Markdown from './Markdown.tsx';

vi.mock('@immediately-run/sdk/openExternal', () => ({ openExternal: vi.fn() }));

const ask = vi.mocked(openExternal);
const OUTER = 'https://immediately.run/present/github/a/b/main/files/x.reckoner';

async function render(text: string, outerHref = OUTER): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.append(container);
  await act(async () => {
    createRoot(container).render(
      createElement(TinkerableContext.Provider, { value: { outerHref } as never }, createElement(Markdown, { text })),
    );
  });
  return container;
}
const click = (link: Element): Event => {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  link.dispatchEvent(event);
  return event;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  ask.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('a link in prose', () => {
  it('to an https address is opened by the host, inside the click', async () => {
    const link = (await render('see [the source](https://example.com/data)')).querySelector('a')!;
    expect(link.getAttribute('href')).toBe('https://example.com/data');
    expect(click(link).defaultPrevented).toBe(true);
    expect(ask).toHaveBeenCalledWith('https://example.com/data');
  });

  it.each([
    ['unsupported', 1],
    ['declined', 0],
    ['forbidden', 0],
  ])('after a `%s` refusal opens %i windows itself', async (code, windows) => {
    ask.mockRejectedValue(Object.assign(new Error('refused'), { code }));
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    click((await render('[x](https://example.com/)')).querySelector('a')!);
    await settle();
    expect(open).toHaveBeenCalledTimes(windows);
  });

  it.each(['https://immediately.run/spaces/s1', '/spaces/s1'])('to the host itself (%s) is a platform link', async (href) => {
    const link = (await render(`[shared](${href})`)).querySelector('a')!;
    expect(link.getAttribute('href')).toBe('https://immediately.run/spaces/s1');
    expect(link.getAttribute('target')).toBe('_top');
    expect(ask).not.toHaveBeenCalled();
  });

  it.each(['http://example.com/data', 'https://user:secret@example.com/'])('the host will not open (%s) is text', async (href) => {
    const prose = await render(`see [the source](${href}).`);
    expect(prose.querySelector('a')).toBeNull();
    expect(prose.textContent).toBe(`see the source (${href}).`);
  });

  it.each(['mailto:someone@example.com', '#totals'])('%s stays in the frame', async (href) => {
    const link = (await render(`[x](${href})`)).querySelector('a')!;
    expect(link.getAttribute('href')).toBe(href);
    expect(link.getAttribute('target')).toBeNull();
  });

  it('of any other kind is only its words', async () => {
    const prose = await render('[x](javascript:void)');
    expect(prose.querySelector('a')).toBeNull();
    expect(prose.textContent).toBe('x');
  });

  it('without a host is an ordinary new-tab link', async () => {
    const link = (await render('[x](http://example.com/)', '')).querySelector('a')!;
    expect(link.getAttribute('target')).toBe('_blank');
  });
});
