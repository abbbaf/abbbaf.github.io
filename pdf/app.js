import {loadFile,render,outputPDF,extractPage,ocrWorker} from './documents.js';
import {pageNumbers,rowsIn,detectCuts,makeGrid,checks,workbook} from './tables.js';
const $=id=>document.getElementById(id);
let pages=[], selected=new Set(), history=[], pending={action:'append'}, busy=false, excelMode=false, models=[], dirty=false, mode='', dragId='';
const thumbs=new Map();
function status(msg,error=false){$('status').textContent=msg;$('status').classList.toggle('error',error)}
function update(){
  const n=selected.size, has=!!pages.length;
  $('count').textContent=pages.length+' עמודים · '+n+' נבחרו';
  $('drop').hidden=has;
  $('workspace').hidden=$('pageTools').hidden=!has;
  $('undo').hidden=!history.length;
  for(const card of $('cards').children){
    const active=selected.has(card.dataset.id);
    card.classList.toggle('selected',active);
    card.querySelector('.page-preview').setAttribute('aria-pressed',active);
    card.querySelector('.page-actions').hidden=!active;
  }
  $('review').hidden=$('reviewTools').hidden=!models.length;
}
async function run(fn){
  if(busy)return;
  busy=true;
  const main=document.querySelector('main');main.inert=true;
  try{await fn()}catch(e){status(e.message||String(e),true);console.error(e)}finally{main.inert=false;busy=false;update()}
}
function ask(title,help,value=''){
  $('dTitle').textContent=title;$('dHelp').textContent=help;$('answer').value=value;
  const d=$('dialog'); d.returnValue='cancel';d.showModal();
  return new Promise(resolve=>d.addEventListener('close',()=>resolve(d.returnValue==='ok'?$('answer').value:null),{once:true}));
}
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000)}
function allowReset(){return !dirty||confirm('השינוי יחליף את טבלת הבדיקה ואת העריכות שבוצעו בה. להמשיך?')}
function clearReview(){models=[];dirty=false;mode='';$('grid').replaceChildren();$('scan').removeAttribute('src')}
function commit(next,ids=[]){
  if(!allowReset())return false;
  history.push({pages,selected:[...selected]});if(history.length>20)history.shift();
  pages=next;selected=new Set(ids);clearReview();drawCards();return true;
}
const observer=new IntersectionObserver(entries=>{for(const {target,isIntersecting} of entries)if(isIntersecting){observer.unobserve(target);thumbnail(target)}},{rootMargin:'200px'});
async function thumbnail(card){
  const e=pages.find(p=>p.id===card.dataset.id);if(!e)return;
  const key=e.id+'/'+e.rot;
  try{
    if(!thumbs.has(key))thumbs.set(key,render(e,240).then(v=>v.canvas.toDataURL('image/jpeg',.65)));
    card.querySelector('img').src=await thumbs.get(key);
  }catch(err){thumbs.delete(key);card.querySelector('img').alt='תצוגה מקדימה אינה זמינה'}
}
function drawCards(){
  observer.disconnect();const box=$('cards');box.replaceChildren();
  const keep=new Set([...pages,...history.flatMap(s=>s.pages)].map(p=>p.id+'/'+p.rot));
  for(const key of thumbs.keys())if(!keep.has(key))thumbs.delete(key);
  pages.forEach((e,i)=>{
    const card=$('pageCard').content.firstElementChild.cloneNode(true);
    const preview=card.querySelector('.page-preview');
    card.dataset.id=e.id;
    const label='עמוד '+(i+1);
    card.querySelector('b').textContent=label;
    const file=card.querySelector('small');
    file.title=file.textContent=e.src.name+' · '+e.n;
    const downloadPage=card.querySelector('.download-page');
    downloadPage.setAttribute('aria-label',downloadPage.title='הורדת '+label);
    downloadPage.onclick=()=>run(async()=>download(await outputPDF([e]),'עמוד-'+(i+1)+'.pdf'));
    const replace=card.querySelector('.replace-page'), remove=card.querySelector('.delete-page');
    replace.setAttribute('aria-label',replace.title='החלפת '+label);
    remove.setAttribute('aria-label',remove.title='מחיקת '+label);
    replace.onclick=()=>choose('replace',e.id);
    remove.onclick=()=>commit(pages.filter(p=>p.id!==e.id),[...selected].filter(id=>id!==e.id));
    box.append(card);observer.observe(card);
    preview.onclick=()=>{
      const wasSelected=selected.has(e.id);
      selected.clear();
      if(!wasSelected)selected.add(e.id);
      update();
    };
    preview.ondragstart=ev=>{
      dragId=e.id;ev.dataTransfer.effectAllowed='move';ev.dataTransfer.setData('text/plain',dragId);
    };
    preview.ondragend=()=>{dragId='';box.querySelector('.drop-target')?.classList.remove('drop-target')};
    card.ondragover=ev=>{
      if(!dragId)return;
      ev.preventDefault();ev.dataTransfer.dropEffect='move';
      card.classList.toggle('drop-target',dragId!==e.id);
    };
    card.ondragleave=ev=>{if(!card.contains(ev.relatedTarget))card.classList.remove('drop-target')};
    card.ondrop=ev=>{
      if(!dragId)return;
      ev.preventDefault();ev.stopPropagation();
      const from=pages.findIndex(p=>p.id===dragId);dragId='';card.classList.remove('drop-target');
      if(from!==i && from>=0)move(from,i);
    };
    // Follow visual order in the RTL grid for keyboard users.
    preview.onkeydown=ev=>{
      if(!ev.altKey || !['ArrowLeft','ArrowRight'].includes(ev.key))return;
      ev.preventDefault();move(i,i+(ev.key==='ArrowLeft'?1:-1));
      box.querySelector('[data-id="'+e.id+'"] .page-preview')?.focus();
    };
  });update();
}
function move(from,to){if(to<0||to>=pages.length)return;const next=[...pages];const [item]=next.splice(from,1);next.splice(to,0,item);commit(next,[item.id])}
function choose(action,targetId){pending={action,targetId};$('files').multiple=action!=='replace';$('files').value='';$('files').click()}
async function ingest(files,{action,targetId}){
  if(!files.length)return;status('קורא קבצים…');
  let incoming=[];
  for(const file of files)incoming.push(...await loadFile(file,$('size').value));
  const idx=pages.findIndex(p=>p.id===targetId),next=[...pages];
  if(action!=='append' && idx<0)throw Error('העמוד המבוקש אינו זמין');
  if(action==='replace'){
    if(incoming.length>1){
      const answer=await ask('בחירת עמוד חלופי','מספר העמוד במסמך החדש (1–'+incoming.length+')','1');
      if(answer===null){status('ההחלפה בוטלה');return}
      const ns=pageNumbers(answer,incoming.length);if(ns.length!==1)throw Error('יש לבחור עמוד חלופי אחד');incoming=[incoming[ns[0]-1]];
    }
    next.splice(idx,1,...incoming);
  }else next.push(...incoming);
  if(!commit(next,action==='replace'?[...selected].map(id=>id===targetId?incoming[0].id:id):[]))return;
  if(excelMode)await extractTables();else status('הקבצים נקראו');
}
$('files').onchange=e=>run(()=>ingest([...e.target.files],pending));
$('add').onclick=$('choose').onclick=()=>choose('append');
window.addEventListener('dragover',e=>e.preventDefault());
window.addEventListener('drop',e=>{e.preventDefault();if(e.dataTransfer.files.length)run(()=>ingest([...e.dataTransfer.files],{action:'append'}))});
$('undo').onclick=()=>{if(!allowReset())return;const old=history.pop();pages=old.pages;selected=new Set(old.selected);clearReview();drawCards()};
$('save').onclick=()=>run(async()=>download(await outputPDF(pages),'מסמך-מאוחד.pdf'));
$('split').onclick=()=>run(async()=>{
  const zip=new JSZip();
  const digits=String(pages.length).length;
  for(const [i,page] of pages.entries()){
    const number=String(i+1).padStart(digits,'0');
    const pdf=await outputPDF([page]);
    zip.file('עמוד-'+number+'.pdf',await pdf.arrayBuffer());
  }
  download(await zip.generateAsync({type:'blob'}),'עמודים.zip');
});
function tab(excel){
  excelMode=excel;
  $('organizer').hidden=$('organizerTools').hidden=excel;
  $('excel').hidden=$('excelTools').hidden=!excel;
  $('orgTab').setAttribute('aria-pressed',!excel);
  $('excelTab').setAttribute('aria-pressed',excel);
  if(excel && pages.length && !models.length)return run(extractTables);
  status(excel&&!pages.length?'יש להוסיף קבצים כדי להתחיל':'מוכן');
}
$('orgTab').onclick=()=>tab(false);$('excelTab').onclick=()=>tab(true);
function current(){return models[Number($('reviewPage').value)]}
const rtl=()=>$('rtl').checked;
function rebuild(m){m.grid=makeGrid(m,rtl())}
function auto(m){m.cuts=detectCuts(rowsIn(m.words,m.area));rebuild(m)}
async function extractTables(){
  const ns=pageNumbers($('xr').value,pages.length), results=[];let worker;
  try{
    for(const n of ns){
      status('מחלץ עמוד '+n+' מתוך '+pages.length+'…');
      const m=await extractPage(pages[n-1],n,{force:$('force').checked},async()=>worker||=await ocrWorker($('lang').value));
      auto(m);results.push(m);
    }
  }finally{if(worker)await worker.terminate()}
  models=results;dirty=false;$('reviewPage').replaceChildren(...models.map((m,i)=>new Option(m.num+' · '+m.name,i)));display();
  status('החילוץ הסתיים. בדקו את התאמת הסכומים לעמודות לפני הייצוא.');
  for(const input of extractionSettings)input.defaultValueForReview=input.type==='checkbox'?input.checked:input.value;
}
const extractionSettings=[$('xr'),$('lang'),$('force')];
for(const input of extractionSettings)input.onchange=()=>run(async()=>{
  if(!excelMode || !pages.length)return;
  try{
    if(allowReset())await extractTables();
  }finally{
    if(models.length){
      if(input.type==='checkbox')input.checked=input.defaultValueForReview;
      else input.value=input.defaultValueForReview;
    }
  }
});
function rect(node,box){Object.assign(node.style,{left:box.x*100+'%',top:box.y*100+'%',width:(box.r-box.x)*100+'%',height:(box.b-box.y)*100+'%'})}
function boxAt(box,cls){const div=document.createElement('div');div.className='box '+cls;rect(div,box);$('overlay').append(div);return div}
function norm(ev){const b=$('overlay').getBoundingClientRect();return [Math.min(1,Math.max(0,(ev.clientX-b.left)/b.width)),Math.min(1,Math.max(0,(ev.clientY-b.top)/b.height))]}
function revised(m){rebuild(m);dirty=true;display()}
function allowGeometry(m){return !m.edited||confirm('שינוי החלוקה יבנה מחדש את התאים בעמוד זה ויחליף עריכות ידניות. להמשיך?')}
function display(){
  const m=current();if(!m)return;mode='';$('overlay').style.cursor='';$('source').style.touchAction='';$('scan').src=m.preview;
  const overlay=$('overlay');overlay.replaceChildren();boxAt(m.area,'region');
  for(const [i,cut] of m.cuts.entries()){
    const line=document.createElement('div');line.className='line';line.style.left=cut*100+'%';line.title='גרירה להזזה, לחיצה כפולה להסרה';overlay.append(line);
    line.onpointerdown=ev=>{if(mode)return;ev.stopPropagation();line.setPointerCapture(ev.pointerId);const initial=ev.clientX;
      line.onpointermove=e=>line.style.left=norm(e)[0]*100+'%';
      line.onpointerup=e=>{line.onpointermove=null;line.onpointerup=null;if(Math.abs(e.clientX-initial)<3){line.style.left=cut*100+'%';return}
        if(!allowGeometry(m)){display();return}m.edited=false;m.cuts[i]=Math.min(m.cuts[i+1]??m.area.r,Math.max(m.cuts[i-1]??m.area.x,norm(e)[0]));revised(m)};
    };
    line.ondblclick=()=>{if(!allowGeometry(m))return;m.edited=false;m.cuts.splice(i,1);revised(m)};
  }
  const table=document.createElement('table');table.dir=rtl()?'rtl':'ltr';
  for(const [i,row] of m.grid.entries()){
    const tr=table.insertRow(),h=document.createElement('th');h.textContent=i+1;tr.append(h);
    row.forEach((cell,j)=>{const input=document.createElement('input');input.dir='auto';input.value=cell.text;input.setAttribute('aria-label','שורה '+(i+1)+' עמודה '+(j+1));
      input.onfocus=()=>{overlay.querySelector('.highlight')?.remove();if(cell.box)boxAt(cell.box,'highlight')};
      input.oninput=()=>{cell.text=input.value;dirty=true;m.edited=true;updateChecks(m)};
      tr.insertCell().append(input);
    });
  }
  $('grid').replaceChildren(table);updateChecks(m);update();
}
function updateChecks(m){
 const msgs=checks(m.grid);$('checks').className=msgs.length?'warn':'';
 $('checks').textContent=!m.grid.length?'לא זוהה טקסט באזור זה. נסו שטח אחר או OCR.':msgs.length?'סכומי ביניים לבדיקה (מהכותרת או הסיכום האחרון): '+msgs.join(' / '):'';
}
$('reviewPage').onchange=display;
$('rtl').onchange=()=>{models.forEach(m=>m.grid.forEach(row=>row.reverse()));dirty=true;display()};
for(const [id,action,msg] of [['crop','crop','גררו מלבן סביב הטבלה במסמך המקור'],['addCol','cut','לחצו במקור במיקום הגבול החדש']])$(id).onclick=()=>{mode=action;$('overlay').style.cursor='crosshair';$('source').style.touchAction='none';status(msg)};
$('whole').onclick=()=>{const m=current();if(!allowGeometry(m))return;m.edited=false;m.area={x:0,y:0,r:1,b:1};auto(m);dirty=true;display()};
$('overlay').onpointerdown=ev=>{
  if(!mode)return;const m=current(),o=$('overlay'),[x,y]=norm(ev);
  if(!allowGeometry(m)){display();return}
  if(mode==='cut'){if(x>m.area.x&&x<m.area.r){m.edited=false;m.cuts.push(x);m.cuts.sort((a,b)=>a-b);revised(m)}return}
  o.setPointerCapture(ev.pointerId);const outline=boxAt({x,y,r:x,b:y},'region');
  const selection=e=>{const [r,b]=norm(e);return {x:Math.min(x,r),y:Math.min(y,b),r:Math.max(x,r),b:Math.max(y,b)}};
  o.onpointermove=e=>rect(outline,selection(e));o.onpointerup=e=>{o.onpointermove=null;o.onpointerup=null;const a=selection(e);if(a.r-a.x>.01&&a.b-a.y>.01){m.edited=false;m.area=a;auto(m);dirty=true}display()};
};
$('xlsx').onclick=()=>run(async()=>{
  if(!models.some(m=>m.grid.length))throw Error('אין שורות לייצוא');
  download(await workbook(models,{rtl:rtl(),join:$('join').checked,repeat:$('repeat').checked}),'טבלאות.xlsx');
});
update();

// Keep keyboard-focused pages and cells below the pinned controls at every zoom level.
const commandBar=document.querySelector('.command-bar');
new ResizeObserver(()=>{
  document.documentElement.style.scrollPaddingTop=(commandBar.offsetHeight+8)+'px';
}).observe(commandBar);
