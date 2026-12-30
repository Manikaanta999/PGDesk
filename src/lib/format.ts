export function isExternalMessagingDisabled(
  environment: { VITE_PGDESK_AUTH_TEST_MODE?: string } | undefined = (
    import.meta as ImportMeta & {
      env?: { VITE_PGDESK_AUTH_TEST_MODE?: string };
    }
  ).env
): boolean {
  return environment?.VITE_PGDESK_AUTH_TEST_MODE === 'true';
}

export function formatINR(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(safe);
}

export function formatIndianNumber(value: number): string {
  const safe = Number.isFinite(value) ? Math.round(value) : 0;
  return new Intl.NumberFormat('en-IN').format(safe);
}

export function formatTitleCase(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .toLowerCase()
    .replace(/(^|[\s,./'-])([a-z])/g, (_match, separator: string, letter: string) =>
      `${separator}${letter.toUpperCase()}`
    );
}

export function formatBedLabel(value: string | null | undefined): string {
  const raw = value?.trim() || '';
  if (/^unassigned$/i.test(raw)) return 'Unassigned';
  const label = raw.replace(/^(?:bed\s*)+/i, '').trim();
  return `Bed ${label || '—'}`;
}

export function formatRoomBedText(
  roomNumber: string | null | undefined,
  bedLabel: string | null | undefined
): string {
  const room = (roomNumber || '').trim();
  const bed = (bedLabel || '').trim();
  const normalizedBed = bed && !/^unassigned$/i.test(bed) ? formatBedLabel(bed) : '';
  if (room && normalizedBed) return `Room ${room} · ${normalizedBed}`;
  if (room) return `Room ${room}`;
  if (normalizedBed) return normalizedBed;
  return 'Unassigned';
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const IST_DATE_PARTS_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Asia/Kolkata',
});

const IST_DATETIME_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
  timeZone: 'Asia/Kolkata',
});

function parseIstCalendarParts(d: Date): { day: string; monthIdx: number; month: string; year: string } | null {
  if (Number.isNaN(d.getTime())) return null;
  const parts = IST_DATE_PARTS_FORMATTER.formatToParts(d);
  const day = parts.find((p) => p.type === 'day')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const year = parts.find((p) => p.type === 'year')?.value;
  if (!day || !month || !year) return null;
  const monthIdx = Math.max(0, Math.min(11, Number(month) - 1));
  return { day, monthIdx, month, year };
}

export function formatDateIN(dateStr: string | Date | null | undefined): string {
  if (!dateStr) return '—';
  if (typeof dateStr === 'string') {
    const trimmed = dateStr.trim();
    const calendarOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (calendarOnly) {
      const year = Number(calendarOnly[1]);
      const month = Number(calendarOnly[2]) - 1;
      const day = Number(calendarOnly[3]);
      return `${String(day).padStart(2, '0')} ${MONTHS_SHORT[month]} ${year}`;
    }
  }
  const d = typeof dateStr === 'string' ? new Date(dateStr) : dateStr;
  const parts = parseIstCalendarParts(d);
  if (!parts) return '—';
  return `${parts.day} ${MONTHS_SHORT[parts.monthIdx]} ${parts.year}`;
}

export function formatDateDDMMYYYY(dateStr: string | Date | null | undefined): string {
  if (!dateStr) return '—';
  if (typeof dateStr === 'string') {
    const trimmed = dateStr.trim();
    const calendarOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (calendarOnly) {
      return `${calendarOnly[3]}/${calendarOnly[2]}/${calendarOnly[1]}`;
    }
  }
  const d = typeof dateStr === 'string' ? new Date(dateStr) : dateStr;
  const parts = parseIstCalendarParts(d);
  if (!parts) return '—';
  return `${parts.day}/${parts.month}/${parts.year}`;
}

export function formatDateTimeIST(dateStr: string | Date | null | undefined): string {
  if (!dateStr) return '—';
  const d = typeof dateStr === 'string' ? new Date(dateStr) : dateStr;
  if (Number.isNaN(d.getTime())) return '—';
  return `${IST_DATETIME_FORMATTER.format(d)} IST`;
}

export function formatLocalDateTime(dateStr: string | Date | null | undefined): string {
  if (!dateStr) return '—';
  const d = typeof dateStr === 'string' ? new Date(dateStr) : dateStr;
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

export function formatMonthYear(month: number, year: number): string {
  const idx = Math.max(0, Math.min(11, month - 1));
  return `${MONTHS_SHORT[idx]} ${year}`;
}

export function formatLongMonthYear(month: number, year: number): string {
  const idx = Math.max(0, Math.min(11, month - 1));
  const monthName = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, idx, 1)));
  return `${monthName} ${year}`;
}

export function formatIndianPhone(phone: string | null | undefined): string {
  if (!phone || !phone.trim()) return 'Not provided';
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) {
    return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return phone;
}

export function buildWhatsAppReminderUrl(params: {
  phone: string | null | undefined;
  tenantName: string;
  propertyName: string;
  invoiceNumber: string;
  periodLabel: string;
  balanceDue: number;
  dueDate: string;
  upiId?: string;
}): string {
  if (isExternalMessagingDisabled()) return '';

  const digits = String(params.phone || '').replace(/\D/g, '');
  if (!digits) return '';
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  const upiLine = params.upiId ? `\nUPI ID: ${params.upiId}` : '';
  const text =
    `Namaste ${params.tenantName},\n` +
    `Friendly rent reminder from ${params.propertyName}.\n` +
    `Invoice: ${params.invoiceNumber} (${params.periodLabel})\n` +
    `Balance Due: ${formatINR(params.balanceDue)}\n` +
    `Due Date: ${formatDateIN(params.dueDate)}${upiLine}\n` +
    `Please share the UTR reference once paid. Thank you!`;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`;
}
