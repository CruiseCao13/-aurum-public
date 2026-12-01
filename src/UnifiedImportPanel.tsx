import {ManualPayslipReview,type PayslipMapping} from './ManualPayslipReview.tsx';
import {eligibleBrokerCashWallets} from './finance/broker-wallets.ts';
import {ManualStatementMapping} from './ManualStatementMapping.tsx';
import type {MappingInput} from './finance/manual-mapping.ts';
import {BankFieldReview,canCorrectBank} from './BankFieldReview.tsx';
import type {BankEdits} from './finance/bank-corrections.ts';
import {BrokerStatementReview,brokerSelection,brokerTargets,emptyBrokerChoice,type BrokerChoice} from './BrokerStatementReview.tsx';
import {LedgerOriginal} from './LedgerOriginal.tsx';
import {CheckCircle2,FileText,Upload} from 'lucide-react';
import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import {BankPdfCheck} from './BankPdfCheck.tsx';
import {momentInstant,type JournalAccount} from './finance/journal.ts';
import {parseAmount,type Currency} from './core.ts';
import {bankSource,EvidenceReadError,prepareEvidenceFile,rowLocator,type BankRow,type Evidence,type EvidenceDocument,type ScanPreview} from './finance/evidence.ts';
import {scanInBrowser} from './evidence-scans.ts';
import type {reviewableTransfers} from './finance/transfer-review.ts';
import type {Exception} from './finance/reconciliation.ts';
import {ruleBatchLimit,ruleImpact,suggestRule} from './finance/review.ts';
import {ExchangePreview,confirmExchange,exchangeIssue,explainExchange,previewExchange,type SelectedExchange} from './ExchangePreview.tsx';
import {exchangeLimit} from './finance/exchange-schema.ts';
import {minor} from './finance/exchange.ts';
import {WorkspaceSheet} from './WorkspaceForms.tsx';
import {describeLedgerError,isLocalLedger,LedgerHttpError,requestV2,unifiedWrite} from './incremental-client.ts';

