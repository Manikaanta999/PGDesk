export type NotificationReconciliationAction =
  | 'CAPTURE_CONFIRMED'
  | 'RELEASE_CONFIRMED_FAILURE'
  | 'LINK_CAPTURE_TRANSACTION'
  | 'COMPENSATING_CREDIT'
  | 'COMPENSATING_DEBIT'
  | 'MARK_INVESTIGATION';

export type NotificationDiscrepancy = {
  code: string;
  severity: 'INFO' | 'WARNING' | 'HIGH';
  proposedAction: NotificationReconciliationAction;
  explanation: string;
};

export function classifyNotificationReconciliationRecord(input: {
  channel: string;
  outboxStatus: string;
  reservationStatus: string | null;
  hasUsage: boolean;
  billingStatus: string | null;
  hasCapture: boolean;
  captureCount?: number;
  captureAmountMatches?: boolean;
  hasLinkedCapture?: boolean;
  hasRelease: boolean;
  ageMs: number;
}): NotificationDiscrepancy[] {
  const result: NotificationDiscrepancy[] = [];
  const accepted = input.channel === 'IN_APP'
    ? input.outboxStatus==='SENT'
    : input.channel === 'EMAIL'
    ? input.outboxStatus === 'SENT'
    : input.channel === 'WHATSAPP' && ['DELIVERED', 'READ'].includes(input.outboxStatus);

  if (accepted && !input.hasUsage) {
    result.push({code:'ACCEPTED_MISSING_USAGE',severity:'HIGH',proposedAction:input.reservationStatus==='RESERVED'||input.reservationStatus==='UNKNOWN'?'CAPTURE_CONFIRMED':'MARK_INVESTIGATION',explanation:'Provider acceptance/delivery is recorded but notification usage is missing.'});
  }
  if (accepted && !input.reservationStatus) {
    result.push({code:'ACCEPTED_MISSING_RESERVATION',severity:'HIGH',proposedAction:'MARK_INVESTIGATION',explanation:'Provider acceptance/delivery has no immutable pricing reservation snapshot.'});
  }
  if (accepted && input.hasUsage && ['RESERVED','UNKNOWN'].includes(input.reservationStatus??'') && !input.hasCapture && input.billingStatus!=='PLATFORM_FUNDED' && input.billingStatus!=='FREE_QUOTA') {
    result.push({code:'ACCEPTED_UNCAPTURED',severity:'HIGH',proposedAction:'CAPTURE_CONFIRMED',explanation:'Provider evidence confirms the billable event and an owner-funded reservation remains uncaptured.'});
  }
  if (accepted && input.reservationStatus==='RELEASED') {
    result.push({code:'DELIVERED_AFTER_RELEASE',severity:'HIGH',proposedAction:'COMPENSATING_DEBIT',explanation:'Provider evidence confirms delivery after the original reservation was released; the released reservation cannot be captured.'});
  }
  if (input.outboxStatus==='FAILED' && ['RESERVED','UNKNOWN'].includes(input.reservationStatus??'')) {
    result.push({code:'CONFIRMED_FAILURE_UNRELEASED',severity:'HIGH',proposedAction:'RELEASE_CONFIRMED_FAILURE',explanation:'A confirmed provider failure still has owner funds reserved.'});
  }
  if (['RESERVED','UNKNOWN'].includes(input.reservationStatus??'') && input.ageMs>15*60_000) {
    result.push({code:'STALE_RESERVATION',severity:input.reservationStatus==='UNKNOWN'?'HIGH':'WARNING',proposedAction:'MARK_INVESTIGATION',explanation:'Reservation is older than the 15 minute investigation threshold; no funds will be released without provider evidence.'});
  }
  if (input.hasCapture && input.reservationStatus!=='CAPTURED') {
    result.push({code:'CAPTURE_STATUS_MISMATCH',severity:'HIGH',proposedAction:'MARK_INVESTIGATION',explanation:'A capture transaction exists but reservation status is not captured.'});
  }
  if ((input.captureCount??0)>1)result.push({code:'DUPLICATE_CAPTURE',severity:'HIGH',proposedAction:'MARK_INVESTIGATION',explanation:'Multiple wallet capture transactions reference one logical notification; do not apply another debit until reviewed.'});
  if (input.hasCapture&&input.captureAmountMatches===false)result.push({code:'CAPTURE_AMOUNT_MISMATCH',severity:'HIGH',proposedAction:'MARK_INVESTIGATION',explanation:'Wallet capture amount does not match the immutable notification charge snapshot.'});
  if (input.hasRelease && input.reservationStatus!=='RELEASED') {
    result.push({code:'RELEASE_STATUS_MISMATCH',severity:'HIGH',proposedAction:'MARK_INVESTIGATION',explanation:'A release transaction exists but reservation status is not released.'});
  }
  if (input.hasUsage && input.billingStatus==='DEDUCTED' && !input.hasCapture) {
    result.push({code:'USAGE_MISSING_CAPTURE',severity:'HIGH',proposedAction:'MARK_INVESTIGATION',explanation:'Usage is marked deducted but no linked capture transaction exists.'});
  }
  if(input.hasUsage&&input.billingStatus==='DEDUCTED'&&input.hasCapture&&!input.hasLinkedCapture)result.push({code:'CAPTURE_LINK_MISSING',severity:'HIGH',proposedAction:'LINK_CAPTURE_TRANSACTION',explanation:'A matching capture exists, but it is not linked to the deducted usage row.'});
  if (input.outboxStatus==='UNKNOWN' || input.reservationStatus==='UNKNOWN') {
    result.push({code:'PROVIDER_OUTCOME_UNKNOWN',severity:'HIGH',proposedAction:'MARK_INVESTIGATION',explanation:'Provider outcome is unknown and requires provider evidence or an explicit audited decision.'});
  }
  return result;
}
