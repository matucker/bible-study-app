import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { prisma } from '../db/prisma.js';
import { requireLogin } from '../middleware/auth.js';
import { toOsis } from '../services/referenceParser.js';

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
  return {userId,tags:{hasEvery:['personal-commentary',MANAGED,sourceTag(id)]}};
}
function validatedRefs(refs){
  if(!Array.isArray(refs)||refs.length>20)throw Error('At most 20 scripture references');
  const seen=new Set(), result=[];
  for(const ref of refs){
    if(typeof ref!=='string'||!/^([1-3] )?[A-Za-z]+(?: [A-Za-z]+)* [1-9]\d{0,2}(?::[1-9]\d{0,2}(?:-[1-9]\d{0,2})?)?$/.test(ref))throw Error('Invalid reference: '+String(ref));
    const osis=toOsis(ref);
    if(!osis||osis.includes(','))throw Error('Invalid scripture reference: '+ref);
    // The parser can recover a valid prefix from some invalid ranges.
    // Verify that both requested endpoints survive normalization.
    const requested=ref.match(/ (\d+)(?::(\d+)(?:-(\d+))?)?$/);
    const endpoints=osis.split('-').map(point=>point.split('.').slice(-2).map(Number));
    const first=endpoints[0],last=endpoints[endpoints.length-1];
    const chapter=Number(requested[1]),verse=requested[2]&&Number(requested[2]);
    const end=requested[3]&&Number(requested[3]);
    if(first[0]!==chapter||last[0]!==chapter||
      (verse&&(first[1]!==verse||last[1]!== (end||verse))))
      throw Error('Invalid scripture reference: '+ref);
    if(seen.has(osis))continue;
    seen.add(osis);result.push(ref);
  }
  return result;
}
notesPublicationRouter.post('/preview',async(req,res,next)=>{
  try{
    sweep();
    if(pending.size>=8)return res.status(503).json({error:'Too many pending publications'});
    const ticket=req.body?.ticket;
    if(typeof ticket!=='string'||!/^[a-f0-9]{64}$/.test(ticket))return res.status(400).json({error:'Invalid ticket'});
    const reply=await fetch('http://127.0.0.1:8872/publication-consume',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json','Origin':'http://127.0.0.1:8872',
        'X-Notes-Write':'1','X-Notes-Publication':'1'},body:JSON.stringify({ticket})});
    if(!reply.ok)return res.status(400).json({error:'Transfer expired or unavailable. Start again in Notes.'});
    const data=await reply.json();
    if(!/^[a-f0-9]{32}$/.test(data.id)||typeof data.title!=='string'||data.title.length>160||
      typeof data.body!=='string'||Buffer.byteLength(data.body)>512000||
      typeof data.preview!=='string'||Buffer.byteLength(data.preview)>256000)
      return res.status(400).json({error:'Invalid source note'});
    let refs=[],invalid=null;
    try{refs=validatedRefs(data.refs);}catch(error){invalid=error.message;}
    const existing=await prisma.note.findMany({where:whereSource(req.user.id,data.id),
      select:{id:true,reference:true,title:true,updatedAt:true}});
    const approval=randomBytes(32).toString('hex');
    pending.set(approval,{userId:req.user.id,expires:Date.now()+TTL,data,refs,invalid,existing});
    res.json({approval,title:data.title,refs:data.refs,preview:data.preview,invalid,
      existing:existing.map(({reference,title})=>({reference,title}))});
  }catch(error){next(error);}
});
notesPublicationRouter.post('/apply',async(req,res,next)=>{
  const approval=req.body?.approval, action=req.body?.action;
  sweep();
  const p=pending.get(approval);
  if(!p||p.userId!==req.user.id)return res.status(400).json({error:'Approval expired. Start again in Notes.'});
  if(active.has(approval))return res.status(409).json({error:'Publication already running'});
  if(!['publish','unpublish'].includes(action))return res.status(400).json({error:'Invalid action'});
  if(action==='publish'&&(p.invalid||!p.refs.length))return res.status(400).json({error:p.invalid||'Choose at least one scripture reference in Notes'});
  active.add(approval);
  try{
    const result=await prisma.$transaction(async(tx)=>{
      const where=whereSource(req.user.id,p.data.id);
      const existing=await tx.note.findMany({where});
      const snapshot=rows=>rows.map(r=>r.id+':'+new Date(r.updatedAt).toISOString()).sort().join('|');
      if(snapshot(existing)!==snapshot(p.existing))throw Object.assign(Error('Published entries changed. Start again in Notes.'),{status:409});
      if(action==='unpublish'){
        const result=await tx.note.deleteMany({where});
        return {removed:result.count,published:0};
      }
      const byRef=new Map();
      for(const item of existing){
        if(byRef.has(item.reference))throw Object.assign(Error('Duplicate published entries; review before updating'),{status:409});
        byRef.set(item.reference,item);
      }
      for(const reference of p.refs){
        const fields={title:p.data.title,reference,module:'NASB1995',body:p.data.body,
          tags:['personal-commentary',MANAGED,sourceTag(p.data.id)]};
        const previous=byRef.get(reference);
        if(previous)await tx.note.update({where:{id:previous.id},data:fields});
        else await tx.note.create({data:{userId:req.user.id,...fields}});
      }
      const removed=await tx.note.deleteMany({where:{...where,reference:{notIn:p.refs}}});
      return {published:p.refs.length,removed:removed.count};
    },{isolationLevel:'Serializable'});
    pending.delete(approval);
    res.json(result);
  }catch(error){
    if(error.code==='P2034')return res.status(409).json({error:'Concurrent update; start again in Notes'});
    next(error);
  }finally{active.delete(approval);}
});
