import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConnectorFailure } from '../../src/connectors/errors.js';
import { WebConnector, canonicalUrl, htmlToText } from '../../src/connectors/web.js';
import type { ConnectorContext, SourceRef } from '../../src/connectors/types.js';
import { connectorContext, expectConnectorConforms } from '../support/connector-conformance.js';

const requested: string[] = [];
let pageB = 'Page B content about expenses.';
let server: http.Server;
let origin: string;
let host: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    requested.push(path);
    const html = (body: string) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<html><body>${body}</body></html>`); };
    switch (path) {
      case '/robots.txt': res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('User-agent: *\nDisallow: /blocked\n');
      case '/': return html('<h1>Index</h1><a href="/page-b">b</a> <a href="/blocked">x</a> <a href="/gone">g</a> <a href="/redirect">r</a> <a href="/js-only">j</a>');
      case '/page-b': return html(`<p>${pageB}</p>`);
      case '/blocked': return html('secret');
      case '/js-only': res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><body><div id="app"></div><script>render()</script></body></html>');
      case '/gone': res.writeHead(410); return res.end('gone');
      case '/redirect': res.writeHead(302, { location: '/target?utm_source=tracking' }); return res.end();
      case '/redirect-out': res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }); return res.end();
      case '/target': return html('Redirect target content.');
      default: res.writeHead(404); return res.end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  host = `127.0.0.1:${address.port}`;
  origin = `http://${host}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const ctx = (): ConnectorContext => connectorContext({ rateLimitPerMinute: 6000, timeoutMs: 5000 });

async function discoverAll(connector: WebConnector): Promise<SourceRef[]> {
  const refs: SourceRef[] = [];
  for await (const ref of connector.discover(ctx())) refs.push(ref);
  return refs;
}

describe('website connector and crawler (Phase 2 S10)', () => {
  it('canonicalizes URLs: host case, fragments and tracking parameters', () => {
    expect(canonicalUrl('HTTP://Example.COM:80/a?utm_source=x&b=2#frag')).toBe('http://example.com/a?b=2');
  });

  it('converts HTML to readable text without scripts', () => {
    const text = htmlToText('<h1>Title</h1><script>evil()</script><p>Hello&nbsp;world</p><div>Line</div>');
    expect(text).toContain('Title');
    expect(text).toContain('Hello world');
    expect(text).not.toContain('evil');
  });

  it('crawls within allowlist, depth and robots.txt, deduplicating redirects', async () => {
    const connector = new WebConnector({ seedUrls: [`${origin}/`], allowedHosts: [host], maxDepth: 1, maxPages: 20 });
    const refs = await discoverAll(connector);
    const urls = refs.map((r) => r.externalRef);

    expect(urls).toContain(`${origin}/`);
    expect(urls).toContain(`${origin}/page-b`);
    expect(urls).toContain(`${origin}/target`); // redirect resolved, tracking param dropped
    expect(urls.filter((u) => u === `${origin}/target`)).toHaveLength(1);
    expect(urls).not.toContain(`${origin}/blocked`);
    expect(requested).not.toContain('/blocked');
    // A gone page is fetched during discovery but never yielded for ingestion.
    expect(urls).not.toContain(`${origin}/gone`);
  });

  it('conforms to the connector contract on a clean page', async () => {
    const connector = new WebConnector({ seedUrls: [`${origin}/page-b`], allowedHosts: [host], maxDepth: 0 });
    const refs = await expectConnectorConforms(connector, ctx());
    expect(refs).toHaveLength(1);
  });

  it('fails JS-only pages instead of ingesting empty text', async () => {
    const connector = new WebConnector({ seedUrls: [`${origin}/js-only`], allowedHosts: [host], maxDepth: 0 });
    const ref = { externalRef: `${origin}/js-only`, kind: 'WEB' as const, locator: `${origin}/js-only` };
    await expect(connector.fetch(ctx(), ref)).rejects.toBeInstanceOf(ConnectorFailure);
    await expect(connector.fetch(ctx(), ref)).rejects.toMatchObject({ code: 'INVALID_CONTENT' });
  });

  it('refuses a redirect to a host outside the allowlist (no SSRF)', async () => {
    const connector = new WebConnector({ seedUrls: [`${origin}/`], allowedHosts: [host] });
    const ref = { externalRef: `${origin}/redirect-out`, kind: 'WEB' as const, locator: `${origin}/redirect-out` };
    await expect(connector.fetch(ctx(), ref)).rejects.toMatchObject({ code: 'INVALID_CONTENT' });
  });

  it('caps the response size', async () => {
    const connector = new WebConnector({ seedUrls: [], allowedHosts: [host], maxResponseBytes: 50 });
    const ref = { externalRef: `${origin}/page-b`, kind: 'WEB' as const, locator: `${origin}/page-b` };
    await expect(connector.fetch(ctx(), ref)).rejects.toMatchObject({ code: 'INVALID_CONTENT' });
  });

  it('detects deletion from 404/410', async () => {
    const connector = new WebConnector({ seedUrls: [`${origin}/`], allowedHosts: [host] });
    expect(await connector.detectDeletion(ctx(), { externalRef: `${origin}/gone`, kind: 'WEB', locator: `${origin}/gone` })).toBe(true);
    expect(await connector.detectDeletion(ctx(), { externalRef: `${origin}/page-b`, kind: 'WEB', locator: `${origin}/page-b` })).toBe(false);
  });

  it('changes the content hash when the page changes and keeps it stable otherwise', async () => {
    const ref = { externalRef: `${origin}/page-b`, kind: 'WEB' as const, locator: `${origin}/page-b` };
    const before = await new WebConnector({ seedUrls: [], allowedHosts: [host] }).getRevision(ctx(), ref);
    const again = await new WebConnector({ seedUrls: [], allowedHosts: [host] }).getRevision(ctx(), ref);
    expect(again.sourceBytesHash).toBe(before.sourceBytesHash);

    pageB = 'Page B content changed.';
    const after = await new WebConnector({ seedUrls: [], allowedHosts: [host] }).getRevision(ctx(), ref);
    expect(after.sourceBytesHash).not.toBe(before.sourceBytesHash);
  });
});
