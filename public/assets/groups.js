(() => {
  "use strict";
  const { api, escapeHtml: safe }=window.HDS;
  const $=id=>document.getElementById(id);
  let steam=null, state=null, teleport=null, teleporting=false;
  function text(id,value){const node=$(id);if(node)node.textContent=String(value);}
  function show(id,value){const node=$(id);if(node)node.hidden=!value;}
  function date(value){if(!value)return "Unknown date";const d=new Date(value.replace(" ","T")+"Z");return Number.isFinite(+d)?d.toLocaleDateString():value;}
  function empty(message){return '<p class="section-intro groups-empty">'+safe(message)+'</p>';}
  function alert(message,isError=false){
    const node=$("groups-alert");node.textContent=message;node.hidden=!message;
    node.classList.toggle("is-error",isError);
    if(message)node.scrollIntoView({block:"nearest",behavior:"smooth"});
  }
  function button(action,label,extra=""){return '<button type="button" class="small-button '+extra+'" data-action="'+safe(action)+'">'+safe(label)+'</button>';}
  function person(user){
    const owner=user.role==="owner";
    const username=safe(user.username||"Steam player");
    return '<div class="groups-person"><span class="groups-avatar">'+safe((user.username||"H")[0].toUpperCase())+'</span><span><strong>'+username+'</strong><small>Joined '+safe(date(user.joinedAt))+' · '+(owner?"Owner":"Member")+'</small></span></div>';
  }
  let progressRequest=0;
  function progressCard(item,kind){
    const target=Math.max(1,Number(item.target)||1);
    const progress=Math.max(0,Math.min(target,Number(item.progress)||0));
    const done=item.completed===true;
    const pct=Math.round(progress/target*100);
    const label=kind==="achievement"?"BADGE":"WEEKLY QUEST";
    return '<article class="groups-milestone'+(done?' is-complete':'')+'">'+
      '<div class="groups-milestone-head"><span class="groups-milestone-icon">'+(done?'★':kind==="achievement"?'◇':'✓')+'</span>'+
      '<div><small>'+label+'</small><h3>'+safe(item.title)+'</h3></div>'+
      '<span class="groups-milestone-xp">'+(done?'✓ EARNED':'+'+Number(item.xp||0)+' XP')+'</span></div>'+
      '<p>'+safe(item.description)+'</p>'+
      '<div class="groups-milestone-count"><strong>'+progress+' / '+target+'</strong><span>'+pct+'%</span></div>'+
      '<div class="groups-milestone-track"><i style="width:'+pct+'%"></i></div>'+
      '</article>';
  }
  async function refreshProgress(){
    const currentId=state?.current?.id;
    const n=++progressRequest;
    show("groups-progress-panel",Boolean(currentId));
    if(!currentId)return;
    try{
      const progress=await api("/api/groups/progress");
      if(n!==progressRequest||state?.current?.id!==currentId)return;
      if(progress.group?.id!==currentId)throw new Error("Your group membership changed. Refresh to reload achievements.");
      text("groups-xp-value",Number(progress.groupXp||0).toLocaleString("en-AU"));
      text("groups-achievements-count",progress.achievements.filter(x=>x.completed).length+" / "+progress.achievements.length+" earned");
      text("groups-quests-count",progress.quests.filter(x=>x.completed).length+" / "+progress.quests.length+" complete");
      const next=new Date(progress.resetAt);
      text("groups-quests-reset",Number.isFinite(next.getTime())?
        "Weekly reset: "+next.toLocaleString("en-AU",{timeZone:"Australia/Brisbane",weekday:"long",hour:"numeric",minute:"2-digit",hour12:true})+" (Brisbane)":
        "Weekly reset: Monday midnight (Brisbane)");
      $("groups-achievements").innerHTML=progress.achievements.map(a=>progressCard(a,"achievement")).join("");
      $("groups-quests").innerHTML=progress.quests.map(a=>progressCard(a,"quest")).join("");
    }catch(error){
      if(n===progressRequest){
        $("groups-quests").innerHTML=empty("Unable to refresh quest progress: "+(error.message||"Try again later."));
      }
    }
  }
  // Teleport to a group member. Hidden unless the automation service reports it enabled.
  function teleportButton(user){
    if(!teleport||!teleport.enabled||user.steamId===steam)return "";
    const cost=Number(teleport.cost)||0;
    const label=cost>0?"Teleport · "+cost.toLocaleString()+" VC":"Teleport";
    const disabled=teleporting||teleport.reason==="in_flight"||teleport.reason==="insufficient_funds";
    const title=teleport.reason==="insufficient_funds"?"Not enough Valley Coin":"Move your live dinosaur next to "+(user.username||"this player");
    const coinButton='<button type="button" class="small-button" data-action="teleport" data-pay="coins" data-steam="'+safe(user.steamId)+'" data-name="'+safe(user.username||"this player")+'" title="'+safe(title)+'"'+(disabled&&!(teleport.points&&teleport.points.balance>=teleport.points.cost)?" disabled":"")+'>'+safe(label)+'</button>';
    const points=teleport.points;
    const pointsButton=points?'<button type="button" class="small-button" data-action="teleport" data-pay="points" data-steam="'+safe(user.steamId)+'" data-name="'+safe(user.username||"this player")+'"'+(teleporting||points.balance<points.cost?" disabled":"")+'>'+safe("Teleport · "+points.cost.toLocaleString()+" VP")+'</button>':"";
    return coinButton+pointsButton;
  }
  async function loadTeleport(){
    try{teleport=await api("/api/teleport");}catch{teleport=null;}
  }
  async function doTeleport(targetSteam,name,payWith="coins"){
    if(teleporting||!teleport)return;
    const usePoints=payWith==="points"&&teleport.points;
    const cost=usePoints?Number(teleport.points.cost)||0:Number(teleport.cost)||0;
    const costText=cost>0?" This costs "+cost.toLocaleString()+(usePoints?" Valley Points.":" Valley Coin."):"";
    if(!window.confirm("Teleport your live dinosaur next to "+name+"?"+costText+" You both need to be online with a live dinosaur. If the game can't move you, the coins are refunded."))return;
    teleporting=true;render();
    try{
      const result=await api("/api/teleport",{method:"POST",body:JSON.stringify({targetSteamId:targetSteam,confirm:true,payWith:usePoints?"points":"coins"})});
      alert(result?.request?.message||"Teleported to your group member.");
    }catch(error){
      alert(error.message||"Teleport failed.",true);
    }finally{
      teleporting=false;await loadTeleport();render();
    }
  }
  function render(){
    if(!state)return;
    const g=state.current,history=state.previous||[],invites=state.incoming||[];
    $('groups-app').dataset.territoryPrestigeAvailable=String(state.territoryPrestigeAvailable===true);
    $('groups-current-panel').dataset.currentGroupId=g?String(g.id):'';
    text("groups-total",g?"1":"0");text("groups-current-label",g?g.name:"Not in a group");
    text("groups-member-count",g?g.members.length:0);
    text("groups-invite-count",invites.length);
    text("groups-history-count",history.length);
    show("groups-current-panel",!!g);show("groups-create-panel",!g);
    if(g){
      $('groups-current-panel').dataset.groupFrame=g.cosmeticFrame||'none';
      const owner=g.ownerSteamId===steam,closure=g.closure;
      text("groups-name-title",g.tag?"["+g.tag+"] "+g.name:g.name);text("groups-created","Created "+date(g.createdAt)+" · Website group"+(g.tag?" · tag "+g.tag:" · no territory tag yet"));
      text("groups-capacity",g.members.length+" / "+g.capacity);
      text("groups-leave",owner?(g.members.length>1?"Leave and transfer ownership":"Leave and close group"):"Leave group");
      if(closure?.action==='leave')text('groups-leave','Retry leaving and closing group');
      text('groups-disband',closure?.action==='disband'?'Retry disbanding group':'Disband group');
      $('groups-leave').disabled=Boolean(closure&&(closure.action!=='leave'||closure.state==='cancelling'));$('groups-disband').disabled=Boolean(closure&&(closure.action!=='disband'||closure.state==='cancelling'));
      show('groups-closure-status',Boolean(closure));show('groups-cancel-closure',Boolean(closure)&&owner);
      text('groups-closure-status',closure?.state==='cancelling'?'Closure cancellation is pending. Retry cancelling the check.':'A Treasury closure check is pending. Retry the closing action or cancel the check before making membership changes.');
      $('groups-invite-form').querySelectorAll('input,button').forEach(element=>{element.disabled=Boolean(closure);});
      $("groups-members").innerHTML=g.members.map(u=>
        '<div class="groups-row">'+person(u)+teleportButton(u)+(owner&&u.steamId!==steam?'<button type="button" class="small-button groups-danger" data-action="remove" data-steam="'+safe(u.steamId)+'">Remove</button>':"")+'</div>'
      ).join("");
      show("groups-owner-panel",owner);
      $("groups-sent").innerHTML=owner&&g.sentInvites.length?'<p class="groups-caption">PENDING SENT INVITES</p>'+g.sentInvites.map(u=>
        '<div class="groups-row"><span>'+safe(u.username)+' <small>('+safe(u.steamId)+')</small></span><button type="button" class="small-button" data-action="cancel" data-id="'+u.id+'">Cancel</button></div>'
      ).join(""):"";
    }
    $("groups-incoming").innerHTML=invites.length?invites.map(invite=>
      '<div class="groups-row"><span><strong>'+safe(invite.groupName)+'</strong><small>Invited by '+safe(invite.invitedBy)+' · '+safe(date(invite.createdAt))+'</small></span><span class="groups-actions">'+
      (g?"":'<button type="button" class="primary-button green" data-action="accept" data-id="'+invite.id+'">Accept</button>')+
      '<button type="button" class="small-button" data-action="decline" data-id="'+invite.id+'">Decline</button></span></div>'
    ).join(""):empty("No incoming group invitations.");
    const outcomes={left:"You left",removed:"Removed from group",disbanded:"Group disbanded"};
    $("groups-history").innerHTML=history.length?history.map(entry=>
      '<article class="groups-history-card"><div><strong>'+safe(entry.groupName)+'</strong><small>'+safe(date(entry.joinedAt))+' – '+safe(date(entry.leftAt))+'</small></div><span class="groups-outcome">'+safe(outcomes[entry.outcome]||entry.outcome)+'</span><small class="groups-past-members">Previous members: '+safe((entry.members||[]).join(", ")||"Unavailable")+'</small></article>'
    ).join(""):empty("Your previous groups will appear here once you leave or a group disbands.");
    const unfinished=state.closurePending||[];show('groups-closure-recovery',Boolean(unfinished.length));
    $('groups-closure-recovery').innerHTML=unfinished.map(row=>'<div class="groups-row"><span>The group is closed. Finish the Treasury closure check for '+safe(row.groupName)+'.</span><button class="small-button" type="button" data-action="finish-closure" data-group-id="'+safe(row.groupId)+'">Finish closure check</button></div>').join('');
    void refreshProgress();
    window.dispatchEvent(new CustomEvent('hv:group-state', { detail: { groupId: state?.current?.id || null,territoryPrestigeAvailable:state?.territoryPrestigeAvailable===true } }));
  }
  async function refresh(){
    const [groups]=await Promise.all([api("/api/groups"),loadTeleport()]);
    state=groups;
    render();
  }
  async function action(path,body,confirmText){
    if(confirmText&&!window.confirm(confirmText))return;
    try{
      state=await api("/api/groups"+path,{method:"POST",body:JSON.stringify(body||{})});
      render();alert("Group updated.");
    }catch(error){if(['/leave','/disband','/closure/cancel','/closure/reconcile'].includes(path)){try{await refresh();}catch{}}
      alert(error.message||"Could not update group.",true);}
  }
  function wire(){
    $("groups-tag-form")?.addEventListener("submit",async event=>{
      event.preventDefault();
      await action("/tag",{tag:$("groups-tag").value.trim()});
    });
    $("groups-create-form").addEventListener("submit",async event=>{
      event.preventDefault();
      const name=$("groups-name").value.trim();
      if(!name)return;
      await action("/",{name});
    });
    $("groups-player-search-form").addEventListener("submit",async event=>{
      event.preventDefault();
      const query=$("groups-player-search").value.trim();
      const results=$("groups-player-search-results");
      if(query.length<2){
        results.innerHTML=empty("Enter at least two letters from their Steam username or Steam ID.");
        return;
      }
      results.innerHTML=empty("Searching registered Hollow Valley accounts...");
      try{
        const response=await api("/api/friends/search?q="+encodeURIComponent(query));
        const players=Array.isArray(response.results)?response.results:[];
        results.innerHTML=players.length?players.map(player=>
          '<div class="groups-row">'+
          '<div class="groups-person"><span class="groups-avatar">'+safe((player.username||"H")[0].toUpperCase())+'</span>'+
          '<span><strong>'+safe(player.username||"Steam player")+'</strong><small>Steam linked · '+safe(player.steamId)+'</small></span></div>'+
          '<button type="button" class="primary-button green" data-action="invite-found" data-steam="'+safe(player.steamId)+'">Invite</button></div>'
        ).join(""):empty("No matching Steam-linked account was found on the live Hollow Valley website. Ask the player to open My Profile and link Steam, then search again.");
      }catch(error){
        results.innerHTML=empty(error.message||"Could not search existing accounts.");
      }
    });
    $("groups-invite-form").addEventListener("submit",async event=>{
      event.preventDefault();
      const id=$("groups-steam-id").value.trim();
      if(!/^\d{17}$/.test(id)){alert("Enter a valid 17-digit Steam ID.",true);return;}
      await action("/invites",{steamId:id});
    });
    $("groups-leave").addEventListener("click",()=>action("/leave",{expectedGroupId:state?.current?.id},state?.current?.members?.length===1?"Leave and close this group? Treasury funds and pending requests must be resolved first.":"Leave this group? If you're the owner, ownership transfers automatically."));
    $("groups-disband").addEventListener("click",()=>action("/disband",{expectedGroupId:state?.current?.id},"Disband this group for every member? This action cannot be undone."));
    $('groups-cancel-closure').addEventListener('click',()=>action('/closure/cancel',{expectedGroupId:state?.current?.id,requestId:state?.current?.closure?.requestId}));
    $("groups-app").addEventListener("click",event=>{
      const target=event.target.closest("[data-action]");
      if(!target)return;
      const kind=target.dataset.action,id=target.dataset.id;
      if(["accept","decline"].includes(kind))action("/invites/"+encodeURIComponent(id)+"/"+kind);
      if(kind==="cancel")action("/invites/"+encodeURIComponent(id)+"/cancel");
      if(kind==="remove")action("/remove",{steamId:target.dataset.steam},"Remove this player from your group?");
      if(kind==="invite-found")action("/invites",{steamId:target.dataset.steam});
      if(kind==='finish-closure')action('/closure/reconcile',{expectedGroupId:Number(target.dataset.groupId)});
      if(kind==="teleport")doTeleport(target.dataset.steam,target.dataset.name||"this player",target.dataset.pay||"coins");
    });
  }
  async function init(){
    const me=await window.HDS.loadMe();
    if(!me.loggedIn||!/^\d{17}$/.test(String(me.user?.steam_id||""))){
      show("groups-signin",true);show("groups-app",false);return;
    }
    steam=String(me.user.steam_id);
    show("groups-signin",false);show("groups-app",true);
    wire();
    try{await refresh();}catch(error){alert(error.message||"Groups could not load.",true);}
  }
  window.addEventListener('hv:group-cosmetic',event=>{if(state?.current?.id===event.detail?.groupId&&['none','fern','sandstone','night'].includes(event.detail.frame)){
    state.current.cosmeticFrame=event.detail.frame;$('groups-current-panel').dataset.groupFrame=event.detail.frame;
  }});
  init();
})();
