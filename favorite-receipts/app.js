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

  // Culinary ingredient index, keyed to existing archival entry IDs.
  // Counts include named alternatives and garnishes, not unnamed base recipes.
  if($('ingredientList')){
    const ingredientIndex=[["Allspice",["R040","R047","R147","R166","R252","R253","R254","R291","R295","R299","R297","R298","R304","R300","R308"]],["Almonds",["R003","R182","R202"]],["Alum",["R198","R296","R303"]],["Anchovies",["R372"]],["Apples",["R065","R064","R101","R182","R223","R224","R225","R258","R257","R264","R252","R253","R254","R301","R319"]],["Apricots",["R288"]],["Asparagus",["R059"]],["Bacon",["R005","R088"]],["Baking powder",["R113","R129","R124","R126","R138","R133","R141","R130","R134","R137","R132","R158","R175","R155","R154","R160","R164","R159","R165","R166","R168","R171","R383","R163","R167","R162","R169","R172","R187","R190","R204","R206","R184","R223","R217","R213","R214","R377"]],["Baking soda",["R006","R008","R068","R093","R117","R118","R113","R370","R128","R121","R126","R125","R136","R142","R145","R143","R144","R135","R151","R148","R170","R175","R156","R152","R176","R382","R146","R147","R150","R161","R165","R166","R157","R149","R167","R186","R188","R204","R205","R185","R196","R197","R183","R194","R191","R193","R198","R192","R207","R189","R184","R195","R216","R208","R211","R210","R221","R222","R209","R250","R249","R269","R273","R321"]],["Bananas",["R102","R241"]],["Bay leaf",["R047","R373"]],["Beans",["R005","R013","R004","R068","R369"]],["Beef",["R015","R041","R045","R047","R025","R184","R253","R336","R343","R035","R034","R341"]],["Beef extract",["R047"]],["Beef suet",["R025"]],["Beer or ale",["R086"]],["Blackberries",["R054"]],["Brandy",["R050","R216","R208","R210","R229","R231","R253","R254","R339"]],["Bread and bread crumbs",["R001","R013","R015","R030","R041","R039","R027","R028","R029","R034","R031","R026","R059","R067","R061","R064","R072","R076","R073","R385","R075","R384","R082","R078","R084","R085","R087","R086","R091","R094","R089","R098","R372","R092","R096","R112","R122","R125","R138","R215","R216","R224","R209","R234","R250","R344"]],["Bread dough",["R119","R122","R120","R125"]],["Brown sugar",["R111","R148","R156","R152","R146","R150","R166","R184","R293","R295","R298","R304","R302","R325","R331","R143"]],["Buckwheat",["R136"]],["Butter",["R001","R009","R007","R011","R010","R006","R008","R018","R023","R022","R019","R021","R020","R030","R043","R032","R037","R039","R027","R046","R036","R028","R029","R031","R038","R060","R067","R061","R066","R364","R070","R368","R058","R057","R056","R064","R063","R069","R072","R076","R073","R385","R079","R384","R077","R078","R085","R083","R086","R090","R091","R094","R089","R373","R093","R098","R088","R097","R092","R095","R096","R103","R101","R108","R109","R116","R119","R113","R129","R370","R122","R123","R121","R120","R124","R126","R125","R142","R145","R133","R143","R144","R140","R130","R134","R135","R137","R132","R153","R151","R177","R148","R158","R156","R155","R152","R382","R146","R147","R154","R160","R164","R150","R159","R161","R165","R166","R149","R383","R163","R162","R172","R186","R187","R190","R188","R203","R206","R199","R185","R183","R194","R191","R200","R198","R192","R207","R184","R195","R215","R223","R216","R224","R226","R217","R208","R210","R221","R222","R376","R213","R214","R218","R219","R230","R228","R229","R232","R231","R233","R234","R240","R251","R257","R261","R381","R254","R378","R249","R377","R268","R259","R256","R269","R365","R323","R326","R333","R328","R322","R327","R321","R324","R325","R331"]],["Butternuts",["R332"]],["Cabbage",["R061","R110","R303","R298"]],["Capers",["R044"]],["Carrots",["R015","R047","R025","R069"]],["Cauliflower",["R066","R290"]],["Cayenne",["R022","R064","R072","R073","R385","R084","R083","R086","R089","R107","R104"]],["Celery",["R016","R047","R101","R104","R366"]],["Celery salt",["R031","R064","R096","R100"]],["Celery seed",["R303"]],["Champagne",["R347"]],["Cheese",["R001","R070","R084","R085","R083","R087","R086","R090","R089"]],["Cherries",["R236","R307"]],["Chicken",["R022","R027","R040","R036","R069","R385","R079","R081","R103","R340"]],["Chives",["R079"]],["Chocolate",["R151","R177","R375","R152","R201","R241","R267","R271","R365","R333","R330","R328","R325"]],["Cider",["R252","R253","R254"]],["Cider vinegar",["R051","R296","R304"]],["Cinnamon",["R040","R119","R120","R124","R148","R156","R147","R150","R166","R149","R191","R216","R210","R209","R229","R258","R257","R252","R253","R254","R378","R255","R256","R294","R295","R292","R299","R297","R298","R304","R300","R301","R308"]],["Citron",["R182","R166","R208","R252","R311"]],["Clams",["R012"]],["Cloves",["R005","R003","R040","R064","R148","R156","R147","R150","R166","R149","R210","R209","R252","R253","R254","R378","R291","R294","R295","R292","R299","R297","R298","R304","R300","R301","R308"]],["Coconut (cocoanut)",["R158","R182","R226","R220","R262","R326","R334"]],["Coffee",["R049","R048","R182","R248","R246","R284","R280","R279","R330"]],["Corn",["R009","R364","R058","R133","R141"]],["Cornmeal (Indian meal)",["R117","R142","R145","R143","R144"]],["Cornstarch",["R006","R004","R019","R038","R069","R109","R177","R154","R172","R230","R241","R240","R260","R267","R268","R256","R283"]],["Crackers",["R012","R013","R011","R008","R023","R019","R041","R037","R045","R036","R070","R087","R201","R215","R224","R262","R378"]],["Cranberries",["R260","R252","R380","R317"]],["Cream",["R016","R009","R007","R002","R003","R023","R022","R021","R043","R027","R045","R046","R067","R070","R058","R057","R063","R369","R072","R076","R073","R385","R077","R082","R087","R088","R097","R101","R105","R108","R109","R100","R128","R151","R375","R148","R170","R175","R157","R167","R190","R188","R204","R207","R189","R224","R225","R221","R212","R213","R214","R218","R219","R248","R247","R244","R242","R241","R246","R235","R239","R236","R265","R250","R257","R264","R255","R266","R282","R284","R280","R365","R279","R277","R283","R270","R273","R281","R289","R275","R276","R278","R272","R318","R323","R328","R332","R325","R346"]],["Cream of tartar",["R118","R145","R153","R151","R170","R176","R382","R146","R161","R157","R173","R210","R209","R249","R269","R322","R327"]],["Cucumbers",["R018","R044","R105","R366","R100","R291","R296","R290","R292"]],["Currants",["R124","R125","R147","R150","R208","R221","R214","R243","R253","R312","R320","R308"]],["Dandelion blossoms",["R055"]],["Eggs",["R005","R001","R002","R004","R003","R022","R019","R043","R041","R037","R039","R027","R044","R031","R033","R049","R048","R067","R061","R066","R364","R058","R064","R063","R076","R073","R385","R079","R081","R074","R384","R077","R082","R078","R084","R085","R083","R086","R090","R091","R094","R089","R373","R093","R098","R088","R372","R097","R092","R095","R096","R103","R110","R102","R107","R101","R105","R108","R109","R100","R119","R370","R122","R123","R120","R126","R125","R138","R142","R145","R133","R141","R143","R139","R140","R130","R131","R134","R135","R137","R132","R153","R179","R151","R177","R158","R170","R175","R156","R155","R152","R176","R382","R147","R154","R160","R164","R150","R159","R181","R161","R182","R165","R166","R157","R149","R168","R171","R383","R173","R163","R167","R162","R169","R172","R186","R187","R190","R188","R203","R204","R205","R206","R199","R197","R183","R194","R191","R202","R201","R192","R189","R184","R195","R215","R216","R226","R217","R210","R221","R222","R212","R376","R213","R214","R220","R219","R227","R247","R244","R241","R240","R243","R238","R237","R245","R239","R236","R265","R267","R261","R381","R262","R264","R378","R263","R255","R259","R266","R256","R269","R282","R279","R283","R288","R270","R281","R286","R272","R334","R329","R338","R339","R337"]],["Essence of pepsin",["R236","R346"]],["Fat (for frying)",["R033","R065","R064","R073","R385","R082","R084","R098"]],["Figs",["R382","R182"]],["Fish",["R017","R018","R021","R020","R076","R075","R384","R077","R367"]],["Flavouring or extract",["R179","R155","R159","R182","R165","R171","R383","R173","R186","R187","R202","R376","R228","R244","R240","R243","R267","R252","R271","R270","R272","R321"]],["Flour",["R012","R009","R007","R015","R010","R004","R021","R020","R030","R043","R027","R028","R034","R031","R033","R066","R364","R368","R072","R073","R385","R079","R083","R090","R373","R093","R098","R101","R100","R116","R117","R114","R118","R113","R374","R111","R129","R370","R123","R128","R121","R120","R124","R126","R125","R138","R136","R142","R145","R133","R141","R143","R144","R139","R140","R130","R131","R134","R135","R137","R132","R153","R151","R148","R158","R170","R175","R156","R155","R152","R176","R146","R147","R154","R160","R164","R150","R159","R161","R182","R165","R166","R157","R149","R168","R171","R383","R173","R163","R167","R162","R169","R172","R186","R187","R188","R203","R204","R205","R206","R199","R185","R196","R197","R183","R194","R191","R193","R200","R198","R192","R207","R189","R184","R195","R223","R217","R208","R211","R210","R221","R222","R376","R213","R214","R209","R232","R240","R238","R258","R250","R251","R261","R381","R380","R249","R377","R255","R259","R269","R290","R334"]],["Fruit (unspecified)",["R099","R221","R288"]],["Gelatine",["R047","R081","R074","R248","R247","R241","R246","R235","R273","R287","R316","R347","R342","R345"]],["Geranium leaves",["R319"]],["Giblets",["R028"]],["Ginger",["R111","R185","R196","R197","R183","R194","R198","R195","R255","R256","R293","R299","R298","R302","R318","R311"]],["Glycerine",["R321"]],["Graham flour or meal",["R116","R117","R118","R128","R211"]],["Granulated sugar",["R182","R166","R168","R383","R284","R280","R283","R318","R333","R322","R327","R332","R324"]],["Grapes",["R053","R297"]],["Halibut",["R076","R367"]],["Ham",["R003","R026","R079","R372","R092"]],["Hickory nuts",["R160"]],["Honey",["R050"]],["Hops",["R111","R112"]],["Horehound (hoarhound)",["R327"]],["Horseradish",["R045","R046","R294","R303","R298"]],["Jam or jelly",["R182","R166","R225","R221","R214","R243","R269","R309","R315"]],["Kitchen Bouquet",["R005","R014","R037","R047"]],["Lamb",["R025","R079"]],["Lard",["R020","R035","R062","R075","R078","R126","R141","R203","R204","R205","R196","R193","R198","R184","R223","R251"]],["Lemon extract",["R159","R171","R383","R252"]],["Lemons",["R005","R014","R004","R018","R019","R020","R039","R047","R055","R052","R076","R073","R385","R074","R384","R095","R102","R107","R140","R155","R176","R164","R159","R182","R157","R168","R171","R383","R169","R172","R226","R210","R228","R232","R241","R240","R243","R237","R261","R381","R262","R252","R253","R254","R268","R269","R288","R287","R285","R289","R286","R302","R318","R311","R313","R316","R319","R335","R329","R331","R347","R345"]],["Lettuce",["R103","R367","R366"]],["Lobster",["R018","R022"]],["Macaroni",["R070"]],["Mace",["R003","R254","R299","R298"]],["Madeira",["R022"]],["Maple sugar",["R181","R323","R332"]],["Maple syrup",["R098","R141","R252","R282","R281"]],["Marjoram",["R026"]],["Mayonnaise",["R367","R101","R366"]],["Meat",["R003","R018","R022","R035","R037","R039","R042","R040","R036","R047","R025","R069","R076","R079","R092","R252","R254","R343","R340"]],["Milk",["R016","R012","R001","R009","R007","R011","R010","R002","R006","R008","R004","R019","R030","R027","R031","R067","R061","R066","R364","R070","R368","R063","R076","R079","R085","R083","R090","R091","R373","R098","R372","R092","R108","R100","R117","R114","R118","R113","R374","R111","R129","R370","R123","R128","R121","R124","R126","R125","R138","R142","R145","R133","R141","R143","R144","R139","R140","R130","R131","R134","R135","R137","R132","R180","R151","R177","R158","R156","R155","R152","R382","R178","R146","R147","R154","R164","R150","R159","R161","R182","R165","R166","R149","R163","R162","R187","R190","R204","R205","R206","R183","R191","R207","R215","R223","R216","R226","R217","R208","R211","R210","R222","R376","R213","R214","R218","R209","R220","R219","R247","R241","R240","R235","R243","R238","R237","R245","R236","R265","R267","R263","R255","R256","R269","R365","R279","R277","R283","R270","R285","R275","R272","R326","R333","R338","R339","R346","R348"]],["Molasses",["R116","R117","R118","R148","R146","R166","R149","R185","R196","R197","R183","R193","R200","R198","R184","R208","R211","R210","R222","R209","R260","R252","R253","R254","R378","R333","R321","R325","R331"]],["Mushrooms",["R079","R082"]],["Mustard",["R013","R045","R044","R068","R086","R095","R103","R107","R101","R105","R108","R109","R100","R291","R296","R293","R290","R299","R303","R298"]],["Mustard seed",["R291","R296","R293","R303"]],["Nutmeg",["R039","R385","R149","R163","R188","R204","R205","R206","R191","R192","R223","R216","R224","R211","R210","R209","R245","R265","R254","R378","R266","R294"]],["Nuts (unspecified)",["R101","R161","R199","R326"]],["Oil",["R017","R019","R044","R048","R103","R106","R107","R104","R140"]],["Olive oil",["R017","R104","R140"]],["Olives",["R017","R044","R104","R140"]],["Onions",["R001","R015","R003","R030","R035","R040","R036","R047","R025","R044","R031","R056","R064","R069","R096","R100","R291","R293","R290","R295","R299","R303","R298","R304"]],["Orange extract",["R182"]],["Oranges",["R055","R099","R102","R161","R182","R241","R253","R263","R289","R312","R313","R320","R316","R309","R335","R342"]],["Oysters",["R011","R023","R072"]],["Paprika",["R022","R086"]],["Parsley",["R018","R019","R020","R044","R026","R056","R073","R385","R079","R384","R373","R088","R092"]],["Partridge",["R030","R031"]],["Peach brandy",["R050"]],["Peaches",["R233","R241","R275","R276"]],["Peanuts",["R120","R192","R324"]],["Pears",["R318"]],["Peas",["R007","R057"]],["Pepper",["R012","R001","R009","R007","R013","R011","R015","R010","R006","R008","R004","R023","R019","R030","R043","R041","R035","R032","R037","R039","R042","R027","R040","R045","R036","R047","R028","R029","R025","R044","R031","R026","R060","R067","R061","R364","R070","R368","R058","R057","R064","R076","R081","R074","R075","R384","R077","R078","R085","R086","R090","R091","R093","R088","R092","R095","R096","R103","R101","R109","R104","R100","R253","R295","R297","R298","R304","R302","R336","R341","R340"]],["Peppergrass",["R088"]],["Peppers (red or green)",["R290","R295","R299","R303","R298"]],["Pineapple",["R102","R237","R274","R286","R310","R314"]],["Plums",["R305"]],["Pork",["R005","R012","R004","R020","R041","R040","R031","R033","R068","R065","R254"]],["Potatoes",["R012","R010","R368","R062","R056","R064","R063","R077","R105","R100","R111","R112"]],["Powdered sugar",["R045","R044","R102","R153","R375","R178","R199","R202","R222","R229","R231","R234","R241","R283","R329"]],["Prunes",["R212","R239"]],["Pumpkin",["R255"]],["Radishes",["R100"]],["Raisins",["R146","R147","R150","R161","R182","R166","R191","R208","R211","R210","R222","R213","R214","R209","R252","R253","R254","R380","R378","R268","R266","R283","R288","R312","R320"]],["Raspberries",["R051","R214","R233","R320","R315","R052"]],["Rhubarb",["R259","R309","R310"]],["Rice",["R037","R036","R069","R134","R218","R234","R263","R336"]],["Rose water",["R202"]],["Rum",["R236"]],["Rye flour or meal",["R117"]],["Sage",["R041","R042","R028","R029","R031","R026"]],["Sago",["R002"]],["Saleratus",["R190"]],["Salmon",["R019","R073","R074","R075","R384"]],["Salt",["R014","R012","R001","R009","R007","R013","R011","R015","R010","R006","R008","R004","R017","R018","R023","R022","R019","R021","R020","R030","R043","R041","R035","R032","R037","R039","R042","R027","R040","R045","R036","R047","R028","R029","R025","R044","R031","R026","R038","R033","R059","R068","R060","R067","R061","R364","R070","R368","R062","R058","R057","R064","R063","R369","R069","R072","R076","R073","R385","R081","R074","R075","R384","R077","R078","R084","R085","R083","R086","R090","R091","R089","R093","R088","R097","R092","R095","R096","R103","R106","R102","R367","R107","R101","R108","R109","R104","R100","R116","R117","R114","R118","R113","R374","R111","R112","R129","R128","R121","R124","R126","R138","R136","R145","R133","R141","R144","R139","R140","R130","R131","R134","R135","R137","R151","R175","R156","R150","R182","R165","R171","R173","R162","R186","R204","R205","R206","R196","R193","R207","R189","R184","R215","R223","R224","R211","R210","R376","R218","R209","R219","R247","R237","R245","R258","R250","R264","R252","R253","R377","R255","R268","R282","R284","R280","R291","R296","R293","R295","R292","R299","R303","R297","R298","R304","R302","R336","R341","R343","R340","R348"]],["Salt pork",["R012","R004","R041","R033","R068"]],["Savory",["R040","R031"]],["Sherry",["R004","R022","R040","R047","R099","R216","R376","R228","R236","R339","R346","R342","R345"]],["Shortening",["R184","R251"]],["Shrimp",["R018"]],["Sour cream",["R105","R128","R175","R157","R167","R190","R204","R207","R189","R221","R250","R266","R273"]],["Sour milk",["R117","R118","R128","R142","R143","R135","R156","R147","R150","R165","R149","R205","R183","R207","R208","R211","R144"]],["Spices (unspecified)",["R148","R184","R296","R293"]],["Squash",["R060","R067","R256"]],["Stock or broth",["R014","R016","R012","R007","R002","R003","R043","R040","R025","R031","R109"]],["Strawberries",["R233","R234","R241","R236","R277","R283","R278","R315","R052"]],["String beans",["R369"]],["Suet",["R025","R204","R210","R209","R252","R253"]],["Sugar",["R045","R044","R054","R055","R053","R052","R051","R068","R097","R099","R110","R102","R101","R105","R108","R119","R114","R118","R113","R111","R112","R370","R123","R128","R121","R120","R124","R125","R138","R142","R145","R143","R144","R140","R153","R179","R180","R151","R177","R375","R148","R158","R170","R175","R156","R155","R152","R176","R382","R178","R146","R147","R154","R160","R164","R150","R159","R181","R161","R182","R165","R166","R157","R149","R168","R171","R383","R173","R163","R167","R162","R169","R172","R186","R187","R190","R188","R203","R204","R205","R206","R199","R196","R197","R183","R194","R191","R202","R201","R200","R198","R192","R189","R184","R195","R215","R223","R216","R224","R226","R217","R208","R225","R210","R221","R222","R212","R376","R213","R214","R218","R220","R219","R230","R228","R227","R229","R232","R231","R233","R234","R248","R247","R244","R241","R246","R240","R235","R243","R238","R237","R245","R239","R236","R258","R260","R265","R267","R257","R261","R381","R262","R264","R252","R253","R380","R378","R263","R255","R268","R259","R266","R256","R269","R282","R284","R280","R365","R277","R283","R288","R270","R287","R285","R289","R275","R272","R291","R296","R293","R294","R290","R295","R292","R299","R303","R297","R298","R304","R302","R300","R301","R318","R311","R317","R312","R313","R320","R316","R314","R309","R310","R308","R315","R319","R306","R307","R335","R323","R326","R333","R330","R328","R334","R322","R329","R327","R332","R321","R324","R325","R331","R347","R338","R339","R346","R345"]],["Sweet milk",["R010","R108","R129","R142","R145","R141","R144","R134","R151","R155","R152","R166","R163","R190","R206","R191","R207","R216","R217","R213","R218","R219","R235","R269"]],["Sweetbreads",["R082"]],["Tapioca",["R220","R219","R237","R348"]],["Thyme",["R003"]],["Tomatoes",["R013","R006","R008","R037","R036","R038","R069","R080","R093","R104","R366","R293","R294","R290","R295","R299","R298","R304","R302","R300","R301"]],["Tongue",["R079","R080"]],["Tripe",["R032","R033"]],["Trout",["R021","R020"]],["Turkey",["R028","R029"]],["Turmeric",["R303"]],["Turnips",["R015"]],["Vanilla",["R153","R375","R175","R152","R157","R172","R201","R215","R376","R218","R247","R241","R240","R235","R243","R267","R380","R282","R271","R365","R283","R274","R272","R326","R328","R325","R346"]],["Vanilla extract",["R272"]],["Veal",["R003","R025","R026","R069","R079","R078"]],["Venison",["R253"]],["Vinegar",["R045","R046","R044","R033","R051","R097","R103","R110","R106","R101","R105","R108","R109","R104","R100","R140","R197","R198","R378","R266","R291","R296","R293","R294","R290","R295","R292","R299","R303","R297","R304","R300","R308"]],["Walnuts",["R099","R182","R162","R201","R283","R323"]],["Watercress",["R088"]],["Wheat flour / entire wheat",["R117","R114"]],["Whisky",["R253"]],["White sugar",["R143","R149","R215","R313","R325"]],["Wine",["R146","R161","R216","R211","R210","R221","R209","R231","R239","R236","R254","R338","R346","R342"]],["Worcestershire sauce",["R041","R095","R106"]],["Yeast",["R055","R116","R114","R113","R374","R111","R112","R370","R123","R121","R126","R136","R131"]]];
    const sourceById=new Map(recipes.map(r=>[r.id,r]));
    const entries=ingredientIndex.map(([name,ids])=>({name,items:ids.map(id=>sourceById.get(id)).filter(Boolean).sort((a,b)=>a.title.localeCompare(b.title)||Number(a.page_start)-Number(b.page_start))})).filter(e=>e.items.length);
    const search=$('ingredientSearch'),sort=$('ingredientSort'),root=$('ingredientList'),results=$('ingredientRecipes'),more=$('ingredientMore');
    const normalizeIngredient=s=>s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9\s]/g,' ').replace(/\s+/g,' ').trim();
    const pageSize=30;
    let active=null,shown=0,buttons=new Map();
    const featuredButtons=new Map();
    function showMoreIngredients(){
      if(!active)return;
      const next=active.items.slice(shown,shown+pageSize);
      for(const r of next)results.append(recipeRow(r,true,false));
      shown+=next.length;
      $('ingredientRecipeCount').textContent=active.items.length+(active.items.length===1?' catalog entry':' catalog entries')+(shown<active.items.length?' · showing '+shown:'');
      more.hidden=shown>=active.items.length;
      if(!more.hidden)more.textContent='Show more recipes ('+(active.items.length-shown)+' remaining)';
    }
    function selectIngredient(entry){
      active=entry;shown=0;results.replaceChildren();
      for(const [name,button] of buttons){const isActive=entry?.name===name;button.classList.toggle('active',isActive);button.setAttribute('aria-pressed',String(isActive));}
      for(const [name,button] of featuredButtons)button.setAttribute('aria-pressed',String(entry?.name===name));
      if(!entry){$('ingredientTitle').textContent='No matching ingredients';$('ingredientRecipeCount').textContent='';more.hidden=true;return;}
      $('ingredientTitle').textContent=entry.name;
      showMoreIngredients();
    }
    function renderIngredientList(){
      const terms=normalizeIngredient(search.value).split(' ').filter(Boolean);
      const matches=entries.filter(e=>terms.every(t=>normalizeIngredient(e.name).includes(t)));
      matches.sort((a,b)=>sort.value==='count'?(b.items.length-a.items.length||a.name.localeCompare(b.name)):a.name.localeCompare(b.name));
      const selected=matches.find(e=>e.name===active?.name)||matches[0]||null;
      root.replaceChildren();buttons=new Map();
      $('ingredientCount').textContent=matches.length+(matches.length===1?' ingredient':' ingredients')+(matches.length===entries.length?'':' of '+entries.length);
      if(!matches.length)root.append(node('p','smallnote','Try another ingredient name.'));
      for(const entry of matches){
        const b=node('button','');b.type='button';
        b.append(node('span','',entry.name),node('small','',String(entry.items.length)));
        b.addEventListener('click',()=>selectIngredient(entry));buttons.set(entry.name,b);root.append(b);
      }
      root.scrollTop=0;
      selectIngredient(selected);
      if(selected&&sort.value==='count'&&!terms.length&&matches[0]!==selected){const b=buttons.get(selected.name);if(b)root.scrollTop=Math.max(0,b.offsetTop-root.offsetTop);}
    }
    const highlights=$('pantryHighlights'),highlightGrid=$('pantryHighlightsGrid');
    if(highlights&&highlightGrid){
      for(const name of ['Sugar','Butter','Molasses','Sour milk','Lard']){
        const entry=entries.find(e=>e.name===name);if(!entry)continue;
        const b=node('button','pantry-highlight');b.type='button';
        b.append(node('strong','',String(entry.items.length)),node('span','',entry.name));
        b.setAttribute('aria-label',entry.name+', '+entry.items.length+' catalog entries');
        b.setAttribute('aria-pressed','false');
        b.addEventListener('click',()=>{
          search.value=entry.name;
          active=entry;
          renderIngredientList();
          $('ingredientTitle').scrollIntoView({block:'start',behavior:'auto'});
        });
        featuredButtons.set(name,b);highlightGrid.append(b);
      }
      highlights.hidden=!featuredButtons.size;
    }
    const clear=$('ingredientClear');
    if(clear)clear.addEventListener('click',()=>{
      search.value='';
      active=null;
      renderIngredientList();
      $('ingredients').scrollIntoView({block:'start',behavior:'auto'});
    });
    search.addEventListener('input',renderIngredientList);
    sort.addEventListener('change',()=>{active=null;renderIngredientList()});
    more.addEventListener('click',showMoreIngredients);
    renderIngredientList();
  }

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
