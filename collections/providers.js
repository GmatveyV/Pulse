'use strict';
const {hits,safeUrl}=require('./filter');
function sourceName(kind,value){
 let s=String(value??'').trim().toLowerCase();
 if(kind==='vk'){s=s.replace(/^(?:https?:\/\/)?(?:m\.)?vk\.com\//,'').replace(/^@/,'').replace(/\/$/,'');const n=/^(?:club|public|-)([1-9]\d{0,14})$/.exec(s);if(n)return 'club'+n[1];if(/^[a-z][a-z0-9_.]{1,63}$/.test(s)&&!/^id\d+$/.test(s))return s;}
 if(kind==='reddit'){s=s.replace(/^(?:https?:\/\/)?(?:www\.)?reddit\.com\/r\//,'').replace(/^\/?r\//,'').replace(/\/$/,'');if(/^[a-z0-9_]{2,21}$/.test(s)&&!['all','popular','random','randnsfw','mod','friends','announcements'].includes(s))return s;}
 throw Object.assign(Error('Укажите домен сообщества VK, отрицательный owner_id или конкретный subreddit.'),{status:400});
}
const date=n=>{const d=new Date(Number(n)*1000);return Number.isFinite(+d)?d.toISOString():'';};
function providers(env=process.env,request=fetch){
 let token=null;
 const ua=env.REDDIT_USER_AGENT||'PulseCollections/2.0';
 async function json(url,opts={},label='API'){
  let r;try{r=await request(url,{...opts,redirect:'error',signal:AbortSignal.timeout(8500)});if(!r.ok)throw Error();return await r.json();}catch{throw Error(`${label}: ${r&&!r.ok?'HTTP '+r.status:'нет ответа или неверный ответ'}.`);}
 }
 async function oauth(){
  if(token&&token.until>Date.now()+60000)return token.value;
  if(!['REDDIT_CLIENT_ID','REDDIT_CLIENT_SECRET','REDDIT_USERNAME','REDDIT_PASSWORD'].every(k=>env[k]))throw Error('Reddit: не настроены ключи OAuth script-app.');
  const j=await json('https://www.reddit.com/api/v1/access_token',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(env.REDDIT_CLIENT_ID+':'+env.REDDIT_CLIENT_SECRET).toString('base64'),'User-Agent':ua},body:new URLSearchParams({grant_type:'password',username:env.REDDIT_USERNAME,password:env.REDDIT_PASSWORD})},'Reddit OAuth');if(!j.access_token)throw Error('Reddit: OAuth-токен не выдан.');token={value:j.access_token,until:Date.now()+1000*Number(j.expires_in||0)};return token.value;
 }
 async function reddit(s,path){return json('https://oauth.reddit.com/r/'+encodeURIComponent(s)+'/'+path,{headers:{Authorization:'Bearer '+await oauth(),'User-Agent':ua}},'Reddit');}
 async function vk(method,args){if(!env.VK_SERVICE_TOKEN)throw Error('VK: сервисный ключ не настроен.');const j=await json('https://api.vk.com/method/'+method,{method:'POST',body:new URLSearchParams({...args,access_token:env.VK_SERVICE_TOKEN,v:'5.199'})},'VK');if(j.error||!j.response)throw Error(`VK: запрос отклонён (${Number(j.error?.error_code)||0}).`);return j.response;}
 async function verify(topic,kind,raw){
  const s=sourceName(kind,raw);let text,verified;
  if(kind==='reddit'){
   const g=(await reddit(s,'about')).data;if(!g||String(g.display_name).toLowerCase()!==s||g.over18||g.over_18||g.subreddit_type!=='public')throw Error('Reddit: открытое сообщество не подтверждено.');
   text=[g.title,g.public_description,g.description].filter(Boolean).join(' ').slice(0,10000);verified={kind,source:s,owner:s,label:'r/'+s};
  }else{
   const numeric=/^club(\d+)$/.exec(s);const data=await vk('groups.getById',{group_id:numeric?numeric[1]:s,fields:'description,activity,age_limits,screen_name'});const g=(data.groups||data)[0];
   if(!g||g.deactivated||g.is_closed!==0||!Number.isSafeInteger(g.id)||g.id<=0||(numeric?g.id!==Number(numeric[1]):String(g.screen_name).toLowerCase()!==s)||Number(g.age_limits)>=3)throw Error('VK: открытое сообщество не подтверждено.');
   text=[g.name,g.description,g.activity].filter(Boolean).join(' ').slice(0,10000);verified={kind,source:s,owner:-g.id,label:String(g.name||s)};
  }
  if(!hits(text,[topic.title,...topic.keys,...topic.tags]).length)throw Error('В описании сообщества нет подтверждения темы «'+topic.title+'».');return verified;
 }
 async function posts(src){
  const s=src.source;
  if(src.kind==='reddit'){
   const j=await reddit(s,'new?limit=100&raw_json=1');if(!Array.isArray(j.data?.children))throw Error('Reddit: нет списка постов.');return j.data.children.map(({data:p={}})=>{
    const sub=String(p.subreddit||'').toLowerCase(),body=String(p.selftext||''),parent=p.crosspost_parent_list?.[0],id=String(p.id||'');
    return {verifiedOrigin:sub===src.owner,uid:/^[a-z0-9]+$/i.test(id)?'reddit:'+id:'',title:String(p.title||''),body,tags:p.link_flair_text?[String(p.link_flair_text)]:[],source:src.label,sourceUrl:'https://www.reddit.com/r/'+s+'/',author:String(p.author||''),url:'https://www.reddit.com/r/'+s+'/comments/'+encodeURIComponent(id)+'/',externalUrl:p.is_self?'':safeUrl(p.url_overridden_by_dest||p.url),date:date(p.created_utc),image:safeUrl(p.preview?.images?.[0]?.source?.url?.replaceAll('&amp;','&')||(p.post_hint==='image'?p.url:'')),nsfw:!!(p.over_18||parent?.over_18),ad:!!(p.promoted||p.is_promoted||p.is_sponsored),removed:!!p.removed_by_category||['[removed]','[deleted]'].includes(body),repost:!!(p.crosspost_parent||parent),commentary:body.trim().length>=8,comments:Number(p.num_comments)||0};
   });
  }
  const data=await vk('wall.get',{owner_id:String(src.owner),filter:'owner',count:'100'});if(!Array.isArray(data.items))throw Error('VK: нет списка постов.');return data.items.map(p=>{
   const body=String(p.text||''),atts=p.attachments||[],photo=atts.find(a=>a.type==='photo')?.photo,link=atts.find(a=>a.type==='link')?.link;
   const marked=x=>x.marked_as_ads||x.ad_id,adult=x=>x.is_nsfw||x.nsfw||x.is_adult||x.content_restricted||x.donut?.is_donut||(x.attachments||[]).some(a=>a[a.type]?.is_adult||a[a.type]?.is_nsfw||Number(a[a.type]?.age_restriction)>=18);
   return {verifiedOrigin:p.owner_id===src.owner,uid:Number.isInteger(p.id)&&p.id>0?`vk:${p.owner_id}_${p.id}`:'',title:'',body,tags:[],source:src.label,sourceUrl:'https://vk.com/club'+Math.abs(src.owner),author:src.label,url:`https://vk.com/wall${p.owner_id}_${p.id}`,externalUrl:safeUrl(link?.url),date:date(p.date),image:safeUrl(photo?.sizes?.slice().sort((a,b)=>b.width-a.width)[0]?.url),ad:!!(marked(p)||p.copy_history?.some(marked)),nsfw:!!(adult(p)||p.copy_history?.some(adult)),removed:!!p.is_deleted,repost:!!p.copy_history?.length,commentary:body.trim().length>=8,comments:Number(p.comments?.count)||0};
  });
 }
 return {verify,posts};
}
module.exports={providers,sourceName};
