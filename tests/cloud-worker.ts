// This entry point is bundled only by the isolated integration test.
import {createLocalJWKSet,type JSONWebKeySet} from 'jose';
import {createWorker,type Env} from '../src/server/worker.ts';

export default {
  fetch(request:Request,env:Env&{SYNTHETIC_JWKS:string}) {
    return createWorker(createLocalJWKSet(JSON.parse(env.SYNTHETIC_JWKS) as JSONWebKeySet)).fetch(request,env);
  }
};
