import {z} from 'zod';
import {HttpError} from './state.ts';

const utf8=new TextEncoder();
export const sha256=async (bytes:Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),value=>value.toString(16).padStart(2,'0')).join('');
const NativeBytes=Uint8Array as typeof Uint8Array&{fromBase64?(value:string):Uint8Array<ArrayBuffer>};
export function base64(bytes:Uint8Array) {
  const native=(bytes as Uint8Array&{toBase64?():string}).toBase64;
  if(native) return native.call(bytes);
  let value='';
  for(let offset=0;offset<bytes.length;offset+=8192) value+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
  return btoa(value);
}
export function decode(value:string) {
  if(NativeBytes.fromBase64) {
    const bytes=NativeBytes.fromBase64(value);
    if(base64(bytes)!==value) throw new Error('invalid_base64');
    return bytes;
  }
  const binary=atob(value);
  if(btoa(binary)!==value) throw new Error('invalid_base64');
  return Uint8Array.from(binary,byte=>byte.charCodeAt(0));
}
const keyId=/^[a-zA-Z0-9_-]{1,40}$/;
const envelopeSchema=z.strictObject({
  version:z.literal(1), kid:z.string().regex(keyId), nonce:z.string().length(16), ciphertext:z.string()
});
type KeyFault='key_id_missing'|'key_id_invalid'|'key_id_binding_type_invalid'|'key_id_not_found'|
  'keyring_missing'|'keyring_binding_type_invalid'|'keyring_json_invalid'|
  'keyring_shape_invalid'|'keyring_entry_invalid'|'key_material_encoding_invalid'|'key_material_size_invalid'|
  'key_id_reused'|'key_material_reused';

export class KeyConfigurationError extends HttpError {
  readonly reason:KeyFault;
  constructor(reason:KeyFault) {super(503,'encryption_unavailable');this.reason=reason;}
}
export class CryptoKeyImportError extends Error {
  constructor() {super('crypto_key_import_failed');}
}

function keyring(raw:string|undefined) {
  if(raw===undefined) throw new KeyConfigurationError('keyring_missing');
  if(typeof raw!=='string') throw new KeyConfigurationError('keyring_binding_type_invalid');
  if(raw.trim()==='') throw new KeyConfigurationError('keyring_missing');
  let parsed:unknown;
  try {parsed=JSON.parse(raw.trim());}
  catch {throw new KeyConfigurationError('keyring_json_invalid');}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)) throw new KeyConfigurationError('keyring_shape_invalid');
  const keys=new Map<string,string>();
  for(const [id,value] of Object.entries(parsed)) {
    if(!keyId.test(id)||typeof value!=='string') throw new KeyConfigurationError('keyring_entry_invalid');
    let bytes:Uint8Array<ArrayBuffer>;
    try {
      // Accept standard or URL-safe encoding of the same bytes and permitted omitted padding.
      const trimmed=value.trim();
      if(!/^[a-zA-Z0-9+/_-]+={0,2}$/.test(trimmed)||
         (/[+\/]/.test(trimmed)&&/[-_]/.test(trimmed))) throw new Error();
      const standard=trimmed.replace(/-/g,'+').replace(/_/g,'/');
      const padded=standard.includes('=')?standard:standard.padEnd(Math.ceil(standard.length/4)*4,'=');
      bytes=decode(padded);
    } catch {throw new KeyConfigurationError('key_material_encoding_invalid');}
    if(bytes.length!==32) throw new KeyConfigurationError('key_material_size_invalid');
    keys.set(id,base64(bytes));
  }
  return keys;
}

export class Encryption {
  private readonly keys:Map<string,string>;
  private readonly purpose:'file'|'backup'|'market';
  private readonly active:string;
  constructor(purpose:'file'|'backup'|'market',active:string|undefined,raw:string|undefined) {
    if(active!==undefined&&typeof active!=='string') throw new KeyConfigurationError('key_id_binding_type_invalid');
    const id=active?.trim();
    if(!id) throw new KeyConfigurationError('key_id_missing');
    if(!keyId.test(id)) throw new KeyConfigurationError('key_id_invalid');
    const keys=keyring(raw);
    if(!keys.has(id)) throw new KeyConfigurationError('key_id_not_found');
    this.keys=keys;this.purpose=purpose;this.active=id;
  }
  assertSeparate(raw?:string,otherId?:string) {
    if(otherId!==undefined&&typeof otherId!=='string') throw new KeyConfigurationError('key_id_binding_type_invalid');
    if(otherId?.trim()===this.active) throw new KeyConfigurationError('key_id_reused');
    if(raw===undefined) return;
    const own=new Set(this.keys.values());
    if([...keyring(raw).values()].some(value=>own.has(value))) throw new KeyConfigurationError('key_material_reused');
  }
  private async key(kid:string,usage:'encrypt'|'decrypt') {
    const material=this.keys.get(kid);
    if(!material) throw new Error('key_missing');
    try {return await crypto.subtle.importKey('raw',decode(material),{name:'AES-GCM'},false,[usage]);}
    catch {throw new CryptoKeyImportError();}
  }
  private binding(kid:string,id:string) {return utf8.encode(JSON.stringify(['aurum',1,this.purpose,kid,id]));}
  async seal(plain:Uint8Array<ArrayBuffer>,id:string) {
    const kid=this.active;
    const nonce=crypto.getRandomValues(new Uint8Array(12));
    const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:this.binding(kid,id)},await this.key(kid,'encrypt'),plain);
    return JSON.stringify({version:1,kid,nonce:base64(nonce),ciphertext:base64(new Uint8Array(bytes))});
  }
  async open(raw:string,id:string) {
    const {kid,nonce,ciphertext}=envelopeSchema.parse(JSON.parse(raw));
    const vector=decode(nonce);
    if(vector.length!==12) throw new Error('invalid_nonce');
    return new Uint8Array(await crypto.subtle.decrypt({
      name:'AES-GCM',iv:vector,additionalData:this.binding(kid,id)
    },await this.key(kid,'decrypt'),decode(ciphertext)));
  }
}
