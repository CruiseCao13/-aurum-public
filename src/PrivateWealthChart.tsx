import {useEffect,useMemo,useState,type PointerEvent} from 'react';
import {asDecimal,type Currency} from './core.ts';
import {dateAt,dayIndex,wealthAxis,wealthChange,wealthPointOn,wealthRanges,type WealthHistory,type WealthRange} from './finance/wealth-history.ts';
import {describeLedgerError,requestV2} from './incremental-client.ts';

const left=9,right=309,top=8,bottom=100;

function plot(data:WealthHistory) {
  const points=data.points.flatMap(point=>point.net===null?[]:[BigInt(point.net)]);
  const ticks=wealthAxis(points);
  const min=ticks[0]??0n,max=ticks.at(-1)??0n;
  const start=dayIndex(data.from),days=dayIndex(data.to)-start;
  const x=(date:string)=>days?left+(dayIndex(date)-start)/days*(right-left):right;
  const y=(value:bigint)=>min===max?(top+bottom)/2:bottom-Number((value-min)*BigInt(bottom-top)*100n/(max-min))/100;
  let path='',prior:number|null=null;
  for(const point of data.points) {
    const column=x(point.date);
    const continued=prior!==null;
    if(continued) path+='H'+column;
    if(point.net===null) {prior=null;continue;}
    prior=y(BigInt(point.net));
    path+=(continued?'V':'M'+column+' ')+prior;
  }
  if(points.length>1&&prior!==null) path+='H'+right;
  return {start,days,x,y,path,ticks};
}

