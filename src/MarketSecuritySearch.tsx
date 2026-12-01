import {Plus,Search,Star} from 'lucide-react';
import {useEffect,useState} from 'react';
import {securityCode,securitySearch} from './finance/security-search.ts';
import type {Translate} from './WorkspaceForms.tsx';

// Only the public listing catalogue is fetched. Queries and matches stay in the browser.
let catalogue:Promise<unknown>|undefined;
function loadDirectory() {
  catalogue??=fetch('/us-securities.json').then(async response=>{
    if(!response.ok) throw new Error('directory_unavailable');
    return await response.json() as unknown;
  }).catch(error=>{catalogue=undefined;throw error;});
  return catalogue;
}
export function MarketSecuritySearch({tr,watchlist,held,busy,toggle}:{tr:Translate;watchlist:string[];held:string[];busy:boolean;
  toggle:(symbol:string)=>void}) {
  const [query,setQuery]=useState('');
  const [directory,setDirectory]=useState<{find:ReturnType<typeof securitySearch> }>();
  const [unavailable,setUnavailable]=useState(false);
  const holdings=JSON.stringify(held.slice(0,128));
  const searching=query.trim().length>=2;
  useEffect(()=>{
    if(!searching) return;
    let active=true;
    void loadDirectory().then(raw=>{
      if(active) {
        setDirectory({find:securitySearch(raw,(JSON.parse(holdings) as string[]).filter(code=>securityCode.safeParse(code).success)
          .map(symbol=>({symbol,bare:symbol.slice(3),name:symbol,exchange:''})))});
        setUnavailable(false);
      }
    }).catch(()=>{if(active)setUnavailable(true);});
    return ()=>{active=false;};
  },[searching,holdings]);
  const matches=directory?.find(query)??[];
  const exact=securityCode.safeParse(query.trim().toUpperCase());
  function pick(symbol:string) {toggle(symbol);setQuery('');}
  return <div className="form">
    <form className="watch-input" role="search" onSubmit={event=>{
      event.preventDefault();
      const chosen=exact.success?exact.data:matches.find(item=>item.bare===query.trim().toUpperCase())?.symbol;
      if(chosen&&!busy&&(watchlist.includes(chosen)||watchlist.length<20)) pick(chosen);
    }}>
      <label className="search-field"><Search size={17} aria-hidden="true"/>
        <input type="search" value={query} onChange={event=>setQuery(event.target.value)} maxLength={80}
          aria-label={tr('Search securities','搜索证券')} placeholder={tr('Name or symbol','名称或证券代码')} autoComplete="off"/>
      </label>
      {exact.success&&!matches.some(row=>row.symbol===exact.data)&&<button type="submit" className="secondary compact" disabled={busy||watchlist.length>=20}>
        <Plus size={16}/>{tr('Use exact symbol','使用此代码')}</button>}
    </form>
    {searching&&!matches.length&&<p role="status" className="muted">{unavailable?
      tr('Directory unavailable. You can enter an exact symbol such as HK.00700.','证券目录暂不可用，可直接输入 HK.00700 等完整代码。'):
      directory?tr('No matching listing. You can enter its full market symbol.','没有匹配记录，可输入完整市场代码。'):
        tr('Loading securities directory…','正在载入证券目录…')}</p>}
    {matches.length>0&&<ul className="security-results" aria-label={tr('Matching securities','匹配的证券')}>
      {matches.map(item=><li key={item.symbol}>
        <button className="row" type="button" disabled={busy||watchlist.length>=20&&!watchlist.includes(item.symbol)}
          aria-pressed={watchlist.includes(item.symbol)} onClick={()=>pick(item.symbol)}>
          <span className="row-label"><strong>{item.symbol}</strong><small>{item.name}{item.exchange?' · '+item.exchange:''}</small></span>
          <Star size={17} fill={watchlist.includes(item.symbol)?'currentColor':'none'} aria-hidden="true"/>
        </button>
      </li>)}
    </ul>}
    {watchlist.length>=20&&<p className="muted">{tr('Your watchlist holds up to 20 securities.','自选最多可保存 20 只证券。')}</p>}
  </div>;
}
