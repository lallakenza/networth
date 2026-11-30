#!/usr/bin/env node
// ============================================================================
// Répartition par classe d'actifs de la page Actions (v614) : or, actions individuelles, ETF, crypto.
//
// Protège :
//   1. une seule règle de classement (classeActif) pour le camembert et le treemap « par type » ;
//   2. le camembert couvre le même périmètre que les camemberts géographie et secteur (aucune
//      ligne perdue ni comptée deux fois), dans les trois vues ;
//   3. Accenture (ESPP) et SGTM comptent en actions individuelles ; IBIT/ETHA en crypto, pas en ETF ;
//   4. une ligne d'or (ETC) apparaît dans « Or » dès qu'elle existe.
// Données : PORTFOLIO réel, plus un cas synthétique pour l'or (aucune ligne d'or aujourd'hui).
// ============================================================================
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert/strict');
const { contenuClair } = require('./_clair.cjs');

const RACINE = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-classes-'));
for (const f of ['engine.js', 'data.js', 'facturation_contract.js']) {
  const brut = f === 'data.js' ? contenuClair() : fs.readFileSync(path.join(RACINE, 'js', f), 'utf-8');
  fs.writeFileSync(path.join(TMP, f), brut.replace(/\?v=\d+/g, ''));
}
let ko = 0;
const t = (nom, fn) => { try { fn(); console.log('  ✓', nom); } catch (e) { ko++; console.log('  ✗', nom, '\n      ', e.message); } };
const proche = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= tol, (m || '') + ' ' + a + ' ≠ ' + b);
const somme = (o) => Object.values(o).reduce((s, v) => s + v, 0);

(async () => {
  const D = await import('file://' + path.join(TMP, 'data.js'));
  const E = await import('file://' + path.join(TMP, 'engine.js'));
  const FX = { ...D.FX_STATIC };
  const etat = E.compute(D.PORTFOLIO, FX, 'static');
  const av = etat.actionsView;
  console.log('\n── Classes d\'actifs (Actions) ──');

  t('classeActif : or, crypto, ETF, actions individuelles', () => {
    assert.equal(E.classeActif({ ticker: 'IBIT', sector: 'crypto', geo: 'crypto' }), 'crypto');
    assert.equal(E.classeActif({ ticker: 'ETHA', sector: 'crypto' }), 'crypto');
    assert.equal(E.classeActif({ ticker: 'VWCE.DE', sector: 'etf', geo: 'world' }), 'etf');
    assert.equal(E.classeActif({ ticker: 'ANAU.PA', sector: 'etf', geo: 'us' }), 'etf');
    assert.equal(E.classeActif({ ticker: 'SGLD.L', sector: 'etf' }), 'or', 'un ETC or reste de l\'or même rangé en ETF');
    assert.equal(E.classeActif({ ticker: 'XYZ', sector: 'gold' }), 'or');
    assert.equal(E.classeActif({ ticker: 'AIR.PA', sector: 'industrials' }), 'actions');
    assert.deepEqual(E.CLASSES_ACTIF.map((c) => c.key), ['or', 'actions', 'etf', 'crypto']);
  });

  t('même périmètre que les camemberts géographie et secteur (Couple, Amine, Nezha)', () => {
    proche(somme(av.assetClassAllocation), somme(av.geoAllocation), 0.01, 'couple / géo');
    proche(somme(av.assetClassAllocation), somme(av.sectorAllocation), 0.01, 'couple / secteur');
    for (const o of ['amine', 'nezha']) {
      proche(somme(av.assetClassAllocationOwner[o]), somme(av.geoAllocationOwner[o]), 0.01, o);
    }
    proche(somme(av.assetClassAllocationOwner.amine) + somme(av.assetClassAllocationOwner.nezha), somme(av.assetClassAllocation), 0.01, 'Amine + Nezha = Couple');
  });

  t('crypto = IBIT + ETHA ; ETF = lignes etf ; Accenture et SGTM en actions individuelles', () => {
    const crypto = av.ibkrPositions.filter((p) => p.sector === 'crypto').reduce((s, p) => s + p.valEUR, 0);
    proche(av.assetClassAllocationOwner.amine.crypto, crypto, 0.01, 'crypto Amine');
    const etfAmine = av.ibkrPositions.filter((p) => p.sector === 'etf').reduce((s, p) => s + p.valEUR, 0);
    proche(av.assetClassAllocationOwner.amine.etf, etfAmine, 0.01, 'ETF Amine');
    const indiv = av.ibkrPositions.filter((p) => E.classeActif(p) === 'actions').reduce((s, p) => s + p.valEUR, 0);
    assert.ok(av.assetClassAllocationOwner.amine.actions > indiv, 'ESPP et SGTM ajoutés aux actions individuelles');
  });

  t('treemap « par type » : mêmes totaux par classe que le camembert', () => {
    const r = E.regrouperTreemapActions(etat.actionsCategories, 'type');
    const parLabel = Object.fromEntries(r.categories.map((c) => [c.label, c.total]));
    proche(parLabel['Crypto'] || 0, av.assetClassAllocation.crypto, 1, 'crypto');
    proche(parLabel['ETF'] || 0, av.assetClassAllocation.etf, 1, 'ETF');
    proche(parLabel['Actions'] || 0, av.assetClassAllocation.actions, 1, 'actions');
  });

  t('une ligne d\'or apparaît dans « Or », retirée des ETF', () => {
    const P = structuredClone(D.PORTFOLIO);
    P.amine.ibkr.positions.push({ ticker: 'SGLD.L', shares: 10, price: 300, costBasis: 300, currency: 'EUR', label: 'Invesco Physical Gold (SGLD)', sector: 'etf', geo: 'world', ytdOpen: 300, mtdOpen: 300, oneMonthAgo: 300 });
    const a2 = E.compute(P, FX, 'static').actionsView;
    proche(a2.assetClassAllocation.or, 3000, 0.01, 'or');
    proche(a2.assetClassAllocation.etf, av.assetClassAllocation.etf, 0.01, 'ETF inchangés');
  });

  console.log(ko ? '\n✗ ' + ko + ' échec(s)' : '\n✓ classes d\'actifs');
  process.exit(ko ? 1 : 0);
})();
