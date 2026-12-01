import {useState,type FormEvent} from 'react';
import {asDecimal,parseAmount} from './core.ts';
import {rowLocator,type EvidenceDocument} from './finance/evidence.ts';
import type {BankEdits} from './finance/bank-corrections.ts';
import type {Translate} from './WorkspaceForms.tsx';

export function canCorrectBank(doc:EvidenceDocument) {
  return Boolean(doc.report&&doc.rows?.length&&!doc.extraction&&!doc.brokerage&&
    ['dbs-posb-text-v1','sg-bank-columns-v2'].includes(doc.parser));
}

export function BankFieldReview({doc,tr,edits,save}:{doc:EvidenceDocument;tr:Translate;edits:BankEdits;save:(edits:BankEdits)=>void}) {
  const [index,setIndex]=useState(-1),[error,setError]=useState(false);
  const rows=doc.rows??[];
  const row=rows[index],locator=row?rowLocator(row,index):'';
  const previous=edits.find(edit=>edit.row===locator);
  function review(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entries=new FormData(event.currentTarget);
    try {
      const date=String(entries.get('date'));
      const amount=parseAmount(String(entries.get('amount'))),balance=parseAmount(String(entries.get('balance')));
      if(!amount||date<doc.report!.from||date>doc.report!.to) throw new Error('invalid');
      save([...edits.filter(edit=>edit.row!==locator),{row:locator,date,amount:String(amount),balance:String(balance)}]);
      setError(false);setIndex(-1);
    } catch {setError(true);}
  }
  return <details className="unified-evidence-row">
    <summary>{tr('Correct extracted fields','纠正识别字段')}{edits.length?' · '+edits.length:''}</summary>
    <div className="form">
      <p className="muted">{tr('Compare the row with the original before saving. Confirmation also checks the printed closing balance.',
        '保存前请对照原件逐笔核对。确认入账还会核对原件期末余额。')}</p>
      <label>{tr('Original row','原件行号')}<select value={index} onChange={event=>{setIndex(Number(event.target.value));setError(false);}}>
        <option value={-1}>{tr('Select a row','选择流水')}</option>
        {rows.map((item,i)=><option key={rowLocator(item,i)} value={i}>{rowLocator(item,i)} · {item.posted} · {item.description}</option>)}
      </select></label>
      {row&&<form className="form" key={locator} onSubmit={review}>
        <label>{tr('Booking date','入账日期')}<input name="date" required type="date" defaultValue={previous?.date??row.posted}/></label>
        <label>{tr('Signed amount','带方向的金额')}<input name="amount" inputMode="decimal" required defaultValue={asDecimal(BigInt(previous?.amount??row.amount))}/></label>
        <label>{tr('Printed running balance','原件余额')}<input name="balance" inputMode="decimal" required
          defaultValue={previous||row.observedBalance!==undefined?asDecimal(BigInt(previous?.balance??row.observedBalance!)):''}/></label>
        {error&&<p role="alert" className="message error">{tr('Check the date and signed amounts.','请核对日期和金额方向。')}</p>}
        <button className="secondary compact" type="submit">{tr('Save row correction','保存本笔纠正')}</button>
      </form>}
      {edits.map(edit=><div className="row" key={edit.row}>
        <span>{edit.row} · {edit.date} · {asDecimal(BigInt(edit.amount))}</span>
        <button type="button" className="text-action" onClick={()=>save(edits.filter(item=>item.row!==edit.row))}>{tr('Undo correction','撤回纠正')}</button>
      </div>)}
    </div>
  </details>;
}
