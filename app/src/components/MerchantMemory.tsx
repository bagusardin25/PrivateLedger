// Remembered merchants: lets the user inspect or forget saved merchant-memory rules
// without wiping their transactions or Privacy Ledger.

import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, History, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { db } from '../lib/data/db';
import { clearMerchantRules, deleteMerchantRule } from '../lib/state/actions';
import { plural } from '../lib/util/format';
import { Badge, Button } from './ui';

function formatMerchantKey(key: string): string {
  return key
    .split(' ')
    .map((word, index) => {
      if ((index === 0 && word.length <= 3) || word.includes('&')) return word;
      return word.charAt(0) + word.slice(1).toLowerCase();
    })
    .join(' ');
}

export function MerchantMemory({ className = '' }: { className?: string }) {
  const rules = useLiveQuery(
    async () => (await db.merchantRules.toArray()).sort((a, b) => b.updatedAt - a.updatedAt),
    [],
    [],
  );
  const [confirmClear, setConfirmClear] = useState(false);

  if (rules.length === 0) return null;

  const forgetAll = async () => {
    await clearMerchantRules();
    setConfirmClear(false);
  };

  return (
    <details className={`group overflow-hidden rounded-xl border border-line bg-surface ${className}`}>
      <summary className="flex list-none flex-wrap items-center gap-2.5 px-4 py-3 text-[13px] transition-colors hover:bg-sunken">
        <History aria-hidden className="size-4 shrink-0 text-fg-muted" />
        <span className="font-medium text-fg">Remembered merchants</span>
        <Badge tone="neutral">{rules.length}</Badge>
        <span className="hidden text-xs text-fg-muted sm:inline">Applied automatically on future imports</span>
        <ChevronDown aria-hidden className="ml-auto size-4 text-fg-muted transition-transform group-open:rotate-180" />
      </summary>

      <div className="border-t border-line-soft bg-sunken px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <p className="text-xs text-fg-muted">
            Removing a merchant stops auto-sorting it on future imports. Existing transactions stay as they are.
          </p>
          {rules.length > 1 &&
            (confirmClear ? (
              <div role="group" aria-label="Confirm forgetting all remembered merchants" className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-danger-ink">Forget {plural(rules.length, 'merchant')}?</span>
                <Button variant="danger" className="min-h-7 px-2.5 text-xs" onClick={() => void forgetAll()}>
                  Forget all
                </Button>
                <Button variant="ghost" className="min-h-7 px-2 text-xs" onClick={() => setConfirmClear(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <Button variant="ghost" className="min-h-7 px-2 text-xs" onClick={() => setConfirmClear(true)}>
                <Trash2 aria-hidden className="size-3.5" /> Forget all
              </Button>
            ))}
        </div>

        <ul className="divide-y divide-line-soft overflow-hidden rounded-lg border border-line bg-surface" aria-label="Remembered merchants">
          {rules.map((rule) => {
            const label = formatMerchantKey(rule.merchantKey);
            return (
              <li key={rule.merchantKey} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5 text-xs">
                <span className="font-medium text-fg">{label}</span>
                <Badge tone={rule.type === 'business' ? 'ink' : 'neutral'}>
                  {rule.type === 'business' ? 'Business' : rule.type === 'personal' ? 'Personal' : 'Unsure'}
                </Badge>
                <span className="text-fg-muted">{rule.category}</span>
                <button
                  type="button"
                  onClick={() => void deleteMerchantRule(rule.merchantKey)}
                  aria-label={`Forget ${label}`}
                  title={`Forget ${label}`}
                  className="ml-auto inline-flex size-7 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-subtle hover:text-danger-fg"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </details>
  );
}
