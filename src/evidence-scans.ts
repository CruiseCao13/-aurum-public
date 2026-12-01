import type {EvidenceScan} from './finance/evidence.ts';

export const scanInBrowser:EvidenceScan=async(format,bytes)=>{
  const {recognizeImage,recognizePages}=await import('./finance/documents/ocr.ts');
  if(format==='image') return recognizeImage(new Blob([bytes]));
  const {scanPdf}=await import('./finance/documents/pdf-text.ts');
  return scanPdf(bytes,recognizePages);
};
