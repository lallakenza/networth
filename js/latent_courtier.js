// Estimation de la colonne « Unrealized P&L » d'IBKR Amine aux cours du site.
// Les bases courtier et économique sont indépendantes. Aucun mouvement comptable,
// aucune réécriture du coût historique ou des plus-values réalisées.
const positif = x => Number.isFinite(x) && x > 0;

// Lecture des lots dans l'ordre d'exécution fourni, commissions natives comprises.
// FIFO est une hypothèse de rapprochement, pas une instruction fiscale.
// Un journal incomplet (transfert, opération sur titres non renseignée...) ne
// doit jamais fabriquer un nouveau PRU. Conserver alors le PRU natif du site.
function lotsOuverts(p, journal) {
  const lots = [];
  const mouvements = journal.filter(t => t.ticker === p.ticker && ['buy', 'sell'].includes(t.type))
    .sort((a,b) => a.date.localeCompare(b.date));
  let vente = false;
  for (const t of mouvements) {
    let q = t.qty * (t.splitFactor ?? 1);
    if (!positif(q) || t.currency !== p.currency) return null;
    if (t.type === 'buy') {
      const cout = (t.cost ?? t.qty * t.price) - (t.commission ?? 0);
      if (!positif(cout)) return null;
      lots.push({ q, prix: cout / q });
    } else {
      vente = true;
      while (q > 1e-8) {
        const lot = lots[0];
        if (!lot) return null;
        const retire = Math.min(lot.q, q);
        lot.q -= retire;
        q -= retire;
        if (lot.q < 1e-8) lots.shift();
      }
    }
  }
  const q = lots.reduce((s,l) => s + l.q, 0);
  if (!q || Math.abs(q - p.shares) > 0.00005) return null;
  const cout = lots.reduce((s,l) => s + l.q*l.prix, 0);
  // Pour une ligne sans cession, ne reprendre que la précision perdue
  // à l'arrondi du PRU. Un écart supérieur peut indiquer un ajustement IBKR.
  if (!vente && Math.abs(cout/p.shares - p.costBasis) > 0.00501) return null;
  return { cout, methode: vente ? 'FIFO estimé' : 'Achats et commissions' };
}

export function comparaisonLatent(state) {
  const av = state?.actionsView, fx = state?.fx, a = state?.portfolio?.amine;
  if (!av || !a?.ibkr || !fx || !Array.isArray(av.ibkrPositions)) return null;
  const lignes = [];
  for (const p of av.ibkrPositions) {
    if (!p.shares) continue;
    const taux = p.currency === 'EUR' ? 1 : fx[p.currency];
    if (![taux, p.costBasis, p.shares, p.costEUR_hist].every(positif) || !Number.isFinite(p.valEUR)) return null;
    const natif = p.shares * p.costBasis;
    const lots = lotsOuverts(p, a.ibkr.trades || []);
    const cout = lots?.cout ?? natif;
    lignes.push({
      ticker: p.ticker, quantite: p.shares, devise: p.currency, methode: lots?.methode ?? 'PRU natif du site',
      pruCourtier: cout / p.shares, pruSite: p.costBasis,
      coutCourtier: cout / taux, coutEconomique: p.costEUR_hist,
      courtier: p.valEUR - cout/taux, economique: p.valEUR - p.costEUR_hist,
      effetPRU: (cout - natif)/taux, effetChange: natif/taux - p.costEUR_hist, effetPlan: 0,
    });
  }
  if (av.acnCourtierAmine === 'IBKR' && av.esppShares > 0) {
    const lots = a.espp?.lots || [];
    const n = av.esppShares;
    if (!positif(fx.USD) || !positif(n) || !Number.isFinite(av.esppCurrentVal) ||
        !Number.isFinite(av.esppUnrealizedPL) ||
        lots.some(l => !positif(l.shares) || !positif(l.costBasis)) ||
        Math.abs(lots.reduce((s,l)=>s+l.shares,0)-n)>1e-6) return null;
    const cout = lots.reduce((s,l)=>s+l.shares*l.costBasis,0);
    const coutEco = av.esppCurrentVal - av.esppUnrealizedPL;
    lignes.push({
      ticker:'ACN', quantite:n, devise:'USD', methode:'Lots transférés du plan salarié',
      pruCourtier:cout/n, pruSite:null, coutCourtier:cout/fx.USD, coutEconomique:coutEco,
      courtier:av.esppCurrentVal-cout/fx.USD, economique:av.esppUnrealizedPL,
      effetPRU:0, effetChange:0, effetPlan:cout/fx.USD-coutEco,
    });
  }
  if (!lignes.length) return null;
  const result = { lignes };
  for (const k of ['economique','courtier','effetChange','effetPlan','effetPRU','coutCourtier','coutEconomique']) {
    result[k] = lignes.reduce((s,l)=>s+l[k],0);
    if (!Number.isFinite(result[k])) return null;
  }
  result.ecart = result.economique - result.courtier;
  return result;
}
