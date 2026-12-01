import {eligibleBrokerCashWallets} from './finance/broker-wallets.ts';
import {brokerStatements,type BrokerCorrections,type EvidenceBrokerRules} from './finance/broker.ts';
import {ruleDescription,type EvidenceDocument} from './finance/evidence.ts';
import type {JournalAccount} from './finance/journal.ts';
import {asDecimal,parseAmount} from './core.ts';

export type BrokerChoice={wallets:Record<string,string>;edits:Record<string,BrokerCorrections[number]>;invalid:Record<string,boolean>};
type Translate=(en:string,zh:string)=>string;
export const emptyBrokerChoice:BrokerChoice={wallets:{},edits:{},invalid:{}};
export function brokerTargets(doc:EvidenceDocument) {
  return brokerStatements(doc).flatMap(statement=>(statement.cash??[]).map(cash=>({
    id:JSON.stringify([statement.account,cash.currency]),statement,cash
  })));
}
export function brokerSelection(doc:EvidenceDocument,choice:BrokerChoice) {
  return brokerTargets(doc).map(({id,statement,cash})=>({statement:statement.account,currency:cash.currency,wallet:choice.wallets[id]??''}));
}

export function BrokerStatementReview({doc,chart,tr,value,onChange,rules=[]}:{doc:EvidenceDocument;chart:JournalAccount[];
  tr:Translate;value:BrokerChoice;onChange:(next:BrokerChoice)=>void;rules?:EvidenceBrokerRules}) {
  return <div className="form">
    <p>{tr('Match every currency to its own brokerage cash account. Opening cash must agree with the ledger.',
      '请为每个币种选定独立券商现金账户。账单期初现金须与账本一致。')}</p>
    {brokerTargets(doc).map(({id,statement,cash})=><details className="unified-evidence-row" key={id} open>
      <summary>{statement.broker} · {statement.account} · {cash.currency} · {cash.rows.length} {tr('cash entries','笔现金流水')}</summary>
      <label>{tr('Brokerage cash account','券商现金账户')}<select value={value.wallets[id]??''} onChange={event=>
        onChange({...value,wallets:{...value.wallets,[id]:event.target.value}})}>
        <option value="">{tr('Choose cash account','选择现金账户')}</option>
        {eligibleBrokerCashWallets(chart,cash.currency,new Set(Object.entries(value.wallets).filter(([scope])=>scope!==id)
          .map(([,selected])=>selected))).map(item=><option key={item.id} value={item.id}>{item.label??item.id}</option>)}
      </select></label>
      <details className="unified-evidence-row" open={cash.rows.some(row=>row.kind==='unknown'||row.amount===null||row.balance===null||!row.date||!row.reference)}>
        <summary>{tr('Check or correct cash rows','核对或纠正现金流水')}</summary>
        {cash.rows.map(row=>{
          const edit=value.edits[row.locator];
          const matches=new Set(rules.filter(rule=>!rule.disabledAt&&rule.broker===statement.broker&&rule.label===ruleDescription(row.label)).map(rule=>rule.kind));
          const suggested=row.kind==='unknown'&&matches.size===1?[...matches][0]:undefined;
          const update=(change:Partial<BrokerCorrections[number]>,invalid=value.invalid)=>onChange({...value,invalid,edits:{...value.edits,[row.locator]:{
            ...(edit??{locator:row.locator,kind:row.kind,amount:row.amount??'',balance:row.balance??'',posted:row.date?.date??'',reference:row.reference??undefined,related:row.related}),...change}}});
          return <details className="unified-evidence-row" key={row.locator}>
            <summary>{row.locator} · {row.label}</summary>
            <p>{row.date?.date??tr('Missing date','缺少日期')} · {cash.currency} · {row.reference??tr('Missing reference','缺少编号')}</p>
            <label>{tr('Movement type','资金类型')}<select value={edit?.kind??row.kind} onChange={event=>update({kind:event.target.value as BrokerCorrections[number]['kind']})}>
              {([['unknown',tr('Unknown','未知')],['deposit',tr('Deposit','入金')],['withdrawal',tr('Withdrawal','出金')],['buy',tr('Buy settlement','买入结算')],
                ['sell',tr('Sell settlement','卖出结算')],['dividend',tr('Dividend','股息')],['interest',tr('Interest','利息')],
                ['fee',tr('Fee','手续费')],['tax',tr('Tax','税费')],['fx',tr('FX conversion','换汇')]] as const)
                .map(([kind,label])=><option key={kind} value={kind}>{label}</option>)}
            </select></label>
            {suggested&&<button className="secondary compact" onClick={()=>update({kind:suggested})}>{tr('Use saved suggestion','使用已保存建议')} · {suggested}</button>}
            {matches.size>1&&<p>{tr('Saved rules disagree. Choose the movement type from the original.','已保存规则有冲突，请按原件选择类型。')}</p>}
            <label>{tr('Booking date','入账日期')}<input type="date" value={edit?.posted??row.date?.date??''} onChange={event=>update({posted:event.target.value})}/></label>
            <label>{tr('Statement reference','原件流水编号')}<input defaultValue={edit?.reference??row.reference??''} onBlur={event=>{
              const reference=event.target.value.trim()||undefined;if(reference!==(edit?.reference??row.reference??undefined)) update({reference});
            }}/></label>
            <label>{tr('Related reference','关联编号')}<input defaultValue={edit?.related??row.related} onBlur={event=>{
              const related=event.target.value.trim()||undefined;if(related!==(edit?edit.related:row.related)) update({related});
            }}/></label>
            {(['amount','balance'] as const).map(field=><label key={field}>{field==='amount'?tr('Signed amount','带方向的金额'):tr('Printed running balance','原件余额')}
              <input inputMode="decimal" defaultValue={edit?.[field]||row[field]!==null?asDecimal(BigInt(edit?.[field]||row[field]||'0')):''} onBlur={event=>{
                try {
                  const parsed=String(parseAmount(event.target.value));
                  event.target.setCustomValidity('');
                  update({[field]:parsed},{...value.invalid,[row.locator+'/'+field]:false});
                } catch {
                  onChange({...value,invalid:{...value.invalid,[row.locator+'/'+field]:true}});
                  event.target.setCustomValidity(tr('Enter a valid amount','请输入有效金额'));event.target.reportValidity();
                }
              }}/></label>)}
            {edit?.kind!==undefined&&edit.kind!==row.kind&&edit.kind!=='unknown'&&<label className="reset-agreement">
              <input type="checkbox" checked={!!edit.remember} onChange={event=>update({remember:event.target.checked})}/>
              {tr('Suggest this type for identical labels from this broker','遇到相同券商和相同摘要时建议此类型')}</label>}
          </details>;
        })}
      </details>
    </details>)}
  </div>;
}
