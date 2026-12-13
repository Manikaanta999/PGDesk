import './safeEnv.ts';

export const DEFAULT_E2E_ISO = '2026-11-26T10:00:00.000Z';

export class FakeClock {
  private currentMs: number;
  private readonly initialMs: number;

  constructor(initialIso: string = DEFAULT_E2E_ISO) {
    const parsed = Date.parse(initialIso);
    if (Number.isNaN(parsed)) {
      throw new Error(`Invalid FakeClock initial ISO timestamp: ${initialIso}`);
    }
    this.initialMs = parsed;
    this.currentMs = parsed;
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  nowMs(): number {
    return this.currentMs;
  }

  nowIso(): string {
    return new Date(this.currentMs).toISOString();
  }

  todayYmd(): string {
    // IST (+05:30) date string matching production getTodayISTYMD
    const ist = new Date(this.currentMs + 5.5 * 60 * 60 * 1000);
    return ist.toISOString().slice(0, 10);
  }

  utcYmd(): string {
    return new Date(this.currentMs).toISOString().slice(0, 10);
  }

  advanceMs(ms: number): Date {
    if (!Number.isFinite(ms)) {
      throw new Error(`Invalid advanceMs value: ${ms}`);
    }
    this.currentMs += Math.trunc(ms);
    return this.now();
  }

  advanceMinutes(minutes: number): Date {
    return this.advanceMs(minutes * 60_000);
  }

  advanceHours(hours: number): Date {
    return this.advanceMs(hours * 60 * 60_000);
  }

  advanceDays(days: number): Date {
    return this.advanceMs(days * 24 * 60 * 60_000);
  }

  setIso(iso: string): Date {
    const parsed = Date.parse(iso);
    if (Number.isNaN(parsed)) {
      throw new Error(`Invalid FakeClock ISO timestamp: ${iso}`);
    }
    this.currentMs = parsed;
    return this.now();
  }

  setDate(date: Date): Date {
    const ms = date.getTime();
    if (Number.isNaN(ms)) {
      throw new Error('Invalid Date passed to FakeClock.setDate');
    }
    this.currentMs = ms;
    return this.now();
  }

  reset(iso?: string): Date {
    if (iso !== undefined) {
      return this.setIso(iso);
    }
    this.currentMs = this.initialMs;
    return this.now();
  }
}

export function createFakeClock(initialIso: string = DEFAULT_E2E_ISO): FakeClock {
  return new FakeClock(initialIso);
}
