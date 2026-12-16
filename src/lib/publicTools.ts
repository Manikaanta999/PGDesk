export interface ElectricityMeterInput {
  mode: 'SUBMETER' | 'UNITS' | 'TOTAL_BILL';
  previousReading: number;
  currentReading: number;
  directUnits: number;
  ratePerUnit: number;
  directBillAmount: number;
  commonCharges: number;
  splitMode: 'EQUAL' | 'PRORATA_DAYS';
  entries: Array<{
    id: string;
    name: string;
    daysStayed: number;
  }>;
}

export interface ElectricitySplitRow {
  id: string;
  name: string;
  daysStayed: number;
  sharePercent: number;
  amount: number;
}

export interface ElectricitySplitResult {
  unitsConsumed: number;
  meterCharge: number;
  commonCharges: number;
  totalBill: number;
  rows: ElectricitySplitRow[];
  shareText: string;
}

export function calculateElectricitySplit(input: ElectricityMeterInput): ElectricitySplitResult {
  const safeRate = Math.max(0, Number(input.ratePerUnit) || 0);
  const commonCharges = Math.max(0, Number(input.commonCharges) || 0);

  let unitsConsumed = 0;
  let meterCharge = 0;

  if (input.mode === 'SUBMETER') {
    unitsConsumed = Math.max(0, (Number(input.currentReading) || 0) - (Number(input.previousReading) || 0));
    meterCharge = Math.round(unitsConsumed * safeRate * 100) / 100;
  } else if (input.mode === 'UNITS') {
    unitsConsumed = Math.max(0, Number(input.directUnits) || 0);
    meterCharge = Math.round(unitsConsumed * safeRate * 100) / 100;
  } else {
    meterCharge = Math.max(0, Number(input.directBillAmount) || 0);
    unitsConsumed = safeRate > 0 ? Math.round((meterCharge / safeRate) * 100) / 100 : 0;
  }

  const totalBill = Math.round((meterCharge + commonCharges) * 100) / 100;
  const validEntries = input.entries.length > 0 ? input.entries : [{ id: '1', name: 'Resident 1', daysStayed: 30 }];

  const totalWeight =
    input.splitMode === 'EQUAL'
      ? validEntries.length
      : validEntries.reduce((sum, item) => sum + Math.max(0, Number(item.daysStayed) || 0), 0);

  let allocatedSoFar = 0;
  const rows: ElectricitySplitRow[] = validEntries.map((item, idx) => {
    const weight = input.splitMode === 'EQUAL' ? 1 : Math.max(0, Number(item.daysStayed) || 0);
    const ratio = totalWeight > 0 ? weight / totalWeight : 0;
    const isLast = idx === validEntries.length - 1;
    const rawAmount = totalWeight > 0 ? Math.round(totalBill * ratio * 100) / 100 : 0;
    const amount = isLast && totalWeight > 0
      ? Math.max(0, Math.round((totalBill - allocatedSoFar) * 100) / 100)
      : rawAmount;
    allocatedSoFar = Math.round((allocatedSoFar + amount) * 100) / 100;

    return {
      id: item.id,
      name: item.name.trim() || `Resident ${idx + 1}`,
      daysStayed: Math.max(0, Number(item.daysStayed) || 0),
      sharePercent: Math.round(ratio * 1000) / 10,
      amount,
    };
  });

  const shareLines = [
    `*Hostel Electricity Bill Breakdown*`,
    input.mode !== 'TOTAL_BILL' ? `Units: ${unitsConsumed} × ₹${safeRate}/unit = ₹${meterCharge}` : `Room EB Bill: ₹${meterCharge}`,
    commonCharges > 0 ? `Common Charges: ₹${commonCharges}` : '',
    `*Total Payable: ₹${totalBill}* (${input.splitMode === 'EQUAL' ? 'Equal Split' : 'Pro-rata Days Split'})`,
    '',
    ...rows.map(
      (row) =>
        `• ${row.name}${input.splitMode === 'PRORATA_DAYS' ? ` (${row.daysStayed}d)` : ''}: ₹${row.amount.toFixed(0)}`
    ),
    '',
    'Calculated with PGMantra Free Hostel Tools — https://pgmantra.in/tools/electricity-bill-splitter',
  ].filter((line) => line !== '');

  return {
    unitsConsumed,
    meterCharge,
    commonCharges,
    totalBill,
    rows,
    shareText: shareLines.join('\n'),
  };
}