export function PrivateWealthChart({currency,revision,zh,format}:{currency:Currency;revision:number;zh:boolean;format:(n:bigint,c:Currency)=>string}) {
  const [range,setRange]=useState<WealthRange>('1M');
  const [result,setResult]=useState<{key:string;data?:WealthHistory;error?:string}>();
  const [selection,setSelection]=useState<{range:WealthRange;day:string}>();
  const [retry,setRetry]=useState(0);
  const key=[currency,range,revision,retry].join('/');
  useEffect(()=>{
    const request=new AbortController();
    const timer=setTimeout(()=>request.abort('history_timeout'),12000);
    void requestV2<WealthHistory>('wealth-history?'+new URLSearchParams({currency,range}),{signal:request.signal}).then(data=>{
      setResult({key,data});
    },error=>{
      if(!request.signal.aborted||request.signal.reason==='history_timeout') setResult({key,error:describeLedgerError(error,zh)});
    }).finally(()=>clearTimeout(timer));
    return ()=>{clearTimeout(timer);request.abort();};
  },[currency,range,key,zh]);

  const data=result?.key===key?result.data:undefined;
  const geometry=useMemo(()=>data?plot(data):null,[data]);
  const first=data?.points.find(point=>point.net!==null);
  const day=data&&(selection?.range===range&&selection.day>=data.from&&selection.day<=data.to?selection.day:data.points.at(-1)?.date??data.to);
  const chosen=data&&day?wealthPointOn(data.points,day):undefined;
  const value=chosen?.net==null?null:BigInt(chosen.net);
  const change=data&&day?wealthChange(data.points,day):null;
  const locale=zh?'zh-SG':'en-SG';
  const compact=new Intl.NumberFormat(locale,{notation:'compact',maximumFractionDigits:2});
  const full=new Intl.NumberFormat(locale);
  const labels=geometry?.ticks.map(value=>{
    const whole=value/100n;
    return whole>=1000n||whole<=-1000n?compact.format(whole):asDecimal(value).replace(/\.00$/,'');
  });
  const exactLabels=labels&&new Set(labels).size<labels.length;
  const dates=new Intl.DateTimeFormat(locale,{timeZone:'UTC',month:'short',day:'numeric',...(range==='ALL'||range==='1Y'?{year:'numeric'}:{})});
  const dayLabel=(date:string)=>dates.format(new Date(date+'T00:00:00Z'));
  const setDay=(index:number)=>{if(geometry) setSelection({range,day:dateAt(geometry.start+index)});};
  const scrub=(event:PointerEvent<HTMLInputElement>)=>{
    if(!geometry) return;
    const bounds=event.currentTarget.getBoundingClientRect();
    const x=(event.clientX-bounds.left)/bounds.width*318;
    setDay(Math.round(Math.max(0,Math.min(1,(x-left)/(right-left)))*geometry.days));
  };
  const description=zh?'查看历史时点':'Explore historical balances';
  return <figure className="private-wealth-chart">
    <figcaption>{zh?'净资产走势':'Net worth trend'}</figcaption>
    <div className="wealth-ranges" role="group" aria-label={zh?'历史周期':'History period'}>
      {wealthRanges.map(period=><button key={period} type="button" aria-pressed={range===period} onClick={()=>{setRange(period);setSelection(undefined);}}>{period}</button>)}
    </div>
    <div className="wealth-chart-label">
      <div><strong>{value===null?'—':format(value,currency)}</strong>
        {change&&<small className="wealth-change">{zh?'自 '+dayLabel(change.since):'Since '+dayLabel(change.since)} · {change.difference>0n?'+':''}{format(change.difference,currency)}
          {change.basisPoints===null?'':' · '+(change.basisPoints>0n?'+':'')+asDecimal(change.basisPoints)+'%'}</small>}
      </div>
      {day&&<time dateTime={day}>{dayLabel(day)}</time>}
    </div>
    <div className="wealth-chart-canvas">
      <div className="wealth-chart-plot"><svg viewBox="0 0 318 108" preserveAspectRatio="none" aria-hidden="true">
        {(geometry?.ticks.length?geometry.ticks.map(geometry.y):[top,54,bottom]).map(y=><line className="wealth-grid" key={y} x1={left} x2={right} y1={y} y2={y}/>)}
        {geometry&&<path d={geometry.path} fill="none"/>}
        {geometry&&day&&data?.points.length!==0&&<line className="wealth-guide" x1={geometry.x(day)} x2={geometry.x(day)} y1={top} y2={bottom}/>}
        {geometry&&day&&value!==null&&<circle cx={geometry.x(day)} cy={geometry.y(value)} r="3.5"/>}
        {geometry&&first&&first.date!==day&&data?.points.filter(point=>point.net!==null).length===1&&
          <circle cx={geometry.x(first.date)} cy={geometry.y(BigInt(first.net!))} r="3"/>}
      </svg>
      {data?.points.length&&geometry&&day?<input type="range" min={0} max={geometry.days} value={dayIndex(day)-geometry.start} aria-label={description}
        aria-valuetext={dayLabel(day)+' · '+(value===null?(zh?'资料不足':'Incomplete'):format(value,currency))}
        onChange={event=>setDay(Number(event.currentTarget.value))}
        onPointerDown={event=>{
          if(event.button!==0) return;
          event.currentTarget.focus({preventScroll:true});
          event.currentTarget.setPointerCapture(event.pointerId);
          scrub(event);
          event.preventDefault();
        }} onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId)) scrub(event);}}/>:null}
      </div>
      {geometry&&labels?.length? <div className="wealth-y-axis muted" aria-label={zh?'金额刻度 '+currency:'Amount scale '+currency}>
        {geometry.ticks.map((units,index)=><span key={String(units)} title={format(units,currency)} style={{top:geometry.y(units)/108*100+'%'}}>
          {exactLabels?(units<0n?'−':'')+full.format((units<0n?-units:units)/100n)+(units%100n?'.'+String((units<0n?-units:units)%100n).padStart(2,'0'):''):labels[index]}
        </span>)}
      </div>:null}
    </div>
    {data&&<div className="wealth-axis muted"><time dateTime={data.from}>{dayLabel(data.from)}</time>{data.to!==data.from&&<time dateTime={data.to}>{dayLabel(data.to)}</time>}</div>}
    {result?.key===key&&result.error?<div className="wealth-caption" role="alert">{result.error} <button className="text-action" onClick={()=>setRetry(value=>value+1)}>{zh?'重试':'Retry'}</button></div>:
      !data?<p className="wealth-caption muted" role="status">{zh?'正在读取资产走势…':'Loading wealth history…'}</p>:
      !first?<p className="wealth-caption muted">{zh?'所选期间缺少可核对的余额或汇率。':'Balance or exchange-rate records are incomplete for this period.'}</p>:
      value===null?<p className="wealth-caption muted">{zh?'这一天的余额或汇率资料不足。':'Balance or exchange-rate records are incomplete on this date.'}</p>:null}
  </figure>;
}
