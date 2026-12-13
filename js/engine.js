// ============================================================
// ENGINE — Pure computation. No DOM access, no side effects.
// ============================================================
// See ARCHITECTURE.md for full documentation (NW formulas,
// Villejuif logic, exit costs, IRA, fiscal config, audit fixes).
// Version: v231
//
// Purpose: Computation engine for the patrimonial dashboard
//
// Architecture:
//   - Input: portfolio data from data.js (loans, properties, assets, FX rates)
//   - Processing: Pure functions compute amortization, fiscal impact, wealth creation
//   - Output: STATE object with computed views (immo, cash, actions, budget, creances)
//
// Key functions:
//   - compute(portfolio, fx, stockSource)        → main entry point, returns full STATE
//   - computeImmoView(portfolio, fx)             → property valuations, revenues, wealth
//   - computeMultiLoanSchedule(subLoans, ins)    → combined amortization for multi-loan
//   - computeAmortizationSchedule(loan)          → single-loan amortization table
//   - computeFiscalite(loyer, charges, config)   → tax calculation (micro/réel)
//   - computeExitCosts(loanKey, ...)             → capital gains tax and exit scenarios
//   - computeCashView(portfolio, fx)             → cash holdings, yields, inflation
//   - computeActionsView(portfolio, fx, source)  → stocks, dividends, P&L by position
//   - computeBudgetView(portfolio, fx)           → budget tracking, monthly expenses
//
// compute(portfolio, fx, stockSource) → STATE object

import { ACCRUALS_HISTORIQUE, CASH_YIELDS, PRICE_REFS_AS_OF, INFLATION_RATE, IMMO_CONSTANTS, WHT_RATES, DIV_YIELDS, DIV_CALENDAR, IBKR_CONFIG, BUDGET_EXPENSES, EXIT_COSTS, VITRY_CONSTRAINTS, VILLEJUIF_CONSTRAINTS, VILLEJUIF_ACTE, FX_STATIC, DEGIRO_STATIC_PRICES, IMMO_RECALCULE, FACTURATION_HISTORIQUE, FACTURES_RESTATEES_JUSQUAU, PORTFOLIO, NW_HISTORY, EQUITY_HISTORY, IMMO_MAROC_FEES, MARGIN_RATES, MONTHLY_INCOMES, DATA_LAST_UPDATE, DESIGN_TOKENS, PROJECTION_HYPOTHESES, DECLARED_MONTHLY_SAVINGS_EUR } from './data.js?v=626';
import { lireContratEnCache } from './facturation_contract.js?v=626';

/**
 * Convert a foreign amount to EUR using FX rates
 */
function toEUR(amount, currency, fx) {
  if (currency === 'EUR') return amount;
  return amount / (fx[currency] || 1);
}

// v614 — asset classes of the Actions section, in display order. One classifier (`classeActif`)
// feeds the treemap grouping and the asset-class donut, so both always agree.
export const CLASSES_ACTIF = [
  { key: 'or', label: 'Or', color: '#b45309' },
  { key: 'actions', label: 'Actions individuelles', color: '#1e40af' },
  { key: 'etf', label: 'ETF', color: '#0e7490' },
  { key: 'crypto', label: 'Crypto', color: '#7c3aed' },
];
// Physical-gold ETCs and gold ETFs (base ticker, exchange suffix stripped).
const TICKERS_OR = ['GLD', 'SGOL', 'IAU', 'GOLD', 'PHAU', 'SGLD', 'IGLN', '4GLD', 'EGLN', 'GLDM', 'SGBS', 'XAD5'];

/** Asset class of a position: 'or' | 'crypto' | 'etf' | 'actions' (default: individual stock). */
export function classeActif(pos) {
  const p = pos || {};
  const base = String(p.ticker || '').split('.')[0].toUpperCase();
  if (p.sector === 'gold' || p.assetClass === 'or' || TICKERS_OR.includes(base)) return 'or';
  if (p.sector === 'crypto' || p.geo === 'crypto') return 'crypto';
  if (p.sector === 'etf') return 'etf';
  return 'actions';
}

/** Regroupement d'affichage uniquement : chaque position conserve une seule valeur. */
export function regrouperTreemapActions(categories, mode = 'geo') {
  const choix = ['geo', 'type', 'combined'].includes(mode) ? mode : 'geo';
  const types = { actions: { label: 'Actions', color: '#1e40af' }, or: { label: 'Or', color: '#b45309' },
    etf: { label: 'ETF', color: '#0e7490' }, crypto: { label: 'Crypto', color: '#7c3aed' } };
  const groupes = new Map();
  for (const cat of (categories || [])) for (const sub of cat.sub) {
    if (!(sub.val > 0)) continue;
    const type = types[sub.assetType] || types.actions;
    const zone = cat.label === 'Crypto' ? 'Monde' : cat.label;
    const label = choix === 'type' ? type.label : zone;
    if (!groupes.has(label)) groupes.set(label, { label, color: choix === 'type' ? type.color : zone === 'Monde' ? '#0891b2' : cat.color, total: 0, sub: [] });
    const groupe = groupes.get(label);
    groupe.total += sub.val;
    groupe.sub.push({ ...sub, geoLabel: zone, assetTypeLabel: type.label,
      assetTypeGroup: zone + ' › ' + type.label });
  }
  return { mode: choix, groups: choix === 'combined' ? ['category', 'assetTypeGroup', 'label'] : ['category', 'label'],
    categories: [...groupes.values()].sort((a, b) => b.total - a.total) };
}

/**
 * v342 — Soustrait des années/mois en bornant le jour au dernier jour du mois cible.
 * Évite le rollover JS (new Date(2026, 3, 31) → 1er mai au lieu d'avril) qui décalait
 * les dates de référence 1M/1Y des P&L de période de 1 à 3 jours certains 29/30/31.
 */
function subPeriodClamped(date, years, months) {
  const d = new Date(date.getFullYear() - years, date.getMonth() - months, 1);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(date.getDate(), lastDay));
  return d;
}

/**
 * ESPP lot cost basis in EUR (shared between computeActionsView and main compute).
 * - Amine lots have `contribEUR` (exact EUR deducted from salary) → use directly.
 * - Nezha lots fall back to shares × costBasis / fxRateAtDate (or default FX if missing).
 * Keeping this at module scope ensures NW (engine.compute) and stocks view (computeActionsView)
 * use IDENTICAL cost basis — fixes BUG-043 where NW used current FX × totalCostBasisUSD while
 * actionsView used per-lot historical FX.
 */
function esppLotCostEUR(lot, defaultFx) {
  if (lot.contribEUR !== undefined) return lot.contribEUR;
  return (lot.shares * lot.costBasis) / (lot.fxRateAtDate || defaultFx);
}

/**
 * Compute IBKR NAV from individual positions + multi-currency cash
 */
function computeIBKR(portfolio, fx, stockSource) {
  const ibkr = portfolio.amine.ibkr;
  // v347 — TOUJOURS bottom-up (positions × prix + cash), même en statique : chaque position
  // porte un prix statique (data.js, rafraîchi par le snapshot). L'ancienne branche
  // `staticNAV` était un agrégat maintenu à part qui dérivait (photo 31/03 vs positions/cash
  // MAJ 08/04) → header NW ≠ treemap de +1 434 €. Bottom-up = source unique, zéro désync.
  // Sum position values
  let posTotal = 0;
  ibkr.positions.forEach(pos => {
    posTotal += toEUR(pos.shares * pos.price, pos.currency, fx);
  });
  // Multi-currency cash — v351 : + AED (solde apparu au connecteur IBKR, conversions EUR→AED juin 2026)
  const cashTotal = ibkr.cashEUR
    + toEUR(ibkr.cashUSD, 'USD', fx)
    + toEUR(ibkr.cashJPY, 'JPY', fx)
    + toEUR(ibkr.cashAED || 0, 'AED', fx);
  return posTotal + cashTotal;
}

/**
 * v545 — Cash courtier du compte IBKR PROPRE de Nezha, en EUR (0 si pas de compte).
 * Reclassé en « Cash » comme le cash courtier d'Amine ; ses titres vont en « Actions ».
 */
export function nezhaIbkrCashEUR(portfolio, fx) {
  const nz = portfolio.nezha && portfolio.nezha.ibkr;
  if (!nz) return 0;
  return (nz.cashEUR || 0) + toEUR(nz.cashUSD || 0, 'USD', fx);
}

/**
 * Compute individual IBKR position values with P/L (for table display)
 *
 * Period P&L formula (accounts for trades during the period):
 *   periodPL = endValue - startValue - netCashInvested
 *   where:
 *     endValue      = currentShares × currentPrice (in EUR)
 *     startValue    = sharesAtStart × refPrice (in EUR)
 *     netCashInvested = cost of buys during period − proceeds of sells during period (in EUR)
 *     sharesAtStart = currentShares − (buys during period) + (sells during period)
 */
function computeIBKRPositions(portfolio, fx, ibkr = portfolio.amine.ibkr, owner = 'Amine') {
  // v545 — réutilisée pour le compte-titres PROPRE de Nezha (portfolio.nezha.ibkr) : chaque ligne
  // porte son propriétaire, pour que les vues filtrées par personne sachent à qui elle appartient.

  // Group IBKR stock trades by ticker (exclude FX trades)
  const allTrades = (ibkr.trades || []).filter(t => t.type === 'buy' || t.type === 'sell');
  const tradesByTicker = {};
  allTrades.forEach(t => {
    if (!tradesByTicker[t.ticker]) tradesByTicker[t.ticker] = [];
    tradesByTicker[t.ticker].push(t);
  });

  // Compute period start date strings (ISO format for comparison)
  const now = new Date();
  const pad2 = n => String(n).padStart(2, '0');
  const todayStr = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
  const ytdStartStr = now.getFullYear() + '-01-01';
  const mtdStartStr = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-01';
  // 1M = same day last month (calendar month, not 30 days)
  const oneMonthAgoDate = subPeriodClamped(now, 0, 1); // v342 — jour borné (anti-rollover)
  const oneMonthStr = oneMonthAgoDate.getFullYear() + '-' + pad2(oneMonthAgoDate.getMonth() + 1) + '-' + pad2(oneMonthAgoDate.getDate());
    // 1Y = same day last year
    const oneYearAgoDate = subPeriodClamped(now, 1, 0); // v342 — jour borné (anti-rollover, ex: 29 fév)
    const oneYearStr = oneYearAgoDate.getFullYear() + '-' + pad2(oneYearAgoDate.getMonth() + 1) + '-' + pad2(oneYearAgoDate.getDate());

  const positions = ibkr.positions.map(pos => {
    const valEUR = toEUR(pos.shares * pos.price, pos.currency, fx);
    const costEUR = toEUR(pos.shares * pos.costBasis, pos.currency, fx);
    let priceLabel = '';
    if (pos.currency === 'EUR') priceLabel = '\u20ac ' + pos.price.toFixed(2);
    else if (pos.currency === 'USD') priceLabel = '$' + pos.price.toFixed(2);
    else if (pos.currency === 'JPY') priceLabel = '\u00a5' + Math.round(pos.price);

    const curFxRate = fx[pos.currency] || 1;
    // v368 (BUG-073) — NE JAMAIS utiliser FX_STATIC comme « clôture FX de la veille ».
    // FX_STATIC est le fallback statique de data.js, annoté 31/03/2026 (USD 1.1467,
    // JPY 183.15) — pas le taux d'hier. Valoriser previousClose à ce taux injectait des
    // MOIS de dérive FX dans un chiffre censé couvrir UNE séance (~510 € de FX fantôme
    // par 1% d'écart EUR/USD sur la poche USD). Le bug était masqué quand l'API était
    // down (fx === FX_STATIC ⇒ les termes s'annulent) : il ne frappait que quand ça compte.
    // Aucune FX datée n'est disponible ici (fx = taux courants ; fetchFXRates interroge
    // open.er-api.com qui ne renvoie pas de clôture précédente). On valorise donc les deux
    // bornes au taux courant ⇒ le P&L Daily est un pur mouvement de PRIX à FX constant.
    // TODO (effet FX daily réel) : exposer la clôture FX de la veille — les paires
    // EURUSD=X/EURJPY=X ont un previousClose via le endpoint chart utilisé par api.js.
    // v408 — le TODO ci-dessus est LEVÉ : app.js expose désormais `market.prevFX`, la clôture
    // FX DATÉE de la séance précédente, lue des séries EURUSD=X/EURJPY=X/EURMAD=X (Yahoo).
    // C'est une vraie clôture de veille, pas FX_STATIC (la cause du BUG-073) : le P&L Daily
    // intègre donc l'effet de change RÉEL et rejoint la valorisation du graphe.
    // Indisponible ⇒ repli sur le taux courant ⇒ comportement v368 (effet FX nul) conservé.
    const _pfx = portfolio.market && portfolio.market.prevFX;
    const prevFxRate = (_pfx && _pfx[pos.currency] > 0) ? _pfx[pos.currency] : curFxRate;
    const trades = tradesByTicker[pos.ticker] || [];

    // ── FX P&L decomposition ──
    // For non-EUR positions, decompose total P&L into stock P&L + FX P&L
    // using historical FX rates stored on each trade (fxRate field).
    // Formula:
    //   totalPL   = valEUR - costEUR_hist        (true gain/loss in EUR since purchase)
    //   stockPL   = shares*(price - costBasis) / histFX   (price movement at constant FX)
    //   fxPL      = totalPL - stockPL            (FX impact on current value)
    let costEUR_hist = costEUR;  // default: same as current FX (EUR positions)
    let fxPL = 0;
    let stockPL = valEUR - costEUR;
    if (pos.currency !== 'EUR' && trades.length > 0) {
      // Compute weighted average historical FX from buy trades
      let totalBuyCostNative = 0, totalBuyCostEUR_hist = 0;
      trades.forEach(t => {
        if (t.type === 'buy' && t.fxRate) {
          const tCost = t.cost || t.qty * t.price;
          totalBuyCostNative += tCost;
          totalBuyCostEUR_hist += tCost / t.fxRate;
        }
      });
      if (totalBuyCostNative > 0 && totalBuyCostEUR_hist > 0) {
        const weightedHistFx = totalBuyCostNative / totalBuyCostEUR_hist;
        costEUR_hist = pos.shares * pos.costBasis / weightedHistFx;
        stockPL = pos.shares * (pos.price - pos.costBasis) / weightedHistFx;
        fxPL = (valEUR - costEUR_hist) - stockPL;
      }
    }
    const unrealizedPL = valEUR - costEUR_hist;  // true total P&L (incl. FX)
    const pctPL = costEUR_hist > 0 ? (unrealizedPL / costEUR_hist * 100) : 0;

    // Compute shares held at period start + net cash invested during period
    function tradesDuringPeriod(periodStartDate) {
      let buyShares = 0, sellShares = 0;
      let buyCostNative = 0, sellProceedsNative = 0;
      trades.forEach(t => {
        if (t.date >= periodStartDate) {
          // v561 — quantités ramenées aux unités d'aujourd'hui (splitFactor : parts d'après par part
          // d'avant une division ou un regroupement), comme pos.shares. Le montant ne change pas.
          const f = t.splitFactor || 1;
          if (t.type === 'buy') {
            buyShares += t.qty * f;
            buyCostNative += (t.cost || t.qty * t.price);
          } else if (t.type === 'sell') {
            sellShares += t.qty * f;
            sellProceedsNative += (t.proceeds || t.qty * t.price);
          }
        }
      });
      return {
        sharesAtStart: pos.shares - buyShares + sellShares,
        netCashInvestedEUR: toEUR(buyCostNative, pos.currency, fx) - toEUR(sellProceedsNative, pos.currency, fx),
      };
    }

    // Period P&L: correct formula accounting for intra-period trades
    // refPrice = null is allowed when periodStartDate is set — covers positions
    // bought entirely within the period (sharesAtStart=0, so refPrice is irrelevant)
    function periodPL(refPrice, usePrevFx, periodStartDate) {
      const fxRate = usePrevFx ? prevFxRate : curFxRate;

      if (periodStartDate && trades.length > 0) {
        const { sharesAtStart, netCashInvestedEUR } = tradesDuringPeriod(periodStartDate);
        // v561 — tolérance : après un regroupement, 366,6667 parts − 1 100 × 1/3 ne fait pas 0 pile
        if (Math.abs(sharesAtStart) < 1e-3) {
          // Position fully bought during the period — no ref price needed
          // P&L = current value - total cost invested during the period
          return valEUR - netCashInvestedEUR;
        }
        // Position existed before the period — need ref price
        if (!refPrice || refPrice <= 0) return null;
        const startVal = sharesAtStart * refPrice / fxRate;
        return valEUR - startVal - netCashInvestedEUR;
      }

      // No periodStartDate or no trades: need ref price
      if (!refPrice || refPrice <= 0) return null;
      const refVal = pos.shares * refPrice / fxRate;
      return valEUR - refVal;
    }

    // previousClose comes from live API only (changes daily).
    // ytdOpen/mtdOpen/oneMonthAgo are stored in data.js (stable reference prices).
    // v454 — séance du jour pas encore ouverte → P&L jour = 0 (pas la séance d'avant).
    const dailyPL = sessionOuverteAujourdhui(pos.lastTradeTs, pos.exchangeTz)
      ? periodPL(pos.previousClose, true, todayStr) : 0;
    const mtdPL = periodPL(pos.mtdOpen, false, mtdStartStr);
    const ytdPL = periodPL(pos.ytdOpen, false, ytdStartStr);
    const oneMonthPL = periodPL(pos.oneMonthAgo, false, oneMonthStr);
    // 1Y P&L: uses oneYearAgo price from data.js (stored historical prices)
    // For positions bought entirely within 1Y (sharesAtStart=0), refPrice is
    // irrelevant — periodPL() handles this case: P&L = valEUR - netCashInvestedEUR
    const oneYearAgoPrice = portfolio.market?.oneYearAgoPrices?.[pos.ticker] || null;
    const oneYearPL = periodPL(oneYearAgoPrice, false, oneYearStr);
    return { ...pos, owner, valEUR, costEUR, costEUR_hist, unrealizedPL, pctPL, fxPL, stockPL, priceLabel, dailyPL, mtdPL, ytdPL, oneMonthPL, oneYearPL };
  }).sort((a, b) => b.valEUR - a.valEUR);

  // Compute weights
  const totalVal = positions.reduce((s, p) => s + p.valEUR, 0);
  positions.forEach(p => { p.weight = totalVal > 0 ? (p.valEUR / totalVal * 100) : 0; });
  return positions;
}

/**
 * Compute actions view (stocks cockpit): positions, P&L, dividends, allocation
 *
 * Aggregates equity holdings across multiple accounts:
 *   - IBKR (Interactive Brokers): individual stock positions + cash + FX P&L
 *   - SGTM (Sicar): Moroccan equity investment company
 *   - ESPP (Accenture): employee stock purchase plan
 *   - Degiro (alternative broker): legacy positions
 *
 * For each position computes:
 *   - Current value (in EUR using FX rates)
 *   - Cost basis (acquisition cost)
 *   - Unrealized P&L (current - cost)
 *   - Period P&L: account for buys/sells during period (YTD, MTD, 1M, 1Y)
 *
 * Dividend analysis:
 *   - By ticker: historical yields, declaration dates, ex-dates, payment dates
 *   - Calendar projection: expected dividends next 12 months
 *   - Cash flow impact: scheduled dividend payments
 *
 * Allocation:
 *   - By region/currency: EUR, USD, JPY, other
 *   - By sector: tech, financial, energy, etc.
 *   - Concentration: top 5 holdings as % of total
 *
 * @param {Object} portfolio - Portfolio data
 * @param {Object} fx - FX rates
 * @param {string} stockSource - 'live' (compute from current prices) or 'statique' (use static NAV)
 * @param {number} ibkrNAV - IBKR total nav
 * @param {Array} ibkrPositions - Detailed IBKR positions with P&L
 * @param {number} amineSgtm - SGTM value in EUR
 * @param {number} nezhaSgtm - Nezha SGTM value in EUR
 * @param {number} amineEspp - ESPP value in EUR
 * @param {number} nezhaEspp - Nezha ESPP value in EUR
 * @param {Array} [nezhaIbkrPositions] - v545 — lignes du compte IBKR PROPRE de Nezha (owner 'Nezha')
 * @returns {Object} { ibkrNav, esppNav, sgtmNav, totalNav, positions: {...}, dividends, allocation, ... }
 */
/**
 * v569 — Courtier qui DÉTIENT les actions ACN acquises via le plan ESPP d'un titulaire.
 * ESPP est un mode d'acquisition, pas un courtier : la garde (`espp.garde.courtier`) dit où elles
 * sont. Sans indication : UBS, le dépositaire historique du plan Accenture.
 */
export function courtierACN(portfolio, titulaire) {
  const e = portfolio && portfolio[titulaire] && portfolio[titulaire].espp;
  return (e && e.garde && e.garde.courtier) || 'UBS';
}

/**
 * v572 — devise de cotation Yahoo d'une ligne vendue, déduite du symbole interrogé (même règle que
 * app.js pour les cours des positions vendues) : suffixe de place européenne → EUR, .T → JPY, sans
 * suffixe → USD. Repli sur la devise du premier trade.
 */
export function deviseCotation(trades) {
  const t = (trades || []).find((x) => x && x.ticker) || {};
  const sym = t.yahooTicker || (t.currency === 'EUR' && t.ticker && !t.ticker.includes('.') ? t.ticker + '.PA' : t.ticker) || '';
  if (/\.(PA|MI|DE|AS|BR|MC|LS|F)$/.test(sym)) return 'EUR';
  if (/\.T$/.test(sym)) return 'JPY';
  if (sym && !sym.includes('.')) return 'USD';
  return t.currency || 'EUR';
}

// ── v573 — Coût de la marge IBKR par devise ─────────────────────────────────
// Taux moyen pondéré par tranches (IBKR_CONFIG.marge[devise].tiers) pour un emprunt de
// `montantAbs` en devise native. Taux NOMINAL, avant convention de jours.
export function tauxMargeIBKR(montantAbs, devise) {
  const conf = IBKR_CONFIG.marge && IBKR_CONFIG.marge[devise];
  if (!conf || !(montantAbs > 0)) return 0;
  let reste = montantAbs, cout = 0, plancher = 0;
  for (const t of conf.tiers) {
    const tranche = Math.min(reste, t.limit - plancher);
    if (tranche <= 0) break;
    cout += tranche * t.rate;
    reste -= tranche;
    plancher = t.limit;
  }
  return cout / montantAbs;
}

// Coût annuel d'un emprunt de `montantEUR` (contre-valeur au change du jour) dans `devise`,
// sur 365 jours : sert à comparer à montant égal la marge et l'épargne Wio (tableau Cash IBKR).
export function coutEmpruntAnnuel(montantEUR, devise, fx) {
  const conf = IBKR_CONFIG.marge && IBKR_CONFIG.marge[devise];
  if (!conf || !(montantEUR > 0)) return null;
  const montantNatif = devise === 'EUR' ? montantEUR : montantEUR * fx[devise];
  const tauxEffectif = tauxMargeIBKR(montantNatif, devise) * 365 / conf.base;
  return { montantNatif, tauxEffectif, coutNatif: montantNatif * tauxEffectif, coutEUR: montantEUR * tauxEffectif };
}

// Coût annuel et mensuel d'un solde négatif, et comparaison avec le rapatriement de la
// même somme depuis l'épargne Wio. null si le solde n'est pas débiteur.
//   tauxEffectif = taux nominal × 365 / base (ACT/360 en EUR/USD ⇒ 4,049 % coûte 4,105 %)
//   garder la marge coûte  coutAnnuelEUR
//   rapatrier coûte        renoncementWioEUR (6 % non perçus) + fraisEUR une fois
//   ecartAnnuelEUR > 0 ⇒ la marge coûte plus cher que l'épargne Wio ne rapporte
export function coutMargeIBKR(soldeNatif, devise, fx, tauxWio) {
  if (!(soldeNatif < 0)) return null;
  const conf = IBKR_CONFIG.marge && IBKR_CONFIG.marge[devise];
  if (!conf) return null;
  const absNatif = -soldeNatif;
  const tauxNominal = tauxMargeIBKR(absNatif, devise);
  const tauxEffectif = tauxNominal * 365 / conf.base;
  const coutAnnuelNatif = absNatif * tauxEffectif;
  const absEUR = toEUR(absNatif, devise, fx);
  const coutAnnuelEUR = absEUR * tauxEffectif;
  const renoncementWioEUR = absEUR * tauxWio;
  const fraisEUR = absEUR * (IBKR_CONFIG.rapatriementFraisPct || 0);
  const ecartAnnuelEUR = coutAnnuelEUR - renoncementWioEUR;
  return {
    devise, absNatif, absEUR, base: conf.base,
    tauxNominal, tauxEffectif, tauxWio,
    // Accrual IBKR d'un jour : solde réglé × taux nominal / base (méthode recoupée sur les relevés)
    coutJourNatif: absNatif * tauxNominal / conf.base,
    coutAnnuelNatif, coutMensuelNatif: coutAnnuelNatif / 12,
    coutAnnuelEUR, coutMensuelEUR: coutAnnuelEUR / 12,
    renoncementWioEUR, fraisEUR, ecartAnnuelEUR,
    ecartPts: (tauxEffectif - tauxWio) * 100,
    rapatrier: ecartAnnuelEUR > 0,
    // Mois pour que l'économie rembourse les frais de virement (si rapatrier est rentable)
    moisAmortissement: ecartAnnuelEUR > 0 ? fraisEUR / (ecartAnnuelEUR / 12) : null,
  };
}

function computeActionsView(portfolio, fx, stockSource, ibkrNAV, ibkrPositions, amineSgtm, nezhaSgtm, amineEspp, nezhaEspp, nezhaIbkrPositions = []) {
  const ibkr = portfolio.amine.ibkr;
  const espp = portfolio.amine.espp;
  const m = portfolio.market;

  // IBKR cash in EUR
  const ibkrCashEUR = ibkr.cashEUR;
  const ibkrCashUSD = ibkr.cashUSD;
  const ibkrCashJPY = ibkr.cashJPY;
  const ibkrCashAED = ibkr.cashAED || 0; // v351 — solde AED IBKR (conversions EUR→AED juin 2026)
  const ibkrCashTotal = ibkrCashEUR + toEUR(ibkrCashUSD, 'USD', fx) + toEUR(ibkrCashJPY, 'JPY', fx) + toEUR(ibkrCashAED, 'AED', fx);
  // v573 — coût de chaque solde débiteur, comparé au rapatriement depuis l'épargne Wio
  const ibkrCoutsMarge = {
    EUR: coutMargeIBKR(ibkrCashEUR, 'EUR', fx, CASH_YIELDS.wioSavings),
    USD: coutMargeIBKR(ibkrCashUSD, 'USD', fx, CASH_YIELDS.wioSavings),
    JPY: coutMargeIBKR(ibkrCashJPY, 'JPY', fx, CASH_YIELDS.wioSavings),
  };
  // v575 — exposition nette au yen : la dette de marge JPY face aux titres cotés en yen du même
  // compte (couverture naturelle). « regroupement » = si les soldes débiteurs EUR et USD étaient
  // eux aussi convertis en dette yen au change du jour.
  const _titresJPY = ibkrPositions.filter((x) => x.currency === 'JPY')
    .map((x) => ({ ticker: x.ticker, label: x.label, natif: x.shares * x.price }));
  const _actifsJPY = _titresJPY.reduce((s2, x) => s2 + x.natif, 0);
  const _expoYen = (detteNatif) => {
    const netNatif = _actifsJPY + detteNatif;
    const netEUR = toEUR(netNatif, 'JPY', fx);
    return {
      detteNatif, netNatif, netEUR,
      couverture: detteNatif < 0 ? _actifsJPY / -detteNatif : null,
      // Mouvement du yen de ±10 % face à l'euro : la position nette gagne ou perd 10 % de sa valeur
      impactHausseEUR: netEUR * 0.10,
      impactBaisseEUR: -netEUR * 0.10,
      complementNatif: Math.max(0, -netNatif),
      complementEUR: Math.max(0, -netEUR),
    };
  };
  const expositionYen = {
    titres: _titresJPY,
    actifsNatif: _actifsJPY,
    actifsEUR: toEUR(_actifsJPY, 'JPY', fx),
    actuelle: _expoYen(Math.min(0, ibkrCashJPY)),
    regroupement: _expoYen(Math.min(0, ibkrCashJPY)
      + Math.min(0, ibkrCashEUR) * fx.JPY
      + Math.min(0, ibkrCashUSD) / fx.USD * fx.JPY),
  };

  // IBKR positions P/L (using historical FX for cost basis)
  const totalPositionsVal = ibkrPositions.reduce((s, p) => s + p.valEUR, 0);
  const totalCostBasis = ibkrPositions.reduce((s, p) => s + p.costEUR_hist, 0);
  const totalUnrealizedPL = totalPositionsVal - totalCostBasis;
  const totalFxPL = ibkrPositions.reduce((s, p) => s + (p.fxPL || 0), 0);
  const totalStockPL = ibkrPositions.reduce((s, p) => s + (p.stockPL || 0), 0);

  // v545 — compte IBKR PROPRE de Nezha. Tenu À PART des agrégats `ibkr*`, qui décrivent le
  // compte d'Amine (dépôts, coûts, réalisé, marge, graphe) ; ajouté partout où la vue Actions
  // additionne des titres ou du cash courtier, pour que titres + cash − dette = NAV reste vrai.
  const _nzPos = nezhaIbkrPositions || [];
  const nezhaIbkrTitres = _nzPos.reduce((s, p) => s + p.valEUR, 0);
  const nezhaIbkrCout = _nzPos.reduce((s, p) => s + p.costEUR_hist, 0);
  const nezhaIbkrLatent = nezhaIbkrTitres - nezhaIbkrCout;
  const nezhaIbkrCash = nezhaIbkrCashEUR(portfolio, fx);
  const nezhaIbkrNAV = nezhaIbkrTitres + nezhaIbkrCash;

  // ESPP cost basis & P/L — v246: use contribEUR (actual salary deductions in EUR)
  // v297 (BUG-043): esppLotCostEUR hoisted to module scope to share with engine.compute()
  const esppCostBasisEUR = (espp.lots || []).reduce((s, l) => s + esppLotCostEUR(l, 1.15), 0);
  const esppCurrentVal = toEUR(espp.shares * m.acnPriceUSD, 'USD', fx);
  // v246: include ESPP cash in P&L (it's part of the ESPP account NAV in EQUITY_HISTORY)
  const esppCashEUR = (espp.cashEUR || 0) + toEUR(espp.cashUSD || 0, 'USD', fx);
  const esppUnrealizedPL = (esppCurrentVal + esppCashEUR) - esppCostBasisEUR;

  // Nezha ESPP — uses same helper (no contribEUR → fallback costBasis/fxRate)
  const nezhaEsppData = portfolio.nezha.espp || {};
  const nezhaEsppShares = nezhaEsppData.shares || 0;
  const nezhaEsppCurrentVal = toEUR(nezhaEsppShares * m.acnPriceUSD, 'USD', fx);
  const nezhaCashEUR = toEUR(nezhaEsppData.cashUSD || 0, 'USD', fx);
  const nezhaEsppCostBasisEUR = (nezhaEsppData.lots || []).reduce((s, l) => s + esppLotCostEUR(l, 1.10), 0);
  const nezhaEsppUnrealizedPL = (nezhaEsppCurrentVal + nezhaCashEUR) - nezhaEsppCostBasisEUR;

  // Total all stocks (IBKR + ESPP Amine + ESPP Nezha + SGTM)
  const totalStocks = ibkrNAV + amineEspp + nezhaEspp + amineSgtm + nezhaSgtm + nezhaIbkrNAV;
  const _sgtmVal = amineSgtm + nezhaSgtm;

  const _cashJPYeur = toEUR(ibkrCashJPY, 'JPY', fx);
  const _cashAEDeur = toEUR(ibkr.cashAED || 0, 'AED', fx);
  const _cashUSDeur = toEUR(ibkrCashUSD, 'USD', fx);
  // Une dette de marge n'est pas du « cash » : la loger dans la même ligne que les soldes
  // créditeurs faisait afficher « Cash 0 % » alors qu'il y a 8 465 € disponibles d'un côté
  // et 9 355 € empruntés en yens de l'autre. Les deux faits sont montrés séparément.
  const _cashCourtier = Math.max(0, ibkrCashEUR) + Math.max(0, _cashUSDeur) + Math.max(0, _cashAEDeur)
    + Math.max(0, _cashJPYeur) + esppCashEUR + nezhaCashEUR + Math.max(0, nezhaIbkrCash);
  const _detteMarge = Math.min(0, ibkrCashEUR) + Math.min(0, _cashUSDeur) + Math.min(0, _cashAEDeur)
    + Math.min(0, _cashJPYeur) + Math.min(0, nezhaIbkrCash);
  // Concentration : une seule mesure, sur le périmètre RÉELLEMENT listé (IBKR + ESPP + SGTM).
  const _lignes = [
    ...ibkrPositions.map((p) => ({ label: p.label, valEUR: p.valEUR })),
    ..._nzPos.map((p) => ({ label: p.label + ' — Nezha', valEUR: p.valEUR })),   // v545
    ...(espp.shares + (portfolio.nezha.espp ? portfolio.nezha.espp.shares : 0) > 0
      ? [{ label: 'Accenture (ACN)', valEUR: esppCurrentVal + nezhaEsppCurrentVal }] : []),
    ...(_sgtmVal > 0 ? [{ label: 'SGTM', valEUR: _sgtmVal }] : []),
  ].sort((a, b) => b.valEUR - a.valEUR);
  const _totLignes = _lignes.reduce((s2, p) => s2 + p.valEUR, 0);
  const concentration = {
    nbLignes: _lignes.length,
    top3: _lignes.slice(0, 3).map((p) => ({ label: p.label, pct: _totLignes > 0 ? p.valEUR / _totLignes * 100 : 0 })),
    top3Pct: _totLignes > 0 ? _lignes.slice(0, 3).reduce((s2, p) => s2 + p.valEUR, 0) / _totLignes * 100 : 0,
  };


  // Geo allocation from IBKR positions
  const geoAllocation = {};
  ibkrPositions.concat(_nzPos).forEach(p => {   // v545 — + compte IBKR de Nezha
    const geo = p.geo || 'other';
    geoAllocation[geo] = (geoAllocation[geo] || 0) + p.valEUR;
  });
  geoAllocation.us = (geoAllocation.us || 0) + esppCurrentVal + nezhaEsppCurrentVal;
  geoAllocation.morocco = (geoAllocation.morocco || 0) + amineSgtm + nezhaSgtm;

  // Sector allocation from IBKR positions
  const sectorAllocation = {};
  ibkrPositions.concat(_nzPos).forEach(p => {   // v545 — + compte IBKR de Nezha
    const sec = p.sector || 'other';
    sectorAllocation[sec] = (sectorAllocation[sec] || 0) + p.valEUR;
  });
  // v493 (audit) — `geoAllocation.us` ajoutait esppCurrentVal + nezhaEsppCurrentVal, mais le secteur n'ajoutait
  // qu'esppCurrentVal : les deux camemberts affichés côte à côte ne totalisaient pas la même chose
  // (253 442 € contre 244 097 €), et les 5 140 € d'ESPP de Nezha n'apparaissaient nulle part en
  // vue Couple alors que la vue Nezha les montre.
  sectorAllocation.tech = (sectorAllocation.tech || 0) + esppCurrentVal + nezhaEsppCurrentVal; // ACN = tech/consulting
  // v493 (audit) — le SGTM était absent du camembert sectoriel (« sans secteur ») : les deux
  // camemberts affichés côte à côte ne totalisaient pas la même chose. SGTM = Société Générale des
  // Travaux du Maroc : BTP, comme Eiffage.
  sectorAllocation.industrials = (sectorAllocation.industrials || 0) + amineSgtm + nezhaSgtm;

  // v614 — asset-class split (gold / individual stocks / ETF / crypto), same scope as the two
  // donuts above: IBKR lines of both accounts + ESPP (Accenture) + SGTM, all individual stocks.
  function _allocClasses(lignes, titresIndividuels) {
    const out = Object.fromEntries(CLASSES_ACTIF.map((c) => [c.key, 0]));
    lignes.forEach((p) => { out[classeActif(p)] += p.valEUR; });
    out.actions += titresIndividuels;
    return out;
  }
  const assetClassAllocation = _allocClasses(ibkrPositions.concat(_nzPos), esppCurrentVal + nezhaEsppCurrentVal + amineSgtm + nezhaSgtm);
  const assetClassAllocationOwner = {
    amine: _allocClasses(ibkrPositions, esppCurrentVal + amineSgtm),
    nezha: _allocClasses(_nzPos, nezhaEsppCurrentVal + nezhaSgtm),
  };

  // v378 — allocations géo/secteur PAR PROPRIÉTAIRE (le toggle owner filtre toute la vue Actions,
  // pas seulement le graphe/tableau). 'both' garde les objets ci-dessus INCHANGÉS (zéro régression) ;
  // on ne calcule ici que les variantes amine/nezha. Chaque compte IBKR à son titulaire (v545) ;
  // ESPP/SGTM répartis.
  function _scopeActionsAlloc(inclAmine, inclNezha) {
    const geo = {}, sector = {};
    const _lignesIbkr = (inclAmine ? ibkrPositions : []).concat(inclNezha ? _nzPos : []);
    if (_lignesIbkr.length) {
      _lignesIbkr.forEach(p => {
        geo[p.geo || 'other'] = (geo[p.geo || 'other'] || 0) + p.valEUR;
        sector[p.sector || 'other'] = (sector[p.sector || 'other'] || 0) + p.valEUR;
      });
    }
    const espp = (inclAmine ? esppCurrentVal : 0) + (inclNezha ? nezhaEsppCurrentVal : 0);
    const sgtm = (inclAmine ? amineSgtm : 0) + (inclNezha ? nezhaSgtm : 0);
    if (espp) { geo.us = (geo.us || 0) + espp; sector.tech = (sector.tech || 0) + espp; }
    if (sgtm) { geo.morocco = (geo.morocco || 0) + sgtm; sector.industrials = (sector.industrials || 0) + sgtm; } // v493 — BTP, comme en 'both'
    return { geo, sector };
  }
  const _amineActionsAlloc = _scopeActionsAlloc(true, false);
  const _nezhaActionsAlloc = _scopeActionsAlloc(false, true);
  const geoAllocationOwner = { amine: _amineActionsAlloc.geo, nezha: _nezhaActionsAlloc.geo };
  const sectorAllocationOwner = { amine: _amineActionsAlloc.sector, nezha: _nezhaActionsAlloc.sector };

  const meta = ibkr.meta || {};

  // Degiro (closed account)
  const degiro = portfolio.amine.degiro || {};
  // v246: use totalPLAllComponents (includes dividends, FX, interest) for consistency with chart
  // Previously used totalRealizedPL (trading gains only), causing a ~€478 gap
  const degiroRealizedPL = degiro.totalPLAllComponents || degiro.totalRealizedPL || 0;
  // v585 — PEA Boursorama (clos le 17/03/2025) : P&L total = retraits − versements (IFU 2025).
  const pea = portfolio.amine.pea || {};
  const peaRealizedPL = pea.totalPLAllComponents || 0;

  // Combined realized P/L (IBKR + Degiro)
  // Compute IBKR realized P/L dynamically from trade data (not hardcoded meta)
  // Each trade's realizedPL is in its native currency → convert to EUR
  let ibkrRealizedPL = 0;
  (ibkr.trades || []).filter(t => t.type === 'sell' && t.source === 'ibkr').forEach(t => {
    if (typeof t.realizedPL === 'number') {
      ibkrRealizedPL += toEUR(t.realizedPL, t.currency, fx);
    }
  });
  let combinedRealizedPL = ibkrRealizedPL + degiroRealizedPL + peaRealizedPL;
  // v246: adjusted below (after costs computed) to include IBKR dividends and subtract costs

  // ── Authoritative Degiro P/L per ticker from annual reports ──
  // Degiro is a closed account — this mapping is fixed.
  // Maps perInstrumentPL instrument names → trade tickers used in allTrades.
  const DEGIRO_INSTRUMENT_TO_TICKER = {
    'ACCOR': 'AC', 'ADP': 'ADP', 'AIRBUS': 'AIR', 'AIR FRANCE': 'AF',
    'BNP PARIBAS': 'BNP', 'BOEING': 'BA', 'BOUYGUES': 'EN',
    'CANADA GOOSE': 'GOOS', 'CANOPY GROWTH': 'CGC', 'CAP GEMINI': 'CAP',
    'CARNIVAL': 'CCL', 'COFACE': 'COFA', 'CREDIT AGRICOLE': 'ACA',
    'DELTA AIR LINES': 'DAL', 'EDENRED': 'EDEN', 'FEDEX': 'FDX',
    'HERTZ': 'HTZ', 'INFOSYS': 'INFY', 'KLEPIERRE': 'LI',
    'KORIAN': 'KORI', 'LVMH': 'MC', 'MS LIQUIDITY': 'MSLIQ',
    'NIKE': 'NKE', 'NVIDIA': 'NVDA', 'PEUGEOT': 'UG',
    'PHILIP MORRIS': 'PM', 'RENAULT': 'RNO', 'SANOFI': 'SAN',
    'SAP': 'SAP', 'SODEXO': 'SW', 'SOPRA STERIA': 'SOP',
    'TESLA': 'TSLA', 'UNDER ARMOUR': 'UA', 'UTD AIRLINES': 'UAL',
    'VISA': 'V', 'ATOS': 'ATO', 'EUROPCAR': 'EUCAR',
    'FITBIT': 'FIT', 'GAMESTOP': 'GME', 'IBM': 'IBM',
    'JUVENTUS': 'JUVE', 'TORTOISE ACQUISITION (SNPR→VLTA)': 'VLTA',
    'WALT DISNEY': 'DIS', 'VOLTA (ex-SNPR)': 'VLTA',
    'SPOTIFY': 'SPOT', 'DISNEY': 'DIS',
  };
  // Build ticker → total P/L by summing perInstrumentPL across all years
  const degiroPerTickerPL = {};
  const perInstrumentPL = degiro.perInstrumentPL || {};
  Object.values(perInstrumentPL).forEach(yearData => {
    Object.entries(yearData).forEach(([name, pl]) => {
      const ticker = DEGIRO_INSTRUMENT_TO_TICKER[name];
      if (ticker) {
        degiroPerTickerPL[ticker] = (degiroPerTickerPL[ticker] || 0) + pl;
      } else {
        console.warn('[engine] perInstrumentPL instrument not mapped:', name);
      }
    });
  });

  // Cross-platform deposits — detailed history with FX comparison
  const depositHistory = [];

  // Helper: push a deposit entry
  function addDeposit(date, label, owner, platform, amountNative, currency, fxAtDate) {
    const amountEUR = currency === 'EUR' ? amountNative : amountNative / fxAtDate;
    const currentEUR = currency === 'EUR' ? amountNative : toEUR(amountNative, currency, fx);
    depositHistory.push({
      date, label, owner, platform,
      amountNative, currency, fxAtDate,
      amountEUR,
      currentEUR,
      fxGainEUR: currentEUR - amountEUR,
    });
  }

  // 1. IBKR deposits (Amine)
  (ibkr.deposits || []).forEach(d => {
    addDeposit(d.date, d.label || 'Dépôt IBKR', 'Amine', 'IBKR', d.amount, d.currency, d.fxRateAtDate || 1);
  });

  // 1b. Degiro deposits & retraits (Amine) — compte clôturé avril 2025
  // ✅ Montants exacts — back-calculés des rapports annuels DEGIRO (v243)
  (degiro.deposits || []).forEach(d => {
    addDeposit(d.date, d.label || 'Dépôt Degiro', 'Amine', 'Degiro', d.amount, d.currency, d.fxRateAtDate || 1);
  });

  // 1c. PEA Boursorama (Amine) — versements estimés (total exact), retrait de clôture exact
  (pea.deposits || []).forEach(d => {
    addDeposit(d.date, d.label || 'Versement PEA', 'Amine', 'PEA (Boursorama)', d.amount, d.currency, d.fxRateAtDate || 1);
  });

  // 2. ESPP lots (Amine) — v246: use esppLotCostEUR (same as unrealized P&L)
  // Ensures deposits in depositHistory = cost basis used for unrealized P&L card
  (espp.lots || []).forEach(lot => {
    const costEUR = Math.round(esppLotCostEUR(lot, 1.15));
    addDeposit(lot.date, 'ESPP ' + lot.shares + ' ACN @ $' + lot.costBasis.toFixed(0), 'Amine', 'ESPP (UBS)',
      costEUR, 'EUR', 1);
  });

  // 2b. ESPP Nezha — same helper, same consistency
  (nezhaEsppData.lots || []).forEach(lot => {
    const costEUR = Math.round(esppLotCostEUR(lot, 1.10));
    addDeposit(lot.date, 'ESPP ' + lot.shares + ' ACN @ $' + lot.costBasis.toFixed(0), 'Nezha', 'ESPP (UBS)',
      costEUR, 'EUR', 1);
  });

  // 3. SGTM IPO — Amine + Nezha
  const sgtmCost = portfolio.market.sgtmCostBasisMAD || 420;
  [{ owner: 'Amine', shares: portfolio.amine.sgtm?.shares || 0 },
   { owner: 'Nezha', shares: portfolio.nezha.sgtm?.shares || 0 }].forEach(s => {
    if (s.shares <= 0) return;
    const costMAD = s.shares * sgtmCost;
    addDeposit('2025-12-15', 'IPO SGTM (' + s.shares + ' actions @ ' + sgtmCost + ' DH)', s.owner, 'Attijari (SGTM)',
      costMAD, 'MAD', 10.8);
  });

  depositHistory.sort((a, b) => a.date.localeCompare(b.date));

  // ═══════════════════════════════════════════════════════════════════
  // v280 (BUG-014 fix): Net Capital Deployed — source unique de vérité
  // ═══════════════════════════════════════════════════════════════════
  // "Net Déployé" par plateforme = Σ(dépôts) − Σ(retraits), sans floor.
  // Pour un compte clôturé à profit (ex: Degiro), cette valeur est NÉGATIVE
  // (l'utilisateur a extrait plus de cash qu'il n'en a versé — le delta est
  // le P&L réalisé déjà sorti du compte). Un cap Math.max(0,…) rompt
  // l'invariant comptable NAV − Net Déployé = P&L Réalisé + P&L Non Réalisé,
  // car le gain réalisé reste dans combinedRealizedPL mais disparaît du total
  // déposé. Voir BUG_TRACKER.md §BUG-014.
  //
  // Avant v280 : chaque plateforme avait son propre filter+reduce inline, et
  // Degiro avait en plus un cap défensif Math.max(0,…) introduit en v271 pour
  // patcher BUG-002 — mais ce patch a créé BUG-014. Centraliser via ce helper
  // élimine la duplication et empêche une asymétrie future.
  const netDeposits = (platform) =>
    depositHistory
      .filter(d => d.platform === platform)
      .reduce((s, d) => s + d.amountEUR, 0);

  const ibkrDepositsTotal = netDeposits('IBKR');
  const esppDeposits      = netDeposits('ESPP (UBS)');
  // v569 — même total, ventilé par titulaire : l'affichage range l'ACN de chacun chez son courtier.
  const esppDepositsAmine = depositHistory.filter(d => d.platform === 'ESPP (UBS)' && d.owner === 'Amine').reduce((s, d) => s + d.amountEUR, 0);
  const esppDepositsNezha = esppDeposits - esppDepositsAmine;
  const sgtmDepositsEUR   = netDeposits('Attijari (SGTM)');
  const degiroDepositsNet = netDeposits('Degiro'); // négatif attendu (compte clôturé à profit)
  const degiroDepositsTotal = degiroDepositsNet;   // alias rétro-compatible pour la suite du fichier

  // Pour diagnostics / tooltip détaillé
  const degiroDepositsGross = depositHistory
    .filter(d => d.platform === 'Degiro' && d.amountEUR > 0)
    .reduce((s, d) => s + d.amountEUR, 0);
  const degiroWithdrawals = depositHistory
    .filter(d => d.platform === 'Degiro' && d.amountEUR < 0)
    .reduce((s, d) => s + d.amountEUR, 0);

  // v545 — dépôts du compte IBKR PROPRE de Nezha. Aucun versement n'est relevé ligne à ligne :
  // tant que le compte n'a ni vente, ni dividende, ni frais enregistrés, ce qui y a été versé est
  // exactement cash + coût des titres détenus (identité, pas estimation). À remplacer par les
  // versements réels quand son compte sera connecté.
  const nezhaIbkrDeposits = nezhaIbkrCash + nezhaIbkrCout;
  const peaDepositsNet = netDeposits('PEA (Boursorama)'); // négatif : compte clos à profit
  const totalDeposits = ibkrDepositsTotal + degiroDepositsTotal + peaDepositsNet + esppDeposits + sgtmDepositsEUR + nezhaIbkrDeposits;

  // Cross-platform combined unrealized P/L (includes SGTM)
  // SGTM: use historical FX at IPO date (10.8 MAD/EUR) for cost basis
  const sgtmTotalShares = (portfolio.amine.sgtm.shares || 0) + (portfolio.nezha.sgtm?.shares || 0);
  const sgtmCostMAD = sgtmTotalShares * (m.sgtmCostBasisMAD || 420);
  const sgtmHistFx = 10.8;  // EUR/MAD at IPO (Dec 2025)
  const sgtmCostEUR_hist = sgtmCostMAD / sgtmHistFx;
  const sgtmCostEUR = toEUR(sgtmCostMAD, 'MAD', fx);  // current FX (for reference)
  const sgtmUnrealizedPL = (amineSgtm + nezhaSgtm) - sgtmCostEUR_hist;
  const sgtmFxPL = sgtmCostEUR - sgtmCostEUR_hist;  // FX impact on SGTM
  const sgtmStockPL = sgtmUnrealizedPL - sgtmFxPL;
  const combinedUnrealizedPL = totalUnrealizedPL + esppUnrealizedPL + nezhaEsppUnrealizedPL + sgtmUnrealizedPL + nezhaIbkrLatent;

  // Cross-platform total current value (IBKR + ESPP + SGTM)
  const totalCurrentValue = ibkrNAV + amineEspp + nezhaEspp + amineSgtm + nezhaSgtm + nezhaIbkrNAV;

  // ── Compute P&L of CLOSED positions per period ──
  // Date strings for period boundaries (same as computeIBKRPositions)
  const _now = new Date();
  const _pad2 = n => String(n).padStart(2, '0');
  const ytdStartStr = _now.getFullYear() + '-01-01';
  const mtdStartStr = _now.getFullYear() + '-' + _pad2(_now.getMonth() + 1) + '-01';
  const todayStr = _now.getFullYear() + '-' + _pad2(_now.getMonth() + 1) + '-' + _pad2(_now.getDate());
  const _oneMonthAgo = subPeriodClamped(_now, 0, 1); // v342 — jour borné (anti-rollover)
  const oneMonthStr = _oneMonthAgo.getFullYear() + '-' + _pad2(_oneMonthAgo.getMonth() + 1) + '-' + _pad2(_oneMonthAgo.getDate());
  // 1Y = same day last year
  const _oneYearAgo = subPeriodClamped(_now, 1, 0); // v342 — jour borné (anti-rollover, ex: 29 fév)
  const oneYearStr = _oneYearAgo.getFullYear() + '-' + _pad2(_oneYearAgo.getMonth() + 1) + '-' + _pad2(_oneYearAgo.getDate());

  // ── v368 (BUG-070) — Garde-fou péremption des prix de référence ────────────────────
  // mtdOpen/oneMonthAgo/oneYearAgo sont figés dans data.js (seul previousClose est live).
  // Ils étaient restés en vintage mars/avril 2026 tout en étant appariés à des bornes de
  // période calculées correctement (juillet) → prix de mars vs fenêtre de juillet.
  // On compare la date DÉCLARÉE de chaque référence (PRICE_REFS_AS_OF) à la borne calculée.
  // Si ça dérive, on dégrade (hasData=false → « -- ») plutôt que d'afficher un faux chiffre.
  const _refsAsOf = PRICE_REFS_AS_OF || {};
  const _daysApart = (a, b) => (!a || !b) ? Infinity
    : Math.abs((new Date(a).getTime() - new Date(b).getTime()) / 86400000);
  const refStale = {
    // ytdOpen : doit être dans l'année de la fenêtre YTD
    ytd:      !_refsAsOf.ytdOpen     || _refsAsOf.ytdOpen.slice(0, 4) !== ytdStartStr.slice(0, 4),
    // mtdOpen : doit être dans le mois de la fenêtre MTD
    mtd:      !_refsAsOf.mtdOpen     || _refsAsOf.mtdOpen.slice(0, 7) !== mtdStartStr.slice(0, 7),
    // 1M / 1Y : tolérance de 7 jours autour de la borne calculée (jours fériés/week-ends)
    oneMonth: _daysApart(_refsAsOf.oneMonthAgo, oneMonthStr) > 7,
    oneYear:  _daysApart(_refsAsOf.oneYearAgo,  oneYearStr)  > 7,
  };
  // Le tableau des positions lit pos.mtdPL / oneMonthPL / ytdPL / oneYearPL (calculés dans
  // computeIBKRPositions, qui n'a pas connaissance de refStale). Sans ça, seules les CARTES
  // dégradaient : le tableau, lui, continuait d'afficher des P&L calculés contre un prix de la
  // mauvaise date. On neutralise les colonnes concernées ⇒ elles rendent « — » (render.js
  // fait `pos[periodMap[...]] || null`).
  (ibkrPositions || []).concat(_nzPos).forEach(p => {
    if (refStale.mtd) p.mtdPL = null;
    if (refStale.oneMonth) p.oneMonthPL = null;
    if (refStale.ytd) p.ytdPL = null;
    if (refStale.oneYear) p.oneYearPL = null;
  });

  const _staleList = Object.keys(refStale).filter(k => refStale[k]);
  if (_staleList.length) {
    // ATTENDU HORS LIGNE. `PRICE_REFS_AS_OF` (data.js) n'est qu'un REPLI : en production, app.js
    // le rafraîchit au runtime depuis les séries Yahoo du graphe (applyPriceRefs, v483). Ce garde
    // masque le P&L d'une période plutôt que d'afficher un chiffre faux à partir d'une référence
    // figée — c'est le comportement voulu, pas un défaut à corriger. En test/CI (pas de réseau),
    // le repli reste périmé : d'où ce message, en info et non en avertissement.
    const _msg = '[engine] Prix de référence figés (repli data.js) périmés : ' + _staleList.join(', ')
      + ' — P&L de ces périodes masqué. Rafraîchis au runtime en production (applyPriceRefs). '
      + 'Bornes : mtd=' + mtdStartStr + ', 1M=' + oneMonthStr + ', 1Y=' + oneYearStr + '.';
    if (typeof window === 'undefined') console.info(_msg); else console.warn(_msg);
  }
  // ═══════════════════════════════════════════════════════════════════
  // UNIFIED PERIOD P&L ENGINE
  // Même algorithme pour les 5 KPIs (Daily, MTD, 1M, YTD, 1Y)
  // Toutes les métriques sont calculées DYNAMIQUEMENT depuis les trades
  // ═══════════════════════════════════════════════════════════════════
  const ibkrSellTrades = (ibkr.trades || []).filter(t => t.type === 'sell' && t.source === 'ibkr');
  const _allIbkrTrades = ibkr.trades || [];
  const openTickers = new Set(ibkr.positions.map(p => p.ticker));
  const oneYearAgoPrices = m.oneYearAgoPrices || {};
  const fxOneYearAgo = m.fxOneYearAgo || {};

  // Check if a position existed (had buys) BEFORE a given date
  function _tickerExistedBefore(ticker, periodStart) {
    return _allIbkrTrades.some(t => t.ticker === ticker && t.type === 'buy' && t.date < periodStart);
  }

  // ── Unified closedPeriodPL ──
  // For positions FULLY SOLD during the period:
  //   - If position existed BEFORE period start → P&L = proceeds - refVal
  //   - If position bought WITHIN period → P&L = realizedPL (proceeds - cost)
  function closedPeriodPL(periodStartDate, getRefPrice) {
    let total = 0;
    const items = [];
    ibkrSellTrades.forEach(t => {
      if (t.date >= periodStartDate && !openTickers.has(t.ticker)) {
        const existed = _tickerExistedBefore(t.ticker, periodStartDate);
        const refPrice = existed ? getRefPrice(t.ticker) : 0;
        let pl = 0;
        if (refPrice && refPrice > 0) {
          const refVal = toEUR(t.qty * refPrice, t.currency, fx);
          const proceedsEUR = toEUR(t.proceeds, t.currency, fx);
          pl = proceedsEUR - refVal;
        } else if (typeof t.realizedPL === 'number') {
          pl = toEUR(t.realizedPL, t.currency, fx);
        }
        if (pl !== 0) {
          total += pl;
          items.push({ ticker: t.ticker, label: t.label || t.ticker, date: t.date, pl, qty: t.qty, proceeds: t.proceeds, currency: t.currency });
        }
      }
    });
    return { total, items };
  }

  // ═══════════════════════════════════════════════════════════════════
  // DYNAMIC COST COMPUTATIONS — aucune valeur hardcodée
  // ═══════════════════════════════════════════════════════════════════

  // ── FTT (Taxe sur les Transactions Financières) ──
  // 0.4% sur les achats de stocks français large-cap (AMF TTF list)
  // Source: relevé IBKR "Transaction Fees" — vérifié vs statement U18138426
  // Inclut: MC, DG, FGR, GLE, SAN, EDEN, RMS, OR, BN, WLN, AIR (Airbus HQ NL mais coté Euronext Paris)
  const FTT_ELIGIBLE = new Set(['MC.PA','DG.PA','FGR.PA','GLE','SAN.PA','EDEN','RMS.PA','OR.PA','BN.PA','WLN','AIR.PA']);
  const FTT_RATE = 0.004; // 0.4% — taux facturé par IBKR (vérifié sur statement)
  function computeFTT(startDate) {
    let total = 0;
    const items = [];
    _allIbkrTrades.forEach(t => {
      if (t.type === 'buy' && t.date >= startDate && FTT_ELIGIBLE.has(t.ticker)) {
        const ftt = (t.cost || 0) * FTT_RATE;
        total += ftt;
        items.push({ ticker: t.ticker, label: 'FTT ' + (t.label || t.ticker), date: t.date, cost: t.cost, ftt });
      }
    });
    return { total: -total, items }; // negative = cost
  }

  // ── Commissions dynamiques ──
  // Calculées depuis t.commission sur chaque trade (frais courtier uniquement, PAS FTT)
  // IMPORTANT: t.commission est en devise native du trade (EUR, USD, JPY)
  // → conversion en EUR nécessaire pour éviter de sommer des devises différentes
  // Bug corrigé: ¥871.60 (Shiseido) était compté comme €871.60 → faussait le total
  function computeCommissions(startDate) {
    let total = 0;
    const items = [];
    _allIbkrTrades.forEach(t => {
      if (t.date >= startDate && t.commission) {
        const eurComm = toEUR(t.commission, t.currency || 'EUR', fx);
        total += eurComm;
        items.push({ ticker: t.ticker, label: (t.type === 'buy' ? 'Achat' : 'Vente') + ' ' + (t.label || t.ticker), date: t.date, amount: eurComm });
      }
    });
    return { total, items };
  }

  // ── Intérêts marge dynamiques ──
  // Source : ibkr.costs[] (type: 'interest') dans data.js
  const ibkrCosts = ibkr.costs || [];
  function computeInterest(startDate) {
    let eurTotal = 0;
    const items = [];
    ibkrCosts.filter(c => c.type === 'interest' && c.date >= startDate).forEach(c => {
      const eur = (c.eurAmount || 0);
      const usd = toEUR(c.usdAmount || 0, 'USD', fx);
      const jpy = toEUR(c.jpyAmount || 0, 'JPY', fx);
      const amount = eur + usd + jpy;
      eurTotal += amount;
      items.push({ label: c.label, date: c.date, amount, eurAmount: c.eurAmount, usdAmount: c.usdAmount, jpyAmount: c.jpyAmount });
    });
    return { total: eurTotal, items };
  }

  // ── Dividendes IBKR dynamiques ──
  // Source : ibkr.costs[] (type: 'dividend') dans data.js
  function computeIBKRDividends(startDate) {
    let total = 0;
    const items = [];
    ibkrCosts.filter(c => c.type === 'dividend' && c.date >= startDate).forEach(c => {
      const amount = c.eurAmount || 0;
      total += amount;
      items.push({ ticker: c.ticker, label: c.label, date: c.date, amount });
    });
    return { total, items };
  }

  // ── Dividendes ACN/ESPP dynamiques ──
  // Calcul: perShareUSD × nb_actions_détenues_à_exDate × (1 - 15% WHT)
  // Le nombre d'actions dépend des lots ESPP acquis avant la exDate
  const acnDividends = ibkr.acnDividends || [];
  const amineEsppLots = (espp.lots || []).map(l => ({ ...l })).sort((a, b) => a.date.localeCompare(b.date));
  const nezhaEsppLots = (nezhaEsppData.lots || []).map(l => ({ ...l })).sort((a, b) => a.date.localeCompare(b.date));
  function sharesAtDate(lots, date) {
    return lots.filter(l => l.date <= date).reduce((s, l) => s + l.shares, 0);
  }
  function computeACNDividends(startDate) {
    let total = 0;
    const items = [];
    const WHT_RATE = 0.15; // 15% withholding tax US→FR (W-8BEN treaty rate)
    acnDividends.filter(d => d.payDate >= startDate).forEach(d => {
      const amineShares = sharesAtDate(amineEsppLots, d.exDate);
      const nezhaShares = sharesAtDate(nezhaEsppLots, d.exDate);
      const totalShares = amineShares + nezhaShares;
      if (totalShares > 0) {
        const grossUSD = d.perShareUSD * totalShares;
        const netUSD = grossUSD * (1 - WHT_RATE);
        // Use historical FX rate at pay date if available, otherwise current rate
        // This avoids showing identical EUR amounts for different quarters
        const fxForConversion = d.fxEURUSD ? { ...fx, USD: d.fxEURUSD } : fx;
        const netEUR = toEUR(netUSD, 'USD', fxForConversion);
        total += netEUR;
        items.push({ date: d.payDate, label: 'Div ACN (' + totalShares + ' sh)', grossUSD, netUSD, netEUR, wht: grossUSD * WHT_RATE });
      }
    });
    return { total, items };
  }

  // ── Degiro historical dividends (from annual reports) ──
  function computeDegiroDividends(startDate) {
    const degiroDivs = (portfolio.amine.degiro || {}).dividends || {};
    let total = 0;
    const items = [];
    Object.entries(degiroDivs).forEach(([year, yearData]) => {
      if (!yearData || !yearData.net) return;
      // Use Dec 31 of each year as proxy date (dividends paid throughout year)
      const proxyDate = year + '-12-31';
      if (proxyDate < startDate) return;
      total += yearData.net;
      items.push({ date: proxyDate, label: 'Div Degiro ' + year + ' (net)', netEUR: yearData.net, grossEUR: yearData.gross, wht: yearData.withholding });
    });
    return { total, items };
  }

  // ── Aggregate all costs per period ──
  function computeAllCosts(startDate) {
    const ftt = computeFTT(startDate);
    const comm = computeCommissions(startDate);
    const interest = computeInterest(startDate);
    const ibkrDiv = computeIBKRDividends(startDate);
    const acnDiv = computeACNDividends(startDate);
    const degiroDiv = computeDegiroDividends(startDate);
    const totalDividends = ibkrDiv.total + acnDiv.total + degiroDiv.total;
    return {
      fttEUR: ftt.total,
      fttItems: ftt.items,
      commissionsEUR: comm.total,
      commissionsItems: comm.items,
      interestEUR: interest.total,
      interestItems: interest.items,
      dividendsEUR: totalDividends,
      // v340 — WHT (retenue à la source) agrégée sur la période. ACN : `wht` stocké en USD
      // → converti en EUR. Degiro : `wht` déjà en EUR. IBKR : non traqué séparément
      // (eurAmount est déjà net), donc exclu — cohérent avec la donnée disponible.
      whtEUR: acnDiv.items.reduce((s, i) => s + toEUR(i.wht || 0, 'USD', fx), 0)
            + degiroDiv.items.reduce((s, i) => s + (i.wht || 0), 0),
      ibkrDivItems: ibkrDiv.items,
      acnDivItems: acnDiv.items,
      degiroDivItems: degiroDiv.items,
    };
  }

  // ── Degiro P&L per period (only relevant for 1Y — Degiro closed April 2025) ──
  const _allTradesUnified = portfolio.amine.allTrades || [];
  function degiroPeriodPL(periodStartDate) {
    const sells = _allTradesUnified.filter(t =>
      t.source === 'degiro' && t.type === 'sell' && t.date >= periodStartDate
    );
    let total = 0;
    const items = [];
    sells.forEach(t => {
      const refPrice = oneYearAgoPrices[t.ticker];
      if (refPrice && refPrice > 0) {
        const fxOld = fxOneYearAgo[t.currency] || fx[t.currency] || 1;
        const startValEUR = t.qty * refPrice / fxOld;
        const proceedsEUR = toEUR(t.proceeds, t.currency, fx);
        const pl = proceedsEUR - startValEUR;
        total += pl;
        items.push({ label: t.label + ' (Degiro)', ticker: t.ticker, pl, valEUR: proceedsEUR, _isDegiro: true });
      }
    });
    return { total, items };
  }

  // ── Ref price lookup builders ──
  const ytdOpenPrices = {};
  ibkr.positions.forEach(p => { ytdOpenPrices[p.ticker] = p.ytdOpen; });
  ibkrSellTrades.forEach(t => {
    if (!ytdOpenPrices[t.ticker]) ytdOpenPrices[t.ticker] = t.costBasis || 0;
  });

  function getRefPrice(ticker, periodKey) {
    const pos = ibkr.positions.find(p => p.ticker === ticker);
    switch (periodKey) {
      case 'daily':    return pos ? pos.previousClose : 0;
      case 'mtd':      return pos ? pos.mtdOpen : (ytdOpenPrices[ticker] || 0);
      case 'oneMonth': return pos ? pos.oneMonthAgo : (ytdOpenPrices[ticker] || 0);
      case 'ytd':      return ytdOpenPrices[ticker] || 0;
      case 'oneYear':  return oneYearAgoPrices[ticker] || 0;
      default:         return 0;
    }
  }

  // ── Pre-compute closed P&L for each period ──
  const closedDaily    = closedPeriodPL(todayStr,     t => getRefPrice(t, 'daily'));
  const closedMtd      = closedPeriodPL(mtdStartStr,  t => getRefPrice(t, 'mtd'));
  const closedOneMonth = closedPeriodPL(oneMonthStr,  t => getRefPrice(t, 'oneMonth'));
  const closedYtd      = closedPeriodPL(ytdStartStr,  t => getRefPrice(t, 'ytd'));
  const closedOneYear  = closedPeriodPL(oneYearStr,   t => getRefPrice(t, 'oneYear'));

  // ── Pre-compute costs for each period ──
  const costsDaily    = computeAllCosts(todayStr);
  const costsMtd      = computeAllCosts(mtdStartStr);
  const costsOneMonth = computeAllCosts(oneMonthStr);
  const costsYtd      = computeAllCosts(ytdStartStr);
  const costsOneYear  = computeAllCosts(oneYearStr);
  const costsAllTime  = computeAllCosts('2000-01-01');

  // v246: Adjust combinedRealizedPL to include IBKR dividends and costs
  // so that (unrealized + realized) ≈ chart P&L (NAV - deposits)
  // Note: Degiro dividends/costs are already in degiroRealizedPL (via totalPLAllComponents)
  // Only add IBKR+ACN dividends and subtract IBKR costs (commissions, FTT, interest)
  const ibkrDividendsAllTime = costsAllTime.ibkrDivItems.reduce((s, d) => s + d.amount, 0);
  const acnDividendsAllTime  = costsAllTime.acnDivItems.reduce((s, d) => s + d.netEUR, 0);
  // v298: save trade-only value before adding dividends/costs (used in sanity check below)
  const tradeOnlyRealizedPL = combinedRealizedPL;
  // v347 — Dividendes IBKR : encaissés en cash (cashEUR/USD) → réalisés, correct.
  // Dividendes ACN/ESPP : réinvestis en lots FRAC à coût 0 → déjà dans le P&L LATENT ESPP
  // (encore détenus = non réalisés). Les ajouter ici les double-comptait (invariant Δ gonflé
  // de ~3,7K€, croissant). On ne les ajoute PLUS au réalisé — leur valeur reste dans l'unrealized.
  combinedRealizedPL += ibkrDividendsAllTime
                      + costsAllTime.commissionsEUR   // negative = cost
                      + costsAllTime.fttEUR            // negative = cost
                      + costsAllTime.interestEUR;      // negative = cost

  // v280 (BUG-014): Invariant comptable
  //   NAV − Net Déployé ≈ Realized P&L + Unrealized P&L
  // Tolérance ±€10K pour absorber résiduels attendus :
  //   - FX drift multi-année (dépôts convertis au taux historique vs. NAV
  //     live au taux du jour, accumulé sur 6+ ans IBKR et Degiro)
  //   - Résidus dividendes/commissions pré-refactor
  //   - Arrondis historiques sur lots ESPP fallback (Nezha sans contribEUR)
  // Si ça diverge au-delà, un Math.max(0,…), un oubli de plateforme ou une
  // asymétrie de comptabilisation vient d'être introduit — même philosophie
  // que le `plDelta` check ligne ~772. Seuil à resserrer quand la couverture
  // FX historique aura été nettoyée.
  {
    const lhs = totalCurrentValue - totalDeposits;
    const rhs = combinedRealizedPL + combinedUnrealizedPL;
    const balanceDelta = lhs - rhs;
    const BALANCE_TOLERANCE = 10000;
    if (Math.abs(balanceDelta) > BALANCE_TOLERANCE) {
      console.warn(
        '[engine] ⚠ Accounting imbalance Δ =', balanceDelta.toFixed(2),
        '| NAV−Déposé:', lhs.toFixed(2),
        '| Realized+Unrealized:', rhs.toFixed(2),
        '| totalDeposits:', totalDeposits.toFixed(2),
        '(IBKR:', ibkrDepositsTotal.toFixed(0),
        '| ESPP:', esppDeposits.toFixed(0),
        '| SGTM:', sgtmDepositsEUR.toFixed(0),
        '| IBKR Nezha:', nezhaIbkrDeposits.toFixed(0),
        '| Degiro:', degiroDepositsNet.toFixed(0),
        '| PEA:', peaDepositsNet.toFixed(0), ')'
      );
    } else {
      console.log(
        '[engine] Accounting balanced ✓ Δ =', balanceDelta.toFixed(2),
        '(NAV−Déposé:', lhs.toFixed(0),
        '≈ Realized+Unrealized:', rhs.toFixed(0), ')'
      );
    }
  }

  // ── Degiro 1Y (only period with Degiro activity) ──
  const degiro1Y = degiroPeriodPL(oneYearStr);

  // Pre-compute YTD P&L for benchmark comparison
  // IBKR only — now includes closed positions P&L
  const ibkrYtdPL = ibkrPositions.reduce((s, p) => s + (p.ytdPL || 0), 0) + closedYtd.total;
  const ibkrStartOfYear = totalPositionsVal - ibkrYtdPL;
  const ibkrYtdPct = ibkrStartOfYear > 0 ? (ibkrYtdPL / ibkrStartOfYear * 100) : 0;
  // Total portfolio (IBKR + ESPP Amine + ESPP Nezha + SGTM)
  const _acnYtdOpen = m.acnYtdOpen || 0;
  const _esppYtdPL = _acnYtdOpen > 0 ? esppCurrentVal - (espp.shares * _acnYtdOpen / (fx.USD || 1)) : 0;
  const _nezhaEsppYtdPL = (_acnYtdOpen > 0 && nezhaEsppShares > 0) ? nezhaEsppCurrentVal - (nezhaEsppShares * _acnYtdOpen / (fx.USD || 1)) : 0;
  const totalYtdPL = ibkrYtdPL + _esppYtdPL + _nezhaEsppYtdPL; // SGTM has no YTD ref price
  const totalStartOfYear = totalStocks - totalYtdPL;
  const totalYtdPct = totalStartOfYear > 0 ? (totalYtdPL / totalStartOfYear * 100) : 0;

  // --- Investment Insights ---
  const insights = [];

  // 1. Stock picking track record
  // Combine all trades from unified allTrades[] + ibkr.trades[] into one list
  const ibkrTrades = ibkr.trades || [];
  const allTradesUnified = [...ibkrTrades, ...(portfolio.amine.allTrades || [])];
  // Aggregate sells by ticker+source for total P/L per closed position
  const byTickerSource = {};
  // v553 — une jambe d'opération sur titres N'EST PAS une opération de marché. Quand NVIDIA est
  // divisée par 10, le courtier sort 54 titres et en rentre 540 : compter ces lignes gonflerait le
  // coût, le produit et la quantité « si gardé » de dizaines de milliers d'euros fictifs. Elles
  // restent dans _allTrades pour l'affichage du détail, mais sortent de tous les agrégats.
  const estOperationSurTitres = (t) => t.corporateAction === true;
  allTradesUnified.filter(t => t.type === 'sell' && !estOperationSurTitres(t)).forEach(t => {
    const key = (t.source || 'ibkr') + ':' + t.ticker;
    if (!byTickerSource[key]) byTickerSource[key] = { ticker: t.ticker, label: t.label, pl: 0, costEUR: 0, proceedsEUR: 0, currency: t.currency, sells: 0, source: t.source || 'ibkr', _trades: [], _hasReportPL: false, _reportPLCount: 0 };
    if (typeof t.realizedPL === 'number') { byTickerSource[key]._hasReportPL = true; byTickerSource[key]._reportPLCount++; }
    // Convert realizedPL/cost/proceeds to EUR (QQQM etc. are in USD)
    byTickerSource[key].pl += toEUR(t.realizedPL || 0, t.currency, fx);
    byTickerSource[key].costEUR += toEUR(t.cost || 0, t.currency, fx);
    byTickerSource[key].proceedsEUR += toEUR(t.proceeds || 0, t.currency, fx);
    byTickerSource[key].sells++;
    byTickerSource[key].lastDate = t.date;
    byTickerSource[key]._trades.push(t);
    // Keep most recent label (post-split label wins over pre-split)
    if (!byTickerSource[key].lastDate || t.date >= byTickerSource[key].lastDate) byTickerSource[key].label = t.label;
  });
  // Enrich with buy trades + "what if I held" current value
  Object.values(byTickerSource).forEach(cp => {
    // Gather all trades (buy + sell) for this ticker+source
    const allForTicker = allTradesUnified.filter(t => t.ticker === cp.ticker && (t.source || 'ibkr') === cp.source);
    cp._allTrades = allForTicker.sort((a, b) => a.date.localeCompare(b.date));
    // Accumulate cost from buy trades (sell trades have cost:''), converted to EUR
    cp.costEUR = allForTicker.filter(t => t.type === 'buy' && !estOperationSurTitres(t)).reduce((s, t) => s + toEUR(t.cost || 0, t.currency, fx), 0);
    // Fallback cost when no buy entries exist:
    // 1) Use cost field from sell entries (filled from proceeds-PL for EUR, or matched buys for USD)
    // 2) Derive from proceedsEUR - pl (when report P/L is available and proceeds known)
    if (cp.costEUR === 0) {
      const sellCost = allForTicker.filter(t => t.type === 'sell' && !estOperationSurTitres(t)).reduce((s, t) => s + toEUR(t.cost || 0, t.currency, fx), 0);
      if (sellCost > 0) {
        cp.costEUR = sellCost;
      } else if (cp._hasReportPL && cp.proceedsEUR > 0) {
        cp.costEUR = cp.proceedsEUR - cp.pl;
      }
    }
    // Compute P/L:
    // For Degiro: use authoritative perInstrumentPL data (from verified annual reports)
    // For IBKR: use summed report PL if all sells covered, else proceeds-cost fallback
    if (cp.source === 'degiro' && degiroPerTickerPL[cp.ticker] !== undefined) {
      // Authoritative P/L from Degiro annual reports — verified against PDFs
      cp.pl = degiroPerTickerPL[cp.ticker];
      cp._hasReportPL = true;
      // Derive cost if missing: cost = proceeds - P/L
      if (cp.costEUR === 0 && cp.proceedsEUR > 0) {
        cp.costEUR = cp.proceedsEUR - cp.pl;
      }
    } else {
      const allSellsCoveredByReport = cp._hasReportPL && cp._reportPLCount === cp.sells;
      if (allSellsCoveredByReport) {
        // cp.pl already correct from summing EUR-converted realizedPL during aggregation
      } else if (cp.costEUR > 0) {
        cp.pl = cp.proceedsEUR - cp.costEUR; // both already in EUR
      }
    }
    // Total qty sold (adjusted for stock splits: qty * splitFactor for pre-split trades)
    const totalQtySoldAdj = allForTicker.filter(t => t.type === 'sell' && !estOperationSurTitres(t)).reduce((s, t) => s + (t.qty || 0) * (t.splitFactor || 1), 0);
    // "What if I held": look up current live price for this ticker
    // Priority: 1) live position in IBKR (exact or with .PA suffix), 2) sold stock prices from background fetch
    const livePos = ibkrPositions.find(p => p.ticker === cp.ticker)
      || ibkrPositions.find(p => p.ticker === cp.ticker + '.PA');
    const soldPrices = portfolio._soldPrices || {};
    // v596 — une valeur RADIÉE (rachat en numéraire, faillite) n'a plus de cours : Yahoo renvoie
    // soit une cotation figée, soit celle d'une AUTRE société sous le même symbole (Hertz). « Si
    // gardé » = ce que l'actionnaire a touché à la radiation (prix déclaré dans data.js), jamais un
    // cours live. Prix 0 ou inconnu ⇒ pas de comparaison.
    const radiee = DEGIRO_STATIC_PRICES[cp.ticker] && DEGIRO_STATIC_PRICES[cp.ticker].delisted
      ? DEGIRO_STATIC_PRICES[cp.ticker] : null;
    if (radiee) {
      cp._radiee = radiee.note || 'radiée';
      if (radiee.price > 0 && totalQtySoldAdj > 0) {
        const priceEUR = radiee.currency === 'USD' ? radiee.price / fx.USD : radiee.currency === 'JPY' ? radiee.price / fx.JPY : radiee.price;
        cp._ifHeldPriceEUR = priceEUR;
        cp._ifHeldValueEUR = totalQtySoldAdj * priceEUR;
        cp._ifHeldPL = cp._ifHeldValueEUR - cp.costEUR;
      }
    } else if (livePos && totalQtySoldAdj > 0) {
      cp._ifHeldPriceEUR = livePos.valEUR / livePos.shares; // EUR per share (post-split price)
      cp._ifHeldValueEUR = totalQtySoldAdj * cp._ifHeldPriceEUR;
      cp._ifHeldPL = cp._ifHeldValueEUR - cp.costEUR;
    } else if (soldPrices[cp.ticker] && totalQtySoldAdj > 0) {
      // Use background-fetched sold stock price (post-split price from Yahoo)
      const sp = soldPrices[cp.ticker];
      // v572 — la devise du COURS, pas celle du trade : United Airlines a été achetée en EUR chez DEGIRO
      // mais se cote en USD sur Yahoo ; le cours en dollars était lu comme des euros.
      const cur = sp.currency || deviseCotation(cp._allTrades);
      const priceEUR = cur === 'USD' ? sp.price / fx.USD : cur === 'JPY' ? sp.price / fx.JPY : sp.price;
      cp._ifHeldPriceEUR = priceEUR;
      cp._ifHeldValueEUR = totalQtySoldAdj * priceEUR;
      cp._ifHeldPL = cp._ifHeldValueEUR - cp.costEUR;
    } else if (DEGIRO_STATIC_PRICES[cp.ticker] && totalQtySoldAdj > 0) {
      // Fallback: static prices from data.js (before API fetch completes)
      const sp = DEGIRO_STATIC_PRICES[cp.ticker];
      const priceEUR = sp.currency === 'USD' ? sp.price / fx.USD : sp.currency === 'JPY' ? sp.price / fx.JPY : sp.price;
      cp._ifHeldPriceEUR = priceEUR;
      cp._ifHeldValueEUR = totalQtySoldAdj * priceEUR;
      cp._ifHeldPL = cp._ifHeldValueEUR - cp.costEUR;
      cp._staticPrice = true; // flag for render to show "static" indicator
    }
  });
  const allClosed = Object.values(byTickerSource);
  const ibkrOnlyClosed = allClosed.filter(p => p.source === 'ibkr');
  const degiroOnlyClosed = allClosed.filter(p => p.source === 'degiro');
  const peaOnlyClosed = allClosed.filter(p => p.source === 'pea');
  // Sanity check: IBKR per-trade table P/L should match ibkrRealizedPL
  // - Degiro uses annual-report totals (totalPLAllComponents) which naturally differ from per-trade sum → excluded
  // - dividends/costs excluded via tradeOnlyRealizedPL snapshot (v298 fix for false-positive since v246)
  const ibkrTablePL = ibkrOnlyClosed.reduce((s, p) => s + (p.pl || 0), 0);
  const plDelta = Math.abs(ibkrTablePL - ibkrRealizedPL);
  if (plDelta > 1) {
    console.warn('[engine] P/L alignment delta (IBKR):', plDelta.toFixed(2), '| table:', ibkrTablePL.toFixed(2), '| realizedPL:', ibkrRealizedPL.toFixed(2));
  } else {
    console.log('[engine] P/L aligned ✓ IBKR table:', ibkrTablePL.toFixed(2), '≈ realizedPL:', ibkrRealizedPL.toFixed(2));
  }
  // For Track Record: only count trades with known P/L
  // Include if: (a) has report-based realizedPL, OR (b) has both buy cost and sell proceeds (can compute P/L)
  // Exclude: sell-only trades from 2020/2025 with no report data and no buy cost
  const withKnownPL = allClosed.filter(p => p._hasReportPL || (p.costEUR > 0 && p.proceedsEUR > 0));
  const winners = withKnownPL.filter(p => p.pl > 0);
  const losers = withKnownPL.filter(p => p.pl < 0);
  const winRate = withKnownPL.length > 0 ? (winners.length / withKnownPL.length * 100) : 0;
  const totalWins = winners.reduce((s, p) => s + p.pl, 0);
  const totalLosses = Math.abs(losers.reduce((s, p) => s + p.pl, 0));
  insights.push({
    type: 'track-record',
    title: 'Track Record Stock Picking',
    winRate: winRate,
    winners: winners.length,
    losers: losers.length,
    totalTrades: withKnownPL.length,
    totalWins: totalWins,
    totalLosses: totalLosses,
    profitFactor: totalLosses > 0 ? totalWins / totalLosses : Infinity,
    topWin: winners.length > 0 ? winners.sort((a, b) => b.pl - a.pl)[0] : null,
    topLoss: losers.length > 0 ? losers.sort((a, b) => a.pl - b.pl)[0] : null,
  });

  // v596 — LES INSIGHTS SUIVENT LE PÉRIMÈTRE AFFICHÉ.
  // Avant : un seul jeu, servi tel quel à la vue Couple ET à la vue Amine, alors que ses répartitions
  // incluaient le compte IBKR de Nezha (v545) et que ses alertes (positions en perte, crypto, tech US)
  // ne regardaient que celui d'Amine. La vue Nezha ignorait son compte IBKR (MWRD, SXR8, VWCE, IBKR)
  // et sa carte géographique, encore à l'ancien format, s'affichait vide. Chaque périmètre déclare
  // désormais ses lignes, sa répartition, son cash et sa dette ; les mêmes règles s'y appliquent.
  const _trackRecord = insights[0];
  const _jpyDebtEUR = Math.abs(Math.min(0, toEUR(ibkr.cashJPY, 'JPY', fx)));
  const _partsDe = (geo) => {
    const tot = Object.values(geo).reduce((s2, v) => s2 + (isFinite(v) ? v : 0), 0);
    return Object.entries(geo).filter(([, v]) => isFinite(v) && v > 0)
      .map(([cle, v]) => ({ cle, pct: tot > 0 ? v / tot * 100 : 0, valEUR: v }))
      .sort((a, b) => b.pct - a.pct);
  };
  const _concentrationDe = (lignes) => {
    const l2 = lignes.filter((x) => x.valEUR > 0).sort((a, b) => b.valEUR - a.valEUR);
    const tot = l2.reduce((s2, x) => s2 + x.valEUR, 0);
    return {
      nbLignes: l2.length,
      top3: l2.slice(0, 3).map((x) => ({ label: x.label, pct: tot > 0 ? x.valEUR / tot * 100 : 0 })),
      top3Pct: tot > 0 ? l2.slice(0, 3).reduce((s2, x) => s2 + x.valEUR, 0) / tot * 100 : 0,
    };
  };
  const _ligneAcn = (val) => (val > 0 ? [{ label: 'Accenture (ACN)', valEUR: val }] : []);
  const _ligneSgtm = (val) => (val > 0 ? [{ label: 'SGTM', valEUR: val }] : []);
  const _nezhaSgtmShares = (portfolio.nezha.sgtm && portfolio.nezha.sgtm.shares) || 0;

  // Les trois périmètres. `historique` : track record, coûts et benchmark n'existent que pour le
  // compte d'Amine (seul à avoir des ventes, des frais et un historique de performance).
  const PERIMETRES = {
    couple: {
      positions: ibkrPositions.concat(_nzPos), geo: geoAllocation, sector: sectorAllocation,
      concentration, cash: _cashCourtier, dette: _detteMarge, nav: ibkrNAV + nezhaIbkrNAV,
      valEspp: amineEspp + nezhaEspp, valSgtm: amineSgtm + nezhaSgtm, jpyDebtEUR: _jpyDebtEUR,
      historique: true,
    },
    amine: {
      positions: ibkrPositions, geo: geoAllocationOwner.amine, sector: sectorAllocationOwner.amine,
      concentration: _concentrationDe([...ibkrPositions.map((p) => ({ label: p.label, valEUR: p.valEUR })),
        ..._ligneAcn(esppCurrentVal), ..._ligneSgtm(amineSgtm)]),
      cash: Math.max(0, ibkrCashEUR) + Math.max(0, _cashUSDeur) + Math.max(0, _cashAEDeur) + Math.max(0, _cashJPYeur) + esppCashEUR,
      dette: Math.min(0, ibkrCashEUR) + Math.min(0, _cashUSDeur) + Math.min(0, _cashAEDeur) + Math.min(0, _cashJPYeur),
      nav: ibkrNAV, valEspp: amineEspp, valSgtm: amineSgtm, jpyDebtEUR: _jpyDebtEUR, historique: true,
    },
    nezha: {
      positions: _nzPos, geo: geoAllocationOwner.nezha, sector: sectorAllocationOwner.nezha,
      concentration: _concentrationDe([..._nzPos.map((p) => ({ label: p.label, valEUR: p.valEUR })),
        ..._ligneAcn(nezhaEsppCurrentVal), ..._ligneSgtm(nezhaSgtm)]),
      cash: nezhaCashEUR + Math.max(0, nezhaIbkrCash), dette: Math.min(0, nezhaIbkrCash),
      nav: nezhaIbkrNAV, valEspp: nezhaEspp, valSgtm: nezhaSgtm, jpyDebtEUR: 0, historique: false,
    },
  };

  // Benchmarks. Le relevé manuel du 21/03/2026 était figé depuis 231 jours : la carte ne pouvait
  // plus rien classer. Les indices viennent désormais de Yahoo (api.js `fetchBenchmarks`, YTD en
  // euros, posés dans `market.benchmarks`) ; le relevé manuel ne sert plus que de repli, et le
  // verdict reste suspendu tant que les deux dates ne coïncident pas.
  const _benchLive = m.benchmarks && Array.isArray(m.benchmarks.items) && m.benchmarks.items.length
    ? m.benchmarks : null;
  const _ageJ = (iso) => (iso ? Math.floor((Date.now() - new Date(iso + 'T00:00:00').getTime()) / 86400000) : null);
  let benchmarks;
  if (_benchLive) {
    const age = _ageJ(_benchLive.asOf);
    benchmarks = {
      live: true, asOf: _benchLive.asOf, ageJours: age,
      // Week-end et jours fériés compris : au-delà de 5 jours, la série a manqué des séances.
      comparable: age != null && age <= 5,
      date: _benchLive.asOf.split('-').reverse().join('/'),
      ibkr: { twr: meta.twr || 0, ytdPct: ibkrYtdPct, label: 'Portefeuille IBKR' },
      total: { ytdPct: totalYtdPct, label: 'Portefeuille Total' },
      items: _benchLive.items.map((it) => ({ cle: it.cle, label: it.label, ytd: it.ytd, note: it.note })),
    };
  } else {
    const BENCH_AS_OF = '2026-03-21';
    benchmarks = {
      live: false, asOf: BENCH_AS_OF, ageJours: _ageJ(BENCH_AS_OF),
      comparable: _ageJ(BENCH_AS_OF) <= 31,
      date: '21 mars 2026',
      ibkr: { twr: meta.twr || 0, ytdPct: ibkrYtdPct, label: 'Portefeuille IBKR' },
      total: { ytdPct: totalYtdPct, label: 'Portefeuille Total' },
      items: [
        { cle: 'or', label: 'Or (XAU/USD)', ytd: 21.0, note: '$5 602/oz' },
        { cle: 'world', label: 'MSCI World (EUR)', ytd: 7.5, note: 'URTH +14.7% USD, -7.2% FX' },
        { cle: 'sp500', label: 'S&P 500 (USD)', ytd: -5.4, note: '6 506 pts' },
        { cle: 'cac40', label: 'CAC 40', ytd: -10.7, note: '7 666 pts' },
        { cle: 'btc', label: 'Bitcoin (USD)', ytd: -10.2, note: '~$70K' },
      ],
    };
  }
  const _orLive = _benchLive ? _benchLive.items.find((it) => it.cle === 'or') : null;

  // Échéances de dividendes (insight « WHT à éviter ») — même projection que le tableau.
  const _dividendesProches = (positions) => {
    const auj = new Date();
    const res = [];
    positions.forEach((pos) => {
      const cal = DIV_CALENDAR[pos.ticker];
      if (!cal || !(cal.dps > 0)) return;
      prochainesExDates(cal, auj).forEach((e) => {
        if (e.joursRestants <= 0 || e.joursRestants > 90) return;
        const whtRate = WHT_RATES[pos.whtCountry || pos.geo] || 0.30;   // v493 — pays de SOURCE
        const grossDivEUR = toEUR(pos.shares * e.dps, pos.currency, fx);
        res.push({
          ticker: pos.ticker, label: pos.label, exDate: e.iso, daysUntil: e.joursRestants, dps: e.dps,
          grossDivEUR, whtRate, whtCost: grossDivEUR * whtRate, currency: pos.currency,
          confirmed: e.confirmed, estimee: e.estimee, note: e.note,
        });
      });
    });
    return res.sort((a, b) => a.daysUntil - b.daysUntil);
  };

  function insightsPour(sc, cle) {
    const out = [];
    const pos = sc.positions;
    if (sc.historique) out.push(_trackRecord);

    // Nezha : la liste de ses lignes (compte IBKR + ESPP + SGTM) tient lieu de track record.
    if (cle === 'nezha') {
      const lignes = [
        ...pos.map((p) => ({ label: p.label, valEUR: p.valEUR, pl: p.unrealizedPL || 0, shares: p.shares })),
        ...(nezhaEsppCurrentVal > 0 ? [{ label: 'ESPP Accenture (ACN)', valEUR: nezhaEsppCurrentVal, pl: nezhaEsppUnrealizedPL, shares: nezhaEsppShares }] : []),
        ...(nezhaSgtm > 0 ? [{ label: 'SGTM (Maroc)', valEUR: nezhaSgtm,
          pl: nezhaSgtm - toEUR(_nezhaSgtmShares * (m.sgtmCostBasisMAD || 420), 'MAD', fx), shares: _nezhaSgtmShares }] : []),
      ].sort((a, b) => b.valEUR - a.valEUR);
      const totV = lignes.reduce((s2, h) => s2 + h.valEUR, 0);
      if (lignes.length) out.push({
        type: 'holdings', title: 'Portefeuille Actions de Nezha',
        positions: lignes.map((h) => ({ ...h, pct: totV > 0 ? h.valEUR / totV * 100 : 0 })),
        totalVal: totV, totalPL: lignes.reduce((s2, h) => s2 + h.pl, 0),
      });
    }

    // Concentration — une seule définition, sur les lignes listées du périmètre.
    out.push({ type: 'concentration', title: 'Concentration du Portefeuille',
      top3: sc.concentration.top3, top3Pct: sc.concentration.top3Pct, totalPositions: sc.concentration.nbLignes });

    // Positions en perte de plus de 10 %.
    const enPerte = pos.filter((p) => p.pctPL < -10).sort((a, b) => a.pctPL - b.pctPL);
    if (enPerte.length) out.push({
      type: 'underperformers', title: 'Positions en Souffrance (> -10%)',
      positions: enPerte.map((p) => ({ label: p.label, pctPL: p.pctPL, unrealizedPL: p.unrealizedPL, valEUR: p.valEUR })),
      totalLossEUR: enPerte.reduce((s2, p) => s2 + p.unrealizedPL, 0),
    });

    // Répartition géographique — toutes les zones présentes.
    const partsGeo = _partsDe(sc.geo);
    const totalGeo = partsGeo.reduce((s2, p2) => s2 + p2.valEUR, 0);
    const pctGeo = (k) => { const p2 = partsGeo.find((x) => x.cle === k); return p2 ? p2.pct : 0; };
    const francePct = pctGeo('france');
    out.push({ type: 'geo', title: 'Diversification Géographique', parts: partsGeo,
      totalPct: partsGeo.reduce((acc, p2) => acc + p2.pct, 0), francePct });

    if (sc.historique) {
      const commissions = Math.abs(meta.commissions || 0);
      out.push({ type: 'costs', title: 'Coûts & Efficience', commissions,
        commPct: totalPositionsVal > 0 ? commissions / totalPositionsVal * 100 : 0,
        dividends: meta.dividends || 0,
        divYield: totalPositionsVal > 0 ? ((meta.dividends || 0) / totalPositionsVal * 100) : 0 });
    }

    // Recommandations — toutes dérivées du périmètre.
    const recs = [];
    const positives = [];
    const alerts = [];
    if (sc.historique) {
      if (combinedRealizedPL > 0) positives.push('P/L réalisé cumulé +€' + Math.round(combinedRealizedPL).toLocaleString('fr-FR') + ' — historique rentable');
      if (winRate > 55) positives.push('Win rate de ' + winRate.toFixed(0) + '% — bon flair de sélection');
      if (totalWins > 0 && totalLosses > 0 && totalWins / totalLosses > 2) positives.push('Profit factor ' + (totalWins / totalLosses).toFixed(1) + 'x — les gains dominent largement les pertes');
    }
    const latent = pos.reduce((s2, p) => s2 + (p.unrealizedPL || 0), 0);
    if (latent > 0) positives.push('Plus-value latente des lignes IBKR +€' + Math.round(latent).toLocaleString('fr-FR'));
    const detracteurs = pos.filter((p) => p.unrealizedPL < -500).sort((a, b) => a.unrealizedPL - b.unrealizedPL);
    if (detracteurs.length) alerts.push('Principaux détracteurs : ' + detracteurs.slice(0, 3)
      .map((p) => p.label + ' (' + Math.round(p.unrealizedPL).toLocaleString('fr-FR') + '€)').join(', '));

    const europePct = francePct + pctGeo('germany') + pctGeo('europe');
    if (francePct > 40) {
      recs.push({ priority: 1, icon: '🌍', title: 'Réduire le biais France (' + francePct.toFixed(0) + '%)',
        detail: 'Allouer davantage en ETF World (IWDA/VWCE) pour capturer la croissance US/Asie. Cible : France < 30%.' });
    } else if (europePct > 60) {
      recs.push({ priority: 1, icon: '🌍', title: 'Diversifier hors Europe (' + europePct.toFixed(0) + '% Europe)',
        detail: 'Exposition Europe élevée. Renforcer l\'exposition US/Asie via ETFs internationaux.' });
    }
    if (pos.length > 12) {
      const costTotal = Math.abs(costsAllTime.commissionsEUR) + Math.abs(costsAllTime.fttEUR); // v340 — fttEUR négatif
      recs.push({ priority: 2, icon: '🎯', title: 'Trop de lignes IBKR (' + pos.length + ' positions)',
        detail: pos.length + ' positions génèrent des frais (€' + Math.round(costTotal).toLocaleString('fr-FR') + ' cumulés depuis l\'ouverture) et du suivi. Un cœur ETF (80%) + satellites stock picking (20%) serait plus simple.' });
    }
    if (enPerte.length > 2) {
      recs.push({ priority: 2, icon: '✂️', title: 'Positions à -10%+ (' + enPerte.length + ')',
        detail: '€' + Math.round(enPerte.reduce((s2, p) => s2 + Math.abs(p.unrealizedPL), 0)).toLocaleString('fr-FR') + ' de perte latente. Vérifier si la thèse tient toujours pour chacune.' });
    }
    if (!pos.some((p) => classeActif(p) === 'or')) {
      recs.push({ priority: 3, icon: '🥇', title: 'Zéro exposition Or',
        detail: 'Aucune ligne or dans ce portefeuille.' });
    }
    // Tech US en direct. Les ETF S&P 500 / Monde en contiennent déjà ; le titre le précise.
    const techUSTickers = ['AAPL', 'MSFT', 'GOOGL', 'GOOG', 'AMZN', 'NVDA', 'META', 'TSLA', 'QQQ', 'QQQM', 'VGT'];
    const techUSPct = totalGeo > 0 ? pos.filter((p) => techUSTickers.includes(p.ticker)).reduce((s2, p) => s2 + p.valEUR, 0) / totalGeo * 100 : 0;
    if (sc.historique && techUSPct < 5) {
      recs.push({ priority: 3, icon: '💻', title: 'Peu de tech US en direct' + (techUSPct > 0 ? ' (' + techUSPct.toFixed(0) + '%)' : ''),
        detail: 'Hors ETF : les GAFAM détenus en direct pèsent ' + techUSPct.toFixed(0) + ' % du portefeuille.' });
    }
    // « Cash » = soldes créditeurs du périmètre ; la dette de marge est un fait distinct.
    const cashPct = sc.nav > 0 ? sc.cash / sc.nav * 100 : 0;
    const dettePct = sc.nav > 0 ? Math.abs(sc.dette) / sc.nav * 100 : 0;
    if (cashPct > 15) {
      recs.push({ priority: 1, icon: '💰', title: 'Cash élevé (' + cashPct.toFixed(0) + '% du compte)',
        detail: '€' + Math.round(sc.cash).toLocaleString('fr-FR') + ' non investis au courtier.' });
    }
    if (sc.jpyDebtEUR > 5000) {
      recs.push({ priority: 2, icon: '💴', title: 'Risque carry trade JPY (€' + Math.round(sc.jpyDebtEUR).toLocaleString('fr-FR') + ')',
        detail: 'Si le yen se renforce (flight-to-safety), la dette en EUR augmente. Surveiller la BoJ.' });
    }
    const estCrypto = (p) => p.sector === 'crypto' || p.ticker === 'IBIT' || p.ticker === 'ETHA';
    const cryptoVal = pos.filter(estCrypto).reduce((s2, p) => s2 + p.valEUR, 0);
    const cryptoPct = totalGeo > 0 ? cryptoVal / totalGeo * 100 : 0;
    if (cryptoPct > 15) {
      recs.push({ priority: 1, icon: '⚡', title: 'Crypto > 15% du portefeuille (' + cryptoPct.toFixed(0) + '%)',
        detail: 'Volatilité extrême. Considérer un rééquilibrage pour limiter le risque crypto à 5-10%.' });
    }
    const secteurs = Object.entries(sc.sector).sort((a, b) => b[1] - a[1]);
    const totSect = secteurs.reduce((s2, [, v]) => s2 + v, 0);
    if (secteurs.length && totSect > 0 && secteurs[0][1] / totSect * 100 > 35) {
      recs.push({ priority: 2, icon: '📊', title: 'Concentration sectorielle : ' + secteurs[0][0] + ' (' + (secteurs[0][1] / totSect * 100).toFixed(0) + '%)',
        detail: 'Plus d\'un tiers du portefeuille est dans un seul secteur.' });
    }
    recs.sort((a, b) => a.priority - b.priority);
    out.push({
      type: 'recommendation', title: 'Recommandations Stratégiques',
      twr: meta.twr || 0, historique: sc.historique,
      combinedRealizedPL, combinedUnrealizedPL, totalDeposits,
      francePct, usPct: pctGeo('us'), europePct, currentLosersCount: enPerte.length,
      winRate: sc.historique ? winRate : null,
      profitFactor: sc.historique ? (totalLosses > 0 ? totalWins / totalLosses : Infinity) : null,
      nbPositions: sc.concentration.nbLignes, nbPositionsIbkr: pos.length,
      cashPct, cashCourtier: sc.cash, dettePct, detteMarge: sc.dette, cryptoPct, partsGeo,
      divYield: totalPositionsVal > 0 ? ((meta.dividends || 0) / totalPositionsVal * 100) : 0,
      positives, alerts, recommendations: recs,
    });

    if (sc.historique) out.push({ type: 'benchmark', title: 'Performance vs Benchmarks (YTD ' + new Date().getFullYear() + ')', benchmarks });

    // Risques macro — mêmes règles, poids du périmètre.
    const macro = [];
    const baseSect = totSect || 1;
    const pctIndus = (sc.sector.industrials || 0) / baseSect * 100;
    const nomsIndus = pos.filter((p) => p.sector === 'industrials').sort((a, b) => b.valEUR - a.valEUR)
      .map((p) => String(p.label || p.ticker).split(' (')[0]);
    if (sc.valSgtm > 0) nomsIndus.push('SGTM');
    if (pctIndus > 0) macro.push({
      severity: pctIndus > 35 ? 'high' : pctIndus > 20 ? 'medium' : 'low',
      label: 'Valeurs industrielles',
      detail: 'Elles pèsent ' + pctIndus.toFixed(0) + ' % de l’allocation actions (' + nomsIndus.join(', ')
        + ') et réagissent ensemble au cycle et au prix de l’énergie.',
    });
    const valUSD = pos.filter((p) => p.currency === 'USD').reduce((s2, p) => s2 + p.valEUR, 0) + sc.valEspp;
    const pctUSD = valUSD / baseSect * 100;
    if (pctUSD > 0) macro.push({
      severity: pctUSD > 35 ? 'high' : 'medium', label: 'Volatilité EUR/USD',
      detail: 'Positions cotées en dollars (ESPP compris) = ' + pctUSD.toFixed(0) + ' % de l’allocation actions. '
        + 'Un euro qui se renforce fait baisser leur valeur en EUR, cours inchangés. Les ETF cotés en euros '
        + '(S&P 500, Monde) portent aussi un risque dollar, non compté ici.',
    });
    if (cryptoVal > 0) {
      const cryptoPL = pos.filter(estCrypto).reduce((s2, p) => s2 + p.unrealizedPL, 0);
      macro.push({
        severity: cryptoPct > 20 ? 'high' : 'medium', label: 'Exposition Crypto',
        detail: 'La crypto pèse ' + cryptoPct.toFixed(0) + ' % de l’allocation actions, avec '
          + (cryptoPL >= 0 ? 'une plus-value latente de ' : 'une perte latente de ')
          + '€' + Math.abs(Math.round(cryptoPL)).toLocaleString('fr-FR') + '. Classe la plus volatile du portefeuille.',
      });
    }
    if (sc.jpyDebtEUR > 0) {
      const yens = Math.abs(ibkr.cashJPY);
      macro.push({
        severity: sc.jpyDebtEUR > 100000 ? 'high' : sc.jpyDebtEUR > 5000 ? 'medium' : 'low',
        label: 'Dette de marge en yens (¥' + (yens / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' M)',
        detail: 'Emprunt JPY = €' + Math.round(sc.jpyDebtEUR).toLocaleString('fr-FR') + '. Si le yen se renforce (flight-to-safety), la dette en EUR augmente.',
      });
    }
    macro.push({
      severity: 'low', label: 'Zéro exposition Or',
      detail: (_orLive && _orLive.ytd != null
        ? 'L’or a fait ' + (_orLive.ytd >= 0 ? '+' : '') + _orLive.ytd.toFixed(1) + ' % en euros depuis le 1er janvier. '
        : '') + 'Aucune ligne or dans ce portefeuille.',
    });
    out.push({ type: 'macro-risks', title: 'Risques Macroéconomiques', risks: macro });

    const proches = _dividendesProches(pos);
    if (proches.length) out.push({
      type: 'dividend-wht', title: 'Calendrier Dividendes — WHT à éviter',
      upcoming: proches, totalWHTAtRisk: proches.reduce((s2, d) => s2 + d.whtCost, 0),
    });
    return out;
  }
  insights.length = 0;
  insightsPour(PERIMETRES.couple, 'couple').forEach((x) => insights.push(x));
  const insightsOwner = { amine: insightsPour(PERIMETRES.amine, 'amine'), nezha: insightsPour(PERIMETRES.nezha, 'nezha') };

  // ── Structure canonique du compte-titres (v528) ──────────────────────────────────────────
  // POURQUOI. La page Actions produisait ses chiffres en six endroits indépendants : le
  // compteur de positions comptait l'IBKR seul (12) devant un tableau de 14 lignes ; la
  // concentration « top 3 » était calculée deux fois sur deux périmètres (48 % sur l'IBKR
  // seul, 42 % sur l'ensemble) ; le P&L latent était rapporté tantôt au capital déployé
  // (−4,5 %) tantôt au coût des titres détenus (−3,5 %) ; la ligne Accenture additionnait
  // 207 titres et le cash du compte parce que le P&L ESPP mêlait les deux ; et le cash
  // courtier tombait à « 0 % » parce que la dette JPY de marge le ramenait sous zéro.
  //
  // Un seul bloc décrit désormais le compte, et tous les consommateurs le lisent. Aucun
  // montant ne change : c'est une DÉCOMPOSITION, pas un recalcul. L'identité
  //     titres + cash courtier − dette = NAV     et     titres − coût des titres = latent
  // est vérifiée plus bas et affichée en pied de tableau.
  // Titres au prix de marché, cash exclu.
  const _valTitres = totalPositionsVal + esppCurrentVal + nezhaEsppCurrentVal + _sgtmVal + nezhaIbkrTitres;
  // Coût des titres DÉTENUS. Pour l'ESPP, le cash au compte est une fraction des cotisations
  // qui n'a pas été investie : le coût des parts vaut donc les cotisations moins ce cash.
  // C'est une identité comptable, et elle laisse le P&L ESPP total inchangé —
  //   (parts + cash) − cotisations  =  parts − (cotisations − cash).
  const _coutEsppParts = esppCostBasisEUR - esppCashEUR;
  const _coutEsppPartsNezha = nezhaEsppCostBasisEUR - nezhaCashEUR;
  const _coutTitres = totalCostBasis + _coutEsppParts + _coutEsppPartsNezha + sgtmCostEUR_hist + nezhaIbkrCout;
  const _latentTitres = _valTitres - _coutTitres;

  const reconciliation = {
    valTitres: _valTitres,
    cashCourtier: _cashCourtier,
    cashIbkr: Math.max(0, ibkrCashEUR) + Math.max(0, _cashUSDeur) + Math.max(0, _cashAEDeur) + Math.max(0, _cashJPYeur),
    // Détail par devise : le graphe reconstruit le cash à partir des flux ENREGISTRÉS
    // (versements et opérations en EUR/USD/JPY) et ne peut donc pas voir le solde AED, né
    // de conversions internes au compte. Publier la composante permet de chiffrer le pont
    // plutôt que de laisser un écart sans nom.
    cashEUR: ibkrCashEUR, cashUSDeur: _cashUSDeur, cashAEDeur: _cashAEDeur, cashJPYeur: _cashJPYeur,
    esppCashTotal: esppCashEUR + nezhaCashEUR,
    // v545 — cash du compte IBKR PROPRE de Nezha : une composante à part entière du cash courtier.
    // Le graphe reconstitue le seul compte d'Amine ; cette part est donc, elle aussi, hors pont.
    cashIbkrNezha: nezhaIbkrCash,
    detteMarge: _detteMarge,          // ≤ 0 (marge JPY)
    nav: _valTitres + _cashCourtier + _detteMarge,
    coutTitres: _coutTitres,
    coutEsppParts: _coutEsppParts,
    esppCash: esppCashEUR + nezhaCashEUR,
    capitalDeploye: totalDeposits,
    plRealise: combinedRealizedPL,
    plLatent: _latentTitres,
    // Dénominateur CANONIQUE du P&L latent en pourcentage : le coût des titres encore
    // détenus. Le rapporter au capital déployé mélangeait les positions vendues au
    // dénominateur et le latent des seules positions vivantes au numérateur.
    plLatentPct: _coutTitres > 0 ? _latentTitres / _coutTitres * 100 : 0,
  };
  // Ligne du tableau des positions clôturées, pour un compte fermé (DEGIRO, PEA) — agrégée par titre.
  const versLigneClose = (t) => {
    const cost = t.costEUR || 0;
    const proceeds = t.proceedsEUR || 0;
    // Use t.pl directly (already set from degiroPerTickerPL in byTickerSource enrichment)
    // Use !== undefined to preserve pl=0 (some positions like INFY 2020 have zero P/L)
    const pl = (typeof t.pl === 'number') ? t.pl : (cost > 0 ? (proceeds - cost) : 0);
    // hasCost: true if we have buy cost data OR report-based P/L (can show meaningful numbers)
    const hasCost = cost > 0 || t._hasReportPL;
    return {
      ticker: t.ticker, label: t.label, pl, hasCost, _hasReportPL: t._hasReportPL,
      costEUR: cost, proceedsEUR: proceeds,
      _allTrades: t._allTrades || [], _ifHeldPriceEUR: t._ifHeldPriceEUR, _ifHeldValueEUR: t._ifHeldValueEUR, _ifHeldPL: t._ifHeldPL, _staticPrice: t._staticPrice, _radiee: t._radiee,
    };
  };

  return {
    ibkrPositions,
    // v545 — compte IBKR PROPRE de Nezha (tenu à part des agrégats du compte d'Amine)
    nezhaIbkrPositions: _nzPos,
    nezhaIbkrTitres,
    nezhaIbkrCash,
    nezhaIbkrNAV,
    nezhaIbkrLatent,
    ibkrNAV,
    ibkrCashEUR, ibkrCashUSD, ibkrCashJPY, ibkrCashTotal, ibkrCoutsMarge, expositionYen,
    ibkrCashAED,
    wioSavingsEUR: toEUR(portfolio.amine.uae.wioSavings || 0, 'AED', fx),
    reconciliation, concentration,
    totalPositionsVal, totalCostBasis, totalUnrealizedPL, totalFxPL, totalStockPL,
    // ESPP detail
    esppVal: amineEspp,
    esppShares: espp.shares,
    esppPrice: m.acnPriceUSD,
    esppCostBasisEUR, esppCurrentVal, esppUnrealizedPL,
    esppCashEUR,
    // Nezha ESPP
    nezhaEsppVal: nezhaEsppCurrentVal,
    nezhaEsppShares: nezhaEsppShares,
    nezhaEsppCostBasisEUR: nezhaEsppCostBasisEUR,
    nezhaEsppCurrentVal: nezhaEsppCurrentVal,
    nezhaEsppUnrealizedPL: nezhaEsppUnrealizedPL,
    nezhaEsppCashEUR: nezhaCashEUR,
    // SGTM
    sgtmAmineVal: amineSgtm,
    sgtmNezhaVal: nezhaSgtm,
    sgtmTotal: amineSgtm + nezhaSgtm,
    sgtmAmineShares: portfolio.amine.sgtm.shares,
    sgtmNezhaShares: portfolio.nezha.sgtm.shares,
    sgtmPriceMAD: m.sgtmPriceMAD,
    sgtmPreviousClose: m.sgtmPreviousClose || null, // v404 — clôture de la séance précédente (colonne Daily)
    sgtmCostBasisEUR: m.sgtmCostBasisMAD ? sgtmCostEUR_hist : null,
    sgtmFxPL,
    // ACN reference prices for period change columns
    acnPreviousClose: m.acnPreviousClose || null,
    acnMtdOpen: m.acnMtdOpen || null,
    acnYtdOpen: m.acnYtdOpen || null,
    acnOneMonthAgo: m.acnOneMonthAgo || null,
    // Live flags for UI indicators
    _acnLive: !!m._acnLive,
    _sgtmLive: !!m._sgtmLive,
    _sgtmSource: m._sgtmSource || null,
    _sgtmLastUpdate: m._sgtmLastUpdate || null, // ISO UTC string pour tooltip badge DATED
    // Totals
    totalStocks,
    totalCurrentValue,
    // IBKR metrics — twr is static fallback, overridden by chart data at render time
    twr: meta.twr || 0, // NOTE: overridden by window._chartKPIData?.twr in render.js
    realizedPL: ibkrRealizedPL,
    // ALL costs computed dynamically from trade/cost data — ZERO hardcoded values
    dividends: costsAllTime.dividendsEUR,
    dividendsYTD: costsYtd.dividendsEUR,
    commissions: costsAllTime.commissionsEUR,
    commissionsYTD: costsYtd.commissionsEUR,
    fttAllTime: costsAllTime.fttEUR,
    fttYTD: costsYtd.fttEUR,
    interestAllTime: costsAllTime.interestEUR,
    interestYTD: costsYtd.interestEUR,
    whtAllTime: costsAllTime.whtEUR,   // v340 — retenue à la source cumulée
    whtYTD: costsYtd.whtEUR,           // v340 — retenue à la source YTD (corrige "WHT toujours 0")
    ibkrDepositsTotal: ibkrDepositsTotal,
    esppDeposits: esppDeposits,
    esppDepositsAmine, esppDepositsNezha,              // v569
    acnCourtierAmine: courtierACN(portfolio, 'amine'), // v569 — 'IBKR' | 'UBS'
    acnCourtierNezha: courtierACN(portfolio, 'nezha'),
    sgtmDepositsEUR: sgtmDepositsEUR,
    // v280 (BUG-014): Degiro net déployé (peut être négatif si compte clôturé à profit)
    degiroDepositsNet: degiroDepositsNet,
    degiroDepositsGross: degiroDepositsGross,
    degiroWithdrawals: degiroWithdrawals,
    sgtmUnrealizedPL: sgtmUnrealizedPL,
    closedPositions: ibkrOnlyClosed,
    allClosedPositions: allClosed,
    trades: allTradesUnified,
    depositHistory: depositHistory,
    // Degiro — aggregated by ticker (pre-split + post-split merged)
    degiroClosedPositions: degiroOnlyClosed.map(versLigneClose),
    peaClosedPositions: peaOnlyClosed.map(versLigneClose),
    degiroRealizedPL,
    // v585 — PEA Boursorama, et les deux comptes clos ensemble (portée « Degiro + PEA » du graphe)
    peaRealizedPL,
    peaDepositsNet,
    comptesClosRealizedPL: degiroRealizedPL + peaRealizedPL,
    comptesClosDepositsNet: degiroDepositsNet + peaDepositsNet,
    // Cross-platform
    combinedRealizedPL,
    combinedUnrealizedPL,
    totalDeposits,
    geoAllocation,
    sectorAllocation,
    geoAllocationOwner,    // v378 — { amine:{...}, nezha:{...} } pour le toggle owner (donut géo)
    sectorAllocationOwner, // v378 — idem (donut secteur)
    assetClassAllocation,      // v614 — { or, actions, etf, crypto } en EUR (donut classe d'actifs)
    assetClassAllocationOwner, // v614 — idem par propriétaire
    insights,
    insightsOwner,         // v380 — { amine:[...], nezha:[...] } insights dédiés par propriétaire
    // ═══════════════════════════════════════════════════════════════════
    // UNIFIED PERIOD P&L — même fonction pour les 5 KPIs
    // fullPeriodPL(field, acnRef, closedPL, costs, opts) produit {total, breakdown, costs}
    // SGTM : inclus dans le total SEULEMENT pour 1Y (période contient IPO déc 2025)
    //         Pour YTD/MTD/1M, SGTM est affiché dans le breakdown mais PAS dans le total
    //         car on n'a pas de prix de référence SGTM pour ces périodes
    // ═══════════════════════════════════════════════════════════════════
    periodPL: (() => {
      function sumField(field) { return ibkrPositions.reduce((s, p) => s + (p[field] || 0), 0); }
      function hasField(field) { return ibkrPositions.some(p => p[field] !== null && p[field] !== undefined); }

      // ESPP period P&L (ACN price change × shares)
      // v408 — `prevFxUSD` (optionnel, daily uniquement) : valorise la borne de DÉBUT au taux
      // de la veille ⇒ l'effet de change sur l'ESPP entre dans le P&L Daily, comme dans le
      // graphe. Non fourni (MTD/YTD/1M/1Y, dont les prix de réf sont figés) ⇒ taux courant.
      function esppPeriodPL(refPrice, prevFxUSD) {
        if (!refPrice || refPrice <= 0) return 0;
        return esppCurrentVal - (espp.shares * refPrice / (prevFxUSD > 0 ? prevFxUSD : (fx.USD || 1)));
      }
      function nezhaEsppPeriodPL(refPrice, prevFxUSD) {
        if (!refPrice || refPrice <= 0 || nezhaEsppShares <= 0) return 0;
        return nezhaEsppCurrentVal - (nezhaEsppShares * refPrice / (prevFxUSD > 0 ? prevFxUSD : (fx.USD || 1)));
      }

      const sgtmShares = (portfolio.amine.sgtm?.shares || 0) + (portfolio.nezha.sgtm?.shares || 0);

      // v404 — P&L Daily SGTM : variation de la dernière séance de Casablanca.
      // `m.sgtmPreviousClose` est posé par app.js depuis l'avant-dernière entrée de
      // l'historique quotidien (pipeline scraper v330+). Avant v404 le daily EXCLUAIT SGTM
      // (« pas de données intraday Casablanca » — hypothèse devenue fausse), alors que la
      // carte KPI issue du graphe l'incluait ⇒ divergence carte/détail croissante avec les
      // positions marocaines. Sans référence de veille ⇒ null ⇒ comportement d'avant conservé.
      // v408 — borne de début valorisée au MAD de la veille (market.prevFX) ⇒ l'effet de change
      // marocain entre dans le daily, comme dans le graphe. Repli = taux courant (effet nul).
      const _prevMad = (m.prevFX && m.prevFX.MAD > 0) ? m.prevFX.MAD : (fx.MAD || 1);
      const sgtmDailyPL = (m.sgtmPreviousClose > 0 && sgtmShares > 0 && m.sgtmPriceMAD > 0)
        ? (toEUR(sgtmShares * m.sgtmPriceMAD, 'MAD', fx) - (sgtmShares * m.sgtmPreviousClose / _prevMad))
        : null;

      // IBKR cash FX P&L (daily) — v368 (BUG-073), même racine que prevFxRate ci-dessus :
      // FX_STATIC (31/03/2026) n'est PAS la clôture FX de la veille. Sur le short JPY, ça
      // affichait des mois de dérive EUR/JPY (183.15 statique vs live) comme « Impact FX
      // cash » d'UNE séance, dans le pied du détail Daily (render.js ~2768).
      // Faute de FX datée côté engine, on valorise les deux bornes au taux courant ⇒ effet
      // FX daily = 0 (non calculable) plutôt qu'un chiffre faux de plusieurs milliers.
      // Même TODO : exposer la clôture FX de la veille pour un effet FX daily réel.
      // v408 — clôtures FX datées de la veille (cf. market.prevFX) : l'effet de change sur le
      // cash IBKR (dont le short JPY) est enfin calculable pour UNE séance. Repli = taux courant
      // (effet nul), jamais FX_STATIC.
      const jpyPrevFx = (m.prevFX && m.prevFX.JPY > 0) ? m.prevFX.JPY : fx.JPY;
      const usdPrevFx = (m.prevFX && m.prevFX.USD > 0) ? m.prevFX.USD : fx.USD;
      const cashFxPL = (toEUR(ibkr.cashJPY, 'JPY', fx) - ibkr.cashJPY / jpyPrevFx)
                      + (toEUR(ibkr.cashUSD, 'USD', fx) - ibkr.cashUSD / usdPrevFx);

      // ── Unified fullPeriodPL ──
      // opts.sgtmInTotal: true to add SGTM to the P&L total (only when we have a ref price)
      // opts.sgtmInBreakdown: true to show SGTM in breakdown (always for periods > daily)
      function fullPeriodPL(field, acnRefPrice, closedData, periodCosts, opts) {
        opts = opts || {};
        const closedPL = closedData.total;
        const closedItems = closedData.items;
        // 1. IBKR open positions (compte d'Amine + compte propre de Nezha, v545)
        const ibkrPL = sumField(field) + _nzPos.reduce((s2, p) => s2 + (p[field] || 0), 0);
        // 2. ESPP (Amine + Nezha)
        const esppPL = esppPeriodPL(acnRefPrice, opts.prevFxUSD) + nezhaEsppPeriodPL(acnRefPrice, opts.prevFxUSD);
        // 3. SGTM — daily : variation de séance (opts.sgtmPeriodPL) ; autres périodes : plus-value
        //    latente totale, comptée dans le total seulement si on a un prix de référence de période.
        const sgtmPL = opts.sgtmPeriodPL != null ? opts.sgtmPeriodPL : (opts.sgtmInTotal ? sgtmUnrealizedPL : 0);
        // 4. Degiro
        const degPL = opts.degiroPL || 0;
        // 5. Cash FX effect (daily only)
        const cfxPL = opts.cashFxPL || 0;

        const total = ibkrPL + esppPL + sgtmPL + closedPL + degPL + cfxPL;

        // ── Build breakdown items ──
        const items = [];
        ibkrPositions.forEach(p => {
          if (p[field] != null) items.push({ label: p.label, ticker: p.ticker, pl: p[field], valEUR: p.valEUR });
        });
        // v545 — lignes du compte IBKR de Nezha, marquées `owner` pour la portée par propriétaire
        _nzPos.forEach(p => {
          if (p[field] != null) items.push({ label: p.label + ' — Nezha', ticker: p.ticker, owner: 'Nezha', pl: p[field], valEUR: p.valEUR });
        });
        if (esppPL !== 0) items.push({ label: 'Accenture (ACN)', ticker: 'ACN', pl: esppPL, valEUR: esppCurrentVal + nezhaEsppCurrentVal });
        // SGTM in breakdown (greyed out if not in total)
        // v404 — sur le daily, la ligne affichée est la variation de séance et elle EST dans le
        // total (pas d'astérisque) ; sur les autres périodes, la PV latente, grisée si hors total.
        const sgtmShown = opts.sgtmPeriodPL != null ? opts.sgtmPeriodPL : sgtmUnrealizedPL;
        const sgtmCounted = opts.sgtmPeriodPL != null || !!opts.sgtmInTotal;
        if ((opts.sgtmInBreakdown || opts.sgtmPeriodPL != null) && sgtmShown !== 0) {
          items.push({
            label: 'SGTM (x' + sgtmShares + ')' + (sgtmCounted ? '' : ' *'),
            ticker: 'SGTM', pl: sgtmShown, valEUR: amineSgtm + nezhaSgtm,
            _notInTotal: !sgtmCounted,
          });
        }
        if (closedPL !== 0) {
          items.push({ label: 'P/L Réalisé (fermées)', ticker: '_CLOSED_IBKR', pl: closedPL, _isCost: true, _detail: closedItems });
        }
        if (opts.degiroItems) opts.degiroItems.forEach(i => items.push(i));

        // ── Cost items (FTT, commissions, interest, dividends) ──
        // Included in breakdown for display, NOT in total (costs are separate from position P&L)
        // Each item carries _detail array for expandable per-trade/per-month detail
        // v413 — `_isCost` ne suffisait PAS à dire « hors total » : la ligne « P/L Réalisé
        // (fermées) » le porte aussi alors qu'elle EST comptée. Les vrais coûts (affichés
        // pour information, hors total) sont donc marqués explicitement `_notInTotal`, comme
        // SGTM. Un consommateur peut ainsi recalculer le total = Σ(lignes sans _notInTotal)
        // et retrouver exactement le total du moteur (au cashFxPL près, qui n'a pas de ligne).
        if (periodCosts) {
          if (periodCosts.interestEUR && Math.abs(periodCosts.interestEUR) >= 1) {
            items.push({ label: 'Intérêts marge', ticker: '_INTEREST', pl: periodCosts.interestEUR, _isCost: true, _notInTotal: true, _detail: periodCosts.interestItems });
          }
          if (periodCosts.fttEUR && Math.abs(periodCosts.fttEUR) >= 1) {
            items.push({ label: 'Taxe transactions (FTT)', ticker: '_FTT', pl: periodCosts.fttEUR, _isCost: true, _notInTotal: true, _detail: periodCosts.fttItems });
          }
          if (periodCosts.commissionsEUR && Math.abs(periodCosts.commissionsEUR) >= 1) {
            items.push({ label: 'Commissions IBKR', ticker: '_COMM', pl: periodCosts.commissionsEUR, _isCost: true, _notInTotal: true, _detail: periodCosts.commissionsItems });
          }
          if (periodCosts.dividendsEUR && Math.abs(periodCosts.dividendsEUR) >= 1) {
            const divDetail = [...(periodCosts.ibkrDivItems || []), ...(periodCosts.acnDivItems || []), ...(periodCosts.degiroDivItems || [])].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
            items.push({ label: 'Dividendes nets', ticker: '_DIV', pl: periodCosts.dividendsEUR, _isCost: true, _notInTotal: true, _detail: divDetail });
          }
        }

        items.sort((a, b) => a.pl - b.pl);
        // v368 — une référence de prix périmée ⇒ hasData=false ⇒ l'UI affiche « -- »
        // plutôt qu'un P&L calculé contre un prix de la mauvaise date.
        return { total, hasData: hasField(field) && !opts.refStale, breakdown: items, cashFxPL: cfxPL, costs: periodCosts };
      }

      // ── Apply unified function to all 5 periods ──
      // SGTM logic:
      //   - Daily: no SGTM (too short, no Casablanca intraday data)
      //   - MTD/1M/YTD: SGTM in breakdown ONLY (no period-start ref price available)
      //   - 1Y: SGTM in total + breakdown (IPO was Dec 2025, within 1Y window)
      return {
        daily:    fullPeriodPL('dailyPL',    (sessionOuverteAujourdhui(m.acnLastTradeTs, m.acnExchangeTz) ? m.acnPreviousClose : null), closedDaily,    costsDaily,    { cashFxPL: cashFxPL, sgtmPeriodPL: sgtmDailyPL, prevFxUSD: (m.prevFX && m.prevFX.USD) || 0 }), // previousClose = live API, jamais périmé ; SGTM = variation de séance (v404) ; FX daté de la veille (v408)
        mtd:      fullPeriodPL('mtdPL',      m.acnMtdOpen,       closedMtd,      costsMtd,      { sgtmInBreakdown: true, refStale: refStale.mtd }),
        ytd:      fullPeriodPL('ytdPL',      m.acnYtdOpen,       closedYtd,      costsYtd,      { sgtmInBreakdown: true, refStale: refStale.ytd }),
        oneMonth: fullPeriodPL('oneMonthPL',  m.acnOneMonthAgo,   closedOneMonth, costsOneMonth, { sgtmInBreakdown: true, refStale: refStale.oneMonth }),
        oneYear:  fullPeriodPL('oneYearPL',  m.acnOneYearAgo,    closedOneYear,  costsOneYear,  {
          refStale: refStale.oneYear,
          sgtmInTotal: true,
          sgtmInBreakdown: true,
          degiroPL: degiro1Y.total,
          degiroItems: degiro1Y.items,
        }),
      };
    })(),
  };
}

/**
 * Compute cash view: cash holdings, yields, and inflation impact
 *
 * Aggregates multi-currency cash positions with their effective yields:
 *   - IBKR (EUR, USD, JPY): multi-tier yield structure, JPY margin interest, FX gains
 *   - UAE cash (Mashreq, WIO): AED accounts with LIBOR-linked yields
 *   - Revolut EUR: fixed yield
 *   - Morocco cash (Attijari, NABD): MAD accounts with fixed yields
 *
 * Computes:
 *   - Total cash (consolidated in EUR)
 *   - Monthly interest accrued (by cash account)
 *   - Annual interest forecast
 *   - Inflation impact: monthly purchasing power loss (inflation_rate / 12)
 *   - Real yield: cash yield - inflation rate
 *   - FX daily variance (for multi-currency positions)
 *
 * Special handling:
 *   - IBKR: effective yield accounts for 10K EUR/USD threshold (no interest below)
 *   - IBKR JPY: negative balance (margin loan) incurs borrowing cost (tiered rates)
 *   - Inflation: monthly rate = annual_rate / 12, compounded
 *
 * @param {Object} portfolio - Portfolio data with cash holdings
 * @param {Object} fx - Current FX rates
 * @returns {Object} { cashTotal, accounts: [...], monthlyInterest, annualInterest,
 *                     inflationMonthly, realYield, fxDailyDetail, ... }
 */
function computeCashView(portfolio, fx) {
  const p = portfolio;

  // ── IBKR Rendement effectif ──────────────────────────────
  // EUR/USD : IBKR ne paie 0% sur les premiers 10K€/10K$
  // → on calcule le yield effectif = nominal × (solde-10K)/solde
  // Source : interactivebrokers.com/en/accounts/fees/pricing-interest-rates.php
  function ibkrEffectiveYield(native, nominalRate, threshold) {
    if (native <= threshold) return 0;
    return nominalRate * (native - threshold) / native;
  }

  // ── IBKR JPY Emprunt (margin) — taux par tranche ──────
  // v573 : tranches dans IBKR_CONFIG.marge.JPY (taux vérifiés le 31/10/2026), calcul
  // partagé avec le tableau Cash IBKR via tauxMargeIBKR().
  function ibkrJPYBorrowCost(absJPY) {
    return absJPY > 0 ? -tauxMargeIBKR(absJPY, 'JPY') : 0;
  }

  const accounts = [
    { label: 'Mashreq NEO+', native: p.amine.uae.mashreq, currency: 'AED', yield: CASH_YIELDS.mashreq, owner: 'Amine' },
    { label: 'Wio Savings', native: p.amine.uae.wioSavings, currency: 'AED', yield: CASH_YIELDS.wioSavings, owner: 'Amine' },
    { label: 'Wio Current', native: p.amine.uae.wioCurrent, currency: 'AED', yield: CASH_YIELDS.wioCurrent, owner: 'Amine' },
    { label: 'Wio Business (Bairok)', native: p.amine.uae.wioBusiness || 0, currency: 'AED', yield: 0, owner: 'Amine', entreprise: 'Bairok' },
    // v554 — carte Wio Credit : solde dû, en négatif. Ce n'est PAS une ligne `isDebt` : celles-ci
    // (marge IBKR JPY) sont exclues du total cash parce qu'elles financent des titres. Un solde de
    // carte, lui, se règle sur la trésorerie — il se retranche du cash, comme un découvert.
    { label: 'Wio Credit (carte)', native: -wioCreditDuAED(p), currency: 'AED', yield: 0, owner: 'Amine' },
    // v589 — solde reconstruit tant qu'un crédit constaté n'a pas été revu sur un relevé (libellé = id stable)
    (() => { const ib = soldeIbanqBairok(p); return { label: 'iBanq (Bairok)', native: ib.montant, currency: 'EUR', yield: 0, owner: 'Amine', entreprise: 'Bairok',
      ...(ib.reconstruit ? { reconstruit: true, soldeObserve: ib.observe, soldeObserveLe: ib.observeLe, creditsARapprocher: ib.credits } : {}) }; })(),
    // v616 — iBanq 2.0 keeps an AED sub-account next to the EUR one (balances carried over on 24/11/2026).
    { label: 'iBanq AED (Bairok)', native: p.amine.uae.ibanqBairokAED || 0, currency: 'AED', yield: 0, owner: 'Amine', entreprise: 'Bairok' },
    { label: 'Wise (Bridgevale)', native: p.amine.uae.bridgevaleWise || 0, currency: 'EUR', yield: 0, owner: 'Amine', entreprise: 'Bridgevale' },  // v484
    { label: 'Revolut EUR', native: p.amine.uae.revolutEUR, currency: 'EUR', yield: CASH_YIELDS.revolutEUR, owner: 'Amine' },
    { label: 'Banque Populaire', native: p.amine.uae.banquePopulaire || 0, currency: 'EUR', yield: CASH_YIELDS.banquePopulaire || 0, owner: 'Amine' },
    { label: 'Binance USDT', native: p.amine.uae.binanceUSDT || 0, currency: 'USD', yield: CASH_YIELDS.binanceUSDT || 0, owner: 'Amine' },
    { label: 'Attijariwafa', native: p.amine.maroc.attijari, currency: 'MAD', yield: CASH_YIELDS.attijari, owner: 'Amine' },
    { label: 'Nabd (ex-SOGE)', native: p.amine.maroc.nabd, currency: 'MAD', yield: CASH_YIELDS.nabd, owner: 'Amine' },
    { label: 'CIH Bank', native: p.amine.maroc.cih || 0, currency: 'MAD', yield: CASH_YIELDS.cih || 0, owner: 'Amine' }, // v353 — nouveau compte
    { label: 'BMCE (Bank of Africa)', native: p.amine.maroc.bmce || 0, currency: 'MAD', yield: 0, owner: 'Amine' }, // v617
    // IBKR: premiers 10K€/10K$ à 0%, le reste au taux IBKR Pro
    // v599 — a NEGATIVE EUR/USD balance earns nothing AND is charged margin interest. Before, it showed
    // 0 % and no cost (only JPY did), ~1 088 EUR/yr missing from the view. `financement` reuses
    // coutMargeIBKR() (same tiers as the Actions view); the debt itself stays counted once, in the cash.
    { label: 'IBKR Cash EUR', native: p.amine.ibkr.cashEUR, currency: 'EUR',
      yield: ibkrEffectiveYield(p.amine.ibkr.cashEUR, CASH_YIELDS.ibkrCashEUR, IBKR_CONFIG.cashThreshold),
      financement: coutMargeIBKR(p.amine.ibkr.cashEUR, 'EUR', fx, CASH_YIELDS.wioSavings),
      ...creditsIbkrAnticipes(p, 'EUR'),
      owner: 'Amine' },
    { label: 'IBKR Cash USD', native: p.amine.ibkr.cashUSD, currency: 'USD',
      yield: ibkrEffectiveYield(p.amine.ibkr.cashUSD, CASH_YIELDS.ibkrCashUSD, IBKR_CONFIG.cashThreshold),
      financement: coutMargeIBKR(p.amine.ibkr.cashUSD, 'USD', fx, CASH_YIELDS.wioSavings),
      ...creditsIbkrAnticipes(p, 'USD'),
      owner: 'Amine' },
    // v485 — manquait à la liste depuis v351 : c'était l'écart cashView.totalCash vs
    // catégorie Cash des vues (~2,6K€) relevé par l'audit BI du 27/08.
    { label: 'IBKR Cash AED', native: p.amine.ibkr.cashAED || 0, currency: 'AED', yield: 0, owner: 'Amine' },
    // IBKR JPY short: taux par tranche (tiered margin rate)
    { label: 'IBKR Cash JPY', native: p.amine.ibkr.cashJPY, currency: 'JPY',
      yield: ibkrJPYBorrowCost(Math.abs(p.amine.ibkr.cashJPY)),
      financement: coutMargeIBKR(p.amine.ibkr.cashJPY, 'JPY', fx, CASH_YIELDS.wioSavings),
      owner: 'Amine', isDebt: true },
    { label: 'ESPP Cash (Amine)', native: p.amine.espp.cashEUR, currency: 'EUR', yield: CASH_YIELDS.esppCash, owner: 'Amine' },
    { label: 'ESPP Cash (Nezha)', native: (p.nezha.espp && p.nezha.espp.cashUSD) || 0, currency: 'USD', yield: CASH_YIELDS.esppCash, owner: 'Nezha' },
    // Nezha — comptes détaillés
    { label: 'Revolut EUR (Nezha)', native: p.nezha.cash.revolutEUR, currency: 'EUR', yield: CASH_YIELDS.nezhaRevolutEUR, owner: 'Nezha' },
    { label: 'Crédit Mutuel', native: p.nezha.cash.creditMutuelCC, currency: 'EUR', yield: CASH_YIELDS.nezhaCreditMutuel, owner: 'Nezha' },
    { label: 'Livret A (LCL)', native: p.nezha.cash.lclLivretA, currency: 'EUR', yield: CASH_YIELDS.nezhaLivretA, owner: 'Nezha' },
    { label: 'LCL Compte principal', native: p.nezha.cash.lclCompteDepots, currency: 'EUR', yield: CASH_YIELDS.nezhaLclDepots, owner: 'Nezha' },
    { label: 'IBKR (Nezha)', native: nezhaIbkrCashEUR(p, fx), currency: 'EUR', yield: CASH_YIELDS.nezhaIbkrEUR, owner: 'Nezha' }, // v545 — cash courtier seul (titres → Actions)
    { label: 'Attijariwafa (Nezha)', native: p.nezha.cash.attijariwafarMAD, currency: 'MAD', yield: CASH_YIELDS.nezhaAttijariMAD, owner: 'Nezha' },
    { label: 'Wio UAE (Nezha)', native: p.nezha.cash.wioAED, currency: 'AED', yield: CASH_YIELDS.nezhaWioAED, owner: 'Nezha' },
  ];

  // v599 — provenance per account (observation date, source, status). Data-driven overrides:
  // a reconstructed balance (iBanq + credits not yet on a statement) and an anticipated one
  // (IBKR credit sent, not yet read) keep their OBSERVED date and say what was added on top.
  accounts.forEach(a => { a.provenance = provenanceSolde(p, a); });
  const couverture = couvertureSoldes(accounts);

  let totalCash = 0, totalYielding = 0, totalNonYielding = 0;
  let weightedYieldSum = 0;
  const byCurrency = {};
  // v364 — "productif (réel)" = bat l'inflation. On lie le seuil à INFLATION_RATE (et non un 0.03
  // figé) pour que le split des barres (yielding/nonYielding) reste cohérent avec le label
  // « ≥ inflation% » et l'appartenance des comptes dans le tooltip si le taux d'inflation change.
  const PRODUCTIVE_THRESHOLD = INFLATION_RATE; // ≥ inflation = productif, < inflation = dormant (érodé)

  // Per-owner breakdown
  const byOwner = {
    Amine:  { total: 0, yielding: 0, nonYielding: 0, weightedYieldSum: 0, accounts: [] },
    Nezha:  { total: 0, yielding: 0, nonYielding: 0, weightedYieldSum: 0, accounts: [] },
  };

  accounts.forEach(a => {
    a.valEUR = toEUR(a.native, a.currency, fx);
    if (a.isDebt) return; // exclude debt (JPY short) from cash totals
    totalCash += a.valEUR;
    if (a.yield >= PRODUCTIVE_THRESHOLD) {
      totalYielding += a.valEUR;
    } else {
      totalNonYielding += a.valEUR;
    }
    weightedYieldSum += a.valEUR * (a.yield || 0);
    byCurrency[a.currency] = (byCurrency[a.currency] || 0) + a.valEUR;
    // Per-owner
    const ow = byOwner[a.owner];
    if (ow) {
      ow.total += a.valEUR;
      const isProductive = a.yield >= PRODUCTIVE_THRESHOLD;
      if (isProductive) { ow.yielding += a.valEUR; }
      else { ow.nonYielding += a.valEUR; }
      ow.weightedYieldSum += a.valEUR * (a.yield || 0);
      ow.accounts.push({ label: a.label, valEUR: a.valEUR, yield: a.yield || 0, productive: isProductive,
        ...(a.financement ? { financement: a.financement } : {}) });
    }
  });

  // ── v364 — Métriques "cash productif" en 2 cadres : NOMINAL (sans inflation) et RÉEL (après
  // inflation), + potentiel max si le cash sous-optimal est placé au benchmark refYield (6%).
  // Consommé par le composant #cashYieldBars (toggle nominal/réel + ligne potentiel max).
  //   grossInterest  = Σ valEUR × yield              (intérêts bruts perçus /an — cadre NOMINAL)
  //   realNet        = grossInterest − total×inflation (net après érosion — cadre RÉEL, peut être <0)
  //   nominalProductive = Σ valEUR où yield > 0        (rapporte quelque chose)   → dormant = 0%
  //   realProductive    = Σ valEUR où yield ≥ inflation (bat l'inflation)         → = "yielding"
  //   potentialGross = Σ valEUR × max(yield, refYield)  (garde les comptes déjà >6%, monte le reste à 6%)
  //   gapToPotential = potentialGross − grossInterest   (manque à gagner — identique nominal/réel)
  const REF_YIELD_CASH = IBKR_CONFIG.refYield; // 6% benchmark
  //
  // TROIS SEUILS, TROIS QUESTIONS DIFFÉRENTES — et chaque compte est classé sur SON PROPRE
  // rendement, jamais par report d'un autre périmètre :
  //   « sous l'inflation »  : ce cash perd du pouvoir d'achat.
  //   « sous le benchmark » : ce cash pourrait rapporter davantage — c'est le gisement.
  //   « au benchmark »      : ce cash est déjà placé au taux visé ; le déplacer ne rapporte rien.
  // La troisième catégorie manquait. Sans elle, on ne pouvait pas comprendre pourquoi les
  // deux premiers montants coïncident : c'est que 110 000 € sont posés EXACTEMENT à 6 %
  // (Wio Savings et Wio UAE), donc ni sous l'inflation, ni sous le benchmark — et qu'aucun
  // compte doté d'un solde ne se trouve entre les deux seuils.
  const EGAL = 1e-9;   // comparaison de taux : 0.06 lu depuis deux constantes distinctes
  // v599 — ONE placement calculation, shared by the bars, the diagnostic and the table: interest and
  // potential are computed on POSITIVE balances only. A debit balance is not a sum to invest: applying
  // 6 % to it (−24 k€ of IBKR EUR/USD) cut the bars' shortfall to 2 745 €/yr while the diagnostic said
  // 4 184 €/yr. Financing (margin interest on debit balances) is reported separately, never netted
  // into the shortfall.
  function cashFrameMetrics(accts, total) {
    const positifs = accts.filter(a => a.valEUR > 0);
    const gross = positifs.reduce((s, a) => s + a.valEUR * (a.yield || 0), 0);
    const nominalProductive = accts.filter(a => (a.yield || 0) > 0).reduce((s, a) => s + a.valEUR, 0);
    const potentialGross = positifs.reduce((s, a) => s + a.valEUR * Math.max(a.yield || 0, REF_YIELD_CASH), 0);
    // Cash rémunéré < benchmark 6% (= gisement optimisable). optimalCash = déjà ≥ 6%.
    const subOptimalCash = accts.filter(a => (a.yield || 0) < REF_YIELD_CASH - EGAL).reduce((s, a) => s + a.valEUR, 0);
    const atBenchmarkCash = accts.filter(a => Math.abs((a.yield || 0) - REF_YIELD_CASH) <= EGAL).reduce((s, a) => s + a.valEUR, 0);
    const aboveBenchmarkCash = accts.filter(a => (a.yield || 0) > REF_YIELD_CASH + EGAL).reduce((s, a) => s + a.valEUR, 0);
    const subInflationCash = accts.filter(a => (a.yield || 0) < INFLATION_RATE).reduce((s, a) => s + a.valEUR, 0);
    return {
      atBenchmarkCash,
      aboveBenchmarkCash,
      // Recalculé ICI, sur les mêmes comptes que les autres périmètres du cadre, plutôt que
      // repris d'un `totalNonYielding` calculé ailleurs sur une autre collection.
      subInflationCash,
      grossInterest: gross,
      realNet: gross - total * INFLATION_RATE,
      inflationErosion: total * INFLATION_RATE,
      nominalProductive,
      nominalDormant: total - nominalProductive,
      subOptimalCash,
      optimalCash: total - subOptimalCash,
      potentialGross,
      potentialNet: potentialGross - total * INFLATION_RATE,
      gapToPotential: potentialGross - gross,
      disponiblesPositifsEUR: positifs.reduce((s, a) => s + a.valEUR, 0),
    };
  }
  // Estimated annual financing cost of the debit balances (margin tiers of IBKR_CONFIG, today's
  // balances and FX). An ANNUALISED ESTIMATE, not interest charged: the interest actually accrued is
  // read from the statements (ibkr.costs, type 'interest') and never added here.
  function financementDe(accts) {
    const lignes = accts.filter(a => a.financement).map(a => ({
      label: a.label, devise: a.currency, natif: a.native, valEUR: a.valEUR,
      tauxEffectif: a.financement.tauxEffectif, coutAnnuelEUR: a.financement.coutAnnuelEUR,
    }));
    return { lignes, coutAnnuelEUR: lignes.reduce((s, l) => s + l.coutAnnuelEUR, 0), estimation: true };
  }

  // Per-owner computed fields
  ['Amine', 'Nezha'].forEach(name => {
    const ow = byOwner[name];
    ow.avgYield = ow.total > 0 ? (ow.weightedYieldSum / ow.total) : 0;
    ow.netVsInflation = ow.weightedYieldSum - (ow.total * INFLATION_RATE); // gain - erosion
    Object.assign(ow, cashFrameMetrics(ow.accounts, ow.total));
    // Financing includes the JPY margin (isDebt, outside the owner's cash total).
    ow.financement = financementDe(accounts.filter(a => a.owner === name));
    ow.resultatNetEUR = ow.grossInterest - ow.financement.coutAnnuelEUR;
  });

  const weightedAvgYield = totalCash > 0 ? (weightedYieldSum / totalCash) : 0;
  // Couple-level frame metrics (exclude debt account from the account set)
  const coupleFrame = cashFrameMetrics(accounts.filter(a => !a.isDebt), totalCash);
  const financement = financementDe(accounts);
  // Interest received (positive balances) − financing cost (debit balances) = net result, per year.
  const resultatCash = {
    interetsRecusEUR: coupleFrame.grossInterest,
    coutFinancementEUR: financement.coutAnnuelEUR,
    netEUR: coupleFrame.grossInterest - financement.coutAnnuelEUR,
    estimation: true,
  };
  // Deux seuils circulent dans cette vue : « bat l'inflation » (3 %) et « atteint le
  // benchmark » (6 %). Aujourd'hui aucun compte ne rend entre les deux — les rendements
  // pratiqués sont 0 %, 1,5 % et 6 % — si bien que les deux périmètres désignent les MÊMES
  // comptes et affichent le MÊME montant. L'écran présentait ces 102 271 € comme deux
  // constats indépendants. Le fait est publié pour qu'il puisse être dit, et il redeviendra
  // faux tout seul le jour où un compte se placera entre 3 % et 6 %.
  const seuilsConfondus = Math.abs(coupleFrame.subOptimalCash - totalNonYielding) < 1;
  const monthlyInflationCost = totalNonYielding * INFLATION_RATE / 12;
  const annualInflationCost = totalNonYielding * INFLATION_RATE;
  const jpyShortEUR = toEUR(portfolio.amine.ibkr.cashJPY, 'JPY', fx);
  // Trésorerie détenue par les sociétés (Bairok, Bridgevale) : elle est bien à Amine in fine,
  // donc elle reste dans le net worth, mais elle n'est pas disponible comme du cash personnel
  // (distribution, fiscalité, besoins de la société). On l'expose pour pouvoir la distinguer
  // à l'écran plutôt que de la laisser fondue dans le cash du couple.
  const tresorerieEntreprise = accounts
    .filter(a => a.entreprise && !a.isDebt)
    .map(a => ({ label: a.label, societe: a.entreprise, valEUR: a.valEUR }));
  const tresorerieEntrepriseEUR = tresorerieEntreprise.reduce((s2, a) => s2 + a.valEUR, 0);

  // ── DIAGNOSTICS STRATÉGIQUES ─────────────────────────────
  // Conseils priorisés par impact (manque à gagner annuel)
  // Catégories : strategy, action, optimize, risk
  const diagnostics = [];
  const REF_YIELD = IBKR_CONFIG.refYield; // Benchmark rendement cible (data.js)

  // --- Calcul du JPY ---
  const jpyAccount = accounts.find(a => a.isDebt);
  const jpyCostAnn = jpyAccount && jpyAccount.financement ? jpyAccount.financement.coutAnnuelEUR
    : (jpyAccount ? Math.abs(jpyAccount.valEUR * jpyAccount.yield) : 0);

  // --- Manque à gagner total ---
  // `Math.max(0, …)` par compte : sans ce plafonnement, un compte payé AU-DESSUS de la
  // référence (Mashreq à 6,25 %) venait retrancher son surplus du manque à gagner — ~299 € en
  // moins que la même notion calculée par `cashFrameMetrics`, d'où deux chiffres différents sur
  // la même page. On ne « récupère » pas le surplus d'un compte en déplaçant les autres.
  // v599 — taken from the shared placement calculation (same number as the bars and the table).
  const totalMissedAnn = coupleFrame.gapToPotential;

  // ═══════════════════════════════════════════════════════
  // 1. VUE D'ENSEMBLE — Résumé stratégique
  // ═══════════════════════════════════════════════════════
  diagnostics.push({
    severity: 'urgent',
    category: 'summary',
    dormantPct: (totalNonYielding / totalCash * 100),
    dormantEUR: totalNonYielding,
    totalMissedAnn: totalMissedAnn,
    jpyCostAnn: jpyCostAnn,
    financementAnn: financement.coutAnnuelEUR,
    resultatCash,
    avgYield: weightedAvgYield,
    targetYield: REF_YIELD,
    potentialGainAnn: totalMissedAnn,
  });

  // ═══════════════════════════════════════════════════════
  // 2. COMPTES DORMANTS PAR PROPRIÉTAIRE
  //    Détecte automatiquement tout compte < seuil rendement
  // ═══════════════════════════════════════════════════════
  ['Nezha', 'Amine'].forEach(owner => {
    const dormant = accounts.filter(a => !a.isDebt && a.owner === owner && a.valEUR > 50 && (a.yield || 0) < PRODUCTIVE_THRESHOLD);
    if (dormant.length === 0) return;
    const totalDormant = dormant.reduce((s, a) => s + a.valEUR, 0);
    // Gain INCRÉMENTAL : `totalDormant × REF_YIELD` appliquait 6 % à des comptes qui rapportent
    // déjà quelque chose (le Livret A de Nezha à 1,5 %), ce qui surestimait le potentiel de ce
    // qu'ils versent aujourd'hui — puis ce même Livret A réapparaissait plus bas avec son propre
    // manque à gagner, compté une seconde fois.
    const gainPotentiel = dormant.reduce((s, a) => s + a.valEUR * (REF_YIELD - (a.yield || 0)), 0);
    diagnostics.push({
      severity: totalDormant > 20000 ? 'urgent' : 'warning',
      category: 'dormant_' + owner.toLowerCase(),
      owner,
      amountEUR: totalDormant,
      accounts: dormant.map(a => ({ label: a.label, valEUR: a.valEUR, yield: a.yield || 0 })),
      gainPotentiel,
    });
  });

  // ═══════════════════════════════════════════════════════
  // 3. COMPTES SOUS-OPTIMAUX (rendement > 0 mais < ref)
  //    Ex: IBKR cash avec seuil 10K à 0%
  // ═══════════════════════════════════════════════════════
  const subOptimal = accounts.filter(a =>
    !a.isDebt && a.valEUR > 5000 && (a.yield || 0) > 0 && (a.yield || 0) < REF_YIELD * 0.5
  );
  subOptimal.forEach(a => {
    const missed = a.valEUR * (REF_YIELD - a.yield);
    diagnostics.push({
      severity: missed > 2000 ? 'warning' : 'info',
      category: 'sub_optimal',
      label: a.label,
      owner: a.owner,
      amountEUR: a.valEUR,
      effectiveYield: a.yield,
      missedAnn: missed,
    });
  });

  // ═══════════════════════════════════════════════════════
  // 4. LEVIER JPY — Coût et risque de l'emprunt
  // ═══════════════════════════════════════════════════════
  if (jpyAccount && Math.abs(jpyAccount.valEUR) > 5000) {
    const riskYen10pct = Math.abs(jpyAccount.valEUR) * 0.10;
    diagnostics.push({
      severity: 'warning',
      category: 'jpy_leverage',
      amountEUR: Math.abs(jpyAccount.valEUR),
      costAnn: jpyCostAnn,
      riskYen10pct,
      jpyNative: Math.abs(portfolio.amine.ibkr.cashJPY),
      blendedRate: Math.abs(jpyAccount.yield),
    });
  }

  // ═══════════════════════════════════════════════════════
  // 5. STRATÉGIE GLOBALE — Plan d'action dynamique
  //    Génère les étapes automatiquement à partir des diagnostics
  // ═══════════════════════════════════════════════════════
  const actionSteps = [];
  // Sous 1 000 EUR l'arrondi au millier détruit l'information : 585 EUR/an s'affichait
  // « 1K€ » et 195 EUR/an « 0K€ ». Le plan d'action porte précisément sur des montants de
  // cet ordre — c'est là que l'arrondi fait le plus de dégâts.
  const K = v => (Math.abs(v) < 1000
    ? Math.round(v).toLocaleString('fr-FR') + '\u202f€'
    : Math.round(v / 1000) + 'K€');
  // Build steps from dormant accounts detected above
  diagnostics.filter(d => d.category.startsWith('dormant_')).forEach(d => {
    const biggest = d.accounts.sort((a, b) => b.valEUR - a.valEUR)[0];
    if (biggest) {
      actionSteps.push({
        priority: d.severity === 'urgent' ? 1 : 2,
        text: 'Placer le cash dormant ' + d.owner + ' (' + K(d.amountEUR) + ') \u2014 plus gros poste : ' + biggest.label + ' (' + K(biggest.valEUR) + ')',
      });
    }
  });
  // Sub-optimal accounts
  diagnostics.filter(d => d.category === 'sub_optimal').forEach(d => {
    actionSteps.push({
      priority: 2,
      text: 'Optimiser ' + d.label + ' (' + K(d.amountEUR) + ' \u00e0 ' + (d.effectiveYield * 100).toFixed(1) + '%) \u2014 manque \u00e0 gagner ' + K(d.missedAnn) + '/an',
    });
  });
  // JPY leverage
  const jpyDiag = diagnostics.find(d => d.category === 'jpy_leverage');
  if (jpyDiag) {
    actionSteps.push({
      priority: 3,
      text: 'Surveiller le JPY/EUR \u2014 co\u00fbt emprunt ' + K(jpyDiag.costAnn) + '/an, risque \u00a5+10% = ' + K(jpyDiag.riskYen10pct),
    });
  }
  // Sort by priority
  actionSteps.sort((a, b) => a.priority - b.priority);
  if (actionSteps.length > 0) {
    diagnostics.push({
      severity: 'info',
      category: 'action_plan',
      totalMissedAnn,
      steps: actionSteps.map((s, i) => (i + 1) + '. ' + s.text),
    });
  }

  // ── FX Daily P&L: compare live FX vs FX_STATIC (previous close) ──
  let fxDailyPL = 0;
  const fxDailyDetail = {};
  accounts.forEach(a => {
    if (a.currency === 'EUR' || !a.native || a.native === 0) return;
    const prevRate = FX_STATIC[a.currency];
    const liveRate = fx[a.currency];
    if (!prevRate || !liveRate) return;
    // Value in EUR at previous close vs now
    const valPrev = a.native / prevRate;
    const valNow = a.native / liveRate;
    const delta = valNow - valPrev;
    fxDailyPL += delta;
    fxDailyDetail[a.currency] = (fxDailyDetail[a.currency] || 0) + delta;
  });

  return {
    accounts,
    totalCash,
    totalYielding,
    totalNonYielding,
    weightedAvgYield,
    monthlyInflationCost,
    annualInflationCost,
    byCurrency,
    jpyShortEUR,
    tresorerieEntreprise, tresorerieEntrepriseEUR,
    diagnostics,
    byOwner,
    coupleFrame,
    couverture,
    financement,
    resultatCash,
    seuilsConfondus,
    inflationRate: INFLATION_RATE,
    refYield: REF_YIELD_CASH,
    fxDailyPL,
    fxDailyDetail,
  };
}

/**
 * Compute amortization schedule for a single constant-payment loan
 *
 * Builds a month-by-month breakdown of payments:
 *   - month: sequential month number (1, 2, 3, ...)
 *   - date: calendar date in YYYY-MM format
 *   - payment: monthly payment amount (constant)
 *   - interest: interest portion of payment for this month
 *   - principal: principal portion of payment (amortization)
 *   - remainingCRD: Capital Restant Dû (remaining loan balance after payment)
 *
 * Algorithm (constant payment):
 *   Each month: interest = CRD × (annual_rate / 12)
 *              principal = payment - interest (cannot exceed CRD)
 *              CRD = CRD - principal
 *
 * The schedule runs until CRD ≈ 0 or durationMonths elapsed, whichever comes first.
 *
 * Aggregates computed:
 *   - currentIdx: current month in schedule (based on today's date)
 *   - interestPaid: cumulative interest through current month
 *   - interestRemaining: cumulative interest from current month onward
 *   - totalInterest: sum of all interest payments
 *   - totalCost: totalInterest + insurance × durationMonths
 *   - halfCRDDate: date when CRD reaches 50% of original principal
 *   - crossoverDate: date when principal payment exceeds interest payment
 *
 * @param {Object} loan - Loan object: {principal, rate (annual %), monthlyPayment, durationMonths, startDate (YYYY-MM), insurance}
 * @returns {Object} { schedule, currentIdx, interestPaid, interestRemaining, totalInterest, totalCost,
 *                     milestones: {halfCRDDate, crossoverDate}, isMultiLoan: false }
 */
function computeAmortizationSchedule(loan) {
  const schedule = [];
  let crd = loan.principal;
  const monthlyRate = loan.rate / 12;
  const [startY, startM] = loan.startDate.split('-').map(Number);

  for (let i = 0; i < loan.durationMonths && crd > 0.01; i++) {
    const interest = crd * monthlyRate;
    const principalPart = Math.min(loan.monthlyPayment - interest, crd);
    crd -= principalPart;
    const y = startY + Math.floor((startM - 1 + i) / 12);
    const m = ((startM - 1 + i) % 12) + 1;
    schedule.push({
      month: i + 1,
      date: y + '-' + String(m).padStart(2, '0'),
      payment: loan.monthlyPayment,
      interest: Math.round(interest * 100) / 100,
      principal: Math.round(principalPart * 100) / 100,
      remainingCRD: Math.max(0, Math.round(crd * 100) / 100),
    });
  }

  // Find current month index (how many months elapsed since start)
  const now = new Date();
  const nowY = now.getFullYear();
  const nowM = now.getMonth() + 1;
  const monthsElapsed = (nowY - startY) * 12 + (nowM - startM);
  const currentIdx = Math.max(0, Math.min(monthsElapsed, schedule.length - 1));

  const interestPaid = schedule.slice(0, currentIdx + 1).reduce((s, r) => s + r.interest, 0);
  const interestRemaining = schedule.slice(currentIdx + 1).reduce((s, r) => s + r.interest, 0);
  const totalInterest = schedule.reduce((s, r) => s + r.interest, 0);
  const totalCost = totalInterest + loan.insurance * loan.durationMonths;

  // Milestones
  const halfCRD = loan.principal / 2;
  const halfCRDMonth = schedule.find(r => r.remainingCRD <= halfCRD);
  const crossoverMonth = schedule.find(r => r.principal >= r.interest);

  return {
    schedule,
    currentIdx,
    interestPaid: Math.round(interestPaid),
    interestRemaining: Math.round(interestRemaining),
    totalInterest: Math.round(totalInterest),
    totalCost: Math.round(totalCost),
    milestones: {
      halfCRDDate: halfCRDMonth ? halfCRDMonth.date : null,
      crossoverDate: crossoverMonth ? crossoverMonth.date : null,
    },
  };
}

/**
 * Compute amortization schedule for a single sub-loan with optional multi-period structure
 *
 * Handles three loan types:
 *   1. Standard constant-payment loans (simple monthly payment)
 *   2. Multi-period loans with varying payments (e.g., PTZ with différé, BP with increasing payments)
 *   3. Deferred payment phases: interest-only or no-payment periods where CRD may increase
 *
 * Multi-period example (PTZ 25 years):
 *   Period 1: months 0-59, payment=0 (différé — deferred, CRD frozen if rate=0, else interest capitalizes)
 *   Period 2: months 60-299, payment=€500/month (amortization at full rate)
 *
 * Deferred phase mechanics:
 *   - If payment = 0 and rate = 0 (PTZ): CRD unchanged (no interest accrual)
 *   - If payment = 0 and rate > 0 (rare): interest capitalizes, CRD increases
 *   - Otherwise: principal = payment - interest, CRD decreases normally
 *
 * @param {Object} loan - Loan object:
 *   {
 *     principal: number,
 *     rate: annual percentage (e.g., 0.01 for 1%),
 *     startDate: YYYY-MM,
 *     durationMonths: total months,
 *     monthlyPayment: number (for simple loans without periods),
 *     periods: [{months: N, payment: €}] (optional, for multi-period)
 *   }
 * @returns {Array<Object>} Schedule rows: [{month, date, payment, interest, principal, remainingCRD}]
 *   month: 1-indexed sequential month number
 *   date: calendar date YYYY-MM
 *   payment: actual payment this month (0 for deferred phases)
 *   interest: interest accrued this month
 *   principal: principal reduction (0 for deferred phases with 0 rate)
 *   remainingCRD: CRD after this month's payment
 */
function computeSubLoanSchedule(loan) {
  const schedule = [];
  let crd = loan.principal;
  const monthlyRate = loan.rate / 12;
  const [startY, startM] = loan.startDate.split('-').map(Number);

  if (loan.periods && loan.periods.length > 0) {
    // ── Multi-period loan computation (PTZ with différé, BP with varying payments) ──
    // Iterate through each period, then through months within that period
    let monthIdx = 0;
    for (const period of loan.periods) {
      for (let j = 0; j < period.months && crd > 0.01; j++) {
        const interest = crd * monthlyRate;
        let payment = period.payment;
        let principalPart;
        if (payment === 0) {
          // Deferred period — no payment, but interest may capitalize
          // PTZ (rate=0): CRD unchanged (frozen)
          // Other 0-payment loans (rate>0): interest capitalizes, CRD increases
          principalPart = 0;
          if (interest > 0) {
            crd += interest; // Interest capitalization (rare case, e.g., deferred @ 1%)
          }
        } else {
          // Normal period: subtract interest from payment to get principal reduction
          principalPart = Math.min(payment - interest, crd);
          crd = Math.max(0, crd - principalPart);
        }
        const y = startY + Math.floor((startM - 1 + monthIdx) / 12);
        const m = ((startM - 1 + monthIdx) % 12) + 1;
        schedule.push({
          month: monthIdx + 1,
          date: y + '-' + String(m).padStart(2, '0'),
          payment: Math.round(payment * 100) / 100,
          interest: Math.round(interest * 100) / 100,
          principal: Math.round(principalPart * 100) / 100,
          remainingCRD: Math.round(crd * 100) / 100,
        });
        monthIdx++;
      }
    }
  } else {
    // ── Simple constant-payment loan (no periods: Action Logement, standard mortgage) ──
    // BUG-050 (v297): subtract embedded insurance from the monthly payment before computing
    // principal. Example: AL échéance 145.20€ = 141.87€ P&I + 3.33€ insurance intégrée. The
    // previous code treated the full 145.20€ as P&I, over-amortizing the principal by ~3.33€/mo
    // (~1000€ on AL over 300 échéances) and ending CRD=0 several months early.
    // Only applies when `insuranceMonthly` is declared inside the payment ("intégrée"); for loans
    // where the insurance is billed separately (e.g., APRIL for PTZ/BP), `insuranceMonthly` is 0.
    const totalMonths = loan.durationMonths;
    const insuranceInPayment = loan.insuranceMonthly || 0;
    const effectivePayment = loan.monthlyPayment - insuranceInPayment;
    for (let i = 0; i < totalMonths && crd > 0.01; i++) {
      const interest = crd * monthlyRate;
      // Principal = effective payment (ex-insurance) - interest, capped at remaining CRD
      const principalPart = Math.min(effectivePayment - interest, crd);
      crd = Math.max(0, crd - principalPart);
      const y = startY + Math.floor((startM - 1 + i) / 12);
      const m = ((startM - 1 + i) % 12) + 1;
      schedule.push({
        month: i + 1,
        date: y + '-' + String(m).padStart(2, '0'),
        // `payment` still reports the user-facing échéance (including insurance) for display fidelity
        payment: loan.monthlyPayment,
        interest: Math.round(interest * 100) / 100,
        principal: Math.round(principalPart * 100) / 100,
        remainingCRD: Math.round(crd * 100) / 100,
      });
    }
  }
  return schedule;
}

/**
 * Compute combined amortization schedule for multiple sub-loans (multi-period loan resolution)
 *
 * Algorithm (CRD merging/"lissage"):
 *   1. Compute individual sub-loan schedules using computeSubLoanSchedule()
 *   2. Build date-indexed maps for fast lookup: map[date] → {payment, interest, principal, remainingCRD}
 *   3. Collect all unique dates across all sub-loans and sort
 *   4. For each date, aggregate: sum all payments, interest, principal, CRDs
 *   5. For loans not yet started or already ended: use full principal or 0
 *
 * Handles partial overlaps: when loans have different start/end dates, the combined CRD
 * reflects only the sub-loans active in that period.
 *
 * @param {Array<Object>} subLoans - Array of loan objects with {principal, rate, startDate, durationMonths}
 * @param {number} insuranceMonthly - Monthly insurance cost (added to total cost, not payment)
 * @returns {Object} Combined amortization schedule with format compatible with computeAmortizationSchedule():
 *   {
 *     schedule: [{month, date, payment, interest, principal, remainingCRD}, ...],
 *     currentIdx: number,
 *     interestPaid: cumulative interest to date,
 *     interestRemaining: cumulative interest remaining,
 *     totalInterest: total interest for all loans,
 *     totalCost: totalInterest + (insuranceMonthly * loan duration),
 *     milestones: {halfCRDDate, crossoverDate},
 *     isMultiLoan: true,
 *     combinedPrincipal: sum of all principals,
 *     weightedRate: weighted average interest rate,
 *     nbLoans: number of sub-loans
 *   }
 */
function computeMultiLoanSchedule(subLoans, insuranceMonthly) {
  // Compute each sub-loan's schedule
  const subSchedules = subLoans.map(loan => ({
    loan,
    schedule: computeSubLoanSchedule(loan),
  }));

  // Build date-indexed maps for each sub-loan (fast CRD lookup by date)
  const dateMaps = subSchedules.map(s => {
    const map = {};
    for (const row of s.schedule) {
      map[row.date] = row;
    }
    return { loan: s.loan, map, principal: s.loan.principal };
  });

  // Collect all unique dates across all sub-loans
  const allDates = new Set();
  for (const s of subSchedules) {
    for (const row of s.schedule) allDates.add(row.date);
  }
  const sortedDates = [...allDates].sort();

  // ── Build combined schedule with CRD "lissage" ──
  // For overlapping periods, sum payments/interest; for non-overlapping periods,
  // track each sub-loan's CRD independently (before start or after end).
  const schedule = [];
  const lastCRD = dateMaps.map(d => d.principal); // Initialize: start at full principal

  for (let i = 0; i < sortedDates.length; i++) {
    const date = sortedDates[i];
    let totalPayment = 0, totalInterest = 0, totalPrincipal = 0, totalCRD = 0;

    for (let k = 0; k < dateMaps.length; k++) {
      const row = dateMaps[k].map[date];
      if (row) {
        // Sub-loan is active on this date: aggregate from its schedule
        totalPayment += row.payment;
        totalInterest += row.interest;
        totalPrincipal += row.principal;
        totalCRD += row.remainingCRD;
        lastCRD[k] = row.remainingCRD;
      } else {
        // Sub-loan inactive: either hasn't started yet or already ended
        const loanDates = Object.keys(dateMaps[k].map).sort();
        if (loanDates.length === 0 || date < loanDates[0]) {
          // Before start: use full principal (not yet activated)
          totalCRD += dateMaps[k].principal;
        } else {
          // After end: use 0 (fully amortized)
          totalCRD += 0;
        }
      }
    }

    schedule.push({
      month: i + 1,
      date,
      payment: Math.round(totalPayment * 100) / 100,
      interest: Math.round(totalInterest * 100) / 100,
      principal: Math.round(totalPrincipal * 100) / 100,
      remainingCRD: Math.round(totalCRD * 100) / 100,
    });
  }

  // ── Aggregates & milestones computation ──
  // Find current month index (today's date vs schedule)
  const now = new Date();
  const nowKey = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  let currentIdx = schedule.findIndex(r => r.date >= nowKey);
  if (currentIdx < 0) currentIdx = schedule.length - 1;

  // Interest aggregates: paid to date, remaining, total
  const interestPaid = schedule.slice(0, currentIdx + 1).reduce((s, r) => s + r.interest, 0);
  const interestRemaining = schedule.slice(currentIdx + 1).reduce((s, r) => s + r.interest, 0);
  const totalInterest = schedule.reduce((s, r) => s + r.interest, 0);
  const ins = insuranceMonthly || 0;
  const totalCost = totalInterest + ins * schedule.length;  // Total cost = interest + insurance

  // Milestones: key dates for dashboard visualization
  // 1. halfCRDDate: when remaining CRD drops to 50% of original principal (mid-point)
  // 2. crossoverDate: when principal payment > interest payment (shift to equity-building)
  const combinedPrincipal = subLoans.reduce((s, l) => s + l.principal, 0);
  const halfCRD = combinedPrincipal / 2;
  const halfCRDMonth = schedule.find(r => r.remainingCRD <= halfCRD);
  const crossoverMonth = schedule.find(r => r.principal >= r.interest);

  // Summary metadata for display
  const currentRow = schedule[currentIdx] || schedule[schedule.length - 1];
  const weightedRate = combinedPrincipal > 0
    ? subLoans.reduce((s, l) => s + l.principal * l.rate, 0) / combinedPrincipal
    : 0;

  return {
    schedule,
    currentIdx,
    interestPaid: Math.round(interestPaid),
    interestRemaining: Math.round(interestRemaining),
    totalInterest: Math.round(totalInterest),
    totalCost: Math.round(totalCost),
    milestones: {
      halfCRDDate: halfCRDMonth ? halfCRDMonth.date : null,
      crossoverDate: crossoverMonth ? crossoverMonth.date : null,
    },
    subSchedules: subSchedules.map(s => ({ name: s.loan.name, schedule: s.schedule })),
    // Multi-loan summary for display
    isMultiLoan: true,
    combinedPrincipal: Math.round(combinedPrincipal),
    weightedRate,
    currentMonthlyPayment: currentRow ? currentRow.payment : 0,
    nbLoans: subLoans.length,
  };
}

/**
 * Compute fiscalité for a property
 * Handles: micro-foncier (nu), micro-BIC (LMNP), réel foncier, réel BIC
 * IR de scénario séparé des PS : meublé 18.6% depuis 2025, nu 17.2%.
 */
export function normaliserFiscaliteImmo(config, annee = new Date().getFullYear()) {
  const regles = IMMO_CONSTANTS.lmnp?.rueil?.regles;
  return config?.type === 'lmnp' && regles ? { ...config,
    ps: annee >= 2025 ? regles.psRevenusDepuis2025 : regles.psRevenusAvant2025 } : { ...config };
}

/** Dotations comptables par composant ; aucune déduction fiscale automatique. */
export function dotationsLmnp(plan, annee) {
  const c = plan.confirme;
  const debutAnnee = Number(c.debut.slice(0, 4));
  return c.composantes.map(a => {
    const dejaJours = annee <= debutAnnee ? 0 : c.prorata2025Jours360 + (annee - debutAnnee - 1) * 360;
    const jours = annee < debutAnnee ? 0 : Math.min(annee === debutAnnee ? c.prorata2025Jours360 : 360,
      Math.max(0, a.dureeAns * 360 - dejaJours));
    return { ...a, annuitePleine: a.base / a.dureeAns, dotation: a.base / a.dureeAns * jours / 360 };
  });
}

export function statutLocationMeublee(recettes, revenusEligibles, seuil) {
  if (recettes <= seuil) return 'LMNP : seuil non dépassé';
  if (!Number.isFinite(revenusEligibles)) return 'À vérifier : seconde condition et foyer fiscal';
  return recettes > revenusEligibles ? 'LMP sous les hypothèses retenues' : 'LMNP sous les hypothèses retenues';
}

/** Réintégration immobilière : documentée aujourd'hui, prorata annuel simulé pour le futur. */
export function amortImmoLmnpPourAnnee(projection, annee, fractionAnnee = 0.5) {
  if (!projection) return 0;
  const confirme = projection.plan.confirme.amortImmobilierDeduit2025;
  if (annee <= new Date().getFullYear()) return confirme;
  const precedent = projection.indexe.find(l => l.annee === annee - 1);
  const courant = projection.indexe.find(l => l.annee === annee);
  return (precedent?.cumulImmo ?? confirme) + (courant?.amortImmobilierDeduit ?? 0) * Math.max(0, Math.min(1, fractionAnnee));
}

/** Moyenne mensuelle de l'exercice ELM : même flux pour chaque projection de NW. */
export function fluxLmnpMensuel(projection, date, apresImpot = true) {
  const l = projection?.indexe.find(r => r.annee === Number(String(date).slice(0, 4)));
  return l ? (apresImpot ? l.cfApresImpot : l.cfAvantImpot) / 12 : null;
}

/** Vente Rueil : prix, dette et amortissement admis d'une même date, pour tableau et graphes. */
export function projectionSortieRueil(iv, annee, options = {}) {
  const p = iv.properties.find(p => p.loanKey === 'rueil');
  if (!p || !iv.lmnpRueil) return null;
  const now = new Date(), courant = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  const date = options.date || (annee <= now.getFullYear() ? courant : annee + '-06');
  if (date === courant) return { date, annee, prixProjete: p.value, crd: p.crd,
    totalAmort: iv.lmnpRueil.plan.confirme.amortImmobilierDeduit2025,
    exitCosts: p.exitCosts, netEquity: p.exitCosts.netEquityAfterExit };
  const meta = p.propertyMeta || IMMO_CONSTANTS.properties.rueil;
  const [y, m] = date.split('-').map(Number);
  const mois = (y - now.getFullYear()) * 12 + m - now.getMonth() - 1;
  let prixProjete = p.value;
  for (let i = 1; i <= mois; i++) {
    const yr = new Date(now.getFullYear(), now.getMonth() + i, 1).getFullYear();
    const phase = (meta.appreciationPhases || []).find(ph => yr >= ph.start && yr <= ph.end);
    const taux = options.appreciationOverride ?? phase?.rate ?? meta.appreciation ?? 0;
    prixProjete *= Math.pow(1 + taux, 1 / 12);
  }
  const schedule = iv.amortSchedules.rueil?.schedule || [];
  let row = null;
  for (const r of schedule) { if (r.date <= date) row = r; else break; }
  const crd = row ? row.remainingCRD : p.crd;
  const totalAmort = amortImmoLmnpPourAnnee(iv.lmnpRueil, y, m / 12);
  const exitCosts = computeExitCostsAtYear('rueil', y, prixProjete, p.purchasePrice || meta.purchasePrice,
    crd, totalAmort, [{ name: 'Prêt principal', crd, rate: IMMO_CONSTANTS.loans.rueil.rate }]);
  return { date, annee: y, prixProjete, crd, totalAmort, exitCosts, netEquity: exitCosts.netEquityAfterExit };
}

/** Projection ISOLÉE de Rueil sous maintien LMNP. Le statut du foyer reste un contrôle distinct.
 * Principal du crédit exclu de l'assiette fiscale, inclus dans les sorties de trésorerie.
 * Reports 39 C ventilés immobilier/mobilier ; déficits par millésime (10 ans), jamais confondus.
 */
export function computeProjectionLmnpRueil(portfolio, amort, options = {}) {
  const plan = IMMO_CONSTANTS.lmnp?.rueil;
  if (!plan) return null;
  const c = plan.confirme, h = { ...plan.hypotheses, ...options }, regles = plan.regles;
  // Le moteur NW accepte jusqu'à 600 mois : éviter tout retour à l'ancien CF après 20 ans.
  const fin = options.anneeFin ?? Math.max(new Date().getFullYear() + 51, 2046);
  const rent = portfolio.nezha.immo.rueil;
  const hcBase = rent.loyerHC ?? c.loyerHC;
  const provBase = rent.chargesLocataire ?? c.provisions;
  const anneeVj = Number(IMMO_CONSTANTS.fiscalite.villejuif.lmnpStartDate.slice(0, 4));
  const vjRecettesAnnualisees = ((portfolio.nezha.immo.villejuif.loyerHC ?? 0)
    + (portfolio.nezha.immo.villejuif.chargesLocataire ?? 0)) * 12;
  const parAnnee = {};
  for (const r of (amort?.schedule || [])) {
    const y = Number(r.date.slice(0, 4));
    const a = parAnnee[y] || (parAnnee[y] = { interets: 0, principal: 0, paiements: 0, mois: 0 });
    a.interets += r.interest || 0; a.principal += r.principal || 0;
    a.paiements += (r.principal || 0) + (r.interest || 0); a.mois++;
  }
  const simulation = (indexation) => {
    let stockImmo = c.reportImmobilier2025, stockMobilier = c.reportMobilier2025;
    let cumulImmo = c.amortImmobilierDeduit2025;
    const deficits = [{ annee: 2025, montant: c.deficit2025 }];
    const lignes = [];
    for (let annee = h.anneeBase; annee <= fin; annee++) {
      const n = annee - h.anneeBase, inflation = Math.pow(1 + h.inflationCharges, n);
      const hcFin = hcBase * Math.pow(1 + indexation, n);
      const hcAvant = hcBase * Math.pow(1 + indexation, Math.max(0, n - 1));
      // Révision au 04/10, prorata 30/360 : 9,1 mois ancien loyer + 2,9 mois nouveau.
      const loyerHC = n === 0 ? hcBase * 12 : hcAvant * 9.1 + hcFin * 2.9;
      const provisions = provBase * 12 * inflation;
      const recettes = loyerHC + provisions;
      const a = parAnnee[annee] || { interets: 0, principal: 0, paiements: 0, mois: 0 };
      const assurance = (IMMO_CONSTANTS.loans.rueil.insurance ?? 0) * a.mois;
      const chargesHorsCredit = (h.coproAnnuelle + h.taxeFonciereAnnuelle + h.pnoAnnuelle
        + h.comptabiliteAnnuelle + h.cfeAnnuelle) * inflation + assurance;
      const sorties = chargesHorsCredit + a.paiements;
      const resultatAvantAmort = recettes - chargesHorsCredit - a.interets;
      const dotations = dotationsLmnp(plan, annee);
      const dotImmo = dotations.filter(d => d.type === 'immobilier').reduce((s, d) => s + d.dotation, 0);
      const dotMobilier = dotations.filter(d => d.type === 'mobilier').reduce((s, d) => s + d.dotation, 0);
      const dotation = dotImmo + dotMobilier;
      const admisCourant = Math.min(dotation, Math.max(0, resultatAvantAmort));
      const immoCourant = dotation > 0 ? admisCourant * dotImmo / dotation : 0;
      const mobCourant = admisCourant - immoCourant;
      stockImmo += dotImmo - immoCourant; stockMobilier += dotMobilier - mobCourant;
      const disponible = Math.max(0, resultatAvantAmort - admisCourant);
      const stock = stockImmo + stockMobilier;
      const reportUtilise = Math.min(stock, disponible);
      const reportImmo = stock > 0 ? reportUtilise * stockImmo / stock : 0;
      stockImmo -= reportImmo; stockMobilier -= reportUtilise - reportImmo;
      const amortImmobilierDeduit = immoCourant + reportImmo;
      cumulImmo += amortImmobilierDeduit;
      const resultat = resultatAvantAmort - admisCourant - reportUtilise;
      let imposable = Math.max(0, resultat);
      if (resultat < 0) deficits.push({ annee, montant: -resultat });
      for (const d of deficits) {
        if (annee - d.annee > regles.reportDeficitAns) d.montant = 0;
        const utilise = Math.min(d.montant, imposable); d.montant -= utilise; imposable -= utilise;
      }
      const psTaux = annee >= 2025 ? regles.psRevenusDepuis2025 : regles.psRevenusAvant2025;
      const ir = imposable * h.ir, ps = imposable * psTaux, impot = ir + ps;
      const recettesFoyerAnnualisees = recettes + (annee >= anneeVj ? vjRecettesAnnualisees : 0);
      lignes.push({ annee, hcFin, loyerHC, provisions, recettes, sorties, chargesHorsCredit,
        interets: a.interets, capitalRembourse: a.principal, dotation, dotImmo, dotMobilier,
        amortDeduit: admisCourant + reportUtilise, amortImmobilierDeduit, cumulImmo,
        stock39C: stockImmo + stockMobilier, stockDeficits: deficits.reduce((s, d) => s + d.montant, 0),
        imposable, ir, ps, psTaux, impot, cfAvantImpot: recettes - sorties, cfApresImpot: recettes - sorties - impot,
        recettesFoyerAnnualisees, statut: statutLocationMeublee(recettesFoyerAnnualisees, h.revenusActiviteEligiblesFoyer, regles.seuilLmp),
        scenarioLmnpIsole: true, fraisCfeEstimes: h.cfeAnnuelle * inflation,
      });
    }
    return lignes;
  };
  return { plan, hypotheses: h, composantes: dotationsLmnp(plan, h.anneeBase),
    annuitePleine: dotationsLmnp(plan, h.anneeBase).reduce((s, d) => s + d.annuitePleine, 0),
    indexe: simulation(h.indexationLoyer), stable: simulation(0),
    anneeVj, vjRecettesAnnualisees, statutActuel: statutLocationMeublee((hcBase + provBase) * 12,
      h.revenusActiviteEligiblesFoyer, regles.seuilLmp),
    revisionPossible: hcBase * c.revision.irl2026 / c.revision.irl2025,
  };
}

function computeFiscalite(loyerDeclareAnnuel, loyerTotalAnnuel, charges, fiscConfig, loanInterestAnnuel) {
  const f = normaliserFiscaliteImmo(fiscConfig);

  // loyerDeclareAnnuel = loyer du bail (hors provisions) ; loyerTotalAnnuel = loyer + provisions.
  const loyerDeclare = loyerDeclareAnnuel;

  if (f.regime === 'micro-foncier') {
    // Location NUE — abattement forfaitaire 30%
    const revenuImposable = loyerDeclare * 0.70;
    const ir = revenuImposable * f.tmi;
    const ps = revenuImposable * f.ps;
    const totalImpot = ir + ps;
    return {
      regime: 'micro-foncier', type: f.type || 'nu',
      loyerAnnuel: loyerTotalAnnuel, loyerDeclare: Math.round(loyerDeclare),
      abattement: Math.round(loyerDeclare * 0.30),
      abattementPct: 30,
      revenuImposable: Math.round(revenuImposable),
      ir: Math.round(ir), ps: Math.round(ps),
      totalImpot: Math.round(totalImpot),
      monthlyImpot: Math.round(totalImpot / 12),
      tauxEffectif: loyerDeclare > 0 ? (totalImpot / loyerDeclare * 100) : 0,
    };
  }

  if (f.regime === 'micro-bic') {
    // LMNP micro-BIC — abattement forfaitaire 50%
    const revenuImposable = loyerDeclare * 0.50;
    const ir = revenuImposable * f.tmi;
    const ps = revenuImposable * f.ps;
    const totalImpot = ir + ps;
    return {
      regime: 'micro-bic', type: 'lmnp',
      loyerAnnuel: loyerTotalAnnuel, loyerDeclare: Math.round(loyerDeclare),
      abattement: Math.round(loyerDeclare * 0.50),
      abattementPct: 50,
      revenuImposable: Math.round(revenuImposable),
      ir: Math.round(ir), ps: Math.round(ps),
      totalImpot: Math.round(totalImpot),
      monthlyImpot: Math.round(totalImpot / 12),
      tauxEffectif: loyerDeclare > 0 ? (totalImpot / loyerDeclare * 100) : 0,
    };
  }

  if (f.regime === 'lmnp-amort') {
    // Sans plan comptable, aucun zéro fiscal ne peut être déduit de l'étiquette LMNP.
    return {
      regime: 'lmnp-amort', type: 'lmnp',
      loyerAnnuel: loyerTotalAnnuel, loyerDeclare: Math.round(loyerDeclare),
      abattement: 0, abattementPct: 0,
      revenuImposable: null, ir: null, ps: null, totalImpot: null, monthlyImpot: null,
      tauxEffectif: null, inconnu: true, note: 'Plan comptable absent : impôt non déterminé',
    };
  }

  // Régime réel (foncier ou BIC)
  const deductions = (charges * 12) + loanInterestAnnuel;
  const revenuImposable = Math.max(0, loyerDeclare - deductions);
  const deficit = loyerDeclare - deductions < 0 ? Math.abs(loyerDeclare - deductions) : 0;
  const deficitImputable = Math.min(deficit, 10700);
  const ir = revenuImposable * f.tmi;
  const ps = revenuImposable * f.ps;
  const totalImpot = ir + ps;
  return {
    regime: f.regime, type: f.type || 'nu',
    loyerAnnuel: loyerTotalAnnuel, loyerDeclare: Math.round(loyerDeclare),
    deductions: Math.round(deductions),
    revenuImposable: Math.round(revenuImposable),
    deficit: Math.round(deficit),
    deficitImputable: Math.round(deficitImputable),
    ir: Math.round(ir), ps: Math.round(ps),
    totalImpot: Math.round(totalImpot),
    monthlyImpot: Math.round(totalImpot / 12),
    tauxEffectif: loyerDeclare > 0 ? (totalImpot / loyerDeclare * 100) : 0,
  };
}

/**
 * Compute exit costs (capital gains tax and fees) for a property at a given sale price
 *
 * Calculates the full cost of selling a property today (or at targetDate), including:
 *   - Capital gains tax (IR + PS + sur-taxation)
 *   - Agency fees (typically 5-8%)
 *   - Mainlevée costs (loan payoff fees)
 *   - Documented building depreciation deducted (LMNP acquisition-basis adjustment)
 *   - Net equity after all exit costs
 *
 * Tax computation depends on:
 *   - Holding duration (private capital-gains holding-period allowances)
 *   - Amortissements (LMNP réel): admitted building deductions reduce acquisition basis
 *   - Regime type (micro vs réel LMNP vs foncier)
 *   - Personal tax rate (TMI) and social contribution rate (PS)
 *
 * For multi-loan properties (loanCRDs):
 *   - Distributes penalties/fees proportionally across sub-loans
 *   - IRA (Indemnité Remboursement Anticipé) calculated per sub-loan
 *
 * @param {string} loanKey - Property key (vitry, rueil, villejuif)
 * @param {number} salePrice - Assumed sale price today
 * @param {number} purchasePrice - Original purchase price
 * @param {number} holdingYears - Holding duration (affects tax rates)
 * @param {number} crdAtExit - Capital Restant Dû (total remaining loan balance)
 * @param {number} totalAmortissements - Cumulative depreciation (LMNP réel)
 * @param {string|null} targetDate - Optional target date (for scenario analysis); defaults to today
 * @param {Array|null} loanCRDs - For multi-loan: array of {name, crd, rate} for IRA per sub-loan
 * @returns {Object} { salePrice, purchasePrice, capitalGain, pvTaxBeforeAbattement, pvTax,
 *                      agencyFees, totalCosts, netEquityAfterExit, iraTotalEUR, details: {...} }
 */
// ── Villejuif : faits sourcés → grandeurs dérivées (v543) ──────────────────────────────────
/** CRD Villejuif (P1 + P2, intérêts différés compris) à une date, lu dans les tableaux LCL. */
export function villejuifCrdADate(dateISO, acte = VILLEJUIF_ACTE) {
  const pts = (acte && acte.crdTableau && acte.crdTableau.points) || {};
  const jour = String(dateISO || new Date().toISOString()).slice(0, 10);
  let d = null;
  for (const x of Object.keys(pts).sort()) { if (x <= jour) d = x; else break; }
  if (!d) return { crd: acte.deblocageActe.total, date: acte.acte.date, source: 'déblocage à l\'acte' };
  return { crd: pts[d], date: d, source: acte.crdTableau.source + ', édités le ' + acte.crdTableau.edite };
}

/**
 * Fenêtre de la clause SADEV : date RÉELLE d'achèvement + 5 ans (acte p.18). Tant que
 * l'achèvement n'est pas constaté, la fenêtre repose sur la date contractuelle et se dit
 * provisoire — la date « 2033-06 » écrite en dur ne pouvait pas le dire.
 */
export function sadevFenetre(acte = VILLEJUIF_ACTE) {
  const liv = (acte && acte.livraison) || {};
  const debut = liv.achevementReel || liv.contractuelle || null;
  if (!debut) return { debut: null, fin: null, statut: 'inconnue', base: null };
  return {
    debut,
    fin: (parseInt(debut.slice(0, 4), 10) + 5) + debut.slice(4),
    statut: liv.achevementReel ? 'établie' : 'provisoire',
    base: liv.achevementReel ? 'achèvement réel constaté' : 'scénario : achèvement à la date contractuelle',
  };
}

/** ICC applicable à une date : dernier indice PUBLIÉ à cette date si connu, sinon scénario explicite. */
export function iccADate(dateISO, acte = VILLEJUIF_ACTE) {
  const icc = acte.sadev.icc;
  const jour = String(dateISO).slice(0, 10);
  const tries = (icc.publies || []).slice().sort((a, b) => a.publieJO.localeCompare(b.publieJO));
  const publies = tries.filter((x) => x.publieJO <= jour);
  if (jour <= icc.releveLe && publies.length) {
    const x = publies[publies.length - 1];
    return { valeur: x.valeur, trimestre: x.trimestre, statut: 'publié' };
  }
  const dernier = tries[tries.length - 1];
  const ans = Math.max(0, (Date.parse(jour) - Date.parse(dernier.publieJO)) / (365.25 * 86400000));
  return { valeur: dernier.valeur * Math.pow(1 + icc.scenarioAnnuel, ans), trimestre: null,
    statut: 'scénario ' + (icc.scenarioAnnuel * 100).toFixed(0) + ' %/an depuis ' + dernier.trimestre };
}

/**
 * Capital réellement investi dans Villejuif — HORS valeur du bien. Les frais sont des coûts :
 * ils entrent dans le capital investi et le rendement, jamais dans la valeur ni le NW (les
 * soldes de trésorerie les ont déjà absorbés à la signature).
 */
export function villejuifCapitalInvesti(acte = VILLEJUIF_ACTE) {
  const r2 = (x) => Math.round(x * 100) / 100;
  const dn = acte.decompteNotarial;
  const F = acte.fraisFinancement;
  // Le décaissement Villejuif se lit à QUATRE niveaux de preuve distincts. Les additionner en un
  // seul « capital investi » (ce que faisait la v543) présentait des estimations et un montant
  // non justifié comme des coûts réellement payés. Chaque poste porte donc son statut, et le
  // total « réel/documenté » ne retient que les paiements ÉTABLIS.
  //
  //  1. PAYÉ ET DOCUMENTÉ — établi par l'acte : la part du prix réglée sur fonds propres (appels
  //     payés − déblocage LCL) et la charge augmentative EDD/RC (520 €, p.8-9).
  const cashPrix = r2(acte.appelsPayes.montant - acte.deblocageActe.total);
  const edd = acte.chargeAugmentative.montant;
  const reelDocumente = r2(cashPrix + edd);
  //  2. PROVISION PAYÉE MAIS NON DÉFINITIVE — provision de frais d'achat du décompte notarial du
  //     27/05/2026 (« sauf à parfaire ou à diminuer ») : versée à la signature, montant non arrêté.
  const provision = dn.provisionFraisAchat;
  //  3. SEULEMENT PROPOSÉ / ESTIMÉ — garanties Crédit Logement, chiffrées par la proposition LCL
  //     du 11/07/2025, non confirmées sur relevé.
  const estimePropose = r2((F.garantieP1 ? F.garantieP1.montant : 0) + (F.garantieP2 ? F.garantieP2.montant : 0));
  //  4. NON JUSTIFIÉ — frais de dossier, aucun montant rattaché à une pièce.
  const nonJustifie = F.dossier ? F.dossier.montant : 0;

  return {
    // Détail par tier, chacun avec sa source.
    tiers: [
      { cle: 'reel', libelle: 'Payé et documenté', montant: reelDocumente, statut: 'établi',
        source: 'Acte p.9 (fonds propres ' + cashPrix + ') + charge augmentative EDD/RC ' + edd + ' (p.8-9)' },
      { cle: 'provision', libelle: 'Provision notariale (payée, non définitive)', montant: provision, statut: 'payé, non définitif',
        source: 'Décompte notarial du ' + dn.date + ' — « sauf à parfaire ou à diminuer »' },
      { cle: 'estime', libelle: 'Garanties — seulement proposées', montant: estimePropose, statut: 'estimé',
        source: 'Proposition commerciale LCL du 11/07/2025' },
      { cle: 'nonJustifie', libelle: 'Frais de dossier — non justifiés', montant: nonJustifie, statut: 'non justifié',
        source: 'Aucune pièce (proposition : 1 500 €)' },
    ],
    // « Réel/documenté » = paiements établis UNIQUEMENT.
    reelDocumente,
    cashPrix,
    depotReservationInclus: acte.appelsPayes.dontDepotReservation,
    quotePartEDD: edd,
    provision,
    estimePropose,
    nonJustifie,
    // Scénario estimatif : additionne les quatre tiers. À lire comme une borne haute, pas un fait.
    scenarioEstimatif: r2(reelDocumente + provision + estimePropose + nonJustifie),
    // Pour la clause SADEV — frais d'ACQUISITION acquittés (provision + EDD), distincts du forfait
    // fiscal de 7,5 %. Ces 520 € sont comptés ICI et dans `reelDocumente` sans double emploi : les
    // deux servent des calculs différents (assiette SADEV vs total décaissé), jamais additionnés.
    fraisAcquisitionPourClause: r2(provision + edd),
    apportNominal: acte.apport.nominalContractuel,
    ecartApport: r2(cashPrix - acte.apport.nominalContractuel),
    ecartStatut: 'non réconcilié',
  };
}

function computeExitCosts(loanKey, salePrice, purchasePrice, holdingYears, crdAtExit, totalAmortissements, targetDate = null, loanCRDs = null) {
  const EC = EXIT_COSTS;
  const result = {
    salePrice,
    purchasePrice,
    holdingYears: Math.floor(holdingYears),

    // Plus-value brute
    pvBrute: 0,
    // Abattements
    abattementIR: 0,
    abattementPS: 0,
    pvNetteIR: 0,
    pvNettePS: 0,
    // Impôts
    ir: 0,
    ps: 0,
    surtaxe: 0,
    totalTaxPV: 0,

    // Autres frais
    agencyFee: 0,
    representantFiscal: 0,
    diagnostics: EC.diagnosticsCost,
    mainlevee: 0,
    ira: 0, // indemnités remboursement anticipé
    tvaClawback: 0,

    // Total
    totalExitCosts: 0,
    netProceeds: 0,
    netEquityAfterExit: 0,
  };

  // ESTIMATION FISCALE des frais d'acquisition : forfait de 7,5 % admis pour l'assiette de la PV
  // (art. 150 VB). Ce n'est PAS le montant réellement payé — la clause SADEV, elle, veut les frais
  // effectivement acquittés (villejuifCapitalInvesti). Les deux ne doivent plus se confondre.
  const fraisAcquisitionFiscal = purchasePrice * 0.075;

  // Si LMNP réel : les amortissements déduits sont réintégrés (loi finances 2025)
  const amortReintegration = (EC[loanKey] && EC[loanKey].lmnpAmortReintegration && totalAmortissements > 0)
    ? totalAmortissements : 0;

  // Plus-value brute = prix vente - (prix achat + frais + travaux) + réintégration amortissements
  result.pvBrute = salePrice - (purchasePrice + fraisAcquisitionFiscal) + amortReintegration;
  result.fraisAcquisitionFiscal = Math.round(fraisAcquisitionFiscal);
  result.amortReintegration = amortReintegration; // v475 — exposé pour l'affichage de l'assiette

  if (result.pvBrute > 0) {
    const years = Math.floor(holdingYears);

    // Calcul abattement IR
    let totalAbattIR = 0;
    for (const bracket of EC.irAbattement) {
      for (let y = bracket.fromYear; y <= bracket.toYear && y <= years; y++) {
        totalAbattIR += bracket.ratePerYear;
      }
    }
    if (years >= 22) totalAbattIR = 1;  // Exonéré IR après 22 ans
    // AUD-014: safety clamp to ensure totalAbattIR never exceeds 1
    totalAbattIR = Math.min(1, totalAbattIR);
    result.abattementIR = totalAbattIR;

    // Calcul abattement PS
    let totalAbattPS = 0;
    for (const bracket of EC.psAbattement) {
      for (let y = bracket.fromYear; y <= bracket.toYear && y <= years; y++) {
        totalAbattPS += bracket.ratePerYear;
      }
    }
    if (years >= 30) totalAbattPS = 1;  // Exonéré PS après 30 ans
    // AUD-014: safety clamp to ensure totalAbattPS never exceeds 1
    totalAbattPS = Math.min(1, totalAbattPS);
    result.abattementPS = totalAbattPS;

    // PV nettes après abattement
    result.pvNetteIR = result.pvBrute * (1 - result.abattementIR);
    result.pvNettePS = result.pvBrute * (1 - result.abattementPS);

    // IR sur PV
    result.ir = Math.round(result.pvNetteIR * EC.irRate);

    // PS sur PV
    result.ps = Math.round(result.pvNettePS * EC.psRate);

    // Surtaxe (sur PV nette IR — si > 50K)
    if (result.pvNetteIR > 50000) {
      for (const bracket of EC.surtaxe) {
        if (result.pvNetteIR >= bracket.from) {
          result.surtaxe = Math.round(result.pvNetteIR * bracket.rate);
        }
      }
    }

    result.totalTaxPV = result.ir + result.ps + result.surtaxe;
  }

  // Frais d'agence — désactivé (vente en direct sans agence)
  // result.agencyFee = Math.round(salePrice * EC.agencyFeePct);
  result.agencyFee = 0;

  // Frais de mainlevée si CRD > 0
  if (crdAtExit > 0) {
    // Mainlevée calculée sur le capital initial (approximation : on utilise le purchase price)
    result.mainlevee = Math.round(EC.mainleveeFixe + purchasePrice * EC.mainleveePct);
  }

  // IRA — Indemnités de remboursement anticipé
  // min(6 mois d'intérêts, 3% du CRD) par prêt — PTZ et Action Logement exemptés
  if (crdAtExit > 0 && EC.iraMonthsInterest) {
    const exemptTypes = EC.iraExemptTypes || [];
    if (loanCRDs && loanCRDs.length > 0) {
      // Per-loan IRA calculation
      let totalIRA = 0;
      for (const loan of loanCRDs) {
        /**
         * IRA exemption detection: explicit field takes precedence over string matching.
         * 1. Check loan.iraExempt boolean field first (explicit declaration)
         * 2. Fall back to string matching against exemptTypes if field not present
         * This allows data.js to declare exemptions declaratively while maintaining
         * backward compatibility with loans identified by name pattern matching.
         */
        const isExempt = loan.iraExempt !== undefined
          ? !!loan.iraExempt
          : exemptTypes.some(t => (loan.name || '').toLowerCase().includes(t));
        if (isExempt || loan.crd <= 0) continue;
        const sixMonthsInterest = loan.crd * (loan.rate || 0) / 12 * EC.iraMonthsInterest;
        const threePctCRD = loan.crd * EC.iraPctCRD;
        totalIRA += Math.min(sixMonthsInterest, threePctCRD);
      }
      result.ira = Math.round(totalIRA);
    } else {
      // Fallback: estimate on total CRD with average rate
      const IC = IMMO_CONSTANTS;
      const loanConfig = IC.loans && IC.loans[loanKey];
      const rate = loanConfig ? (loanConfig.rate || 0.02) : 0.02;
      const sixMonthsInterest = crdAtExit * rate / 12 * EC.iraMonthsInterest;
      const threePctCRD = crdAtExit * EC.iraPctCRD;
      result.ira = Math.round(Math.min(sixMonthsInterest, threePctCRD));
    }
  }

  // TVA clawback (Vitry uniquement) — obligation 10 ans depuis LIVRAISON (pas acte)
  // v458 — exception « naissance » acquise (26/08/2026) : plus AUCUN complément de TVA à
  // provisionner → le clawback disparaît des frais de sortie.
  if (loanKey === 'vitry' && EC.vitry && EC.vitry.tvaReduite && !EC.vitry.tvaReduite.exceptionAcquise) {
    const tva = EC.vitry.tvaReduite;
    // L'obligation TVA 5.5% court depuis la livraison VEFA, pas depuis l'acte
    const livraisonStr = tva.dateLivraison || '2025-07';
    const [livY, livM] = livraisonStr.split('-').map(Number);
    const now = targetDate || new Date();
    const yearsSinceLivraison = (now.getFullYear() - livY) + (now.getMonth() + 1 - livM) / 12;
    if (yearsSinceLivraison < tva.dureeEngagement) {
      // AUD-008: use Math.ceil instead of Math.floor to avoid aggressive rounding down
      const yearsRemaining = Math.ceil(tva.dureeEngagement - yearsSinceLivraison);
      const diffTVA = tva.prixHTApprox * (tva.tauxNormal - tva.tauxReduit);
      result.tvaClawback = Math.round(diffTVA * yearsRemaining / tva.dureeEngagement);
    }
  }

  // ── Clause de restitution SADEV 94 (Villejuif), appliquée comme l'acte l'écrit (v543) ──
  // Acte p.18. Fenêtre : 5 ans à compter de la date RÉELLE d'achèvement (sadevFenetre — provisoire
  // tant qu'il n'est pas constaté). Base : prix TTC × ICC de révision / ICC de base, la base étant
  // le dernier indice connu à la signature et la révision le dernier publié au jour de la revente
  // (iccADate : publié si connu, scénario explicite sinon). Déductions : travaux de l'acquéreur
  // (non renseignés → 0, et dit), frais d'acquisition ACQUITTÉS (décompte notarial — pas le
  // forfait fiscal de 7,5 %) et impôt sur la plus-value.
  result.restitutionSADEV = 0;
  result.clauseSADEVActive = false;
  result.sadevDetail = null;
  if (loanKey === 'villejuif' && VILLEJUIF_ACTE) {
    const fen = sadevFenetre();
    // targetDate arrive en objet Date depuis computeExitCostsAtYear : normaliser en 'YYYY-MM-DD'.
    // Comparer au JOUR : au mois, une vente le 01/06/2033 sortait à tort d'une fenêtre qui court
    // jusqu'au 30/06/2033.
    const jourVente = targetDate
      ? (targetDate instanceof Date
        ? targetDate.getFullYear() + '-' + String(targetDate.getMonth() + 1).padStart(2, '0') + '-' + String(targetDate.getDate()).padStart(2, '0')
        : (String(targetDate).length === 7 ? String(targetDate) + '-01' : String(targetDate).slice(0, 10)))
      : null;
    if (fen.fin && jourVente && jourVente < fen.fin) {
      result.clauseSADEVActive = true;
      const S = VILLEJUIF_ACTE.sadev;
      const iccRev = iccADate(jourVente);
      const prixIndexe = purchasePrice * iccRev.valeur / S.icc.base.valeur;
      const cap = villejuifCapitalInvesti();
      const travaux = S.travauxAcquereur != null ? S.travauxAcquereur : 0;
      result.restitutionSADEV = Math.max(0, Math.round(
        salePrice - prixIndexe - travaux - cap.fraisAcquisitionPourClause - result.totalTaxPV
      ));
      result.sadevDetail = {
        fenetre: fen, iccBase: S.icc.base, iccRevision: iccRev, prixIndexe: Math.round(prixIndexe),
        fraisAcquisition: cap.fraisAcquisitionPourClause, fraisStatut: 'provision notariale (non définitive) + EDD, frais acquittés',
        travaux, travauxStatut: S.travauxAcquereur != null ? 'renseigné' : 'non renseigné (0 retenu)',
      };
    }
  }

  // v478 — clause anti-spéculative VITRY (acte 16/01/2023, 5 ans → 16/01/2028) : même
  // mécanique de restitution (plus-value au-delà du prix d'acquisition indexé ICC).
  // Aujourd'hui inopérante (280 K DVF < prix indexé ~292 K) mais datée correctement
  // dans les projections de vente antérieures à 2028.
  if (loanKey === 'vitry' && EXIT_COSTS.vitry && EXIT_COSTS.vitry.clauseAntiSpec) {
    const clV = EXIT_COSTS.vitry.clauseAntiSpec;
    const moisVenteV = targetDate
      ? (targetDate instanceof Date
        ? targetDate.getFullYear() + '-' + String(targetDate.getMonth() + 1).padStart(2, '0')
        : String(targetDate).slice(0, 7))
      : new Date().toISOString().slice(0, 7);
    if (clV.dateFin && moisVenteV < clV.dateFin) {
      result.clauseSADEVActive = true;   // clause en vigueur, même si la restitution ressort à 0
      const prixIndexeV = purchasePrice * Math.pow(1 + (clV.iccAnnuelHypothese || 0.02), Math.max(0, holdingYears));
      result.restitutionSADEV = Math.max(0, Math.round(salePrice - prixIndexeV - fraisAcquisitionFiscal - result.totalTaxPV));
    }
  }

  // Total frais de sortie
  // v477 — représentant fiscal accrédité (non-résident hors EEE, art. 244 bis A IV CGI) :
  // obligatoire dès que prix > 150K et détention < 30 ans, ~0,7% du prix (barème de place).
  // Dû même quand l'impôt PV est nul (cas Vitry : PV imposable négative, représentant dû).
  if (EC.representantFiscal && salePrice > (EC.representantFiscal.seuilPrix || 150000)
      && holdingYears < (EC.representantFiscal.exemptionDetentionAnnees || 30)) {
    result.representantFiscal = Math.round(salePrice * (EC.representantFiscal.pct || 0.007));
  }

  result.totalExitCosts = result.totalTaxPV + result.agencyFee + result.representantFiscal + result.diagnostics + result.mainlevee + result.ira + result.tvaClawback + result.restitutionSADEV;

  // Produit net = prix de vente - frais de sortie - CRD restant
  result.netProceeds = salePrice - result.totalExitCosts;
  result.netEquityAfterExit = result.netProceeds - crdAtExit;

  return result;
}

/**
 * Compute exit costs at a specific future year (exported for charts/projections)
 * Returns { totalExitCosts, netEquityAfterExit, tvaClawback, totalTaxPV, ... }
 */
export function computeExitCostsAtYear(loanKey, targetYear, projectedValue, purchasePrice, crdAtDate, totalAmortissements, loanCRDs = null) {
  const propMeta = IMMO_CONSTANTS.properties[loanKey] || {};
  const purchaseDate = propMeta.purchaseDate || '2023-01';
  const [pY, pM] = purchaseDate.split('-').map(Number);
  // AUD-003: floor negative holding years to prevent negative exit cost
  const holdingYears = Math.max(0, (targetYear - pY) + (6 - pM) / 12); // approx mid-year
  const targetDate = new Date(targetYear, 5, 1); // June 1 of target year
  return computeExitCosts(loanKey, projectedValue, purchasePrice, holdingYears, crdAtDate, totalAmortissements, targetDate, loanCRDs);
}

/**
 * Compute PV abattement schedule for years 1-30 (for tax visualization chart)
 * Returns array of {year, abattIR, abattPS, taxIR_pct, taxPS_pct, net_pct}
 */
export function computePVAbattementSchedule() {
  const EC = EXIT_COSTS;
  const schedule = [];

  for (let year = 1; year <= 30; year++) {
    // Compute abattement IR (cumulative % from brackets)
    let totalAbattIR = 0;
    for (const bracket of EC.irAbattement) {
      for (let y = bracket.fromYear; y <= bracket.toYear && y <= year; y++) {
        totalAbattIR += bracket.ratePerYear;
      }
    }
    if (year >= 22) totalAbattIR = 1; // Fully exempt after 22 years
    const abattIR = Math.min(1, totalAbattIR);

    // Compute abattement PS (cumulative % from brackets)
    let totalAbattPS = 0;
    for (const bracket of EC.psAbattement) {
      for (let y = bracket.fromYear; y <= bracket.toYear && y <= year; y++) {
        totalAbattPS += bracket.ratePerYear;
      }
    }
    if (year >= 30) totalAbattPS = 1; // Fully exempt after 30 years
    const abattPS = Math.min(1, totalAbattPS);

    // Tax percentages (on 100€ gross gain, what % goes to taxes)
    const taxIR_pct = (1 - abattIR) * EC.irRate * 100;
    const taxPS_pct = (1 - abattPS) * EC.psRate * 100;
    const totalTax_pct = taxIR_pct + taxPS_pct;
    const net_pct = 100 - totalTax_pct;

    schedule.push({
      year,
      abattIR: Math.round(abattIR * 100),
      abattPS: Math.round(abattPS * 100),
      taxIR_pct: Math.round(taxIR_pct * 100) / 100,
      taxPS_pct: Math.round(taxPS_pct * 100) / 100,
      net_pct: Math.round(net_pct * 100) / 100,
    });
  }

  return schedule;
}

// v440 — computeVillejuifRegimeComparison supprimé (dispositif Jeanbrun non retenu).

/**
 * Compute immo (real estate) view: property valuations, cash flows, wealth creation, and fiscal impact
 *
 * This is the core wealth computation for real estate assets. For each property (Vitry, Rueil, Villejuif),
 * it computes:
 *   1. Current property value (with appreciation curve from valueDate)
 *   2. Monthly revenues: loyer (rent) + parking + charges locataire (tenant charges)
 *   3. Monthly charges: loan payment + insurance + property taxes (PNO) + transfer tax (TF) + copro
 *   4. Monthly cash flow: totalRevenue - charges
 *   5. Fiscal impact: tax on rental income (regime micro-foncier, micro-BIC, or réel)
 *   6. Wealth creation breakdown:
 *      - Capital amortization: from loan schedule (principal paid down this month)
 *      - Appreciation: property value × appreciation rate / 12
 *      - Cash flow: monthly surplus (or deficit if "effort épargne")
 *   7. Exit costs: capital gains tax, notary fees, agency fees if sold today
 *   8. Loan details: for multi-loan properties, tracks sub-loan schedules and current periods
 *
 * Multi-loan support (v227+):
 *   - Properties can have vitryLoans (array of sub-loans) instead of vitry (single loan)
 *   - Uses computeMultiLoanSchedule() to merge CRDs and compute combined amortization
 *
 * Conditional properties (not signed / not delivered):
 *   - If conditional: no cash flow, no capital amortization → only appreciation counts
 *
 * @param {Object} portfolio - Portfolio data from data.js
 * @param {Object} fx - Current FX rates (for multi-currency handling)
 * @returns {Object} { properties: [...], totalProperties, totalWealthCreation, totalYieldNet, etc. }
 */
function computeImmoView(portfolio, fx) {
  const IC = IMMO_CONSTANTS;
  const properties = [];
  const loanKeys = ['vitry', 'rueil', 'villejuif'];

  // Compute amortization schedules
  const amortSchedules = {};
  for (const key of loanKeys) {
    // Multi-loan: use vitryLoans / villejuifLoans if available
    const subLoansKey = key + 'Loans';
    if (IC.loans && IC.loans[subLoansKey]) {
      const insuranceKey = key + 'Insurance';
      const ins = IC.loans[insuranceKey] || 0;
      amortSchedules[key] = computeMultiLoanSchedule(IC.loans[subLoansKey], ins);
    } else if (IC.loans && IC.loans[key]) {
      amortSchedules[key] = computeAmortizationSchedule(IC.loans[key]);
    }
  }

  const lmnpRueil = computeProjectionLmnpRueil(portfolio, amortSchedules.rueil);
  const lmnpAnneeCourante = lmnpRueil?.indexe.find(l => l.annee === new Date().getFullYear());

  // Helper to build property with fiscal data
  function buildProperty(name, owner, propData, chargesConfig, loanKey, conditional) {
    // ── Dynamic property valuation with phase-specific appreciation ──
    // Property value evolves from valueDate using appreciation rate (compound monthly)
    // Supports both constant appreciation and phase-specific rates (e.g., different rates for years 1-5 vs 5+)
    //
    // Algorithm:
    //   1. If no valueDate or appreciation rate: use static propData.value
    //   2. Otherwise, iterate month-by-month from valueDate to today
    //   3. For each month, check if we're in a specific appreciation phase
    //   4. Apply phase-specific rate (if available) or default appreciation rate
    //   5. Compound: val = val × (1 + rate/12) each month
    //
    // This allows modeling: acquisition at 500k (Jan 2024), appreciates 2% Year 1, then 1% Year 2+
    const propMeta0 = IC.properties[loanKey] || {};
    const appreciationRate0 = propMeta0.appreciation || 0;
    let currentValue = propData.value;
    const valueDateStr = propData.valueDate || null;
    if (valueDateStr && appreciationRate0 > 0) {
      const [vy, vm] = valueDateStr.split('-').map(Number);
      const now0 = new Date();
      const monthsSinceRef = (now0.getFullYear() - vy) * 12 + (now0.getMonth() + 1 - vm);
      if (monthsSinceRef > 0) {
        // Use phase-specific rates if available (e.g., different appreciation by year)
        const phases = propMeta0.appreciationPhases || [];
        let val = propData.value;
        let refYear = vy;
        let refMonth = vm;
        for (let m = 0; m < monthsSinceRef; m++) {
          const yr = refYear + Math.floor((refMonth + m - 1) / 12);
          let rate = appreciationRate0;
          // Check if current month falls into a phase with custom rate
          for (const ph of phases) { if (yr >= ph.start && yr <= ph.end) { rate = ph.rate; break; } }
          val *= (1 + rate / 12);
        }
        currentValue = Math.round(val);
      }
    }
    // v543 — VEFA avant livraison : la valeur PORTÉE est le COÛT ENGAGÉ, rien d'autre.
    //   Le modèle v358 ajoutait aux appels payés une plus-value latente « au prorata de
    //   l'avancement » (~26,8 k€) sous le libellé « coût engagé » : un mark-to-progress, pas un
    //   coût. Il reste calculé ici, nommé comme tel, et n'entre dans aucun total.
    //   `_deliveredValue` = valeur de marché estimée du bien livré (projection post-livraison).
    const _deliveredValue = currentValue;
    const _acteVJ = (loanKey === 'villejuif' && VILLEJUIF_ACTE) ? VILLEJUIF_ACTE : null;
    let _valeurHybride = null;
    let _pvHybride = 0;
    if (propData.underConstruction) {
      const _appels = _acteVJ ? _acteVJ.appelsPayes.montant : (propData.appelsPayes || 0);
      const _price = _acteVJ ? _acteVJ.prix.ttc : (propData.contractPrice || _appels);
      const _completion = _price > 0 ? Math.min(1, _appels / _price) : 0;
      _pvHybride = Math.round(Math.max(0, _deliveredValue - _price) * _completion);
      _valeurHybride = _appels + _pvHybride;
      currentValue = _appels;
    }
    // Replace propData.value with currentValue everywhere below
    const _val = currentValue;
    const _refValue = propData.value;
    const _refDate = valueDateStr;

    // ── Monthly charges computation ──
    // v458 — la TF mensuelle vient du BARÈME pluriannuel quand il existe (fiscalite.<bien>.tfSchedule) :
    // le passage 1 320 → 1 950 €/an en 2028 se fera tout seul au changement d'année.
    const fcfgProp = IC.fiscalite && IC.fiscalite[loanKey];
    if (fcfgProp && fcfgProp.tfSchedule) {
      const tfAn = tfAnnuelleFromSchedule(new Date().getFullYear(), fcfgProp.tfSchedule);
      if (tfAn != null) chargesConfig = { ...chargesConfig, tf: Math.round(tfAn / 12 * 100) / 100 };
    }
    // Total charges: loan payment (principal + interest) + insurance + property taxes + transfer tax + copro
    const charges = chargesConfig.pret + chargesConfig.assurance + chargesConfig.pno + chargesConfig.tf + chargesConfig.copro;

    // ── Monthly revenue computation ──
    // v458 — bail pas encore effectif (propData.bail.debut dans le futur) : occupation à titre
    // gratuit → ZÉRO revenu, charges réelles maintenues (CF négatif honnête). Vitry : bail signé
    // au 10/10/2026 — avant cette date le bien ne rapporte rien.
    const bailProp = propData.bail;
    const bailActif = !bailProp || !bailProp.debut || (new Date().toISOString().slice(0, 10) >= bailProp.debut);
    // loyerHC: base rent (excluding tenant charges provision, e.g., "€1200 HC")
    const enc = propData.encaissements;
    const encaissements = enc && enc.depuis <= new Date().toISOString().slice(0, 10)
      && Number.isFinite(enc.mensuel) && enc.mensuel >= 0
      && Number.isFinite(enc.contrat) && enc.contrat >= 0 && Number.isFinite(enc.cash) && enc.cash >= 0
      && Math.abs(enc.contrat + enc.cash - enc.mensuel) < 0.005 ? enc : null;
    const chargesLoc = (encaissements || bailActif) ? (propData.chargesLocataire || 0) : 0;
    // L'encaissement confirmé prime sur l'ancien bail. Les provisions restent une hypothèse
    // explicite ; la ventilation contrat/cash ne détermine aucune exonération fiscale.
    const loyerHC = encaissements ? Math.max(0, encaissements.mensuel - chargesLoc)
      : bailActif ? (propData.loyerHC !== undefined ? propData.loyerHC : (propData.loyer || 0)) : 0;
    // Aucun loyer de stationnement additionnel n'est inventé : le total propriétaire fait foi.
    const parking = 0;
    const loyer = loyerHC;
    const totalRevenue = loyer + chargesLoc;         // Full revenue including charges provision

    // Monthly cash flow: totalRevenue - charges (can be negative if effort épargne)
    const cf = totalRevenue - charges;
    const amort = amortSchedules[loanKey];

    // Fiscal: use explicit declared amount if available, else all rent is declared
    const loyerDeclareAnnuel = encaissements ? loyerHC * 12 : bailActif
      ? (propData.loyerDeclare ? propData.loyerDeclare * 12 : loyerHC * 12)
      : 0;   // v458 — pas de bail effectif → rien à déclarer (prorata 2026 : voir vitryImpotForecast)
    const loyerTotalAnnuel = totalRevenue * 12;

    // Fiscal calculation
    const loanInterestAnnuel = amort
      ? amort.schedule.slice(amort.currentIdx, amort.currentIdx + 12).reduce((s, r) => s + r.interest, 0)
      : 0;
    // Charges déductibles : PNO + TF + copro + assurance emprunteur (pour régime réel)
    let deductibleCharges = chargesConfig.pno + chargesConfig.tf + chargesConfig.copro + chargesConfig.assurance;
    // v458 — réel foncier Vitry : TF déductible = TF − TEOM (récupérée sur le locataire),
    // copro limitée à la part NON récupérable (totale − (provisions − TEOM)), + forfait
    // gestion 20 €/an. Les avances/fonds travaux (284 €/an) restent NON déductibles.
    if (fcfgProp && fcfgProp.teomAnnuelle != null) {
      const coproNonRecup = fcfgProp.coproRecuperableAnnuelle != null
        ? Math.max(0, (fcfgProp.coproAnnuelle || chargesConfig.copro * 12) - fcfgProp.coproRecuperableAnnuelle)
        : (fcfgProp.coproAnnuelle != null && fcfgProp.provisionsLocataireAnnuelles != null)
          ? Math.max(0, fcfgProp.coproAnnuelle - Math.max(0, fcfgProp.provisionsLocataireAnnuelles - fcfgProp.teomAnnuelle))
          : chargesConfig.copro * 12;
      const assurAL = (IC.loans.vitryLoans && IC.loans.vitryLoans[0] && IC.loans.vitryLoans[0].insuranceMonthly || 0);
      deductibleCharges = chargesConfig.pno + Math.max(0, chargesConfig.tf - fcfgProp.teomAnnuelle / 12)
        + coproNonRecup / 12 + chargesConfig.assurance + assurAL + (fcfgProp.gestionForfaitAnnuel || 0) / 12;
    }
    let fisc = IC.fiscalite && IC.fiscalite[loanKey]
      ? computeFiscalite(loyerDeclareAnnuel, loyerTotalAnnuel, deductibleCharges, IC.fiscalite[loanKey], loanInterestAnnuel)
      : null;
    if (loanKey === 'rueil' && lmnpAnneeCourante) {
      const l = lmnpAnneeCourante;
      fisc = { ...fisc, inconnu: false, estimation: true, annee: l.annee,
        loyerAnnuel: l.recettes, loyerDeclare: Math.round(l.recettes),
        deductions: Math.round(l.recettes - l.imposable), revenuImposable: Math.round(l.imposable),
        ir: Math.round(l.ir), ps: Math.round(l.ps), totalImpot: Math.round(l.impot), monthlyImpot: l.impot / 12,
        tauxEffectif: l.recettes > 0 ? l.impot / l.recettes * 100 : 0,
        note: 'Estimation annuelle Rueil isolé : plan ELM, charges et TMI hypothétiques ; statut du foyer distinct.' };
    }
    const cfNetFiscal = loanKey === 'rueil' && lmnpAnneeCourante
      ? lmnpAnneeCourante.cfApresImpot / 12
      : fisc?.monthlyImpot == null ? null : cf - fisc.monthlyImpot;

    // Use computed CRD from amort schedule if available (more accurate than static snapshot)
    // Daily proration: interpolate CRD between monthly schedule entries so equity
    // changes smoothly day-by-day instead of jumping on the 1st of each month.
    let computedCRD;
    if (amort && amort.schedule.length > 0) {
      const idx = amort.currentIdx;
      const currentRow = amort.schedule[idx];
      if (currentRow) {
        // CRD at start of current month (before this month's payment)
        const crdBefore = idx > 0
          ? amort.schedule[idx - 1].remainingCRD
          : currentRow.remainingCRD + currentRow.principal; // reconstruct initial CRD
        // CRD at end of current month (after payment)
        const crdAfter = currentRow.remainingCRD;
        // Interpolate: day 1 → crdBefore, last day → ~crdAfter
        const now = new Date();
        const dom = now.getDate();
        const dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
        computedCRD = crdBefore - (crdBefore - crdAfter) * ((dom - 1) / dim);
      } else {
        computedCRD = propData.crd;
        console.warn('[immo] CRD fallback statique (snapshot data.js/Supabase, potentiellement périmé) pour', name, '- ligne du tableau d\'amortissement introuvable pour le mois courant');
      }
    } else {
      computedCRD = propData.crd;
      console.warn('[immo] CRD fallback statique (snapshot data.js/Supabase, potentiellement périmé) pour', name, '- tableau d\'amortissement indisponible');
    }
    // v543 — VEFA en construction : CRD = total restant dû des tableaux LCL (P1 + P2, intérêts
    // différés compris) à la dernière échéance passée. Le tableau paramétrique modélise un
    // déblocage intégral qui n'a pas eu lieu.
    let crdDate = null;
    if (propData.underConstruction) {
      if (_acteVJ) {
        const _c = villejuifCrdADate(new Date().toISOString());
        computedCRD = _c.crd; crdDate = _c.date;
      } else {
        computedCRD = propData.drawnToDate || 0;
      }
    }

    // Loan details for detail panel
    /**
     * Get current period payment for multi-period loans (variable rate/amortization)
     *
     * Multi-period loans have different payment amounts across periods, e.g.:
     *   Period 1 (months 0-60): 300 EUR/month (interest-only or partial amortization)
     *   Period 2 (months 60-300): 400 EUR/month (full amortization)
     *
     * Algorithm:
     *   1. If loan has monthlyPayment, it's a standard constant-payment loan → return it
     *   2. Parse loan.startDate to get start year/month
     *   3. Calculate months elapsed from start date to today
     *   4. Iterate through loan.periods, accumulating months until we exceed elapsed months
     *   5. Return the payment amount for the current period
     *   6. If past all periods, return the last period's payment
     *
     * @param {Object} loan - Loan object with optional periods array: [{months, payment}, ...]
     * @returns {number} Current monthly payment amount
     */
    function getCurrentPeriodPayment(loan) {
      if (loan.monthlyPayment) return loan.monthlyPayment;
      if (!loan.periods || !loan.startDate) return 0;
      const [sy, sm] = loan.startDate.split('-').map(Number);
      const now = new Date();
      const monthsElapsed = (now.getFullYear() - sy) * 12 + (now.getMonth() + 1 - sm);
      let cumMonths = 0;
      for (const p of loan.periods) {
        cumMonths += p.months;
        if (monthsElapsed < cumMonths) return p.payment;
      }
      // Past all periods → return last period payment
      return loan.periods[loan.periods.length - 1].payment;
    }

    /**
     * Find current period index in multi-period loan (0-based)
     *
     * Returns the index (0, 1, 2, ...) of which period the loan is currently in.
     * Used for UI highlighting and period-specific analytics.
     *
     * @param {Object} loan - Loan object with periods array
     * @returns {number} Current period index (0-based), or -1 if no periods or not started
     */
    function getCurrentPeriodIndex(loan) {
      if (!loan.periods || !loan.startDate) return -1;
      const [sy, sm] = loan.startDate.split('-').map(Number);
      const now = new Date();
      const monthsElapsed = (now.getFullYear() - sy) * 12 + (now.getMonth() + 1 - sm);
      let cumMonths = 0;
      for (let i = 0; i < loan.periods.length; i++) {
        cumMonths += loan.periods[i].months;
        if (monthsElapsed < cumMonths) return i;
      }
      return loan.periods.length - 1;
    }

    const subLoansKey = loanKey + 'Loans';
    let loanDetails = [];
    if (IC.loans && IC.loans[subLoansKey]) {
      loanDetails = IC.loans[subLoansKey].map(l => ({
        name: l.name, principal: l.principal, rate: l.rate,
        durationMonths: l.durationMonths,
        monthlyPayment: getCurrentPeriodPayment(l),
        periods: l.periods || null,           // pass full schedule for render
        currentPeriodIndex: getCurrentPeriodIndex(l),  // which period we're in now
        startDate: l.startDate || null,
        insuranceMonthly: l.insuranceMonthly || 0,
      }));
    } else if (IC.loans && IC.loans[loanKey]) {
      const l = IC.loans[loanKey];
      loanDetails = [{ name: 'Prêt principal', principal: l.principal, rate: l.rate,
        durationMonths: l.durationMonths, monthlyPayment: l.monthlyPayment,
        periods: null, currentPeriodIndex: -1, startDate: l.startDate || null,
        insuranceMonthly: l.insurance || 0 }];
    }

    // ── Exit costs at current date ──
    const propMeta = IC.properties[loanKey] || {};
    const purchasePrice = propMeta.purchasePrice || propMeta.totalOperation || propData.value;
    const purchaseDateStr = propMeta.purchaseDate || '2023-01';
    const [py, pm] = purchaseDateStr.split('-').map(Number);
    const now = new Date();
    const holdingYears = (now.getFullYear() - py) + (now.getMonth() + 1 - pm) / 12;
    // Estimate total amortissements (LMNP réel) — from lmnpStartDate, not purchaseDate
    const fiscConfig2 = IC.fiscalite && IC.fiscalite[loanKey];
    const fiscType = fiscConfig2 ? fiscConfig2.type : 'nu';
    let lmnpYears = holdingYears;
    if (fiscType === 'lmnp' && fiscConfig2 && fiscConfig2.lmnpStartDate) {
      const [ly, lm] = fiscConfig2.lmnpStartDate.split('-').map(Number);
      lmnpYears = Math.max(0, (now.getFullYear() - ly) + (now.getMonth() + 1 - lm) / 12);
    }
    // Aujourd'hui : seules les déductions immobilières déjà documentées, pas les dotations
    // comptables futures ni le mobilier. La valeur d'entrée LMNP ne remplace pas le prix d'achat.
    const totalAmort = loanKey === 'rueil' && lmnpRueil
      ? lmnpRueil.plan.confirme.amortImmobilierDeduit2025
      : fiscType === 'lmnp' ? Math.round((purchasePrice * 0.80) * 0.02 * Math.max(0, lmnpYears)) : 0;
    // Build per-loan CRDs for IRA computation
    let loanCRDs = null;
    if (amort && amort.subSchedules) {
      const subLoansConfig = IC.loans[loanKey + 'Loans'] || [];
      loanCRDs = amort.subSchedules.map((sub, i) => {
        const lastRow = sub.schedule[sub.schedule.length - 1];
        // Find current month row
        const nowStr = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
        const currentRow = sub.schedule.find(r => r.date === nowStr) || sub.schedule.find(r => r.date >= nowStr) || lastRow;
        return {
          name: sub.name,
          crd: currentRow ? currentRow.remainingCRD : 0,
          rate: subLoansConfig[i] ? subLoansConfig[i].rate : 0,
          // v347 — propager le flag déclaratif : sans lui, le fallback string-match
          // 'action logement'.includes('action-logement') échoue (espace vs tiret) → IRA
          // facturée à tort sur Action Logement / PTZ (exempts).
          iraExempt: subLoansConfig[i] ? subLoansConfig[i].iraExempt : undefined,
        };
      });
    } else if (IC.loans && IC.loans[loanKey]) {
      loanCRDs = [{ name: 'Prêt principal', crd: computedCRD, rate: IC.loans[loanKey].rate || 0 }];
    }
    // v543 — VEFA en construction : pas de frais de sortie modélisés (revente avant livraison non
    // démontrée par l'acte — hypothèse à confirmer) ; équité nette = équité au coût engagé.
    const exitCosts = propData.underConstruction
      ? { netEquityAfterExit: _val - computedCRD, totalExitCosts: 0, iraTotal: 0, pvImmoTax: 0, agencyFee: 0 }
      : computeExitCosts(loanKey, _val, purchasePrice, holdingYears, computedCRD, totalAmort, null, loanCRDs);

    // ── PV Abattement schedule (for chart visualization) ──
    const pvAbattementSchedule = computePVAbattementSchedule();

    // ── Wealth creation breakdown (three components) ──
    // 1. Capital amortization: monthly principal repayment (reduces CRD, increases equity)
    const currentAmortRow = amort ? amort.schedule[amort.currentIdx] : null;
    const capitalAmortiMois = currentAmortRow ? currentAmortRow.principal : 0;

    // 2. Appreciation: property value growth from market appreciation rate
    // v347 — utiliser le taux de la PHASE de l'année courante (comme la projection L3067),
    // pas le taux lissé annuel. Avant : Vitry affichait 1,5% (lissé) au lieu de 1,0% (phase 2026)
    // → création de richesse surestimée (~+150€/mois au total sur les 3 biens).
    const _apMeta = IC.properties[loanKey] || {};
    const _apYear = new Date().getFullYear();
    let appreciationRate = _apMeta.appreciation || 0;
    for (const ph of (_apMeta.appreciationPhases || [])) { if (_apYear >= ph.start && _apYear <= ph.end) { appreciationRate = ph.rate; break; } }
    const appreciationMois = _val * appreciationRate / 12;

    // 3. Cash flow: monthly surplus (negative if "effort épargne" — self-funded repairs/costs)
    // For conditional properties (VEFA under construction, not yet delivered): NO monthly wealth
    // creation at all — no rent (CF), no principal repayment (franchise), and no market appreciation.
    // v362 (BUG-065): previously appreciation was still counted (appreciationMois applied to the
    // carrying value = construction cost + recognized discount). That was spurious: (1) since v543 the
    // carrying value is the engaged cost only (no latent gain), and
    // (2) a unit not yet delivered doesn't accrue realized market appreciation month by month.
    // So zero all three flow components for conditional, consistent with CF/loyer aggregates.
    // v473 — flux REEL actuel d'un bien conditionnel (VEFA) : pas de loyer ni de
    // mensualité pendant la franchise, mais l'assurance emprunteur (CACI) est
    // prélevée depuis la signature de l'offre. Seul flux mensuel réel aujourd'hui,
    // exposé via cfReel (le cf reste la projection post-livraison, hors agrégats).
    const cfReel = conditional
      ? -((IC.loans[loanKey + 'Loans'] || []).reduce((s3, l) => s3 + (l.insuranceMonthly || 0), 0))
      : cf;

    // v508 — le flux d'un bien en VEFA n'est pas nul : l'assurance emprunteur est prélevée
    // depuis la signature. La mettre à 0 ici alors que `totalCF` compte ce même `cfReel`
    // (décision v473) faisait diverger les deux agrégats de la page : la création de richesse
    // annonçait 1 789 €/mois en ignorant 51 €/mois réellement décaissés. On reprend `cfReel`,
    // qui vaut `cf` pour un bien livré — donc aucun changement pour Vitry et Rueil.
    // Le capital amorti et l'appréciation restent à zéro : rien n'est remboursé pendant la
    // franchise, et un lot non livré n'accumule pas d'appréciation de marché (BUG-065).
    const wealthCF = cfReel;
    const wealthCapital = conditional ? 0 : capitalAmortiMois;
    const wealthAppreciation = conditional ? 0 : appreciationMois;

    // Total wealth creation = capital amortization + appreciation + cashflow
    const wealthCreationComputed = wealthCapital + wealthAppreciation + wealthCF;

    return {
      name, owner, conditional: conditional || false,
      cfReel,
      value: _val, referenceValue: _refValue, valueDate: _refDate,
      deliveredValue: _deliveredValue, // v357 — valeur de marché livrée (= value hors VEFA ; sert à la projection)
      valeurHybride: _valeurHybride,          // v543 — mark-to-progress, HORS patrimoine (null hors VEFA)
      plusValueHybride: _pvHybride,
      crdDate,                                // v543 — date de la ligne de tableau LCL retenue (VEFA)
      horizons: propData.underConstruction ? {
        coutEngage: { actif: _val, dette: computedCRD, equity: _val - computedCRD, date: crdDate, dansNW: true,
          definition: 'Appels de fonds réellement payés − capital restant dû (intérêts différés compris)',
          source: 'Acte p.9 (appels) ; tableaux LCL édités le 03/07/2026 (CRD)' },
        hybride: { actif: _valeurHybride, dette: computedCRD, equity: _valeurHybride == null ? null : _valeurHybride - computedCRD, dansNW: false,
          definition: 'Mark-to-progress : coût engagé + plus-value latente estimée × avancement des appels — un modèle, pas un coût',
          source: 'Calcul du tableau de bord' },
        marcheLivraison: { actif: _deliveredValue, date: propData.valueDate || null, dansNW: false,
          definition: 'Valeur de marché estimée du bien une fois livré',
          source: 'Prix affichés des lots comparables du même immeuble (08/2026), appréciation phasée' },
        realisable: { actif: null, statut: 'non établie', dansNW: false,
          definition: 'Ce qu\'une cession rapporterait réellement à la date considérée',
          source: 'Avant livraison : cession non démontrée par l\'acte (hypothèse à confirmer). Après achèvement réel : gain plafonné par la clause SADEV pendant 5 ans.' },
      } : null,
      capitalInvesti: _acteVJ ? villejuifCapitalInvesti() : null,
      engagedCapital: _val - computedCRD, // capital réellement engagé (cash-basis)
      crd: computedCRD, equity: _val - computedCRD,
      ltv: (computedCRD / _val * 100),
      monthlyPayment: chargesConfig.pret + chargesConfig.assurance,
      monthlyPret: chargesConfig.pret,
      monthlyAssurance: chargesConfig.assurance,
      loyer, loyerHC, chargesLoc, parking, totalRevenue, cf,
      // v469 — bien en VEFA : la rentabilité se calcule sur le PRIX TOTAL de l'opération
      // (contractPrice), pas sur le coût engagé à date (_val) — 1 700 €/mois rapportés à
      // 141 K de versements donnaient un « 14,5 % brut » absurde ; sur 336 330 € : ~6,1 %.
      yieldGross: (totalRevenue * 12 / (propData.underConstruction && propData.contractPrice ? propData.contractPrice : _val) * 100),
      yieldNet: (cf * 12 / (propData.underConstruction && propData.contractPrice ? propData.contractPrice : _val) * 100),
      yieldNetFiscal: cfNetFiscal != null ? (cfNetFiscal * 12 / (propData.underConstruction && propData.contractPrice ? propData.contractPrice : _val) * 100) : null,
      wealthCreation: Math.round(wealthCreationComputed),
      wealthBreakdown: {
        capitalAmorti: Math.round(wealthCapital),
        appreciation: Math.round(wealthAppreciation),
        cashflow: Math.round(wealthCF),
        effortEpargne: wealthCF < 0 ? Math.round(Math.abs(wealthCF)) : 0,
      },
      endYear: IC.prets[loanKey + 'End'],
      charges,
      chargesDetail: { ...chargesConfig },
      loanKey,
      bail: propData.bail || null,           // v458 — bail réel (dates, dépôt, IRL, option travaux)
      loyerHCContractuel: propData.loyerHC || 0,          // v460 — pour l'état vide pré-bail (UX)
      chargesLocContractuel: propData.chargesLocataire || 0,
      bailActif,                              // v458 — false avant la prise d'effet (revenus coupés)
      encaissements,
      lmnpProjection: loanKey === 'rueil' ? lmnpRueil : null,
      loanDetails,
      fiscalite: fisc,
      cfNetFiscal,
      purchasePrice,
      propertyMeta: IC.properties[loanKey] || {},
      loanInterestAnnuel,
      deductibleChargesAnnuel: deductibleCharges * 12,
      loyerDeclareAnnuel,
      exitCosts,
      pvAbattementSchedule,
    };
  }

  properties.push(buildProperty('Vitry-sur-Seine', 'Amine', portfolio.amine.immo.vitry, IC.charges.vitry, 'vitry'));
  properties.push(buildProperty('Rueil-Malmaison', 'Nezha', portfolio.nezha.immo.rueil, IC.charges.rueil, 'rueil'));
  properties.push(buildProperty('Villejuif (VEFA)', 'Nezha', portfolio.nezha.immo.villejuif, IC.charges.villejuif, 'villejuif', true));

  // ── Yearly interest schedule per loan (for fiscal simulation) ──
  function yearlyInterestFromSchedule(amortObj) {
    const yearly = {};
    if (!amortObj || !amortObj.schedule) return yearly;
    // Use the combined schedule directly — each row has a date field "YYYY-MM"
    for (let i = 0; i < amortObj.schedule.length; i++) {
      const row = amortObj.schedule[i];
      const y = parseInt(row.date.split('-')[0]);
      yearly[y] = (yearly[y] || 0) + row.interest;
    }
    return yearly;
  }

  const yearlyInterest = {};
  for (const key of loanKeys) {
    yearlyInterest[key] = yearlyInterestFromSchedule(amortSchedules[key]);
  }

  // Attach yearlyInterest and fiscal sim config to properties
  properties.forEach(prop => {
    prop.yearlyInterest = yearlyInterest[prop.loanKey] || {};
    // Vitry-specific fiscal simulation config
    if (prop.loanKey === 'vitry') {
      const propMeta = IC.properties.vitry || {};
      const april = IC.loans.vitryInsuranceAPRIL || {};
      const alInsurance = (IC.loans.vitryLoans && IC.loans.vitryLoans[0]) ? IC.loans.vitryLoans[0].insuranceMonthly * 12 : 0;
      const vitryProp = portfolio.amine.immo.vitry;

      /**
       * Vitry fiscal config derivation logic:
       *
       * contractStartMonth: Derived from property delivery date + rental start offset
       *   - deliveryDate in propMeta: '2025-07' (July 2025)
       *   - Rental contract starts ~9 months later in April 2026 (month 4)
       *   - General formula: (deliveryMonth + offsetMonths - 1) % 12 + 1
       *   - For Vitry: (7 + 9 - 1) % 12 + 1 = 4 (April) ✓
       *
       * tfExemptionEndYear: New construction property tax exemption lasts 2 years from delivery
       *   - deliveryDate year: 2025
       *   - TF exemption window: 2025-2026 (delivery year + 2)
       *   - Exemption ends start of year 2027 → tfExemptionEndYear = 2027
       *
       * startYear: Use delivery year as baseline (or current calendar year if later)
       *   - Reflects when the property acquisition/fiscal event begins
       */
      let contractStartMonth = 4;    // Default: April 2026
      let tfExemptionEndYear = 2027; // Default: 2 years from 2025 delivery
      let startYear = 2026;          // Default: use current/operational year

      if (propMeta.deliveryDate) {
        const [deliveryYear, deliveryMonth] = propMeta.deliveryDate.split('-').map(Number);
        // contractStartMonth: derive from delivery + 9 month offset (delivery in July → rental in April next year)
        const rentalOffsetMonths = 9;
        contractStartMonth = ((deliveryMonth + rentalOffsetMonths - 1) % 12) + 1;
        // tfExemptionEndYear: TF exemption for new construction = 2 years from delivery
        tfExemptionEndYear = deliveryYear + 2;
        // startYear: use delivery year
        startYear = deliveryYear;
      }

      prop.fiscalSimConfig = {
        loyerTotalCC: prop.encaissements ? prop.totalRevenue : (vitryProp.loyerTotalCC || propMeta.loyerObjectif || 1200),
        loyerDeclareCC: prop.encaissements ? prop.totalRevenue : (vitryProp.loyerDeclareCC || 600),
        contractStartMonth: contractStartMonth,
        tfExemptionEndYear: tfExemptionEndYear,
        startYear: startYear,
        nYears: 10,
        totalRate: (IC.fiscalite.vitry.tmi + IC.fiscalite.vitry.ps),
        tmi: IC.fiscalite.vitry.tmi,
        ps: IC.fiscalite.vitry.ps,
        totalAssuranceAnnuel: (april.annualTTC || 0) + alInsurance,
        pnoAnnuel: IC.charges.vitry.pno * 12,
        tfAnnuel: IC.charges.vitry.tf * 12,
        coproMensuel: IC.charges.vitry.copro,
      };
    }
    // Villejuif VEFA timeline
    if (prop.loanKey === 'villejuif') {
      const franchise = IC.loans.villejuifFranchise || {};
      const propMeta = IC.properties.villejuif || {};
      prop.vefaConfig = {
        franchiseMonths: franchise.months || 36,
        franchiseStart: franchise.startDate || null,
        loanDisbursed: franchise.loanDisbursed !== undefined ? franchise.loanDisbursed : true,
        deliveryDate: propMeta.deliveryDate || '2028-09',
        totalOperation: propMeta.totalOperation || 0,
        fraisDossier: franchise.fraisDossier || 0,
        drawnToDate: Math.round(prop.crd),  // v440 — capital tiré (VEFA : CRD = portion débloquée)
      };
    }
  });

  const totalEquity = properties.reduce((s, p) => s + p.equity, 0);
  const totalValue = properties.reduce((s, p) => s + p.value, 0);
  const totalCRD = properties.reduce((s, p) => s + p.crd, 0);
  const totalCF = properties.reduce((s, p) => s + (p.conditional ? (p.cfReel || 0) : p.cf), 0); // v347 : exclut le CF FICTIF Villejuif (projection) ; v473 : mais inclut son flux RÉEL (assurance CACI prélevée dès signature)
  const totalWealthCreation = properties.reduce((s, p) => s + p.wealthCreation, 0);
  const totalWealthBreakdown = {
    capitalAmorti: properties.reduce((s, p) => s + (p.wealthBreakdown ? p.wealthBreakdown.capitalAmorti : 0), 0),
    appreciation: properties.reduce((s, p) => s + (p.wealthBreakdown ? p.wealthBreakdown.appreciation : 0), 0),
    cashflow: properties.reduce((s, p) => s + (p.wealthBreakdown ? p.wealthBreakdown.cashflow : 0), 0),
  };
  const avgLTV = totalValue > 0 ? (totalCRD / totalValue * 100) : 0;
  // ── Agrégats TEMPORELS (v533) ─────────────────────────────────────────────────────────
  // Le patrimoine immobilier vit sur deux horizons que la page confondait. Deux biens sont
  // loués aujourd'hui ; un troisième est en construction, ne rapporte rien et coûte déjà
  // quelque chose (l'assurance emprunteur prélevée pendant la franchise). Selon l'endroit,
  // l'écran additionnait ou non ce coût : le haut de page annonçait 2 827 € de charges et
  // −107 € de cash-flow, le graphique 2 776 € et −56 €. Les deux étaient justes ; aucun ne
  // disait sur quel périmètre il portait, et l'écart de 51 € n'était écrit nulle part.
  //
  // Trois agrégats nommés, dont aucun ne remplace les deux autres :
  //   exploitation — ce qui est loué aujourd'hui ;
  //   enConstruction — ce que coûte aujourd'hui ce qui n'est pas encore livré, séparé de ce
  //                    qu'il coûtera et rapportera une fois livré ;
  //   stabilise — le régime de croisière, quand tout sera loué.
  const _exploites = properties.filter((p) => !p.conditional);
  const _enCours = properties.filter((p) => p.conditional);
  const _som = (arr, f) => arr.reduce((s, p) => s + (f(p) || 0), 0);
  // Ces objets n'ont pas de `label` : c'est `loanKey` qui les nomme, en minuscules.
  const _nom = (p) => { const k = String(p.label || p.loanKey || ''); return k.charAt(0).toUpperCase() + k.slice(1); };
  const temporel = {
    exploitation: {
      biens: _exploites.map(_nom),
      recettes: _som(_exploites, (p) => p.totalRevenue),
      loyerNu: _som(_exploites, (p) => p.loyer),
      charges: _som(_exploites, (p) => p.charges),
      cf: _som(_exploites, (p) => p.cf),
    },
    enConstruction: {
      biens: _enCours.map(_nom),
      // Ce qui sort du compte AUJOURD'HUI (assurance en franchise), et rien d'autre.
      coutActuel: _som(_enCours, (p) => p.cfReel),
      // Ce qui sortira une fois la franchise terminée : mensualité pleine + charges.
      chargesFutures: _som(_enCours, (p) => p.charges),
      // Estimation hors charges, bail NON signé : ce n'est pas un loyer contracté.
      recettesFuturesEstimees: _som(_enCours, (p) => p.totalRevenue),
      recettesFuturesContractees: false,
      cfFutur: _som(_enCours, (p) => p.cf),
    },
  };
  // Aujourd'hui = ce qui est loué + ce que coûte ce qui ne l'est pas encore.
  temporel.actuel = {
    recettes: temporel.exploitation.recettes,
    charges: temporel.exploitation.charges - temporel.enConstruction.coutActuel,
    cf: temporel.exploitation.cf + temporel.enConstruction.coutActuel,
  };
  // Régime de croisière = tout est loué. Les recettes de Villejuif y sont ESTIMÉES.
  temporel.stabilise = {
    recettes: temporel.exploitation.recettes + temporel.enConstruction.recettesFuturesEstimees,
    charges: temporel.exploitation.charges + temporel.enConstruction.chargesFutures,
    cf: temporel.exploitation.cf + temporel.enConstruction.cfFutur,
    estime: true,
  };


  // Fiscal totals
  const totalImpotAnnuel = properties.reduce((s, p) => s + (!p.conditional ? (p.fiscalite?.totalImpot ?? 0) : 0), 0);
  // v340 — exclure les biens conditionnels (Villejuif non livré) des agrégats loyer/CF :
  // le loyer n'est pas encore perçu. Aligne computeImmoView sur computeBudgetView (3397)
  // et computeCashFlow (4982) qui zéro-tent déjà Villejuif.
  const totalLoyerAnnuel = properties.reduce((s, p) => s + (p.conditional ? 0 : (p.totalRevenue || p.loyer) * 12), 0);
  const totalCFNetFiscal = properties.reduce((s, p) => s + (p.conditional ? (p.cfReel ?? 0) : (p.cfNetFiscal ?? p.cf)), 0);

  // Amortization totals
  const totalInterestPaid = Object.values(amortSchedules).reduce((s, a) => s + a.interestPaid, 0);
  const totalInterestRemaining = Object.values(amortSchedules).reduce((s, a) => s + a.interestRemaining, 0);

  // Exit costs totals
  const totalExitCosts = properties.reduce((s, p) => s + (p.exitCosts ? p.exitCosts.totalExitCosts : 0), 0);
  const totalNetEquityAfterExit = properties.reduce((s, p) => s + (p.exitCosts ? p.exitCosts.netEquityAfterExit : 0), 0);


  // ── Wealth creation projection (through end of 2046) ──
  const projNow = new Date();
  const projStartY = projNow.getFullYear();
  const projStartM = projNow.getMonth(); // 0-based
  // Calculate months to reach Dec 2046 (inclusive)
  const projEndY = projStartY + 20; // 2046
  const projectionMonths = (projEndY - projStartY) * 12 + (12 - projStartM); // through Dec 2046

  // Pre-compute per-property charge breakdown for projection:
  // - Fixed charges: prêt + assurance (stop when loan ends)
  // - Variable charges: TF + copro + PNO (grow with inflation)
  const chargesInflation = 0.02; // 2%/an inflation on TF, copro, PNO
  const irlRate = 0.015;         // 1.5%/an IRL indexation on rent

  const propChargeBreakdown = {};
  properties.forEach(prop => {
    const cd = prop.chargesDetail || IC.charges[prop.loanKey] || {};
    propChargeBreakdown[prop.loanKey] = {
      fixedMonthly: (cd.pret || 0) + (cd.assurance || 0),  // stops when loan ends
      variableMonthly: (cd.pno || 0) + (cd.tf || 0) + (cd.copro || 0),  // grows with inflation
    };
  });

  // ── Pre-compute exit costs per year for the projection (total + per property) ──
  // Exit costs decrease over time (PV abattements, TVA clawback, IRA) → the reduction = wealth created
  const exitCostsByYear = {};      // { year: totalExitCosts }
  const exitCostsByYearProp = {};  // { year: { loanKey: exitCosts } }
  const projLoanKeys = properties.map(p => p.loanKey);
  for (let yr = projStartY; yr <= projEndY; yr++) {
    let totalEC = 0;
    const perPropEC = {};
    projLoanKeys.forEach(lk => {
      const prop = properties.find(p => p.loanKey === lk);
      if (lk === 'rueil' && lmnpRueil) {
        const sortie = projectionSortieRueil({ properties, amortSchedules, lmnpRueil }, yr);
        totalEC += sortie.exitCosts.totalExitCosts;
        perPropEC[lk] = sortie.exitCosts.totalExitCosts;
        return;
      }
      const amort = amortSchedules[lk];
      const propMeta = IC.properties[lk] || {};
      const appreciationRate = propMeta.appreciation || 0;
      const purchasePrice = propMeta.purchasePrice || propMeta.totalOperation || prop.value;
      const purchaseDateStr = propMeta.purchaseDate || '2023-01';
      const [pY2] = purchaseDateStr.split('-').map(Number);
      // Projected value with compound appreciation
      const phases = propMeta.appreciationPhases || [];
      let projValue = valeurProjetable(prop);   // v488 — valeur LIVRÉE pour un VEFA
      for (let yy = projStartY; yy < yr; yy++) {
        let rate = appreciationRate;
        for (const ph of phases) { if (yy >= ph.start && yy <= ph.end) { rate = ph.rate; break; } }
        projValue *= (1 + rate);
      }
      // CRD at that year (from amort schedule, ~June)
      const sched = amort ? amort.schedule : null;
      let crd = 0;
      if (sched) {
        const dateJune = yr + '-06';
        const row = sched.find(r => r.date === dateJune) || sched.find(r => r.date >= dateJune);
        crd = row ? row.remainingCRD : 0;
      }
      // LMNP amortissements — from lmnpStartDate, not purchaseDate
      const fiscConfig = IC.fiscalite && IC.fiscalite[lk];
      const fiscType = fiscConfig ? fiscConfig.type : 'nu';
      let lmnpYearsProj = yr - pY2; // default: years since purchase
      if (fiscType === 'lmnp' && fiscConfig && fiscConfig.lmnpStartDate) {
        const [ly] = fiscConfig.lmnpStartDate.split('-').map(Number);
        lmnpYearsProj = Math.max(0, yr - ly);
      }
      const totalAmort = lk === 'rueil' && lmnpRueil
        ? amortImmoLmnpPourAnnee(lmnpRueil, yr)
        : fiscType === 'lmnp' ? Math.round((purchasePrice * 0.80) * 0.02 * Math.max(0, lmnpYearsProj)) : 0;
      // Per-loan CRDs for IRA
      let loanCRDs = null;
      if (amort && amort.subSchedules) {
        const subLoansConfig = IC.loans[lk + 'Loans'] || [];
        loanCRDs = amort.subSchedules.map((sub, i) => {
          const subRow = sub.schedule.find(r => r.date === yr + '-06') || sub.schedule.find(r => r.date >= yr + '-06');
          return { name: sub.name, crd: subRow ? subRow.remainingCRD : 0, rate: subLoansConfig[i] ? subLoansConfig[i].rate : 0 };
        });
      } else if (IC.loans && IC.loans[lk]) {
        loanCRDs = [{ name: 'Prêt principal', crd: crd, rate: IC.loans[lk].rate || 0 }];
      }
      try {
        const ec = computeExitCostsAtYear(lk, yr, projValue, purchasePrice, crd, totalAmort, loanCRDs);
        totalEC += ec.totalExitCosts;
        perPropEC[lk] = ec.totalExitCosts;
      } catch(e) { perPropEC[lk] = 0; }
    });
    exitCostsByYear[yr] = totalEC;
    exitCostsByYearProp[yr] = perPropEC;
  }

  // For each property: extract month-by-month capital repayment from amort schedule
  // and compute appreciation + CF for each future month
  const wealthProjection = [];
  for (let m = 0; m < projectionMonths; m++) {
    const y = projStartY + Math.floor((projStartM + m) / 12);
    const mo = ((projStartM + m) % 12) + 1;
    const dateStr = y + '-' + String(mo).padStart(2, '0');

    let totalCapital = 0, totalApprec = 0, totalCashflow = 0;
    const perProp = {};

    properties.forEach(prop => {
      const lk = prop.loanKey;
      const amort = amortSchedules[lk];
      const propMeta = IC.properties[lk] || {};
      const defaultRate = propMeta.appreciation || 0;
      const phases = propMeta.appreciationPhases || [];

      // Is this property operational at month m?
      // v347 — Villejuif : gate CALENDAIRE sur la date de livraison (deliveryDate '2028-09'),
      // pas un offset relatif. villejuifStartMonth=30 est calibré pour la base mars 2026 du
      // simulateur ; cette projection a pour base « maintenant » → l'offset dérivait d'1 mois
      // par mois écoulé (donnait déc 2028 au lieu de sept 2028). Le calendaire ne dérive jamais.
      const isVillejuif = lk === 'villejuif';
      const vilDeliveryYM = propMeta.deliveryDate || '2028-09';
      const isOperationalAtM = isVillejuif ? (dateStr >= vilDeliveryYM) : !prop.conditional;

      // Capital from amort schedule (look up the schedule row for this date)
      let capitalM = 0;
      let loanActive = false;
      if (amort && amort.schedule) {
        const row = amort.schedule.find(r => r.date === dateStr);
        if (row) {
          capitalM = row.principal;
          loanActive = true; // still within loan period
        }
      }

      // Appreciation: compound year by year using phased rates
      const yearsFromNow = m / 12;
      let compoundedValue = valeurProjetable(prop);   // v488 — idem
      let currentRate = defaultRate;
      for (let yr = projStartY; yr < y; yr++) {
        let rate = defaultRate;
        for (const ph of phases) { if (yr >= ph.start && yr <= ph.end) { rate = ph.rate; break; } }
        compoundedValue *= (1 + rate);
        currentRate = rate;
      }
      // Partial year for current year
      const partialMonths = mo - 1; // months elapsed in current year
      if (partialMonths > 0) {
        let rate = defaultRate;
        for (const ph of phases) { if (y >= ph.start && y <= ph.end) { rate = ph.rate; break; } }
        compoundedValue *= Math.pow(1 + rate, partialMonths / 12);
        currentRate = rate;
      }
      // v488 (audit) — l'appréciation d'un bien pas encore livré était comptée ici alors que la
      // décision v362 (BUG-065) l'exclut explicitement du KPI « création de richesse » : le graphe
      // démarrait 60 €/mois au-dessus de la carte qu'il illustre. Même porte que le capital et le CF.
      const appreciationM = isOperationalAtM ? (compoundedValue * currentRate / 12) : 0;

      // Cash flow: when operational, with IRL rent growth + charge inflation + loan end detection
      let cfM = 0;
      if (isOperationalAtM) {
        const [_vy, _vm] = vilDeliveryYM.split('-').map(Number); // v347 — mois depuis livraison, calendaire
        const yearsOperational = isVillejuif ? Math.max(0, (y - _vy) * 12 + (mo - _vm)) / 12 : yearsFromNow;

        // Revenue grows with IRL
        const revenueGrowthFactor = Math.pow(1 + irlRate, Math.max(0, yearsOperational));
        const grownRevenue = prop.totalRevenue * revenueGrowthFactor;

        // Charges: fixed (prêt) only if loan still active, variable grow with inflation
        const cbd = propChargeBreakdown[lk];
        const fixedCharges = loanActive ? cbd.fixedMonthly : 0; // prêt+assurance stop when loan ends
        const variableCharges = cbd.variableMonthly * Math.pow(1 + chargesInflation, yearsFromNow);

        const lmnpLigne = lk === 'rueil' ? lmnpRueil?.indexe.find(l => l.annee === y) : null;
        cfM = lmnpLigne ? lmnpLigne.cfAvantImpot / 12 : grownRevenue - fixedCharges - variableCharges;
      }

      // For conditional but not yet operational: only appreciation counts
      const effCapital = isOperationalAtM ? capitalM : 0;
      const effCF = isOperationalAtM ? cfM : (prop.conditional ? (prop.cfReel ?? 0) : 0);

      // Per-property exit cost savings (same fallback logic as total: first year → 0 savings)
      const thisPropEC = (exitCostsByYearProp[y] || {})[lk] || 0;
      const prevPropEC = exitCostsByYearProp[y - 1] !== undefined
        ? (exitCostsByYearProp[y - 1][lk] || 0)
        : thisPropEC; // first year: no previous → use current → savings = 0
      const propExitSaving = (prevPropEC - thisPropEC) / 12; // positive = savings, negative = cost increase

      perProp[lk] = {
        capital: Math.round(effCapital),
        appreciation: Math.round(appreciationM),
        cashflow: Math.round(effCF),
        exitSavings: Math.round(propExitSaving),
        total: Math.round(effCapital + appreciationM + effCF + propExitSaving),
      };

      totalCapital += effCapital;
      totalApprec += appreciationM;
      totalCashflow += effCF;
    });

    // Exit cost savings: monthly share of the year-over-year reduction (total)
    const prevYearEC = exitCostsByYear[y - 1] !== undefined ? exitCostsByYear[y - 1] : exitCostsByYear[y];
    const thisYearEC = exitCostsByYear[y] !== undefined ? exitCostsByYear[y] : 0;
    const annualExitSaving = prevYearEC - thisYearEC; // positive = savings, negative = cost increase
    const monthlyExitSaving = annualExitSaving / 12;

    wealthProjection.push({
      date: dateStr,
      month: m,
      capital: Math.round(totalCapital),
      appreciation: Math.round(totalApprec),
      cashflow: Math.round(totalCashflow),
      exitSavings: Math.round(monthlyExitSaving),
      total: Math.round(totalCapital + totalApprec + totalCashflow + monthlyExitSaving),
      perProp,
    });
  }

  // ── v458 — Prévisionnel d'impôt foncier VITRY, CALCULÉ depuis les inputs (jamais codé
  // en dur) : loyers déclarés (prorata dès le 10/10/2026) − intérêts réels du tableau
  // d'amortissement − APRIL − PNO − TF nette de TEOM (barème pluriannuel) − copro non
  // récupérable − forfait gestion. Non-résident : 37,2 % du net. Les valeurs de l'audit
  // du 26/08/2026 (75 / 415 / 330 / 450) servent de test de cohérence (±15 %), AC-8 :
  // l'impôt 2027 doit tomber dans [350 ; 480]. ──
  let vitryImpotForecast = null;
  try {
    const fV = IC.fiscalite && IC.fiscalite.vitry;
    const amV = amortSchedules.vitry;
    const vdV = portfolio.amine.immo.vitry || {};
    // L'historique antérieur au nouveau flux n'est pas daté : l'ancien prorata du bail ne peut
    // plus produire un prévisionnel 2026 fiable. Ne pas afficher ce faux historique fiscal.
    if (fV && fV.tfSchedule && amV && vdV.bail && !vdV.encaissements) {
      const chV = IC.charges.vitry;
      const tauxV = (fV.tmi || 0.20) + (fV.ps || 0.172);
      const coproNonRecupV = fV.coproRecuperableAnnuelle != null
        ? Math.max(0, (fV.coproAnnuelle || chV.copro * 12) - fV.coproRecuperableAnnuelle)
        : Math.max(0, (fV.coproAnnuelle || chV.copro * 12)
          - Math.max(0, (fV.provisionsLocataireAnnuelles || 0) - (fV.teomAnnuelle || 0)));
      // assurance emprunteur COMPLÈTE : APRIL (chargesConfig) + Action Logement (dans l'échéance AL)
      const assurALV = (IC.loans.vitryLoans && IC.loans.vitryLoans[0] && IC.loans.vitryLoans[0].insuranceMonthly || 0) * 12;
      const intMois = (ym) => { const r = amV.schedule.find(x => x.date === ym); return r ? (r.interest || 0) : 0; };
      const intAnnee = (an) => amV.schedule.filter(r => r.date.startsWith(String(an))).reduce((s, r) => s + (r.interest || 0), 0);
      const loyerDeclM = vdV.loyerDeclare || vdV.loyerHC || 0;
      const lignes = [];
      for (const an of [2026, 2027, 2028, 2029]) {
        let revenus, prorata, interets, note;
        if (an === 2026) {
          const oct = (vdV.bail.prorataOct2026 && vdV.bail.prorataOct2026.hc) || Math.round(loyerDeclM * 22 / 31 * 100) / 100;
          revenus = oct + loyerDeclM * 2;                       // 10/10→31/12 : octobre prorata + nov + déc
          prorata = 83 / 365;
          interets = intMois('2026-10') * 22 / 31 + intMois('2026-11') + intMois('2026-12');
          note = 'prorata dès le 10/10 (AC-3 : aucune charge antérieure déduite)';
        } else {
          revenus = loyerDeclM * 12;
          prorata = 1;
          interets = intAnnee(an);
          note = an === 2028 ? 'TF base pleine 1 950 € (nette de TEOM)' : '';
        }
        const tfDed = Math.max(0, (tfAnnuelleFromSchedule(an, fV.tfSchedule) || 0) - (fV.teomAnnuelle || 0)) * prorata;
        const deductions = interets + (chV.assurance * 12 + assurALV) * prorata + (chV.pno * 12) * prorata
          + tfDed + coproNonRecupV * prorata + (fV.gestionForfaitAnnuel || 0);
        const net = Math.max(0, revenus - deductions);
        lignes.push({ annee: an, revenus: Math.round(revenus * 100) / 100, interets: Math.round(interets),
                      deductions: Math.round(deductions), net: Math.round(net),
                      impot: Math.round(net * tauxV), note });
      }
      vitryImpotForecast = { lignes, taux: tauxV, cumul: lignes.reduce((s, l) => s + l.impot, 0),
                             coherence: { attendus: { 2026: 75, 2027: 415, 2028: 330, 2029: 450 }, tolerancePct: 15 } };
    }
  } catch (e) { /* prévisionnel optionnel */ }

  // Source commune du graphique de budget complet : agrégats de la même projection,
  // jamais d'anciens loyers ou dates de livraison réécrits dans charts.js.
  const cfProjection = [];
  for (let annee = projStartY; annee < projStartY + 10; annee++) {
    const mois = wealthProjection.filter(l => Number(l.date.slice(0, 4)) === annee);
    const parBien = Object.fromEntries(properties.map(p => [p.loanKey, mois.length
      ? mois.reduce((s, m) => s + m.perProp[p.loanKey].cashflow, 0) / mois.length : 0]));
    const l = lmnpRueil?.indexe.find(x => x.annee === annee);
    if (l) parBien.rueil = l.cfAvantImpot / 12;
    cfProjection.push({ annee, parBien, total: Object.values(parBien).reduce((s, v) => s + v, 0) });
  }
  return {
    properties,
    lmnpRueil,
    cfProjection,
    vitryImpotForecast,
    totalEquity, totalValue, totalCRD,
    totalCF, totalWealthCreation, totalWealthBreakdown, temporel,
    avgLTV,
    amortSchedules,
    totalInterestPaid,
    totalInterestRemaining,
    totalImpotAnnuel,
    totalLoyerAnnuel,
    totalCFNetFiscal,
    totalExitCosts,
    totalNetEquityAfterExit,
    vitryConstraints: VITRY_CONSTRAINTS,
    exitCostsConfig: EXIT_COSTS,
    exitCostsByYear,
    exitCostsByYearProp,
    wealthProjection,
  };
}

/**
 * Compute creances view data
 */
// Expected TVA liability carried in the NW: nominal × probability (same weighting as créances).
export function tvaPonderee(amine) {
  const prob = amine.tvaProbability != null ? amine.tvaProbability : 1;
  return (amine.tva || 0) * prob;
}

// v589 — expected settlement (data: creances.encaissementAttendu). For a contractual payer (SAP & Tax)
// the expected payment date is dueDate + graceDaysAfterDue. It is a FORECAST and an alert threshold
// only: the passage of time never creates a payment nor removes a receivable from the net worth.
// Only recorded payments (`payments`, each with its own date, optional `frais` and reconciliation
// status) settle an invoice. Before v589, applyCreancesAutoSettle() flipped the item to `recouvré`
// with a presumed payment at that date, which erased the asset without crediting any account.
function creanceContractuelle(c, rule) {
  return !!(rule && (rule.idPrefixes || []).some(pre => String(c.id || '').startsWith(pre)));
}
function dateEncaissementAttendu(c, rule) {
  if (!c.dueDate) return null;
  const d = new Date(c.dueDate + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + ((rule && rule.graceDaysAfterDue) || 0));
  return d.toISOString().slice(0, 10);
}
// Amount of a receivable already settled, in its native currency: what was credited plus the fees
// withheld on the way (a 25 € international payment fee settles the invoice as much as the 19 085 €).
export function montantRegle(c) {
  return (c.payments || []).reduce((t, pay) => t + (pay.amount || 0) + (pay.frais || 0), 0);
}
export function fraisReglement(c) {
  return (c.payments || []).reduce((t, pay) => t + (pay.frais || 0), 0);
}
// Une dette saisie en négatif se rapproche de zéro lorsqu'elle est remboursée.
function resteCreance(c) {
  const regle = montantRegle(c);
  return c.amount < 0 ? c.amount + Math.abs(regle) : c.amount - regle;
}
function valeurCreanceRestanteEUR(c, fx) {
  if (c.status === 'recouvré') return 0;
  return toEUR(resteCreance(c) * (c.probability ?? 1), c.currency, fx);
}

// Indicateur de capital immobilisé, distinct des soldes bancaires et du cash mobilisable.
// Les créances et dettes restent comptées UNE fois dans le patrimoine ; on les relit ici
// pour analyser le cash non productif net, sans modifier les catégories ni les comptes.
function computeCashNonProductif(portfolio, fx, cashView, facturationNet) {
  const lignes = [];
  function ajouter(owner, label, valeur) {
    if (valeur !== 0) lignes.push({ owner, label, valeur });
  }
  for (const [cle, owner] of [['amine', 'Amine'], ['nezha', 'Nezha']]) {
    for (const c of (portfolio[cle].creances?.items || [])) {
      ajouter(owner, c.label || c.counterparty || c.id, valeurCreanceRestanteEUR(c, fx));
    }
  }
  const contrat = lireContratEnCache(typeof localStorage !== 'undefined' ? localStorage : null).contrat;
  if (contrat) {
    for (const pos of contrat.positions) {
      ajouter('Amine', 'Facturation — ' + pos.nom, toEUR(pos.montantMAD, contrat.devise, fx));
    }
  } else {
    ajouter('Amine', 'Facturation (net hérité)', facturationNet);
  }
  ajouter('Amine', 'TVA', tvaPonderee(portfolio.amine));
  ajouter('Nezha', 'Caution Rueil à restituer', -(portfolio.nezha.cautionRueil || 0));
  function bilan(owner) {
    const detail = lignes.filter(l => !owner || l.owner === owner);
    const bancaire = owner ? cashView.byOwner[owner].nonYielding : cashView.totalNonYielding;
    const creances = detail.reduce((s, l) => s + Math.max(0, l.valeur), 0);
    const dettes = detail.reduce((s, l) => s + Math.max(0, -l.valeur), 0);
    return { bancaire, creances, dettes, net: bancaire + creances - dettes, lignes: detail };
  }
  return { ...bilan(null), byOwner: { Amine: bilan('Amine'), Nezha: bilan('Nezha') } };
}
// v599 — where a balance comes from. Registry PORTFOLIO.provenanceSoldes, keyed by the stable
// account id; the status is forced by the data when the balance is reconstructed or anticipated.
export function provenanceSolde(p, a) {
  const id = CASH_ACCOUNT_IDS[a.label] || null;
  const reg = (p.provenanceSoldes || {})[id] || null;
  const base = { id, le: reg ? reg.le : null, source: reg ? reg.source : null, statut: reg ? reg.statut : 'observé', nonDate: !reg || !reg.le };
  if (a.reconstruit) return { ...base, statut: 'reconstitué', le: a.soldeObserveLe || base.le, nonDate: !(a.soldeObserveLe || base.le) };
  if (a.anticipe) return { ...base, statut: 'anticipé', le: a.soldeObserveLe || base.le, nonDate: !(a.soldeObserveLe || base.le) };
  return base;
}
// Coverage of the balances shown: oldest and newest observation dates, undated accounts, and the
// count per status. Replaces a single « balances as of <site update> » date.
export function couvertureSoldes(accounts) {
  const vus = accounts.filter(a => a.provenance && Math.abs(a.native || 0) >= 0.005);
  const dates = vus.map(a => a.provenance.le).filter(Boolean).sort();
  const parStatut = {};
  vus.forEach(a => { parStatut[a.provenance.statut] = (parStatut[a.provenance.statut] || 0) + 1; });
  return {
    du: dates[0] || null, au: dates[dates.length - 1] || null,
    nonDates: vus.filter(a => !a.provenance.le).map(a => a.label),
    plusAnciens: vus.filter(a => a.provenance.le && a.provenance.le === dates[0]).map(a => a.label),
    parStatut,
  };
}

// v599 — IBKR credits sent but not yet on the statement (e.g. a weekend transfer). The balance used
// everywhere (cashEUR/cashUSD) is the ANTICIPATED one; this exposes the observed balance and the
// pending credits so the screen can tell them apart. Empty object when nothing is pending.
export function creditsIbkrAnticipes(p, devise) {
  const ib = (p.amine && p.amine.ibkr) || {};
  const credits = (ib.creditsAnticipes || []).filter((c) => c.devise === devise && c.statut === 'anticipé');
  if (!credits.length) return {};
  const observe = devise === 'EUR' ? ib.cashEURObserve : ib.cashUSDObserve;
  return { anticipe: true, soldeObserve: observe, soldeObserveLe: ib.cashObserveLe || null, creditsAnticipes: credits };
}

// iBanq (Bairok) balance: the OBSERVED statement balance plus the credits recorded on receivables
// after the observation date. Reconstructed, not certified, until a newer statement is entered:
// once `ibanqBairokObserveLe` reaches the credit date, the credit is part of the observed balance.
export function soldeIbanqBairok(p) {
  const observe = (p.amine.uae.ibanqBairok || 0);
  const le = p.amine.uae.ibanqBairokObserveLe || null;
  const credits = [];
  for (const c of ((p.amine.creances || {}).items || [])) {
    for (const pay of (c.payments || [])) {
      if (pay.compteCredite !== 'ibanqBairok') continue;
      if (le && pay.date <= le) continue;
      credits.push({ id: c.id, date: pay.date, montant: pay.amount || 0, rapprochement: pay.rapprochement || null });
    }
  }
  const total = credits.reduce((t, x) => t + x.montant, 0);
  return { montant: observe + total, observe, observeLe: le, credits, reconstruit: credits.length > 0 };
}

function computeCreancesView(portfolio, fx) {
  const allItems = [];
  const today = new Date();
  const ruleAmine = portfolio.amine && portfolio.amine.creances && portfolio.amine.creances.encaissementAttendu;

  function processCreance(c, owner) {
    const contractuel = owner === 'Amine' && creanceContractuelle(c, ruleAmine);
    const amountEUR = toEUR(c.amount, c.currency, fx);
    const paymentsTotal = (c.payments || []).reduce((s, p) => s + toEUR(p.amount, c.currency, fx), 0);
    const fraisTotal = toEUR(fraisReglement(c), c.currency, fx);
    const remainingEUR = toEUR(resteCreance(c), c.currency, fx);
    const expectedValue = remainingEUR * (c.probability ?? 1);
    // v347 — coût d'opportunité (inflation) sur TOUTE créance en cours. delayDays = délai de
    // paiement estimé (30-45j), pas un flag : l'ancien `!c.delayDays ? … : 0` zéro-tait justement
    // les factures en attente (SAP/Malt) qui immobilisent le cash. Recouvrées : remainingEUR=0 → 0.
    const monthlyInflationCost = remainingEUR * INFLATION_RATE / 12;

    // Recouvrement tracking
    let daysOverdue = 0;
    // Contractual payer: paying after dueDate is the agreed schedule, not a delay.
    if (c.dueDate && !contractuel) {
      const due = new Date(c.dueDate);
      if (today > due) daysOverdue = Math.floor((today - due) / 86400000);
    }
    let daysSinceContact = 0;
    if (c.lastContact) {
      daysSinceContact = Math.floor((today - new Date(c.lastContact)) / 86400000);
    }
    const needsFollowUp = !contractuel && daysSinceContact > 30 && c.status !== 'recouvré';
    const recoveryPct = amountEUR > 0 ? (paymentsTotal / amountEUR * 100) : 0;

    return {
      ...c,
      amountEUR,
      paymentsTotal,
      fraisTotal,
      remainingEUR,
      expectedValue,
      monthlyInflationCost,
      daysOverdue,
      daysSinceContact,
      needsFollowUp,
      recoveryPct,
      owner,
      contractuel,
      expectedPaymentDate: contractuel ? dateEncaissementAttendu(c, ruleAmine) : null,
    };
  }

  // Amine creances
  (portfolio.amine.creances.items || []).forEach(c => allItems.push(processCreance(c, 'Amine')));

  // Nezha creances
  (portfolio.nezha.creances ? portfolio.nezha.creances.items : []).forEach(c => allItems.push(processCreance(c, 'Nezha')));

  // Split active vs recouvré
  // Correctif 29/08/2026 (audit) — une « créance » à montant NÉGATIF est une DETTE (un emprunt
  // saisi dans le même tableau). Elle restait rangée parmi les créances actives : elle se
  // soustrayait du KPI « Créances garanties » au lieu de s'ajouter aux dettes, n'apparaissait
  // pas dans le tableau des dettes, et s'affichait en vert à 100 % de probabilité de
  // recouvrement. On l'aiguille ici, comme le sont déjà les positions de
  // facturation négatives. Le net worth ne bouge pas : compute() somme les items signés à part.
  const activeItems = allItems.filter(i => i.status !== 'recouvré' && (i.amountEUR || 0) >= 0);
  const recoveredItems = allItems.filter(i => i.status === 'recouvré');
  // ── Facturation positions → créances (positive) or dettes (negative) ──
  const factuCreances = [];  // receivables from facturation (positive amounts = they owe Amine)
  const dettes = [];
  // Les items de créances à montant NÉGATIF (voir le commentaire du split plus haut) sont
  // des dettes : on les verse ici, une fois `dettes` déclaré.
  allItems
    .filter(i => i.status !== 'recouvré' && (i.amountEUR || 0) < 0)
    .forEach(i => dettes.push({
      label: i.label || i.counterparty || i.id,
      amount: Math.abs(resteCreance(i)), currency: i.currency,
      amountEUR: Math.abs(i.expectedValue), owner: i.owner, type: i.type || 'perso',
    }));
  // TVA
  if (portfolio.amine.tva && portfolio.amine.tva < 0) {
    const prob = portfolio.amine.tvaProbability != null ? portfolio.amine.tvaProbability : 1;
    dettes.push({ label: prob < 1 ? 'TVA à payer (' + Math.round(prob * 100) + ' % probable)' : 'TVA à payer', amount: Math.abs(portfolio.amine.tva), currency: 'EUR', amountEUR: Math.abs(tvaPonderee(portfolio.amine)), owner: 'Amine', type: 'pro' });
  }
  // ── Facturation : MÊME source que le calcul du patrimoine ─────────────────────────────
  // Ce bloc reconstruisait les lignes à partir du localStorage brut pendant que le calcul du
  // NW lisait, lui, le contrat : deux lectures indépendantes de la même notion, capables de
  // diverger sans que rien ne le signale. Une seule lecture désormais.
  //
  // Chaque position brute devient UNE ligne, dans son propre sens. Le net global n'apparaît
  // jamais comme une ligne : compenser ce qu'Augustin doit avec ce qu'Amine doit à Bob
  // supposerait un accord de compensation qui n'existe pas.
  const _cFactu = lireContratEnCache(typeof localStorage !== 'undefined' ? localStorage : null).contrat;
  if (_cFactu) {
    _cFactu.positions.forEach((pos) => {
      const amountEUR = toEUR(Math.abs(pos.montantMAD), _cFactu.devise, fx);
      if (pos.montantMAD > 0) {
        factuCreances.push({
          label: 'Facturation — ' + pos.nom + ' doit à Amine',
          amount: pos.montantMAD, currency: _cFactu.devise,
          amountEUR, paymentsTotal: 0, remainingEUR: amountEUR, expectedValue: amountEUR,
          monthlyInflationCost: 0, daysOverdue: 0, daysSinceContact: 0, needsFollowUp: false,
          recoveryPct: 0, owner: 'Amine', type: 'pro', guaranteed: true, probability: 1.0,
          // Une position brute agrégée n'a PAS d'échéance : elle résulte d'un solde courant,
          // pas d'une facture datée. `dueDate: null` l'affirme, et empêche le classement
          // automatique en « en retard » que produisait une échéance absente traitée comme
          // une échéance dépassée.
          dueDate: null, status: 'en_cours', payments: [],
          // Une position COURANTE n'a pas d'échéance parce qu'elle n'en a jamais eu : c'est
          // un solde qui bouge, pas une facture datée. Sans cette distinction, la règle
          // « échéance non renseignée » la signalait comme une donnée manquante à corriger.
          positionCourante: true,
          counterparty: pos.nom,
          notes: 'Position brute — contrat 2048 ' + _cFactu.schemaVersion
            + ' (' + _cFactu.producerVersion + '), données au ' + _cFactu.dataAsOf,
        });
      } else if (pos.montantMAD < 0) {
        dettes.push({
          label: 'Facturation — Amine doit à ' + pos.nom,
          amount: Math.abs(pos.montantMAD), currency: _cFactu.devise,
          amountEUR, owner: 'Amine', type: 'pro', dueDate: null,
        });
      }
    });
  }

  // Inject facturation receivables into active items
  // v394 — id stable anonyme (sinon buildDailySnapshot retombe sur item_N positionnel,
  // qui casse la continuité des séries historiques à chaque réordonnancement)
  factuCreances.forEach((c, i) => { if (!c.id) c.id = 'FACTU' + String(i + 1).padStart(2, '0'); });
  activeItems.push(...factuCreances);

  // ── KPIs (computed AFTER facturation injection so totals include Augustin etc.) ──
  const totalNominal = activeItems.reduce((s, i) => s + i.amountEUR, 0);
  const totalExpected = activeItems.reduce((s, i) => s + i.expectedValue, 0);
  const totalGuaranteed = activeItems.filter(i => i.guaranteed).reduce((s, i) => s + i.amountEUR, 0);
  const totalUncertain = activeItems.filter(i => !i.guaranteed).reduce((s, i) => s + i.amountEUR, 0);
  const monthlyInflationCost = activeItems.reduce((s, i) => s + i.monthlyInflationCost, 0);
  const totalRecovered = recoveredItems.reduce((s, i) => s + i.paymentsTotal, 0);
  const totalOverdue = activeItems.filter(i => i.daysOverdue > 0).reduce((s, i) => s + i.remainingEUR, 0);
  const needsFollowUpCount = activeItems.filter(i => i.needsFollowUp).length;

  const totalDettes = dettes.reduce((s, d) => s + d.amountEUR, 0);

  return {
    items: allItems,
    activeItems,
    recoveredItems,
    totalNominal,
    totalExpected,
    totalGuaranteed,
    totalUncertain,
    // ── Ventilation par TYPE, à ne pas confondre avec la ventilation par GARANTIE ──
    // « Créances personnelles » était calculé comme `nominal − garanti`, c'est-à-dire le
    // NON GARANTI : deux découpages différents du même total, présentés sous le même nom.
    // L'écran annonçait ainsi « perso ~15 K » alors que les créances personnelles pèsent
    // le double. Les deux ventilations sont désormais publiées séparément.
    totalPro: (activeItems || []).filter((i) => i.type === 'pro')
      .reduce((s2, i) => s2 + (i.remainingEUR != null ? i.remainingEUR : i.amountEUR), 0),
    totalPerso: (activeItems || []).filter((i) => i.type === 'perso')
      .reduce((s2, i) => s2 + (i.remainingEUR != null ? i.remainingEUR : i.amountEUR), 0),
    totalSansType: (activeItems || []).filter((i) => i.type !== 'pro' && i.type !== 'perso')
      .reduce((s2, i) => s2 + (i.remainingEUR != null ? i.remainingEUR : i.amountEUR), 0),
    monthlyInflationCost,
    totalRecovered,
    totalOverdue,
    needsFollowUpCount,
    dettes,
    totalDettes,
  };
}

/**
 * Compute budget view: monthly expense tracking and forecasting
 *
 * Separates personal living expenses from investment (real estate) expenses.
 * Supports multiple frequencies (monthly, quarterly, yearly) and currencies (EUR, USD, MAD, AED).
 *
 * Personal expenses (from BUDGET_EXPENSES constant):
 *   - Living: housing, utilities, food, transport, healthcare
 *   - Subscriptions: streaming, memberships, insurance
 *   - Discretionary: travel, hobbies, dining
 *   - By zone: FR, UAE, MOROCCO
 *   - By type: housing, transport, health, discretionary, etc.
 *
 * Investment expenses (from IMMO_CONSTANTS.charges):
 *   - Loan payments (principal + interest)
 *   - Property insurance (assurance emprunteur)
 *   - Property taxes (taxe foncière)
 *   - Property management (copropriété)
 *   - Maintenance costs (per property)
 *
 * Aggregates:
 *   - Personal monthly total
 *   - Investment monthly total (by property)
 *   - Combined total
 *   - Breakdown by zone, type, currency
 *
 * @param {Object} portfolio - Portfolio data
 * @param {Object} fx - FX rates for currency conversion
 * @returns {Object} { personal, personalTotal, personalByZone, personalByType,
 *                     investment, investmentTotal, investmentByProperty,
 *                     combined, combinedTotal, ... }
 */
// v488 (audit) — SOURCE UNIQUE de la valeur à projeter pour un bien.
// Un bien en VEFA porte deux valeurs : `value` = coût réellement engagé (appels de fonds payés,
// 114 352,20 € pour Villejuif) et `deliveredValue` = valeur de marché une fois livré (~415 K). Projeter
// une appréciation ou un prix de cession sur la première n'a aucun sens : elle mesure ce qui a été
// décaissé, pas ce que vaut le bien. projectNW (v479) utilisait déjà deliveredValue ; deux autres
// boucles ne l'ont jamais fait, d'où des frais de sortie 2028 de 7 228 € ici contre 49 585 € là.
function valeurProjetable(prop) {
  return (prop && prop.conditional && prop.deliveredValue) ? prop.deliveredValue : (prop ? prop.value : 0);
}

function computeBudgetView(portfolio, fx, immoView) {
  const IC = IMMO_CONSTANTS;
  const p = portfolio;

  // Frequency → monthly divisor
  const freqDiv = { monthly: 1, quarterly: 3, yearly: 12 };

  // Helper to build an item
  // Un poste peut n'être PAS ENCORE actif (`startDate`) ou l'être déjà plus (`endDate`).
  // Sans cette notion, le budget comptait le loyer de Dubai comme s'il courait déjà, alors que
  // le logement est inclus jusqu'en octobre 2026 : ~2 800 €/mois de charges fixes en trop, et
  // un futur loyer figé sur l'ancien montant.
  const _moisCourant = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); })();
  function estActif(e) {
    if (e.startDate && _moisCourant < e.startDate) return false;
    if (e.endDate && _moisCourant > e.endDate) return false;
    return true;
  }

  function makeItem(e) {
    const div = freqDiv[e.freq] || 1;
    const actif = estActif(e);
    const monthlyNative = actif ? e.amount / div : 0;
    const monthlyEUR = e.currency === 'EUR' ? monthlyNative : monthlyNative / (fx[e.currency] || 1);
    // Montant futur conservé même inactif : l'écran doit pouvoir annoncer « à partir de … »
    // plutôt que de faire disparaître la ligne.
    const futurNative = e.amount / div;
    const futurEUR = e.currency === 'EUR' ? futurNative : futurNative / (fx[e.currency] || 1);
    return {
      label: e.label, amountNative: e.amount, currency: e.currency, freq: e.freq,
      monthlyNative, monthlyEUR, zone: e.zone, type: e.type,
      actif, startDate: e.startDate || null, endDate: e.endDate || null,
      futurMonthlyEUR: futurEUR, note: e.note || null,
    };
  }

  // ── PERSONAL EXPENSES (from BUDGET_EXPENSES) ──
  const personal = BUDGET_EXPENSES.map(makeItem);
  personal.sort((a, b) => b.monthlyEUR - a.monthlyEUR);

  const personalTotal = personal.reduce((s, i) => s + i.monthlyEUR, 0);
  const personalByZone = {};
  const personalByType = {};
  personal.forEach(i => {
    personalByZone[i.zone] = (personalByZone[i.zone] || 0) + i.monthlyEUR;
    personalByType[i.type] = (personalByType[i.type] || 0) + i.monthlyEUR;
  });

  // ── INVESTMENT EXPENSES (from IMMO_CONSTANTS.charges) ──
  // Each property: prêt, assurance crédit, PNO, taxe foncière, copropriété
  // Villejuif : franchise des prêts LCL. Tableaux du 03/07/2026 : P1 échéances d'intérêts dès le
  // 05/11/2028, P2 amortissement dès le 05/11/2028, P1 amortissement dès le 05/02/2029.
  const chargeLabels = { pret: 'Prêt', assurance: 'Assurance crédit', pno: 'PNO', tf: 'Taxe foncière', copro: 'Copropriété' };
  const propNames = { vitry: 'Vitry', rueil: 'Rueil', villejuif: 'Villejuif' };
  // Villejuif : acte signé, prêt débloqué PAR TRANCHES, intérêts intercalaires capitalisés.
  // Modèle courant : seule l'assurance prêt est comptée payée (51€/mois) — l'offre dit
  // « débute à la première échéance » : à trancher sur relevé bancaire. PNO/TF/copro après livraison.
  const villejuifActiveCharges = ['assurance']; // seules charges payées actuellement

  const investProperties = [];
  Object.entries(IC.charges).forEach(([prop, ch]) => {
    const isVillejuif = prop === 'villejuif';

    const items = [];
    let totalCharges = 0;
    let currentCharges = 0;
    Object.entries(ch).forEach(([key, val]) => {
      if (val > 0) {
        const isActive = isVillejuif ? villejuifActiveCharges.includes(key) : true;
        items.push({ label: chargeLabels[key] || key, monthlyEUR: val, active: isActive });
        totalCharges += val;
        if (isActive) currentCharges += val;
      }
    });

    // v488 (audit) — SOURCE UNIQUE. Ce bloc re-dérivait le loyer depuis data.js avec les seuls
    // champs historiques (loyerHC + parking + chargesLocataire), en ignorant les champs ajoutés
    // en v458/v463/v465 : la porte `bail.debut` et la part hors bail. Résultat : Vitry affichait
    // 770 €/mois de loyer et −682 € de cash-flow sur la page Budget, contre 1 270 € et −182 € sur
    // la page Immobilier — deux pages du même dashboard, le même bien, la même seconde.
    // On lit désormais la propriété déjà calculée par computeImmoView.
    const _propIV = immoView && immoView.properties
      ? immoView.properties.find(pr => pr.loanKey === prop)
      : null;
    let loyer = 0;
    if (_propIV) {
      // totalRevenue porte la réalité du flux (gating bail) ; futureLoyer garde
      // le loyer contractuel plein pour les biens pas encore livrés.
      loyer = _propIV.totalRevenue || 0;
    } else if (prop === 'vitry' && p.amine && p.amine.immo && p.amine.immo.vitry) {
      const v = p.amine.immo.vitry;   // repli si la vue immo n'est pas disponible
      loyer = (v.loyerHC || v.loyer || 0) + (v.chargesLocataire || 0);
    } else if (p.nezha && p.nezha.immo && p.nezha.immo[prop]) {
      const nz = p.nezha.immo[prop];
      loyer = (nz.loyerHC || nz.loyer || 0) + (nz.parking || 0) + (nz.chargesLocataire || 0);
    }

    // Villejuif : pas encore de loyer (bien non livré) — cohérent avec la doctrine v347.
    const currentLoyer = isVillejuif ? 0 : loyer;
    const cf = currentLoyer - currentCharges;
    const active = !isVillejuif; // fully active = all charges running

    investProperties.push({
      name: propNames[prop] || prop,
      prop,
      charges: items,
      totalCharges,        // Full future charges
      currentCharges,      // Currently paid (Villejuif: only assurance 51€)
      loyer: currentLoyer,
      futureLoyer: loyer,  // Expected loyer when delivered
      cf,
      active,              // false for Villejuif (partial)
    });
  });

  const investTotal = investProperties.reduce((s, p) => s + p.currentCharges, 0);
  const investLoyerTotal = investProperties.reduce((s, p) => s + p.loyer, 0);
  const investCFTotal = investLoyerTotal - investTotal;
  const rueilCourant = immoView?.properties.find(pr => pr.loanKey === 'rueil');
  const rueilProjete = fluxLmnpMensuel(immoView?.lmnpRueil, new Date().getFullYear());
  const ajustementLmnp = rueilCourant && rueilProjete != null ? rueilProjete - rueilCourant.cf : 0;

  // ── GRAND TOTAL (personal only — investment is separate) ──
  const totalMonthly = personalTotal;
  const totalYearly = personalTotal * 12;

  return {
    personal, personalTotal, personalByZone, personalByType,
    investProperties, investTotal, investLoyerTotal, investCFTotal,
    ajustementLmnp, investCFScenarioLmnp: investCFTotal + ajustementLmnp,
    totalMonthly, totalYearly,
  };
}

/**
 * v596 — Prochaines dates de détachement d'un dividende, CONFIRMÉES ou ESTIMÉES.
 *
 * Le calendrier (data.js `DIV_CALENDAR`) ne porte que les dates annoncées ; une fois passées, la
 * colonne « Vendre avant » restait vide (« - ») sur toutes les lignes jusqu'à la saisie manuelle de
 * l'année suivante. On projette donc chaque date passée d'un an (ou de plusieurs) tant qu'elle
 * n'est pas future, en la marquant « estimée » ; une date réellement saisie (même non confirmée)
 * l'emporte sur une projection à moins de 45 jours d'elle.
 *
 * Montant par date : `dps` de l'entrée s'il est donné ; sinon le DPS annuel divisé par le nombre
 * de versements (2 pour 'semi-annual', 4 pour 'quarterly').
 * @returns {Array<{date:Date, iso:string, joursRestants:number, confirmed:boolean, estimee:boolean, note:?string, dps:number, source:?string}>}
 */
export function prochainesExDates(cal, today = new Date()) {
  if (!cal || !(cal.dps > 0)) return [];
  const parAn = cal.frequency === 'quarterly' ? 4 : cal.frequency === 'semi-annual' ? 2 : 1;
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const jours = (d) => Math.ceil((d - today) / 86400000);
  const top = cal.confirmed === true;
  const saisies = (cal.exDates || []).map((e) => (typeof e === 'string'
    ? { date: new Date(e + 'T00:00:00'), confirmed: top, note: null, dps: null }
    : { date: new Date(e.date + 'T00:00:00'), confirmed: e.confirmed === true || (e.confirmed !== false && top && !e.estimee), note: e.note || null, dps: e.dps != null ? e.dps : null, estimee: e.estimee === true }));
  const futures = saisies.filter((e) => e.date > today).map((e) => ({ ...e, estimee: e.estimee === true }));
  saisies.filter((e) => e.date <= today).forEach((e) => {
    const d = new Date(e.date);
    while (d <= today) d.setFullYear(d.getFullYear() + 1);
    if (futures.some((f) => Math.abs(f.date - d) < 45 * 86400000)) return;
    futures.push({ date: d, confirmed: false, estimee: true, dps: e.dps,
      note: 'estimée d\'après le détachement du ' + iso(e.date).split('-').reverse().join('/') });
  });
  return futures.sort((a, b) => a.date - b.date).map((e) => ({
    date: e.date, iso: iso(e.date), joursRestants: jours(e.date), confirmed: !!e.confirmed && !e.estimee,
    estimee: !!e.estimee, note: e.note, dps: e.dps != null ? e.dps : cal.dps / parAn, source: cal.source || null,
  }));
}

/**
 * Compute dividend/WHT analysis for actions view
 */
function computeDividendAnalysis(ibkrPositions, fx) {
  const today = new Date();
  const oneYearLater = new Date(today);
  oneYearLater.setFullYear(oneYearLater.getFullYear() + 1);

  const positions = ibkrPositions.map(pos => {
    const divYield = DIV_YIELDS[pos.ticker] || 0;
    // v493 (audit) — la retenue était déduite de la PLACE DE COTATION : Airbus, cotée à Paris mais
    // néerlandaise, était projetée à 25 % alors que le versement du 23/04/2026 montre 15 %.
    // `whtCountry` porte le pays de source quand il diffère ; `geo` reste le repli.
    const whtRate = WHT_RATES[pos.whtCountry || pos.geo] || WHT_RATES[pos.geo === 'crypto' ? 'crypto' : 'france'] || 0;
    const annualDivGross = pos.valEUR * divYield;
    const whtAmount = annualDivGross * whtRate;
    const netDiv = annualDivGross - whtAmount;

    // Calendar-based projection: DPS × shares → exact EUR amount
    const cal = DIV_CALENDAR[pos.ticker];
    let projectedDivEUR = 0;
    let projectedWHT = 0;
    let nextExDate = null;
    let daysUntilEx = null;
    let nextExConfirmed = false;   // v303 — BUG-054 feature: true si dividende confirmé
    let nextExNote = null;          // v303 — note par-date
    let nextExEstimee = false;      // v596 — date projetée d'après l'an passé
    let nextExDps = null;           // v596 — montant de CE détachement (acompte ≠ solde)
    let upcomingPayments = [];

    let dpsNative = 0;
    let dpsCurrency = pos.currency;

    if (cal && cal.dps > 0) {
      dpsNative = cal.dps;
      // Compute projected dividend in EUR from DPS × shares
      const totalDivNative = cal.dps * pos.shares;
      projectedDivEUR = toEUR(totalDivNative, pos.currency, fx);
      projectedWHT = projectedDivEUR * whtRate;

      // v596 — dates confirmées ET estimées (prochainesExDates) : la colonne « Vendre avant »
      // n'est plus vide une fois les détachements de l'année passés.
      const futureExDates = prochainesExDates(cal, today);
      if (futureExDates.length > 0) {
        nextExDate = futureExDates[0].date;
        daysUntilEx = futureExDates[0].joursRestants;
        nextExConfirmed = futureExDates[0].confirmed;
        nextExEstimee = futureExDates[0].estimee;
        nextExNote = futureExDates[0].note;
        nextExDps = futureExDates[0].dps;
      }
      upcomingPayments = futureExDates.map(obj => ({
        exDate: obj.date, daysUntil: obj.joursRestants, confirmed: obj.confirmed,
        estimee: obj.estimee, note: obj.note, dps: obj.dps,
      }));
    }

    let recommendation = 'keep';
    let reason = '';
    let alternativeETF = '';

    if (divYield > 0.02 && whtRate > 0.15) {
      recommendation = 'switch';
      reason = 'Div yield élevé + WHT élevée → switch vers ETF capitalisant';
      if (pos.geo === 'france') alternativeETF = 'Amundi CAC 40 UCITS ETF Acc (C40)';
      else if (pos.geo === 'germany') alternativeETF = 'iShares Core DAX UCITS ETF Acc';
      else alternativeETF = 'ETF capitalisant équivalent';
    } else if (divYield > 0 && divYield <= 0.02 && whtRate > 0) {
      recommendation = 'keep';
      reason = 'Div yield faible — impact WHT limité';
    } else if (divYield === 0) {
      recommendation = 'keep';
      reason = 'Pas de dividendes — aucune WHT';
    }

    return {
      ticker: pos.ticker,
      label: pos.label,
      valEUR: pos.valEUR,
      shares: pos.shares,
      currency: pos.currency,
      dpsNative,
      dpsCurrency,
      divYield,
      annualDivGross,
      whtRate,
      whtAmount,
      netDiv,
      projectedDivEUR,
      projectedWHT,
      nextExDate,
      daysUntilEx,
      nextExConfirmed,                // v303 — true si dividende annoncé officiellement
      nextExNote,                      // v303 — note par-date (ex: "acompte 5.50€")
      nextExEstimee,
      nextExDps,
      divSource: (cal && cal.source) || null,  // v303 — provenance de la confirmation
      upcomingPayments,
      recommendation,
      reason,
      alternativeETF,
    };
  }).sort((a, b) => {
    // Sort by urgency: nearest ex-date first among SWITCHER, then by WHT impact
    if (a.recommendation === 'switch' && b.recommendation !== 'switch') return -1;
    if (a.recommendation !== 'switch' && b.recommendation === 'switch') return 1;
    if (a.recommendation === 'switch' && b.recommendation === 'switch') {
      // Both switch: sort by nearest deadline
      if (a.daysUntilEx !== null && b.daysUntilEx !== null) return a.daysUntilEx - b.daysUntilEx;
      if (a.daysUntilEx !== null) return -1;
      if (b.daysUntilEx !== null) return 1;
    }
    return b.whtAmount - a.whtAmount;
  });

  const totalAnnualDiv = positions.reduce((s, p) => s + p.annualDivGross, 0);
  const totalWHT = positions.reduce((s, p) => s + p.whtAmount, 0);
  const totalProjectedDiv = positions.reduce((s, p) => s + p.projectedDivEUR, 0);
  const totalProjectedWHT = positions.reduce((s, p) => s + p.projectedWHT, 0);
  const savingsIfEliminated = totalProjectedWHT;

  return {
    positions,
    totalAnnualDiv,
    totalWHT,
    totalProjectedDiv,
    totalProjectedWHT,
    savingsIfEliminated,
  };
}

// NW history chart removed v86 — no real historical data available

/**
 * Master compute function — returns complete STATE object for dashboard rendering
 *
 * Main entry point for all computations. Orchestrates six major views:
 *   1. immoView: Real estate assets, revenues, charges, wealth creation, fiscal impact
 *   2. cashView: Cash holdings, yields, inflation, FX impact
 *   3. actionsView: Equity positions (IBKR, SGTM, ESPP, Degiro), P&L, dividends
 *   4. budgetView: Personal and investment expense tracking
 *   5. creancesView: Receivables (invoices, family loans)
 *   6. dividendAnalysis: Dividend calendar, WHT optimization
 *
 * Key computation order:
 *   1. immoView computed FIRST (to extract CRDs for net wealth calculations)
 *   2. Amine & Nezha asset aggregation (using computed CRDs)
 *   3. Net worth calculation (assets - debts)
 *   4. Per-person statement (Amine, Nezha, Combined)
 *   5. Historical comparison (vs data.NW_HISTORY)
 *   6. Projection views (wealth creation forecast, exit cost scenarios)
 *
 * Handles:
 *   - Multi-currency consolidation (EUR, USD, AED, MAD, JPY)
 *   - FX rate conversion and daily variance tracking
 *   - Tax regimes (micro-foncier, micro-BIC, réal, regimes)
 *   - Multi-loan properties with sub-loan tracking
 *   - Conditional properties (not yet signed/delivered)
 *   - Dividend withholding tax optimization
 *   - Exit cost forecasting (PV tax, IRA, agency fees, TVA clawback)
 *
 * Performance: Pure computation, no I/O, ~100ms on modern hardware
 *
 * @param {Object} portfolio - Complete portfolio data from data.js
 * @param {Object} fx - Current FX rates {EUR: 1, USD: rate, AED: rate, ...}
 * @param {string} stockSource - 'live' (use current market prices) or 'statique' (use static NAV)
 * @returns {Object} STATE object:
 *   {
 *     immoView: {...},
 *     cashView: {...},
 *     actionsView: {...},
 *     budgetView: {...},
 *     creancesView: {...},
 *     dividendAnalysis: {...},
 *     amine: {...}, nezha: {...}, combined: {...},
 *     netWorthHistory: [{date, nw, change}, ...],
 *     forecastChart: {projections: [...], exitCosts: {...}, ...},
 *     fxDaily: {variance: {...}, rates: {...}},
 *     ... (additional metadata)
 *   }
 */
// v454 — un marché qui n'a pas encore coté AUJOURD'HUI (dans SON fuseau) n'a pas de
// P&L « jour ». Sans ce garde, tant que la séance n'avait pas ouvert (week-end, lundi
// matin, pré-ouverture US), le « jour » affichait la DERNIÈRE séance (previousClose
// étant celle d'avant) — signalé par Amine le 10/08/2026. Pas d'info → comportement
// historique (fallbacks statiques sans heure d'échange).
// v458 — barème pluriannuel de taxe foncière (Vitry : avis 2026). 2026-27 : exonération
// partielle art. 1383 CGI (1 320 €/an) ; base pleine dès 2028 (1 950 €/an), avec options :
// revalorisation des bases +2 %/an et « réclamation catégorie » (cat. 4 → 5 ≈ 1 700 €/an),
// toutes deux DÉSACTIVÉES par défaut.
function tfAnnuelleFromSchedule(annee, s) {
  if (!s) return null;
  if (annee <= 2027) {
    const v = s['y' + annee];
    return v != null ? v : (s.y2027 != null ? s.y2027 : s.y2026);
  }
  let base = (s.reclamationCategorie && s.reclamationCategorie.active && s.reclamationCategorie.tf2028 != null)
    ? s.reclamationCategorie.tf2028 : s.base2028;
  if (s.revaloActive && s.revaloAnnuelle) base = base * Math.pow(1 + s.revaloAnnuelle, annee - 2028);
  return base;
}

export function sessionOuverteAujourdhui(lastTradeTs, exchangeTz) {
  if (!lastTradeTs || !exchangeTz) return true;
  try {
    const f = new Intl.DateTimeFormat('fr-CA', { timeZone: exchangeTz });
    return f.format(new Date(lastTradeTs * 1000)) === f.format(new Date());
  } catch (e) { return true; }
}

export function compute(portfolio, fx, stockSource = 'statique') {
  const p = portfolio;
  const m = p.market;

  // ---- IMMO VIEW (computed early so CRDs are available for NW) ----
  const immoView = computeImmoView(p, fx);
  // Extract computed CRDs from amort schedules (more accurate than static snapshots)
  const immoCRDs = {};
  // Même principe pour les VALEURS que pour les CRD : `computeImmoView` est l'autorité (c'est
  // elle que la surcouche Supabase alimente, et elle applique l'appréciation mensuelle depuis
  // la date de valorisation). Le net worth lisait `p.*.immo.*.value` brut : la page d'accueil
  // annonçait 677 659 € et la vue détaillée 677 873 €, l'écart étant l'appréciation de Rueil
  // depuis août. Deux chiffres pour le même patrimoine, dont aucun contrôle ne rendait compte.
  const immoValues = {};
  immoView.properties.forEach(prop => { immoCRDs[prop.loanKey] = prop.crd; immoValues[prop.loanKey] = prop.value; });

  // ---- AMINE ----
  const amineWioBusiness = p.amine.uae.wioBusiness || 0;
  // v554 — dette de la carte Wio Credit : un achat à crédit réduit le patrimoine DÈS qu'il est
  // fait, pas au remboursement. Même retranchement que la ligne « Wio Credit (carte) » du cash.
  const amineWioCreditDuAED = wioCreditDuAED(p);
  const amineUaeAED = p.amine.uae.mashreq + p.amine.uae.wioSavings + p.amine.uae.wioCurrent + amineWioBusiness - amineWioCreditDuAED;
  const amineUae = toEUR(amineUaeAED, 'AED', fx);  // UAE = AED accounts only
  const amineRevolutEUR = p.amine.uae.revolutEUR;   // Revolut = French account (EUR)
  // v354 — nouveaux comptes : Banque Populaire (EUR) + Binance USDT (stablecoin ≈ USD)
  const amineBanquePopulaire = p.amine.uae.banquePopulaire || 0;                       // EUR
  const amineBinanceUSDT = toEUR(p.amine.uae.binanceUSDT || 0, 'USD', fx);             // USDT ≈ USD
  // v484 — comptes sociétés (EUR) : iBanq (Bairok Consulting LLC) + Wise (Bridgevale Consulting UK)
  const amineIbanqBairok = soldeIbanqBairok(p).montant   // v589 — relevé observé + crédits constatés depuis
    + toEUR(p.amine.uae.ibanqBairokAED || 0, 'AED', fx);   // v616 — sous-compte AED d'iBanq 2.0
  const amineBridgevale = p.amine.uae.bridgevaleWise || 0;
  // Weighted average yield for Cash UAE bucket (AED accounts only)
  const amineUaeYield = amineUae > 0
    ? (toEUR(p.amine.uae.mashreq, 'AED', fx) * CASH_YIELDS.mashreq
      + toEUR(p.amine.uae.wioSavings, 'AED', fx) * CASH_YIELDS.wioSavings
      + toEUR(p.amine.uae.wioCurrent, 'AED', fx) * CASH_YIELDS.wioCurrent
      + toEUR(amineWioBusiness, 'AED', fx) * 0) / amineUae  // Wio Business: 0% yield
    : 0;
  const amineRevolutYield = CASH_YIELDS.revolutEUR;
  const amineMoroccoMAD = p.amine.maroc.attijari + p.amine.maroc.nabd + (p.amine.maroc.cih || 0) + (p.amine.maroc.bmce || 0); // v353 — + CIH ; v617 — + BMCE
  const amineMoroccoCash = toEUR(amineMoroccoMAD, 'MAD', fx);
  const amineMoroccoYield = amineMoroccoCash > 0
    ? (toEUR(p.amine.maroc.attijari, 'MAD', fx) * CASH_YIELDS.attijari
      + toEUR(p.amine.maroc.nabd, 'MAD', fx) * CASH_YIELDS.nabd
      + toEUR(p.amine.maroc.cih || 0, 'MAD', fx) * (CASH_YIELDS.cih || 0)) / amineMoroccoCash
    : 0;
  const amineSgtm = toEUR(p.amine.sgtm.shares * m.sgtmPriceMAD, 'MAD', fx);
  const amineIbkr = computeIBKR(p, fx, stockSource);
  // Separate IBKR broker cash (EUR+USD+AED) for reclassification to Cash category
  // JPY margin (carry trade) stays with IBKR as investment position
  // v351 — AED inclus (solde converti EUR→AED juin 2026) : c'est du cash, pas un investissement
  const amineIbkrCashForCash = p.amine.ibkr.cashEUR + toEUR(p.amine.ibkr.cashUSD || 0, 'USD', fx) + toEUR(p.amine.ibkr.cashAED || 0, 'AED', fx);
  const amineIbkrForActions = amineIbkr - amineIbkrCashForCash; // positions + JPY carry
  const amineEsppShares = toEUR(p.amine.espp.shares * m.acnPriceUSD, 'USD', fx);
  const amineEsppCash = p.amine.espp.cashEUR || 0; // BUG-020: include ESPP account cash in NW
  const amineEspp = amineEsppShares + amineEsppCash;
  const amineVitryCRD = immoCRDs.vitry ?? p.amine.immo.vitry.crd;
  const amineVitryValue = immoValues.vitry ?? p.amine.immo.vitry.value;
  const amineVitryEquityBrute = amineVitryValue - amineVitryCRD;
  // Net equity = after exit costs, floored at 0 (if negative → not mature enough to sell)
  const vitryExitCosts = immoView.properties.find(pr => pr.loanKey === 'vitry')?.exitCosts;
  // v590 — signed: a residual debt above the sale value stays a liability (no floor at 0).
  const amineVitryEquity = vitryExitCosts ? vitryExitCosts.netEquityAfterExit : amineVitryEquityBrute;
  const amineVehicles = p.amine.vehicles.cayenne + p.amine.vehicles.mercedes;

  // Creances — split by type: pro (factures clients) vs perso (prêts famille/amis)
  // Exclude recouvré (fully paid) items to avoid double-counting with cash already in bank.
  // For partially paid items, use remaining = amount - payments.
  let amineRecvPro = 0, amineRecvPersonal = 0;
  if (p.amine.creances.items) {
    p.amine.creances.items.forEach(c => {
      if (c.status === 'recouvré') return; // already in cash — skip to avoid double-count
      const val = valeurCreanceRestanteEUR(c, fx);
      if (c.type === 'pro') amineRecvPro += val;
      else amineRecvPersonal += val;
    });
  }

  const amineTva = tvaPonderee(p.amine);

  // Facturation positions (inter-personnes: Augustin/Azarkan, Benoit/Badre, ...)
  // Source: https://lallakenza.github.io/facturation/ via shared localStorage
  // (same origin: lallakenza.github.io). Falls back to data.js hardcoded values.
  //
  // localStorage key: 'facturation_positions' (written by facturation/render-amine.js)
  // Schema (current):
  //   { combined: { mad }, counterparts: {...}, augustin: {...}, benoit: {...}, updatedAt }
  //
  // CANONICAL: combined.mad = somme des positions des contreparties en MAD natif
  //   (= scénario "tout payé au Maroc", deal contractuel d'Amine).
  // Network NW utilise ce total convertible en EUR via Yahoo MAD/EUR pour
  // homogénéité avec le reste du dashboard (qui est en EUR).
  // ── Facturation : lue au CONTRAT publié par 2048, jamais devinée ──────────────────────
  // Le repli codé dans data.js a été retiré : il donnait Benoit débiteur là où le contrat
  // le donne créancier, ignorait Bob, et aboutissait à −1 424 € au lieu de −788 €. Faute de
  // contrat, la facturation est ABSENTE et l'écran le dit — un zéro annoncé vaut mieux
  // qu'un chiffre faux indiscernable d'un chiffre juste.
  let amineFacturationNet = 0;
  let _factuSrc = 'indisponible';
  let _factuCounterparts = [];
  const _lu = lireContratEnCache(typeof localStorage !== 'undefined' ? localStorage : null);
  let _factuMeta = {
    canal: 'indisponible', schemaVersion: null, producerVersion: null, dataAsOf: null,
    ageJours: null, fraicheur: 'indisponible', etat: _lu.code, raison: _lu.raison,
    netMAD: null, positions: [], herite: false,
  };

  if (_lu.contrat) {
    const c = _lu.contrat;
    // Un contrat PÉRIMÉ reste comptabilisé — c'est la dernière position connue, et
    // l'ignorer creuserait un trou dans le patrimoine. Mais son état est affiché.
    amineFacturationNet = toEUR(c.netMAD, c.devise, fx);
    _factuCounterparts = c.positions.map((x) => x.nom);
    _factuSrc = 'contrat 2048 ' + c.schemaVersion + ' (' + c.canal + ', ' + c.dataAsOf + ')';
    _factuMeta = {
      canal: c.canal === 'http' ? 'contrat distant (HTTP)' : 'contrat en cache local (r\u00e9seau indisponible)',
      schemaVersion: c.schemaVersion, producerVersion: c.producerVersion,
      dataAsOf: c.dataAsOf, ageJours: c.ageJours, fraicheur: c.fraicheur,
      etat: c.fraicheur, raison: null, netMAD: c.netMAD, positions: c.positions, herite: false,
    };
  } else {
    // ── Repli : l'objet libre hérité, si 2048 n'a pas encore publié le contrat ──
    try {
      const raw = typeof localStorage !== 'undefined' && localStorage.getItem('facturation_positions');
      if (raw) {
        const fp = JSON.parse(raw);
        let netMAD = null;
        if (fp.combined && fp.combined.mad != null) {
          netMAD = fp.combined.mad;
          _factuCounterparts = fp.counterparts && typeof fp.counterparts === 'object'
            ? Object.values(fp.counterparts).map((x, i) => (x && x.label) || Object.keys(fp.counterparts)[i])
            : (fp.combinedLabels || []);
        } else if (fp.augustin || fp.benoit) {
          netMAD = ((fp.augustin && fp.augustin.mad) || 0) + ((fp.benoit && fp.benoit.dh) || 0);
          _factuCounterparts = ['Augustin', 'Benoit'];
        }
        if (netMAD != null) {
          amineFacturationNet = toEUR(netMAD, 'MAD', fx);
          const _dAs = typeof fp.updatedAt === 'string' ? fp.updatedAt.slice(0, 10) : null;
          _factuSrc = 'localStorage hérité (' + (_dAs || '?') + ')';
          _factuMeta = {
            canal: 'localStorage (format hérité, non versionné)', schemaVersion: null,
            producerVersion: 'inconnue', dataAsOf: _dAs,
            ageJours: _dAs ? Math.floor((Date.now() - Date.parse(_dAs + 'T00:00:00Z')) / 86400000) : null,
            fraicheur: 'inconnue', etat: 'herite', raison: _lu.raison,
            netMAD, positions: [], herite: true,
          };
        }
      }
    } catch (e) { /* localStorage indisponible ou JSON illisible */ }
  }

  console.log('[engine] Facturation net:', Math.round(amineFacturationNet), 'EUR — source:', _factuSrc);

  // Cash includes brokerage cash (EUR+USD from IBKR + ESPP) for consistency with cash view
  // Excludes IBKR JPY carry trade (stays with Actions as investment position)
  const amineBrokerCash = amineIbkrCashForCash + amineEsppCash;
  const amineCashTotal = amineUae + amineRevolutEUR + amineBanquePopulaire + amineBinanceUSDT + amineIbanqBairok + amineBridgevale + amineMoroccoCash + amineBrokerCash; // v354 + BP/Binance ; v484 + iBanq/Bridgevale
  // Actions = positions-only (broker cash reclassified to Cash above)
  // Math: ibkrForActions + esppShares + cashTotal_new = ibkr + espp + cashTotal_old (identical NW)
  const amineTotalAssets = amineIbkrForActions + amineEsppShares + amineCashTotal + amineSgtm
    + amineVitryEquity + amineVehicles + amineRecvPro + amineRecvPersonal;
  const amineNW = amineTotalAssets + amineTva + amineFacturationNet;

  // Calculate delta from previous NW in history + compute timeframe label
  // NW_HISTORY is empty (v150), so deltas are always null
  const _prevEntry = NW_HISTORY && NW_HISTORY.length > 1 ? NW_HISTORY[NW_HISTORY.length - 2] : null;
  const previousAmineNW = _prevEntry?.amineNW || null;
  const amineNWDelta = previousAmineNW ? amineNW - previousAmineNW : null;
  const amineNWDeltaPct = previousAmineNW ? ((amineNW - previousAmineNW) / previousAmineNW * 100) : null;
  // Compute timeframe label from NW_HISTORY dates
  let nwDeltaTimeframe = 'vs dernier point';
  if (_prevEntry?.date) {
    const [py, pm] = _prevEntry.date.split('-').map(Number);
    const now = new Date();
    const months = (now.getFullYear() - py) * 12 + (now.getMonth() + 1 - pm);
    nwDeltaTimeframe = months <= 1 ? 'ce mois' : months < 12 ? 'sur ' + months + ' mois' : 'sur ' + Math.round(months/12) + ' an' + (months >= 24 ? 's' : '');
  }

  const amine = {
    nw: amineNW,
    nwDelta: amineNWDelta,
    nwDeltaPct: amineNWDeltaPct,
    nwDeltaTimeframe: nwDeltaTimeframe,
    _facturationSource: _factuSrc, // v386 — provenance (localStorage vs data.js fallback) pour les snapshots
    _facturationMeta: _factuMeta,  // v528 — canal, schéma, producteur, dataAsOf, fraîcheur
    ibkr: amineIbkr,           // full IBKR NAV (positions + all cash incl. JPY carry)
    ibkrForActions: amineIbkrForActions, // positions + JPY carry (excl. EUR/USD cash → moved to Cash)
    espp: amineEspp,           // full ESPP value (shares + cash)
    esppForActions: amineEsppShares,     // shares only (cash → moved to Cash)
    // v569 — regroupement par COURTIER pour l'affichage : l'ACN (plan ESPP) rejoint le courtier qui
    // la détient. Les agrégats ci-dessus restent ceux du calcul (IBKR = compte reconstitué par trades).
    acnCourtier: courtierACN(p, 'amine'),
    ibkrAvecACN: amineIbkrForActions + (courtierACN(p, 'amine') === 'IBKR' ? amineEsppShares : 0),
    ubsForActions: courtierACN(p, 'amine') === 'UBS' ? amineEsppShares : 0,
    brokerCash: amineBrokerCash,         // IBKR EUR/USD + ESPP cash (in Cash category)
    sgtm: amineSgtm,
    uae: amineUae,
    uaeAED: amineUaeAED,
    revolutEUR: amineRevolutEUR,
    banquePopulaire: amineBanquePopulaire, // v359 — exposé pour la table détail Amine
    ibanqBairok: amineIbanqBairok,          // v484 — exposé pour les tables détail
    bridgevaleWise: amineBridgevale,        // v484
    binanceUSDT: amineBinanceUSDT,         // v359
    moroccoCash: amineMoroccoCash,
    moroccoMAD: amineMoroccoMAD,
    morocco: amineMoroccoCash + amineSgtm,
    vitryValue: amineVitryValue,
    vitryCRD: amineVitryCRD,
    vitryEquity: amineVitryEquity, // net (after exit costs, floored at 0)
    vitryEquityBrute: amineVitryEquityBrute,
    vehicles: amineVehicles,
    recvPro: amineRecvPro,
    recvPersonal: amineRecvPersonal,
    tva: amineTva,
    facturationNet: amineFacturationNet, // position nette issue du site de facturation
    // Périmètre RÉEL du calcul, pour que l'écran cesse d'annoncer « Augustin − Benoit »
    // pendant que le pont localStorage agrège un nombre arbitraire de contreparties (Bob
    // compris). Le libellé se dérive d'ici, il ne se réécrit plus à la main.
    facturationCounterparts: _factuCounterparts,
    totalAssets: amineTotalAssets,
    cashTotal: amineCashTotal,
    // v305 — Patrimoine financier mobilisable = cash (UAE + EUR + Maroc +
    // broker) + positions liquides (IBKR actions + ESPP shares + SGTM).
    // Exclut : immo (vitryEquity), véhicules, créances/facturation (timing
    // incertain), TVA (dette). Utilisé pour calibrage "cash war chest" +
    // liquidité mobilisable rapidement si besoin.
    financialMobilisable: amineCashTotal + amineIbkrForActions + amineEsppShares + amineSgtm,
    // Ce détail DOIT couvrir `financialMobilisable` en entier. Quatre comptes ajoutés en
    // v354/v484 (Banque Populaire, Binance, iBanq, Bridgevale) entraient dans `amineCashTotal`
    // sans figurer ici : le détail affiché à l'écran était inférieur de ~21 600 € à son propre
    // total, sans que rien ne le signale. Le rendu somme désormais ces lignes et alerte si
    // l'égalité se rompt — ajouter un compte au cash sans l'ajouter ici devient visible.
    financialMobilisableBreakdown: {
      uae: amineUae,                          // Mashreq + Wio × 3
      revolutEUR: amineRevolutEUR,            // Revolut UAE (EUR)
      banquePopulaire: amineBanquePopulaire,  // Banque Populaire (v354)
      binanceUSDT: amineBinanceUSDT,          // Binance USDT (v354)
      ibanqBairok: amineIbanqBairok,          // iBanq — société Bairok (v484)
      bridgevale: amineBridgevale,            // Wise — société Bridgevale (v484)
      moroccoCash: amineMoroccoCash,          // Attijari
      brokerCash: amineBrokerCash,            // IBKR EUR/USD + ESPP cash
      ibkrPositions: amineIbkrForActions,     // IBKR positions (hors broker cash ré-classé)
      esppShares: amineEsppShares,            // ESPP shares (hors cash UBS)
      sgtm: amineSgtm,                        // SGTM Casablanca
    },
  };

  // ---- NEZHA ----
  const nezhaRueilCRD = immoCRDs.rueil ?? p.nezha.immo.rueil.crd;
  const nezhaRueilValue = immoValues.rueil ?? p.nezha.immo.rueil.value;
  const nezhaRueilEquityBrute = nezhaRueilValue - nezhaRueilCRD;
  // Net equity = after exit costs, floored at 0
  const rueilExitCosts = immoView.properties.find(pr => pr.loanKey === 'rueil')?.exitCosts;
  // v590 — signed: a residual debt above the sale value stays a liability (no floor at 0).
  const nezhaRueilEquity = rueilExitCosts ? rueilExitCosts.netEquityAfterExit : nezhaRueilEquityBrute;
  const villejuifSigned = !!p.nezha.immo.villejuif.signed;
  // v543 — VEFA en construction : valeur portée = COÛT ENGAGÉ (appels payés), CRD des tableaux LCL
  // (capital tiré) directement depuis buildProperty pour une cohérence totale avec l'immoView.
  const _vjProp = immoView.properties.find(pr => pr.loanKey === 'villejuif');
  const nezhaVillejuifCRD = _vjProp ? _vjProp.crd : (immoCRDs.villejuif ?? p.nezha.immo.villejuif.crd);
  const _vjValue = _vjProp ? _vjProp.value : p.nezha.immo.villejuif.value;
  // Si pas signé : on ne compte que les frais de réservation (récupérables)
  const villejuifExitCosts = _vjProp?.exitCosts;
  const nezhaVillejuifEquityBrute = _vjValue - nezhaVillejuifCRD;
  const nezhaVillejuifEquity = villejuifSigned
    ? (villejuifExitCosts ? villejuifExitCosts.netEquityAfterExit : nezhaVillejuifEquityBrute)   // v590 — signed
    : 0;
  const nezhaVillejuifReservation = !villejuifSigned ? (p.nezha.immo.villejuif.reservationFees || 0) : 0;
  // Nezha cash — detailed accounts
  // v545 — compte IBKR PROPRE de Nezha, ventilé comme celui d'Amine : les TITRES vont en
  // « Actions » (valorisés au prix live), le CASH courtier reste en « Cash » (France).
  // Avant v545 le compte était une seule ligne de cash « à investir » (valeur nette).
  const nc = p.nezha.cash;
  const nezhaIbkrPositions = p.nezha.ibkr ? computeIBKRPositions(p, fx, p.nezha.ibkr, 'Nezha') : [];
  const nezhaIbkrForActions = nezhaIbkrPositions.reduce((s2, x) => s2 + x.valEUR, 0);
  const nezhaIbkrCash = nezhaIbkrCashEUR(p, fx);
  const nezhaCashFranceEUR = nc.revolutEUR + nc.creditMutuelCC + nc.lclLivretA + nc.lclCompteDepots + nezhaIbkrCash;
  const nezhaCashMarocEUR = toEUR(nc.attijariwafarMAD, 'MAD', fx);
  const nezhaCashUAE_EUR = toEUR(nc.wioAED, 'AED', fx);
  const nezhaSgtm = toEUR(p.nezha.sgtm.shares * m.sgtmPriceMAD, 'MAD', fx);
  // Nezha ESPP (Accenture via UBS)
  const nezhaEsppData = p.nezha.espp || {};
  const nezhaEsppShares = nezhaEsppData.shares || 0;
  const nezhaEsppSharesVal = toEUR(nezhaEsppShares * m.acnPriceUSD, 'USD', fx);
  const nezhaEsppCash = toEUR(nezhaEsppData.cashUSD || 0, 'USD', fx); // BUG-020: include ESPP account cash in NW
  const nezhaEspp = nezhaEsppSharesVal + nezhaEsppCash;
  // BUG-043 (v297): Use per-lot historical FX (via esppLotCostEUR) instead of current FX × totalCostBasisUSD
  // Previously: toEUR(nezhaEsppData.totalCostBasisUSD, 'USD', fx) — drifted vs computeActionsView
  // Now: identical formula to computeActionsView, so nezha.esppUnrealizedPL is consistent everywhere
  const nezhaEsppCostBasisEUR = (nezhaEsppData.lots || []).reduce((s, l) => s + esppLotCostEUR(l, 1.10), 0);
  const nezhaEsppUnrealizedPL = nezhaEspp - nezhaEsppCostBasisEUR;
  // Caution Rueil — dette envers locataire
  const nezhaCautionRueil = p.nezha.cautionRueil || 0;
  // v328 — Montres / objets de valeur (actifs physiques Nezha)
  // Somme les valeurs pre-owned estimées de tous les objets dans nezha.watches
  // Actuellement : Rolex Datejust 31 Rolesor Everose (278271-0004)
  const nezhaWatches = Object.values(p.nezha.watches || {}).reduce((s, v) => s + (v || 0), 0);
  // BUG-033: iterate all Nezha créances (not just items[0])
  let nezhaRecvOmar = 0;
  let nezhaRecvOmarGrossMAD = 0;    // v340 — montant brut (avant probabilité), MAD natif
  let nezhaRecvOmarWeightedMAD = 0; // v340 — après probabilité, MAD natif (pour label honnête)
  if (p.nezha.creances && p.nezha.creances.items) {
    p.nezha.creances.items.forEach(c => {
      if (c.status === 'recouvré') return; // same rule as Amine: skip recouvré
      const remaining = resteCreance(c);
      const prob = (c.probability !== undefined ? c.probability : 1);
      nezhaRecvOmar += toEUR(remaining * prob, c.currency, fx);
      if (c.currency === 'MAD') { nezhaRecvOmarGrossMAD += remaining; nezhaRecvOmarWeightedMAD += remaining * prob; }
    });
  }
  // Cash includes ESPP broker cash for consistency with cash view
  const nezhaBrokerCash = nezhaEsppCash;
  const nezhaCash = nezhaCashFranceEUR + nezhaCashMarocEUR + nezhaCashUAE_EUR + nezhaBrokerCash;
  const nezhaEsppForActions = nezhaEsppSharesVal; // shares only (cash reclassified above)
  // BUG-044 (v297): Include nezhaVillejuifEquity in nezhaNW. Previously `nezhaNW` only had the
  // `reservationFees` (when !signed) and `coupleNW` added `+ nezhaVillejuifEquity` separately.
  // That left `s.nezha.nw` (used in insights, renderers, ownership splits) understated as soon as
  // villejuif is signed. Now NW is correct at owner level; coupleNW = amineNW + nezhaNW cleanly.
  // When !signed: nezhaVillejuifEquity=0 and reservationFees counts (behavior unchanged).
  // When signed: nezhaVillejuifEquity counts and reservationFees=0 (no double-count by construction).
  // v328 — nezhaWatches ajouté au NW Nezha (actif physique, classé "Autres actifs")
  const nezhaNW = nezhaRueilEquity + nezhaCash + nezhaSgtm + nezhaEsppForActions + nezhaIbkrForActions + nezhaRecvOmar + nezhaVillejuifEquity + nezhaVillejuifReservation + nezhaWatches - nezhaCautionRueil;

  // Calculate delta from previous NW in history
  // NW_HISTORY is empty (v150), so deltas are always null
  const previousNezhaNW = NW_HISTORY && NW_HISTORY.length > 1 ? NW_HISTORY[NW_HISTORY.length - 2]?.nezhaNW : null;
  const nezhaNWDelta = previousNezhaNW ? nezhaNW - previousNezhaNW : null;
  const nezhaNWDeltaPct = previousNezhaNW ? ((nezhaNW - previousNezhaNW) / previousNezhaNW * 100) : null;

  const nezha = {
    nw: nezhaNW,
    nwDelta: nezhaNWDelta,
    nwDeltaPct: nezhaNWDeltaPct,
    nwDeltaTimeframe: nwDeltaTimeframe,
    // v346 — `nwWithVillejuif` supprimé : depuis l'acte signé (05/06/2026), l'equity Villejuif
    // est nativement dans nezhaNW (BUG-044) — la projection alternative n'a plus d'objet.
    rueilValue: nezhaRueilValue,
    rueilCRD: nezhaRueilCRD,
    rueilEquity: nezhaRueilEquity, // net (after exit costs, floored at 0)
    rueilEquityBrute: nezhaRueilEquityBrute,
    villejuifValue: _vjValue, // v357 — appels payés si en construction, sinon valeur livrée
    villejuifCRD: nezhaVillejuifCRD,
    villejuifEquity: nezhaVillejuifEquity, // net (after exit costs, floored at 0)
    villejuifEquityBrute: nezhaVillejuifEquityBrute,
    villejuifSigned: villejuifSigned,
    villejuifReservation: nezhaVillejuifReservation,
    // Detailed cash
    cashFrance: nezhaCashFranceEUR,
    cashMaroc: nezhaCashMarocEUR,
    cashMarocMAD: nc.attijariwafarMAD,
    cashUAE: nezhaCashUAE_EUR,
    cashUAE_AED: nc.wioAED,
    revolutEUR: nc.revolutEUR,
    creditMutuel: nc.creditMutuelCC,
    livretA: nc.lclLivretA,
    lclDepots: nc.lclCompteDepots,
    ibkrEUR: nezhaIbkrCash,    // v545 — cash courtier IBKR Nezha (EUR + USD→EUR) ; les titres sont dans ibkrForActions
    ibkrForActions: nezhaIbkrForActions, // v545 — titres IBKR Nezha (VWCE, IBKR…) au prix live
    ibkrPositions: nezhaIbkrPositions,   // v545 — lignes détaillées (owner 'Nezha')
    sgtm: nezhaSgtm,
    espp: nezhaEspp,             // full ESPP (shares + cash)
    esppForActions: nezhaEsppForActions, // shares only (cash → moved to Cash)
    acnCourtier: courtierACN(p, 'nezha'),                                               // v569
    ibkrAvecACN: (nezhaIbkrForActions || 0) + (courtierACN(p, 'nezha') === 'IBKR' ? nezhaEsppForActions : 0),
    ubsForActions: courtierACN(p, 'nezha') === 'UBS' ? nezhaEsppForActions : 0,
    brokerCash: nezhaBrokerCash,
    esppShares: nezhaEsppShares,
    esppCostBasisEUR: nezhaEsppCostBasisEUR,
    esppUnrealizedPL: nezhaEsppUnrealizedPL,
    cautionRueil: nezhaCautionRueil,
    watches: nezhaWatches,                 // v328 — somme des montres (EUR)
    rolexDatejust: p.nezha.watches?.rolexDatejust || 0, // v328 — détail Datejust 31 Rolesor Everose
    recvOmar: nezhaRecvOmar,
    // BUG-033: sum all active Nezha creances in MAD for display
    recvOmarMAD: p.nezha.creances && p.nezha.creances.items
      ? p.nezha.creances.items.filter(c => c.status !== 'recouvré').reduce((s, c) => {
          const remaining = c.amount - (c.payments || []).reduce((ps, pay) => ps + pay.amount, 0);
          const prob = c.probability !== undefined ? c.probability : 1;
          return s + (remaining * prob * (c.currency === 'MAD' ? 1 : 0));
        // v493 (audit) — un `|| 28000` se déclenchait sur un total légitimement NUL : le jour où
        // la créance Omar passe en « recouvré », le tableau consolidé réaffichait 28 000 MAD.
        }, 0)
      : 0,
    cash: nezhaCash,
    // v305 — Patrimoine financier mobilisable côté Nezha.
    // Même définition que pour Amine : cash (tous comptes) + positions
    // liquides (ESPP actions + SGTM + titres de son compte IBKR propre, v545).
    financialMobilisable: nezhaCash + nezhaEsppForActions + nezhaSgtm + nezhaIbkrForActions,
    financialMobilisableBreakdown: {
      cashFrance: nezhaCashFranceEUR,         // Revolut + CM + LivretA + LCL
      cashMaroc:  nezhaCashMarocEUR,          // Attijari MAD
      cashUAE:    nezhaCashUAE_EUR,           // Wio AED
      brokerCash: nezhaBrokerCash,            // ESPP cash UBS
      esppShares: nezhaEsppForActions,        // ESPP Nezha (shares only)
      sgtm:       nezhaSgtm,                  // SGTM Casablanca (Nezha shares)
      ibkrTitres: nezhaIbkrForActions,        // v545 — titres IBKR Nezha
    },
  };

  // ---- COUPLE ----
  // Net equity (post exit costs, floored at 0 per property)
  const coupleImmoEquity = amineVitryEquity + nezhaRueilEquity + nezhaVillejuifEquity;
  const coupleImmoEquityBrute = amineVitryEquityBrute + nezhaRueilEquityBrute + (villejuifSigned ? nezhaVillejuifEquityBrute : 0);
  const coupleImmoValue = amine.vitryValue + nezha.rueilValue + (villejuifSigned ? nezha.villejuifValue : 0);
  const coupleImmoCRD = amine.vitryCRD + nezha.rueilCRD + (villejuifSigned ? nezha.villejuifCRD : 0);
  // BUG-044 (v297): nezhaVillejuifEquity is now already inside nezhaNW (when signed).
  // Removing the extra `+ nezhaVillejuifEquity` to preserve invariant coupleNW = amineNW + nezhaNW.
  const coupleNW = amineNW + nezhaNW;
  const nbBiens = villejuifSigned ? 3 : 2;

  // Calculate couple delta as SUM of individual deltas (ensures consistency: couple delta = amine delta + nezha delta)
  // Using individual deltas instead of coupleNW history because NW_HISTORY.coupleNW may not equal amineNW+nezhaNW
  // NW_HISTORY is empty (v150), so deltas are always null
  const nwDelta = (amineNWDelta !== null && nezhaNWDelta !== null) ? amineNWDelta + nezhaNWDelta : null;
  const previousCoupleNW = nwDelta !== null ? coupleNW - nwDelta : null;
  const nwDeltaPct = previousCoupleNW ? (nwDelta / previousCoupleNW * 100) : null;

  const couple = {
    nw: coupleNW,
    nwDelta: nwDelta,
    nwDeltaPct: nwDeltaPct,
    nwDeltaTimeframe: nwDeltaTimeframe,
    immoEquity: coupleImmoEquity, // net (after exit costs)
    immoEquityBrute: coupleImmoEquityBrute,
    immoValue: coupleImmoValue,
    immoCRD: coupleImmoCRD,
    nbBiens: nbBiens,
    cashTotal: amineCashTotal + nezhaCash, // includes broker cash (IBKR EUR/USD + ESPP)
    actionsTotal: amineIbkrForActions + amineEsppShares + amineSgtm + nezhaEsppForActions + nezhaSgtm + nezhaIbkrForActions,
    // v305 — Mobilisable couple = Amine mobilisable + Nezha mobilisable.
    // Identité : cashTotal + actionsTotal (par définition).
    financialMobilisable: amine.financialMobilisable + nezha.financialMobilisable,
    // v328 — autreTotal inclut nezhaWatches (Rolex Datejust)
    autreTotal: amineVehicles + nezhaWatches + amineRecvPro + amineRecvPersonal + amineTva + amineFacturationNet + nezhaRecvOmar + nezhaVillejuifReservation - nezhaCautionRueil,
    autreVehicles: amineVehicles,
    autreWatches: nezhaWatches,           // v328 — Rolex Datejust Nezha (EUR)
    autreCreancesPro: amineRecvPro,
    autreCreancesPerso: amineRecvPersonal + nezhaRecvOmar,
    autreFacturation: amineFacturationNet,
    autreTva: amineTva,
    autreVillejuifReservation: nezhaVillejuifReservation,
    autreCautionRueil: -nezhaCautionRueil,
  };

  // ---- POOLS (for simulators) ----
  const actionsPool = amineIbkr + amineEspp + amineSgtm; // amineIbkr inclut le cash courtier (EUR/USD/JPY/AED)
  // v359 — cash externe (banques/exchange), hors cash courtier qui est dans actionsPool.
  //   + Banque Populaire + Binance USDT (oubliés → pool cash du simulateur sous-évalué de ~5 250€).
  const cashPool = amineUae + amineRevolutEUR + amineBanquePopulaire + amineBinanceUSDT + amineIbanqBairok + amineBridgevale + amineMoroccoCash; // v484 + comptes sociétés
  const totalLiquid = actionsPool + cashPool;
  const pctActions = totalLiquid > 0 ? Math.round(actionsPool / totalLiquid * 100) : 0;

  // Cash color helper: green if yield >= 4%, red if < 4%
  const cashColor = (yld) => yld >= 0.04 ? '#22c55e' : '#ef4444';
  const nezhaCashFranceYield = CASH_YIELDS.nezhaCashFrance;
  const nezhaCashMarocYield = CASH_YIELDS.nezhaCashMaroc;

  // ---- COUPLE CATEGORIES (for drill-down donut) ----
    // ── v485 — CLASSIFICATION CASH DYNAMIQUE (fin des tuiles en dur) ──────────────
  // Source unique : cashView.accounts (soldes, devises, rendements, propriétaire).
  // Un compte est « productif » si son rendement ≥ INFLATION_RATE — le MÊME seuil que
  // les barres productif/dormant de la vue Cash (v364). Changer un taux dans
  // CASH_YIELDS reclasse et ré-étiquette automatiquement toutes les tuiles des
  // treemaps (couple / amine / nezha). La marge JPY (isDebt) reste hors cash
  // (classée avec Actions), comme avant.
  const cashView = computeCashView(p, fx);
  cashView.nonProductif = computeCashNonProductif(p, fx, cashView, amineFacturationNet);
  const _VERTS_TUILES = ['#22c55e', '#16a34a', '#15803d', '#4ade80', '#059669', '#86efac'];
  const _ROUGES_TUILES = ['#ef4444', '#dc2626', '#f87171', '#b91c1c', '#991b1b', '#a855f7', '#8b5cf6', '#c026d3', '#f472b6', '#f59e0b', '#fb923c', '#fdba74', '#fca5a5', '#7c2d12'];
  const _pctTuile = (a) => ((a.yield || 0) * 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + '%';
  const tuilesCash = (proprietaire, productif, avecProprietaire) => {
    return cashView.accounts
      .filter(a => !a.isDebt
        && (proprietaire ? a.owner === proprietaire : true)
        && (((a.yield || 0) >= INFLATION_RATE) === productif)
        && Math.abs(a.valEUR) > 0.5)
      .sort((x, y) => y.valEUR - x.valEUR)
      .map((a, i) => ({
        label: a.label, val: a.valEUR,
        color: (productif ? _VERTS_TUILES : _ROUGES_TUILES)[i % (productif ? _VERTS_TUILES : _ROUGES_TUILES).length],
        owner: (avecProprietaire ? a.owner + ' — ' : '') + _pctTuile(a),
      }));
  };
  const totalTuiles = (subs) => subs.reduce((s2, t) => s2 + t.val, 0);
  const _cashProdCouple = tuilesCash(null, true, true);
  const _cashDormCouple = tuilesCash(null, false, true);
  const _cashProdAmine = tuilesCash('Amine', true, false);
  const _cashDormAmine = tuilesCash('Amine', false, false);
  const _cashNezha = [...tuilesCash('Nezha', true, false), ...tuilesCash('Nezha', false, false)];

  const coupleCategories = [
    {
      label: 'Immobilier', color: '#b7791f',
      total: coupleImmoEquity,
      sub: [
        { label: 'Vitry', val: amineVitryEquity, color: '#b7791f', owner: 'Amine' },
        { label: 'Rueil', val: nezhaRueilEquity, color: '#e6a817', owner: 'Nezha' },
        ...(villejuifSigned ? [{ label: 'Villejuif VEFA', val: nezhaVillejuifEquity, color: '#805a10', owner: 'Nezha' }] : []),
      ]
    },
    {
      label: 'Actions', color: '#2b6cb0',
      total: (() => {
        const nonCrypto = p.amine.ibkr.positions.filter(pos => pos.sector !== 'crypto');
        const ibkrNonCryptoVal = nonCrypto.reduce((s, pos) => s + toEUR(pos.shares * pos.price, pos.currency, fx), 0);
        // JPY carry trade stays with Actions (investment position), EUR/USD cash → Cash category
        const ibkrJPY = toEUR(p.amine.ibkr.cashJPY, 'JPY', fx);
        const nezhaNonCrypto = nezhaIbkrPositions.filter(pos => pos.sector !== 'crypto').reduce((s2, pos) => s2 + pos.valEUR, 0);
        return ibkrNonCryptoVal + ibkrJPY + amineEsppShares + nezhaEsppForActions + amineSgtm + nezhaSgtm + nezhaNonCrypto;
      })(),
      sub: [
        ...p.amine.ibkr.positions.filter(pos => pos.sector !== 'crypto').map((pos, i) => {
          const colors = ['#1e3a5f','#2563eb','#3b82f6','#0284c7','#0369a1','#1d4ed8','#4338ca','#6366f1','#7c3aed','#0891b2'];
          const valEUR = toEUR(pos.shares * pos.price, pos.currency, fx);
          // Short label = company name without ticker
          const short = pos.label.replace(/\s*\(.*\)/, '');
          return { label: short, val: valEUR, color: colors[i % colors.length], owner: 'Amine — IBKR', ticker: pos.ticker };
        }),
        { label: 'ESPP Accenture', val: amineEsppShares + nezhaEsppForActions, color: '#6366f1', owner: 'Amine + Nezha — ESPP' },
        { label: 'SGTM', val: amineSgtm + nezhaSgtm, color: '#4f46e5', owner: 'Amine + Nezha — Maroc' },
      ].filter(s => s.val > 100)
        // v359 — portage JPY (marge, négatif) : compris dans le total mais exclu par le filtre des
        // sous-items positifs. On le rajoute pour que Σ sous-items = total de la catégorie.
        .concat(toEUR(p.amine.ibkr.cashJPY, 'JPY', fx) < -100 ? [{ label: 'Portage JPY (marge)', val: toEUR(p.amine.ibkr.cashJPY, 'JPY', fx), color: '#94a3b8', owner: 'Amine — carry Shiseido' }] : [])
        // v545 — titres du compte IBKR propre de Nezha, APRÈS le filtre « > 100 € » : chaque ligne
        // est dans le total, elle doit donc être dans les sous-tuiles (garde Σsub = total).
        .concat(nezhaIbkrPositions.filter(pos => pos.sector !== 'crypto').map((pos) => ({
          label: pos.label.replace(/\s*\(.*\)/, ''), val: pos.valEUR, color: '#0891b2', owner: 'Nezha — IBKR', ticker: pos.ticker })))
    },
    {
      label: 'Crypto', color: '#f59e0b',
      total: (() => {
        return p.amine.ibkr.positions.filter(pos => pos.sector === 'crypto')
          .reduce((s, pos) => s + toEUR(pos.shares * pos.price, pos.currency, fx), 0)
          + nezhaIbkrPositions.filter(pos => pos.sector === 'crypto').reduce((s2, pos) => s2 + pos.valEUR, 0);
      })(),
      sub: p.amine.ibkr.positions.filter(pos => pos.sector === 'crypto').map((pos, i) => {
        const colors = ['#f59e0b','#d97706'];
        const valEUR = toEUR(pos.shares * pos.price, pos.currency, fx);
        const short = pos.label.replace(/\s*\(.*\)/, '');
        return { label: short, val: valEUR, color: colors[i % colors.length], owner: 'Amine — IBKR' };
      }).concat(nezhaIbkrPositions.filter(pos => pos.sector === 'crypto').map((pos) => ({
        label: pos.label.replace(/\s*\(.*\)/, ''), val: pos.valEUR, color: '#b45309', owner: 'Nezha — IBKR' })))
    },
    {
      label: 'Cash Productif', color: '#22c55e',
      // v485 — tuiles GÉNÉRÉES depuis cashView.accounts (seuil : rendement ≥ inflation)
      total: totalTuiles(_cashProdCouple),
      sub: _cashProdCouple,
    },
    {
      label: 'Cash Dormant', color: '#ef4444',
      // v485 — dynamique (BUG-047/064 : les totaux étaient recomposés à la main et
      // chaque nouveau compte devait être ajouté à ~9 endroits ; désormais 1 seul).
      total: totalTuiles(_cashDormCouple),
      sub: _cashDormCouple,
    },
    {
      // v328 — renommé "Véhicules & Montres" : inclut voitures Amine + montres Nezha
      label: 'Véhicules & Montres', color: '#64748b',
      total: amineVehicles + nezhaWatches,
      sub: [
        { label: 'Cayenne', val: p.amine.vehicles.cayenne, color: '#64748b', owner: 'Amine' },
        { label: 'Mercedes A', val: p.amine.vehicles.mercedes, color: '#475569', owner: 'Amine' },
        ...(nezhaWatches > 0 ? [{ label: 'Rolex Datejust 31', val: nezhaWatches, color: '#a8a29e', owner: 'Nezha — Rolesor Everose' }] : []),
      ]
    },
    {
      label: 'Creances & Facturation', color: '#ec4899',
      total: amineRecvPro + amineRecvPersonal + amineFacturationNet + nezhaRecvOmar + nezhaVillejuifReservation,
      sub: [
        { label: 'Créances pro', val: amineRecvPro, color: '#ec4899', owner: 'Amine — SAP, Malt, Loyers' },
        { label: 'Créances perso', val: amineRecvPersonal, color: '#db2777', owner: 'Amine — Kenza, Mehdi, etc.' },
        { label: 'Facturation (net)', val: amineFacturationNet, color: '#f43f5e', owner: 'Amine — Augustin/Benoit' },
        { label: 'Creance Omar', val: nezhaRecvOmar, color: '#be185d', owner: 'Nezha' },
        ...(!villejuifSigned && nezhaVillejuifReservation > 0 ? [{ label: 'Reservation Villejuif', val: nezhaVillejuifReservation, color: '#f472b6', owner: 'Nezha — remboursable' }] : []),
      ]
    },
    {
      label: 'Dettes & Obligations', color: '#ef4444',
      total: amineTva - nezhaCautionRueil,
      sub: [
        { label: 'TVA à payer', val: amineTva, color: '#ef4444', owner: 'Amine — dette' },
        ...(nezhaCautionRueil > 0 ? [{ label: 'Caution Rueil', val: -nezhaCautionRueil, color: '#dc2626', owner: 'Nezha — dette' }] : []),
      ]
    },
  ];

  // ---- VIEW-SPECIFIC CATEGORY CARDS ----
  const views = {
    couple: {
      title: 'Dashboard Patrimonial',
      subtitle: 'Amine (33 ans) & Nezha (34 ans) Koraibi \u2014 Vue consolidee',
      stocks:    { val: amineIbkrForActions + amineEsppShares + nezhaEsppForActions + amineSgtm + nezhaSgtm + nezhaIbkrForActions, sub: 'IBKR x2 + ESPP x2 + SGTM x2' },
      cash:      { val: amineCashTotal + nezhaCash, sub: 'UAE + France + Maroc + Courtiers' },
      immo:      { val: coupleImmoEquity, sub: nbBiens + ' biens \u2014 Equity nette' },
      other:     { val: amineVehicles + amineRecvPro + amineRecvPersonal + amineTva + amineFacturationNet + nezhaRecvOmar + nezhaVillejuifReservation + nezhaWatches - nezhaCautionRueil, sub: 'Vehicules + Montres + Creances + Facturation - TVA - Caution', title: 'Autres Actifs' },
      nwRef: coupleNW,
      showStocks: true, showCash: true, showOther: true,
    },
    amine: {
      title: 'Dashboard \u2014 Amine Koraibi',
      subtitle: 'Amine Koraibi, 33 ans \u2014 Actions, Crypto, Immobilier, Cash',
      stocks:    { val: amineIbkrForActions + amineEsppShares + amineSgtm, sub: 'IBKR + ESPP + SGTM' },
      cash:      { val: amineCashTotal, sub: 'UAE + Revolut + Maroc + Courtiers' },
      immo:      { val: amineVitryEquity, sub: '1 bien \u2014 Vitry' },
      other:     { val: amineVehicles + amineRecvPro + amineRecvPersonal + amineTva + amineFacturationNet, sub: 'Vehicules + Creances + Facturation - TVA', title: 'Autres Actifs' },
      nwRef: amineNW,
      showStocks: true, showCash: true, showOther: true,
    },
    nezha: {
      title: 'Dashboard \u2014 Nezha Kabbaj',
      subtitle: 'Nezha Kabbaj, 34 ans \u2014 Immobilier',
      stocks:    { val: nezhaSgtm + nezhaEsppForActions + nezhaIbkrForActions, sub: (nezhaIbkrForActions > 0 ? 'IBKR + ' : '') + 'ESPP (' + nezhaEsppShares + ' ACN) + SGTM' },
      cash:      { val: nezhaCash, sub: Math.round(nezhaCashFranceEUR/1000) + 'K France + ' + Math.round(nezhaCashMarocEUR/1000) + 'K Maroc + ' + Math.round(nezhaCashUAE_EUR/1000) + 'K UAE' },
      immo:      { val: nezhaRueilEquity + nezhaVillejuifEquity, sub: villejuifSigned ? '2 biens \u2014 Rueil + Villejuif' : '1 bien \u2014 Rueil' },
      other:     { val: nezhaRecvOmar + nezhaVillejuifReservation + nezhaWatches - nezhaCautionRueil, sub: villejuifSigned ? 'Creance Omar + Rolex - Caution' : 'Creances + Reservation + Rolex - Caution', title: 'Autres Actifs' },
      // BUG-044 (v297): nezhaNW now includes villejuifEquity (when signed), so nwRef = nezhaNW cleanly.
      nwRef: nezhaNW,
      showStocks: true, showCash: true, showOther: true,
    },
  };

  // ---- AMINE TREEMAP CATEGORIES ----
  const ibkrNonCryptoSubs = p.amine.ibkr.positions.filter(pos => pos.sector !== 'crypto').map((pos, i) => {
    const colors = ['#1e3a5f','#2563eb','#3b82f6','#0284c7','#0369a1','#1d4ed8','#4338ca','#6366f1','#7c3aed','#0891b2'];
    const valEUR = toEUR(pos.shares * pos.price, pos.currency, fx);
    const short = pos.label.replace(/\s*\(.*\)/, '');
    return { label: short, val: valEUR, color: colors[i % colors.length], owner: 'IBKR' };
  });
  const ibkrJPYVal = toEUR(p.amine.ibkr.cashJPY, 'JPY', fx); // JPY carry stays with Actions
  const cryptoSubs = p.amine.ibkr.positions.filter(pos => pos.sector === 'crypto').map((pos, i) => {
    const colors = ['#f59e0b','#d97706'];
    const valEUR = toEUR(pos.shares * pos.price, pos.currency, fx);
    const short = pos.label.replace(/\s*\(.*\)/, '');
    return { label: short, val: valEUR, color: colors[i % colors.length], owner: 'IBKR' };
  });

  const amineCategories = [
    {
      label: 'Actions IBKR', color: '#2b6cb0',
      total: ibkrNonCryptoSubs.reduce((s, p) => s + p.val, 0) + ibkrJPYVal,
      // v359 — + portage JPY (marge, négatif) dans les sous-items pour que Σsub = total.
      sub: ibkrJPYVal < -100 ? ibkrNonCryptoSubs.concat([{ label: 'Portage JPY (marge)', val: ibkrJPYVal, color: '#94a3b8', owner: 'carry Shiseido' }]) : ibkrNonCryptoSubs
    },
    {
      label: 'Crypto', color: '#f59e0b',
      total: cryptoSubs.reduce((s, p) => s + p.val, 0),
      sub: cryptoSubs
    },
    {
      label: 'Autres Actions', color: '#6366f1',
      total: amineEsppShares + amineSgtm,
      sub: [
        { label: 'ESPP Accenture', val: amineEsppShares, color: '#6366f1', owner: 'ESPP' },
        { label: 'SGTM', val: amineSgtm, color: '#4f46e5', owner: 'Maroc' },
      ].filter(s => s.val > 100)
    },
    {
      label: 'Immobilier', color: '#b7791f',
      total: amineVitryEquity,
      sub: [{ label: 'Vitry', val: amineVitryEquity, color: '#b7791f', owner: 'Equity nette' }]
    },
    {
      label: 'Cash Productif', color: '#22c55e',
      total: totalTuiles(_cashProdAmine),   // v485 — dynamique
      sub: _cashProdAmine,
    },
    {
      label: 'Cash Dormant', color: '#ef4444',
      total: totalTuiles(_cashDormAmine),   // v485 — dynamique
      sub: _cashDormAmine,
    },
    {
      label: 'Vehicules', color: '#64748b',
      total: amineVehicles,
      sub: [
        { label: 'Cayenne', val: p.amine.vehicles.cayenne, color: '#64748b', owner: '' },
        { label: 'Mercedes A', val: p.amine.vehicles.mercedes, color: '#475569', owner: '' },
      ]
    },
    {
      label: 'Creances & Facturation', color: '#ec4899',
      total: amineRecvPro + amineRecvPersonal + amineFacturationNet,
      sub: [
        { label: 'Créances pro', val: amineRecvPro, color: '#ec4899', owner: 'SAP, Malt, Loyers' },
        { label: 'Créances perso', val: amineRecvPersonal, color: '#db2777', owner: 'Kenza, Mehdi, etc.' },
        { label: 'Facturation (net)', val: amineFacturationNet, color: '#f43f5e', owner: 'Augustin/Benoit' },
      ].filter(s => Math.abs(s.val) > 100)
    },
    {
      label: 'TVA à payer', color: '#ef4444',
      total: amineTva,
      sub: [{ label: 'TVA', val: amineTva, color: '#ef4444', owner: 'Dette' }]
    },
  ].filter(c => Math.abs(c.total) > 0);

  // ---- NEZHA TREEMAP CATEGORIES ----
  const nezhaCategories = [
    {
      label: 'Immobilier', color: '#b7791f',
      total: nezhaRueilEquity + nezhaVillejuifEquity,
      sub: [
        { label: 'Rueil', val: nezhaRueilEquity, color: '#e6a817', owner: 'Equity nette' },
        ...(villejuifSigned ? [{ label: 'Villejuif VEFA', val: nezhaVillejuifEquity, color: '#805a10', owner: 'Conditionnel' }] : []),
      ]
    },
    {
      label: 'Cash', color: '#ef4444',
      total: totalTuiles(_cashNezha),   // v485 — dynamique (= nezhaCash à l'arrondi près)
      sub: _cashNezha,
    },
    {
      label: 'Actions', color: '#2b6cb0',
      total: nezhaSgtm + nezhaEsppForActions + nezhaIbkrForActions,
      sub: [
        // v545 — titres de son compte IBKR propre (toutes les lignes : elles sont dans le total)
        ...nezhaIbkrPositions.map((pos) => ({ label: pos.label.replace(/\s*\(.*\)/, ''), val: pos.valEUR, color: '#0891b2', owner: 'IBKR', ticker: pos.ticker })),
        ...(nezhaEsppForActions > 100 ? [{ label: 'ESPP Accenture', val: nezhaEsppForActions, color: '#6366f1', owner: 'UBS' }] : []),
        { label: 'SGTM', val: nezhaSgtm, color: '#818cf8', owner: 'Maroc' },
      ]
    },
    {
      // v328 — ajout Rolex Datejust dans les "Autres actifs" de Nezha
      label: 'Creances & Autres', color: '#ec4899',
      total: nezhaRecvOmar + nezhaVillejuifReservation + nezhaWatches - nezhaCautionRueil,
      sub: [
        { label: 'Creance Omar', val: nezhaRecvOmar, color: '#be185d', owner: nezhaRecvOmarGrossMAD > 0 ? (Math.round(nezhaRecvOmarGrossMAD / 1000) + 'K MAD × ' + Math.round(100 * nezhaRecvOmarWeightedMAD / nezhaRecvOmarGrossMAD) + '%') : '--' }, // v340 — label dérivé (brut × probabilité) au lieu du "40K MAD" codé en dur
        ...(!villejuifSigned && nezhaVillejuifReservation > 0 ? [{ label: 'Reservation Villejuif', val: nezhaVillejuifReservation, color: '#f472b6', owner: 'Remboursable' }] : []),
        ...(nezhaWatches > 0 ? [{ label: 'Rolex Datejust 31', val: nezhaWatches, color: '#a8a29e', owner: 'Rolesor Everose' }] : []),
        ...(nezhaCautionRueil > 0 ? [{ label: 'Caution Rueil', val: -nezhaCautionRueil, color: '#ef4444', owner: 'Dette locataire' }] : []),
      ]
    },
  ].filter(c => Math.abs(c.total) > 0);

  // ---- ACTIONS TREEMAP CATEGORIES (by geo) ----
  const geoLabels = { france: 'France', crypto: 'Crypto', us: 'US / Irlande', germany: 'Allemagne', japan: 'Japon', morocco: 'Maroc', world: 'Monde' };
  const geoColors = { france: '#2b6cb0', crypto: '#9f7aea', us: '#48bb78', germany: '#ed8936', japan: '#e53e3e', morocco: '#d69e2e', world: '#0891b2' };
  const geoColorSubs = {
    france: ['#1e3a5f','#2563eb','#3b82f6','#0284c7','#0369a1','#1d4ed8','#4338ca','#60a5fa'],
    crypto: ['#7c3aed','#a78bfa'],
    us: ['#059669','#10b981'],
    germany: ['#ea580c','#f97316'],
    japan: ['#dc2626','#ef4444'],
    morocco: ['#ca8a04','#eab308'],
    world: ['#0e7490','#06b6d4'],
  };
  // v378 — treemap catégories PAR PROPRIÉTAIRE (le toggle owner filtre aussi le treemap).
  // 'both' = _buildActionsCategories(true,true) reproduit EXACTEMENT le comportement historique
  // (IBKR par géo + ESPP fusionné → US + SGTM fusionné → Maroc). IBKR = 100% Amine.
  function _buildActionsCategories(inclAmine, inclNezha) {
    const geoGroups = {};
    if (inclAmine) {
      p.amine.ibkr.positions.forEach((pos) => {
        const geo = pos.geo || 'france';
        if (!geoGroups[geo]) geoGroups[geo] = [];
        const valEUR = toEUR(pos.shares * pos.price, pos.currency, fx);
        const short = pos.label.replace(/\s*\(.*\)/, '');
        const pal = geoColorSubs[geo] || ['#94a3b8'];
        geoGroups[geo].push({ label: short, val: valEUR, color: pal[geoGroups[geo].length % pal.length], owner: 'IBKR', ticker: pos.ticker,
          assetType: classeActif({ ...pos, geo }) });
      });
    }
    if (inclNezha) {   // v545 — compte IBKR propre de Nezha
      nezhaIbkrPositions.forEach((pos) => {
        const geo = pos.geo || 'france';
        if (!geoGroups[geo]) geoGroups[geo] = [];
        const pal = geoColorSubs[geo] || ['#94a3b8'];
        geoGroups[geo].push({ label: pos.label.replace(/\s*\(.*\)/, ''), val: pos.valEUR, color: pal[geoGroups[geo].length % pal.length], owner: 'IBKR Nezha', ticker: pos.ticker,
          assetType: classeActif({ ...pos, geo }) });
      });
    }
    // v626 (local) — securities only: the ESPP account cash already sits in the Cash category
    // (nezhaBrokerCash), so the Actions treemap no longer shows it a second time.
    const espp = (inclAmine ? amineEsppShares : 0) + (inclNezha ? nezhaEsppSharesVal : 0);
    const sgtm = (inclAmine ? amineSgtm : 0) + (inclNezha ? nezhaSgtm : 0);
    if (espp > 0) { if (!geoGroups['us']) geoGroups['us'] = []; geoGroups['us'].push({ label: 'ESPP Accenture', val: espp, color: '#10b981', owner: 'ESPP', assetType: 'actions' }); }
    if (sgtm > 0) { if (!geoGroups['morocco']) geoGroups['morocco'] = []; geoGroups['morocco'].push({ label: 'SGTM', val: sgtm, color: '#ca8a04', owner: 'Maroc', assetType: 'actions' }); }
    // IBKR cash (EUR/USD) reclassified to Cash category in v292 — no longer in Actions geo treemap
    return Object.entries(geoGroups)
      .map(([geo, subs]) => ({
        label: geoLabels[geo] || geo,
        color: geoColors[geo] || '#94a3b8',
        total: subs.reduce((s, x) => s + x.val, 0),
        sub: subs.filter(s => s.val > 0),
      }))
      .filter(c => c.total > 0)
      .sort((a, b) => b.total - a.total);
  }
  const actionsCategories = _buildActionsCategories(true, true);
  const actionsCategoriesOwner = { amine: _buildActionsCategories(true, false), nezha: _buildActionsCategories(false, true) };
  // Look-through exposure tool: the same securities, one line per owner and account.
  const expositionSupports = construireSupportsExposition(p, fx, nezhaIbkrPositions,
    { amineEsppShares, nezhaEsppSharesVal, amineSgtm, nezhaSgtm });

  // ---- IBKR Positions sorted by value ----
  const ibkrPositions = computeIBKRPositions(p, fx);

  // ---- NEW ASSET-TYPE VIEWS ----
  const actionsView = computeActionsView(p, fx, stockSource, amineIbkr, ibkrPositions, amineSgtm, nezhaSgtm, amineEspp, nezhaEspp, nezhaIbkrPositions);
  // immoView already computed at top of function (needed for CRDs in NW calculations)
  const creancesView = computeCreancesView(p, fx);
  const budgetView = computeBudgetView(p, fx, immoView); // v488 — source unique des loyers (audit)

  // ---- DIVIDEND / WHT ANALYSIS ----
  const dividendAnalysis = computeDividendAnalysis(ibkrPositions, fx);

  // NW history removed v86

  // ── v359 — Garde-fou anti-desync d'affichage (BUG-064) ────────────────────────
  // Vérifie que la somme des catégories de chaque vue == le NW de cette vue, et que
  // chaque catégorie a total == Σ sous-items. Attrape immédiatement (console) tout
  // futur ajout de compte oublié dans un des « 9+ emplacements ». Tolérance €2 (arrondis).
  const _guardsOk = (function _guardCategorySums() {
    const chk = (label, sum, ref) => {
      if (Math.abs(sum - ref) > 2) console.warn('[engine] ⚠ desync ' + label + ' : Σcatégories', Math.round(sum), '≠ NW', Math.round(ref), '(écart ' + Math.round(sum - ref) + '€)');
    };
    const sumCat = (arr) => (arr || []).reduce((a, c) => a + (c ? c.total : 0), 0);
    chk('vue Amine', sumCat(amineCategories), amine.nw);
    chk('vue Nezha', sumCat(nezhaCategories), nezha.nw);
    chk('vue Couple', sumCat(coupleCategories), coupleNW);
    let subOk = true;
    for (const [nm, arr] of [['couple', coupleCategories], ['amine', amineCategories], ['nezha', nezhaCategories]]) {
      (arr || []).forEach((c) => {
        if (!c || !c.sub || !c.sub.length) return;
        const ss = c.sub.reduce((a, x) => a + (x.val || 0), 0);
        if (Math.abs(c.total - ss) > 2) { subOk = false; console.warn('[engine] ⚠ sous-items ' + nm + '/' + c.label + ' : Σsub', Math.round(ss), '≠ total', Math.round(c.total)); }
      });
    }
    const allOk = subOk && Math.abs(sumCat(amineCategories) - amine.nw) <= 2 && Math.abs(sumCat(nezhaCategories) - nezha.nw) <= 2 && Math.abs(sumCat(coupleCategories) - coupleNW) <= 2;
    if (allOk) console.log('[engine] Catégories cohérentes ✓ (Σcat = NW pour les 3 vues, total = Σsub)');
    return allOk; // v386 — exposé (state._guardsOk) : un snapshot capturé pendant un desync est flagué
  })();

  return {
    fx,
    stockSource,
    portfolio: p,
    amine,
    nezha,
    couple,
    pools: { actions: actionsPool, cash: cashPool, totalLiquid, pctActions },
    coupleCategories,
    amineCategories,
    nezhaCategories,
    actionsCategories,
    actionsCategoriesOwner, // v378 — { amine:[...], nezha:[...] } pour le treemap owner-filtré
    expositionSupports,     // securities held per owner and account (look-through exposure tool)
    views,
    ibkrPositions,
    actionsView,
    cashView,
    immoView,
    creancesView,
    budgetView,
    dividendAnalysis,
    nwHistory: NW_HISTORY,
    equityHistory: EQUITY_HISTORY,
    _fx: fx,  // v309 — exposé pour computeCashFlow réutilisé dans computeAlerts
    _dataLastUpdate: DATA_LAST_UPDATE,  // v317 — exposé pour alert C2 (fraîcheur données)
    _guardsOk,  // v386 — invariants Σcat=NW vérifiés (false ⇒ snapshot flagué, pas de capture silencieuse d'un desync)
  };
}

// ════════════════════════════════════════════════════════════════════════════
//  v386 — SNAPSHOT QUOTIDIEN DU PATRIMOINE (historique type Finary)
//  buildDailySnapshot(state) fige l'arbre COMPLET du patrimoine en un document
//  compact (~5 Ko) : total par personne, cartes KPI par vue, CHAQUE compte cash,
//  CHAQUE appartement (brute ET nette), CHAQUE position, créances, autres actifs.
//  Persisté 1×/jour (append-only) dans Supabase → l'historique se construit seul.
//  Règles :
//   - IDs STABLES snake_case (jamais les labels français affichés — un renommage
//     data.js ne doit JAMAIS casser une série ; cf. précédent SOGE→Nabd).
//   - EUR arrondi à l'euro ; native gardé pour les comptes (règle multi-devises).
//   - Immo : equity BRUTE (value−CRD) ET NETTE (après frais de sortie) — les deux
//     sémantiques coexistent dans l'app, l'historique doit les distinguer.
//   - Créances keyées par id (INVSNT005…) — pas de nom de contrepartie dans le blob.
//   - meta fige fx/stockSource/fxSource/facturationSource/guardsOk/versions → un
//     jour à données dégradées ou une MAJ manuelle data.js reste explicable a posteriori.
// ════════════════════════════════════════════════════════════════════════════

// Labels d'affichage (cashView) → ids stables. Fallback : slugify + warn (rename à mapper).
// Exporté (v388) : l'explorateur de séries inverse ce mapping pour afficher les labels FR.
/**
 * Applique les soldes rétroactifs (data.js :: SOLDES_RETROACTIFS) aux snapshots chargés. v555.
 *
 * Les snapshots sont en ajout seul : on ne réécrit jamais un point en base. On corrige à la
 * LECTURE. Pour chaque snapshot dont la date tombe dans une période déclarée, le solde du compte
 * est remplacé par la valeur connue, et l'écart (au taux de change du snapshot, à défaut le taux
 * statique) est reporté sur le cash et le patrimoine du titulaire, et sur le couple.
 *
 * Idempotent : la donnée brute est gardée dans `row._dataBrute` et chaque appel repart d'elle.
 * On peut donc rappeler la fonction après le déverrouillage (registre rempli) sans double effet.
 * Seuls les snapshots RÉELS (avec `total.couple`) sont touchés : les rétroactifs « stocks
 * seulement » ne portent pas de patrimoine à corriger.
 * Chaque ligne corrigée reçoit `row.corrections` = [{ compte, deltaEUR, statut }].
 */
export function appliquerSoldesRetroactifs(rows, soldes, fxStatic, opts = {}) {
  if (!Array.isArray(rows)) return rows;
  const periodes = [];
  for (const [compte, liste] of Object.entries(soldes || {})) {
    for (const p of (liste || [])) periodes.push({ compte, ...p });
  }
  const releves = opts.releves || {}, reconstruits = opts.reconstruits || {};
  for (const row of rows) {
    if (!row || !row.data) continue;
    if (!row._dataBrute) row._dataBrute = row.data;
    // v563 — jour écrit seulement par du code périmé (selectionnerSnapshots) : on part du snapshot
    // reconstitué s'il existe, sinon le jour est neutralisé (aucun total → ignoré par les vues).
    let brute = row._dataBrute;
    row.reconstruit = false;
    if (row.perime) {
      brute = reconstruits[row.date] || { perime: true };
      row.reconstruit = !!reconstruits[row.date];
    }
    const capturedAt = row.reconstruit ? row.date + 'T00:30:00Z' : row.capturedAt;
    row.data = brute;
    row.corrections = null;
    const reel = brute.total && brute.total.couple != null;
    // `captureAvant` / `captureApres` (optionnels, horodatages ISO) bornent une période à l'instant
    // près : sur un jour charnière, le solde d'avant vaut pour les snapshots capturés avant
    // l'événement, celui d'après pour les snapshots capturés après. Sans heure de capture connue,
    // une période bornée à l'instant ne s'applique pas — mieux vaut ne pas corriger que mal corriger.
    const dansLaFenetre = (c) => {
      if (row.date < c.du || row.date > c.au) return false;
      if (c.captureAvant && !(capturedAt && capturedAt < c.captureAvant)) return false;
      if (c.captureApres && !(capturedAt && capturedAt >= c.captureApres)) return false;
      // v561 — `avantVersion` : un snapshot écrit par cette version ou une suivante porte déjà le
      // correctif (le cron, sans numéro de version, reste soumis aux seules bornes horaires).
      if (c.avantVersion && numVersion(row.appVersion || (brute.meta && brute.meta.appVersion)) >= numVersion(c.avantVersion)) return false;
      return true;
    };
    // v563 — relevés quotidiens d'abord (solde réel à l'instant de capture), puis les périodes du
    // registre, qui l'emportent sur le même compte.
    const duReleve = [];
    if (reel) {
      for (const [compte, rel] of Object.entries(releves)) {
        const natif = soldeReleveA(rel, capturedAt);
        // v620 — `estimeDepuis`: from that reference day on, the series is an estimate (e.g. card spending
        // spread over the days until the next statement), flagged as such on the correction.
        const estime = rel.estimeDepuis && jourDeReference(capturedAt) >= rel.estimeDepuis;
        if (natif != null) duReleve.push({ compte, natif, devise: rel.devise, proprietaire: rel.proprietaire, statut: estime ? 'estimé' : 'établi', releve: true });
      }
    }
    const actives = reel ? duReleve.concat(periodes.filter(dansLaFenetre)) : [];
    // v564 — Villejuif écrit avec l'ancienne méthode (valeur hybride) : à reporter au coût engagé.
    const acteVJ = opts.villejuif !== undefined ? opts.villejuif : VILLEJUIF_ACTE;
    const vjAncien = reel && villejuifARestater(brute, acteVJ);
    // v566 — Vitry / Rueil, facturation et TVA au modèle actuel (tables de data.js par défaut).
    const tableImmo = opts.immo !== undefined ? opts.immo : IMMO_RECALCULE;
    const histoFactu = opts.facturation !== undefined ? opts.facturation : FACTURATION_HISTORIQUE;
    const tva = opts.tva !== undefined ? opts.tva
      : (PORTFOLIO && PORTFOLIO.amine ? { montant: PORTFOLIO.amine.tva, probabilite: PORTFOLIO.amine.tvaProbability } : null);
    const factures = opts.factures !== undefined ? opts.factures
      : ((PORTFOLIO && PORTFOLIO.amine && PORTFOLIO.amine.creances && PORTFOLIO.amine.creances.items) || []);
    if (!actives.length && !vjAncien && !reel) continue;
    const d = JSON.parse(JSON.stringify(brute));
    if (!d.cash) d.cash = {};
    if (!d.cash.accounts) d.cash.accounts = {};
    const notes = [];
    for (const c of actives) {
      if (c.titre) { const n = corrigerTitre(d, c); if (n) notes.push(n); continue; }
      if (c.ajoutTitre) { const n = ajouterTitre(d, c, capturedAt); if (n) notes.push(n); continue; }
      const avant = d.cash.accounts[c.compte];
      const natifEnregistre = avant && typeof avant.native === 'number' ? avant.native : 0;
      const deltaNatif = c.natif - natifEnregistre;
      if (Math.abs(deltaNatif) < 0.005) continue;
      const taux = c.devise === 'EUR' ? 1 : ((d.meta && d.meta.fx && d.meta.fx[c.devise]) || (fxStatic && fxStatic[c.devise]));
      if (!taux) continue;
      const deltaEUR = deltaNatif / taux;
      const qui = c.proprietaire === 'N' ? 'nezha' : 'amine';
      d.cash.accounts[c.compte] = {
        ...(avant || {}), native: c.natif, eur: Math.round(((avant && avant.eur) || 0) + deltaEUR),
        ccy: c.devise, owner: c.proprietaire === 'N' ? 'N' : 'A', corrige: true,
      };
      const ajoute = (o, k) => { if (o && typeof o[k] === 'number') o[k] = Math.round(o[k] + deltaEUR); };
      ajoute(d.cash, 'total'); ajoute(d.cash, qui);
      ajoute(d.total, 'couple'); ajoute(d.total, qui);
      for (const v of ['couple', qui]) {
        if (d.views && d.views[v]) { ajoute(d.views[v], 'cash'); ajoute(d.views[v], 'nwRef'); }
      }
      notes.push({ compte: c.compte, deltaEUR: Math.round(deltaEUR), statut: c.statut || 'établi' });
    }
    if (vjAncien) { const n = restaterVillejuif(d, row.date, acteVJ); if (n) notes.push(n); }
    if (reel) {
      for (const n of restaterImmo(d, row.date, tableImmo)) notes.push(n);
      const nf = restaterFacturation(d, capturedAt, histoFactu, fxStatic); if (nf) notes.push(nf);
      const nt = restaterTva(d, tva); if (nt) notes.push(nt);
      const nd = restaterCreancesDatees(d, capturedAt, factures, fxStatic); if (nd) notes.push(nd);
      // v589 — invoices first, then accruals: an accrual adds worked days on top of the invoices
      // outstanding that day, and gives way to the invoice that replaced it once that one is counted.
      const jusquau = opts.facturesJusquau !== undefined ? opts.facturesJusquau : FACTURES_RESTATEES_JUSQUAU;
      if (capturedAt && jusquau && capturedAt.slice(0, 10) <= jusquau) {
        const nc = restaterFacturesPro(d, capturedAt, factures); if (nc) notes.push(nc);
      }
      const na = restaterAccruals(d, capturedAt, opts.accruals !== undefined ? opts.accruals : ACCRUALS_HISTORIQUE, factures); if (na) notes.push(na);
    }
    if (notes.length) { row.data = d; row.corrections = notes; }
  }
  return rows;
}

// v564 — Villejuif au COÛT ENGAGÉ dans l'historique. Avant la v543 (14/09/2026), le snapshot portait une
// valeur hybride : appels payés + plus-value latente « au prorata de l'avancement » (127 912 € en
// juillet, 141 100 € en août). La méthode actuelle — appels de fonds payés − capital tiré sur les prêts
// LCL — se recalcule pour n'importe quelle date à partir de faits datés de l'acte : les appels payés
// (inchangés depuis l'acte du 05/06/2026 : l'appel « fondations » du 03/08 n'est pas réglé) et le tableau
// du capital restant dû (un palier le 5 de chaque mois). Une ligne déjà écrite au coût engagé
// (`valorisation: 'cout-engage'`) n'est jamais touchée.
function villejuifARestater(d, acte) {
  const vj = d && d.immo && d.immo.properties && d.immo.properties.villejuif;
  return !!(vj && typeof vj.value === 'number' && vj.valorisation !== 'cout-engage'
    && acte && acte.appelsPayes && acte.deblocageActe && acte.acte && acte.acte.date);
}
function restaterVillejuif(d, date, acte) {
  if (date < acte.acte.date) return null;   // avant l'acte : réservation seule, autre régime
  const crd = villejuifCrdADate(date, acte).crd;   // même lecture que le calcul du jour
  const vj = d.immo.properties.villejuif;
  const valeur = acte.appelsPayes.montant;
  const equite = valeur - crd;
  const avant = typeof vj.equityNet === 'number' ? vj.equityNet : (vj.value - (vj.crd || 0));
  const deltaEUR = Math.round(equite - avant);
  const dValeur = Math.round(valeur - vj.value), dCrd = Math.round(crd - (vj.crd || 0));
  d.immo.properties.villejuif = { ...vj, value: Math.round(valeur), crd: Math.round(crd), equityGross: Math.round(equite),
    equityNet: Math.round(equite), valorisation: 'cout-engage', corrige: true };
  const ajoute = (o, k, x) => { if (o && typeof o[k] === 'number') o[k] = Math.round(o[k] + x); };
  ajoute(d.immo, 'value', dValeur); ajoute(d.immo, 'crd', dCrd);
  ajoute(d.immo, 'equityGross', deltaEUR); ajoute(d.immo, 'equityNet', deltaEUR);
  ajoute(d.total, 'couple', deltaEUR); ajoute(d.total, 'nezha', deltaEUR);
  for (const v of ['couple', 'nezha']) {
    if (d.views && d.views[v]) { ajoute(d.views[v], 'immo', deltaEUR); ajoute(d.views[v], 'nwRef', deltaEUR); }
  }
  return deltaEUR ? { compte: 'Villejuif (coût engagé)', deltaEUR, statut: 'établi' } : null;
}

// v566 — report d'un écart sur une catégorie de vue, le patrimoine du titulaire et du couple.
function reporter(d, qui, categorie, deltaEUR) {
  const ajoute = (o, k) => { if (o && typeof o[k] === 'number') o[k] = Math.round(o[k] + deltaEUR); };
  ajoute(d.total, 'couple'); ajoute(d.total, qui);
  for (const v of ['couple', qui]) {
    if (d.views && d.views[v]) { ajoute(d.views[v], categorie); ajoute(d.views[v], 'nwRef'); }
  }
}

// v566 — Vitry et Rueil au modèle actuel (IMMO_RECALCULE) : valeur, CRD et équité nette après frais de
// sortie. Un écart de moins de 50 € (arrondis, cours du jour) n'est pas une différence de méthode.
function restaterImmo(d, date, table) {
  const notes = [];
  const jour = table && table[date];
  const props = d.immo && d.immo.properties;
  if (!jour || !props) return notes;
  for (const [id, qui] of [['vitry', 'amine'], ['rueil', 'nezha']]) {
    const p = props[id], cible = jour[id];
    if (!p || !cible || typeof p.equityNet !== 'number') continue;
    const [valeur, crd, eqN] = cible;
    const deltaEUR = eqN - p.equityNet;
    if (Math.abs(deltaEUR) < 50) continue;
    const dValeur = valeur - (p.value || 0), dCrd = crd - (p.crd || 0);
    const dBrute = (valeur - crd) - (typeof p.equityGross === 'number' ? p.equityGross : (p.value || 0) - (p.crd || 0));
    props[id] = { ...p, value: valeur, crd, equityGross: valeur - crd, equityNet: eqN, corrige: true };
    const ajoute = (o, k, x) => { if (o && typeof o[k] === 'number') o[k] = Math.round(o[k] + x); };
    ajoute(d.immo, 'value', dValeur); ajoute(d.immo, 'crd', dCrd);
    ajoute(d.immo, 'equityGross', dBrute); ajoute(d.immo, 'equityNet', deltaEUR);
    reporter(d, qui, 'immo', deltaEUR);
    notes.push({ compte: (id === 'vitry' ? 'Vitry' : 'Rueil') + ' (modèle actuel)', deltaEUR: Math.round(deltaEUR), statut: 'établi' });
  }
  return notes;
}

// v566 — facturation : la position publiée par le site de facturation à l'instant de capture
// (FACTURATION_HISTORIQUE, en MAD), au taux du snapshot. Corrige les lignes écrites sans le pont
// (valeur figée de data.js, ou 0 « indisponible ») et celles d'un navigateur au pont périmé.
function restaterFacturation(d, capturedAt, histo, fxStatic) {
  if (!Array.isArray(histo) || !histo.length || !capturedAt || !d.autres || typeof d.autres.facturation !== 'number') return null;
  let pos = null;
  for (const h of histo) { if (h.depuis <= capturedAt) pos = h; else break; }
  if (!pos) return null;
  // v569 — une ligne qui a lu le contrat publié porte déjà la vraie position (le contrat a été
  // republié le 10/10/2026 avec −167 295 MAD : la table ne doit jamais l'écraser). v578 — sauf une
  // position `surContrat` : le contrat en ligne à ce moment-là était en retard sur les faits.
  const source = (d.meta && d.meta.facturationSource) || '';
  if (/^contrat 2048/.test(source)) {
    if (!pos.surContrat) return null;
    // v620 — a `surContrat` line corrects a contract that lagged behind the facts. Once the row read a
    // contract dated AFTER that line, the contract already carries it: the line must not override it
    // (the 29/10 line was overriding the 25/11 and 30/11 contracts, and every later snapshot).
    const m = /(\d{4}-\d{2}-\d{2})\)?\s*$/.exec(source);
    if (m && m[1] > pos.depuis.slice(0, 10)) return null;
  }
  const taux = (d.meta && d.meta.fx && d.meta.fx.MAD) || (fxStatic && fxStatic.MAD);
  if (!taux) return null;
  const deltaEUR = Math.round(pos.mad / taux - d.autres.facturation);
  if (Math.abs(deltaEUR) < 5) return null;
  d.autres.facturation += deltaEUR;
  if (typeof d.autres.total === 'number') d.autres.total += deltaEUR;
  reporter(d, 'amine', 'other', deltaEUR);
  return { compte: 'Facturation (position publiée)', deltaEUR, statut: 'établi' };
}

// v566 — créances pro : les factures datées (`emiseLe`) comptent de leur émission à leur encaissement.
// Avant le 05/09/2026, le registre ne portait qu'INVSNT006 alors qu'INVSNT007 (01/08) et INVSNT008
// (01/09) étaient émises ; du 20/09 au 09/10, il portait un provisionnement de septembre (ACCSNT09)
// remplacé depuis par la vraie facture INVSNT009 (01/10). Les factures sans `emiseLe` sont ignorées.
function restaterFacturesPro(d, capturedAt, factures) {
  if (!capturedAt || !d.autres || typeof d.autres.creancesPro !== 'number') return null;
  const datees = (factures || []).filter((c) => c && c.type === 'pro' && c.emiseLe && c.currency === 'EUR');
  if (!datees.length) return null;
  const jour = capturedAt.slice(0, 10);
  let attendu = 0;
  for (const c of datees) {
    if (c.emiseLe > jour) continue;
    // v589 — settled at the last payment (credits + fees); `at` gives the exact instant when known, so a
    // snapshot captured earlier that day still carries the receivable (the cash side is restated the same way).
    const paiements = (c.payments || []).filter((p) => p.date).map((p) => p.at || p.date).sort();
    const soldeLe = paiements.length && montantRegle(c) >= c.amount - 0.01 ? paiements[paiements.length - 1] : null;
    if (soldeLe && (soldeLe.length > 10 ? capturedAt >= soldeLe : soldeLe <= jour)) continue;
    attendu += (c.amount || 0) * (c.probability != null ? c.probability : 1);
  }
  const deltaEUR = Math.round(attendu - d.autres.creancesPro);
  if (Math.abs(deltaEUR) < 5) return null;
  d.autres.creancesPro += deltaEUR;
  if (typeof d.autres.total === 'number') d.autres.total += deltaEUR;
  reporter(d, 'amine', 'other', deltaEUR);
  return { compte: 'Créances SAP & Tax (factures datées)', deltaEUR, statut: 'établi' };
}

// v578 — dette ou créance perso datée : `contracteeLe` (jour, borne à 18 h à Dubaï comme les relevés)
// et `enregistreeLe` (instant où elle est entrée dans data.js). Une ligne capturée entre les deux ne la
// porte pas : on l'ajoute, au taux du snapshot. Après `enregistreeLe`, la ligne la porte déjà.
function restaterCreancesDatees(d, capturedAt, items, fxStatic) {
  if (!capturedAt || !d.autres || typeof d.autres.creancesPerso !== 'number') return null;
  const jour = jourDeReference(capturedAt);
  if (!jour) return null;
  let deltaEUR = 0;
  const ids = [];
  for (const c of items || []) {
    if (!c || c.type !== 'perso' || !c.contracteeLe || !c.enregistreeLe || c.status === 'recouvré') continue;
    if (jour < c.contracteeLe || capturedAt >= c.enregistreeLe) continue;
    const taux = c.currency === 'EUR' ? 1 : ((d.meta && d.meta.fx && d.meta.fx[c.currency]) || (fxStatic && fxStatic[c.currency]));
    if (!taux) continue;
    deltaEUR += (c.amount || 0) * (c.probability != null ? c.probability : 1) / taux;
    ids.push(c.id);
  }
  deltaEUR = Math.round(deltaEUR);
  if (!deltaEUR) return null;
  d.autres.creancesPerso += deltaEUR;
  if (typeof d.autres.total === 'number') d.autres.total += deltaEUR;
  reporter(d, 'amine', 'other', deltaEUR);
  return { compte: 'Créances perso datées (' + ids.join(', ') + ')', deltaEUR, statut: 'établi' };
}

// v584 — accrual : chaque jour travaillé s'ajoute à sa date aux lignes capturées avant `enregistreeLe`.
// Après cette date, la ligne porte déjà l'accrual ou la facture qui l'a remplacé.
function restaterAccruals(d, capturedAt, accruals, factures) {
  if (!capturedAt || !d.autres || typeof d.autres.creancesPro !== 'number') return null;
  const jour = jourDeReference(capturedAt);
  if (!jour) return null;
  let deltaEUR = 0;
  const ids = [];
  for (const a of accruals || []) {
    if (capturedAt >= a.enregistreeLe) continue;
    // v589 — once the replacing invoice is issued, the invoice carries the amount (no double count).
    const facture = a.remplaceePar && (factures || []).find((c) => c.id === a.remplaceePar);
    if (facture && facture.emiseLe && facture.emiseLe <= capturedAt.slice(0, 10)) continue;
    const n = a.jours.filter((j) => j <= jour).length;
    if (!n) continue;
    deltaEUR += n * a.tarifJour;
    ids.push(a.id);
  }
  if (!deltaEUR) return null;
  d.autres.creancesPro += deltaEUR;
  if (typeof d.autres.total === 'number') d.autres.total += deltaEUR;
  reporter(d, 'amine', 'other', deltaEUR);
  return { compte: 'Accruals (' + ids.join(', ') + ')', deltaEUR, statut: 'établi' };
}

// v566 — TVA pondérée par sa probabilité (v548, 19/09/2026) : une ligne qui porte la TVA brute est
// ramenée à tva × probabilité, comme le calcul du jour.
function restaterTva(d, tva) {
  if (!tva || typeof tva.montant !== 'number' || !(tva.probabilite >= 0 && tva.probabilite < 1)) return null;
  if (!d.autres || typeof d.autres.tva !== 'number' || Math.abs(d.autres.tva - tva.montant) > 1) return null;
  const deltaEUR = Math.round(tva.montant * tva.probabilite - d.autres.tva);
  if (!deltaEUR) return null;
  d.autres.tva += deltaEUR;
  if (typeof d.autres.total === 'number') d.autres.total += deltaEUR;
  reporter(d, 'amine', 'other', deltaEUR);
  return { compte: 'TVA (pondérée ' + Math.round(tva.probabilite * 100) + ' %)', deltaEUR, statut: 'établi' };
}

// Jour dont un snapshot voit la fin de journée : heure de Dubaï, capture après 18 h → ce jour-là,
// avant → la veille.
function jourDeReference(capturedAt) {
  const t = new Date(Date.parse(capturedAt) + 4 * 3600e3);
  if (isNaN(t.getTime())) return null;
  const jour = t.toISOString().slice(0, 10);
  return t.getUTCHours() >= 18 ? jour : new Date(Date.parse(jour + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
}

// v563 — solde d'un relevé quotidien (RELEVES_QUOTIDIENS) à l'instant de capture d'un snapshot.
// Heure de Dubaï (UTC+4, sans heure d'été) : une capture après 18 h voit le solde de fin de ce jour,
// avant 18 h celui de la veille (les relevés ne datent les opérations qu'au jour).
export function soldeReleveA(rel, capturedAt) {
  if (!rel || !rel.soldes || !capturedAt) return null;
  const ref = jourDeReference(capturedAt);
  if (!ref || ref < rel.du || ref > rel.au) return null;
  let v = null;
  for (const d of Object.keys(rel.soldes).sort()) { if (d <= ref) v = rel.soldes[d]; else break; }
  return v;
}

/**
 * Choisit UNE ligne de snapshot par jour (v563, extrait de api.js :: loadSnapshots).
 *
 * Un onglet resté ouvert sur une vieille version continue d'écrire avec le code et les données de
 * sa version : en septembre 2026, un onglet v433 (août) a écrit des journées ≈ 50 000 € trop basses,
 * et la règle « la plus haute version gagne » les préférait aux lignes du cron (sans numéro).
 * Une ligne est PÉRIMÉE quand une version plus récente était déjà en ligne depuis 30 min au moment
 * de la capture (DEPLOIEMENTS). Par jour : on écarte les lignes périmées ; s'il n'en reste aucune,
 * la meilleure ligne périmée est rendue avec `perime: true` — appliquerSoldesRetroactifs la
 * remplace par le snapshot reconstitué, ou la neutralise.
 * Ensuite, comme avant : version > qualité > capture la plus récente, puis on écarte les régressions
 * de version (une journée écrite par une version inférieure à celle d'un jour antérieur).
 * @param rows lignes brutes {snap_date, captured_at, quality, data}
 */
export function selectionnerSnapshots(rows, deploiements = {}) {
  const RANG = { live: 3, partial: 2, static: 1 };
  const txt = (r) => (r && r.data && r.data.meta && r.data.meta.appVersion) || '';
  const num = (r) => { const m = /v?(\d+)/.exec(txt(r)); return m ? parseInt(m[1], 10) : 0; };
  const versions = Object.keys(deploiements).map(Number).filter((v) => v > 0).sort((a, b) => a - b);
  const suivante = (v) => { const w = versions.find((x) => x > v); return w ? Date.parse(deploiements[w]) : Infinity; };
  const perimee = (r) => /^v\d+/.test(txt(r)) && Date.parse(r.captured_at) > suivante(num(r)) + 30 * 60000;
  // v569 — la QUALITÉ d'abord (live > partial > static), puis la version, puis la capture la plus
  // récente. Le code périmé étant écarté en amont, la version n'a plus à primer : une ligne
  // « partial » du navigateur (cours manquants) ne doit plus l'emporter sur la ligne « live » du cron.
  const rang = (r) => RANG[r.quality] || 0;
  const meilleure = (lignes) => lignes.reduce((p, r) => (!p
    || rang(r) > rang(p)
    || (rang(r) === rang(p) && (num(r) > num(p)
      || (num(r) === num(p) && r.captured_at > p.captured_at)))) ? r : p, null);
  const parJour = new Map();
  for (const r of rows || []) {
    if (!parJour.has(r.snap_date)) parJour.set(r.snap_date, []);
    parJour.get(r.snap_date).push(r);
  }
  const jours = [...parJour.keys()].sort();
  const gardees = [];
  let vMax = 0;
  for (const jour of jours) {
    const lignes = parJour.get(jour);
    const valides = lignes.filter((r) => !perimee(r));
    if (!valides.length) {
      gardees.push({ ...meilleure(lignes), perime: true });
      continue;
    }
    const r = meilleure(valides);
    // v565 — seules les lignes de patrimoine complet comptent pour la régression : les lignes de
    // backfill (« backfill-v393 », actions seules) faisaient écarter le 18/07, écrit en v386.
    const complet = !!(r.data && r.data.total && r.data.total.couple != null);
    const v = complet ? num(r) : 0;
    if (v && vMax && v < vMax) {
      console.warn('[snapshot] ' + jour + ' ignoré : écrit par ' + txt(r) + ' alors que l\'historique est déjà en v' + vMax);
      continue;
    }
    if (v > vMax) vMax = v;
    gardees.push(r);
  }
  return gardees;
}

function numVersion(v) { const m = /^v(\d+)/.exec(v || ''); return m ? Number(m[1]) : -1; }

// v561 — correction d'une POSITION (période avec `titre` et `facteurValeur`) : la valeur
// enregistrée de la ligne est multipliée par le facteur, et l'écart reporté sur les actions et le
// patrimoine du titulaire et du couple. Une ligne absente du snapshot n'est pas inventée.
// v620 — a position bought between two data.js updates is missing from the snapshots written in
// between (the cash side is restated by the IBKR relevés). It is added at the close of the snapshot's
// reference day (Dubai 18:00 rule), converted at the snapshot's own FX, only when the row lacks it.
function ajouterTitre(d, c, capturedAt) {
  if (!d.stocks || !c.cours || !(c.parts > 0)) return null;
  if (!d.stocks.positions) d.stocks.positions = {};
  if (d.stocks.positions[c.ajoutTitre]) return null;
  const ref = jourDeReference(capturedAt);
  if (!ref || ref < c.achatLe) return null;
  let cours = null;
  for (const j of Object.keys(c.cours).sort()) { if (j <= ref) cours = c.cours[j]; else break; }
  if (cours == null) return null;
  const taux = c.devise === 'EUR' ? 1 : (d.meta && d.meta.fx && d.meta.fx[c.devise]);
  if (!taux) return null;
  const eur = Math.round(c.parts * cours / taux);
  const pl = eur - Math.round(c.coutEUR || 0);
  const qui = c.proprietaire === 'N' ? 'nezha' : 'amine';
  const ajoute = (o, k, v) => { if (o && typeof o[k] === 'number') o[k] = Math.round(o[k] + v); };
  d.stocks.positions[c.ajoutTitre] = { eur, pl, corrige: true };
  ajoute(d.stocks, 'total', eur); ajoute(d.stocks, 'unrealizedPL', pl);
  ajoute(d.stocks, qui === 'nezha' ? 'ibkrNezhaNAV' : 'ibkrNAV', eur);
  ajoute(d.total, 'couple', eur); ajoute(d.total, qui, eur);
  for (const v of ['couple', qui]) {
    if (d.views && d.views[v]) { ajoute(d.views[v], 'stocks', eur); ajoute(d.views[v], 'nwRef', eur); }
  }
  ajoute(d.kpis, 'liquid', eur);
  return { compte: c.libelle || c.ajoutTitre, deltaEUR: eur, statut: c.statut || 'établi' };
}

function corrigerTitre(d, c) {
  const pos = d.stocks && d.stocks.positions && d.stocks.positions[c.titre];
  if (!pos || typeof pos.eur !== 'number' || !(c.facteurValeur > 0)) return null;
  const deltaEUR = Math.round(pos.eur * c.facteurValeur) - pos.eur;
  if (deltaEUR === 0) return null;
  // v623 — shares bought after the snapshot was written: the value scales with the share count, but only
  // the gain above their purchase cost (`coutAjouteEUR`) is unrealized P&L.
  const plDelta = deltaEUR - Math.round(c.coutAjouteEUR || 0);
  const qui = c.proprietaire === 'N' ? 'nezha' : 'amine';
  const ajoute = (o, k) => { if (o && typeof o[k] === 'number') o[k] = Math.round(o[k] + deltaEUR); };
  d.stocks.positions[c.titre] = { ...pos, eur: pos.eur + deltaEUR, ...(typeof pos.pl === 'number' ? { pl: pos.pl + plDelta } : {}), corrige: true };
  ajoute(d.stocks, 'total');
  if (d.stocks && typeof d.stocks.unrealizedPL === 'number') d.stocks.unrealizedPL = Math.round(d.stocks.unrealizedPL + plDelta);
  ajoute(d.stocks, qui === 'nezha' ? 'ibkrNezhaNAV' : 'ibkrNAV');
  ajoute(d.total, 'couple'); ajoute(d.total, qui);
  for (const v of ['couple', qui]) {
    if (d.views && d.views[v]) { ajoute(d.views[v], 'stocks'); ajoute(d.views[v], 'nwRef'); }
  }
  ajoute(d.kpis, 'liquid');
  return { compte: c.libelle || c.titre, deltaEUR, statut: c.statut || 'établi' };
}

/**
 * Ramène l'historique des prix dans les unités d'aujourd'hui après une division ou un regroupement
 * (data.js :: REGROUPEMENTS_TITRES). v561.
 *
 * Yahoo réajuste tout l'historique d'un titre après l'événement ; le store du site ne fait
 * qu'ajouter des clôtures, il peut donc porter un préfixe dans les anciennes unités collé à des
 * clôtures dans les nouvelles. Chaque raccord est un saut d'un jour au facteur près (±25 %, alors
 * qu'un regroupement 1:3 est un saut de ×3) et change d'unités. Le dernier segment est dans les
 * nouvelles unités si la série atteint l'événement ; sinon sa dernière clôture est comparée au
 * témoin. En remontant, les segments alternent ; ceux en anciennes unités sont ramenés aux
 * nouvelles (prix ÷ facteur).
 * Idempotente : une série déjà dans les nouvelles unités n'a ni saut ni proximité au témoin.
 * Mute `hist.tickers` ; retourne la liste des séries corrigées.
 */
export function normaliserRegroupements(hist, regroupements) {
  const corriges = [];
  if (!hist || !hist.tickers) return corriges;
  for (const ev of (regroupements || [])) {
    const s = hist.tickers[ev.ticker];
    if (!s || !Array.isArray(s.dates) || !s.dates.length || !(ev.facteur > 0) || ev.facteur === 1) continue;
    const saut = 1 / ev.facteur;   // cours d'après / cours d'avant au raccord
    const proche = (r, cible) => Math.abs(r - cible) / cible < 0.25;
    // Raccords : un saut d'un jour au facteur près, dans un sens ou dans l'autre (une fusion de
    // séries peut alterner les unités). Les anciennes unités n'existent qu'avant l'événement.
    const raccords = [];
    for (let i = 1; i < s.dates.length; i++) {
      if (s.dates[i - 1] >= ev.date) break;
      const a = s.closes[i - 1], b = s.closes[i];
      if (!(a > 0 && b > 0)) continue;
      if (proche(b / a, saut) || proche(a / b, saut)) raccords.push(i);
    }
    // Unités du dernier segment : nouvelles si la série atteint l'événement, sinon d'après le témoin.
    let dernierAncien = false;
    if (s.dates[s.dates.length - 1] < ev.date) {
      let k = s.closes.length - 1;
      while (k >= 0 && !(s.closes[k] > 0)) k--;
      if (k < 0 || !(ev.temoin && ev.temoin.cours > 0)) continue;
      const c = s.closes[k];
      dernierAncien = Math.abs(Math.log(c / ev.temoin.cours)) < Math.abs(Math.log(c / (ev.temoin.cours / ev.facteur)));
    }
    // En remontant le temps, chaque raccord change d'unités.
    let ancien = dernierAncien, fin = s.dates.length, jours = 0;
    for (let r = raccords.length; r >= 0; r--) {
      const debut = r > 0 ? raccords[r - 1] : 0;
      if (ancien) {
        for (let i = debut; i < fin; i++) if (typeof s.closes[i] === 'number') s.closes[i] = s.closes[i] / ev.facteur;
        jours += fin - debut;
      }
      fin = debut; ancien = !ancien;
    }
    if (jours) corriges.push({ ticker: ev.ticker, jours });
  }
  return corriges;
}

/**
 * Solde dû sur la carte Wio Credit, en AED (≥ 0). v554.
 * Une valeur absente ou négative vaut 0 : un trop-perçu sur la carte n'est pas modélisé.
 */
export function wioCreditDuAED(p) {
  const c = p && p.amine && p.amine.uae && p.amine.uae.wioCredit;
  const du = c && typeof c.soldeDuAED === 'number' ? c.soldeDuAED : 0;
  return du > 0 ? du : 0;
}

export const CASH_ACCOUNT_IDS = {
  'Mashreq NEO+': 'mashreq', 'Wio Savings': 'wio_savings', 'Wio Current': 'wio_current',
  'Wio Business (Bairok)': 'wio_business', 'Wio Credit (carte)': 'wio_credit', 'Revolut EUR': 'revolut_amine',
  'Banque Populaire': 'banque_populaire', 'Binance USDT': 'binance',
  'iBanq (Bairok)': 'ibanq_bairok', 'iBanq AED (Bairok)': 'ibanq_bairok_aed', 'Wise (Bridgevale)': 'wise_bridgevale',
  'Attijariwafa': 'attijari_amine', 'Nabd (ex-SOGE)': 'nabd', 'CIH Bank': 'cih', 'BMCE (Bank of Africa)': 'bmce',
  'IBKR Cash EUR': 'ibkr_cash_eur', 'IBKR Cash USD': 'ibkr_cash_usd', 'IBKR Cash JPY': 'ibkr_cash_jpy',
  'IBKR Cash AED': 'ibkr_cash_aed',
  'ESPP Cash (Amine)': 'espp_cash_amine', 'ESPP Cash (Nezha)': 'espp_cash_nezha',
  'Revolut EUR (Nezha)': 'revolut_nezha', 'Crédit Mutuel': 'credit_mutuel',
  'Livret A (LCL)': 'livret_a', 'LCL Compte principal': 'lcl_compte',
  'IBKR (Nezha)': 'ibkr_nezha', 'Attijariwafa (Nezha)': 'attijari_nezha', 'Wio UAE (Nezha)': 'wio_nezha',
};

// ════════════════════════════════════════════════════════════════════════════
// v479 — PROJECTION DU NW (graphe fusionné passé + futur)
// Prolonge le NW réel du jour par personne, en DELTAS mensuels (jonction exacte :
// le point 0 est le NW d'aujourd'hui, rien n'est re-estimé en absolu) :
//   actions : × (1+r)^(1/12) par scénario p10/p50/p90 + contributions (vers Amine)
//   immo    : équité NETTE recalculée par computeExitCostsAtYear (valeur projetée
//             par les phases v478, CRD des vrais tableaux d'amortissement, clauses
//             datées : SADEV (achèvement réel + 5 ans), abattements PV, représentant fiscal) ;
//             Villejuif : équité au coût engagé FLAT jusqu'à la livraison contractuelle (06/2028) puis
//             bascule valeur livrée − CRD − frais (le saut est le vrai modèle du site)
//   cash    : cumul des cash-flows immo mensuels (cf actuels ; villejuif cfReel puis
//             cf projeté post-livraison) — le reste du cash est stable
//   other   : stable (créances, véhicules… non projetés)
export function projectNW(state, hyp = {}) {
  const H = Object.assign({}, PROJECTION_HYPOTHESES, hyp);
  const iv = state.immoView;
  const auj = new Date();
  const y0 = auj.getFullYear(), m0 = auj.getMonth() + 1; // mois courant (1-12)

  const moisISO = (i) => { // i = mois depuis aujourd'hui (0 = mois courant)
    const t = (y0 * 12 + (m0 - 1)) + i;
    return Math.floor(t / 12) + '-' + String((t % 12) + 1).padStart(2, '0');
  };

  // ── immo : série d'équité nette par bien (indépendante du scénario marché) ──
  const OWNER = { vitry: 'amine', rueil: 'nezha', villejuif: 'nezha' };
  const props = (iv.properties || []);
  const immoDelta = { amine: new Array(H.horizonMois + 1).fill(0), nezha: new Array(H.horizonMois + 1).fill(0) };
  const cfCumul = { amine: new Array(H.horizonMois + 1).fill(0), nezha: new Array(H.horizonMois + 1).fill(0) };

  props.forEach((p) => {
    const k = p.loanKey;
    const owner = OWNER[k] || 'amine';
    const meta = IMMO_CONSTANTS.properties[k] || {};
    const phases = meta.appreciationPhases || [];
    const tauxAnnee = (y) => {
      for (const ph of phases) { if (y >= ph.start && y <= ph.end) return ph.rate || 0; }
      return meta.appreciation || 0;
    };
    const sched = ((iv.amortSchedules || {})[k] || {}).schedule || [];
    const crdAuMois = (iso) => {
      let last = null;
      for (const r of sched) { if (r.date <= iso) last = r; else break; }
      if (last) return last.remainingCRD;
      return sched.length ? sched[0].remainingCRD + (sched[0].principal || 0) : (p.crd || 0);
    };
    const purchasePrice = p.purchasePrice || meta.purchasePrice || meta.totalOperation || p.value;
    const fiscConfig = IMMO_CONSTANTS.fiscalite && IMMO_CONSTANTS.fiscalite[k];
    const fiscType = fiscConfig ? fiscConfig.type : 'nu';
    const estVEFA = !!p.conditional;
    const livraisonISO = estVEFA ? ((meta.deliveryDate || (VILLEJUIF_ACTE && VILLEJUIF_ACTE.livraison.contractuelle) || '2028-06').slice(0, 7)) : null;
    const baseValue = estVEFA ? (p.deliveredValue || meta.deliveredValue || p.value) : p.value;

    // équité nette "modèle" au mois i (recalcul frais de sortie 1×/an, valeur composée mensuellement)
    let valeur = baseValue;
    let exitCacheYear = null, exitCacheCosts = 0;
    const netA = []; // net modèle par mois
    for (let i = 0; i <= H.horizonMois; i++) {
      const iso = moisISO(i);
      const y = parseInt(iso.slice(0, 4), 10);
      if (k === 'rueil' && iv.lmnpRueil) {
        netA.push(projectionSortieRueil(iv, y, { date: iso }).netEquity);
        continue;
      }
      if (i > 0) valeur *= 1 + tauxAnnee(y) / 12;
      if (estVEFA && iso < livraisonISO) {
        netA.push(null); // pré-livraison : équité engagée flat (delta 0)
        continue;
      }
      const crd = crdAuMois(iso);
      if (exitCacheYear !== y) {
        const yearsHeld = y - parseInt((meta.purchaseDate || '2023-01').slice(0, 4), 10);
        const totalAmort = fiscType === 'lmnp' ? Math.round(purchasePrice * 0.80 * 0.02 * Math.max(0, yearsHeld)) : 0;
        const ec = computeExitCostsAtYear(k, y, Math.round(valeur), purchasePrice, crd, totalAmort);
        exitCacheCosts = ec.totalExitCosts;
        exitCacheYear = y;
      }
      netA.push(Math.max(0, Math.round(valeur - crd - exitCacheCosts)));
    }
    // deltas vs point 0 (jonction exacte). VEFA : delta 0 pré-livraison, puis net(i) − équité engagée actuelle.
    const ancrage = estVEFA ? Math.round(p.equity || 0) : (netA[0] != null ? netA[0] : 0);
    for (let i = 0; i <= H.horizonMois; i++) {
      const n = netA[i];
      immoDelta[owner][i] += (n == null) ? 0 : (n - ancrage);
    }

    // cash-flow mensuel cumulé
    let cumulBien = 0;
    for (let i = 1; i <= H.horizonMois; i++) {
      const iso = moisISO(i);
      const lmnpCF = k === 'rueil' ? fluxLmnpMensuel(iv.lmnpRueil, iso) : null;
      const cf = lmnpCF != null ? lmnpCF
        : estVEFA ? (iso < livraisonISO ? (p.cfReel || 0) : (p.cf || 0)) : (p.cf || 0);
      // Plusieurs biens d'un même propriétaire doivent s'additionner : Villejuif
      // écrasait le cumul de Rueil, rendant son impôt sans effet sur la courbe NW.
      cumulBien += cf;
      cfCumul[owner][i] += cumulBien;
    }
  });

  // ── actions par scénario + contributions ──
  const stocks0 = {
    amine: (state.views.amine.stocks && state.views.amine.stocks.val) || 0,
    nezha: (state.views.nezha.stocks && state.views.nezha.stocks.val) || 0,
  };
  const nw0 = { amine: state.amine.nw, nezha: state.nezha.nw, couple: state.couple.nw };
  const out = { mois: [], amine: {}, nezha: {}, couple: {}, hyp: H, ancrage: nw0 };
  for (let i = 0; i <= H.horizonMois; i++) out.mois.push(moisISO(i));

  Object.keys(H.rendements).forEach((sc) => {
    const rMois = Math.pow(1 + H.rendements[sc], 1 / 12) - 1;
    const serieA = [], serieN = [], serieC = [];
    let stA = stocks0.amine, stN = stocks0.nezha, contrib = 0;
    for (let i = 0; i <= H.horizonMois; i++) {
      if (i > 0) {
        stA *= 1 + rMois; stN *= 1 + rMois;
        if (i <= H.dureeContributionsMois) { stA += H.contributionMensuelle; contrib += H.contributionMensuelle; }
      }
      const a = Math.round(nw0.amine + (stA - stocks0.amine) + immoDelta.amine[i] + cfCumul.amine[i]);
      const n = Math.round(nw0.nezha + (stN - stocks0.nezha) + immoDelta.nezha[i] + cfCumul.nezha[i]);
      serieA.push(a); serieN.push(n); serieC.push(a + n);
    }
    out.amine[sc] = serieA; out.nezha[sc] = serieN; out.couple[sc] = serieC;
  });
  return out;
}

export function buildDailySnapshot(state) {
  const r = (v) => (typeof v === 'number' && isFinite(v)) ? Math.round(v) : null;
  const r2 = (v) => (typeof v === 'number' && isFinite(v)) ? Math.round(v * 100) / 100 : null;
  const s = state;
  const av = s.actionsView, cv = s.cashView, iv = s.immoView;

  // Cartes KPI par vue (les 4 catégories × 3 vues = les séries par-KPI demandées)
  const viewCards = (v) => ({
    stocks: r(v.stocks?.val), cash: r(v.cash?.val), immo: r(v.immo?.val), other: r(v.other?.val), nwRef: r(v.nwRef),
  });

  // Chaque compte cash — id stable, EUR + natif + devise
  const accounts = {};
  (cv.accounts || []).forEach((a) => {
    let id = CASH_ACCOUNT_IDS[a.label];
    if (!id) {
      id = String(a.label || 'compte').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      console.warn('[snapshot] label de compte non mappé « ' + a.label + ' » → id dérivé « ' + id + ' » (ajouter à CASH_ACCOUNT_IDS pour stabiliser la série)');
    }
    accounts[id] = { eur: r(a.valEUR), native: r2(a.native), ccy: a.currency, owner: a.owner === 'Nezha' ? 'N' : 'A', ...(a.isDebt ? { debt: true } : {}) };
  });

  // Chaque appartement — brute ET nette (+ flags VEFA)
  const PROP_IDS = { 0: 'vitry', 1: 'rueil', 2: 'villejuif' };
  const NET_EQUITY = { vitry: s.amine.vitryEquity, rueil: s.nezha.rueilEquity, villejuif: s.nezha.villejuifEquity };
  const properties = {};
  (iv.properties || []).forEach((p, i) => {
    const id = PROP_IDS[i] || ('prop_' + i);
    properties[id] = {
      value: r(p.value), crd: r(p.crd), equityGross: r(p.equity), equityNet: r(NET_EQUITY[id]),
      cf: r(p.cf), loyer: r(p.loyer),
      ...(p.conditional ? { conditional: true } : {}),
    };
  });
  properties.villejuif = { ...(properties.villejuif || {}), signed: !!s.nezha.villejuifSigned, reservation: r(s.nezha.villejuifReservation), valorisation: 'cout-engage' };

  // Chaque position actions
  const positions = {};
  (av.ibkrPositions || []).forEach((p) => { positions[p.ticker] = { eur: r(p.valEUR), pl: r(p.unrealizedPL) }; });
  if (av.esppCurrentVal > 0) positions['ACN.ESPP.A'] = { eur: r(av.esppCurrentVal), pl: r(av.esppUnrealizedPL) };
  if (av.nezhaEsppCurrentVal > 0) positions['ACN.ESPP.N'] = { eur: r(av.nezhaEsppCurrentVal), pl: r(av.nezhaEsppUnrealizedPL) };
  if (av.sgtmAmineVal > 0) positions['SGTM.A'] = { eur: r(av.sgtmAmineVal) };
  if (av.sgtmNezhaVal > 0) positions['SGTM.N'] = { eur: r(av.sgtmNezhaVal) };
  // v545 — compte IBKR propre de Nezha : id suffixé « .N » (même convention qu'ACN.ESPP.N / SGTM.N),
  // sinon sa ligne VWCE écraserait celle d'Amine sous la même clé.
  (av.nezhaIbkrPositions || []).forEach((p) => { positions[p.ticker + '.N'] = { eur: r(p.valEUR), pl: r(p.unrealizedPL) }; });

  // Créances actives keyées par id (pas de nom de contrepartie dans le blob)
  const creanceItems = {};
  ((s.creancesView || {}).activeItems || []).forEach((c, i) => {
    const id = String(c.id || 'item_' + i).toLowerCase().replace(/[^a-z0-9]+/g, '_');
    creanceItems[id] = { eur: r(c.remainingEUR != null ? c.remainingEUR : c.amountEUR), expected: r(c.expectedValue), prob: r2(c.probability), status: c.status || null, type: c.type || null, owner: c.owner === 'Nezha' ? 'N' : 'A' };
  });

  return {
    schema: 1,
    total: { couple: r(s.couple.nw), amine: r(s.amine.nw), nezha: r(s.nezha.nw) },
    views: { couple: viewCards(s.views.couple), amine: viewCards(s.views.amine), nezha: viewCards(s.views.nezha) },
    cash: { total: r(cv.totalCash), amine: r(s.amine.cashTotal), nezha: r(s.nezha.cash), yieldAvg: r2((cv.weightedAvgYield || 0) * 100), accounts },
    stocks: {
      total: r(av.totalStocks), ibkrNAV: r(av.ibkrNAV), ibkrCash: r(av.ibkrCashTotal),
      ibkrNezhaNAV: r(av.nezhaIbkrNAV || 0), ibkrNezhaCash: r(av.nezhaIbkrCash || 0), // v545
      esppAmine: r(av.esppCurrentVal), esppNezha: r(av.nezhaEsppCurrentVal),
      sgtmAmine: r(av.sgtmAmineVal), sgtmNezha: r(av.sgtmNezhaVal),
      unrealizedPL: r(av.totalUnrealizedPL), realizedPL: r(av.combinedRealizedPL),
      positions,
    },
    immo: { equityNet: r(s.couple.immoEquity), equityGross: r(s.couple.immoEquityBrute), value: r(s.couple.immoValue), crd: r(s.couple.immoCRD), properties },
    autres: {
      total: r(s.couple.autreTotal), vehicles: r(s.couple.autreVehicles), watches: r(s.couple.autreWatches),
      creancesPro: r(s.couple.autreCreancesPro), creancesPerso: r(s.couple.autreCreancesPerso),
      facturation: r(s.couple.autreFacturation), tva: r(s.couple.autreTva),
      villejuifReservation: r(s.couple.autreVillejuifReservation), cautionRueil: r(s.couple.autreCautionRueil),
    },
    creances: { items: creanceItems, dettesTotal: r((s.creancesView || {}).totalDettes), expectedTotal: r((s.creancesView || {}).totalExpected) },
    kpis: { liquid: r(s.pools.totalLiquid), pctActions: r2(s.pools.pctActions) },
    meta: {
      fx: { USD: r2(s.fx.USD), JPY: r2(s.fx.JPY), AED: r2(s.fx.AED), MAD: r2(s.fx.MAD) },
      stockSource: s.stockSource || null,
      sgtmSource: (av && av._sgtmSource) || null,
      facturationSource: s.amine._facturationSource || null,
      guardsOk: s._guardsOk !== false,
      dataLastUpdate: s._dataLastUpdate || null,
    },
  };
}

/**
 * v599 — Explain the change in couple net worth between two snapshots (schema 1), from what the
 * snapshots actually contain. Nothing here is a cash-flow ledger: the split is an attribution.
 *   marche   Σ Δ unrealised P&L of the positions + Δ realised P&L (+ Δ SGTM, which has no P&L field):
 *            price AND currency moves of the securities. A sale moves P&L from unrealised to realised.
 *   change   cash and margin debt held in a foreign currency, revalued: Σ native_A × (1/fx_B − 1/fx_A).
 *   immo     Δ immo category (capital repaid, revaluation).
 *   soldes   the rest, at constant FX: income, spending, invoices and debts, and DATA CORRECTIONS.
 *            An internal transfer (account → account, cash → securities, receivable → cash) nets to
 *            zero here: it is never a performance. Snapshots hold balances, not movements, so income,
 *            spending and corrections cannot be told apart without the statements.
 * Returns null when either snapshot lacks the couple view.
 */
export function expliquerVariation(a, b) {
  const va = a && a.views && a.views.couple, vb = b && b.views && b.views.couple;
  if (!va || !vb) return null;
  const total = (vb.nwRef || 0) - (va.nwRef || 0);
  const pa = (a.stocks && a.stocks.positions) || {}, pb = (b.stocks && b.stocks.positions) || {};
  let marche = ((b.stocks && b.stocks.realizedPL) || 0) - ((a.stocks && a.stocks.realizedPL) || 0);
  for (const k of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    const x = pa[k] || {}, y = pb[k] || {};
    if (/^SGTM\./.test(k)) marche += (y.eur || 0) - (x.eur || 0);       // no P&L field: quantity assumed unchanged
    else marche += (y.pl || 0) - (x.pl || 0);
  }
  const fxA = (a.meta && a.meta.fx) || {}, fxB = (b.meta && b.meta.fx) || {};
  const ca = (a.cash && a.cash.accounts) || {}, cb = (b.cash && b.cash.accounts) || {};
  let change = 0;
  for (const [id, x] of Object.entries(ca)) {
    if (!x || x.ccy === 'EUR' || !cb[id]) continue;   // the JPY margin debt included: its revaluation is a currency effect
    const ra = fxA[x.ccy], rb = fxB[x.ccy];
    if (ra > 0 && rb > 0 && typeof x.native === 'number') change += x.native * (1 / rb - 1 / ra);
  }
  const immo = (vb.immo || 0) - (va.immo || 0);
  const soldes = total - marche - change - immo;
  return { total, marche, change, immo, soldes };
}

/**
 * Compute the grand total from couple categories
 */
export function getGrandTotal(state) {
  return state.coupleCategories.reduce((s, c) => s + c.total, 0);
}

// ════════════════════════════════════════════════════════════
// IMMO FINANCING COMPARATOR — v306
// ════════════════════════════════════════════════════════════
// Compare 4 stratégies de financement immobilier :
//   A — Cash intégral
//   B — Prêt banque (amortissement classique)
//   C — Cash + margin IBKR (lever sur portefeuille libre)
//   D — Prêt banque + margin IBKR (double leverage)
//
// Inputs normalisés en MAD pour le patrimoine / prix (marché Maroc),
// épargne mensuelle en EUR (revenus UAE). Conversion via fxEURMAD.
//
// Toutes les formules sont pures : pas de side-effect, pas d'I/O.
// Les reference values des spec (17.31/29.38/67.61 MDH scénario A)
// sont cibles unit test pour validation manuelle.
// ════════════════════════════════════════════════════════════

/**
 * Mensualité d'un prêt amortissable classique (annuité constante).
 * M = P × (r × (1+r)^n) / ((1+r)^n - 1)
 * @param {number} P - principal emprunté
 * @param {number} rAnnual - taux annuel (ex: 0.05 pour 5%)
 * @param {number} nMonths - durée en mois
 * @returns {number} mensualité (0 si principal<=0 ou taux<=0)
 */
export function mensualiteAmortissement(P, rAnnual, nMonths) {
  if (P <= 0 || nMonths <= 0) return 0;
  if (rAnnual <= 0) return P / nMonths;
  const r = rAnnual / 12;
  const factor = Math.pow(1 + r, nMonths);
  return P * (r * factor) / (factor - 1);
}

/**
 * Valeur future d'un capital + apports mensuels fixes à intérêts composés.
 * VF = capital × (1+r)^n + apport × ((1+r)^n − 1) / r
 * @param {number} capital - valeur initiale
 * @param {number} apportMonthly - contribution mensuelle
 * @param {number} rAnnual - taux de rendement annuel
 * @param {number} nMonths - nombre de mois
 * @returns {number} valeur future
 */
export function valeurFuture(capital, apportMonthly, rAnnual, nMonths) {
  if (nMonths <= 0) return capital;
  if (rAnnual <= 0) return capital + apportMonthly * nMonths;
  const r = Math.pow(1 + rAnnual, 1 / 12) - 1; // v347 — BUG-049 : racine géométrique (le taux annuel affiché est réellement réalisé, plus d'overshoot ~4%)
  const factor = Math.pow(1 + r, nMonths);
  return capital * factor + apportMonthly * (factor - 1) / r;
}

/**
 * Frais d'hypothèque au Maroc — barème progressif ANCFCC.
 * @param {number} principal - montant emprunté en MAD
 * @returns {number} frais totaux MAD
 */
export function fraisHypothequeMaroc(principal) {
  if (principal <= 0) return 0;
  let frais = 0;
  let resteAbatu = principal;
  let cursor = 0;
  for (const bracket of IMMO_MAROC_FEES.hypothequeBrackets) {
    if (resteAbatu <= 0) break;
    const trancheMax = bracket.max - cursor;
    const tranche = Math.min(resteAbatu, trancheMax);
    frais += tranche * bracket.rate;
    resteAbatu -= tranche;
    cursor = bracket.max;
  }
  return frais;
}

/**
 * Capital restant dû (CRD) d'un prêt amortissable après `elapsedMonths`.
 * Utile pour calculer la "dette restante" si on arrête l'analyse avant la fin.
 * @param {number} P - principal initial
 * @param {number} rAnnual - taux annuel
 * @param {number} nMonths - durée totale
 * @param {number} elapsedMonths - mois écoulés
 * @returns {number} CRD (0 si elapsedMonths >= nMonths)
 */
export function crdAfterMonths(P, rAnnual, nMonths, elapsedMonths) {
  if (elapsedMonths >= nMonths) return 0;
  if (rAnnual <= 0) return Math.max(0, P - (P / nMonths) * elapsedMonths);
  const r = rAnnual / 12;
  const M = mensualiteAmortissement(P, rAnnual, nMonths);
  const factor = Math.pow(1 + r, elapsedMonths);
  // CRD = P × (1+r)^k − M × ((1+r)^k − 1) / r
  return P * factor - M * (factor - 1) / r;
}

/**
 * VF avec deux phases de contribution différentes (ex: pendant crédit vs après).
 * Phase 1 : [0, k1] avec apport `contrib1`, capital initial `capital`.
 * Phase 2 : [k1, k1+k2] avec apport `contrib2`, capital = VF(phase1).
 * @returns {number} VF finale
 */
function valeurFuture2Phases(capital, contrib1, months1, contrib2, months2, rAnnual) {
  const vf1 = valeurFuture(capital, contrib1, rAnnual, months1);
  return valeurFuture(vf1, contrib2, rAnnual, months2);
}

/**
 * Compute les 4 scénarios de financement immobilier.
 * Inputs (tous en MAD sauf épargne en EUR) :
 * @param {Object} in - Input params
 * @param {number} in.patrimoineMAD - patrimoine financier mobilisable initial
 * @param {number} in.prixAppart - prix appart parents
 * @param {number} in.rendementPct - rendement portefeuille annuel (ex: 6)
 * @param {number} in.epargneEUR - épargne mensuelle EUR
 * @param {number} in.fxEURMAD - taux EUR/MAD (ex: 10.80)
 * @param {number} in.horizonYears - horizon d'analyse principal (10/15/25)
 * @param {number} in.tauxBanquePct - taux prêt banque (ex: 5)
 * @param {number} in.dureeBanque - durée prêt en années (ex: 25)
 * @param {number} in.assuranceDIPct - assurance DI (ex: 0.35)
 * @param {number} in.marginRatePct - taux margin IBKR pour devise sélectionnée (ex: 3.1)
 * @param {string} in.marginCurrency - 'EUR' | 'USD' | 'JPY'
 * @param {number} in.ltvTarget - LTV cible (ex: 30 pour 30%)
 * @param {number} in.besoinCasa - besoin liquidité projet Casa MAD (ex: 4 000 000)
 * @param {number} in.horizonCasa - horizon Casa en mois (12/24/36)
 * @returns {Object} { scenarios: { A, B, C, D }, summary, recommendation }
 */
export function computeImmoFinancing(inputs) {
  const fees = IMMO_MAROC_FEES;
  const prix = inputs.prixAppart;
  const rendement = inputs.rendementPct / 100;
  const fx = inputs.fxEURMAD;
  const epargneMAD = inputs.epargneEUR * fx;
  const hMonths = inputs.horizonYears * 12;
  const tauxBanque = inputs.tauxBanquePct / 100;
  const nBanque = inputs.dureeBanque * 12;
  const assuranceDI = inputs.assuranceDIPct / 100;
  const marginRate = inputs.marginRatePct / 100;
  const ltvTarget = inputs.ltvTarget / 100;
  // v307 — apport ratio paramétrable (défaut 20%, UAE expat souvent 50%)
  const apportRatio = inputs.apportRatio != null ? inputs.apportRatio : 0.20;

  // v307 — frais acquisition paramétrables via preset pays (Maroc 6.7%, UAE 7%)
  const fraisCashPct = inputs.acquisitionFeesPct != null ? inputs.acquisitionFeesPct : fees.fraisCashTotal;
  const fraisCashMAD = prix * fraisCashPct;

  // ─── Scénario A : Cash intégral ─────────────────────────────────────
  const A_sortie = prix + fraisCashMAD;
  const A_portefeuilleRestant = Math.max(0, inputs.patrimoineMAD - A_sortie);
  const A_mensualite = 0;
  const A_epargneNette = epargneMAD;
  const A_VF = (months) => valeurFuture(A_portefeuilleRestant, A_epargneNette, rendement, months);
  // Patrimoine final = portefeuille financier UNIQUEMENT. L'appart est pour
  // les parents (donation de facto), donc non compté comme actif Amine.
  // Pour comparer les 4 scénarios sur la base "quelle richesse financière
  // reste-t-il en fin d'horizon ?".
  const A_patrimoineFinal = (months) => A_VF(months);

  // ─── Scénario B : Prêt banque ───────────────────────────────────────
  const B_principal = prix * (1 - apportRatio);     // 80% du prix
  const B_hypotheque = fraisHypothequeMaroc(B_principal);
  const B_apportCash = prix * apportRatio + fraisCashMAD + B_hypotheque + fees.fraisDossierBanque;
  const B_portefeuilleRestant = Math.max(0, inputs.patrimoineMAD - B_apportCash);
  const B_mensualiteCredit = mensualiteAmortissement(B_principal, tauxBanque, nBanque);
  // Assurance DI moyenne : coeff CRD-moyen × taux × principal / 12
  // v314 (A7) : sur un prêt à annuité constante 5% / 25 ans, le CRD moyen
  // est ~0.55 × principal (pas 0.5). Le capital s'amortit lentement au début
  // (la part "intérêts" dans la mensualité est grosse tant que CRD est haut),
  // donc la moyenne temporelle du CRD est >0.5. Coeff 0.55 = compromis
  // raisonnable tous taux 3-6% confondus sur 20-25 ans.
  const CRD_MOYEN_COEFF = 0.55;
  const B_assuranceMoyenne = CRD_MOYEN_COEFF * assuranceDI * B_principal / 12;
  const B_mensualiteTotal = B_mensualiteCredit + B_assuranceMoyenne;
  const B_epargneNettePendantCredit = epargneMAD - B_mensualiteTotal;
  const B_epargneNetteApresCredit = epargneMAD;
  /**
   * VF scénario B sur `months` mois :
   *  - Phase 1 (0 → min(months, nBanque)) : épargne réduite (- mensualité)
   *  - Phase 2 (fin crédit → months) : épargne pleine
   */
  const B_VF = (months) => {
    const m1 = Math.min(months, nBanque);
    const m2 = Math.max(0, months - nBanque);
    return valeurFuture2Phases(B_portefeuilleRestant,
      B_epargneNettePendantCredit, m1,
      B_epargneNetteApresCredit, m2,
      rendement);
  };
  // Dette restante à `months`
  const B_detteRestante = (months) => crdAfterMonths(B_principal, tauxBanque, nBanque, months);
  // Patrimoine final scénario B : portefeuille financier − dette restante.
  // L'appart n'est pas compté (cf. commentaire scénario A).
  const B_patrimoineFinal = (months) => B_VF(months) - B_detteRestante(months);

  // ─── Scénario C : Cash + margin IBKR ────────────────────────────────
  const C_sortie = A_sortie;    // achat cash identique à A
  const C_portefeuillePropre = Math.max(0, inputs.patrimoineMAD - C_sortie);
  const C_marginDette = C_portefeuillePropre * ltvTarget;
  const C_portefeuilleTotal = C_portefeuillePropre + C_marginDette;
  const C_mensualite = C_marginDette * marginRate / 12;   // intérêts seuls, pas d'amortissement
  const C_epargneNette = epargneMAD - C_mensualite;
  const C_VF = (months) => valeurFuture(C_portefeuilleTotal, C_epargneNette, rendement, months);
  // On soustrait la dette margin (pas amortie, intérêt uniquement)
  // Patrimoine final scénario C : portefeuille investi (propre + margin)
  // capitalisé − dette margin. Pas de prix appart (donation parents).
  const C_patrimoineFinal = (months) => C_VF(months) - C_marginDette;

  // ─── Scénario D : Prêt banque + margin IBKR (double leverage) ───────
  const D_apportCash = B_apportCash;
  const D_portefeuillePropre = Math.max(0, inputs.patrimoineMAD - D_apportCash);
  const D_marginDette = D_portefeuillePropre * ltvTarget;
  const D_portefeuilleTotal = D_portefeuillePropre + D_marginDette;
  const D_mensualiteMargin = D_marginDette * marginRate / 12;
  const D_mensualiteCredit = B_mensualiteTotal;      // identique scénario B
  const D_mensualiteTotal = D_mensualiteCredit + D_mensualiteMargin;
  const D_epargneNettePendantCredit = epargneMAD - D_mensualiteTotal;
  const D_epargneNetteApresCredit = epargneMAD - D_mensualiteMargin;
  const D_VF = (months) => {
    const m1 = Math.min(months, nBanque);
    const m2 = Math.max(0, months - nBanque);
    return valeurFuture2Phases(D_portefeuilleTotal,
      D_epargneNettePendantCredit, m1,
      D_epargneNetteApresCredit, m2,
      rendement);
  };
  // Patrimoine final scénario D : portefeuille investi capitalisé − dette
  // banque restante − dette margin. Pas de prix appart.
  const D_patrimoineFinal = (months) => D_VF(months) - B_detteRestante(months) - D_marginDette;

  // ─── LTV dans le temps (scénario C) ─────────────────────────────────
  const C_ltvAtMonth = (months) => {
    const portefeuille = C_VF(months);   // nav + contributions capitalisées
    return portefeuille > 0 ? (C_marginDette / portefeuille) : 0;
  };

  // ─── Liquidité mobilisable pour projet Casa ─────────────────────────
  // Définition : portefeuille dispo × (1 + LTV_target × SAFETY_COEFF).
  //
  // v315 — On applique un coeff SAFETY_COEFF = 0.75 sur la capacité margin
  // additionnelle pour se prémunir d'un call margin lors d'un drawdown :
  //   - sans coeff : un portefeuille à 1 M€ avec LTV 30% = 1.3 M€ "mobilisable"
  //   - avec coeff : 1 M€ × (1 + 0.30 × 0.75) = 1.225 M€ (marge de ~7.5%)
  // Cela modélise l'hypothèse prudente : on ne tire pas 100% de la LTV
  // autorisée, on garde 25% de tampon en cas de correction marché.
  // Pour Scénarios C/D (déjà en margin), on calcule l'équité nette puis
  // même coeff appliqué.
  const SAFETY_COEFF = 0.75;
  const liquiditeMult = 1 + ltvTarget * SAFETY_COEFF;
  const liquiditeAtMonth = (months, scenario) => {
    if (scenario === 'A') {
      return A_VF(months) * liquiditeMult;
    } else if (scenario === 'B') {
      return B_VF(months) * liquiditeMult;
    } else if (scenario === 'C') {
      const port = C_VF(months);
      const equite = Math.max(0, port - C_marginDette);
      return equite * liquiditeMult;
    } else if (scenario === 'D') {
      const port = D_VF(months);
      const equite = Math.max(0, port - D_marginDette);
      return equite * liquiditeMult;
    }
    return 0;
  };

  // ─── v319 — Stress test liquidité projet Casa (refactor) ────────────
  // Horizons : T+6/12/18 mois (vs T+12/24/36 avant). Plus actionnable
  // car un projet Casa se décide à <2 ans, pas à 3 ans.
  //
  // On expose DEUX valeurs par horizon :
  //  - Plancher (conservatif, 0% marché) : positions stagnent, épargne
  //    s'accumule linéairement (cash, pas investie).
  //  - Plafond (optimiste, +20% marché) : positions +20%, épargne DCA
  //    à +10% moyen (dollar-cost averaging sur la période).
  //
  // L'épargne mensuelle = inputs.epargneEUR × fx, qui est déjà alimentée
  // par computeCashFlow().netSavings côté render (épargne réelle consolidée).
  // Le coeff SAFETY_COEFF = 0.75 s'applique via liquiditeMult (identique
  // à liquiditeAtMonth ci-dessus).
  const stressHorizons = [6, 12, 18];
  const stressLiquiditeAtMonth = (months, scenario, marketMult, savingsMult) => {
    if (scenario === 'A') {
      const port = A_portefeuilleRestant * marketMult
                 + A_epargneNette * months * savingsMult;
      return Math.max(0, port) * liquiditeMult;
    } else if (scenario === 'B') {
      const m1 = Math.min(months, nBanque);
      const m2 = Math.max(0, months - nBanque);
      const savingsCum = m1 * B_epargneNettePendantCredit + m2 * B_epargneNetteApresCredit;
      const port = B_portefeuilleRestant * marketMult + savingsCum * savingsMult;
      return Math.max(0, port) * liquiditeMult;
    } else if (scenario === 'C') {
      const port = C_portefeuilleTotal * marketMult
                 + C_epargneNette * months * savingsMult;
      const equite = Math.max(0, port - C_marginDette);
      return equite * liquiditeMult;
    } else if (scenario === 'D') {
      const m1 = Math.min(months, nBanque);
      const m2 = Math.max(0, months - nBanque);
      const savingsCum = m1 * D_epargneNettePendantCredit + m2 * D_epargneNetteApresCredit;
      const port = D_portefeuilleTotal * marketMult + savingsCum * savingsMult;
      const equite = Math.max(0, port - D_marginDette);
      return equite * liquiditeMult;
    }
    return 0;
  };
  const stressFor = (scenario) => ({
    horizons: stressHorizons,
    plancher: stressHorizons.map(m => stressLiquiditeAtMonth(m, scenario, 1.00, 1.00)),
    plafond:  stressHorizons.map(m => stressLiquiditeAtMonth(m, scenario, 1.20, 1.10)),
  });

  // ─── Build output pour les 3 horizons + liquidité ──────────────────
  const horizons = [10, 15, 25];
  const casaPoints = [12, 24, 36];   // mois (tableau comparatif, inchangé)

  // v320 — Baseline "no apartment" : patrimoine si on n'achetait PAS cet appart
  // (portefeuille initial + épargne pleine capitalisée au rendement).
  // Sert à mesurer l'impact net de chaque scénario sur la richesse financière.
  const baseline = horizons.map(y => valeurFuture(inputs.patrimoineMAD, epargneMAD, rendement, y * 12));

  // v320 — Capital total injecté dans le projet appart (par scénario).
  // Sortie cash initiale + mensualités cumulées sur l'horizon.
  // Utilisé pour "Gain horizon" (= patrimoine final − injecté) et pour
  // annualiser le ROI sur l'équité totale déployée (P_initial = dénominateur).
  const totalInjectedAt = (scenario, months) => {
    if (scenario === 'A') {
      // Full cash upfront, pas de mensualité
      return A_sortie;
    } else if (scenario === 'B') {
      const m1 = Math.min(months, nBanque);
      return B_apportCash + B_mensualiteTotal * m1;
    } else if (scenario === 'C') {
      // Cash intégral + intérêts margin cumulés sur l'horizon
      return C_sortie + C_mensualite * months;
    } else if (scenario === 'D') {
      const m1 = Math.min(months, nBanque);
      return D_apportCash + B_mensualiteTotal * m1 + D_mensualiteMargin * months;
    }
    return 0;
  };

  // ROI annualisé : CAGR du patrimoine total sur l'horizon, dénominateur = patrimoine initial.
  // Permet de comparer les 4 scénarios sur la même base "de combien mon capital
  // a-t-il crû au global ?". Renvoie null si patrimoineInitial ≤ 0 (edge case).
  const roiAnnualized = (patrimoineFinal, months) => {
    if (inputs.patrimoineMAD <= 0 || patrimoineFinal <= 0 || months <= 0) return null;
    return Math.pow(patrimoineFinal / inputs.patrimoineMAD, 12 / months) - 1;
  };

  // v307 — Timeline complète du cash mobilisable (par pas de 3 mois sur l'horizon max).
  // Permet de voir "à partir de quel mois puis-je faire un 2e projet de X MAD ?".
  // Par construction, `cashProjection[scenario]` = portefeuille projeté × (1 + ltvTarget),
  // ce qui est la même formule que `liquidite[casaPoints]` mais sur un axe temps continu.
  const STEP_MONTHS = 3;
  const maxMonths = Math.max(hMonths, 60); // au moins 5 ans pour voir les breaks
  const projectionMonths = [];
  for (let m = 0; m <= maxMonths; m += STEP_MONTHS) projectionMonths.push(m);

  // v322 — couleurs alignées sur la charte graphique (DESIGN_TOKENS).
  // Voir ARCHITECTURE.md §70 pour la sémantique des scénarios.
  const scenarioMeta = {
    A: { label: 'Cash intégral',                color: DESIGN_TOKENS.scenA },
    B: { label: 'Prêt banque',                   color: DESIGN_TOKENS.scenB },
    C: { label: 'Cash + margin IBKR',            color: DESIGN_TOKENS.scenC },
    D: { label: 'Prêt banque + margin (double)', color: DESIGN_TOKENS.scenD },
  };

  const scenarios = {
    A: {
      ...scenarioMeta.A,
      sortieInitiale: A_sortie,
      portefeuilleRestant: A_portefeuilleRestant,
      mensualite: A_mensualite,
      epargneNette: A_epargneNette,
      detteInitiale: 0,
      patrimoineFinal: horizons.map(y => A_patrimoineFinal(y * 12)),
      detteRestante: horizons.map(_ => 0),
      liquidite: casaPoints.map(m => liquiditeAtMonth(m, 'A')),
      // v307 — timeline cash mobilisable (continuous projection for 2nd project)
      cashProjection: projectionMonths.map(m => ({ month: m, cash: liquiditeAtMonth(m, 'A') })),
      stress: stressFor('A'),   // v319 — T+6/12/18 plancher/plafond
      // v320 — Impact net / ROI / Gain par horizon (tableau comparatif)
      totalInjected: horizons.map(y => totalInjectedAt('A', y * 12)),
      impactNet: horizons.map((y, i) => A_patrimoineFinal(y * 12) - baseline[i]),
      roiAnnualized: horizons.map(y => roiAnnualized(A_patrimoineFinal(y * 12), y * 12)),
      gainHorizon: horizons.map(y => A_patrimoineFinal(y * 12) - totalInjectedAt('A', y * 12)),
    },
    B: {
      ...scenarioMeta.B,
      sortieInitiale: B_apportCash,
      portefeuilleRestant: B_portefeuilleRestant,
      mensualite: B_mensualiteTotal,
      mensualiteCredit: B_mensualiteCredit,
      mensualiteAssurance: B_assuranceMoyenne,
      epargneNette: B_epargneNettePendantCredit,
      detteInitiale: B_principal,
      principal: B_principal,
      fraisHypotheque: B_hypotheque,
      patrimoineFinal: horizons.map(y => B_patrimoineFinal(y * 12)),
      detteRestante: horizons.map(y => B_detteRestante(y * 12)),
      liquidite: casaPoints.map(m => liquiditeAtMonth(m, 'B')),
      cashProjection: projectionMonths.map(m => ({ month: m, cash: liquiditeAtMonth(m, 'B') })),
      stress: stressFor('B'),   // v319 — T+6/12/18 plancher/plafond
      // v320 — Impact net / ROI / Gain par horizon
      totalInjected: horizons.map(y => totalInjectedAt('B', y * 12)),
      impactNet: horizons.map((y, i) => B_patrimoineFinal(y * 12) - baseline[i]),
      roiAnnualized: horizons.map(y => roiAnnualized(B_patrimoineFinal(y * 12), y * 12)),
      gainHorizon: horizons.map(y => B_patrimoineFinal(y * 12) - totalInjectedAt('B', y * 12)),
    },
    C: {
      ...scenarioMeta.C,
      sortieInitiale: C_sortie,
      portefeuillePropre: C_portefeuillePropre,
      portefeuilleTotal: C_portefeuilleTotal,
      marginDette: C_marginDette,
      mensualite: C_mensualite,
      epargneNette: C_epargneNette,
      detteInitiale: C_marginDette,
      patrimoineFinal: horizons.map(y => C_patrimoineFinal(y * 12)),
      detteRestante: horizons.map(_ => C_marginDette),    // margin non-amortie
      liquidite: casaPoints.map(m => liquiditeAtMonth(m, 'C')),
      ltvTimeline: [0, 12, 36, 60, 120, 180, 240, 300].map(m => ({
        month: m,
        ltv: C_ltvAtMonth(m),
      })),
      cashProjection: projectionMonths.map(m => ({ month: m, cash: liquiditeAtMonth(m, 'C') })),
      stress: stressFor('C'),   // v319 — T+6/12/18 plancher/plafond
      // v320 — Impact net / ROI / Gain par horizon
      totalInjected: horizons.map(y => totalInjectedAt('C', y * 12)),
      impactNet: horizons.map((y, i) => C_patrimoineFinal(y * 12) - baseline[i]),
      roiAnnualized: horizons.map(y => roiAnnualized(C_patrimoineFinal(y * 12), y * 12)),
      gainHorizon: horizons.map(y => C_patrimoineFinal(y * 12) - totalInjectedAt('C', y * 12)),
    },
    D: {
      ...scenarioMeta.D,
      sortieInitiale: D_apportCash,
      portefeuillePropre: D_portefeuillePropre,
      portefeuilleTotal: D_portefeuilleTotal,
      marginDette: D_marginDette,
      mensualiteCredit: D_mensualiteCredit,
      mensualiteMargin: D_mensualiteMargin,
      mensualite: D_mensualiteTotal,
      epargneNette: D_epargneNettePendantCredit,
      detteInitiale: B_principal + D_marginDette,
      patrimoineFinal: horizons.map(y => D_patrimoineFinal(y * 12)),
      detteRestante: horizons.map(y => B_detteRestante(y * 12) + D_marginDette),
      liquidite: casaPoints.map(m => liquiditeAtMonth(m, 'D')),
      cashProjection: projectionMonths.map(m => ({ month: m, cash: liquiditeAtMonth(m, 'D') })),
      stress: stressFor('D'),   // v319 — T+6/12/18 plancher/plafond
      // v320 — Impact net / ROI / Gain par horizon
      totalInjected: horizons.map(y => totalInjectedAt('D', y * 12)),
      impactNet: horizons.map((y, i) => D_patrimoineFinal(y * 12) - baseline[i]),
      roiAnnualized: horizons.map(y => roiAnnualized(D_patrimoineFinal(y * 12), y * 12)),
      gainHorizon: horizons.map(y => D_patrimoineFinal(y * 12) - totalInjectedAt('D', y * 12)),
    },
  };

  // ─── Logique de recommandation ──────────────────────────────────────
  const besoinCasa = inputs.besoinCasa;
  const hCasaIdx = casaPoints.indexOf(inputs.horizonCasa);
  const hCasaSafe = hCasaIdx >= 0 ? hCasaIdx : 1;

  let recommended = 'C';
  const warnings = [];
  const reasons = [];

  // v315 — Reco multi-projets (plus seulement Casa).
  // On agrège tous les projets actifs avec un mois cible ≤ 24 ("tendus") :
  //  - Casa si besoinCasa > 0 et horizonCasa ≤ 24
  //  - Proj2 si amount > 0 et month ≤ 24
  //  - Proj3 si amount > 0 et month ≤ 24
  // Si ≥1 projet est tendu, on recommande B (préserver liquidité).
  // Sinon si tous les projets sont ≥ 36 mois → C (double leverage OK).
  // Sinon C par défaut.
  const projetsTendus = [];
  if (besoinCasa > 0 && inputs.horizonCasa <= 24) {
    projetsTendus.push({ label: 'Casa', amount: besoinCasa, month: inputs.horizonCasa });
  }
  if (inputs.proj2Amount > 0 && (inputs.proj2Month || 18) <= 24) {
    projetsTendus.push({ label: inputs.proj2Label || 'Projet 2', amount: inputs.proj2Amount, month: inputs.proj2Month || 18 });
  }
  if (inputs.proj3Amount > 0 && (inputs.proj3Month || 36) <= 24) {
    projetsTendus.push({ label: inputs.proj3Label || 'Projet 3', amount: inputs.proj3Amount, month: inputs.proj3Month || 36 });
  }

  if (projetsTendus.length > 0) {
    recommended = 'B';
    const sumTendu = projetsTendus.reduce((s, p) => s + p.amount, 0);
    reasons.push(projetsTendus.length === 1
      ? projetsTendus[0].label + ' à T+' + projetsTendus[0].month + ' mois (' + (projetsTendus[0].amount / 1e6).toFixed(1) + ' MDH) → préserver la liquidité.'
      : projetsTendus.length + ' projets tendus ≤ 24 mois (' + (sumTendu / 1e6).toFixed(1) + ' MDH cumulés) → préserver la liquidité.');
    // Warnings par scénario si la liquidité T+24m ne couvre PAS le cumul des
    // projets tendus (pire cas : tous doivent être payés vers la même date).
    const hTendu = projetsTendus[0].month;  // on prend le plus proche
    const hIdx = casaPoints.indexOf(hTendu);
    const hIdxSafe = hIdx >= 0 ? hIdx : 1;
    ['A', 'B', 'C', 'D'].forEach(k => {
      if (scenarios[k].liquidite[hIdxSafe] < sumTendu * 0.95) {
        warnings.push({ scenario: k, msg: 'Liquidité ' + k + ' à T+' + hTendu + 'm = ' + (scenarios[k].liquidite[hIdxSafe] / 1e6).toFixed(2) + ' MDH < projets tendus cumulés ' + (sumTendu / 1e6).toFixed(1) + ' MDH.' });
      }
    });
  } else if (besoinCasa === 0 && !(inputs.proj2Amount > 0) && !(inputs.proj3Amount > 0)) {
    recommended = 'C';
    reasons.push('Aucun projet immo additionnel → maximiser le patrimoine final via margin IBKR (simple & efficace).');
    reasons.push('Les 4 scénarios convergent avec épargne mensuelle forte (' + inputs.epargneEUR + ' €/mois).');
  } else {
    // Projets présents mais tous ≥ 36 mois (= lointains)
    recommended = 'C';
    reasons.push('Projets lointains (≥ 36 mois) → tous les scénarios deviennent viables, choix selon préférence.');
  }

  if (inputs.marginCurrency === 'JPY') {
    warnings.push({ scenario: 'C', msg: 'Margin JPY : risque FX élevé. Historiquement le yen peut s\'apprécier de 20-30% sur courte période. Si appréciation, la dette en MAD gonfle proportionnellement.' });
  }

  // Faisabilité collatéral IBKR
  const collateralNeeded = inputs.patrimoineMAD * ltvTarget;
  const portfolioMinSafe = collateralNeeded / ltvTarget;   // = patrimoineMAD (trivial) sauf si LTV différent

  const summary = {
    patrimoineInitial: inputs.patrimoineMAD,
    prixAppart: prix,
    epargneMensuelleEUR: inputs.epargneEUR,
    epargneMensuelleMAD: epargneMAD,
    rendement: rendement,
    horizons,
    casaPoints,
    stressHorizons,   // v319 — [6,12,18] pour chart Stress Casa
    fraisCashMAD,
    marginCurrency: inputs.marginCurrency,
    marginRate,
    // v320 — Baseline "no apartment" par horizon (pour tableau comparatif)
    baseline,
  };

  // v310 — Pipeline multi-projets : Casa + jusqu'à 2 projets supplémentaires.
  // Chaque projet : { label, amountMAD, monthsTarget, color }.
  // Pour chaque scénario, calcul "feasible" = liquidité projetée ≥ besoin
  // au mois cible (avec marge sécurité 5%).
  const projets = [
    { label: 'Projet Casa', amountMAD: besoinCasa, monthsTarget: inputs.horizonCasa, color: '#ef4444' },
  ];
  if (inputs.proj2Amount > 0) {
    projets.push({ label: inputs.proj2Label || 'Projet 2', amountMAD: inputs.proj2Amount, monthsTarget: inputs.proj2Month || 18, color: '#d97706' });
  }
  if (inputs.proj3Amount > 0) {
    projets.push({ label: inputs.proj3Label || 'Projet 3', amountMAD: inputs.proj3Amount, monthsTarget: inputs.proj3Month || 36, color: '#a855f7' });
  }

  // Compute feasibility par scénario × projet
  // Pour chaque scénario, on cherche la liquidité au mois cible du projet
  const projetsCompat = ['A', 'B', 'C', 'D'].map(scKey => {
    const sc = scenarios[scKey];
    const projetsStatus = projets.map(p => {
      // Trouve le point projection le plus proche du mois cible
      const proj = sc.cashProjection.find(pt => pt.month >= p.monthsTarget) || sc.cashProjection[sc.cashProjection.length - 1];
      const liq = proj ? proj.cash : 0;
      const feasible = liq >= p.amountMAD * 0.95;
      const tight = liq >= p.amountMAD * 0.75 && !feasible;
      return {
        label: p.label,
        amountMAD: p.amountMAD,
        monthsTarget: p.monthsTarget,
        liquideAtTarget: liq,
        ratio: p.amountMAD > 0 ? liq / p.amountMAD : 0,
        feasible,
        tight,
        color: p.color,
      };
    });
    return { scenario: scKey, projets: projetsStatus };
  });

  return {
    scenarios,
    summary,
    projets,            // v310 — array of {label, amountMAD, monthsTarget, color}
    projetsCompat,     // v310 — feasibility per scenario × project
    recommendation: {
      best: recommended,
      reasons,
      warnings,
      bestLabel: scenarioMeta[recommended].label,
      bestColor: scenarioMeta[recommended].color,
    },
    inputs,   // echo back for UI
  };
}


// ════════════════════════════════════════════════════════════
// CASH-FLOW CONSOLIDÉ — v308
// ════════════════════════════════════════════════════════════
// Agrège revenus (MONTHLY_INCOMES) + dépenses (BUDGET_EXPENSES) + loyers
// nets (immoView cash-flow) + dividendes projetés (dividendAnalysis) en
// un bilan mensuel consolidé. Expose :
//   - incomeMonthly : total revenus (€/mois)
//   - expensesMonthly : total dépenses (€/mois)
//   - netSavings : épargne nette mensuelle (€/mois)
//   - savingsRate : taux d'épargne (% du net)
//   - emergencyFundRatio : cash dormant / dépenses mensuelles (en mois)
//   - runwayMonths : mois tenables à 0 revenu (cash + liquide / dépenses)
//   - incomeSources, expenseCategories : breakdowns pour UI
//
// Source pour loyers : state.immoView.properties[i].cashFlow.netMonthly
// (déjà calculé, évite duplication). Source pour dividendes : state
// .dividendAnalysis.totalProjectedDiv / 12 (projected net-of-WHT / 12).
//
// Currency : tout converti en EUR via toEUR(). Les dates MRE complexes
// (IR FR sur loyers, 0% UAE) ne sont pas modélisées ici — c'est brut.
export function computeCashFlow(state, portfolio, fx) {
  // ── Revenus ──
  const incomeSources = [];
  let incomeMonthly = 0;

  // 1. Revenus actifs (MONTHLY_INCOMES data)
  for (const inc of (MONTHLY_INCOMES || [])) {
    const monthlyNative = inc.amount / ({ monthly: 1, quarterly: 3, 'semi-annual': 6, yearly: 12 }[inc.freq] || 1); // v347 — gère quarterly/semi-annual (avant : seul yearly /12)
    const monthlyEUR = toEUR(monthlyNative, inc.currency, fx);
    incomeSources.push({
      label: inc.label,
      owner: inc.owner || 'amine',
      type: inc.type,
      native: monthlyNative,
      currency: inc.currency,
      monthlyEUR,
      note: inc.note,
    });
    incomeMonthly += monthlyEUR;
  }

  // 2. Loyers nets immo (depuis immoView)
  // v313 (BUG-056) : l'ancienne lecture `prop.cashFlow.netMonthly` ne
  // matchait aucun champ réel — on utilise `prop.cf` (cash-flow mensuel
  // net, déjà calculé = loyer - charges - prêt - assurance).
  if (state.immoView && state.immoView.properties) {
    for (const prop of state.immoView.properties) {
      // v599 — a conditional property (VEFA not delivered) has no rent, but its CURRENT flows are
      // paid (Villejuif: 51,29 €/mois of borrower insurance during the deferral). Skipping it whole
      // made this total differ from the budget and the immo view by that amount. Same rule as
      // immoView.totalCF: cfReel before delivery, cf after — never the post-delivery projection.
      const netMo = prop.conditional ? (prop.cfReel || 0) : prop.cf;
      if (netMo != null && Math.abs(netMo) > 1) {   // ignore near-zero
        incomeSources.push({
          label: (prop.conditional ? 'Flux réel ' : 'Loyer net ') + (prop.name || prop.loanKey),
          owner: (prop.owner || 'Amine').toLowerCase(),
          type: 'Loyer',
          native: netMo,
          currency: 'EUR',
          monthlyEUR: netMo,
          note: prop.conditional
            ? 'Bien non livré : seuls les flux payés aujourd\'hui (assurance emprunteur), aucun loyer futur.'
            : 'Cash-flow mensuel (loyer − charges − prêt − assurance).',
        });
        incomeMonthly += netMo;
      }
    }
  }

  // 3. Dividendes projetés (depuis dividendAnalysis, NET de WHT, lifted / 12)
  if (state.dividendAnalysis && state.dividendAnalysis.totalProjectedDiv > 0) {
    const divNetMonthly = (state.dividendAnalysis.totalProjectedDiv
      - (state.dividendAnalysis.totalProjectedWHT || 0)) / 12;
    if (divNetMonthly > 1) {
      incomeSources.push({
        label: 'Dividendes projetés (annualisés)',
        owner: 'couple',
        type: 'Dividende',
        native: divNetMonthly,
        currency: 'EUR',
        monthlyEUR: divNetMonthly,
        note: 'Total projeté annuel net de WHT ÷ 12, réparti sur l\'année.',
      });
      incomeMonthly += divNetMonthly;
    }
  }

  // ── Dépenses ──
  const expenseCategories = [];
  let expensesMonthly = 0;

  // Dépenses fixes (BUDGET_EXPENSES)
  // v524 — la fenêtre d'activité (`startDate` / `endDate`) était honorée par
  // `computeBudgetView` mais PAS ici : le loyer de Dubai, qui ne démarre qu'en novembre
  // 2026, était compté dès aujourd'hui. Deux totaux de dépenses fixes coexistaient sur
  // le site — 5 018 € dans le cash-flow contre 2 087 € dans le détail — et le taux
  // d'épargne comme l'autonomie en découlaient faux.
  const _moisCF = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); })();
  const _actifCF = (e) => !((e.startDate && _moisCF < e.startDate) || (e.endDate && _moisCF > e.endDate));
  for (const exp of (BUDGET_EXPENSES || [])) {
    if (!_actifCF(exp)) continue;
    const monthlyNative = exp.amount / ({ monthly: 1, quarterly: 3, 'semi-annual': 6, yearly: 12 }[exp.freq] || 1); // v347 — gère quarterly (Gaz) : avant compté ×3 (comme mensuel)
    const monthlyEUR = toEUR(monthlyNative, exp.currency, fx);
    expenseCategories.push({
      label: exp.label,
      type: exp.type,
      zone: exp.zone,
      monthlyEUR,
      currency: exp.currency,
      native: monthlyNative,
    });
    expensesMonthly += monthlyEUR;
  }

  // Mensualités prêts immo (déjà comptées dans cashFlow.netMonthly via charges,
  // donc ne pas re-compter ici — sinon double-count). On se limite à
  // BUDGET_EXPENSES qui n'inclut PAS les mensualités immo (par design).

  // ── KPIs dérivés ──
  // v599 — TWO notions, never one under the name « épargne » :
  //   surplus structurel = revenus − charges fixes recensées, AVANT dépenses variables (courses,
  //     loisirs, voyages ne sont pas suivis) : une marge théorique, pas une épargne constatée ;
  //   épargne déclarée   = ce qui est réellement mis de côté chaque mois (DECLARED_MONTHLY_SAVINGS_EUR),
  //     la base de toutes les projections.
  // Les écrans affichaient 1 % (0,746 arrondi sans ×100), 39,4 % et 74,6 % sous le même nom.
  const netSavings = incomeMonthly - expensesMonthly;
  const rueilCourant = state.immoView?.properties.find(p => p.loanKey === 'rueil');
  const rueilProjete = fluxLmnpMensuel(state.immoView?.lmnpRueil, new Date().getFullYear());
  const ajustementLmnp = rueilCourant && rueilProjete != null ? rueilProjete - rueilCourant.cf : 0;
  const savingsRate = incomeMonthly > 0 ? netSavings / incomeMonthly : 0;
  const epargneDeclaree = DECLARED_MONTHLY_SAVINGS_EUR || 0;
  const tauxEpargneDeclaree = incomeMonthly > 0 ? epargneDeclaree / incomeMonthly : 0;

  // Emergency fund : dormant cash (Cash dormant de cashView) / dépenses mensuelles
  const cashDormant = state.cashView && state.cashView.totalNonYielding
    ? state.cashView.totalNonYielding : 0;
  const emergencyFundRatio = expensesMonthly > 0
    ? cashDormant / expensesMonthly : 0;

  // Runway : cash total + financialMobilisable / dépenses mensuelles
  const liquid = (state.couple?.financialMobilisable || 0);
  const runwayMonths = expensesMonthly > 0 ? liquid / expensesMonthly : 0;

  return {
    incomeMonthly,
    expensesMonthly,
    netSavings,
    savingsRate,
    surplusStructurel: netSavings,          // alias explicite de netSavings
    ajustementLmnp, surplusScenarioLmnp: netSavings + ajustementLmnp,
    tauxSurplusStructurel: savingsRate,     // fraction (0,746), jamais un pourcentage
    epargneDeclaree,
    tauxEpargneDeclaree,                    // fraction
    emergencyFundRatio,
    runwayMonths,
    incomeSources,
    expenseCategories,
    cashDormant,
    liquid,
  };
}

// ════════════════════════════════════════════════════════════
// ALERTES PROACTIVES — v309
// ════════════════════════════════════════════════════════════
// Parcourt le state et génère une liste d'alertes actionnables.
// Chaque alerte : { severity, title, msg, action?, view? }
//   severity : 'red' (critique) | 'yellow' (warning) | 'green' (opportunité)
//   action   : texte du bouton suggéré
//   view     : vue à ouvrir pour agir
//
// Règles :
//   1. Créances en retard (dueDate < aujourd'hui, status != recouvré)
//   2. Dividendes avec ex-date ≤ 15j + WHT > 0 → reminder
//   3. Cash dormant > 6 mois de dépenses → opportunité yield
//   4. Taux d'endettement > 40% (CRD / NW) → warning
//   5. Emergency fund < 3 mois → risque liquidité
//   6. Position IBKR ≥ +30% P&L → rebalancing opportunity
// The only severities the alert renderer knows (render.js imports this list). Any other value is
// silently dropped on screen — tests/creances-sap.test.js checks every alert against it.
export const SEVERITES_ALERTE = ['red', 'yellow', 'green'];

export function computeAlerts(state) {
  const alerts = [];
  const today = new Date();
  const daysDiff = (d) => Math.ceil((d - today) / (1000 * 60 * 60 * 24));

  // ── 1. Créances en retard ──
  if (state.creancesView && state.creancesView.activeItems) {
    for (const c of state.creancesView.activeItems) {
      // ── Positions courantes de facturation : pas d'échéance, et c'est normal ──
      // Elles étaient traitées comme des créances à qui il MANQUE une échéance, avec une
      // consigne (« renseigner dueDate ») impossible à suivre : un solde courant n'a pas de
      // date d'exigibilité. On les énonce simplement, dans le sens que le contrat déclare.
      if (c.positionCourante) {
        alerts.push({
          severity: 'green',
          owner: c.owner || 'Amine',
          title: 'Position de facturation : ' + (c.counterparty || c.label),
          msg: (c.counterparty || c.label) + ' doit '
            + Math.round(c.amountEUR || 0).toLocaleString('fr-FR') + ' € à Amine ('
            + Math.round(c.amount).toLocaleString('fr-FR') + ' ' + (c.currency || 'MAD')
            + '). Solde courant, sans date d’exigibilité — ce n’est pas un retard.',
          action: 'Voir créances',
          view: 'creances',
        });
        continue;
      }
      if (!c.dueDate) {
        // Une créance sans échéance échappait à la règle « en retard » avec un simple
        // avertissement en console — invisible pour qui lit le site. Le silence est le
        // pire des deux mondes : la surveillance est désactivée ET personne ne le sait.
        // On produit donc une alerte à part entière, qui dit exactement ce qui manque.
        // v524 — la version précédente produisait `severity: 'amber'` et `detail`, alors
        // que le rendu ne connaît que red/yellow/green et lit `msg` : l'alerte était
        // filtrée EN SILENCE. Le compteur en annonçait 8, six s'affichaient. Une alerte
        // destinée à rendre un silence visible était elle-même invisible.
        alerts.push({
          severity: 'yellow',
          owner: c.owner || 'Amine',
          title: 'Échéance non renseignée : ' + (c.counterparty || c.label || c.id),
          msg: 'Créance de ' + Math.round(c.amountEUR || 0).toLocaleString('fr-FR')
            + ' € sans date d’échéance : aucun retard ne peut être calculé, elle n’est pas '
            + 'surveillée. Renseigner `dueDate` à la source pour l’activer.',
          action: 'Voir créances',
          view: 'creances',
        });
        continue;
      }
      // Contractual payer (SAP & Tax): not late before its expected payment date (forecast only).
      // Past that date with no recorded payment, it is flagged — the asset stays in the NW.
      if (c.contractuel) {
        if (c.status !== 'recouvré' && c.expectedPaymentDate && new Date(c.expectedPaymentDate + 'T00:00:00') < new Date()) {
          // v599 — was 'orange', which the renderer (red/yellow/green only) dropped in silence: the
          // alert for an overdue SAP invoice never showed. Same trap as the v524 'amber'.
          alerts.push({
            severity: 'yellow', owner: c.owner || 'Amine',
            title: 'Encaissement attendu non constaté : ' + (c.label || c.id),
            msg: 'Paiement attendu vers le ' + c.expectedPaymentDate.split('-').reverse().join('/')
              + ', aucun crédit enregistré. La facture reste comptée au patrimoine jusqu’au paiement constaté.',
            action: 'Voir créances', view: 'creances',
          });
        }
        continue;
      }
      const due = new Date(c.dueDate + 'T00:00:00');
      const overdue = -daysDiff(due);
      if (overdue > 0 && overdue < 9000) {  // filter sentinel dates
        alerts.push({
          severity: 'red',
          owner: c.owner || 'Amine',  // v480 (audit BI) — badge par personne sur la vue couple
          title: 'Créance en retard : ' + (c.counterparty || c.label || c.id),
          msg: 'Échéance du ' + c.dueDate + ' dépassée de ' + overdue + ' jour' + (overdue > 1 ? 's' : '') + '. Montant : ' + Math.round(c.amount).toLocaleString('fr-FR') + ' ' + (c.currency || 'EUR') + '.',
          action: 'Voir créances',
          view: 'creances',
        });
      }
    }
  }

  // ── 2. Dividendes proches ex-date + WHT significatif ──
  if (state.dividendAnalysis && state.dividendAnalysis.positions) {
    for (const p of state.dividendAnalysis.positions) {
      if (!p.nextExDate || p.daysUntilEx == null) continue;
      if (p.daysUntilEx > 0 && p.daysUntilEx <= 15 && p.projectedWHT > 30 && p.recommendation === 'switch') {
        alerts.push({
          severity: 'yellow',
          title: 'Ex-dividende ' + (p.label || p.ticker) + ' dans ' + p.daysUntilEx + 'j',
          msg: 'WHT projetée ' + Math.round(p.projectedWHT) + '€ sur ' + Math.round(p.projectedDivEUR) + '€ brut. Recommandation SWITCHER vers ETF capitalisant pour éviter la retenue.',
          action: 'Voir calendrier WHT',
          view: 'actions',
        });
      }
    }
  }

  // ── 3. Cash dormant excessif ──
  if (state.cashView && state.couple && state.couple.financialMobilisable) {
    const dormant = state.cashView.totalNonYielding || 0;
    const cashFlow = computeCashFlowQuick(state);
    if (cashFlow && cashFlow.expensesMonthly > 0) {
      const monthsOfDormant = dormant / cashFlow.expensesMonthly;
      if (monthsOfDormant > 12) {
        alerts.push({
          severity: 'green',
          title: 'Opportunité : cash dormant ' + Math.round(dormant / 1000) + 'k € (' + monthsOfDormant.toFixed(0) + ' mois de dépenses)',
          msg: 'Manque à gagner annuel à 5% : ~' + Math.round(dormant * 0.05).toLocaleString('fr-FR') + ' €. Envisager Wio Save 6% ou IBKR placement court-terme.',
          action: 'Voir Cash',
          view: 'cash',
        });
      }
    }
  }

  // ── 4. Emergency fund < 3 mois ──
  const quickCF = computeCashFlowQuick(state);
  if (quickCF && quickCF.expensesMonthly > 0 && quickCF.emergencyFundRatio < 3) {
    alerts.push({
      severity: 'red',
      title: 'Emergency fund insuffisant : ' + quickCF.emergencyFundRatio.toFixed(1) + ' mois',
      msg: 'Cash dormant couvre seulement ' + quickCF.emergencyFundRatio.toFixed(1) + ' mois de dépenses (' + Math.round(quickCF.expensesMonthly).toLocaleString('fr-FR') + ' € / mois). Recommandé : ≥ 3-6 mois.',
      action: 'Voir Cash',
      view: 'cash',
    });
  }

  // ── 5. Positions IBKR avec P&L latent extrême (±) ──
  // v313 (BUG-058) : 3 noms de champs incorrects corrigés :
  //   - state.actionsView.positions → state.actionsView.ibkrPositions
  //   - pos.platform (absent) → drop le filtre (tout est IBKR ici)
  //   - pos.costBasisEUR → pos.costEUR_hist (cost basis historique EUR)
  // v317 (C1) : ajout règle symétrique pour pertes ≥ 20 % — une position
  // qui a perdu 20 % ou plus mérite autant d'attention qu'un gain de 30 %
  // (signal pour examiner thèse d'investissement ou stop-loss).
  if (state.actionsView && Array.isArray(state.actionsView.ibkrPositions)) {
    for (const pos of state.actionsView.ibkrPositions) {
      if (!pos.valEUR || !pos.costEUR_hist || pos.costEUR_hist <= 0) continue;
      const plPct = (pos.valEUR - pos.costEUR_hist) / pos.costEUR_hist;
      const plEUR = pos.valEUR - pos.costEUR_hist;
      const label = pos.label || pos.ticker;
      // Gains significatifs (ancien comportement)
      if (plPct > 0.30 && pos.valEUR > 5000) {
        alerts.push({
          severity: 'green',
          title: 'P&L ' + label + ' : +' + (plPct * 100).toFixed(0) + '%',
          msg: 'Position à ' + Math.round(pos.valEUR).toLocaleString('fr-FR') + ' €, +' + Math.round(plEUR).toLocaleString('fr-FR') + ' € latent. Considérer prise de bénéfices ou rebalancing.',
          action: 'Voir Actions',
          view: 'actions',
        });
      }
      // v317 (C1) — Pertes significatives (nouveau) :
      // seuil 20 % pour permettre de capturer les drawdowns sévères avant
      // qu'ils ne deviennent des "stuck positions". Filtre position > 3K€
      // pour éviter le bruit sur les mini-positions.
      else if (plPct < -0.20 && pos.valEUR > 3000) {
        alerts.push({
          severity: 'yellow',
          title: 'Position ' + label + ' : ' + (plPct * 100).toFixed(0) + '%',
          msg: 'Moins-value latente ' + Math.round(-plEUR).toLocaleString('fr-FR') + ' € (valeur ' + Math.round(pos.valEUR).toLocaleString('fr-FR') + ' €). Revérifier thèse d\'investissement ou envisager stop-loss.',
          action: 'Voir Actions',
          view: 'actions',
        });
      }
    }
  }

  // ── 6. Fraîcheur des données (v317 / C2) ──
  // DATA_LAST_UPDATE (data.js) est la date de dernière mise à jour MANUELLE
  // des soldes bancaires, des trades IBKR, des créances, etc. Les prix des
  // actions sont actualisés via Yahoo API en temps réel, mais les cash
  // balances et les positions non-IBKR restent statiques.
  // Si > 45 jours → warn ; > 90 jours → critique.
  if (state._dataLastUpdate) {
    const parts = state._dataLastUpdate.split('/');
    if (parts.length === 3) {
      const d = new Date(parseInt(parts[2]), parseInt(parts[1]) - 1, parseInt(parts[0]));
      const ageDays = Math.floor((today - d) / (1000 * 60 * 60 * 24));
      if (ageDays > 90) {
        alerts.push({
          severity: 'red',
          title: 'Données hors-API stales depuis ' + ageDays + ' jours',
          msg: 'Dernière mise à jour manuelle le ' + state._dataLastUpdate + '. Soldes bancaires, créances, facturation risquent d\'être désynchronisés. Mettre à jour data.js (soldes UAE/EUR/Morocco) ou via bridge facturation.',
          action: null, view: null,
        });
      } else if (ageDays > 45) {
        alerts.push({
          severity: 'yellow',
          title: 'Données hors-API vieilles de ' + ageDays + ' jours',
          msg: 'Dernière mise à jour manuelle le ' + state._dataLastUpdate + '. Prévoir un refresh mensuel des soldes (Mashreq, Wio, Attijari, Revolut).',
          action: null, view: null,
        });
      }
    }
  }


  return alerts;
}

// Helper léger pour computeAlerts (évite appel récursif coûteux)
function computeCashFlowQuick(state) {
  try {
    const fx = state._fx;
    if (!fx) return null;
    return computeCashFlow(state, null, fx);
  } catch (e) { return null; }
}

// ════════════════════════════════════════════════════════════
// PLAN LONG-TERME + FISCALITÉ MRE — v311 + v312
// ════════════════════════════════════════════════════════════
//
// v312 — computeObjectifs : pour chaque objectif, calcule status (on-track,
// at-risk, derrière) basé sur projection NW × (1+r)^n + épargne mensuelle.
//
// v311 — computeFiscalite : agrège IR FR sur loyers Vitry (régime selon
// montant), PV immo si vente Vitry (avec abattement durée), calendrier
// déclaratif annuel, coût rapatriement vers FR.

/**
 * v312 — Liste des objectifs patrimoniaux (data-driven, simple à étendre).
 * Pour chaque objectif :
 *   - label   : description
 *   - target  : montant cible EUR
 *   - dateTarget : 'YYYY-MM' string
 *   - basis   : quoi compter (couple-NW | amine-NW | mobilisable | custom)
 */
const DEFAULT_OBJECTIFS = [
  { label: '1M€ patrimoine couple',     target: 1_000_000, dateTarget: '2028-04', basis: 'couple-NW' },
  { label: 'Appart parents Maroc',      target: 250_000,   dateTarget: '2027-06', basis: 'mobilisable-amine' },
  { label: 'Studio Casa (apport)',      target: 400_000,   dateTarget: '2029-01', basis: 'mobilisable-amine' },
  { label: 'Retraite couple confortable', target: 3_000_000, dateTarget: '2055-01', basis: 'couple-NW' },
];

export function computeObjectifs(state, opts) {
  const today = new Date();
  const monthlySavingsEUR = (opts && opts.monthlySavingsEUR != null) ? opts.monthlySavingsEUR : DECLARED_MONTHLY_SAVINGS_EUR;
  const annualReturn = (opts && opts.annualReturn != null) ? opts.annualReturn
    : PROJECTION_HYPOTHESES.rendements[(opts && opts.scenario) || 'p50'];
  const inflationRate = (opts && opts.inflationRate != null) ? opts.inflationRate : INFLATION_RATE;
  // v347 — BUG-049 propagé : racine géométrique pour que le taux annuel affiché soit réalisé.
  // annualReturn/12 traitait le taux comme un APR nominal → (1+r/12)^12 − 1 > annualReturn
  // (ex : 6% → 6,17% effectif) → projections gonflées de ~4% sur horizons longs. Les simulateurs
  // utilisent déjà cette racine (v297) ; on aligne objectifs/sensibilité.
  const r = Math.pow(1 + annualReturn, 1 / 12) - 1;

  const listeObj = (opts && opts.objectifs ? opts.objectifs : DEFAULT_OBJECTIFS);

  // ── UN SEUL MOTEUR DE PROJECTION ──────────────────────────────────────────────────────────
  // Cette fonction faisait croître l'INTÉGRALITÉ du patrimoine à 6 %/an — cash, véhicules,
  // créances et immobilier compris — puis ajoutait 8 000 €/mois indéfiniment. `projectNW`, lui,
  // ne fait croître que la poche ACTIONS, arrête les contributions après 36 mois, et modélise
  // l'immobilier bien par bien (amortissement, frais de sortie, VEFA). Deux réponses
  // différentes à la même question sur la même page.
  // Les bases patrimoniales lisent désormais `projectNW`, donc Plan, Historique et le graphe
  // de projection racontent la même trajectoire par construction.
  const moisMax = listeObj.reduce((mx, o) => {
    const t = new Date(o.dateTarget + '-01T00:00:00');
    return Math.max(mx, (t.getFullYear() - today.getFullYear()) * 12 + (t.getMonth() - today.getMonth()));
  }, 12);
  const scenario = (opts && opts.scenario) || 'p50';
  let proj = null;
  try { proj = projectNW(state, { horizonMois: Math.min(600, moisMax + 2), contributionMensuelle: monthlySavingsEUR,
    rendements: { ...PROJECTION_HYPOTHESES.rendements, [scenario]: annualReturn } }); } catch (e) { proj = null; }
  const serie = (base) => {
    if (!proj) return null;
    if (base === 'couple-NW') return proj.couple && proj.couple[scenario];
    if (base === 'amine-NW') return proj.amine && proj.amine[scenario];
    return null;   // `mobilisable-amine` n'est pas une série de projectNW : repli analytique
  };

  // ── OBJECTIFS SÉQUENTIELS ─────────────────────────────────────────────────────────────────
  // Chaque objectif était évalué depuis le MÊME capital de départ, indépendamment des autres :
  // « appart parents » (250 K€ en 2027) et « studio Casa » (400 K€ en 2029) pouvaient être verts
  // tous les deux, alors que le premier achat consomme le capital du second. On traite donc les
  // objectifs dans l'ORDRE des échéances, et un objectif atteint prélève sa cible sur le capital
  // disponible pour les suivants — la ponction capitalisant elle aussi jusqu'à l'échéance suivante.
  const ordre = listeObj.map((o, i) => ({ o, i })).sort((a, b) =>
    a.o.dateTarget.localeCompare(b.o.dateTarget) || a.i - b.i);
  const ponctions = [];   // { mois, montant } des achats déjà engagés

  const resultats = new Array(listeObj.length);
  for (const { o: obj, i: idxOrigine } of ordre) {
    let currentValue = 0;
    if (obj.basis === 'couple-NW') currentValue = state?.couple?.nw || 0;
    else if (obj.basis === 'amine-NW') currentValue = state?.amine?.nw || 0;
    else if (obj.basis === 'mobilisable-amine') currentValue = state?.amine?.financialMobilisable || 0;
    else currentValue = obj.currentValue || 0;

    // Months until target date
    const tgt = new Date(obj.dateTarget + '-01T00:00:00');
    const monthsToTarget = Math.max(1, (tgt.getFullYear() - today.getFullYear()) * 12 + (tgt.getMonth() - today.getMonth()));
    const factor = Math.pow(1 + r, monthsToTarget);

    // Valeur projetée : série du moteur quand elle existe, sinon repli analytique (poche
    // mobilisable, qui n'est pas une sortie de projectNW).
    const s2 = serie(obj.basis);
    let projectedValue;
    if (s2 && s2.length > monthsToTarget && s2[monthsToTarget] != null) {
      projectedValue = s2[monthsToTarget];
    } else {
      projectedValue = r === 0
        ? currentValue + monthlySavingsEUR * monthsToTarget
        : currentValue * factor + monthlySavingsEUR * (factor - 1) / r;
    }

    // Retrait des achats déjà engagés, capitalisés jusqu'à cette échéance — mais UNIQUEMENT
    // sur les poches LIQUIDES et de même nature. Un achat immobilier convertit du capital
    // mobilisable en actif : il vide la poche liquide, il ne réduit pas le patrimoine net.
    // Le déduire d'une base « NW » ferait disparaître la valeur du bien acheté.
    const baseLiquide = obj.basis === 'mobilisable-amine';
    const dejaEngage = !baseLiquide ? 0 : ponctions
      .filter((p2) => p2.basis === obj.basis)
      .reduce((acc, p2) => acc + p2.montant * Math.pow(1 + r, Math.max(0, monthsToTarget - p2.mois)), 0);
    projectedValue -= dejaEngage;

    // v316 — Pour horizons longs (>10 ans), la cible nominale cache l'érosion
    // inflation. On expose aussi la cible en pouvoir d'achat 2026 :
    //   targetReal2026 = target / (1+i)^n
    // où i = taux inflation annuel, n = années jusqu'à la cible.
    // Exemple : 3 M€ en 2055 avec i=3% = 1.24 M€ réels 2026 (2.43× déflaté).
    const yearsToTarget = monthsToTarget / 12;
    const inflationFactor = Math.pow(1 + inflationRate, yearsToTarget);
    const targetReal2026 = obj.target / inflationFactor;
    const projectedReal2026 = projectedValue / inflationFactor;
    const isLongHorizon = yearsToTarget >= 10;

    // Status — toujours basé sur le nominal (ce qui compte pour la cible affichée)
    const ratio = obj.target > 0 ? projectedValue / obj.target : 0;
    // v322 — statusColor tiré de DESIGN_TOKENS pour uniformité cross-app
    // (alertes, objectifs, budget partagent la même sémantique success/warning/danger).
    let status, statusLabel, statusColor;
    if (ratio >= 1.0) { status = 'on-track'; statusLabel = 'On-track'; statusColor = DESIGN_TOKENS.success; }
    else if (ratio >= 0.85) { status = 'at-risk'; statusLabel = 'Tendu'; statusColor = DESIGN_TOKENS.warning; }
    else { status = 'behind'; statusLabel = 'En retard'; statusColor = DESIGN_TOKENS.danger; }

    // Required monthly to reach target if currently behind (solve for additional savings needed)
    // v317 (C5) — Si r = 0, solve: target = current + (savings + extra) × n
    //   → extra = (target − current) / n − savings
    // Effort supplémentaire calculé sur l'ÉCART RÉEL (donc après retrait des achats déjà
    // engagés), et non en repartant du capital de départ comme si rien n'avait été dépensé.
    const manque = obj.target - projectedValue;
    const requiredMonthly = ratio < 1
      ? (r === 0 ? manque / monthsToTarget : (manque * r) / (factor - 1))
      : 0;

    // Objectif atteint : l'achat prélève sa cible sur le capital disponible pour les suivants.
    if (ratio >= 1) ponctions.push({ mois: monthsToTarget, montant: obj.target, basis: obj.basis });

    resultats[idxOrigine] = {
      ...obj,
      currentValue,
      projectedValue,
      ratio,
      monthsToTarget,
      yearsToTarget,
      inflationFactor,
      targetReal2026,
      projectedReal2026,
      isLongHorizon,
      status,
      statusLabel,
      statusColor,
      gap: obj.target - projectedValue,
      requiredAdditionalMonthly: Math.max(0, requiredMonthly),
      // Traçabilité : ce que les achats antérieurs ont retiré, et d'où vient la projection.
      dejaEngage,
      sourceProjection: (serie(obj.basis) ? 'projectNW/' + scenario : 'analytique'),
    };
  }
  return resultats;
}

/**
 * v312 — Sensibilité : pour un objectif donné, varier rendement et épargne
 * et voir l'impact sur l'atteinte.
 *
 * v316 — variations centrées sur la base réelle passée en opts :
 *   - baseRendement : rendement de référence (défaut 0.06)
 *   - baseSavings   : épargne mensuelle de référence (défaut 8000)
 * Les variations sont [base−2%, base, base+2%] pour rendement et
 * [base×0.8, base, base×1.2] pour épargne, arrondies pour l'affichage.
 *
 * Returns matrix : rows = rendement variations, cols = savings variations.
 */
export function computeSensibilite(state, baseObjectif, opts) {
  const today = new Date();
  const couple = state?.couple?.nw || 0;
  const target = (baseObjectif && baseObjectif.target) || 1_000_000;
  const dateTarget = (baseObjectif && baseObjectif.dateTarget) || '2028-04';
  const tgt = new Date(dateTarget + '-01T00:00:00');
  const monthsToTarget = Math.max(1, (tgt.getFullYear() - today.getFullYear()) * 12 + (tgt.getMonth() - today.getMonth()));

  const baseRendement = (opts && opts.baseRendement != null) ? opts.baseRendement : PROJECTION_HYPOTHESES.rendements.p50;
  const baseSavings = (opts && opts.baseSavings != null) ? opts.baseSavings : DECLARED_MONTHLY_SAVINGS_EUR;

  // Variations centrées sur la base : ±2 points de rendement, ±20 % d'épargne
  const rendementVariations = [
    Math.max(0, baseRendement - 0.02),
    baseRendement,
    baseRendement + 0.02,
  ];
  const savingsVariations = [
    Math.max(0, Math.round(baseSavings * 0.8 / 100) * 100),
    Math.round(baseSavings),
    Math.round(baseSavings * 1.2 / 100) * 100,
  ];

  const matrix = rendementVariations.map(rAnnual => {
    const r = Math.pow(1 + rAnnual, 1 / 12) - 1; // v347 — BUG-049 : racine géométrique (cohérent avec computeObjectifs + simulateurs)
    const factor = Math.pow(1 + r, monthsToTarget);
    return {
      rendement: rAnnual,
      cells: savingsVariations.map(sav => {
        // v317 (C5) — Guard div-by-zero si r = 0
        const analytique = r === 0
          ? couple + sav * monthsToTarget
          : couple * factor + sav * (factor - 1) / r;
        // Même moteur que les objectifs : ne pas capitaliser tout le patrimoine
        // comme des actions en perdant les flux LMNP et les frais de sortie.
        const projected = state?.immoView && state?.views && monthsToTarget <= 600
          ? projectNW(state, { horizonMois: monthsToTarget, contributionMensuelle: sav,
            rendements: { p50: rAnnual } }).couple.p50[monthsToTarget]
          : analytique;
        return {
          savings: sav,
          projected,
          ratio: target > 0 ? projected / target : 0,
          delta: projected - target,
        };
      }),
    };
  });

  return { target, dateTarget, monthsToTarget, matrix, baseRendement, baseSavings, savingsVariations, rendementVariations };
}

/**
 * v311 — Fiscalité MRE consolidée.
 * Calcule :
 *   - IR FR sur loyer Vitry (régime micro-foncier ou réel selon montant)
 *   - Plus-value latente Vitry si vente aujourd'hui (avec abattement durée)
 *   - Calendrier déclaratif (FR formulaire 2042/2044, MA, UAE)
 *   - Coût rapatriement EUR vers FR (estimation FX spread + wire)
 */
/**
 * v447 — Scénario taux → prix immobilier (demande Amine, analyse du 9 août 2026).
 * Canal de solvabilité : à mensualité constante, +1 pt de taux ≈ −8,5 % de capacité
 * d'emprunt (20-25 ans). Transmission aux prix observée sur 2022-2024 en zone tendue :
 * ~60-70 % du choc de solvabilité (le reste passe par les volumes et les délais).
 * On retient une élasticité prix de ±5,5 %/pt — hypothèse explicite, pas une prévision.
 * Les CRD étant fixes, tout le choc de valeur passe dans l'équité (levier).
 */
export function computeScenarioTauxImmo(state) {
  const iv = state.immoView;
  if (!iv || !iv.properties) return null;
  const props = iv.properties;
  // valeur de marché : deliveredValue pour un VEFA (la valeur portée est un coût engagé)
  const valMarche = props.reduce((s, p) => s + (p.deliveredValue || p.value || 0), 0);
  const equite = props.reduce((s, p) => s + ((p.deliveredValue || p.value || 0) - (p.crd || 0)), 0);
  const ELASTICITE = 0.055;
  const scenario = (dTaux) => {
    const dPrix = -dTaux * ELASTICITE;
    return {
      dTaux,
      dPrix,
      dSolvabilite: -dTaux * 0.085,
      dValeur: Math.round(valMarche * dPrix),
      valeurProjetee: Math.round(valMarche * (1 + dPrix)),
      dEquitePct: equite > 0 ? (valMarche * dPrix) / equite * 100 : null,
    };
  };
  return { valMarche: Math.round(valMarche), equite: Math.round(equite), elasticite: ELASTICITE,
           scenarios: [scenario(-1), scenario(-0.5), scenario(0.5), scenario(1)] };
}

export function computeFiscaliteMRE(state) {
  const result = {
    loyerVitry: null,
    pvVitry: null,
    calendrier: null,
    rapatriement: null,
  };

  // ── IR FR sur loyer Vitry ──
  // Trouve le bien Vitry dans immoView
  // v313 (BUG-057) : l'ancienne lecture `vitry.cashFlow.*` ne matchait aucun
  // champ réel. On utilise les champs exposés par buildProperty() :
  //   - loyerDeclareAnnuel : loyer annuel brut déclaré (fiscal)
  //   - deductibleChargesAnnuel : charges déductibles annuelles (TF, copro, PNO, assurance)
  //   - loanInterestAnnuel : intérêts d'emprunt annuels
  // v313 (BUG-059) : IR calculé en barème progressif (20% < 28K, 30% au-delà),
  // plus en taux flat.
  const vitry = state?.immoView?.properties?.find(p => p.loanKey === 'vitry');
  if (vitry) {
    // Correctif 29/08/2026 (audit) — le `||` traitait un 0 LÉGITIME comme « champ absent » :
    // tant que le bail n'a pas pris effet, loyerDeclareAnnuel vaut délibérément 0 (v458), et le
    // repli basculait l'assiette sur totalRevenue, qui agrège d'autres flux.
    // Cette page imposait donc un revenu que la fiche du bien déclare explicitement à zéro —
    // 3 365 €/an affichés contre 0 € sur la vue Immobilier, pour le même bien le même jour.
    // Règle d'or n°6 du projet : `!= null`, jamais `||`. Le repli ne porte plus que sur le
    // loyer hors charges CONTRACTUEL, jamais sur un autre encaissement.
    const loyerAnnuel = vitry.loyerDeclareAnnuel != null
      ? vitry.loyerDeclareAnnuel
      : (vitry.loyerHCContractuel != null ? vitry.loyerHCContractuel : (vitry.loyerHC || 0)) * 12;
    const chargesAnnuelles = vitry.deductibleChargesAnnuel || 0;
    const interetsAnnuels = vitry.loanInterestAnnuel || 0;

    // v347 — Respecter le régime DÉCLARÉ (data.js FISCAL_REGIMES via buildProperty), au lieu de
    // re-forcer micro-foncier sur loyer<15K. Vitry est en réel-foncier (option MRE avantageuse :
    // les intérêts déductibles écrasent la base imposable). Avant : micro forcé → 1 875€/an affiché
    // ici vs 165€/an en vue Immo pour LE MÊME bien (×11). Deux chiffres contradictoires dans l'app.
    const declaredRegime = vitry.fiscalite?.regime || (loyerAnnuel < 15000 ? 'micro-foncier' : 'reel-foncier');
    const regimeMicro = declaredRegime === 'micro-foncier';
    let revenuImposable;
    if (regimeMicro) {
      revenuImposable = loyerAnnuel * (1 - 0.30);   // abattement 30%
    } else {
      revenuImposable = loyerAnnuel - chargesAnnuelles - interetsAnnuels; // réel : déduction charges + intérêts
    }
    revenuImposable = Math.max(0, revenuImposable);

    // Barème IR France MRE 2026 (non-résident) : minimum 20% jusqu'à 28 797€,
    // 30% au-delà — APPLIQUÉ EN MARGINAL (pas en flat sur toute la base).
    const SEUIL = 28797;
    const ir = revenuImposable <= SEUIL
      ? revenuImposable * 0.20
      : SEUIL * 0.20 + (revenuImposable - SEUIL) * 0.30;
    const tauxIREffectif = revenuImposable > 0 ? ir / revenuImposable : 0;
    // PS (CSG-CRDS) — depuis 2018, MRE CEE/EEE exonéré, hors EEE 17.2%
    // UAE n'est pas EEE, donc PS dûs à 17.2%
    const ps = revenuImposable * 0.172;
    const totalImpotLoyer = ir + ps;

    result.loyerVitry = {
      loyerAnnuel,
      chargesAnnuelles,
      interetsAnnuels,
      regime: declaredRegime,   // v347 — régime réel affiché (plus « micro » forcé)
      regimeMicro,
      revenuImposable,
      tauxIR: tauxIREffectif,   // taux effectif (moyen), pour affichage
      ir,
      ps,
      total: totalImpotLoyer,
      // v347 — net cash après impôt = loyer − charges − intérêts − impôt (l'ancien oubliait les intérêts → ×8 trop haut)
      netApresImpot: loyerAnnuel - chargesAnnuelles - interetsAnnuels - totalImpotLoyer,
    };
  }

  // ── PV immo Vitry si vente aujourd'hui ──
  // v474 (BUG-092) — UNIFIÉ sur computeExitCosts (même moteur que la fiche Vitry) :
  // assiette fiscale = prix de cession − prix d'acquisition majoré du forfait frais
  // 7,5 % (art. 150 VB), doctrine vente directe sans agence, abattements par barème
  // EXIT_COSTS. L'ancienne formule locale déduisait en plus 5 % de frais d'agence
  // hypothétiques et portait des fallbacks hardcodés (280000 / 300000 / purchaseDate
  // '2019-12-15' — la date de Rueil) : la même vente affichait +7 641 € sur la fiche
  // et −7 522 € ici. La vente via agence reste disponible comme VARIANTE étiquetée
  // (frais de cession déductibles du prix de cession, art. 150 VA).
  if (vitry && vitry.exitCosts && vitry.exitCosts.pvBrute != null) {
    const ecV = vitry.exitCosts;
    const purchaseDate = vitry.propertyMeta && vitry.propertyMeta.purchaseDate;
    const yearsHeld = purchaseDate
      ? (new Date() - new Date(purchaseDate + '-01T00:00:00')) / (365.25 * 86400000)
      : ecV.holdingYears;
    const fraisAgence = ecV.salePrice * (EXIT_COSTS.agencyFeePct || 0.04);
    const pvBruteAgence = ecV.pvBrute - fraisAgence;
    const totalAgence = pvBruteAgence > 0
      ? Math.round(pvBruteAgence * (1 - ecV.abattementIR) * EXIT_COSTS.irRate
        + pvBruteAgence * (1 - ecV.abattementPS) * EXIT_COSTS.psRate)
      : 0;
    result.pvVitry = {
      purchasePrice: ecV.purchasePrice,
      currentValue: ecV.salePrice,
      pvBrute: ecV.pvBrute,
      yearsHeld,
      abattIR: ecV.abattementIR,
      abattPS: ecV.abattementPS,
      pvImposableIR: ecV.pvNetteIR,
      pvImposablePS: ecV.pvNettePS,
      irPV: ecV.ir,
      psPV: ecV.ps,
      total: ecV.totalTaxPV,
      netApresImpot: ecV.pvBrute - ecV.totalTaxPV,
      // Variante « vente via agence » (frais de cession déduits de l'assiette)
      fraisAgence: Math.round(fraisAgence),
      pvBruteAgence: Math.round(pvBruteAgence),
      totalAgence,
    };
  }

  // ── Calendrier déclaratif ──
  result.calendrier = [
    { date: 'Mai-Juin', label: 'D&eacute;claration revenus FR', formulaire: '2042 + 2044 (revenus fonciers Vitry)', country: 'FR' },
    { date: 'Avril', label: 'D&eacute;claration revenus MA si rapatriement', formulaire: 'D&eacute;claration MRE', country: 'MA' },
    { date: 'Toute l\'ann&eacute;e', label: 'Renouvellement license Bairok Consulting', formulaire: 'Free zone authority', country: 'UAE' },
    { date: 'Janvier', label: 'Attestation r&eacute;sidence fiscale UAE', formulaire: 'TRC (Tax Residency Cert.) FTA', country: 'UAE' },
    { date: 'Sept-Dec', label: 'Acomptes IR FR (loyers Vitry)', formulaire: 'Pr&eacute;l&egrave;vement &agrave; la source / acomptes', country: 'FR' },
  ];

  // ── Coût rapatriement EUR depuis UAE ──
  // Hypothèses : Wise/Revolut spread 0.4-0.7%, IBAN-IBAN gratuit ou ~10€ wire
  const exemple100k = 100000;
  const spreadPct = 0.005;
  const wireFee = 10;
  result.rapatriement = {
    exempleAmount: exemple100k,
    spreadPct,
    spreadCost: exemple100k * spreadPct,
    wireFee,
    totalCost: exemple100k * spreadPct + wireFee,
    note: 'Coût ~0.5% spread FX (Wise/Revolut) + 10€ wire. Pour gros transferts (>250k€), négocier directement avec banque (spread 0.2-0.3%).',
  };

  return result;
}

// ============================================================
// LOOK-THROUGH EXPOSURE (Allocations: « Décomposer les ETF » / « Grouper les ETF »)
// ============================================================
// Pure functions, no DOM. Inputs:
//   - the supports actually held (`state.expositionSupports`): securities only, in EUR, at the
//     same prices and FX as the rest of the site — no cash, no debt, no cost basis, no P&L;
//   - the fund compositions published by the issuers (data/compositions_fonds.json, written by
//     scripts/refresh_compositions_fonds.mjs) or, failing that, the dated partial breakdowns of
//     data/fonds_partiels.json.
// Every exposure is a split of an existing support value. Each split sums back to that value to
// the cent: whatever a composition does not explain stays visible as « Non ventilé ».

/** Equity ETFs whose composition is looked through (base ticker, exchange suffix stripped). */
export const FONDS_EXPOSITION = {
  VWCE: { isin: 'IE00BK5BQT80', nom: 'Vanguard FTSE All-World', emetteur: 'Vanguard', domicile: 'IE', expo: 'Monde', zone: 'Monde' },
  ANAU: { isin: 'IE000QDFFK00', nom: 'BNP Paribas Easy II Nasdaq 100', emetteur: 'BNP Paribas AM', domicile: 'IE', expo: 'États-Unis', zone: 'Amérique du Nord' },
  MWRD: { isin: 'IE000BI8OT95', nom: 'Amundi Core MSCI World', emetteur: 'Amundi', domicile: 'IE', expo: 'Monde', zone: 'Monde' },
  SXR8: { isin: 'IE00B5BMR087', nom: 'iShares Core S&P 500', emetteur: 'iShares (BlackRock)', domicile: 'IE', expo: 'États-Unis', zone: 'Amérique du Nord' },
};

// Issuer identity of the directly held securities. `pays` follows the site convention (Airbus in
// France, Accenture in the United States); `isins` lists every share class merged into the issuer.
const TITRES_EXPOSITION = {
  AIR: { id: 'e:airbus', nom: 'Airbus', isins: ['NL0000235190'], pays: 'FR', secteur: 'Industrie' },
  BN: { id: 'e:danone', nom: 'Danone', isins: ['FR0000120644'], pays: 'FR', secteur: 'Conso. de base' },
  FGR: { id: 'e:eiffage', nom: 'Eiffage', isins: ['FR0000130452'], pays: 'FR', secteur: 'Industrie' },
  MC: { id: 'e:lvmh', nom: 'LVMH', isins: ['FR0000121014'], pays: 'FR', secteur: 'Conso. discrétionnaire' },
  OR: { id: 'e:loreal', nom: 'L’Oréal', isins: ['FR0000120321'], pays: 'FR', secteur: 'Conso. de base' },
  P911: { id: 'e:porsche-ag', nom: 'Porsche AG', isins: ['DE000PAG9113'], pays: 'DE', secteur: 'Conso. discrétionnaire' },
  RMS: { id: 'e:hermes', nom: 'Hermès', isins: ['FR0000052292'], pays: 'FR', secteur: 'Conso. discrétionnaire' },
  SAN: { id: 'e:sanofi', nom: 'Sanofi', isins: ['FR0000120578'], pays: 'FR', secteur: 'Santé' },
  SAP: { id: 'e:sap', nom: 'SAP', isins: ['DE0007164600'], pays: 'DE', secteur: 'Technologie' },
  4911: { id: 'e:shiseido', nom: 'Shiseido', isins: ['JP3351600006'], pays: 'JP', secteur: 'Conso. de base' },
  GOOGL: { id: 'e:alphabet', nom: 'Alphabet', isins: ['US02079K3059', 'US02079K1079'], pays: 'US', secteur: 'Communication' },
  GOOG: { id: 'e:alphabet', nom: 'Alphabet', isins: ['US02079K3059', 'US02079K1079'], pays: 'US', secteur: 'Communication' },
  NVDA: { id: 'e:nvidia', nom: 'NVIDIA', isins: ['US67066G1040'], pays: 'US', secteur: 'Technologie' },
  IBKR: { id: 'e:interactive-brokers', nom: 'Interactive Brokers', isins: ['US45841N1072'], pays: 'US', secteur: 'Finance' },
  ACN: { id: 'e:accenture', nom: 'Accenture', isins: ['IE00B4BNMY34'], pays: 'US', secteur: 'Technologie' },
  SGTM: { id: 'e:sgtm', nom: 'SGTM', isins: [], pays: 'MA', secteur: 'Industrie' },
};
const CRYPTO_EXPOSITION = { IBIT: { id: 'c:bitcoin', nom: 'Bitcoin' }, ETHA: { id: 'c:ether', nom: 'Ether' } };

/** Display labels of the buckets that are not a country, a company or a sector. */
export const EXPO_LIBELLES = {
  nonVentile: 'Non ventilé (ETF)',
  liquidites: 'Liquidités et dérivés des ETF',
  crypto: { pays: 'Crypto · sans pays', zone: 'Crypto · sans zone', secteur: 'Crypto · hors secteurs', classe: 'Crypto' },
  or: { pays: 'Or · sans pays', zone: 'Or · sans zone', secteur: 'Or · hors secteurs', classe: 'Or' },
};
export const EXPO_AXES = ['entreprise', 'secteur', 'pays', 'zone', 'classe'];

// GICS (iShares, Amundi, Vanguard) and justETF sector names → one French list.
const SECTEURS_FR = {
  'information technology': 'Technologie', technology: 'Technologie', 'technologie': 'Technologie',
  financials: 'Finance', finance: 'Finance', financial: 'Finance',
  'health care': 'Santé', healthcare: 'Santé',
  industrials: 'Industrie', industrial: 'Industrie',
  'consumer discretionary': 'Conso. discrétionnaire', 'consumer cyclicals': 'Conso. discrétionnaire',
  'consumer staples': 'Conso. de base', 'consumer non-cyclicals': 'Conso. de base',
  communication: 'Communication', 'communication services': 'Communication',
  telecommunications: 'Communication', 'telecommunication services': 'Communication',
  energy: 'Énergie', materials: 'Matériaux', 'basic materials': 'Matériaux',
  'real estate': 'Immobilier', utilities: 'Services aux collectivités',
};
/** French sector label of an issuer's sector name, or null when unknown (never guessed). */
export function normaliserSecteur(brut) {
  const k = String(brut || '').trim().toLowerCase();
  return SECTEURS_FR[k] || null;
}

const PAYS_ALIAS = {
  'united states of america': 'US', usa: 'US', uae: 'AE', 'u.s.': 'US', uk: 'GB', 'great britain': 'GB',
  'korea (south)': 'KR', 'korea, republic of': 'KR', 'south korea': 'KR', korea: 'KR',
  'hong kong': 'HK', russia: 'RU', 'russian federation': 'RU', 'czech republic': 'CZ',
  turkey: 'TR', 'taiwan, province of china': 'TW', macau: 'MO', macao: 'MO', curacao: 'CW',
};
const PAYS_FR = { US: 'États-Unis', GB: 'Royaume-Uni', KR: 'Corée du Sud', TW: 'Taïwan', HK: 'Hong Kong', MO: 'Macao', NL: 'Pays-Bas' };
let _paysAnglais = null;
const CODES_PAYS_EXCLUS = new Set(['FX', 'UK', 'EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ', 'AN', 'CS', 'DD', 'NT', 'SU', 'TP', 'YU', 'ZR', 'BU']);
function _indexPaysAnglais() {
  if (_paysAnglais) return _paysAnglais;
  _paysAnglais = new Map();
  try {
    const en = new Intl.DisplayNames(['en'], { type: 'region' });
    for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
      const cc = String.fromCharCode(a, b);
      const nom = en.of(cc);
      // First code wins: deprecated or reserved codes (FX « France », UK, EU…) come after the
      // official one alphabetically or are skipped, so « France » stays FR.
      if (nom && nom !== cc && !CODES_PAYS_EXCLUS.has(cc) && !_paysAnglais.has(nom.toLowerCase())) _paysAnglais.set(nom.toLowerCase(), cc);
    }
  } catch (_) { /* Intl without region names: aliases and ISO codes still work */ }
  return _paysAnglais;
}
/** ISO 3166-1 alpha-2 code of a country given as a code or an English name; null if unknown. */
export function codePays(brut) {
  const s = String(brut || '').trim();
  if (!s) return null;
  if (/^[A-Z]{2}$/.test(s)) return s;
  const k = s.toLowerCase();
  return PAYS_ALIAS[k] || _indexPaysAnglais().get(k) || null;
}
let _paysFr = null;
/** French country name of an ISO code. */
export function nomPays(cc) {
  if (!cc) return 'Pays non publié';
  if (PAYS_FR[cc]) return PAYS_FR[cc];
  try { _paysFr = _paysFr || new Intl.DisplayNames(['fr'], { type: 'region' }); return _paysFr.of(cc) || cc; }
  catch (_) { return cc; }
}
const ZONES_PAYS = {
  'Amérique du Nord': ['US', 'CA', 'BM'],
  Europe: ['FR', 'DE', 'GB', 'NL', 'CH', 'IT', 'ES', 'SE', 'DK', 'FI', 'NO', 'BE', 'IE', 'AT', 'PT', 'PL', 'LU', 'GR', 'CZ', 'HU', 'IS', 'TR', 'JE', 'GG', 'IM', 'MT', 'CY', 'RO', 'SI', 'SK', 'EE', 'LT', 'LV', 'LI', 'MC', 'FO'],
  Asie: ['JP', 'CN', 'HK', 'TW', 'KR', 'IN', 'SG', 'ID', 'TH', 'MY', 'PH', 'VN', 'PK', 'MO', 'BD', 'LK', 'KZ'],
  'Océanie': ['AU', 'NZ', 'PG'],
  'Amérique latine': ['BR', 'MX', 'CL', 'CO', 'PE', 'AR', 'UY', 'PA', 'KY', 'VG', 'PR', 'CW', 'BS'],
  'Moyen-Orient': ['SA', 'AE', 'QA', 'KW', 'IL', 'BH', 'OM', 'JO'],
  Afrique: ['ZA', 'EG', 'MA', 'NG', 'KE', 'MU', 'GH', 'TN'],
};
const ZONE_DU_PAYS = new Map(Object.entries(ZONES_PAYS).flatMap(([z, l]) => l.map((cc) => [cc, z])));
/** Geographic zone of an ISO country code. */
export function zonePays(cc) { return (cc && ZONE_DU_PAYS.get(cc)) || 'Autres pays'; }

// Legal-form and share-class tokens dropped at the END of a name to identify the issuer.
const SUFFIXES_SOCIETE = new Set(['INC', 'INCORPORATED', 'CORP', 'CORPORATION', 'CO', 'COMPANY', 'LTD', 'LIMITED',
  'PLC', 'SA', 'SE', 'AG', 'NV', 'ASA', 'AB', 'SPA', 'OYJ', 'AS', 'CLASS', 'CL', 'HOLDINGS', 'HOLDING',
  'REG', 'REGISTERED', 'SHS', 'ORD', 'PREF', 'PFD', 'ADR', 'NPV', 'COMMON', 'STOCK', 'SHARES', 'KGAA', 'SAB',
  'CV', 'BHD', 'TBK', 'PCL', 'LP', 'LLC', 'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'PAR', 'NON', 'VTG', 'ADS', 'GDR']);
const ALIAS_SOCIETES = { AMD: 'ADVANCED MICRO DEVICES', TSMC: 'TAIWAN SEMICONDUCTOR MANUFACTURING', FACEBOOK: 'META PLATFORMS', GOOGLE: 'ALPHABET' };
/** Issuer key of a security name: uppercase, no accents or punctuation, no legal form or class. */
const PLACES_COTATION = new Set(['PARIS', 'XETRA', 'LONDON', 'LN', 'FP', 'GY', 'NA', 'SW']);
export function cleSociete(nom) {
  let t = String(nom || '').split(' / ')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/&/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (t[0] === 'THE' && t.length > 1) t = t.slice(1);
  // Exchange qualifier after a legal form (« AIRBUS SE PARIS »): dropped with it.
  if (t.length > 2 && PLACES_COTATION.has(t[t.length - 1]) && SUFFIXES_SOCIETE.has(t[t.length - 2])) t.pop();
  while (t.length > 1) {
    const d = t[t.length - 1];
    if (SUFFIXES_SOCIETE.has(d) || d.length === 1 || /\d/.test(d)) t.pop(); else break;
  }
  const cle = t.join(' ');
  return ALIAS_SOCIETES[cle] || cle;
}
function _titreCase(s) {
  return String(s).toLowerCase().replace(/(^|[\s\-/.(])([a-z])/g, (m, p, c) => p + c.toUpperCase());
}
/** Display name of an issuer name: legal form and share class removed, original casing kept if mixed. */
function nomAffichageSociete(nom) {
  const brut = String(nom || '').split(' / ')[0].trim();
  const mots = brut.replace(/[.,]+$/g, '').replace(/-(?=CLASS\b|CL\b)/gi, ' ').split(/\s+/);
  if (mots.length > 2 && PLACES_COTATION.has(mots[mots.length - 1].toUpperCase())
    && SUFFIXES_SOCIETE.has(mots[mots.length - 2].replace(/[^A-Za-z]/g, '').toUpperCase())) mots.pop();
  while (mots.length > 1) {
    const d = mots[mots.length - 1].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (SUFFIXES_SOCIETE.has(d) || d.length === 1 || /\d/.test(d)) mots.pop(); else break;
  }
  const s = mots.join(' ').replace(/[,]+$/g, '');
  return s === s.toUpperCase() ? _titreCase(s) : s;
}

/**
 * Securities held, one line per owner and account, valued exactly as the Actions treemap
 * (same prices, same FX). Cash, margin and the ESPP account cash are excluded by construction.
 */
function construireSupportsExposition(p, fx, nezhaIbkrPositions, valeurs) {
  const lignes = [];
  const base = (t) => String(t || '').split('.')[0].toUpperCase();
  const ajouter = (proprietaire, compte, pos, valeur) => {
    if (!(valeur > 0)) return;
    const b = base(pos.ticker);
    lignes.push({ proprietaire, compte, ticker: pos.ticker, base: b,
      libelle: String(pos.label || pos.ticker).replace(/\s*\(.*\)/, ''), valeur, devise: pos.currency || 'EUR',
      parts: pos.shares, geo: pos.geo || null, classe: classeActif(pos), fonds: !!FONDS_EXPOSITION[b] || (classeActif(pos) === 'etf') });
  };
  (p.amine.ibkr.positions || []).forEach((pos) => ajouter('Amine', 'IBKR', pos, toEUR(pos.shares * pos.price, pos.currency, fx)));
  (nezhaIbkrPositions || []).forEach((pos) => ajouter('Nezha', 'IBKR', pos, pos.valEUR));
  const acn = { ticker: 'ACN', label: 'Accenture', currency: 'USD', geo: 'us', sector: 'tech' };
  const garde = (p.amine.espp && p.amine.espp.garde && p.amine.espp.garde.courtier) || 'UBS';
  ajouter('Amine', 'ESPP · ' + garde, { ...acn, shares: p.amine.espp.shares }, valeurs.amineEsppShares);
  ajouter('Nezha', 'ESPP · ' + (((p.nezha.espp || {}).garde || {}).courtier || 'UBS'), { ...acn, shares: (p.nezha.espp || {}).shares || 0 }, valeurs.nezhaEsppSharesVal);
  const sgtm = { ticker: 'SGTM', label: 'SGTM', currency: 'MAD', geo: 'morocco', sector: 'industrials' };
  ajouter('Amine', 'Bourse de Casablanca', { ...sgtm, shares: p.amine.sgtm.shares }, valeurs.amineSgtm);
  ajouter('Nezha', 'Bourse de Casablanca', { ...sgtm, shares: p.nezha.sgtm.shares }, valeurs.nezhaSgtm);
  return lignes;
}

/**
 * Turns the raw composition cache and the partial breakdowns into one model with stable issuer
 * identities. Identity order: curated direct issuers, then ISIN, then same issuer name in the same
 * country (share classes such as Alphabet A and C), then exchange ticker + country (Vanguard lists
 * no ISIN), then a name that matches exactly one known issuer. Two issuers with the same name in two
 * countries stay apart.
 */
export function preparerCompositions(cache, partiels) {
  const directs = new Map(Object.values(TITRES_EXPOSITION).map(t => [t.id,t]));
  const ids = { isin: new Map(), nomPays: new Map(), tickerPays: new Map(), nom: new Map() };
  const noms = new Map(), nomsMixtes = new Set();
  const enregistrer = (id, { isin, nom, cc, ticker }) => {
    if (isin && !ids.isin.has(isin)) ids.isin.set(isin, id);
    const cle = nom ? cleSociete(nom) : '';
    if (cle && cc && !ids.nomPays.has(cle + '|' + cc)) ids.nomPays.set(cle + '|' + cc, id);
    if (ticker && cc && !ids.tickerPays.has(ticker + '|' + cc)) ids.tickerPays.set(ticker + '|' + cc, id);
    if (cle) { if (!ids.nom.has(cle)) ids.nom.set(cle, new Set()); ids.nom.get(cle).add(id); }
  };
  for (const [ticker, t] of Object.entries(TITRES_EXPOSITION)) {
    noms.set(t.id, t.nom);
    for (const isin of t.isins) enregistrer(t.id, { isin, nom: t.nom, cc: t.pays });
    enregistrer(t.id, { nom: t.nom, cc: t.pays, ticker });
  }
  const resoudre = ({ isin, nom, cc, ticker }) => {
    const cle = cleSociete(nom);
    let id = (isin && ids.isin.get(isin)) || (cle && cc && ids.nomPays.get(cle + '|' + cc))
      || (ticker && cc && ids.tickerPays.get(ticker + '|' + cc));
    if (!id && !cc && cle && ids.nom.has(cle) && ids.nom.get(cle).size === 1) id = [...ids.nom.get(cle)][0];
    if (!id) id = isin ? 'i:' + isin : 'n:' + cle + '|' + (cc || '?');
    enregistrer(id, { isin, nom, cc, ticker });
    // Display name: curated names win; otherwise a mixed-case issuer name (Vanguard) replaces an
    // all-caps one (iShares, Amundi), so « Amazon.com » rather than « Amazon.Com ».
    const mixte = /[a-z]/.test(String(nom || ''));
    if (!noms.has(id) || (!id.startsWith('e:') && mixte && !nomsMixtes.has(id))) {
      noms.set(id, nomAffichageSociete(nom));
      if (mixte) nomsMixtes.add(id);
    }
    return id;
  };

  const fonds = {};
  const brut = (cache && cache.fonds) || {};
  const part = (partiels && (partiels.fonds || partiels)) || {};
  // Funds with ISINs first, Vanguard (tickers only) next, partial top-10 names last.
  const ordre = Object.keys(FONDS_EXPOSITION).sort((a, b) => {
    const r = (k) => { const f = brut[k]; if (!f || f.type !== 'complete') return 3; return (f.lignes || []).some((l) => l[4]) ? 1 : 2; };
    return r(a) - r(b);
  });
  for (const base of ordre) {
    const f = brut[base];
    // Une source invalide ne doit pas amputer le reliquat d'un autre fonds.
    // Negative weights are legitimate on cash, FX forwards and swaps (VWCE: 129 such lines,
    // −0.54 %), never on an equity line; the total must stay within ±0.5 pt of 100 %.
    const colonnes = f?.colonnes || ['nom', 'poids', 'pays', 'secteur', 'isin', 'ticker', 'nature'];
    const colonnePoids = colonnes.indexOf('poids'), colonneNature = colonnes.indexOf('nature');
    const lignesBrutes = f?.type === 'complete' && Array.isArray(f.lignes) ? f.lignes : [];
    const poidsBruts = lignesBrutes.map(l => Number(l?.[colonnePoids]));
    const totalBrut = poidsBruts.reduce((s, w) => s+w, 0);
    const poidsValides = lignesBrutes.length > 0 && poidsBruts.every((w, i) => Number.isFinite(w)
      && (w >= 0 || lignesBrutes[i]?.[colonneNature] !== 'action'));
    if (poidsValides && Math.abs(totalBrut - 100) <= 0.5) {
      const col = Object.fromEntries((f.colonnes || ['nom', 'poids', 'pays', 'secteur', 'isin', 'ticker', 'nature']).map((c, i) => [c, i]));
      const lignes = f.lignes.map((l) => {
        const liquidite = l[col.nature] !== 'action';
        const cc = liquidite ? null : codePays(l[col.pays]);
        const id = liquidite ? null : resoudre({ isin: l[col.isin] || null, nom: l[col.nom], cc, ticker: l[col.ticker] || null });
        const direct = directs.get(id);
        return {
          poids: Number(l[col.poids]) * (totalBrut > 100 ? 100/totalBrut : 1), liquidite, cc: direct?.pays || cc,
          secteur: liquidite ? null : (direct?.secteur || normaliserSecteur(l[col.secteur])),
          id,
        };
      });
      fonds[base] = { type: 'complete', date: f.dateComposition, source: f.page || f.api, emetteur: f.emetteur,
        lignes, nbLignes: lignes.length, controles: f.controles || null, recupere: f.recupere || null };
    } else if (part[base]) {
      const pf = part[base];
      const liste = (k) => {
        const l = (pf[k] || []).map(([nom, w, isin]) => ({ nom, isin, poids: Number(w) }));
        const total = l.reduce((s, x) => s+x.poids, 0);
        if (!(total > 0 && total <= 100.01) || l.some(x => !x.nom || x.poids < 0)) return [];
        if (total > 100) l.forEach(x => { x.poids *= 100 / total; });
        return l;
      };
      fonds[base] = { type: 'partielle', date: pf.date, source: pf.url, emetteur: 'justETF (ventilation partielle)',
        pays: liste('pays').map((x) => ({ ...x, cc: codePays(x.nom) })),
        secteur: liste('secteur').map((x) => ({ ...x, secteur: normaliserSecteur(x.nom) })),
        entreprise: liste('entreprise').map((x) => ({ ...x, id: resoudre({ nom: x.nom, isin: x.isin }) })),
        echec: f && f.erreur ? f.erreur : null };
    } else {
      fonds[base] = { type: 'absente', date: null, source: null };
    }
  }
  // Chart.js groupe aussi sur le texte des feuilles. Donner des libellés
  // distincts aux homonymes pour préserver leurs identités à l'affichage.
  const comptes = new Map();
  for (const nom of noms.values()) comptes.set(nom, (comptes.get(nom) || 0) + 1);
  for (const [id,nom] of noms) {
    if (comptes.get(nom) > 1 && !id.startsWith('e:')) noms.set(id, nom+' · '+(id.startsWith('i:') ? id.slice(2) : id.split('|').pop()));
  }
  return { fonds, noms };
}

/**
 * Exposure rows for one owner filter, one axis and one ETF mode.
 * @param {Array} supports   state.expositionSupports
 * @param {Object} modele    preparerCompositions(...) — may be null in grouped mode
 * @param {Object} opts      { proprietaire: 'both'|'amine'|'nezha', axe, decompose }
 * @returns {{ total, totalEtf, direct, via, nonVentile, liquidites, lignes, fonds, couverture }}
 */
export function calculerExpositions(supports, modele, { proprietaire = 'both', axe = 'entreprise', decompose = false } = {}) {
  const ax = EXPO_AXES.includes(axe) ? axe : 'entreprise';
  const garde = (s) => proprietaire === 'both' || String(s.proprietaire).toLowerCase() === proprietaire;
  const noms = (modele && modele.noms) || new Map();
  const lignes = new Map();
  const ajouter = (cle, libelle, valeur, contrib, special = null) => {
    if (!valeur) return;
    if (!lignes.has(cle)) lignes.set(cle, { cle, libelle, special, direct: 0, via: 0, nonVentile: 0, liquidites: 0, total: 0, contributions: new Map() });
    const l = lignes.get(cle);
    // 'support' = a fund kept whole (grouped mode): it is a holding, not an exposure through a fund.
    l[(contrib.type === 'direct' || contrib.type === 'support') ? 'direct' : contrib.type === 'residuel' ? 'nonVentile' : contrib.type === 'liquidite' ? 'liquidites' : 'via'] += valeur;
    l.total += valeur;
    const k = contrib.type + '|' + contrib.base + '|' + contrib.proprietaire + '|' + contrib.compte;
    if (!l.contributions.has(k)) l.contributions.set(k, { ...contrib, valeur: 0, poids: 0 });
    const c = l.contributions.get(k);
    c.valeur += valeur;
    if (contrib.poids != null) c.poids += contrib.poids;
  };
  const NV = ['nv', EXPO_LIBELLES.nonVentile, 'nonVentile'], LQ = ['lq', EXPO_LIBELLES.liquidites, 'liquidites'];
  const cleSecteur = (s) => s ? ['s:' + s, s, null] : NV;
  const clePays = (cc) => cc ? ['p:' + cc, nomPays(cc), null] : NV;
  const cleZone = (cc) => cc ? ['z:' + zonePays(cc), zonePays(cc), null] : NV;

  // Row of a support that is not looked through (direct security, or any fund in grouped mode).
  const cleSupport = (s) => {
    const t = TITRES_EXPOSITION[s.base], cr = CRYPTO_EXPOSITION[s.base], fd = FONDS_EXPOSITION[s.base];
    const special = s.classe === 'crypto' ? 'crypto' : s.classe === 'or' ? 'or' : null;
    if (ax === 'classe') {
      const lib = { actions: 'Actions en direct', etf: 'ETF actions (fonds détenus)', crypto: 'Crypto', or: 'Or' }[s.classe] || 'Actions en direct';
      return ['k:' + s.classe, lib, special];
    }
    if (special) {
      if (ax === 'entreprise') return [cr ? cr.id : 'x:' + s.base, cr ? cr.nom : s.libelle, special];
      return ['x:' + special + ':' + ax, EXPO_LIBELLES[special][ax], special];
    }
    if (s.fonds) {
      return ['f:' + s.base, s.base + ' · ' + (fd ? fd.nom : s.libelle), 'fonds'];
    }
    const cc = t ? t.pays : ({ france: 'FR', germany: 'DE', us: 'US', japan: 'JP', morocco: 'MA' }[s.geo] || null);
    if (ax === 'entreprise') return [t ? t.id : 'x:' + s.base, t ? t.nom : s.libelle, null];
    if (ax === 'secteur') return cleSecteur(t ? t.secteur : null);
    if (ax === 'pays') return clePays(cc);
    return cleZone(cc);
  };

  let total = 0, totalEtf = 0;
  const fondsVus = new Map();
  for (const s of (supports || [])) {
    if (!garde(s) || !(s.valeur > 0)) continue;
    total += s.valeur;
    const base = { base: s.base, ticker: s.ticker, libelle: s.libelle, proprietaire: s.proprietaire, compte: s.compte };
    if (s.fonds) {
      totalEtf += s.valeur;
      const f = fondsVus.get(s.base) || { base: s.base, valeur: 0 };
      f.valeur += s.valeur; fondsVus.set(s.base, f);
    }
    const comp = decompose && s.fonds && modele && modele.fonds ? modele.fonds[s.base] : null;
    if (!decompose || !s.fonds) {
      const [cle, lib, special] = cleSupport(s);
      ajouter(cle, lib, s.valeur, { ...base, type: decompose ? 'direct' : (s.fonds ? 'support' : 'direct'), poids: null }, special);
      continue;
    }
    let reparti = 0;
    const via = (cle, lib, special, poids, type = 'via') => {
      const v = s.valeur * poids / 100;
      if (!v) return;
      reparti += v;
      ajouter(cle, lib, v, { ...base, type, poids, date: comp && comp.date }, special);
    };
    if (comp && comp.type === 'complete') {
      for (const l of comp.lignes) {
        if (l.liquidite) { via(LQ[0], LQ[1], LQ[2], l.poids, 'liquidite'); continue; }
        if (ax === 'entreprise') via(l.id, noms.get(l.id) || l.id, null, l.poids);
        else if (ax === 'secteur') { const [c, lb, sp] = cleSecteur(l.secteur); via(c, lb, sp, l.poids, sp ? 'residuel' : 'via'); }
        else if (ax === 'pays') { const [c, lb, sp] = clePays(l.cc); via(c, lb, sp, l.poids, sp ? 'residuel' : 'via'); }
        else if (ax === 'zone') { const [c, lb, sp] = cleZone(l.cc); via(c, lb, sp, l.poids, sp ? 'residuel' : 'via'); }
        else via('k:via', 'Actions via ETF', null, l.poids);
      }
    } else if (comp && comp.type === 'partielle') {
      if (ax === 'entreprise') comp.entreprise.forEach((x) => via(x.id, noms.get(x.id) || x.nom, null, x.poids));
      else if (ax === 'secteur') comp.secteur.forEach((x) => { const [c, lb, sp] = cleSecteur(x.secteur); via(c, lb, sp, x.poids, sp ? 'residuel' : 'via'); });
      else if (ax === 'pays') comp.pays.forEach((x) => { const [c, lb, sp] = clePays(x.cc); via(c, lb, sp, x.poids, sp ? 'residuel' : 'via'); });
      else if (ax === 'zone') comp.pays.forEach((x) => { const [c, lb, sp] = cleZone(x.cc); via(c, lb, sp, x.poids, sp ? 'residuel' : 'via'); });
      // An equity fund is equity by mandate: the asset-class axis does not need its holdings.
      else via('k:via', 'Actions via ETF', null, 100);
    }
    // Whatever the composition does not explain, by difference so that the fund is conserved.
    const reste = s.valeur - reparti;
    if (Math.abs(reste) > 1e-9) ajouter(NV[0], NV[1], reste, { ...base, type: 'residuel', poids: 100 * reste / s.valeur, date: comp && comp.date }, NV[2]);
  }

  const liste = [...lignes.values()].map((l) => ({ ...l, contributions: [...l.contributions.values()].sort((a, b) => b.valeur - a.valeur) }));
  const ordre = (l) => (l.special === 'nonVentile' ? 2 : l.special === 'liquidites' ? 1 : 0);
  liste.sort((a, b) => ordre(a) - ordre(b) || b.total - a.total || a.libelle.localeCompare(b.libelle, 'fr'));
  const somme = (k) => liste.reduce((n, l) => n + l[k], 0);
  const fondsInfo = [...fondsVus.values()].map((f) => {
    const comp = modele && modele.fonds ? modele.fonds[f.base] : null;
    const meta = FONDS_EXPOSITION[f.base] || {};
    let couvert = null;
    if (comp && comp.type === 'complete') couvert = comp.lignes.reduce((n, l) => n + l.poids, 0);
    else if (comp && comp.type === 'partielle') {
      const lst = ax === 'entreprise' ? comp.entreprise : ax === 'secteur' ? comp.secteur : (ax === 'classe' ? [{ poids: 100 }] : comp.pays);
      couvert = lst.reduce((n, x) => n + x.poids, 0);
    }
    return { ...f, isin: meta.isin || null, nom: meta.nom || f.base, emetteur: comp ? comp.emetteur : null,
      type: comp ? comp.type : 'absente', date: comp ? comp.date : null, source: comp ? comp.source : null, couvert };
  }).sort((a, b) => b.valeur - a.valeur);
  return {
    axe: ax, decompose, proprietaire, total, totalEtf,
    direct: somme('direct'), via: somme('via'), nonVentile: somme('nonVentile'), liquidites: somme('liquidites'),
    lignes: liste, fonds: fondsInfo,
  };
}

/** Rows matching a search on the row label, a ticker, a support or an account (accents and case ignored). */
export function filtrerExpositions(lignes, requete) {
  // Accents, case, apostrophes, dots and hyphens ignored: « loreal » finds « L’Oréal ».
  const n = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’'`´.-]/g, '').toLowerCase();
  const q = n(requete).trim();
  if (!q) return lignes || [];
  return (lignes || []).filter((l) => n(l.libelle).includes(q)
    || l.contributions.some((c) => n(c.base).includes(q) || n(c.ticker).includes(q) || n(c.libelle).includes(q)));
}

/**
 * Rows drawn in the treemap: the `max` largest ordinary rows, then one « Autres » row summing the
 * rest contribution by contribution (same source keys), then the unexplained and fund-cash rows.
 * The total is unchanged.
 */
export function lignesTreemapExposition(res, max = 40) {
  const speciales = (l) => l.special === 'nonVentile' || l.special === 'liquidites';
  const ord = res.lignes.filter((l) => !speciales(l)), spe = res.lignes.filter(speciales);
  if (ord.length <= max + 1) return res.lignes;
  const reste = ord.slice(max), contrib = new Map();
  const autres = { cle: 'autres', libelle: '', special: 'autres', nb: reste.length, direct: 0, via: 0, nonVentile: 0, liquidites: 0, total: 0, contributions: [] };
  for (const l of reste) {
    for (const k of ['direct', 'via', 'nonVentile', 'liquidites', 'total']) autres[k] += l[k];
    for (const c of l.contributions) {
      const k = c.type + '|' + c.base + '|' + c.proprietaire + '|' + c.compte;
      if (!contrib.has(k)) contrib.set(k, { ...c, valeur: 0, poids: 0 });
      const a = contrib.get(k);
      a.valeur += c.valeur;
      if (c.poids != null) a.poids += c.poids;
    }
  }
  autres.contributions = [...contrib.values()].sort((a, b) => b.valeur - a.valeur);
  return [...ord.slice(0, max), autres, ...spe];
}

// Périmètre unique du portefeuille coté. Les titres mesurent les poids,
// le coût historique mesure le latent, les soldes réconcilient la NAV.
export function perimetreActions(state, owner='both', scope='all') {
  const a=state.actionsView;
  const prend = (titulaire,compte) => (owner==='both' || owner===titulaire.toLowerCase())
    && (scope==='all' || scope===compte);
  const plan = o => a['acnCourtier'+o]==='IBKR' ? 'ibkr' : 'espp';
  const supports = state.expositionSupports.filter(s => prend(s.proprietaire,
    s.base==='SGTM' ? 'maroc' : s.compte.includes('UBS') ? 'espp' : 'ibkr'));
  const am = prend('Amine','ibkr'), nz = prend('Nezha','ibkr'), clos=prend('Amine','degiro');
  const soldes=[];
  const solde=(devise,montant)=>{if (montant) soldes.push({devise,montant});};
  if (am) {
    for (const d of ['EUR','USD','JPY','AED']) solde(d,(a['ibkrCash'+d]||0)/(state.fx[d]||1));
  }
  if (nz) for (const d of ['EUR','USD']) solde(d,(state.portfolio.nezha.ibkr?.['cash'+d]||0)/(state.fx[d]||1));
  if (prend('Amine',plan('Amine'))) solde('EUR',a.esppCashEUR);
  if (prend('Nezha',plan('Nezha'))) solde('USD',a.nezhaEsppCashEUR);
  const somme = l => l.reduce((s,x)=>s+x.montant,0);
  const cashCourtier = somme(soldes.filter(s=>s.montant>0));
  const detteMarge = somme(soldes.filter(s=>s.montant<0));
  const devisesDette = [...new Set(soldes.filter(s=>s.montant<0).map(s=>s.devise))];
  const positions = [...(am?a.ibkrPositions:[]),...(nz?a.nezhaIbkrPositions:[])];
  let coutTitres = positions.reduce((v,p)=>v+p.costEUR_hist,0);
  if (prend('Amine',plan('Amine'))) coutTitres+=a.esppCostBasisEUR-a.esppCashEUR;
  if (prend('Nezha',plan('Nezha'))) coutTitres+=a.nezhaEsppCostBasisEUR-a.nezhaEsppCashEUR;
  const parts = (prend('Amine','maroc')?a.sgtmAmineShares:0)+(prend('Nezha','maroc')?a.sgtmNezhaShares:0);
  coutTitres += (a.sgtmCostBasisEUR||0)*parts/(a.sgtmAmineShares+a.sgtmNezhaShares||1);
  const valTitres=supports.reduce((t,s)=>t+s.valeur,0), plLatent=valTitres-coutTitres;
  const depots=a.depositHistory.filter(d=>prend(d.owner, d.platform==='ESPP (UBS)'?plan(d.owner):
    d.platform==='IBKR'?'ibkr':d.platform==='Attijari (SGTM)'?'maroc':'degiro'));
  const baseEstimee=nz ? a.nezhaIbkrNAV-a.nezhaIbkrLatent : 0;
  const capitalDeploye = depots.reduce((t,d)=>t+d.amountEUR,0)+baseEstimee;
  return {owner,scope,supports,am,nz,clos,depots,baseEstimee,capitalDeploye,coutTitres,valTitres,cashCourtier,detteMarge,devisesDette,
    plLatent,plLatentPct:coutTitres>0?100*plLatent/coutTitres:null, nav:valTitres+cashCourtier+detteMarge,
    plRealise:(am?a.combinedRealizedPL-a.comptesClosRealizedPL:0)+(clos?a.comptesClosRealizedPL:0),dividendes:am?a.dividends:0,
    nbTitres:new Set(supports.map(s=>s.ticker)).size,
    libelle:({all:'Tous',ibkr:'IBKR',espp:'UBS',degiro:'Degiro + PEA',maroc:'Maroc'})[scope],
  };
}

export function classificationTitre(ticker) {
  const base = ticker.split('.')[0];
  const t = TITRES_EXPOSITION[base], fd=FONDS_EXPOSITION[base];
  return t ? {pays:nomPays(t.pays),secteur:t.secteur} : fd ? {pays:fd.expo,secteur:'ETF'} :
    CRYPTO_EXPOSITION[base] ? {pays:'Sans pays',secteur:'Crypto'} : {};
}
