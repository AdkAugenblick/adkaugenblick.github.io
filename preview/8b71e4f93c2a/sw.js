'use strict';
const CACHE='figs-menu-preview-8b71e4f93c2a-v1';
const HOME=new URL('./',self.location.href).href;
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.add(HOME)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',event=>{event.waitUntil(self.clients.claim());});
self.addEventListener('fetch',event=>{if(event.request.mode!=='navigate'||event.request.method!=='GET'||!event.request.url.startsWith(HOME))return;event.respondWith(fetch(event.request).then(response=>{if(response.ok){const copy=response.clone();event.waitUntil(caches.open(CACHE).then(cache=>cache.put(HOME,copy)).catch(()=>{}));}return response;}).catch(()=>caches.match(HOME).then(response=>response||Response.error())));});
