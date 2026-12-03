import { config } from './config.mjs'
import { createLifeStore } from './life-store.mjs'
export function lifeStore(cfg=config(),extra={}) {
  return createLifeStore({account:String(cfg.self?.mid??''),owner:String(cfg.owner?.mid??''),ownerName:String(cfg.owner?.name??''),config:cfg.life,fullConfig:()=>config({fresh:true}),...extra})
}
export const threadKey=(type,oid,root)=>[String(type??1),String(oid),String(root||'top')].join(':')
export function assertPublicCommentEnabled(cfg=config({fresh:true})) {
  if(cfg.life?.publicComment===false){
    const code='PUBLIC_COMMENT_DISABLED'
    throw Object.assign(Error(code+': 已关闭公开评论（life.publicComment=false）'),{code})
  }
}

export async function guardSend(request,{dry=false}={}) {
  const cfg=config({fresh:true})
  const isComment=request.channel==='comment'
  if(isComment)assertPublicCommentEnabled(cfg)
  const store=lifeStore(cfg)
  // Preferences are evaluated inside reserve as well; a concurrent approval
  // must not leave a check-to-send bypass window.
  request.ownerName=String(cfg.owner?.name??'')
  const result=store.check(request)
  if(!result.allow)throw Error(result.reason)
  if(dry)return {store,token:null}
  const token=await store.reserve(request)
  if(isComment){
    const dispatch=store.dispatch
    store.dispatch=async (operationId,invoke)=>{
      let blocked
      try{
        return await dispatch(operationId,()=>{
          try{assertPublicCommentEnabled()}catch(error){blocked=error;throw error}
          return invoke()
        })
      }catch(error){
        if(blocked && error===blocked)await store.settle(operationId,{status:'not-sent',verified:true})
        throw error
      }
    }
  }
  return {store,token}
}
