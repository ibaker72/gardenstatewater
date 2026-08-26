import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contactStepSchema, hasUsableEmail, hasUsablePhone } from '../src/lib/validation/delivery-request';
import { signupContactSchema } from '../src/lib/validation/signup';

const complete = {
  fullName: 'Dana Rivera',
  phone: '(973) 555-0134',
  email: 'dana@example.com',
  streetAddress: '18 Maple Ave',
  addressLine2: '',
  city: 'Montclair',
  deliveryNotes: '',
};

describe('contact field helpers', () => {
  it('accepts 10- and 11-digit phone numbers in any format', () => {
    assert.equal(hasUsablePhone('(973) 555-0134'), true);
    assert.equal(hasUsablePhone('9735550134'), true);
    assert.equal(hasUsablePhone('1-973-555-0134'), true);
    assert.equal(hasUsablePhone('555-0134'), false);
    assert.equal(hasUsablePhone(''), false);
    assert.equal(hasUsablePhone(null), false);
  });

  it('validates email shape', () => {
    assert.equal(hasUsableEmail('dana@example.com'), true);
    assert.equal(hasUsableEmail('dana@example'), false);
    assert.equal(hasUsableEmail('not an email'), false);
    assert.equal(hasUsableEmail(undefined), false);
  });
});

describe('signupContactSchema — recurring delivery', () => {
  it('accepts a complete signup', () => {
    assert.equal(signupContactSchema.safeParse(complete).success, true);
  });

  it('requires a delivery address', () => {
    const result = signupContactSchema.safeParse({ ...complete, streetAddress: '' });
    assert.equal(result.success, false);
    assert.ok(!result.success && result.error.issues.some((i) => i.path[0] === 'streetAddress'));
  });

  it('requires a city', () => {
    const result = signupContactSchema.safeParse({ ...complete, city: '' });
    assert.equal(result.success, false);
    assert.ok(!result.success && result.error.issues.some((i) => i.path[0] === 'city'));
  });

  it('requires a phone number even when an email is given', () => {
    const result = signupContactSchema.safeParse({ ...complete, phone: '' });
    assert.equal(result.success, false);
    assert.ok(!result.success && result.error.issues.some((i) => i.path[0] === 'phone'));
  });

  it('requires an email even when a phone is given', () => {
    const result = signupContactSchema.safeParse({ ...complete, email: '' });
    assert.equal(result.success, false);
    assert.ok(!result.success && result.error.issues.some((i) => i.path[0] === 'email'));
  });

  it('rejects a half-typed phone number', () => {
    assert.equal(signupContactSchema.safeParse({ ...complete, phone: '973555' }).success, false);
  });

  it('keeps delivery notes optional', () => {
    assert.equal(signupContactSchema.safeParse({ ...complete, deliveryNotes: '' }).success, true);
  });
});

describe('contactStepSchema — marketing lead form is unchanged', () => {
  it('still accepts a phone with no email', () => {
    assert.equal(contactStepSchema.safeParse({ ...complete, email: '' }).success, true);
  });

  it('still accepts an email with no phone', () => {
    assert.equal(contactStepSchema.safeParse({ ...complete, phone: '' }).success, true);
  });

  it('still rejects neither', () => {
    assert.equal(
      contactStepSchema.safeParse({ ...complete, phone: '', email: '' }).success,
      false
    );
  });
});
