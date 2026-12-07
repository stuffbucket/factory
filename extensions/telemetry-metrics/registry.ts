/**
 * Minimal in-process metric registry rendered as Prometheus text exposition format.
 * Counters and histograms are cumulative since process start; VictoriaMetrics'
 * rate()/increase() handle them like scraped Prometheus counters.
 *
 * Agents are often short-lived, so most counter series would first appear already
 * non-zero, and increase() cannot tell how much of that first value is new. Each new
 * counter/histogram series is therefore pushed once with an extra 0 sample stamped at
 * the moment it was created, until a push carrying it succeeds (see `commit`).
 */

export type Labels = Record<string, string | undefined>;

export const DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600];

interface Hist {
  buckets: number[];
  sum: number;
  count: number;
}

function escapeLabel(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function sanitizeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_:]/g, "_");
}

export function renderLabels(labels: Labels): string {
  const parts: string[] = [];
  for (const k of Object.keys(labels).sort()) {
    const v = labels[k];
    if (v === undefined || v === "") continue;
    parts.push(`${sanitizeName(k)}="${escapeLabel(v)}"`);
  }
  return parts.length ? `{${parts.join(",")}}` : "";
}

function fmt(n: number): string {
  if (n === Infinity) return "+Inf";
  return Number.isFinite(n) ? String(n) : "0";
}

interface Born {
  /** Creation time (ms); a zero sample is emitted 1ms earlier until committed. */
  bornAt: number;
  announced: boolean;
}

export interface Rendered {
  body: string;
  /** Pass to `commit` after the push succeeds. */
  fresh: Born[];
}

export class Registry {
  private counters = new Map<string, { name: string; labels: Labels; value: number } & Born>();
  private gauges = new Map<string, { name: string; labels: Labels; value: number }>();
  private hists = new Map<string, { name: string; labels: Labels; bounds: number[]; h: Hist } & Born>();

  private key(name: string, labels: Labels): string {
    return name + renderLabels(labels);
  }

  inc(name: string, labels: Labels = {}, by = 1): void {
    if (!(by >= 0)) return; // counters only go up; also rejects NaN
    const k = this.key(name, labels);
    const c = this.counters.get(k);
    if (c) c.value += by;
    else this.counters.set(k, { name, labels: { ...labels }, value: by, bornAt: Date.now(), announced: false });
  }

  set(name: string, labels: Labels, value: number): void {
    this.gauges.set(this.key(name, labels), { name, labels: { ...labels }, value });
  }

  /** Replace every gauge series of `name` (used for info-style metrics whose labels change). */
  clearGauge(name: string): void {
    for (const [k, g] of this.gauges) if (g.name === name) this.gauges.delete(k);
  }

  observe(name: string, labels: Labels, value: number, bounds = DURATION_BUCKETS): void {
    if (!Number.isFinite(value)) return;
    const k = this.key(name, labels);
    let e = this.hists.get(k);
    if (!e) {
      e = { name, labels: { ...labels }, bounds, h: { buckets: bounds.map(() => 0), sum: 0, count: 0 }, bornAt: Date.now(), announced: false };
      this.hists.set(k, e);
    }
    e.bounds.forEach((b, i) => {
      if (value <= b) e.h.buckets[i]! += 1;
    });
    e.h.sum += value;
    e.h.count += 1;
  }

  get(name: string, labels: Labels = {}): number | undefined {
    return this.counters.get(this.key(name, labels))?.value ?? this.gauges.get(this.key(name, labels))?.value;
  }

  /** Prometheus text, every sample stamped with `timestampMs` and merged with `common` labels. */
  render(common: Labels, timestampMs: number): string {
    return this.renderWithFresh(common, timestampMs).body;
  }

  renderWithFresh(common: Labels, timestampMs: number): Rendered {
    const lines: string[] = [];
    const fresh: Born[] = [];
    const now = Math.round(timestampMs);
    const line = (name: string, labels: Labels, v: number, ts = now) =>
      lines.push(`${sanitizeName(name)}${renderLabels({ ...common, ...labels })} ${fmt(v)} ${ts}`);
    const zeroAt = (b: Born) => Math.min(now - 1, Math.round(b.bornAt) - 1);
    for (const c of this.counters.values()) {
      if (!c.announced) {
        fresh.push(c);
        line(c.name, c.labels, 0, zeroAt(c));
      }
      line(c.name, c.labels, c.value);
    }
    for (const g of this.gauges.values()) line(g.name, g.labels, g.value);
    for (const e of this.hists.values()) {
      const { name, labels, bounds, h } = e;
      const emit = (ts: number, zero: boolean) => {
        bounds.forEach((b, i) => line(`${name}_bucket`, { ...labels, le: fmt(b) }, zero ? 0 : h.buckets[i]!, ts));
        line(`${name}_bucket`, { ...labels, le: "+Inf" }, zero ? 0 : h.count, ts);
        line(`${name}_sum`, labels, zero ? 0 : h.sum, ts);
        line(`${name}_count`, labels, zero ? 0 : h.count, ts);
      };
      if (!e.announced) {
        fresh.push(e);
        emit(zeroAt(e), true);
      }
      emit(now, false);
    }
    return { body: lines.length ? `${lines.join("\n")}\n` : "", fresh };
  }

  /** Mark series from a successful push as announced, so their zero sample is not resent. */
  commit(fresh: Born[]): void {
    for (const b of fresh) b.announced = true;
  }
}
