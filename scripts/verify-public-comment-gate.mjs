import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath,pathToFileURL} from 'node:url'

const home=fs.mkdtempSync(path.join(os.tmpdir(),'whale-p4-send-'))
try {
  Object.assign(process.env,{USERPROFILE:home,HOME:home,DSH_HOME:home,BILI_WHALE_CONFIG:path.join(home,'config.json')})
  delete process.env.WHALE_ACTIVITY_DEADLINE
  const cfg={self:{mid:'100'},owner:{mid:'200',name:'主人'},life:{enabled:false,requireDraft:false},listen:{oncePerPerson:false},risk:{minGapMs:0}}
  const save=()=>fs.writeFileSync(process.env.BILI_WHALE_CONFIG,JSON.stringify(cfg))
  const bili=path.join(home,'.bili-ai')
  fs.mkdirSync(bili)
  fs.writeFileSync(path.join(bili,'credentials.json'),JSON.stringify({sessdata:'fixture',bili_jct:'a'.repeat(32),buvid3:'fixture'}))
  const mock=path.join(home,'fetch.mjs')
  fs.writeFileSync(mock,`globalThis.fetch=async(url,options)=>{
    console.log('MOCK_FETCH',String(url))
    if(options?.method==='POST')throw Error('unexpected write')
    const data=String(url).endsWith('/nav')?{isLogin:true,mid:100,uname:'fixture'}:{attribute:6}
    return Response.json({code:0,data})
  }`)
  function cli(command,args,status) {
    const file=fileURLToPath(new URL('../tools/commands/'+command+'.mjs',import.meta.url))
    const r=spawnSync(process.execPath,['--import',pathToFileURL(mock).href,file,...args],{encoding:'utf8',timeout:20000,windowsHide:true})
    const out=r.stdout+r.stderr
    assert.equal(r.status,status,out)
    return out
  }
  const {guardSend}=await import('../tools/lib/life-runtime.mjs')
  const cases=[
    {args:[],request:{}},
    {args:['--auto','--share','--reason','这个视频有具体的光影细节','--score','15'],request:{auto:true,share:true}},
    {args:['--root','8','--parent','9'],request:{scene:'reply',thread:'1:10:8',parent:'9'}},
  ]
  const request={channel:'comment',target:'10',thread:'1:10:top',scene:'public-comment',text:'光线落在窗沿上'}
  const commentArgs=['--oid','10','--bvid','BV1xx411c7XX','--message',request.text]
  const disabled={code:'PUBLIC_COMMENT_DISABLED'}
  cfg.life.publicComment=false
  save()
  for(const {args,request:fields} of cases){
    const out=cli('comment',[...commentArgs,...args,'--go'],2)
    assert.match(out,/PUBLIC_COMMENT_DISABLED/)
    assert.doesNotMatch(out,/MOCK_FETCH/)
    await assert.rejects(guardSend({...request,...fields}),disabled)
  }
  assert.match(cli('comment',['--draft','fixture','--go'],2),/PUBLIC_COMMENT_DISABLED/)
  for(const value of [true,undefined]){
    cfg.life.publicComment=value
    save()
    for(const {args,request:fields} of cases){
      await guardSend({...request,...fields},{dry:true})
      if(value===true)assert.match(cli('comment',[...commentArgs,...args,'--dry'],0),/预检通过/)
    }
  }
  const {store,token}=await guardSend({...request})
  cfg.life.publicComment=false
  save()
  let invoked=false
  await assert.rejects(store.dispatch(token,()=>{invoked=true}),disabled)
  assert.equal(invoked,false)
  assert.equal(store.read().pending[token],undefined)
  console.log('PASS public comment CLI, guard defaults, and revocation before dispatch')

  const feedback=days=>fs.writeFileSync(path.join(bili,'feedback.json'),JSON.stringify({last:new Date(Date.now()-days*86400000).toISOString(),events:[]}))
  const dm=['--msg','看看这个细节 BV1xx411c7XX']
  const share=['--share','--reason','这个视频有具体的光影细节','--score','15']
  feedback(8)
  const blocked=cli('dm',[...dm,...share,'--go'],4)
  assert.match(blocked,/沉默衰减.*已停止分享/)
  assert.doesNotMatch(blocked,/MOCK_FETCH/)
  assert.match(cli('dm',[...dm,'--dry'],0),/MOCK_FETCH/)
  feedback(0)
  assert.match(cli('dm',[...dm,...share,'--dry'],0),/分享额度内/)
  console.log('PASS DM silence, ordinary DM, and resumed sharing after feedback')
} finally {
  fs.rmSync(home,{recursive:true,force:true})
}
