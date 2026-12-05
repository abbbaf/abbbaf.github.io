import * as pdfjs from './vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc=new URL('./vendor/pdf.worker.min.mjs',import.meta.url).href;
const local=path=>new URL(path,import.meta.url).href;
const pdfOptions={cMapUrl:local('vendor/cmaps/'),cMapPacked:true,standardFontDataUrl:local('vendor/standard_fonts/'),wasmUrl:local('vendor/wasm/'),iccUrl:local('vendor/iccs/'),isEvalSupported:false,useSystemFonts:true};
export async function loadFile(file,size){
  let bytes=new Uint8Array(await file.arrayBuffer());
  if(!/\.pdf$/i.test(file.name)&&file.type!=='application/pdf'){
    if(!/\.(jpg|jpeg|png)$/i.test(file.name)&&!/^image\/(jpeg|png)$/.test(file.type))throw Error('סוג קובץ לא נתמך: '+file.name);
    const src=await createImageBitmap(file,{imageOrientation:'from-image'});
    const canvas=document.createElement('canvas');canvas.width=src.width;canvas.height=src.height;
    canvas.getContext('2d').drawImage(src,0,0);src.close();
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const doc=await PDFLib.PDFDocument.create(),img=await doc.embedPng(await blob.arrayBuffer());
    const dims=size==='original'?[img.width*.75,img.height*.75]:img.width>img.height?[841.89,595.28]:[595.28,841.89];
    const page=doc.addPage(dims), fitted=img.scaleToFit(...dims);
    page.drawImage(img,{...fitted,x:(dims[0]-fitted.width)/2,y:(dims[1]-fitted.height)/2});
    bytes=await doc.save();
  }
  const writer=await PDFLib.PDFDocument.load(bytes), reader=await pdfjs.getDocument({...pdfOptions,data:bytes.slice()}).promise;
  const src={reader,writer,name:file.name};
  return Array.from({length:reader.numPages},(_,i)=>({id:crypto.randomUUID(),src,n:i+1,rot:0}));
}
export async function render(entry,longSide){
  const page=await entry.src.reader.getPage(entry.n);
  const rotation=(page.rotate+entry.rot)%360, vp=page.getViewport({scale:1,rotation});
  const viewport=page.getViewport({scale:longSide/Math.max(vp.width,vp.height),rotation});
  const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
  await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
  return {page,viewport,canvas};
}
export async function outputPDF(entries){
  if(!entries.length)throw Error('יש לבחור עמודים.');
  const doc=await PDFLib.PDFDocument.create(), groups=new Map(), pages=new Map();
  for(const e of entries){if(!groups.has(e.src))groups.set(e.src,[]);groups.get(e.src).push(e)}
  for(const [src,es] of groups){const copies=await doc.copyPages(src.writer,es.map(e=>e.n-1));es.forEach((e,i)=>pages.set(e.id,copies[i]))}
  for(const e of entries){const p=pages.get(e.id);p.setRotation(PDFLib.degrees((p.getRotation().angle+e.rot)%360));doc.addPage(p)}
  return new Blob([await doc.save()],{type:'application/pdf'});
}
export async function extractPage(entry,num,settings,getWorker){
  let {page,viewport,canvas}=await render(entry,2300);
  const words=[];
  const items=settings.force?[]:(await page.getTextContent()).items.filter(t=>t.str?.trim());
  // Read sideways digital tables upright and show the same orientation in the review pane.
  const votes=[0,0,0,0];
  for(const item of items){
    const m=pdfjs.Util.transform(viewport.transform,item.transform);
    const turn=(Math.round(Math.atan2(m[1],m[0])/(Math.PI/2))+4)%4;
    votes[turn]+=item.str.length;
  }
  const turn=votes.indexOf(Math.max(...votes));
  if(turn && votes[turn]>votes.reduce((a,b)=>a+b,0)*.65){
    canvas.width=canvas.height=1;
    ({page,viewport,canvas}=await render({...entry,rot:(entry.rot+360-turn*90)%360},2300));
  }
  const W=viewport.width,H=viewport.height;
  if(!settings.force){
    for(const t of items){
      if(!t.str?.trim())continue;
      const m=pdfjs.Util.transform(viewport.transform,t.transform), norm=Math.hypot(m[0],m[1])||1, h=Math.hypot(m[2],m[3])||1;
      const ux=m[0]/norm,uy=m[1]/norm,dx=m[2]/h,dy=m[3]/h,len=t.width*viewport.scale;
      for(const match of t.str.matchAll(/\S+(?:[ ]\S+)*/g)){
        let a=match.index/t.str.length,b=(match.index+match[0].length)/t.str.length;
        if(t.dir==='rtl')[a,b]=[1-b,1-a];
        const points=[a,b].flatMap(f=>[-.18,.82].map(v=>[m[4]+f*len*ux+v*h*dx,m[5]+f*len*uy+v*h*dy]));
        words.push({t:match[0],x:Math.min(...points.map(p=>p[0]))/W,r:Math.max(...points.map(p=>p[0]))/W,y:Math.min(...points.map(p=>p[1]))/H,b:Math.max(...points.map(p=>p[1]))/H});
      }
    }
  }
  if(!words.length){
    const worker=await getWorker();
    const {data}=await worker.recognize(canvas,{}, {blocks:true,text:true});
    for(const block of data.blocks||[])for(const par of block.paragraphs||[])for(const line of par.lines||[])for(const w of line.words||[]){
      const {x0,y0,x1,y1}=w.bbox;if(w.text.trim())words.push({t:w.text,x:x0/W,y:y0/H,r:x1/W,b:y1/H});
    }
  }
  const preview=canvas.toDataURL('image/jpeg',.74);
  canvas.width=canvas.height=1;
  return {words,preview,num,name:entry.src.name,original:entry.n,area:{x:0,y:0,r:1,b:1}};
}
export function ocrWorker(lang){
  return Tesseract.createWorker(lang,1,{workerPath:local('vendor/ocr/worker.min.js'),corePath:local('vendor/ocr/core'),langPath:local('vendor/ocr/lang'),cacheMethod:'none',workerBlobURL:false});
}

// Preview and export use identical bitmap coordinates, including page rotation.
export const redactionResolution=2400;

export function paintStroke(ctx,stroke,from=0){
  const points=stroke.points;
  ctx.fillStyle=ctx.strokeStyle='#000';
  ctx.lineWidth=stroke.width;
  ctx.lineJoin=ctx.lineCap='round';
  const [x,y]=points[from];
  ctx.beginPath();
  if(points.length===1){
    ctx.arc(x,y,stroke.width/2,0,2*Math.PI);
    ctx.fill();
  }else{
    ctx.moveTo(x,y);
    for(let i=from+1;i<points.length;i++)ctx.lineTo(...points[i]);
    ctx.stroke();
  }
}

export async function redactedPDF(entries,marks,onPage){
  const doc=await PDFLib.PDFDocument.create();
  for(const [i,entry] of entries.entries()){
    onPage(i+1);
    const {page,viewport,canvas}=await render(entry,redactionResolution);
    try{
      for(const stroke of marks[i])paintStroke(canvas.getContext('2d'),stroke);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob)throw Error('שמירת תמונת העמוד נכשלה');
      const image=await doc.embedPng(await blob.arrayBuffer());
      const {width,height}=page.getViewport({scale:1,rotation:viewport.rotation});
      doc.addPage([width,height]).drawImage(image,{x:0,y:0,width,height});
    }finally{canvas.width=canvas.height=1}
  }
  return new Blob([await doc.save()],{type:'application/pdf'});
}
