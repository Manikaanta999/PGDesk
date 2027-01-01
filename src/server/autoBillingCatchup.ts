import { and, eq, ne } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { isLocalAuthTestMode } from '../lib/authTestMode.ts';
import { PLATFORM_ORG_SLUG } from '../lib/platformAuth.ts';
import { runBillingCycleForOrg } from './billingEngine.ts';
import { logServerError } from './safeLogger.ts';

const CATCHUP_TTL_MS = 15 * 60 * 1000;
const SCHEDULER_INTERVAL_MS = 6 * 60 * 60 * 1000;
const INITIAL_WARMUP_MS = 15 * 1000;

const lastRunByOrgDate = new Map<string, number>();
const inFlightByOrgDate = new Map<string, Promise<void>>();
let schedulerTimer: NodeJS.Timeout | null = null;
let warmupTimer: NodeJS.Timeout | null = null;

export function getIstDateParts(now = new Date()): { asOfDate: string; year: number; month: number } {
  const nowIst = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const year = nowIst.getUTCFullYear();
  const month = nowIst.getUTCMonth() + 1;
  const day = nowIst.getUTCDate();
  return {
    asOfDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    year,
    month,
  };
}

export function resetAutoBillingCacheForTest(): void {
  lastRunByOrgDate.clear();
  inFlightByOrgDate.clear();
}

/**
 * Safely runs idempotent current-month billing catch-up (and overdue transitions)
 * for an organization at most once per 15-minute window per IST day.
 * Concurrent calls coalesce onto the same promise; failures are logged cleanly
 * without blocking dashboard/tenants/billing page reads.
 */
export async function ensureOrgCurrentMonthBillingIfDue(
  organizationId: number,
  options?: {
    runCycle?: typeof runBillingCycleForOrg;
    now?: Date;
    force?: boolean;
  }
): Promise<void> {
  if (!Number.isInteger(organizationId) || organizationId <= 0) return;

  const { asOfDate, year, month } = getIstDateParts(options?.now);
  const cacheKey = `${organizationId}:${asOfDate}`;
  const nowMs = Date.now();

  if (!options?.force) {
    const lastRun = lastRunByOrgDate.get(cacheKey);
    if (lastRun !== undefined && nowMs - lastRun < CATCHUP_TTL_MS) {
      return;
    }
  }

  const existingFlight = inFlightByOrgDate.get(cacheKey);
  if (existingFlight) {
    await existingFlight;
    return;
  }

  const runCycle = options?.runCycle ?? runBillingCycleForOrg;
  const job = (async () => {
    try {
      const [org] = await db
        .select()
        .from(schema.organizations)
        .where(
          and(
            eq(schema.organizations.id, organizationId),
            ne(schema.organizations.slug, PLATFORM_ORG_SLUG)
          )
        )
        .limit(1);

      if (!org) {
        lastRunByOrgDate.set(cacheKey, Date.now());
        return;
      }

      await runCycle({
        org,
        year,
        month,
        asOfDate,
        applyLateFees: true,
        respectBillingDay: true,
      });

      lastRunByOrgDate.set(cacheKey, Date.now());
    } catch (err) {
      logServerError('billing.auto_catchup_failed', err, { organizationId });
    } finally {
      inFlightByOrgDate.delete(cacheKey);
    }
  })();

  inFlightByOrgDate.set(cacheKey, job);
  await job;
}

export async function runScheduledBillingSweep(): Promise<void> {
  try {
    const orgs = await db
      .select()
      .from(schema.organizations)
      .where(ne(schema.organizations.slug, PLATFORM_ORG_SLUG));
    const { asOfDate, year, month } = getIstDateParts();
    for (const org of orgs) {
      try {
        await runBillingCycleForOrg({
          org,
          year,
          month,
          asOfDate,
          applyLateFees: true,
          respectBillingDay: true,
        });
        lastRunByOrgDate.set(`${org.id}:${asOfDate}`, Date.now());
      } catch (err) {
        logServerError('billing.scheduled_sweep_org_failed', err, { organizationId: org.id });
      }
    }
  } catch (err) {
    logServerError('billing.scheduled_sweep_failed', err);
  }
}

export function startInProcessBillingScheduler(): void {
  if (process.env.NODE_ENV === 'test' || isLocalAuthTestMode()) return;
  if (schedulerTimer || warmupTimer) return;

  warmupTimer = setTimeout(() => {
    warmupTimer = null;
    void runScheduledBillingSweep();
  }, INITIAL_WARMUP_MS);
  warmupTimer.unref();

  schedulerTimer = setInterval(() => {
    void runScheduledBillingSweep();
  }, SCHEDULER_INTERVAL_MS);
  schedulerTimer.unref();
}
