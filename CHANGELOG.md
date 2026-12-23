# Istoric versiuni CineNAS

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
