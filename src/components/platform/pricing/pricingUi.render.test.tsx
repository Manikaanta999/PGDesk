import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthContext, type AuthContextValue } from '../../../context/AuthContext.tsx';
import { ToastProvider } from '../../../context/ToastContext.tsx';
import { PlatformAdminPage } from '../../../pages/PlatformAdminPage.tsx';
import type {
  PricingPreviewResponse,
  PricingPublicationChallengeResponse,
  PricingVersionDetails,
  PricingVersionHistoryItem,
} from '../../../lib/types/pricing.ts';
import { PricingCatalogWorkspace } from './PricingCatalogWorkspace.tsx';
import { PricingDraftEditorPanel } from './PricingDraftEditorPanel.tsx';
import { PricingPreviewPanel } from './PricingPreviewPanel.tsx';
import { PricingPublicationFlowModal } from './PricingPublicationFlowModal.tsx';
import { PricingRetirementModal } from './PricingRetirementModal.tsx';
import { PricingVersionDetailView } from './PricingVersionDetailView.tsx';
import { PricingVersionHistoryPanel } from './PricingVersionHistoryPanel.tsx';

function makeAuthValue(): AuthContextValue {
  return {
    user: {
      id: 1,
      organizationId: 1,
      name: 'Super Admin',
      email: 'admin@pgdesk.in',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    },
    organization: null,
    demoModeEnabled: false,
    googleAuthEnabled: false,
    authPolicy: {
      emailVerificationEnabled: false,
      smsOtpEnabled: false,
      passwordResetEmailEnabled: false,
      forgotPasswordMessage: '',
    },
    loading: false,
    darkMode: false,
    toggleDarkMode: () => {},
    refreshSession: async () => null,
    applySessionToken: () => {},
    loginWithCredentials: async () => {
      throw new Error('unused');
    },
    acceptInvitation: async () => {
      throw new Error('unused');
    },
    verifyTenantOtp: async () => {
      throw new Error('unused');
    },
    forgotPassword: async () => ({ ok: false, message: '' }),
    resetPassword: async () => ({ ok: false, message: '' }),
    loginDemo: async () => {
      throw new Error('unused');
    },
    loginWithGoogle: async () => null,
    logout: async () => {},
    logoutAll: async () => {},
  };
}

function renderWithProviders(element: React.ReactElement, initialEntry = '/platform-admin/pricing') {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <AuthContext.Provider value={makeAuthValue()}>{element}</AuthContext.Provider>
      </ToastProvider>
    </MemoryRouter>
  );
}

const sampleHistory: PricingVersionHistoryItem[] = [
  {
    versionId: 'launch-2026-12',
    offer: 'LAUNCH',
    effectiveFrom: '2026-12-01',
    status: 'DRAFT',
    createdBy: { id: 1, name: 'Super Admin' },
    createdAt: '2026-11-27T10:00:00.000Z',
    publishedBy: null,
    publishedAt: null,
  },
  {
    versionId: 'standard-2026-11',
    offer: 'STANDARD',
    effectiveFrom: '2026-11-01',
    status: 'PUBLISHED',
    createdBy: { id: 1, name: 'Super Admin' },
    createdAt: '2026-10-25T10:00:00.000Z',
    publishedBy: { id: 2, name: 'Release Admin' },
    publishedAt: '2026-10-26T12:00:00.000Z',
  },
];

const sampleDetails: PricingVersionDetails = {
  versionId: 'launch-2026-12',
  offer: 'LAUNCH',
  effectiveFrom: '2026-12-01',
  status: 'DRAFT',
  revision: 3,
  firstPropertyMonthlyPaise: 5000,
  additionalPropertyMonthlyPaise: 5000,
  perBedMonthlyPaise: 100,
  minimumMonthlyPaise: 9900,
  annualDiscountBasisPoints: 1000,
  trialDurationDays: 30,
  priceLockMonths: 12,
  whatsappUtilityPerMessagePaise: 18,
  whatsappMarketingPerMessagePaise: 135,
  emailFreePerBedPerMonth: 10,
  inAppPerMessagePaise: 0,
  createdBy: { id: 1, name: 'Super Admin' },
  createdAt: '2026-11-27T10:00:00.000Z',
  publishedBy: null,
  publishedAt: null,
};

test('PlatformAdminPage renders the organization directory and integrates Pricing Catalog tabs', () => {
  const orgHtml = renderWithProviders(
    <Routes>
      <Route path="/platform-admin" element={<PlatformAdminPage />} />
    </Routes>,
    '/platform-admin'
  );
  assert.ok(orgHtml.includes('Organizations'));
  assert.ok(orgHtml.includes('Create organization and invite Owner'));
  assert.ok(orgHtml.includes('Pricing Catalog'));
  assert.ok(orgHtml.includes('Super Admin'));

  const pricingHtml = renderWithProviders(
    <Routes>
      <Route path="/platform-admin/pricing" element={<PlatformAdminPage initialSection="pricing" />} />
    </Routes>,
    '/platform-admin/pricing'
  );
  assert.ok(pricingHtml.includes('Pricing catalog'));
  assert.ok(pricingHtml.includes('Pricing Version Catalog'));
});

test('PricingVersionHistoryPanel renders loading, error, empty, and populated states', () => {
  const baseProps = {
    total: 0,
    page: 1,
    pageSize: 25,
    offerFilter: 'ALL' as const,
    statusFilter: 'ALL' as const,
    selectedVersionId: null,
    loading: false,
    error: null,
    onOfferFilterChange: () => {},
    onStatusFilterChange: () => {},
    onPageChange: () => {},
    onRetry: () => {},
    onSelectVersion: () => {},
    onNewDraft: () => {},
  };

  const loadingHtml = renderWithProviders(
    <PricingVersionHistoryPanel {...baseProps} versions={[]} loading={true} />
  );
  assert.ok(loadingHtml.includes('aria-busy="true"'));
  assert.ok(loadingHtml.includes('Loading pricing version history'));

  const errorHtml = renderWithProviders(
    <PricingVersionHistoryPanel {...baseProps} versions={[]} error="Session expired." />
  );
  assert.ok(errorHtml.includes('Unable to load pricing versions'));
  assert.ok(errorHtml.includes('Session expired.'));
  assert.ok(errorHtml.includes('Try Again'));

  const emptyHtml = renderWithProviders(
    <PricingVersionHistoryPanel {...baseProps} versions={[]} />
  );
  assert.ok(emptyHtml.includes('No pricing versions yet'));
  assert.ok(emptyHtml.includes('Create First Draft'));

  const populatedHtml = renderWithProviders(
    <PricingVersionHistoryPanel {...baseProps} versions={sampleHistory} total={2} />
  );
  assert.ok(populatedHtml.includes('launch-2026-12'));
  assert.ok(populatedHtml.includes('standard-2026-11'));
  assert.ok(populatedHtml.includes('Not published'));
  assert.ok(populatedHtml.includes('Release Admin'));
  assert.ok(populatedHtml.includes('md:hidden'));
  assert.ok(populatedHtml.includes('hidden overflow-x-auto md:block'));
});

