'use strict';
// This worker only handles temporary video URLs from an unlocked tab.
// Keep keys and decoded bytes in memory, never in the HTTP or Cache API cache.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
const prefix = self.registration.scope + 'play/';
const partSize = 2 * 1024 * 1024;
const waiting = new Map();
self.addEventListener('message', event => {
  const {request, key} = event.data || {};
  if (waiting.has(request) && event.source.url.startsWith(self.registration.scope)) waiting.get(request)(key);
});
async function tabKey(ticket,clientId) {
  const request = crypto.randomUUID();
  const tabs = clientId ? [await clients.get(clientId)] : await clients.matchAll({type:'window'});
  return new Promise(resolve => {
    const finish = key => { clearTimeout(timer); waiting.delete(request); resolve(key); };
    const timer = setTimeout(()=>finish(null),4000);
    waiting.set(request,finish);
    for(const tab of tabs) if(tab && tab.url.startsWith(self.registration.scope)) tab.postMessage({ticket,request});
  });
}
const buffer = new Map();
async function chunk(key,id,num) {
  const file='data/'+id+'-'+num+'.bin';
  if(!buffer.has(file)){
    if(buffer.size>=4) buffer.delete(buffer.keys().next().value);
    const task=(async()=>{
      const res=await fetch(file);
      if(!res.ok) throw Error('Video block unavailable');
      const data=new Uint8Array(await res.arrayBuffer());
      return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12),additionalData:new TextEncoder().encode(file)},key,data.subarray(12)));
    })();
    buffer.set(file,task);
    task.catch(()=>buffer.delete(file));
  }
  return buffer.get(file);
}
async function serve(event){
  const req=event.request;
  const match=req.url.slice(prefix.length).match(/^([a-f0-9]{32})\/([a-f0-9]{30})\/(\d{1,9})\.mp4$/);
  if(!match) return new Response(null,{status:404});
  const [,ticket,id,sizeText]=match;
  const size=Number(sizeText);
  const key=await tabKey(ticket,event.clientId);
  if(!key)return new Response(null,{status:403});
  let start=0, end=size-1;
  const range=req.headers.get('Range');
  if(range){
    const bounds=/^bytes=(\d*)-(\d*)$/.exec(range);
    if(!bounds) return new Response(null,{status:416});
    if(!bounds[1]) start=Math.max(0,size-Number(bounds[2]));
    else { start=Number(bounds[1]); if(bounds[2])end=Math.min(end,Number(bounds[2])); }
    if(start>end) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
  }
  const headers={'Content-Type':'video/mp4','Cache-Control':'no-store','Content-Length':String(end-start+1),'Accept-Ranges':'bytes'};
  if(range) headers['Content-Range']='bytes '+start+'-'+end+'/'+size;
  let cursor=start,stopped=false;
  const stream=new ReadableStream({
    async pull(controller){
      const index=Math.floor(cursor/partSize);
      const data=await chunk(key,id,index);
      if(stopped)return;
      const slice=data.subarray(cursor%partSize,Math.min(data.length,end-index*partSize+1));
      if(!slice.length)throw Error('Incomplete video');
      cursor+=slice.length;
      controller.enqueue(slice);
      if(cursor>end)controller.close();
    },
    cancel(){stopped=true}
  });
  return new Response(req.method==='HEAD'?null:stream,{headers,status:range?206:200});
}
self.addEventListener('fetch',event=>{if(event.request.url.startsWith(prefix))event.respondWith(serve(event))});
