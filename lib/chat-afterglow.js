import path from 'node:path'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {opportunityChatConfig,followupAttemptsToday} from '../tools/lib/chat-opportunity.mjs'
import {atomicWriteJson,readTextWithRetry} from '../tools/lib/life-persistence.mjs'
import {acquireProcessLock} from '../tools/lib/process-lock.mjs'

const MIN=60000
const day=at=>Math.floor((at+8*60*MIN)/(24*60*MIN))
const hour=at=>new Date(at+8*60*MIN).getUTCHours()
const validAt=at=>Number.isSafeInteger(at)&&at>=0

export function buildAfterglowPrompt({elapsedMinutes,stickerHint=''}={}){
  const minutes=Number.isFinite(elapsedMinutes)?Math.max(0,Math.round(elapsedMinutes)):10
  return [
    '距刚才聊完过去了约 '+minutes+' 分钟。',
    '如果还有个话头，或者突然想到了好玩的补充，就接着刚才的私聊自然说。短气泡、一张合适的表情包都可以；真想去看片，也可以看过后带一帧回来。',
    '刚才已经聊完、没什么自然好接，就安静结束，什么都别发。不硬寒暄，不问“在吗”，不开无关的新话题。',
    typeof stickerHint==='string'?stickerHint.trim():'',
  ].filter(Boolean).join('\n')
}
function latestTurn(events,mid){
  let owner,reply
  for(const e of events){
    if(!Number.isSafeInteger(e.seq)||!validAt(e.at))continue
    if(e.kind==='received'&&e.verifiedRole==='owner'&&e.channel==='bili-dm'&&
      (e.actor==null||String(e.actor)===mid)&&typeof e.text==='string'&&e.text.trim()&&(!owner||e.seq>owner.seq))owner=e
    if(e.kind==='sent'&&e.channel==='dm'&&String(e.target)===mid&&String(e.receipt??'').trim()&&
      (!e.phase||['apiAccepted','visibilityConfirmed'].includes(e.phase))&&
      (e.data?.contentKind==='image'||e.text?.trim())&&
      !e.data?.initiative&&!e.data?.share&&(!reply||e.seq>reply.seq))reply=e
  }
  return {owner,reply:owner&&reply?.seq>owner.seq&&reply.at>=owner.at?reply:null}
}
function readState(file){
  let s
  try{s=JSON.parse(readTextWithRetry(file))}
  catch(e){if(e.code==='ENOENT')return {schema:1,ownerAt:null,turn:null,pending:null,delivered:[]};throw e}
  if(s?.schema!==1||!Array.isArray(s.delivered)||s.delivered.some(t=>!validAt(t))||
    (s.ownerAt!==null&&!validAt(s.ownerAt))||
    (s.turn!==null&&(!s.turn||s.turn.ownerAt!==s.ownerAt||!validAt(s.turn.dueAt)||!validAt(s.turn.expireAt)))||
    (s.pending!==null&&(!s.pending?.requestId||!validAt(s.pending.claimedAt))))throw Error('afterglow.json 状态无效，请核对投递回执')
  return s
}

