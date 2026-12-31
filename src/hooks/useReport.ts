// The report hook (shell B). Loads the bundled document, runs the engine once, exposes
// the `Bindings` port to the view, and re-renders on a param write (widget) or a reload.
// R3-768 removed the app-supplied live-feed runtimes (the demo tick and the usage rollups):
// a bundled document is fully frozen, and a *dispatched* workbook's feeds are the
// connector-realm's job (R3-769), never report-view wiring. Kept out of App.tsx
// (Fast-Refresh: components file exports only components).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { buildReportSession, sessionBindings } from '../app/reportSession.ts';
import type { LoadedReportSession, SeedDocument } from '../app/reportSession.ts';
import type { SandboxMount } from '@immediately-run/sdk';
import type { TaskInput } from '@immediately-run/sdk/tasks';
import type { Bindings } from '../report/render/bindings.ts';
import { resolveWorkbookMount } from '../app/dispatch.ts';
import { watchDocument } from '../document/watchDocument.ts';

export type ReportState =
  | { status: 'loading'; watching: boolean }
  | { status: 'error'; message: string; watching: boolean }
  | { status: 'ready'; session: LoadedReportSession; bindings: Bindings; tick: number; watching: boolean };

export interface ReportReload {
  /** Force a fresh session build (§4.4 of DOCUMENT_NAVIGATOR_SPEC): the session
   *  reads the document once, so after an out-of-band edit (the platform editor,
   *  a write the host landed in the corpus) the rendered report is stale until
   *  the caller reloads. Pure state change — the effect below does the work. */
  reload: () => void;
}

export function useReport(
  seed: SeedDocument,
  mounts: readonly SandboxMount[] = [],
  taskInput?: TaskInput | null,
): ReportState & ReportReload {
  const [session, setSession] = useState<LoadedReportSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // The staleness answer's reload half (DOCUMENT_NAVIGATOR_SPEC §4.4): a counter the
  // session-building effect keys on, so `reload()` re-reads the document through the
  // SAME mount resolution rather than remounting anything.
  const [reloadToken, setReloadToken] = useState(0);
  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  // Match the session's workbook, but restart the watch only when its root changes.
  const dispatch = resolveWorkbookMount(mounts, taskInput);
  const dispatchKey = dispatch.ok ? dispatch.root : '';

  // R3-766 (§4.4 amended): a dispatched workbook's files change out-of-band — watch the
  // workbook mount and rebuild on change. One watch per dispatched root; a root change
  // aborts the old watch via this effect's cleanup before the new one starts. The watch
  // calls the existing `reload`, so the rebuild goes through the same session path.
  // `watching` is only TRUE once the watch has DELIVERED an event (that is what proves the
  // host relays to this mount) and has not gone unavailable — so a present-but-silent
  // watch keeps the §4.4 fallback notice rather than suppressing it. Both signals are
  // keyed by `dispatchKey` and set only from the watch's async callbacks.
  const [watchUnavailableFor, setWatchUnavailableFor] = useState<string | null>(null);
  const [watchLivenedFor, setWatchLivenedFor] = useState<string | null>(null);
  useEffect(() => {
    if (dispatchKey === '') return;
    const controller = new AbortController();
    watchDocument(
      dispatchKey,
      () => {
        setWatchLivenedFor(dispatchKey);
        reload();
      },
      {
        signal: controller.signal,
        onUnavailable: () => setWatchUnavailableFor(dispatchKey),
      },
    );
    return () => controller.abort();
  }, [dispatchKey, reload]);
  const watching = dispatchKey !== '' && watchLivenedFor === dispatchKey && watchUnavailableFor !== dispatchKey;

  // Honest trigger story: the effect re-runs on ANY dep identity change — `mounts` is
  // a fresh array on every host mount event (useMounts copies the set), and `taskInput`
  // lands AFTER the delegation mount (the host's `task-input` delivery re-sends past
  // the callee's boot, site-main R3-754), so the input's arrival itself flips a dep and
  // triggers the rebuild that carries it.
  useEffect(() => {
    let alive = true;
    buildReportSession(undefined, seed, mounts, taskInput)
      .then((s) => {
        if (alive) setSession(s);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [seed, mounts, taskInput, reloadToken]);

  const bindings = useMemo(
    () => (session === null ? null : sessionBindings(session, () => setTick((t) => t + 1))),
    [session],
  );

  if (error !== null) return { status: 'error', message: error, reload, watching };
  if (session === null || bindings === null) return { status: 'loading', reload, watching };
  return { status: 'ready', session, bindings, tick, reload, watching };
}
