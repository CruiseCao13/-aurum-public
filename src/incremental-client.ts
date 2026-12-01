import type {LedgerPage,LedgerPort,LedgerView} from './finance/incremental.ts';

let localTransport:typeof fetch|undefined;
export function installLocalTransport(transport:typeof fetch) {localTransport=transport;}
export function isLocalLedger() {return !!localTransport;}
export function workspaceFetch(input:RequestInfo|URL,init?:RequestInit) {return (localTransport??fetch)(input,init);}

export async function requestV2<T>(path:string,init?:RequestInit,transport:typeof fetch=workspaceFetch):Promise<T> {
    const controller=init?.signal?null:new AbortController();
    const timer=controller?setTimeout(()=>controller.abort(),24_000):undefined;
    try {
      const response=await transport('/api/v2/'+path,{...init,signal:init?.signal??controller?.signal,credentials:'same-origin',cache:'no-store',redirect:'manual'});
      if(!response.ok) {
        const body:unknown=await response.json().catch(()=>null);
        const code=body&&typeof body==='object'&&'error' in body&&typeof body.error==='string'?body.error:undefined;
        const detail=body&&typeof body==='object'&&'detail' in body&&typeof body.detail==='string'&&/^[a-z_0-9]{1,64}$/.test(body.detail)?body.detail:undefined;
        throw new LedgerHttpError(response.type==='opaqueredirect'?401:response.status,code,response.headers.get('cf-ray')?.split('-')[0],detail);
      }
      return await response.json() as T;
    } finally {clearTimeout(timer);}
}
export function ledgerHttp(transport:typeof fetch=workspaceFetch):LedgerPort {
  const request=<T>(path:string,init?:RequestInit)=>requestV2<T>(path,init,transport);
  return {
    overview:(month)=>request<LedgerView>('overview?'+new URLSearchParams({month})),
    activity(input) {
      const query=new URLSearchParams();
      for(const [key,value] of Object.entries(input)) if(value!==undefined) query.set(key,String(value));
      return request<LedgerPage>('events?'+query);
    },
    async append(command,revision,key) {
      const init:RequestInit={method:'POST',body:JSON.stringify(command),headers:{
        'Content-Type':'application/json','X-Aurum-Intent':'write','If-Match':`"${revision}"`,'Idempotency-Key':key
      }};
      try {return await request('commands',init);}
      catch(error) {
        if(error instanceof LedgerHttpError && error.status<500) throw error;
        return request('commands',init);
      }
    }
  };
}
export class LedgerHttpError extends Error {
  readonly status:number;
  readonly code?:string;
  readonly trace?:string;
  readonly detail?:string;
  constructor(status:number,code?:string,trace?:string,detail?:string) {
    super('Private ledger request failed');this.status=status;this.code=code;this.trace=trace;this.detail=detail;
  }
}

export async function unifiedWrite(path:string,revision:number,body:unknown) {
  const init:RequestInit={method:'POST',body:JSON.stringify(body),headers:{
    'Content-Type':'application/json','X-Aurum-Intent':'write','If-Match':`"${revision}"`,'Idempotency-Key':crypto.randomUUID()
  }};
  try {return await requestV2<{revision:number;attached?:boolean}>(path,init);}
  catch(error) {
    if(error instanceof LedgerHttpError&&(error.status<500||error.status===503&&Boolean(error.code))) throw error;
    return requestV2<{revision:number;attached?:boolean}>(path,init);
  }
}