test('PricingVersionDetailView renders all 9 sections, nullable fields, and status-scoped actions', () => {
  const draftHtml = renderWithProviders(
    <PricingVersionDetailView
      version={sampleDetails}
      loading={false}
      error={null}
      onRetry={() => {}}
      onEditDraft={() => {}}
      onOpenPreview={() => {}}
      onOpenPublish={() => {}}
      onOpenRetire={() => {}}
    />
  );

  for (const heading of [
    '1. Property Pricing',
    '2. Bed Pricing',
    '3. Minimum Charge',
    '4. Trial &amp; Price Lock',
    '5. Annual Discount',
    '6. WhatsApp Usage',
    '7. Email Allowance',
    '8. In-App Pricing',
    '9. Version Metadata',
  ]) {
    assert.ok(draftHtml.includes(heading), `Missing section ${heading}`);
  }
  assert.ok(draftHtml.includes('₹0.18'));
  assert.ok(draftHtml.includes('₹1.35'));
  assert.ok(draftHtml.includes('₹0 / Free'));
  assert.ok(draftHtml.includes('Email overage pricing is not finalized'));
  assert.ok(draftHtml.includes('Not published'));
  assert.ok(draftHtml.includes('Edit Draft'));
  assert.ok(draftHtml.includes('Publish Version'));

  const standardPublishedHtml = renderWithProviders(
    <PricingVersionDetailView
      version={{
        ...sampleDetails,
        offer: 'STANDARD',
        status: 'PUBLISHED',
        priceLockMonths: null,
        publishedBy: { id: 2, name: 'Release Admin' },
        publishedAt: '2026-11-27T11:00:00.000Z',
      }}
      loading={false}
      error={null}
      onRetry={() => {}}
      onEditDraft={() => {}}
      onOpenPreview={() => {}}
      onOpenPublish={() => {}}
      onOpenRetire={() => {}}
    />
  );
  assert.ok(standardPublishedHtml.includes('No price lock'));
  assert.ok(standardPublishedHtml.includes('Retire Version'));
  assert.ok(!standardPublishedHtml.includes('Edit Draft'));
});

test('PricingDraftEditorPanel renders create mode and HTTP 409 stale conflict banner', () => {
  const createHtml = renderWithProviders(
    <PricingDraftEditorPanel mode="create" onSaved={() => {}} onCancel={() => {}} />
  );
  assert.ok(createHtml.includes('Create Pricing Draft'));
  assert.ok(createHtml.includes('Launch Offer'));
  assert.ok(createHtml.includes('Standard Offer'));
  assert.ok(createHtml.includes('₹0 (Free)'));

  const conflictHtml = renderWithProviders(
    <PricingDraftEditorPanel
      mode="edit"
      initialVersion={sampleDetails}
      initialConflictState={{
        code: 'STALE_PRICING_VERSION',
        message: 'Another administrator updated this draft since you opened it.',
        serverRevision: 4,
      }}
      onSaved={() => {}}
      onCancel={() => {}}
    />
  );
  assert.ok(conflictHtml.includes('Draft updated by another administrator (HTTP 409)'));
  assert.ok(conflictHtml.includes('Reload latest version'));
  assert.ok(conflictHtml.includes('v4'));
});

test('PricingPreviewPanel renders estimate disclaimer, subscription, usage, and tax breakdown', () => {
  const preview: PricingPreviewResponse = {
    isEstimate: true,
    currency: 'INR',
    disclaimer: 'Estimate only.',
    versionId: 'launch-2026-12',
    offer: 'LAUNCH',
    effectiveDate: '2026-12-01',
    billingInterval: 'ANNUAL',
    billingMonths: 12,
    propertyCount: 1,
    billableBedCount: 30,
    trialDurationDays: 30,
    priceLockMonths: 12,
    subscription: {
      firstPropertyPaise: 60000,
      additionalPropertiesPaise: 0,
      billableBedsPaise: 36000,
      minimumAdjustmentPaise: 22800,
      monthlySubtotalPaise: 9900,
      annualSubtotalPaise: 118800,
      annualDiscountPaise: 11880,
      discountedAnnualSubscriptionPaise: 106920,
      subscriptionAfterDiscountPaise: 106920,
    },
    usage: {
      whatsappUtilityPerMessagePaise: 18,
      whatsappMarketingPerMessagePaise: 135,
      whatsappUtilityDeliveredMessages: 100,
      whatsappMarketingDeliveredMessages: 10,
      whatsappUsagePaise: 3150,
      whatsappAnnualDiscountApplied: false,
      freeEmailAllowance: {
        emailsPerBedPerMonth: 10,
        totalEmails: 3600,
      },
      emailOverageRatePaise: null,
      emailOverageChargeable: false,
      emailOverageNote:
        'Email overage pricing is not finalized; overage is tracked/warned without charging an unapproved rate.',
      inAppPerMessagePaise: 0,
      inAppNotificationCostPaise: 0,
    },
    tax: {
      assumptions: {
        enabled: true,
        rateBasisPoints: 1800,
        description: 'GST (18% standard assumption)',
        effectiveFrom: '2026-12-01',
      },
      taxableAmountPaise: 110070,
      taxPaise: 19813,
      whatsappTaxabilityNote:
        'WhatsApp usage taxability requires accounting confirmation; preview includes usage in taxable amount per pricing engine configuration.',
    },
    totalPayablePaise: 129883,
    lineItems: [
      {
        type: 'WHATSAPP_UTILITY',
        description: 'WhatsApp utility messages',
        quantity: 100,
        unitAmountPaise: 18,
        amountPaise: 1800,
      },
      {
        type: 'WHATSAPP_MARKETING',
        description: 'WhatsApp marketing messages',
        quantity: 10,
        unitAmountPaise: 135,
        amountPaise: 1350,
      },
    ],
    formatted: {
      firstProperty: '₹600',
      additionalProperties: '₹0',
      billableBeds: '₹360',
      minimumAdjustment: '₹228',
      monthlySubtotal: '₹99',
      annualSubtotal: '₹1,188',
      annualDiscount: '₹118.80',
      discountedAnnualSubscription: '₹1,069.20',
      subscriptionAfterDiscount: '₹1,069.20',
      whatsappUtilityPerMessage: '₹0.18',
      whatsappMarketingPerMessage: '₹1.35',
      whatsappUsage: '₹31.50',
      inAppPerMessage: '₹0',
      inAppNotificationCost: '₹0',
      taxableAmount: '₹1,100.70',
      tax: '₹198.13',
      totalPayable: '₹1,298.83',
    },
  };

  const html = renderWithProviders(
    <PricingPreviewPanel
      sourceLabel="launch-2026-12"
      versionId="launch-2026-12"
      defaultEffectiveDate="2026-12-01"
      initialPreview={preview}
    />
  );

  assert.ok(html.includes('Estimate only — previewing does not publish pricing'));
  assert.ok(html.includes('1. Subscription Charges'));
  assert.ok(html.includes('2. Usage Charges (No Annual Discount)'));
  assert.ok(html.includes('3. Tax &amp; Estimated Total'));
  assert.ok(html.includes('₹18'));
  assert.ok(html.includes('₹13.50'));
  assert.ok(html.includes('₹1,298.83'));
  assert.ok(html.includes('3600 emails'));
  assert.ok(html.includes('Email overage pricing is not finalized'));
  assert.ok(html.includes('WhatsApp usage taxability requires accounting confirmation'));

  // When WhatsApp lineItems are absent, sub-rows default to ₹0 without client multiplication
  const absentLineItemsHtml = renderWithProviders(
    <PricingPreviewPanel
      sourceLabel="launch-2026-12"
      versionId="launch-2026-12"
      defaultEffectiveDate="2026-12-01"
      initialPreview={{ ...preview, lineItems: [] }}
    />
  );
  assert.ok(!absentLineItemsHtml.includes('₹13.50'));
});

