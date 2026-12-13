// Géorisques: per bron een eigen status, deelresultaten, nooit "inconnu" voor ontbrekende data.
import { fetchJson, overallStatus } from './http.js';

export const GEORISQUES = 'https://georisques.gouv.fr/api/v1';

export function rapportLink(insee) {
  return insee
    ? `https://georisques.gouv.fr/mes-risques/connaitre-les-risques-pres-de-chez-moi/rapport?form-commune=true&codeInsee=${insee}`
    : 'https://georisques.gouv.fr/mes-risques/connaitre-les-risques-pres-de-chez-moi';
}

// GASPAR kent alleen de hele gemeente: voor de arrondissementen van Parijs, Lyon en Marseille is het
// antwoord voor de arrondissementscode leeg. Dan vragen we de moedergemeente (Parijs 2e: 75102 -> 75056).
export function gasparInsee(insee) {
  if (!insee) return insee;
  if (/^751(0[1-9]|1\d|20)$/.test(insee)) return '75056';
  if (/^6938[1-9]$/.test(insee)) return '69123';
  if (/^132(0[1-9]|1[0-6])$/.test(insee)) return '13055';
  return insee;
}

const hasRows = (r) => Array.isArray(r.data && r.data.data) && r.data.data.length > 0;

// Zet een fetchJson-resultaat om naar { status, ms, ... }: ok | leeg | time-out | fout
function statusOf(r) {
  if (!r.ok) return r.status;
  return hasRows(r) ? 'ok' : 'leeg';
}

// Totaalbudget voor alle bronnen samen; daarna komen deelresultaten terug.
export const RISQUES_BUDGET_MS = 7000;

