'use strict';
const crypto=require('node:crypto');
const CONFIG=Object.freeze({threshold:.60,ttl:20*60_000,pageSize:20,relevance:.70,recency:.30});
const normalize=s=>String(s??'').normalize('NFKC').toLowerCase().replaceAll('ё','е');
const regexes=new Map();
function matches(text,term){
 if(!regexes.has(term)){const pattern=normalize(term).split(/\s+/).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\\\*/g,'[\\p{L}\\p{N}]*')).join('\\s+');regexes.set(term,new RegExp('(?<![\\p{L}\\p{N}_])'+pattern+'(?![\\p{L}\\p{N}_])','u'));}
 return regexes.get(term).test(text);
}
const hits=(text,vocab)=>vocab.filter(k=>matches(normalize(text),k));
const extract=(txt,topics)=>topics.filter(t=>hits(txt,[t.title,...t.aliases,...t.keys]).length).map(t=>t.id);
const STOP=['реклам*','розыгрыш*','промокод*','покупай*','спонсорский пост','партнерский материал','выиграй*','advertisement','sponsored','promo code','giveaway','sweepstakes','affiliate link','nsfw','18+','порнограф*','porn','explicit content'];
function safeUrl(s){try{const u=new URL(String(s));return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';}catch{return '';}}
function canonical(s){const url=safeUrl(s);if(!url)return '';const u=new URL(url);u.hash='';u.hostname=u.hostname.replace(/^www\./,'');for(const k of [...u.searchParams.keys()])if(/^(utm_|fbclid$|gclid$|ref_src$)/i.test(k))u.searchParams.delete(k);u.searchParams.sort();return u.href.replace(/^http:/,'https:').replace(/\/$/,'');}
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
const identities=p=>[...new Set([p.uid,canonical(p.url),canonical(p.externalUrl)].filter(Boolean).map(digest))];
const words=text=>[...new Set(normalize(text).match(/[\p{L}\p{N}]{3,}/gu)||[])].slice(0,100);
function evaluate(topic,p,sourceOK,now=Date.now()){
 const visible=s=>String(s||'').replace(/https?:\/\/\S+|#[\p{L}\p{N}_]+/gu,' ');
 const title=hits(visible(p.title),topic.keys),body=hits(visible(p.body),topic.keys),tags=(p.tags||[]).filter(tag=>topic.tags.some(t=>normalize(t)===normalize(tag))),keys=[...new Set([...title,...body,...tags])];
 const text=[p.title,p.body,...(p.tags||[])].join(' '),minus=hits(text,[...STOP,...topic.minus]);
 const relevance=Math.min(1,(title.length ? .80 : body.length ? .65 : tags.length ? .70 : 0)+.05*Math.max(0,keys.length-1));
 const age=Math.max(0,now-Date.parse(p.date)),freshness=Number.isFinite(age)?Math.exp(-age/(7*86400000)):0;
 const score=Number((CONFIG.relevance*relevance+CONFIG.recency*freshness).toFixed(5));
 const reason=!sourceOK?'Источник не подтверждён':p.nsfw?'NSFW':p.ad?'Реклама':p.repost&&!p.commentary?'Репост без комментария':p.removed?'Удалено':minus.length?'Минус-слова':!/[\p{L}\p{N}]{2}/u.test((p.title+' '+p.body).replace(/https?:\/\/\S+|#[\p{L}\p{N}_]+/gu,''))?'Нет содержательного текста':!p.uid||!safeUrl(p.url)?'Нет идентификатора':!keys.length?'Нет словарного признака':relevance<CONFIG.threshold?'Ниже порога':'Допущен';
 return {accepted:reason==='Допущен',reason,keys,minus,relevance,score};
}
module.exports={CONFIG,normalize,hits,extract,safeUrl,canonical,identities,words,evaluate,digest};
