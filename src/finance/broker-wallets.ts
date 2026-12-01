import type {Currency} from '../core.ts';
import type {JournalAccount} from './journal.ts';

// Match the posting engine's cash-wallet eligibility checks before offering an account.
export function eligibleBrokerCashWallets(chart:readonly JournalAccount[],currency:Currency,used:ReadonlySet<string>=new Set()):JournalAccount[] {
  const parents=new Set(chart.flatMap(account=>account.componentOf?[account.componentOf]:[]));
  return chart.filter(wallet=>wallet.role==='asset'&&wallet.currency===currency&&wallet.id.startsWith('account/')&&
    wallet.profile?.kind==='investment'&&wallet.ownership?.purpose==='investment'&&wallet.ownership.scope==='included'&&
    wallet.ownership.ppm===1_000_000&&!wallet.componentOf&&!wallet.security&&!wallet.profile.archived&&
    !parents.has(wallet.id)&&!used.has(wallet.id));
}
