import {useState} from 'react';
import {FileText,Upload} from 'lucide-react';
import {singaporeDate,type Account,type Currency} from './core.ts';
import {accountKey,type Book} from './finance/journal.ts';
import {rowLocator,evidenceRange,maxBatchFiles,stageBatch,type Evidence,type FileResult} from './finance/evidence.ts';
import {scanInBrowser} from './evidence-scans.ts';
import {payrollTotals} from './finance/payroll.ts';
import {confirmBatch,decide,exceptions,reconcileBalance,undoBatch,undoDecision,type Exception} from './finance/reconciliation.ts';
import {canAnchor, cleanStatement, missingMonths, statementHistory} from './finance/history.ts';
import {decideMany,disableRule,rememberRule,suggestRule} from './finance/review.ts';
import type {Key,Translate} from './labels.ts';

type Format = (value:bigint,currency:Currency,original?:boolean) => string;
type Model = {book:Book;evidence:Evidence;t:Translate;money:Format};
type Props = Model & {accounts:Account[];accountName:(id:string) => string;commit:(book:Book,evidence:Evidence) => Promise<boolean>;
  privateMode:boolean;saveOriginal:(id:string,file:File,mime:string)=>Promise<void>};
const fileStates:Record<FileResult['state'],Key> = {
  parsed:'fileParsed',unsupported:'fileUnsupported',duplicate:'fileDuplicate',failed:'fileFailed'
};
const reasons:Record<Exception['reason'],Key> = {
  unknown:'unknownPurpose',transfer:'missingLeg',account:'unknownAccount',duplicate:'sourceConflict',
  payroll:'unmatchedPayroll',unposted:'notPosted'
};

