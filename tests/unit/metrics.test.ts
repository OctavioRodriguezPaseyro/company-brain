import { describe, expect, it } from 'vitest';
import { mean, ndcgAtK, recallAtK, reciprocalRank, scoreQueries } from '../../src/evaluation/metrics.js';

describe('retrieval metrics', () => {
  const relevant = new Set(['a', 'b']);

  it('computes recall@k with a cut-off', () => {
    expect(recallAtK(['a', 'x', 'b'], relevant, 3)).toBe(1);
    expect(recallAtK(['a', 'x', 'b'], relevant, 1)).toBe(0.5);
    expect(recallAtK([], relevant, 10)).toBe(0);
    expect(recallAtK(['a'], new Set(), 10)).toBe(0);
  });

  it('computes reciprocal rank of the first relevant hit', () => {
    expect(reciprocalRank(['a'], relevant)).toBe(1);
    expect(reciprocalRank(['x', 'b'], relevant)).toBe(0.5);
    expect(reciprocalRank(['x'], relevant)).toBe(0);
  });

  it('computes nDCG@k bounded in [0,1]', () => {
    expect(ndcgAtK(['a', 'b'], relevant, 10)).toBe(1);
    const partial = ndcgAtK(['x', 'a'], relevant, 10);
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(1);
    expect(ndcgAtK([], relevant, 10)).toBe(0);
  });

  it('scores a batch of queries and aggregates', async () => {
    const scores = await scoreQueries(
      [
        { query: 'q1', language: 'en', relevant: new Set(['a']) },
        { query: 'q2', language: 'es', relevant: new Set(['b']) },
      ],
      async (query) => (query === 'q1' ? ['a'] : ['x']),
    );
    expect(scores.map((s) => s.recall)).toEqual([1, 0]);
    expect(mean(scores.map((s) => s.mrr))).toBe(0.5);
  });
});
