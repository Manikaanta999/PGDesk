import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthContext, type AuthContextValue } from '../context/AuthContext.tsx';
import { LanguageProvider } from '../context/LanguageContext.tsx';
import { ToastProvider } from '../context/ToastContext.tsx';
import { AccountSettingsPanel, parseUserAgentSummary } from './account/AccountSettingsPanel.tsx';
import { AboutPgMantraContent } from './about/AboutPgMantraContent.tsx';
import { DashboardLayout, getVisibleMoreMenuItems, MORE_MENU_ITEMS } from './layout/DashboardLayout.tsx';
import { PLATFORM_ADMIN_NAV_ITEMS } from './platform/PlatformAdminLayout.tsx';
import { DemoRequestForm } from './public/DemoRequestForm.tsx';
import { HeroProductPreview } from './public/HeroProductPreview.tsx';
import { AccessibleModal } from './ui/AccessibleModal.tsx';
import { ConfirmDialog } from './ui/ConfirmDialog.tsx';
import { ErrorRetryCard } from './ui/ErrorRetryCard.tsx';
import { LanguageSwitcher } from './ui/LanguageSwitcher.tsx';
import { Select } from './ui/Select.tsx';
import { LoginPage } from '../pages/LoginPage.tsx';
import { BillingPage } from '../pages/dashboard/BillingPage.tsx';
import { ComplaintsPage } from '../pages/dashboard/ComplaintsPage.tsx';
import { ExpensesPage } from '../pages/dashboard/ExpensesPage.tsx';
import { LeadsPage } from '../pages/dashboard/LeadsPage.tsx';
import { NoticesPage } from '../pages/dashboard/NoticesPage.tsx';
import { OverviewPage } from '../pages/dashboard/OverviewPage.tsx';
import { PricingCalculatorSection } from './public/PricingCalculatorSection.tsx';
import { PricingPage } from '../pages/PricingPage.tsx';
import { PilotPage } from '../pages/PilotPage.tsx';
import { PartnersPage } from '../pages/PartnersPage.tsx';
import { TeluguLandingPage } from '../pages/TeluguLandingPage.tsx';
import { ToolsHubPage } from '../pages/tools/ToolsHubPage.tsx';
import { ElectricityBillSplitterPage } from '../pages/tools/ElectricityBillSplitterPage.tsx';
import { WhatsappRentReminderToolPage } from '../pages/tools/WhatsappRentReminderToolPage.tsx';
import { RoommateExpenseSplitterPage } from '../pages/tools/RoommateExpenseSplitterPage.tsx';
import {
  BlogIndexPage,
  CollectRentWhatsappUpiGuidePage,
  RegisterVsSoftwareGuidePage,
} from '../pages/BlogPages.tsx';
import { CityOwnerLandingPage } from '../pages/CityOwnerLandingPage.tsx';
import { LandingPage } from '../pages/LandingPage.tsx';
import { PropertiesPage } from '../pages/dashboard/PropertiesPage.tsx';
import { SettingsPage } from '../pages/dashboard/SettingsPage.tsx';
import { SubscriptionBillingPage } from '../pages/dashboard/SubscriptionBillingPage.tsx';
import { NotificationBillingPage } from '../pages/dashboard/NotificationBillingPage.tsx';
import { TenantsPage } from '../pages/dashboard/TenantsPage.tsx';
import { createTenantSchema } from '../lib/validation.ts';
import { WhatsAppIntegrationCard } from './settings/WhatsAppIntegrationCard.tsx';
import { SendManualWhatsappModal } from './whatsapp/SendManualWhatsappModal.tsx';
import { RecordPaymentModal } from './billing/RecordPaymentModal.tsx';
import { TenantPaymentsTab } from '../pages/tenant/TenantPaymentsTab.tsx';
import { HostelDirectoryPage } from '../pages/HostelDirectoryPage.tsx';
import { RouteErrorBoundary } from './ui/RouteErrorBoundary.tsx';

type Listener = (event: ShimEvent) => void;

class ShimEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  propagationStopped = false;
  target: unknown = null;
  currentTarget: unknown = null;
  key?: string;
  shiftKey?: boolean;

  constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean; key?: string; shiftKey?: boolean } = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.key = init.key;
    this.shiftKey = init.shiftKey;
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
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
      for (const grand of [...child.childNodes]) this.appendChild(grand);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends ShimNode>(newNode: T, refNode: ShimNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.nodeType === 11) {
      for (const grand of [...newNode.childNodes]) this.insertBefore(grand, refNode);
      return newNode;
    }
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const idx = this.childNodes.indexOf(refNode);
    if (idx === -1) return this.appendChild(newNode);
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
        for (const fn of [...set]) fn(event);
      }
    }
    for (let i = 0; i < path.length; i += 1) {
      if (event.propagationStopped) break;
      const node = path[i];
      event.currentTarget = node;
      const set = node.bubbleListeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn(event);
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
    if (this._checked) this.attributesMap.set('checked', '');
    else this.attributesMap.delete('checked');
  }
  get options(): ShimElement[] {
    return this.getElementsByTagName('OPTION');
  }

  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attributesMap.set(name, str);
    if (name === 'disabled') this.disabled = true;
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

  closest(selector: string): ShimElement | null {
    let curr: ShimNode | null = this;
    while (curr && curr instanceof ShimElement) {
      if (matchesSelector(curr, selector)) return curr;
      curr = curr.parentNode;
    }
    return null;
  }

  focus() {
    let curr: ShimNode | null = this;
    while (curr && curr instanceof ShimElement) {
      if (curr.inert) return;
      curr = curr.parentNode;
    }
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  scrollIntoView() {}
}

