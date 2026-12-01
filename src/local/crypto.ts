const utf8=new TextEncoder();
const iterations=600_000;
export type Sealed={nonce:Uint8Array<ArrayBuffer>;ciphertext:ArrayBuffer};
export const newSalt=()=>crypto.getRandomValues(new Uint8Array(16));

export async function localKey(password:string,salt:Uint8Array<ArrayBuffer>) {
  if(salt.length!==16||password.length<12||password.length>256) throw new Error('local_password');
  const material=await crypto.subtle.importKey('raw',utf8.encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',iterations,salt},material,
    {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}

export async function sealLocal(key:CryptoKey,plain:Uint8Array<ArrayBuffer>,context:string):Promise<Sealed> {
  const nonce=crypto.getRandomValues(new Uint8Array(12));
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:utf8.encode(context)},key,plain);
  return {nonce,ciphertext};
}

export async function openLocal(key:CryptoKey,sealed:Sealed,context:string) {
  if(sealed.nonce.length!==12||sealed.ciphertext.byteLength<16) throw new Error('local_corrupt');
  return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:sealed.nonce,additionalData:utf8.encode(context)},key,sealed.ciphertext));
}
