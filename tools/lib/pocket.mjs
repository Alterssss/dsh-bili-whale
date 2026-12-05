import {createHash} from 'node:crypto'
import {contextScore} from './context-relevance.mjs'

const HOUR=3600000
const key=text=>String(text??'').normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase()
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const compact=(s,n)=>Array.from(String(s).trim().replace(/\s+/gu,' ')).slice(0,n).join('')
const result=status=>({result:{status}})
const current=(items,id)=>items.find(e=>e.itemId===id&&e.data.status!=='reserve')
function transition(e,opId,data,extra={}){
  return {write:{itemId:e.itemId,expectedVersion:e.itemVersion,kind:'pocket',scope:e.scope,
    sourceRefs:e.sourceRefs,opId,data,...extra}}
}
export function pocketStatus(e,at=Date.now()){
  return at>=e.data.expiresAt?'expired':e.data.status
}
export function addPocketPhrase(life,{phrase,source,why,sourceRefs=[],opId}){
  if(![phrase,source,why].every(s=>typeof s==='string'&&s.trim()))throw Error('口袋需要原话、来源与理由')
  const itemId='phrase-'+hash([key(phrase),key(source)])
  return life.shelf.mutate(itemId,({latest,items,at,findOp})=>{
    if(latest && at<latest.data.expiresAt){
      if(latest.data.status==='dropped')return result('tombstoned')
      if(current(items,itemId))return {result:latest}
      return result('evicted')
    }
    const operation=opId??itemId+':pick:'+(latest?.itemVersion??0)
    if(findOp(operation))return result('duplicate')
    return {write:{kind:'pocket',scope:'private',itemId,opId:operation,expectedVersion:latest?.itemVersion??0,sourceRefs,
      data:{phrase:phrase.trim(),source:source.trim(),why:why.trim(),pickedAt:at,expiresAt:at+48*HOUR,status:'active'}}}
  })
}
export function selectPocketHint(items,query='',at=Date.now()){
  const options=items.filter(e=>e.kind==='pocket'&&['active','liked'].includes(pocketStatus(e,at))
    &&(!e.data.usedSentId||e.data.usedSentId===e.data.feedbackFor))
    .map(e=>({e,score:contextScore(query,[e.data.phrase,e.data.source,e.data.why].join(' '))}))
    .sort((a,b)=>b.score-a.score||b.e.seq-a.e.seq)
  const top=options[0]
  if(!top || (query.trim()&&!top.score))return null
  const d=top.e.data
  return {event:top.e,text:'只是可选念头，没合适语境别硬塞。学了「'+compact(d.phrase,48)+'」，来自「'+compact(d.source,30)+'」，觉得酷是因为「'+compact(d.why,44)+'」。'}
}
function ledgerEvent(life,id){
  const s=life.read()
  if(s.cognition?.deletedIds?.includes(id))return null
  return s.events.find(e=>e.id===id)??life.search?.(id,{archives:true}).find(e=>e.id===id)
}
export function markPocketUsedOnReceipt(life,{itemId,sentId}){
  const sent=ledgerEvent(life,sentId)
  if(sent?.kind!=='sent'||sent.origin!=='tool'||sent.channel!=='dm'||String(sent.target)!==String(life.identity.owner.mid)
    ||!['apiAccepted','visibilityConfirmed'].includes(sent.phase)||!String(sent.receipt??'').trim())return {status:'unconfirmed'}
  return life.shelf.mutate(itemId,({items,at,findOp})=>{
    const e=current(items,itemId),opId='pocket-use:'+sent.id
    if(findOp(opId))return result('duplicate')
    if(e?.kind!=='pocket'||sent.at<(e.data.pickedAt??e.at)||sent.at>at||
      !key(sent.text).includes(key(e.data.phrase)))return result('unmatched')
    return transition(e,opId,{...e.data,usedSentId:sent.id,usedAt:sent.at},{receiptRef:String(sent.receipt)})
  })
}
function verdict(text){
  const words=String(text??'').trim().replace(/[！!。~～]+$/u,'')
  if(/^(?:以后)?(?:别|不要)再(?:用|说)(?:这句|这个梗|这句话)(?:了)?$/u.test(words))return 'dropped'
  if(/^(?:这句|这个梗|这句话)?(?:太土了?|好土)[，,、 ]*(?:以后)?别再(?:用|说)(?:了)?$/u.test(words))return 'dropped'
  if(/^(?:这句|这个梗|这句话)?(?:太土了?|好土|别再用(?:了)?|别再说(?:了)?|不用了|太中二了)$/u.test(words))return 'dropped'
  if(/^(?:这句|这个梗|这句话)?(?:好酷|很酷|真酷|酷|喜欢|好玩|有意思|好喜欢|太酷了)(?:啊|呀|耶|哈哈)?$/u.test(words))return 'liked'
  return null
}
export function applyOwnerPocketFeedback(life,{itemId,receivedId}){
  const reply=ledgerEvent(life,receivedId)
  if(reply?.kind!=='received'||reply.verifiedRole!=='owner'||String(reply.actor)!==String(life.identity.owner.mid)
    ||!['dm','bili-dm'].includes(reply.channel))return {status:'unmatched'}
  const status=verdict(reply.text)
  if(!status)return {status:'ambiguous'}
  return life.shelf.mutate(itemId,({items,at,findOp})=>{
    const e=current(items,itemId),opId='pocket-feedback:'+reply.id
    if(findOp(opId))return result('duplicate')
    if(items.filter(row=>row.kind==='pocket'&&row.data.usedSentId===reply.replyTo).length!==1)return result('unmatched')
    if(!e?.data.usedSentId||reply.replyTo!==e.data.usedSentId||reply.at<e.data.usedAt||reply.at>at||reply.data?.replyAmbiguous)return result('unmatched')
    const picked=e.data.pickedAt??e.at
    const expiresAt=status==='liked'?(e.data.status==='liked'?e.data.expiresAt:picked+72*HOUR):Math.max(e.data.expiresAt,at+48*HOUR)
    return transition(e,opId,{...e.data,status,expiresAt,feedbackId:reply.id,feedbackFor:e.data.usedSentId,feedbackAt:at,
      diarySignal:status==='dropped'})
  })
}

// Bring the side ledger up to date before the next private delivery. A confirmed
// message may have arrived via an older CLI that knows nothing about the shelf.
export async function reconcilePocketTurn(life,items,events){
  let changed=false
  for(const row of items.filter(e=>e.kind==='pocket'&&e.data.status!=='reserve')){
    let current=row
    for(const e of events){
      if(e.at<(row.data.pickedAt??row.at))continue
      let updated
      if(e.kind==='sent' && e.id!==current.data.usedSentId && e.at>=(current.data.usedAt??0) &&
        key(e.text).includes(key(row.data.phrase))){
        updated=await markPocketUsedOnReceipt(life,{itemId:row.itemId,sentId:e.id})
      }else if(e.kind==='received'&&e.replyTo && e.replyTo===current.data.usedSentId &&
        e.id!==current.data.feedbackId && verdict(e.text)){
        updated=await applyOwnerPocketFeedback(life,{itemId:row.itemId,receivedId:e.id})
      }
      if(updated?.eventId){changed=true;current=updated;if(updated.data.status==='dropped')break}
    }
  }
  return changed
}
