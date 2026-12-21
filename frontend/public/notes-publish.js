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
    if(!ticket){
      try{
        const links=await post('links',{});
        status(links.length?'Unlinking removes only your ScriptKata copy.':'No linked notes. Start a transfer from Tucker Network Notes.');
        $('links').hidden=!links.length;
        for(const {id,version,path,trashed,notes} of links){
          const row=document.createElement('p'),button=document.createElement('button');
          const name=path||notes[0]?.title||'Untitled';
          row.textContent=name+(trashed?' (in trash) ':' ');
          button.textContent='Unlink';
          button.onclick=async()=>{
            if(!confirm('Unlink '+name+' and remove your ScriptKata copy?'))return;
            button.disabled=true;
            try{await post('unlink',{id,version});row.remove();status('Unlinked. Original retained.');}
            catch(error){status(error.message);button.disabled=false;}
          };
          row.append(button);$('links').append(row);
        }
      }catch(error){status(error.message);}
      return;
    }
    if(!/^[a-f0-9]{64}$/.test(ticket)){status('Start the transfer from Tucker Network Notes.');return;}
    try{
      const result=await post('preview',{ticket});
      approval=result.approval;
      $('title').textContent=result.title;
      const groups=[
        ['Detected in the note',result.detectedRefs ?? result.refs],
        ['Saved in Tucker Network Notes',result.manualRefs],
        ['Earlier imports',result.existing.map(n=>n.reference).filter(Boolean)],
      ];
      for(const [label,refs] of groups){
        if(!refs?.length)continue;
        const line=document.createElement('span');
        line.textContent=label+': '+refs.join('; ');
        $('references').append(line,document.createElement('br'));
      }
      if(!result.refs.length)$('references').textContent='General note';
      if(result.manualRefs?.length)$('references').append('A saved chapter marks every verse. Change saved references in Organize before sending.');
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
    if(action==='unpublish'&&!confirm('Unlink and remove this copy from ScriptKata? The Tucker Network original will be kept.'))return;
    const oldPublish=$('publish').disabled,oldUnpublish=$('unpublish').disabled;
    $('publish').disabled=$('unpublish').disabled=true;
    try{
      await post('apply',{approval,action});
      approval='';$('review').hidden=true;
      status(action==='publish'?'Saved in ScriptKata Notes.':'Unlinked from ScriptKata. Original note retained.');
    }catch(error){status(error.message);$('publish').disabled=oldPublish;$('unpublish').disabled=oldUnpublish;}
  }
  $('publish').onclick=()=>apply('publish');$('unpublish').onclick=()=>apply('unpublish');load();
})();
