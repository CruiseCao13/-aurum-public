import {useId, useState, type PointerEvent} from 'react';
import {Expand} from 'lucide-react';
import {convert, valuation, type Currency, type Fx} from './core.ts';
import {snapshots} from './fixtures.ts';
import type {SavedSnapshot} from './ledger.ts';
import type {Key,Translate} from './labels.ts';

export type Range = 'month' | 'quarter' | 'year' | 'all';
type Props = {t: Translate; total: bigint; endDate: string; currency: Currency; locale: string; hidden: boolean;
  format: (value: bigint) => string; range: Range; setRange: (range: Range) => void; saved: SavedSnapshot[]; expand?: () => void};
type Point = {date:string;value:bigint;source:Key};

function before(date: string, months: number) {
  const cutoff = new Date(date);
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth()-months);
  const lastDay = new Date(Date.UTC(cutoff.getUTCFullYear(),cutoff.getUTCMonth()+1,0)).getUTCDate();
  cutoff.setUTCDate(Math.min(day,lastDay));
  return cutoff.toISOString().slice(0,10);
}

export function Trend({t,total,endDate,currency,locale,hidden,format,range,setRange,saved,expand}: Props) {
  const gradient = useId();
  const [selected, select] = useState<string | null>(null);
  const cutoff = range === 'all' ? snapshots[0].date : before(endDate,range === 'month' ? 1 : range === 'quarter' ? 3 : 12);
  const historic = new Map<string,Point>(snapshots.map(snapshot => [snapshot.date,{
    date:snapshot.date,value:valuation(snapshot.balances,currency,snapshot.fx).total,source:'fixtureSnapshot'
  }]));
  let missing = false;
  for (const snapshot of saved) {
    if (snapshot.date >= endDate) continue;
    const fx: Fx = Object.fromEntries(Object.entries(snapshot.fx).map(([key,value]) => [key,BigInt(value)]));
    const value = valuation(snapshot.balances,currency,fx);
    if (value.missing.length) missing = true;
    else historic.set(snapshot.date,{date:snapshot.date,value:value.total,source:'localSnapshot'});
  }
  const values = [...historic.values()].sort((a,b) => a.date.localeCompare(b.date));
  const start = values.findLast(point => point.date <= cutoff) ?? values[0];
  const points = [...values.filter(point => point.date >= start.date),{date:endDate,value:total,source:'current' as const}];
  const active = Math.max(0, selected ? points.findIndex(point => point.date === selected) : points.length-1);
  const current = points[active];
  const change = total - start.value;
  const covered = range === 'all' || values.some(point => point.date >= cutoff);
  const high = points.reduce((value,point) => point.value > value ? point.value : value,points[0].value);
  const low = points.reduce((value,point) => point.value < value ? point.value : value,points[0].value);
  const span = high-low || 1n;
  const minTime = Date.parse(start.date);
  const elapsed = Date.parse(endDate)-minTime;
  const positions = points.map(point => ({
    x:12 + 676 * (Date.parse(point.date)-minTime) / elapsed,
    y:20 + Number((high-point.value)*13800n/span)/100
  }));
  const line = positions.map(({x,y}) => x+','+y).join(' ');
  const label = (date: string) => new Intl.DateTimeFormat(locale,{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'}).format(new Date(date));
  const delta = (value: bigint) => hidden ? format(value) : (value >= 0n ? '+' : '−') + format(value >= 0n ? value : -value);
  const lastFixture = snapshots.at(-1)!;
  const firstFixture = snapshots.find(snapshot => snapshot.date === start.date && start.source === 'fixtureSnapshot');
  const contribution = firstFixture && firstFixture !== lastFixture ? convert(BigInt(lastFixture.contributions)-BigInt(firstFixture.contributions),'SGD',currency,lastFixture.fx) : null;
  const movement = firstFixture && firstFixture !== lastFixture ? convert(BigInt(lastFixture.market)-BigInt(firstFixture.market),'SGD',currency,lastFixture.fx) : null;
  const scrub = (event: PointerEvent<HTMLInputElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX-rect.left)/rect.width*700;
    const index = positions.reduce((closest,site,i) => Math.abs(site.x-x) < Math.abs(positions[closest].x-x) ? i : closest,0);
    select(points[index].date);
  };
  return <section className="trend panel" aria-label={t('trend')}>
    <div className="trend-head">
      <div className="trend-caption"><h2>{t('trend')}</h2><p>{t('change')} <strong className={hidden || !covered ? undefined : change >= 0n ? 'positive' : 'negative'}>{covered ? delta(change) : t('unavailable')}</strong></p></div>
      <div className="trend-actions"><div className="segments" role="group" aria-label={t('trend')}>
        {(['month','quarter','year','all'] as const).map(period => <button key={period} aria-pressed={period === range} onClick={() => {select(null);setRange(period);}}>{t(period)}</button>)}
      </div>{expand && <button className="icon-btn" aria-label={t('detail')} onClick={expand}><Expand size={17}/></button>}</div>
    </div>
    <div className="chart-meta"><strong>{format(current.value)}</strong><span>{label(current.date)} · {t(current.source)}</span></div>
    {!hidden && <div className="chart">
      <svg viewBox="0 0 700 180" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={gradient} x1="0%" x2="0%" y1="0%" y2="100%"><stop stopColor="var(--accent)" stopOpacity=".16"/><stop offset="1" stopColor="var(--accent)" stopOpacity="0"/></linearGradient></defs>
        {[25,75,125,174].map(y => <line key={y} x1="0" y1={y} x2="700" y2={y} stroke="var(--line)" strokeDasharray="3 5"/>)}
        <polygon points={'12,180 '+line+' 688,180'} fill={`url(#${gradient})`}/>
        <polyline points={line} fill="none" stroke="var(--accent)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round"/>
        <line x1={positions[active].x} x2={positions[active].x} y1={positions[active].y} y2="178" stroke="var(--accent)" strokeDasharray="3 4"/>
      </svg>
      <div className="chart-point" style={{left:positions[active].x/7+'%',top:positions[active].y/1.8+'%'}}/>
      <input type="range" min="0" max={points.length-1} value={active} onChange={event => select(points[Number(event.target.value)].date)} aria-label={t('snapshot')}
        aria-valuetext={label(current.date)+' '+format(current.value)}
        onPointerMove={event => {if (event.currentTarget.hasPointerCapture(event.pointerId)) scrub(event);}}
        onPointerDown={event => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.focus({preventScroll:true});
          scrub(event);
        }}/>
    </div>}
    <div className="chart-axis"><span>{label(start.date)}</span><span>{label(endDate)}</span></div>
    {missing && <p className="muted footnote">{t('missingSnapshotFx')}</p>}
    {!expand && <div className="chart-detail">
      <p>{t('contributions')} <strong>{contribution === null ? t('unavailable') : delta(contribution)}</strong></p>
      <p>{t('marketReturn')} <strong>{movement === null ? t('unavailable') : delta(movement)}</strong></p>
      <p className="muted">{t('marketHistory')}</p>
    </div>}
  </section>;
}
