import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConnectorFailure, toConnectorError } from '../../src/connectors/errors.js';
import { ManualTextConnector } from '../../src/connectors/manual.js';
import { locateQuote, normalizeText, segmentPassages } from '../../src/text.js';
import { connectorContext, expectConnectorConforms } from '../support/connector-conformance.js';

const entries = [
  { externalRef: 'doc-1', title: 'Handbook', content: 'Employees get 25 days of leave.\r\n\r\nExpenses need receipts.' },
  { externalRef: 'doc-2', title: 'Policies', content: 'Security review is required for admin access.' },
];

describe('connectors: contract and manual/text connector (Phase 2 S3)', () => {
  it('conforms to the connector contract', async () => {
    const refs = await expectConnectorConforms(new ManualTextConnector(entries), connectorContext());
    expect(refs.map((r) => r.externalRef)).toEqual(['doc-1', 'doc-2']);
  });

  it('emits normalized documents whose passages locate a quote verbatim', async () => {
    const connector = new ManualTextConnector(entries);
    const ctx = connectorContext();
    const refs: string[] = [];
    for await (const ref of connector.discover(ctx)) refs.push(ref.externalRef);
    const { documents } = await connector.fetch(ctx, { externalRef: 'doc-1', kind: 'MANUAL', locator: 'Handbook' });
    const doc = documents[0]!;
    expect(doc.extractedText).toBe('Employees get 25 days of leave.\n\nExpenses need receipts.');
    const passage = locateQuote(doc.passages, '25 days of leave');
    expect(passage).not.toBeNull();
    expect(passage!.locator.charStart).toBeLessThan(passage!.locator.charEnd!);
  });

  it('reports missing entries with the safe taxonomy', async () => {
    const connector = new ManualTextConnector(entries);
    const missing = { externalRef: 'nope', kind: 'MANUAL' as const, locator: 'x' };
    await expect(connector.fetch(connectorContext(), missing)).rejects.toBeInstanceOf(ConnectorFailure);
    try {
      await connector.getRevision(connectorContext(), missing);
    } catch (error) {
      expect(toConnectorError(error)).toMatchObject({ code: 'NOT_FOUND', retryable: false });
    }
  });

  it('does not import the knowledge domain or a database driver', () => {
    const dir = join(process.cwd(), 'src/connectors');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const source = readFileSync(join(dir, file), 'utf8');
      expect(source, file).not.toMatch(/from ['"]pg['"]/);
      expect(source, file).not.toMatch(/from ['"]\.\.\/services\//);
      expect(source, file).not.toMatch(/from ['"]\.\.\/db\.js['"]/);
    }
  });

  it('segments deterministically with stable passage ids', () => {
    const text = Array.from({ length: 20 }, (_, i) => `Paragraph ${i} ${'word '.repeat(100)}`).join('\n\n');
    const a = segmentPassages(text, { maxChars: 1000 });
    const b = segmentPassages(text, { maxChars: 1000 });
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(1);
    const normalized = normalizeText(text);
    for (const passage of a) {
      expect(normalized.slice(passage.locator.charStart, passage.locator.charEnd)).toBe(passage.text);
    }
  });
});
