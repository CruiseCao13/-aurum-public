import {createRemoteJWKSet,jwtVerify,type JWTVerifyGetKey} from 'jose';
import {HttpError} from './state.ts';
export interface IdentityConfig {ACCESS_ISSUER?:string;ACCESS_AUDIENCE?:string;ACCESS_OWNER_SUB?:string}
const keys=new Map<string,ReturnType<typeof createRemoteJWKSet>>();
export async function authenticate(request:Request,env:IdentityConfig,localKeys?:JWTVerifyGetKey) {
  const {ACCESS_ISSUER:issuer,ACCESS_AUDIENCE:audience,ACCESS_OWNER_SUB:owner}=env;
  if (!issuer || !audience || !owner || (!localKeys && !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer))) {
    throw new HttpError(503,'identity_unavailable');
  }
  const token=request.headers.get('Cf-Access-Jwt-Assertion');
  if(!token || token.length>8192) throw new HttpError(401,'authentication_required');
  let verifier=localKeys??keys.get(issuer);
  if(!verifier) {
    verifier=createRemoteJWKSet(new URL('/cdn-cgi/access/certs',issuer),{timeoutDuration:3000,cooldownDuration:30000});
    keys.set(issuer,verifier as ReturnType<typeof createRemoteJWKSet>);
  }
  try {
    const {payload}=await jwtVerify(token,verifier,{issuer,audience,algorithms:['RS256'],requiredClaims:['sub','iat','exp']});
    if(typeof payload.iat!=='number' || payload.iat>Math.floor(Date.now()/1000)+5) throw new HttpError(401,'invalid_identity');
    if(payload.sub!==owner) throw new HttpError(403,'owner_required');
    return {subject:owner,issuedAt:payload.iat};
  } catch(error) {
    if(error instanceof HttpError) throw error;
    throw new HttpError(401,'invalid_identity');
  }
}
