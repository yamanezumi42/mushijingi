// 蟲神器 対戦（スマホ）の Service Worker
// ・入れ物（このフォルダの index.html など）は、ネットがあれば最新を取り、なければ保存した物を使う
// ・中身（app/ の下：ゲーム本体・絵・曲・声）は、取り込んだ時に端末へ保存した物だけを返す（ネットには取りに行かない）
// ・iPhoneのSafariは曲や声を「途中から（Range）」で読みに来るので、その形でも返す
const SHELL = 'mj-shell-v3', PACK = 'mj-pack';
const SHELL_FILES = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES)).then(() => self.skipWaiting())) });
// 古い入れ物の置き場は消す（2026-10-24 古い index.html が出続けた）
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('mj-shell-') && k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())) });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  const base = new URL('./', self.registration.scope).pathname, appBase = base + 'app/';
  if (u.pathname.startsWith(appBase)) { e.respondWith(fromPack(e.request, u, appBase)); return }
  if (e.request.method !== 'GET') return;
  // 入れ物はいつもネットの最新を取る（取れない時＝圏外だけ、保存した物）。
  //   画面を開く時の要求（navigate）をそのまま使うと取れない端末があり、保存した古い入れ物が出続けた（2026-10-24）→ URL の文字だけで取り直す
  const url = u.origin + u.pathname;
  e.respondWith(fetch(url, {cache:'no-store', credentials:'same-origin'}).then(r => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then(s => s.put(url, c)) } return r })
    .catch(() => caches.match(url, {ignoreSearch:true}).then(r => r || caches.match(e.request, {ignoreSearch:true}))));
});
const base0 = () => new URL('./', self.registration.scope).pathname;
// 2026-12-01 絵には「10分は同じ物を使ってよい」（Cache-Control）を付けて返す。保存した物には Content-Type と Content-Length しか無いので、
//   iPhone の Safari（WebKit）は画面を描き直すたびに同じ絵をここへ取りに来て広げ直し、その分の記憶が戦闘ごとに積み重なっていた
//   （迷宮の測り tools/light_fx/leak_img.py --realsw・PC の WebKit：32戦で 1089MB → 489MB・絵を取りに来た回数 1906 → 180）。
//   JS・CSS・HTML・音には付けない（取り込み直した後に古い物を使わないように）。絵は、取り込み直した直後の10分だけ、同じ名前で中身の変わった絵が
//   前の物のまま出ることがある（PC の WebKit では location.reload でも取り直さなかった）。webp は取り込みの種類が octet-stream なので名前の拡張子で見る
const IMG_EXT = /\.(webp|png|jpe?g|gif|svg)$/i;
function keepImg(hit){ const h = new Headers(hit.headers); h.set('Cache-Control', 'max-age=600'); return new Response(hit.body, {status:hit.status, statusText:hit.statusText, headers:h}) }
async function fromPack(req, u, appBase){
  let path = decodeURIComponent(u.pathname.slice(appBase.length)); if (!path) path = 'index.html';
  const c = await caches.open(PACK), hit = await c.match(new Request(appBase + encodeURI(path)), {ignoreSearch:true});
  // 取り込む前のアイコンは、入れ物の自前のアイコンを返す
  if (!hit && /^icon-\d+\.png$/.test(path)) return (await caches.match(base0() + 'icon-512.png')) || fetch(base0() + 'icon-512.png');
  if (!hit) return new Response('データがありません：' + path, {status:404, headers:{'Content-Type':'text/plain; charset=utf-8'}});
  const range = req.headers.get('range');
  if (!range) return IMG_EXT.test(path) ? keepImg(hit) : hit;
  // 2026-11-26 Range のたびにファイル全部を blob() で読んでいた（iPhone のメモリ切れの一因）→ 大きさは保存時の Content-Length から取り、
  //   中身は流れ（stream）のまま要る所だけ切り出して返す。大きさが分からない時・流れが使えない時だけ前のやり方
  const m = /bytes=(\d*)-(\d*)/.exec(range), type = hit.headers.get('Content-Type') || 'application/octet-stream';
  let size = +hit.headers.get('Content-Length'), blob = null;
  const streamOk = size > 0 && hit.body && typeof ReadableStream === 'function';
  if (!streamOk) { blob = await hit.blob(); size = blob.size }
  let a = m && m[1] !== '' ? +m[1] : 0, b = m && m[2] !== '' ? +m[2] : size - 1;
  if (m && m[1] === '' && m[2] !== '') { a = Math.max(0, size - +m[2]); b = size - 1 }
  b = Math.min(b, size - 1);
  if (a > b) return new Response(null, {status:416, headers:{'Content-Range':`bytes */${size}`}});
  const headers = {'Content-Type':type, 'Content-Range':`bytes ${a}-${b}/${size}`, 'Content-Length':String(b - a + 1), 'Accept-Ranges':'bytes'};
  if (blob) return new Response(blob.slice(a, b + 1), {status:206, headers});
  return new Response(cut(hit.body, a, b + 1), {status:206, headers});
}
// 流れから [a, e) だけを通す（読んだ所は手放す。e まで来たら残りは読まずにやめる）
function cut(body, a, e){
  const rd = body.getReader(); let pos = 0;
  return new ReadableStream({
    async pull(ctl){
      for (;;) {
        const {done, value} = await rd.read();
        if (done) { ctl.close(); return }
        const s = pos, n = value.byteLength; pos += n;
        if (pos <= a) continue;
        const from = Math.max(0, a - s), to = Math.min(n, e - s);
        if (to > from) ctl.enqueue(from === 0 && to === n ? value : value.subarray(from, to));
        if (pos >= e) { ctl.close(); try { rd.cancel() } catch (x) {} return }
        return;
      }
    },
    cancel(){ try { rd.cancel() } catch (x) {} }
  });
}
