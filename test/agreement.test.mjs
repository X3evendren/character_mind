import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { Conductor } from '../src/engine.mjs'
import { Journal, createTextRuntime } from '../src/text-runtime.mjs'
import { context, modelRequest } from '../src/brain.mjs'

// Isolated admission tests only; never run a provider.
function setup(t, db = new Journal(), hold = false) {
  const calls = []
  const app = createTextRuntime({journal:db, focused:()=>true, cloud:async (x)=>{
    calls.push(x)
    if (hold) return new Promise(resolve=>x.signal.addEventListener('abort',resolve))
    x.delta('回执样本')
  }})
  const state = ()=>app.action({type:'init'})
  const act = a=>app.action({...a,thread:state().thread})
  const note = text=>state().memories.find(m=>m.text===text)
  const add = (text, fields={})=>{
    assert(act({type:'memory',op:{text,kind:'fact',shareCloud:true,...fields}}));return note(text)
  }
  const bind = (m, pin=true, confirmed=true)=>act({type:'agreement',pin,confirmed,id:m.id,revision:m.revision,planVersion:m.planVersion})
  const send = async(text, task=false)=>{const n=calls.length;assert(act({type:'send',text,task}));await tick();assert.equal(calls.length,n+1);return calls.at(-1)}
  const online=()=>act({type:'model',mode:'cloud',confirmed:true,key:'fixture-only'})
  t.after(()=>{app.close();db.close()})
  return {app,act,state,note,add,bind,send,online}
}

test('binding is separate consent, revision-specific, capped, only on shared online facts',async t=>{
  const {online,bind,add,note,send}=setup(t)
  assert(!bind(add('离线')));assert(online())
  assert(!bind(add('未授权',{shareCloud:false})));assert(!bind(add('目标',{kind:'goal'})))
  const a=add('排期凭证',{cues:'不外发线索'})
  assert(!bind(a,true,false));assert.deepEqual((await send('写排班')).recall,[])
  assert(bind(a));assert(!bind(a,false));assert(bind(add('二')));assert(bind(add('三')));assert(!bind(add('四')))
  const x=await send('写排班');assert.equal(x.recall.length,3)
  assert(modelRequest(x).includes('排期凭证'));assert(!modelRequest(x).includes('不外发线索'))
  assert(modelRequest(x).endsWith('写排班'));assert.equal(x.profile.prompt,'')
  assert(bind(note('排期凭证'),false));assert(bind(note('四')))
})

test('fixed fact survives SQLite reopen after >44k history; explicit opt-out, task and other thread do not get it',async t=>{
  const file=join(mkdtempSync(join(process.cwd(),'.qa-bind-')),'fictional.sqlite')
  const j=new Journal(file), thread=j.create('cloud'), fact='小岚预订周五；小周候补第一。'
  j.save({id:'orig',at:0,kind:'user',thread,text:fact})
  for(let i=0;i<135;i++)j.save({id:'l'+i,at:i+1,kind:'user',thread,text:('无关记录'+i).repeat(100)})
  assert(j.changeMemory('cloud',{kind:'fact',text:fact,sourceItem:'orig',shareCloud:true},thread))
  assert(j.bindAgreement(thread,{...j.memories('cloud')[0],pin:true,confirmed:true}));j.close()
  const {online,send,act,state,bind,note}=setup(t,new Journal(file));assert(online())
  assert.equal(state().thread,thread)
  const x=await send('听说她不会来。排班怎么写？')
  assert(!JSON.stringify(context(x.history)).includes(fact));assert.equal(x.recall[0].text,fact)
  assert.equal(state().items.at(-1).refs[0].reason,'本对话固定约定')
  for(const q of ['不要用记忆','别参考固定约定']) {
    const y=await send(q);assert.deepEqual(y.history,[]);assert.deepEqual(y.recall,[])
  }
  assert.deepEqual((await send('整理',true)).recall,[])
  assert(act({type:'new'}));assert.notEqual(state().thread,thread)
  assert(!bind(note(fact),false));assert.deepEqual((await send('写排班')).recall,[])
  assert(act({type:'open',id:thread}));assert(bind(note(fact),false));assert(act({type:'new'}))
  assert(!bind(note(fact)))
})