export function describeLedgerError(error:unknown,zh:boolean) {
  const text=(en:string,cn:string)=>zh?cn:en;
  if(!(error instanceof LedgerHttpError)) return text('The connection was interrupted. Check your network and try again.','连接中断。请检查网络后重试。');
  if(error.code==='fresh_access_required') return text('Sign in again to authorize changes to the entire ledger.','请重新登录，以验证整本账本操作的身份。');
  if(error.code==='origin_denied') return text('Open the workspace from its original address and try again.','请使用工作区的原始网址打开并重试。');
  if([401,403].includes(error.status)) return text('Your session has expired. Reload and sign in again.','会话已失效，请重新加载并登录。');
  if(error.code==='account_has_balance') return text('Bring the account balance to zero before deleting it.','请先将账户余额结清，再删除账户。');
  if(error.code==='account_has_components') return text('Review the linked subaccounts before deleting this account.','请先处理关联子账户。');
  if(error.code==='entry_requires_evidence') return text('Review this entry from its original statement.','请从原始账单处理此交易。');
  if(error.code==='entry_already_corrected') return text('This entry has already been reversed.','这笔交易已冲销。');
  if(error.code==='statement_has_classification') return text('Review or undo the linked classification before deleting this statement.','请先核对或撤销账单的相关分类。');
  if(error.code==='invalid_rule_preview') return text('The selected rule no longer matches these entries. Review the latest suggestions.','这条规则已不能应用于所选流水，请核对最新范围。');
  if(error.code==='invalid_transfer_review') return text('These entries could not be matched safely. Check both sides, dates and amounts.','这些记录无法安全匹配，请核对转出、转入、日期和金额。');
  if(error.code==='statement_has_shared_entries') return text('Other confirmed statements share these entries. Review those links first.','其他已确认账单共享这些分录，请先核对关联。');
  if(error.code==='invalid_account') return text('This account change is not allowed. Check the name and account type.','无法保存此账户更改。请核对名称和账户类型。');
  if(error.code==='invalid_posting') return text('The ledger could not verify this entry. Check the date, amount and accounts.','无法核对这笔交易。请检查日期、金额和账户。');
  if(error.code==='statement_account_mismatch') return text('Choose an active account with the same currency as the statement.','请选择与账单币种相同的未归档账户。');
  if(error.code==='scan_review_required') return text('Verify the scanned rows and printed balances before confirming.','入账前请核对扫描流水和原件余额。');
  if(error.code==='local_locked') return text('Unlock your on-device ledger first.','请先解锁本机账本。');
  if(error.code==='local_storage_limit') return text('This device could not save the change. The ledger is unchanged.','设备存储空间不足，账本未变更。');
  if(error.code==='local_storage_failed') return text('This device could not read or save the ledger.','此设备无法读取或写入账本。');
  const detail=error.detail?' · '+error.detail:'';
  if(['storage_unavailable','encryption_unavailable','r2_get_failed','r2_put_failed'].includes(error.code??'')) return text(
    'Private document storage is unavailable. Your file has not been posted.','私有文件存储暂不可用，文件未入账。')+(detail||' · '+error.code);
  if(error.code==='statement_reconciliation_failed') return text('The statement and ledger totals do not reconcile. Nothing was posted.','账单与账本无法对平，未写入分录。');
  if(error.code==='mapping_balance_required') return text('The mapped running balances need a printed opening and closing balance.','映射了逐笔余额，请补充原件期初和期末余额。');
  if(error.code==='mapping_invalid'||error.code==='mapping_requires_original') return text('Check the original, account and mapped rows, then try again.','请核对原件、账户和映射字段后重试。');
  if(error.code==='bank_correction_invalid') return text('Check the corrected date and original row reference.','请核对纠正后的日期和原件行号。');
  if(error.code==='bank_correction_unreconciled') return text('The corrected statement does not reconcile. Compare its rows and printed closing balance.','纠正后仍未对平，请核对各笔流水和原件期末余额。');
  if(error.code==='broker_cash_unreconciled') return text('The opening balance, individual cash entries or closing balance does not reconcile. The report remains pending.','期初、逐笔流水或期末余额未对平，账单仍待确认。');
  if(error.code==='broker_cash_account') return text('Match each currency section to a separate brokerage cash account.','请为每个币种分配单独的券商现金账户。');
  if(error.code==='broker_trade_unlinked') return text('Check that each trade is linked to one settlement and its documented fees.','请核对每笔成交是否对应唯一结算及原件手续费。');
  if(error.code==='broker_fx_unlinked') return text('Check both currency legs and their shared conversion reference.','请核对换汇的两侧流水和共同参考编号。');
  if(error.code==='broker_cost_unavailable') return text('Earlier trade history or matching holding quantities are missing.','缺少较早成交的成本凭证，或结余数量无法对平。');
  if(error.code==='broker_cash_unidentified') return text('Classify the unknown cash entries from the original.','请按原件确认未知现金流水类型。');
  if(error.code==='broker_duplicate_movement'||error.code==='broker_cash_overlap') return text('Some entries overlap existing postings. Review the account and statement range.','部分流水与已有分录重叠，请核对账户和账期。');
  if(error.code==='broker_correction_invalid') return text('One or more corrections could not be verified. Check their dates and original rows.','部分纠正无法核验，请检查日期和原件行。');
  if(error.code==='broker_account_unavailable') return text('The broker did not return a usable account snapshot. Check the authorization, then try again.','暂时无法读取券商账户，请核对授权后重试。');
  if(error.code==='quote_not_connected') return text('The broker authorization expired. Connect again to continue.','券商授权已失效，请重新连接。');
  if(error.code==='invalid_market_history') return text('Check that every CSV row has a valid currency, date, amount and source.','请核对 CSV 每行的币种、日期、数值和来源。');
  if(error.code==='market_history_conflict') return text('An imported value conflicts with an existing value for that date.','导入数据与同日已保存记录冲突。');
  if(error.code==='market_history_limit') return text('The historical data limit has been reached.','历史数据达到本机容量上限。');
  if(error.code==='market_unavailable') return text('Broker access is temporarily unavailable.','券商连接暂不可用。');
  if(error.code==='backup_unavailable') return text('Encrypted backup is unavailable.','加密备份暂不可用。')+detail;
  if(error.code==='invalid_verification_backup') return text('Recovery failed. Check that the ZIP is complete and its recovery key is available.',
    '试恢复失败。请核对 ZIP 是否完整、对应备份密钥是否可用。');
  if(error.code==='verification_limit') return text(
    'This backup exceeds the in-app verification limit. The current ledger is unchanged.','该备份超过 App 内校验上限，当前账本未变更。');
  if(['data_proof_expired','data_revision_changed','recovery_backup_required'].includes(error.code??'')) return text(
    'The ledger or authorization changed. Confirm again to continue safely.','账本或授权已变更，请再次确认后继续。');
  if(error.code==='backup_preview_changed') return text('Choose and verify the same backup again.','请重新选择并验证同一份备份。');
  if(error.code==='backup_source_changed') return text('The ledger changed while backing up. Confirm again to protect the latest version.','备份期间账本已更新。请再次确认，以便保护最新版本。');
  if(error.code==='replacement_limit') return text('This backup is too large for an atomic overwrite.','这份备份超过原子覆盖上限。');
  if(error.code==='legacy_workspace') return text('This workspace needs its saved records migrated before use.','此工作区需要先迁移已保存的记录。');
  if(error.code==='restore_in_progress') return text('A backup restore is unfinished. Re-select that backup to continue.','备份恢复尚未完成。请重新选择同一备份继续。');
  if(error.status===409) return text('The workspace changed. Reload the latest balances and try again.','工作区已更新，请刷新余额后重试。');
  if(error.status===413) return text('This file or its extracted records exceed the upload limit. Try a smaller statement.','文件或提取记录超过上传上限，请尝试较小的账单。');
  if(error.status===415||error.status===422) return text('The document could not be verified. Check its format and try again.','无法核对文件。请检查文件格式后重试。');
  if(error.status===429) return text('Too many requests. Wait one minute and retry.','操作过于频繁，请等一分钟后重试。');
  return text('The server could not finish this request. Try again with a smaller file or check Workspace status.',
    '服务器未能处理请求。请尝试较小的文件，或到「工作区状态」检查。')+(error.trace?' · '+error.trace:'');
}