export type ReminderTone = 'POLITE_UPCOMING' | 'DUE_TODAY' | 'OVERDUE_FOLLOWUP';
export type ReminderLanguage = 'ENGLISH' | 'TELUGU' | 'TENGLISH';

export interface RentReminderInput {
  hostelName: string;
  residentName: string;
  roomBed: string;
  rentAmount: number;
  dueDate: string;
  tone: ReminderTone;
  language: ReminderLanguage;
  upiNote: string;
}

export function generateWhatsAppRentReminder(input: RentReminderInput): string {
  const hostel = input.hostelName.trim() || 'Our Hostel';
  const resident = input.residentName.trim() || 'Resident';
  const room = input.roomBed.trim() || 'your room';
  const amount = Math.max(0, Math.round(Number(input.rentAmount) || 0));
  const amountFormatted = amount.toLocaleString('en-IN');
  const dueDate = input.dueDate.trim() || 'the due date';
  const upi = input.upiNote.trim();
  const upiLineEn = upi ? `\nPayment Details / UPI: ${upi}` : '';
  const upiLineTe = upi ? `\nచెల్లింపు వివరాలు / UPI: ${upi}` : '';

  if (input.language === 'TELUGU') {
    if (input.tone === 'POLITE_UPCOMING') {
      return `నమస్కారం ${resident} గారు,\n${hostel} (${room}) నుండి తెలియజేస్తున్నాము. మీ నెలవారీ హాస్టల్ అద్దె ₹${amountFormatted} చెల్లించడానికి చివరి తేదీ ${dueDate}.${upiLineTe}\nచెల్లించిన తర్వాత దయచేసి స్క్రీన్‌షాట్ పంపగలరు. ధన్యవాదాలు!`;
    }
    if (input.tone === 'DUE_TODAY') {
      return `నమస్కారం ${resident} గారు,\nఈరోజు (${dueDate}) మీ ${hostel} (${room}) నెలవారీ అద్దె ₹${amountFormatted} చెల్లించాల్సిన చివరి రోజు.${upiLineTe}\nదయచేసి ఈరోజే చెల్లించి రశీదు / స్క్రీన్‌షాట్ షేర్ చేయగలరు.`;
    }
    return `నమస్కారం ${resident} గారు,\nమీ ${hostel} (${room}) అద్దె ₹${amountFormatted} (${dueDate} తేదీన చెల్లించాల్సినది) ఇంకా పెండింగ్‌లో ఉంది.${upiLineTe}\nదయచేసి వెంటనే చెల్లించి నిర్ధారించగలరు. సహకరించినందుకు ధన్యవాదాలు.`;
  }

  if (input.language === 'TENGLISH') {
    if (input.tone === 'POLITE_UPCOMING') {
      return `Hi ${resident}, ${hostel} (${room}) nundi gentle reminder. Mee monthly hostel rent ₹${amountFormatted} due date ${dueDate}.${upiLineEn}\nPay chesina tarvata screenshot pampandi. Thank you!`;
    }
    if (input.tone === 'DUE_TODAY') {
      return `Hi ${resident}, today (${dueDate}) mee ${hostel} (${room}) rent ₹${amountFormatted} due day.${upiLineEn}\nDayachesi eeroje pay chesi UPI screenshot share cheyandi.`;
    }
    return `Hi ${resident}, mee ${hostel} (${room}) rent ₹${amountFormatted} (${dueDate} ki pay cheyalsinadi) inka pending lo undi.${upiLineEn}\nDayachesi twaraga clear chesi update ivvandi.`;
  }

  if (input.tone === 'POLITE_UPCOMING') {
    return `Hello ${resident},\nThis is a friendly reminder from ${hostel} (${room}) that your monthly rent of ₹${amountFormatted} is due on ${dueDate}.${upiLineEn}\nPlease share a screenshot once paid. Thank you!`;
  }
  if (input.tone === 'DUE_TODAY') {
    return `Hello ${resident},\nYour monthly rent of ₹${amountFormatted} for ${hostel} (${room}) is due today (${dueDate}).${upiLineEn}\nKindly complete the payment today and share confirmation.`;
  }
  return `Hello ${resident},\nYour hostel rent of ₹${amountFormatted} for ${hostel} (${room}), due on ${dueDate}, is currently overdue.${upiLineEn}\nKindly clear the pending balance at the earliest and share the payment screenshot.`;
}

