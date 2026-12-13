import { z } from 'zod';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 100;
export const PASSWORD_VERIFY_MAX_LENGTH = 256;

const CURATED_COMMON_PASSWORDS = new Set([
  'password1234',
  'password12345',
  'password123456',
  'password@123',
  'passw0rd1234',
  '123456789012',
  '1234567890123',
  'qwertyuiop12',
  'qwerty123456',
  'admin1234567',
  'administrator',
  'welcome12345',
  'letmein12345',
  'iloveyou1234',
  'pgmantra1234',
  'pgdesk123456',
  'changeme1234',
  'default12345',
]);

function isRepeatedCharacterPassword(password: string): boolean {
  return /^(.)\1+$/.test(password);
}

function isPureSequentialRun(password: string): boolean {
  const lower = password.toLowerCase();
  let asc = true;
  let desc = true;
  for (let i = 1; i < lower.length; i += 1) {
    const diff = lower.charCodeAt(i) - lower.charCodeAt(i - 1);
    if (diff !== 1) asc = false;
    if (diff !== -1) desc = false;
  }
  return asc || desc;
}

export interface PasswordValidationContext {
  email?: string | null;
  phone?: string | null;
  identifier?: string | null;
  name?: string | null;
}

export function validateNewPassword(
  password: string,
  context?: PasswordValidationContext,
  label = 'Password'
): { valid: boolean; message?: string } {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    return {
      valid: false,
      message: `${label} must be at least ${PASSWORD_MIN_LENGTH} characters.`,
    };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return {
      valid: false,
      message: `${label} must be ${PASSWORD_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (!password.trim()) {
    return {
      valid: false,
      message: `${label} cannot consist only of spaces.`,
    };
  }
  if (isRepeatedCharacterPassword(password) || isPureSequentialRun(password)) {
    return {
      valid: false,
      message: `${label} is too predictable. Choose a stronger passphrase or mix of characters.`,
    };
  }
  if (CURATED_COMMON_PASSWORDS.has(password.toLowerCase())) {
    return {
      valid: false,
      message: `${label} is too common. Choose a stronger password.`,
    };
  }

  if (context) {
    const lowerPassword = password.toLowerCase();
    const candidates: string[] = [];

    if (context.email) {
      const normalizedEmail = context.email.trim().toLowerCase();
      if (normalizedEmail.length >= 4) candidates.push(normalizedEmail);
      const localPart = normalizedEmail.split('@')[0] || '';
      if (localPart.length >= 4) candidates.push(localPart);
    }
    if (context.identifier) {
      const normalizedId = context.identifier.trim().toLowerCase();
      if (normalizedId.length >= 4) candidates.push(normalizedId);
      if (normalizedId.includes('@')) {
        const localPart = normalizedId.split('@')[0] || '';
        if (localPart.length >= 4) candidates.push(localPart);
      }
    }
    if (context.phone) {
      const digits = context.phone.replace(/\D/g, '');
      const last10 = digits.slice(-10);
      if (last10.length >= 6) candidates.push(last10);
    }
    if (context.name) {
      for (const token of context.name.trim().toLowerCase().split(/\s+/)) {
        if (token.length >= 4) candidates.push(token);
      }
    }

    for (const candidate of candidates) {
      if (candidate && lowerPassword.includes(candidate)) {
        return {
          valid: false,
          message: `${label} must not contain your email, phone number, or account name.`,
        };
      }
    }
  }

  return { valid: true };
}

export function newPasswordZodField(label = 'Password') {
  return z
    .string()
    .min(PASSWORD_MIN_LENGTH, `${label} must be at least ${PASSWORD_MIN_LENGTH} characters`)
    .max(PASSWORD_MAX_LENGTH, `${label} must be ${PASSWORD_MAX_LENGTH} characters or fewer`)
    .superRefine((value, ctx) => {
      const check = validateNewPassword(value, undefined, label);
      if (!check.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: check.message || `${label} does not meet security requirements`,
        });
      }
    });
}
