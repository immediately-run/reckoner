// @vitest-environment happy-dom
// The edit door's stateful half (DOCUMENT_NAVIGATOR_SPEC §4, R3-447): writability by
// the positive `rw` check, both refusal channels with the latch, the silent cases,
// and the staleness signal — driven through the real hook over a mounted probe, with
// the SDK task and filesystem boundary mocked. G-DN-B2/B5's unit halves; the
// host-exercised halves run on the venue against the real gate.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useEditFile } from './useEditFile.ts';
import type { SandboxMount } from '@immediately-run/sdk';
import type { LoadedDocument } from '../document/types.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invokeTask = vi.fn();
const readFile = vi.fn();
let loadVersion = 0;
const capFile = vi.fn((ref: unknown, opts: unknown) => ({ ref, opts, capped: true }));
vi.mock('@immediately-run/sdk/tasks', () => ({ invokeTask: (...a: unknown[]) => invokeTask(...a), capFile: (ref: unknown, opts: unknown) => capFile(ref, opts) }));
vi.mock('../document/fsReader.ts', () => ({ fsReader: () => ({ readFile }) }));
vi.mock('../app/reportSession.ts', () => ({ latestReportLoad: () => loadVersion }));

const mount = (over: Partial<SandboxMount>): SandboxMount =>
  ({ id: 'content:o/r', path: '/mnt/h', type: 'content', mode: 'rw', ...over }) as SandboxMount;

interface Probe {
  canEditPath: (rel: string) => boolean;
  onEdit: (rel: string) => void;
  notice: string | null;
  edited: boolean;
  clearStale: () => void;
}

let probe: Probe | null = null;
let root: Root | null = null;

type RenderedDocument = { loaded: Pick<LoadedDocument, 'root' | 'worksheets'>; loadVersion: number };

const rendered = (source: string): RenderedDocument => ({
  loaded: {
    root: '/mnt/h',
    worksheets: [{ path: 'worksheets/review.sheet.js', name: 'review', source }],
  },
  loadVersion,
});

function EditProbe({ mount, document }: { mount: SandboxMount | null; document?: RenderedDocument }) {
  const state = useEditFile(mount, document);
  useEffect(() => {
    probe = state;
  }, [state]);
  return null;
}

function renderMount(mount: SandboxMount | null, document?: RenderedDocument): void {
  act(() => root!.render(createElement(EditProbe, { mount, document })));
}

function renderHook(m: SandboxMount | null, snapshot?: RenderedDocument): void {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  renderMount(m, snapshot);
}

function unmount(): void {
  act(() => root?.unmount());
  probe = null;
}

beforeEach(() => {
  loadVersion = 0;
  invokeTask.mockReset();
  capFile.mockClear();
  readFile.mockReset();
  readFile.mockRejectedValue(new Error('file unavailable'));
});

async function edit(rel = 'worksheets/review.sheet.js'): Promise<void> {
  await act(async () => {
    probe?.onEdit(rel);
  });
}

function delaySave(): () => void {
  let finish!: () => void;
  invokeTask.mockReturnValue(new Promise<{ saved: boolean }>((resolve) => {
    finish = () => resolve({ saved: true });
  }));
  return finish;
}

