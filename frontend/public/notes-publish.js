(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  $('return-notes').onclick=()=>history.back();
  let approval='';
  const status=message=>$('status').textContent=message;
  async function post(action,payload){
    const response=await fetch('/api/notes-publication/'+action,{method:'POST',credentials:'same-origin',
      cache:'no-store',headers:{'Content-Type':'application/json','X-Notes-Publish':'1'},body:JSON.stringify(payload)});
    if(response.status===401)throw Error('Sign in to Scriptorium, then start publication again from Notes.');
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Publication request failed');
    return result;
  }
  async function load(){
    const ticket=location.hash.slice(1);
    history.replaceState(null,'',location.pathname);
    if(!/^[a-f0-9]{64}$/.test(ticket)){status('Start publication from Tucker Network Notes.');return;}
    try{
      const result=await post('preview',{ticket});
      approval=result.approval;
      $('title').textContent=result.title;
      $('references').textContent='References: '+(result.refs.join('; ')||'None');
      $('existing').textContent='Previously published: '+(result.existing.map(x=>x.reference).join('; ')||'None');
      $('preview').textContent=result.preview;
      $('review').hidden=false;
      $('publish').disabled=!!result.invalid||!result.refs.length;
      $('unpublish').disabled=!result.existing.length;
      const warnings = result.invalidScriptureTags?.length
        ? ' Unrecognized Scripture tags will stay in the source note: ' + result.invalidScriptureTags.join(', ')
        : '';
      status(result.invalid || 'Review this note before publishing.' + warnings);
    }catch(error){status(error.message);}
  }
  async function apply(action){
    if(!approval)return;
    if(!confirm(action==='unpublish'?'Remove this note’s published commentary only? The Markdown original is retained.':'Publish or update this note in your private commentary?'))return;
    const oldPublish=$('publish').disabled,oldUnpublish=$('unpublish').disabled;
    $('publish').disabled=$('unpublish').disabled=true;
    try{
      const result=await post('apply',{approval,action});
      approval='';$('review').hidden=true;
      status(action==='publish'?'Published '+result.published+' passage entry/entries. Removed '+result.removed+' obsolete entries.':'Unpublished '+result.removed+' entry/entries. Original note retained.');
    }catch(error){status(error.message);$('publish').disabled=oldPublish;$('unpublish').disabled=oldUnpublish;}
  }
  $('publish').onclick=()=>apply('publish');$('unpublish').onclick=()=>apply('unpublish');load();
})();
