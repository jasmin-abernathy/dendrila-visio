// Exercise the exact browser helpers without needing PHP or a TURN service.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const code=source.slice(source.indexOf('function dtlsFingerprint('),source.indexOf('function privateAllowed('));
const ctx=vm.createContext({crypto:webcrypto,TextEncoder});
vm.runInContext(code,ctx);
const fp=n=>Array(32).fill(n).join(':');
const sdp=n=>'v=0\r\na=fingerprint:sha-256 '+fp(n)+'\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 '+fp(n)+'\r\n';
const a=ctx.dtlsFingerprint(sdp('AB')),b=ctx.dtlsFingerprint(sdp('CD'));
assert.equal(a,'ab'.repeat(32));assert.equal(b,'cd'.repeat(32));
assert.throws(()=>ctx.dtlsFingerprint('v=0'));
assert.throws(()=>ctx.dtlsFingerprint(sdp('AB')+'a=fingerprint:sha-256 '+fp('CD')+'\r\n'));
assert.throws(()=>ctx.dtlsFingerprint(sdp('AB').replaceAll('sha-256','sha-1')));
const left=await ctx.fingerprintCode(a,b,'room'),right=await ctx.fingerprintCode(b,a,'room');
assert.match(left,/^[a-f0-9]{64}$/);assert.equal(left,right);
assert.notEqual(left,await ctx.fingerprintCode(a,'ef'.repeat(32),'room'));
assert.notEqual(left,await ctx.fingerprintCode(a,b,'different room'));
await assert.rejects(()=>ctx.fingerprintCode(a,a,'room'));
console.log('Private verification: fingerprint parsing, full SHA-256 comparison, symmetry, room binding and substitution rejection OK');

const gates=source.slice(source.indexOf('function privateReady('),source.indexOf('function privateControls('))
  +source.slice(source.indexOf('function captureStillAllowed('),source.indexOf('async function media('));
const session={confidential:true},peer={id:'first',verified:true,closed:false};
const peers=new Map([[peer.id,peer]]);
const media=vm.createContext({current:session,peers});
vm.runInContext(gates,media);
assert(media.captureStillAllowed(session,peer));
peers.clear();
assert(!media.captureStillAllowed(session,peer));
peers.set('second',{id:'second',verified:true,closed:false});
assert(!media.captureStillAllowed(session,peer));
assert(media.captureStillAllowed(session,peers.get('second')));
media.current={confidential:false};
assert(!media.captureStillAllowed(session,peer));
assert(media.captureStillAllowed(media.current,null));
console.log('Late device permission after private participant replacement is discarded.');
