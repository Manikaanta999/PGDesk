export interface BillingPeriodInvoice {
  tenantId: number;
  periodMonth: number;
  periodYear: number;
  source: string;
}

export function isPastBillingPeriod(year: number, month: number, asOfDate: string): boolean {
  const [asOfYear, asOfMonth] = asOfDate.slice(0, 7).split('-').map(Number);
  return year < asOfYear || (year === asOfYear && month < asOfMonth);
}

export function requiresPastBillingPeriodConfirmation(
  year: number,
  month: number,
  asOfDate: string,
  confirmed: boolean
): boolean {
  return isPastBillingPeriod(year, month, asOfDate) && !confirmed;
}

export function getTenantsWithExistingBillingCoverage(
  invoices: BillingPeriodInvoice[],
  year: number,
  month: number
): Set<number> {
  const targetPeriod = year * 12 + month;
  const coveredTenantIds = new Set<number>();

  for (const invoice of invoices) {
    const invoicePeriod = invoice.periodYear * 12 + invoice.periodMonth;
    // Opening balances are aggregate through their recorded period, so block that period and earlier.
    // NORMAL and HISTORICAL_ARREAR invoices cover their exact monthly billing period.
    const coversPeriod =
      invoice.source === 'OPENING_BALANCE'
        ? invoicePeriod >= targetPeriod
        : invoicePeriod === targetPeriod;
    if (coversPeriod) coveredTenantIds.add(invoice.tenantId);
  }

  return coveredTenantIds;
}
