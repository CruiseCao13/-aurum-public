import {unzipSync} from 'fflate';

export const backupZipLimit=64*1024*1024;
export const verificationZipLimit=12*1024*1024;
const partName=/^([a-f0-9-]{36}|daily-\d{4}-\d{2}-\d{2})\/(0|[1-9]\d{0,8})\.ae1$/;

export function readBackupZip(bytes:Uint8Array,limit=backupZipLimit) {
  if(bytes.length>limit+1024*1024) throw new Error('archive_limit');
  let total=0;
  const names=new Set<string>();
  const entries=unzipSync(bytes,{filter:entry=>{
    if(entry.name.endsWith('/')) return false;
    total+=entry.originalSize;
    if(!partName.test(entry.name)||entry.compression!==0||!entry.originalSize||
        entry.originalSize>8*1024*1024||total>limit||names.size>=10_000||names.has(entry.name)) throw new Error('invalid_zip');
    names.add(entry.name);
    return true;
  }});
  const id=[...names][0]?.split('/')[0];
  if(!id||names.size<2) throw new Error('invalid_zip');
  const parts=Array.from({length:names.size},(_,index)=>entries[id+'/'+index+'.ae1']);
  if(parts.some(item=>!item?.length||item.length>8*1024*1024)||parts.reduce((sum,item)=>sum+item.length,0)>limit) throw new Error('invalid_zip');
  return {id,parts};
}
