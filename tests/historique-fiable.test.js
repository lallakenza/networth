#!/usr/bin/env node
// ============================================================================
// Historique fiable (v563) — chaque jour porte ce que l'on SAIT de lui.
//
//  1. Code périmé : une ligne écrite par une version déjà remplacée depuis 30 min est écartée ; un
//     jour qui n'a que de telles lignes prend le snapshot reconstitué, ou disparaît.
//  2. Relevés : le solde Mashreq / Wio de chaque snapshot est celui du relevé à l'instant de capture.
//  3. Les pièces disent la même chose que les lectures d'app connues.
// ============================================================================
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert/strict');
const { contenuClair } = require('./_clair.cjs');

const RACINE = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-fiable-'));
for (const f of ['engine.js', 'data.js', 'facturation_contract.js', 'deploiements.js']) {
  const brut = f === 'data.js' ? contenuClair() : fs.readFileSync(path.join(RACINE, 'js', f), 'utf-8');
  fs.writeFileSync(path.join(TMP, f), brut.replace(/\?v=\d+/g, ''));
}

let ko = 0;
const t = (nom, fn) => { try { fn(); console.log('  ✓', nom); } catch (e) { ko++; console.log('  ✗', nom, '\n      ', e.message); } };

const ligne = (jour, capture, version, couple, extra = {}) => ({
  snap_date: jour, captured_at: capture, quality: 'live',
  data: { total: { couple, amine: couple - 100000, nezha: 100000 }, meta: { appVersion: version }, ...extra },
});