test('PricingPublicationFlowModal and PricingRetirementModal render OTP steps and unsafe block', () => {
  const challenge: PricingPublicationChallengeResponse = {
    challengeId: 'ch-123',
    action: 'PUBLISH',
    versionId: 'launch-2026-12',
    revision: 3,
    effectiveFrom: '2026-12-01',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    deliveryChannel: 'EMAIL',
    maskedRecipient: 'ad***@pgdesk.in',
  };

  const reviewHtml = renderWithProviders(
    <PricingPublicationFlowModal
      open={true}
      version={sampleDetails}
      onClose={() => {}}
      onPublished={() => {}}
      initialStep="review"
    />
  );
  assert.ok(reviewHtml.includes('Existing organizations are NOT automatically assigned or repriced'));
  assert.ok(reviewHtml.includes('Request Email Verification Code'));

  const otpHtml = renderWithProviders(
    <PricingPublicationFlowModal
      open={true}
      version={sampleDetails}
      onClose={() => {}}
      onPublished={() => {}}
      initialStep="otp"
      initialChallenge={challenge}
    />
  );
  assert.ok(otpHtml.includes('ad***@pgdesk.in'));
  assert.ok(otpHtml.includes('6-Digit Email Verification Code'));
  assert.ok(otpHtml.includes('Confirm &amp; Publish'));

  const retireBlockedHtml = renderWithProviders(
    <PricingRetirementModal
      open={true}
      version={{ ...sampleDetails, status: 'PUBLISHED' }}
      guidance={{
        likelySafe: false,
        reason: 'SOLE_EFFECTIVE',
        message: 'Blocked: retiring the currently effective version would leave no active pricing version.',
        asOfDate: '2026-11-27',
      }}
      onClose={() => {}}
      onRetired={() => {}}
    />
  );
  assert.ok(retireBlockedHtml.includes('Retirement Blocked by Safe-Retirement Policy'));
  assert.ok(retireBlockedHtml.includes('would leave no active pricing version'));
});

type Listener = (event: unknown) => void;

class ShimEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  propagationStopped = false;
  target: unknown = null;
  currentTarget: unknown = null;
  key?: string;
  button = 0;
  metaKey = false;
  altKey = false;
  ctrlKey = false;
  shiftKey = false;

  constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean; key?: string } = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.key = init.key;
  }

  preventDefault() {
    if (this.cancelable) {
      this.defaultPrevented = true;
    }
  }

  stopPropagation() {
    this.propagationStopped = true;
  }
}

class ShimNode {
  static ELEMENT_NODE = 1;
  nodeType: number;
  nodeName: string;
  ownerDocument: ShimDocument;
  parentNode: ShimNode | null = null;
  childNodes: ShimNode[] = [];
  _text = '';
  private captureListeners = new Map<string, Set<Listener>>();
  private bubbleListeners = new Map<string, Set<Listener>>();

