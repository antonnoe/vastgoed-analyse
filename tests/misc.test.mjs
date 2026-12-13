import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchJson } from '../lib/http.js';
import { parseCoords, deptFromInsee, deptFromPostcode } from '../lib/validate.js';
import { fetchRisques } from '../lib/risques-core.js';

test('coördinaten validatie', () => {
  const p = (q) => parseCoords(new URLSearchParams(q));
  assert.ok(p('lat=43.29&lon=5.37').lat);
  assert.ok(p('lat=abc&lon=5').error);
  assert.ok(p('lat=&lon=5').error);
  assert.ok(p('lat=0&lon=0').error);
  assert.ok(p('lat=48.85&lon=2.35').lat);
  assert.ok(p('lat=-21.1&lon=55.5').lat); // Réunion
  assert.ok(p('lat=52.37&lon=4.9').error); // Amsterdam
});

test('departement', () => {
  assert.equal(deptFromInsee('2A004'), '2A');
  assert.equal(deptFromInsee('2B033'), '2B');
  assert.equal(deptFromInsee('97411'), '974');
  assert.equal(deptFromInsee('13055'), '13');
  assert.equal(deptFromPostcode('20000'), '2A');
  assert.equal(deptFromPostcode('20200'), '2B');
  assert.equal(deptFromPostcode('97400'), '974');
  assert.equal(deptFromPostcode('06000'), '06');
});

test('fetchJson: time-out + retry', async () => {
  let n = 0;
  const hang = (url, { signal }) => { n++; return new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('a'), { name: 'AbortError' })))); };
  const r = await fetchJson('http://x', { timeoutMs: 50, retries: 1, retryDelayMs: 1, fetchImpl: hang });
  assert.equal(r.status, 'time-out'); assert.equal(n, 2);
});

test('fetchJson: retry bij 503, geen retry bij 404, slaagt na retry', async () => {
  let n = 0;
  const f503then200 = async () => (++n === 1 ? new Response('', { status: 503 }) : new Response('{"a":1}', { status: 200 }));
  const ok = await fetchJson('http://x', { retryDelayMs: 1, fetchImpl: f503then200 });
  assert.equal(ok.ok, true); assert.equal(ok.attempts, 2);
  n = 0;
  const f404 = async () => { n++; return new Response('', { status: 404 }); };
  const bad = await fetchJson('http://x', { retryDelayMs: 1, fetchImpl: f404 });
  assert.equal(bad.status, 'fout'); assert.equal(n, 1);
});

test('risques: deelresultaten met status per bron', async () => {
  const f = async (url) => {
    if (url.includes('/radon')) return new Response(JSON.stringify({ data: [{ classe_potentiel: '3' }] }), { status: 200 });
    if (url.includes('/cavites')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes('/gaspar')) return new Response('', { status: 503 });
    return new Response('', { status: 404 });
  };
  const slow = (u, o) => f(u);
  const r = await fetchRisques({ lat: 43.3, lon: 5.37, insee: '13055', fetchImpl: slow });
  assert.equal(r.radon.status, 'ok'); assert.equal(r.radon.niveau, 'fort');
  assert.equal(r.cavites.status, 'leeg');
  assert.equal(r.inondation.status, 'fout');
  assert.equal(r.status, 'deels');
  assert.ok(r.links.rapport.includes('13055'));
});

test('risques: totaalbudget, deelresultaten, geen retry na time-out', async () => {
  const calls = {};
  const f = (url, o) => {
    const k = url.split('/api/v1/')[1].split('?')[0];
    calls[k] = (calls[k] || 0) + 1;
    if (k === 'radon') return Promise.resolve(new Response(JSON.stringify({ data: [{ classe_potentiel: '2' }] }), { status: 200 }));
    return new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('abort'), { name: 'AbortError' }))));
  };
  const t0 = Date.now();
  const r = await fetchRisques({ lat: 43.3, lon: 5.37, insee: '13055', fetchImpl: f, budgetMs: 200 });
  const ms = Date.now() - t0;
  assert.ok(ms < 600, `duurde ${ms} ms`);
  assert.equal(r.radon.status, 'ok');
  assert.equal(r.bronnen.cavites.status, 'time-out');
  assert.equal(r.status, 'deels');
  assert.equal(calls.cavites, 1);
});

test('risques: 5xx wordt binnen het budget nog eens geprobeerd', async () => {
  let n = 0;
  const f = async (url) => {
    if (url.includes('/radon')) { n++; return n === 1 ? new Response('', { status: 503 }) : new Response(JSON.stringify({ data: [{ classe_potentiel: '1' }] }), { status: 200 }); }
    return new Response('', { status: 404 });
  };
  const r = await fetchRisques({ lat: 43.3, lon: 5.37, insee: '13055', fetchImpl: f, budgetMs: 2000 });
  assert.equal(r.radon.status, 'ok'); assert.equal(n, 2);
});