test('unpin while streaming aborts the old request; a late chunk cannot commit or return on resume',async t=>{
  const {online,bind,add,send,note,state,act}=setup(t,undefined,true);assert(online())
  assert(bind(add('旧约定')));const x=await send('写排班');x.delta('旧内容')
  assert(bind(note('旧约定'),false));assert(x.signal.aborted);x.delta('晚到结果');await tick()
  const m=state().items.at(-1);assert(m.invalidated);assert.equal(m.status,'paused');assert(!m.text.includes('晚到结果'))
  assert(act({type:'resume',id:m.id,version:m.version}));await tick()
  assert.equal(state().items.at(-1).text,'');assert.deepEqual(state().items.at(-1).refs,[])
})

test('editing and sharing changes require fresh consent and invalidate derived replies',async t=>{
  const {online,bind,add,send,note,act}=setup(t);assert(online());assert(bind(add('甲')))
  await send('表格');const a=note('甲')
  assert(act({type:'memory',op:{...a,active:undefined,text:'乙',shareCloud:true}}));assert(!note('乙').pinnedThread)
  const y=await send('下一个');assert(!JSON.stringify(y.history).includes('回执样本'));assert.deepEqual(y.recall,[])
  assert(bind(note('乙')));const b=note('乙')
  assert(act({type:'memory',op:{...b,active:undefined,shareCloud:false}}));assert(!note('乙').pinnedThread)
  assert.deepEqual((await send('查表')).recall,[])
})

test('archive/restore cannot silently resurrect an agreement; a negative vote also unpins',async t=>{
  const {online,bind,add,send,note,act,state}=setup(t);assert(online());assert(bind(add('甲')))
  await send('表格');const row=state().items.at(-1);assert.equal(row.status,'done')
  assert(act({type:'rate',item:row.id,id:note('甲').id,value:-1}));assert(!note('甲').pinnedThread)
  assert(!bind(note('甲')));assert(bind(add('乙')))
  const id=state().thread;assert(act({type:'archive',id,archived:true,epoch:0}))
  assert(!note('乙').pinnedThread);assert(act({type:'archive',id,archived:false,epoch:1}))
  assert(act({type:'open',id}));assert.deepEqual((await send('再写')).recall,[])
})

test('expiry after the last committed text but before final receipt pauses instead of completing',async t=>{
  const db=new Journal(), now=Date.now(), thread=db.create('cloud')
  t.mock.method(Date,'now',()=>now)
  assert(db.changeMemory('cloud',{text:'临时约定',kind:'fact',shareCloud:true,validUntil:now+2},thread))
  assert(db.bindAgreement(thread,{...db.memories('cloud')[0],pin:true,confirmed:true}))
  const done=Promise.withResolvers()
  const c=new Conductor({journal:db,mode:'cloud',autonomous:()=>true,agreements:true,
    run:async x=>{x.delta('已显示');await done.promise}})
  try {
    assert(c.send('检查'));await tick();const m=c.items.at(-1)
    assert.equal(m.text,'已显示');assert.equal(m.status,'running')
    Date.now.mock.mockImplementation(()=>now+3);done.resolve();await tick()
    assert.equal(m.status,'paused');assert.equal(m.invalidated,true);assert.equal(c.live.size,0)
  }finally{c.pauseAll();db.close()}
})

test('expiry stops sharing before the next dispatch, even if the card was visible', async t=>{
  const {online,bind,add,send}=setup(t);assert(online())
  const now=Date.now();t.mock.method(Date,'now',()=>now)
  assert(bind(add('有效片刻',{validUntil:now+5000})));assert.equal((await send('表格')).recall.length,1)
  Date.now.mock.mockImplementation(()=>now+5010)
  assert.deepEqual((await send('表格')).recall,[])
})
