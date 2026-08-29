// Placeholder credentials for local signature math only — never real keys.
process.env.STRIPE_SECRET_KEY = 'sk_test_placeholder_local_only';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_placeholder_local_only';
process.env.DATABASE_URL = 'postgresql://placeholder:placeholder@localhost:5432/placeholder';
process.env.DIRECT_URL = process.env.DATABASE_URL;

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import Stripe from 'stripe';
import { NextRequest } from 'next/server';
import {
  PAUSED_API_MESSAGE,
  PAUSE_PATH,
  isPausedStorefrontPath,
  isSitePaused,
  pausedApiResponse,
} from '../src/lib/site-pause';
import { proxy } from '../src/proxy';
import { GET as payInvoice } from '../src/app/api/pay/[invoiceId]/route';
import { GET as payAll } from '../src/app/api/pay/all/[token]/route';
import { GET as webhookGet, POST as webhookPost } from '../src/app/api/stripe/webhook/route';
import { submitSignup } from '../src/server/actions/signup';
import type { SignupInput } from '../src/lib/validation/signup';
import sitemap from '../src/app/sitemap';

// @types/node marks process.env values readonly-ish; tests swap this one.
const env = process.env as Record<string, string | undefined>;

/** Turn pause mode on (optionally with a specific raw value) or off. */
function setPaused(value: string | false) {
  if (value === false) delete env.SITE_PAUSED;
  else env.SITE_PAUSED = value;
}

afterEach(() => {
  delete env.SITE_PAUSED;
});

const request = (path: string) => new NextRequest(`http://localhost:3000${path}`);

/** The rewrite target the proxy chose, or null when it passed the request through. */
function rewriteTarget(response: Response): string | null {
  const header = response.headers.get('x-middleware-rewrite');
  return header ? new URL(header, 'http://localhost:3000').pathname : null;
}

describe('isSitePaused', () => {
  it('is off when SITE_PAUSED is unset or empty', () => {
    setPaused(false);
    assert.equal(isSitePaused(), false);
    setPaused('');
    assert.equal(isSitePaused(), false);
  });

  it('is off for any other value — the flag never fails open by accident', () => {
    for (const value of ['false', 'no', 'off', '0', 'paused', 'TRUEISH']) {
      setPaused(value);
      assert.equal(isSitePaused(), false, `expected ${value} to leave the site live`);
    }
  });

  it('is on for true/1, case-insensitively and through a quoted dashboard paste', () => {
    for (const value of ['true', 'TRUE', ' True ', '"true"', "'true'", '1']) {
      setPaused(value);
      assert.equal(isSitePaused(), true, `expected ${value} to pause the site`);
    }
  });
});

describe('isPausedStorefrontPath', () => {
  it('covers the commercial storefront', () => {
    for (const path of [
      '/',
      '/signup',
      '/signup/success',
      '/water-delivery',
      '/water-delivery/morristown-nj',
    ]) {
      assert.equal(isPausedStorefrontPath(path), true, `${path} should show the pause page`);
    }
  });

  it('leaves the portal, legal pages, admin app, and every API route alone', () => {
    for (const path of [
      '/portal',
      '/portal/some-token',
      '/privacy',
      '/terms',
      '/login',
      '/dashboard',
      '/settings/website',
      '/api/stripe/webhook',
      '/api/cron/daily',
      '/api/health',
      '/api/auth/check',
      '/api/portal/auth/verify',
      PAUSE_PATH,
    ]) {
      assert.equal(isPausedStorefrontPath(path), false, `${path} must keep working`);
    }
  });
});

