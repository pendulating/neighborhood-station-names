import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classify,
  forgetStation,
  getRecord,
  loadRecords,
  markNamed,
  markPending,
  resetRecords,
  saveRecords,
} from './records';
import type { Station } from './types/game-state';

function station(over: Partial<Station> = {}): Station {
  return {
    id: 's1',
    name: 'Road St',
    coords: [0, 0],
    trackIds: [],
    trackGroupId: 's1',
    buildType: 'constructed',
    stNodeIds: [],
    routeIds: [],
    createdAt: 1000,
    nearbyStations: [],
    ...over,
  };
}

function makeBackend(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: vi.fn(async (key: string) => data.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      data.set(key, JSON.parse(JSON.stringify(value)));
    }),
  };
}

const KEY = 'run:abc:stations';

beforeEach(() => {
  resetRecords();
});

describe('classify', () => {
  it('treats every unrecorded station as new before any record is loaded', () => {
    expect(classify(station({ createdAt: 0 }))).toBe('new');
  });

  it('distinguishes named, manual and pending stations', () => {
    markNamed('a', 'Greenpoint');
    markPending('b', 'Road St');
    expect(classify(station({ id: 'a', name: 'Greenpoint' }))).toBe('named');
    expect(classify(station({ id: 'a', name: 'Penn Station' }))).toBe('manual');
    expect(classify(station({ id: 'b', name: 'Road St' }))).toBe('pending');
    expect(classify(station({ id: 'b', name: 'Mine' }))).toBe('manual');
  });

  it('treats stations created before the baseline as foreign', async () => {
    await loadRecords(null, null, 5000);
    expect(classify(station({ createdAt: 4999 }))).toBe('foreign');
    expect(classify(station({ createdAt: 5000 }))).toBe('new');
    expect(classify(station({ createdAt: undefined as unknown as number }))).toBe('foreign');
  });
});

describe('loadRecords / saveRecords', () => {
  it('creates and saves a baseline for a session with no record', async () => {
    const backend = makeBackend();
    await loadRecords(backend as never, 'abc', 1234);

    expect(backend.data.get(KEY)).toEqual({ v: 1, baselineAt: 1234, stations: {} });
  });

  it('restores a stored record, keeping its original baseline', async () => {
    const backend = makeBackend({
      [KEY]: { v: 1, baselineAt: 10, stations: { a: { status: 'named', name: 'Greenpoint' } } },
    });
    await loadRecords(backend as never, 'abc', 9999);

    expect(getRecord('a')).toEqual({ status: 'named', name: 'Greenpoint' });
    expect(classify(station({ id: 'x', createdAt: 50 }))).toBe('new');
    expect(backend.set).not.toHaveBeenCalled();
  });

  it('drops malformed station entries', async () => {
    const backend = makeBackend({
      [KEY]: {
        v: 1,
        baselineAt: null,
        stations: { a: { status: 'bogus', name: 'X' }, b: null, c: { status: 'pending', name: 7 } },
      },
    });
    await loadRecords(backend as never, 'abc');
    expect(getRecord('a')).toBeUndefined();
    expect(getRecord('b')).toBeUndefined();
    expect(getRecord('c')).toBeUndefined();
  });

  it.each([
    ['an array', []],
    ['a wrong version', { v: 2, baselineAt: 1, stations: {} }],
    ['a bad baseline', { v: 1, baselineAt: 'x', stations: {} }],
    ['missing stations', { v: 1, baselineAt: 1, stations: null }],
  ])('treats %s as no record', async (_label, value) => {
    const backend = makeBackend({ [KEY]: value });
    await loadRecords(backend as never, 'abc', 42);
    expect(backend.data.get(KEY)).toEqual({ v: 1, baselineAt: 42, stations: {} });
  });

  it('treats a storage read failure as no record', async () => {
    const backend = makeBackend();
    backend.get.mockRejectedValueOnce(new Error('ipc'));
    await loadRecords(backend as never, 'abc', 42);
    expect(classify(station({ createdAt: 1 }))).toBe('foreign');
  });

  it('keeps records separate per session', async () => {
    const backend = makeBackend();
    await loadRecords(backend as never, 'abc', 0);
    markNamed('a', 'Greenpoint');
    saveRecords();
    await Promise.resolve();

    await loadRecords(backend as never, 'other', 0);
    expect(getRecord('a')).toBeUndefined();
  });

  it('does not persist without a session id', async () => {
    const backend = makeBackend();
    await loadRecords(backend as never, null, 0);
    markNamed('a', 'Greenpoint');
    saveRecords();
    expect(backend.set).not.toHaveBeenCalled();
  });

  it('swallows write failures', async () => {
    const backend = makeBackend();
    backend.set.mockRejectedValue(new Error('disk full'));
    await loadRecords(backend as never, 'abc', 0);
    saveRecords();
    await Promise.resolve();
    expect(backend.set).toHaveBeenCalled();
  });
});

describe('forgetStation', () => {
  it('removes a deleted station and saves', async () => {
    const backend = makeBackend();
    await loadRecords(backend as never, 'abc', 0);
    markNamed('a', 'Greenpoint');
    backend.set.mockClear();

    forgetStation('a');
    expect(getRecord('a')).toBeUndefined();
    expect(backend.set).toHaveBeenCalledTimes(1);
  });

  it('does not save when the station was unknown', async () => {
    const backend = makeBackend();
    await loadRecords(backend as never, 'abc', 0);
    backend.set.mockClear();

    forgetStation('nope');
    expect(backend.set).not.toHaveBeenCalled();
  });
});