  constructor(nodeType: number, nodeName: string, ownerDocument: ShimDocument) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): ShimNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): ShimNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): ShimNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? this.parentNode.childNodes[idx + 1] ?? null : null;
  }

  get previousSibling(): ShimNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? this.parentNode.childNodes[idx - 1] ?? null : null;
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this._text;
    return this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(val: string) {
    const str = val == null ? '' : String(val);
    if (this.nodeType === 3 || this.nodeType === 8) {
      this._text = str;
      return;
    }
    this.childNodes = [];
    if (str.length > 0) {
      const textNode = this.ownerDocument.createTextNode(str);
      textNode.parentNode = this;
      this.childNodes.push(textNode);
    }
  }

  get nodeValue(): string {
    return this._text;
  }

  set nodeValue(val: string) {
    this._text = val == null ? '' : String(val);
  }

  appendChild<T extends ShimNode>(child: T): T {
    if (child.nodeType === 11) {
      for (const grand of [...child.childNodes]) {
        this.appendChild(grand);
      }
      return child;
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends ShimNode>(newNode: T, refNode: ShimNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.nodeType === 11) {
      for (const grand of [...newNode.childNodes]) {
        this.insertBefore(grand, refNode);
      }
      return newNode;
    }
    if (newNode.parentNode) {
      newNode.parentNode.removeChild(newNode);
    }
    const idx = this.childNodes.indexOf(refNode);
    if (idx === -1) {
      return this.appendChild(newNode);
    }
    newNode.parentNode = this;
    this.childNodes.splice(idx, 0, newNode);
    return newNode;
  }

  removeChild<T extends ShimNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(other: ShimNode | null): boolean {
    let cur: ShimNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const map = capture ? this.captureListeners : this.bubbleListeners;
    let set = map.get(type);
    if (!set) {
      set = new Set();
      map.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const map = capture ? this.captureListeners : this.bubbleListeners;
    map.get(type)?.delete(listener);
  }

  dispatchEvent(event: ShimEvent): boolean {
    if (!event.target) event.target = this;
    const path: ShimNode[] = [];
    let cur: ShimNode | null = this;
    while (cur) {
      path.push(cur);
      if (!event.bubbles) break;
      cur = cur.parentNode;
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      if (event.propagationStopped) break;
      const node = path[i];
      event.currentTarget = node;
      const set = node.captureListeners.get(event.type);
      if (set) {
        for (const fn of [...set]) {
          fn(event);
        }
      }
    }
    for (let i = 0; i < path.length; i += 1) {
      if (event.propagationStopped) break;
      const node = path[i];
      event.currentTarget = node;
      const set = node.bubbleListeners.get(event.type);
      if (set) {
        for (const fn of [...set]) {
          fn(event);
        }
      }
    }
    return !event.defaultPrevented;
  }
}

class ShimElement extends ShimNode {
  tagName: string;
  namespaceURI: string;
  attributesMap = new Map<string, string>();
  style: Record<string, string> = {};
  disabled = false;
  inert = false;
  readOnly = false;
  multiple = false;
  selected = false;
  defaultSelected = false;
  _type = '';
  href = '';
  _value = '';
  _checked = false;

  constructor(tagName: string, ownerDocument: ShimDocument, namespaceURI = 'http://www.w3.org/1999/xhtml') {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  get type(): string {
    return this._type;
  }

  set type(val: string) {
    this._type = val == null ? '' : String(val);
    this.attributesMap.set('type', this._type);
  }

  get options(): ShimElement[] {
    return this.getElementsByTagName('OPTION');
  }

  get selectedOptions(): ShimElement[] {
    return this.options.filter((opt) => opt.selected);
  }

  get selectedIndex(): number {
    return this.options.findIndex((opt) => opt.selected);
  }

  set selectedIndex(idx: number) {
    this.options.forEach((opt, i) => {
      opt.selected = i === idx;
    });
  }

  get id(): string {
    return this.attributesMap.get('id') ?? '';
  }

  set id(val: string) {
    this.setAttribute('id', val);
  }

  get className(): string {
    return this.attributesMap.get('class') ?? '';
  }

  set className(val: string) {
    this.setAttribute('class', val);
  }

  get value(): string {
    return this._value;
  }

  set value(val: string) {
    this._value = val == null ? '' : String(val);
    this.attributesMap.set('value', this._value);
  }

  get checked(): boolean {
    return this._checked;
  }

  set checked(val: boolean) {
    this._checked = Boolean(val);
    if (this._checked) {
      this.attributesMap.set('checked', '');
    } else {
      this.attributesMap.delete('checked');
    }
  }

  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attributesMap.set(name, str);
    if (name === 'disabled') this.disabled = true;
    if (name === 'readonly') this.readOnly = true;
    if (name === 'type') this._type = str;
    if (name === 'href') this.href = str;
    if (name === 'value') this._value = str;
    if (name === 'checked') this._checked = true;
  }

  getAttribute(name: string): string | null {
    return this.attributesMap.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.attributesMap.delete(name);
    if (name === 'disabled') this.disabled = false;
    if (name === 'readonly') this.readOnly = false;
    if (name === 'checked') this._checked = false;
  }

  hasAttribute(name: string): boolean {
    return this.attributesMap.has(name);
  }

  getElementsByTagName(tag: string): ShimElement[] {
    const target = tag.toUpperCase();
    const out: ShimElement[] = [];
    const walk = (node: ShimNode) => {
      for (const child of node.childNodes) {
        if (child instanceof ShimElement) {
          if (target === '*' || child.tagName === target) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelectorAll(selector: string): ShimElement[] {
    const out: ShimElement[] = [];
    const walk = (node: ShimNode) => {
      for (const child of node.childNodes) {
        if (child instanceof ShimElement) {
          if (matchesSelector(child, selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): ShimElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
}

function matchesSelector(el: ShimElement, selector: string): boolean {
  if (selector === '*') return true;
  if (selector.startsWith('#')) {
    return el.id === selector.slice(1);
  }
  const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
  if (attrMatch) {
    const attrName = attrMatch[1];
    const attrVal = attrMatch[2];
    if (attrVal === undefined) return el.hasAttribute(attrName);
    return el.getAttribute(attrName) === attrVal;
  }
  return el.tagName === selector.toUpperCase();
}

class ShimDocument extends ShimNode {
  body: ShimElement;
  head: ShimElement;
  documentElement: ShimElement;
  defaultView: ShimWindow | null = null;
  activeElement: ShimElement | null = null;
  oninput = null;
  onchange = null;
  onsubmit = null;
  onclick = null;
  onkeydown = null;

  constructor() {
    super(9, '#document', null as unknown as ShimDocument);
    this.ownerDocument = this;
    this.documentElement = new ShimElement('html', this);
    this.head = new ShimElement('head', this);
    this.body = new ShimElement('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }

  createElement(tag: string): ShimElement {
    return new ShimElement(tag, this);
  }

  createElementNS(ns: string, tag: string): ShimElement {
    return new ShimElement(tag, this, ns);
  }

  createTextNode(text: string): ShimNode {
    const node = new ShimNode(3, '#text', this);
    node._text = String(text);
    return node;
  }

  createComment(text: string): ShimNode {
    const node = new ShimNode(8, '#comment', this);
    node._text = String(text);
    return node;
  }

  createDocumentFragment(): ShimNode {
    return new ShimNode(11, '#document-fragment', this);
  }

  getElementById(id: string): ShimElement | null {
    return this.documentElement.querySelector(`#${id}`);
  }

  querySelector(selector: string): ShimElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): ShimElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

class ShimWindow {
  document: ShimDocument;
  location = { href: 'http://localhost/platform-admin/pricing', pathname: '/platform-admin/pricing', search: '' };
  history = {
    pushState: () => {},
    replaceState: () => {},
  };
  self = this;
  Node = ShimNode;
  Element = ShimElement;
  HTMLElement = ShimElement;
  HTMLInputElement = ShimElement;
  HTMLSelectElement = ShimElement;
  HTMLTextAreaElement = ShimElement;
  HTMLIFrameElement = class {};
  Event = ShimEvent;
  MouseEvent = ShimEvent;
  KeyboardEvent = ShimEvent;
  private winListeners = new Map<string, Set<Listener>>();

  constructor(doc: ShimDocument) {
    this.document = doc;
    doc.defaultView = this;
  }

  addEventListener(type: string, listener: Listener) {
    let set = this.winListeners.get(type);
    if (!set) {
      set = new Set();
      this.winListeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener) {
    this.winListeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: ShimEvent): boolean {
    const set = this.winListeners.get(event.type);
    if (set) {
      for (const fn of [...set]) {
        fn(event);
      }
    }
    return !event.defaultPrevented;
  }
}

async function withMountedDom(
  fn: (ctx: {
    doc: ShimDocument;
    win: ShimWindow;
    container: ShimElement;
    clickEl: (el: ShimElement) => Promise<void>;
    setInput: (el: ShimElement, val: string) => Promise<void>;
    toggleCheckbox: (el: ShimElement, checked: boolean) => Promise<void>;
    createTrackedRoot: (el: ShimElement) => Root;
  }) => Promise<void>
) {
  const g = globalThis as Record<string, unknown>;
  const savedKeys = [
    'window',
    'document',
    'Node',
    'Element',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'HTMLIFrameElement',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of savedKeys) {
    previous.set(key, Object.getOwnPropertyDescriptor(g, key));
  }

  const doc = new ShimDocument();
  const win = new ShimWindow(doc);
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  g.window = win;
  g.document = doc;
  g.Node = ShimNode;
  g.Element = ShimElement;
  g.HTMLElement = ShimElement;
  g.HTMLInputElement = ShimElement;
  g.HTMLSelectElement = ShimElement;
  g.HTMLTextAreaElement = ShimElement;
  g.HTMLIFrameElement = win.HTMLIFrameElement;
  g.Event = ShimEvent;
  g.MouseEvent = ShimEvent;
  g.KeyboardEvent = ShimEvent;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const { createRoot } = await import('react-dom/client');

  const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    const id = origSetTimeout(...args);
    activeTimeouts.add(id);
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) activeTimeouts.delete(id);
    return origClearTimeout(id);
  }) as typeof clearTimeout;

  const clickEl = async (el: ShimElement) => {
    if (el.disabled) return;
    await act(async () => {
      const clickEv = new ShimEvent('click', { bubbles: true, cancelable: true });
      el.dispatchEvent(clickEv);
      if (!clickEv.defaultPrevented && el.tagName === 'BUTTON' && (el.type === '' || el.type === 'submit')) {
        let cur: ShimNode | null = el.parentNode;
        while (cur) {
          if (cur instanceof ShimElement && cur.tagName === 'FORM') {
            cur.dispatchEvent(new ShimEvent('submit', { bubbles: true, cancelable: true }));
            break;
          }
          cur = cur.parentNode;
        }
      }
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  const setInput = async (el: ShimElement, val: string) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(ShimElement.prototype, 'value')?.set;
      setter?.call(el, val);
      el.dispatchEvent(new ShimEvent('input', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new ShimEvent('change', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
  };

  const toggleCheckbox = async (el: ShimElement, checked: boolean) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(ShimElement.prototype, 'checked')?.set;
      setter?.call(el, checked);
      el.dispatchEvent(new ShimEvent('click', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new ShimEvent('change', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
  };

  const mountedRoots: Root[] = [];
  const createTrackedRoot = (el: ShimElement) => {
    const root = createRoot(el as unknown as Element);
    mountedRoots.push(root);
    return root;
  };

  try {
    await fn({ doc, win, container, clickEl, setInput, toggleCheckbox, createTrackedRoot });
  } finally {
    for (const root of mountedRoots) {
      try {
        await act(async () => {
          root.unmount();
        });
      } catch {
        // ignore double unmount
      }
    }
    for (const id of activeTimeouts) {
      origClearTimeout(id);
    }
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    for (const key of savedKeys) {
      const desc = previous.get(key);
      if (desc) {
        Object.defineProperty(g, key, desc);
      } else {
        delete g[key];
      }
    }
  }
}

function findButtonByText(root: ShimElement, text: string): ShimElement | undefined {
  return root.getElementsByTagName('button').find((b) => b.textContent.includes(text));
}

function findAnchorByText(root: ShimElement, text: string): ShimElement | undefined {
  return root.getElementsByTagName('a').find((a) => a.textContent.includes(text));
}

test('Mounted Probe 2C: HTTP 409 Reload latest version preserves admin edits, renders dual-edit conflict, and clears conflict on subsequent non-conflict error', async () => {
  const originalFetch = globalThis.fetch;
  let patchCount = 0;
  let versionGetCount = 0;

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.startsWith('/api/platform/pricing-versions?')) {
        return new Response(
          JSON.stringify({
            versions: [sampleHistory[0]],
            total: 1,
            page: 1,
            pageSize: 25,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url === '/api/platform/pricing-versions/launch-2026-12' && method === 'GET') {
        versionGetCount += 1;
        if (versionGetCount === 1) {
          return new Response(
            JSON.stringify({
              ...sampleDetails,
              revision: 1,
              perBedMonthlyPaise: 100,
              minimumMonthlyPaise: 9900,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            ...sampleDetails,
            revision: 2,
            perBedMonthlyPaise: 150,
            minimumMonthlyPaise: 12900,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url === '/api/platform/pricing-versions/launch-2026-12' && method === 'PATCH') {
        patchCount += 1;
        if (patchCount === 1) {
          return new Response(
            JSON.stringify({
              error: 'Stale pricing draft revision.',
              code: 'STALE_PRICING_VERSION',
              currentRevision: 2,
            }),
            { status: 409, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            error: 'Server rejected validation rule.',
            code: 'INVALID_PRICING_DRAFT',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    await withMountedDom(async ({ container, clickEl, setInput, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/platform-admin/pricing/launch-2026-12']}>
            <ToastProvider>
              <AuthContext.Provider value={makeAuthValue()}>
                <PricingCatalogWorkspace routeVersionId="launch-2026-12" />
              </AuthContext.Provider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const editBtn = findButtonByText(container, 'Edit Draft');
      assert.ok(editBtn, 'Edit Draft button should render');
      await clickEl(editBtn);

      const perBedInput = container.querySelector('#draft-per-bed');
      assert.ok(perBedInput);
      assert.equal(perBedInput.value, '1');

      await setInput(perBedInput, '2');
      assert.equal(perBedInput.value, '2');

      const saveBtn = findButtonByText(container, 'Save Draft Changes');
      assert.ok(saveBtn);
      await clickEl(saveBtn);

      const reloadBtn = findButtonByText(container, 'Reload latest version');
      assert.ok(reloadBtn, '409 Reload latest version button should appear');
      await clickEl(reloadBtn);

      const perBedAfterReload = container.querySelector('#draft-per-bed');
      const minAfterReload = container.querySelector('#draft-minimum-monthly');
      const alertsAfterReload = container.querySelectorAll('[role="alert"]');

      assert.equal(perBedAfterReload?.value, '2', 'Admin A edit must survive 409 reload');
      assert.equal(minAfterReload?.value, '129', 'Admin B untouched edit must merge in');
      assert.ok(
        alertsAfterReload.some((el) =>
          el.textContent.includes('Fields modified by both administrators')
        ),
        'Dual-edited conflict alert banner must remain rendered after reload'
      );
      assert.ok(container.textContent.includes('Rev 2'));

      // Subsequent submit returning a non-conflict 400 error clears prior PRICING_VERSION_CONFLICT banner
      const saveAfterReloadBtn = findButtonByText(container, 'Save Draft Changes');
      assert.ok(saveAfterReloadBtn && !saveAfterReloadBtn.disabled);
      await clickEl(saveAfterReloadBtn);

      const alertsAfterError = container.querySelectorAll('[role="alert"]');
      assert.ok(
        !alertsAfterError.some((el) =>
          el.textContent.includes('Fields modified by both administrators')
        ),
        'Prior PRICING_VERSION_CONFLICT banner must clear on subsequent serverError'
      );
      assert.ok(
        alertsAfterError.some((el) => el.textContent.includes('Server rejected validation rule.'))
      );

      await act(async () => {
        root.unmount();
      });
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Mounted Draft Editor: lifecycle conflict reload preserves all local values and prevents another PATCH', async () => {
  const originalFetch = globalThis.fetch;
  let patchCount = 0;
  let reloadCount = 0;
  const initialDraft: PricingVersionDetails = {
    ...sampleDetails,
    status: 'DRAFT',
    revision: 1,
    effectiveFrom: '2026-12-01',
    firstPropertyMonthlyPaise: 5000,
    perBedMonthlyPaise: 100,
    minimumMonthlyPaise: 10000,
  };
  const latestPublished: PricingVersionDetails = {
    ...initialDraft,
    status: 'PUBLISHED',
    revision: 2,
    effectiveFrom: '2026-12-15',
    firstPropertyMonthlyPaise: 9000,
    perBedMonthlyPaise: 350,
    minimumMonthlyPaise: 20000,
  };

  try {
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        patchCount += 1;
        return new Response(
          JSON.stringify({
            error: 'Pricing version is no longer editable.',
            code: 'PRICING_VERSION_NOT_EDITABLE',
            status: 'PUBLISHED',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await withMountedDom(async ({ container, clickEl, setInput, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingDraftEditorPanel
              mode="edit"
              initialVersion={initialDraft}
              onSaved={() => {}}
              onReloadLatest={async () => {
                reloadCount += 1;
                return latestPublished;
              }}
              onCancel={() => {}}
            />
          </ToastProvider>
        );
      });

      const localValues = [
        ['#draft-effective-from', '2026-12-08'],
        ['#draft-first-property', '55.50'],
        ['#draft-per-bed', '2.25'],
        ['#draft-minimum-monthly', '101.15'],
        ['#draft-wa-utility', '0.22'],
      ] as const;
      for (const [selector, value] of localValues) {
        const input = container.querySelector(selector);
        assert.ok(input, `Expected ${selector} field`);
        await setInput(input, value);
      }

      await clickEl(findButtonByText(container, 'Save Draft Changes')!);
      assert.equal(patchCount, 1);
      assert.ok(container.textContent.includes('Draft is no longer editable'));
      assert.ok(container.textContent.includes('Copy unsaved values'));

      await clickEl(findButtonByText(container, 'Reload latest version')!);
      assert.equal(reloadCount, 1);
      assert.ok(container.textContent.includes('PUBLISHED at revision 2'));
      assert.ok(container.textContent.includes('"firstPropertyMonthlyPaise": 9000'));

      for (const [selector, value] of localValues) {
        assert.equal(container.querySelector(selector)?.value, value, `${selector} must survive reload`);
      }
      const saveButton = findButtonByText(container, 'Save Draft Changes');
      assert.ok(saveButton?.disabled, 'A non-DRAFT version must not be submitted');
      await clickEl(saveButton);
      assert.equal(patchCount, 1, 'No PATCH may be sent after lifecycle changed');

      await clickEl(findButtonByText(container, 'Discard unsaved values')!);
      await clickEl(findButtonByText(container, 'Discard changes')!);
      assert.equal(container.querySelector('#draft-effective-from')?.value, '2026-12-15');
      assert.equal(container.querySelector('#draft-first-property')?.value, '90');
      assert.equal(container.querySelector('#draft-per-bed')?.value, '3.50');
      assert.equal(container.querySelector('#draft-minimum-monthly')?.value, '200');
      assert.equal(patchCount, 1);

      await act(async () => root.unmount());
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Mounted Draft Editor: Create Draft button is clickable when versionId is empty and triggers inline validation', async () => {
  await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
    const root = createTrackedRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ToastProvider>
            <AuthContext.Provider value={makeAuthValue()}>
              <PricingDraftEditorPanel mode="create" onSaved={() => {}} onCancel={() => {}} />
            </AuthContext.Provider>
          </ToastProvider>
        </MemoryRouter>
      );
    });

    const createBtn = findButtonByText(container, 'Create Draft');
    assert.ok(createBtn);
    assert.equal(createBtn.disabled, false, 'Create Draft must remain clickable for submitAttempted validation');

    await clickEl(createBtn);
    assert.ok(
      container.textContent.includes('Version ID must start with a letter or digit'),
      'Clicking Create Draft with empty versionId must show inline field error'
    );

    await act(async () => {
      root.unmount();
    });
  });
});

test('Mounted Probe 4D & PlatformAdminLayout: routeVersionId -> null resets to list and same-section navigation enforces dirty confirmation', async () => {
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/platform/pricing-versions?')) {
        return new Response(
          JSON.stringify({ versions: sampleHistory, total: 2, page: 1, pageSize: 25 }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/platform/pricing-versions/launch-2026-12') {
        return new Response(JSON.stringify(sampleDetails), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    // Part A: routeVersionId transitioning from 'launch-2026-12' -> null returns workspace to list mode
    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      const renderWorkspace = async (routeVersionId: string | null) => {
        await act(async () => {
          root.render(
            <MemoryRouter initialEntries={['/platform-admin/pricing']}>
              <ToastProvider>
                <AuthContext.Provider value={makeAuthValue()}>
                  <PricingCatalogWorkspace routeVersionId={routeVersionId} />
                </AuthContext.Provider>
              </ToastProvider>
            </MemoryRouter>
          );
          await Promise.resolve();
          await Promise.resolve();
        });
      };

      await renderWorkspace('launch-2026-12');
      assert.ok(container.textContent.includes('1. Property Pricing'));

      await renderWorkspace(null);
      assert.ok(
        container.textContent.includes('Pricing Version Catalog'),
        'Transitioning routeVersionId -> null must return to list mode'
      );
      assert.ok(!container.textContent.includes('1. Property Pricing'));

      await act(async () => {
        root.unmount();
      });
    });

    // Part B: PlatformAdminLayout clicking "Pricing Catalog" while editing dirty draft prompts ConfirmDialog
    await withMountedDom(async ({ container, clickEl, setInput, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/platform-admin/pricing/launch-2026-12']}>
            <ToastProvider>
              <AuthContext.Provider value={makeAuthValue()}>
                <Routes>
                  <Route path="/platform-admin" element={<PlatformAdminPage />} />
                  <Route
                    path="/platform-admin/pricing"
                    element={<PlatformAdminPage initialSection="pricing" />}
                  />
                  <Route
                    path="/platform-admin/pricing/:versionId"
                    element={<PlatformAdminPage initialSection="pricing" />}
                  />
                </Routes>
              </AuthContext.Provider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const editBtn = findButtonByText(container, 'Edit Draft');
      assert.ok(editBtn);
      await clickEl(editBtn);

      const perBedInput = container.querySelector('#draft-per-bed');
      assert.ok(perBedInput);
      await setInput(perBedInput, '2');

      const pricingNavLink = findAnchorByText(container, 'Pricing Catalog');
      assert.ok(pricingNavLink);
      await clickEl(pricingNavLink);

      assert.ok(
        container.textContent.includes('Discard unsaved pricing draft changes?'),
        'Same-section Pricing Catalog click while dirty must open ConfirmDialog'
      );

      const discardBtn = findButtonByText(container, 'Discard & switch');
      assert.ok(discardBtn);
      await clickEl(discardBtn);

      assert.ok(
        container.textContent.includes('Pricing Version Catalog'),
        'Confirming discard must return to Pricing Version Catalog list'
      );

      await act(async () => {
        root.unmount();
      });
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Mounted PricingPreviewPanel: skips tax-rate validation when taxEnabled is false', async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | null = null;

  try {
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          isEstimate: true,
          currency: 'INR',
          disclaimer: 'Estimate only.',
          versionId: 'launch-2026-12',
          offer: 'LAUNCH',
          effectiveDate: '2026-12-01',
          billingInterval: 'MONTHLY',
          billingMonths: 1,
          propertyCount: 1,
          billableBedCount: 30,
          trialDurationDays: 30,
          priceLockMonths: 12,
          subscription: {
            firstPropertyPaise: 5000,
            additionalPropertiesPaise: 0,
            billableBedsPaise: 3000,
            minimumAdjustmentPaise: 1900,
            monthlySubtotalPaise: 9900,
            annualSubtotalPaise: null,
            annualDiscountPaise: 0,
            discountedAnnualSubscriptionPaise: null,
            subscriptionAfterDiscountPaise: 9900,
          },
          usage: {
            whatsappUtilityPerMessagePaise: 18,
            whatsappMarketingPerMessagePaise: 135,
            whatsappUtilityDeliveredMessages: 0,
            whatsappMarketingDeliveredMessages: 0,
            whatsappUsagePaise: 0,
            whatsappAnnualDiscountApplied: false,
            freeEmailAllowance: { emailsPerBedPerMonth: 10, totalEmails: 300 },
            emailOverageRatePaise: null,
            emailOverageChargeable: false,
            emailOverageNote: 'Email overage not finalized.',
            inAppPerMessagePaise: 0,
            inAppNotificationCostPaise: 0,
          },
          tax: {
            assumptions: {
              enabled: false,
              rateBasisPoints: 0,
              description: 'No tax',
              effectiveFrom: '2026-12-01',
            },
            taxableAmountPaise: 9900,
            taxPaise: 0,
            whatsappTaxabilityNote: 'Tax note.',
          },
          totalPayablePaise: 9900,
          lineItems: [],
          formatted: {
            firstProperty: '₹50',
            additionalProperties: '₹0',
            billableBeds: '₹30',
            minimumAdjustment: '₹19',
            monthlySubtotal: '₹99',
            annualSubtotal: null,
            annualDiscount: '₹0',
            discountedAnnualSubscription: null,
            subscriptionAfterDiscount: '₹99',
            whatsappUtilityPerMessage: '₹0.18',
            whatsappMarketingPerMessage: '₹1.35',
            whatsappUsage: '₹0',
            inAppPerMessage: '₹0',
            inAppNotificationCost: '₹0',
            taxableAmount: '₹99',
            tax: '₹0',
            totalPayable: '₹99',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    await withMountedDom(async ({ container, clickEl, setInput, toggleCheckbox, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <PricingPreviewPanel
            sourceLabel="launch-2026-12"
            versionId="launch-2026-12"
            defaultEffectiveDate="2026-12-01"
          />
        );
      });

      const checkbox = container.querySelector('[type="checkbox"]');
      const taxRateInput = container.querySelector('#preview-tax-rate');
      assert.ok(checkbox && taxRateInput);

      await setInput(taxRateInput, '');
      await toggleCheckbox(checkbox, false);

      const calcBtn = findButtonByText(container, 'Calculate Server Estimate');
      assert.ok(calcBtn);
      await clickEl(calcBtn);

      assert.ok(capturedBody !== null, 'Preview request should submit when taxEnabled is false even with empty tax rate');
      assert.deepEqual((capturedBody as { tax?: unknown }).tax, {
        enabled: false,
        rateBasisPoints: 0,
        description: 'GST (18% standard assumption)',
        effectiveFrom: '2026-12-01',
      });

      await act(async () => {
        root.unmount();
      });
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Mounted OTP Modals: STEP_UP_CHALLENGE_LOCKED (900s) does not block requesting a new code and Escape closes modal', async () => {
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: 'Too many failed verification attempts. Request a new verification code.',
          code: 'STEP_UP_CHALLENGE_LOCKED',
          retryAfterSeconds: 900,
        }),
        { status: 429, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;

    const challenge: PricingPublicationChallengeResponse = {
      challengeId: 'ch-lock-1',
      action: 'PUBLISH',
      versionId: 'launch-2026-12',
      revision: 3,
      effectiveFrom: '2026-12-01',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      deliveryChannel: 'EMAIL',
      maskedRecipient: 'ad***@pgdesk.in',
    };

    let closedCount = 0;
    await withMountedDom(async ({ doc, container, clickEl, setInput, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingPublicationFlowModal
              open={true}
              version={sampleDetails}
              onClose={() => {
                closedCount += 1;
              }}
              onPublished={() => {}}
              initialStep="otp"
              initialChallenge={challenge}
            />
          </ToastProvider>
        );
      });

      const otpInput = container.querySelector('#publish-otp-input');
      assert.ok(otpInput);
      await setInput(otpInput, '999999');

      const submitBtn = findButtonByText(container, 'Confirm & Publish');
      assert.ok(submitBtn);
      await clickEl(submitBtn);

      const requestNewBtn = findButtonByText(container, 'Request new code');
      assert.ok(requestNewBtn, 'Button should indicate requesting a new code');
      assert.equal(
        requestNewBtn.disabled,
        false,
        'Request new code must NOT be blocked by the 900s verification lockout'
      );
      assert.ok(
        container.textContent.includes('The locked verification challenge was invalidated'),
        'Should inform admin that locked challenge was invalidated'
      );

      // Escape key closes modal when not busy
      await act(async () => {
        doc.dispatchEvent(new ShimEvent('keydown', { key: 'Escape' }));
      });
      assert.equal(closedCount, 1);

      await act(async () => {
        root.unmount();
      });
    });

    let retireClosedCount = 0;
    await withMountedDom(async ({ doc, container, clickEl, setInput, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      const retireChallenge: PricingPublicationChallengeResponse = {
        challengeId: 'ch-retire-lock-1',
        action: 'RETIRE',
        versionId: 'launch-2026-12',
        revision: 3,
        effectiveFrom: '2026-12-01',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        deliveryChannel: 'EMAIL',
        maskedRecipient: 'ad***@pgdesk.in',
      };
      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingRetirementModal
              open={true}
              version={{ ...sampleDetails, status: 'PUBLISHED' }}
              guidance={{
                likelySafe: true,
                reason: 'FUTURE_EFFECTIVE',
                message: 'Future-dated version; safe to retire.',
                asOfDate: '2026-11-27',
              }}
              onClose={() => {
                retireClosedCount += 1;
              }}
              onRetired={() => {}}
              initialStep="otp"
              initialChallenge={retireChallenge}
            />
          </ToastProvider>
        );
      });

      const retireOtpInput = container.querySelector('#retire-otp-input');
      assert.ok(retireOtpInput);
      await setInput(retireOtpInput, '999999');

      const retireSubmitBtn = findButtonByText(container, 'Confirm & Retire');
      assert.ok(retireSubmitBtn);
      await clickEl(retireSubmitBtn);

      const retireRequestNewBtn = findButtonByText(container, 'Request new code');
      assert.ok(retireRequestNewBtn);
      assert.equal(retireRequestNewBtn.disabled, false);
      assert.ok(
        container.textContent.includes('The locked verification challenge was invalidated')
      );

      await act(async () => {
        doc.dispatchEvent(new ShimEvent('keydown', { key: 'Escape' }));
      });
      assert.equal(retireClosedCount, 1);

      await act(async () => {
        root.unmount();
      });
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Retirement stale revision reload invalidates the old challenge and requires a fresh challenge before success', async () => {
  const originalFetch = globalThis.fetch;
  let retireCalls = 0;
  let challengeCalls = 0;
  let reloadCalls = 0;
  let retiredCallbackCount = 0;
  let requestedRevision: number | undefined;
  const initialVersion: PricingVersionDetails = {
    ...sampleDetails,
    status: 'PUBLISHED',
    revision: 3,
  };
  const latestVersion: PricingVersionDetails = {
    ...initialVersion,
    revision: 4,
  };
  const freshChallenge: PricingPublicationChallengeResponse = {
    challengeId: 'retire-fresh-challenge',
    action: 'RETIRE',
    versionId: initialVersion.versionId,
    revision: 4,
    effectiveFrom: initialVersion.effectiveFrom,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    deliveryChannel: 'EMAIL',
    maskedRecipient: 'ad***@pgdesk.in',
  };

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/publication-challenge')) {
        challengeCalls += 1;
        requestedRevision = JSON.parse(String(init?.body)).revision;
        return new Response(JSON.stringify(freshChallenge), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/retire')) {
        retireCalls += 1;
        if (retireCalls === 1) {
          return new Response(
            JSON.stringify({
              code: 'STALE_PRICING_VERSION',
              error: 'Pricing version changed after verification was requested.',
            }),
            { status: 409, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ ...latestVersion, status: 'RETIRED', revision: 5 }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await withMountedDom(async ({ container, clickEl, setInput, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      const initialChallenge: PricingPublicationChallengeResponse = {
        ...freshChallenge,
        challengeId: 'retire-stale-challenge',
        revision: 3,
      };
      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingRetirementModal
              open={true}
              version={initialVersion}
              guidance={{
                likelySafe: true,
                reason: 'FUTURE_EFFECTIVE',
                message: 'Future-dated version; safe to retire.',
                asOfDate: '2026-11-27',
              }}
              initialStep="otp"
              initialChallenge={initialChallenge}
              onClose={() => {}}
              onRetired={() => {
                retiredCallbackCount += 1;
              }}
              onReloadLatest={async () => {
                reloadCalls += 1;
                return latestVersion;
              }}
            />
          </ToastProvider>
        );
      });

      await setInput(container.querySelector('#retire-otp-input')!, '123456');
      await clickEl(findButtonByText(container, 'Confirm & Retire')!);
      assert.equal(retireCalls, 1);
      assert.ok(container.textContent.includes('Reload latest pricing state'));
      assert.equal(findButtonByText(container, 'Confirm & Retire')?.disabled, true);

      await clickEl(findButtonByText(container, 'Reload latest pricing state')!);
      assert.equal(reloadCalls, 1);
      assert.ok(container.textContent.includes('PUBLISHED at revision 4'));
      assert.ok(findButtonByText(container, 'Request Step-Up Verification Code'));
      assert.equal(retireCalls, 1, 'Reload must not retry the retirement');

      await clickEl(findButtonByText(container, 'Request Step-Up Verification Code')!);
      assert.equal(challengeCalls, 1);
      assert.equal(requestedRevision, 4, 'A new challenge must bind to the reloaded revision');
      await setInput(container.querySelector('#retire-otp-input')!, '654321');
      await clickEl(findButtonByText(container, 'Confirm & Retire')!);
      assert.equal(retireCalls, 2);
      assert.equal(retiredCallbackCount, 1);
      assert.ok(container.textContent.includes('has been RETIRED'));
      await act(async () => root.unmount());
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Retirement already-retired state and reload failures remain explicit and never imply success', async () => {
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/publication-challenge')) {
        return new Response(
          JSON.stringify({
            code: 'PRICING_VERSION_NOT_EDITABLE',
            error: 'Only published versions can be retired.',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      let retireCount = 0;
      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingRetirementModal
              open={true}
              version={{ ...sampleDetails, status: 'PUBLISHED', revision: 3 }}
              guidance={{
                likelySafe: true,
                reason: 'FUTURE_EFFECTIVE',
                message: 'Future-dated version; safe to retire.',
                asOfDate: '2026-11-27',
              }}
              onClose={() => {}}
              onRetired={() => {
                retireCount += 1;
              }}
              onReloadLatest={async () => ({ ...sampleDetails, status: 'RETIRED', revision: 4 })}
            />
          </ToastProvider>
        );
      });

      await clickEl(findButtonByText(container, 'Request Step-Up Verification Code')!);
      await clickEl(findButtonByText(container, 'Reload latest pricing state')!);
      assert.ok(container.textContent.includes('Version is RETIRED'));
      assert.ok(container.textContent.includes('Latest server revision: 4'));
      assert.ok(container.textContent.includes('cannot be retired'));
      assert.equal(findButtonByText(container, 'Request Step-Up Verification Code')?.disabled, true);
      assert.equal(retireCount, 0);
      await act(async () => root.unmount());
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/retire')) {
        return new Response(
          JSON.stringify({
            code: 'STALE_PRICING_VERSION',
            error: 'Pricing version changed.',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await withMountedDom(async ({ container, clickEl, setInput, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingRetirementModal
              open={true}
              version={{ ...sampleDetails, status: 'PUBLISHED', revision: 3 }}
              guidance={{
                likelySafe: true,
                reason: 'FUTURE_EFFECTIVE',
                message: 'Future-dated version; safe to retire.',
                asOfDate: '2026-11-27',
              }}
              initialStep="otp"
              initialChallenge={{
                challengeId: 'retire-reload-failure',
                action: 'RETIRE',
                versionId: sampleDetails.versionId,
                revision: 3,
                effectiveFrom: sampleDetails.effectiveFrom,
                expiresAt: new Date(Date.now() + 300_000).toISOString(),
                deliveryChannel: 'EMAIL',
                maskedRecipient: 'ad***@pgdesk.in',
              }}
              onClose={() => {}}
              onRetired={() => {}}
              onReloadLatest={async () => {
                throw new Error('latest state unavailable');
              }}
            />
          </ToastProvider>
        );
      });
      await setInput(container.querySelector('#retire-otp-input')!, '123456');
      await clickEl(findButtonByText(container, 'Confirm & Retire')!);
      await clickEl(findButtonByText(container, 'Reload latest pricing state')!);
      assert.ok(container.textContent.includes('latest state unavailable'));
      assert.equal(container.textContent.includes('has been RETIRED'), false);
      await act(async () => root.unmount());
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Expired retirement verification challenge cannot be reused and requires a new code', async () => {
  const originalFetch = globalThis.fetch;
  let retireCalls = 0;
  let challengeCalls = 0;
  const freshChallenge: PricingPublicationChallengeResponse = {
    challengeId: 'retire-after-expiry',
    action: 'RETIRE',
    versionId: sampleDetails.versionId,
    revision: 3,
    effectiveFrom: sampleDetails.effectiveFrom,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    deliveryChannel: 'EMAIL',
    maskedRecipient: 'ad***@pgdesk.in',
  };

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/retire')) {
        retireCalls += 1;
        return new Response(
          JSON.stringify({
            code: 'STEP_UP_CHALLENGE_EXPIRED',
            error: 'This verification challenge has expired. Request a new code.',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        );
      }
      if (String(input).endsWith('/publication-challenge')) {
        challengeCalls += 1;
        return new Response(JSON.stringify(freshChallenge), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await withMountedDom(async ({ container, clickEl, setInput, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingRetirementModal
              open={true}
              version={{ ...sampleDetails, status: 'PUBLISHED', revision: 3 }}
              guidance={{
                likelySafe: true,
                reason: 'FUTURE_EFFECTIVE',
                message: 'Future-dated version; safe to retire.',
                asOfDate: '2026-11-27',
              }}
              initialStep="otp"
              initialChallenge={{
                ...freshChallenge,
                challengeId: 'retire-expired',
                expiresAt: new Date(Date.now() + 300_000).toISOString(),
              }}
              onClose={() => {}}
              onRetired={() => {}}
            />
          </ToastProvider>
        );
      });

      await setInput(container.querySelector('#retire-otp-input')!, '123456');
      await clickEl(findButtonByText(container, 'Confirm & Retire')!);
      assert.equal(retireCalls, 1);
      assert.ok(container.textContent.includes('verification challenge was invalidated'));
      assert.equal(findButtonByText(container, 'Confirm & Retire')?.disabled, true);

      await clickEl(findButtonByText(container, 'Request new code')!);
      assert.equal(challengeCalls, 1);
      assert.equal(container.querySelector('#retire-otp-input')?.value, '');
      assert.equal(retireCalls, 1, 'An expired challenge must not cause another retirement request');
      await act(async () => root.unmount());
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Publication dialog traps focus, makes background inert, and restores focus after safe Escape handling', async () => {
  const originalFetch = globalThis.fetch;
  let resolveRequest!: (response: Response) => void;
  let closeCount = 0;

  try {
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveRequest = resolve;
      })) as typeof fetch;

    await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
      const invoker = doc.createElement('button');
      doc.body.insertBefore(invoker, container);
      invoker.focus();
      const root = createTrackedRoot(container);

      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingPublicationFlowModal
              open={true}
              version={sampleDetails}
              onClose={() => {
                closeCount += 1;
              }}
              onPublished={() => {}}
            />
          </ToastProvider>
        );
      });

      const dialog = container.querySelector('[role="dialog"]');
      assert.ok(dialog);
      assert.equal(dialog.getAttribute('aria-describedby'), 'publish-modal-description');
      assert.equal(invoker.inert, true, 'Background controls should be inert while the dialog is open');
      const buttons = dialog.getElementsByTagName('button');
      const firstButton = buttons[0];
      const lastButton = buttons[buttons.length - 1];
      assert.ok(firstButton && lastButton);
      assert.equal(doc.activeElement === firstButton, true, 'Focus should move into the dialog on open');

      lastButton.focus();
      const tabEvent = new ShimEvent('keydown', { key: 'Tab', cancelable: true });
      doc.dispatchEvent(tabEvent);
      assert.equal(tabEvent.defaultPrevented, true);
      assert.equal(doc.activeElement === firstButton, true, 'Tab from the last control should wrap to the first');

      const shiftTabEvent = new ShimEvent('keydown', { key: 'Tab', cancelable: true });
      shiftTabEvent.shiftKey = true;
      doc.dispatchEvent(shiftTabEvent);
      assert.equal(shiftTabEvent.defaultPrevented, true);
      assert.equal(doc.activeElement === lastButton, true, 'Shift+Tab from the first control should wrap to the last');

      await clickEl(findButtonByText(container, 'Request Email Verification Code')!);
      assert.equal(typeof resolveRequest, 'function');
      const busyEscape = new ShimEvent('keydown', { key: 'Escape', cancelable: true });
      doc.dispatchEvent(busyEscape);
      assert.equal(busyEscape.defaultPrevented, true);
      assert.equal(closeCount, 0, 'Escape must not close while a request is pending');

      await act(async () => {
        resolveRequest(
          new Response(JSON.stringify({ error: 'Email unavailable' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          })
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      const escape = new ShimEvent('keydown', { key: 'Escape', cancelable: true });
      doc.dispatchEvent(escape);
      assert.equal(closeCount, 1, 'Escape should close after the request finishes');

      await act(async () => {
        root.render(
          <ToastProvider>
            <PricingPublicationFlowModal
              open={false}
              version={sampleDetails}
              onClose={() => {
                closeCount += 1;
              }}
              onPublished={() => {}}
            />
          </ToastProvider>
        );
      });
      assert.equal(invoker.inert, false, 'Background inertness should be restored on close');
      assert.equal(doc.activeElement === invoker, true, 'Focus should return to the invoking control');
      await act(async () => root.unmount());
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Mounted PricingCatalogWorkspace: ignores stale out-of-order version detail responses', async () => {
  const originalFetch = globalThis.fetch;
  let resolveFirst!: (res: Response) => void;
  let resolveSecond!: (res: Response) => void;

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/platform/pricing-versions?')) {
        return new Response(
          JSON.stringify({ versions: sampleHistory, total: 2, page: 1, pageSize: 25 }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/platform/pricing-versions/launch-2026-12') {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (url === '/api/platform/pricing-versions/standard-2026-11') {
        return new Promise<Response>((resolve) => {
          resolveSecond = resolve;
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      const renderVersion = async (routeVersionId: string) => {
        await act(async () => {
          root.render(
            <MemoryRouter initialEntries={['/platform-admin/pricing']}>
              <ToastProvider>
                <AuthContext.Provider value={makeAuthValue()}>
                  <PricingCatalogWorkspace routeVersionId={routeVersionId} />
                </AuthContext.Provider>
              </ToastProvider>
            </MemoryRouter>
          );
          await Promise.resolve();
        });
      };

      await renderVersion('launch-2026-12');
      await renderVersion('standard-2026-11');

      await act(async () => {
        resolveSecond(
          new Response(
            JSON.stringify({
              ...sampleDetails,
              versionId: 'standard-2026-11',
              offer: 'STANDARD',
              firstPropertyMonthlyPaise: 9900,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.ok(container.textContent.includes('standard-2026-11'));

      // Now older first request resolves late — must be ignored
      await act(async () => {
        resolveFirst(
          new Response(JSON.stringify(sampleDetails), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.ok(container.textContent.includes('standard-2026-11'));
      assert.ok(!container.textContent.includes('Version launch-2026-12'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
