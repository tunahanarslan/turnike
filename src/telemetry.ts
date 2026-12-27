import { metrics, type Span, SpanStatusCode, trace } from "@opentelemetry/api";
import { PrometheusExporter } from "@opentelemetry/exporter-prometheus";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { NodeSDK } from "@opentelemetry/sdk-node";

/**
 * Metrics for Prometheus on their own port, traces to OTEL_EXPORTER_OTLP_ENDPOINT if that is set.
 * Must run before the first request. Returns the function that sends what is left and stops.
 */
export function startTelemetry(metricsPort: number): () => Promise<void> {
  const sdk = new NodeSDK({
    serviceName: "turnike",
    metricReaders: [new PrometheusExporter({ port: metricsPort })],
    ...(process.env.OTEL_EXPORTER_OTLP_ENDPOINT && { traceExporter: new OTLPTraceExporter() }),
    instrumentations: [],
  });
  sdk.start();
  return () => sdk.shutdown().catch(() => {});
}

const meter = metrics.getMeter("turnike");

export const callsTotal = meter.createCounter("turnike_calls", {
  description: "Tool calls by what happened to them",
});
export const answerSeconds = meter.createHistogram("turnike_answer_seconds", {
  description: "Time from holding a call to the answer of a person",
  unit: "s",
  advice: { explicitBucketBoundaries: [5, 15, 30, 60, 120, 300, 600, 1800, 3600] },
});
export const forwardSeconds = meter.createHistogram("turnike_forward_seconds", {
  description: "Time the real MCP server needed",
  unit: "s",
  advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30] },
});
export const ownSeconds = meter.createHistogram("turnike_own_seconds", {
  description: "Time the gateway itself added to a forwarded call, without waiting for a person",
  unit: "s",
  advice: { explicitBucketBoundaries: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1] },
});

export function watchWaiting(count: () => Promise<number>): void {
  meter
    .createObservableGauge("turnike_waiting", { description: "Calls that wait for a person right now" })
    .addCallback(async (result) => {
      // No value is better than a wrong zero when the database is away.
      await count()
        .then((n) => result.observe(n))
        .catch(() => {});
    });
}

/** Runs `work` in a span. Arguments never go into spans, because traces are read by more people than the log. */
export function inSpan<T>(name: string, work: (span: Span) => Promise<T>): Promise<T> {
  return trace.getTracer("turnike").startActiveSpan(name, async (span) => {
    try {
      return await work(span);
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: (error as Error).message });
      throw error;
    } finally {
      span.end();
    }
  });
}
