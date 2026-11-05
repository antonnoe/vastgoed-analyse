# CLAUDE.md

Repo: vastgoed-analyse

## Wat dit is
Dashboard dat officiële Franse open data combineert voor vastgoedanalyse, voor Nederlandse kopers in Frankrijk. Tabbladen: Overzicht, Prijzen (DVF), Risico's (Géorisques), Kadaster, Energie (DPE en internetdekking). Wordt ingebed op infofrankrijk.com.

## Live adres
https://vastgoed-analyse-v84x.vercel.app (gebruikt in scripts/smoke.mjs en .github/workflows/smoke.yml). De README noemt https://vastgoed-analyse.vercel.app.

## Opbouw
- api/: dvf.js, risques.js, cadastre.js, urbanisme.js, dpe.js, health.js (Vercel-functies, Node)
- lib/: http.js (fetchJson, time-out, retry, CORS), validate.js, sources.js, dvf-core.js, dvf-service.js, risques-core.js
- public/index.html: frontend
- scripts/smoke.mjs: smoke-test tegen de live URL
- tests/: unit-tests, draaien offline
- .github/workflows/smoke.yml: unit-tests en smoke-test, wekelijks en bij push naar main
- vercel.json: regio cdg1, langere maxDuration en meer geheugen voor api/dvf.js en api/health.js, header X-Robots-Tag noindex, nofollow

## Techniek
Statische site met Vercel serverless functions, ES modules, Node 20 of hoger, geen build en geen runtime-afhankelijkheden in package.json. Scripts: npm test (node --test), npm run smoke.

## Externe diensten en namen van omgevingsvariabelen
- Diensten: files.data.gouv.fr (geo-dvf), georisques.gouv.fr, data.geopf.fr (BAN), apicarto.ign.fr, geo.api.gouv.fr, data.ademe.fr, Vercel, GitHub Actions
- Omgevingsvariabelen: VERCEL_GIT_COMMIT_SHA (health), SMOKE_BASE_URL (smoke-test, ook als repository-variabele), GITHUB_STEP_SUMMARY (Actions)
- Er zijn geen API-sleutels nodig.

## Hoe het live gaat
Deploy op Vercel vanuit GitHub (push naar main). De Action wacht na een push tot Vercel de commit heeft uitgerold (via /api/health?quick=1) en draait daarna de smoke-test.

## Regels en besluiten
Bron: README.md.
- Alle pagina's en API-antwoorden hebben X-Robots-Tag noindex, nofollow.
- CORS is een allowlist (ALLOWED_ORIGINS in lib/http.js), geen wildcard.
- De DVF-API geeft geen losse transacties en geen adressen terug, alleen statistiek en meta, en cachet of logt niets met adressen.
- Ondergrens voor de prijsstatistiek: minimaal 10 verkopen, daaronder te_weinig en geen getal.
- Geen taxatie: de mediaan per m2 is een indicatie.
- Bij 0 GPU-resultaten of een Géorisques-storing toont het dashboard dat letterlijk, nooit als "geen risico".
- Moselle, Bas-Rhin, Haut-Rhin en Mayotte hebben geen DVF-dekking.

Laatst nagelopen: 5 november 2026
