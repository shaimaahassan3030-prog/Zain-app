(function(){
  var $ = function(s){ return document.querySelector(s); };
  var POPS = ['var(--sun)','var(--berry)','var(--mint)','var(--sky)'];
  var VIEWS = ['home','player','parent','done'];

  var videos = [];          /* {id, title, size, type, createdAt} */
  var urls = {};            /* id -> blob: url, made when first needed */
  var storageOk = true;
  var loaded = false;
  var current = 'home';
  var elapsed = 0;
  var limitMin = readLimit();
  var tab = 'all', shown = [];
  var cur = 0, io = null, wake = null, parentSig = '';
  var askedPersist = false;

  function arNum(n){ try { return Number(n).toLocaleString('ar-EG'); } catch(e){ return String(n); } }
  function sizeMb(n){ return arNum(Math.round(n / 1048576)); }
  function fmtSize(n){
    if (n >= 1073741824) return arNum(Math.round(n / 107374182.4) / 10) + ' جيجا';
    return sizeMb(n) + ' ميجا';
  }

  function readLimit(){
    try { var n = parseInt(localStorage.getItem('rahaf-limit-min') || '0', 10); return isNaN(n) ? 0 : n; }
    catch(e){ return 0; }
  }
  function saveLimit(n){ try { localStorage.setItem('rahaf-limit-min', String(n)); } catch(e){} }

  function show(name){
    current = name;
    VIEWS.forEach(function(v){ $('#' + v).hidden = (v !== name); });
    var tb = $('#tabs'); if (tb) tb.hidden = (name !== 'home') || !videos.length;
    if (name === 'home' || name === 'parent') window.scrollTo(0, 0);
  }

  /* ---------- storage: IndexedDB on this phone ---------- */
  var dbp = null;
  function openDb(){
    if (dbp) return dbp;
    dbp = new Promise(function(resolve, reject){
      if (!window.indexedDB) return reject(new Error('noidb'));
      var r;
      try { r = indexedDB.open('rahaf-videos', 1); } catch(e){ return reject(e); }
      r.onupgradeneeded = function(){
        var d = r.result;
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
      };
      r.onsuccess = function(){ resolve(r.result); };
      r.onerror = function(){ reject(r.error || new Error('idb')); };
    });
    dbp.catch(function(){ dbp = null; });
    return dbp;
  }

  function tx(stores, mode, fn){
    return openDb().then(function(d){
      return new Promise(function(resolve, reject){
        var t, out;
        try { t = d.transaction(stores, mode); out = fn(t); } catch(e){ reject(e); return; }
        t.oncomplete = function(){ resolve(out && 'result' in out ? out.result : undefined); };
        t.onerror = function(){ reject(t.error); };
        t.onabort = function(){ reject(t.error || new Error('abort')); };
      });
    });
  }

  function listMeta(){
    return tx('meta', 'readonly', function(t){ return t.objectStore('meta').getAll(); }).then(function(rows){
      return (rows || []).sort(function(a, b){ return b.createdAt - a.createdAt; });
    });
  }
  function getBlob(id){
    return tx('blobs', 'readonly', function(t){ return t.objectStore('blobs').get(id); });
  }
  function putVideo(file, extra){
    var id = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    var meta = { id: id, title: '', createdAt: Date.now(), size: file.size, type: file.type || 'video/mp4', compressed: !!(extra && extra.compressed), srcKey: (extra && extra.srcKey) || '' };
    return tx(['meta', 'blobs'], 'readwrite', function(t){
      t.objectStore('blobs').put(file, id);
      t.objectStore('meta').put(meta);
    });
  }
  /* swap the stored file of an existing video (used by "shrink saved videos") */
  function replaceVideo(id, file, compressed){
    return tx(['meta', 'blobs'], 'readwrite', function(t){
      var ms = t.objectStore('meta');
      var g = ms.get(id);
      g.onsuccess = function(){
        var m = g.result;
        if (!m) return;
        if (file){
          t.objectStore('blobs').put(file, id);
          m.size = file.size;
          m.type = file.type || m.type;
        }
        m.compressed = !!compressed;
        ms.put(m);
      };
    });
  }
  function putTitle(id, title){
    return tx('meta', 'readwrite', function(t){
      var s = t.objectStore('meta');
      var g = s.get(id);
      g.onsuccess = function(){ var m = g.result; if (m){ m.title = title; s.put(m); } };
    });
  }
  function putMeta(id, patch){
    return tx('meta', 'readwrite', function(t){
      var s = t.objectStore('meta');
      var g = s.get(id);
      g.onsuccess = function(){ var m = g.result; if (m){ for (var k in patch) m[k] = patch[k]; s.put(m); } };
    });
  }
  function removeVideo(id){
    return tx(['meta', 'blobs'], 'readwrite', function(t){
      t.objectStore('meta').delete(id);
      t.objectStore('blobs').delete(id);
    });
  }
  function urlFor(id){
    if (urls[id]) return Promise.resolve(urls[id]);
    return getBlob(id).then(function(b){
      if (!b) throw new Error('missing');
      urls[id] = URL.createObjectURL(b);
      return urls[id];
    });
  }
  function lightReload(){
    return listMeta().then(function(m){ videos = m; var c = $('#count'); if (c) c.textContent = videos.length ? '(' + arNum(videos.length) + ')' : ''; });
  }
  function reload(){
    return listMeta().then(function(m){ videos = m; renderAll(); });
  }

  /* ---------- hold-to-open ---------- */
  function makeHold(btn, cb){
    var t = null;
    function start(e){
      e.preventDefault();
      btn.classList.add('holding');
      clearTimeout(t);
      t = setTimeout(function(){ btn.classList.remove('holding'); t = null; cb(); }, 1200);
    }
    function stop(){ clearTimeout(t); t = null; btn.classList.remove('holding'); }
    btn.addEventListener('pointerdown', start);
    ['pointerup','pointerleave','pointercancel'].forEach(function(n){ btn.addEventListener(n, stop); });
    btn.addEventListener('contextmenu', function(e){ e.preventDefault(); });
    btn.addEventListener('keydown', function(e){
      if (e.key === 'Enter' || e.key === ' '){ e.preventDefault(); cb(); }
    });
  }

  /* ---------- home ---------- */
  var WEEK = 7 * 24 * 3600 * 1000, FRESH = 3 * 24 * 3600 * 1000;
  var CATS = [];
  try { CATS = JSON.parse(localStorage.getItem('rahaf-cats') || '[]') || []; } catch(e){ CATS = []; }
  function saveCats(){ try { localStorage.setItem('rahaf-cats', JSON.stringify(CATS)); } catch(e){} }
  function catById(id){ for (var i = 0; i < CATS.length; i++){ if (CATS[i].id === id) return CATS[i]; } return null; }
  function renderTabs(){
    var nav = $('#tabs'); if (!nav) return;
    nav.textContent = '';
    var list = [['all', '\u{1F3E0}', 'الكل'], ['new', '\u2728', 'جديد'], ['songs', '\u{1F3B5}', 'أغاني'], ['cartoon', '\u{1F9F8}', 'كرتون']]
      .concat(CATS.map(function(c){ return [c.id, c.icon, c.name]; }))
      .concat([['clean', '\u2705', 'نضيف'], ['fav', '\u2764\uFE0F', 'المفضلة']]);
    list.forEach(function(t){
      var b = document.createElement('button');
      b.className = 'tabb'; b.type = 'button'; b.dataset.tab = t[0];
      b.setAttribute('aria-pressed', String(t[0] === tab));
      var i = document.createElement('i'); i.textContent = t[1];
      var s = document.createElement('span'); s.textContent = t[2];
      b.append(i, s);
      b.addEventListener('click', function(){ tab = t[0]; renderHome(); window.scrollTo(0, 0); });
      nav.append(b);
    });
  }
  var cleanOnly = false;
  try { cleanOnly = localStorage.getItem('rahaf-cleanonly') === '1'; } catch(e){}
  function visible(){
    var now = Date.now();
    return videos.filter(function(v){
      if (cleanOnly && !v.clean) return false;
      if (tab === 'clean') return !!v.clean;
      if (tab === 'new') return now - v.createdAt < WEEK;
      if (tab.indexOf('c:') === 0) return v.cat === tab;
      if (tab === 'songs') return v.cat === 'songs';
      if (tab === 'cartoon') return v.cat === 'cartoon';
      if (tab === 'fav') return !!v.fav;
      return true;
    });
  }
  var TABMSG = { all: '', new: 'مفيش فيديوهات جديدة الأسبوع ده.', songs: 'مفيش أغاني لسه.', cartoon: 'مفيش كرتون لسه.', fav: 'اضغطي على القلب في أي فيديو وهيظهر هنا.', clean: 'لسه مفيش فيديوهات اتعلّمت إنها من غير موسيقى. من «للأهل» دوسي على زرار ✅ تحت الفيديو.' };
  /* only give a thumbnail video its file while it is on screen: 100 live videos at once crash the phone */
  var lazyIO = null;
  function lazyVideo(vid, id){
    vid.dataset.vid = id;
    if (!('IntersectionObserver' in window)){ urlFor(id).then(function(u){ vid.src = u + '#t=0.1'; }, function(){}); return; }
    if (!lazyIO) lazyIO = new IntersectionObserver(function(es){
      es.forEach(function(e){
        var v = e.target;
        if (e.isIntersecting){
          if (!v.getAttribute('src')) urlFor(v.dataset.vid).then(function(u){ if (!v.getAttribute('src')) v.src = u + '#t=0.1'; }, function(){});
        } else if (v.getAttribute('src')){ v.removeAttribute('src'); try { v.load(); } catch(x){} }
      });
    }, { rootMargin: '250px' });
    lazyIO.observe(vid);
  }

  function renderHome(){
    var grid = $('#grid');
    grid.textContent = '';
    var hasVideos = videos.length > 0;
    shown = visible();
    $('#loading').hidden = loaded;
    $('#empty').hidden = !(loaded && !hasVideos);
    var none = hasVideos && shown.length === 0;
    $('#tabempty').hidden = !none;
    $('#tabemptyText').textContent = TABMSG[tab] || (tab.indexOf('c:') === 0 ? 'مفيش فيديوهات في القسم ده لسه. من «للأهل» اختاري القسم تحت الفيديو.' : '');
    grid.hidden = !hasVideos || none;
    $('#tabs').hidden = !(loaded && hasVideos) || current !== 'home';
    Array.prototype.forEach.call(document.querySelectorAll('#tabs .tabb'), function(b){
      b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
    });
    if (loaded && !hasVideos){
      $('#emptyText').textContent = storageOk
        ? 'ضيفي فيديوهات من تليفونك وهتتحفظ هنا لرهف.'
        : 'المتصفح ده مش بيسمح بحفظ الفيديوهات. افتحي التطبيق من متصفح عادي مش وضع التخفي.';
    }
    var now = Date.now();
    shown.forEach(function(v, i){
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'tile';
      b.style.setProperty('--pop', POPS[i % POPS.length]);
      b.setAttribute('aria-label', v.title || ('فيديو ' + arNum(i + 1)));
      var vid = document.createElement('video');
      vid.muted = true;
      vid.setAttribute('playsinline', '');
      vid.preload = 'metadata';
      vid.tabIndex = -1;
      lazyVideo(vid, v.id);
      var play = document.createElement('span');
      play.className = 'play';
      var heart = document.createElement('span');
      heart.className = 'heart' + (v.fav ? ' on' : '');
      heart.setAttribute('role', 'button');
      heart.setAttribute('aria-label', 'مفضلة');
      heart.textContent = v.fav ? '\u2764\uFE0F' : '\u{1F90D}';
      heart.addEventListener('click', function(e){
        e.stopPropagation();
        var f = !v.fav;
        putMeta(v.id, { fav: f }).then(function(){ v.fav = f; renderHome(); }, function(){});
      });
      b.append(vid, play, heart);
      if (now - v.createdAt < FRESH){
        var nw = document.createElement('span');
        nw.className = 'newtag';
        nw.textContent = 'جديد';
        b.append(nw);
      }
      if (v.title){
        var cap = document.createElement('span');
        cap.className = 'cap';
        cap.textContent = v.title;
        b.append(cap);
      }
      b.addEventListener('click', function(){ openPlayer(i); });
      grid.append(b);
    });
  }
  renderTabs();

  /* ---------- player ---------- */
  function openPlayer(start){
    if (!shown.length) return;
    var near = shown.filter(function(v, i){ return Math.abs(i - start) <= 1; });
    Promise.all(near.map(function(v){ return urlFor(v.id); })).then(function(){
      buildPlayer(start);
    }, function(){
      $('#loadnote').textContent = 'مش قادرة أفتح الفيديو ده. جرّبي تاني.';
      $('#loadnote').hidden = false;
    });
  }

  function buildPlayer(start){
    var track = $('#track');
    var dots = $('#dots');
    track.textContent = '';
    dots.textContent = '';
    shown.forEach(function(v, i){
      var s = document.createElement('div');
      s.className = 'slide';
      s.dataset.i = String(i);
      var vid = document.createElement('video');
      vid.loop = shown.length < 2;
      vid.addEventListener('ended', function(){
        if (shown.length < 2) return;
        var ix = parseInt(s.dataset.i, 10), tr = $('#track');
        if (ix < shown.length - 1) tr.scrollTo({ top: (ix + 1) * tr.clientHeight, behavior: 'smooth' });
        else tr.scrollTo({ top: 0, behavior: 'auto' });
      });
      vid.setAttribute('playsinline', '');
      vid.preload = Math.abs(i - start) <= 1 ? 'auto' : 'none';
      vid.dataset.vid = v.id;
      if (v.mute) vid.dataset.mute = '1';
      if (Math.abs(i - start) <= 1 && urls[v.id]) vid.src = urls[v.id];
      var badge = document.createElement('div');
      badge.className = 'badge';
      var tag = document.createElement('div');
      tag.className = 'mute-tag';
      tag.textContent = 'اضغطي عشان الصوت يشتغل';
      s.append(vid, badge, tag);
      s.addEventListener('click', function(){ tapSlide(s, vid); });
      track.append(s);
      var d = document.createElement('i');
      d.style.setProperty('--pop', POPS[i % POPS.length]);
      dots.append(d);
    });
    var many = shown.length > 1;
    var picks = $('#picks');
    picks.textContent = '';
    picks.hidden = !many;
    if (many) shown.forEach(function(v, i){
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.i = String(i);
      b.setAttribute('aria-label', v.title || 'فيديو ' + (i + 1));
      var pv = document.createElement('video');
      pv.muted = true; pv.preload = 'metadata'; pv.setAttribute('playsinline', '');
      lazyVideo(pv, v.id);
      b.append(pv);
      b.addEventListener('click', function(){ showPicks(); var t = $('#track'); t.scrollTo({ top: i * t.clientHeight, behavior: 'smooth' }); });
      picks.append(b);
    });
    if (many) showPicks();
    $('#prevBtn').hidden = !many;
    $('#nextBtn').hidden = !many;
    dots.hidden = !many;

    show('player');
    cur = start;
    track.scrollTop = start * track.clientHeight;
    requestWake();

    if (io) io.disconnect();
    io = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        var i = parseInt(en.target.dataset.i, 10);
        if (en.isIntersecting && en.intersectionRatio >= 0.6) activate(i);
        else { var v = en.target.querySelector('video'); if (v) v.pause(); }
      });
    }, { root: track, threshold: [0, 0.6, 1] });
    Array.prototype.forEach.call(track.children, function(s){ io.observe(s); });
  }

  function activate(i){
    cur = i;
    var track = $('#track');
    var slides = Array.prototype.slice.call(track.children);
    slides.forEach(function(s, j){ if (j !== i) s.querySelector('video').pause(); });
    slides.forEach(function(sl, j){
      var vv = sl.querySelector('video');
      if (Math.abs(j - i) <= 1){
        if (!vv.getAttribute('src')){ vv.preload = 'auto'; urlFor(vv.dataset.vid).then(function(u){ if (!vv.getAttribute('src')){ vv.src = u; if (j === cur) startVideo(sl, vv); } }, function(){}); }
      } else if (Math.abs(j - i) > 2 && vv.getAttribute('src')){
        vv.pause(); vv.removeAttribute('src'); try { vv.load(); } catch(x){}
      }
    });
    Array.prototype.forEach.call($('#dots').children, function(d, j){ d.classList.toggle('on', j === i); });
    var pk = $('#picks');
    Array.prototype.forEach.call(pk.children, function(b, j){ b.classList.toggle('on', j === i); });
    if (pk.children[i]) { var pb = pk.children[i]; pk.scrollTo({ left: pb.offsetLeft - (pk.clientWidth - pb.offsetWidth) / 2, behavior: 'smooth' }); }
    $('#prevBtn').classList.toggle('off', i === 0);
    $('#nextBtn').classList.toggle('off', i === slides.length - 1);
    var s = slides[i];
    if (!s) return;
    s.classList.remove('user-paused');
    startVideo(s, s.querySelector('video'));
  }

  function startVideo(s, v){
    if (v.dataset.mute){ v.muted = true; var pm = v.play(); if (pm && pm.catch) pm.catch(function(){}); s.classList.remove('silent'); return; }
    v.muted = false;
    var p = v.play();
    if (p && p.then){
      p.then(function(){ s.classList.remove('silent'); }, function(){
        v.muted = true;
        var q = v.play();
        if (q && q.then) q.then(function(){ s.classList.add('silent'); }, function(){});
        else s.classList.add('silent');
      });
    }
  }

  var picksT = null;
  function showPicks(){
    var pk = $('#picks');
    pk.classList.remove('off');
    clearTimeout(picksT);
    picksT = setTimeout(function(){ pk.classList.add('off'); }, 4500);
  }

  function tapSlide(s, v){
    showPicks();
    if (v.muted && !v.dataset.mute){
      v.muted = false;
      s.classList.remove('silent', 'user-paused');
      var p = v.play(); if (p && p.catch) p.catch(function(){});
      return;
    }
    if (v.paused){
      s.classList.remove('user-paused');
      var q = v.play(); if (q && q.catch) q.catch(function(){});
    } else {
      v.pause();
      s.classList.add('user-paused');
    }
  }

  function closePlayer(){
    if (io){ io.disconnect(); io = null; }
    var track = $('#track');
    Array.prototype.forEach.call(track.querySelectorAll('video'), function(v){ v.pause(); });
    track.textContent = '';
    clearTimeout(picksT);
    $('#picks').textContent = '';
    releaseWake();
  }

  function requestWake(){
    try {
      if ('wakeLock' in navigator && !wake){
        navigator.wakeLock.request('screen').then(function(l){
          wake = l;
          l.addEventListener('release', function(){ wake = null; });
        }, function(){});
      }
    } catch(e){}
  }
  function releaseWake(){
    try { if (wake) wake.release(); } catch(e){}
    wake = null;
  }
  document.addEventListener('visibilitychange', function(){
    if (document.visibilityState !== 'visible') return;
    if (current === 'player') requestWake();
    else if (current === 'home') setTimeout(function(){ try { renderHome(); } catch(e){} }, 50);
  });
  window.addEventListener('pageshow', function(e){ if (e.persisted && current === 'home') { try { renderHome(); } catch(x){} } });

  document.addEventListener('touchmove', function(e){ if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
  ['gesturestart', 'gesturechange', 'gestureend', 'dblclick'].forEach(function(n){ document.addEventListener(n, function(e){ e.preventDefault(); }); });
  (function(){
    var b = $('#shareBtn'), box = $('#shareLink'); if (!b) return;
    var link = new URL('./', location.href).href;
    box.textContent = link;
    b.addEventListener('click', function(){
      if (navigator.share){ navigator.share({ title: 'رهف تيوب', url: link }).catch(function(){}); return; }
      try { navigator.clipboard.writeText(link).then(function(){ b.textContent = 'اتنسخ اللينك \u2705'; }, function(){}); } catch(e){}
    });
  })();
  /* hide the Android navigation bar while a child plays (swipe from the edge brings it back); asks again on the next tap */
  document.addEventListener('click', function(){
    try {
      var de = document.documentElement;
      if (!document.fullscreenElement && de.requestFullscreen){
        var r = de.requestFullscreen({ navigationUI: 'hide' });
        if (r && r.catch) r.catch(function(){});
      }
    } catch(e){}
  }, true);
  /* Android back button: go back inside the app instead of leaving it */
  (function(){
    var lastBack = 0, tm = null;
    try { history.replaceState({ r: 0 }, ''); history.pushState({ r: 1 }, ''); } catch(e){ return; }
    function toast(t){
      var el = document.getElementById('rtoast');
      if (!el){
        el = document.createElement('div'); el.id = 'rtoast';
        el.style.cssText = 'position:fixed;left:50%;bottom:calc(40px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:50;padding:10px 18px;border-radius:999px;background:rgba(13,10,26,.92);color:#fff;font-weight:700;font-size:15px;pointer-events:none;white-space:nowrap';
        document.body.append(el);
      }
      el.textContent = t; el.style.display = 'block';
      clearTimeout(tm); tm = setTimeout(function(){ el.style.display = 'none'; }, 2000);
    }
    window.addEventListener('popstate', function(){
      var now = Date.now();
      if (current === 'home' && now - lastBack < 2000){ history.back(); return; }
      try { history.pushState({ r: 1 }, ''); } catch(e){}
      if (current === 'player'){ $('#homeBtn').click(); }
      else if (current === 'parent'){ show('home'); }
      else if (current === 'home'){ lastBack = now; toast('اضغطي رجوع مرة تانية للخروج'); }
    });
  })();


  /* ---------- user-made sections ---------- */
  (function(){
    var inp = $('#catName'), ico = $('#catIcon'), add = $('#catAdd'), list = $('#catList');
    if (!inp || !add || !list) return;
    function draw(){
      list.textContent = '';
      CATS.forEach(function(c){
        var row = document.createElement('div'); row.className = 'catrow';
        var nm = document.createElement('span'); nm.textContent = c.icon + ' ' + c.name;
        var del = document.createElement('button'); del.type = 'button'; del.className = 'del'; del.textContent = 'حذف';
        var armed = false, tm = null;
        del.addEventListener('click', function(){
          if (!armed){ armed = true; del.textContent = 'تأكيد الحذف'; del.classList.add('armed'); tm = setTimeout(function(){ armed = false; del.textContent = 'حذف'; del.classList.remove('armed'); }, 4000); return; }
          clearTimeout(tm);
          var mine = videos.filter(function(v){ return v.cat === c.id; });
          Promise.all(mine.map(function(v){ return putMeta(v.id, { cat: '' }).then(function(){ v.cat = ''; }); })).then(function(){
            CATS = CATS.filter(function(x){ return x.id !== c.id; }); saveCats();
            if (tab === c.id) tab = 'all';
            renderTabs(); draw(); renderHome(); renderParent(true);
          });
        });
        row.append(nm, del); list.append(row);
      });
    }
    add.addEventListener('click', function(){
      var name = inp.value.trim().slice(0, 14);
      if (!name) return;
      if (CATS.length >= 8){ inp.value = ''; inp.placeholder = 'وصلتي للحد الأقصى (٨ أقسام)'; return; }
      CATS.push({ id: 'c:' + Date.now().toString(36), name: name, icon: ico.value || '\u2B50' });
      saveCats(); inp.value = '';
      renderTabs(); draw(); renderHome(); renderParent(true);
    });
    draw();
    window.__drawCats = draw;
  })();

  /* ---------- move all videos (with names, sections, marks) to another phone through one file ---------- */
  (function(){
    var exB = $('#exportBtn'), imB = $('#importBtn'), imI = $('#importInput'), stat = $('#xferStat');
    if (!exB || !imB || !imI) return;
    var MAGIC = 'RAHAF1';
    function say(t){ stat.textContent = t; }
    function utf8(s){ return new TextEncoder().encode(s); }
    var exN = $('#exportNewBtn');
    function sentGet(){ try { return JSON.parse(localStorage.getItem('rahaf-sent') || '{}'); } catch(e){ return {}; } }
    function sentAdd(ids){ var s = sentGet(); ids.forEach(function(i){ s[i] = 1; }); try { localStorage.setItem('rahaf-sent', JSON.stringify(s)); } catch(e){} }
    function doExport(onlyNew){
      var sent = sentGet();
      var list = onlyNew ? videos.filter(function(v){ return !sent[v.id]; }) : videos;
      if (!videos.length){ say('مفيش فيديوهات تتنقل.'); return; }
      if (!list.length){ say('مفيش فيديوهات جديدة من آخر مرة بعتي فيها.'); return; }
      exB.disabled = true; if (exN) exN.disabled = true;
      say('بجهّز الملف (' + arNum(list.length) + ' فيديو)...');
      var items = list.map(function(v){ return { meta: v }; });
      var parts = [];
      var chain = Promise.resolve();
      items.forEach(function(it){
        chain = chain.then(function(){ return getBlob(it.meta.id); }).then(function(b){
          if (!b) throw new Error('missing');
          it.size = b.size; parts.push(b);
        });
      });
      chain.then(function(){
        var head = utf8(JSON.stringify({ v: 1, items: items, cats: CATS }));
        var len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, head.length);
        var file = new File([utf8(MAGIC), len, head].concat(parts), 'rahaf-videos.rahaf', { type: 'application/octet-stream' });
        var mb = Math.round(file.size / 1048576);
        function download(){
          var u = URL.createObjectURL(file), a = document.createElement('a');
          a.href = u; a.download = 'rahaf-videos.rahaf'; document.body.append(a); a.click(); a.remove();
          setTimeout(function(){ URL.revokeObjectURL(u); }, 60000);
          sentAdd(list.map(function(v){ return v.id; }));
          say('الملف نزل في التنزيلات (' + arNum(mb) + ' ميجا، ' + arNum(list.length) + ' فيديو). ابعتيه للتليفون التاني بـ Quick Share أو واتساب.');
        }
        if (navigator.canShare && navigator.canShare({ files: [file] })){
          return navigator.share({ files: [file], title: 'فيديوهات رهف' }).then(function(){ sentAdd(list.map(function(v){ return v.id; })); say('اتبعت (' + arNum(mb) + ' ميجا، ' + arNum(list.length) + ' فيديو).'); }, function(e){
            if (e && e.name === 'AbortError'){ say('اتلغى.'); return; }
            download();
          });
        }
        download();
      }).catch(function(){ say('ما قدرتش أجهّز الملف. جرّبي تاني.'); }).then(function(){ exB.disabled = false; if (exN) exN.disabled = false; });
    }
    exB.addEventListener('click', function(){ doExport(false); });
    if (exN) exN.addEventListener('click', function(){ doExport(true); });
    imB.addEventListener('click', function(){ imI.click(); });
    imI.addEventListener('change', function(){
      var f = this.files && this.files[0]; this.value = '';
      if (!f) return;
      imB.disabled = true;
      say('بقرا الملف...');
      f.slice(0, 10).arrayBuffer().then(function(buf){
        var u = new Uint8Array(buf);
        if (String.fromCharCode.apply(null, u.slice(0, 6)) !== MAGIC) throw new Error('bad');
        var n = new DataView(buf).getUint32(6);
        return f.slice(10, 10 + n).text().then(function(txt){ return { n: n, h: JSON.parse(txt) }; });
      }).then(function(r){
        (r.h.cats || []).forEach(function(c){ if (c && c.id && c.name && !catById(c.id) && CATS.length < 8){ CATS.push({ id: String(c.id), name: String(c.name).slice(0, 14), icon: String(c.icon || '\u2B50') }); } });
        saveCats(); renderTabs(); if (window.__drawCats) window.__drawCats();
        var off = 10 + r.n, items = r.h.items || [], done = 0, skipped = 0, bad = 0;
        var have = {}; videos.forEach(function(v){ have[v.id] = 1; have[(v.size || 0) + '|' + (v.createdAt || 0)] = 1; });
        var chain = Promise.resolve();
        items.forEach(function(it){
          var start = off; off += it.size;
          chain = chain.then(function(){
            var m = it.meta;
            if (have[m.id] || have[(m.size || 0) + '|' + (m.createdAt || 0)]){ skipped++; return; }
            var id = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
            var meta = {}; for (var k in m) meta[k] = m[k]; meta.id = id;
            var blob = f.slice(start, start + it.size, m.type || 'video/mp4');
            say('بحفظ ' + arNum(done + skipped + bad + 1) + ' من ' + arNum(items.length) + '...');
            return tx(['meta', 'blobs'], 'readwrite', function(t){
              t.objectStore('blobs').put(blob, id);
              t.objectStore('meta').put(meta);
            }).then(function(){ done++; sentAdd([id]); }, function(){ bad++; });
          });
        });
        return chain.then(function(){
          say('خلصنا: ' + arNum(done) + ' اتضافوا' + (skipped ? ' · ' + arNum(skipped) + ' كانوا موجودين' : '') + (bad ? ' · ' + arNum(bad) + ' ماتحفظوش' : '') + '.');
          return reload();
        });
      }).catch(function(){ say('الملف ده مش ملف فيديوهات رهف، أو اتبوظ. جرّبي تاني.'); }).then(function(){ imB.disabled = false; });
    });
  })();
  var returnTo = null, returnId = null;
  $('#homeBtn').addEventListener('click', function(){
    closePlayer();
    if (returnTo === 'parent'){
      returnTo = null; renderHome(); show('parent');
      var rid = returnId; returnId = null;
      setTimeout(function(){
        var rows = document.querySelectorAll('#plist .row'), r = null;
        for (var k = 0; k < rows.length; k++){ if (rows[k].dataset.vid === rid){ r = rows[k]; break; } }
        if (r) r.scrollIntoView({ block: 'center' });
      }, 30);
    }
    else show('home');
  });
  $('#prevBtn').addEventListener('click', function(){ var t = $('#track'); t.scrollBy({ top: -t.clientHeight, behavior: 'smooth' }); });
  $('#nextBtn').addEventListener('click', function(){ var t = $('#track'); t.scrollBy({ top: t.clientHeight, behavior: 'smooth' }); });

  /* ---------- time limit ---------- */
  setInterval(function(){
    if (current === 'player' && document.visibilityState === 'visible'){
      elapsed += 1;
      if (limitMin > 0 && elapsed >= limitMin * 60){
        closePlayer();
        show('done');
      }
    }
  }, 1000);

  makeHold($('#doneHold'), function(){ elapsed = 0; show('home'); });
  makeHold($('#parentHold'), function(){ openParent(); });
  $('#emptyAdd').addEventListener('click', function(){ openParent(); });
  $('#backHome').addEventListener('click', function(){ show('home'); });

  /* ---------- parent panel ---------- */
  function openParent(){
    renderParent(true);
    show('parent');
  }

  function renderUsage(){
    var el = $('#usage');
    if (!videos.length){ el.textContent = ''; return; }
    var sum = videos.reduce(function(a, v){ return a + (v.size || 0); }, 0);
    var base = 'المحفوظ على التليفون: ' + fmtSize(sum);
    el.textContent = base;
    try {
      if (navigator.storage && navigator.storage.estimate){
        navigator.storage.estimate().then(function(e){
          if (e && e.quota && e.quota > e.usage && videos.length) el.textContent = base + ' · المتاح تقريبًا: ' + fmtSize(e.quota - e.usage);
        }, function(){});
      }
    } catch(e){}
  }

  function renderParent(force){
    var sig = videos.map(function(v){ return v.id; }).join(',');
    $('#fileInput').disabled = !storageOk;
    $('#addLabel').classList.toggle('disabled', !storageOk);
    var cn = $('#capnote');
    if (!storageOk){ cn.hidden = false; cn.textContent = 'المتصفح ده مش بيسمح بحفظ الفيديوهات. افتحي التطبيق من متصفح عادي مش وضع التخفي.'; }
    else cn.hidden = true;

    $('#count').textContent = videos.length ? '(' + arNum(videos.length) + ')' : '';
    $('#plistEmpty').hidden = videos.length > 0;
    renderUsage();
    Array.prototype.forEach.call(document.querySelectorAll('#chips .chip'), function(c){
      c.setAttribute('aria-pressed', String(parseInt(c.dataset.min, 10) === limitMin));
    });

    if (!force && sig === parentSig) return;
    parentSig = sig;
    var list = $('#plist');
    list.textContent = '';
    videos.forEach(function(v){
      var row = document.createElement('div');
      row.className = 'row';
      row.dataset.vid = v.id;
      var th = document.createElement('video');
      th.muted = true;
      th.setAttribute('playsinline', '');
      th.preload = 'metadata';
      lazyVideo(th, v.id);
      var input = document.createElement('input');
      input.type = 'text';
      input.id = 'title-' + v.id;
      input.maxLength = 60;
      input.value = v.title;
      input.placeholder = 'اسم الفيديو (اختياري)';
      input.setAttribute('aria-label', 'اسم الفيديو');
      input.addEventListener('change', function(){
        var t = input.value.trim().slice(0, 60);
        putTitle(v.id, t).then(function(){ v.title = t; renderHome(); }, function(){
          addStatus('الاسم').fail('ما اتحفظش، جرّبي تاني');
        });
      });
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.textContent = 'حذف';
      var armed = false, tm = null;
      del.addEventListener('click', function(){
        if (!armed){
          armed = true;
          del.textContent = 'تأكيد الحذف';
          del.classList.add('armed');
          tm = setTimeout(function(){ armed = false; del.textContent = 'حذف'; del.classList.remove('armed'); }, 4000);
          return;
        }
        clearTimeout(tm);
        del.disabled = true;
        removeVideo(v.id).then(function(){
          if (urls[v.id]){ try { URL.revokeObjectURL(urls[v.id]); } catch(e){} delete urls[v.id]; }
          return reload();
        }, function(){
          del.disabled = false;
          armed = false; del.textContent = 'حذف'; del.classList.remove('armed');
          addStatus('الحذف').fail('ما اتحذفش، جرّبي تاني');
        });
      });
      var cat = document.createElement('select');
      cat.className = 'catsel';
      cat.setAttribute('aria-label', 'القسم');
      [['', 'القسم: الكل'], ['songs', '\u{1F3B5} أغاني'], ['cartoon', '\u{1F9F8} كرتون']].concat(CATS.map(function(c){ return [c.id, c.icon + ' ' + c.name]; })).forEach(function(o){
        var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; cat.append(op);
      });
      cat.value = v.cat || '';
      if (cat.value !== (v.cat || '')) cat.value = '';
      cat.addEventListener('change', function(){
        var c = cat.value;
        putMeta(v.id, { cat: c }).then(function(){ v.cat = c; renderHome(); }, function(){
          addStatus('القسم').fail('ما اتحفظش، جرّبي تاني');
        });
      });
      var mid = document.createElement('div');
      mid.className = 'mid';
      var mu = document.createElement('button');
      mu.type = 'button';
      mu.className = 'musel' + (v.mute ? ' on' : '');
      mu.textContent = v.mute ? '\u{1F507} من غير صوت (دوسي للتشغيل)' : '\u{1F50A} الصوت شغال (دوسي للكتم)';
      mu.addEventListener('click', function(){
        var m = !v.mute;
        putMeta(v.id, { mute: m }).then(function(){
          v.mute = m;
          mu.className = 'musel' + (m ? ' on' : '');
          mu.textContent = m ? '\u{1F507} من غير صوت (دوسي للتشغيل)' : '\u{1F50A} الصوت شغال (دوسي للكتم)';
        }, function(){ addStatus('الصوت').fail('ما اتحفظش، جرّبي تاني'); });
      });
      var cl = document.createElement('button');
      cl.type = 'button';
      function clTxt(){ cl.className = 'musel' + (v.clean ? ' on' : ''); cl.textContent = v.clean ? '\u2705 راجعته: من غير موسيقى' : '\u2B1C لسه ما اتراجعش (دوسي لو نضيف)'; }
      clTxt();
      cl.addEventListener('click', function(){
        var c = !v.clean;
        putMeta(v.id, { clean: c }).then(function(){ v.clean = c; clTxt(); renderHome(); }, function(){ addStatus('العلامة').fail('ما اتحفظتش، جرّبي تاني'); });
      });
      var pl = document.createElement('button');
      pl.type = 'button';
      pl.className = 'musel';
      pl.textContent = '\u25B6 شغّليه للمراجعة';
      pl.addEventListener('click', function(){
        returnTo = 'parent';
        returnId = v.id;
        shown = videos.slice();
        openPlayer(videos.indexOf(v));
      });
      mid.append(pl, input, cat, mu, cl);
      row.append(th, mid, del);
      list.append(row);
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('#chips .chip'), function(c){
    c.addEventListener('click', function(){
      limitMin = parseInt(c.dataset.min, 10) || 0;
      elapsed = 0;
      saveLimit(limitMin);
      Array.prototype.forEach.call(document.querySelectorAll('#chips .chip'), function(x){
        x.setAttribute('aria-pressed', String(x === c));
      });
    });
  });

  /* ---------- adding videos ---------- */
  var failList = [];
  function addStatus(name){
    var row = document.createElement('div');
    row.className = 'urow';
    var n = document.createElement('span'); n.className = 'un'; n.textContent = name;
    var s = document.createElement('span'); s.className = 'us';
    row.append(n, s);
    var box = $('#ustat');
    box.append(row);
    var kids = box.children;
    while (kids.length > 8){
      var old = null;
      for (var k = 0; k < kids.length; k++){ if (kids[k].className.indexOf('bad') < 0){ old = kids[k]; break; } }
      if (!old) break;
      box.removeChild(old);
    }
    return {
      set: function(t){ s.textContent = t; },
      ok: function(t){ row.className = 'urow ok'; s.textContent = t; },
      fail: function(t){ row.className = 'urow bad'; s.textContent = t; failList.push({ name: name, why: t }); },
      skip: function(t){ row.className = 'urow'; s.textContent = t; }
    };
  }

  function errMsg(e){
    var n = e && e.name;
    if (n === 'QuotaExceededError') return 'مساحة التليفون خلصت';
    if (n === 'DataCloneError' || n === 'InvalidStateError') return 'المتصفح ماقدرش يحفظ الفيديو ده';
    return 'حصلت مشكلة، جرّبي تاني';
  }

  /* ---------- shrinking ---------- */
  var QUALITY = {
    small:  { dim: 640, vbps: 700000,  abps: 64000 },
    medium: { dim: 960, vbps: 1500000, abps: 96000 },
    off:    null
  };
  var quality = readQuality();
  function readQuality(){
    try { var q = localStorage.getItem('rahaf-quality'); return (q && q in QUALITY) ? q : 'off'; }
    catch(e){ return 'off'; }
  }
  function saveQuality(q){ try { localStorage.setItem('rahaf-quality', q); } catch(e){} }
  function paintQuality(){
    Array.prototype.forEach.call(document.querySelectorAll('#qchips .chip'), function(c){
      c.setAttribute('aria-pressed', String(c.dataset.q === quality));
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('#qchips .chip'), function(c){
    c.addEventListener('click', function(){ quality = c.dataset.q; saveQuality(quality); paintQuality(); });
  });
  paintQuality();

  /* Re-encode smaller in the browser. Runs in real time: takes about as long as the video.
     Resolves with {file, skipped}. skipped = already small, kept as is. */
  function compressVideo(file, q, onProgress){
    return new Promise(function(resolve, reject){
      if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return reject({ code: 'nocompress' });
      var url = URL.createObjectURL(file);
      var v = document.createElement('video');
      v.setAttribute('playsinline', '');
      v.preload = 'auto';
      v.src = url;
      var done = false, raf = 0, actx = null, recRef = null;
      function onHide(){
        if (document.visibilityState !== 'hidden' || done) return;
        done = true;
        cleanup();
        try { if (recRef && recRef.state !== 'inactive') recRef.stop(); } catch(e){}
        reject({ code: 'interrupted' });
      }
      document.addEventListener('visibilitychange', onHide);
      function cleanup(){
        document.removeEventListener('visibilitychange', onHide);
        cancelAnimationFrame(raf);
        try { URL.revokeObjectURL(url); } catch(e){}
        try { v.pause(); } catch(e){}
        try { if (actx) actx.close(); } catch(e){}
      }
      function fail(){ if (done) return; done = true; cleanup(); reject({ code: 'compress' }); }
      v.onerror = fail;
      v.onloadedmetadata = function(){
        var dur = v.duration;
        if (!isFinite(dur) || dur <= 0 || !v.videoWidth) return fail();
        var srcBps = file.size * 8 / dur;
        var scale = Math.min(1, q.dim / Math.max(v.videoWidth, v.videoHeight));
        if (scale >= 1 && srcBps <= (q.vbps + q.abps) * 1.25){
          if (done) return;
          done = true; cleanup();
          return resolve({ file: file, skipped: true });
        }
        var w = Math.max(2, Math.round(v.videoWidth * scale / 2) * 2);
        var h = Math.max(2, Math.round(v.videoHeight * scale / 2) * 2);
        var canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        var ctx = canvas.getContext('2d');
        var stream = canvas.captureStream(30);
        try {
          var AC = window.AudioContext || window.webkitAudioContext;
          actx = new AC();
          var node = actx.createMediaElementSource(v);
          var dest = actx.createMediaStreamDestination();
          node.connect(dest);
          dest.stream.getAudioTracks().forEach(function(t){ stream.addTrack(t); });
          if (actx.state === 'suspended') actx.resume();
        } catch(e){ actx = null; }
        var mime = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].filter(function(m){
          try { return MediaRecorder.isTypeSupported(m); } catch(e){ return false; }
        })[0];
        var rec;
        try {
          rec = new MediaRecorder(stream, mime
            ? { mimeType: mime, videoBitsPerSecond: q.vbps, audioBitsPerSecond: q.abps }
            : { videoBitsPerSecond: q.vbps });
        } catch(e){ return fail(); }
        recRef = rec;
        var chunks = [];
        rec.ondataavailable = function(e){ if (e.data && e.data.size) chunks.push(e.data); };
        rec.onerror = fail;
        rec.onstop = function(){
          if (done) return;
          done = true;
          cleanup();
          var base = (rec.mimeType || mime || 'video/webm').split(';')[0];
          var name = file.name.replace(/\.[^.]+$/, '') + (base.indexOf('mp4') >= 0 ? '.mp4' : '.webm');
          resolve({ file: new File([new Blob(chunks, { type: base })], name, { type: base }), skipped: false });
        };
        function draw(){
          if (done) return;
          ctx.drawImage(v, 0, 0, w, h);
          onProgress(Math.min(1, v.currentTime / dur));
          raf = requestAnimationFrame(draw);
        }
        v.onended = function(){ cancelAnimationFrame(raf); if (rec.state !== 'inactive') rec.stop(); };
        rec.start(1000);
        v.muted = !actx;
        var p = v.play();
        if (p && p.then){
          p.then(draw, function(){
            v.muted = true;
            var q2 = v.play();
            if (q2 && q2.then) q2.then(draw, fail); else draw();
          });
        } else draw();
      };
    });
  }

  /* keep the screen on while work runs, and carry on after a call or a screen lock */
  var upWake = null, busy = 0;
  /* a silent sound keeps Android from freezing the page when the screen goes off */
  var keepA = null;
  function keepAliveOn(){
    try {
      if (keepA) return;
      var n = 16000, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
      var w = function(o, s){ for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
      v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true);
      v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      for (var i = 0; i < n; i++) v.setInt16(44 + i * 2, (i % 2 ? 2 : -2), true);
      keepA = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' })));
      keepA.loop = true;
      var p = keepA.play(); if (p && p.catch) p.catch(function(){});
      if ('mediaSession' in navigator && window.MediaMetadata) navigator.mediaSession.metadata = new MediaMetadata({ title: 'بيضيف الفيديوهات...', artist: 'رهف تيوب' });
    } catch(e){}
  }
  function keepAliveOff(){
    try {
      if (keepA){ keepA.pause(); keepA.removeAttribute('src'); keepA = null; }
      if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
    } catch(e){}
  }
  function holdAwake(){
    keepAliveOn();
    try {
      if ('wakeLock' in navigator && !upWake){
        navigator.wakeLock.request('screen').then(function(l){
          upWake = l;
          l.addEventListener('release', function(){ upWake = null; });
        }, function(){});
      }
    } catch(e){}
  }
  function freeAwake(){
    keepAliveOff();
    try { if (upWake) upWake.release(); } catch(e){}
    upWake = null;
  }
  document.addEventListener('visibilitychange', function(){
    if (document.visibilityState === 'visible' && busy > 0) holdAwake();
  });
  function waitVisible(){
    return new Promise(function(resolve){
      if (document.visibilityState === 'visible') return resolve();
      function f(){
        if (document.visibilityState === 'visible'){
          document.removeEventListener('visibilitychange', f);
          setTimeout(resolve, 600);
        }
      }
      document.addEventListener('visibilitychange', f);
    });
  }
  function work(n){ busy += n; if (busy > 0) holdAwake(); else { busy = 0; freeAwake(); } }

  /* Run fn(); if the screen went off or a call came in, wait and run it again. */
  function withResume(st, fn){
    var tries = 0;
    function attempt(){
      var hid = false;
      function mark(){ if (document.visibilityState === 'hidden') hid = true; }
      document.addEventListener('visibilitychange', mark);
      return fn().then(function(r){
        document.removeEventListener('visibilitychange', mark);
        return r;
      }, function(e){
        document.removeEventListener('visibilitychange', mark);
        if ((hid || (e && e.code === 'interrupted')) && tries < 6){
          tries++;
          st.set('اتوقف لما الشاشة طفت. هيكمّل أول ما ترجعي للتطبيق');
          return waitVisible().then(attempt);
        }
        throw e;
      });
    }
    return attempt();
  }

  function saved(a, b){
    var d = a - b;
    return d > 1048576 ? ' · وفّرنا ' + sizeMb(d) + ' ميجا' : '';
  }

  var skipCount = 0;
  function srcKeyOf(f){ return f.name + '|' + f.size; }
  function alreadySaved(f){
    var k = srcKeyOf(f);
    return videos.some(function(v){ return v.srcKey === k || (!v.srcKey && !v.compressed && v.size === f.size); });
  }
  function addOne(f){
    var st = addStatus(f.name);
    if (alreadySaved(f)){ skipCount++; st.skip('اتضاف قبل كده، اتخطّى'); return Promise.resolve(); }
    if (f.type && f.type.indexOf('video/') !== 0){ st.fail('ده مش فيديو'); return Promise.resolve(); }
    var q = QUALITY[quality];
    var note = '';
    function prep(){
      if (!q) return Promise.resolve(f);
      st.set('بيتصغّر... سيبي الشاشة منوّرة');
      return withResume(st, function(){
        return compressVideo(f, q, function(p){
          st.set('بيتصغّر... ' + arNum(Math.round(p * 100)) + '٪ سيبي الشاشة منوّرة');
        });
      }).then(function(r){
        if (r.skipped){ note = ' · حجمه صغير أصلاً'; return f; }
        if (r.file.size >= f.size){ note = ' · اتحفظ كما هو'; return f; }
        return r.file;
      }, function(e){
        if (e && e.code === 'interrupted') throw e;
        note = ' · اتحفظ كما هو (ماقدرتش أصغّره)';
        return f;
      });
    }
    return prep().then(function(file){
      st.set('بيتحفظ...');
      return putVideo(file, { compressed: file !== f || !!q, srcKey: srcKeyOf(f) }).then(function(){
        st.ok('تمت الإضافة' + saved(f.size, file.size) + note);
        if (!askedPersist){
          askedPersist = true;
          try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function(){}); } catch(e){}
        }
        return lightReload();
      });
    }).catch(function(e){
      st.fail(e && e.code === 'interrupted' ? 'اتوقف، ضيفيه تاني' : errMsg(e));
    });
  }

  $('#fileInput').addEventListener('change', function(){
    var files = Array.prototype.slice.call(this.files || []);
    this.value = '';
    if (!files.length) return;
    work(files.length);
    failList = []; skipCount = 0;
    batchSave({ total: files.length, pending: files.map(function(f){ return f.name; }) });
    var chain = Promise.resolve();
    files.forEach(function(f){
      chain = chain.then(function(){ return addOne(f); }).then(function(){ batchDone(f.name); work(-1); }, function(){ batchDone(f.name); work(-1); });
    });
    chain.then(function(){ batchClear(); return reload(); }).then(function(){ showSummary(files.length, failList.slice(), skipCount); });
  });

  var BKEY = 'rahaf-batch';
  function batchSave(b){ try { localStorage.setItem(BKEY, JSON.stringify(b)); } catch(e){} }
  function batchLoad(){ try { return JSON.parse(localStorage.getItem(BKEY) || 'null'); } catch(e){ return null; } }
  function batchClear(){ try { localStorage.removeItem(BKEY); } catch(e){} }
  function batchDone(name){
    var b = batchLoad(); if (!b) return;
    var i = b.pending.indexOf(name); if (i >= 0) b.pending.splice(i, 1);
    batchSave(b);
  }
  function showPending(){
    var b = batchLoad();
    if (!b || !b.pending || !b.pending.length) return;
    var old = $('#sumbox'); if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'sumbox'; box.className = 'sumbox bad';
    var t = document.createElement('div'); t.className = 'sumt';
    t.textContent = 'الإضافة الأخيرة وقفت قبل ما تخلص. فاضل ' + arNum(b.pending.length) + ' فيديو من ' + arNum(b.total) + ' ما اتضافوش:';
    box.append(t);
    var tip = document.createElement('div'); tip.className = 'sumr';
    var tb = document.createElement('span'); tb.textContent = 'اختاري الفيديوهات كلها تاني، والتطبيق هيتخطّى اللي اتضاف قبل كده ويضيف الباقي بس.';
    tip.append(tb); box.append(tip);
    b.pending.slice(0, 8).forEach(function(n){
      var r = document.createElement('div'); r.className = 'sumr';
      var nn = document.createElement('b'); nn.textContent = n; r.append(nn); box.append(r);
    });
    if (b.pending.length > 8){ var more = document.createElement('div'); more.className = 'sumr'; var ms = document.createElement('span'); ms.textContent = 'و' + arNum(b.pending.length - 8) + ' فيديو غيرهم'; more.append(ms); box.append(more); }
    var go = document.createElement('button');
    go.type = 'button'; go.className = 'btn block'; go.textContent = 'كمّلي: اختاري الفيديوهات تاني';
    go.addEventListener('click', function(){ var fi = $('#fileInput'); if (fi) fi.click(); });
    var ok = document.createElement('button');
    ok.type = 'button'; ok.className = 'btn ghost block'; ok.textContent = 'تمام';
    ok.addEventListener('click', function(){ batchClear(); box.remove(); });
    box.insertBefore(go, box.children[1]);
    box.append(ok);
    var st = $('#ustat'); st.parentNode.insertBefore(box, st);
  }
  setTimeout(showPending, 600);

  function showSummary(total, bad, skipped){
    var old = $('#sumbox'); if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'sumbox';
    box.className = 'sumbox' + (bad.length ? ' bad' : ' ok');
    var t = document.createElement('div'); t.className = 'sumt';
    var sk = skipped ? ' (منهم ' + arNum(skipped) + ' كانوا متضافين قبل كده)' : '';
    t.textContent = bad.length
      ? 'اتضاف ' + arNum(total - bad.length) + ' من ' + arNum(total) + sk + '. دول ما اتضافوش:'
      : 'تمام، اتضافوا كلهم (' + arNum(total) + ')' + sk;
    box.append(t);
    bad.forEach(function(b){
      var r = document.createElement('div'); r.className = 'sumr';
      var n = document.createElement('b'); n.textContent = b.name;
      var w = document.createElement('span'); w.textContent = b.why;
      r.append(n, w); box.append(r);
    });
    var ok = document.createElement('button');
    ok.type = 'button'; ok.className = 'btn ghost block'; ok.textContent = 'تمام';
    ok.addEventListener('click', function(){ box.remove(); });
    box.append(ok);
    var st = $('#ustat'); st.parentNode.insertBefore(box, st);
  }

  /* remove duplicate videos (same size and type): keep one copy of each */
  (function(){
    var b = $('#cleanOnlyBtn'); if (!b) return;
    function t(){ b.setAttribute('aria-pressed', String(cleanOnly)); b.textContent = cleanOnly ? '\u2705 رهف بتشوف الفيديوهات النضيفة بس (دوسي للإلغاء)' : 'خلّي رهف تشوف الفيديوهات النضيفة بس'; }
    t();
    b.addEventListener('click', function(){
      cleanOnly = !cleanOnly;
      try { localStorage.setItem('rahaf-cleanonly', cleanOnly ? '1' : '0'); } catch(e){}
      t(); renderHome();
    });
  })();
  function dupScore(v){ return (v.fav ? 4 : 0) + (v.cat ? 2 : 0) + (v.title ? 1 : 0); }
  function findDups(){
    var groups = {}, del = [];
    videos.forEach(function(v){ if (v.size > 0) (groups[v.size + '|' + (v.type || '')] = groups[v.size + '|' + (v.type || '')] || []).push(v); });
    Object.keys(groups).forEach(function(k){
      var g = groups[k]; if (g.length < 2) return;
      g.sort(function(a, b){ return dupScore(b) - dupScore(a) || a.createdAt - b.createdAt; });
      del = del.concat(g.slice(1));
    });
    return del;
  }
  function dupBox(text, buttons){
    var old = $('#sumbox'); if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'sumbox'; box.className = 'sumbox ok';
    var t = document.createElement('div'); t.className = 'sumt'; t.textContent = text; box.append(t);
    buttons.forEach(function(b){
      var x = document.createElement('button');
      x.type = 'button'; x.className = 'btn ' + (b.ghost ? 'ghost ' : '') + 'block'; x.textContent = b.label;
      x.addEventListener('click', b.fn); box.append(x);
    });
    var st = $('#ustat'); st.parentNode.insertBefore(box, st);
    return box;
  }
  $('#dedupBtn').addEventListener('click', function(){
    var del = findDups();
    if (!del.length){ dupBox('مفيش فيديوهات متكررة', [{ label: 'تمام', ghost: true, fn: function(){ $('#sumbox').remove(); } }]); return; }
    dupBox('لقيت ' + arNum(del.length) + ' فيديو متكرر (نسخ زيادة من نفس الفيديو). أمسحهم وأسيب نسخة واحدة من كل فيديو؟', [
      { label: 'أيوه، امسحي ' + arNum(del.length), fn: function(){
        var n = 0, chain = Promise.resolve();
        del.forEach(function(v){
          chain = chain.then(function(){ return removeVideo(v.id); }).then(function(){
            if (urls[v.id]){ try { URL.revokeObjectURL(urls[v.id]); } catch(e){} delete urls[v.id]; }
            n++;
          }, function(){});
        });
        chain.then(function(){ parentSig = ''; return reload(); }).then(function(){
          dupBox('اتمسح ' + arNum(n) + ' فيديو متكرر', [{ label: 'تمام', ghost: true, fn: function(){ $('#sumbox').remove(); } }]);
        });
      } },
      { label: 'لأ', ghost: true, fn: function(){ $('#sumbox').remove(); } }
    ]);
  });

  /* shrink videos that are already saved */
  var shrinking = false;
  function shrinkSaved(){
    if (shrinking) return;
    var q = QUALITY[quality] || QUALITY.small;
    var todo = videos.filter(function(v){ return !v.compressed; });
    var btn = $('#shrinkBtn');
    if (!todo.length){ addStatus('الفيديوهات المحفوظة').ok('كلها متصغّرة'); return; }
    shrinking = true; btn.disabled = true;
    work(todo.length);
    var before = 0, after = 0;
    var chain = Promise.resolve();
    todo.forEach(function(v, i){
      chain = chain.then(function(){
        var st = addStatus((v.title || 'فيديو ' + arNum(videos.indexOf(v) + 1)) + ' (' + arNum(i + 1) + '/' + arNum(todo.length) + ')');
        return getBlob(v.id).then(function(b){
          if (!b) throw new Error('missing');
          var f = new File([b], 'video', { type: b.type || v.type });
          st.set('بيتصغّر... سيبي الشاشة منوّرة');
          return withResume(st, function(){
            return compressVideo(f, q, function(p){
              st.set('بيتصغّر... ' + arNum(Math.round(p * 100)) + '٪ سيبي الشاشة منوّرة');
            });
          }).then(function(r){
            before += f.size;
            if (r.skipped || r.file.size >= f.size){
              after += f.size;
              return replaceVideo(v.id, null, true).then(function(){ st.ok('حجمه صغير أصلاً'); });
            }
            after += r.file.size;
            return replaceVideo(v.id, r.file, true).then(function(){
              if (urls[v.id]){ try { URL.revokeObjectURL(urls[v.id]); } catch(e){} delete urls[v.id]; }
              st.ok('من ' + sizeMb(f.size) + ' ل ' + sizeMb(r.file.size) + ' ميجا');
            });
          });
        }).catch(function(e){
          st.fail(e && e.code === 'interrupted' ? 'اتوقف، جرّبي تاني' : 'ماقدرتش أصغّره');
        }).then(function(){ work(-1); });
      });
    });
    chain.then(function(){
      shrinking = false; btn.disabled = false;
      parentSig = '';
      var s = addStatus('الخلاصة');
      s.ok(after < before ? 'وفّرنا ' + sizeMb(before - after) + ' ميجا' : 'خلص');
      return reload();
    });
  }
  $('#shrinkBtn').addEventListener('click', shrinkSaved);

  /* ---------- install help (only in the hosted app package) ---------- */
  var isPkg = !!window.RAHAF_PWA;
  var deferred = null;
  function isStandalone(){
    try { return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; }
    catch(e){ return false; }
  }
  function isIos(){
    return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function renderInstall(){
    var box = $('#installBox');
    if (!isPkg){ box.hidden = true; return; }
    box.hidden = false;
    var t = $('#installText'), b = $('#installBtn');
    b.hidden = true;
    if (isStandalone()) t.textContent = 'التطبيق متثبّت على التليفون ✓ والفيديوهات بتشتغل من غير نت.';
    else if (deferred){ t.textContent = 'ثبّتي التطبيق عشان يبقى له أيقونة على الشاشة الرئيسية.'; b.hidden = false; }
    else if (isIos()) t.textContent = 'على الآيفون: من سفاري اضغطي زر المشاركة ثم «إضافة إلى الشاشة الرئيسية». بعدها افتحي التطبيق من الأيقونة وضيفي الفيديوهات من جواه.';
    else t.textContent = 'من قائمة المتصفح (⋮) اختاري «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».';
  }
  window.addEventListener('beforeinstallprompt', function(e){ e.preventDefault(); deferred = e; renderInstall(); });
  window.addEventListener('appinstalled', function(){ deferred = null; renderInstall(); });
  $('#installBtn').addEventListener('click', function(){
    if (!deferred) return;
    deferred.prompt();
    deferred.userChoice.then(function(){ deferred = null; renderInstall(); }, function(){});
  });

  /* ---------- start ---------- */
  function renderAll(){
    renderHome();
    renderParent(false);
  }

  function init(){
    renderAll();
    renderInstall();
    openDb().then(listMeta).then(function(m){
      videos = m;
      loaded = true;
      renderAll();
    }, function(){
      storageOk = false;
      loaded = true;
      renderAll();
    });
  }

  init();
})();
