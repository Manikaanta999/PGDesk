export interface RenderedEmailTemplate {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(value: string): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return char;
    }
  });
}

function sanitizeActionUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function resolvePublicAppOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.APP_URL?.trim() || env.APP_BASE_URL?.trim() || '';
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

function buildBrandedShell(params: {
  subject: string;
  preheader: string;
  badge?: string;
  heading: string;
  intro: string;
  highlightCode?: string;
  details?: Array<{ label: string; value: string }>;
  paragraphs?: string[];
  actionLabel?: string;
  actionUrl?: string;
  footerNote?: string;
}): RenderedEmailTemplate {
  const safeUrl = sanitizeActionUrl(params.actionUrl);
  const safeDetails = (params.details ?? []).filter((d) => d.value.trim().length > 0);
  const paragraphs = (params.paragraphs ?? []).filter((p) => p.trim().length > 0);

  const textParts: string[] = [
    `PGMantra — ${params.heading}`,
    '',
    params.intro,
  ];
  if (params.highlightCode) {
    textParts.push('', `Verification Code: ${params.highlightCode}`);
  }
  if (safeDetails.length > 0) {
    textParts.push('');
    for (const item of safeDetails) {
      textParts.push(`${item.label}: ${item.value}`);
    }
  }
  for (const p of paragraphs) {
    textParts.push('', p);
  }
  if (safeUrl && params.actionLabel) {
    textParts.push('', `${params.actionLabel}: ${safeUrl}`);
  }
  if (params.footerNote) {
    textParts.push('', params.footerNote);
  }
  textParts.push('', '— Team PGMantra');

  const detailsHtml =
    safeDetails.length > 0
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:18px 0;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;">${safeDetails
          .map(
            (item) =>
              `<tr><td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#475569;width:40%;">${escapeHtml(
                item.label
              )}</td><td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(
                item.value
              )}</td></tr>`
          )
          .join('')}</table>`
      : '';

  const otpHtml = params.highlightCode
    ? `<div style="margin:22px 0;padding:18px 20px;border:1px dashed #10b981;border-radius:12px;background:#ecfdf5;text-align:center;"><span style="display:inline-block;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:6px;color:#065f46;">${escapeHtml(
        params.highlightCode
      )}</span></div>`
    : '';

  const buttonHtml =
    safeUrl && params.actionLabel
      ? `<div style="margin:24px 0;"><a href="${escapeHtml(
          safeUrl
        )}" style="display:inline-block;background:#065f46;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 22px;border-radius:10px;">${escapeHtml(
          params.actionLabel
        )}</a></div>`
      : '';

  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>',
    '<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">',
    `<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(params.preheader)}</span>`,
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;background:#f1f5f9;">',
    '<tr><td align="center">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">',
    '<tr><td style="background:#065f46;padding:18px 24px;color:#ffffff;">',
    '<div style="font-size:18px;font-weight:700;letter-spacing:-0.01em;">PGMantra</div>',
    '<div style="font-size:12px;color:#a7f3d0;margin-top:2px;">Hostel &amp; PG Management Platform</div>',
    '</td></tr>',
    '<tr><td style="padding:26px 24px;">',
    params.badge
      ? `<div style="display:inline-block;margin-bottom:12px;padding:4px 10px;border-radius:999px;background:#ecfdf5;color:#065f46;font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;">${escapeHtml(
          params.badge
        )}</div>`
      : '',
    `<h1 style="margin:0 0 10px;font-size:20px;line-height:1.3;color:#0f172a;">${escapeHtml(
      params.heading
    )}</h1>`,
    `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(
      params.intro
    )}</p>`,
    otpHtml,
    detailsHtml,
    ...paragraphs.map(
      (p) =>
        `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(
          p
        )}</p>`
    ),
    buttonHtml,
    params.footerNote
      ? `<p style="margin:18px 0 0;padding-top:14px;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.5;color:#64748b;">${escapeHtml(
          params.footerNote
        )}</p>`
      : '',
    '</td></tr>',
    '<tr><td style="background:#f8fafc;padding:14px 24px;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">',
    'This is an automated service message from PGMantra. Do not share verification codes or invitation links with anyone.',
    '</td></tr>',
    '</table>',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');

  return {
    subject: params.subject,
    text: textParts.join('\n'),
    html,
  };
}

export const emailTemplates = {
  // 1. Account verification OTP
  accountVerificationOtp(input: {
    code: string;
    expiresMinutes?: number;
    recipientName?: string;
  }): RenderedEmailTemplate {
    const mins = input.expiresMinutes ?? 15;
    const greeting = input.recipientName ? `Hello ${input.recipientName}, ` : '';
    return buildBrandedShell({
      subject: 'Your PGMantra verification code',
      preheader: `Use ${input.code} to verify your PGMantra email address.`,
      badge: 'Account Verification',
      heading: 'Verify your PGMantra email',
      intro: `${greeting}enter the 6-digit verification code below to verify your email address and activate sign-in.`,
      highlightCode: input.code,
      details: [{ label: 'Valid for', value: `${mins} minutes (single use)` }],
      footerNote: 'If you did not try to verify an account, you can safely ignore this email.',
    });
  },

  // 2. Password reset OTP
  passwordResetOtp(input: {
    code: string;
    expiresMinutes?: number;
    recipientName?: string;
  }): RenderedEmailTemplate {
    const mins = input.expiresMinutes ?? 15;
    const greeting = input.recipientName ? `Hello ${input.recipientName}, ` : '';
    return buildBrandedShell({
      subject: 'Reset your PGMantra password',
      preheader: `Password reset verification code: ${input.code}`,
      badge: 'Password Recovery',
      heading: 'Password reset verification code',
      intro: `${greeting}use the 6-digit code below to reset your PGMantra password. All active sessions will be signed out once reset completes.`,
      highlightCode: input.code,
      details: [{ label: 'Expires in', value: `${mins} minutes` }],
      footerNote:
        'If you did not request a password reset, please sign in and review your Account & Security settings.',
    });
  },

  // 3. Login security notification
  loginSecurityNotification(input: {
    recipientName: string;
    method: 'PASSWORD' | 'GOOGLE' | 'OTP';
    occurredAt: string;
    ipAddress?: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: 'New sign-in to your PGMantra account',
      preheader: `Sign-in detected via ${input.method} at ${input.occurredAt}`,
      badge: 'Security Notice',
      heading: 'New account sign-in recorded',
      intro: `Hello ${input.recipientName}, your PGMantra account was signed into.`,
      details: [
        { label: 'Method', value: input.method },
        { label: 'Time (IST)', value: input.occurredAt },
        ...(input.ipAddress ? [{ label: 'Network IP', value: input.ipAddress }] : []),
      ],
      footerNote:
        'If this was not you, change your password immediately and click Log Out All Devices in Account & Security.',
    });
  },

  // 4. Email change verification
  emailChangeVerification(input: {
    code: string;
    newEmail: string;
    expiresMinutes?: number;
  }): RenderedEmailTemplate {
    const mins = input.expiresMinutes ?? 15;
    return buildBrandedShell({
      subject: 'Confirm your new PGMantra email address',
      preheader: `Confirm ${input.newEmail} with code ${input.code}`,
      badge: 'Email Verification',
      heading: 'Confirm your new login email',
      intro: `Enter the 6-digit verification code below in your Account & Security settings to confirm ${input.newEmail}.`,
      highlightCode: input.code,
      details: [
        { label: 'New email', value: input.newEmail },
        { label: 'Expires in', value: `${mins} minutes` },
      ],
      footerNote: 'If you did not request this email change, ignore this message and review your account security.',
    });
  },

  // 5. Owner invitation
  ownerInvitation(input: {
    name: string;
    organizationName?: string;
    url: string;
    expiresHours?: number;
  }): RenderedEmailTemplate {
    const hrs = input.expiresHours ?? 24;
    return buildBrandedShell({
      subject: `You're invited to activate ${input.organizationName || 'your hostel'} on PGMantra`,
      preheader: 'Activate your PGMantra hostel owner workspace.',
      badge: 'Owner Invitation',
      heading: 'Activate your PGMantra hostel workspace',
      intro: `Hello ${input.name.trim()}, you have been invited as an Organization Owner${
        input.organizationName ? ` for ${input.organizationName.trim()}` : ''
      }.`,
      details: [
        ...(input.organizationName ? [{ label: 'Hostel / Org', value: input.organizationName.trim() }] : []),
        { label: 'Role', value: 'Organization Owner' },
        { label: 'Link validity', value: `${hrs} hours (single use)` },
      ],
      paragraphs: [
        'Click the activation button below to set your password and sign in to your dashboard.',
      ],
      actionLabel: 'Activate Owner Account',
      actionUrl: input.url,
      footerNote: 'For security, this link expires after 24 hours and can only be accepted once.',
    });
  },

  // 6. Manager invitation
  managerInvitation(input: {
    name: string;
    organizationName?: string;
    url: string;
    expiresHours?: number;
  }): RenderedEmailTemplate {
    const hrs = input.expiresHours ?? 24;
    return buildBrandedShell({
      subject: 'Your PGMantra manager invitation',
      preheader: 'Accept your PGMantra hostel manager invitation.',
      badge: 'Staff Invitation',
      heading: 'Join your hostel team on PGMantra',
      intro: `Hello ${input.name.trim()}, your hostel owner has invited you to join PGMantra as a Property Manager${
        input.organizationName ? ` at ${input.organizationName.trim()}` : ''
      }.`,
      details: [
        ...(input.organizationName ? [{ label: 'Organization', value: input.organizationName.trim() }] : []),
        { label: 'Role', value: 'Manager' },
        { label: 'Link validity', value: `${hrs} hours (single use)` },
      ],
      actionLabel: 'Accept Manager Invitation',
      actionUrl: input.url,
      footerNote: 'This single-use link expires in 24 hours.',
    });
  },

  // 7. Student invitation
  studentInvitation(input: {
    name: string;
    organizationName?: string;
    propertyName?: string;
    roomLabel?: string;
    url: string;
    expiresHours?: number;
  }): RenderedEmailTemplate {
    const hrs = input.expiresHours ?? 24;
    return buildBrandedShell({
      subject: `Your PGMantra resident portal invitation${input.propertyName ? ` — ${input.propertyName}` : ''}`,
      preheader: 'Activate your PGMantra resident portal account.',
      badge: 'Resident Portal Invite',
      heading: 'Activate your PGMantra Resident Portal',
      intro: `Hello ${input.name.trim()}, your hostel has invited you to access your Resident Portal for rent invoices, receipts, notices, and complaints.`,
      details: [
        ...(input.propertyName ? [{ label: 'Hostel', value: input.propertyName }] : []),
        ...(input.roomLabel ? [{ label: 'Room / Bed', value: input.roomLabel }] : []),
        { label: 'Link validity', value: `${hrs} hours (single use)` },
      ],
      actionLabel: 'Activate Resident Account',
      actionUrl: input.url,
      footerNote: 'If you did not expect this invitation from your hostel, please contact your warden.',
    });
  },

  // 8. Tenant admission confirmation
  tenantAdmissionConfirmation(input: {
    tenantName: string;
    propertyName: string;
    roomLabel?: string;
    joinDate: string;
    monthlyRent?: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `Admission confirmed at ${input.propertyName}`,
      preheader: `Welcome to ${input.propertyName}. Your room admission is recorded.`,
      badge: 'Admission Confirmed',
      heading: 'Hostel admission recorded',
      intro: `Hello ${input.tenantName}, your resident admission at ${input.propertyName} has been confirmed.`,
      details: [
        { label: 'Hostel', value: input.propertyName },
        ...(input.roomLabel ? [{ label: 'Room / Bed', value: input.roomLabel }] : []),
        { label: 'Move-in date', value: input.joinDate },
        ...(input.monthlyRent ? [{ label: 'Monthly rent', value: input.monthlyRent }] : []),
      ],
    });
  },

  // 9. Tenant welcome email
  tenantWelcomeEmail(input: {
    tenantName: string;
    propertyName: string;
    portalUrl: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `Welcome to ${input.propertyName} on PGMantra`,
      preheader: 'Your PGMantra Resident Portal account is now active.',
      badge: 'Welcome',
      heading: 'Your resident portal is active',
      intro: `Hello ${input.tenantName}, welcome to ${input.propertyName}! You can now view rent dues, download receipts, submit UPI payment proofs, and raise maintenance requests online.`,
      actionLabel: 'Open Resident Portal',
      actionUrl: input.portalUrl,
    });
  },

  // 10. Rent payment receipt
  rentPaymentReceipt(input: {
    tenantName?: string;
    propertyName: string;
    invoiceNumber: string;
    receiptNumber: string;
    amountPaid: string;
    paidDate: string;
    paymentMethod?: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `Rent payment receipt ${input.receiptNumber} — ${input.propertyName}`,
      preheader: `Payment of ${input.amountPaid} received for ${input.invoiceNumber}.`,
      badge: 'Payment Receipt',
      heading: 'Rent payment confirmed',
      intro: `${input.tenantName ? `Hello ${input.tenantName}, your ` : 'Your '}rent payment has been recorded and verified by ${input.propertyName}.`,
      details: [
        { label: 'Receipt No.', value: input.receiptNumber },
        { label: 'Invoice No.', value: input.invoiceNumber },
        { label: 'Amount Paid', value: input.amountPaid },
        { label: 'Date', value: input.paidDate },
        ...(input.paymentMethod ? [{ label: 'Payment Method', value: input.paymentMethod }] : []),
      ],
    });
  },

  // 11. Rent reminder
  rentReminder(input: {
    propertyName: string;
    invoiceNumber: string;
    amountDue: string;
    dueDate: string;
    reminderKind: 'BEFORE_DUE' | 'OVERDUE';
    portalUrl?: string;
  }): RenderedEmailTemplate {
    const overdue = input.reminderKind === 'OVERDUE';
    return buildBrandedShell({
      subject: overdue
        ? `Overdue rent reminder — ${input.invoiceNumber}`
        : `Upcoming rent reminder — ${input.invoiceNumber}`,
      preheader: `Balance due ${input.amountDue} for invoice ${input.invoiceNumber}.`,
      badge: overdue ? 'Overdue Rent Notice' : 'Rent Due Reminder',
      heading: overdue ? 'Overdue rent reminder' : 'Upcoming rent due reminder',
      intro: `This is a friendly reminder from ${input.propertyName} regarding your rent invoice ${input.invoiceNumber}.`,
      details: [
        { label: 'Hostel', value: input.propertyName },
        { label: 'Invoice', value: input.invoiceNumber },
        { label: 'Balance Due', value: input.amountDue },
        { label: 'Due Date', value: input.dueDate },
      ],
      ...(input.portalUrl ? { actionLabel: 'View Invoice in Portal', actionUrl: input.portalUrl } : {}),
    });
  },

  // 12. Complaint acknowledgement
  complaintAcknowledgement(input: {
    tenantName?: string;
    propertyName: string;
    complaintTitle: string;
    ticketId: string | number;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `Complaint #${input.ticketId} received — ${input.propertyName}`,
      preheader: `We have logged your complaint: ${input.complaintTitle}`,
      badge: 'Complaint Logged',
      heading: 'Maintenance / complaint request received',
      intro: `${input.tenantName ? `Hello ${input.tenantName}, your ` : 'Your '}complaint has been logged with the management team at ${input.propertyName}.`,
      details: [
        { label: 'Ticket ID', value: `#${input.ticketId}` },
        { label: 'Subject', value: input.complaintTitle },
        { label: 'Status', value: 'OPEN' },
      ],
    });
  },

  // 13. Complaint status update
  complaintStatusUpdate(input: {
    tenantName?: string;
    propertyName: string;
    complaintTitle: string;
    status: string;
    note?: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `Complaint status updated to ${input.status} — ${input.propertyName}`,
      preheader: `${input.complaintTitle} is now ${input.status}.`,
      badge: 'Complaint Update',
      heading: 'Your complaint status was updated',
      intro: `${input.tenantName ? `Hello ${input.tenantName}, an ` : 'An '}update was posted for your request at ${input.propertyName}.`,
      details: [
        { label: 'Subject', value: input.complaintTitle },
        { label: 'New Status', value: input.status },
      ],
      ...(input.note ? { paragraphs: [`Note: ${input.note}`] } : {}),
    });
  },

  // 14. Subscription payment receipt
  subscriptionPaymentReceipt(input: {
    organizationName: string;
    invoiceNumber: string;
    amountRupees: string;
    paidDate: string;
    billingPeriod: string;
    billingUrl?: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `PGMantra subscription receipt ${input.invoiceNumber}`,
      preheader: `Subscription payment of ${input.amountRupees} confirmed.`,
      badge: 'Subscription Receipt',
      heading: 'Subscription payment confirmed',
      intro: `Thank you! Payment for ${input.organizationName}'s PGMantra subscription has been verified and activated.`,
      details: [
        { label: 'Organization', value: input.organizationName },
        { label: 'Invoice No.', value: input.invoiceNumber },
        { label: 'Amount Paid', value: input.amountRupees },
        { label: 'Billing Period', value: input.billingPeriod },
        { label: 'Paid On', value: input.paidDate },
      ],
      ...(input.billingUrl ? { actionLabel: 'View Subscription Billing', actionUrl: input.billingUrl } : {}),
    });
  },

  // 15. Subscription payment failure
  subscriptionPaymentFailure(input: {
    organizationName: string;
    invoiceNumber: string;
    amountRupees: string;
    reason: string;
    billingUrl: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `Action needed: Subscription payment failed (${input.invoiceNumber})`,
      preheader: `Payment for ${input.invoiceNumber} could not be completed.`,
      badge: 'Payment Failed',
      heading: 'Subscription payment could not be completed',
      intro: `We were unable to verify the subscription payment for ${input.organizationName}.`,
      details: [
        { label: 'Invoice No.', value: input.invoiceNumber },
        { label: 'Amount Due', value: input.amountRupees },
        { label: 'Reason', value: input.reason },
      ],
      actionLabel: 'Retry Subscription Payment',
      actionUrl: input.billingUrl,
    });
  },

  // 16. Subscription renewal reminder
  subscriptionRenewalReminder(input: {
    organizationName: string;
    expiresAt: string;
    daysLeft: number;
    billingUrl: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `PGMantra subscription renewal reminder (${input.daysLeft} days remaining)`,
      preheader: `Renew ${input.organizationName} before ${input.expiresAt} to keep automation uninterrupted.`,
      badge: 'Renewal Reminder',
      heading: 'Subscription renewal approaching',
      intro: `Your PGMantra subscription for ${input.organizationName} ends on ${input.expiresAt}. Renew early to avoid interruption to rent reminders and portals.`,
      details: [
        { label: 'Organization', value: input.organizationName },
        { label: 'Current term ends', value: input.expiresAt },
      ],
      actionLabel: 'Open Subscription Billing',
      actionUrl: input.billingUrl,
    });
  },

  // 17. Subscription expiry
  subscriptionExpiry(input: {
    organizationName: string;
    expiredAt: string;
    billingUrl: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `PGMantra subscription expired — ${input.organizationName}`,
      preheader: 'Renew your PGMantra subscription to restore full workspace features.',
      badge: 'Subscription Expired',
      heading: 'Your subscription period has ended',
      intro: `The subscription or grace period for ${input.organizationName} expired on ${input.expiredAt}. Automated billing and reminder workflows are paused until renewed.`,
      actionLabel: 'Renew Subscription Now',
      actionUrl: input.billingUrl,
    });
  },

  // 18. Password change security alert
  passwordChangeSecurityAlert(input: {
    recipientName: string;
    changedAt: string;
    actionLabelText?: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: 'Security alert: Your PGMantra password was updated',
      preheader: 'Your PGMantra account password was changed.',
      badge: 'Security Alert',
      heading: input.actionLabelText || 'Your account password was changed',
      intro: `Hello ${input.recipientName}, the password for your PGMantra account was recently updated and other active sessions were signed out.`,
      details: [{ label: 'Updated at (IST)', value: input.changedAt }],
      footerNote:
        'If you did not make or authorize this change, reset your password immediately or contact PGMantra support.',
    });
  },

  // 19. UPI/GSTIN change security alert
  payoutSettingsSecurityAlert(input: {
    organizationName: string;
    changedFields: string[];
    changedAt: string;
    actorName: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `Security alert: Hostel payout or tax settings updated (${input.organizationName})`,
      preheader: `Sensitive organization settings updated for ${input.organizationName}.`,
      badge: 'Security Alert',
      heading: 'Hostel payout or compliance settings updated',
      intro: `Sensitive configuration fields for ${input.organizationName} were updated.`,
      details: [
        { label: 'Organization', value: input.organizationName },
        { label: 'Changed fields', value: input.changedFields.join(', ') || 'Organization settings' },
        { label: 'Updated by', value: input.actorName },
        { label: 'Updated at (IST)', value: input.changedAt },
      ],
      footerNote:
        'If this change was unauthorized, sign in immediately, restore your UPI ID / GSTIN, and revoke active sessions.',
    });
  },

  // 20. Demo request confirmation
  demoRequestConfirmation(input: {
    contactName: string;
    hostelName: string;
    city: string;
    bedCount: number;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `We received your PGMantra demo request for ${input.hostelName}`,
      preheader: 'Thank you for requesting a PGMantra onboarding walkthrough.',
      badge: 'Demo Request Received',
      heading: 'Thank you for contacting PGMantra',
      intro: `Hello ${input.contactName}, we received your onboarding request for ${input.hostelName} (${input.city}). Our onboarding team will reach out shortly using your preferred contact method.`,
      details: [
        { label: 'Hostel / PG', value: input.hostelName },
        { label: 'City', value: input.city },
        ...(input.bedCount > 0 ? [{ label: 'Estimated Beds', value: String(input.bedCount) }] : []),
      ],
      footerNote: 'You do not need to submit another request—we have queued yours for our team.',
    });
  },

  // 21. Admin new-lead notification
  adminNewLeadNotification(input: {
    hostelName: string;
    contactName: string;
    email?: string;
    phone: string;
    city: string;
    bedCount: number;
    contactPreference: string;
    managementMethod?: string;
    message?: string;
    adminUrl: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: `New PGMantra Lead: ${input.hostelName} (${input.city})`,
      preheader: `${input.contactName} requested a demo for ${input.hostelName}.`,
      badge: 'New CRM Lead',
      heading: 'New hostel demo request submitted',
      intro: 'A prospective hostel owner submitted the public demo request form.',
      details: [
        { label: 'Hostel Name', value: input.hostelName },
        { label: 'Contact Name', value: input.contactName },
        { label: 'Phone', value: input.phone },
        ...(input.email ? [{ label: 'Email', value: input.email }] : []),
        { label: 'City', value: input.city },
        { label: 'Estimated Beds', value: String(input.bedCount) },
        { label: 'Preferred Contact', value: input.contactPreference },
        ...(input.managementMethod ? [{ label: 'Current Method', value: input.managementMethod }] : []),
      ],
      ...(input.message ? { paragraphs: [`Message: ${input.message}`] } : {}),
      actionLabel: 'Open Leads CRM',
      actionUrl: input.adminUrl,
    });
  },

  // 22. Generic / Support notification
  supportNotification(input: {
    subject: string;
    heading: string;
    intro: string;
    details?: Array<{ label: string; value: string }>;
    bodyLines?: string[];
    actionLabel?: string;
    actionUrl?: string;
  }): RenderedEmailTemplate {
    return buildBrandedShell({
      subject: input.subject,
      preheader: input.intro,
      badge: 'PGMantra Notice',
      heading: input.heading,
      intro: input.intro,
      details: input.details,
      paragraphs: input.bodyLines,
      actionLabel: input.actionLabel,
      actionUrl: input.actionUrl,
    });
  },

  // 23. Account deletion confirmation OTP (Owners & Tenants)
  accountDeletionOtp(input: {
    recipientName: string;
    email: string;
    role: string;
    code: string;
    expiresMinutes?: number;
  }): RenderedEmailTemplate {
    const mins = input.expiresMinutes ?? 15;
    const roleLabel = input.role === 'OWNER' ? 'Hostel Owner' : input.role === 'MANAGER' ? 'Manager' : 'Tenant';
    return buildBrandedShell({
      subject: 'Confirm permanent deletion of your PGMantra account',
      preheader: `Use verification code ${input.code} to permanently delete your PGMantra account.`,
      badge: 'Account Deletion Verification',
      heading: 'Confirm account deletion',
      intro: `Hello ${input.recipientName}, we received a request to permanently delete your ${roleLabel} account (${input.email}).`,
      highlightCode: input.code,
      details: [
        { label: 'Account email', value: input.email },
        { label: 'Account type', value: roleLabel },
        { label: 'Code valid for', value: `${mins} minutes` },
      ],
      paragraphs: [
        input.role === 'OWNER'
          ? 'Once confirmed, your login will be removed and your public hostel listings will be taken offline unless another active owner manages the organization.'
          : 'Once confirmed, your portal login and personal contact details will be removed immediately from PGMantra.',
      ],
      footerNote:
        'If you did not request account deletion, ignore this email and secure your account by changing your password immediately.',
    });
  },

  // 24. Hostel directory handover & owner activation email
  hostelHandoverActivation(input: {
    ownerName: string;
    hostelName: string;
    locality: string;
    city: string;
    accountTier: 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';
    acceptUrl: string;
  }): RenderedEmailTemplate {
    const modeLabel =
      input.accountTier === 'LISTING_ONLY'
        ? 'Free Public Listing (Instagram/YouTube, Contact & 0–9 / 10+ Beds)'
        : 'Listing + Full Software (Automated WhatsApp Alerts, Visual Bed-Map & Billing — 30-Day Free Trial)';
    return buildBrandedShell({
      subject: `Claim & activate ${input.hostelName} on PGMantra`,
      preheader: `Take control of ${input.hostelName} in ${input.locality}, ${input.city}.`,
      badge: 'Hostel Handover & Activation',
      heading: `Activate your control for ${input.hostelName}`,
      intro: `Hello ${input.ownerName}, your hostel reference profile for ${input.hostelName} (${input.locality}, ${input.city}) is ready for handover.`,
      details: [
        { label: 'Hostel', value: `${input.hostelName}, ${input.locality}` },
        { label: 'Access mode', value: modeLabel },
      ],
      paragraphs: [
        'Use the activation button below to set your password and take full ownership of this listing. Once logged in, please review and set your verified mobile number, Instagram/Facebook/YouTube pages, room tariffs, amenities, and vacant bed count so students see official owner-verified details.',
      ],
      actionLabel: 'Activate & Take Control',
      actionUrl: input.acceptUrl,
      footerNote: 'Activation link expires in 24 hours. Contact PGMantra support if you need a fresh link.',
    });
  },
};
