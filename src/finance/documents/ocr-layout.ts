import type {TextLine} from './pdf-text.ts';

export type OcrWord={text:string;confidence:number;bbox:{x0:number;x1:number;y0:number;y1:number}};

// Normalize raster coordinates to the same space as a letter-width PDF page.
export function ocrLines(words:readonly OcrWord[],page:number,width:number):TextLine[] {
  if(width<=0||words.length>5000) throw new Error('ocr_limit');
  const scale=612/width;
  const sorted=words.filter(word=>word.text.trim()&&word.bbox.x0>=0&&word.bbox.x1>word.bbox.x0&&word.bbox.y1>word.bbox.y0)
    .map(word=>({text:word.text.trim(),x:word.bbox.x0*scale,end:word.bbox.x1*scale,
      y:-(word.bbox.y0+word.bbox.y1)*scale/2,confidence:word.confidence}))
    .sort((a,b)=>b.y-a.y||a.x-b.x);
  const rows:Array<{y:number;words:typeof sorted}>=[];
  for(const word of sorted) {
    const prior=rows.at(-1);
    if(prior&&Math.abs(prior.y-word.y)<=3) prior.words.push(word);
    else rows.push({y:word.y,words:[word]});
  }
  return rows.map(row=>{
    const cells:Array<{x:number;end:number;text:string;confidence:number}>=[];
    for(const word of row.words.sort((a,b)=>a.x-b.x)) {
      const last=cells.at(-1);
      if(last&&word.x-last.end<=5) {
        last.end=word.end;
        last.text+=' '+word.text;
        last.confidence=Math.min(last.confidence,word.confidence);
      } else cells.push({...word});
    }
    return {page,y:row.y,cells:cells.map(({x,text,confidence})=>({x,text,confidence}))};
  });
}