test('risques: SIS via /ssp/conclusions_sis met latlon (lon,lat) en rayon', async () => {
  const urls = [];
  const f = async (url) => {
    urls.push(url);
    if (url.includes('/ssp/conclusions_sis')) {
      return new Response(JSON.stringify({ results: 1, page: 1, total_pages: 1, data: [{ identifiant_ssp: 'SSP1', id_sis: '34SIS1', nom: 'Site', code_insee: '34172', statut_classification: 'Publié' }], response_code: 200 }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  const r = await fetchRisques({ lat: 43.6119, lon: 3.8772, insee: '34172', fetchImpl: f });
  const sisUrl = urls.find((u) => u.includes('conclusions_sis'));
  assert.ok(sisUrl.endsWith('/api/v1/ssp/conclusions_sis?latlon=3.8772,43.6119&rayon=500'), sisUrl);
  assert.equal(r.bronnen.sis.status, 'ok');
  assert.equal(r.pollution.aantal, 1);
  assert.equal(r.pollution.sites[0].id_sis, '34SIS1');
  assert.ok(!urls.some((u) => /\/api\/v1\/sis\?/.test(u)));
});

import { gasparInsee, risicoSamenvatting } from '../lib/risques-core.js';

test('risques: arrondissementen vragen GASPAR voor de moedergemeente', async () => {
  assert.equal(gasparInsee('75102'), '75056');
  assert.equal(gasparInsee('69383'), '69123');
  assert.equal(gasparInsee('13203'), '13055');
  assert.equal(gasparInsee('34172'), '34172');
  const urls = [];
  const f = async (url) => { urls.push(url); return new Response(JSON.stringify({ data: [] }), { status: 200 }); };
  await fetchRisques({ lat: 48.865, lon: 2.343, insee: '75102', fetchImpl: f });
  assert.ok(urls.some((u) => u.includes('/gaspar/risques?code_insee=75056')), urls.join('\n'));
  assert.ok(urls.some((u) => u.includes('/gaspar/catnat?code_insee=75056')));
});

test('risques: samenvatting telt hetzelfde als de details; GASPAR zonder antwoord is nooit 0', async () => {
  const gaspar = { data: [{ code_insee: '34172', risques_detail: [
    { num_risque: '11', libelle_risque_long: 'Inondation' },
    { num_risque: '113', libelle_risque_long: 'Par une crue torrentielle' },
    { num_risque: '12', libelle_risque_long: 'Mouvement de terrain' },
    { num_risque: '127', libelle_risque_long: 'Tassements différentiels' },
    { num_risque: '13', libelle_risque_long: 'Séisme' },
    { num_risque: '16', libelle_risque_long: 'Feu de forêt' },
    { num_risque: '18', libelle_risque_long: 'Radon' },
  ] }] };
  const mk = (gasparBody) => async (url) => {
    if (url.includes('/gaspar/risques')) return new Response(JSON.stringify(gasparBody), { status: 200 });
    if (url.includes('/gaspar/catnat')) return new Response(JSON.stringify({ results: 37, data: [{}] }), { status: 200 });
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  const ok = await fetchRisques({ lat: 43.6, lon: 3.87, insee: '34172', fetchImpl: mk(gaspar) });
  assert.equal(ok.gaspar.aantal, 5);            // vijf hoofdrisico's, onderdelen (113, 127) tellen niet apart
  assert.equal(ok.samenvatting.aantal, 5);
  assert.equal(ok.samenvatting.gemeente.length, ok.gaspar.risques.filter((x) => x.hoofd).length);
  assert.equal(ok.samenvatting.volledig, true);
  assert.equal(ok.catnat.aantal, 37);

  const leeg = await fetchRisques({ lat: 48.8, lon: 2.3, insee: '75102', fetchImpl: mk({ data: [] }) });
  assert.equal(leeg.samenvatting.aantal, null); // onbekend, nooit 0
  assert.equal(leeg.inondation.status, 'geen_gegevens');
  assert.equal(leeg.status, 'deels');

  const stuk = await fetchRisques({ lat: 43.6, lon: 3.87, insee: '34172', fetchImpl: async () => new Response('', { status: 503 }), budgetMs: 500 });
  assert.equal(stuk.samenvatting.aantal, null);

  assert.equal(risicoSamenvatting({ gaspar: { status: 'ok', aantal: 2, risques: [{ hoofd: true, label: 'a' }, { hoofd: true, label: 'b' }] }, industriel: { status: 'time-out' }, cavites: { status: 'ok', aantal: 0 }, pollution: { status: 'ok', aantal: 0 } }).volledig, false);
});
