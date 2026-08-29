'use client';

import { CheckCircle2, Loader2 } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { joinRelaunchList } from '@/server/actions/relaunch';
import { fieldError, fieldLabel, inputBase } from './styles';

type FormState = 'idle' | 'sending' | 'done';

/**
 * "Get notified when we're back" — the one thing the pause page asks for.
 * The address goes to the owner through the same notification pipeline the
 * waitlist uses; nothing here starts an order or a subscription.
 */
export function RelaunchNotifyForm() {
  const emailId = useId();
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState(''); // honeypot
  const [state, setState] = useState<FormState>('idle');
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (state === 'sending') return;
    setError(null);
    setState('sending');
    try {
      const outcome = await joinRelaunchList({ email, website });
      if (outcome.ok) {
        setState('done');
      } else {
        setError(outcome.message);
        setState('idle');
      }
    } catch {
      setError('We could not save that just now. Please try again in a moment.');
      setState('idle');
    }
  }

  if (state === 'done') {
    return (
      <p className="flex items-start gap-2 rounded-xl bg-emerald-50 px-4 py-4 text-[15px] font-medium text-emerald-800">
        <CheckCircle2 size={20} className="mt-0.5 shrink-0" aria-hidden="true" />
        You’re on the list — we’ll email you the moment deliveries start again.
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <h2 className="text-lg font-semibold text-brand-navy">Get notified when we’re back</h2>
      <p className="mt-1.5 text-[15px] leading-relaxed text-brand-ink">
        Leave your email and we’ll let you know as soon as deliveries resume. No other mail, ever.
      </p>

      {/* Honeypot — hidden from humans; any value means a bot */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor="relaunch-website">Website</label>
        <input
          id="relaunch-website"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
        <div>
          <label htmlFor={emailId} className={fieldLabel}>
            Email address
          </label>
          <input
            id={emailId}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            className={inputBase}
          />
        </div>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={state === 'sending'}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-blue px-5 text-[15px] font-semibold text-white transition-colors hover:bg-brand-bluedark disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-navy"
          >
            {state === 'sending' && <Loader2 size={17} className="animate-spin" aria-hidden="true" />}
            Notify me
          </button>
        </div>
      </div>
      {error && <p className={fieldError}>{error}</p>}
    </form>
  );
}