describe('useEditFile', () => {
  it('writable only by the POSITIVE rw check (DN-R2): ro and absent are not doors', () => {
    renderHook(mount({ mode: 'rw' }));
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(true);
    unmount();
    renderHook(mount({ mode: 'ro' }));
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(false);
    unmount();
    renderHook(null);
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(false);
    unmount();
  });

  it('a path failing the §4.3 gate is never a door, and onEdit declines it silently', async () => {
    renderHook(mount({}));
    expect(probe!.canEditPath('worksheets/../../evil.sheet.js')).toBe(false);
    await edit('worksheets/../../evil.sheet.js');
    expect(invokeTask).not.toHaveBeenCalled();
    expect(probe!.notice).toBeNull();
    unmount();
  });

  it('the call addresses the descriptor id (the universal scheme:locator form); a mount with no id is not a door', async () => {
    renderHook(mount({ id: 'content:owner/repo' }));
    await edit();
    expect(capFile).toHaveBeenCalledWith({ mountId: 'content:owner/repo', relPath: 'worksheets/review.sheet.js' }, { mode: 'rw' });
    unmount();
    // fail-closed: the host's grant lookup is an exact match on the mountId and no
    // fallback is documented, so an id-less mount never gets a doomed call
    renderHook(mount({ id: undefined, path: '/mnt/fallback' }));
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(false);
    await edit();
    expect(invokeTask).toHaveBeenCalledTimes(1); // only the earlier addressed call — no doomed one
    unmount();
  });

  it('saved:true flips the staleness signal; clearStale() resets it (§4.4)', async () => {
    renderHook(mount({}));
    invokeTask.mockResolvedValue({ saved: true });
    await edit();
    expect(probe!.edited).toBe(true);
    expect(probe!.notice).toBeNull();
    act(() => probe!.clearStale());
    expect(probe!.edited).toBe(false);
    unmount();
  });

  it('does not mark a rendered save stale when the editor closes after the watched rebuild', async () => {
    const finish = delaySave();
    renderHook(mount({}), rendered('before'));
    await edit();
    readFile.mockResolvedValue('saved');
    renderMount(mount({}), rendered('saved'));
    await act(async () => finish());
    expect(probe!.edited).toBe(false);
    expect(readFile).toHaveBeenCalledWith('/mnt/h/worksheets/review.sheet.js');

    renderMount(mount({ id: 'content:o/other' }));
    expect(probe!.edited).toBe(false);
    renderMount(mount({}));
    expect(probe!.edited).toBe(false);
    unmount();
  });

  it.each([true, false])('keeps the reload fallback for an older snapshot (rebuild first: %s)', async (rebuildFirst) => {
    const finish = delaySave();
    renderHook(mount({}), rendered('before'));
    await edit();
    if (rebuildFirst) renderMount(mount({}), rendered('before'));
    readFile.mockResolvedValue('saved');
    await act(async () => finish());
    if (!rebuildFirst) renderMount(mount({}), rendered('before'));
    expect(probe!.edited).toBe(true);

    renderMount(mount({}), rendered('saved'));
    expect(probe!.edited).toBe(false);
    renderMount(mount({}), rendered('later change'));
    expect(probe!.edited).toBe(false); // an acknowledged edit cannot latch again
    unmount();
  });

  it('keeps the fallback after a failed verification until a post-save load reads the worksheet', async () => {
    const finish = delaySave();
    renderHook(mount({}), rendered('before'));
    await edit();
    loadVersion++;
    const inFlight = rendered('before');
    await act(async () => finish());
    expect(readFile).toHaveBeenCalledOnce();
    expect(probe!.edited).toBe(true);
    expect(probe!.notice).toBeNull();

    renderMount(mount({}), inFlight);
    expect(probe!.edited).toBe(true);

    loadVersion++;
    const missingWorksheet = rendered('');
    missingWorksheet.loaded.worksheets = [];
    renderMount(mount({}), missingWorksheet);
    expect(probe!.edited).toBe(true);

    loadVersion++;
    renderMount(mount({}), rendered('saved'));
    expect(probe!.edited).toBe(false);
    expect(readFile).toHaveBeenCalledOnce();
    unmount();
  });

  it('does not mark the new workbook stale when the previous editor closes late', async () => {
    const finish = delaySave();
    renderHook(mount({}));
    await edit();

    renderMount(mount({ path: '/mnt/other' }));
    await act(async () => finish());
    expect(probe!.edited).toBe(false);
    unmount();
  });

  it('the result-carried refusal (saved:false) draws one plain message and latches the door off (DN-R1)', async () => {
    renderHook(mount({}));
    invokeTask.mockResolvedValue({ saved: false });
    await edit();
    expect(probe!.notice).toBe('This document can’t be edited here.');
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(false);
    unmount();
  });

  it('forbidden (the rejection channel) latches too, and the latch re-arms when the mount state changes', async () => {
    renderHook(mount({ id: 'content:a/b', mode: 'rw' }));
    invokeTask.mockRejectedValue(Object.assign(new Error('no'), { code: 'forbidden' }));
    await edit();
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(false);
    unmount();
    // the latch is SESSION-scoped ("repeated dead clicks"), not durable: a fresh instance
    // (a reloaded app) re-offers once — and a mount that is not rw is never a door anyway.
    renderHook(mount({ id: 'content:a/b', mode: 'ro' }));
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(false); // ro is not a door either way
    unmount();
    renderHook(mount({ id: 'content:a/b', mode: 'rw' }));
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(true);
    unmount();
  });

  it('cancelled is silent; other codes name themselves; a host-less boot is a no-op (§4.1/§4.2)', async () => {
    renderHook(mount({}));
    invokeTask.mockRejectedValue(Object.assign(new Error('dismissed'), { code: 'cancelled' }));
    await edit();
    expect(probe!.notice).toBeNull();
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(true);
    invokeTask.mockRejectedValue(Object.assign(new Error('slow'), { code: 'timeout' }));
    await edit();
    expect(probe!.notice).toBe('Couldn’t open the editor (timeout).');
    expect(probe!.canEditPath('worksheets/x.sheet.js')).toBe(true); // not latched
    invokeTask.mockRejectedValue(new Error('SDK invokeTask: no host transport'));
    await edit();
    expect(probe!.notice).toBeNull();
    unmount();
  });
});
