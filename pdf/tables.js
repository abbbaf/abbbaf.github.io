export function pageNumbers(spec, count) {
  if (!spec.trim()) return Array.from({length:count}, (_,i)=>i+1);
  const numbers = new Set();
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    const first = Number(m?.[1]), last = Number(m?.[2] || first);
    if (!m || first < 1 || last < first || last > count) throw Error('טווח עמודים לא תקין: '+part);
    for (let n=first;n<=last;n++) numbers.add(n);
  }
  return [...numbers];
}
export function rowsIn(words, area) {
  const groups=[];
  for(const word of words.filter(w=>{const x=(w.x+w.r)/2,y=(w.y+w.b)/2;return x>=area.x&&x<=area.r&&y>=area.y&&y<=area.b}).sort((a,b)=>(a.y+a.b)-(b.y+b.b))){
    const mid=(word.y+word.b)/2, prev=groups.at(-1);
    if(prev && Math.abs(prev.mid-mid)<Math.max(.001,(word.b-word.y)*.58)) prev.words.push(word);
    else groups.push({mid,words:[word]});
  }
  return groups.map(g=>g.words.sort((a,b)=>a.x-b.x));
}
export function detectCuts(rows) {
  // Vote for whitespace shared by multiple rows. Headings may span several columns.
  const votes=new Array(400).fill(0);
  const useful=rows.filter(row=>row.length>1);
  for(const row of useful) for(let i=1;i<row.length;i++){
    const lo=row[i-1].r, hi=row[i].x;
    if(hi-lo<.025) continue;
    for(let j=Math.ceil(lo*400)+1;j<Math.floor(hi*400);j++) votes[j]++;
  }
  const cuts=[], need=Math.max(1,Math.ceil(useful.length*.45));
  for(let j=0;j<votes.length;){
    if(votes[j]<need){j++;continue}
    const start=j;
    while(j<votes.length && votes[j]>=need) j++;
    if(j-start>=5) cuts.push((start+j-1)/800);
  }
  return cuts;
}
export function makeGrid(model,rtl){
  return rowsIn(model.words,model.area).map(row=>{
    const cells=Array.from({length:model.cuts.length+1},()=>[]);
    for(const w of row){const x=(w.x+w.r)/2; cells[model.cuts.filter(c=>c<x).length].push(w)}
    const result=cells.map(words=>{
      const heb=words.some(w=>/[א-ת]/.test(w.t));
      const ordered=heb?[...words].reverse():words;
      return {text:ordered.map(w=>w.t).join(' '),box:words.length?{x:Math.min(...words.map(w=>w.x)),y:Math.min(...words.map(w=>w.y)),r:Math.max(...words.map(w=>w.r)),b:Math.max(...words.map(w=>w.b))}:null};
    });
    return rtl?result.reverse():result;
  });
}
export function numberValue(value){
  let s=value.trim().replace(/[\u200e\u200f]/g,'').replace(/−/g,'-');
  const negative=/^\(.*\)$/.test(s);
  if(negative) s=s.slice(1,-1).trim();
  if(!/^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/.test(s)||s.replace(/\D/g,'').length>15||(negative&&s.startsWith('-'))) return null;
  return Number(s.replaceAll(',',''))*(negative?-1:1);
}
export function checks(rows) {
  const messages=[], sums=new Map();
  for(const row of rows){
    const amounts=row.map(c=>c.text.trim()).filter(t=>numberValue(t)!==null);
    if(amounts.length && amounts.every(t=>/^(?:19|20)\d\d$/.test(t)) && !sums.size)continue;
    const total=row.some(c=>/^(?:total\b|subtotal\b|סה[״"׳']?כ(?:\s|$)|סך הכל)/i.test(c.text.trim()));
    row.forEach((c,i)=>{
      const n=numberValue(c.text); if(n===null) return;
      if(total && sums.has(i) && Math.abs(sums.get(i)-n)>.011) messages.push(c.text+' ≠ '+Number(sums.get(i).toFixed(2)));
      if(!total) sums.set(i,(sums.get(i)||0)+n);
    });
    if(total || row.every(c=>numberValue(c.text)===null)) sums.clear();
  }
  return messages;
}
const xml=s=>String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function letter(n){let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s}
export async function workbook(models,{rtl,join,repeat}){
  const sheets=[], refs=[];
  for(const [idx,m] of models.entries()){
    const name=join?'נתונים':'עמוד '+m.num;
    let sheet=join?sheets[0]:null;
    if(!sheet){sheet={name,rows:[]};sheets.push(sheet)}
    const raw=m.grid.map(r=>r.map(c=>c.text));
    const skip=join&&repeat&&idx>0&&raw[0]&&JSON.stringify(raw[0])===JSON.stringify(sheet.rows[0]);
    const start=sheet.rows.length+1;
    sheet.rows.push(...raw.slice(skip?1:0));
    refs.push([name,String(start),String(sheet.rows.length),m.name,String(m.original),String(m.num)]);
  }
  sheets.push({name:'מקורות',rows:[['גיליון','משורה','עד שורה','קובץ','עמוד במקור','עמוד בעבודה'],...refs]});
  const zip=new JSZip(), ns='http://schemas.openxmlformats.org/', main=ns+'spreadsheetml/2006/main',rel=ns+'officeDocument/2006/relationships',pkg=ns+'package/2006/relationships';
  const ids=sheets.map((_,i)=>i+1);
  zip.file('[Content_Types].xml','<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+ids.map(i=>'<Override PartName="/xl/worksheets/sheet'+i+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')+'</Types>');
  zip.file('_rels/.rels','<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml','<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><sheets>'+sheets.map((s,i)=>'<sheet name="'+xml(s.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels','<Relationships xmlns="'+pkg+'">'+ids.map(i=>'<Relationship Id="rId'+i+'" Type="'+rel+'/worksheet" Target="worksheets/sheet'+i+'.xml"/>').join('')+'</Relationships>');
  sheets.forEach((s,i)=>{
    const body=s.rows.map((row,r)=>'<row r="'+(r+1)+'">'+row.map((val,c)=>{
      if(val==='')return '';
      const n=numberValue(val), a=letter(c)+(r+1);
      return n===null?'<c r="'+a+'" t="inlineStr"><is><t xml:space="preserve">'+xml(val)+'</t></is></c>':'<c r="'+a+'"><v>'+n+'</v></c>';
    }).join('')+'</row>').join('');
    zip.file('xl/worksheets/sheet'+(i+1)+'.xml','<worksheet xmlns="'+main+'"><sheetViews><sheetView workbookViewId="0" rightToLeft="'+(rtl?1:0)+'"/></sheetViews><sheetFormatPr defaultColWidth="18" defaultRowHeight="15"/><sheetData>'+body+'</sheetData></worksheet>');
  });
  return zip.generateAsync({type:'blob',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