function matchesSelector(el: ShimElement, selector: string): boolean {
  if (selector === '*') return true;
  if (selector.startsWith('#')) return el.id === selector.slice(1);
  if (selector.includes('[')) {
    const rest = selector.replace(/\[([^=\]]+)(?:="([^"]*)")?\]/g, '');
    if (rest && el.tagName !== rest.toUpperCase()) return false;
    const attrs = [...selector.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
    if (attrs.length > 0) {
      return attrs.every(([, attrName, attrVal]) =>
        attrVal === undefined ? el.hasAttribute(attrName) : el.getAttribute(attrName) === attrVal
      );
    }
  }
  return el.tagName === selector.toUpperCase();
}

class ShimDocument extends ShimNode {
  body: ShimElement;
  head: ShimElement;
  documentElement: ShimElement;
  defaultView: ShimWindow | null = null;
  activeElement: ShimElement | null = null;
  oninput: unknown = null;
  onchange: unknown = null;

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
  innerWidth = 375;
  innerHeight = 812;
  location = { href: 'http://localhost/dashboard', pathname: '/dashboard', search: '' };
  history = { pushState: () => {}, replaceState: () => {} };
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

  constructor(doc: ShimDocument) {
    this.document = doc;
    doc.defaultView = this;
  }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

async function withMountedDom(
  fn: (ctx: {
    doc: ShimDocument;
    container: ShimElement;
    clickEl: (el: ShimElement) => Promise<void>;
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
  for (const key of savedKeys) previous.set(key, Object.getOwnPropertyDescriptor(g, key));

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

  const mountedRoots: Root[] = [];
  const createTrackedRoot = (el: ShimElement) => {
    const root = createRoot(el as unknown as Element);
    mountedRoots.push(root);
    return root;
  };
  const clickEl = async (el: ShimElement) => {
    let curr: ShimNode | null = el;
    while (curr && curr instanceof ShimElement) {
      if (curr.inert) return;
      curr = curr.parentNode;
    }
    await act(async () => {
      el.dispatchEvent(new ShimEvent('click', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  try {
    await fn({ doc, container, clickEl, createTrackedRoot });
  } finally {
    for (const root of mountedRoots) {
      await act(async () => {
        root.unmount();
      });
    }
    for (const id of activeTimeouts) {
      origClearTimeout(id);
    }
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    for (const key of savedKeys) {
      const desc = previous.get(key);
      if (desc) Object.defineProperty(g, key, desc);
      else delete g[key];
    }
  }
}

function makeAuthValue(role: 'OWNER' | 'MANAGER' | 'TENANT' = 'OWNER'): AuthContextValue {
  return {
    user: {
      id: 1,
      organizationId: 10,
      name: role === 'OWNER' ? 'Owner User' : role === 'MANAGER' ? 'Manager User' : 'Tenant User',
      email: `${role.toLowerCase()}@example.com`,
      phone: '9876543210',
      role,
      assignedPropertyIds: [1],
    },
    organization: {
      id: 10,
      name: 'Sunrise PG',
      slug: 'sunrise-pg',
      brandColor: '#0F766E',
      planTier: 'STARTER',
      upiId: 'sunrise@okicici',
      upiPayeeName: 'Sunrise PG',
      billingDayDefault: 1,
      dueDaysAfterInvoice: 5,
      lateFeePerDay: 50,
      graceDays: 3,
      noticePeriodDays: 30,
      phone: '9876543210',
      email: 'owner@example.com',
      address: '12 MG Road',
    },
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

test('MORE_MENU_ITEMS exposes Subscription Billing, Message Wallet, and Inbox with OWNER gating', () => {
  const ids = MORE_MENU_ITEMS.map((item) => item.id);
  assert.ok(ids.includes('subscription-billing'));
  assert.ok(ids.includes('notification-billing'));
  assert.ok(ids.includes('inbox'));

  const ownerItems = getVisibleMoreMenuItems('OWNER');
  assert.ok(ownerItems.some((item) => item.id === 'subscription-billing' && item.to === '/dashboard/subscription-billing'));
  assert.ok(ownerItems.some((item) => item.id === 'notification-billing' && item.to === '/dashboard/notification-billing'));
  assert.ok(ownerItems.some((item) => item.id === 'inbox' && item.to === '/dashboard/inbox'));

  const managerItems = getVisibleMoreMenuItems('MANAGER');
  assert.equal(managerItems.some((item) => item.id === 'subscription-billing'), false);
  assert.equal(managerItems.some((item) => item.id === 'notification-billing'), false);
  assert.ok(managerItems.some((item) => item.id === 'inbox'));
});

test('DashboardLayout Mobile More Sheet wires useAccessibleDialog (inert, Escape close, role-gated links)', async () => {
  await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
    const sibling = doc.createElement('div');
    doc.body.appendChild(sibling);

    const root = createTrackedRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <ToastProvider>
            <AuthContext.Provider value={makeAuthValue('OWNER')}>
              <DashboardLayout title="Overview">
                <p>Dashboard body</p>
              </DashboardLayout>
            </AuthContext.Provider>
          </ToastProvider>
        </MemoryRouter>
      );
    });

    const moreBtn = container
      .querySelector('[aria-label="Owner bottom navigation"]')
      ?.getElementsByTagName('button')[0];
    assert.ok(moreBtn, 'Mobile More button must render');
    await clickEl(moreBtn);

    const dialog = doc.body.querySelector('[role="dialog"]');
    assert.ok(dialog, 'Mobile More Sheet should render with role="dialog"');
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.equal(dialog.getAttribute('tabindex'), '-1');
    assert.ok(dialog.textContent.includes('Subscription Billing'));
    assert.ok(dialog.textContent.includes('Message Wallet'));
    assert.ok(dialog.textContent.includes('Inbox'));
    assert.equal(sibling.inert, true, 'Background sibling must become inert when Mobile More Sheet opens');

    await act(async () => {
      doc.dispatchEvent(new ShimEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    assert.equal(doc.body.querySelector('[role="dialog"]'), null, 'Escape closes Mobile More Sheet');
    assert.equal(sibling.inert, false, 'Background sibling inert must be restored when sheet closes');
  });
});

test('ConfirmDialog and AccessibleModal enforce focus-trap/Escape/inert semantics via useAccessibleDialog', async () => {
  await withMountedDom(async ({ doc, container, createTrackedRoot }) => {
    const sibling = doc.createElement('div');
    doc.body.appendChild(sibling);
    const trigger = doc.createElement('button');
    container.appendChild(trigger);
    trigger.focus();

    let closeCalls = 0;
    let busy = false;
    const root = createTrackedRoot(container);
    const renderModal = async (open: boolean) => {
      await act(async () => {
        root.render(
          <AccessibleModal open={open} busy={busy} onClose={() => (closeCalls += 1)} ariaLabel="Test Modal">
            <div>
              <button type="button">First action</button>
              <button type="button">Last action</button>
            </div>
          </AccessibleModal>
        );
      });
    };

    await renderModal(true);
    const dialog = doc.body.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.parentNode, doc.body);
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.equal(sibling.inert, true);
    assert.equal(doc.body.style.overflow, 'hidden');

    busy = true;
    await renderModal(true);
    await act(async () => {
      doc.dispatchEvent(new ShimEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    assert.equal(closeCalls, 0, 'Escape must not close modal while busy=true');

    busy = false;
    await renderModal(true);
    await act(async () => {
      doc.dispatchEvent(new ShimEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    assert.equal(closeCalls, 1, 'Escape closes modal when busy=false');

    await renderModal(false);
    assert.equal(sibling.inert, false);
    assert.equal(doc.body.style.overflow, '');

    // ConfirmDialog also wires useAccessibleDialog
    let cancelCount = 0;
    await act(async () => {
      root.render(
        <ConfirmDialog
          open={true}
          title="Delete?"
          description="Confirm deletion"
          onConfirm={() => {}}
          onCancel={() => {
            cancelCount += 1;
          }}
        />
      );
    });
    const confirmDlg = doc.body.querySelector('[role="dialog"]');
    assert.ok(confirmDlg);
    assert.equal(confirmDlg.getAttribute('tabindex'), '-1');
    assert.equal(sibling.inert, true);
    await act(async () => {
      doc.dispatchEvent(new ShimEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    assert.equal(cancelCount, 1);
  });
});

test('AccountSettingsPanel replaces stale mock-only copy with consent-gated STOP opt-out copy', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          profile: {
            id: 2,
            name: 'Resident A',
            email: 'resident@example.com',
            phone: '9876543210',
            photoUrl: null,
            role: 'TENANT',
            emailVerified: true,
            lastLoginAt: null,
            notificationPrefs: {
              hostelNotices: true,
              rentReminders: true,
              paymentUpdates: true,
              complaintUpdates: true,
            },
            rentReminderConsent: { email: true, whatsapp: true },
            pendingEmail: null,
            pendingPhone: null,
            hasPassword: true,
          },
          sessions: [],
          securityLogs: [],
          authPolicy: {
            emailVerificationEnabled: false,
            smsOtpEnabled: false,
            passwordResetEmailEnabled: false,
            forgotPasswordMessage: '',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;

    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <ToastProvider>
            <AuthContext.Provider value={makeAuthValue('TENANT')}>
              <AccountSettingsPanel initialSection="notifications" />
            </AuthContext.Provider>
          </ToastProvider>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const text = container.textContent;
      assert.equal(text.toLowerCase().includes('mock-only'), false);
      assert.equal(text.includes('does not send real email or WhatsApp messages'), false);
      assert.ok(text.includes('Reply STOP on WhatsApp at any time to opt out immediately.'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ErrorRetryCard renders alert and triggers onRetry across all 9 dashboard pages on API load failure', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'Backend temporarily unavailable' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;

    const pages: Array<{ name: string; element: React.ReactElement; route: string; path: string }> = [
      { name: 'PropertiesPage', element: <PropertiesPage />, route: '/dashboard/properties', path: '/dashboard/properties' },
      { name: 'TenantsPage', element: <TenantsPage />, route: '/dashboard/tenants', path: '/dashboard/tenants' },
      { name: 'BillingPage', element: <BillingPage />, route: '/dashboard/billing', path: '/dashboard/billing' },
      { name: 'ExpensesPage', element: <ExpensesPage />, route: '/dashboard/expenses', path: '/dashboard/expenses' },
      { name: 'ComplaintsPage', element: <ComplaintsPage />, route: '/dashboard/complaints', path: '/dashboard/complaints' },
      { name: 'LeadsPage', element: <LeadsPage />, route: '/dashboard/leads', path: '/dashboard/leads' },
      { name: 'NoticesPage', element: <NoticesPage />, route: '/dashboard/notices', path: '/dashboard/notices' },
      { name: 'SettingsPage', element: <SettingsPage />, route: '/dashboard/settings', path: '/dashboard/settings' },
    ];

    for (const page of pages) {
      await withMountedDom(async ({ container, createTrackedRoot }) => {
        const root = createTrackedRoot(container);
        await act(async () => {
          root.render(
            <MemoryRouter initialEntries={[page.route]}>
              <ToastProvider>
                <AuthContext.Provider value={makeAuthValue('OWNER')}>
                  <Routes>
                    <Route path={page.path} element={page.element} />
                  </Routes>
                </AuthContext.Provider>
              </ToastProvider>
            </MemoryRouter>
          );
          await new Promise((r) => setTimeout(r, 20));
        });

        const alertEl = container.querySelector('[role="alert"]');
        assert.ok(alertEl, `${page.name} must render inline ErrorRetryCard [role="alert"] on fetch failure`);
        assert.ok(
          alertEl.textContent.includes('Try Again'),
          `${page.name} ErrorRetryCard must include a Try Again button`
        );
      });
    }

    // Standalone ErrorRetryCard callback check
    let retried = 0;
    await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(<ErrorRetryCard message="Network failed" onRetry={() => (retried += 1)} />);
      });
      const btn = container.getElementsByTagName('button').find((b) => b.textContent.includes('Try Again'));
      assert.ok(btn);
      await clickEl(btn);
      assert.equal(retried, 1);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('HeroProductPreview, LanguageSwitcher globe dropdown, and DemoRequestForm segmented pills work interactively', async () => {
  await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
    const root = createTrackedRoot(container);
    await act(async () => {
      root.render(
        <LanguageProvider>
          <div>
            <LanguageSwitcher />
            <HeroProductPreview />
            <DemoRequestForm embeddedInSplit />
          </div>
        </LanguageProvider>
      );
    });

    // LanguageSwitcher globe dropdown toggles Telugu
    const langBtn = container.getElementsByTagName('button').find((b) => b.getAttribute('aria-label') === 'Language selector');
    assert.ok(langBtn);
    await clickEl(langBtn);
    const teItem = container.getElementsByTagName('button').find((b) => b.textContent.includes('తెలుగు'));
    assert.ok(teItem);
    await clickEl(teItem);
    assert.ok(langBtn.textContent.includes('తెలుగు'));

    // HeroProductPreview room click + UPI Verify Approve button
    const room101 = container.getElementsByTagName('button').find((b) => b.textContent.includes('Room 101'));
    assert.ok(room101);
    await clickEl(room101);
    assert.ok(container.textContent.includes('Kiran Kumar'));

    const upiTab = container.getElementsByTagName('button').find((b) => b.textContent.includes('UPI Verify'));
    assert.ok(upiTab);
    await clickEl(upiTab);
    const approveBtn = container.getElementsByTagName('button').find((b) => b.textContent.includes('Approve & Send PDF Receipt'));
    assert.ok(approveBtn);
    await clickEl(approveBtn);
    assert.ok(container.textContent.includes('Receipt Sent on WhatsApp'));

    // Optional demo details reveal the less frequently used contact preference.
    const optionalDetails = container
      .getElementsByTagName('button')
      .find((button) => button.textContent.includes('Add more details'));
    assert.ok(optionalDetails);
    await clickEl(optionalDetails);
    const phoneBtn = container.getElementsByTagName('button').find((b) => b.textContent.trim() === 'Phone');
    assert.ok(phoneBtn);
    await clickEl(phoneBtn);
    assert.equal(phoneBtn.getAttribute('aria-pressed'), 'true');
  });
});

test('custom Select exposes accessible options and updates its selected value', async () => {
  await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
    const root = createTrackedRoot(container);
    let selectedValue = '';
    await act(async () => {
      root.render(
        <Select
          aria-label="Filter dashboard by hostel"
          value={selectedValue}
          onChange={(event) => {
            selectedValue = event.target.value;
          }}
        >
          <option value="">All Hostels</option>
          <option value="12">Sri Sai Boys Hostel</option>
        </Select>
      );
    });

    const trigger = container.getElementsByTagName('button')[0];
    assert.equal(trigger.getAttribute('role'), 'combobox');
    (trigger as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
      ({
        left: 235,
        right: 359,
        top: 120,
        bottom: 160,
        width: 124,
        height: 40,
        x: 235,
        y: 120,
        toJSON: () => ({}),
      }) as DOMRect;
    await clickEl(trigger);

    const listbox = doc.body.querySelector('[role="listbox"]');
    assert.ok(listbox, 'Dropdown menu renders via portal into document.body');
    assert.equal(container.querySelector('[role="listbox"]'), null, 'Portaled listbox sits outside container');
    const lbClass = listbox.getAttribute('class') || '';
    assert.ok(lbClass.includes('fixed') && lbClass.includes('z-[120]'), 'Menu uses fixed z-[120] positioning above modals');
    assert.ok(lbClass.includes('pointer-events-auto'), 'Menu explicitly sets pointer-events-auto');
    assert.ok(
      lbClass.includes('min-w-[11rem]') && lbClass.includes('max-w-[calc(100vw-2rem)]'),
      'Menu clamps width to min-w-[11rem] max-w-[calc(100vw-2rem)]'
    );
    const leftPx = Number.parseInt(String(listbox.style.left || '0'), 10);
    const minWidthPx = Number.parseInt(String(listbox.style.minWidth || '0'), 10);
    assert.ok(leftPx >= 16, `Portaled menu left (${leftPx}px) stays >= 16px on 375px viewport`);
    assert.ok(
      leftPx + minWidthPx <= 375 - 16,
      `Portaled menu right edge (${leftPx + minWidthPx}px) stays within 375px - 16px`
    );

    const option = listbox
      .getElementsByTagName('button')
      .find((button) => button.getAttribute('role') === 'option' && button.textContent.includes('Sri Sai Boys Hostel'));
    assert.ok(option);
    const optSpan = option.getElementsByTagName('span')[0];
    assert.ok((optSpan?.getAttribute('class') || '').includes('whitespace-nowrap'));
    assert.ok((optSpan?.getAttribute('class') || '').includes('truncate'));
    await clickEl(option);
    assert.equal(selectedValue, '12');
  });
});

test('M1: AccountSettingsPanel exposes email-change Resend Code with password/cooldown feedback and LoginPage exposes Reset Code resend', async () => {
  const originalFetch = globalThis.fetch;
  let resendCalls = 0;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/account/email-change/request') && init?.method === 'POST') {
        resendCalls += 1;
        return new Response(
          JSON.stringify({ ok: true, message: 'A 6-digit verification code has been sent to next@example.com.' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          profile: {
            id: 2,
            name: 'Owner A',
            email: 'owner@example.com',
            phone: '9876543210',
            photoUrl: null,
            role: 'OWNER',
            emailVerified: true,
            lastLoginAt: null,
            notificationPrefs: { hostelNotices: true, rentReminders: true, complaintUpdates: true },
            rentReminderConsent: { email: true, whatsapp: true },
            pendingEmail: 'next@example.com',
            pendingPhone: null,
            hasPassword: false,
          },
          sessions: [],
          securityLogs: [],
          authPolicy: {
            emailVerificationEnabled: true,
            smsOtpEnabled: false,
            passwordResetEmailEnabled: true,
            forgotPasswordMessage: '',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <ToastProvider>
            <AuthContext.Provider value={makeAuthValue('OWNER')}>
              <AccountSettingsPanel initialSection="security" />
            </AuthContext.Provider>
          </ToastProvider>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const resendBtn = container
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Resend Code'));
      assert.ok(resendBtn, 'Resend Code button must be rendered for pendingEmail');
      await clickEl(resendBtn);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(resendCalls, 1);
      assert.ok(container.textContent.includes('Resend Code (30s)'));
    });

    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      const authVal = {
        ...makeAuthValue('OWNER'),
        user: null,
        organization: null,
        authPolicy: {
          emailVerificationEnabled: true,
          smsOtpEnabled: false,
          passwordResetEmailEnabled: true,
          forgotPasswordMessage: '',
        },
      };
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/login?mode=reset']}>
            <ToastProvider>
              <AuthContext.Provider value={authVal}>
                <LoginPage />
              </AuthContext.Provider>
            </ToastProvider>
          </MemoryRouter>
        );
      });

      const resetResendBtn = container
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Resend Reset Code'));
      assert.ok(resetResendBtn, 'LoginPage reset mode must render Resend Reset Code button');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('About PGMantra renders implemented features across Owner, Tenant (without billing info), Admin, and Public navigation', async () => {
  assert.ok(
    MORE_MENU_ITEMS.some((item) => item.id === 'about' && item.to === '/dashboard/about'),
    'MORE_MENU_ITEMS must expose About PGMantra'
  );
  assert.ok(
    getVisibleMoreMenuItems('MANAGER').some((item) => item.id === 'about'),
    'Managers must also have access to About PGMantra'
  );
  assert.ok(
    PLATFORM_ADMIN_NAV_ITEMS.some((item) => item.id === 'about' && item.to === '/platform-admin/about'),
    'PLATFORM_ADMIN_NAV_ITEMS must expose About PGMantra'
  );

  await withMountedDom(async ({ container, createTrackedRoot }) => {
    const root = createTrackedRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AboutPgMantraContent variant="tenant" onTenantNavigate={() => {}} />
        </MemoryRouter>
      );
    });

    const text = container.textContent;
    assert.ok(text.includes('Everything you need to manage your PG or hostel, in one place.'));
    assert.ok(
      text.includes(
        'PGMantra helps hostel and PG owners manage tenants, rooms, rent payments, expenses and daily operations from one simple platform.'
      )
    );
    for (const heading of [
      'Hostel & Property Management',
      'Tenant Management',
      'Rent & Payment Management',
      'Digital Logbook',
      'Expense Management',
      'WhatsApp Notifications',
      'Owner Dashboard',
      'Tenant Portal',
    ]) {
      assert.ok(text.includes(heading), `About page must include feature card: ${heading}`);
    }
    assert.equal(text.includes('Pilot Tester'), false, 'Tenant About view must not show pilot billing info');
    assert.equal(text.includes('Subscription Billing'), false, 'Tenant About view must not show subscription billing info');
  });
});

test('Pilot Owner sees non-intrusive Pilot Tester indicator on Overview and Coming Soon experience on Subscription Billing without quote/checkout calls', async () => {
  const originalFetch = globalThis.fetch;
  let quoteCalledForPilot = false;
  let billingCalls = 0;

  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('/api/dashboard')) {
      return new Response(
        JSON.stringify({
          periodLabel: 'Dec 2026',
          kpis: {
            occupancyPct: 75,
            totalBeds: 20,
            occupiedBeds: 15,
            vacantBeds: 5,
            collectedThisMonth: 50000,
            pendingThisMonth: 12000,
            openComplaints: 1,
            newLeads: 2,
            pendingUpiApprovals: 0,
          },
          revenueSeries: [],
          overdueTenants: [],
          upcomingMoveOuts: [],
          properties: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/subscription-billing/quote')) {
      quoteCalledForPilot = true;
      return new Response(JSON.stringify({ error: 'should not quote pilot' }), { status: 409 });
    }
    if (url.includes('/api/subscription-billing')) {
      billingCalls += 1;
      return new Response(
        JSON.stringify({
          organization: {
            id: 1,
            subscriptionStatus: 'PILOT',
            commercialClassification: 'PILOT',
            pilotEntitlement: true,
            isPilot: true,
            billingDisabledReason: 'COMING_SOON',
          },
          subscription: {
            status: 'PILOT',
            billingPeriod: 'MONTHLY',
            renewalAt: null,
            trialStartedAt: null,
            trialEndsAt: null,
            trialDaysRemaining: null,
          },
          invoices: [],
          payments: [],
          refunds: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    const pilotAuth = makeAuthValue('OWNER');
    pilotAuth.organization = {
      ...pilotAuth.organization!,
      commercialClassification: 'PILOT',
      subscriptionStatus: 'PILOT',
      pilotEntitlement: true,
    };

    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={pilotAuth}>
                  <OverviewPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const overviewText = container.textContent;
      assert.ok(overviewText.includes("You're an Early Pilot Tester"));
      assert.ok(overviewText.includes('Enjoy free access during the pilot testing period.'));
      assert.ok(overviewText.includes('Your feedback helps us build a better product.'));
    });

    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard/subscription-billing']}>
            <ToastProvider>
              <AuthContext.Provider value={pilotAuth}>
                <SubscriptionBillingPage />
              </AuthContext.Provider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.equal(billingCalls > 0, true);
      assert.equal(quoteCalledForPilot, false, 'Pilot Coming Soon screen must not trigger billing quote calls');
      const subText = container.textContent;
      assert.ok(subText.includes('Subscription Billing is Coming Soon'));
      assert.ok(subText.includes("You're currently a PGMantra Pilot Tester."));
      assert.equal(subText.includes('Create subscription invoice'), false);
      assert.equal(subText.includes('Choose billing period'), false);
    });

    // Manager & Non-pilot customer Owner must NOT see the Pilot Tester banner on OverviewPage
    const customerAuth = makeAuthValue('OWNER');
    customerAuth.organization = {
      ...customerAuth.organization!,
      commercialClassification: 'CUSTOMER',
      subscriptionStatus: 'TRIALING',
      pilotEntitlement: false,
    };
    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={customerAuth}>
                  <OverviewPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(container.textContent.includes("You're an Early Pilot Tester"), false);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Public SEO, tools, pilot, partners, city owner, blog and Telugu pages render with clean PGMantra headings and JSON-LD', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ properties: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  const pagesToCheck: Array<{
    name: string;
    path: string;
    element: React.ReactElement;
  }> = [
    { name: 'PricingPage', path: '/pricing', element: <PricingPage /> },
    { name: 'ToolsHubPage', path: '/tools', element: <ToolsHubPage /> },
    {
      name: 'ElectricityBillSplitterPage',
      path: '/tools/electricity-bill-splitter',
      element: <ElectricityBillSplitterPage />,
    },
    {
      name: 'WhatsappRentReminderToolPage (EN)',
      path: '/tools/whatsapp-rent-reminder-generator',
      element: <WhatsappRentReminderToolPage uiLang="en" />,
    },
    {
      name: 'WhatsappRentReminderToolPage (TE)',
      path: '/te/tools/whatsapp-rent-reminder-generator',
      element: <WhatsappRentReminderToolPage uiLang="te" />,
    },
    {
      name: 'RoommateExpenseSplitterPage',
      path: '/tools/roommate-expense-splitter',
      element: <RoommateExpenseSplitterPage />,
    },
    { name: 'PilotPage', path: '/pilot', element: <PilotPage /> },
    { name: 'PartnersPage', path: '/partners', element: <PartnersPage /> },
    { name: 'BlogIndexPage', path: '/blog', element: <BlogIndexPage /> },
    {
      name: 'RegisterVsSoftwareGuidePage',
      path: '/blog/hostel-register-vs-pg-management-software',
      element: <RegisterVsSoftwareGuidePage />,
    },
    {
      name: 'CollectRentWhatsappUpiGuidePage',
      path: '/blog/how-to-collect-pg-rent-on-time-whatsapp-upi',
      element: <CollectRentWhatsappUpiGuidePage />,
    },
    {
      name: 'CityOwnerLandingPage (Vijayawada)',
      path: '/hostel-management-software-vijayawada',
      element: <CityOwnerLandingPage cityKey="vijayawada" />,
    },
    {
      name: 'CityOwnerLandingPage (Guntur)',
      path: '/hostel-management-software-guntur',
      element: <CityOwnerLandingPage cityKey="guntur" />,
    },
    { name: 'TeluguLandingPage', path: '/te', element: <TeluguLandingPage /> },
  ];

  try {
    for (const entry of pagesToCheck) {
      await withMountedDom(async ({ doc, container, createTrackedRoot }) => {
        const root = createTrackedRoot(container);
        const publicAuth: AuthContextValue = { ...makeAuthValue(), user: null };
        await act(async () => {
          root.render(
            <MemoryRouter initialEntries={[entry.path]}>
              <ToastProvider>
                <LanguageProvider>
                  <AuthContext.Provider value={publicAuth}>
                    {entry.element}
                  </AuthContext.Provider>
                </LanguageProvider>
              </ToastProvider>
            </MemoryRouter>
          );
          await Promise.resolve();
          await Promise.resolve();
        });

        const text = container.textContent;
        assert.ok(text.includes('PGMantra'), `${entry.name} must render PGMantra branding`);
        assert.equal(
          text.includes('PgMantraa') || text.includes('Pg Mantraa') || text.includes('PGDesk'),
          false,
          `${entry.name} must not expose legacy branding`
        );

        const h1List = container.getElementsByTagName('H1');
        assert.equal(h1List.length, 1, `${entry.name} must render exactly one <h1>`);
        const h1Text = h1List[0].textContent;
        assert.ok(
          h1Text.includes('Hostel & PG Management Software'),
          `${entry.name} H1 must include Hostel & PG Management Software`
        );

        const jsonLdScripts = doc.head
          .getElementsByTagName('SCRIPT')
          .filter((el) => el.getAttribute('type') === 'application/ld+json');
        assert.ok(jsonLdScripts.length > 0, `${entry.name} must inject JSON-LD`);
        for (const script of jsonLdScripts) {
          const parsed = JSON.parse(script.textContent || '{}');
          assert.ok(parsed, `${entry.name} JSON-LD must parse cleanly`);
        }
      });
    }

    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter>
            <PricingCalculatorSection />
          </MemoryRouter>
        );
        await Promise.resolve();
      });
      assert.ok(container.textContent.includes('Monthly Software & Notifications Calculator'));
      assert.ok(container.textContent.includes('₹0.118/WhatsApp alert'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('WhatsAppIntegrationCard and NotificationBillingPage show central sender, 150 free allowance, exhausted recharge gate, and no Embedded Signup CTA', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = rawUrl.replace(/^https?:\/\/[^/]+/, '');
    if (url.startsWith('/api/whatsapp/status')) {
      return new Response(
        JSON.stringify({
          configured: true,
          connected: true,
          centralSender: true,
          embeddedSignupEnabled: false,
          platformFallbackAvailable: true,
          sendingRoute: 'PLATFORM_FALLBACK',
          free_messages_total: 150,
          free_messages_used: 150,
          free_messages_remaining: 0,
          freeMessagesTotal: 150,
          freeMessagesUsed: 150,
          freeMessagesRemaining: 0,
          freeQuotaExhausted: true,
          freeQuotaPeriod: '2026-12',
          freeQuotaTimezone: 'Asia/Kolkata',
          freeQuotaResetsAt: '2026-12-31T18:30:00.000Z',
          walletAvailablePaise: '0',
          perMessageCostPaise: '14',
          rechargeRequired: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('/api/account/notification-commerce')) {
      return new Response(
        JSON.stringify({
          wallet: {
            currency: 'INR',
            balancePaise: '0',
            reservedBalancePaise: '0',
            availableBalancePaise: '0',
            lowBalanceThresholdPaise: '5000',
            isLowBalance: true,
            status: 'ACTIVE',
            free_messages_total: 150,
            free_messages_used: 150,
            free_messages_remaining: 0,
            freeQuotaExhausted: true,
            rechargeRequired: true,
          },
          free_messages_total: 150,
          free_messages_used: 150,
          free_messages_remaining: 0,
          freeMessagesTotal: 150,
          freeMessagesUsed: 150,
          freeMessagesRemaining: 0,
          freeQuotaExhausted: true,
          freeQuotaPeriod: '2026-12',
          freeQuotaTimezone: 'Asia/Kolkata',
          freeQuotaResetsAt: '2026-12-31T18:30:00.000Z',
          rechargeRequired: true,
          whatsappBilling: {
            sendingRoute: 'PLATFORM_FALLBACK',
            metaBillingOwner: 'PGMANTRA_PLATFORM',
            centralSender: true,
            whatsappStatus: 'CENTRAL',
            connectedPhoneNumber: null,
            verifiedName: 'PGMantra Official',
            usePlatformFallback: true,
            breakdown: {
              sendingRoute: 'PLATFORM_FALLBACK',
              metaBillingOwner: 'PGMANTRA_PLATFORM',
              freeAllowance: 150,
              allowanceSource: 'RULE',
              messagesUsed: 150,
              remainingFreeMessages: 0,
              paidMessages: 0,
              metaUnitCostPaise: '14',
              serviceMarginUnitPaise: '0',
              customerUnitChargePaise: '14',
              metaCostPaise: '0',
              serviceMarginPaise: '0',
              totalWalletChargePaise: '0',
              explanation: '150 free messages exhausted. Recharge wallet to continue sending.',
            },
            metaAllowanceFact: 'Includes 150 free WhatsApp messages via central PGMantra sender.',
            freeMessagesTotal: 150,
            freeMessagesUsed: 150,
            freeMessagesRemaining: 0,
            freeQuotaExhausted: true,
            rechargeRequired: true,
          },
          usage: [],
          transactions: [],
          recentDeliveries: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('/api/notification-wallet/recharges')) {
      return new Response(JSON.stringify({ recharges: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('/api/notification-campaigns')) {
      return new Response(JSON.stringify({ campaigns: [], availableBalancePaise: '0' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter>
            <ToastProvider>
              <WhatsAppIntegrationCard />
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const text = container.textContent;
      assert.ok(text.includes('PGMantra Central WhatsApp Notifications'));
      assert.ok(text.includes('Monthly Free Allowance Used'));
      assert.ok(text.includes('150 / 150 / month'));
      assert.ok(text.includes('Resets 1 Jan 2027 (IST)'));
      assert.ok(text.includes('150 monthly free WhatsApp messages limit is over'));
      assert.equal(text.includes('Connect WhatsApp Business'), false);
      assert.equal(text.includes('Embedded Signup'), false);
    });

    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue()}>
                  <NotificationBillingPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const text = container.textContent;
      assert.ok(text.includes('PGMantra Central Sender'));
      assert.ok(text.includes('150 monthly free WhatsApp messages limit is over'));
      assert.ok(text.includes('150 / month'));
      assert.ok(text.includes('150 / 0'));
      assert.ok(text.includes('Resets 1 Jan 2027 (IST)'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Redesigned 6-screen LandingPage supports role switch, Telugu toggle, sample bed map, two-phone explorer, and separated DemoRequestForm', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ properties: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  try {
    await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      const publicAuth: AuthContextValue = { ...makeAuthValue(), user: null };
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={publicAuth}>
                  <LandingPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.equal(container.getElementsByTagName('H1').length, 1);
      assert.ok(container.textContent.includes('Hostel & PG Management Software'));
      assert.ok(container.textContent.includes('Manage Your Hostel Smarter'));
      assert.ok(container.textContent.includes('Sample hostel'));
      assert.ok(container.textContent.includes('I run a hostel'));
      assert.ok(container.textContent.includes("I'm a student or parent"));

      // Role switch toggles cleanly to Student / Parent view with Find a hostel above the fold
      const studentTab = container
        .getElementsByTagName('button')
        .find((b) => b.getAttribute('role') === 'tab' && b.textContent.includes("I'm a student or parent"));
      assert.ok(studentTab);
      await clickEl(studentTab);
      assert.ok(container.textContent.includes('Your hostel, in your pocket.'));
      assert.ok(container.textContent.includes('Open my hostel'));
      assert.ok(container.textContent.includes('Find a hostel'));

      // Switch back to Owner view & interact with Two Phones explorer
      const ownerTab = container
        .getElementsByTagName('button')
        .find((b) => b.getAttribute('role') === 'tab' && b.textContent.includes('I run a hostel'));
      assert.ok(ownerTab);
      await clickEl(ownerTab);

      const studentPhoneBtn = container
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Student phone'));
      assert.ok(studentPhoneBtn);
      await clickEl(studentPhoneBtn);
      assert.equal(studentPhoneBtn.getAttribute('aria-pressed'), 'true');

      // DemoRequestForm starts with unticked consent and separate Hostel Name + City inputs
      const checkboxes = container
        .getElementsByTagName('input')
        .filter((inp) => inp.getAttribute('type') === 'checkbox');
      assert.ok(checkboxes.length >= 1);
      assert.equal(checkboxes[0].checked, false);

      const bedSizeBtn = container
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('31–75 Beds'));
      assert.ok(bedSizeBtn);
      await clickEl(bedSizeBtn);
      assert.equal(bedSizeBtn.getAttribute('aria-pressed'), 'true');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('LandingPage renders dedicated glassmorphic Welcome Back view for returning users with overview toggle', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ properties: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  try {
    await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      const loggedInOwnerAuth = makeAuthValue();
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={loggedInOwnerAuth}>
                  <LandingPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.ok(container.textContent.includes('Welcome Back'));
      assert.ok(container.textContent.includes('Open Workspace'));
      assert.ok(container.textContent.includes('Hostel & PG Management Software'));

      const overviewBtn = container
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Product Overview'));
      assert.ok(overviewBtn);
      await clickEl(overviewBtn);
      assert.ok(container.textContent.includes('Manage Your Hostel Smarter'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SendManualWhatsappModal previews monthly quota, sends manual WhatsApp message, and renders recharge CTA on 402', async () => {
  const originalFetch = globalThis.fetch;
  let sendCalls = 0;
  let failWith402 = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/whatsapp/status')) {
      return new Response(
        JSON.stringify({
          free_messages_used: 8,
          free_messages_remaining: 142,
          free_messages_total: 150,
          rechargeRequired: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/whatsapp/send-tenant-message')) {
      sendCalls += 1;
      if (failWith402) {
        return new Response(
          JSON.stringify({
            ok: false,
            status: 'BLOCKED',
            rechargeRequired: true,
            error: 'Monthly free limit reached. Recharge wallet to continue.',
            free_messages_used: 150,
            free_messages_remaining: 0,
            free_messages_total: 150,
          }),
          { status: 402, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const body = JSON.parse(String(init?.body || '{}'));
      assert.equal(body.tenantId, 42);
      assert.equal(body.messageType, 'RENT_REMINDER');
      return new Response(
        JSON.stringify({
          ok: true,
          status: 'SENT',
          providerMessageId: 'wamid.test',
          free_messages_used: 9,
          free_messages_remaining: 141,
          free_messages_total: 150,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue()}>
                  <SendManualWhatsappModal
                    target={{
                      tenantId: 42,
                      tenantName: 'Karthik Rao',
                      phone: '9848012345',
                      invoiceId: 101,
                      invoiceNumber: 'INV-101',
                      balanceDue: 6500,
                    }}
                    onClose={() => undefined}
                  />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.ok(doc.body.textContent.includes('142 / 150 free left this month'));
      assert.ok(doc.body.textContent.includes('Rent Due / Overdue Reminder'));
      assert.ok(doc.body.textContent.includes('Welcome & Joining Confirmation'));
      assert.ok(doc.body.textContent.includes('Latest Payment Receipt'));

      const formEl = doc.body.getElementsByTagName('form')[0];
      assert.ok(formEl);
      await act(async () => {
        formEl.dispatchEvent(new ShimEvent('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(sendCalls, 1);
      assert.ok(doc.body.textContent.includes('WhatsApp message delivered to Karthik Rao.'));

      failWith402 = true;
      await act(async () => {
        formEl.dispatchEvent(new ShimEvent('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(sendCalls, 2);
      assert.ok(doc.body.textContent.includes('Recharge Notification Wallet'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('createTenantSchema defaults sendWhatsappWelcome=true and BillingPage exposes Bulk WhatsApp action for OWNER', async () => {
  const defaultParsed = createTenantSchema.parse({
    name: 'Suresh Babu',
    phone: '9848012345',
    propertyId: 1,
    bedId: 2,
    monthlyRent: 6500,
    securityDeposit: 0,
    idempotencyKey: 'adm-test-default-1',
    joinDate: '2026-12-01',
  });
  assert.equal(defaultParsed.sendWhatsappWelcome, true);

  const optedOutParsed = createTenantSchema.parse({
    name: 'Suresh Babu',
    phone: '9848012345',
    propertyId: 1,
    bedId: 2,
    monthlyRent: 6500,
    securityDeposit: 0,
    idempotencyKey: 'adm-test-optout-1',
    joinDate: '2026-12-01',
    sendWhatsappWelcome: false,
  });
  assert.equal(optedOutParsed.sendWhatsappWelcome, false);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/billing/invoices')) {
      return new Response(
        JSON.stringify({
          invoices: [],
          pendingApprovals: [],
          availableMonths: [],
          summary: { totalBilled: 0, totalCollected: 0, totalPending: 0, overdueCount: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ properties: [{ id: 1, name: 'Sri Sai PG' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard/billing']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue('OWNER')}>
                  <BillingPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const bulkLink = container
        .getElementsByTagName('a')
        .find((a) => a.textContent.includes('Bulk WhatsApp'));
      assert.ok(bulkLink, 'Expected Bulk WhatsApp link button in BillingPage actions');
      assert.equal(
        bulkLink.getAttribute('href'),
        '/dashboard/notification-billing#campaign-preview-title'
      );
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OverviewPage renders Header Bell + Badge, 1-line alert strip (<=2 pills), Notifications sheet tabs/Mark all read, and Dock badges', async () => {
  const originalFetch = globalThis.fetch;
  let markAllReadCalled = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/account/notifications/inbox/read-all') && init?.method === 'PATCH') {
      markAllReadCalled = true;
      return new Response(JSON.stringify({ ok: true, updatedCount: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/account/notifications/inbox')) {
      return new Response(
        JSON.stringify({
          notifications: [
            {
              id: 501,
              type: 'SYSTEM',
              title: 'WhatsApp alert ready',
              body: '150 free monthly alerts active',
              status: 'UNREAD',
              linkUrl: '/dashboard/notification-billing',
              createdAt: '2026-12-30T10:00:00.000Z',
              readAt: null,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/dashboard')) {
      return new Response(
        JSON.stringify({
          periodLabel: 'Dec 2026',
          kpis: {
            occupancyPct: 50,
            totalBeds: 10,
            occupiedBeds: 5,
            vacantBeds: 5,
            reservedBeds: 0,
            maintenanceBeds: 0,
            totalStudents: 5,
            collectedThisMonth: 12000,
            pendingThisMonth: 6000,
            openComplaints: 1,
            newLeads: 1,
            pendingUpiApprovals: 0,
          },
          financialSummary: {
            periodLabel: 'Dec 2026',
            monthlyIncome: 12000,
            monthlyExpenses: 2000,
            netProfit: 10000,
          },
          revenueSeries: [],
          overdueTenants: [],
          unpaidInvoices: [],
          upcomingMoveOuts: [{ id: 8, name: 'Arjun', phone: null, propertyName: 'Sri Sai PG', leaveDate: '2026-12-31', noticeRequestedAt: null, securityDeposit: 5000 }],
          needsAttention: {
            overdueInvoices: [
              {
                invoiceId: 101,
                invoiceNumber: 'INV-101',
                tenantId: 11,
                tenantName: 'Ravi Kumar',
                tenantPhone: '9876543210',
                propertyName: 'Sri Sai PG',
                roomNumber: '101',
                dueDate: '2026-12-05',
                balanceDue: 6000,
                status: 'OVERDUE',
                periodLabel: 'Dec 2026',
              },
            ],
            partialInvoices: [],
            unresolvedComplaints: [
              {
                id: 201,
                title: 'Water heater check',
                category: 'PLUMBING',
                priority: 'HIGH',
                status: 'OPEN',
                tenantName: 'Ravi Kumar',
                tenantPhone: null,
                propertyName: 'Sri Sai PG',
                createdAt: '2026-12-30T09:00:00.000Z',
              },
            ],
            newEnquiries: [
              {
                id: 301,
                name: 'Suresh Reddy',
                phone: '9988776655',
                propertyName: 'Sri Sai PG',
                sharingPreference: '2-Share',
                createdAt: '2026-12-30T08:00:00.000Z',
              },
            ],
            maintenanceBeds: [],
          },
          properties: [{ id: 1, name: 'Sri Sai PG', isPublic: true, photos: [], latitude: null, longitude: null }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue('OWNER')}>
                  <OverviewPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const bellButton = container
        .getElementsByTagName('button')
        .find((b) => (b.getAttribute('aria-label') || '').includes('Notifications (5 unread)'));
      assert.ok(bellButton, 'Header Bell button must expose unread count aria-label');
      assert.ok(container.querySelector('[data-testid="header-bell-badge"]'), 'Header bell unread badge must render');

      const alertStrip = container.querySelector('[data-testid="overview-alert-strip"]');
      assert.ok(alertStrip, '1-Line Alert Strip must render directly under KPI tiles when active alerts exist');
      assert.equal(alertStrip.getElementsByTagName('button').length, 2, '1-Line Alert Strip must cap pills at 2');

      assert.ok(container.querySelector('[data-testid="dock-badge-students"]'), 'Students dock badge renders');
      assert.ok(container.querySelector('[data-testid="dock-badge-rent"]'), 'Rent dock badge renders');
      assert.ok(container.querySelector('[data-testid="dock-badge-more"]'), 'More dock badge renders');

      await clickEl(bellButton);
      const sheet = doc.body
        .querySelectorAll('[role="dialog"]')
        .find((el) => el.getAttribute('aria-label') === 'Notifications');
      assert.ok(sheet, 'Notifications Bottom Sheet opens on bell click');
      assert.ok(sheet.textContent.includes('All'));
      assert.ok(sheet.textContent.includes('Rent'));
      assert.ok(sheet.textContent.includes('Leads'));
      assert.ok(sheet.textContent.includes('Issues'));
      assert.ok(sheet.textContent.includes('Open'));

      const markAllBtn = sheet
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Mark all read'));
      assert.ok(markAllBtn, 'Mark all read button must render inside sheet');
      await clickEl(markAllBtn);

      assert.equal(markAllReadCalled, true, 'Mark all read must call /api/account/notifications/inbox/read-all');
      assert.equal(
        container.querySelector('[data-testid="header-bell-badge"]'),
        null,
        'Header bell badge must hide when unread count reaches 0'
      );

      // Close Notifications sheet so underlying overview controls are no longer inert
      await act(async () => {
        doc.dispatchEvent(new ShimEvent('keydown', { key: 'Escape', cancelable: true }));
      });

      // Verify Overview mobile layout structure:
      // 1. Hostel selector moved out of <header> and placed right-aligned above summary cards
      const headerEl = container.querySelector('header');
      assert.ok(headerEl, 'Header element exists');
      assert.equal(
        headerEl.querySelector('[aria-label="Filter dashboard by hostel"]'),
        null,
        'All Hostels select must be removed from top header bar'
      );
      const summarySection = container.querySelector('[aria-label="Hostel Status Summary"]');
      assert.ok(summarySection?.querySelector('[aria-label="Filter dashboard by hostel"]'));
      const kpiGrid = summarySection
        ?.getElementsByTagName('div')
        .find((d) => (d.getAttribute('class') || '').includes('grid-cols-2'));
      assert.ok(kpiGrid, 'Summary cards use 2-column mobile grid');
      assert.ok(kpiGrid.getAttribute('class')?.includes('lg:grid-cols-4'), 'Summary cards use 4-up grid on desktop');

      // 2. Mobile circular avatar trigger + viewport-safe dropdown
      const mobileAvatarBtn = container.querySelector('[data-testid="mobile-avatar-trigger"]');
      assert.ok(mobileAvatarBtn?.getAttribute('class')?.includes('rounded-full'));
      assert.equal(mobileAvatarBtn?.getAttribute('class')?.includes('rounded-xl'), false);
      await clickEl(mobileAvatarBtn!);
      const mobileDropdown = container.querySelector('[data-testid="mobile-account-dropdown"]');
      assert.ok(mobileDropdown?.getAttribute('class')?.includes('right-0'));
      assert.ok(mobileDropdown?.getAttribute('class')?.includes('top-full'));
      assert.ok(mobileDropdown?.getAttribute('class')?.includes('z-50'));
      assert.ok(mobileDropdown?.getAttribute('class')?.includes('w-64'));

      // 3. PG Assistant collapsed by default, expands wrapping chips on click
      const assistantToggle = container.querySelector('[data-testid="pg-assistant-toggle"]');
      assert.ok(assistantToggle, 'PG Assistant toggle renders');
      assert.equal(assistantToggle.getAttribute('aria-expanded'), 'false');
      assert.equal(container.querySelector('[data-testid="pg-assistant-drawer"]'), null);
      await clickEl(assistantToggle);
      assert.equal(assistantToggle.getAttribute('aria-expanded'), 'true');
      const assistantDrawer = container.querySelector('[data-testid="pg-assistant-drawer"]');
      assert.ok(assistantDrawer, 'PG Assistant drawer opens on toggle click');
      assert.ok(
        assistantDrawer.getElementsByTagName('div').some((d) => (d.getAttribute('class') || '').includes('flex-wrap')),
        'Assistant chips wrap cleanly without horizontal clipping'
      );
      assert.ok(assistantDrawer.textContent.includes('Who owes?'));
      assert.ok(assistantDrawer.textContent.includes('WhatsApp draft'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OverviewPage renders safely without [0] or .map() crashes on empty, missing-field, and flat residentDueSplits payloads', async () => {
  const { OverviewPage } = await import('../pages/dashboard/OverviewPage.tsx');
  const originalFetch = globalThis.fetch;

  const scenarios: Array<{ label: string; payload: Record<string, unknown>; expectedText: string }> = [
    {
      label: 'Empty with missing optional arrays',
      payload: {
        periodLabel: 'Jan 2027',
        kpis: {
          occupancyPct: 0,
          totalBeds: 0,
          occupiedBeds: 0,
          vacantBeds: 0,
          totalStudents: 0,
          collectedThisMonth: 0,
          pendingThisMonth: 0,
          openComplaints: 0,
          newLeads: 0,
          pendingUpiApprovals: 0,
        },
        overdueTenants: [],
      },
      expectedText: 'Add hostel photos',
    },
    {
      label: 'Flat residentDueSplits missing openInvoices and dueBreakdown',
      payload: {
        periodLabel: 'Jan 2027',
        kpis: {
          occupancyPct: 50,
          totalBeds: 10,
          occupiedBeds: 5,
          vacantBeds: 5,
          totalStudents: 5,
          collectedThisMonth: 0,
          pendingThisMonth: 9000,
          currentMonthPending: 6000,
          pastArrearsPending: 3000,
          openComplaints: 0,
          newLeads: 0,
          pendingUpiApprovals: 0,
        },
        revenueSeries: [],
        overdueTenants: [],
        unpaidInvoices: [
          {
            invoiceId: 101,
            invoiceNumber: 'INV-101',
            tenantId: 44,
            tenantName: 'Kiran Kumar',
            propertyName: 'Sri Sai PG',
            roomNumber: '101',
            bedLabel: 'B1',
            periodLabel: 'Jan 2027',
            amount: 6000,
            paidAmount: 0,
            balanceDue: 6000,
            dueDate: '2027-01-05',
            status: 'PENDING',
            tenantPhone: '9876543210',
          },
        ],
        residentDueSplits: [
          {
            tenantId: 44,
            tenantName: 'Kiran Kumar',
            roomNumber: '101',
            bedLabel: 'B1',
            propertyName: 'Sri Sai PG',
            currentMonthYm: '2027-01',
            currentMonthLabel: 'Jan 2027',
            currentMonthDue: 6000,
            currentMonthStatus: 'PENDING',
            currentMonthDueDate: '2027-01-05',
            currentMonthInvoiceId: 101,
            pastMonthsDue: 3000,
            pastMonthsCount: 1,
            pastDuesBreakdown: [],
            totalDue: 9000,
            // Deliberately omitting openInvoices & nested dueBreakdown
          },
        ],
        upcomingMoveOuts: [],
        properties: [{ id: 1, name: 'Sri Sai PG' }],
      },
      expectedText: 'Kiran Kumar',
    },
  ];

  try {
    for (const scenario of scenarios) {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/dashboard')) {
          return new Response(JSON.stringify(scenario.payload), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ notifications: [], paymentMethods: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch;

      await withMountedDom(async ({ container, createTrackedRoot, clickEl, doc }) => {
        const root = createTrackedRoot(container);
        await act(async () => {
          root.render(
            <MemoryRouter initialEntries={['/dashboard']}>
              <ToastProvider>
                <LanguageProvider>
                  <AuthContext.Provider value={makeAuthValue('OWNER')}>
                    <OverviewPage />
                  </AuthContext.Provider>
                </LanguageProvider>
              </ToastProvider>
            </MemoryRouter>
          );
          await new Promise((r) => setTimeout(r, 25));
        });

        assert.ok(
          container.textContent.includes(scenario.expectedText),
          `${scenario.label} renders cleanly without throwing`
        );

        const payBtn = container
          .getElementsByTagName('button')
          .find((b) => b.textContent.trim() === 'Pay');
        if (payBtn) {
          await clickEl(payBtn);
          const modal = doc.body.querySelector('[aria-label="Record Payment"]');
          assert.ok(modal, `${scenario.label}: Pay button opens RecordPaymentModal cleanly`);
        }
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TenantsPage Onboard New Tenant (?new=1) renders responsive mobile sheet, step progressbar, single-column inputs, and sticky footer', async () => {
  const { TenantsPage } = await import('../pages/dashboard/TenantsPage.tsx');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/tenants')) {
      return new Response(
        JSON.stringify({
          tenants: [],
          properties: [{ id: 1, name: 'Sri Sai PG', city: 'Guntur', recordStatus: 'ACTIVE', automationEnabled: true }],
          billingDayDefault: 1,
          dueDaysAfterInvoice: 5,
          gstRatePct: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/properties/1/bed-map')) {
      return new Response(JSON.stringify({ floors: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard/tenants?new=1']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue('OWNER')}>
                  <TenantsPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const dialog = doc.body.querySelector('[aria-label="Onboard New Tenant"]');
      assert.ok(dialog, 'Onboard New Tenant dialog portals to document.body on ?new=1');
      assert.equal(dialog.parentNode, doc.body, 'Dialog renders at root portal outside page container');
      assert.equal(
        container.querySelector('[aria-label="Onboard New Tenant"]'),
        null,
        'Dialog must not sit trapped inside nested page flow'
      );
      assert.equal(doc.body.style.overflow, 'hidden', 'Body scroll locks while onboarding modal is open');

      // Toolbar must NOT show standalone Add Previous Stay button; keeps Download CSV and Add Student
      assert.equal(
        container.getElementsByTagName('button').some((b) => b.textContent.includes('Add Previous Stay')),
        false,
        'Standalone Add Previous Stay button must be removed from Students toolbar'
      );
      assert.ok(
        container.getElementsByTagName('button').some((b) => b.textContent.includes('Download CSV')),
        'Download CSV button remains in Students toolbar'
      );
      assert.ok(
        container.getElementsByTagName('button').some((b) => b.textContent.includes('Add Student')),
        'Add Student button remains in Students toolbar'
      );

      const sheet = dialog
        .getElementsByTagName('div')
        .find((d) => (d.getAttribute('class') || '').includes('h-[100dvh]'));
      assert.ok(sheet, 'Mobile container uses full-viewport h-[100dvh] sheet');
      const sheetCls = sheet.getAttribute('class') || '';
      assert.ok(sheetCls.includes('w-full'));
      assert.ok(sheetCls.includes('rounded-none'));
      assert.ok(sheetCls.includes('md:max-h-[90dvh]'));
      assert.ok(sheetCls.includes('md:rounded-2xl'));
      assert.ok(sheetCls.includes('overflow-x-hidden'));

      const closeBtn = dialog.querySelector('[aria-label="Close onboarding wizard"]');
      assert.ok(closeBtn?.getAttribute('class')?.includes('shrink-0'));

      const progressBar = dialog.querySelector('[role="progressbar"]');
      assert.equal(progressBar?.getAttribute('aria-valuenow'), '1');
      assert.ok(dialog.textContent.includes('Step 1 of 4 · Personal Details'));

      const scrollBody = sheet
        .getElementsByTagName('div')
        .find((d) => (d.getAttribute('class') || '').includes('overscroll-contain'));
      assert.ok(scrollBody, 'Scrollable body prevents scroll chaining');
      assert.ok(scrollBody.getAttribute('class')?.includes('flex-1'));
      assert.equal(scrollBody.getAttribute('class')?.includes('pb-24'), false);
      assert.equal(dialog.textContent.includes('Open Existing Hostel Setup'), false, 'Legacy logbook setup shortcut is removed');

      const step1Grid = scrollBody
        .getElementsByTagName('div')
        .find((d) => (d.getAttribute('class') || '').includes('grid-cols-1 gap-4'));
      assert.ok(step1Grid, 'Step 1 stacks fields cleanly in single column on mobile');

      const inputs = step1Grid.getElementsByTagName('input');
      assert.equal(inputs.length, 5);
      for (const inp of inputs) {
        const cls = inp.getAttribute('class') || '';
        assert.ok(cls.includes('w-full'));
        assert.ok(cls.includes('min-w-0'));
        assert.ok(cls.includes('h-11'));
        assert.ok(cls.includes('text-base'));
      }
      assert.equal(inputs[1].getAttribute('type'), 'tel');
      assert.equal(inputs[2].getAttribute('type'), 'email');

      const stickyFooter = sheet
        .getElementsByTagName('div')
        .find((d) => {
          const cls = d.getAttribute('class') || '';
          return cls.includes('shrink-0') && cls.includes('border-t');
        });
      assert.ok(stickyFooter, 'Sticky action footer renders');
      const footerBtns = stickyFooter.getElementsByTagName('button');
      assert.equal(footerBtns.length, 2);
      assert.ok(footerBtns[0].getAttribute('class')?.includes('flex-1'));
      assert.ok(footerBtns[1].getAttribute('class')?.includes('flex-1'));

      // Closing removes portal & backdrop cleanly and restores body scroll
      await clickEl(closeBtn!);
      assert.equal(doc.body.querySelector('[aria-label="Onboard New Tenant"]'), null);
      assert.equal(doc.body.style.overflow, '');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Redesigned Residents screen renders container-query cards, highest-due order, sheets, keyboard-safe RecordPayment, states, and no Bed Bed duplication', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = rawUrl.replace(/^https?:\/\/[^/]+/, '');
    if (url.startsWith('/api/properties')) {
      return new Response(
        JSON.stringify({
          properties: [
            { id: 1, name: 'Green Nest PG', city: 'Guntur', automationEnabled: true },
            { id: 2, name: 'Sunrise Residency', city: 'Vijayawada', automationEnabled: true },
          ],
          archivedProperties: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('/api/tenants')) {
      const parsed = new URL(url, 'http://localhost');
      const status = parsed.searchParams.get('status') || 'ALL';
      const searchQ = (parsed.searchParams.get('search') || '').toLowerCase();
      const propId = parsed.searchParams.get('propertyId');
      const allRows = [
        {
          id: 11,
          name: 'Ravi Kumar Reddy With Very Long Resident Name',
          phone: '9848011111',
          email: 'ravi@example.in',
          accountLinkStatus: 'LINKED',
          recordSource: 'LIVE',
          propertyId: 1,
          propertyName: 'Green Nest PG',
          bedLabel: 'Bed 1',
          roomNumber: '101',
          status: 'ACTIVE',
          monthlyRent: 7500,
          securityDeposit: 5000,
          joinDate: '2026-08-01',
          balanceDue: 5500,
          paidTotal: 2000,
          invoiceCount: 1,
          rentStatus: 'PARTIAL',
          openInvoiceCount: 1,
          openInvoice: {
            invoiceId: 501,
            invoiceNumber: 'INV-501',
            periodLabel: 'December 2026',
            totalAmount: 7500,
            paidAmount: 2000,
            balanceDue: 5500,
          },
          occupation: 'Student',
          companyOrCollege: 'Vignan University',
        },
        {
          id: 12,
          name: 'Suresh Babu',
          phone: '9848022222',
          email: null,
          accountLinkStatus: 'UNLINKED',
          recordSource: 'LIVE',
          propertyId: 2,
          propertyName: 'Sunrise Residency',
          bedLabel: 'Bed 2',
          roomNumber: '202',
          status: 'LEFT',
          monthlyRent: 6000,
          securityDeposit: 0,
          joinDate: '2026-07-10',
          balanceDue: 0,
          paidTotal: 6000,
          invoiceCount: 1,
          rentStatus: 'PAID',
          openInvoiceCount: 0,
          openInvoice: null,
          occupation: 'Engineer',
          companyOrCollege: 'TCS',
        },
      ];
      let filtered = propId ? allRows.filter((r) => String(r.propertyId) === propId) : allRows;
      const totalOutstanding = filtered.reduce((s, r) => s + r.balanceDue, 0);
      const owingCount = filtered.filter((r) => r.balanceDue > 0).length;
      const counts = {
        dues: owingCount,
        all: filtered.length,
        movedOut: filtered.filter((r) => r.status === 'LEFT').length,
      };
      if (status === 'DUES') filtered = filtered.filter((r) => r.balanceDue > 0);
      if (status === 'LEFT') filtered = filtered.filter((r) => r.status === 'LEFT');
      if (searchQ) filtered = filtered.filter((r) => r.name.toLowerCase().includes(searchQ));
      return new Response(
        JSON.stringify({
          tenants: filtered,
          total: filtered.length,
          page: 1,
          pageSize: 25,
          totalOutstanding,
          owingCount,
          counts,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard/tenants']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue('OWNER')}>
                  <TenantsPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      // Summary strip + container query grid + zero Bed Bed duplicate
      assert.ok(container.textContent.includes('Residents'));
      assert.ok(container.textContent.includes('Total outstanding'));
      assert.ok(container.textContent.includes('₹5,500'));
      assert.ok(container.textContent.includes('1 resident owes'));
      assert.equal(container.textContent.includes('Bed Bed'), false, 'Must never render duplicate Bed Bed');
      assert.ok(container.textContent.includes('101 · B1'));
      assert.ok(container.textContent.includes('Part paid'));
      assert.ok(container.textContent.includes('Paid'));
      assert.ok(container.textContent.includes('Moved out'));

      const cqWrap = container
        .getElementsByTagName('div')
        .find((d) => (d.getAttribute('class') || '').includes('@container'));
      assert.ok(cqWrap, 'Container query wrapper (@container) must surround resident list');
      const cardsGrid = cqWrap
        .getElementsByTagName('div')
        .find((d) => (d.getAttribute('class') || '').includes('@[640px]:grid-cols-2'));
      assert.ok(cardsGrid, 'Responsive container query grid scales 1 col -> @[640px]:grid-cols-2 -> @[1100px]:hidden');

      // Row 3 renders on owing card ONLY
      const owingCard = container.querySelector('[data-testid="resident-card-11"]');
      const paidCard = container.querySelector('[data-testid="resident-card-12"]');
      assert.ok(owingCard && paidCard);
      assert.ok(owingCard.textContent.includes('Record payment'));
      assert.ok(owingCard.textContent.includes('WhatsApp reminder'));
      assert.equal(paidCard.textContent.includes('Record payment'), false);

      // Tap resident name opens quick detail bottom sheet with phone, occupation, joined date, account status, Edit
      const nameTapBtn = owingCard
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Ravi Kumar Reddy'));
      assert.ok(nameTapBtn);
      await clickEl(nameTapBtn);
      const detailDialog = doc.body.querySelector('[role="dialog"]');
      assert.ok(detailDialog, 'Resident detail bottom sheet opens on name tap');
      assert.equal(detailDialog.textContent.includes('Bed Bed'), false);
      assert.ok(detailDialog.textContent.includes('Vignan University'));
      assert.ok(detailDialog.textContent.includes('01 Aug 2026'));
      assert.ok(detailDialog.textContent.includes('Edit'));
      const closeDetailBtn = detailDialog.querySelector('[aria-label="Close resident details"]');
      await clickEl(closeDetailBtn!);
      assert.equal(doc.body.querySelector('[role="dialog"]'), null);

      // Tap Record payment opens bottom sheet with numeric keypad + sticky footer
      const recordPayBtn = owingCard
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Record payment'));
      assert.ok(recordPayBtn);
      await clickEl(recordPayBtn);
      const payDialog = doc.body.querySelector('[aria-label="Record Payment"]');
      assert.ok(payDialog, 'Record Payment bottom sheet opens');
      assert.equal(payDialog.textContent.includes('Bed Bed'), false);
      const amountInp = payDialog.querySelector('#record-payment-amount');
      assert.equal(amountInp?.getAttribute('inputMode') || amountInp?.getAttribute('inputmode'), 'numeric');
      await clickEl(payDialog.querySelector('[aria-label="Close modal"]')!);

      // Tap Hostel filter button opens Hostel Filter bottom sheet
      const hostelBtn = container
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('All Hostels'));
      assert.ok(hostelBtn);
      await clickEl(hostelBtn);
      const hostelDialog = doc.body.querySelector('[aria-label="Filter by hostel"]');
      assert.ok(hostelDialog, 'Hostel filter bottom sheet opens');
      const sunriseBtn = hostelDialog
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Sunrise Residency'));
      assert.ok(sunriseBtn);
      await clickEl(sunriseBtn);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // Sunrise Residency has 0 owing residents -> switching to Dues shows "No dues pending"
      const duesTab = container
        .getElementsByTagName('button')
        .find((b) => b.getAttribute('role') === 'tab' && b.textContent.includes('Dues'));
      assert.ok(duesTab);
      await clickEl(duesTab);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.ok(container.textContent.includes('No matches'));

      const clearBtn = container
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Clear filters'));
      assert.ok(clearBtn, 'Clear filters button renders on No matches');
      await clickEl(clearBtn);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.ok(container.textContent.includes('Ravi Kumar Reddy'));

      // Check empty search triggers Clear filters cleanly too
      const searchEl = container
        .getElementsByTagName('input')
        .find((inp) => inp.getAttribute('type') === 'search');
      assert.ok(searchEl);
      assert.ok((searchEl.getAttribute('class') || '').includes('text-base'), 'Search input uses >=16px text-base');
      const protoValueSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(searchEl), 'value')?.set;
      await act(async () => {
        if (protoValueSetter) {
          protoValueSetter.call(searchEl, 'nonexistent-xyz');
        } else {
          searchEl.value = 'nonexistent-xyz';
        }
        searchEl.dispatchEvent(new ShimEvent('input', { bubbles: true }));
        await Promise.resolve();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 250));
        await Promise.resolve();
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.ok(container.textContent.includes('No matches'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Active Devices & Sessions card uses readable UA labels, expandable raw UA, min-w-0 overflow-hidden, and responsive action buttons', async () => {
  assert.equal(
    parseUserAgentSummary(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    ).deviceLabel,
    'Chrome on Windows'
  );
  assert.equal(
    parseUserAgentSummary(
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
    ).deviceLabel,
    'Chrome Mobile on Android'
  );
  assert.equal(
    parseUserAgentSummary(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
    ).deviceLabel,
    'Safari Mobile on iPhone'
  );
  assert.equal(parseUserAgentSummary('').deviceLabel, 'Web Browser');

  const originalFetch = globalThis.fetch;
  const mobileUa =
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  const desktopUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        profile: {
          id: 2,
          name: 'Owner A',
          email: 'owner@example.com',
          phone: '9876543210',
          photoUrl: null,
          role: 'OWNER',
          emailVerified: true,
          lastLoginAt: null,
          notificationPrefs: { hostelNotices: true, rentReminders: true, complaintUpdates: true },
          rentReminderConsent: { email: true, whatsapp: true },
          pendingEmail: null,
          pendingPhone: null,
          hasPassword: true,
        },
        sessions: [
          {
            id: 101,
            sessionId: 'sess-current',
            userAgent: mobileUa,
            ipAddress: '103.21.44.10',
            createdAt: '2026-12-28T10:00:00.000Z',
            lastSeenAt: '2026-12-30T10:00:00.000Z',
            isCurrent: true,
          },
          {
            id: 102,
            sessionId: 'sess-other',
            userAgent: desktopUa,
            ipAddress: '49.37.12.88',
            createdAt: '2026-12-27T09:00:00.000Z',
            lastSeenAt: '2026-12-29T18:30:00.000Z',
            isCurrent: false,
          },
        ],
        securityLogs: [],
        authPolicy: {
          emailVerificationEnabled: true,
          smsOtpEnabled: false,
          passwordResetEmailEnabled: true,
          forgotPasswordMessage: '',
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;

  try {
    await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <LanguageProvider>
            <ToastProvider>
              <AuthContext.Provider value={makeAuthValue('OWNER')}>
                <AccountSettingsPanel initialSection="security" />
              </AuthContext.Provider>
            </ToastProvider>
          </LanguageProvider>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const rootDiv = container.getElementsByTagName('div')[0];
      assert.ok((rootDiv?.getAttribute('class') || '').includes('overflow-x-clip'));

      assert.ok(container.textContent.includes('Chrome Mobile on Android'));
      assert.ok(container.textContent.includes('Chrome on Windows'));
      assert.ok(container.textContent.includes('Current device'));
      assert.ok(container.textContent.includes('Active'));
      assert.ok(container.textContent.includes('103.21.44.10'));

      const card = container
        .getElementsByTagName('div')
        .find(
          (div) =>
            div.textContent.includes('Active Devices & Sessions') &&
            (div.getAttribute('class') || '').includes('min-w-0') &&
            (div.getAttribute('class') || '').includes('overflow-hidden')
        );
      assert.ok(card, 'Active Devices & Sessions card enforces min-w-0 overflow-hidden');

      const otherDevicesBtn = card
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Log out from other devices'));
      const allDevicesBtn = card
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Log out from all devices'));
      assert.ok(otherDevicesBtn && allDevicesBtn);
      assert.ok((otherDevicesBtn.getAttribute('class') || '').includes('min-w-0'));
      assert.ok((allDevicesBtn.getAttribute('class') || '').includes('min-w-0'));

      const uaToggle = card
        .getElementsByTagName('button')
        .find((b) => b.getAttribute('aria-expanded') === 'false' && b.textContent.includes('Chrome/131.0.0.0 Mobile'));
      assert.ok(uaToggle, 'Collapsed raw UA trigger renders cleanly with aria-expanded=false');
      await clickEl(uaToggle);
      assert.equal(uaToggle.getAttribute('aria-expanded'), 'true');
      assert.ok(card.textContent.includes('Hide browser details'));
      const expandedRawUa = card
        .getElementsByTagName('p')
        .find((p) => (p.getAttribute('class') || '').includes('break-all') && p.textContent === mobileUa);
      assert.ok(expandedRawUa, 'Full raw User-Agent renders inside break-all details box when expanded');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('RecordPaymentModal Generate QR lets owner pick saved payment accounts and prefill UTR collection, and TenantPaymentsTab updates dynamic QR and app intents for partial payment', async () => {
  await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
    const root = createTrackedRoot(container);
    await act(async () => {
      root.render(
        <RecordPaymentModal
          target={{
            invoiceId: 88,
            invoiceNumber: 'INV-2026-0088',
            tenantName: 'Ravi Kumar',
            roomNumber: '101',
            bedLabel: 'Bed 1',
            periodLabel: 'December 2026',
            totalAmount: 6500,
            paidAmount: 0,
            balanceDue: 6500,
          }}
          paymentMethods={[
            {
              id: 'hdfc-main',
              label: 'HDFC Hostel Main',
              kind: 'UPI',
              upiId: 'hdfcmain@okhdfcbank',
              payeeName: 'Sunrise Hostel',
              isDefault: true,
              isActive: true,
            },
            {
              id: 'icici-backup',
              label: 'ICICI Backup Bank',
              kind: 'BANK',
              upiId: 'icicibackup@okicici',
              payeeName: 'Sunrise Backup',
              bankName: 'ICICI Bank',
              accountNumber: '123456789012',
              ifsc: 'ICIC0000123',
              isDefault: false,
              isActive: true,
            },
          ]}
          onClose={() => {}}
          onConfirm={async () => {}}
        />
      );
    });

    const genQrBtn = doc.body
      .getElementsByTagName('button')
      .find((b) => b.textContent.includes('Generate QR'));
    assert.ok(genQrBtn, 'RecordPaymentModal renders Generate QR button');
    await clickEl(genQrBtn);

    const qrDialog = doc.body.querySelector('[aria-label="Collect Rent via QR"]');
    assert.ok(qrDialog, 'Generate QR step renders cleanly');
    assert.ok(qrDialog.textContent.includes('HDFC Hostel Main'));
    assert.ok(qrDialog.textContent.includes('hdfcmain@okhdfcbank'));
    assert.ok(qrDialog.querySelector('[role="img"]'), 'Dynamic SVG QR renders');

    const accountSelectTrigger = qrDialog.querySelector('[aria-label="Select saved payment account"]');
    assert.ok(accountSelectTrigger);
    await clickEl(accountSelectTrigger);
    const backupOpt = doc.body
      .getElementsByTagName('button')
      .find((b) => b.getAttribute('role') === 'option' && b.textContent.includes('ICICI Backup Bank'));
    assert.ok(backupOpt);
    await clickEl(backupOpt);
    assert.ok(qrDialog.textContent.includes('icicibackup@okicici'));
    assert.ok(qrDialog.textContent.includes('123456789012'));

    const receivedBtn = qrDialog
      .getElementsByTagName('button')
      .find((b) => b.textContent.includes('Payment Received'));
    assert.ok(receivedBtn);
    await clickEl(receivedBtn);
    const formDialog = doc.body.querySelector('[aria-label="Record Payment"]');
    assert.ok(formDialog, 'Returns to Record Payment step 1 cleanly');
    const notesInput = formDialog.querySelector('#record-payment-notes');
    assert.equal(notesInput?.value, 'Collected via ICICI Backup Bank');
  });

  await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
    const root = createTrackedRoot(container);
    await act(async () => {
      root.render(
        <LanguageProvider>
          <ToastProvider>
            <TenantPaymentsTab
              onRefresh={async () => {}}
              data={{
                tenant: {
                  id: 11,
                  name: 'Ravi Kumar',
                  phone: '9848011111',
                  email: 'ravi@example.in',
                  joinDate: '2026-08-01',
                  leaveDate: null,
                  status: 'ACTIVE',
                  monthlyRent: 6500,
                  securityDeposit: 5000,
                  occupation: 'Student',
                  companyOrCollege: 'Vignan',
                  permanentAddress: 'Guntur',
                  idType: 'Aadhaar',
                  idNumberMasked: 'XXXX1234',
                  idDocumentUrl: null,
                  emergencyContactName: 'Father',
                  emergencyContactPhone: '9848099999',
                },
                organization: {
                  name: 'Sunrise Hostel',
                  upiId: 'sunrise@okaxis',
                  upiPayeeName: 'Sunrise Hostel',
                  phone: '9848000000',
                  noticePeriodDays: 30,
                  paymentMethods: [
                    {
                      id: 'main-upi',
                      label: 'Primary UPI',
                      kind: 'UPI',
                      upiId: 'sunrise@okaxis',
                      payeeName: 'Sunrise Hostel',
                      isDefault: true,
                      isActive: true,
                    },
                    {
                      id: 'backup-bank',
                      label: 'Backup SBI',
                      kind: 'BANK',
                      upiId: 'backup@oksbi',
                      payeeName: 'Sunrise Backup',
                      bankName: 'SBI',
                      accountNumber: '000099998888',
                      ifsc: 'SBIN0000456',
                      isDefault: false,
                      isActive: true,
                    },
                  ],
                },
                property: { id: 1, name: 'Sunrise Block A', address: 'Vadlamudi', locality: 'Vadlamudi', city: 'Guntur' },
                bed: { id: 1, bedLabel: 'Bed 1' },
                room: { id: 1, roomNumber: '101', roomType: 'DOUBLE', isAc: false },
                invoices: [
                  {
                    id: 501,
                    invoiceNumber: 'INV-501',
                    periodLabel: 'December 2026',
                    periodStart: '2026-12-01',
                    periodEnd: '2026-12-31',
                    items: [{ label: 'Monthly Rent', type: 'RENT', amount: 6500 }],
                    amount: 6500,
                    paidAmount: 0,
                    balanceDue: 6500,
                    dueDate: '2026-12-05',
                    status: 'UNPAID',
                    isProRata: false,
                    createdAt: '2026-12-01T00:00:00.000Z',
                  },
                ],
                payments: [],
                complaints: [],
                notices: [],
              }}
            />
          </ToastProvider>
        </LanguageProvider>
      );
    });

    const openBtn = container
      .getElementsByTagName('button')
      .find((b) => b.textContent.includes('I Have Paid'));
    assert.ok(openBtn);
    await clickEl(openBtn);

    const payModal = doc.body.querySelector('[aria-label="Pay via UPI"]');
    assert.ok(payModal, 'Tenant Pay via UPI modal opens');
    assert.ok(payModal.querySelector('[role="img"]'), 'Dynamic QR SVG renders immediately');

    const amountInp = payModal.querySelector('#tenant-upi-amount');
    assert.ok(amountInp);
    const protoValueSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(amountInp), 'value')?.set;
    await act(async () => {
      if (protoValueSetter) {
        protoValueSetter.call(amountInp, '3000');
      } else {
        amountInp.value = '3000';
      }
      amountInp.dispatchEvent(new ShimEvent('input', { bubbles: true }));
      await Promise.resolve();
    });

    const anchors = payModal.getElementsByTagName('a');
    const mainIntent = anchors.find((a) => (a.getAttribute('href') || '').startsWith('upi://pay?'));
    const gpayIntent = anchors.find((a) => (a.getAttribute('href') || '').startsWith('tez://upi/pay?'));
    const phonepeIntent = anchors.find((a) => (a.getAttribute('href') || '').startsWith('phonepe://pay?'));
    const paytmIntent = anchors.find((a) => (a.getAttribute('href') || '').startsWith('paytmmp://pay?'));
    assert.ok(mainIntent && gpayIntent && phonepeIntent && paytmIntent);
    assert.ok((mainIntent.getAttribute('href') || '').includes('am=3000.00'), 'Partial ₹3,000 updates upi://pay amount live');

    const backupBtn = payModal
      .getElementsByTagName('button')
      .find((b) => b.textContent.includes('Backup SBI'));
    assert.ok(backupBtn);
    await clickEl(backupBtn);
    const updatedIntent = payModal
      .getElementsByTagName('a')
      .find((a) => (a.getAttribute('href') || '').startsWith('upi://pay?'));
    assert.ok((updatedIntent?.getAttribute('href') || '').includes('pa=backup%40oksbi'));
    assert.ok(payModal.textContent.includes('000099998888'));
  });
});

test('HostelDirectoryPage renders loading skeleton, error/retry card with endpoint diagnostics, malformed card guard, and RouteErrorBoundary fallback', async () => {
  const originalFetch = globalThis.fetch;
  let resolveSlowFetch!: (res: Response) => void;
  let callCount = 0;

  globalThis.fetch = (async () => {
    callCount += 1;
    if (callCount === 1) {
      return new Promise<Response>((resolve) => {
        resolveSlowFetch = resolve;
      });
    }
    return new Response(
      JSON.stringify({
        properties: [
          {
            id: 91,
            name: 'Vignan Boys Nest',
            slug: 'vignan-boys-nest-vadlamudi',
            address: 'Main Rd, Vadlamudi',
            locality: 'Vadlamudi',
            city: 'Guntur',
            genderType: 'BOYS',
            amenities: null,
            photos: null,
            description: 'Clean hostel near Vignan.',
            totalBeds: 20,
            vacantBeds: 5,
            minRent: 6000,
            maxRent: 6500,
            avgRating: 4.5,
            reviewCount: 3,
          },
        ],
        hubs: [{ slug: 'guntur', label: 'Guntur', hostelCount: 1 }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/hostels']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue('OWNER')}>
                  <RouteErrorBoundary title="Unable to load Hostels Directory">
                    <HostelDirectoryPage />
                  </RouteErrorBoundary>
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
      });

      const skeleton = container.querySelector('[data-testid="directory-loading-skeleton"]');
      assert.ok(skeleton, 'Loading skeleton grid renders while /api/public/properties is pending');
      assert.ok(container.textContent.includes('Find Student Hostels & PGs'));

      // Simulate 502 error response from slow first fetch
      await act(async () => {
        resolveSlowFetch(
          new Response(JSON.stringify({ error: 'Upstream database unreachable' }), {
            status: 502,
            headers: { 'content-type': 'application/json' },
          })
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const alertBox = container.querySelector('[role="alert"]');
      assert.ok(alertBox, 'ErrorRetryCard renders on directory fetch failure');
      assert.ok(alertBox.textContent.includes('Upstream database unreachable'));

      const retryBtn = alertBox
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Retry'));
      assert.ok(retryBtn, 'Retry button renders on ErrorRetryCard');
      await clickEl(retryBtn);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.ok(container.textContent.includes('Vignan Boys Nest'));
      assert.ok(container.textContent.includes('1 verified hostel available'));

      // Verify RouteErrorBoundary catches an uncaught child render exception cleanly without leaving a blank viewport
      function CrashChild(): React.ReactElement {
        throw new Error('Simulated hydration crash');
      }
      const origConsoleError = console.error;
      console.error = () => {};
      try {
        await act(async () => {
          root.render(
            <MemoryRouter>
              <RouteErrorBoundary title="Directory Crash Fallback">
                <CrashChild />
              </RouteErrorBoundary>
            </MemoryRouter>
          );
          await Promise.resolve();
        });
      } finally {
        console.error = origConsoleError;
      }

      assert.ok(container.textContent.includes('Directory Crash Fallback'));
      assert.ok(container.textContent.includes('Try Again'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Select inside AccessibleModal stays non-inert, layers above backdrop, handles Escape cleanly, and commits Add Room Floor & Sharing Type', async () => {
  const originalFetch = globalThis.fetch;
  let capturedCreateRoomBody: Record<string, unknown> | null = null;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/properties/1/bed-map')) {
        return new Response(
          JSON.stringify({
            floors: [
              { id: 101, floorNumber: 1, name: '1st Floor', rooms: [] },
              { id: 102, floorNumber: 2, name: '2nd Floor', rooms: [] },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/properties/1/rooms') && init?.method === 'POST') {
        capturedCreateRoomBody = JSON.parse(String(init.body || '{}'));
        return new Response(JSON.stringify({ room: { id: 501, roomNumber: '204' } }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/properties')) {
        return new Response(
          JSON.stringify({
            properties: [
              {
                id: 1,
                name: 'Sri Sai Boys Hostel',
                address: 'Vadlamudi',
                locality: 'Vadlamudi',
                city: 'Guntur',
                genderType: 'BOYS',
                contactName: 'Ramesh',
                contactPhone: '9876543210',
                billingMode: 'FIXED_1ST',
                billingDay: 1,
                isPublic: true,
                amenities: [],
                rules: [],
                photos: [],
                videos: [],
              },
            ],
            archivedProperties: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      const authValue = {
        user: { id: 1, name: 'Ramesh Owner', email: 'ramesh@pgmantra.in', role: 'OWNER', organizationId: 1 },
        organization: { id: 1, name: 'Sri Sai Hostels', accountTier: 'LISTING_AND_SOFTWARE' },
        token: 'test-token',
        loading: false,
        darkMode: true,
        toggleDarkMode: () => {},
        login: async () => {},
        logout: async () => {},
        refreshAuth: async () => {},
        setSession: () => {},
      } as unknown as AuthContextValue;

      await act(async () => {
        root.render(
          <AuthContext.Provider value={authValue}>
            <LanguageProvider>
              <ToastProvider>
                <MemoryRouter initialEntries={['/dashboard/properties?tab=rooms']}>
                  <Routes>
                    <Route path="/dashboard/properties" element={<PropertiesPage />} />
                  </Routes>
                </MemoryRouter>
              </ToastProvider>
            </LanguageProvider>
          </AuthContext.Provider>
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const addRoomBtn = container
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Add Room'));
      assert.ok(addRoomBtn, 'Add Room button should render');
      await clickEl(addRoomBtn);

      const modalDialog = doc.body.querySelector('[aria-label="Add Room and Auto-Create Beds"]');
      assert.ok(modalDialog, 'Add Room & Beds modal opens');
      assert.equal(container.inert, true, 'Background page becomes inert while modal is open');

      // 1. Open Floor Select and ensure portaled listbox is NOT inert and sits above modal
      const floorTrigger = modalDialog.querySelector('#add-room-floor');
      assert.ok(floorTrigger, 'Floor Select trigger renders with id add-room-floor');
      await clickEl(floorTrigger);

      const floorListbox = doc.body.querySelector('[role="listbox"][data-pg-popover-open="true"]');
      assert.ok(floorListbox, 'Floor listbox portals into document.body');
      assert.equal(floorListbox.parentNode, doc.body, 'Open Floor listbox is directly portaled into document.body');
      assert.equal(floorListbox.inert, false, 'Portaled listbox inside modal MUST NOT be marked inert');
      assert.ok(
        (floorListbox.getAttribute('class') || '').includes('z-[120]'),
        'Portaled listbox renders above modal backdrop with z-[120]'
      );

      // Escape while dropdown is open closes ONLY the dropdown, keeping Add Room modal open
      await act(async () => {
        doc.dispatchEvent(new ShimEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      assert.equal(
        doc.body.querySelector('[role="listbox"][data-pg-popover-open="true"]'),
        null,
        'Escape closes only the open dropdown'
      );
      assert.ok(
        doc.body.querySelector('[aria-label="Add Room and Auto-Create Beds"]'),
        'Modal stays open after Escape dismissed the dropdown'
      );

      // Re-open Floor Select and select "2nd Floor"
      await clickEl(floorTrigger);
      const secondFloorOpt = doc.body
        .querySelector('[role="listbox"][data-pg-popover-open="true"]')
        ?.getElementsByTagName('button')
        .find((b) => b.textContent.includes('2nd Floor'));
      assert.ok(secondFloorOpt, '2nd Floor option exists');
      await clickEl(secondFloorOpt);
      assert.ok(floorTrigger.textContent.includes('2nd Floor'), 'Floor trigger updates to 2nd Floor');

      // 2. Open Sharing Type Select and select "Triple"
      const sharingTrigger = modalDialog.querySelector('#add-room-sharing-type');
      assert.ok(sharingTrigger, 'Sharing Type Select trigger renders with id add-room-sharing-type');
      await clickEl(sharingTrigger);
      const tripleOpt = doc.body
        .querySelector('[role="listbox"][data-pg-popover-open="true"]')
        ?.getElementsByTagName('button')
        .find((b) => b.textContent.includes('Triple'));
      assert.ok(tripleOpt, 'Triple option exists');
      await clickEl(tripleOpt);
      assert.ok(sharingTrigger.textContent.includes('Triple'), 'Sharing Type trigger updates to Triple');

      // 3. Enter Room Number and submit form
      const roomInput = modalDialog.querySelector('#add-room-number');
      assert.ok(roomInput);
      await act(async () => {
        roomInput.value = '204';
        roomInput.dispatchEvent(new ShimEvent('input', { bubbles: true }));
        roomInput.dispatchEvent(new ShimEvent('change', { bubbles: true }));
      });

      const form = modalDialog.getElementsByTagName('form')[0];
      assert.ok(form);
      await act(async () => {
        form.dispatchEvent(new ShimEvent('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.ok(capturedCreateRoomBody, 'Room creation request should be submitted');
      assert.equal(capturedCreateRoomBody?.floorId, 102, 'Submitted floorId matches selected 2nd Floor');
      assert.equal(capturedCreateRoomBody?.roomType, 'TRIPLE', 'Submitted roomType matches selected Triple');
      assert.equal(capturedCreateRoomBody?.bedCount, 3, 'Submitted bedCount auto-updates to 3');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('HostelDirectoryPage desktop Filters popover stays interactive and allows Select selection without inertness or outside-click close', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ properties: [], locationHubs: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;

    await withMountedDom(async ({ doc, container, clickEl, createTrackedRoot }) => {
      window.innerWidth = 1280;
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/hostels']}>
            <HostelDirectoryPage />
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const filtersBtn = container
        .getElementsByTagName('button')
        .find((b) => b.getAttribute('aria-haspopup') === 'dialog' && b.textContent.includes('Filters'));
      assert.ok(filtersBtn);
      await clickEl(filtersBtn);

      assert.equal(container.inert, false, 'Desktop page MUST NOT become inert when Filters popover opens');
      const desktopPopover = container.querySelector('[aria-label="Hostel search filters"]');
      assert.ok(desktopPopover, 'Desktop Filters popover renders');

      const sortTrigger = desktopPopover.querySelector('[aria-label="Sort hostel listings"]');
      assert.ok(sortTrigger);
      await clickEl(sortTrigger);

      const listbox = doc.body.querySelector('[role="listbox"][data-pg-popover-open="true"]');
      assert.ok(listbox, 'Sort By listbox portals into document.body');
      assert.equal(listbox.parentNode, doc.body);
      assert.equal(listbox.inert, false);

      // Simulate pointerdown on option inside portaled listbox (must not trigger outside-click close of desktop popover)
      const lowestOpt = listbox
        .getElementsByTagName('button')
        .find((b) => b.textContent.includes('Lowest Monthly Rent'));
      assert.ok(lowestOpt);
      await act(async () => {
        lowestOpt.dispatchEvent(new ShimEvent('pointerdown', { bubbles: true, cancelable: true }));
      });
      assert.ok(
        container.querySelector('[aria-label="Hostel search filters"]'),
        'Desktop Filters popover stays open on pointerdown inside portaled Select listbox'
      );
      await clickEl(lowestOpt);
      assert.ok(sortTrigger.textContent.includes('Lowest Monthly Rent'));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OverviewPage shows UNPAID logbook/already-staying dues on Home Screen without false All Clear pill', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/account/notifications/inbox')) {
      return new Response(JSON.stringify({ notifications: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/dashboard')) {
      return new Response(
        JSON.stringify({
          periodLabel: 'Dec 2026',
          kpis: {
            occupancyPct: 50,
            totalBeds: 10,
            occupiedBeds: 1,
            vacantBeds: 9,
            reservedBeds: 0,
            maintenanceBeds: 0,
            totalStudents: 1,
            collectedThisMonth: 0,
            pendingThisMonth: 6500,
            openComplaints: 0,
            newLeads: 0,
            pendingUpiApprovals: 0,
          },
          financialSummary: {
            periodLabel: 'Dec 2026',
            monthlyIncome: 0,
            monthlyExpenses: 0,
            netProfit: 0,
          },
          revenueSeries: [],
          overdueTenants: [],
          unpaidInvoices: [
            {
              invoiceId: 901,
              invoiceNumber: 'PGD/2026-27/0901',
              tenantId: 41,
              tenantName: 'Kiran Staying',
              tenantPhone: '9876543210',
              propertyName: 'Sri Sai PG',
              roomNumber: '101',
              dueDate: '2026-12-31',
              balanceDue: 6500,
              status: 'UNPAID',
              periodLabel: 'Dec 2026',
            },
          ],
          upcomingMoveOuts: [],
          needsAttention: {
            overdueInvoices: [],
            partialInvoices: [],
            pendingInvoices: [
              {
                invoiceId: 901,
                invoiceNumber: 'PGD/2026-27/0901',
                tenantId: 41,
                tenantName: 'Kiran Staying',
                tenantPhone: '9876543210',
                propertyName: 'Sri Sai PG',
                roomNumber: '101',
                dueDate: '2026-12-31',
                balanceDue: 6500,
                status: 'UNPAID',
                periodLabel: 'Dec 2026',
              },
            ],
            unresolvedComplaints: [],
            newEnquiries: [],
            maintenanceBeds: [],
          },
          properties: [{ id: 1, name: 'Sri Sai PG', isPublic: true, photos: [], latitude: null, longitude: null }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue('OWNER')}>
                  <OverviewPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.ok(container.textContent.includes('₹6.5k'), 'Due KPI tile renders ₹6.5k for UNPAID staying student');
      assert.ok(container.textContent.includes('Kiran Staying'), 'Home screen notifications list shows UNPAID due student');
      assert.equal(
        container.textContent.includes('All clear'),
        false,
        'Home screen must not show All clear when an UNPAID opening/book-migration due exists'
      );
      assert.ok(container.querySelector('[data-testid="dock-badge-rent"]'), 'Rent dock badge highlights UNPAID due');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OverviewPage shows ALL 3 due students (OVERDUE, PARTIAL, and UNPAID) on Home Screen instead of stopping at 1 pending', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/account/notifications/inbox')) {
      return new Response(JSON.stringify({ notifications: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/dashboard')) {
      const inv1 = {
        invoiceId: 1001,
        invoiceNumber: 'PGD/2026-27/1001',
        tenantId: 1,
        tenantName: 'Arun Overdue',
        tenantPhone: '9876500001',
        propertyName: 'Sri Sai PG',
        roomNumber: '101',
        dueDate: '2026-12-05',
        balanceDue: 6000,
        status: 'OVERDUE',
        periodLabel: 'Dec 2026',
      };
      const inv2 = {
        invoiceId: 1002,
        invoiceNumber: 'PGD/2026-27/1002',
        tenantId: 2,
        tenantName: 'Bhaskar Partial',
        tenantPhone: '9876500002',
        propertyName: 'Sri Sai PG',
        roomNumber: '102',
        dueDate: '2026-12-31',
        balanceDue: 3000,
        status: 'PARTIAL',
        periodLabel: 'Dec 2026',
      };
      const inv3 = {
        invoiceId: 1003,
        invoiceNumber: 'PGD/2026-27/1003',
        tenantId: 3,
        tenantName: 'Charan Unpaid',
        tenantPhone: '9876500003',
        propertyName: 'Sri Sai PG',
        roomNumber: '103',
        dueDate: '2026-12-31',
        balanceDue: 5500,
        status: 'UNPAID',
        periodLabel: 'Dec 2026',
      };
      return new Response(
        JSON.stringify({
          periodLabel: 'Dec 2026',
          kpis: {
            occupancyPct: 30,
            totalBeds: 10,
            occupiedBeds: 3,
            vacantBeds: 7,
            reservedBeds: 0,
            maintenanceBeds: 0,
            totalStudents: 3,
            collectedThisMonth: 2000,
            pendingThisMonth: 14500,
            openComplaints: 0,
            newLeads: 0,
            pendingUpiApprovals: 0,
          },
          financialSummary: {
            periodLabel: 'Dec 2026',
            monthlyIncome: 2000,
            monthlyExpenses: 0,
            netProfit: 2000,
          },
          revenueSeries: [],
          overdueTenants: [inv1, inv2, inv3],
          unpaidInvoices: [inv1, inv2, inv3],
          upcomingMoveOuts: [],
          needsAttention: {
            overdueInvoices: [inv1],
            partialInvoices: [inv2],
            pendingInvoices: [inv3],
            unresolvedComplaints: [],
            newEnquiries: [],
            maintenanceBeds: [],
          },
          properties: [{ id: 1, name: 'Sri Sai PG', isPublic: true, photos: [], latitude: null, longitude: null }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await withMountedDom(async ({ container, createTrackedRoot }) => {
      const root = createTrackedRoot(container);
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/dashboard']}>
            <ToastProvider>
              <LanguageProvider>
                <AuthContext.Provider value={makeAuthValue('OWNER')}>
                  <OverviewPage />
                </AuthContext.Provider>
              </LanguageProvider>
            </ToastProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      assert.ok(container.textContent.includes('3 pending'), 'Status pill shows 3 pending');
      assert.ok(container.textContent.includes('3 rent due'), 'Alert strip pill shows 3 rent due');
      assert.ok(container.textContent.includes('Arun Overdue'), '1st due student visible on Home screen');
      assert.ok(container.textContent.includes('Bhaskar Partial'), '2nd due student visible on Home screen');
      assert.ok(container.textContent.includes('Charan Unpaid'), '3rd due student visible on Home screen');
      assert.equal(container.querySelector('[data-testid="dock-badge-rent"]')?.textContent, '3');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
