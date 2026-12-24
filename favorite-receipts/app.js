(() => {
  'use strict';
  const {spreads, recipes, categories}=window.ARCHIVE;
  const $=id=>document.getElementById(id);
  $('recipeTotal').textContent=recipes.length;
  const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  // Clean view follows the book’s paper edges without changing the original JPEG.
  const bookMasks=window.BOOK_SCAN_MASKS||{};
  const maskFor=src=>bookMasks[String(src||'').split('/').pop().split('?')[0]];
  const setBookMask=(img,src,clean=true)=>{
    const outline=clean&&maskFor(src);
    img.style.clipPath=outline||'';
    img.classList.toggle('book-cleaned',Boolean(outline));
  };
  // Image-local gestures: one finger turns a spread at fit, two fingers zoom
  // around their midpoint, and either one or two fingers pan an enlarged image.
  const zoomLimit=4,clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
  const browserAtFit=()=>!window.visualViewport||window.visualViewport.scale<=1.01;
  const pair=touches=>{
    const a=touches[0],b=touches[1];
    return {x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2,d:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))};
  };
  function bindImageGestures(stage,options){
    let gesture=null;
    const prevent=e=>{if(e.cancelable)e.preventDefault();};
    const usable=()=>options.active()&&browserAtFit();
    const beginPinch=e=>{
      const p=pair(e.touches);
      gesture={kind:'pinch',distance:p.d,scale:options.zoom(),anchor:options.anchor(p.x,p.y),claimed:true};
      prevent(e);
    };
    const beginSingle=(t,claimed=false)=>{
      gesture={kind:options.zoom()>1.001||claimed?'pan':options.canTurn()?'swipe':'idle',
        x:t.clientX,y:t.clientY,lastX:t.clientX,lastY:t.clientY,claimed};
    };
    stage.addEventListener('touchstart',e=>{
      if(!usable()){gesture=null;return;}
      if(e.touches.length>=2)beginPinch(e);
      else if(e.touches.length===1)beginSingle(e.touches[0]);
    },{passive:false});
    stage.addEventListener('touchmove',e=>{
      if(!usable()){gesture=null;return;}
      if(e.touches.length>=2){
        if(gesture?.kind!=='pinch')beginPinch(e);
        const p=pair(e.touches);
        options.zoomAt(clamp(gesture.scale*p.d/gesture.distance,1,zoomLimit),gesture.anchor,p.x,p.y);
        prevent(e);return;
      }
      if(!gesture||e.touches.length!==1)return;
      const t=e.touches[0],dx=t.clientX-gesture.x,dy=t.clientY-gesture.y;
      if(gesture.kind==='pan'){
        if(Math.hypot(dx,dy)>5||gesture.claimed){
          gesture.claimed=true;
          options.pan(t.clientX-gesture.lastX,t.clientY-gesture.lastY);
          prevent(e);
        }
        gesture.lastX=t.clientX;gesture.lastY=t.clientY;
      }else if(gesture.kind==='swipe'){
        if(Math.abs(dy)>10&&Math.abs(dy)>Math.abs(dx)){gesture.kind='idle';return;}
        if(Math.abs(dx)>10&&Math.abs(dx)>1.4*Math.abs(dy)){gesture.claimed=true;prevent(e);}
      }
    },{passive:false});
    stage.addEventListener('touchend',e=>{
      const g=gesture;
      if(!g||!usable()){gesture=null;return;}
      if(e.touches.length>=2){beginPinch(e);return;}
      if(e.touches.length===1){beginSingle(e.touches[0],true);prevent(e);return;}
      gesture=null;
      if(g.claimed)prevent(e);
      if(g.kind!=='swipe'||options.zoom()>1.001||!options.canTurn())return;
      const t=e.changedTouches[0];if(!t)return;
      const dx=t.clientX-g.x,dy=t.clientY-g.y;
      if(Math.abs(dx)>=45&&Math.abs(dx)>=1.4*Math.abs(dy)){prevent(e);options.turn(dx<0?1:-1);}
    },{passive:false});
    stage.addEventListener('touchcancel',()=>{gesture=null;},{passive:true});
  }
  function imageAnchor(img,x,y){
    const r=img.getBoundingClientRect();
    return {u:clamp((x-r.left)/Math.max(1,r.width),0,1),v:clamp((y-r.top)/Math.max(1,r.height),0,1)};
  }
  const syncNativeZoom=()=>document.documentElement.classList.toggle('native-page-zoom',!browserAtFit());
  window.visualViewport?.addEventListener('resize',syncNativeZoom);
  syncNativeZoom();
  // The same fit-to-window viewer serves book pages, recipe sources and advertisements.
  const scanDialog=$('scanDialog'), scanStage=$('scanStage'), scanImage=$('scanImage'), scanToggle=$('scanToggle');
  const zoomLevels=[1,1.5,2,3,4];
  const scanCrop=$('scanCrop');
  let scanState=null, scanZoom=1, wholeSpread=false, returnFocus=null, cleanScan=true;
  const scanPageTurns=node('div','scan-page-turns');
  scanPageTurns.setAttribute('role','group');
  scanPageTurns.setAttribute('aria-label','Book page navigation');
  scanPageTurns.hidden=true;
  const scanPrev=node('button','button secondary','Previous'),scanNext=node('button','button secondary','Next');
  scanPrev.type=scanNext.type='button';
  scanPrev.setAttribute('aria-label','Previous spread');
  scanNext.setAttribute('aria-label','Next spread');
  scanPageTurns.append(scanPrev,scanNext);
  scanDialog.querySelector('.scan-tools').prepend(scanPageTurns);
  function syncScanPaging(){
    const book=Boolean(scanState?.book);
    scanPageTurns.hidden=!book;
    scanPrev.disabled=!book||current===0;
    scanNext.disabled=!book||current===spreads.length-1;
    scanStage.setAttribute('aria-label',book&&scanZoom===1?'Book photograph. Swipe to turn pages or pinch to zoom.':'Photograph. Pinch to zoom and drag to pan.');
  }
  function syncScanCrop(){
    const source=wholeSpread?scanState.spreadSrc:scanState.src;
    const available=Boolean(maskFor(source));
    setBookMask(scanImage,source,cleanScan);
    scanCrop.hidden=!available;
    scanCrop.textContent=cleanScan?'Show untrimmed photo':'Hide tablecloth';
  }
  function sizeScan(){
    if(!scanDialog.open)return;
    syncScanPaging();
    if(!scanImage.naturalWidth||!scanImage.naturalHeight)return;
    const w=Math.max(1,scanStage.clientWidth-24),h=Math.max(1,scanStage.clientHeight-24);
    const fit=Math.min(w/scanImage.naturalWidth,h/scanImage.naturalHeight,1);
    scanImage.style.width=Math.max(1,Math.floor(scanImage.naturalWidth*fit*scanZoom))+'px';
    scanImage.style.height='auto';
    $('scanZoomOut').disabled=scanZoom===1;
    $('scanZoomIn').disabled=scanZoom===zoomLimit;
    $('scanZoomStatus').textContent=scanZoom===1?'Fit':Math.round(scanZoom*100)+'% of fit';
    if(scanZoom===1){scanStage.scrollTop=0;scanStage.scrollLeft=0;}
  }
  function zoomScanAt(scale,anchor,x,y){
    if(!scanImage.naturalWidth||!scanDialog.open)return;
    scanZoom=clamp(scale,1,zoomLimit);
    sizeScan();
    if(scanZoom===1)return;
    const r=scanImage.getBoundingClientRect();
    scanStage.scrollLeft+=r.left+anchor.u*r.width-x;
    scanStage.scrollTop+=r.top+anchor.v*r.height-y;
  }
  function zoomScanStep(scale){
    const r=scanStage.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    zoomScanAt(scale,imageAnchor(scanImage,x,y),x,y);
  }
  function setScanMode(whole){
    wholeSpread=whole;scanZoom=1;cleanScan=true;
    syncScanPaging();
    const source=whole?scanState.spreadSrc:scanState.src;
    const caption=whole?scanState.spreadLabel:scanState.caption;
    $('scanCaption').textContent=caption||'Original photograph';
    scanImage.alt=whole?scanState.spreadLabel+' — original photograph':scanState.alt||scanState.title+' — original photograph';
    scanImage.style.width='1px';
    scanImage.style.visibility='hidden';
    scanImage.src=source;
    syncScanCrop();
    $('scanZoomOut').disabled=true;
    $('scanZoomIn').disabled=false;
    $('scanZoomStatus').textContent='Fit';
    $('scanDownload').href=source;
    scanToggle.hidden=!scanState.spreadSrc;
    scanToggle.textContent=whole?'View individual advertisement':'View whole spread';
    if(scanImage.complete&&scanImage.naturalWidth){sizeScan();scanImage.style.visibility='visible';}
  }
  function openScan(options){
    scanState=options;
    returnFocus=document.activeElement;
    $('scanTitle').textContent=options.title;
    if(!scanDialog.open){scanDialog.showModal();document.documentElement.classList.add('scan-open');}
    setScanMode(false);
    $('scanClose').focus();
  }
  function bindScanLink(link,options){
    link.addEventListener('click',e=>{if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();openScan(typeof options==='function'?options():options)});
  }
  scanImage.addEventListener('load',()=>{sizeScan();scanImage.style.visibility='visible'});
  scanImage.addEventListener('error',()=>{scanImage.style.visibility='visible';scanImage.style.width='auto';$('scanCaption').textContent='Unable to load the photograph. Try reopening the viewer.'});
  $('scanZoomIn').addEventListener('click',()=>zoomScanStep(zoomLevels.find(z=>z>scanZoom+0.001)||zoomLimit));
  $('scanZoomOut').addEventListener('click',()=>zoomScanStep([...zoomLevels].reverse().find(z=>z<scanZoom-0.001)||1));
  $('scanFit').addEventListener('click',()=>{scanZoom=1;sizeScan()});
  scanToggle.addEventListener('click',()=>setScanMode(!wholeSpread));
  scanCrop.addEventListener('click',()=>{cleanScan=!cleanScan;syncScanCrop()});
  $('scanClose').addEventListener('click',()=>scanDialog.close());
  scanDialog.addEventListener('click',e=>{if(e.target===scanDialog)scanDialog.close()});
  scanDialog.addEventListener('close',()=>{document.documentElement.classList.remove('scan-open');scanImage.removeAttribute('src');if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true});});
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(sizeScan).observe(scanStage);
  window.addEventListener('resize',sizeScan);
  const select=$('spreadSelect');
  spreads.forEach((s,i)=>{const o=node('option','',s.label);o.value=i;select.append(o)});
  let current=0;
  const readerStage=document.querySelector('.reader-stage'),readerImage=$('readerImage');
  let readerZoom=1,readerX=0,readerY=0;
  function paintReader(){
    if(readerZoom===1){readerX=0;readerY=0;}
    const bx=Math.max(0,(readerImage.offsetWidth*readerZoom-readerStage.clientWidth)/2);
    const by=Math.max(0,(readerImage.offsetHeight*readerZoom-readerStage.clientHeight)/2);
    readerX=clamp(readerX,-bx,bx);readerY=clamp(readerY,-by,by);
    readerStage.dataset.zoomed=String(readerZoom>1.001);
    readerImage.style.transform=readerZoom===1?'':'translate('+readerX+'px,'+readerY+'px) scale('+readerZoom+')';
  }
  function resetReader(){readerZoom=1;readerX=readerY=0;paintReader();}
  function zoomReaderAt(scale,anchor,x,y){
    readerZoom=clamp(scale,1,zoomLimit);
    const r=readerStage.getBoundingClientRect();
    readerX=x-(r.left+r.width/2)-(anchor.u-0.5)*readerImage.offsetWidth*readerZoom;
    readerY=y-(r.top+r.height/2)-(anchor.v-0.5)*readerImage.offsetHeight*readerZoom;
    paintReader();
  }
  window.addEventListener('resize',paintReader);
  function showSpread(i,scroll=false){
    resetReader();
    current=Math.max(0,Math.min(spreads.length-1,Number(i)));
    const s=spreads[current];
    select.value=String(current);
    $('readerImage').src=s.image;
    setBookMask($('readerImage'),s.image);
    $('readerImage').alt=s.label+' · original photograph';
    $('fullImage').href=s.image;
    $('openFull').href=s.image;
    $('spreadStatus').textContent=s.label+' · '+(current+1)+' of '+spreads.length;
    $('prev').disabled=current===0;$('next').disabled=current===spreads.length-1;
    if(scroll){document.getElementById('book').scrollIntoView({behavior:'smooth',block:'start'});}
  }
  function showPage(page){const p=Number(page);let i=p?spreads.findIndex(s=>s.pages.includes(p)):spreads.findIndex(s=>s.id===2);if(i>=0)showSpread(i,true);}
  const bookScanOptions=()=>({src:spreads[current].image,title:spreads[current].label,caption:'Original book photograph',book:true});
  function turnScanPage(direction){
    if(!scanDialog.open||!scanState?.book||current+direction<0||current+direction>=spreads.length)return;
    showSpread(current+direction);
    scanState=bookScanOptions();
    $('scanTitle').textContent=scanState.title;
    setScanMode(false);
  }
  for(const id of ['fullImage','openFull'])bindScanLink($(id),bookScanOptions);
  bindImageGestures(readerStage,{
    active:()=>!scanDialog.open,canTurn:()=>true,zoom:()=>readerZoom,
    anchor:(x,y)=>imageAnchor(readerImage,x,y),zoomAt:zoomReaderAt,
    pan:(dx,dy)=>{readerX+=dx;readerY+=dy;paintReader();},turn:direction=>showSpread(current+direction)
  });
  bindImageGestures(scanStage,{
    active:()=>scanDialog.open,canTurn:()=>Boolean(scanState?.book),zoom:()=>scanZoom,
    anchor:(x,y)=>imageAnchor(scanImage,x,y),zoomAt:zoomScanAt,
    pan:(dx,dy)=>{scanStage.scrollLeft-=dx;scanStage.scrollTop-=dy;},turn:turnScanPage
  });
  scanPrev.addEventListener('click',()=>turnScanPage(-1));
  scanNext.addEventListener('click',()=>turnScanPage(1));
  scanStage.addEventListener('keydown',e=>{
    if(!scanState?.book||scanZoom!==1||!['ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();turnScanPage(e.key==='ArrowRight'?1:-1);
  });
  $('prev').addEventListener('click',()=>showSpread(current-1));
  $('next').addEventListener('click',()=>showSpread(current+1));
  select.addEventListener('change',()=>showSpread(select.value));
  document.querySelectorAll('[data-spread]').forEach(link=>link.addEventListener('click',e=>{e.preventDefault();let i=spreads.findIndex(s=>s.id===Number(link.dataset.spread));if(i>=0)showSpread(i,true)}));
  showSpread(0);
  document.querySelectorAll('.history-photo img').forEach(img=>setBookMask(img,img.getAttribute('src')));
  const cats=$('categoryList');
  const title=$('categoryTitle'), count=$('categoryCount'), list=$('recipeList');
  const categoryButtons=new Map();
  function recipeSources(r){
    const sourceList=node('div','recipe-sources');
    const start=Number(r.page_start), end=Number(r.page_end)||start;
    const found=start?spreads.filter(s=>s.pages.some(p=>p>=start&&p<=end)):spreads.filter(s=>s.id===2);
    found.forEach(s=>{
      const pages=s.pages.filter(p=>p>=start&&p<=end);
      const label=pages.length?'Original '+(pages.length===1?'p. '+pages[0]:'pp. '+pages[0]+'–'+pages.at(-1)):'Original handwritten insert';
      const a=node('a','original-link',label);a.href=s.image;a.target='_blank';a.rel='noopener';
      a.title='View the original photograph fitted to the window';
      bindScanLink(a,{src:s.image,title:label,caption:s.label});
      sourceList.append(a);
    });
    return sourceList;
  }
  function contributorName(r){
    return Number(r.identity_confidence)>=70 && r.suggested_contributor ? r.suggested_contributor : r.contributor;
  }
  function recipeRow(r,withName=true,open=false){
    const row=node('article','recipe-card');
    const details=node('details','recipe-details');details.open=open;
    const summary=node('summary','recipe-summary');
    const body=node('div','recipe-heading');
    body.append(node('span','recipe-title',r.title||'Untitled entry'));
    const name=contributorName(r);
    const tentative=Number(r.identity_confidence)>=70 && Number(r.identity_confidence)<90 && r.suggested_contributor;
    const meta=withName?name:r.category;
    if(meta){
      const label=node('span','recipe-meta',meta);
      if(withName && tentative)label.append(node('span','tentative','Tentative'));
      body.append(label);
    }
    summary.append(body);details.append(summary);
    const panel=node('div','recipe-transcription');
    const hasBody=r.transcription.trim()&& !String(r.status||'').includes('Original image only');
    panel.append(node('div','transcription-label',hasBody?'Transcribed text':'Source note'));
    if(hasBody){
      panel.append(node('p','transcription-body',r.transcription.trim()));
      if(String(r.status||'').includes('source tear/overlap'))panel.append(node('p','transcription-note','The source page is damaged; portions may be incomplete.'));
    }else{
      panel.append(node('p','transcription-body',String(r.status||'').includes('Original image only')?'See the original photograph.':'No separate body text was captured for this entry. See the photographed source.'));
    }
    details.append(panel);row.append(details,recipeSources(r));return row;
  }
  const expand=$('expandRecipes');
  function updateExpandButton(){
    const entries=[...list.querySelectorAll('details.recipe-details')];
    expand.hidden=!entries.length;
    expand.textContent=entries.length&&entries.every(e=>e.open)?'Collapse all text':'Show all text';
  }
  expand.addEventListener('click',()=>{
    const entries=[...list.querySelectorAll('details.recipe-details')];
    const open=!entries.every(e=>e.open);
    entries.forEach(e=>e.open=open);
    updateExpandButton();
  });
  list.addEventListener('toggle',updateExpandButton,true);
  function showCategory(cat){
    const hits=recipes.filter(r=>r.category===cat).sort((a,b)=>a.title.localeCompare(b.title));
    title.textContent=cat;count.textContent=hits.length===1?'1 entry':hits.length+' entries';
    list.replaceChildren();
    if(!hits.length){
      const p=node('p','smallnote','This section is preserved in the photographic edition rather than indexed as individual recipes.');p.style.marginTop='15px';
      const b=node('button','button secondary','View original page');b.type='button';b.style.marginTop='12px';b.addEventListener('click',()=>/advertis/i.test(cat)?$('advertisements').scrollIntoView({behavior:'smooth'}):showPage(80));if(/advertis/i.test(cat)){p.textContent='Browse the indexed historical advertisements separately.';b.textContent='Browse advertisements';}list.append(p,b);
    }
    hits.forEach((r,i)=>list.append(recipeRow(r,true,i===0)));
    updateExpandButton();
    for(const [name, b] of categoryButtons){b.classList.toggle('active',name===cat);b.setAttribute('aria-pressed',String(name===cat))}
  }
  categories.forEach(cat=>{
    const b=node('button','');b.type='button';b.append(node('span','',cat),node('small','',String(recipes.filter(r=>r.category===cat).length)));b.addEventListener('click',()=>showCategory(cat));categoryButtons.set(cat,b);cats.append(b);
  });
  showCategory(categories[0]);
  const people=new Map();
  recipes.filter(r=>r.contributor.trim()).forEach(r=>{const label=contributorName(r).trim();if(!people.has(label))people.set(label,[]);people.get(label).push(r)});
  // Keep the signed attribution and cross-index the expressly credited source.
  const hubSoup=recipes.find(r=>r.id==='R013'&&r.transcription.includes('From Mrs. Hunter'));
  if(hubSoup)people.set('Mrs. Hunter (credited source)',[hubSoup]);
  // Browse by surname rather than first initials. These are navigation groups,
  // not claims that different labels identify the same historical person.
  const probableSurnameReadings = new Map([
    ['Mrs. Harry Hal&','Hale'], ['Mrs. Harry HAs','Hale'],
    ['Louise S. Smiru','Smith'], ['Louise S. Smrru','Smith'],
    ['Frances Nicuorson','Nicholson'],
    ['Mrs. CooNRob','Coonrod'], ['Mrs. DOoucAN','Dougan'],
    ['Miss. M. L. WoopRurFF','Woodruff'],
    ['Mrs. Livingston WoopRvurFE','Woodruff'],
    ['Mrs. Wm. A. Hatwaway','Hathaway'],
    ['CoRNELIA KELLocc','Kellogg'],
    ['Miss. Harrie? M. Hincxyty','Hinckley']
  ]);
  function titleCaseSurname(value){
    return value.toLowerCase().replace(/(^|[-’'])\p{L}/gu,m=>m.toUpperCase()).replace(/^Mc([a-z])/,(_,c)=>'Mc'+c.toUpperCase());
  }
  function surnameOf(label){
    const main=label.split('(')[0].replace(/^(?:Mrs|Miss|Ms|Mr|Dr)\.?\s+/i,'').trim();
    const words=main.match(/\p{L}+(?:[-’']\p{L}+)*/gu)||[];
    while(words.length&&/^(?:Jr|Sr|II|III|IV)$/i.test(words.at(-1)))words.pop();
    const last=words.at(-1);
    return last&&last.replace(/[^\p{L}]/gu,'').length>1?titleCaseSurname(last):null;
  }
  const surnameGroups=new Map(), initialsOnly=[];
  for(const [label,items] of people){
    const surname=probableSurnameReadings.get(label)||surnameOf(label);
    const entry={label,items,probable:probableSurnameReadings.has(label),hasMatches:items.some(r=>r.suggested_contributor)};
    if(!surname){initialsOnly.push(entry);continue;}
    if(!surnameGroups.has(surname))surnameGroups.set(surname,[]);
    surnameGroups.get(surname).push(entry);
  }
  const groups=new Map();
  [...surnameGroups].sort(([a],[b])=>a.localeCompare(b,undefined,{sensitivity:'base'})).forEach(([surname,entries])=>{
    const letter=surname[0].toUpperCase();
    if(!groups.has(letter))groups.set(letter,[]);
    groups.get(letter).push({surname,entries});
  });
  if(initialsOnly.length)groups.set('Initials',initialsOnly.sort((a,b)=>a.label.localeCompare(b.label)).map(e=>({surname:e.label,entries:[e],initials:true})));
  const letterRoot=$('letters'), personRoot=$('contributorsList'), letters=new Map();
  const groupStatus=$('contributorGroupStatus');
  function showLetter(letter){
    personRoot.replaceChildren();
    const families=groups.get(letter)||[];
    groupStatus.textContent=letter==='Initials'?families.length+' signatures':families.length+' surname '+(families.length===1?'group':'groups')+' · '+letter;
    families.forEach(({surname,entries,initials})=>{
      const details=node('details','contributor');
      const n=entries.reduce((total,e)=>total+e.items.length,0);
      const sm=node('summary','',surname);
      const caption=n+(n===1?' recipe':' recipes')+'';
      sm.append(node('small','',caption));details.append(sm);
      entries.sort((a,b)=>a.label.localeCompare(b.label,undefined,{sensitivity:'base'})).forEach(e=>{
        const block=node('div','contributor-entry');
        if(!initials){
          const heading=node('h4','contributor-label',e.label);
          block.append(heading);
          if(e.items.some(r=>Number(r.identity_confidence)>=70 && Number(r.identity_confidence)<90))heading.append(node('span','tentative','Tentative'));
        }
        e.items.sort((a,b)=>a.title.localeCompare(b.title)).forEach((r,i)=>block.append(recipeRow(r,false,i===0)));
        details.append(block);
      });
      personRoot.append(details);
    });
    for(const [s,b] of letters){b.classList.toggle('active',s===letter);b.setAttribute('aria-pressed',String(s===letter))}
  }
  [...groups.keys()].forEach(letter=>{const b=node('button','',letter);b.type='button';b.addEventListener('click',()=>showLetter(letter));letters.set(letter,b);letterRoot.append(b)});
  showLetter([...letters.keys()][0]);
  const ads=window.ADVERTISEMENTS;
  $('adTotal').textContent=ads.length;
  const adOptions=(id,values)=>[...new Set(values)].sort((a,b)=>a.localeCompare(b)).forEach(value=>{const o=node('option','',value);o.value=value;$(id).append(o)});
  adOptions('adCategory',ads.map(a=>a.category));
  adOptions('adPlace',ads.flatMap(a=>a.place.split('; ')));
  const adSearch=$('adSearch'), adCategory=$('adCategory'), adPlace=$('adPlace'), adSort=$('adSort'), adList=$('adList');
  const normalize=value=>value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[’']/g,'');
  function renderAds(){
    const terms=normalize(adSearch.value.trim()).split(/\s+/).filter(Boolean);
    const hits=ads.filter(a=>{
      const hay=normalize([a.name,a.place,a.category,a.description].join(' '));
      return terms.every(t=>hay.includes(t))&&(!adCategory.value||a.category===adCategory.value)&&(!adPlace.value||a.place.split('; ').includes(adPlace.value));
    });
    if(adSort.value==='name')hits.sort((a,b)=>a.name.localeCompare(b.name));
    $('adCount').textContent=hits.length+' of '+ads.length+' advertisements';
    adList.replaceChildren();
    if(!hits.length){adList.append(node('p','smallnote','No matching advertisements. Try a different search or filter.'));return;}
    hits.forEach(a=>{
      const article=node('article','ad-card');
      const spread=spreads.find(s=>s.id===a.spread), crop='images/ads/'+a.id+'.jpg';
      const options={src:crop,title:a.name,caption:spread.label+' · '+a.position,spreadSrc:spread.image,spreadLabel:spread.label};
      const thumb=node('a','ad-thumbnail');
      thumb.href=crop;thumb.setAttribute('aria-label','View advertisement: '+a.name);
      const thumbImage=node('img');thumbImage.src='images/ads/thumbs/'+a.id+'.webp';thumbImage.alt='Original printed advertisement for '+a.name;thumbImage.loading='lazy';thumbImage.decoding='async';
      thumb.append(thumbImage);bindScanLink(thumb,options);
      article.append(thumb,node('p','ad-category',a.category),node('h3','ad-name',a.name),node('p','ad-location',a.place),node('p','ad-description',a.description));
      const source=node('div','ad-source');
      const link=node('a','original-link','View advertisement');
      link.href=crop;bindScanLink(link,options);
      source.append(link,node('span','smallnote',spread.label+' · '+a.position));
      article.append(source);adList.append(article);
    });
  }
  adSearch.addEventListener('input',renderAds);
  [adCategory,adPlace,adSort].forEach(el=>el.addEventListener('change',renderAds));
  renderAds();
  const textScales=[100,115,130,150,175];
  let scale=100;
  try{const saved=Number(localStorage.getItem('fav-receipts-reading-size'));if(textScales.includes(saved))scale=saved;}catch{}
  const textSizeControls=[...document.querySelectorAll('[data-size]')];
  function applyTextSize(){
    document.documentElement.style.setProperty('--reading-scale',String(scale/100));
    textSizeControls.forEach(b=>{
      if(b.dataset.size==='reset'){b.textContent=scale+'%';b.setAttribute('aria-label','Current reading text size '+scale+' percent; reset to normal');}
      else if(b.dataset.size==='down')b.disabled=scale===textScales[0];
      else b.disabled=scale===textScales.at(-1);
    });
    try{localStorage.setItem('fav-receipts-reading-size',String(scale))}catch{}
  }
  textSizeControls.forEach(b=>b.addEventListener('click',()=>{
    const i=textScales.indexOf(scale);
    scale=b.dataset.size==='reset'?100:textScales[Math.max(0,Math.min(textScales.length-1,i+(b.dataset.size==='up'?1:-1)))];
    applyTextSize();
  }));
  applyTextSize();
  $('shareButton').addEventListener('click',async()=>{const url=new URL(location.href);url.hash='';try{await navigator.clipboard.writeText(url.href);$('shareStatus').textContent='Link copied.';}catch{$('shareStatus').textContent='Copy this link: '+url.href;}});
})();
