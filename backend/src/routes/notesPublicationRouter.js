import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { prisma } from '../db/prisma.js';
import { requireLogin } from '../middleware/auth.js';
import { getMarkdownScripture } from '../services/markdownScripture.js';
import { parseExplicitScripture, splitOsisSequence } from '../services/referenceParser.js';

export const notesPublicationRouter = Router();
const MANAGED = 'tucker-notes-published';
const pending = new Map();
const active = new Set();
const TTL = 10 * 60 * 1000;

notesPublicationRouter.use(requireLogin);
notesPublicationRouter.use((req,res,next)=>{
  const origin = req.get('origin');
  if (req.method !== 'POST' || req.get('X-Notes-Publish') !== '1' ||
      origin !== req.protocol + '://' + req.get('host') || !req.is('application/json')) {
    return res.status(403).json({error:'Same-origin publication request required'});
  }
  res.set('Cache-Control','no-store');
  next();
});

function sweep(){
  for(const [id,p] of pending)if(p.expires<=Date.now()&&!active.has(id))pending.delete(id);
}
function sourceTag(id){return 'tucker-note-'+id;}
function whereSource(userId,id){
  return {userId,tags:{hasEvery:[MANAGED,sourceTag(id)]}};
}
function addManualReferences(refs, references){
  if(!Array.isArray(refs)||refs.length>100)throw Error('At most 100 scripture references');

  for(const ref of refs){
    if(typeof ref!=='string'||ref.length>100)throw Error('Invalid reference');
    const osis=parseExplicitScripture(ref);
    if(!osis)throw Error('Invalid scripture reference: '+ref);
    for(const item of splitOsisSequence(osis))references.set(item,ref);
  }
}
notesPublicationRouter.post('/preview',async(req,res,next)=>{
  try{
    sweep();
    if(pending.size>=8)return res.status(503).json({error:'Too many pending transfers'});
    const ticket=req.body?.ticket;
    if(typeof ticket!=='string'||!/^[a-f0-9]{64}$/.test(ticket))return res.status(400).json({error:'Invalid ticket'});
    const reply=await fetch('http://127.0.0.1:8872/publication-consume',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json','Origin':'http://127.0.0.1:8872',
        'X-Notes-Write':'1','X-Notes-Publication':'1'},body:JSON.stringify({ticket})});
    if(!reply.ok)return res.status(400).json({error:'Transfer expired or unavailable. Start again in Notes.'});
    const data=await reply.json();
    if(!/^[a-f0-9]{32}$/.test(data.id)||typeof data.title!=='string'||data.title.length>160||
      (data.date!=null && typeof data.date!=='string')||
      typeof data.preview!=='string'||Buffer.byteLength(data.preview)>256000)
      return res.status(400).json({error:'Invalid source note'});
    // Both versions of the LAN bridge carry the unrendered body in preview.
    const { references, invalid: invalidScriptureTags } = getMarkdownScripture(data.title + '\n\n' + data.preview, true);
    let invalid=null;
    try { addManualReferences(data.refs, references); } catch(error) { invalid=error.message; }
    const existing=await prisma.note.findMany({where:whereSource(req.user.id,data.id),
      select:{id:true,reference:true,title:true,updatedAt:true}});
    // Preserve legacy commentary rows and their passage anchors on updates.
    const refs=[...new Set([...references.values(), ...existing.map(n=>n.reference).filter(Boolean)])];
    const approval=randomBytes(32).toString('hex');
    pending.set(approval,{userId:req.user.id,expires:Date.now()+TTL,data,references,invalid,existing});
    res.json({approval,title:data.title,refs,date:data.date,invalidScriptureTags,preview:data.preview,invalid,
      existing:existing.map(({reference,title})=>({reference,title}))});
  }catch(error){next(error);}
});
notesPublicationRouter.post('/apply',async(req,res,next)=>{
  const approval=req.body?.approval, action=req.body?.action;
  sweep();
  const p=pending.get(approval);
  if(!p||p.userId!==req.user.id)return res.status(400).json({error:'Approval expired. Start again in Notes.'});
  if(active.has(approval))return res.status(409).json({error:'Transfer already running'});
  if(!['publish','unpublish'].includes(action))return res.status(400).json({error:'Invalid action'});
  if(action==='publish'&&p.invalid)return res.status(400).json({error:p.invalid});
  active.add(approval);
  try{
    const result=await prisma.$transaction(async(tx)=>{
      const where=whereSource(req.user.id,p.data.id);
      const existing=await tx.note.findMany({where,select:{id:true,updatedAt:true,tags:true}});
      const snapshot=rows=>rows.map(r=>r.id+':'+new Date(r.updatedAt).toISOString()).sort().join('|');
      if(snapshot(existing)!==snapshot(p.existing))throw Object.assign(Error('ScriptKata notes changed. Start again in Notes.'),{status:409});
      if(action==='unpublish'){
        const result=await tx.note.deleteMany({where});
        return {removed:result.count,published:0};
      }
      const imported=existing.filter(n=>n.tags.includes('tucker-markdown'));
      if(imported.length>1)throw Object.assign(Error('Duplicate source notes'),{status:409});
      const tags=[MANAGED,sourceTag(p.data.id),'tucker-markdown'];
      if(p.data.date)tags.push('tucker-date:'+p.data.date);
      for(const [osis,label] of p.references)tags.push('tucker-ref:'+osis+':'+label);
      const fields={title:p.data.title,body:p.data.preview,tags};
      if(imported.length)await tx.note.update({where:{id:imported[0].id},data:fields});
      else await tx.note.create({data:{userId:req.user.id,...fields}});
      return {published:1,removed:0};
    },{isolationLevel:'Serializable'});
    pending.delete(approval);
    res.json(result);
  }catch(error){
    if(error.code==='P2034')return res.status(409).json({error:'Concurrent update; start again in Notes'});
    next(error);
  }finally{active.delete(approval);}
});
