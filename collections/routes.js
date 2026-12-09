'use strict';
function register(app,auth,feed,env=process.env){
 const route=(method,path,fn)=>app[method](path,auth,async(req,res)=>{try{res.json(await fn(req.session.userId,req));}catch(e){res.status(e.status||502).json({error:e.status||!e.code?e.message:'Ошибка хранилища подборок.'});}});
 route('get','/api/feed',u=>feed.tabs(u));
 route('put','/api/feed/interests',(u,r)=>{feed.set(u,r.body.interests);return feed.tabs(u);});
 route('post','/api/feed/tabs',(u,r)=>{const id=r.body.interest;feed.set(u,[...new Set([...feed.ids(u),id])]);return {id};});
 route('put','/api/feed/tabs/:id',(u,r)=>{feed.rename(u,r.params.id,r.body.title);return {ok:true};});
 route('delete','/api/feed/tabs/:id',(u,r)=>{feed.assertTab(u,r.params.id);feed.set(u,feed.ids(u).filter(x=>x!==r.params.id));return feed.tabs(u);});
 route('post','/api/feed/tabs/:id/sources',async(u,r)=>{await feed.addSource(u,r.params.id,r.body.kind,r.body.source);return {ok:true};});
 route('put','/api/feed/sources/:id',async(u,r)=>{await feed.toggle(u,Number(r.params.id),r.body.enabled);return {ok:true};});
 route('delete','/api/feed/sources/:id',(u,r)=>{feed.remove(u,Number(r.params.id));return {ok:true};});
 route('get','/api/feed/tabs/:id/posts',(u,r)=>feed.posts(u,r.params.id,{page:Number(r.query.page||0),snapshot:r.query.snapshot||'',refresh:r.query.refresh==='1'}));
 route('post','/api/feed/tabs/:id/hide',(u,r)=>{feed.hide(u,r.params.id,r.body.key,r.body.snapshot);return {ok:true};});
 route('get','/api/feed/debug',(u)=>{const admins=String(env.FEED_ADMIN_IDS||'').split(',').map(s=>s.trim()).filter(s=>/^[1-9]\d*$/.test(s));if(!admins.includes(String(u)))throw Object.assign(Error('Только для администратора подборок.'),{status:403});return feed.debug();});
}
module.exports={register};
