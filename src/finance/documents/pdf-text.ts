import {getDocument,GlobalWorkerOptions,PDFWorker} from 'pdfjs-dist/legacy/build/pdf.mjs';

export type Cell = {x:number;text:string;confidence?:number};
export type TextLine = {page:number;y:number;cells:Cell[]};
export class UnsupportedLayout extends Error {}

export function pdfWorker(url:string) {GlobalWorkerOptions.workerSrc=url;}

async function bounded<T>(work:Promise<T>,code:string,ms:number) {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {return await Promise.race([work,new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(new Error(code)),ms);
  })]);} finally {clearTimeout(timer);}
}

async function withPdf<T>(bytes:ArrayBuffer,read:(task:ReturnType<typeof getDocument>)=>Promise<T>,ready?:()=>void):Promise<T> {
  const worker=new PDFWorker({verbosity:0});
  let task:ReturnType<typeof getDocument>|undefined;
  try {
    await bounded(worker.promise,'pdfWorkerFailed',8000).catch(()=>{throw new Error('pdfWorkerFailed');});
    ready?.();
    task = getDocument({worker,
      data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:false,disableFontFace:true,
      useWasm:false,useWorkerFetch:false,disableRange:true,disableStream:true,disableAutoFetch:true,
      isOffscreenCanvasSupported:false,isImageDecoderSupported:false,stopAtErrors:true,verbosity:0
    });
    return await read(task);
  } finally {
    // A stuck worker must not keep the file picker in a loading state.
    if(task) await bounded(task.destroy(),'pdfWorkerCleanupTimeout',1000).catch(()=>{});
    worker.destroy();
  }
}

export function pdfLines(bytes:ArrayBuffer,ready?:()=>void,pages?:(count:number)=>void):Promise<TextLine[]> {
  return withPdf(bytes,task=>bounded(readLines(task,pages),'documentTimeout',12000),ready);
}

export function scanPdf<T>(bytes:ArrayBuffer,recognizePages:(pages:AsyncIterable<HTMLCanvasElement>)=>Promise<T>) {
  return withPdf(bytes,async task=>{
    const pdf=await bounded(task.promise,'ocr_timeout',8000);
    if(pdf.numPages>4) throw new Error('ocr_limit');
    return recognizePages((async function*(){
      for(let number=1;number<=pdf.numPages;number++) {
        const page=await pdf.getPage(number);
        const size=page.getViewport({scale:1});
        const canvas=document.createElement('canvas');
        const viewport=page.getViewport({scale:Math.min(3,2000/Math.max(size.width,size.height))});
        canvas.width=Math.max(1,Math.ceil(viewport.width));canvas.height=Math.max(1,Math.ceil(viewport.height));
        const render=page.render({canvas,viewport});
        try {
          await bounded(render.promise,'ocr_timeout',8000);
          yield canvas;
        } finally {render.cancel();canvas.width=canvas.height=0;page.cleanup();}
      }
    })());
  });
}

async function readLines(task:ReturnType<typeof getDocument>,pages?:(count:number)=>void):Promise<TextLine[]> {
  const document = await task.promise;
  pages?.(document.numPages);
  if (document.numPages > 24) throw new Error('documentTooLong');
  const lines:TextLine[] = [];
  let textUnits=0;
  for (let page=1;page<=document.numPages;page++) {
    const reader=(await document.getPage(page)).streamTextContent().getReader();
    const ordered:Array<{x:number;y:number;text:string}>=[];
    let items=0;
    try {
      for(;;) {
        const chunk=await reader.read();
        if(chunk.done) break;
        items+=chunk.value.items.length;
        if(items>5000) throw new Error('documentTooLong');
        for(const item of chunk.value.items) {
          if(!('str' in item)) continue;
          textUnits+=item.str.length;
          if(textUnits>500_000) throw new Error('documentTooLong');
          const cleaned=item.str.trim();
          if(cleaned) ordered.push({x:item.transform[4],y:item.transform[5],text:cleaned});
        }
      }
    } catch(error) {
      await reader.cancel().catch(()=>{});
      throw error;
    } finally {reader.releaseLock();}
    ordered.sort((a,b) => b.y-a.y || a.x-b.x);
    const pageLines:TextLine[] = [];
    for (const item of ordered) {
      const last = pageLines.at(-1);
      if (last && Math.abs(item.y-last.y) <= 2) last.cells.push({x:item.x,text:item.text});
      else pageLines.push({page,y:item.y,cells:[{x:item.x,text:item.text}]});
    }
    lines.push(...pageLines.map(line => ({...line,cells:line.cells.sort((a,b) => a.x-b.x)})));
  }
  return lines;
}
