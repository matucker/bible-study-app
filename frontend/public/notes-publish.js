(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  $('return-notes').onclick=()=>history.back();
  let approval='';
  const status=message=>$('status').textContent=message;
  async function post(action,payload){
    const response=await fetch('/api/notes-publication/'+action,{method:'POST',credentials:'same-origin',
      cache:'no-store',headers:{'Content-Type':'application/json','X-Notes-Publish':'1'},body:JSON.stringify(payload)});
    if(response.status===401)throw Error('Sign in to ScriptKata, then start the transfer again from Notes.');
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Transfer failed');
    return result;
  }
  async function load(){
    const ticket=location.hash.slice(1);
    history.replaceState(null,'',location.pathname);
    if(!/^[a-f0-9]{64}$/.test(ticket)){status('Start the transfer from Tucker Network Notes.');return;}
    try{
      const result=await post('preview',{ticket});
      approval=result.approval;
      $('title').textContent=result.title;
      $('references').textContent=result.refs.length ? result.refs.join('; ') : 'General note';
      $('existing').textContent=result.date || '';
      $('preview').textContent=result.preview;
      $('review').hidden=false;
      $('publish').textContent=result.existing.length ? 'Update in ScriptKata' : 'Send to ScriptKata Notes';
      $('publish').disabled=!!result.invalid;
      $('unpublish').hidden=!result.existing.length;
      status(result.invalid || (result.invalidScriptureTags?.length
        ? 'Unrecognized Scripture tags: '+result.invalidScriptureTags.join(', ')
        : 'Review your private note.'));
    }catch(error){status(error.message);}
  }
  async function apply(action){
    if(!approval)return;
    if(action==='unpublish'&&!confirm('Remove this note from ScriptKata? The Tucker Network original will be kept.'))return;
    const oldPublish=$('publish').disabled,oldUnpublish=$('unpublish').disabled;
    $('publish').disabled=$('unpublish').disabled=true;
    try{
      await post('apply',{approval,action});
      approval='';$('review').hidden=true;
      status(action==='publish'?'Saved in ScriptKata Notes.':'Removed from ScriptKata. Original note retained.');
    }catch(error){status(error.message);$('publish').disabled=oldPublish;$('unpublish').disabled=oldUnpublish;}
  }
  $('publish').onclick=()=>apply('publish');$('unpublish').onclick=()=>apply('unpublish');load();
})();
