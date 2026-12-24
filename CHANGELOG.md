# Istoric versiuni CineNAS

## v1.7
- **Suport complet Smart TV (Samsung Tizen / LG webOS mai vechi)**: adăugată interfața ultra-ușoară **`/tv`** în HTML/CSS/ES5 clasic (fără dependențe moderne) cu autentificare, bibliotecă, seriale, player video HTML5, selectare audio multi-limbă, subtitrări externe + încorporate, sync `±0.5s`, mărime text, reluare automată și navigare cu telecomanda.
- **Redirecționare automată de pe TV**: televizoarele vechi care rămâneau blocate pe ecranul negru `CineNAS` sunt trimise automat pe `/tv` (direct de pe server după User-Agent, prin `<script nomodule>` sau dacă interfața modernă nu pornește în 4 secunde). Poți reveni oricând la varianta completă cu butonul **„Versiunea completă”**.

## v1.6
- **Fix critic schimbare audio (Node.js 22)**: eliminat `req.on('close')` care oprea instant `ffmpeg` înainte să trimită primul cadru video/audio; acum stream-ul cu audio alternativ (inclusiv **EAC3/Dolby Digital Plus 5.1** din filme AMZN WEB-DL!) merge fluent cu `-c:v copy` și sunet AAC.
- **Subtitrări încorporate din MKV/MP4**: playerul detectează și afișează acum direct în lista de subtitrări toate subtitrările text din interiorul filmului (`Încorporată: Română`, `Engleză` etc.), extrase rapid cu `ffmpeg` și păstrate în cache RAM.
- **Auto-transcodare audio EAC3/AC3/DTS** în player pentru Chrome/Android (nu mai rămâne mut sau cu eroare când deschizi direct un `.mkv`).
- **Detectare îmbunătățită limbi** (`en-us`, `ro-ro`, nume în `title`) + mesaj clar dacă `ffprobe` lipsește pe NAS.
- **Fix descărcare coperți lipsă**: adăugată sursă de rezervă **IMDb Suggest** (pentru filme noi 2025–2026), fallback automat între surse dacă o imagine dă 404, suprascriere fișiere `.jpg` goale/corupte (`≤512B`) și curățare mai bună a titlurilor (nu mai taie cuvinte precum `Max`, `Web` sau titluri cu cratimă gen `Spider-Man`, nici ani din titlu gen `Wonder Woman 1984`).

## v1.5
- **Audio în mai multe limbi în player**:
  - Detectare automată a tuturor pistelor audio (ex: Română, Engleză, Franceză etc.) via `ffprobe` (`GET /api/media/tracks`).
  - Selector **Audio** direct lângă selectorul de subtitrări (afișat doar când filmul are cel puțin 2 piste audio).
  - Schimbare nativă în Safari/iOS/Edge și schimbare automată cu remux rapid (`-c:v copy`, prioritate minimă CPU/disk, oprire imediată la închidere) în Chrome/Android, cu sincronizare automată a subtitrărilor și controale `-30s/-10s/+10s/+30s`.
  - Convertorul MKV/AVI → MP4 păstrează acum **toate** limbile audio din film (`-map 0:a?`) în loc să arunce pistele secundare.

## v1.4
- **Fix `Unexpected end of JSON input` la căutare și alte cereri**:
  - Eliminat middleware-ul asincron `res.json` gzip (care putea trimite răspunsuri goale/întrerupte prin Tailscale HTTPS), păstrând compresia gzip stabilă pentru `/api/library` și fișierele statice.
  - Tratare sigură `try/catch` în `/api/torrents/search`, parsare text sigură pentru FileList.io, handler global JSON de erori și protecție `unhandledRejection` în `server.ts`.
  - Helper `readJsonSafe()` și timeout clar pe căutare torrente (mesaje clare în română în loc de `Unexpected end of JSON input`).

## v1.3
- **Fix deconectări în timpul procesării (NAS 512MB RAM / dual-core ARMv7)**:
  - Toate procesele grele (`ffmpeg`, `whisper`, `npm install`, `vite build`) rulează acum cu prioritate minimă CPU și disk (`nice -n 19` + `ionice -c 3`) și un singur thread (`-threads 1` / `-t 1`), lăsând mereu un nucleu și disk-ul libere pentru interfață, streaming, Tailscale și SSH.
  - Serializare completă cu pauză de 8s între conversii, muxare subtitrări, generare subtitrări și update GitHub — niciodată două procese grele simultan.
  - Actualizarea din GitHub refuză politicos să pornească dacă o conversie/procesare e în curs (evită OOM / căderea serverului).
  - Timeout-uri HTTP `keepAliveTimeout` / `headersTimeout` mărite pentru Tailscale HTTPS proxy și polling mai lejer în timpul procesării.

## v1.2
- **Stabilitate NAS (512MB RAM)**:
  - Mutex între convertor video și muxare subtitrări — nu mai rulează niciodată două procese `ffmpeg` în același timp (prevenire blocare/crash OOM).
  - Cache în RAM (verificat după `mtime`) pentru configurare, metadate și autentificare — reduce masiv citirile de pe HDD la fiecare deschidere și încărcare de coperți.
  - Închidere sigură a stream-urilor video și coperți la deconectare/seek + protecție dublu-click pe actualizarea coperților.
  - Limite de siguranță pentru cache-ul gzip static și skip la pre-warm în timpul update-ului GitHub.
  - Serviciul `systemd` folosește binar direct `tsx` (economisește ~40MB RAM față de `npx`).
- **Viteză pe telefon și reconectare**:
  - Cache în memorie pentru progresul redării (fără `JSON.parse` repetat pe sute de filme la fiecare scroll/render).
  - Polling inteligent care se oprește când aplicația e în fundal și nu suprapune cereri lente pe Tailscale.
  - Timeout-uri pe cereri API și ecran clar „Nu s-a putut conecta la NAS” cu buton **Reîncearcă conexiunea**.
  - Optimizare randare listă/grid (`content-visibility: auto`).

## v1.1
- **Convertor inteligent MKV/AVI → MP4**:
  - Mod implicit **Remux rapid** pentru fișiere H.264 / HEVC (păstrează video-ul cu `-c:v copy` și `-tag:v hvc1`, convertește doar audio la AAC stereo) — finalizează în 1–2 minute pe NAS în loc de ore întregi.
  - Mod **H.264 720p** rapid pentru fișiere vechi (XviD/DivX/MPEG4/WMV) sau compatibilitate maximă.
  - **Detectare automată + selecție multiplă („Selectează toate”)** pentru toate fișierele convertibile de pe NAS.
  - Progres live cu timp procesat / total, viteză, ETA, oprire garantată (`SIGTERM` → `SIGKILL`) și invalidare imediată a cache-ului bibliotecii la finalizare.
- **Pull-to-refresh pe telefon**: trage în jos în aplicație pentru reîmprospătarea bibliotecii, stării conversiilor și torrentelor.
- **Viteză și optimizare NAS**: compresie gzip în RAM pentru fișiere statice și `/api/library`, încărcare separată pe tab-uri (lazy loading), cache browser 7 zile pentru coperți cu `304`, pictograme PWA comprimate și fonturi neblocante.
- **Versiune afișată în aplicație (`v1.1`)** și în `/api/health`.

## v1.0
- Streaming video direct din folderele NAS cu suport subtitrări RO/EN și player nativ pe telefon/TV.
- Integrare Transmission RPC, căutare torrente (inclusiv FileList.io cu Audio RO) și acces extern prin Tailscale HTTPS / Cloudflare Tunnel.
- Aplicație instalabilă PWA cu pictograme optimizate.
