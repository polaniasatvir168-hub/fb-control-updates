const {randomUUID,randomInt}=require('crypto')
const defaults={pages:'wsj Reuters nytimes bbcnews cnn APNews bloombergbusiness financialtimes TheEconomist cnbc'.split(' ').map(n=>'https://www.facebook.com/'+n+'/'),minutes:60,time:'',automatic:false,enabled:false}
function next(c,now){
 if(!c.time)return now+c.minutes*60000
 const d=new Date(now),[h,m]=c.time.split(':').map(Number)
 d.setHours(h,m,0,0)
 if(+d<=now)d.setDate(d.getDate()+1)
 return +d
}
module.exports=(saved,update,Err)=>{
 const get=id=>saved.news?.[id]||defaults
 function put(id,c){update({news:{...saved.news,[id]:c}});return c}
 function stop(id){if(get(id).enabled)put(id,{...get(id),enabled:false,job:null,nextAt:null,deferred:false,message:'新闻转发已停止'})}
 function validate(b){
 if(!Array.isArray(b.pages)||!b.pages.length||b.pages.length>100)throw new Err('请填写 1 至 100 个 Facebook 主页')
 const pages=[...new Set(b.pages.map(s=>{
 const match=String(s).trim().match(/^(?:https?:\/\/)?(?:(?:www|m)\.)?facebook\.com\/([a-z0-9.]+)\/?(?:[?#].*)?$/i)
 if(!match||/^(groups|watch|reels?|events|stories|share|marketplace|login|search|gaming|.*\.php)$/i.test(match[1])||match[1].includes('..')||match[1]==='.')throw new Err('请填写主页链接，不能使用帖子或小组链接')
 return 'https://www.facebook.com/'+match[1].toLowerCase()+'/'
 }))]
 const {time,minutes}=b
 if(!Number.isInteger(minutes)||minutes<1||minutes>43200||typeof time!=='string'||(time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)))throw new Err('请检查时间或间隔')
 return {pages,time,minutes}
 }
 function configure(id,b){
 const old=get(id)
 if(b.action==='stop'){stop(id);return get(id)}
 if(!['start','once','save'].includes(b.action)||old.enabled)throw new Err('请先停止当前新闻计划')
 const {pages,time,minutes}=validate(b)
 const c={pages,time,minutes,automatic:b.automatic===true&&b.action!=='once',enabled:b.action!=='save',once:b.action==='once',history:old.history||[],last:old.last}
 c.nextAt=c.enabled?(c.once?Date.now():next(c,Date.now())):null
 c.message=c.enabled?'等待浏览新闻':'新闻设置已保存'
 return put(id,c)
 }
 function finish(id,c,message,key){
 const history=key?[key,...c.history].slice(0,300):c.history
 put(id,{...c,history,job:null,message,deferred:false,enabled:!c.once,nextAt:c.once?null:next(c,Date.now())})
 }
 function tick(id,ready,result,deferMessage){
 let c=get(id),now=Date.now()
 if(!c.enabled)return null
 if(c.job){
 if(result?.id===c.job.id){
 const key=typeof result.key==='string'?result.key.slice(0,250):''
 finish(id,c,c.job.page.split('/')[3]+' · '+String(result.message).slice(0,240),key)
 return null
 }
 if(now-c.job.start>600000){finish(id,c,'本轮超时，请检查原帖和分享记录');return null}
 return {...c.job,automatic:c.automatic,once:c.once,history:c.history}
 }
 if(now<c.nextAt)return null
 if(!ready){
 // Due but held back (e.g. search-news waiting on a hit/review candidate):
 // keep nextAt in the past so the round is not lost, flag it deferred so
 // the dashboard shows why, and create the job as soon as ready flips.
 if(deferMessage&&(!c.deferred||c.message!==deferMessage))put(id,{...c,deferred:true,message:deferMessage})
 return null
 }
 const pool=c.pages.filter(p=>p!==c.last)
 const page=pool.length?pool[randomInt(pool.length)]:c.pages[0]
 const job={id:randomUUID(),start:now,page,once:c.once}
 put(id,{...c,last:page,job,deferred:false,message:'正在浏览 '+page.split('/')[3]+' · 请查看新闻标签页'})
 return {...job,automatic:c.automatic,once:c.once,history:c.history}
 }
 function view(id){const {history,...c}=get(id);return c}
 return {view,configure,tick,stop,validate}
}
