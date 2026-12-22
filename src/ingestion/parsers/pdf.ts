import { execFile } from 'node:child_process';
import { ParserFailure } from './errors.js';
import type { DocumentParser, ParsedDocument, ParserLimits } from './types.js';

/**
 * PDF text-layer extraction through `pdftotext` (poppler) in a separate
 * process: no network, bounded time and output, document bytes only on stdin.
 * Scanned (image-only) or encrypted documents fail explicitly instead of
 * producing empty text (06 §2.3).
 */
export class PdfToTextParser implements DocumentParser {
  readonly id = 'pdf-pdftotext';
  private static available: boolean | null = null;

  supports(mimeType: string): boolean {
    return mimeType === 'application/pdf';
  }

  static isAvailable(): Promise<boolean> {
    if (PdfToTextParser.available !== null) return Promise.resolve(PdfToTextParser.available);
    return new Promise((resolve) => {
      execFile('pdftotext', ['-v'], { timeout: 5000 }, (error) => {
        // pdftotext -v exits non-zero while printing its version.
        PdfToTextParser.available = !error || (error as NodeJS.ErrnoException).code !== 'ENOENT';
        resolve(PdfToTextParser.available);
      });
    });
  }

  async parse(bytes: Uint8Array, mimeType: string, limits: ParserLimits): Promise<ParsedDocument> {
    if (bytes.byteLength > limits.maxBytes) throw new ParserFailure('LIMIT_EXCEEDED', 'document too large');
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        'pdftotext',
        ['-layout', '-enc', 'UTF-8', '-', '-'],
        {
          timeout: limits.timeoutMs,
          maxBuffer: limits.maxBytes * 4,
          encoding: 'utf8',
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
        },
        (error, stdout, stderr) => {
          if (error) {
            const message = String(stderr || error.message).slice(0, 200);
            if (/Incorrect password|encrypted/i.test(message)) {
              reject(new ParserFailure('ENCRYPTED', 'document is encrypted'));
            } else if ((error as { killed?: boolean }).killed) {
              reject(new ParserFailure('TIMEOUT', 'parser timed out'));
            } else if (String(stdout).trim().length === 0) {
              reject(new ParserFailure('NO_TEXT_LAYER', 'no extractable text layer'));
            } else {
              reject(new ParserFailure('PARSE_FAILED', 'could not parse document'));
            }
            return;
          }
          resolve(String(stdout));
        },
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(Buffer.from(bytes));
    });

    const pages = output.split('\f')
      .map((text, index) => ({ page: index + 1, text }))
      .filter((page, index, all) => !(index === all.length - 1 && page.text.trim().length === 0));
    if (pages.length > limits.maxPages) throw new ParserFailure('LIMIT_EXCEEDED', 'too many pages');
    if (pages.every((page) => page.text.trim().length === 0)) {
      throw new ParserFailure('NO_TEXT_LAYER', 'no extractable text layer');
    }
    return { mimeType, pages, text: pages.map((page) => page.text).join('\n') };
  }
}
