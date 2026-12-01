import {redactImport,type ImportTrace} from './finance/import-diagnostics.ts';
import {scanInBrowser} from './evidence-scans.ts';
import {useMemo,useRef,useState,type ChangeEvent} from 'react';
import {EvidenceReadError,prepareEvidenceFile,rowLocator,type EvidenceDocument,type EvidenceReadStep} from './finance/evidence.ts';
import {brokerStatements,reconcileBrokerCash} from './finance/broker.ts';
import {localStatementReport,type StatementCheck} from './finance/statement-validation.ts';
import {saveDownload} from './LedgerOriginal.tsx';
import {parseAmount,type Currency} from './core.ts';

export function BankPdfCheck({zh,format,prior=[]}:{zh:boolean;prior?:EvidenceDocument[];format:(value:bigint,currency:Currency)=>string}) {
  const tr=(en:string,han:string)=>zh?han:en;
  const [checks,setChecks]=useState<StatementCheck[]>([]);
  const [diagnostics,setDiagnostics]=useState<Array<Awaited<ReturnType<typeof redactImport>>>>([]);
  const [busy,setBusy]=useState(false);
  const [expected,setExpected]=useState<Record<string,{count:string;closing:string}>>({});
  const running=useRef(false);
  const results=useMemo(()=>localStatementReport(checks,prior),[checks,prior]);
  async function read(event:ChangeEvent<HTMLInputElement>) {
    const files=Array.from(event.currentTarget.files??[]);
    event.currentTarget.value='';
    if(!files.length||running.current) return;
    running.current=true;setBusy(true);setChecks([]);setDiagnostics([]);setExpected({});
    try {
      if(files.length>12) {
        setChecks([{name:'',problem:tr('Choose up to 12 samples.','每次最多选择 12 份样本。')}]);return;
      }
      for(const file of files) {
        let result:StatementCheck,code:string|undefined;
        const trace:ImportTrace={},stages:EvidenceReadStep[]=[];
        try {
          const {document,scan,digest}=await prepareEvidenceFile(file,new Date().toISOString(),step=>stages.push(step),new Set(),scanInBrowser,trace);
          code=scan?.status==='failed'?scan.code:document?.status==='unsupported'?'unsupported_layout':undefined;
          result=document?.status==='parsed'?{name:file.name,document,digest}:
            {name:file.name,digest,problem:scan?.status==='failed'?tr('This scan could not be read wholly on this device.','此设备未能完整识别扫描件。'):
              tr('These tables did not provide enough verifiable data for import. Keep the original and check its printed fields.',
                '没有找到足以入账的数据。请保留原件并核对原件所列字段。')};
        } catch(error) {
          code=error instanceof EvidenceReadError?error.message:'file_read_failed';
          result={name:file.name,problem:error instanceof EvidenceReadError&&error.message==='pdf_password'?
            tr('Open the password-protected PDF first.','请先解锁受密码保护的 PDF。'):
            tr('The PDF or its statement fields could not be verified.','无法核验 PDF 或账单字段。')};
        }
        const redacted=await redactImport(trace,stages,result.document,code);
        setChecks(previous=>[...previous,result]);
        setDiagnostics(previous=>[...previous,redacted]);
      }
    } finally {running.current=false;setBusy(false);}
  }
  const identified=checks.filter(item=>item.document?.report).length;
  function download() {
    const report={version:2,localOnly:true,files:diagnostics.map((item,index)=>({...item,file:index+1,
      duplicateOriginal:results[index].alreadyPresent,duplicateCandidates:results[index].duplicates.length,missing:results[index].missing,
      confirmedCount:expected[index]?.count?Number(expected[index].count)===results[index].transactionCount:null,
      confirmedClosing:expected[index]?.closing?sameClosing(index):null}))};
    saveDownload(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}),'Aurum-redacted-diagnostics.json');
  }
  function sameClosing(index:number) {
    const account=checks[index]?.document?.report;
    try {return account?parseAmount(expected[index].closing)===BigInt(account.closing):null;}
    catch {return null;}
  }
  return <details className="unified-evidence-row">
    <summary>{tr('Verify bank PDFs on this device','在此设备核验银行 PDF')}</summary>
    <div className="form">
      <p className="muted">{tr('Check bank statements, payslips and brokerage reports against the original. Files stay on this device.',
        '可用银行账单、工资单和券商报告对照原件。文件留在此设备。')}</p>
      <input className="file-choice" type="file" accept=".pdf,.csv,.png,.jpeg,.jpg,application/pdf,text/csv,image/png,image/jpeg"
        aria-label={tr('Choose statements for local verification','选择本地核验文件')}
        multiple disabled={busy} onChange={event=>void read(event)}/>
      {busy&&<p role="status">{tr('Reading statements on this device…','正在此设备读取文件…')}</p>}
      {!!checks.length&&<p>{tr('Readable bank tables','识别到银行流水表')} · {identified}/{checks.length}</p>}
      {!!diagnostics.length&&<button className="secondary compact" disabled={busy} onClick={download}>{tr('Download redacted diagnostics','下载脱敏诊断')}</button>}
      {checks.map(({name,document,problem},index)=>{
        const wanted=expected[index]??{count:'',closing:''};
        const update=(field:'count'|'closing',value:string)=>setExpected(previous=>({...previous,[index]:{...wanted,[field]:value}}));
        const count=document?.rows?.length??0,currency=document?.report?.currency;
        let closing:bigint|null=null;
        try {if(wanted.closing&&document?.report) closing=BigInt(document.report.closing)-parseAmount(wanted.closing);}
        catch { /* Leave comparison unavailable until the amount is complete. */ }
        return <div className="form" key={index}>
          <strong dir="auto">{name}</strong>
          {diagnostics[index]&&<p className="muted">{tr('Pages','页数')} {diagnostics[index].pages??'—'} ·
            {' '+tr('Text layer','文字层')} {diagnostics[index].textLayer===null?'—':diagnostics[index].textLayer?tr('Present','有'):tr('Absent','无')} ·
            {' '+tr('Extracted lines','提取行数')} {diagnostics[index].extractionRows??'—'}</p>}
          {problem&&<p className="message error">{problem}</p>}
          {document?.payroll&&<div className="form">
            <p>{document.payroll.institution} · {document.payroll.slip.paidOn.date}</p>
            <p>{tr('Gross pay','税前金额')} · {format(BigInt(document.payroll.slip.gross),document.payroll.slip.currency)}</p>
            <p>{tr('Net pay','实发金额')} · {format(BigInt(document.payroll.slip.net),document.payroll.slip.currency)}</p>
            <p>{tr('Extracted payroll items','提取工资明细')} · {document.payroll.slip.lines.length}</p>
          </div>}
          {results[index].alreadyPresent&&<p>{tr('The same original appears more than once.','发现同一份原件。')}</p>}
          {!!results[index].duplicates.length&&<p>{results[index].duplicates.length} {tr('transactions with duplicate candidates','笔流水有重复候选')}</p>}
          {document&&brokerStatements(document).map((item,position)=><div className="form" key={item.broker+item.account}>
            <p>{item.broker} · {item.from} → {item.to} · {tr('Account','账户')} {position+1}</p>
            <p>{tr('Extracted trades','提取成交')} · {item.fills.length}</p>
            <p>{tr('Reported positions','报告持仓')} · {item.positions.length}</p>
            {item.cash?.map(section=>{
              const check=reconcileBrokerCash(section);
              return <div key={section.currency}>
                <p>{section.currency} · {section.rows.length} {tr('cash movements','笔现金流水')}</p>
                <p>{tr('Statement totals difference','整期对账差额')} · {check.discrepancy===null?tr('Unavailable','无法计算'):format(BigInt(check.discrepancy),section.currency)}</p>
                {!!check.mismatch.length&&<p className="message error">{tr('Rows needing review','待核对行')} · {check.mismatch.join(' · ')}</p>}
              </div>;
            })}
          </div>)}
          {document?.wealth&&<p>OCBC · {document.wealth.asOf} · {document.wealth.positions.length} {tr('reported balances','项报告余额')}</p>}
          {document?.report&&currency&&<>
            <p>{document.report.institution} · {document.report.from} → {document.report.to}</p>
            <p>{tr('Extracted rows','提取流水')} · {count}</p>
            <p>{tr('Opening balance','期初余额')} · {format(BigInt(document.report.opening),currency)}</p>
            <p>{tr('Closing balance','期末余额')} · {format(BigInt(document.report.closing),currency)}</p>
            <p>{tr('Statement totals difference','整期对账差额')} · {document.statementCheck?
              format(BigInt(document.statementCheck.discrepancy),currency):tr('Unavailable','无法计算')}</p>
            {!!document.statementCheck?.mismatch.length&&<p className="message error">
              {tr('Rows or totals needing review','待核对行或汇总')} · {document.statementCheck.mismatch.join(' · ')}</p>}
            {results[index].rowDifferences.map(item=><p className="muted" key={item.location}>
              {item.location} · {tr('Printed balance minus calculated balance','原件余额与计算余额差额')} · {format(BigInt(item.difference),item.currency)}
            </p>)}
            {document.rows?.length?<details className="unified-evidence-row">
              <summary>{tr('Compare individual transactions','逐笔核对流水')}</summary>
              <ol className="statement-lines">{document.rows.map((row,position)=><li key={rowLocator(row,position)}>
                <span>{row.posted} · {rowLocator(row,position)}</span>
                <span dir="auto">{row.description}</span>
                <strong>{format(BigInt(row.amount),row.currency)}</strong>
                <small>{tr('Printed balance','原件余额')} · {row.observedBalance===undefined?tr('Not printed','原件未列出'):
                  format(BigInt(row.observedBalance),row.currency)}</small>
              </li>)}</ol>
            </details>:null}
            <label>{tr('Expected printed transaction count','原账单实际流水笔数')}<input type="text" inputMode="numeric"
              value={wanted.count} onChange={event=>update('count',event.target.value)}/></label>
            {/^(?:0|[1-9]\d{0,4})$/.test(wanted.count)&&<p>{tr('Extracted / independently counted','提取 / 独立核对笔数')} · {count}/{wanted.count}</p>}
            <label>{tr('Expected printed closing balance','原账单实际期末余额')}<input type="text" inputMode="decimal"
              value={wanted.closing} onChange={event=>update('closing',event.target.value)}/></label>
            {closing!==null&&<p>{tr('Difference from independently recorded closing','与独立记录的期末余额差额')} · {format(closing,currency)}</p>}
          </>}
        </div>;
      })}
    </div>
  </details>;
}
