import { createHash, randomUUID } from 'node:crypto';
import type { ChannelKey, WebRelayConnection } from '@nano/channels';
import { secretAad, type CredentialTarget, type SecretSubmission } from '@nano/product-contracts/node-secrets';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';

type Submitted = {input:object;submission:SecretSubmission};
type Failure = {error_code:string;message:string};
const invalid = ():Failure => ({error_code:'credential_invalid',message:'Credential verification failed. Refresh and try again.'});

/** Single-use challenges and duplicate suppression live only for one authenticated relay connection. */
export class SecretRequests {
  private current?: WebRelayConnection['registration'];
  private connectionId = '';
  private challenges = new Map<string,number>();
  private attempts = new Map<string,{expires:number;digest:string;reply:Promise<unknown>}>();

  constructor(private readonly key:ChannelKey,private readonly relay:Pick<WebRelayConnection,'registration'|'ready'>,
    private readonly node:{node_id:string;user_id:string}) {}

  issue() {
    const registration = this.relay.registration;
    if (!this.relay.ready || !registration?.node_secret_policy) throw new Error('Node not ready');
    if (this.current !== registration) {
      this.current = registration;
      this.connectionId = randomUUID();
      this.challenges.clear();
      this.attempts.clear();
    }
    const now = performance.now();
    for (const [id,expires] of this.challenges) if (expires <= now) this.challenges.delete(id);
    for (const [id,attempt] of this.attempts) if (attempt.expires <= now) this.attempts.delete(id);
    if (this.challenges.size + this.attempts.size >= 512) throw new Error('Too many pending credentials');
    const challenge = randomUUID();
    this.challenges.set(challenge,now+60_000);
    return {challenge,connection_id:this.connectionId};
  }

  async run<T>(purpose:string,request:Submitted,consume:(fields:Record<string,string>)=>Promise<T>):Promise<T|Failure> {
    const {submission,input} = request;
    const {operation_id,connection_id,key_id,node_epoch,challenge,envelope} = submission;
    if (!this.relay.ready || this.current !== this.relay.registration || this.current?.node_epoch !== node_epoch ||
        this.connectionId !== connection_id || this.key.registration.credential_key_id !== key_id) return invalid();
    const digest = createHash('sha256').update(sortedJsonUtf8({purpose,input,submission})).digest('hex');
    const prior = this.attempts.get(operation_id);
    if (prior) return prior.digest===digest && prior.expires>performance.now() ? prior.reply as Promise<T|Failure> : invalid();
    const expires = this.challenges.get(challenge);
    if (!expires || expires<=performance.now()) return invalid();
    this.challenges.delete(challenge);
    const target:CredentialTarget = {mode:'sealed',node_id:this.node.node_id,owner_id:this.node.user_id,
      key_id,connection_id,node_epoch,challenge,public_key:this.key.registration.credential_public_key};
    const reply = Promise.resolve().then(()=>{
      const values = this.key.openSecret(purpose,envelope,secretAad(purpose,target,operation_id,input));
      return consume(values);
    }).catch(invalid);
    this.attempts.set(operation_id,{digest,expires,reply});
    return reply;
  }
}

/** Reject provider-controlled metadata echoing a submitted secret, including percent-encoded values. */
export function rejectSecretEcho<T>(value:T,secrets:(string|null|undefined)[]):T {
  const needles = secrets.flatMap(v=>v ? [v,encodeURIComponent(v)] : []);
  const visit = (item:unknown):void=>{
    if (typeof item === 'string' && needles.some(v=>item===v || (v.length>=4 && item.includes(v)))) {
      throw new Error('Unsafe credential response');
    }
    if (item && typeof item==='object') Object.values(item).forEach(visit);
  };
  visit(value);
  return value;
}