(async () => {
  const D = await import('file://' + path.join(TMP, 'data.js'));
  const E = await import('file://' + path.join(TMP, 'engine.js'));
  const { DEPLOIEMENTS } = await import('file://' + path.join(TMP, 'deploiements.js'));
  const { NOMS_SENSIBLES } = await import('file://' + path.join(RACINE, 'scripts', '_blocs_sensibles.mjs'));

  console.log('\n── Historique fiable ──');

  t('le journal des mises en ligne couvre l’historique et suit la version courante', () => {
    const v = Number(D.APP_VERSION.slice(1));
    assert.ok(DEPLOIEMENTS[433] && DEPLOIEMENTS[545], 'versions de l’été absentes');
    assert.ok(DEPLOIEMENTS[v], 'la version courante ' + D.APP_VERSION + ' doit être journalisée par le bump');
    const vs = Object.keys(DEPLOIEMENTS).map(Number).sort((a, b) => a - b);
    for (let i = 1; i < vs.length; i++) assert.ok(DEPLOIEMENTS[vs[i]] >= DEPLOIEMENTS[vs[i - 1]], 'ordre chronologique cassé à v' + vs[i]);
  });

  t('un onglet resté en v433 ne l’emporte plus sur le cron du même jour', () => {
    const rows = [ligne('2026-09-16', '2026-09-16T00:20:00Z', 'cron', 784085), ligne('2026-09-16', '2026-09-16T13:00:00Z', 'v433', 734849)];
    const [r] = E.selectionnerSnapshots(rows, DEPLOIEMENTS);
    assert.equal(r.data.total.couple, 784085);
    assert.ok(!r.perime);
  });

  t('une ligne de backfill (actions seules) ne fait pas écarter le premier vrai jour', () => {
    const backfill = { snap_date: '2026-07-17', captured_at: '2026-07-18T23:30:00Z', quality: 'static', data: { stocks: { total: 1 }, meta: { appVersion: 'backfill-v393' } } };
    const sel = E.selectionnerSnapshots([backfill, ligne('2026-07-18', '2026-07-18T19:40:00Z', 'v386', 709561)], DEPLOIEMENTS);
    assert.ok(sel.some((r) => r.snap_date === '2026-07-18'), 'le 18/07 (v386) a disparu');
  });

  t('une ligne « partial » du navigateur ne l’emporte pas sur la ligne « live » du cron', () => {
    const partielle = { ...ligne('2026-10-31', '2026-10-31T12:58:00Z', 'v569', 758775), quality: 'partial' };
    const rows = [ligne('2026-10-31', '2026-10-31T00:37:00Z', 'cron', 773522), partielle];
    assert.equal(E.selectionnerSnapshots(rows, DEPLOIEMENTS)[0].data.total.couple, 773522);
  });

  t('une version à jour au moment de sa capture reste préférée au cron', () => {
    const rows = [ligne('2026-09-19', '2026-09-19T00:20:00Z', 'cron', 780000), ligne('2026-09-19', '2026-09-19T12:00:00Z', 'v550', 787000)];
    assert.equal(E.selectionnerSnapshots(rows, DEPLOIEMENTS)[0].data.total.couple, 787000);
  });

  t('un jour écrit seulement par du code périmé prend le snapshot reconstitué', () => {
    const rows = [ligne('2026-09-07', '2026-09-07T10:00:00Z', 'v433', 737610)];
    const sel = E.selectionnerSnapshots(rows, DEPLOIEMENTS);
    assert.equal(sel.length, 1);
    assert.ok(sel[0].perime);
    const lignes = sel.map((r) => ({ date: r.snap_date, capturedAt: r.captured_at, data: r.data, perime: r.perime }));
    E.appliquerSoldesRetroactifs(lignes, {}, D.FX_STATIC, { reconstruits: D.SNAPSHOTS_RECONSTRUITS });
    assert.ok(lignes[0].reconstruit);
    // La base est la reconstitution (la restatement Villejuif de la v564 ne touche que l'immobilier).
    assert.equal(lignes[0].data.views.couple.stocks, D.SNAPSHOTS_RECONSTRUITS['2026-09-07'].views.couple.stocks);
    assert.equal(lignes[0]._dataBrute.total.couple, 737610, 'la ligne brute reste celle de la base');
  });

  t('sans reconstitution, le jour périmé est neutralisé plutôt qu’affiché faux', () => {
    const lignes = [{ date: '2026-06-01', capturedAt: '2026-06-01T10:00:00Z', data: { total: { couple: 1 } }, perime: true }];
    E.appliquerSoldesRetroactifs(lignes, {}, D.FX_STATIC, { reconstruits: {} });
    assert.equal(lignes[0].data.total, undefined);
  });

  t('les huit jours sans ligne valide de septembre sont reconstitués, avec le moteur de l’époque', () => {
    const jours = Object.keys(D.SNAPSHOTS_RECONSTRUITS).sort();
    assert.deepEqual(jours, ['2026-09-04', '2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11', '2026-09-12', '2026-09-14']);
    for (const j of jours) {
      const r = D.SNAPSHOTS_RECONSTRUITS[j];
      assert.match(r.meta.appVersion, /^reconstruit-v(502|542)$/, j);
      const c = r.views.couple;
      assert.ok(Math.abs(c.stocks + c.cash + c.immo + c.other - c.nwRef) <= 2, j + ' : catégories ≠ total');
    }
  });

  t('relevés : le solde vient du jour de la capture, heure de Dubaï', () => {
    const rel = D.RELEVES_QUOTIDIENS.mashreq;
    // Cron du 09/10 à 01:09 UTC (05:09 à Dubaï) : avant le salaire du jour → fin de journée du 08/10.
    assert.equal(E.soldeReleveA(rel, '2026-10-09T01:09:00Z'), 496262.52);
    // Capture du soir (20:00 à Dubaï) : le salaire de 50 000 est arrivé.
    assert.equal(E.soldeReleveA(rel, '2026-10-09T16:00:00Z'), 546262.52);
    assert.equal(E.soldeReleveA(rel, '2026-06-01T10:00:00Z'), null, 'hors période couverte');
  });

  t('relevés et lectures d’app concordent (07/10 et 19/09)', () => {
    const R = D.RELEVES_QUOTIDIENS;
    const fin = (c, d) => { const s = R[c].soldes; return Object.keys(s).sort().filter((x) => x <= d).map((x) => s[x]).pop(); };
    assert.equal(fin('wio_savings', '2026-10-07') + fin('wio_nezha', '2026-10-07'), 554140, 'épargne Wio totale lue dans l’app');
    // Lectures de l'app du 09/10 (data.js a depuis été relu le 07/11 : 315 000 / 121 143 / 5 470,54).
    assert.equal(fin('wio_savings', '2026-10-09'), 453140);
    assert.equal(fin('wio_nezha', '2026-10-09'), 101000);
    assert.equal(fin('wio_current', '2026-10-09'), 54.45);
    assert.ok(Math.abs(fin('mashreq', '2026-10-09') - 546262.52) < 0.01, 'relevés Mashreq du 09/10 (data.js en déduit depuis les achats Aani des 10-11/10)');
    assert.equal(fin('wio_savings', '2026-09-19'), 498000, 'ventilation lue le 19/09');
  });

  t('un snapshot reçoit le solde du relevé et l’écart part au cash du bon titulaire', () => {
    const r = {
      date: '2026-09-02', capturedAt: '2026-09-02T00:30:00Z',
      data: {
        total: { couple: 800000, amine: 640000, nezha: 160000 },
        views: { couple: { cash: 330000, nwRef: 800000 }, amine: { cash: 260000, nwRef: 640000 }, nezha: { cash: 70000, nwRef: 160000 } },
        cash: { total: 330000, amine: 260000, nezha: 70000, accounts: { wio_current: { eur: 4, native: 18, ccy: 'AED', owner: 'A' } } },
        meta: { fx: { AED: 4.25 } },
      },
    };
    E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, { releves: { wio_current: D.RELEVES_QUOTIDIENS.wio_current } });
    // 02/09 à 04:30 à Dubaï → fin de journée du 01/09 : 11 932,37 AED (les AED retirés de l'IBKR).
    assert.equal(r.data.cash.accounts.wio_current.native, 11932.37);
    const delta = (11932.37 - 18) / 4.25;
    assert.equal(r.data.total.amine, Math.round(640000 + delta));
    assert.equal(r.data.total.nezha, 160000);
  });

  // v564 — Villejuif au coût engagé dans tout l'historique.
  const snapVJ = (date, valorisation) => ({
    date, capturedAt: date + 'T00:30:00Z',
    data: {
      total: { couple: 800000, amine: 620000, nezha: 180000 },
      views: { couple: { immo: 116000, nwRef: 800000 }, amine: { immo: 11000, nwRef: 620000 }, nezha: { immo: 105000, nwRef: 180000 } },
      immo: { value: 677873, crd: 550862, equityNet: 116019, equityGross: 127011,
        properties: { villejuif: { value: 141159, crd: 96569, equityNet: 44590, equityGross: 44590, conditional: true, ...(valorisation ? { valorisation } : {}) } } },
    },
  });

  t('Villejuif d’avant la v543 est recalculé au coût engagé, sur le seul patrimoine de Nezha', () => {
    const r = snapVJ('2026-09-06');
    E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, {});
    const A = D.VILLEJUIF_ACTE;
    const crd = E.villejuifCrdADate('2026-09-06').crd;
    const attendu = Math.round(A.appelsPayes.montant - crd);
    const vj = r.data.immo.properties.villejuif;
    assert.equal(vj.value, Math.round(A.appelsPayes.montant));
    assert.equal(vj.equityNet, attendu);
    assert.equal(vj.valorisation, 'cout-engage');
    const delta = attendu - 44590;
    assert.ok(delta < -20000, 'la plus-value latente (≈ 27 k€) sort de l’historique : ' + delta);
    assert.equal(r.data.total.nezha, 180000 + delta);
    assert.equal(r.data.total.amine, 620000, 'Villejuif est à Nezha');
    assert.equal(r.data.views.couple.immo, 116000 + delta);
    assert.equal(r.data.views.amine.immo, 11000);
    assert.equal(r.data.immo.equityNet, 116019 + delta);
    assert.ok(r.corrections.some((c) => /Villejuif/.test(c.compte)));
  });

  t('une ligne déjà au coût engagé n’est pas recalculée', () => {
    const r = snapVJ('2026-09-20', 'cout-engage');
    E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, {});
    assert.equal(r.corrections, null);
    assert.equal(r.data.immo.properties.villejuif.value, 141159);
  });

  t('restaté, l’historique rejoint le calcul du jour : même valeur portée qu’aujourd’hui', () => {
    const s = E.compute(D.PORTFOLIO, { ...D.FX_STATIC }, 'static');
    const vjJour = s.immoView.properties.find((p) => p.loanKey === 'villejuif');
    assert.ok(Math.abs(vjJour.value - D.VILLEJUIF_ACTE.appelsPayes.montant) < 1, 'le calcul du jour porte les appels payés');
  });

  // v566 — Vitry / Rueil, facturation et TVA au modèle actuel.
  const snapAutres = (date, capturedAt, extra = {}) => ({
    date, capturedAt,
    data: {
      total: { couple: 700000, amine: 560000, nezha: 140000 },
      views: { couple: { immo: 70000, other: 96000, nwRef: 700000 }, amine: { immo: 0, other: 84000, nwRef: 560000 }, nezha: { immo: 70000, other: 12000, nwRef: 140000 } },
      autres: { total: 96000, facturation: -1436, tva: -16000 },
      immo: { value: 707912, crd: 553097, equityNet: 109542, equityGross: 154815,
        properties: {
          vitry: { value: 280000, crd: 265181, equityGross: 14819, equityNet: 0 },
          rueil: { value: 256240, crd: 191747, equityGross: 64493, equityNet: 52451 },
        } },
      meta: { fx: { MAD: 10.7 } },
      ...extra,
    },
  });

  t('Vitry et Rueil d’avant le 27/08 prennent l’équité nette du modèle actuel', () => {
    const r = snapAutres('2026-07-18', '2026-07-18T21:07:00Z');
    E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, { facturation: [], tva: null, villejuif: null });
    const cible = D.IMMO_RECALCULE['2026-07-18'];
    assert.equal(r.data.immo.properties.vitry.equityNet, cible.vitry[2]);
    assert.equal(r.data.immo.properties.rueil.equityNet, cible.rueil[2]);
    assert.equal(r.data.total.amine, 560000 + cible.vitry[2], 'Vitry est à Amine');
    assert.equal(r.data.total.nezha, 140000 + cible.rueil[2] - 52451, 'Rueil est à Nezha');
    assert.equal(r.data.views.couple.immo, 70000 + cible.vitry[2] + cible.rueil[2] - 52451);
  });

  t('facturation : la position publiée à l’instant de capture remplace la valeur figée', () => {
    const r = snapAutres('2026-07-18', '2026-07-18T21:07:00Z');
    E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null });
    const attendu = Math.round(108900 / 10.7);
    assert.equal(r.data.autres.facturation, attendu);
    assert.equal(r.data.total.amine, 560000 + attendu + 1436);
    assert.equal(r.data.views.amine.other, 84000 + attendu + 1436);
    assert.equal(r.data.total.nezha, 140000);
    // Le cron « indisponible » (0) depuis le 15/09 reçoit la position du contrat.
    const c = snapAutres('2026-09-20', '2026-09-19T22:52:00Z');
    c.data.autres.facturation = 0;
    E.appliquerSoldesRetroactifs([c], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null });
    assert.equal(c.data.autres.facturation, Math.round(-5871 / 10.7));
  });

  t('facturation : une ligne qui a lu le contrat publié n’est pas restatée, sauf position « surContrat »', () => {
    const r = snapAutres('2026-09-20', '2026-09-20T00:25:00Z');
    r.data.autres.facturation = -549;
    r.data.meta.facturationSource = 'contrat 2048 1.0.0 (http, 2026-09-15)';
    E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null });
    assert.equal(r.corrections, null);
    assert.equal(r.data.autres.facturation, -549);
    // v578 — du 10 au 31/10, le contrat (données au 10/10) ignorait les virements à Augustin.
    const oct = snapAutres('2026-10-15', '2026-10-15T00:25:00Z');
    oct.data.autres.facturation = Math.round(-167295 / 10.7);
    oct.data.meta.facturationSource = 'contrat 2048 1.0.0 (http, 2026-10-10)';
    E.appliquerSoldesRetroactifs([oct], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null, factures: [] });
    assert.equal(oct.data.autres.facturation, Math.round(-87295 / 10.7));
    const fin = snapAutres('2026-10-31', '2026-10-31T16:00:00Z');
    fin.data.autres.facturation = Math.round(-168110 / 10.7);
    fin.data.meta.facturationSource = 'contrat 2048 1.0.0 (http, 2026-10-29)';
    E.appliquerSoldesRetroactifs([fin], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null, factures: [] });
    assert.equal(fin.corrections, null, 'le contrat republié porte déjà la bonne position');
  });

  t('facturation (v620) : une position « surContrat » n’écrase jamais un contrat plus récent qu’elle', () => {
    const lire = (date, capture, mad, contrat) => {
      const r = snapAutres(date, capture);
      r.data.autres.facturation = Math.round(mad / 10.7);
      r.data.meta.facturationSource = 'contrat 2048 1.0.0 (http, ' + contrat + ')';
      E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null, factures: [] });
      return r.data.autres.facturation;
    };
    // Contrat au 25/11 lu le 27/11 : la ligne du 25/11 confirme la même position, rien ne bouge.
    assert.equal(lire('2026-11-27', '2026-11-27T03:34:00Z', -280847, '2026-11-25'), Math.round(-280847 / 10.7));
    // Contrat du 25/11 encore en ligne le 30/11 au matin : les dispatchs Bob du 29/11 sont appliqués.
    assert.equal(lire('2026-11-30', '2026-11-30T02:35:00Z', -280847, '2026-11-25'), Math.round(-130847 / 10.7));
    // Contrat publié APRÈS la dernière ligne de la table : il fait foi.
    assert.equal(lire('2026-12-03', '2026-12-03T03:00:00Z', -50000, '2026-12-02'), Math.round(-50000 / 10.7));
    // Encaissements du 05/11 : parts d'Augustin et de Bob dues dès le 05/11 au soir.
    assert.equal(lire('2026-11-06', '2026-11-06T03:00:00Z', -168110, '2026-10-29'), Math.round(-380847 / 10.7));
  });

  t('IBKR (v620) : dépôts et titres achetés entre deux mises à jour reportés sur les snapshots du 12 au 24/11', () => {
    const ligne = (capturedAt, positions) => ({
      date: capturedAt.slice(0, 10), capturedAt,
      data: {
        total: { couple: 700000, amine: 560000, nezha: 140000 },
        views: { couple: { stocks: 300000, cash: 200000, nwRef: 700000 }, amine: { stocks: 290000, cash: 180000, nwRef: 560000 } },
        stocks: { total: 300000, ibkrNAV: 230000, unrealizedPL: 50000, positions },
        cash: { total: 200000, amine: 180000, accounts: {
          ibkr_cash_eur: { native: 2141.89, eur: 2142, ccy: 'EUR', owner: 'A' },
          ibkr_cash_usd: { native: -8511.67, eur: -7809, ccy: 'USD', owner: 'A' } } },
        meta: { fx: { USD: 1.09 } },
      },
    });
    const releves = { ibkr_cash_eur: D.RELEVES_QUOTIDIENS.ibkr_cash_eur, ibkr_cash_usd: D.RELEVES_QUOTIDIENS.ibkr_cash_usd };
    const opts = { releves, immo: {}, tva: null, villejuif: null, facturation: [], factures: [], accruals: [] };
    const soldes = { titres: D.SOLDES_RETROACTIFS.titresIbkrNovembre };
    // 21/11 au matin (référence 20/11) : cash EUR −10 019,63, USD 0, NVDA et ANAU au cours du 20/11.
    const r = ligne('2026-11-21T02:04:00Z', { 'AIR.PA': { eur: 13000, pl: 500 } });
    E.appliquerSoldesRetroactifs([r], soldes, D.FX_STATIC, opts);
    assert.equal(r.data.cash.accounts.ibkr_cash_eur.native, -10019.63);
    assert.equal(r.data.cash.accounts.ibkr_cash_usd.native, 0);
    assert.equal(r.data.stocks.positions.NVDA.eur, Math.round(120 * 125.53 / 1.09));
    assert.equal(r.data.stocks.positions['ANAU.PA'].eur, Math.round(500 * 20.37));
    const ajout = Math.round(120 * 125.53 / 1.09) + Math.round(500 * 20.37);
    const cash = Math.round(-10019.63 - 2141.89) + Math.round(8511.67 / 1.09);
    assert.ok(Math.abs(r.data.total.couple - (700000 + ajout + cash)) <= 2, 'le patrimoine reçoit titres et cash ' + r.data.total.couple);
    assert.equal(r.data.views.couple.stocks, 300000 + ajout);
    // 18/11 au matin (référence 17/11) : rien n'est encore acheté.
    const avant = ligne('2026-11-18T02:49:00Z', {});
    E.appliquerSoldesRetroactifs([avant], soldes, D.FX_STATIC, opts);
    assert.ok(!avant.data.stocks.positions.NVDA, 'NVDA pas encore achetée');
    // Une ligne qui porte déjà la position (écrite en v613) n'est pas doublée.
    const apres = ligne('2026-11-25T04:03:00Z', { NVDA: { eur: 17031, pl: 538 } });
    E.appliquerSoldesRetroactifs([apres], soldes, D.FX_STATIC, opts);
    assert.equal(apres.data.stocks.positions.NVDA.eur, 17031);
  });

  t('Wio (v620) : épargne, carte et espace de Nezha suivent les e-mails ; la carte estimée est signalée', () => {
    const R = D.RELEVES_QUOTIDIENS;
    const a = (c, capturedAt) => E.soldeReleveA(R[c], capturedAt);
    assert.equal(a('wio_savings', '2026-10-25T01:00:00Z'), 503140, 'espace de 50 000 ouvert le 20/10');
    assert.equal(a('wio_savings', '2026-11-07T01:00:00Z'), 335000, 'fin du 06/11 : loyer payé');
    assert.equal(a('wio_nezha', '2026-11-23T01:00:00Z'), 111043, 'retraits du 22/11 chez Nezha');
    // v623 — relevé de décembre : achats par date de transaction (ceux du 07/11 passés après la clôture du 08/11 inclus).
    assert.equal(a('wio_credit', '2026-11-09T01:00:00Z'), -1235.31, 'fin du 08/11 : remboursements de 7 794 et achats du jour');
    assert.equal(a('wio_credit', '2026-12-01T01:00:00Z'), -100035.71, 'fin du 30/11');
    assert.equal(a('wio_credit', '2026-12-08T01:00:00Z'), -1814, 'fin du 07/12 = « total to pay » du relevé');
    assert.equal(a('wio_credit', '2026-12-09T01:00:00Z'), 0, 'clôture créditrice de 69,54 comptée 0, comme le moteur');
    assert.ok(Math.abs(-30.01 + 106287.54 + 658.95 - 106986.02 + 69.54) < 0.01, 'résumé du relevé de décembre');
    const ligne = (capturedAt) => ({ date: capturedAt.slice(0, 10), capturedAt, data: {
      total: { couple: 700000, amine: 560000, nezha: 140000 }, views: { couple: { cash: 1, nwRef: 1 }, amine: { cash: 1, nwRef: 1 } },
      cash: { total: 1, amine: 1, accounts: { wio_credit: { native: 0, eur: 0, ccy: 'AED', owner: 'A' } } }, meta: { fx: { AED: 4 } } } });
    const opts = { releves: { wio_credit: R.wio_credit }, immo: {}, tva: null, villejuif: null, facturation: [], factures: [], accruals: [] };
    const etabli = ligne('2026-11-07T01:00:00Z'), novembre = ligne('2026-11-20T01:00:00Z');
    E.appliquerSoldesRetroactifs([etabli, novembre], {}, D.FX_STATIC, opts);
    assert.equal(etabli.corrections[0].statut, 'établi');
    assert.equal(novembre.corrections[0].statut, 'établi', 'v623 : le relevé de décembre remplace la répartition linéaire');
    assert.ok(!R.wio_credit.estimeDepuis, 'plus aucune période estimée');
    // Le mécanisme `estimeDepuis` reste disponible pour une série partielle.
    const est = ligne('2026-11-20T01:00:00Z');
    E.appliquerSoldesRetroactifs([est], {}, D.FX_STATIC, { ...opts, releves: { wio_credit: { ...R.wio_credit, estimeDepuis: '2026-11-09' } } });
    assert.equal(est.corrections[0].statut, 'estimé');
  });

  t('IBKR (v623) : achats de décembre reportés sur les snapshots écrits avec les quantités du 30/11, jamais après', () => {
    const ligne = (capturedAt, positions) => ({
      date: capturedAt.slice(0, 10), capturedAt,
      data: {
        total: { couple: 700000, amine: 560000, nezha: 140000 },
        views: { couple: { stocks: 300000, nwRef: 700000 }, amine: { stocks: 290000, nwRef: 560000 } },
        stocks: { total: 300000, ibkrNAV: 230000, unrealizedPL: 50000, positions },
        meta: { fx: { USD: 1.08 } },
      },
    });
    const opts = { releves: {}, immo: {}, tva: null, villejuif: null, facturation: [], factures: [], accruals: [] };
    const soldes = { titres: D.SOLDES_RETROACTIFS.titresIbkrDecembre };
    // 05/12 (référence 04/12) : 400 IBIT de plus depuis le 03/12, ni NVDA ni VWCE encore.
    const r5 = ligne('2026-12-05T02:50:00Z', { IBIT: { eur: 30000, pl: -10000 }, NVDA: { eur: 15000, pl: 0 }, 'VWCE.DE': { eur: 28000, pl: 0 } });
    E.appliquerSoldesRetroactifs([r5], soldes, D.FX_STATIC, opts);
    assert.equal(r5.data.stocks.positions.IBIT.eur, 40000, '1 600 / 1 200');
    assert.equal(r5.data.stocks.positions.IBIT.pl, -10000 + 10000 - 10673, 'le coût des 400 parts n\'est pas du gain');
    assert.equal(r5.data.stocks.positions.NVDA.eur, 15000);
    assert.equal(r5.data.total.couple, 710000);
    // 11/12 à 10:51 UTC (référence 10/12) : NVDA à 220 depuis le 10/12, VWCE à 220 (l'achat du 11/12 n'est pas encore compté).
    const r11 = ligne('2026-12-11T10:51:00Z', { IBIT: { eur: 30000, pl: 0 }, NVDA: { eur: 12000, pl: 0 }, 'VWCE.DE': { eur: 17000, pl: 0 } });
    E.appliquerSoldesRetroactifs([r11], soldes, D.FX_STATIC, opts);
    assert.equal(r11.data.stocks.positions.NVDA.eur, 22000, '220 / 120');
    assert.equal(r11.data.stocks.positions['VWCE.DE'].eur, 22000, '220 / 170');
    // Un snapshot écrit après la mise en ligne des données du 13/12 porte déjà les bonnes quantités.
    const apres = ligne('2026-12-14T03:00:00Z', { IBIT: { eur: 40000, pl: 0 } });
    E.appliquerSoldesRetroactifs([apres], soldes, D.FX_STATIC, opts);
    assert.equal(apres.corrections, null);
    // Les quantités finales correspondent aux positions de data.js.
    const pos = (tk) => D.PORTFOLIO.amine.ibkr.positions.find((p) => p.ticker === tk).shares;
    assert.equal(1200 * D.SOLDES_RETROACTIFS.titresIbkrDecembre[0].facteurValeur, pos('IBIT'));
    assert.equal(120 * D.SOLDES_RETROACTIFS.titresIbkrDecembre[2].facteurValeur, pos('NVDA'));
    assert.equal(170 * D.SOLDES_RETROACTIFS.titresIbkrDecembre[4].facteurValeur, pos('VWCE.DE'));
  });

  t('IBKR (v620) : la série de cash EUR finit sur le solde du connecteur', () => {
    const s = D.RELEVES_QUOTIDIENS.ibkr_cash_eur.soldes;
    assert.equal(s[Object.keys(s).sort().pop()], D.PORTFOLIO.amine.ibkr.cashEUR);
    assert.ok(Math.abs(2141.89 + 25000 - 24246.97 - 1.81 - 2885.23 - 10027.51 + 20000 - 9980.37) < 0.01, 'chaîne du 11 au 24/11');
  });

  t('facturation (v620) : la table finit sur le contrat 2048 en ligne', () => {
    const H = D.FACTURATION_HISTORIQUE;
    assert.equal(H[H.length - 1].mad, -80847);
    for (let i = 1; i < H.length; i++) assert.ok(H[i - 1].depuis < H[i].depuis, 'ordre chronologique ' + H[i].depuis);
  });

  t('chaque relevé finit sur le solde de data.js', () => {
    const R = D.RELEVES_QUOTIDIENS, u = D.PORTFOLIO.amine.uae, m = D.PORTFOLIO.amine.maroc;
    const fin = (c) => { const s = R[c].soldes; return s[Object.keys(s).sort().pop()]; };
    assert.ok(Math.abs(fin('binance') - u.binanceUSDT) < 0.01, 'Binance');
    assert.ok(Math.abs(fin('attijari_amine') - m.attijari) < 0.01, 'Attijari');
    assert.ok(Math.abs(fin('cih') - m.cih) < 0.01, 'CIH');
    assert.ok(Math.abs(fin('mashreq') - u.mashreq) < 0.01, 'Mashreq');
    assert.ok(Math.abs(fin('ibanq_bairok') - u.ibanqBairok) < 0.01, 'iBanq');
    assert.ok(Math.abs(fin('ibanq_bairok_aed') - u.ibanqBairokAED) < 0.01, 'iBanq AED');
    assert.ok(Math.abs(fin('wio_business') - u.wioBusiness) < 0.01, 'Wio Business');
    // v620 — Wio Personal reconstitué jusqu'au 30/11 (e-mails Wio + relevés de carte).
    assert.ok(Math.abs(fin('wio_savings') - u.wioSavings) < 0.01, 'Wio épargne');
    assert.ok(Math.abs(fin('wio_current') - u.wioCurrent) < 0.01, 'Wio courant');
    assert.ok(Math.abs(fin('wio_credit') + u.wioCredit.soldeDuAED) < 0.01, 'carte Wio Credit (dette, négative)');
    assert.ok(Math.abs(fin('wio_nezha') - D.PORTFOLIO.nezha.cash.wioAED) < 0.01, 'Wio de Nezha');
    assert.equal(fin('wio_business_eur'), 0, 'aucun euro en transit sur Wio Business au 30/11');
    assert.equal(fin('ibkr_cash_aed'), D.PORTFOLIO.amine.ibkr.cashAED, 'IBKR AED');
    assert.ok(Object.values(R.binance.soldes).every((v) => v >= 0), 'la chaîne Binance ne passe jamais sous zéro');
  });

  t('Mashreq au 01/11 : le solde lu en ligne se retrouve depuis le relevé du 09/10', () => {
    const fin = (d) => { const m = D.RELEVES_QUOTIDIENS.mashreq.soldes; return m[Object.keys(m).sort().filter((x) => x <= d).pop()]; };
    assert.ok(Math.abs(497773.10 + 5908.27 - D.RELEVES_QUOTIDIENS.mashreq.soldes['2026-11-30']) < 0.01, 'épargne + courant du 30/11 (v616)');
    assert.ok(Math.abs(D.RELEVES_QUOTIDIENS.mashreq.soldes['2026-11-30'] + 21800 + 10000 - D.PORTFOLIO.amine.uae.mashreq) < 0.01, 'v623 : virements Wio des 05 et 06/12');
    assert.ok(Math.abs(fin('2026-10-09') - 20881 - 40.95 - 30000 - 26 + 2667.75 - fin('2026-10-31')) < 0.01, 'mouvements du 10 au 31/10');
    assert.ok(Math.abs(fin('2026-10-31') - 497773.10 - 209.22) < 0.01, 'relevé du 31/10 = lecture du 01/11');
    assert.ok(Math.abs(fin('2026-12-13') - D.PORTFOLIO.amine.uae.mashreq) < 0.01, 'relevé = data.js');
    const ibkr = D.PORTFOLIO.amine.ibkr;
    assert.equal(D.RELEVES_QUOTIDIENS.ibkr_cash_aed.soldes['2026-10-31'], 30000, 'les 30 000 AED lus chez IBKR, même date que le débit Mashreq');
    // v613 — repartis vers Wio le 12/11 : un retrait, pas un second dépôt.
    assert.equal(D.RELEVES_QUOTIDIENS.ibkr_cash_aed.soldes['2026-11-13'], ibkr.cashAED, 'v620 : compté chez IBKR jusqu\'à la réception sur Wio le 13/11');
    assert.ok(ibkr.deposits.some((x) => x.date === '2026-11-12' && x.amount === -30000 && x.currency === 'AED'), 'retrait du 12/11');
    assert.ok(ibkr.deposits.some((x) => x.date === '2026-10-31' && x.amount === 30000 && x.currency === 'AED'), 'dépôt compté dans le net déployé');
  });

  t('ventes P2P des 10-11/10 : USDT vendus = MAD reçus, AED payés = USDT achetés', () => {
    const R = D.RELEVES_QUOTIDIENS;
    const fin = (c, d) => { const s = R[c].soldes; return Object.keys(s).sort().filter((x) => x <= d).map((x) => s[x]).pop(); };
    const dUSDT = fin('binance', '2026-10-11') - fin('binance', '2026-10-09');
    const dMAD = (fin('attijari_amine', '2026-10-11') - fin('attijari_amine', '2026-10-09') + 80000) + (fin('cih', '2026-10-11') - 29275.5);
    const dAED = fin('mashreq', '2026-10-11') - fin('mashreq', '2026-10-09');
    assert.equal(Math.round(dMAD), 131000 - 100, '131 000 MAD vendus, 100 non retrouvés');
    // ≈ 10,26 MAD et 3,655 AED par USDT : en USDT, l'écart se limite aux frais P2P (≈ 31 USDT)
    // et aux 100 MAD non retrouvés.
    const ecartUSDT = dUSDT + dMAD / 10.26 + dAED / 3.655;
    assert.ok(Math.abs(ecartUSDT) < 60, 'écart ' + ecartUSDT.toFixed(2) + ' USDT');
  });

  t('INVSNT009 : avant le crédit la facture compte, après le crédit seul l\'écart de 25 € de frais subsiste', () => {
    const items = D.PORTFOLIO.amine.creances.items;
    const mk = (cap) => { const r = snapAutres(cap.slice(0, 10), cap); r.data.autres.creancesPro = 19110 + 11830; r.data.autres.facturation = null;
      r.data.cash = { total: 300000, amine: 250000, nezha: 50000, accounts: { ibanq_bairok: { eur: 12766, native: 12765.55, ccy: 'EUR', owner: 'A' } } }; return r; };
    const avant = mk('2026-11-03T06:00:00Z'), apres = mk('2026-11-04T06:00:00Z');
    const t0 = avant.data.total.couple;
    E.appliquerSoldesRetroactifs([avant, apres], D.SOLDES_RETROACTIFS, D.FX_STATIC, { immo: {}, tva: null, villejuif: null, factures: items, accruals: D.ACCRUALS_HISTORIQUE, releves: { ibanq_bairok: D.RELEVES_QUOTIDIENS.ibanq_bairok } });
    assert.equal(avant.data.autres.creancesPro, 19110 + 11830, 'capturé le 03/11 avant 12:45 UTC : INVSNT009 encore due');
    assert.equal(apres.data.autres.creancesPro, 11830, 'après le crédit : seule INVSNT010');
    assert.equal(apres.data.cash.accounts.ibanq_bairok.native, 31850.55, 'iBanq reconstruit : 12 765,55 + 19 085');
    assert.equal(apres.data.total.couple - t0, -25, 'le patrimoine ne perd que les frais');
  });

  t('INVSNT010 remplace ACCSNT10 sans créer de revenu le 1er novembre', () => {
    const items = D.PORTFOLIO.amine.creances.items;
    const mk = (cap, pro) => { const r = snapAutres(cap.slice(0, 10), cap); r.data.autres.creancesPro = pro; r.data.autres.facturation = null; return r; };
    const fin = mk('2026-10-31T00:37:00Z', 19110), nov = mk('2026-11-01T10:31:00Z', 19110), soir = mk('2026-11-01T18:00:00Z', 19110 + 11830);
    E.appliquerSoldesRetroactifs([fin, nov, soir], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null, factures: items, accruals: D.ACCRUALS_HISTORIQUE });
    assert.equal(fin.data.autres.creancesPro, 19110 + 11830, 'fin octobre : les 13 jours travaillés');
    assert.equal(nov.data.autres.creancesPro, 19110 + 11830, '1er novembre : la facture, pas la facture + l\'accrual');
    assert.equal(soir.data.autres.creancesPro, 19110 + 11830);
  });

  t('dette datée : ajoutée aux lignes capturées entre la date du prêt et sa saisie', () => {
    const items = [{ id: 'CREP10', type: 'perso', amount: -120000, currency: 'MAD', probability: 1, status: 'en_cours', contracteeLe: '2026-10-23', enregistreeLe: '2026-10-31T10:51:48Z' }];
    const mk = (cap) => { const r = snapAutres(cap.slice(0, 10), cap); r.data.autres.creancesPerso = 1000; r.data.autres.facturation = null; return r; };
    const veille = mk('2026-10-23T10:00:00Z');   // 14 h à Dubaï → fin du 22/10
    const soir = mk('2026-10-23T15:00:00Z');     // 19 h à Dubaï → fin du 23/10
    const apres = mk('2026-10-31T12:00:00Z');    // après la saisie : la ligne la porte déjà
    E.appliquerSoldesRetroactifs([veille, soir, apres], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null, factures: items });
    assert.equal(veille.corrections, null);
    assert.equal(soir.data.autres.creancesPerso, 1000 + Math.round(-120000 / 10.7));
    assert.equal(soir.data.total.amine, 560000 + Math.round(-120000 / 10.7));
    assert.equal(apres.corrections, null);
    const crep10 = D.PORTFOLIO.amine.creances.items.find((c) => c.id === 'CREP10');
    assert.equal(crep10.contracteeLe, '2026-10-23');
    assert.equal(crep10.enregistreeLe, '2026-10-31T10:51:48Z', 'mise en ligne de la v577');
  });

  t('facturation : une ligne déjà à la bonne position n’est pas touchée', () => {
    const r = snapAutres('2026-08-30', '2026-08-30T03:14:00Z');
    r.data.autres.facturation = Math.round(1150 / 10.7);
    E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null });
    assert.equal(r.corrections, null);
  });

  t('TVA brute ramenée à la TVA pondérée, sur le patrimoine d’Amine', () => {
    const r = snapAutres('2026-08-01', '2026-08-01T21:22:00Z');
    E.appliquerSoldesRetroactifs([r], {}, D.FX_STATIC, { immo: {}, facturation: [], villejuif: null });
    const p = D.PORTFOLIO.amine.tvaProbability;
    assert.equal(r.data.autres.tva, Math.round(D.PORTFOLIO.amine.tva * p));
    assert.equal(r.data.total.amine, 560000 + Math.round(D.PORTFOLIO.amine.tva * p) + 16000);
    const deja = snapAutres('2026-09-25', '2026-09-25T00:00:00Z');
    deja.data.autres.tva = Math.round(D.PORTFOLIO.amine.tva * p);
    E.appliquerSoldesRetroactifs([deja], {}, D.FX_STATIC, { immo: {}, facturation: [], villejuif: null });
    assert.equal(deja.corrections, null);
  });

  t('créances SAP & Tax : chaque facture compte de son émission à son paiement, jusqu’à la date de restatement', () => {
    const r = (date, capturedAt, crPro) => ({ date, capturedAt, data: {
      total: { couple: 700000, amine: 560000, nezha: 140000 },
      views: { couple: { other: 96000, nwRef: 700000 }, amine: { other: 84000, nwRef: 560000 } },
      autres: { total: 96000, creancesPro: crPro } } });
    const opts = { immo: {}, facturation: [], tva: null, villejuif: null };
    const aout = r('2026-08-15', '2026-08-15T00:30:00Z', 19125);   // INVSNT007 émise le 01/08 manquait
    const oct = r('2026-10-05', '2026-10-05T00:30:00Z', 27300);    // provision ACCSNT09 au lieu d'INVSNT009
    const apres = r('2026-11-20', '2026-11-20T00:30:00Z', 11830);  // INVSNT010 due : modèle non contredit
    // v623 — restatement étendu au 13/12 : INVSNT010, encaissée le 07/12 à 10:15 UTC, sort des lignes suivantes.
    const dec = r('2026-12-08', '2026-12-08T07:03:00Z', 11830);
    E.appliquerSoldesRetroactifs([aout, oct, apres, dec], {}, D.FX_STATIC, opts);
    assert.equal(dec.data.autres.creancesPro, 0, 'INVSNT010 payée le 07/12');
    assert.equal(aout.data.autres.creancesPro, Math.round(19124.79 + 18655));
    assert.equal(oct.data.autres.creancesPro, 14560 + 19110, 'INVSNT008 non encore payée + INVSNT009 émise le 01/10');
    assert.equal(aout.data.total.amine, 560000 + Math.round(19124.79 + 18655) - 19125);
    assert.equal(apres.corrections, null);
  });

  t('accrual d\'octobre : 13 jours à leur date, ni le 21 ni le 27/10, jamais après la saisie', () => {
    const a = D.ACCRUALS_HISTORIQUE.find((x) => x.id === 'ACCSNT10');
    const item = D.PORTFOLIO.amine.creances.items.find((c) => c.id === 'ACCSNT10');
    assert.equal(a.jours.length * a.tarifJour, 11830);
    if (item) assert.equal(item.amount, 11830);
    for (const j of ['2026-10-09', '2026-10-21', '2026-10-27']) assert.ok(!a.jours.includes(j), j);
    const mk = (cap) => { const r = snapAutres(cap.slice(0, 10), cap); r.data.autres.creancesPro = 19110; r.data.autres.facturation = null; return r; };
    const avant = mk('2026-10-11T15:00:00Z'), j1 = mk('2026-10-12T15:00:00Z'), fin = mk('2026-10-31T00:30:00Z'), apres = mk('2026-11-02T00:30:00Z');
    E.appliquerSoldesRetroactifs([avant, j1, fin, apres], {}, D.FX_STATIC, { immo: {}, tva: null, villejuif: null, factures: [] });
    assert.equal(avant.data.autres.creancesPro, 19110);
    assert.equal(j1.data.autres.creancesPro, 19110 + 910);
    assert.equal(fin.data.autres.creancesPro, 19110 + 11830);
    assert.equal(apres.data.autres.creancesPro, 19110, 'après la saisie, la ligne le porte déjà');
  });

  t('les nouveaux registres sont chiffrés avec les autres blocs sensibles', () => {
    for (const n of ['ACCRUALS_HISTORIQUE', 'RELEVES_QUOTIDIENS', 'SNAPSHOTS_RECONSTRUITS', 'IMMO_RECALCULE', 'FACTURATION_HISTORIQUE']) assert.ok(NOMS_SENSIBLES.includes(n), n);
  });

  console.log(ko === 0 ? '\n✅ Historique fiable : OK\n' : '\n❌ ' + ko + ' échec(s)\n');
  process.exit(ko === 0 ? 0 : 1);
})();
