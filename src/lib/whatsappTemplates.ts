export interface WhatsAppAutomationTriggersState {
  rentReminder: boolean;
  paymentReceipt: boolean;
  overdueReminder: boolean;
  proofRejectedOrReversed: boolean;
  tenantInvite: boolean;
}

export const DEFAULT_AUTOMATION_TRIGGERS_STATE: WhatsAppAutomationTriggersState = {
  rentReminder: true,
  paymentReceipt: true,
  overdueReminder: true,
  proofRejectedOrReversed: true,
  tenantInvite: false,
};

export interface WhatsAppMonthlyEstimateInput {
  residentCount: number;
  triggers: WhatsAppAutomationTriggersState;
  unitPricePaise?: number;
}

export interface WhatsAppMonthlyEstimateResult {
  residentCount: number;
  enabledTriggerCount: number;
  unitPricePaise: number;
  estimatedMessagesPerMonth: number;
  estimatedMonthlyPaise: number;
  estimatedMonthlyRupees: number;
  formattedMonthlyInr: string;
}

export const AUTOMATION_TRIGGER_OPTIONS: Array<{
  key: keyof WhatsAppAutomationTriggersState;
  label: string;
  description: string;
}> = [
  {
    key: 'rentReminder',
    label: 'Rent Reminder',
    description: '1 reminder per resident when monthly rent is due.',
  },
  {
    key: 'paymentReceipt',
    label: 'Payment Receipt',
    description: 'Instant receipt + confirmation link after payment is recorded or approved.',
  },
  {
    key: 'overdueReminder',
    label: 'Overdue Follow-Up',
    description: 'Follow-up alert for unpaid balances past due date.',
  },
  {
    key: 'proofRejectedOrReversed',
    label: 'Proof Rejected / Reversed',
    description: 'Alert resident if a UPI proof is rejected or a payment is reversed.',
  },
  {
    key: 'tenantInvite',
    label: 'Student Portal Invite / Join Alert',
    description: 'Welcome or activation message sent on student onboarding.',
  },
];

export function countEnabledAutomationTriggers(triggers: WhatsAppAutomationTriggersState): number {
  return (
    (triggers.rentReminder ? 1 : 0) +
    (triggers.paymentReceipt ? 1 : 0) +
    (triggers.overdueReminder ? 1 : 0) +
    (triggers.proofRejectedOrReversed ? 1 : 0) +
    (triggers.tenantInvite ? 1 : 0)
  );
}

export function formatPaiseToInr(paise: number, showDecimals = false): string {
  const safePaise = Number.isFinite(paise) ? Math.max(0, paise) : 0;
  const rupees = safePaise / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: showDecimals ? 2 : rupees % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(rupees);
}

export function estimateMonthlyWhatsAppCost(
  input: WhatsAppMonthlyEstimateInput
): WhatsAppMonthlyEstimateResult {
  const safeResidents = Math.max(0, Math.floor(Number.isFinite(input.residentCount) ? input.residentCount : 0));
  const safeUnitPaise = Math.max(
    0,
    Math.round(Number.isFinite(input.unitPricePaise) ? Number(input.unitPricePaise) : 14)
  );
  const enabledTriggerCount = countEnabledAutomationTriggers(input.triggers);
  const estimatedMessagesPerMonth = safeResidents * enabledTriggerCount;
  const estimatedMonthlyPaise = estimatedMessagesPerMonth * safeUnitPaise;
  const estimatedMonthlyRupees = estimatedMonthlyPaise / 100;
  return {
    residentCount: safeResidents,
    enabledTriggerCount,
    unitPricePaise: safeUnitPaise,
    estimatedMessagesPerMonth,
    estimatedMonthlyPaise,
    estimatedMonthlyRupees,
    formattedMonthlyInr: formatPaiseToInr(estimatedMonthlyPaise),
  };
}

export function normalizeIndianWhatsAppDigits(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  if (digits.length >= 10) return digits;
  return null;
}

