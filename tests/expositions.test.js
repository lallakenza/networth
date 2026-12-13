#!/usr/bin/env node
// ============================================================================
// Look-through exposure tool (Actions › Allocations, « Décomposer les ETF »).
//
// Invariants checked for the 3 owner filters × 5 axes × 2 ETF modes:
//   · the rows sum to the securities total to the cent, and that total equals the previous
//     Actions treemap (same securities, no cash, no debt);
//   · every support (security × owner × account) is split without loss across the rows;
//   · grouped mode keeps each fund whole, decomposed mode never shows a fund as a holding;
//   · Bitcoin and Ether never land in a country, a zone or a sector.
// Then: one NVIDIA row aggregating the direct line and the share of every fund, Alphabet A + C
// merged, Accenture merged across owners, homonyms kept apart, an NVIDIA weight change moving
// exactly the expected amount, search, FX (EUR/USD/JPY/MAD supports), missing or invalid
// composition files, and the committed composition files themselves.
// ============================================================================
const fs = require('fs'), path = require('path'), os = require('os');
const { contenuClair } = require('./_clair.cjs');

const RACINE = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-expo-'));
for (const f of ['engine.js', 'data.js', 'facturation_contract.js']) {
  const brut = f === 'data.js' ? contenuClair() : fs.readFileSync(path.join(RACINE, 'js', f), 'utf-8');
  fs.writeFileSync(path.join(TMP, f), brut.replace(/\?v=\d+/g, ''));
}
const CACHE = JSON.parse(fs.readFileSync(path.join(RACINE, 'data', 'compositions_fonds.json'), 'utf-8'));
const PARTIELS = JSON.parse(fs.readFileSync(path.join(RACINE, 'data', 'fonds_partiels.json'), 'utf-8'));

