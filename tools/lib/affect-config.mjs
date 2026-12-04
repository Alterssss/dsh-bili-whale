import {diagnose} from './diagnostics.mjs'

export const AFFECT_DEFAULTS=Object.freeze({enabled:true,moodHalfLifeHours:16,shareDecayPerHour:2,shareAccrualPerHour:6,trigger:70,rearm:40,initiativeGapMinutes:180,initiativeDailyMax:2,ownerIdleMinutes:30,analysisDailyMax:24,coverageDailyMax:6})
const ranges=[
  ['moodHalfLifeHours',1,48],['shareDecayPerHour',0,10],['shareAccrualPerHour',0,10],
  ['trigger',40,100],['rearm',0,60],['initiativeGapMinutes',60,1440],['initiativeDailyMax',0,5],
  ['ownerIdleMinutes',15,1440],['analysisDailyMax',0,100],['coverageDailyMax',0,24],
]

export function diagnoseConfigValue(section,key,value,code){
  diagnose(`config ${section}.${key} -> ${value}`,{code})
}

export function affectConfig(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('life.affect 必须是对象')
  const c={...AFFECT_DEFAULTS,...input}
  if(typeof c.enabled!=='boolean')throw Error('affect.enabled 必须是布尔值')
  for(const [k,min,max] of ranges){
    const n=c[k]
    if(typeof n!=='number'||Number.isNaN(n)){
      c[k]=AFFECT_DEFAULTS[k]
      diagnoseConfigValue('affect',k,c[k],'CONFIG_DEFAULTED')
    }else if(n<min||n>max){
      c[k]=Math.max(min,Math.min(max,n))
      diagnoseConfigValue('affect',k,c[k],'CONFIG_CLAMPED')
    }
  }
  if(c.rearm>=c.trigger){
    c.rearm=c.trigger-1
    diagnoseConfigValue('affect','rearm',c.rearm,'CONFIG_REARM_BELOW_TRIGGER')
  }
  return c
}
