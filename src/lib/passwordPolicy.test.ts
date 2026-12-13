import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_VERIFY_MAX_LENGTH,
  validateNewPassword,
} from './passwordPolicy.ts';
import { validatePasswordChangeInput } from './studentPortalHelpers.ts';
import {
  adminResetPasswordSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  invitationAcceptSchema,
  loginSchema,
  requestEmailChangeSchema,
  requestPhoneChangeSchema,
  resetPasswordSchema,
  setOrResetPasswordSchema,
} from './validation.ts';

test('passwordPolicy enforces 12..100 char bounds, non-triviality, and identifier containment', () => {
  assert.equal(PASSWORD_MIN_LENGTH, 12);
  assert.equal(PASSWORD_MAX_LENGTH, 100);
  assert.equal(PASSWORD_VERIFY_MAX_LENGTH, 256);

  // Reject < 12 chars and > 100 chars
  assert.equal(validateNewPassword('Abcdef12345').valid, false);
  assert.equal(validateNewPassword('A'.repeat(101)).valid, false);

  // Reject whitespace-only, repeated, sequential, and curated common passwords
  assert.equal(validateNewPassword('            ').valid, false);
  assert.equal(validateNewPassword('aaaaaaaaaaaa').valid, false);
  assert.equal(validateNewPassword('123456789012').valid, false);
  assert.equal(validateNewPassword('abcdefghijkl').valid, false);
  assert.equal(validateNewPassword('password123456').valid, false);
  assert.equal(validateNewPassword('qwerty123456').valid, false);

  // Reject email / phone / identifier / name containment
  assert.equal(
    validateNewPassword('MyRameshHostel99!', { email: 'ramesh@example.com' }).valid,
    false
  );
  assert.equal(
    validateNewPassword('Hostel9876543210!', { phone: '+91 98765 43210' }).valid,
    false
  );
  assert.equal(
    validateNewPassword('Passowner@example!', { identifier: 'owner@example.com' }).valid,
    false
  );

  // Accept strong >= 12-char passwords (including existing test fixtures)
  for (const good of ['newpassword1', 'TempPassword123', 'NewPassword1!', 'SunriseHostel#2026']) {
    assert.equal(validateNewPassword(good).valid, true, `Expected valid for ${good}`);
  }
});

test('new/reset/change/admin-reset schemas enforce >= 12-char policy while loginSchema stays prospective-only with DoS max bounds', () => {
  const validToken = 'a'.repeat(32);

  // Prospective >= 12-char enforcement on new/reset/change/admin schemas
  assert.equal(invitationAcceptSchema.safeParse({ token: validToken, password: 'short12345' }).success, false);
  assert.equal(invitationAcceptSchema.safeParse({ token: validToken, password: 'ValidPassword1!' }).success, true);

  assert.equal(
    resetPasswordSchema.safeParse({
      identifier: 'owner@example.com',
      code: '123456',
      newPassword: 'short12345',
    }).success,
    false
  );
  assert.equal(
    resetPasswordSchema.safeParse({
      identifier: 'owner@example.com',
      code: '123456',
      newPassword: 'MyownerPass2026!',
    }).success,
    false
  );
  assert.equal(
    resetPasswordSchema.safeParse({
      identifier: 'owner@example.com',
      code: '123456',
      newPassword: 'NewPassword1!',
    }).success,
    true
  );

  assert.equal(
    changePasswordSchema.safeParse({
      currentPassword: 'old',
      newPassword: 'short12345',
      confirmNewPassword: 'short12345',
    }).success,
    false
  );
  assert.equal(
    changePasswordSchema.safeParse({
      currentPassword: 'oldpassword1',
      newPassword: 'NewPassword1!',
      confirmNewPassword: 'NewPassword1!',
    }).success,
    true
  );

  assert.equal(
    setOrResetPasswordSchema.safeParse({
      newPassword: 'short12345',
      confirmNewPassword: 'short12345',
    }).success,
    false
  );
  assert.equal(
    setOrResetPasswordSchema.safeParse({
      newPassword: 'NewPassword1!',
      confirmNewPassword: 'NewPassword1!',
    }).success,
    true
  );

  assert.equal(adminResetPasswordSchema.safeParse({ newPassword: 'short12345' }).success, false);
  assert.equal(adminResetPasswordSchema.safeParse({ newPassword: 'TempPassword123' }).success, true);

  // validatePasswordChangeInput delegates to 12-char policy
  assert.equal(
    validatePasswordChangeInput({
      currentPassword: 'oldpassword1',
      newPassword: 'short12345',
      confirmNewPassword: 'short12345',
    }).valid,
    false
  );
  assert.equal(
    validatePasswordChangeInput({
      currentPassword: 'oldpassword1',
      newPassword: 'password123456',
      confirmNewPassword: 'password123456',
    }).valid,
    false
  );

  // Prospective-only compatibility: existing demo/legacy 4..11-char accounts still pass loginSchema
  assert.equal(loginSchema.safeParse({ identifier: 'owner@pgdesk.in', password: 'demo1234' }).success, true);
  assert.equal(loginSchema.safeParse({ identifier: 'owner@pgdesk.in', password: 'abcd' }).success, true);

  // SEC-05 DoS bounds
  const hugePassword = 'A'.repeat(PASSWORD_VERIFY_MAX_LENGTH + 1);
  const hugeIdentifier = `${'a'.repeat(250)}@example.com`;
  assert.equal(loginSchema.safeParse({ identifier: 'owner@pgdesk.in', password: hugePassword }).success, false);
  assert.equal(loginSchema.safeParse({ identifier: hugeIdentifier, password: 'demo1234' }).success, false);
  assert.equal(forgotPasswordSchema.safeParse({ identifier: hugeIdentifier }).success, false);
  assert.equal(
    resetPasswordSchema.safeParse({ identifier: hugeIdentifier, code: '123456', newPassword: 'NewPassword1!' }).success,
    false
  );
  assert.equal(
    changePasswordSchema.safeParse({
      currentPassword: hugePassword,
      newPassword: 'NewPassword1!',
      confirmNewPassword: 'NewPassword1!',
    }).success,
    false
  );
  assert.equal(
    setOrResetPasswordSchema.safeParse({
      currentPassword: hugePassword,
      newPassword: 'NewPassword1!',
      confirmNewPassword: 'NewPassword1!',
    }).success,
    false
  );
  assert.equal(
    requestEmailChangeSchema.safeParse({ currentPassword: hugePassword, newEmail: 'a@example.com' }).success,
    false
  );
  assert.equal(
    requestPhoneChangeSchema.safeParse({ currentPassword: hugePassword, newPhone: '9876543210' }).success,
    false
  );
});