(async () => {
  const echecs = [];
  const ok = (cond, msg) => { if (!cond) echecs.push(msg); };
  const proche = (a, b, tol = 0.005) => Math.abs(a - b) <= tol;
  const D = await import('file://' + path.join(TMP, 'data.js'));
  const E = await import('file://' + path.join(TMP, 'engine.js'));
  const { compute, calculerExpositions, preparerCompositions, filtrerExpositions, lignesTreemapExposition, EXPO_AXES, FONDS_EXPOSITION, codePays } = E;

  const modele = preparerCompositions(CACHE, PARTIELS);
  const etats = {};
  for (const o of ['both', 'amine', 'nezha']) {
    globalThis.window = { _activeOwner: o };
    etats[o] = compute(D.PORTFOLIO, { ...D.FX_STATIC }, 'static');
  }
  globalThis.window = { _activeOwner: 'both' };
  const supports = etats.both.expositionSupports;
  ok(Array.isArray(supports) && supports.length > 0, 'state.expositionSupports absent');
  const filtre = (o) => supports.filter((s) => o === 'both' || s.proprietaire.toLowerCase() === o);
  const cleSupport = (x) => x.base + '|' + x.proprietaire + '|' + x.compte;

  // ── 1. 3 owners × 5 axes × 2 modes ──
  for (const o of ['both', 'amine', 'nezha']) {
    const cats = o === 'both' ? etats[o].actionsCategories : etats[o].actionsCategoriesOwner[o];
    const treemapAvant = cats.reduce((n, c) => n + c.total, 0);
    const attendus = new Map();
    for (const s of filtre(o)) attendus.set(cleSupport(s), (attendus.get(cleSupport(s)) || 0) + s.valeur);
    const totalAttendu = [...attendus.values()].reduce((n, v) => n + v, 0);
    ok(proche(totalAttendu, treemapAvant, 0.01), `[${o}] supports ${totalAttendu.toFixed(2)} ≠ treemap Actions ${treemapAvant.toFixed(2)}`);
    for (const axe of EXPO_AXES) {
      for (const decompose of [false, true]) {
        const tag = `[${o}/${axe}/${decompose ? 'décomposé' : 'groupé'}]`;
        const avant = JSON.stringify(supports);
        const r = calculerExpositions(supports, modele, { proprietaire: o, axe, decompose });
        ok(JSON.stringify(supports) === avant, tag + ' supports mutés');
        ok(proche(r.total, totalAttendu), `${tag} total ${r.total} ≠ ${totalAttendu}`);
        const somme = r.lignes.reduce((n, l) => n + l.total, 0);
        ok(proche(somme, r.total), `${tag} lignes ${somme.toFixed(4)} ≠ total ${r.total.toFixed(4)}`);
        ok(proche(r.direct + r.via + r.nonVentile + r.liquidites, r.total), tag + ' direct + via + non ventilé + liquidités ≠ total');
        ok(new Set(r.lignes.map((l) => l.cle)).size === r.lignes.length, tag + ' clés de lignes en double');
        const parSupport = new Map();
        for (const l of r.lignes) {
          const c = l.contributions.reduce((n, x) => n + x.valeur, 0);
          ok(proche(c, l.total, 1e-6), `${tag} ${l.libelle} : contributions ≠ total de la ligne`);
          for (const x of l.contributions) parSupport.set(cleSupport(x), (parSupport.get(cleSupport(x)) || 0) + x.valeur);
          if (['pays', 'zone', 'secteur'].includes(axe)) {
            for (const x of l.contributions) {
              if (['IBIT', 'ETHA'].includes(x.base)) ok(l.special === 'crypto', `${tag} ${x.base} dans « ${l.libelle} » au lieu d’un bloc crypto sans pays`);
            }
          }
          if (!decompose) ok(!l.contributions.some((x) => x.type === 'via' || x.type === 'residuel' || x.type === 'liquidite'), `${tag} ${l.libelle} : part d’ETF en mode groupé`);
          if (decompose) ok(!l.contributions.some((x) => x.type === 'support'), `${tag} ${l.libelle} : fonds entier en mode décomposé`);
        }
        for (const [k, v] of attendus) ok(proche(parSupport.get(k) || 0, v), `${tag} support ${k} : ${(parSupport.get(k) || 0).toFixed(4)} ≠ ${v.toFixed(4)}`);
        if (!decompose) {
          for (const s of filtre(o).filter((x) => FONDS_EXPOSITION[x.base])) {
            const c = r.lignes.flatMap((l) => l.contributions).filter((x) => cleSupport(x) === cleSupport(s));
            ok(c.length === 1 && c[0].type === 'support', `${tag} ${s.base} ${s.proprietaire} doit rester un bloc entier`);
          }
        }
        const t = lignesTreemapExposition(r, 40);
        ok(proche(t.reduce((n, l) => n + l.total, 0), r.total), tag + ' treemap ≠ total');
        ok(t.filter((l) => !l.special || !['nonVentile', 'liquidites'].includes(l.special)).length <= 41, tag + ' treemap trop de cases');
      }
    }
  }

  // ── 2. One NVIDIA row: direct line + the share of every fund held ──
  const r = calculerExpositions(supports, modele, { proprietaire: 'both', axe: 'entreprise', decompose: true });
  const nv = r.lignes.filter((l) => /nvidia/i.test(l.libelle));
  ok(nv.length === 1 && nv[0].cle === 'e:nvidia', 'NVIDIA doit former une seule ligne e:nvidia : ' + nv.map((l) => l.cle).join(', '));
  if (nv.length === 1) {
    const n = nv[0];
    const direct = supports.filter((s) => s.base === 'NVDA').reduce((a, s) => a + s.valeur, 0);
    ok(proche(n.direct, direct), `NVIDIA direct ${n.direct} ≠ ${direct}`);
    let viaAttendu = 0;
    for (const s of supports.filter((x) => FONDS_EXPOSITION[x.base])) {
      const f = CACHE.fonds[s.base];
      let w = 0;
      if (f && f.type === 'complete') {
        const tot = f.lignes.reduce((a, l) => a + l[1], 0);
        w = f.lignes.filter((l) => /^NVIDIA/i.test(l[0])).reduce((a, l) => a + l[1], 0) * (tot > 100 ? 100 / tot : 1);
      } else if (PARTIELS[s.base]) w = (PARTIELS[s.base].entreprise || []).filter(([nom]) => /^NVIDIA/i.test(nom)).reduce((a, x) => a + x[1], 0);
      ok(w > 0, `${s.base} sans ligne NVIDIA`);
      viaAttendu += s.valeur * w / 100;
      ok(n.contributions.some((c) => c.type === 'via' && c.base === s.base && c.proprietaire === s.proprietaire), `NVIDIA : contribution via ${s.base} (${s.proprietaire}) absente`);
    }
    ok(proche(n.via, viaAttendu, 0.01), `NVIDIA via ETF ${n.via.toFixed(2)} ≠ ${viaAttendu.toFixed(2)}`);
  }
  const alpha = r.lignes.filter((l) => /alphabet/i.test(l.libelle));
  ok(alpha.length === 1 && alpha[0].cle === 'e:alphabet', 'Alphabet A et C doivent former une seule ligne : ' + alpha.map((l) => l.cle).join(', '));
  if (alpha.length === 1 && CACHE.fonds.SXR8) {
    const totSxr8 = CACHE.fonds.SXR8.lignes.reduce((a, l) => a + l[1], 0);
    const wSxr8 = CACHE.fonds.SXR8.lignes.filter((l) => /^ALPHABET/i.test(l[0])).reduce((a, l) => a + l[1], 0) * (totSxr8 > 100 ? 100 / totSxr8 : 1);
    const c = alpha[0].contributions.find((x) => x.type === 'via' && x.base === 'SXR8');
    ok(c && proche(c.poids, wSxr8, 1e-6), `Alphabet via SXR8 : poids ${c && c.poids} ≠ A + C ${wSxr8}`);
  }
  const acn = r.lignes.filter((l) => /accenture/i.test(l.libelle));
  ok(acn.length === 1, 'Accenture doit former une seule ligne');
  if (acn.length === 1) {
    const directs = acn[0].contributions.filter((c) => c.type === 'direct' && c.base === 'ACN');
    ok(new Set(directs.map((c) => c.proprietaire)).size === 2, 'Accenture : les lignes ACN d’Amine et de Nezha doivent rester distinctes dans la ligne commune');
  }
  // Grouped mode keeps VWCE as one fund row holding both owners' lines.
  const g = calculerExpositions(supports, modele, { proprietaire: 'both', axe: 'entreprise', decompose: false });
  const vwce = g.lignes.find((l) => l.cle === 'f:VWCE');
  ok(vwce && new Set(vwce.contributions.map((c) => c.proprietaire)).size === 2, 'VWCE groupé : une ligne, deux titulaires');
  ok(g.lignes.filter((l) => /nvidia/i.test(l.libelle)).length === 1, 'NVIDIA groupé : une seule ligne directe');

  // ── 3. Homonyms and share classes on a synthetic cache ──
  const synth = { fonds: { SXR8: { type: 'complete', dateComposition: '2026-12-01', colonnes: ['nom', 'poids', 'pays', 'secteur', 'isin', 'ticker', 'nature'], lignes: [
    ['DELTA HOLDINGS INC', 30, 'United States', 'Financials', 'US0000000011', 'DLT', 'action'],
    ['DELTA HOLDINGS', 30, 'Japan', 'Financials', 'JP0000000012', 'DLT', 'action'],
    ['ACME CORP CLASS A', 20, 'United States', 'Industrials', 'US0000000021', 'ACM', 'action'],
    ['ACME CORP CLASS C', 19, 'United States', 'Industrials', 'US0000000022', 'ACMC', 'action'],
    ['USD CASH', 1, null, null, null, null, 'liquidite'],
  ] } } };
  const ms = preparerCompositions(synth, {});
  const sx = [{ proprietaire: 'Nezha', compte: 'IBKR', ticker: 'SXR8.DE', base: 'SXR8', libelle: 'SXR8', valeur: 1000, devise: 'EUR', classe: 'etf', fonds: true }];
  const rs = calculerExpositions(sx, ms, { proprietaire: 'both', axe: 'entreprise', decompose: true });
  ok(rs.lignes.filter((l) => /delta/i.test(l.libelle)).length === 2, 'deux homonymes de pays différents doivent rester distincts');
  const acme = rs.lignes.filter((l) => /acme/i.test(l.libelle));
  ok(acme.length === 1 && proche(acme[0].total, 390), 'deux catégories d’actions d’un même émetteur doivent être réunies');
  ok(new Set(rs.lignes.map((l) => l.libelle)).size === rs.lignes.length, 'libellés en double : homonymes indiscernables à l’affichage');
  ok(proche(rs.lignes.find((l) => l.special === 'liquidites').total, 10), 'liquidités du fonds mal isolées');

  // ── 4. A change in NVIDIA's weight moves exactly the expected amount ──
  const vw = JSON.parse(JSON.stringify(CACHE));
  const lv = vw.fonds.VWCE.lignes;
  const iN = lv.findIndex((l) => /^NVIDIA/i.test(l[0])), iA = lv.findIndex((l) => /^Apple/i.test(l[0]));
  const dw = 1.25;
  lv[iN][1] += dw; lv[iA][1] -= dw;
  const r2 = calculerExpositions(supports, preparerCompositions(vw, PARTIELS), { proprietaire: 'both', axe: 'entreprise', decompose: true });
  const vwceTotal = supports.filter((s) => s.base === 'VWCE').reduce((a, s) => a + s.valeur, 0);
  const totVw = lv.reduce((a, l) => a + l[1], 0);
  const attendu = vwceTotal * dw / 100 * (totVw > 100 ? 100 / totVw : 1);
  const n1 = r.lignes.find((l) => l.cle === 'e:nvidia'), n2 = r2.lignes.find((l) => l.cle === 'e:nvidia');
  ok(n1 && n2 && proche(n2.total - n1.total, attendu, 0.01), `variation NVIDIA ${(n2.total - n1.total).toFixed(2)} ≠ ${attendu.toFixed(2)}`);
  const a1 = r.lignes.find((l) => /^Apple/.test(l.libelle)), a2 = r2.lignes.find((l) => /^Apple/.test(l.libelle));
  ok(a1 && a2 && proche(a1.total - a2.total, attendu, 0.01), 'la baisse d’Apple doit compenser la hausse de NVIDIA');
  ok(proche(r2.total, r.total), 'variation de poids : total modifié');
  const p1 = calculerExpositions(supports, modele, { proprietaire: 'both', axe: 'pays', decompose: true });
  const p2 = calculerExpositions(supports, preparerCompositions(vw, PARTIELS), { proprietaire: 'both', axe: 'pays', decompose: true });
  ok(proche(p1.lignes.find((l) => l.cle === 'p:US').total, p2.lignes.find((l) => l.cle === 'p:US').total, 0.01), 'un transfert entre deux sociétés américaines ne doit pas changer les États-Unis');

  // ── 5. Search ──
  const cherche = (lignes, q) => filtrerExpositions(lignes, q).map((l) => l.cle);
  ok(cherche(r.lignes, 'nvda').includes('e:nvidia'), 'recherche « nvda » sans NVIDIA');
  ok(cherche(r.lignes, 'NVIDIA').length >= 1 && cherche(r.lignes, 'NVIDIA')[0] === 'e:nvidia', 'recherche « NVIDIA »');
  ok(cherche(r.lignes, 'loreal').includes('e:loreal'), 'recherche sans accent « loreal »');
  ok(cherche(p1.lignes, 'etats').includes('p:US'), 'recherche « etats » sans États-Unis');
  ok(cherche(p1.lignes, 'NVDA').includes('p:US'), 'recherche d’un ticker sur l’axe pays : la ligne États-Unis doit sortir');
  ok(filtrerExpositions(r.lignes, '').length === r.lignes.length, 'recherche vide : toutes les lignes');
  ok(filtrerExpositions(r.lignes, 'zzzz-introuvable').length === 0, 'recherche sans résultat');

  // ── 6. FX: supports follow the site's conversion, the split is still conserved ──
  const fx2 = { ...D.FX_STATIC, USD: D.FX_STATIC.USD * 1.1, JPY: D.FX_STATIC.JPY * 0.9, MAD: D.FX_STATIC.MAD * 1.05 };
  const s2 = compute(D.PORTFOLIO, fx2, 'static').expositionSupports;
  const devises = new Set(supports.map((s) => s.devise));
  for (const d of ['EUR', 'USD', 'JPY', 'MAD']) ok(devises.has(d), `aucun support en ${d} : le test de change ne couvre pas cette devise`);
  for (const s of supports) {
    const t = s2.find((x) => cleSupport(x) === cleSupport(s));
    const k = s.devise === 'EUR' ? 1 : D.FX_STATIC[s.devise] / fx2[s.devise];
    ok(t && proche(t.valeur, s.valeur * k, 0.01), `${s.base} (${s.devise}) : ${t && t.valeur.toFixed(2)} ≠ ${(s.valeur * k).toFixed(2)} après changement de taux`);
  }
  const r3 = calculerExpositions(s2, modele, { proprietaire: 'both', axe: 'pays', decompose: true });
  ok(proche(r3.lignes.reduce((n, l) => n + l.total, 0), s2.reduce((n, s) => n + s.valeur, 0)), 'change modifié : conservation');

  // ── 7. Missing or invalid composition files ──
  const vide = preparerCompositions(null, null);
  for (const base of Object.keys(FONDS_EXPOSITION)) ok(vide.fonds[base].type === 'absente', `${base} doit être « absente » sans fichier`);
  const r4 = calculerExpositions(supports, vide, { proprietaire: 'both', axe: 'pays', decompose: true });
  const etf = supports.filter((s) => s.fonds).reduce((a, s) => a + s.valeur, 0);
  ok(proche(r4.nonVentile, etf), 'sans composition, tous les ETF doivent rester non ventilés');
  ok(proche(r4.total, r.total), 'sans composition : total modifié');
  const casse = JSON.parse(JSON.stringify(CACHE));
  casse.fonds.SXR8.lignes[0][1] = 60;   // weights now sum far above 100 %
  ok(preparerCompositions(casse, PARTIELS).fonds.SXR8.type === 'partielle', 'composition invalide (somme des poids) : repli sur la ventilation partielle');
  const negatif = JSON.parse(JSON.stringify(CACHE));
  const ia = negatif.fonds.MWRD.lignes.findIndex((l) => l[6] === 'action');
  negatif.fonds.MWRD.lignes[ia][1] = -negatif.fonds.MWRD.lignes[ia][1];
  ok(preparerCompositions(negatif, PARTIELS).fonds.MWRD.type !== 'complete', 'poids négatif sur une action : composition rejetée');
  ok(modele.fonds.VWCE.type === 'complete', 'VWCE : les poids négatifs de change à terme ne doivent pas rejeter la composition');

  // Partial fund (ANAU): coverage = the published lines only, the rest stays unexplained.
  if (PARTIELS.ANAU && modele.fonds.ANAU.type === 'partielle') {
    const ra = calculerExpositions(supports, modele, { proprietaire: 'amine', axe: 'entreprise', decompose: true });
    const anau = supports.filter((s) => s.base === 'ANAU' && s.proprietaire === 'Amine').reduce((a, s) => a + s.valeur, 0);
    const top = PARTIELS.ANAU.entreprise.reduce((a, x) => a + x[1], 0);
    const nvAnau = ra.lignes.flatMap((l) => l.contributions).filter((c) => c.base === 'ANAU' && c.type === 'residuel').reduce((a, c) => a + c.valeur, 0);
    ok(proche(nvAnau, anau * (100 - top) / 100, 0.01), `ANAU non ventilé ${nvAnau.toFixed(2)} ≠ ${(anau * (100 - top) / 100).toFixed(2)}`);
  }

  // ── 8. Normalisation and committed files ──
  ok(codePays('France') === 'FR' && codePays('United States') === 'US' && codePays('Korea (South)') === 'KR', 'codes pays');
  for (const [base, f] of Object.entries(CACHE.fonds)) {
    if (f.type !== 'complete') continue;
    ok(f.isin === FONDS_EXPOSITION[base].isin, `${base} : ISIN du cache`);
    ok(/^\d{4}-\d{2}-\d{2}$/.test(f.dateComposition), `${base} : date de composition`);
    ok(Math.abs(f.lignes.reduce((a, l) => a + l[1], 0) - 100) <= 0.5, `${base} : somme des poids`);
    ok(f.controles && f.controles.lignes === f.lignes.length, `${base} : contrôles absents`);
  }
  ok(PARTIELS._meta && /justETF/.test(PARTIELS._meta.source), 'fonds_partiels.json : source non documentée');
  const brut = JSON.stringify(CACHE) + JSON.stringify(PARTIELS);
  ok(!/Amine|Nezha|IBKR|ESPP/i.test(brut.replace(/Interactive Brokers|INTERACTIVE BROKERS|"IBKR"/g, '')), 'les fichiers de compositions ne doivent contenir aucune donnée patrimoniale');

  // ── 9. Page markup: one action button above the treemap, wired to the module ──
  const html = fs.readFileSync(path.join(RACINE, 'index.html'), 'utf-8');
  ok((html.match(/id="expoBascule"/g) || []).length === 1, 'un seul bouton Décomposer / Grouper');
  ok(html.indexOf('id="expoBascule"') < html.indexOf('id="actionsTreemap"'), 'le bouton doit précéder le treemap');
  ok(/@media\(max-width:800px\)\s*\{[^}]*\.expo-tete/.test(html), 'règles mobiles de l’outil absentes');
  const charts = fs.readFileSync(path.join(RACINE, 'js', 'charts.js'), 'utf-8');
  ok(/import \{ afficherExposition \} from '\.\/exposition\.js\?v=\d+'/.test(charts) && /afficherExposition\(state\)/.test(charts), 'treemap Actions non branché sur l’outil d’exposition');

  fs.rmSync(TMP, { recursive: true, force: true });
  if (echecs.length) { console.error('✗ expositions :\n  ' + echecs.slice(0, 40).join('\n  ') + (echecs.length > 40 ? `\n  … ${echecs.length - 40} autres` : '')); process.exit(1); }
  console.log('✓ expositions : 3 titulaires × 5 axes × 2 modes conservés au centime, NVIDIA/Alphabet/Accenture agrégés, homonymes séparés, recherche, change, replis');
})().catch((e) => { console.error(e); process.exit(1); });
