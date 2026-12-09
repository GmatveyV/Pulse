'use strict';
const {randomUUID}=require('node:crypto');
const {CONFIG,evaluate,identities,words,extract}=require('./filter');
const {migrate}=require('../migrations/001-collections');
const {providers,sourceName}=require('./providers');
const fail=(status,text)=>{throw Object.assign(Error(text),{status});};
function createCollections(db,{provider=providers(),now=Date.now,log=e=>console.info('[collections]',JSON.stringify(e))}={}){
 migrate(db);
 const topics=db.prepare('SELECT definition FROM collection_catalog ORDER BY rowid').all().map(x=>JSON.parse(x.definition));
 const topicMap=new Map(topics.map(t=>[t.id,t]));
 const cache=new Map(),snapshots=new Map(),versions=new Map(),journal=[];
 const audit=e=>{const row={at:new Date(now()).toISOString(),...e};log(row);journal.push(row);if(journal.length>1500)journal.shift();};
 const sql=s=>db.prepare(s), ids=u=>sql('SELECT interest FROM user_interests WHERE user_id=? ORDER BY rowid').all(u).map(r=>r.interest);
 const catalog=topics.map(({id,title,emoji,aliases})=>({id,title,emoji,aliases}));
 function assertTab(u,id){if(!sql('SELECT 1 FROM user_interests WHERE user_id=? AND interest=?').get(u,id))fail(404,'Подборка не найдена.');return topicMap.get(id);}
 function clear(u,affected=[]){versions.set(u,(versions.get(u)||0)+1);for(const k of snapshots.keys())if(k.startsWith(u+':'))snapshots.delete(k);for(const id of affected)for(const k of cache.keys())if(k.startsWith('cache:feed:'+id+':'))cache.delete(k);}
 function validate(input){if(!Array.isArray(input)||input.length>topics.length||input.some(id=>!topicMap.has(id)))fail(400,'Выберите темы из словаря.');return [...new Set(input)];}
 function set(u,input){const selected=validate(input),prev=ids(u);if(prev.length===selected.length&&prev.every(x=>selected.includes(x)))return;
  db.transaction(()=>{for(const id of prev)if(!selected.includes(id))sql('DELETE FROM user_interests WHERE user_id=? AND interest=?').run(u,id);
   for(const id of selected)if(!prev.includes(id)){sql('INSERT INTO user_interests(user_id,interest) VALUES(?,?)').run(u,id);for(const s of topicMap.get(id).sources)sql('INSERT INTO collection_sources(user_id,interest,kind,source,enabled,custom) VALUES(?,?,?,?,1,0)').run(u,id,s.kind,s.source);}
   sql('DELETE FROM collection_claims WHERE user_id=?').run(u);
  })();clear(u,[...new Set([...selected,...prev])]);
 }
 function tabs(u){return {catalog,interests:ids(u),tabs:sql('SELECT interest AS id, alias FROM user_interests WHERE user_id=? ORDER BY rowid').all(u).map(t=>({id:t.id,title:t.alias||topicMap.get(t.id).title,emoji:topicMap.get(t.id).emoji,sources:sql('SELECT id,kind,source,enabled,custom FROM collection_sources WHERE user_id=? AND interest=? ORDER BY id').all(u,t.id)}))};}
 function rename(u,id,title){assertTab(u,id);title=String(title??'').trim();if(title.length<2||title.length>40)fail(400,'Название: от 2 до 40 символов.');if(tabs(u).tabs.some(t=>t.id!==id&&t.title.toLowerCase()===title.toLowerCase()))fail(409,'Название уже используется.');sql('UPDATE user_interests SET alias=? WHERE user_id=? AND interest=?').run(title,u,id);}
 const sourceRow=(u,id)=>sql('SELECT * FROM collection_sources WHERE user_id=? AND id=?').get(u,id)||fail(404,'Источник не найден.');
 async function addSource(u,id,kind,value){const topic=assertTab(u,id),s=sourceName(kind,value);if(sql('SELECT 1 FROM collection_sources WHERE user_id=? AND interest=? AND kind=? AND source=?').get(u,id,kind,s))fail(409,'Источник уже добавлен.');
  const version=versions.get(u);await provider.verify(topic,kind,s);assertTab(u,id);if(versions.get(u)!==version)fail(409,'Настройки изменились. Повторите добавление.');
  if(sql('SELECT COUNT(*) AS n FROM collection_sources WHERE user_id=? AND interest=?').get(u,id).n>=12)fail(400,'В одной подборке допускается до 12 источников.');sql('INSERT INTO collection_sources(user_id,interest,kind,source,enabled,custom) VALUES(?,?,?,?,1,1)').run(u,id,kind,s);sourceChange(u,id);
 }
 function sourceChange(u,id){sql('DELETE FROM collection_claims WHERE user_id=? AND interest=?').run(u,id);clear(u,[id]);}
 async function toggle(u,sid,enabled){const s=sourceRow(u,sid),version=versions.get(u);if(typeof enabled!=='boolean')fail(400,'Ожидается enabled: true/false.');if(enabled)await provider.verify(assertTab(u,s.interest),s.kind,s.source);if(version!==versions.get(u))fail(409,'Настройки изменились. Повторите действие.');sourceRow(u,sid);sql('UPDATE collection_sources SET enabled=? WHERE id=? AND user_id=?').run(+enabled,sid,u);sourceChange(u,s.interest);}
 function remove(u,sid){const s=sourceRow(u,sid);sql('DELETE FROM collection_sources WHERE user_id=? AND id=?').run(u,sid);sourceChange(u,s.interest);}
 const order=(a,b)=>b.score-a.score||String(b.date).localeCompare(String(a.date))||a.uid.localeCompare(b.uid);
 // Connected components cover transitive duplicates (same id OR any canonical URL).
 function unique(rows,onDrop){
  const parent=rows.map((_,i)=>i),first=new Map(),groups=new Map();
  const root=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
  rows.forEach((p,i)=>{for(const k of p.identity){if(first.has(k))parent[root(i)]=root(first.get(k));else first.set(k,i);}});
  rows.forEach((p,i)=>{const r=root(i);if(!groups.has(r))groups.set(r,[]);groups.get(r).push(p);});
  return [...groups.values()].map(group=>{const best=group.reduce((a,b)=>order(a,b)<=0?a:b);group.forEach(p=>{if(p!==best)onDrop(p);});return {...best,identity:[...new Set(group.flatMap(p=>p.identity))]};});
 }
 async function batch(topic,s,refresh){const key=`cache:feed:${topic.id}:${s.kind}:${s.source}`,old=cache.get(key);if(old&&(old.pending||(!refresh&&old.until>now())))return old.pending||old.items;
  const slot={};cache.set(key,slot);if(cache.size>1200)cache.delete(cache.keys().next().value);
  slot.pending=(async()=>{const verified=await provider.verify(topic,s.kind,s.source);const rows=await provider.posts(verified),kept=[];
   for(const post of rows){const d=evaluate(topic,post,post.verifiedOrigin===true,now());audit({stage:'filter',topic:topic.id,source:s.kind+':'+s.source,post:post.uid,...d});if(d.accepted){const identity=identities(post);kept.push({...post,key:identity[0],identity,score:d.score,keys:d.keys,channel:s.kind+':'+s.source,terms:words(post.title+' '+post.body)});}}
   const items=unique(kept,p=>audit({stage:'dedup',topic:topic.id,source:p.channel,post:p.uid,keys:p.keys,score:p.score,accepted:false,reason:'Дубликат в источнике'})).sort(order);slot.items=items;slot.until=now()+CONFIG.ttl;return items;
  })();try{return await slot.pending;}catch(e){if(cache.get(key)===slot)cache.delete(key);throw e;}finally{slot.pending=null;}
 }
 function adjusted(post,hidden){let penalty=0;for(const h of hidden){if(post.identity.some(k=>h.identity.includes(k)))return {reason:'Скрыто пользователем'};const common=post.terms.filter(w=>h.terms.includes(w)).length,union=new Set([...h.terms,...post.terms]).size,overlap=common/(union||1);if(overlap>=.72&&common>=3)return {reason:'Похоже на скрытую карточку'};const shared=post.keys.filter(k=>h.keys.includes(k)).length;if(shared||h.channel===post.channel)penalty+=.06*(shared?1:0)+.05*(h.channel===post.channel?1:0)+.12*overlap;}
  return {score:Math.max(0,post.score-Math.min(.38,penalty))};}
 function take(u,id,items){const hidden=sql('SELECT features FROM collection_hidden WHERE user_id=?').all(u).map(x=>JSON.parse(x.features));const result=[],seen=new Set();
  const claims=sql('SELECT interest,post_key FROM collection_claims WHERE user_id=? AND identity=?');const save=sql('INSERT OR IGNORE INTO collection_claims(user_id,identity,interest,post_key) VALUES(?,?,?,?)');
  db.transaction(()=>{const ranked=unique(items,p=>audit({stage:'dedup',user:u,topic:id,source:p.channel,post:p.uid,keys:p.keys,score:p.score,accepted:false,reason:'Дубликат между источниками'})).map(p=>({...p,...adjusted(p,hidden)})).sort(order);
   for(const p of ranked){const other=p.identity.some(k=>{const c=claims.get(u,k);return c&&c.interest!==id;});const reason=p.reason||(other?'Уже в другой вкладке':p.identity.some(k=>seen.has(k))?'Дубликат ссылки/id':'Выдан');const accepted=reason==='Выдан';audit({stage:'rank',user:u,topic:id,source:p.channel,post:p.uid,keys:p.keys,score:p.score,accepted,reason});if(!accepted)continue;
    p.identity.forEach(k=>{seen.add(k);save.run(u,k,id,p.key);});result.push(p);
   }
  })();return result;}
 function pageOf(snap,page){const start=page*CONFIG.pageSize;return {items:snap.items.slice(start,start+CONFIG.pageSize).map(({key,title,body,tags,url,externalUrl,date,image,source,sourceUrl,author,comments,score})=>({key,title,body,tags,url,externalUrl,date,image,source,sourceUrl,author,comments,score})),page,total:snap.items.length,hasMore:start+CONFIG.pageSize<snap.items.length,snapshot:snap.token,warning:snap.warning};}
 async function posts(u,id,{page=0,snapshot='',refresh=false}={}){
  const topic=assertTab(u,id),key=u+':'+id,prev=snapshots.get(key+':'+snapshot);if(!Number.isSafeInteger(page)||page<0||page>1000)fail(400,'Неверная страница.');
  if(page){if(!prev||prev.token!==snapshot||prev.until<=now())fail(409,'Выдача изменилась. Обновите подборку.');return pageOf(prev,page);}
  const rev=versions.get(u),sources=sql('SELECT * FROM collection_sources WHERE user_id=? AND interest=? AND enabled=1 ORDER BY id').all(u,id);
  const results=await Promise.allSettled(sources.map(s=>batch(topic,s,refresh)));assertTab(u,id);if(rev!==versions.get(u))fail(409,'Темы или источники изменились. Обновите подборку.');
  const warnings=[],items=[];results.forEach((r,i)=>{if(r.status==='fulfilled')items.push(...r.value);else warnings.push(`${sources[i].kind}/${sources[i].source}: ${r.reason.message}`);});if(!sources.length)warnings.push('Все источники отключены.');
  const snap={items:take(u,id,items),token:randomUUID(),until:now()+CONFIG.ttl,warning:warnings.join(' · ')};for(const [k,v] of snapshots)if(v.until<=now())snapshots.delete(k);snapshots.set(key+':'+snap.token,snap);if(snapshots.size>1000)snapshots.delete(snapshots.keys().next().value);return pageOf(snap,0);
 }
 function hide(u,id,key,token){assertTab(u,id);const snap=snapshots.get(u+':'+id+':'+token),p=snap?.token===token&&snap.until>now()&&snap.items.find(p=>p.key===key);if(!p)fail(409,'Карточка устарела. Обновите подборку.');const {identity,channel,keys,terms}=p;sql('INSERT OR REPLACE INTO collection_hidden VALUES(?,?,?,?)').run(u,key,id,JSON.stringify({identity,channel,keys,terms}));clear(u);}
 function profilePicks(u,submitted,oldBio,newBio){const picks=submitted===undefined?ids(u):validate(submitted);const before=extract(oldBio,topics);return [...new Set([...picks,...(oldBio===newBio?[]:extract(newBio,topics).filter(t=>!before.includes(t)))])];}
 return {ids,validate,catalog,tabs,set,profilePicks,rename,addSource,toggle,remove,posts,hide,assertTab,fromBio:text=>extract(text,topics),debug:()=>({threshold:CONFIG.threshold,ttlMinutes:CONFIG.ttl/60000,cacheKeys:[...cache.keys()],events:journal.slice()})};
}
module.exports={createCollections};