describe('proxy — SITE_PAUSED=true renders the pause experience', () => {
  it('rewrites the storefront to the pause page (no redirect, so the URL stays put)', async () => {
    setPaused('true');
    for (const path of ['/', '/signup', '/water-delivery/morristown-nj']) {
      const response = await proxy(request(path));
      assert.equal(rewriteTarget(response), PAUSE_PATH, `${path} should render the pause page`);
      assert.equal(response.status, 200, `${path} must not answer with an error status`);
    }
  });

  it('does not touch webhooks, cron, health, auth, the portal, or the admin app', async () => {
    setPaused('true');
    for (const path of [
      '/api/stripe/webhook',
      '/api/cron/daily',
      '/api/health',
      '/api/auth/check',
      '/api/portal/auth/verify',
      '/api/pay/some-invoice',
      '/portal/some-token',
      '/privacy',
      '/terms',
      '/login',
      '/dashboard',
      '/orders',
      PAUSE_PATH,
    ]) {
      const response = await proxy(request(path));
      assert.equal(rewriteTarget(response), null, `${path} must not be rewritten while paused`);
    }
  });
});

describe('proxy — SITE_PAUSED=false preserves the normal site', () => {
  it('serves the storefront untouched', async () => {
    setPaused(false);
    for (const path of ['/', '/signup', '/water-delivery/morristown-nj']) {
      const response = await proxy(request(path));
      assert.equal(rewriteTarget(response), null, `${path} should render normally`);
      assert.equal(response.status, 200);
    }
  });
});

describe('commerce endpoints while paused', () => {
  it('pausedApiResponse is a 503 with the safe message and a Retry-After', async () => {
    const response = pausedApiResponse();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '86400');
    assert.deepEqual(await response.json(), { error: PAUSED_API_MESSAGE });
  });

  it('GET /api/pay/[invoiceId] refuses with 503 before touching the database', async () => {
    setPaused('true');
    const response = await payInvoice(request('/api/pay/inv_test'), {
      params: Promise.resolve({ invoiceId: 'inv_test' }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: PAUSED_API_MESSAGE });
  });

  it('GET /api/pay/all/[token] refuses with 503 before touching the database', async () => {
    setPaused('true');
    const response = await payAll(request('/api/pay/all/tok_test'), {
      params: Promise.resolve({ token: 'tok_test' }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: PAUSED_API_MESSAGE });
  });

  it('submitSignup refuses before creating a customer, an order, or a checkout', async () => {
    setPaused('true');
    const result = await submitSignup({} as SignupInput);
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.error, 'paused');
  });

  it('submitSignup runs its normal validation again once the pause is lifted', async () => {
    setPaused(false);
    const result = await submitSignup({} as SignupInput);
    assert.equal(result.ok, false);
    // Not 'paused' — the request reached the usual code path.
    assert.equal(result.ok === false && result.error, 'validation');
  });
});

describe('operations keep running while paused', () => {
  const signer = new Stripe(process.env.STRIPE_SECRET_KEY!);
  const secret = process.env.STRIPE_WEBHOOK_SECRET!;

  it('the Stripe webhook still verifies and acknowledges events', async () => {
    setPaused('true');
    const payload = JSON.stringify({
      id: 'evt_test_paused',
      object: 'event',
      // A refund event — exactly the historical traffic a pause must not block.
      type: 'charge.refunded',
      data: { object: { id: 'ch_test_1' } },
    });
    const signature = signer.webhooks.generateTestHeaderString({ payload, secret });
    const response = await webhookPost(
      new NextRequest('http://localhost:3000/api/stripe/webhook', {
        method: 'POST',
        body: payload,
        headers: { 'stripe-signature': signature },
      })
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true });
  });

  it('the webhook endpoint keeps rejecting non-POST deliveries the same way', () => {
    setPaused('true');
    const response = webhookGet();
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'POST');
  });
});

describe('sitemap', () => {
  it('keeps the domain indexable while paused, listing only live content', async () => {
    setPaused('true');
    const entries = await sitemap();
    const urls = entries.map((entry) => entry.url);
    assert.ok(urls.some((url) => url.endsWith('.com/')), 'the homepage must stay listed');
    assert.ok(!urls.some((url) => url.includes('/signup')), 'signup is closed while paused');
    assert.ok(
      !urls.some((url) => url.includes('/water-delivery')),
      'town pages all serve the same pause page while paused'
    );
    assert.ok(urls.some((url) => url.endsWith('/privacy')));
    assert.ok(urls.some((url) => url.endsWith('/terms')));
  });
});
