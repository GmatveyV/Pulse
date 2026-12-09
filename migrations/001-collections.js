'use strict';
const catalog=require('../collections/catalog');
const {normalize,extract}=require('../collections/filter');
const {sourceName}=require('../collections/providers');
const identify=s=>catalog.find(t=>[t.id,t.title,...t.aliases].some(x=>normalize(x)===normalize(s)))?.id;
function migrate(db){db.transaction(()=>{
 db.exec(`CREATE TABLE IF NOT EXISTS collection_migrations(version INTEGER PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS collection_catalog(id TEXT PRIMARY KEY, definition TEXT NOT NULL);`);
 const seed=db.prepare('INSERT INTO collection_catalog VALUES(?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition');for(const t of catalog)seed.run(t.id,JSON.stringify(t));
 if(db.prepare('SELECT 1 FROM collection_migrations WHERE version=1').get())return;
 db.exec(`ALTER TABLE user_interests RENAME TO user_interests_v1;
 CREATE TABLE user_interests(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, interest TEXT NOT NULL REFERENCES collection_catalog(id), alias TEXT, PRIMARY KEY(user_id,interest));
 CREATE TABLE collection_sources(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,interest TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('vk','reddit')),source TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),custom INTEGER NOT NULL,UNIQUE(user_id,interest,kind,source), FOREIGN KEY(user_id,interest) REFERENCES user_interests(user_id,interest) ON DELETE CASCADE);
 CREATE TABLE collection_claims(user_id INTEGER NOT NULL,identity TEXT NOT NULL,interest TEXT NOT NULL,post_key TEXT NOT NULL,PRIMARY KEY(user_id,identity), FOREIGN KEY(user_id,interest) REFERENCES user_interests(user_id,interest) ON DELETE CASCADE);
 CREATE TABLE collection_hidden(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,post_key TEXT NOT NULL,interest TEXT NOT NULL,features TEXT NOT NULL,PRIMARY KEY(user_id,post_key));`);
 const add=db.prepare('INSERT OR IGNORE INTO user_interests(user_id,interest) VALUES(?,?)');const source=db.prepare('INSERT OR IGNORE INTO collection_sources(user_id,interest,kind,source,enabled,custom) VALUES(?,?,?,?,?,?)');
 for(const u of db.prepare('SELECT id,bio FROM users').all()){
  const ids=new Set([...db.prepare('SELECT interest FROM user_interests_v1 WHERE user_id=?').all(u.id).map(r=>identify(r.interest)),...extract(u.bio,catalog)].filter(Boolean));
  for(const id of ids){add.run(u.id,id);for(const s of catalog.find(t=>t.id===id).sources)source.run(u.id,id,s.kind,s.source,1,0);}
  for(const tab of db.prepare('SELECT * FROM feed_tabs WHERE user_id=? ORDER BY id').all(u.id)){
   const old=db.prepare('SELECT kind,source FROM feed_sources WHERE tab_id=?').all(tab.id);let id=identify(tab.title);
   if(!id){const candidates=[...ids].filter(k=>catalog.find(t=>t.id===k).sources.some(s=>old.some(o=>o.kind===s.kind&&normalize(o.source)===s.source)));if(candidates.length===1){id=candidates[0];db.prepare('UPDATE user_interests SET alias=? WHERE user_id=? AND interest=?').run(tab.title,u.id,id);}}
   if(!ids.has(id))continue;for(const s of old){try{const normalized=sourceName(s.kind,s.source);source.run(u.id,id,s.kind,normalized,0,1);}catch{/* Unsupported personal walls and aggregate feeds remain only in legacy tables. */}}
  }
 }
 for(const r of db.prepare('SELECT group_id,interest FROM group_interests').all()){const id=identify(r.interest);if(id&&id!==r.interest){db.prepare('INSERT OR IGNORE INTO group_interests VALUES(?,?)').run(r.group_id,id);db.prepare('DELETE FROM group_interests WHERE group_id=? AND interest=?').run(r.group_id,r.interest);}}
 db.prepare('INSERT INTO collection_migrations VALUES(1)').run();
 })();}
module.exports={migrate,identify};
