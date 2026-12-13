import assert from 'node:assert/strict';
import test from 'node:test';
import { rejectPublicRegistration } from './publicRegistration.ts';

test('public owner, manager, and tenant registration are blocked with the same response', () => {
  for (const role of ['OWNER', 'MANAGER', 'TENANT']) {
    let statusCode = 0;
    let responseBody: unknown;
    const response = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(body: unknown) {
        responseBody = body;
        return this;
      },
    };

    rejectPublicRegistration(
      { body: { role, accountType: role } } as never,
      response as never
    );
    assert.equal(statusCode, 403);
    assert.deepEqual(responseBody, { error: 'Account registration is invitation-only.' });
  }
});
