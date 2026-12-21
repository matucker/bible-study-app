import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { syncDb as prisma } from '../db/prisma.js';
import { requireLogin } from '../middleware/auth.js';
import { assertManaged, conflict, inspectSource, linkSource, whereSource, writeSource } from '../services/tuckerSync.js';

export const notesPublicationRouter = Router();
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

function requestSource(action, payload) {
  return fetch('http://127.0.0.1:8872/publication-' + action, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8872',
      'X-Notes-Write': '1', 'X-Notes-Publication': '1' },
    body: JSON.stringify(payload),
  });
}

function wakeNotes() {
  if(process.env.TUCKER_SYNC_SOCKET) {
    // Best effort wake-up. Startup and periodic reconciliation cover a missed notification.
    fetch('http://127.0.0.1:8872/sync-retry',{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(3000),headers:{Origin:'http://127.0.0.1:8872',
        'Content-Type':'application/json','X-Notes-Write':'1'},body:'{}'}).catch(()=>{});
  }
}

// Allow an owner to unlink even if the LAN file is unavailable or in trash.
notesPublicationRouter.post('/links', async (req, res, next) => {
  try {
    const links = await prisma.tuckerNoteLink.findMany({
      where: { userId: req.user.id },
      select: { id: true, version: true, path: true, trashed: true,
        notes: { where: { userId: req.user.id }, take: 1, select: { title: true } } },
    });
    res.json(links);
  } catch (error) { next(error); }
});

notesPublicationRouter.post('/unlink', async (req, res, next) => {
  try {
    const { id, version } = req.body ?? {};
    if (typeof id !== 'string' || typeof version !== 'string') throw conflict();
    await prisma.$transaction(async tx => {
      const link = await tx.tuckerNoteLink.findFirst({
        where: { id, version, userId: req.user.id },
        include: { notes: { select: { tags: true, userId: true } } },
      });
      if (!link || link.notes.some(n => n.userId !== req.user.id)) throw conflict();
      assertManaged(link.notes, link.sourceId);
      await tx.note.deleteMany({ where: { ...whereSource(req.user.id, link.sourceId), tuckerLinkId: id } });
      await tx.tuckerNoteLink.delete({ where: { id, version } });
    }, { isolationLevel: 'Serializable' });
    wakeNotes();
    res.json({ ok: true });
  } catch (error) { next(error); }
});

function sweep(){
  for(const [id,p] of pending)if(p.expires<=Date.now()&&!active.has(id))pending.delete(id);
}
notesPublicationRouter.post('/preview',async(req,res,next)=>{
  try{
    sweep();
    if(pending.size>=8)return res.status(503).json({error:'Too many pending transfers'});
    const ticket=req.body?.ticket;
    if(typeof ticket!=='string'||!/^[a-f0-9]{64}$/.test(ticket))return res.status(400).json({error:'Invalid ticket'});
    const reply=await requestSource('consume', {ticket});
    if(!reply.ok)return res.status(400).json({error:'Transfer expired or unavailable. Start again in Notes.'});
    const data=await reply.json();
    const { references, detectedRefs, invalidScriptureTags, invalid } = inspectSource(data);
    const existing=await prisma.note.findMany({where:whereSource(req.user.id,data.id),
      select:{id:true,reference:true,title:true,updatedAt:true,tuckerLink:{select:{version:true}}}});
    // Preserve legacy commentary rows and their passage anchors on updates.
    const refs=[...new Set([...references.values(), ...existing.map(n=>n.reference).filter(Boolean)])];
    const approval=randomBytes(32).toString('hex');
    pending.set(approval,{userId:req.user.id,expires:Date.now()+TTL,data,references,invalid,existing});
    res.json({approval,title:data.title,refs,detectedRefs,manualRefs:data.refs,date:data.date,invalidScriptureTags,preview:data.preview,invalid,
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
    // Older LAN releases omit revision and path. A current preview must still
    // describe the active source when the owner confirms it.
    const { id, path, revision } = p.data;
    if (action === 'publish' && revision) {
      const check = await requestSource('check', { id, path, revision });
      if (!check.ok) return res.status(409).json({error:'Source changed or unavailable. Reopen the note in Tucker Network Notes.'});
    }
    const result=await prisma.$transaction(async(tx)=>{
      const where=whereSource(req.user.id,p.data.id);
      const existing=await tx.note.findMany({where,select:{id:true,updatedAt:true,tags:true,tuckerLinkId:true,tuckerLink:{select:{version:true}}}});
      const snapshot=rows=>rows.map(r=>r.id+':'+new Date(r.updatedAt).toISOString()+':'+(r.tuckerLink?.version||'')).sort().join('|');
      if(snapshot(existing)!==snapshot(p.existing))throw conflict();
      if(action==='unpublish'){
        assertManaged(existing, p.data.id);
        const result=await tx.note.deleteMany({where});
        await tx.tuckerNoteLink.deleteMany({where:{userId:req.user.id,sourceId:p.data.id}});
        return {removed:result.count,published:0};
      }
      const link=await linkSource(tx,req.user.id,p.data.id,existing);
      await writeSource(tx,link,existing,p.data,p.references);
      return {published:1,removed:0};
    },{isolationLevel:'Serializable'});
    pending.delete(approval);
    wakeNotes();
    res.json(result);
  }catch(error){
    if(error.code==='P2034')return res.status(409).json({error:'Concurrent update; start again in Notes'});
    next(error);
  }finally{active.delete(approval);}
});