// tick claims one host prompt, not a platform DM. Use the same requestId for delivery-state recovery.
export function createChatAfterglow({life,config,now=Date.now,random=Math.random}){
  const file=path.join(life.dir,'afterglow.json')
  async function transaction(fn){
    let release
    for(let i=0;!release;i++){
      try{release=await acquireProcessLock(file)}catch(e){if(i>=39)throw e;await delay(25)}
    }
    try{
      const s=readState(file),before=JSON.stringify(s),result=fn(s)
      if(JSON.stringify(s)!==before)atomicWriteJson(file,s)
      return result
    }finally{await release()}
  }
  function evaluate(s,env,checking){
    const full=typeof config==='function'?config():config
    const chat=opportunityChatConfig(full?.chat),at=now()
    const mid=String(full?.owner?.mid??'')
    const data=life.read(),{owner,reply}=latestTurn(data.events,mid)
    const disabled=!mid||!chat.followup||full?.life?.enabled===false||full?.life?.paused||data.settings?.paused
    if(disabled){
      if(s.turn?.status==='waiting')s.turn.status='cancelled'
      return {status:'disabled'}
    }
    if(owner&&(s.ownerAt===null||owner.at>s.ownerAt)){
      s.ownerAt=owner.at
      s.turn=null // A late acknowledgment of the old prompt still settles s.pending.
    }
    if(!owner||s.ownerAt!==owner.at)return {status:'idle'}
    if(!s.turn&&reply){
      const jitter=10+Math.min(8,Math.floor(Math.max(0,random())*9))
      const legacy=data.affect?.chatAttempts?.includes('followup:'+owner.at)
      s.turn={ownerAt:owner.at,replyAt:reply.at,dueAt:reply.at+jitter*MIN,expireAt:reply.at+25*MIN,status:legacy?'consumed':'waiting'}
    }
    const t=s.turn
    if(!t)return {status:'idle'}
    const sameClaim=checking&&checking===s.pending?.requestId&&t.ownerAt===s.pending.ownerAt&&t.status==='claimed'
    if(checking&&!sameClaim)return {status:'stale'}
    if(sameClaim&&s.pending.unconfirmed)return {status:'deferred',reason:'unconfirmed'}
    if(!sameClaim&&t.status!=='waiting')return {status:t.status==='claimed'?'consumed':t.status}
    if(at>=t.expireAt){if(!sameClaim)t.status='expired';return {status:'expired'}}
    if(at<t.dueAt)return {status:'waiting',dueAt:t.dueAt,expireAt:t.expireAt}
    const today=s.delivered.filter(t=>day(t)===day(at)).length+followupAttemptsToday(data.affect??{},at)
    const last=s.delivered.at(-1)
    const pendingSend=Object.values(data.pending??{}).some(p=>p.channel==='dm'&&String(p.target)===mid)||
      data.settings?.dmBatches?.some(b=>String(b.owner)===mid&&['sending','unconfirmed'].includes(b.status))||
      data.affect?.pendingInitiative?.status==='uncertain'
    const reason=hour(at)>=23||hour(at)<9?'quiet':today>=chat.dailyMax?'daily-max':
      last!=null&&at-last<45*MIN?'cooldown':env.busy?'busy':env.networkPaused?'network':
      env.unconfirmed||pendingSend||(!sameClaim&&s.pending)?'unconfirmed':null
    if(reason)return {status:'deferred',reason,expireAt:t.expireAt}
    const requestId=sameClaim?checking:'afterglow:'+createHash('sha256').update(JSON.stringify([full.self?.mid,mid,t.ownerAt])).digest('hex')
    if(!sameClaim){
      t.status='claimed'
      s.pending={requestId,ownerAt:t.ownerAt,claimedAt:at}
    }
    return {status:sameClaim?'ready':'claimed',requestId,ownerAt:t.ownerAt,replyAt:t.replyAt,dueAt:t.dueAt,
      expireAt:t.expireAt,elapsedMinutes:Math.round((at-t.replyAt)/MIN),sessionRole:'private-main',memoryScene:'private-reply'}
  }
  function settle(requestId,outcome,acceptedAt){
    return transaction(s=>{
      if(!s.pending||s.pending.requestId!==requestId)return {status:'stale'}
      if(outcome==='unconfirmed'){s.pending.unconfirmed=true;return {status:outcome}}
      if(outcome==='delivered'){
        const at=acceptedAt??now()
        if(!validAt(at)||at<s.pending.claimedAt||at>now())throw Error('无效的宿主受理时间')
        s.delivered=[...s.delivered,at].slice(-4)
      }
      if(s.turn?.ownerAt===s.pending.ownerAt)s.turn.status=outcome
      s.pending=null
      return {status:outcome}
    })
  }
  return {
    tick:(env={})=>transaction(s=>evaluate(s,env)),
    checkClaim:(requestId,env={})=>requestId?transaction(s=>evaluate(s,env,requestId)):Promise.resolve({status:'stale'}),
    pending:()=>readState(file).pending,
    markDelivered:(requestId,acceptedAt)=>settle(requestId,'delivered',acceptedAt),
    markFailed:(requestId,{unconfirmed=true}={})=>settle(requestId,unconfirmed?'unconfirmed':'failed'),
  }
}
