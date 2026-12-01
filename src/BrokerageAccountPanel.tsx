import {useEffect,useState} from 'react';
import {describeLedgerError,requestV2} from './incremental-client.ts';
import type {moomooAccountSnapshot} from './server/moomoo.ts';
import type {Translate} from './WorkspaceForms.tsx';

type Snapshot=Awaited<ReturnType<typeof moomooAccountSnapshot>>&{currency?:string;partial?:boolean};
const write={method:'POST',headers:{'X-Aurum-Intent':'write'}};

export function BrokerageAccountPanel({broker,tr,masked}:{broker:'Tiger'|'Moomoo';tr:Translate;masked:boolean}) {
  const path='markets/'+broker.toLowerCase()+'-account/';
  const [status,setStatus]=useState<{available:boolean;connected:boolean}>();
  const [snapshot,setSnapshot]=useState<Snapshot>();
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const zh=tr('en','zh')==='zh';
  useEffect(()=>{
    let active=true;
    async function load() {
      setWorking(true);
      try {
        const value=await requestV2<{available:boolean;connected:boolean}>(path+'status');
        if(!active) return;
        setStatus(value);
        if(value.connected) {
          const account=await requestV2<Snapshot>(path+'snapshot');
          if(active) setSnapshot(account);
        }
      } catch(error) {if(active) setError(describeLedgerError(error,zh));}
      finally {if(active) setWorking(false);}
    }
    void load();
    return ()=>{active=false;};
  },[zh,path]);
  async function perform(action:()=>Promise<void>) {
    if(working) return;
    setWorking(true);setError('');
    try {await action();}
    catch(error) {setError(describeLedgerError(error,zh));}
    finally {setWorking(false);}
  }
  return <section className="form">
    <h3>{tr('Read-only account snapshot','只读账户快照')}</h3>
    <p className="muted">{tr('Account balances and holdings appear here as reported by the broker.',
      '此处单独展示券商报告的余额和持仓。')}</p>
    {status?.available?status.connected?<div className="data-actions">
      <button className="secondary compact" disabled={working} onClick={()=>void perform(async()=>{
        setSnapshot(await requestV2<Snapshot>(path+'snapshot'));
      })}>{tr('Refresh account','刷新账户')}</button>
      <button className="text-action" disabled={working} onClick={()=>void perform(async()=>{
        await requestV2(path+'disconnect',write);setSnapshot(undefined);setStatus({available:true,connected:false});
      })}>{tr('Disconnect account','断开账户授权')}</button>
    </div>:<button className="secondary compact" disabled={working} onClick={()=>void perform(async()=>{
      const {url}=await requestV2<{url:string}>(path+'connect',write);
      const target=new URL(url);
      const authorization=broker==='Tiger'?'https://openapi-oauth2.tigerfintech.com/oauth2/authorize':
        'https://webapi.moomoo.com/oauth2/authorize/confirm';
      if(target.origin+target.pathname!==authorization) throw new Error();
      location.assign(target.href);
    })}>{tr('Authorize account reads','授权读取账户')}</button>:<p className="muted">{status?
      tr('Account access is not configured.','尚未配置账户授权。'):tr('Checking account access…','正在检查账户授权…')}</p>}
    {working&&status?.connected&&!snapshot&&<p role="status">{tr('Loading your account…','正在读取券商账户…')}</p>}
    {snapshot&&<>
      <p>{snapshot.broker} · {new Intl.DateTimeFormat(zh?'zh-SG':'en-SG',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Singapore'})
        .format(new Date(snapshot.observedAt))}</p>
      <div className="row"><span>{tr('Broker-reported equity','券商报告权益')}</span><strong>{masked?'••••':(snapshot.currency??'SGD')+' '+snapshot.funds.total_assets}</strong></div>
      <div className="row"><span>{tr('Broker-reported cash','券商报告现金')}</span><strong>{masked?'••••':(snapshot.currency??'SGD')+' '+snapshot.funds.cash}</strong></div>
      {snapshot.partial&&<p className="muted">{tr('Showing the first 200 stock positions.','仅显示前 200 项股票持仓。')}</p>}
      <ul className="backup-history">{snapshot.positions.map((row,index)=><li key={row.symbol+'/'+index}>
        <strong>{row.symbol} · {row.name}</strong>
        <small>{tr('Quantity','数量')} {masked?'••••':row.quantity} · {tr('Unit cost','单位成本')} {masked?'••••':row.cost===null?'—':row.currency+' '+row.cost}</small>
      </li>)}</ul>
    </>}
    {error&&<p role="alert" className="message error">{error}</p>}
  </section>;
}
