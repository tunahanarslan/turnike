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
    // Without the host it listens on localhost only, and Prometheus in another container finds nothing.
    metricReaders: [new PrometheusExporter({ port: metricsPort, host: "0.0.0.0" })],
    ...(process.env.OTEL_EXPORTER_OTLP_ENDPOINT && { traceExporter: new OTLPTraceExporter() }),
    instrumentations: [],
  });
  sdk.start();
  return () => sdk.shutdown().catch(() => {});
}
