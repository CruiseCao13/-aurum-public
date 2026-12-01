import {createWorker,OEM,PSM,type Worker} from 'tesseract.js';
import workerAsset from 'tesseract.js/dist/worker.min.js?url';
import coreAsset from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import englishModel from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';

import {ocrLines} from './ocr-layout.ts';
import type {TextLine} from './pdf-text.ts';

export type ScanSummary={text:string;pages:number;lines:TextLine[]};
const maxPixels=25_000_000;
const outputLimit=5000;

function sameOrigin(asset:string) {
  const url=new URL(asset,location.href);
  if(url.origin!==location.origin) throw new Error('ocr_unavailable');
  return url.href;
}

export async function recognizePages(pages:AsyncIterable<HTMLCanvasElement>):Promise<ScanSummary> {
  let failure:(error:Error)=>void=()=>{};
  const fault=new Promise<never>((_,reject)=>{failure=reject;});
  // Tesseract creates the native worker before the language model has loaded.
  const initialization=createWorker('eng',OEM.LSTM_ONLY,{
    workerPath:sameOrigin(workerAsset),corePath:sameOrigin(coreAsset),workerBlobURL:false,
    langPath:new URL('.',sameOrigin(englishModel)).href,
    cacheMethod:'none',errorHandler:()=>failure(new Error('ocr_unavailable'))
  });
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timeLimit=new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('ocr_timeout')),40_000);
  });
  let worker:Worker|undefined;
  const results:string[]=[],lines:TextLine[]=[];
  try {
    worker=await Promise.race([initialization,fault,timeLimit]);
    await Promise.race([worker.setParameters({tessedit_pageseg_mode:PSM.AUTO}),fault,timeLimit]);
    for await(const page of pages) {
      try {
        const result=await Promise.race([worker.recognize(page,{},{text:true,blocks:true}),fault,timeLimit]);
        results.push(result.data.text.trim());
        lines.push(...ocrLines(result.data.blocks?.flatMap(block=>block.paragraphs.flatMap(paragraph=>
          paragraph.lines.flatMap(line=>line.words)))??[],results.length,page.width));
      } finally {page.width=page.height=0;}
    }
    return {text:results.join('\n\n').slice(0,outputLimit),pages:results.length,lines};
  } finally {
    clearTimeout(timer);
    if(worker) await worker.terminate();
    else void initialization.then(late=>late.terminate(),()=>{});
  }
}

export async function recognizeImage(file:Blob) {
  const source=URL.createObjectURL(file);
  try {
    const image=new Image();
    image.src=source;
    await image.decode();
    const {naturalWidth:width,naturalHeight:height}=image;
    if(!width||!height||width*height>maxPixels) throw new Error('ocr_limit');
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,2000/Math.max(width,height));
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const context=canvas.getContext('2d',{alpha:false});
    if(!context) throw new Error('ocr_unavailable');
    context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return await recognizePages((async function*(){yield canvas;})());
  } finally {URL.revokeObjectURL(source);}
}