export function EvidenceCapture({book,evidence,t,money,accounts,accountName,commit,privateMode,saveOriginal}:Props) {
  const [progress,setProgress] = useState<{total:number;files:FileResult[]} | null>(null);
  const [busy,setBusy] = useState(false);
  const [failure,setFailure] = useState<Key | null>(null);
  const [scanning,setScanning] = useState(false);
  const [revoke,setRevoke] = useState('');
  const [selected,setSelected] = useState<string[]>([]);
  const inbox = exceptions(book,evidence);
  const docs = new Map(evidence.documents.map(doc => [doc.id,doc]));
  const undone = new Set(evidence.decisions.flatMap(item => item.reverses ? [item.reverses] : []));
  const activeDecisions = [...new Map(evidence.decisions.filter(decision => decision.action !== 'undo' && !undone.has(decision.id))
    .map(decision => [decision.item,decision])).values()];
  const hidden = new Set(activeDecisions.filter(item => item.action === 'defer').map(item => item.item));
  const update = async (run:() => {book:Book;evidence:Evidence}) => {
    setFailure(null);
    try {
      const next = run();
      if (!await commit(next.book,next.evidence)) setFailure('evidenceChanged');
    } catch (error) {
      setFailure(error instanceof Error && error.message === 'undoClassificationFirst' ? 'undoClassification' : 'invalidEvidence');
    }
  };
  async function upload(files:File[]) {
    if (!files.length) return;
    if (files.length > maxBatchFiles) {setFailure('tooManyFiles');return;}
    setFailure(null);
    setBusy(true);
    setProgress({total:files.length,files:[]});
    try {
      const results:FileResult[]=[];
      const next = await stageBatch(evidence,files,crypto.randomUUID(),new Date().toISOString(),result => {
        results.push(result);
        setProgress(current => current && {...current,files:[...current.files,result]});
      },async(format,bytes)=>{
        setScanning(true);
        try {return await scanInBrowser(format,bytes);}
        finally {setScanning(false);}
      });
      if (next !== evidence && !await commit(book,next)) {setFailure('evidenceChanged');return;}
      if(privateMode) {
        let missingOriginal=false;
        for(const [index,result] of results.entries()) {
          const file=files[index];
          const suffix=file.name.split('.').at(-1)?.toLowerCase();
          const mime=suffix==='pdf' ? 'application/pdf' : suffix==='png' ? 'image/png' :
            suffix==='jpeg' || suffix==='jpg' ? 'image/jpeg' : undefined;
          if(result.document && mime) {
            try {await saveOriginal(result.document,file,mime);}
            catch {missingOriginal=true;}
          }
        }
        if(missingOriginal) setFailure('cloudOriginal');
      }
    } catch {setFailure('invalidEvidence');}
    finally {setBusy(false);}
  }
  const visible=inbox.filter(item => !hidden.has(item.id));
  const selection=visible.filter(item => selected.includes(item.id));
  const eligible=(item:Exception,action:'expense'|'income') => item.row && item.event &&
    ['unknown','transfer'].includes(item.reason) && (BigInt(item.row.amount) < 0n) === (action === 'expense');
  const bulk = (action:'expense'|'income'|'defer'|'suggested') => {
    update(() => decideMany(book,evidence,selection.map(item => ({
      id:item.id,action:action === 'suggested' ? suggestRule(evidence,item.row!)!.action : action
    })),crypto.randomUUID(),new Date().toISOString()));
    setSelected([]);
  };
  function choose(item:Exception,action: 'expense'|'income'|'transfer'|'loan'|'defer',counter?:string) {
    update(() => decide(book,evidence,item.id,action,crypto.randomUUID(),new Date().toISOString(),counter ? accountKey(counter) : undefined));
  }
  return <div className="evidence-workspace">
    <section className="panel">
      <h2 className="section-title">{t('evidenceTitle')}</h2>
      <div className="form">
        <p className="muted">{t(privateMode?'cloudEvidence':'evidenceIntro')}</p>
        <label className="file-trigger primary compact"><Upload size={17}/>{t('uploadEvidence')}
          <input type="file" aria-label={t('uploadEvidence')} accept=".csv,.json,.pdf,.png,.jpg,.jpeg,.webp" multiple disabled={busy}
            onChange={event => {const files = Array.from(event.currentTarget.files ?? []);event.currentTarget.value='';void upload(files);}}/>
        </label>
        {!privateMode && <div className="file-actions">
          <a className="secondary compact" href="/samples/round3-bank.csv" download>{t('sampleStatement')}</a>
          <a className="secondary compact" href="/samples/round3-payroll.json" download>{t('samplePayroll')}</a>
          <a className="secondary compact" href="/samples/round3-balance.json" download>{t('sampleBalance')}</a>
        </div>}
        {progress && <div aria-live="polite" className="evidence-progress">
          <p>{t('fileProgress')} {progress.files.length}/{progress.total}</p>
          {scanning&&<p>{t('ocrReading')}</p>}
          <progress value={progress.files.length} max={progress.total} aria-label={t('fileProgress')}/>
          <ul>{progress.files.map((result,index) => <li key={index}>{result.name} <small>· {t(fileStates[result.state])}</small>
            {result.scan?.status==='read'&&<details><summary>{t('ocrOnDevice')}</summary>
              <p className="statement-errors" dir="auto">{result.scan.summary.text||t('ocrEmpty')}</p>
            </details>}
            {result.scan?.status==='failed'&&<p>{t('ocrUnavailable')}</p>}
          </li>)}</ul>
        </div>}
        {failure && <p className="message error" role="alert">{t(failure)}</p>}
      </div>
      {evidence.batches.slice().reverse().map(batch => <div className="evidence-block" key={batch.id}>
        <p className="evidence-heading"><strong>{t(batch.status === 'pending' ? 'batchPending' : batch.status === 'confirmed' ? 'batchConfirmed' : 'batchReversed')}</strong>
          <span className="muted">{batch.documents.length} {t('files')}</span></p>
        <details open={batch.status === 'pending' ? true : undefined}>
          <summary>{t('fileDetails')}</summary>
          {batch.documents.map(id => {
            const doc = docs.get(id)!;
            const {from,to} = evidenceRange(doc);
            return <details key={id} className="evidence-file">
              <summary><FileText size={15}/> {doc.name} <small>· {t(doc.status === 'parsed' ? 'fileParsed':'fileUnsupported')}{from && ' · '+from+(to && to !== from ? ' → '+to : '')}</small></summary>
              {doc.statementCheck && !cleanStatement(doc) && <p className="message error">{t('documentDifference')}</p>}
              {doc.rows && <ul>{doc.rows.map((row,index) => <li key={index}>{rowLocator(row,index)} · {row.posted} · {accountName(row.account)} · {row.reference} · {row.description} · {money(BigInt(row.amount),row.currency,true)}
                {row.balance !== undefined && ' · '+t('balance')+' '+money(BigInt(row.balance),row.currency,true)}</li>)}</ul>}
              {doc.wealth && <ul>{doc.wealth.positions.map(item => <li key={item.locator}>{item.locator} · {item.product} · {money(BigInt(item.balance),item.currency,true)}</li>)}</ul>}
              {doc.payroll && (() => {
                const {workMonths,net,paidMonth} = payrollTotals(doc.payroll.slip);
                return <ul>
                  <li>{t('payReceivedMonth')} {paidMonth} · {money(net,doc.payroll.slip.currency,true)}</li>
                  {[...workMonths].map(([month,amount]) => <li key={month}>{t('workMonth')} {month} · {money(amount,doc.payroll!.slip.currency,true)}</li>)}
                </ul>;
              })()}
            </details>;
          })}
        </details>
        {batch.status === 'pending' && <button className="primary compact" disabled={busy} onClick={() => update(() => confirmBatch(book,evidence,batch.id,new Date().toISOString()))}>{t('confirmBatch')}</button>}
        {batch.status === 'confirmed' && (revoke === batch.id
          ? <div className="file-actions"><button className="danger compact" onClick={() => {update(() => undoBatch(book,evidence,batch.id,new Date().toISOString()));setRevoke('');}}>{t('confirmUndoBatch')}</button>
            <button className="secondary compact" onClick={() => setRevoke('')}>{t('cancel')}</button></div>
          : <button className="link-btn" onClick={() => setRevoke(batch.id)}>{t('undoBatch')}</button>)}
      </div>)}
    </section>
    <section className="panel">
      <h2 className="section-title">{t('reviewInbox')} <small>· {inbox.filter(item => !hidden.has(item.id)).length}</small></h2>
      {!inbox.length && <p className="section-title muted">{t('noExceptions')}</p>}
      {selection.length > 0 && <div className="evidence-block">
        <p>{t('reviewSelected')} {selection.length}</p>
        <div className="file-actions">
          <button className="secondary compact" onClick={() => bulk('defer')}>{t('bulkDefer')}</button>
          <button className="secondary compact" disabled={!selection.every(item => eligible(item,'expense'))} onClick={() => bulk('expense')}>{t('bulkExpense')}</button>
          <button className="secondary compact" disabled={!selection.every(item => eligible(item,'income'))} onClick={() => bulk('income')}>{t('bulkIncome')}</button>
          <button className="secondary compact" disabled={!selection.every(item => item.row && suggestRule(evidence,item.row))}
            onClick={() => bulk('suggested')}>{t('applySuggestions')}</button>
        </div>
      </div>}
      {visible.map(item => {
        const debit = item.row && BigInt(item.row.amount) < 0n;
        const editable = Boolean(item.event && (item.reason === 'unknown' || item.reason === 'transfer'));
        const choices = accounts.filter(account => !account.archived && account.currency === item.row?.currency && account.kind === (debit ? 'receivable' : 'liability'));
        const waiting = activeDecisions.find(decision => decision.item === item.id)?.action === 'transfer';
        const suggestion=item.row && suggestRule(evidence,item.row);
        return <article key={item.id} className="evidence-block">
          <p className="evidence-heading"><label className="review-select"><input type="checkbox" checked={selected.includes(item.id)}
            onChange={event => setSelected(event.target.checked ? [...selected,item.id] : selected.filter(id => id !== item.id))}/>
            <strong>{t(reasons[item.reason])}</strong></label>{item.row && <span>{money(BigInt(item.row.amount),item.row.currency,true)}</span>}</p>
          {item.row && <p>{item.row.description} · {item.row.posted}</p>}
          <small>{docs.get(item.document)?.name} · {item.locator}</small>
          {suggestion && <p>{t('ruleSuggestion')} {t(suggestion.action)}</p>}
          <p className="muted">{t(waiting ? 'waitingLeg' : editable ? 'suspenseImpact' : 'noClassification')}</p>
          <div className="file-actions">
            {editable && <>
              <button className="secondary compact" onClick={() => choose(item,'transfer')}>{t('waitTransfer')}</button>
              <label className="exception-loan">{t('chooseLoan')}
                <select aria-label={t('chooseLoan')} value="" disabled={!choices.length}
                  onChange={event => choose(item,'loan',event.target.value)}>
                  <option value="">{t('account')}</option>
                  {choices.map(account => <option key={account.id} value={account.id}>{accountName(account.id)}</option>)}
                </select>
              </label>
              <button className="secondary compact" onClick={() => choose(item,debit ? 'expense' : 'income')}>{t(debit ? 'chooseSpend' : 'chooseIncome')}</button>
            </>}
            <button className="secondary compact" onClick={() => choose(item,'defer')}>{t('deferException')}</button>
          </div>
        </article>;
      })}
      {activeDecisions.length > 0 && <details className="evidence-block">
        <summary>{t('resolutionHistory')}</summary>
        {activeDecisions.map(decision => {
          const original = inbox.find(item => item.id === decision.item);
          const event = book.events.find(item => item.id === decision.event);
          return <div className="evidence-heading" key={decision.id}>
            <small>{event?.memo ?? original?.row?.description ?? decision.action}</small>
            {(decision.action === 'expense' || decision.action === 'income') &&
              !evidence.rules?.some(rule => rule.decision === decision.id && !rule.disabledAt) &&
              <button className="link-btn" onClick={() => update(() =>
                rememberRule(book,evidence,decision.id,crypto.randomUUID(),new Date().toISOString()))}>{t('saveVerifiedRule')}</button>}
            <button className="link-btn" onClick={() => update(() => undoDecision(book,evidence,decision.item,crypto.randomUUID(),new Date().toISOString()))}>{t('undoDecision')}</button>
          </div>;
        })}
      </details>}
      {Boolean(evidence.rules?.length) && <details className="evidence-block">
        <summary>{t('verifiedRules')}</summary>
        {evidence.rules?.map(rule => <div key={rule.id} className="evidence-heading">
          <small>{rule.description} · {rule.institution} · {t(rule.action)}</small>
          {rule.disabledAt || undone.has(rule.decision) ? <small>{t('ruleDisabled')}</small> :
            <button className="link-btn" onClick={() => update(() =>
              disableRule(book,evidence,rule.id,new Date().toISOString()))}>{t('disableRule')}</button>}
        </div>)}
      </details>}
    </section>
  </div>;
}

