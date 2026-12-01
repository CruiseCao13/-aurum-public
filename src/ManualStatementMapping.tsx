import Papa from 'papaparse';
import {useState,type FormEvent} from 'react';
import {asDecimal,currencies,type Currency} from './core.ts';
import {manualDocument,mappedAmount,mappedDate,mappingInput,type MappingInput} from './finance/manual-mapping.ts';
import type {EvidenceDocument} from './finance/evidence.ts';
import type {JournalAccount} from './finance/journal.ts';
import type {Translate} from './WorkspaceForms.tsx';

const types=new Set(['unknown','income','expense','salary','transfer','interest','dividend','fee','tax']);
export function ManualStatementMapping({source,doc,chart,tr,value,save}:{source?:string[][];doc:EvidenceDocument;
  chart:JournalAccount[];tr:Translate;value?:MappingInput;save:(value?:MappingInput)=>void}) {
  const [mode,setMode]=useState('signed'),[grade,setGrade]=useState('format'),[error,setError]=useState('');
  const [preferredCurrency,setCurrency]=useState<Currency>('SGD');
  const wallets=chart.filter(item=>item.currency===preferredCurrency&&item.role==='asset'&&!item.componentOf&&!item.security&&!item.profile?.archived);
  const sourceText=source&&source.length<=1000?Papa.unparse(source,{delimiter:'\t'}):'';
  function preview(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    save(undefined);
    const fields=new FormData(event.currentTarget),get=(key:string)=>String(fields.get(key)??'').trim();
    const raw=fields.get('table')?.toString()??'';
    const {data,errors}=Papa.parse<string[]>(raw,{delimiter:raw.includes('\t')?'\t':',',skipEmptyLines:'greedy'});
    const first=Number(get('first')),last=Number(get('last')||data.length);
    if(errors.some(error=>error.type==='Quotes')||first<1||last>data.length||last<first||last-first>=250) {
      setError(tr('Select a valid range of up to 250 transaction rows.','请选择有效的流水范围，每次最多 250 笔。'));return;
    }
    let failedAt=first;
    try {
      const cell=(row:string[],key:string)=>row[Number(get(key))-1]?.trim()??'';
      const rows=data.slice(first-1,last).map((line,i)=>{
        failedAt=first+i;
        const date=mappedDate(cell(line,'date'),get('dateOrder') as 'printed'|'day-first'|'month-first');
        const credit=cell(line,'credit'),debit=cell(line,'debit');
        if(mode==='split'&&(!credit&&!debit||Boolean(credit)&&Boolean(debit))) throw new Error('mapping_invalid');
        const amount=mode==='signed'?mappedAmount(cell(line,'amount')):
          String(credit?BigInt(mappedAmount(credit)):-BigInt(mappedAmount(debit)));
        if(mode==='split'&&(credit?BigInt(amount)<=0n:BigInt(amount)>=0n)) throw new Error('mapping_invalid');
        const recorded=cell(line,'kind').toLowerCase();
        if(recorded&&!types.has(recorded)) throw new Error('mapping_invalid');
        return {date,amount,description:cell(line,'description'),reference:cell(line,'reference'),type:recorded||'unknown',
          transferRef:cell(line,'transfer')||undefined,balance:cell(line,'balance')?mappedAmount(cell(line,'balance')):undefined,sourceLine:failedAt};
      });
      const proof=grade==='balance'?{grade,count:Number(get('count')),opening:mappedAmount(get('opening')),closing:mappedAmount(get('closing'))}:
        grade==='totals'?{grade,count:Number(get('count')),debits:mappedAmount(get('debits')),credits:mappedAmount(get('credits'))}:{grade};
      const input=mappingInput.parse({account:get('account'),institution:get('institution'),currency:preferredCurrency,rows,proof});
      manualDocument(doc,input);
      save(input);
    } catch(error) {
      const code=error instanceof Error?error.message:'';
      setError(code==='statement_reconciliation_failed'?tr('The mapped rows disagree with the printed checks.','映射流水与原件校验值不一致。'):
        code==='mapping_balance_required'?tr('Provide the printed opening and closing balances.','请补充原件期初和期末余额。'):
        tr('Check the fields and amounts near source row ','请核对字段及金额，检查原件映射行 ')+failedAt);
    }
  }
  const column=(name:string,label:string,start=0)=><label key={name}>{label}
    <input name={name} type="number" inputMode="numeric" min={0} max={60} defaultValue={start} required/></label>;
  return <details className="unified-evidence-row">
    <summary>{tr('Map fields from this original','人工映射原件字段')}</summary>
    <form className="form" onSubmit={preview} onChange={()=>{if(value)save(undefined);}}>
      <label>{tr('Original table text','原件表格文字')}
        <textarea name="table" defaultValue={sourceText} rows={5} maxLength={100_000} required/></label>
      <p className="muted">{tr('Use tab-separated or CSV columns. Include only actual transaction rows in the selected range. Column 0 means an optional field is absent.',
        '支持制表符或 CSV 分列。选择范围内只填实际流水。可选字段不存在时填 0。')}</p>
      <div className="form-grid">
        <label>{tr('First transaction row','首笔流水行')}<input name="first" type="number" inputMode="numeric" min={1} defaultValue={1} required/></label>
        <label>{tr('Last transaction row','末笔流水行')}<input name="last" type="number" inputMode="numeric" min={1}/></label>
        <label>{tr('Source institution','来源机构')}<select name="institution">{['DBS','POSB','OCBC','Tiger','Moomoo','Other'].map(item=><option key={item}>{item}</option>)}</select></label>
        <label>{tr('Currency','币种')}<select value={preferredCurrency} onChange={event=>setCurrency(event.target.value as Currency)}>
          {currencies.map(item=><option key={item}>{item}</option>)}</select></label>
        <label>{tr('Destination account','入账账户')}<select name="account" required>
          <option value="">{tr('Choose an account','选择账户')}</option>
          {wallets.map(item=><option key={item.id} value={item.id}>{item.label??item.id}</option>)}</select></label>
        <label>{tr('Printed date order','原件日期顺序')}<select name="dateOrder">
          <option value="printed">YYYY-MM-DD / DD MMM YYYY</option><option value="day-first">DD/MM/YYYY</option><option value="month-first">MM/DD/YYYY</option>
        </select></label>
        {column('date',tr('Date column','日期列'),1)}
        <label>{tr('Amount layout','金额列版式')}<select value={mode} onChange={event=>setMode(event.target.value)}>
          <option value="signed">{tr('One signed amount column','单列带方向金额')}</option>
          <option value="split">{tr('Separate debit and credit','借方和贷方分列')}</option>
        </select></label>
        {mode==='signed'?column('amount',tr('Signed amount column','带方向金额列'),2):
          <>{column('debit',tr('Debit column','借方列'),2)}{column('credit',tr('Credit column','贷方列'),3)}</>}
        {column('description',tr('Description column','摘要列'))}{column('reference',tr('Bank reference column','原件参考编号列'))}
        {column('balance',tr('Running balance column','逐笔余额列'))}{column('transfer',tr('Shared transfer reference column','共同转账编号列'))}
        {column('kind',tr('Canonical transaction type column','标准交易类型列'))}
      </div>
      <label>{tr('Available independent controls','原件可核对依据')}<select value={grade} onChange={event=>setGrade(event.target.value)}>
        <option value="format">{tr('Format only','仅格式校验')}</option>
        <option value="totals">{tr('Totals and count','合计与笔数')}</option>
        <option value="balance">{tr('Opening and closing balances','期初及期末余额')}</option>
      </select></label>
      {grade!=='format'&&<div className="form-grid">
        <label>{tr('Printed count','原件流水笔数')}<input name="count" type="number" min={1} max={250} inputMode="numeric" required/></label>
        {grade==='balance'?<><label>{tr('Opening balance','期初余额')}<input name="opening" inputMode="decimal" required/></label>
          <label>{tr('Closing balance','期末余额')}<input name="closing" inputMode="decimal" required/></label></>:
          <><label>{tr('Total debits','借方合计')}<input name="debits" inputMode="decimal" required/></label>
            <label>{tr('Total credits','贷方合计')}<input name="credits" inputMode="decimal" required/></label></>}
      </div>}
      {!!error&&<p className="message error" role="alert">{error}</p>}
      <button type="submit" className="secondary compact">{tr('Preview mapped rows','预览映射流水')}</button>
    </form>
    {value&&<div className="form">
      <p>{tr('Rows ready for review','待复核流水')} · {value.rows.length} · {value.proof.grade==='balance'?tr('Source balances checked','原件余额核对通过'):
        value.proof.grade==='totals'?tr('Totals and count checked','合计与笔数校验通过'):tr('Format only · no balance check','仅格式校验 · 未对账')}</p>
      <ol className="statement-lines">{value.rows.map(row=><li key={row.sourceLine}>{row.sourceLine} · {row.date} · {value.currency} {asDecimal(BigInt(row.amount))} · {row.description}</li>)}</ol>
    </div>}
  </details>;
}
