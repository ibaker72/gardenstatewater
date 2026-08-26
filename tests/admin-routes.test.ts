import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADMIN_HOME, canonicalAdminPath } from '../src/lib/admin-routes';

describe('canonicalAdminPath', () => {
  it('sends /admin itself to the dashboard', () => {
    assert.equal(canonicalAdminPath([]), ADMIN_HOME);
    assert.equal(canonicalAdminPath(undefined), ADMIN_HOME);
  });

  it('maps a known section onto its real URL', () => {
    assert.equal(canonicalAdminPath(['customers']), '/customers');
    assert.equal(canonicalAdminPath(['subscriptions']), '/subscriptions');
    assert.equal(canonicalAdminPath(['settings', 'website']), '/settings/website');
  });

  it('carries deeper segments through', () => {
    assert.equal(canonicalAdminPath(['customers', 'abc123']), '/customers/abc123');
    assert.equal(
      canonicalAdminPath(['customers', 'abc123', 'statement']),
      '/customers/abc123/statement'
    );
  });

  it('falls back to the dashboard for anything that is not an admin section', () => {
    // A stale link must never bounce the owner out to a public page.
    assert.equal(canonicalAdminPath(['login']), ADMIN_HOME);
    assert.equal(canonicalAdminPath(['portal', 'sometoken']), ADMIN_HOME);
    assert.equal(canonicalAdminPath(['nonsense']), ADMIN_HOME);
  });

  it('escapes segments so a crafted path cannot redirect off-site', () => {
    const path = canonicalAdminPath(['customers', 'a/../../evil']);
    assert.equal(path, '/customers/a%2F..%2F..%2Fevil');
    assert.ok(!path.startsWith('//'));
  });
});
