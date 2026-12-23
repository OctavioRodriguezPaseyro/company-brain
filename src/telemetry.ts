import { SpanStatusCode, trace, type Tracer } from '@opentelemetry/api';

let started = false;

/**
 * Starts the OTLP exporter only when an endpoint is configured. Without it,
 * every span is a no-op, so tracing never adds a runtime requirement.
 * Returns a shutdown function.
 */
export async function startTelemetry(env: NodeJS.ProcessEnv = process.env): Promise<() => Promise<void>> {
  if (!env.OTEL_EXPORTER_OTLP_ENDPOINT || started) return async () => {};
  const [{ NodeSDK }, { OTLPTraceExporter }] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-http'),
  ]);
  const sdk = new NodeSDK({
    serviceName: env.OTEL_SERVICE_NAME ?? 'company-brain',
    traceExporter: new OTLPTraceExporter(),
  });
  sdk.start();
  started = true;
  return () => sdk.shutdown();
}

export function tracer(): Tracer {
  return trace.getTracer('company-brain');
}

/**
 * Wraps one operation in a span. Attributes must never contain knowledge
 * content, quotes, emails or credentials (SEC-023).
 */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  return tracer().startActiveSpan(name, async (span) => {
    try {
      for (const [key, value] of Object.entries(attributes)) {
        if (value !== undefined) span.setAttribute(key, value);
      }
      return await fn();
    } catch (error) {
      span.recordException(error as Error);
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}
