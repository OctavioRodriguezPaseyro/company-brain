/** Ranking metrics for retrieval evaluation (nDCG, MRR, recall@k). */

export function recallAtK(retrieved: string[], relevant: Set<string>, k: number): number {
  if (relevant.size === 0) return 0;
  const hits = retrieved.slice(0, k).filter((id) => relevant.has(id)).length;
  return hits / relevant.size;
}

export function reciprocalRank(retrieved: string[], relevant: Set<string>): number {
  const index = retrieved.findIndex((id) => relevant.has(id));
  return index === -1 ? 0 : 1 / (index + 1);
}

export function ndcgAtK(retrieved: string[], relevant: Set<string>, k: number): number {
  const dcg = retrieved.slice(0, k).reduce((sum, id, index) => (
    relevant.has(id) ? sum + 1 / Math.log2(index + 2) : sum
  ), 0);
  const ideal = Array.from(relevant).slice(0, k).reduce((sum, _id, index) => sum + 1 / Math.log2(index + 2), 0);
  return ideal === 0 ? 0 : dcg / ideal;
}

export interface QueryScore {
  query: string;
  language: string;
  recall: number;
  mrr: number;
  ndcg: number;
}

export function scoreQueries(
  cases: { query: string; language: string; relevant: Set<string> }[],
  retrieve: (query: string) => Promise<string[]>,
  k = 10,
): Promise<QueryScore[]> {
  return Promise.all(cases.map(async (testCase) => {
    const retrieved = await retrieve(testCase.query);
    return {
      query: testCase.query,
      language: testCase.language,
      recall: recallAtK(retrieved, testCase.relevant, k),
      mrr: reciprocalRank(retrieved, testCase.relevant),
      ndcg: ndcgAtK(retrieved, testCase.relevant, k),
    };
  }));
}

export function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}
