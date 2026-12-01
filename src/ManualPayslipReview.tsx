import Papa from 'papaparse';
import {useState,type FormEvent} from 'react';
import {mappedAmount,mappedDate} from './finance/manual-mapping.ts';
import {payroll,payrollTotals,type Payroll} from './finance/payroll.ts';
import type {JournalAccount} from './finance/journal.ts';
import type {Translate} from './WorkspaceForms.tsx';

export type PayslipMapping={account:string;slip:Payroll};
export function ManualPayslipReview({doc,chart,tr,value,save}:{doc:string;chart:JournalAccount[];
  tr:Translate;value?:PayslipMapping;save:(next?:PayslipMapping)=>void}) {
  const [error,setError]=useState(false);
  function preview(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();save(undefined);setError(false);
    const data=new FormData(event.currentTarget),get=(key:string)=>String(data.get(key)??'').trim();
    try {
      const account=chart.find(item=>item.id===get('account'))!;
      const raw=get('items');
      const parsed=Papa.parse<string[]>(raw,{delimiter:raw.includes('\t')?'\t':',',skipEmptyLines:'greedy'});
      if(parsed.errors.length||parsed.data.some(row=>row.length!==3)) throw new Error('invalid_payroll');
      const slip=payroll.parse({id:'mapped/'+doc,currency:account.currency,paidOn:{date:mappedDate(get('paidOn'),'printed')},
        bankReference:get('reference'),gross:mappedAmount(get('gross')),net:mappedAmount(get('net')),
        lines:parsed.data.map(([month,type,amount])=>({type:type.trim(),workMonth:month.trim(),paid:mappedAmount(amount)}))});
      payrollTotals(slip);
      save({account:account.id,slip});
    } catch {setError(true);}
  }
  return <details className="unified-evidence-row">
    <summary>{tr('Map a SMRT payslip','人工映射 SMRT 工资单')}</summary>
    <form className="form" onSubmit={preview} onChange={()=>{if(value)save(undefined);}}>
      <p className="muted">{tr('The payslip is matched to an existing bank payment. It does not create a second salary entry.',
        '工资单用于关联已有银行工资款项，不生成第二笔工资。')}</p>
      <label>{tr('Receiving account','工资到账账户')}<select name="account" required>
        <option value="">{tr('Choose an account','选择账户')}</option>
        {chart.filter(item=>item.role==='asset'&&!item.componentOf&&!item.security&&!item.profile?.archived)
          .map(item=><option value={item.id} key={item.id}>{item.label??item.id} · {item.currency}</option>)}
      </select></label>
      <div className="form-grid">
        <label>{tr('Pay date','发薪日期')}<input name="paidOn" type="date" required/></label>
        <label>{tr('Bank payment reference','银行工资参考编号')}<input name="reference" maxLength={100} required/></label>
        <label>{tr('Printed gross pay','原件税前金额')}<input name="gross" inputMode="decimal" required/></label>
        <label>{tr('Printed net pay','原件实发金额')}<input name="net" inputMode="decimal" required/></label>
      </div>
      <label>{tr('Earning month, item type, printed amount','所属月份、项目类型、原件金额')}
        <textarea name="items" rows={4} placeholder="YYYY-MM,base,…" maxLength={30000} required/></label>
      <p className="muted">{tr('Use one item per row. Common types are base, allowance, overtime, bonus, arrears and deduction.',
        '每行一个项目。常用类型为 base（基本薪资）、allowance（津贴）、overtime（加班）、bonus（奖金）、arrears（补发）和 deduction（扣款）。')}</p>
      {error&&<p className="message error" role="alert">{tr('The mapped amounts or dates do not match the payslip.','映射金额或日期不符合工资单。')}</p>}
      <button type="submit" className="secondary compact">{tr('Verify mapped payslip','核对映射工资单')}</button>
    </form>
    {value&&<p>{value.slip.lines.length} {tr('payslip lines checked against gross and net pay','个薪资项目已按税前及实发金额校验')}</p>}
  </details>;
}