export async function fetchRisques({ lat, lon, insee, fetchImpl, base = GEORISQUES, budgetMs = RISQUES_BUDGET_MS }) {
  const budget = new AbortController();
  const budgetTimer = setTimeout(() => budget.abort(), budgetMs);
  // Eén gedeelde signal; geen tweede poging na time-out, wel na een 5xx zolang het budget loopt.
  const opts = { timeoutMs: budgetMs, retries: 1, retryOnTimeout: false, signal: budget.signal, fetchImpl };
  const ll = `${lon},${lat}`;
  const calls = {
    gaspar: insee ? fetchJson(`${base}/gaspar/risques?code_insee=${gasparInsee(insee)}`, opts) : null,
    catnat: insee ? fetchJson(`${base}/gaspar/catnat?code_insee=${gasparInsee(insee)}&page_size=1`, opts) : null,
    radon: insee ? fetchJson(`${base}/radon?code_insee=${insee}`, opts) : null,
    zonage_sismique: insee ? fetchJson(`${base}/zonage_sismique?code_insee=${insee}`, opts) : null,
    icpe: fetchJson(`${base}/installations_classees?latlon=${ll}&rayon=2000`, opts),
    cavites: fetchJson(`${base}/cavites?latlon=${ll}&rayon=500`, opts),
    sis: fetchJson(`${base}/ssp/conclusions_sis?latlon=${ll}&rayon=500`, opts),
  };
  const keys = Object.keys(calls);
  const results = await Promise.all(keys.map((k) => calls[k]));
  clearTimeout(budgetTimer);
  const R = Object.fromEntries(keys.map((k, i) => [k, results[i]]));

  const bronnen = {};
  for (const k of keys) {
    bronnen[k] = R[k]
      ? { status: statusOf(R[k]), ms: R[k].ms, ...(R[k].ok ? {} : { fout: R[k].error }) }
      : { status: 'fout', ms: 0, fout: 'geen INSEE-code opgegeven' };
  }

  const rows = (k) => (R[k] && R[k].ok && hasRows(R[k]) ? R[k].data.data : []);
  const out = { bronnen, links: { rapport: rapportLink(insee), erp: 'https://errial.georisques.gouv.fr/' } };

  // Commune-gebonden bronnen: leeg betekent hier "geen gegevens", niet "geen risico".
  const radon = rows('radon')[0];
  out.radon = { status: bronnen.radon.status };
  if (radon) {
    const cat = parseInt(radon.classe_potentiel, 10);
    out.radon.categorie = Number.isFinite(cat) ? cat : null;
    out.radon.niveau = { 1: 'faible', 2: 'moyen', 3: 'fort' }[cat] || null;
  }

  const zone = rows('zonage_sismique')[0];
  out.seisme = { status: bronnen.zonage_sismique.status };
  if (zone) {
    const z = parseInt(zone.code_zone, 10);
    out.seisme.zone = Number.isFinite(z) ? z : null;
    out.seisme.niveau = { 1: 'tres_faible', 2: 'faible', 3: 'moyen', 4: 'fort', 5: 'tres_fort' }[z] || null;
  }

  const gaspar = rows('gaspar')[0];
  // GASPAR zonder antwoord voor de gemeente is "geen gegevens", nooit "geen risico".
  const gasparStatus = bronnen.gaspar.status === 'leeg' ? 'geen_gegevens' : bronnen.gaspar.status;
  out.inondation = { status: gasparStatus, details: [] };
  out.argiles = { status: gasparStatus, alea: null };
  out.autres = [];
  out.gaspar = { status: gasparStatus, insee: gasparInsee(insee) || null, risques: [], aantal: null };
  if (gaspar && Array.isArray(gaspar.risques_detail)) {
    for (const risque of gaspar.risques_detail) {
      const label = risque.libelle_risque_long || '';
      const t = label.toLowerCase();
      if (t.includes('inondation') || t.includes('crue')) out.inondation.details.push(label);
      else if (t.includes('tassements') || t.includes('argile')) out.argiles.alea = label;
      else if (!t.includes('séisme') && !t.includes('radon')) out.autres.push(label);
    }
    out.inondation.aanwezig = out.inondation.details.length > 0;
    out.argiles.aanwezig = !!out.argiles.alea;
    // Alle risico's van de gemeente; hoofdrisico = code van twee cijfers (11 Inondation, 13 Séisme), de rest zijn onderdelen.
    out.gaspar.risques = gaspar.risques_detail.map((x) => ({
      code: String(x.num_risque || ''), label: x.libelle_risque_long || '', hoofd: String(x.num_risque || '').length === 2,
    }));
    out.gaspar.aantal = out.gaspar.risques.filter((x) => x.hoofd).length;
  }
  const cn = R.catnat;
  out.catnat = { status: !R.catnat ? 'fout' : (cn.ok ? 'ok' : cn.status), aantal: cn && cn.ok && Number.isFinite(cn.data && cn.data.results) ? cn.data.results : null };

  // Puntbronnen: leeg = niets gevonden binnen de straal (geldige uitkomst).
  const icpe = rows('icpe');
  out.industriel = {
    status: bronnen.icpe.status, straal_m: 2000, aantal: icpe.length,
    seveso: icpe.some((i) => String(i.regime || '').toLowerCase().includes('seveso')),
    installations: icpe.slice(0, 5),
  };
  const cav = rows('cavites');
  out.cavites = { status: bronnen.cavites.status, straal_m: 500, aantal: cav.length, details: cav.slice(0, 3) };
  const sis = rows('sis');
  out.pollution = { status: bronnen.sis.status, straal_m: 500, aantal: sis.length, sites: sis.slice(0, 3) };

  out.status = overallStatus(Object.values(bronnen).map((b) => (b === bronnen.gaspar ? gasparStatus : b.status)));
  out.samenvatting = risicoSamenvatting(out);
  return out;
}

// Eén telling voor de samenvatting bovenaan en de details: dezelfde lijst wordt in beide getoond.
// aantal = null als GASPAR niet antwoordde: dan is het aantal onbekend en nooit 0.
export function risicoSamenvatting(out) {
  const good = (s) => s === 'ok' || s === 'leeg';
  const gemeente = (out.gaspar && out.gaspar.risques || []).filter((x) => x.hoofd).map((x) => x.label);
  const nabij = [];
  if (out.industriel && out.industriel.aantal) nabij.push(out.industriel.seveso ? 'Zware industrie (SEVESO) binnen 2 km' : 'Industriële installaties (ICPE) binnen 2 km');
  if (out.cavites && out.cavites.aantal) nabij.push('Holtes (cavités) binnen 500 m');
  if (out.pollution && out.pollution.aantal) nabij.push('Vervuilde bodem (SIS) binnen 500 m');
  const puntBronnen = [out.industriel, out.cavites, out.pollution];
  const gemeenteBekend = !!(out.gaspar && out.gaspar.status === 'ok' && out.gaspar.aantal != null);
  const volledig = gemeenteBekend && puntBronnen.every((b) => b && good(b.status));
  return {
    aantal: gemeenteBekend ? gemeente.length + nabij.length : null,
    gemeente, nabij, gemeente_bekend: gemeenteBekend, volledig,
  };
}