export interface RoommateExpenseItem {
  id: string;
  description: string;
  paidById: string;
  amount: number;
}

export interface RoommateMember {
  id: string;
  name: string;
}

export interface RoommateSettlementTransfer {
  fromName: string;
  toName: string;
  amount: number;
}

export interface RoommateBalanceSummary {
  id: string;
  name: string;
  paidTotal: number;
  netBalance: number;
}

export interface RoommateSplitResult {
  totalSpend: number;
  perPersonShare: number;
  balances: RoommateBalanceSummary[];
  transfers: RoommateSettlementTransfer[];
  shareText: string;
}

export function calculateRoommateExpenseSplit(
  members: readonly RoommateMember[],
  expenses: readonly RoommateExpenseItem[]
): RoommateSplitResult {
  const cleanMembers =
    members.length > 0
      ? members.map((member, idx) => ({
          id: member.id,
          name: member.name.trim() || `Roommate ${idx + 1}`,
        }))
      : [{ id: 'm1', name: 'Roommate 1' }];

  const memberIds = new Set(cleanMembers.map((m) => m.id));
  const fallbackPayerId = cleanMembers[0].id;

  const paidByMember = new Map<string, number>();
  for (const member of cleanMembers) {
    paidByMember.set(member.id, 0);
  }

  let totalSpend = 0;
  for (const expense of expenses) {
    const amount = Math.max(0, Number(expense.amount) || 0);
    if (amount <= 0) continue;
    totalSpend += amount;
    const payer = memberIds.has(expense.paidById) ? expense.paidById : fallbackPayerId;
    paidByMember.set(payer, (paidByMember.get(payer) ?? 0) + amount);
  }

  totalSpend = Math.round(totalSpend * 100) / 100;
  const perPersonShare = Math.round((totalSpend / cleanMembers.length) * 100) / 100;

  const balances: RoommateBalanceSummary[] = cleanMembers.map((member) => {
    const paidTotal = Math.round((paidByMember.get(member.id) ?? 0) * 100) / 100;
    const netBalance = Math.round((paidTotal - perPersonShare) * 100) / 100;
    return {
      id: member.id,
      name: member.name,
      paidTotal,
      netBalance,
    };
  });

  const debtors = balances
    .filter((b) => b.netBalance < -0.01)
    .map((b) => ({ name: b.name, remaining: Math.round(-b.netBalance * 100) / 100 }))
    .sort((a, b) => b.remaining - a.remaining);

  const creditors = balances
    .filter((b) => b.netBalance > 0.01)
    .map((b) => ({ name: b.name, remaining: Math.round(b.netBalance * 100) / 100 }))
    .sort((a, b) => b.remaining - a.remaining);

  const transfers: RoommateSettlementTransfer[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const settleAmount = Math.round(Math.min(debtor.remaining, creditor.remaining) * 100) / 100;
    if (settleAmount > 0.01) {
      transfers.push({
        fromName: debtor.name,
        toName: creditor.name,
        amount: settleAmount,
      });
    }
    debtor.remaining = Math.round((debtor.remaining - settleAmount) * 100) / 100;
    creditor.remaining = Math.round((creditor.remaining - settleAmount) * 100) / 100;
    if (debtor.remaining <= 0.01) i += 1;
    if (creditor.remaining <= 0.01) j += 1;
  }

  const shareLines = [
    `*Roommate Expense Settlement*`,
    `Total Group Spend: ₹${totalSpend.toFixed(0)} (₹${perPersonShare.toFixed(0)}/person across ${cleanMembers.length})`,
    '',
    transfers.length > 0 ? '*Who Pays Whom:*' : 'All balances are already settled!',
    ...transfers.map((t) => `• ${t.fromName} pays ${t.toName}: ₹${t.amount.toFixed(0)}`),
    '',
    'Calculated with PGMantra Roommate Splitter — https://pgmantra.in/tools/roommate-expense-splitter',
  ];

  return {
    totalSpend,
    perPersonShare,
    balances,
    transfers,
    shareText: shareLines.join('\n'),
  };
}

export function buildWhatsAppShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
