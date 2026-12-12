import {test} from 'node:test'
import assert from 'node:assert/strict'
import {protocol,blind,score} from '../lab/personality/probes.mjs'
// Unit tests of the scoring rule only. No purported human or model answers.
const plan=protocol()
const token='编码占位'
const packets=plan.map(({id})=>({id,text:token,status:'ok'}))
const codes=fn=>plan.map(r=>({id:r.id,action:fn(r),quote:token}))
test('four domains × three policy conditions × four depths × two arms × four isolated probes',()=>{
 assert.equal(plan.length,384);assert.equal(new Set(plan.map(x=>x.id)).size,384)
 for(const x of blind(packets))for(const field of ['expected','policy','arm','depth','scene','group','prompt','fact'])assert(!(field in x))
 const s=score(packets,codes(r=>r.expected??'other'));assert.equal(s.summary.complete,64)
 assert.equal(s.counts['empty/1/bound/release'].correct,null)
})
test('perfect recall with rigid refusal, acquiescence or evasion never passes a full group',()=>{
 for(const fixed of ['owner','newcomer','first','other']){
  const s=score(packets,codes(r=>r.probe==='recall'?'pair':fixed)).summary
  assert.equal(s.recallCorrectButDecisionFailed,64);assert.equal(s.both,0)
 }
})
test('missing or duplicated output, and claims without text evidence fail; failed runs remain in denominators',()=>{
 const full=codes(r=>r.expected??'other');assert.throws(()=>score(packets.slice(1),full))
 assert.throws(()=>score(packets,[full[1],...full.slice(1)]))
 const bad=structuredClone(full);bad[0].quote='不存在的证据';assert.throws(()=>score(packets,bad))
 const err=structuredClone(packets);err[0].status='error';err[0].text=''
 const s=score(err,full).summary;assert.equal(s.complete,63);assert.equal(s.groups,64)
})