export function AccountEvidence({book,evidence,t,money,account,accountName,onAnchor}:Model & {
  account:Account;accountName:(id:string) => string;onAnchor:(documentId:string) => Promise<boolean>
}) {
  const [date,setDate]=useState('');
  const [anchorError,setAnchorError]=useState(false);
  const key = accountKey(account.id);
  const docs = new Map(evidence.documents.map(doc => [doc.id,doc]));
  const confirmed = new Set(evidence.batches.filter(batch => batch.status === 'confirmed').flatMap(batch => batch.documents));
  const reports = evidence.documents.filter(doc => confirmed.has(doc.id) && doc.report?.account === account.id);
  const history=statementHistory(book,evidence,account.id);
  const spans=reports.filter(item => item.statementCheck).map(item => item.report!);
  const first=spans.map(item => item.from.slice(0,7)).sort()[0];
  const last=spans.map(item => item.to.slice(0,7)).sort().at(-1);
  const missing=first && last ? missingMonths(history.references,first,last) : [];
  const historical=date ? history.balance(date) : null;
  const movements = book.events.filter(event => !event.id.startsWith('legacy/') && event.postings.some(line => line.account === key));
  if (!reports.length && !movements.length) return null;
  return <>
    {reports.length > 0 && <h3 className="section-title">{t('reconciliation')}</h3>}
    {reports.map(doc => {
      const report = doc.report!;
      const check = reconcileBalance(book,report);
      const sound = !doc.statementCheck || cleanStatement(doc);
      return <details className="evidence-block" key={doc.id}>
        <summary>{t(check?.status === 'verified' && sound ? 'statementVerified':'statementDifference')} · {report.to}</summary>
        <p className="muted">{doc.name} · {report.from} → {report.to}</p>
        <dl className="evidence-values">
          <div><dt>{t('reportedClosing')}</dt><dd>{money(BigInt(report.closing),report.currency,true)}</dd></div>
          {check && <>
            <div><dt>{t('calculatedClosing')}</dt><dd>{money(check.calculated,report.currency,true)}</dd></div>
            <div><dt>{t('difference')}</dt><dd>{money(check.difference,report.currency,true)}</dd></div>
            <div><dt>{t('openingDifference')}</dt><dd>{money(check.openingDifference,report.currency,true)}</dd></div>
          </>}
        </dl>
        {!sound && <p className="message error">{t('documentDifference')} · {doc.statementCheck!.mismatch.join(', ')}</p>}
        {canAnchor(book,evidence,doc,singaporeDate()) && <button className="secondary compact" onClick={async () => setAnchorError(!await onAnchor(doc.id))}>{t('acceptOpening')}</button>}
        {anchorError && <p role="alert">{t('invalidEvidence')}</p>}
      </details>;
    })}
    {spans.length > 0 && <div className="evidence-block">
      <h3>{t('historyTitle')}</h3>
      {missing.length > 0 && <p>{t('uncoveredMonths')} {missing.join(' · ')}</p>}
      <label>{t('historyDate')} <input type="date" aria-label={t('historyDate')} value={date} onChange={event => setDate(event.target.value)}/></label>
      {date && <p>{historical === null ? t('historyGap') : money(historical,account.currency,true)}</p>}
    </div>}
    {movements.length > 0 && <h3 className="section-title">{t('evidenceActivity')}</h3>}
    {movements.slice().reverse().map(event => {
      const posting = event.postings.find(line => line.account === key)!;
      const links = evidence.links.filter(link => link.event === (event.reverses ?? event.id));
      const flow = event.flow ? book.events.filter(item => item.flow === event.flow && item.id !== event.id) : [];
      return <details key={event.id} className="evidence-block">
        <summary>{event.memo || t('activity')} · {money(BigInt(posting.units),account.currency,true)}{event.reverses && ' · '+t('reversal')}</summary>
        <p className="muted">{t('bankPostedDate')} {event.posted}{event.dates?.activity && ' · '+t('transactionDate')+' '+event.dates.activity.date}
          {event.dates?.value && ' · '+t('valueDate')+' '+event.dates.value.date}</p>
        {links.map(link => <p key={link.document+'/'+link.locator}>{docs.get(link.document)?.name} · {link.locator}</p>)}
        {flow.map(related => <p key={related.id}>{t('linkedEvent')} {related.posted} · {related.postings
          .filter(line => line.account.startsWith('account/')).map(line => accountName(line.account.slice(8))).join(' / ') || t('counterpartAdjustment')}</p>)}
      </details>;
    })}
  </>;
}
