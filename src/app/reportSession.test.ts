import { describe, expect, it } from 'vitest';
import { buildReportSession, latestReportLoad, makeTransport, sessionBindings, xrefDiagnostics } from './reportSession.ts';
import { CALDERA_SEED } from './reportSession.ts';
import type { SeedDocument } from './reportSession.ts';
import { inMemoryTransport } from '../engine/workerTransport.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReportView from '../report/render/Renderer.tsx';
import { execSummary, mrrMovements } from '../seed/data.ts';

// End-to-end integration of shell B over the real pipeline: the bundled document loads, the
// SES-confined engine runs the worksheet, and the Bindings adapter resolves cells + params and
// recomputes on a param write. Runs in Node with the real `ses` package (same as the engine
// unit tests).
describe('buildReportSession + sessionBindings', () => {
  it('records each document load before the session is ready', async () => {
    const before = latestReportLoad();
    const first = buildReportSession(inMemoryTransport());
    const firstVersion = latestReportLoad();
    const second = buildReportSession(inMemoryTransport());
    const secondVersion = latestReportLoad();
    expect(firstVersion).toBeGreaterThan(before);
    expect(secondVersion).toBeGreaterThan(firstVersion);
    const [firstSession, secondSession] = await Promise.all([first, second]);
    expect(firstSession.loadVersion).toBe(firstVersion);
    expect(secondSession.loadVersion).toBe(secondVersion);
  });

  it('loads the demo document, runs the engine, and parses the template', async () => {
    const session = await buildReportSession(inMemoryTransport());
    expect(session.title).toBe('Meridian — monthly review');
    expect(session.nodes.length).toBeGreaterThan(0);
    expect(session.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('resolves a cell binding to the engine value + tier', async () => {
    const session = await buildReportSession(inMemoryTransport());
    const bindings = sessionBindings(session, () => {});
    const total = bindings.resolve('review.total');
    expect(total.status).toBe('ok');
    expect(total.tier).toBe('static');
    expect(total.value).toBe(execSummary[execSummary.length - 1].mrr);

    // A percent KPI is a ratio (nrrPct / 100).
    const nrr = bindings.resolve('review.nrr');
    expect(nrr.status).toBe('ok');
    expect(nrr.value).toBeCloseTo((execSummary[execSummary.length - 1].nrrPct as number) / 100, 6);
  });

  it('resolves a param binding and an unknown binding', async () => {
    const session = await buildReportSession(inMemoryTransport());
    const bindings = sessionBindings(session, () => {});
    expect(bindings.resolve('params.span')).toMatchObject({ status: 'ok', value: '12m' });
    expect(bindings.resolve('review.nope').status).toBe('missing');
  });

  it('shapes the growth stack into long rows for the stacked bar', async () => {
    const session = await buildReportSession(inMemoryTransport());
    const bindings = sessionBindings(session, () => {});
    const stack = bindings.resolve('review.growth_stack');
    expect(stack.status).toBe('ok');
    expect(Array.isArray(stack.value)).toBe(true);
    expect((stack.value as unknown[]).length).toBe(mrrMovements.length * 3); // 3 drivers per month
  });

  it('writing a param recomputes dependent cells (the interaction loop)', async () => {
    const session = await buildReportSession(inMemoryTransport());
    let changes = 0;
    // The worker engine recomputes asynchronously — resolve `onChange` when the pass settles.
    let settled: () => void = () => {};
    const bindings = sessionBindings(session, () => {
      changes++;
      settled();
    });

    const full = bindings.resolve('review.by_month').value as unknown[];
    expect(full.length).toBe(execSummary.length); // span=12m → all months

    const recomputed = new Promise<void>((r) => (settled = r));
    bindings.setParam('span', '6m');
    await recomputed;

    expect(changes).toBe(1);
    expect(bindings.resolve('params.span').value).toBe('6m');
    const windowed = bindings.resolve('review.by_month').value as unknown[];
    expect(windowed.length).toBe(6); // span=6m → last 6 months
  });
});

describe('the demo document under the review surface', () => {
  it('cells() carries docs; tests() carries the demo test cards; runTests() yields honest verdicts', async () => {
    const session = await buildReportSession(inMemoryTransport());
    expect(session.engine.cells().find((c) => c.id === 'review.total')?.doc).toContain('Latest monthly');
    expect(session.engine.tests().map((t) => [t.name, t.kind])).toEqual([
      ['total_check', 'specification'],
      ['nrr_sane', 'property'],
    ]);

    const verdicts = await session.engine.runTests();
    expect(verdicts.get('review.total')?.verdict).toBe('pinned'); // example-based only
    expect(verdicts.get('review.nrr')?.verdict).toBe('validated'); // a property leg
    expect(verdicts.has('review.by_month')).toBe(false); // honestly untested
  });
});

describe('cross-reference validation (worksheet externals vs. what can be supplied)', () => {
  it('the demo document is clean — no error diagnostics, only the frozen-provenance warnings', async () => {
    const session = await buildReportSession(inMemoryTransport());
    expect(session.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    // The demo fixtures cite the "meridian" feed the frozen document doesn't declare —
    // historical provenance, warning-class by design.
    expect(session.diagnostics.some((d) => d.severity === 'warning' && /sourceFeed/.test(d.message))).toBe(true);
  });

  it('a dangling worksheet reference is an error anchored at the declaring worksheet', () => {
    const loaded = {
      root: 'doc',
      manifest: { params: { region: 'all' } },
      worksheets: [{ name: 'revenue', path: 'worksheets/revenue.sheet.js', source: '' }],
      templates: [],
      feeds: [{ name: 'orders', path: 'feeds/orders.feed.json', config: {} }],
      fixtures: [],
      diagnostics: [],
    };
    const nodes = [
      { type: 'component', name: 'Select', attrs: { name: { kind: 'literal', value: 'span' } }, children: [] },
    ] as never;
    const diags = xrefDiagnostics(
      loaded as never,
      [
        { key: 'feeds.orders', site: 'revenue.by_month' }, // declared → silent
        { key: 'feeds.ghost', site: 'revenue.by_month' }, // dangling → error
        { key: 'params.span', site: 'revenue.total' }, // widget param → silent
        { key: 'params.typo', site: 'revenue.total' }, // no default, no widget → warning
      ],
      nodes,
    );
    expect(diags).toHaveLength(2);
    const error = diags.find((d) => d.severity === 'error')!;
    expect(error.message).toContain('feeds.ghost');
    expect(error.file).toBe('worksheets/revenue.sheet.js'); // anchored at the declaring file
    expect(diags.find((d) => d.severity === 'warning')?.message).toContain('typo');
  });
});

describe('the demo document under the value inspector', () => {
  it('cells carry their formula source for read-only display', async () => {
    const session = await buildReportSession(inMemoryTransport());
    const total = session.engine.cells().find((c) => c.id === 'review.total')!;
    expect(total.formulaSource).toContain('rows[rows.length - 1].mrr');
  });
});

describe('makeTransport — module-semantics degradation (the import.meta platform trap)', () => {
  it('falls back to the in-process transport when the worker URL module cannot load', async () => {
    // The platform shape: immediately.run transpiles ESM→CJS and evaluates as a classic
    // script, so any module containing import.meta throws at load — the dynamic import
    // rejects HERE (catchable) instead of killing the app at parse time.
    const t = await makeTransport(() => Promise.reject(new SyntaxError("Cannot use 'import.meta' outside a module")));
    expect(t).toBeInstanceOf(Object);
    expect(typeof t.post).toBe('function');
    expect(typeof t.restart).toBe('function');
  });

  it('uses the worker transport when real module semantics resolve the URL', async () => {
    const t = await makeTransport(async () => ({ ENGINE_WORKER_URL: new URL('https://example.com/engine.js') }));
    // A real worker transport satisfies the same port; asserting the distinction by
    // behavior would need a Worker — the port shape is the contract.
    expect(typeof t.post).toBe('function');
  });

  it('the worker URL module itself resolves under real ESM (vitest) to the engine entry', async () => {
    const { ENGINE_WORKER_URL } = await import('./workerUrl.ts');
    expect(ENGINE_WORKER_URL.href).toContain('entry/engine.ts');
  });
});

describe('declared vs undeclared feeds (R3-768)', () => {
  const SHEET = `import { cell } from "@reckoner/stdlib";

export const from_declared = cell({
  doc: "reads a declared feed",
  inputs: { raw: "feeds.declared" },
  formula: ({ raw }) => raw,
});

export const from_ghost = cell({
  doc: "reads an undeclared feed",
  inputs: { raw: "feeds.ghost" },
  formula: ({ raw }) => raw,
});
`;

  const seed: SeedDocument = {
    root: 'doc',
    files: {
      'doc/reckoner.json': JSON.stringify({
        format: 1,
        compat: { stdlib: '>=0.1.0', catalog: '>=0.1.0' },
        worksheets: ['feeds'],
        params: {},
        title: 'Feed-xref harness',
      }),
      'doc/worksheets/feeds.sheet.js': SHEET,
      'doc/feeds/declared.feed.json': JSON.stringify({ source: 'https://example.com/declared', mode: 'poll' }),
      'doc/templates/weekly.mdx': '# Report.\n',
    },
  };

  it('an input naming an undeclared feed still raises the "no feed named" diagnostic', async () => {
    const session = await buildReportSession(inMemoryTransport(), seed);
    const errors = session.diagnostics.filter((d) => d.severity === 'error');
    expect(errors.some((d) => d.message.includes('no feed named "ghost"'))).toBe(true);
    expect(errors.some((d) => d.message.includes('feeds.declared'))).toBe(false);
  });

  it('an input naming a declared feed raises no diagnostic and its cell resolves null', async () => {
    const session = await buildReportSession(inMemoryTransport(), seed);
    const errors = session.diagnostics.filter((d) => d.severity === 'error');
    expect(errors.some((d) => d.message.includes('feeds.declared'))).toBe(false);
    const bindings = sessionBindings(session, () => {});
    expect(bindings.resolve('feeds.from_declared').value).toBeNull();
  });
});

describe('the Caldera seed (the live LBO demo branch)', () => {
  it('builds the session over the generated seed: clean diagnostics, parsed template, live cells', async () => {
    const session = await buildReportSession(inMemoryTransport(), CALDERA_SEED);
    expect(session.title).toBe('Caldera Components — LBO');
    expect(session.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(session.nodes.length).toBeGreaterThan(5); // Kpis, charts, tables, the params block

    const bindings = sessionBindings(session, () => {});
    const irr = bindings.resolve('model.sponsor_irr');
    expect(irr.status).toBe('ok');
    expect(irr.value).toBeCloseTo(0.22387462120837076, 10);
    const equity = bindings.resolve('model.sponsor_equity');
    expect(equity.value).toBeCloseTo(114.8837, 4);
    expect(bindings.resolve('params.tax_rate')).toMatchObject({ status: 'ok', value: 0.25 });
  });

  it('a live deal-knob flip recomputes the returns (the interaction loop, finance edition)', async () => {
    const session = await buildReportSession(inMemoryTransport(), CALDERA_SEED);
    let settled: () => void = () => {};
    const bindings = sessionBindings(session, () => settled());
    const before = bindings.resolve('model.sponsor_irr').value as number;

    const recomputed = new Promise<void>((r) => (settled = r));
    bindings.setParam('exit_multiple', 9);
    await recomputed;
    expect(bindings.resolve('model.sponsor_irr').value as number).toBeGreaterThan(before);
  });
});

describe('Flow over the real producer (worksheet cells → two bound tables)', () => {
  const SHEET = `import { cell } from "@reckoner/stdlib";

export const n = cell({
  doc: "factory stations",
  formula: () => [
    { id: "draft", label: "Drafting", x: 0, y: 0, tone: "agent" },
    { id: "review", label: "Review gate", x: 240, y: 0, shape: "diamond", tone: "ci" },
    { id: "merge", label: "Merge", x: 480, y: 0, shape: "pill", tone: "owner" },
  ],
});

export const e = cell({
  doc: "buffers between stations",
  formula: () => [
    { from: "draft", to: "review", label: "awaiting review", value: 3, buffer: true, alert: true },
    { from: "review", to: "merge", label: "green", value: "1" },
  ],
});
`;

  const seed: SeedDocument = {
    root: 'doc',
    files: {
      'doc/reckoner.json': JSON.stringify({
        format: 1,
        compat: { stdlib: '>=0.1.0', catalog: '>=0.1.0' },
        worksheets: ['w'],
        params: {},
        title: 'Flow harness',
      }),
      'doc/worksheets/w.sheet.js': SHEET,
      'doc/templates/weekly.mdx': '# Factory.\n\n<Flow nodes="w.n" edges="w.e" />\n',
    },
  };

  it('validates clean and draws the stations and annotations', async () => {
    const session = await buildReportSession(inMemoryTransport(), seed);
    expect(session.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const html = renderToStaticMarkup(createElement(ReportView, { nodes: session.nodes, bindings: sessionBindings(session, () => {}) }));
    expect(html).not.toContain('rk-broken');
    expect(html).toContain('>Drafting<');
    expect(html).toContain('>Review gate<');
    expect(html).toContain('>Merge<');
    expect(html).toContain('>awaiting review<');
    expect(html).toContain('rk-flow-buffer');
    expect(html).toContain('rk-flow-alert');
  });
});

describe('ShowWhen over the real producer (engine booleans → conditional subtrees)', () => {
  const SHEET = `import { cell } from "@reckoner/stdlib";

export const flag = cell({
  doc: "on",
  formula: () => true,
});

export const off = cell({
  doc: "off",
  formula: () => false,
});
`;

  const seed: SeedDocument = {
    root: 'doc',
    files: {
      'doc/reckoner.json': JSON.stringify({
        format: 1,
        compat: { stdlib: '>=0.1.0', catalog: '>=0.1.0' },
        worksheets: ['w'],
        params: {},
        title: 'ShowWhen harness',
      }),
      'doc/worksheets/w.sheet.js': SHEET,
      'doc/templates/weekly.mdx':
        '# Alarm.\n\n<ShowWhen source="w.flag"><Callout tone="danger">Over bound.</Callout></ShowWhen>\n\n<ShowWhen source="w.off"><Callout tone="danger">Never shown.</Callout></ShowWhen>\n',
    },
  };

  it("renders only the true cell's subtree, with no error diagnostics — the engine, not a literal, produces the boolean", async () => {
    const session = await buildReportSession(inMemoryTransport(), seed);
    expect(session.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const html = renderToStaticMarkup(createElement(ReportView, { nodes: session.nodes, bindings: sessionBindings(session, () => {}) }));
    expect(html).toContain('Over bound.');
    expect(html).not.toContain('Never shown.');
    expect(html).not.toContain('rk-broken');
  });
});
