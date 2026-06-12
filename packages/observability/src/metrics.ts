/**
 * Minimal in-process metrics registry: counters and latency histograms,
 * exportable as JSON (dashboard) or Prometheus text format (/metrics).
 */

export interface HistogramSnapshot {
  count: number;
  sum: number;
  min: number;
  max: number;
  p50: number;
  p95: number;
  p99: number;
  buckets: Record<string, number>;
}

const DEFAULT_BUCKETS_MS = [50, 100, 250, 500, 1000, 2500, 5000, 10_000, 30_000];

function labelKey(labels: Record<string, string>): string {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  return entries.map(([k, v]) => `${k}="${v}"`).join(',');
}

class Histogram {
  private values: number[] = [];

  observe(v: number): void {
    this.values.push(v);
    if (this.values.length > 10_000) this.values = this.values.slice(-5_000);
  }

  snapshot(): HistogramSnapshot {
    const sorted = [...this.values].sort((a, b) => a - b);
    const count = sorted.length;
    const pick = (q: number) => (count === 0 ? 0 : sorted[Math.min(count - 1, Math.floor(q * count))]!);
    const buckets: Record<string, number> = {};
    for (const b of DEFAULT_BUCKETS_MS) buckets[`le_${b}`] = sorted.filter((v) => v <= b).length;
    return {
      count,
      sum: sorted.reduce((a, b) => a + b, 0),
      min: sorted[0] ?? 0,
      max: sorted[count - 1] ?? 0,
      p50: pick(0.5),
      p95: pick(0.95),
      p99: pick(0.99),
      buckets,
    };
  }
}

export class MetricsRegistry {
  private counters = new Map<string, number>();
  private histograms = new Map<string, Histogram>();

  increment(name: string, labels: Record<string, string> = {}, by = 1): void {
    const key = `${name}{${labelKey(labels)}}`;
    this.counters.set(key, (this.counters.get(key) ?? 0) + by);
  }

  observe(name: string, valueMs: number, labels: Record<string, string> = {}): void {
    const key = `${name}{${labelKey(labels)}}`;
    let h = this.histograms.get(key);
    if (!h) {
      h = new Histogram();
      this.histograms.set(key, h);
    }
    h.observe(valueMs);
  }

  /** Time an async operation into a latency histogram. */
  async time<T>(name: string, labels: Record<string, string>, fn: () => Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      return await fn();
    } finally {
      this.observe(name, performance.now() - start, labels);
    }
  }

  snapshot(): { counters: Record<string, number>; histograms: Record<string, HistogramSnapshot> } {
    const counters: Record<string, number> = {};
    for (const [k, v] of this.counters) counters[k] = v;
    const histograms: Record<string, HistogramSnapshot> = {};
    for (const [k, h] of this.histograms) histograms[k] = h.snapshot();
    return { counters, histograms };
  }

  /** Prometheus-style text exposition. */
  toPrometheus(): string {
    const lines: string[] = [];
    for (const [key, value] of this.counters) lines.push(`${key.replace('{}', '')} ${value}`);
    for (const [key, h] of this.histograms) {
      const s = h.snapshot();
      const base = key.replace('{}', '');
      lines.push(`${base}_count ${s.count}`, `${base}_sum ${s.sum}`, `${base}_p95 ${s.p95}`);
    }
    return lines.join('\n') + '\n';
  }
}

/** Shared default registry. */
export const metrics = new MetricsRegistry();