type Draft={source?:string[][];bytes:ArrayBuffer;doc:EvidenceDocument;mime:string;id:string;scan?:ScanPreview};
type ReviewView={evidence:Evidence;originals:string[];exceptions:Exception[];pendingOverlaps?:Exception[];transfers?:ReturnType<typeof reviewableTransfers>;reports:Array<{id:string;canAnchor:boolean;result:{difference:string;status:string}|null}>};
const encode=(buffer:ArrayBuffer)=>{
  const bytes=new Uint8Array(buffer);
  const native=(bytes as Uint8Array&{toBase64?():string}).toBase64;
  if(native) return native.call(bytes);
  let binary='';
  for(let index=0;index<bytes.length;index+=8192) binary+=String.fromCharCode(...bytes.subarray(index,index+8192));
  return btoa(binary);
};
const mimes:Record<string,string>={pdf:'application/pdf',csv:'text/csv',json:'application/json',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg'};

export function UnifiedImportPanel({revision,refresh,zh,format,chart,newAccount,openStatus}:{revision:number;refresh:()=>Promise<void>;zh:boolean;format:(n:bigint,c:Currency)=>string;chart:JournalAccount[];newAccount?:()=>void;openStatus:()=>void}) {
  const [context,setContext]=useState<ReviewView|null>(null);
  const [ruleSelection,setRuleSelection]=useState<Record<string,string[]>>({});
  const [transferKeys,setTransferKeys]=useState<string[]>([]);
  const [exchange,setExchange]=useState<SelectedExchange>();
  const [bankEdits,setBankEdits]=useState<Record<string,BankEdits>>({});
  const [overlapChoices,setOverlapChoices]=useState<Record<string,string>>({});
  const [brokers,setBrokers]=useState<Record<string,BrokerChoice>>({});
  const [payslips,setPayslips]=useState<Record<string,PayslipMapping|undefined>>({});
  const [mappings,setMappings]=useState<Record<string,MappingInput|undefined>>({});
  const [drafts,setDrafts]=useState<Draft[]>([]);
  const [scanChecks,setScanChecks]=useState<Record<string,{count:string;opening:string;closing:string}>>({});
  const [assigned,setAssigned]=useState<Record<string,string>>({});
  const [remember,setRemember]=useState<Record<string,boolean>>({});
  const [failed,setFailed]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [removed,setRemoved]=useState(false);
  const [deleting,setDeleting]=useState<string>();
  const [signIn,setSignIn]=useState(false);
  const [visible,setVisible]=useState(20);
  const [storageFault,setStorageFault]=useState(false);
  const field=useRef<HTMLInputElement>(null);
  const chooser=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const active=useRef(false);
  const tr=(en:string,han:string)=>zh?han:en;
  const locale=zh?'zh-SG':'en-SG';
  const dateFormat=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'});
  const timeFormat=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Singapore'});
  function rows(doc:EvidenceDocument,limit:number) {
    if(!doc.rows?.length) return null;
    return <ul className="statement-lines">{doc.rows.slice(0,limit).map((row:BankRow,index)=>{
      const instant=momentInstant(row.activity);
      const day=row.activity?.date??row.posted;
      const date=instant?timeFormat.format(new Date(instant)):dateFormat.format(new Date(day+'T00:00:00Z'));
      return <li key={rowLocator(row,index)}>
        <time className="muted" dateTime={instant??day} title={instant}>{date}</time>
        <span dir="auto">{row.description}</span>
        <strong>{format(BigInt(row.amount),row.currency)}</strong>
        {doc.extraction==='ocr'&&row.observedBalance!==undefined&&<small>
          {tr('Posted','入账')} · {dateFormat.format(new Date(row.posted+'T00:00:00Z'))}
          {' · '+tr('Printed balance','原件余额')+' '}{format(BigInt(row.observedBalance),row.currency)}
        </small>}
      </li>;
    })}</ul>;
  }

  useEffect(()=>{
    let mounted=true;
    void requestV2<ReviewView>('evidence').then(next=>{if(mounted)setContext(next);},
      error=>{if(mounted)setFailed(describeLedgerError(error,zh));});
    return ()=>{mounted=false;};
  },[zh]);

  useEffect(()=>{
    const control=field.current;
    const cancel=()=>{
      clearTimeout(chooser.current);
      setMessage(zh?'未选择文件。':'No file selected.');
    };
    control?.addEventListener('cancel',cancel);
    return ()=>{control?.removeEventListener('cancel',cancel);clearTimeout(chooser.current);};
  },[zh]);

  async function synchronize() {
    await refresh();
    const next=await requestV2<ReviewView>('evidence');
    setContext(next);
    return next;
  }
  async function perform(effect:()=>Promise<unknown>) {
    if(active.current) return;
    active.current=true;setBusy(true);setMessage('');setFailed('');setStorageFault(false);setSignIn(false);
    try {await effect();}
    catch(error) {
      setMessage('');
      if(error instanceof LedgerHttpError&&error.code==='revision_conflict') {
        try {
          await synchronize();
          setFailed(tr('The ledger changed. Review the refreshed data and try again.','账本已更新，请核对最新数据后重试。'));
          return;
        } catch { /* Preserve the original error if the latest data cannot be loaded. */ }
      }
      setStorageFault(error instanceof LedgerHttpError&&['storage_unavailable','encryption_unavailable','r2_get_failed','r2_put_failed'].includes(error.code??''));
      setSignIn(error instanceof LedgerHttpError&&error.code==='fresh_access_required');
      setFailed(describeLedgerError(error,zh));
    }
    finally {active.current=false;setBusy(false);}
  }
  const candidates=(doc:EvidenceDocument)=>chart.filter(item=>item.role==='asset'&&!item.componentOf&&!item.security&&!item.profile?.archived&&
    !!doc.rows?.length&&doc.rows.every(row=>row.currency===item.currency));
  const single=(doc:EvidenceDocument)=>!!doc.rows?.length&&new Set(doc.rows.map(row=>row.account)).size===1;
  function checkedScan(draft:Draft) {
    const fields=scanChecks[draft.id];
    if(!fields||!draft.doc.report||!/^[1-9][0-9]{0,3}$/.test(fields.count)) return undefined;
    try {
      const values={count:Number(fields.count),opening:String(parseAmount(fields.opening)),closing:String(parseAmount(fields.closing))};
      if(values.count===draft.doc.rows?.length&&values.opening===draft.doc.report.opening&&values.closing===draft.doc.report.closing) return values;
    } catch { /* Incomplete numeric inputs remain pending. */ }
  }
  const previousRows=context?.evidence.documents.flatMap(doc=>doc.rows??[])??[];
  const decisions=context?.evidence.decisions??[];
  const undoneDecisions=new Set(decisions.flatMap(item=>item.reverses?[item.reverses]:[]));
  const savedRules=context?.evidence.rules?.filter(rule=>!rule.disabledAt&&!undoneDecisions.has(rule.decision))??[];
  function selection(draft:Draft) {
    if(Object.hasOwn(assigned,draft.id)) return assigned[draft.id];
    const first=draft.doc.rows?.[0];
    if(!first) return '';
    const mapped=previousRows.find(row=>row.institution===first.institution&&(row.sourceAccount??row.account)===first.account)?.account??first.account;
    const available=candidates(draft.doc);
    return available.find(item=>item.id==='account/'+mapped)?.id??'';
  }
  const knownSource=(draft:Draft)=>context?.evidence.documents.some(doc=>doc.id===draft.doc.id&&doc.exchange?.sourceHash===doc.id);
  function choosing() {
    clearTimeout(chooser.current);
    setFailed('');setStorageFault(false);
    setMessage(tr('Waiting for file selection…','等待文件选择…'));
    chooser.current=setTimeout(()=>setMessage(tr('If Files did not open, tap the file picker again.','如未打开「文件」，请再次轻点文件选择器。')),15000);
  }
  function upload(event:ChangeEvent<HTMLInputElement>) {
    clearTimeout(chooser.current);
    const selector=event.currentTarget,files=Array.from(selector.files??[]);
    selector.value='';
    if(!files.length) {setMessage(tr('No file selected.','未选择文件。'));return;}
    void perform(async()=>{
      setDrafts([]);setAssigned({});setExchange(undefined);
      const jsonFiles=files.filter(file=>/\.json$/i.test(file.name));
      for(const file of jsonFiles) {
        if(file.size>exchangeLimit) {
          if(files.length===1) {setFailed(explainExchange(new LedgerHttpError(413,'body_limit'),zh));return;}
          continue;
        }
        setMessage(tr('Checking JSON file…','正在检查 JSON 文件…'));
        let raw:unknown;
        try {raw=JSON.parse(await file.text());}
        catch {continue;}
        if(!raw||typeof raw!=='object'||!('schema_version' in raw)) continue;
        if(files.length!==1) {setFailed(tr('Choose the exchange package by itself.','请单独选择一个交换数据包。'));setMessage('');return;}
        try {
          setMessage(tr('Checking sources and reconciling the package…','正在校验来源并核对数据包…'));
          setExchange(await previewExchange(file));
          setMessage('');
        } catch(error) {setFailed(explainExchange(error,zh));setMessage('');}
        return;
      }
      if(files.length>10) {setFailed(tr('Choose up to 10 files at a time.','每次最多选择 10 份文件。'));return;}
      const parsed:Draft[]=[],unread:string[]=[];
      const known=new Set<string>();
      const stages={read:tr('Reading file','读取文件'),pdf:tr('Starting PDF reader','启动 PDF 阅读器'),
        parse:tr('Extracting statement data','提取账单数据'),ocr:tr('Reading the image on this device','正在此设备识别图片文字')};
      const errors:Record<string,string>={
        file_size:tr('Empty file or above the 4 MiB limit','文件为空或超过 4 MiB'),
        file_read_timeout:tr('File read timed out','读取文件超时'),
        file_read_failed:tr('Could not read the file from this device','无法从此设备读取文件'),
        pdf_start_failed:tr('PDF reader could not start. Reload and retry.','PDF 阅读器未能启动，请刷新后重试。'),
        pdf_timeout:tr('PDF extraction timed out','PDF 提取超时'),
        pdf_limit:tr('PDF is too long to process at once','PDF 页数或内容超过单次处理上限'),
        pdf_password:tr('Select a PDF that opens without a password','请选择可直接打开的 PDF'),
        pdf_invalid:tr('This PDF could not be read','无法读取此 PDF'),
        pdf_bank_layout:tr('Text was read, but the account, period or transaction table could not be verified.','已读取文字，但无法核对银行账户、账期或完整流水表。'),
        file_layout_invalid:tr('This file format could not be verified','无法核对文件格式')
      };
      for(const [index,file] of files.entries()) {
        const mime=mimes[file.name.split('.').at(-1)?.toLowerCase()??''];
        const position=' · '+(index+1)+'/'+files.length;
        if(!mime) {unread.push(file.name+' · '+tr('Unsupported file type','不支持该文件类型'));continue;}
        try {
          let source:string[][]|undefined;
          const result=await prepareEvidenceFile(file,new Date().toISOString(),step=>setMessage(stages[step]+position+': '+file.name),known,scanInBrowser,undefined,
            ['application/pdf','text/csv','image/png','image/jpeg'].includes(mime)?rows=>{source=rows;}:undefined);
          if(!result.document) {unread.push(file.name+' · '+tr('Duplicate file in this selection','本次所选文件中有重复'));continue;}
          known.add(result.digest);
          parsed.push({source:result.document.status==='unsupported'?source:undefined,bytes:result.bytes,doc:result.document,mime,id:crypto.randomUUID(),scan:result.scan});
        } catch(error) {
          const detail=error instanceof EvidenceReadError?errors[error.message]:undefined;
          unread.push(file.name+' · '+(detail??errors.file_read_failed));
        }
      }
      setDrafts(parsed);
      const recognized=parsed.filter(draft=>draft.doc.status==='parsed').length;
      setMessage(parsed.length?tr('Files read: '+parsed.length+' · Parsed: '+recognized+' · Needs mapping: '+(parsed.length-recognized),
        '已读取 '+parsed.length+' 份 · 已解析 '+recognized+' 份 · 待映射 '+(parsed.length-recognized)+' 份'):'');
      if(unread.length) setFailed(unread.join('\n'));
    });
  }
  function acceptExchange() {
    if(!exchange) return;
    void perform(async()=>{
      setMessage(tr('Saving the encrypted package and ledger…','正在保存加密数据包并入账…'));
      let result:Awaited<ReturnType<typeof confirmExchange>>;
      try {result=await confirmExchange(exchange);}
      catch(error) {
        if(error instanceof LedgerHttpError&&error.code==='revision_conflict') {
          try {setExchange(await previewExchange(exchange.file));}
          catch(reason) {setFailed(explainExchange(reason,zh));setMessage('');return;}
          setMessage(tr('The ledger changed. Review the refreshed preview before confirming.','账本已更新，请核对新的预览后确认。'));
        } else {setFailed(explainExchange(error,zh));setMessage('');}
        return;
      }
      setExchange(undefined);
      try {
        await synchronize();
        setMessage(result.duplicate?tr('Package already recorded · No new ledger entries','数据包已有记录 · 没有新增分录'):
          exchange.preview.posted||exchange.preview.openingCount?tr('Exchange package imported.','数据包已导入。'):
            tr('Package saved · No new ledger entries','数据包已保存 · 没有新增分录'));
      } catch {
        setMessage(tr('The package is saved. Reload to see the latest balances.','数据包已保存，请刷新查看最新余额。'));
      }
    });
  }
  const brokerChoice=(id:string)=>brokers[id]??emptyBrokerChoice;
  const setBrokerChoice=(id:string,value:BrokerChoice)=>setBrokers(previous=>({...previous,[id]:value}));
  const brokerAction=(id:string,doc:EvidenceDocument)=>{
    const choice=brokerChoice(id);
    return {action:'confirm-broker',id,mappings:brokerSelection(doc,choice),edits:Object.values(choice.edits)};
  };
  const brokerReady=(id:string,doc:EvidenceDocument)=>!Object.values(brokerChoice(id).invalid).some(Boolean)&&
    brokerSelection(doc,brokerChoice(id)).every((item,_,all)=>eligibleBrokerCashWallets(chart,item.currency,
      new Set(all.filter(other=>other!==item).map(other=>other.wallet))).some(wallet=>wallet.id===item.wallet));
  const bankReview=(id:string,doc:EvidenceDocument)=>canCorrectBank(doc)&&<BankFieldReview doc={doc} tr={tr}
    edits={bankEdits[id]??[]} save={edits=>setBankEdits(previous=>({...previous,[id]:edits}))}/>;
  const hasMapping=(id:string)=>Boolean(mappings[id]||payslips[id]);
  const pendingChoices=(doc:string)=>context?.pendingOverlaps?.filter(item=>item.document===doc)??[];
  function overlapReview(doc:string) {
    const items=pendingChoices(doc);
    if(!items.length) return null;
    return <div className="form">
      <h4>{tr('Check possible duplicates','核对可能重复的流水')}</h4>
      {items.map(item=><label key={item.id}>
        {item.row?.description||item.locator} · {item.row?.posted} · {item.row&&format(BigInt(item.row.amount),item.row.currency)}
        <select value={overlapChoices[item.id]??''} onChange={event=>setOverlapChoices(previous=>({...previous,[item.id]:event.target.value}))}>
          <option value="">{tr('Choose how to import this row','选择本笔流水的处理方式')}</option>
          {item.matches?.map(match=><option key={match.id} value={'match/'+match.id}>
            {tr('Link to existing entry','关联已有交易')} · {match.memo||match.kind}</option>)}
          {item.separate&&<option value="keep">{tr('Import as a separate entry','作为独立交易入账')}</option>}
        </select>
      </label>)}
    </div>;
  }
  const showMapper=(id:string,doc:EvidenceDocument,source?:string[][])=>doc.status==='unsupported'&&
    ['pdf','csv','image'].includes(doc.format)&&<>
      {!payslips[id]&&<ManualStatementMapping doc={doc} chart={chart} tr={tr} source={source} value={mappings[id]}
        save={value=>setMappings(previous=>({...previous,[id]:value}))}/>}
      {doc.format==='pdf'&&!mappings[id]&&<ManualPayslipReview doc={doc.id} chart={chart} tr={tr} value={payslips[id]}
        save={value=>setPayslips(previous=>({...previous,[id]:value}))}/>}
    </>;
  const confirmAction=(id:string,target=id)=>{
    if(payslips[id]) return {action:'confirm-payroll',id:target,...payslips[id]};
    if(mappings[id]) return {action:'confirm-mapped',id:target,mapping:mappings[id]};
    const batch=context?.evidence.batches.find(item=>item.id===target);
    const overlaps=(batch?.documents??[]).flatMap(doc=>pendingChoices(doc)).flatMap(item=>{
      const choice=overlapChoices[item.id];
      return choice?[{id:item.id,choice:choice==='keep'?'keep':'match',target:choice.startsWith('match/')?choice.slice(6):undefined}]:[];
    });
    return bankEdits[id]?.length?{action:'confirm-bank',id:target,edits:bankEdits[id],overlaps}:{action:'confirm',id:target,overlaps};
  };
  function confirmDrafts() {
    void perform(async()=>{
      let nextRevision=revision,stored=0,skipped=0;
      const submitted=new Set<string>();
      const done=new Set<string>();
      try {
        for(const draft of drafts) {
          const prior=context?.evidence.batches.find(batch=>batch.id===draft.id||hasMapping(draft.id)&&batch.documents.includes(draft.doc.id));
          const target=prior?.id??draft.id;
          const isBroker=brokerTargets(draft.doc).length>0;
          if(!prior) {
            const account=!isBroker&&single(draft.doc)?selection(draft):undefined;
            if(!isBroker&&single(draft.doc)&&!account&&!knownSource(draft)) throw new LedgerHttpError(422,'statement_account_mismatch');
            const scanReview=checkedScan(draft);
            if(draft.doc.extraction&&!scanReview) throw new LedgerHttpError(422,'scan_review_required');
            setMessage(tr('Encrypting and uploading…','正在加密上传…')+' '+draft.doc.name);
            try {
              const result=await unifiedWrite('evidence/stage',nextRevision,{batch:draft.id,mime:draft.mime,account:account||undefined,
                document:draft.doc,scanReview,bytes:encode(draft.bytes)});
              nextRevision=result.revision;
              if(result.attached||knownSource(draft)) {stored++;done.add(draft.id);continue;}
            } catch(error) {
              if(!(error instanceof LedgerHttpError&&error.code==='duplicate_original')) throw error;
              skipped++;
              done.add(draft.id);
              continue;
            }
          }
          if(!prior||prior.status==='pending'||hasMapping(draft.id)&&prior.status==='confirmed') {
            setMessage(tr('Confirming in the ledger…','正在确认入账…')+' '+draft.doc.name);
            const result=await unifiedWrite('evidence/action',nextRevision,isBroker?brokerAction(draft.id,draft.doc):confirmAction(draft.id,target));
            nextRevision=result.revision;
          }
          if(prior?.status==='reversed') skipped++;
          else submitted.add(target);
          done.add(draft.id);
        }
      } catch(error) {
        // Recover the authoritative revision and whether upload or posting already committed.
        try {await synchronize();}
        catch { /* Keep the current draft for retry if the connection is still down. */ }
        throw error;
      } finally {
        setDrafts(previous=>previous.filter(draft=>!done.has(draft.id)));
      }
      setMessage(tr('Refreshing balances and reports…','正在更新余额及财报…'));
      let latest:ReviewView;
      try {latest=await synchronize();}
      catch(error) {
        setFailed(describeLedgerError(error,zh));
        setMessage(tr('Files were processed. Reload to verify posting results.','文件已处理，请刷新核对入账结果。'));
        return;
      }
      const batches=latest.evidence.batches.filter(batch=>submitted.has(batch.id));
      const posted=batches.filter(batch=>batch.events.length>0).length;
      stored+=batches.length-posted;
      setMessage((posted?tr('Confirmed statements: '+posted,'已入账 '+posted+' 份'):tr('No new ledger entries','没有新增分录'))+
        (stored?tr(' · Originals saved: '+stored,' · 已保留原件 '+stored+' 份'):'')+
        (skipped?tr(' · Duplicates or withdrawn: '+skipped,' · 重复或已撤回 '+skipped+' 份'):''));
    });
  }
  function action(body:unknown) {
    void perform(async()=>{
      setMessage(tr('Saving changes…','正在保存修改…'));
      await unifiedWrite('evidence/action',revision,body);
      setDeleting(undefined);
      setTransferKeys([]);
      setRuleSelection({});
      setMessage(tr('Changes saved. Refreshing balances…','已保存，正在更新余额…'));
      let latest:ReviewView;
      try {latest=await synchronize();}
      catch {setFailed(tr('Changes were saved. Reload to see the latest balances.','修改已保存，请刷新查看最新余额。'));setMessage('');return;}
      const args=body as {action?:string;id?:string};
      const batch=latest.evidence.batches.find(item=>item.id===args.id);
      setMessage(args.action?.startsWith('confirm')&&batch&&!batch.events.length?
        tr('Evidence saved · no new entries','凭证已保存 · 无新增分录'):tr('Ledger updated.','账本已更新。'));
    });
  }
  return <section className="panel statement-workflow">
    <div className="form statement-intro">
      <div className="statement-header"><span className="visual-icon"><Upload size={20}/></span><div><h2>{tr('Upload statements','上传账单')}</h2>
        <p className="muted">{tr('Choose a bank statement PDF, or add JSON, CSV or image evidence.','请选择银行账单 PDF，也可补充 JSON、CSV 或图片凭证。')}</p></div></div>
      {!isLocalLedger()&&<a className="secondary compact" href="/?ledger=local#capture">
        {tr('Open on-device import for private files','真实文件请使用本机账本')}</a>}
      <input ref={field} className="file-choice" id="statement-files" aria-label={tr('Choose files','选择文件')} type="file" multiple
        accept=".pdf,.csv,.json,.png,.jpg,.jpeg,application/pdf,text/csv,application/json,image/png,image/jpeg" disabled={busy} onClick={choosing} onChange={upload}/>
      <p className="message statement-status" role="status">{message}</p>
      {failed&&<p className="message error statement-errors" role="alert">{failed}</p>}
      {storageFault&&<button className="text-action" onClick={openStatus}>{tr('Open workspace status','查看工作区状态')}</button>}
      {!context&&!busy&&failed&&<button className="secondary compact" onClick={()=>void perform(synchronize)}>{tr('Retry loading statements','重新加载账单')}</button>}
    </div>
    <BankPdfCheck zh={zh} format={format} prior={context?.evidence.documents}/>
    {exchange&&<ExchangePreview selection={exchange} busy={busy} tr={tr} format={format} accept={acceptExchange} close={()=>setExchange(undefined)}/>}
    {drafts.length>0&&<div className="form statement-preview">
      <h3>{tr('Review files','核对文件')}</h3>
      {drafts.map(draft=><div className="draft-file" key={draft.id}>
        <p><FileText size={17}/><strong>{draft.doc.name}</strong></p>
        <small>{draft.doc.report?.institution??draft.doc.payroll?.institution??draft.doc.brokerage?.broker??draft.doc.rows?.[0]?.institution??
          (draft.doc.wealth?'OCBC':draft.doc.format==='image'?tr('Image original','图片原件'):tr('Layout not recognized','未识别版式'))}
          {draft.doc.rows?.length?' · '+draft.doc.rows.length+tr(' transactions',' 笔交易'):''}</small>
        {brokerTargets(draft.doc).length>0&&<BrokerStatementReview doc={draft.doc} chart={chart} tr={tr} value={brokerChoice(draft.id)}
          onChange={choice=>setBrokerChoice(draft.id,choice)} rules={context?.evidence.brokerRules}/>}
        {!brokerTargets(draft.doc).length&&single(draft.doc)&&!knownSource(draft)&&<label>{tr('Statement account','账单对应账户')}<select value={selection(draft)} disabled={busy} onChange={event=>setAssigned({...assigned,[draft.id]:event.target.value})}>
          <option value="">{tr('Choose an account','选择账户')}</option>
          {candidates(draft.doc).map(item=><option value={item.id} key={item.id}>{item.label??item.id} · {item.currency}</option>)}
        </select></label>}
        {!brokerTargets(draft.doc).length&&single(draft.doc)&&!knownSource(draft)&&!candidates(draft.doc).length&&newAccount&&<button className="secondary compact" onClick={newAccount}>{tr('Add a matching account','添加同币种账户')}</button>}
        {draft.doc.status==='unsupported'&&draft.doc.format!=='image'&&<p className="muted">{tr('The file can be kept as an original. Its contents cannot be posted automatically.','可保留文件原件，内容暂不能自动入账。')}</p>}
        {!!draft.doc.statementCheck?.mismatch.length&&<p className="message error">{tr('The statement has a balance discrepancy. Review it before confirming.','账单余额无法对平，请核对后确认。')}</p>}
        {draft.scan?.status==='read'&&<details className="unified-evidence-row" open>
          <summary>{tr('Text read on this device','此设备识别的文字')}</summary>
          <p className="muted">{tr('Check these results against the original. This text cannot create transactions.','请对照原件核对。识别文字不会生成流水。')}</p>
          {draft.scan.summary.text?<p className="statement-errors" dir="auto">{draft.scan.summary.text}</p>:
            <p className="muted">{tr('No readable text was found.','未识别到可读文字。')}</p>}
        </details>}
        {draft.scan?.status==='failed'&&<p className="message error">{draft.scan.code==='ocr_limit'?
          tr('Images must be within 25 megapixels and scanned PDFs within four pages.','图片最多 2500 万像素，扫描 PDF 最多四页。'):
          draft.scan.code==='ocr_timeout'?tr('Image recognition timed out.','图片文字识别超时。'):
            tr('Image recognition could not start on this device. The original can still be saved.','此设备暂无法识别图片文字，仍可保留原件。')}</p>}
        {draft.doc.extraction==='ocr'&&<>
          <p>{tr('Compare every extracted row against the original. Enter the printed transaction count and balances to confirm.',
            '请逐笔对照原件，再输入实际流水笔数和账单期初、期末余额。')}</p>
          {([
            ['count',tr('Printed transaction count','原件流水笔数')],
            ['opening',tr('Printed opening balance','原件期初余额')],
            ['closing',tr('Printed closing balance','原件期末余额')]
          ] as const).map(([field,label])=><label key={field}>{label}
            <input inputMode={field==='count'?'numeric':'decimal'} required value={scanChecks[draft.id]?.[field]??''}
              onChange={event=>setScanChecks({...scanChecks,[draft.id]:{...(scanChecks[draft.id]??{count:'',opening:'',closing:''}),[field]:event.target.value}})}/>
          </label>)}
          {checkedScan(draft)&&<p className="verified-note">{tr('Printed count and balances match.','流水笔数和余额一致。')}</p>}
          <button className="secondary compact" type="button" onClick={()=>setDrafts(drafts.map(item=>item.id===draft.id?
            {...item,doc:{id:draft.doc.id,name:draft.doc.name,importedAt:draft.doc.importedAt,format:draft.doc.format,
              status:'unsupported',parser:'none'}}:item))}>{tr('Keep original only','仅保留原件')}</button>
        </>}
        {showMapper(draft.id,draft.doc,draft.source)}
        {bankReview(draft.id,draft.doc)}
        {overlapReview(draft.doc.id)}
        {rows(draft.doc,3)}
        {(draft.doc.rows?.length??0)>3&&<details className="unified-evidence-row">
          <summary>{tr('Show more transactions','查看更多流水')}</summary>
          {rows({...draft.doc,rows:draft.doc.rows?.slice(3)},draft.doc.extraction?1000:100)}
          {!draft.doc.extraction&&(draft.doc.rows?.length??0)>103&&<p className="muted">{tr('Showing the first 103 transactions.','预览显示前 103 笔流水。')}</p>}
        </details>}
      </div>)}
      <button className="primary" onClick={confirmDrafts} disabled={busy||drafts.some(draft=>draft.doc.extraction&&!checkedScan(draft))||drafts.some(draft=>!brokerReady(draft.id,draft.doc))||drafts.some(draft=>!brokerTargets(draft.doc).length&&single(draft.doc)&&!knownSource(draft)&&!selection(draft)&&
        !context?.evidence.batches.some(batch=>batch.id===draft.id))}>{drafts.every(draft=>draft.doc.status==='unsupported'&&!hasMapping(draft.id))?
          tr('Save originals','保存原件'):tr('Confirm import','确认导入')}</button>
    </div>}
    {!!context?.evidence.batches.length&&<h3 className="section-title">{tr('Statement history','账单记录')}</h3>}
    {context?.evidence.batches.some(batch=>batch.status==='reversed')&&<div className="form">
      <label className="reset-agreement"><input type="checkbox" checked={removed} onChange={event=>setRemoved(event.target.checked)}/>
        {tr('Show withdrawn statements','显示已撤回账单')}</label></div>}
    {context?.evidence.batches.filter(batch=>removed||batch.status!=='reversed').slice(-visible).reverse().map(batch=>{
      const documents=context.evidence.documents.filter(doc=>batch.documents.includes(doc.id));
      const broker=documents.length===1&&brokerTargets(documents[0]).length>0?documents[0]:undefined;
      const originalsOnly=documents.length>0&&documents.every(doc=>doc.status==='unsupported');
      const canMap=originalsOnly&&batch.documents.length===1&&batch.status!=='reversed'&&!batch.events.length;
      return <details className="unified-evidence-row" key={batch.id} >
        <summary><span dir="auto">{(documents.find(doc=>doc.exchange?.packageVersion)?.name??documents.map(doc=>doc.name).join(', '))}</span><small>{batch.status==='pending'?tr('Pending review','待确认'):batch.status==='reversed'?tr('Reversed','已冲销'):originalsOnly?tr('Original saved · not posted','原件已保存 · 未入账'):
          batch.events.length?tr('Entries posted','已写入分录'):tr('Evidence saved · no new entries','凭证已保存 · 无新增分录')}</small></summary>
        <div className="form">
          {documents.map(doc=>{
            const report=context.reports.find(item=>item.id===doc.id);
            const sourceMismatch=!!doc.statementCheck?.mismatch.length;
            const ledgerMismatch=batch.status==='confirmed'&&report?.result?.status==='unresolved';
            return <div key={doc.id}>
              {context.originals.includes(doc.id)?<LedgerOriginal className="secondary compact" id={doc.id} name={doc.name}>{tr('Download original','下载原件')}</LedgerOriginal>:
                <p className="muted">{tr('Original unavailable','原件缺失')}</p>}
              <p>{doc.status==='parsed'?
                doc.brokerage?tr(doc.brokerage.broker+' · '+doc.brokerage.fills.length+' executions',doc.brokerage.broker+' · '+doc.brokerage.fills.length+' 笔成交'):
                doc.payroll?tr('Payroll evidence','工资凭证'):
                doc.wealth?tr(doc.wealth.positions.length+' reported positions',doc.wealth.positions.length+' 项报告余额'):
                doc.imageExtract?tr('Text observation for an existing transaction','已有交易的文字观察'):
                doc.exchange?.broker?tr('Brokerage positions and cash','券商持仓及现金'):
                doc.exchange?.packageVersion?tr('Exchange package','交换数据包'):
                tr((doc.rows?.length??0)+' extracted transaction rows','提取 '+(doc.rows?.length??0)+' 笔交易'):
                doc.format==='image'?tr('Image original. No transaction will be created.','图片原件，不会生成流水。'):tr('Needs manual review','需人工核对')}</p>
              {doc.exchange?.issue?.length? <p className="finance-note">{doc.exchange.issue.map(code=>exchangeIssue(code,tr)).join(' · ')}</p>:null}
              {doc.exchange?.payrollDetail&&<details className="unified-evidence-row">
                <summary>{tr('Payroll details','工资明细')} · {doc.exchange.payrollDetail.pay_period}</summary>
                <ul className="backup-history">{doc.exchange.payrollDetail.components.map((item,index)=><li key={index}>
                  <strong>{item.label}</strong><small>{item.earned_period}{item.reported_dys_hrs?' · '+item.reported_dys_hrs:''}</small>
                  {item.amount!==null&&<small>{format(minor(item.amount),doc.exchange!.payrollDetail!.currency)}</small>}
                </li>)}</ul>
              </details>}
              {sourceMismatch&&<p className="message error">{tr('The statement contains a balance discrepancy.','账单原件中的余额无法对平。')}</p>}
              {ledgerMismatch&&!sourceMismatch&&<p className="message error">{tr('Statement and ledger balances differ.','账单余额与账本不一致。')}</p>}
              {batch.status==='confirmed'&&report?.result?.status==='verified'&&!sourceMismatch&&<p className="verified-note"><CheckCircle2 size={16}/>{tr('Balance reconciled','余额已对账')}</p>}
              {report?.canAnchor&&<button className="secondary compact" disabled={busy} onClick={()=>action({action:'anchor',id:doc.id})}>
                {tr('Use verified opening balance','采用已核对期初余额')}</button>}
              {canMap&&!drafts.some(draft=>draft.id===batch.id)&&showMapper(batch.id,doc)}
              {doc.mappingProof&&<p className="muted">{doc.mappingProof.grade==='format'?tr('Format only · no balance check','仅格式校验 · 未对账'):
                doc.mappingProof.grade==='totals'?tr('Totals and count checked','合计与笔数校验通过'):tr('Printed balances checked','原件余额检查通过')}</p>}
              {!doc.mappingProof&&doc.rows?.length&&!doc.report&&<p className="muted">{tr('Format only · no balance check','仅格式校验 · 未对账')}</p>}
              {batch.status==='pending'&&!drafts.some(draft=>draft.id===batch.id)&&bankReview(batch.id,doc)}
              {batch.status==='pending'&&!drafts.some(draft=>draft.id===batch.id)&&overlapReview(doc.id)}
              {!!doc.bankCorrections?.length&&<details className="unified-evidence-row">
                <summary>{tr('Confirmed row corrections','已确认的流水纠正')} · {doc.bankCorrections.length}</summary>
                {doc.bankCorrections.map(item=><p key={item.row}>{item.row} · {item.previous.date} → {item.date} ·
                  {' '}{format(BigInt(item.previous.amount),doc.report!.currency)} → {format(BigInt(item.amount),doc.report!.currency)}</p>)}
              </details>}
              {!!doc.brokerCorrections?.length&&<details className="unified-evidence-row">
                <summary>{tr('Reviewed fields','已人工核对字段')} · {doc.brokerCorrections.length}</summary>
                {doc.brokerCorrections.map(row=><p key={row.locator}>{row.locator} · {row.posted} · {row.reference??'—'}
                  {' · '}{row.kind}{' · '}{row.related??'—'}</p>)}
              </details>}
              {rows(doc,10)}
              {(doc.rows?.length??0)>10&&<p className="muted">{tr('First 10 rows shown.','此处预览前 10 笔。')}</p>}
            </div>;
          })}
          {batch.status!=='reversed'&&<button className="secondary compact" disabled={busy}
            onClick={()=>{setFailed('');setSignIn(false);setDeleting(batch.id);}}>{tr('Delete statement','删除账单')}</button>}
          {batch.status==='pending'&&broker&&!drafts.some(draft=>draft.id===batch.id)&&<BrokerStatementReview doc={broker} chart={chart} tr={tr}
            value={brokerChoice(batch.id)} onChange={choice=>setBrokerChoice(batch.id,choice)} rules={context.evidence.brokerRules}/>}
          {(batch.status==='pending'||canMap&&hasMapping(batch.id))&&!drafts.some(draft=>draft.id===batch.id)&&(originalsOnly||documents.some(doc=>doc.status==='parsed'))&&<button className="primary" disabled={busy||!!broker&&!brokerReady(batch.id,broker)}
            onClick={()=>action(broker?brokerAction(batch.id,broker):confirmAction(batch.id))}>{originalsOnly&&!hasMapping(batch.id)?tr('Keep original','保留原件'):tr('Confirm statement','确认入账')}</button>}
        </div>
      </details>;
    })}
    {context&&context.evidence.batches.length>visible&&<div className="form">
      <button className="secondary compact" onClick={()=>setVisible(value=>value+20)}>{tr('Show earlier statements','查看更早账单')}</button>
    </div>}
    {context?.exceptions.length? <div className="form">
      <h3>{tr('Needs your review','待确认异常')}</h3>
      {context.exceptions.map(item=>{
        const suggestion=item.row&&suggestRule(context.evidence,item.row);
        return <div key={item.id}>
        <p>{item.row?.description??tr('Unmatched source document','尚未匹配的凭证')} · {item.row?.reference??item.locator}</p>
        {item.reason==='duplicate'&&item.row&&<p className="muted">
          {tr('Possible duplicate · ','可能重复 · ')}{item.row.posted} · {format(BigInt(item.row.amount),item.row.currency)}
        </p>}
        {!!item.matches?.length&&<form className="form" onSubmit={event=>{
          event.preventDefault();
          const target=new FormData(event.currentTarget).get('target');
          if(target) action({action:'match-overlap',id:item.id,target});
        }}>
          <label>{tr('Match to an existing manual entry','匹配到已有手工记录')}<select name="target" required defaultValue="">
            <option value="">{tr('Choose the matching entry','选择对应的记录')}</option>
            {item.matches.map(match=><option value={match.id} key={match.id}>{match.memo||match.kind}</option>)}
          </select></label>
          <button className="secondary compact" disabled={busy}>{tr('Link to entry','关联记录')}</button>
        </form>}
        {item.separate&&<button className="secondary compact" disabled={busy}
          onClick={()=>action({action:'keep-overlap',id:item.id})}>{tr('Confirm as a separate entry','确认为独立交易')}</button>}
        {(item.reason==='unknown'||item.reason==='transfer')&&item.row&&<>
          {suggestion&&<p className="muted">{suggestion.action==='expense'?tr('Saved rule: expense','已保存的规则：支出'):tr('Saved rule: income','已保存的规则：收入')}</p>}
          {item.row.type==='unknown'&&item.row.description.trim()&&!suggestion&&<label className="reset-agreement">
            <input type="checkbox" checked={!!remember[item.id]} onChange={event=>setRemember({...remember,[item.id]:event.target.checked})}/>
            {tr('Remember for this description and account','记住这个账户中相同摘要的分类')}</label>}
          <button className="secondary compact" disabled={busy}
            onClick={()=>action({action:'resolve',id:item.id,choice:BigInt(item.row!.amount)<0n?'expense':'income',
              remember:!suggestion&&item.row!.type==='unknown'&&!!remember[item.id]})}>
            {BigInt(item.row.amount)<0n?tr('Classify as expense','确认为支出'):tr('Classify as income','确认为收入')}</button>
        </>}
        {(item.reason==='unknown'||item.reason==='transfer')&&item.row&&<details className="unified-evidence-row">
          <summary>{tr('Other options','其他处理方式')}</summary>
          <form className="form" onSubmit={event=>{
            event.preventDefault();
            const counter=new FormData(event.currentTarget).get('counter');
            if(counter) action({action:'resolve',id:item.id,choice:'loan',counter});
          }}>
            <label>{tr('Loan counter-account','借贷对应账户')}<select name="counter" required>
              <option value="">{tr('Choose an account','请选择账户')}</option>
              {chart.filter(account=>account.currency===item.row?.currency&&account.id!=='account/'+item.row?.account&&
                (BigInt(item.row!.amount)<0n?account.ownership?.purpose==='receivable':account.role==='liability')).map(account=>
                <option key={account.id} value={account.id}>{account.label??account.id}</option>)}
            </select></label>
            <button className="secondary compact" disabled={busy}>{tr('Classify as loan','确认为借贷')}</button>
          </form>
        </details>}
      </div>;})}
    </div>:null}
    {!!(context?.transfers?.matched.length||context?.transfers?.pending.length)&&<details className="unified-evidence-row">
      <summary>{tr('Transfer matches','转账匹配')}</summary>
      <div className="form">
        {context?.transfers?.matched.map(match=><div key={match.id}>
          <ul>{match.rows.map(row=><li key={row.key}>{row.posted} · {chart.find(account=>account.id==='account/'+row.account)?.label??row.account} · {row.description} · {format(BigInt(row.amount),row.currency)}</li>)}</ul>
          <button className="secondary compact" disabled={busy} onClick={()=>action({action:'unmatch-transfer',flow:match.id})}>
            {tr('Undo this match','撤销这组匹配')}</button>
        </div>)}
        {!!context?.transfers?.pending.length&&<fieldset>
          <legend>{tr('Choose entries for one transfer','选择属于同一笔转账的流水')}</legend>
          {context.transfers.pending.map(row=><label key={row.key} className="reset-agreement">
            <input type="checkbox" disabled={busy||transferKeys.length>=12&&!transferKeys.includes(row.key)}
              checked={transferKeys.includes(row.key)} onChange={event=>setTransferKeys(keys=>
                event.target.checked?[...keys,row.key]:keys.filter(key=>key!==row.key))}/>
            {row.posted} · {chart.find(account=>account.id==='account/'+row.account)?.label??row.account} · {row.description} · {format(BigInt(row.amount),row.currency)}
          </label>)}
          <button className="secondary compact" disabled={busy||transferKeys.length<2}
            onClick={()=>action({action:'rematch-transfer',keys:transferKeys})}>{tr('Confirm selected match','确认所选匹配')}</button>
        </fieldset>}
      </div>
    </details>}
    {context?.evidence.brokerRules?.some(rule=>!rule.disabledAt)&&<details className="unified-evidence-row">
      <summary>{tr('Broker statement rules','券商账单核对规则')}</summary>
      <div className="form">{context.evidence.brokerRules.filter(rule=>!rule.disabledAt).map(rule=><div key={rule.document+rule.locator}>
        <p>{rule.broker} · {rule.label} · {rule.kind}</p>
        <LedgerOriginal className="text-action" id={rule.document}>{tr('Download source statement','下载规则来源账单')}</LedgerOriginal>
        <button className="secondary compact" disabled={busy}
          onClick={()=>action({action:'disable-broker-rule',document:rule.document,locator:rule.locator})}>{tr('Stop using this rule','停用此规则')}</button>
      </div>)}</div>
    </details>}
    {!!savedRules.length&&<details className="unified-evidence-row">
      <summary>{tr('Saved classification rules','已保存的分类规则')}</summary>
      <div className="form">{savedRules.map(rule=>{
        const impact=ruleImpact(context!.evidence,rule,context!.exceptions);
        const keys=ruleSelection[rule.id]??[];
        return <details className="unified-evidence-row" key={rule.id}>
          <summary dir="auto">{rule.description} · {rule.action==='expense'?tr('Expense','支出'):tr('Income','收入')}</summary>
          <p>{impact.candidates.length} {tr('unclassified entries in scope','笔待分类流水符合条件')}</p>
          {!!impact.conflicts.length&&<p className="muted">{impact.conflicts.length} {tr('entries still need individual review','笔流水仍须逐笔核对')}</p>}
          {impact.candidates.length>0&&<fieldset>
            <legend>{tr('Choose entries to classify','选择要应用分类的流水')}</legend>
            {impact.candidates.map(item=><label className="reset-agreement" key={item.id}>
              <input type="checkbox" checked={keys.includes(item.id)} disabled={busy||keys.length>=ruleBatchLimit&&!keys.includes(item.id)}
                onChange={event=>setRuleSelection({...ruleSelection,[rule.id]:event.target.checked?[...keys,item.id]:keys.filter(id=>id!==item.id)})}/>
              {item.row!.posted} · {format(BigInt(item.row!.amount),item.row!.currency)}
            </label>)}
            <button className="secondary compact" disabled={busy||!keys.length}
              onClick={()=>action({action:'apply-rule',id:rule.id,items:keys})}>{tr('Confirm selected classifications','确认所选分类')}</button>
          </fieldset>}
          <button className="secondary compact" disabled={busy} onClick={()=>action({action:'disable-rule',id:rule.id})}>
            {tr('Stop using this rule','停用此规则')}</button>
        </details>;
      })}</div>
    </details>}
    {context?.evidence.ruleRuns?.some(run=>!run.undoneAt)&&<details className="unified-evidence-row">
      <summary>{tr('Applied classification rules','已应用的分类规则')}</summary>
      <div className="form">{context.evidence.ruleRuns.filter(run=>!run.undoneAt).map(run=><div key={run.id}>
        <p>{context.evidence.rules?.find(rule=>rule.id===run.rule)?.description} · {run.decisions.length} {tr('entries','笔流水')}</p>
        <button className="secondary compact" disabled={busy} onClick={()=>action({action:'undo-rule-run',id:run.id})}>
          {tr('Undo this application','撤销本次应用')}</button>
      </div>)}</div>
    </details>}
    {decisions.some(item=>item.event&&item.action!=='undo'&&!undoneDecisions.has(item.id))&&<details className="unified-evidence-row">
      <summary>{tr('Previous classifications','已确认的分类')}</summary>
      <div className="form">{decisions.filter(item=>item.event&&item.action!=='undo'&&!undoneDecisions.has(item.id)).slice(-20).reverse().map(item=><div key={item.id}>
        <p dir="auto">{previousRows.find(row=>bankSource(row)===item.item)?.description??tr('Reviewed transaction','已核对流水')}</p>
        <button className="secondary compact" disabled={busy} onClick={()=>action({action:'undo',id:item.item})}>
          {item.action==='match'?tr('Unlink statement row','取消流水关联'):item.action==='keep'?tr('Reverse separate entry','冲销独立交易'):
            tr('Undo classification','撤销分类')}</button>
      </div>)}</div>
    </details>}
    {deleting&&<WorkspaceSheet tr={tr} close={()=>{if(!busy)setDeleting(undefined);}} title={tr('Delete this statement?','确认删除账单？')}>
      <div className="form"><p>{tr('Aurum reverses exclusive entries and preserves the original for audit. Linked records may need review first.',
        'Aurum 会冲销仅属于此账单的分录，并保留原件供审计。部分关联记录需要先处理。')}</p>
        {failed&&<p className="message error" role="alert">{failed}</p>}
        {signIn&&<a className="secondary" href="/cdn-cgi/access/logout">{tr('Sign in again','重新登录')}</a>}
        <button className="primary reset-confirm" disabled={busy} onClick={()=>action({action:'delete',id:deleting})}>
          {tr('Confirm delete statement','确认删除账单')}</button>
      </div>
    </WorkspaceSheet>}
  </section>;
}
