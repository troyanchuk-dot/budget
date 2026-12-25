"use strict";
/* Хранит только файлы приложения. Данные таблицы и ключ сюда не попадают.
   VERSION ставит `npm run stamp`; новая версия вступает в силу при следующем открытии. */
const VERSION = "a5143b1a4028";
const FILES = ["./", "app.css", "config.js", "transport.js", "app.js", "manifest.webmanifest", "icon-180.png"];
const CACHE = `budget-app-${VERSION}`;
addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => skipWaiting()));
});
addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith("budget-app-") && n !== CACHE).map((n) => caches.delete(n)))).then(() => clients.claim()));
});
addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin || !url.href.startsWith(registration.scope)) return;
  const wanted = event.request.mode === "navigate" ? "./" : event.request;
  event.respondWith(caches.open(CACHE).then((cache) => cache.match(wanted)).then((hit) => hit || fetch(event.request)));
});
