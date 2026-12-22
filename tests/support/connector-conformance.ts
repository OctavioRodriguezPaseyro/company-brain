import { expect } from 'vitest';
import type { Connector, ConnectorContext, SourceRef } from '../../src/connectors/types.js';
import { normalizeText, textHash } from '../../src/text.js';

/**
 * Conformance kit for the Connector contract (docs/design/06 §2).
 * Every connector test runs this before its own behavior tests.
 */
export async function expectConnectorConforms(connector: Connector, ctx: ConnectorContext): Promise<SourceRef[]> {
  expect(connector.id).toBeTruthy();
  expect(connector.capabilities.read).toBe(true);
  expect(connector.capabilities.maxPageSize).toBeGreaterThan(0);
  if (connector.capabilities.incrementalFetch !== false) {
    expect(connector.capabilities.incrementalSync).toBe(true);
  }

  await connector.connect(ctx);
  const refs: SourceRef[] = [];
  for await (const ref of connector.discover(ctx)) {
    expect(ref.externalRef).toBeTruthy();
    expect(ref.locator).toBeTruthy();
    refs.push(ref);
  }
  expect(refs.length).toBeGreaterThan(0);

  for (const ref of refs) {
    const facts = await connector.getRevision(ctx, ref);
    expect(Number.isNaN(Date.parse(facts.fetchedAt))).toBe(false);

    const { documents } = await connector.fetch(ctx, ref);
    expect(documents.length).toBeGreaterThan(0);
    for (const doc of documents) {
      expect(doc.source.externalRef).toBe(ref.externalRef);
      expect(doc.rawBytes.byteLength).toBeGreaterThan(0);
      expect(doc.extractedText).toBe(normalizeText(doc.extractedText));
      expect(doc.extractedTextHash).toBe(textHash(doc.extractedText));
      expect(doc.passages.length).toBeGreaterThan(0);
      expect(new Set(doc.passages.map((p) => p.ordinal)).size).toBe(doc.passages.length);
      for (const passage of doc.passages) {
        expect(passage.text.length).toBeGreaterThan(0);
        expect(Object.keys(passage.locator).length).toBeGreaterThan(0);
      }
    }
    expect(typeof await connector.detectDeletion(ctx, ref)).toBe('boolean');
  }
  await connector.disconnect();
  return refs;
}

export function connectorContext(overrides: Partial<ConnectorContext> = {}): ConnectorContext {
  return {
    organizationId: '11111111-2222-4222-8222-333333333333',
    workspaceId: 'aaaaaaaa-1111-4111-8111-111111111111',
    integrationId: '00000000-0000-4000-8000-0000000000b1',
    credentialsRef: 'secret://test/none',
    timeoutMs: 5000,
    rateLimitPerMinute: 60,
    actorId: '00000000-0000-4000-8000-0000000000a1',
    ...overrides,
  };
}
