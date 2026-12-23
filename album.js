'use strict';
(async()=>{
 const retry=document.getElementById('retry');
 const show=(a,b)=>{document.getElementById('heading').textContent=a;document.getElementById('status').textContent=b};
 retry.onclick=()=>location.reload();
 const storage='album:'+new URL('.',location.href).pathname;
 const supplied=/^#[\w-]{43}$/.test(location.hash);
 let token=supplied?location.hash.slice(1):'';
 try{if(!token)token=sessionStorage.getItem(storage)}catch{}
 const lock=()=>show('Личный альбом','Откройте полную ссылку, которую вам прислали. Она нужна для просмотра фотографий и записей.');
 window.addEventListener('hashchange',()=>{if(/^#[\w-]{43}$/.test(location.hash))location.reload()});
 if(!token)return lock();
 const slow=setTimeout(()=>show('Открываем альбом…',''),350);
 const page=location.pathname.split('/').pop()||'index.html';
 const file=page.replace(/\.html$/,'.bin');
 const enc=new TextEncoder();
 let key;
 async function decode(name,signal){
   const response=await fetch(name,{signal});
   if(!response.ok)throw Error('Network');
   const encrypted=new Uint8Array(await response.arrayBuffer());
   return crypto.subtle.decrypt({name:'AES-GCM',iv:encrypted.slice(0,12),additionalData:enc.encode(name)},key,encrypted.subarray(12));
 }
 async function startWorker(){
   if(!('serviceWorker' in navigator))return false;
   try{
     if(!navigator.serviceWorker.controller || !navigator.serviceWorker.controller.scriptURL.endsWith('/stream.js')){
       await navigator.serviceWorker.register('./stream.js',{scope:'./'});
       await navigator.serviceWorker.ready;
       if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
     }
     return navigator.serviceWorker.controller?.scriptURL===new URL('./stream.js',location.href).href;
   }catch{return false}
 }
 try{
   const raw=Uint8Array.from(atob(token.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
   key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
   const decoded=await decode(file);
   const length=new DataView(decoded).getUint32(0,true);
   const bundle=JSON.parse(new TextDecoder().decode(new Uint8Array(decoded,4,length)));
   let {html,lookup}=bundle;
   if(supplied){
     try{sessionStorage.setItem(storage,token);history.replaceState(null,'',location.pathname)}catch{}
   }
   const needVideo=html.includes('<video');
   const streaming=needVideo && await Promise.race([startWorker(),new Promise(resolve=>setTimeout(()=>resolve(false),2100))]);
   const ticket=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
   const types={pdf:'application/pdf',webp:'image/webp',woff2:'font/woff2',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
   let pointer=4+length;
   for(const [marker,ext,size] of bundle.assets){
     const blob=new Blob([new Uint8Array(decoded,pointer,size)],{type:types[ext]});
     html=html.replaceAll(marker,URL.createObjectURL(blob));
     pointer+=size;
   }
   const filmUrl=({id,size})=>'play/'+ticket+'/'+id+'/'+size+'.mp4';
   const blocks=(item,i)=>'data/'+item.id+'-'+i+'.bin';
   const piece=2*1024*1024;
   const sheets=new Map();
   async function fetchBlob(path,type,signal,progress){
     const item=lookup[path];
     const parts=[];
     for(let i=0;i*piece<item.size;i++){
       parts.push(await decode(blocks(item,i),signal));
       if(progress)progress(Math.round(Math.min(1,(i+1)*piece/item.size)*100))
     }
     return URL.createObjectURL(new Blob(parts,{type}));
   }
   const downloads=new WeakMap();
   const media={
     async openSheet(image,thumb,path,link){
       image.dataset.doc=path;
       image.src=thumb.currentSrc||thumb.src;
       link.removeAttribute('href');
       link.textContent='Загрузка…';
       try{
         if(!sheets.has(path))sheets.set(path,fetchBlob(path,'image/webp'));
         const url=await sheets.get(path);
         if(image.dataset.doc!==path)return;
         image.src=link.href=url;
         link.download=path.split('/').pop();
         link.textContent='Скачать';
       }catch{
         sheets.delete(path);
         if(image.dataset.doc===path)link.textContent='Доступно только превью';
       }
     },
     cancel(v){
       const pending=downloads.get(v);
       pending?.loading.abort();
       v.parentElement.querySelector('.album-progress')?.remove();
       if(pending?.url)URL.revokeObjectURL(pending.url);
       downloads.delete(v);
     },
     setFilm(v,path){
       this.cancel(v);
       v.dataset.file=path;
       if(streaming)v.src=filmUrl(lookup[path]);
       else {
         v.pause();
         v.removeAttribute('src');
         v.load();
       }
     },
     async play(v){
       if(!v.hasAttribute('src')){
         const path=v.dataset.file;
         this.cancel(v);
         const pending={loading:new AbortController()};
         downloads.set(v,pending);
         const status=document.createElement('span');
         status.className='album-progress';
         status.style.cssText='position:absolute;inset:43% auto auto 50%;transform:translateX(-50%);background:#201616;color:white;padding:.5em 1em;white-space:nowrap;z-index:3';
         status.setAttribute('role','status');
         status.textContent='Загрузка видео…';
         v.after(status);
         try{
           pending.url=await fetchBlob(path,'video/mp4',pending.loading.signal,p=>status.textContent='Загрузка видео '+p+'%');
           if(downloads.get(v)!==pending){URL.revokeObjectURL(pending.url);return}
           v.src=pending.url;
           if(!v.closest('dialog') && document.querySelector('dialog[open]')){
             status.remove();
             return;
           }
         }catch(e){
           if(e.name!=='AbortError'){
             status.textContent='Повторить загрузку';
             status.onclick=()=>this.play(v).catch(()=>{});
           }
           throw e
         }
         status.remove();
       }
       return v.play();
     }
   };
   const initial=html.match(/<video[^>]+src="(media\/[^"]+\.mp4)"/)?.[1];
   if(initial){
     html=html.replace('src="'+initial+'"','data-file="'+initial+'"'+(streaming?' src="'+filmUrl(lookup[initial])+'"':''));
     html=html.replace('href="'+initial+'"',streaming?'href="'+filmUrl(lookup[initial])+'"':'hidden');
   }
   clearTimeout(slow);
   document.open();
   window.albumMedia=media;
   document.write(html);
   document.close();
   if(streaming){
     navigator.serviceWorker.addEventListener('message',e=>{
       if(e.source===navigator.serviceWorker.controller && e.data.ticket===ticket){
         e.source.postMessage({request:e.data.request,key})
       }
     });
   }else if(initial&&!document.querySelector('.watch')){
     const player=document.querySelector('video');
     const button=document.createElement('button');
     button.textContent='Смотреть';button.className='button';
     player.after(button);
     button.onclick=()=>{button.remove();media.play(player).catch(()=>{})};
   }
   if(location.hash) requestAnimationFrame(()=>document.getElementById(location.hash.slice(1))?.scrollIntoView({behavior:'instant'}));
 }catch(e){
   clearTimeout(slow);
   if(e.name==='OperationError'||e.name==='DataError'||e.name==='InvalidCharacterError')return lock();
   show('Не удалось открыть альбом','Проверьте интернет или откройте ссылку в браузере телефона.');
   retry.hidden=false;
 }
})();