export function buildWhatsAppGroupShareUrl(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

export function buildWhatsAppDirectShareUrl(
  phone: string | null | undefined,
  message: string
): string | null {
  const digits = normalizeIndianWhatsAppDigits(phone);
  if (!digits) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export function buildManualPaymentReceiptWhatsappText(input: {
  tenantName: string;
  propertyName?: string | null;
  amount: number;
  method: string;
  periodLabel?: string | null;
  remainingBalance?: number | null;
  confirmUrl?: string | null;
}): string {
  const inr = (v: number) => `₹${Math.max(0, Math.round(v)).toLocaleString('en-IN')}`;
  const lines = [
    `Hi ${input.tenantName},`,
    `Payment of ${inr(input.amount)} via ${input.method}${input.periodLabel ? ` (${input.periodLabel})` : ''} has been recorded at ${input.propertyName?.trim() || 'our hostel'}.`,
  ];
  if (typeof input.remainingBalance === 'number') {
    lines.push(
      input.remainingBalance > 0
        ? `Remaining pending due: ${inr(input.remainingBalance)}.`
        : 'Current balance due: ₹0 (Cleared).'
    );
  }
  if (input.confirmUrl) {
    lines.push(`Please confirm your receipt here: ${input.confirmUrl}`);
  }
  return lines.join('\n');
}

export type UniversalGroupTemplateId =
  | 'MONTHLY_RENT_NOTICE'
  | 'PENDING_FOLLOWUP'
  | 'SELF_REGISTRATION'
  | 'RECEIPT_CONFIRMATION'
  | 'CUSTOM_ANNOUNCEMENT';

export type PendingPrivacyMode = 'GENERAL' | 'ROOMS_ONLY' | 'NAMES_AND_ROOMS';

export interface ManualTemplatesContextPayload {
  organizationName: string;
  upiId: string;
  upiPayeeName: string;
  selectedPropertyId: number | null;
  properties: Array<{
    id: number;
    name: string;
    slug: string;
    joinCode: string | null;
    selfRegistrationEnabled: boolean;
    activeResidentsCount: number;
    pendingAmount: number;
    pendingResidentsCount: number;
  }>;
  roomsWithDue: Array<{
    roomId: number;
    roomNumber: string;
    floorNumber: number;
    propertyId: number;
    propertyName: string;
    pendingCount: number;
    pendingAmount: number;
    tenants: Array<{
      id: number;
      name: string;
      phone: string | null;
      balanceDue: number;
      earliestDueDate: string | null;
    }>;
  }>;
  pendingStudents: Array<{
    id: number;
    name: string;
    phone: string | null;
    roomNumber: string | null;
    floorNumber: number | null;
    propertyId: number;
    propertyName: string;
    balanceDue: number;
    dueInvoicesCount: number;
  }>;
  allActiveStudentsCount: number;
}

export function buildUniversalGroupTemplateText(params: {
  templateId: UniversalGroupTemplateId;
  privacyMode: PendingPrivacyMode;
  context: ManualTemplatesContextPayload;
  propertyId?: number | null;
  appOrigin?: string;
  monthLabel?: string;
}): string {
  const origin = (params.appOrigin || 'https://pgmantra.in').replace(/\/+$/, '');
  const monthLabel =
    params.monthLabel ||
    new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(new Date());

  const targetProp =
    params.propertyId !== undefined && params.propertyId !== null
      ? params.context.properties.find((p) => p.id === params.propertyId) ?? params.context.properties[0]
      : params.context.selectedPropertyId !== null
        ? params.context.properties.find((p) => p.id === params.context.selectedPropertyId) ?? params.context.properties[0]
        : params.context.properties[0];

  const hostelName = targetProp?.name || params.context.organizationName || 'Our Hostel';
  const filteredRooms =
    targetProp && params.propertyId !== undefined && params.propertyId !== null
      ? params.context.roomsWithDue.filter((r) => r.propertyId === targetProp.id)
      : params.context.roomsWithDue;
  const filteredStudents =
    targetProp && params.propertyId !== undefined && params.propertyId !== null
      ? params.context.pendingStudents.filter((s) => s.propertyId === targetProp.id)
      : params.context.pendingStudents;

  const upiBlock = params.context.upiId
    ? `UPI ID: ${params.context.upiId}${params.context.upiPayeeName ? ` (${params.context.upiPayeeName})` : ''}`
    : '';

  switch (params.templateId) {
    case 'MONTHLY_RENT_NOTICE': {
      return [
        `🏠 *${hostelName} — Rent Notice (${monthLabel})*`,
        '',
        `Dear Residents,`,
        `Monthly hostel rent for *${monthLabel}* is now due. Kindly complete payment on time via the Student Portal:`,
        `👉 ${origin}/login`,
        upiBlock ? `${upiBlock}` : '',
        '',
        `After paying via UPI, please upload your payment screenshot / UTR inside your portal so we can verify & issue your digital receipt immediately.`,
        '',
        `Thank you,\n*${hostelName} Management*`,
      ]
        .filter((line, idx, arr) => !(line === '' && (arr[idx - 1] === '' || idx === 0)))
        .join('\n');
    }

    case 'PENDING_FOLLOWUP': {
      if (params.privacyMode === 'ROOMS_ONLY') {
        const roomLines =
          filteredRooms.length > 0
            ? filteredRooms.map(
                (r) =>
                  `• Room ${r.roomNumber} (${r.pendingCount} resident${r.pendingCount === 1 ? '' : 's'}) — ₹${r.pendingAmount.toLocaleString('en-IN')} pending`
              )
            : ['• All rentable rooms are currently cleared!'];
        return [
          `⏰ *${hostelName} — Pending Rent Follow-Up*`,
          '',
          `Residents in the rooms below still have pending rent dues. Kindly clear your balance today and upload your UPI screenshot on ${origin}/login:`,
          '',
          ...roomLines,
          upiBlock ? `\n${upiBlock}` : '',
          '',
          `Please ignore if already paid — verify your portal status once.`,
        ]
          .filter(Boolean)
          .join('\n');
      }

      if (params.privacyMode === 'NAMES_AND_ROOMS') {
        const studentLines =
          filteredStudents.length > 0
            ? filteredStudents.map(
                (s) =>
                  `• ${s.name}${s.roomNumber ? ` (Room ${s.roomNumber})` : ''} — ₹${s.balanceDue.toLocaleString('en-IN')} due`
              )
            : ['• Zero pending dues right now!'];
        return [
          `⏰ *${hostelName} — Pending Rent List*`,
          '',
          `Kindly clear the pending hostel dues listed below and upload your UPI proof in the Student Portal (${origin}/login):`,
          '',
          ...studentLines,
          upiBlock ? `\n${upiBlock}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      }

      return [
        `⏰ *${hostelName} — Friendly Rent Reminder*`,
        '',
        `Dear Residents,`,
        `This is a gentle reminder for anyone with pending rent dues for *${monthLabel}* (or earlier months) to kindly complete the payment today.`,
        `Check your exact balance & pay here: ${origin}/login`,
        upiBlock || '',
        '',
        `If you paid at the desk or via UPI, please ensure your screenshot / confirmation is updated in your portal.`,
      ]
        .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
        .join('\n');
    }

    case 'SELF_REGISTRATION': {
      const joinUrl = targetProp?.slug ? `${origin}/join/${targetProp.slug}` : `${origin}/login`;
      const codeLine = targetProp?.joinCode
        ? `4-Digit Join Code: *${targetProp.joinCode}*`
        : 'Ask the warden/owner for the 4-digit Join Code.';
      return [
        `📲 *${hostelName} — Resident App & Portal Setup*`,
        '',
        `Hello Residents! Use the link below to register your room details and activate your Student Portal account (for rent receipts, UPI uploads & complaints):`,
        `👉 ${joinUrl}`,
        codeLine,
        '',
        `Takes 30 seconds — please fill in your Name, Mobile Number, and Room Number today.`,
      ].join('\n');
    }

    case 'RECEIPT_CONFIRMATION': {
      return [
        `✅ *${hostelName} — Confirm Your Payment Receipt*`,
        '',
        `Dear Residents,`,
        `If you paid rent in cash or UPI recently, please open your Student Portal to confirm your receipt or check if your UPI payment proof is verified:`,
        `👉 ${origin}/login`,
        '',
        `Thank you for helping keep our digital register 100% accurate!`,
      ].join('\n');
    }

    case 'CUSTOM_ANNOUNCEMENT':
    default: {
      return [
        `📢 *${hostelName} — Important Notice*`,
        '',
        `Dear Residents,`,
        ``,
        `[Type your announcement here...]`,
        '',
        `Regards,\n*${hostelName}*`,
      ].join('\n');
    }
  }
}
