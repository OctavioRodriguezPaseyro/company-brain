import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import { startTelemetry } from '../../src/telemetry.js';
import { OWNER_TOKEN, api } from './helpers.js';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
trace.setGlobalTracerProvider(provider);

describe('telemetry (Phase 8)', () => {
  it('is a no-op without an OTLP endpoint', async () => {
    const shutdown = await startTelemetry({});
    await shutdown();
  });

  it('records spans for authentication and the database transaction', async () => {
    exporter.reset();
    expect((await api('GET', '/v1/workspaces', OWNER_TOKEN)).status).toBe(200);
    const spans = exporter.getFinishedSpans();
    const names = spans.map((span) => span.name);
    expect(names).toContain('auth.verify');
    expect(names).toContain('db.transaction');

    // Spans never carry tokens, emails or content.
    const serialized = JSON.stringify(spans.map((span) => span.attributes));
    expect(serialized).not.toMatch(/cbk_|@company\.test|Source content/);
  });

  it('records a span per MCP tool call with the tool name', async () => {
    exporter.reset();
    await api('POST', '/mcp', OWNER_TOKEN, {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'check_freshness', arguments: { knowledgeIds: ['00000000-0000-4000-8000-000000000000'] } },
    });
    const toolSpan = exporter.getFinishedSpans().find((span) => span.name === 'mcp.tool');
    expect(toolSpan).toBeTruthy();
    expect(toolSpan!.attributes['mcp.tool.name']).toBe('check_freshness');
  });
});
