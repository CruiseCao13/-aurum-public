import {useEffect,useState,type FormEvent} from 'react';
import {requestV2} from './incremental-client.ts';
import type {Quote} from './server/moomoo.ts';

const write={method:'POST',headers:{'X-Aurum-Intent':'write'}};

export function QuotePanel({zh,masked,initialSymbol='',broker='moomoo',updated}:{zh:boolean;masked:boolean;initialSymbol?:string;broker?:'moomoo'|'tiger';updated?:()=>void}) {
  const path='markets/'+broker+'/';
  const [market,setMarket]=useState<{available:boolean;connected:boolean}|null>(null);
  const [quotes,setQuotes]=useState<Quote[]>([]);
  const [attempt,setAttempt]=useState(0);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState(false);
  const tr=(en:string,han:string)=>zh?han:en;
  useEffect(()=>{
    let current=true;
    async function load() {
      try {
        const result=await requestV2<{available:boolean;connected:boolean}>(path+'status');
        if(!current) return;
        setMarket(result);
        if(result.connected&&initialSymbol) {
          setPending(true);
          const response=await requestV2<{quotes:Quote[]}>(path+'quotes?'+new URLSearchParams({symbol:initialSymbol}));
          if(current) setQuotes(response.quotes);
        }
      } catch {if(current)setError(true);}
      finally {if(current)setPending(false);}
    }
    void load();
    return ()=>{current=false;};
  },[attempt,path,initialSymbol]);
  async function perform(action:()=>Promise<void>) {
    if(pending) return;
    setPending(true);setError(false);
    try {await action();}
    catch {setQuotes([]);setError(true);}
    finally {setPending(false);}
  }
  async function connect() {
    const {url}=await requestV2<{url:string}>(path+'connect',write);
    const target=new URL(url);
    const destination=broker==='tiger'?'https://openapi-oauth2.tigerfintech.com/oauth2/authorize':
      'https://webapi.moomoo.com/oauth2/authorize/confirm';
    if(target.origin+target.pathname!==destination) throw new Error();
    location.assign(target.href);
  }
  async function disconnect() {
    await requestV2(path+'disconnect',write);
    setMarket({available:true,connected:false});setQuotes([]);updated?.();
  }
  function read(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const symbol=String(new FormData(event.currentTarget).get('symbol')??'').trim().toUpperCase();
    void perform(async()=>{setQuotes((await requestV2<{quotes:Quote[]}>(path+'quotes?'+new URLSearchParams({symbol}))).quotes);});
  }
  return <section className="panel"><h2 className="section-title">{tr('Market data','证券行情')}</h2>
    {error&&<p className="message error" role="alert">{tr('Quotes unavailable. Check market access or reconnect.','行情暂不可用。请检查行情权限或重新授权。')}</p>}
    {market?.available ? market.connected ?
      <><form className="form" onSubmit={read}>
        <label>{tr('Symbol','行情代码')}<input name="symbol" defaultValue={initialSymbol} placeholder="US.AAPL" autoCapitalize="characters" maxLength={23} required/></label>
        <button className="primary" disabled={pending}>{pending?tr('Loading quote…','正在读取行情…'):tr('Look up quote','查询行情')}</button>
      </form>
      {quotes.map(item=><div className="row" key={item.symbol}>
        <span className="row-label">{item.symbol} · {item.name}<small>{new Date(item.time).toLocaleString()} · {quoteFreshness(item,tr)}</small></span>
        <strong className="row-value">{masked?'••••':item.currency+' '+item.price}</strong>
      </div>)}
      <div className="form"><button className="secondary" disabled={pending} onClick={()=>void perform(disconnect)}>{tr('Disconnect','断开授权')}</button></div></>
      : <div className="form"><button className="secondary" disabled={pending} onClick={()=>void perform(connect)}>{tr('Connect quotes only','仅授权读取行情')}</button></div>
      : market?<p className="section-title muted">{tr('Quote access is not configured','尚未配置行情授权')}</p>:
      error?<div className="form"><button className="secondary" onClick={()=>{setError(false);setAttempt(value=>value+1);}}>{tr('Retry connection check','重新检查连接')}</button></div>:
      <p className="section-title muted">{tr('Checking connection','正在检查连接')}</p>}
  </section>;
}

export function quoteFreshness(item:Quote,tr:(en:string,zh:string)=>string) {
  if(item.freshness==='stale'||Date.now()-Date.parse(item.time)>30*60_000) return tr('Stale','已过期');
  if(item.freshness==='delayed') return tr('Delayed','延迟');
  if(item.freshness==='real-time') return tr('Real-time','实时');
  return tr('Delay unverified','时延未核实');
}
