import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PARSER_LIMITS, ParserFailure, ParserRegistry, PdfToTextParser, parseDocument, sniffMime,
} from '../../src/ingestion/parsers/index.js';
import { MINIMAL_PDF } from '../support/fixtures.js';

const pdfAvailable = await PdfToTextParser.isAvailable();

describe('document parsers (Phase 2 S4)', () => {
  it('sniffs content by magic bytes, not extension', () => {
    expect(sniffMime(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf');
    expect(sniffMime(Buffer.from('plain text'))).toBe('text/plain');
    expect(sniffMime(Buffer.from([0x00, 0x01, 0xff]))).toBe('application/octet-stream');
  });

  it('parses plain text and markdown into one page', async () => {
    const text = await parseDocument(Buffer.from('Hello\nWorld'), 'text/plain');
    expect(text.pages).toEqual([{ page: 1, text: 'Hello\nWorld' }]);
    const md = await parseDocument(Buffer.from('# Title\n\nBody'), 'text/markdown');
    expect(md.text).toContain('# Title');
  });

  it('rejects a mismatched declared type', async () => {
    await expect(parseDocument(Buffer.from('not a pdf at all'), 'application/pdf'))
      .rejects.toMatchObject({ code: 'MIME_MISMATCH' });
  });

  it('rejects empty, binary and oversized input before parsing', async () => {
    await expect(parseDocument(Buffer.alloc(0), 'text/plain')).rejects.toMatchObject({ code: 'UNSUPPORTED_MIME' });
    await expect(parseDocument(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]), 'text/plain'))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_MIME' });
    await expect(parseDocument(Buffer.from('x'.repeat(11)), 'text/plain', {
      limits: { ...DEFAULT_PARSER_LIMITS, maxBytes: 10 },
    })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('fails unsupported document types instead of returning empty text', async () => {
    const registry = new ParserRegistry([]);
    await expect(parseDocument(Buffer.from('%PDF-1.4\n'), 'application/pdf', { registry }))
      .rejects.toBeInstanceOf(ParserFailure);
  });

  it.skipIf(!pdfAvailable)('extracts the text layer of a real PDF', async () => {
    const doc = await parseDocument(Buffer.from(MINIMAL_PDF), 'application/pdf');
    expect(doc.pages.length).toBeGreaterThanOrEqual(1);
    expect(doc.text).toContain('Hello Company Brain');
  });

  it.skipIf(!pdfAvailable)('fails an encrypted-style or garbage PDF safely', async () => {
    const garbage = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2048, 0x41)]);
    await expect(parseDocument(garbage, 'application/pdf')).rejects.toMatchObject({
      code: expect.stringMatching(/PARSE_FAILED|NO_TEXT_LAYER/),
    });
  });

  it.skipIf(!pdfAvailable)('enforces the page limit', async () => {
    await expect(parseDocument(Buffer.from(MINIMAL_PDF), 'application/pdf', {
      limits: { ...DEFAULT_PARSER_LIMITS, maxPages: 0 },
    })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });
});
