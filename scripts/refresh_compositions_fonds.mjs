#!/usr/bin/env node
/**
 * refresh_compositions_fonds.mjs — compositions of the equity ETFs held, for the look-through
 * exposure tool (Actions › Allocations, « Décomposer les ETF »).
 *
 * Public sources only, no account, no terms to accept:
 *   VWCE  Vanguard      full holdings — JSON service behind the public product page (paged)
 *   MWRD  Amundi        full holdings — JSON service behind amundietf.fr (ISIN-keyed)
 *   SXR8  iShares       full holdings — JSON service behind the public product page (as-of date
 *                       read from the page itself)
 *   ANAU  BNP Paribas AM publishes its holdings only behind a disclaimer: no direct public file.
 *                       Fallback = dated PARTIAL breakdown (top 10, countries, sectors) read from
 *                       the public justETF profile, the source of data/fonds_partiels.json.
 *
 * Writes:
 *   data/compositions_fonds.json  full holdings (cache) — one entry per fund, kept as is when a
 *                                 download or a control fails (last valid version wins)
 *   data/fonds_partiels.json      partial breakdowns (justETF), same rule
 *
 * Controls before a fund replaces its previous version: expected ISIN, line count equal to the
 * count announced by the issuer, weights summing to 100 % ± 0.5, composition date present, not in
 * the future and not older than the cached one, countries and sectors recognised for ≥ 99.5 % of
 * the equity weight. Any failure keeps the previous valid version and makes the exit code 1.
 *
 * Usage:
 *   node scripts/refresh_compositions_fonds.mjs                 # all funds
 *   node scripts/refresh_compositions_fonds.mjs --fonds SXR8    # a subset
 *   node scripts/refresh_compositions_fonds.mjs --verifier      # no download: re-run the controls
 */
import { readFile, writeFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'data', 'compositions_fonds.json');
const PARTIELS = join(ROOT, 'data', 'fonds_partiels.json');
const ARGS = process.argv.slice(2);
const VERIFIER = ARGS.includes('--verifier');
const FILTRE = (() => { const i = ARGS.indexOf('--fonds'); return i >= 0 ? String(ARGS[i + 1] || '').toUpperCase().split(',') : null; })();
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const AUJOURDHUI = new Date().toISOString().slice(0, 10);

// Use the same public normalisers as the site, without copying any user files.
import { codePays, normaliserSecteur, FONDS_EXPOSITION } from '../js/engine.js';

const FONDS = {
  VWCE: { emetteur: 'Vanguard', lire: lireVanguard, portId: '9679',
    page: 'https://www.vanguard.co.uk/professional/product/etf/equity/9679/ftse-all-world-ucits-etf-usd-accumulating',
    api: 'https://www.vanguard.co.uk/gpx/graphql' },
  MWRD: { emetteur: 'Amundi', lire: lireAmundi,
    page: 'https://www.amundietf.fr/fr/particuliers/products/equity/amundi-core-msci-world-ucits-etf-acc/ie000bi8ot95',
    api: 'https://www.amundietf.fr/mapi/ProductAPI/getProductsData' },
  SXR8: { emetteur: 'iShares (BlackRock)', lire: lireIshares, productId: '253743',
    page: 'https://www.ishares.com/uk/individual/en/products/253743/ishares-sp-500-b-ucits-etf-acc-fund' },
  ANAU: { emetteur: 'BNP Paribas AM', lire: null,
    page: 'https://www.bnpparibas-am.com/fr-fr/particulier/fundsheet/actions/bnp-paribas-easy-ii-nasdaq-100-ucits-etf-usd-acc-ie000qdffk00/',
    motif: 'Composition publiée derrière un avertissement à accepter : aucun fichier public direct.' },
};
const COLONNES = ['nom', 'poids', 'pays', 'secteur', 'isin', 'ticker', 'nature'];

async function requete(url, opts = {}, essais = 2) {
  let derniere;
  for (let i = 0; i < essais; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
      return r;
    } catch (e) { derniere = e; }
  }
  throw derniere;
}
const texte = async (url, opts) => (await requete(url, opts)).text();
const json = async (url, opts) => (await requete(url, { ...opts, headers: { Accept: 'application/json', ...(opts && opts.headers) } })).json();
const arrondi = (x) => Math.round(x * 1e6) / 1e6;
const decoderHtml = (s) => s.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

