import { createHash } from 'node:crypto';
import { normalizeText, segmentPassages, textHash } from '../text.js';
import { ConnectorFailure } from './errors.js';
import type {
  Connector, ConnectorContext, FetchResult, NormalizedDocument, OriginRevisionFacts, SourceRef,
} from './types.js';

export interface WebConnectorOptions {
  seedUrls: string[];
  allowedHosts: string[];
  maxDepth?: number;
  maxPages?: number;
  userAgent?: string;
  /** Hard cap for one HTTP response body (SSRF/data-exhaustion guard). */
  maxResponseBytes?: number;
}

const MAX_REDIRECTS = 5;
const PRIVATE_IPV4 = /^(10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|0\.)/;

/** Reads a response body with a hard byte cap instead of buffering it all. */
async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new ConnectorFailure('INVALID_CONTENT', 'response too large');
  const reader = res.body?.getReader();
  if (!reader) {
    const buffer = new Uint8Array(await res.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new ConnectorFailure('INVALID_CONTENT', 'response too large');
    return buffer;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ConnectorFailure('INVALID_CONTENT', 'response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

interface FetchedPage {
  finalUrl: string;
  bytes: Uint8Array;
  mimeType: string;
  status: number;
}

const TRACKING_PARAMS = /^(utm_|gclid$|fbclid$|mc_|ref$)/i;

/** Lowercase host, drop fragment and tracking parameters, keep the path. */
export function canonicalUrl(input: string, base?: string): string {
  const url = new URL(input, base);
  url.hash = '';
  url.host = url.host.toLowerCase();
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  if (url.pathname === '/') url.pathname = '/';
  return url.toString();
}

export function htmlToText(html: string): string {
  const withoutHidden = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  const text = withoutHidden
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  return normalizeText(text.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n'));
}

function extractLinks(html: string, base: string): string[] {
  const links: string[] = [];
  for (const match of html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)) {
    try {
      links.push(canonicalUrl(match[1]!, base));
    } catch {
      // Ignore malformed links.
    }
  }
  return links;
}

/**
 * Website connector (06 §2.2): allowlisted crawl with robots.txt, depth and
 * page caps, per-host rate limiting, URL canonicalization and raw-byte change
 * detection. Fetched pages are cached for the later fetch() call.
 */
export class WebConnector implements Connector {
  readonly id = 'web';
  readonly capabilities = {
    read: true,
    incrementalSync: true,
    incrementalFetch: 'hash' as const,
    supportsDeletionDetection: true,
    maxPageSize: 50,
  };

  private readonly cache = new Map<string, FetchedPage>();
  private readonly robots = new Map<string, string[]>();
  private readonly lastRequest = new Map<string, number>();

  constructor(private readonly options: WebConnectorOptions) {}

  async connect(_ctx: ConnectorContext): Promise<void> {
    for (const seed of this.options.seedUrls) {
      await this.loadRobots(canonicalUrl(seed));
    }
  }

  async *discover(ctx: ConnectorContext): AsyncIterable<SourceRef> {
    const maxDepth = this.options.maxDepth ?? 3;
    const maxPages = this.options.maxPages ?? 500;
    const queue: { url: string; depth: number }[] = this.options.seedUrls.map((url) => ({ url: canonicalUrl(url), depth: 0 }));
    const seen = new Set<string>();
    while (queue.length > 0 && seen.size < maxPages) {
      const { url, depth } = queue.shift()!;
      if (seen.has(url) || !this.allowed(url) || !(await this.robotsAllows(url, ctx))) continue;
      let page: FetchedPage;
      try {
        page = await this.load(url, ctx);
      } catch {
        continue; // unreachable pages are reported through source health, not discovery
      }
      if (seen.has(page.finalUrl)) continue;
      seen.add(page.finalUrl);
      yield { externalRef: page.finalUrl, kind: 'WEB', locator: page.finalUrl };
      if (depth >= maxDepth) continue;
      const html = Buffer.from(page.bytes).toString('utf8');
      for (const link of extractLinks(html, page.finalUrl)) {
        if (!seen.has(link) && this.allowed(link)) queue.push({ url: link, depth: depth + 1 });
      }
    }
  }

  async getRevision(ctx: ConnectorContext, ref: SourceRef): Promise<OriginRevisionFacts> {
    const page = this.cache.get(ref.externalRef) ?? await this.load(ref.locator, ctx);
    return {
      sourceBytesHash: createHash('sha256').update(page.bytes).digest('hex'),
      fetchedAt: new Date().toISOString(),
    };
  }

  async fetch(ctx: ConnectorContext, ref: SourceRef, _cursor?: string): Promise<FetchResult> {
    const page = this.cache.get(ref.externalRef) ?? await this.load(ref.locator, ctx);
    return { documents: [this.normalizePage(ref, page)] };
  }

  async normalize(_ctx: ConnectorContext, raw: unknown, ref: SourceRef): Promise<NormalizedDocument> {
    return this.normalizePage(ref, raw as FetchedPage);
  }

  async detectDeletion(ctx: ConnectorContext, ref: SourceRef): Promise<boolean> {
    try {
      await this.load(ref.locator, ctx, { force: true });
      return false;
    } catch (error) {
      return error instanceof ConnectorFailure && (error.code === 'NOT_FOUND' || error.code === 'GONE');
    }
  }

  async disconnect(): Promise<void> {
    this.cache.clear();
  }

  private normalizePage(ref: SourceRef, page: FetchedPage): NormalizedDocument {
    const html = Buffer.from(page.bytes).toString('utf8');
    const extractedText = page.mimeType.includes('html') ? htmlToText(html) : normalizeText(html);
    const jsOnly = extractedText.trim().length === 0 && /<script/i.test(html);
    if (jsOnly) throw new ConnectorFailure('INVALID_CONTENT', 'page appears to require JavaScript');
    return {
      source: { ...ref, locator: page.finalUrl },
      revision: { externalRef: ref.externalRef, fetchedAt: new Date().toISOString() },
      rawBytes: page.bytes,
      mimeType: page.mimeType,
      extractedText,
      extractedTextHash: textHash(extractedText),
      passages: segmentPassages(extractedText),
      metadata: { finalUrl: page.finalUrl },
      deletionDetected: false,
    };
  }

  private allowed(url: string): boolean {
    return this.options.allowedHosts.includes(new URL(url).host);
  }

  /** Re-checked on every redirect hop and before every request (audit CB-03). */
  private assertAllowed(url: string): void {
    const parsed = new URL(url);
    if (!this.options.allowedHosts.includes(parsed.host)) {
      throw new ConnectorFailure('INVALID_CONTENT', 'host is not allowlisted');
    }
    if (PRIVATE_IPV4.test(parsed.hostname) && !this.options.allowedHosts.includes(parsed.host)) {
      throw new ConnectorFailure('INVALID_CONTENT', 'private address is not allowlisted');
    }
  }

  private async loadRobots(originUrl: string): Promise<void> {
    const origin = new URL(originUrl).origin;
    const host = new URL(origin).host;
    if (this.robots.has(host)) return;
    const disallow: string[] = [];
    try {
      const res = await fetch(new URL('/robots.txt', origin), { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        let applies = false;
        for (const line of (await res.text()).split('\n')) {
          const [rawKey, ...rest] = line.split(':');
          const key = rawKey?.trim().toLowerCase();
          const value = rest.join(':').trim();
          if (key === 'user-agent') applies = value === '*' || value.toLowerCase().includes('company-brain');
          else if (key === 'disallow' && applies && value) disallow.push(value);
        }
      }
    } catch {
      // Unreachable robots.txt: treat as no restrictions.
    }
    this.robots.set(host, disallow);
  }

  private async robotsAllows(url: string, ctx: ConnectorContext): Promise<boolean> {
    await this.loadRobots(url);
    const parsed = new URL(url);
    const disallow = this.robots.get(parsed.host) ?? [];
    return !disallow.some((prefix) => parsed.pathname.startsWith(prefix));
  }

  private async load(url: string, ctx: ConnectorContext, options: { force?: boolean } = {}): Promise<FetchedPage> {
    const key = canonicalUrl(url);
    if (!options.force) {
      const cached = this.cache.get(key);
      if (cached) return cached;
    }
    const host = new URL(key).host;
    const interval = 60_000 / Math.max(1, ctx.rateLimitPerMinute);
    const wait = (this.lastRequest.get(host) ?? 0) + interval - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastRequest.set(host, Date.now());

    // Redirects are followed manually: every hop must stay allowlisted.
    let res!: Response;
    let current = key;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      this.assertAllowed(current);
      try {
        res = await fetch(current, {
          redirect: 'manual',
          signal: AbortSignal.timeout(ctx.timeoutMs),
          headers: { 'user-agent': this.options.userAgent ?? 'CompanyBrain/0.1' },
        });
      } catch (error) {
        const name = (error as Error).name;
        throw new ConnectorFailure(name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'NOT_FOUND', 'fetch failed');
      }
      if (res.status < 300 || res.status >= 400) break;
      const location = res.headers.get('location');
      if (!location) throw new ConnectorFailure('INVALID_CONTENT', 'redirect without location');
      current = canonicalUrl(location, current);
      if (hop === MAX_REDIRECTS) throw new ConnectorFailure('INVALID_CONTENT', 'too many redirects');
    }
    if (res.status === 404) throw new ConnectorFailure('NOT_FOUND', 'page not found');
    if (res.status === 410) throw new ConnectorFailure('GONE', 'page gone');
    if (res.status === 429) throw new ConnectorFailure('RATE_LIMITED', 'rate limited', { retryAfterMs: Number(res.headers.get('retry-after') ?? 60) * 1000 });
    if (res.status === 401 || res.status === 403) throw new ConnectorFailure('UNAUTHENTICATED', 'access denied');
    if (!res.ok) throw new ConnectorFailure('INVALID_CONTENT', `unexpected status ${res.status}`);

    const page: FetchedPage = {
      finalUrl: canonicalUrl(current),
      bytes: await readCapped(res, this.options.maxResponseBytes ?? 10 * 1024 * 1024),
      mimeType: (res.headers.get('content-type') ?? 'text/html').split(';')[0]!.trim(),
      status: res.status,
    };
    this.cache.set(key, page);
    if (page.finalUrl !== key) this.cache.set(page.finalUrl, page);
    return page;
  }
}
