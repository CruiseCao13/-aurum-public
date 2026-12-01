export const brandVariants = ['meridian','hallmark','bearing'] as const;
type Variant = typeof brandVariants[number];
const requested = new URLSearchParams(location.search).get('brand');
export const variant: Variant = brandVariants.find(value => value === requested) ?? 'meridian';
export const isHomeScreenStudy = new URLSearchParams(location.search).get('surface') === 'home';

export function BrandIcon({large = false}: {large?:boolean}) {
  return <img className={large ? 'brand-mark brand-mark-large' : 'brand-mark'} src={'/brand/'+variant+'.png'} width={large ? '88' : '34'} height={large ? '88' : '34'} alt=""/>;
}

export function HomeScreenStudy({zh}: {zh:boolean}) {
  return <main className="home-study">
    <p>{zh ? 'iPhone 主屏幕示意' : 'iPhone Home Screen study'}</p>
    <div className="study-tile"><BrandIcon large/><span>Aurum</span></div>
  </main>;
}
