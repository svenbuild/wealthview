import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/db';
import { createAnswerCache } from './answerCache';

function setup() {
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE t (v INTEGER)');
  let time = new Date('2026-12-04T10:00:00Z');
  const cache = createAnswerCache(db, () => time);
  let computed = 0;
  const answer = (key = 'a') => cache.get(key, () => ++computed);
  return { db, answer, setTime: (iso: string) => (time = new Date(iso)) };
}

describe('answer cache', () => {
  it('reuses an answer until a row changes', () => {
    const { db, answer } = setup();
    expect(answer()).toBe(1);
    expect(answer()).toBe(1);
    expect(answer('b')).toBe(2);
    db.prepare('INSERT INTO t VALUES (1)').run();
    expect(answer()).toBe(3);
    db.prepare('UPDATE t SET v = 2').run();
    expect(answer()).toBe(4);
    db.prepare('DELETE FROM t').run();
    expect(answer()).toBe(5);
  });

  it('computes again on a new day and after a minute', () => {
    const { answer, setTime } = setup();
    expect(answer()).toBe(1);
    setTime('2026-12-04T10:00:59Z');
    expect(answer()).toBe(1);
    setTime('2026-12-04T10:01:00Z');
    expect(answer()).toBe(2);
    setTime('2026-12-05T00:00:01Z');
    expect(answer()).toBe(3);
  });

  it('computes again after another connection wrote', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'wv-cache-')), 'test.db');
    const db = openDatabase(path);
    db.exec('CREATE TABLE t (v INTEGER)');
    const other = openDatabase(path);
    const cache = createAnswerCache(db, () => new Date('2026-12-04T10:00:00Z'));
    let computed = 0;
    expect(cache.get('a', () => ++computed)).toBe(1);
    other.prepare('INSERT INTO t VALUES (1)').run();
    expect(cache.get('a', () => ++computed)).toBe(2);
  });

  it('keeps no answer whose data changed while it was computed', () => {
    const { db } = setup();
    const cache = createAnswerCache(db, () => new Date('2026-12-04T10:00:00Z'));
    expect(
      cache.get('a', () => {
        db.prepare('INSERT INTO t VALUES (1)').run();
        return 1;
      }),
    ).toBe(1);
    expect(cache.get('a', () => 2)).toBe(2);
  });

  it('keeps no failed answer', () => {
    const { db } = setup();
    const cache = createAnswerCache(db, () => new Date());
    expect(() =>
      cache.get('a', () => {
        throw new Error('no');
      }),
    ).toThrow('no');
    expect(cache.get('a', () => 7)).toBe(7);
  });
});