// ── Vanguard: GraphQL service of the public product page, paged by lastItemKey ──
async function lireVanguard(f, isin) {
  const page = await texte(f.page);
  if (!page.includes(isin)) throw new Error('la page produit ne mentionne pas ' + isin);
  const requeteGql = 'query FundsHoldingsQuery($portIds: [String!]!, $lastItemKey: String) { borHoldings(portIds: $portIds) { holdings(limit: 1500, lastItemKey: $lastItemKey) { items { issuerName securityLongDescription gicsSectorDescription marketValuePercentage ticker securityType effectiveDate bloombergIsoCountry } totalHoldings lastItemKey } } }';
  const lignes = [], dates = new Set();
  let cle = null, annonce = null;
  for (let tour = 0; tour < 20; tour++) {
    const r = await json(f.api, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://www.vanguard.co.uk', Referer: f.page, 'x-consumer-id': 'uk2' },
      body: JSON.stringify({ operationName: 'FundsHoldingsQuery', variables: { portIds: [f.portId], lastItemKey: cle }, query: requeteGql }) });
    const h = r && r.data && r.data.borHoldings && r.data.borHoldings[0] && r.data.borHoldings[0].holdings;
    if (!h || !Array.isArray(h.items)) throw new Error('réponse Vanguard inattendue');
    annonce = h.totalHoldings;
    for (const it of h.items) {
      if (it.effectiveDate) dates.add(it.effectiveDate);
      const action = /^EQ\./.test(it.securityType || '');
      lignes.push([it.issuerName || it.securityLongDescription || '?', arrondi(Number(it.marketValuePercentage) || 0),
        it.bloombergIsoCountry || null, it.gicsSectorDescription || null, null, it.ticker || null, action ? 'action' : 'liquidite']);
    }
    cle = h.lastItemKey;
    if (!cle || lignes.length >= annonce || !h.items.length) break;
  }
  if (dates.size !== 1) throw new Error('dates de composition multiples : ' + [...dates].join(', '));
  return { dateComposition: [...dates][0], lignes, lignesAnnoncees: annonce, api: f.api };
}

// ── Amundi: product API of amundietf.fr, keyed by the ISIN ──
async function lireAmundi(f, isin) {
  const corps = { context: { countryCode: 'FRA', languageCode: 'fr', userProfileName: 'RETAIL' }, productIds: [isin], productType: 'PRODUCT',
    composition: { compositionFields: ['date', 'type', 'bbg', 'isin', 'name', 'weight', 'quantity', 'currency', 'sector', 'country', 'countryOfRisk'] } };
  const r = await json(f.api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
  const prod = (r.products || [])[0];
  if (!prod || String(prod.productId).toUpperCase() !== isin) throw new Error('ISIN absent de la réponse Amundi');
  const comp = prod.composition || {};
  const dates = new Set(), lignes = [];
  for (const l of comp.compositionData || []) {
    const c = l.compositionCharacteristics || {};
    if (c.date) dates.add(c.date);
    const action = /^(EQUITY|PREFERENCE_SHARES|DEPOSITORY_RECEIPT)/.test(c.type || '');
    lignes.push([c.name || '?', arrondi(100 * (Number(l.weight != null ? l.weight : c.weight) || 0)), c.countryOfRisk || c.country || null,
      c.sector || null, c.isin || null, c.bbg ? String(c.bbg).split(' ')[0] : null, action ? 'action' : 'liquidite']);
  }
  if (dates.size !== 1) throw new Error('dates de composition multiples : ' + [...dates].join(', '));
  return { dateComposition: [...dates][0], lignes, lignesAnnoncees: comp.totalNumberOfInstruments, api: f.api };
}

// ── iShares: product-data service of the public product page; as-of date read from the page ──
async function lireIshares(f, isin) {
  const page = decoderHtml(await texte(f.page));
  if (!page.includes(isin)) throw new Error('la page produit ne mentionne pas ' + isin);
  const date = (page.match(/"componentId":"holdings".*?"initAsOfDates":\{"all":"(\d{8})"\}/) || [])[1];
  const hote = (page.match(/"componentId":"holdings".*?"apiHost":"([^"]+)"/) || [])[1];
  if (!date || !hote) throw new Error('date ou service de composition introuvable sur la page');
  const endpoint = new URL(hote);
  if (endpoint.protocol !== 'https:' || !['www.ishares.com','www.blackrock.com'].includes(endpoint.hostname))
    throw new Error('hôte iShares inattendu');
  const params = new URLSearchParams({ appSubType: 'ISHARES', appType: 'PRODUCT_PAGE', component: 'holdings.all', locale: 'en_GB',
    portfolioId: f.productId, targetSite: 'ishares-uk', userType: 'individual', excludeContent: 'true', asOfDate: date, includeConfig: 'true' });
  const api = hote.replace('blackrock.com/', 'ishares.com/') + params.toString();
  const r = await json(api, { headers: { 'x-application-id': 'pp-ui-csr' } });
  const d = r && r.componentsByNameMap && r.componentsByNameMap.holdings && r.componentsByNameMap.holdings.containersByNameMap
    && r.componentsByNameMap.holdings.containersByNameMap.all && r.componentsByNameMap.holdings.containersByNameMap.all.dataPointsByNameMap;
  if (!d || !d.issueName || !Array.isArray(d.issueName.value)) throw new Error('réponse iShares inattendue');
  const col = (k) => (d[k] && Array.isArray(d[k].value) ? d[k].value : []);
  const noms = col('issueName'), poids = col('holdingPercent'), pays = col('countryOfRisk'), secteurs = col('sectorName'),
    isins = col('isin'), tickers = col('ticker'), classes = col('assetClass');
  const lignes = noms.map((n, i) => [n, arrondi(Number(poids[i]) || 0), pays[i] || null, secteurs[i] || null, isins[i] || null, tickers[i] || null,
    classes[i] === 'Equity' ? 'action' : 'liquidite']);
  const dc = String(d.asOfDate && d.asOfDate.value || date);
  return { dateComposition: dc.slice(0, 4) + '-' + dc.slice(4, 6) + '-' + dc.slice(6, 8), lignes, lignesAnnoncees: noms.length, api: api.split('?')[0] };
}

// ── justETF public profile: partial breakdown (top 10 with ISIN, countries, sectors) ──
async function lirePartielJustetf(base, isin) {
  const url = 'https://www.justetf.com/en/etf-profile.html?isin=' + isin;
  const html = await texte(url);
  const lignesDe = (nom) => {
    const t = (html.match(new RegExp('data-testid="etf-holdings_' + nom + '_table"[\\s\\S]*?</table>')) || [])[0] || '';
    return [...t.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((m) => {
      const r = m[0];
      const n = decoderHtml(((r.match(/value_name">([^<]+)</) || r.match(/title="([^"]+)"/) || [])[1] || '').trim());
      const w = Number(((r.match(/value_percentage">([\d.,]+)%/) || [])[1] || '').replace(',', '.'));
      const i = (r.match(/stock-profiles\/([A-Z]{2}[A-Z0-9]{9}\d)/) || [])[1] || null;
      return n && w > 0 ? (i ? [n, w, i] : [n, w]) : null;
    }).filter(Boolean);
  };
  const date = (html.match(/etf-holdings_reference-date">As of (\d{2})\/(\d{2})\/(\d{4})</) || []).slice(1);
  if (!html.includes(isin)) throw new Error('ISIN absent de la fiche justETF');
  if (date.length !== 3) throw new Error('date de référence introuvable');
  const hors = (l) => l.filter(([n]) => !/^other$/i.test(n));
  return { url, date: date[2] + '-' + date[1] + '-' + date[0], isin,
    pays: hors(lignesDe('countries')), secteur: hors(lignesDe('sectors')), entreprise: lignesDe('top-holdings') };
}

function controlerComplet(base, isin, res, precedent) {
  const erreurs = [], somme = res.lignes.reduce((n, l) => n + l[1], 0);
  const actions = res.lignes.filter((l) => l[6] === 'action');
  const poidsActions = actions.reduce((n, l) => n + l[1], 0);
  const paysInconnus = actions.filter((l) => !codePays(l[2])), secteursInconnus = actions.filter((l) => !normaliserSecteur(l[3]));
  const part = (l) => l.reduce((n, x) => n + x[1], 0);
  if (res.isin && res.isin !== isin) erreurs.push('ISIN incorrect');
  if (actions.length < 100 || poidsActions > somme + 0.000001 || poidsActions < 90
      || res.lignes.some(l => !Number.isFinite(l[1]) || !['action','liquidite'].includes(l[6]))
      || actions.some(l => !l[0] || l[0] === '?' || l[1] < 0)) erreurs.push('composition actions incohérente');
  if (res.lignesAnnoncees != null && res.lignes.length !== res.lignesAnnoncees) erreurs.push(`lignes ${res.lignes.length} ≠ annoncées ${res.lignesAnnoncees}`);
  if (!(Math.abs(somme - 100) <= 0.5)) erreurs.push(`somme des poids ${somme.toFixed(3)} %`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(res.dateComposition || '') || res.dateComposition > AUJOURDHUI) erreurs.push('date de composition invalide : ' + res.dateComposition);
  if (precedent && precedent.dateComposition && res.dateComposition < precedent.dateComposition) erreurs.push(`composition plus ancienne que le cache (${res.dateComposition} < ${precedent.dateComposition})`);
  if (part(paysInconnus) > 0.5) erreurs.push(`pays non reconnus pour ${part(paysInconnus).toFixed(2)} % : ` + [...new Set(paysInconnus.map((l) => l[2]))].slice(0, 8).join(', '));
  if (part(secteursInconnus) > 0.5) erreurs.push(`secteurs non reconnus pour ${part(secteursInconnus).toFixed(2)} % : ` + [...new Set(secteursInconnus.map((l) => l[3]))].slice(0, 8).join(', '));
  return { erreurs, controles: { lignes: res.lignes.length, lignesAnnoncees: res.lignesAnnoncees ?? null, sommePoids: arrondi(somme),
    poidsActions: arrondi(poidsActions), poidsLiquidites: arrondi(somme - poidsActions),
    paysNonReconnus: arrondi(part(paysInconnus)), secteursNonReconnus: arrondi(part(secteursInconnus)), isin } };
}

function controlerPartiel(p, precedent, isin) {
  const erreurs = [];
  if (p.isin !== isin) erreurs.push('ISIN partiel incorrect');
  for (const k of ['pays', 'secteur', 'entreprise']) {
    if ((p[k] || []).some(([n,w]) => !n || !Number.isFinite(w) || w <= 0)) erreurs.push(k + ' : poids invalide');
    const s = (p[k] || []).reduce((n, x) => n + x[1], 0);
    if (!(p[k] || []).length) erreurs.push(k + ' : aucune ligne');
    if (s > 100.01) erreurs.push(`${k} : somme ${s.toFixed(2)} % > 100`);
  }
  if ((p.entreprise || []).length !== 10) erreurs.push('10 lignes attendues dans le top 10');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date || '') || p.date > AUJOURDHUI) erreurs.push('date invalide : ' + p.date);
  if (precedent && precedent.date && p.date < precedent.date) erreurs.push(`ventilation plus ancienne que la précédente (${p.date} < ${precedent.date})`);
  if ((p.pays || []).some(([n]) => !codePays(n))) erreurs.push('pays non reconnu : ' + p.pays.filter(([n]) => !codePays(n)).map(([n]) => n).join(', '));
  return erreurs;
}

async function lireJson(chemin, defaut) {
  if (!existsSync(chemin)) return defaut;
  return JSON.parse(await readFile(chemin, 'utf8'));
}
async function ecrireAtomique(chemin, obj) {
  const t = chemin + '.tmp';
  await writeFile(t, JSON.stringify(obj, null, 1) + '\n');
  await rename(t, chemin);
}

const cache = await lireJson(CACHE, { schema: 1, fonds: {} });
const partiels = await lireJson(PARTIELS, {});
let echecs = 0, modifie = false, partielsModifies = false;
for (const [base, f] of Object.entries(FONDS)) {
  if (FILTRE && !FILTRE.includes(base)) continue;
  const isin = FONDS_EXPOSITION[base].isin;
  const precedent = cache.fonds[base];
  if (VERIFIER) {
    if (precedent && precedent.type === 'complete') {
      const lignes = precedent.lignes || [];
      const { erreurs } = controlerComplet(base, isin, { ...precedent, lignes, lignesAnnoncees: precedent.controles && precedent.controles.lignesAnnoncees }, null);
      console.log((erreurs.length ? '✗ ' : '✓ ') + base + ' cache du ' + precedent.dateComposition + ' (' + lignes.length + ' lignes)' + (erreurs.length ? ' — ' + erreurs.join(' ; ') : ''));
      if (erreurs.length) echecs++;
    } else if (partiels[base]) {
      const e = controlerPartiel(partiels[base], null, isin);
      console.log((e.length ? '✗ ' : '✓ ') + base + ' ventilation partielle du ' + partiels[base].date + (e.length ? ' — ' + e.join(' ; ') : ''));
      if (e.length) echecs++;
    } else { console.log('✗ ' + base + ' : aucune donnée'); echecs++; }
    continue;
  }
  if (f.lire) {
    try {
      const res = await f.lire(f, isin);
      const { erreurs, controles } = controlerComplet(base, isin, res, precedent);
      if (erreurs.length) throw new Error(erreurs.join(' ; '));
      res.lignes.sort((a, b) => b[1] - a[1]);
      cache.fonds[base] = { type: 'complete', isin, emetteur: f.emetteur, page: f.page, api: res.api,
        dateComposition: res.dateComposition, recupere: new Date().toISOString(), controles, colonnes: COLONNES, lignes: res.lignes };
      if (precedent && JSON.stringify({...precedent,recupere:null}) === JSON.stringify({...cache.fonds[base],recupere:null}))
        cache.fonds[base] = precedent;
      else modifie = true;
      console.log(`✓ ${base} ${f.emetteur} : ${res.lignes.length} lignes au ${res.dateComposition}, poids ${controles.sommePoids.toFixed(2)} %`
        + ` (actions ${controles.poidsActions.toFixed(2)} %, liquidités et dérivés ${controles.poidsLiquidites.toFixed(2)} %)`);
    } catch (e) {
      echecs++;
      console.error(`✗ ${base} ${f.emetteur} : ${e.message}` + (precedent ? ` — version du ${precedent.dateComposition} conservée` : ' — repli sur la ventilation partielle'));

    }
  } else {
    console.log(`· ${base} ${f.emetteur} : ${f.motif}`);
    if (!cache.fonds[base] || (cache.fonds[base].type !== 'complete' && cache.fonds[base].motif !== f.motif)) {
      cache.fonds[base] = { type: 'partielle', isin, emetteur: f.emetteur, page: f.page, motif: f.motif, verifie: AUJOURDHUI };
      modifie = true;
    }
  }
  // Partial breakdown (justETF) refreshed for every fund: it is the fallback when the full
  // composition is unavailable, and the only source for ANAU.
  try {
    const p = await lirePartielJustetf(base, isin);
    const e = controlerPartiel(p, partiels[base], isin);
    if (e.length) throw new Error(e.join(' ; '));
    const avant = JSON.stringify(partiels[base] || {});
    partiels[base] = p;
    if (JSON.stringify(p) !== avant) partielsModifies = true;
    console.log(`  ↳ ventilation partielle justETF au ${p.date} : ${p.entreprise.length} entreprises, ${p.pays.length} pays, ${p.secteur.length} secteurs`);
  } catch (e) {
    console.error(`  ↳ ✗ ventilation partielle ${base} : ${e.message}` + (partiels[base] ? ` — version du ${partiels[base].date} conservée` : ''));
    if (!(cache.fonds[base] && cache.fonds[base].type === 'complete')) echecs++;
  }
}
if (!VERIFIER) {
  if (modifie) { cache.schema = 1; cache.genere = new Date().toISOString(); await ecrireAtomique(CACHE, cache); }
  if (partielsModifies) {
    partiels._meta = { source: 'justETF, profils publics des fonds (ventilations partielles : dix premières lignes, pays, secteurs)',
      note: 'Repli de l’outil d’exposition quand la composition complète de l’émetteur est indisponible. Le solde non publié n’est jamais réparti.', maj: AUJOURDHUI };
    await ecrireAtomique(PARTIELS, partiels);
  }
}
console.log(echecs ? `\n${echecs} contrôle(s) en échec — dernières versions valides conservées` : '\n✓ compositions à jour');
process.exit(echecs ? 1 : 0);
