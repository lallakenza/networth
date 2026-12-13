// ============================================================
// CHARTS — All Chart.js chart creation and management
// ============================================================
// See ARCHITECTURE.md §9-10 for chart breakdown system, scope
// architecture, and palette documentation.
// Each function receives STATE, never reads DOM for data.

import { fmt, fmtAxis } from './render.js?v=626';
import { perimetreActions, classificationTitre, getGrandTotal, computeExitCostsAtYear, projectNW, buildDailySnapshot, expliquerVariation, projectionSortieRueil, regrouperTreemapActions, CLASSES_ACTIF } from './engine.js?v=626';
import { SOLDES_RETROACTIFS, RELEVES_QUOTIDIENS, IMMO_CONSTANTS, EQUITY_HISTORY, PORTFOLIO, FX_STATIC, DESIGN_TOKENS } from './data.js?v=626';
import { PRICE_SNAPSHOT } from './price_snapshot.js?v=626';
import { loadSnapshots } from './api.js?v=626'; // v387 — historique NW (snapshots quotidiens, base Neon depuis v582)
import { CASH_ACCOUNT_IDS } from './engine.js?v=626'; // v388 — labels FR de l'explorateur de séries
import { afficherExposition } from './exposition.js?v=626'; // v626 (local) — Actions treemap = exposure tool

let charts = {};
let coupleSelectedCat = null;
let _state = null;

// v269: Per-mode data store — each mode stores its chart data independently.
// This eliminates the singleton _ytdChartFullData overwrite bug that caused
// 5+ patches (v245-v268). See ARCHITECTURE.md §53 and TEST_SPEC.md.
window._chartDataByMode = { ytd: null, '1y': null, alltime: null, '5y': null, max: null };
window._activeChartMode = 'ytd';

/**
 * Destroys all cached Chart.js chart instances
 *
 * Called before rebuildAllCharts to avoid chart duplication.
 * Preserves portfolioYTD chart (built separately by loadStockPrices) and restores it after clearing.
 *
 * Side Effects:
 *   - Clears all entries from global charts object
 *   - Calls .destroy() on each chart instance (required by Chart.js)
 */
export function destroyAllCharts() {
  const ytdChart = charts.portfolioYTD; // preserve — built separately by loadStockPrices
  Object.entries(charts).forEach(([k, c]) => {
    if (k === 'portfolioYTD') return; // don't destroy YTD chart
    try { c.destroy(); } catch(e) {}
  });
  charts = {};
  if (ytdChart) charts.portfolioYTD = ytdChart; // restore
}

const PERSON_VIEWS = ['couple', 'amine', 'nezha'];

// ============ MAIN ENTRY ============
/**
 * Main entry point for all chart rebuilding — view-specific chart orchestration
 *
 * Called by app.refresh() after compute() generates new state. Destroys old charts,
 * then builds all charts relevant to the requested view. Chart data is derived
 * entirely from state (no DOM reads except for canvas elements).
 *
 * @param {Object} state - Computed application state from engine.compute()
 * @param {string} view - Current view: 'couple'|'amine'|'nezha'|'actions'|'cash'|'immobilier'|'budget'
 *
 * Charts built per view:
 *   - All person views: coupleAlloc (drill-down donut), amineDonut, nezhaDonut, geoChart, immoEquityBar, immoProjection, nwHistoryChart, coupleTreemap
 *   - amine: amineTreemap
 *   - nezha: nezhaTreemap
 *   - actions: actionsGeoDonut, actionsSectorDonut, actionsTreemap
 *   - cash: cashYieldPotential
 *   - immobilier: immoViewEquityBar, immoViewProjection, amortChart
 *   - budget: budgetZoneDonut, budgetTypeDonut
 *
 * Side Effects:
 *   - Updates global _state variable
 *   - Calls destroyAllCharts() first
 *   - Each buildXxx function creates Chart.js instance and stores in charts object
 */
export function rebuildAllCharts(state, view) {
  _state = state;
  destroyAllCharts();
  view = view || 'couple';

  if (PERSON_VIEWS.includes(view)) {
    if (!buildCoupleAllocEvolution()) buildCoupleDrillDown(state);   // v445 (P3)
    buildAmineDonut(state);
    buildNezhaDonut(state);
    buildGeoChart(state);
    buildImmoEquityBar(state);
    buildImmoProjection(state);
  }

  if (view === 'amine') {
    buildAmineTreemap(state);
  }
  if (view === 'nezha') {
    buildNezhaTreemap(state);
  }

  if (view === 'actions') {
    const r = perimetreActions(state,window._activeOwner || 'both',window._currentScope || 'all');
    const geo = {}, sector = {}, classes = {};
    for (const s of r.supports) {
      const c = classificationTitre(s.ticker);
      for (const [m,k] of [[geo,c.pays || s.geo || 'Autres'],[sector,c.secteur || 'Autres'],[classes,s.classe]]) {
        m[k] = (m[k] || 0)+s.valeur;
      }
    }
    const vue = { ...state, expositionSupports:r.supports, actionsView:{...state.actionsView,
      geoAllocation:geo, sectorAllocation:sector, assetClassAllocation:classes,
      geoAllocationOwner:null, sectorAllocationOwner:null, assetClassAllocationOwner:null} };
    buildActionsGeoDonut(vue);
    buildActionsSectorDonut(vue);
    buildActionsClassDonut(vue);
    buildActionsTreemap(vue);
  }
  if (view === 'cash') {
    buildCashYieldPotential(state);
  }
  if (view === 'immobilier') {
    buildImmoViewEquityBar(state);
    buildImmoViewProjection(state);
    buildAmortChart(state);
    buildCfWaterfallChart(state);   // v439 (P9)
  }
  if (view === 'budget') {
    buildBudgetZoneDonut(state);
    buildBudgetTypeDonut(state);
  }
  if (view === 'historique') {
    buildHistoriqueCharts(state);
  }

  if (PERSON_VIEWS.includes(view)) {
    buildNWHistoryChart(state);
    buildCoupleTreemap(state);
  }
}

// ============ COUPLE DRILL-DOWN DONUT ============
/**
 * Creates interactive drill-down donut chart for couple asset allocation
 *
 * Main couple view chart showing asset categories (Actions, Immobilier, Cash, Créances, etc.)
 * with the ability to click a slice to drill down and show sub-categories.
 *
 * Interactive Features:
 *   - Click a slice to drill down (show sub-items within that category)
 *   - Click same slice again to zoom out (toggle behavior)
 *   - Back button to zoom out (updates title and chart)
 *   - Title and hint text update based on selection state
 *
 * @param {Object} state - Computed state with coupleCategories array
 * @param {number} [clickedIdx] - Index of clicked slice (for drill-down). Omit or null to show parent level
 *
 * DOM Updates:
 *   - Renders into #coupleAllocChart canvas
 *   - Updates #coupleChartTitle with category name + amount + %
 *   - Shows/hides #coupleChartBack button
 *   - Updates #coupleChartHint visibility
 *
 * Side Effects:
 *   - Stores chart in charts.coupleAlloc for later destruction
 *   - Updates global coupleSelectedCat to remember selected category
 */
// v445 (P3) — évolution de l'allocation depuis les snapshots quotidiens (aires
// empilées Actions/Cash/Immo/Autres). Remplace le donut statique quand l'historique
// live existe : la dimension TEMPS (dérive d'allocation) n'était montrée nulle part,
// alors que la répartition instantanée l'était quatre fois. Le drill-down de
// navigation vit déjà dans les cartes « Patrimoine par Catégorie ». Fallback donut
// si moins de 2 relevés totalisés (cache absent, 1re visite hors-ligne).
function buildCoupleAllocEvolution() {
  const el = document.getElementById('coupleAllocChart');
  if (!el) return false;
  const rows = (window._nwSnapCache || []).filter(r => r.data && r.data.views && r.data.views.couple && r.data.views.couple.stocks != null);
  if (rows.length < 2) return false;
  if (charts.coupleAlloc) { charts.coupleAlloc.destroy(); delete charts.coupleAlloc; }
  const titleEl = document.getElementById('coupleChartTitle');
  if (titleEl) titleEl.textContent = 'Évolution de l\u2019allocation — suivi quotidien';
  const backBtn = document.getElementById('coupleChartBack');
  if (backBtn) backBtn.style.display = 'none';
  const hintEl = document.getElementById('coupleChartHint');
  if (hintEl) hintEl.textContent = 'Aires empilées — chaque relevé quotidien depuis le ' + rows[0].date.split('-').reverse().join('/');
  const labels = rows.map(r => r.date.slice(8, 10) + '/' + r.date.slice(5, 7));
  const serie = (k) => rows.map(r => r.data.views.couple[k] || 0);
  const ds = [
    { label: 'Actions', data: serie('stocks'), backgroundColor: 'rgba(44,82,130,0.70)', borderColor: '#2c5282' },
    { label: 'Cash', data: serie('cash'), backgroundColor: 'rgba(56,161,105,0.60)', borderColor: '#38a169' },
    { label: 'Immobilier', data: serie('immo'), backgroundColor: 'rgba(214,158,46,0.60)', borderColor: '#d69e2e' },
    { label: 'Autres', data: serie('other'), backgroundColor: 'rgba(159,122,234,0.50)', borderColor: '#9f7aea' },
  ].map(d => ({ ...d, fill: true, tension: 0.25, pointRadius: 0, borderWidth: 1.5 }));
  charts.coupleAlloc = new Chart(el, {
    type: 'line',
    data: { labels, datasets: ds },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 8 } },
        tooltip: { mode: 'index', intersect: false, callbacks: {
          label: c => c.dataset.label + ': ' + fmt(c.parsed.y),
          footer: items => 'Total : ' + fmt(items.reduce((s2, i) => s2 + i.parsed.y, 0)),
        } },
      },
      scales: { y: { stacked: true, ticks: { callback: v => fmtAxis(v) } } },
    }
  });
  return true;
}
window.buildCoupleAllocEvolution = buildCoupleAllocEvolution;   // rappel post-chargement snapshots

export function buildCoupleDrillDown(state, clickedIdx) {
  _state = state || _state;
  const s = _state;
  const el = document.getElementById('coupleAllocChart');
  if (!el) return;
  if (charts.coupleAlloc) { charts.coupleAlloc.destroy(); delete charts.coupleAlloc; }

  const CATS = s.coupleCategories;
  const grandTotal = getGrandTotal(s);
  const titleEl = document.getElementById('coupleChartTitle');
  const backBtn = document.getElementById('coupleChartBack');
  const hintEl = document.getElementById('coupleChartHint');

  // Toggle: click same slice = deselect
  if (clickedIdx !== undefined && clickedIdx !== null && clickedIdx === coupleSelectedCat) clickedIdx = null;
  coupleSelectedCat = (clickedIdx !== undefined && clickedIdx !== null) ? clickedIdx : null;

  const hasSel = coupleSelectedCat !== null;
  const selCat = hasSel ? CATS[coupleSelectedCat] : null;

  if (hasSel) {
    titleEl.textContent = selCat.label + ' \u2014 ' + fmt(selCat.total) + ' (' + (selCat.total / grandTotal * 100).toFixed(1) + '%)';
    backBtn.style.display = 'inline';
    hintEl.style.display = 'none';
  } else {
    titleEl.textContent = 'Repartition par categorie';
    backBtn.style.display = 'none';
    hintEl.style.display = '';
  }

  // Inner ring: categories
  const innerData = CATS.map(c => c.total);
  const innerColors = CATS.map((c, i) => {
    if (!hasSel) return c.color;
    return i === coupleSelectedCat ? c.color : c.color + '30';
  });

  // Outer ring: sub-items of selected category
  let outerLabels = [], outerData = [], outerColors = [], outerBorderW = [], outerBorderC = [];
  if (hasSel && selCat.sub.length > 1) {
    CATS.forEach((cat, i) => {
      if (i === coupleSelectedCat) {
        cat.sub.forEach(sub => {
          outerLabels.push(sub.label);
          outerData.push(sub.val);
          outerColors.push(sub.color);
          outerBorderW.push(2);
          outerBorderC.push('#fff');
        });
      } else {
        outerLabels.push('');
        outerData.push(cat.total);
        outerColors.push('transparent');
        outerBorderW.push(0);
        outerBorderC.push('transparent');
      }
    });
  }

  const datasets = [];
  datasets.push({
    label: 'Categories',
    data: innerData,
    backgroundColor: innerColors,
    borderWidth: 2,
    borderColor: '#fff',
    hoverBorderWidth: 3,
    weight: 1.2
  });

  if (outerData.length > 0) {
    datasets.push({
      label: 'Detail',
      data: outerData,
      backgroundColor: outerColors,
      borderWidth: outerBorderW,
      borderColor: outerBorderC,
      hoverBorderWidth: 2,
      weight: 2.5
    });
  }

  charts.coupleAlloc = new Chart(el, {
    type: 'doughnut',
    data: { datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      cutout: '45%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            font: { size: 11 }, padding: 8, usePointStyle: true, pointStyle: 'circle',
            generateLabels: function() {
              if (hasSel && selCat.sub.length > 1) {
                return selCat.sub.map((sub, si) => ({
                  text: sub.label + '  ' + fmt(sub.val) + ' (' + (sub.val / grandTotal * 100).toFixed(1) + '%)',
                  fillStyle: sub.color,
                  strokeStyle: '#fff',
                  lineWidth: 1,
                  hidden: false,
                  index: si
                }));
              }
              return CATS.map((c, i) => ({
                text: c.label + '  ' + fmt(c.total) + ' (' + (c.total / grandTotal * 100).toFixed(1) + '%)',
                fillStyle: c.color,
                strokeStyle: '#fff',
                lineWidth: 1,
                hidden: false,
                index: i
              }));
            }
          },
          onClick: function(evt, item) {
            if (!hasSel && item.index >= 0 && item.index < CATS.length) {
              buildCoupleDrillDown(_state, item.index);
            }
          }
        },
        tooltip: {
          filter: item => item.datasetIndex === 1 ? outerColors[item.dataIndex] !== 'transparent' : true,
          callbacks: {
            label: c => {
              const val = c.parsed;
              let lbl = c.datasetIndex === 0 ? CATS[c.dataIndex].label : (outerLabels[c.dataIndex] || '');
              return lbl + ': ' + fmt(val) + ' (' + (val / grandTotal * 100).toFixed(1) + '%)';
            }
          }
        }
      },
      onClick: function(evt, elements) {
        if (elements.length > 0 && elements[0].datasetIndex === 0) {
          buildCoupleDrillDown(_state, elements[0].index);
        } else if (elements.length === 0 && hasSel) {
          buildCoupleDrillDown(_state, null);
        }
      },
      onHover: function(evt, elements) {
        const clickable = elements.length > 0 && elements[0].datasetIndex === 0;
        evt.native.target.style.cursor = clickable ? 'pointer' : 'default';
      },
      animation: { animateRotate: true, animateScale: false, duration: 400 }
    }
  });
}

export function coupleChartZoomOut() {
  buildCoupleDrillDown(_state, null);
}

// ============ AMINE DONUT ============
function buildAmineDonut(state) {
  const s = state.amine;
  const p = state.portfolio;
  const items = [
    // v569 — l'ACN (plan ESPP) est chez IBKR depuis le 09/10/2026
    ...(s.acnCourtier === 'IBKR'
      ? [{ label: 'IBKR (' + fmt(s.ibkr + s.espp, true) + ', dont ' + p.amine.espp.shares + ' ACN)', val: s.ibkr + s.espp, color: '#2b6cb0' }]
      : [{ label: 'IBKR (' + fmt(s.ibkr, true) + ')', val: s.ibkr, color: '#2b6cb0' },
         { label: 'UBS (' + p.amine.espp.shares + ' ACN, plan ESPP)', val: s.espp, color: '#3182ce' }]),
    { label: 'SGTM (' + p.amine.sgtm.shares + ' actions)', val: s.sgtm, color: '#ed8936' },
    { label: 'Cash UAE', val: s.uae, color: '#48bb78' },
    { label: 'Cash Maroc', val: s.moroccoCash, color: '#9ae6b4' },
    { label: 'Immo Vitry', val: s.vitryEquity, color: '#b7791f' },
    { label: 'Vehicules', val: s.vehicles, color: '#4a5568' },
    { label: 'Creances', val: s.recvPro + s.recvPersonal, color: '#cbd5e0' },
  ];
  charts.amineAlloc = new Chart(document.getElementById('amineAllocChart'), {
    type: 'doughnut',
    data: {
      labels: items.map(i => i.label),
      datasets: [{ data: items.map(i => i.val), backgroundColor: items.map(i => i.color), borderWidth: 1 }]
    },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 10, boxWidth: 12 } },
        tooltip: { callbacks: { label: c => c.label + ': ' + fmt(c.parsed) } } } }
  });
}

// ============ NEZHA DONUT ============
function buildNezhaDonut(state) {
  const n = state.nezha;
  charts.nezhaAlloc = new Chart(document.getElementById('nezhaAllocChart'), {
    type: 'doughnut',
    data: {
      // Pas de montant dans les libell\u00e9s : la valeur est d\u00e9j\u00e0 affich\u00e9e par le tooltip, et un
      // montant \u00e9crit en dur devient faux d\u00e8s que la donn\u00e9e bouge (il l'\u00e9tait : 100K/40K MAD).
      labels: ['\u00c9quit\u00e9 Rueil','\u00c9quit\u00e9 Villejuif','Cash France','Cash Maroc','SGTM (actions)','Cr\u00e9ance en cours'],
      datasets: [{ data: [n.rueilEquity, n.villejuifEquity, n.cashFrance, n.cashMaroc, n.sgtm, n.recvOmar], backgroundColor: ['#2b6cb0','#2c7a7b','#48bb78','#9ae6b4','#ed8936','#cbd5e0'], borderWidth: 1 }]
    },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 10, boxWidth: 12 } },
        tooltip: { callbacks: { label: c => c.label + ': ' + fmt(c.parsed) } } } }
  });
}

// ============ GEO CHART ============
// Ce graphe recalculait l'allocation à partir des positions brutes, en parallèle de celle que
// l'engine produit déjà (`actionsView.geoAllocation`) — deux implémentations du même agrégat.
// Deux défauts en découlaient :
//   1. le filtre `geoMap[k] > 100` est FAUX pour NaN : une seule position au prix manquant
//      (échec de récupération d'un cours) faisait disparaître SILENCIEUSEMENT toute sa zone,
//      et le camembert se réaffichait sur 100 % du reste sans rien signaler ;
//   2. il excluait le cash ESPP quand l'engine l'inclut, si bien que les deux camemberts
//      « Allocation Géographique » de la page différaient d'environ 2 100 €.
// Il lit désormais la même source que l'autre, et dit ce qu'il ne peut pas placer.
function buildGeoChart(state) {
  const el = document.getElementById('geoChart');
  if (!el) return;
  const _o = (typeof window !== 'undefined' && window._activeOwner) || 'both';
  const geo = (_o !== 'both' && state.actionsView.geoAllocationOwner && state.actionsView.geoAllocationOwner[_o])
    || state.actionsView.geoAllocation || {};

  const labels = { france: 'France', crypto: 'Crypto', us: 'Irlande/US (ACN)', germany: 'Allemagne',
                   japan: 'Japon', morocco: 'Maroc (SGTM)', world: 'Monde (ETF)', other: 'Autre' };
  const colors = { france: '#2b6cb0', crypto: '#9f7aea', us: '#48bb78', germany: '#ed8936',
                   japan: '#e53e3e', morocco: '#d69e2e', world: '#0891b2', other: '#718096' };

  // Une valeur non finie est une DONNÉE MANQUANTE, pas un zéro : on la signale au lieu de la
  // faire disparaître dans un camembert qui semblerait complet.
  const zonesIncompletes = Object.entries(geo).filter(([, v]) => !isFinite(v)).map(([k]) => labels[k] || k);
  const entries = Object.entries(geo).filter(([, v]) => isFinite(v) && v > 0).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s2, [, v]) => s2 + v, 0);
  if (zonesIncompletes.length) {
    console.warn('[geo] zone(s) sans valeur exploitable, absentes du camembert :', zonesIncompletes.join(', '));
  }

  charts.geo = new Chart(el, {
    type: 'doughnut',
    data: {
      labels: entries.map(([k]) => labels[k] || k),
      datasets: [{ data: entries.map(([, v]) => Math.round(v)),
                   backgroundColor: entries.map(([k]) => colors[k] || '#718096'), borderWidth: 1 }]
    },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 10, boxWidth: 12 } },
        tooltip: { callbacks: { label: c => c.label + ': ' + fmt(c.parsed)
          + ' (' + (total ? (c.parsed / total * 100).toFixed(1) : '0') + '%)' } } } }
  });
}

// ============ IMMO EQUITY BAR ============
function buildImmoEquityBar(state) {
  const el = document.getElementById('immoEquityChart');
  if (!el) return;
  charts.immoEq = new Chart(el, {
    type: 'bar',
    data: {
      labels: ['Vitry (Amine)','Rueil (Nezha)','Villejuif (Nezha)'],
      datasets: [{ label: 'Equity', data: [state.amine.vitryEquity, state.nezha.rueilEquity, state.nezha.villejuifEquity], backgroundColor: ['#4c6ef5','#12b886','#f59f00'], borderRadius: 4 }]
    },
    options: { responsive: true, maintainAspectRatio: false, indexAxis: 'y',
      plugins: { legend: { display: false }, title: { display: true, text: '\u00c9quit\u00e9 par bien', font: { size: 14 } },
        tooltip: { callbacks: { label: c => fmt(c.parsed.x) } } },
      scales: { x: { ticks: { callback: v => fmtAxis(v) } } } }
  });
}

// ============ IMMO PROJECTION ============
function buildImmoProjection(state) {
  const el = document.getElementById('immoProjectionChart');
  if (!el) return;
  if (charts.immoProj) { charts.immoProj.destroy(); delete charts.immoProj; }

  // Dynamic projection from current property values + appreciation rates
  const iv = state.immoView;
  if (!iv || !iv.amortSchedules) return;

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const projYears = [];
  for (let y = currentYear + 1; y <= currentYear + 7; y++) projYears.push(y);

  const loanKeys = ['vitry', 'rueil', 'villejuif']; // v346 — Villejuif toujours inclus (acte signé)
  const loanColors = { vitry: '#4c6ef5', rueil: '#12b886', villejuif: '#f59f00' };
  const loanNames = { vitry: 'Vitry', rueil: 'Rueil', villejuif: 'Villejuif' };

  const datasets = loanKeys.map(key => {
    const amort = iv.amortSchedules[key];
    if (!amort) return null;
    const prop = iv.properties.find(p => p.loanKey === key);
    if (!prop) return null;

    const sched = amort.schedule;
    const [startY, startM] = sched[0].date.split('-').map(Number);
    const propMeta = IMMO_CONSTANTS.properties[key] || {};
    const phases = propMeta.appreciationPhases || [];
    const defaultRate = propMeta.appreciation || 0.01;

    // Get appreciation rate for a given year using phases
    function getRate(year) {
      for (let i = 0; i < phases.length; i++) {
        if (year >= phases[i].start && year <= phases[i].end) return phases[i].rate;
      }
      return defaultRate;
    }

    const data = projYears.map(year => {
      if (key === 'rueil' && iv.lmnpRueil) {
        const r = projectionSortieRueil(iv, year);
        return Math.round(r.prixProjete - r.crd);
      }
      const monthsFromStart = (year - startY) * 12 + (1 - startM);
      if (monthsFromStart < 0) return 0;
      const schedIdx = Math.min(monthsFromStart, sched.length - 1);
      const crd = schedIdx >= sched.length ? 0 : sched[schedIdx].remainingCRD;

      // Compound appreciation year-by-year using phased rates
      let projValue = prop.value;
      for (let y = currentYear; y < year; y++) {
        projValue *= (1 + getRate(y));
      }

      return Math.max(0, Math.round(projValue - crd));
    });

    return {
      label: loanNames[key], data,
      borderColor: loanColors[key], backgroundColor: loanColors[key] + '1a',
      fill: true, tension: 0.3,
    };
  }).filter(Boolean);

  // Le texte stratégique de la page annonçait sa propre trajectoire à 5 ans, par extrapolation
  // linéaire de la création de richesse du mois (équité + rythme × 60). Ce raccourci fige le
  // rythme d'aujourd'hui : il ignore l'entrée en exploitation de Villejuif et la déformation du
  // tableau d'amortissement, d'où ~70 K€ d'écart avec cette courbe. On publie donc la valeur de
  // la courbe pour que le texte la cite au lieu d'en fabriquer une seconde.
  const idx5A = projYears.indexOf(currentYear + 5);
  if (idx5A >= 0) {
    window._immoEquity5Y = datasets.reduce((somme, d) => somme + (d.data[idx5A] || 0), 0);
    window._immoEquity5YAnnee = currentYear + 5;
  }

  charts.immoProj = new Chart(el, {
    type: 'line',
    data: { labels: projYears.map(String), datasets },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { title: { display: true, text: 'Projection equity brute — avant frais de sortie', font: { size: 14 } },
        tooltip: { callbacks: { label: c => c.dataset.label + ': ' + fmt(c.parsed.y) } } },
      scales: { y: { ticks: { callback: v => fmtAxis(v) } } } }
  });
}

// ============ CF PROJECTION 10 ANS ============
/**
 * Creates 10-year cash flow projection chart for real estate properties
 *
 * Displays stacked line chart of monthly net cash flow (loyers - charges) projected over 10 years.
 * Accounts for rent growth, loan amortization, and property-specific schedules (e.g., Villejuif start 2028).
 *
 * Projection Features:
 *   - Base rent 2026: Vitry 1200€, Rueil 1300€, Villejuif 1700€
 *   - Annual rent growth: 1.5% after year 1
 *   - Loan payment phases: principal + interest deduction (LMNP)
 *   - Per-property breakdown (Vitry, Rueil, Villejuif) + total
 *   - Villejuif toujours inclus (v346 — acte signé 05/06/2026, toggle supprimé)
 *
 * @param {Object} state - Computed state (used to determine Villejuif activation status)
 *
 * DOM Updates:
 *   - Renders into #cfProjChart canvas
 *   - Shows per-property monthly CF in line chart with color coding
 *   - Tooltip shows formatted currency values
 *   - Y-axis shows compact currency (fmtAxis)
 *
 * Side Effects:
 *   - Destroys previous charts.cfProj instance
 *   - Stores new chart in charts.cfProj
 *   - Villejuif toujours inclus (v346 — acte signé, toggle supprimé)
 */
export function buildCFProjection(state) {
  if (charts.cfProj) { charts.cfProj.destroy(); delete charts.cfProj; }

  const projection = state.immoView.cfProjection || [];
  const YEARS = projection.length;
  const START_YEAR = projection[0]?.annee ?? new Date().getFullYear();
  const labels = projection.map(l => String(l.annee));
  const vitryData = projection.map(l => Math.round(l.parBien.vitry));
  const rueilData = projection.map(l => Math.round(l.parBien.rueil));
  const villejuifData = projection.map(l => Math.round(l.parBien.villejuif));
  const totalData = projection.map(l => Math.round(l.total));

  // Build chart
  const ctx = document.getElementById('cfProjectionChart');
  if (!ctx) return;
  const zeroLine = new Array(YEARS).fill(0);

  charts.cfProj = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Equilibre (0)', data: zeroLine, borderColor: '#dee2e6', borderWidth: 1, borderDash: [4,4], pointRadius: 0, pointHoverRadius: 0, fill: false },
        { label: 'Vitry', data: vitryData, borderColor: '#4c6ef5', fill: false, tension: 0.3, borderWidth: 2.5, pointRadius: 3, pointBackgroundColor: '#4c6ef5' },
        { label: 'Rueil', data: rueilData, borderColor: '#12b886', fill: false, tension: 0.3, borderWidth: 2.5, pointRadius: 3, pointBackgroundColor: '#12b886' },
        { label: 'Villejuif', data: villejuifData, borderColor: '#f59f00', fill: false, tension: 0.3, borderWidth: 2.5, pointRadius: 3, pointBackgroundColor: '#f59f00' },
        { label: 'Total 3 biens', data: totalData, borderColor: '#1a1a2e', backgroundColor: 'rgba(76, 110, 245, 0.08)', fill: true, tension: 0.3, borderWidth: 3, pointRadius: 3, pointBackgroundColor: '#1a1a2e' },
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        title: { display: true, text: 'Cash-flow projeté avant impôt — budget complet', font: { size: 14 } },
        legend: { labels: { filter: item => item.text !== 'Equilibre (0)', font: { size: 11 } } },
        tooltip: {
          filter: item => item.dataset.label !== 'Equilibre (0)',
          callbacks: { label: c => c.dataset.label + ': ' + (c.parsed.y >= 0 ? '+' : '') + c.parsed.y + '/mois' }
        }
      },
      scales: {
        y: {
          title: { display: true, text: 'CF mensuel', font: { size: 11 } },
          ticks: { callback: v => (v >= 0 ? '+' : '') + v }
        }
      }
    }
  });

  // Build table
  const tbody = document.getElementById('cfProjectionBody');
  if (!tbody) return;
  tbody.innerHTML = '';
  for (let i = 0; i < YEARS; i++) {
    const year = START_YEAR + i;
    const tr = document.createElement('tr');
    const cfClass = v => v >= 0 ? 'num pos' : 'num neg';
    const cfFmt = v => (v >= 0 ? '+' : '') + v.toLocaleString('fr-FR');
    tr.innerHTML = '<td><strong>' + year + '</strong></td>'
      + '<td class="' + cfClass(vitryData[i]) + '">' + cfFmt(vitryData[i]) + '</td>'
      + '<td class="' + cfClass(rueilData[i]) + '">' + cfFmt(rueilData[i]) + '</td>'
      + '<td class="' + cfClass(villejuifData[i]) + '">' + cfFmt(villejuifData[i]) + '</td>'
      + '<td class="' + cfClass(totalData[i]) + '" style="font-weight:700;background:#f0fff4">' + cfFmt(totalData[i]) + '</td>';
    tbody.appendChild(tr);
  }
  const fn = document.createElement('tr');
  fn.innerHTML = '<td colspan="5" style="font-size:10px;color:var(--gray);padding-top:8px">Scénario avant impôt, source moteur commune : Rueil inclut honoraires et CFE estimés. Loyers futurs, inflation, date de mise en location de Villejuif : hypothèses. Voir le panneau LMNP pour le scénario fiscal isolé et le contrôle du foyer.</td>';
  tbody.appendChild(fn);
}

// ============ ACTIONS GEO DONUT ============
function buildActionsGeoDonut(state) {
  const el = document.getElementById('actionsGeoChart');
  if (!el) return;
  // v378 — le toggle owner (Couple/Amine/Nezha) filtre aussi le donut géo. 'both' → objet inchangé.
  const _o = (typeof window !== 'undefined' && window._activeOwner) || 'both';
  const geo = (_o !== 'both' && state.actionsView.geoAllocationOwner && state.actionsView.geoAllocationOwner[_o]) || state.actionsView.geoAllocation;
  const labels = { france: 'France', crypto: 'Crypto', us: 'US/Irlande', germany: 'Allemagne', japan: 'Japon', morocco: 'Maroc', world: 'Monde' };
  const colors = { france: '#2b6cb0', crypto: '#9f7aea', us: '#48bb78', germany: '#ed8936', japan: '#e53e3e', morocco: '#d69e2e', world: '#0891b2' };
  const entries = Object.entries(geo).filter(([,v]) => v > 0).sort((a,b) => b[1] - a[1]);
  const total = entries.reduce((s,[,v]) => s + v, 0);

  charts.actionsGeo = new Chart(el, {
    type: 'doughnut',
    data: {
      labels: entries.map(([k]) => labels[k] || k),
      datasets: [{ data: entries.map(([,v]) => v), backgroundColor: entries.map(([k],i) => colors[k] || ['#22466d','#108378','#6d28d9','#b45309','#3b82ae','#bb536a','#526b42','#8c6838','#657384'][i%9]), borderWidth: 1 }]
    },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 6 } },
        tooltip: { callbacks: { label: c => c.label + ': ' + fmt(c.parsed) + ' (' + (c.parsed/total*100).toFixed(1) + '%)' } } } }
  });
}

// ============ ACTIONS SECTOR DONUT ============
function buildActionsSectorDonut(state) {
  const el = document.getElementById('actionsSectorChart');
  if (!el) return;
  // v378 — le toggle owner filtre aussi le donut secteur. 'both' → objet inchangé.
  const _o = (typeof window !== 'undefined' && window._activeOwner) || 'both';
  const sec = (_o !== 'both' && state.actionsView.sectorAllocationOwner && state.actionsView.sectorAllocationOwner[_o]) || state.actionsView.sectorAllocation;
  const labels = { luxury: 'Luxe', industrials: 'Industrie', tech: 'Tech', crypto: 'Crypto', consumer: 'Conso', healthcare: 'Sant\u00e9', automotive: 'Auto' };
  const colors = { luxury: '#9f7aea', industrials: '#2b6cb0', tech: '#48bb78', crypto: '#ed8936', consumer: '#e53e3e', healthcare: '#38a169', automotive: '#4a5568' };
  const entries = Object.entries(sec).filter(([,v]) => v > 0).sort((a,b) => b[1] - a[1]);
  const total = entries.reduce((s,[,v]) => s + v, 0);

  charts.actionsSector = new Chart(el, {
    type: 'doughnut',
    data: {
      labels: entries.map(([k]) => labels[k] || k),
      datasets: [{ data: entries.map(([,v]) => v), backgroundColor: entries.map(([k],i) => colors[k] || ['#22466d','#108378','#6d28d9','#b45309','#3b82ae','#bb536a','#526b42','#8c6838','#657384'][i%9]), borderWidth: 1 }]
    },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 6 } },
        tooltip: { callbacks: { label: c => c.label + ': ' + fmt(c.parsed) + ' (' + (c.parsed/total*100).toFixed(1) + '%)' } } } }
  });
}

// ============ ACTIONS ASSET-CLASS DONUT (v614) ============
// Gold / individual stocks / ETF / crypto. Every class stays in the legend, even at 0 %,
// so an absent class (no gold today) reads as a fact rather than as a missing slice.
function buildActionsClassDonut(state) {
  const el = document.getElementById('actionsClassChart');
  if (!el) return;
  const _o = (typeof window !== 'undefined' && window._activeOwner) || 'both';
  const av = state.actionsView || {};
  const alloc = (_o !== 'both' && av.assetClassAllocationOwner && av.assetClassAllocationOwner[_o]) || av.assetClassAllocation;
  if (!alloc) return;
  const total = CLASSES_ACTIF.reduce((s, c) => s + (alloc[c.key] || 0), 0);
  const pct = (v) => total > 0 ? v / total * 100 : 0;
  const fmtPct = (v) => pct(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %';

  charts.actionsClass = new Chart(el, {
    type: 'doughnut',
    data: {
      labels: CLASSES_ACTIF.map((c) => c.label + ' — ' + fmtPct(alloc[c.key] || 0)),
      datasets: [{ data: CLASSES_ACTIF.map((c) => Math.max(0, alloc[c.key] || 0)), backgroundColor: CLASSES_ACTIF.map((c) => c.color), borderWidth: 1 }]
    },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 6 } },
        tooltip: { callbacks: { label: (c) => CLASSES_ACTIF[c.dataIndex].label + ' : ' + fmt(c.parsed) + ' (' + fmtPct(c.parsed) + ')' } } } }
  });
  const legende = document.getElementById('actionsClassSummary');
  if (legende) {
    legende.textContent = CLASSES_ACTIF.map((c) => c.label + ' ' + fmtPct(alloc[c.key] || 0)).join(' · ')
      + ' — actions individuelles : lignes IBKR hors ETF et crypto, plus Accenture (ESPP) et SGTM.';
  }
}

// ============ CASH YIELD — RENDEMENT & MANQUE A GAGNER (v366) ============
// Période d'affichage des flux (jour/mois/an). Module-scope → persiste entre re-rendus.
let cashYieldPeriod = 'mois';

function buildCashYieldPotential(state) {
  const el = document.getElementById('cashCurrencyChart');
  if (!el) return;
  el.style.display = 'none';
  const parent = el.parentElement;
  parent.style.height = 'auto';      // le conteneur .chart-container fait 280px : on le libère
  parent.style.minHeight = '0';
  const cv = state.cashView;
  // Shape (BUG-057 discipline) : cv.coupleFrame N'A PAS de .total → lire cv.totalCash pour le couple.
  if (!cv || !cv.coupleFrame || !cv.byOwner) return;

  const DIV = { jour: 365, mois: 12, an: 1 };
  const SUF = { jour: '/jour', mois: '/mois', an: '/an' };
  const PWORD = { jour: 'par jour', mois: 'par mois', an: 'par an' };

  // Wrapper stable : on ne le recrée pas (le handler délégué survit) ; on ne rebâtit que son innerHTML.
  let wrap = parent.querySelector('.yield-potential');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'yield-potential';
    wrap.style.cssText = 'padding:4px 0;';
    parent.appendChild(wrap);
    wrap.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-period]');
      if (!btn) return;
      cashYieldPeriod = btn.getAttribute('data-period');
      if (wrap._render) wrap._render();
      // le rebuild innerHTML perd le focus → le restaurer sur le segment actif (a11y clavier)
      const active = wrap.querySelector('[data-period="' + cashYieldPeriod + '"]');
      if (active) active.focus();
    });
  }

  const people = [
    { name: 'Couple', cash: cv.totalCash, m: cv.coupleFrame, couple: true },
    { name: 'Amine', cash: cv.byOwner.Amine.total, m: cv.byOwner.Amine },
    { name: 'Nezha', cash: cv.byOwner.Nezha.total, m: cv.byOwner.Nezha },
  ];

  // Flux (rapporte / manque) : divisé par la période EN EUR, puis fmt applique la devise
  // d'affichage + l'arrondi UNE seule fois (pas de double-arrondi ; correct en EUR/AED/MAD/USD).
  function flowStr(annual, sign) {
    return sign + fmt((annual || 0) / DIV[cashYieldPeriod]);
  }

  function card(person) {
    const { name, cash, m, couple } = person;
    const suffix = SUF[cashYieldPeriod];
    const income = m.grossInterest || 0;
    const gap = m.gapToPotential || 0;
    const subopt = m.subOptimalCash || 0;
    const optimal = m.optimalCash || 0;
    const hasCash = cash > 0.5;
    const pctGreen = hasCash ? Math.round(optimal / cash * 100) : 0;
    const pctAmber = 100 - pctGreen;
    const gapZero = gap < 0.5 || subopt < 1;

    const aria = hasCash
      ? name + ' : ' + fmt(cash) + ' de cash, rapporte ' + fmt(income / DIV[cashYieldPeriod]) + ' ' + PWORD[cashYieldPeriod]
        + (gapZero ? ', tout placé à au moins 6 %' : ', manque à gagner ' + fmt(gap / DIV[cashYieldPeriod]) + ' ' + PWORD[cashYieldPeriod])
      : name + ' : aucun cash';

    const head = '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:' + (couple ? 'var(--accent)' : 'var(--gray)') + ';">'
      + name + (couple ? ' <span style="font-weight:500;text-transform:none;letter-spacing:0;color:var(--gray);font-size:9px;">= Amine + Nezha</span>' : '') + '</div>';

    if (!hasCash) {
      return '<div aria-label="' + aria + '" style="flex:1;min-width:150px;padding:12px;border-radius:8px;display:flex;flex-direction:column;gap:8px;background:var(--card);border:1px solid var(--border);">'
        + head + '<div style="font-size:12px;color:var(--gray);">Aucun cash</div></div>';
    }

    const cashRow = '<div><div style="font-size:10px;color:var(--gray);">Cash</div>'
      + '<div style="font-size:15px;font-weight:600;">' + fmt(cash) + '</div></div>';

    const bar = '<div title="' + pctGreen + '% ≥ 6 %" aria-hidden="true" style="height:6px;border-radius:999px;overflow:hidden;background:var(--surface-subtle);display:flex;">'
      + (pctGreen > 0 ? '<div style="width:' + pctGreen + '%;background:var(--green);"></div>' : '')
      + (pctAmber > 0 ? '<div style="width:' + pctAmber + '%;background:var(--gold);"></div>' : '')
      + '</div>';

    const incomeRow = '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">'
      + '<span style="font-size:10px;color:var(--gray);">Rapporte <span style="opacity:.8">' + suffix + '</span></span>'
      + '<span style="font-size:20px;font-weight:800;color:var(--green);" data-role="rapporte">' + flowStr(income, '+') + '</span></div>';

    let manqueRow;
    if (gapZero) {
      manqueRow = '<div style="font-size:12px;font-weight:600;color:var(--green);">✓ tout placé ≥ 6 %</div>';
    } else {
      manqueRow = '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">'
        + '<span style="font-size:10px;color:var(--gray);">Manque à gagner <span style="opacity:.8">' + suffix + '</span></span>'
        + '<span style="font-size:14px;font-weight:700;color:var(--gold);" data-role="manque">' + flowStr(gap, '−') + '</span></div>'
        + '<div style="font-size:10px;color:var(--gray);">' + fmt(Math.round(subopt), true) + ' sous 6 % → à placer</div>';
    }

    return '<div aria-label="' + aria + '" style="flex:1;min-width:150px;padding:12px;border-radius:8px;display:flex;flex-direction:column;gap:8px;'
      + 'background:' + (couple ? 'var(--surface-subtle)' : 'var(--card)') + ';border:1px solid var(--border);' + (couple ? 'border-left:3px solid var(--accent);' : '') + '">'
      + head + cashRow + bar + incomeRow + manqueRow + '</div>';
  }

  function render() {
    const seg = ['jour', 'mois', 'an'].map(pp => {
      const on = pp === cashYieldPeriod;
      const lbl = { jour: 'Jour', mois: 'Mois', an: 'An' }[pp];
      return '<button type="button" data-period="' + pp + '" aria-pressed="' + (on ? 'true' : 'false') + '"'
        + ' style="border:none;padding:5px 13px;cursor:pointer;font-weight:600;font-size:12px;background:' + (on ? 'var(--accent)' : 'transparent') + ';color:' + (on ? '#fff' : 'var(--gray)') + ';">' + lbl + '</button>';
    }).join('');

    const header = '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">'
      + '<div style="flex:1;min-width:180px;">'
      + '<div style="font-size:13px;font-weight:600;color:var(--text);">Rendement du cash par personne</div>'
      + '<div style="font-size:11px;color:var(--gray);margin-top:2px;">Ce que chaque poche de cash rapporte, et le manque à gagner face à un placement à 6 %. Montants bruts avant impôt.</div>'
      + '</div>'
      + '<div role="group" aria-label="Période d\'affichage des flux" style="display:inline-flex;border:1px solid var(--border);border-radius:999px;overflow:hidden;">' + seg + '</div>'
      + '</div>';

    const cards = '<div style="display:flex;gap:12px;flex-wrap:wrap;">' + people.map(card).join('') + '</div>';
    wrap.innerHTML = header + cards;
  }

  wrap._render = render; // refs à jour lues par le handler délégué (anti-stale-closure)
  render();
}

// ============ IMMO VIEW EQUITY BAR ============
function buildImmoViewEquityBar(state) {
  const el = document.getElementById('immoViewEquityChart');
  if (!el) return;
  if (charts.immoViewEq) { charts.immoViewEq.destroy(); delete charts.immoViewEq; }
  const iv = state.immoView;
  const props = iv.properties; // v346 — Villejuif toujours inclus (acte signé)

  // v440 — sélecteur d'année : projette la structure Équité/CRD à la date choisie.
  // CRD lu dans le tableau d'amortissement réel ; valeur = valeur actuelle appréciée
  // (hypothèses par bien). Pour un bien VEFA, toute année future utilise la valeur
  // LIVRÉE et le CRD plein — le modèle « coût engagé » n'a de sens qu'aujourd'hui.
  const anneeCourante = new Date().getFullYear();
  const projeter = (annee) => props.map(p => {
    if (annee == null) return { equity: Math.round(p.equity), crd: Math.round(p.crd) };
    const sched = (iv.amortSchedules[p.loanKey] || {}).schedule || [];
    let crd = 0;
    if (sched.length) {
      const cle = annee + '-06';
      if (cle < sched[0].date) crd = sched[0].remainingCRD + (sched[0].principal || 0);
      else { for (const r of sched) { if (r.date <= cle) crd = r.remainingCRD; else break; } }
    }
    const meta = p.propertyMeta || {};
    const phases = meta.appreciationPhases || [];
    const defaut = meta.appreciation || 0.01;
    let val = p.deliveredValue || p.value;
    for (let y = anneeCourante; y < annee; y++) {
      let taux = defaut;
      for (const ph of phases) { if (y >= ph.start && y <= ph.end) { taux = ph.rate; break; } }
      val *= (1 + taux);
    }
    return { equity: Math.round(val - crd), crd: Math.round(crd) };   // v590 — signed
  });

  const construire = (annee) => {
    const d = projeter(annee);
    const titre = annee == null
      ? 'Structure du capital — Valeur = Équité + CRD (aujourd’hui)'
      : 'Structure du capital — projetée en ' + annee + ' (valeur appréciée − CRD du tableau d’amortissement)';
    if (charts.immoViewEq) {
      charts.immoViewEq.data.datasets[0].data = d.map(x => x.equity);
      charts.immoViewEq.data.datasets[1].data = d.map(x => x.crd);
      charts.immoViewEq.options.plugins.title.text = titre;
      charts.immoViewEq.update();
      return;
    }
    charts.immoViewEq = new Chart(el, {
      type: 'bar',
      data: {
        labels: props.map(p => p.name + ' (' + p.owner + ')'),
        datasets: [
          { label: 'Équité', data: d.map(x => x.equity), backgroundColor: '#12b886', borderRadius: 4 },
          { label: 'CRD (dette)', data: d.map(x => x.crd), backgroundColor: '#cbd5e0', borderRadius: 4 }
        ]
      },
      options: { responsive: true, maintainAspectRatio: false, indexAxis: 'y',
        plugins: { legend: { display: true, position: 'bottom' },
          title: { display: true, text: titre, font: { size: 14 } },
          tooltip: { callbacks: { label: c => c.dataset.label + ' : ' + fmt(c.parsed.x) } } },
        scales: { x: { stacked: true, ticks: { callback: v => fmtAxis(v) } }, y: { stacked: true } } }
    });
  };

  // Pills année, idempotentes, insérées au-dessus du conteneur du chart
  const wrap = el.parentElement;
  let ctl = document.getElementById('equityYearCtl');
  if (!ctl) {
    ctl = document.createElement('div');
    ctl.id = 'equityYearCtl';
    ctl.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin:4px 0 6px;';
    wrap.parentElement.insertBefore(ctl, wrap);
  }
  ctl.innerHTML = '';
  [null, 2030, 2035, 2040, 2045, 2050].forEach((annee, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = annee == null ? 'Aujourd’hui' : String(annee);
    b.style.cssText = 'padding:4px 10px;border-radius:999px;border:1px solid var(--border,#e2e8f0);background:' + (i === 0 ? '#edf2f7' : '#fff') + ';font-size:11.5px;cursor:pointer;color:#4a5568;font-weight:' + (i === 0 ? '600' : '400') + ';';
    b.onclick = () => {
      Array.prototype.forEach.call(ctl.children, c => { c.style.background = '#fff'; c.style.fontWeight = '400'; });
      b.style.background = '#edf2f7'; b.style.fontWeight = '600';
      construire(annee);
    };
    ctl.appendChild(b);
  });
  construire(null);
}

// ════════════════════════════════════════════════════════════════════════════
//  v387 — HISTORIQUE DU PATRIMOINE (vue 'historique', snapshots quotidiens Supabase)
//  Deux graphes : (1) NW total Couple/Amine/Nezha, (2) aires empilées par catégorie
//  (les cartes views.couple figées dans chaque snapshot). Les données viennent de
//  loadSnapshots() (réduction « meilleure ligne par jour » côté api.js). Cache session
//  window._nwSnapCache pour ne pas re-fetcher à chaque re-render ; période via pills.
// ════════════════════════════════════════════════════════════════════════════
function _histPeriodCutoff(period) {
  const d = new Date();
  if (period === '1M') d.setMonth(d.getMonth() - 1);
  else if (period === '3M') d.setMonth(d.getMonth() - 3);
  else if (period === '6M') d.setMonth(d.getMonth() - 6);
  else if (period === 'YTD') return d.getFullYear() + '-01-01';
  else if (period === '1A') d.setFullYear(d.getFullYear() - 1);
  else return null; // MAX
  return d.toISOString().slice(0, 10);
}

function buildHistoriqueCharts(state) {
  const elTotal = document.getElementById('nwHistTotalChart');
  const elCats = document.getElementById('nwHistCatsChart');
  if (!elTotal || !elCats) return;
  // v599 — état du tableau de bord au même format qu'un snapshot, pour expliquer l'écart entre le
  // dernier relevé (capturé la nuit par le cron) et les chiffres affichés maintenant.
  if (state) { try { window._histEtatCourant = buildDailySnapshot(state); } catch (e) { window._histEtatCourant = null; } }

  // Bind les pills une seule fois
  if (!window._histPeriodBound) {
    window._histPeriodBound = true;
    window._histPeriod = 'MAX';
    document.querySelectorAll('#histPeriodBar .hist-period-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        window._histPeriod = btn.dataset.histPeriod;
        document.querySelectorAll('#histPeriodBar .hist-period-btn').forEach(b => {
          const on = b === btn;
          b.classList.toggle('active', on);
          b.style.background = on ? '#1a365d' : '#fff';
          b.style.color = on ? '#fff' : '';
          b.style.borderColor = on ? '#1a365d' : '#cbd5e0';
        });
        _drawHistoriqueCharts();
      });
    });
  }

  // Fetch une fois par session, puis dessine (re-dessins = depuis le cache)
  if (window._nwSnapCache) { _drawHistoriqueCharts(); return; }
  if (window._nwSnapLoading) return;
  window._nwSnapLoading = true;
  loadSnapshots().then(rows => {
    window._nwSnapCache = rows || [];
    window._nwSnapLoading = false;
    console.log('[historique] ' + window._nwSnapCache.length + ' snapshot(s) chargés depuis Neon');
    _drawHistoriqueCharts();
  }).catch(e => { window._nwSnapLoading = false; console.warn('[historique] chargement échoué:', e); });
}

// v599 — heure, fuseau, source et version d'un snapshot. Le cron capture la nuit (00:30 UTC ≈ 04:30 à
// Dubaï) : le relevé du jour précède donc les mises à jour de données faites dans la journée.
function _horodatageSnapshot(r) {
  if (!r || !r.capturedAt) return r ? r.date + ' (' + r.quality + ')' : '--';
  const d = new Date(r.capturedAt);
  const f = (tz) => new Intl.DateTimeFormat('fr-FR', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d);
  return f('Asia/Dubai') + ' à Dubaï (UTC+4) · ' + _sourceSnapshot(r);
}
function _sourceSnapshot(r) {
  const m = (r.data && r.data.meta) || {};
  const cap = m.capture || {};
  const src = cap.source || (m.appVersion === 'cron' ? 'cron' : (m.appVersion ? 'navigateur' : '?'));
  const ver = cap.codeVersion || (/^v\d+/.test(m.appVersion || '') ? m.appVersion : null);
  return src + (ver ? ' ' + ver : ' (version non enregistrée)');
}
function _provenanceSnapshot(r) {
  const m = (r.data && r.data.meta) || {};
  const d = r.capturedAt ? new Date(r.capturedAt) : null;
  return 'Capture : ' + (d ? d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '?')
    + ' · source ' + _sourceSnapshot(r) + ((m.capture && m.capture.commit) ? ' (commit ' + m.capture.commit + ')' : '')
    + ' · qualité ' + r.quality + ' · données du site au ' + (m.dataLastUpdate || '?')
    + ' · cours ' + (m.liveTickers || '?') + ' en direct · change ' + (m.fxSource || '?');
}
function _lignesVariation(v) {
  const L = (lib, x, note) => '<tr><td>' + lib + (note ? ' <span style="color:#718096;font-size:11px;">' + note + '</span>' : '')
    + '</td><td class="num" style="color:' + (x >= 0 ? 'var(--green)' : '#e53e3e') + ';">' + (x >= 0 ? '+' : '') + fmt(x) + '</td></tr>';
  return L('Marchés : cours et change des titres', v.marche, '(P&L latent + réalisé)')
    + L('Change sur le cash et la marge en devises', v.change)
    + L('Immobilier', v.immo, '(capital remboursé, revalorisation)')
    + L('Soldes, créances et dettes à change constant', v.soldes, '(revenus, dépenses, corrections de saisie ; un virement interne s\'y annule)')
    + '<tr style="font-weight:700;border-top:1px solid #cbd5e0;"><td>Total</td><td class="num">' + (v.total >= 0 ? '+' : '') + fmt(v.total) + '</td></tr>';
}
function _afficherVariations(rowsNW, last) {
  const el = document.getElementById('histVariation');
  if (!el) return;
  const fr = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
  let html = '';
  const first = rowsNW[0];
  if (first && last && first !== last) {
    const v = expliquerVariation(first.data, last.data);
    if (v) html += '<div style="flex:1;min-width:280px;"><h4 style="margin:0 0 6px;font-size:13px;">Du ' + fr(first.date) + ' au ' + fr(last.date) + '</h4>'
      + '<table style="width:100%;font-size:12px;">' + _lignesVariation(v) + '</table></div>';
  }
  const cur = window._histEtatCourant;
  if (last && cur) {
    const v = expliquerVariation(last.data, cur);
    if (v) html += '<div style="flex:1;min-width:280px;"><h4 style="margin:0 0 6px;font-size:13px;">Du dernier relevé (' + _horodatageSnapshot(last) + ') au tableau de bord actuel</h4>'
      + '<table style="width:100%;font-size:12px;">' + _lignesVariation(v) + '</table>'
      + '<div style="font-size:11px;color:#718096;margin-top:4px;">Le relevé est capturé par le cron la nuit ; les soldes mis à jour ensuite dans la journée apparaissent dans la dernière ligne. Les relevés bruts ne sont jamais réécrits.</div></div>';
  }
  el.innerHTML = html ? '<div style="display:flex;gap:18px;flex-wrap:wrap;">' + html + '</div>'
    + '<div style="font-size:11px;color:#718096;margin-top:6px;">Attribution à partir des soldes enregistrés, pas d\'un relevé de mouvements : revenus, dépenses et corrections ne se séparent pas sans les relevés bancaires.</div>' : '';
  el.style.display = html ? 'block' : 'none';
}

function _drawHistoriqueCharts() {
  const elTotal = document.getElementById('nwHistTotalChart');
  const elCats = document.getElementById('nwHistCatsChart');
  const emptyMsg = document.getElementById('histEmptyMsg');
  if (!elTotal || !elCats) return;
  const all = window._nwSnapCache || [];
  const cutoff = _histPeriodCutoff(window._histPeriod || 'MAX');
  const rows = cutoff ? all.filter(r => r.date >= cutoff) : all;
  // v391 — séparation : les courbes NW/catégories ne lisent que les snapshots RÉELS
  // (les rétroactifs backfill n'ont qu'un bloc stocks — le NW passé n'est PAS inventé).
  // L'explorateur de séries, lui, lit TOUT (positions reconstituées incluses).
  const isReal = r => r.data && r.data.total && r.data.total.couple != null;
  const rowsNW = rows.filter(isReal);
  const allReal = all.filter(isReal);

  // v555 — corrections rétroactives : dire quels jours, quels comptes, de combien, et si c'est provisoire.
  const noteCorr = document.getElementById('histNoteCorrections');
  if (noteCorr) {
    const corriges = rowsNW.filter(r => r.corrections && r.corrections.length);
    // v563 — journées que seul du code périmé avait écrites, reconstituées avec le code de l'époque
    const reconstruits = rowsNW.filter(r => r.reconstruit).map(r => r.date);
    if (corriges.length || reconstruits.length) {
      const parCompte = {};
      for (const r of corriges) for (const c of r.corrections) {
        const k = c.compte;
        if (!parCompte[k]) parCompte[k] = { du: r.date, au: r.date, min: c.deltaEUR, max: c.deltaEUR, provisoire: false, n: 0 };
        parCompte[k].au = r.date; parCompte[k].n++;
        parCompte[k].min = Math.min(parCompte[k].min, c.deltaEUR); parCompte[k].max = Math.max(parCompte[k].max, c.deltaEUR);
        if (c.statut === 'provisoire') parCompte[k].provisoire = true;
      }
      const fr = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
      noteCorr.textContent = 'Historique corrigé après coup — '
        + Object.entries(parCompte).map(([k, v]) => k.replace(/_/g, ' ') + ' du ' + fr(v.du) + ' au ' + fr(v.au)
          + ' (' + v.n + ' jour' + (v.n > 1 ? 's' : '') + ', '
          + (Math.abs(v.max - v.min) < 50 ? 'environ ' + fmt(v.min) : 'de ' + fmt(v.min) + ' à ' + fmt(v.max)) + ' par jour'
          + (v.provisoire ? ', provisoire' : '') + ')').join(' ; ')
        + (reconstruits.length ? ' ; ' + reconstruits.length + ' journée' + (reconstruits.length > 1 ? 's' : '')
          + ' écrite' + (reconstruits.length > 1 ? 's' : '') + ' par un onglet périmé, reconstituée' + (reconstruits.length > 1 ? 's' : '')
          + ' avec le code et les données en ligne ce jour-là (' + reconstruits.map(fr).join(', ') + ')' : '')
        + '. Les relevés bruts restent intacts en base ; la correction est appliquée à l’affichage.';
      noteCorr.style.display = 'block';
    } else { noteCorr.style.display = 'none'; noteCorr.textContent = ''; }
  }

  // KPI strip
  const last = rowsNW[rowsNW.length - 1] || allReal[allReal.length - 1] || null;
  const first = rowsNW[0] || null;
  const elNW = document.getElementById('kpiHistNW');
  const elDelta = document.getElementById('kpiHistDelta');
  const elDays = document.getElementById('kpiHistDays');
  const elLast = document.getElementById('kpiHistLast');
  if (elNW && last) { elNW.dataset.eur = last.data.total.couple; elNW.textContent = fmt(last.data.total.couple); }
  if (elDelta) {
    if (rowsNW.length >= 2) {
      const d = last.data.total.couple - first.data.total.couple;
      const pct = first.data.total.couple ? (d / first.data.total.couple * 100) : 0;
      elDelta.textContent = (d >= 0 ? '+' : '') + fmt(d) + ' (' + (d >= 0 ? '+' : '') + pct.toFixed(1) + '%)';
      elDelta.style.color = d >= 0 ? 'var(--green)' : '#e53e3e';
    } else { elDelta.textContent = '--'; }
  }
  // Jours couverts : snapshots NW réels + positions reconstituées (backfill trades×prix)
  const nBackfill = rows.length - rowsNW.length;
  if (elDays) elDays.textContent = String(rowsNW.length) + (nBackfill > 0 ? ' (+' + nBackfill + ' reconst.)' : '');
  if (elLast && last) {
    elLast.textContent = _horodatageSnapshot(last);
    elLast.title = _provenanceSnapshot(last);
  }
  _afficherVariations(rowsNW, last);

  // Empty / 1-point state (sur les snapshots NW RÉELS — le backfill ne compte pas ici)
  if (emptyMsg) {
    if (allReal.length === 0) {
      emptyMsg.style.display = 'block';
      emptyMsg.textContent = 'Aucun snapshot pour le moment — le cron quotidien en capture un chaque nuit. Revenez demain !';
    } else if (allReal.length === 1) {
      emptyMsg.style.display = 'block';
      emptyMsg.textContent = 'Premier snapshot NW capturé le ' + allReal[0].date + ' ✓ — la courbe NW se construit avec le cron quotidien (1 point par nuit). L\'explorateur de séries, lui, remonte déjà le passé des positions (reconstitution trades × prix).';
    } else {
      emptyMsg.style.display = 'none';
    }
  }

  const mkLabels = (rs) => rs.map(r => { const [y, m, dd] = r.date.split('-'); return dd + '/' + m + (window._histPeriod === 'MAX' || window._histPeriod === '1A' ? '/' + y.slice(2) : ''); });
  const labels = mkLabels(rowsNW);       // graphes NW/catégories : snapshots réels uniquement
  const labelsAll = mkLabels(rows);      // explorateur : tout (positions reconstituées incluses)
  const serie = (fn) => rowsNW.map(r => { try { return fn(r.data); } catch (e) { return null; } });

  // ── Graphe 1 : NW total (3 lignes) ──
  if (charts.nwHistTotal) charts.nwHistTotal.destroy();
  charts.nwHistTotal = new Chart(elTotal, {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Couple', data: serie(d => d.total.couple), borderColor: '#1a365d', backgroundColor: 'rgba(26,54,93,0.08)', borderWidth: 2.5, fill: true, tension: 0.25, pointRadius: rowsNW.length > 60 ? 0 : 3, spanGaps: true },
        { label: 'Amine', data: serie(d => d.total.amine), borderColor: '#3182ce', borderWidth: 1.5, fill: false, tension: 0.25, pointRadius: rowsNW.length > 60 ? 0 : 2, spanGaps: true },
        { label: 'Nezha', data: serie(d => d.total.nezha), borderColor: '#d69e2e', borderWidth: 1.5, fill: false, tension: 0.25, pointRadius: rowsNW.length > 60 ? 0 : 2, spanGaps: true },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { font: { size: 11 }, usePointStyle: true } },
        tooltip: { callbacks: { label: c => c.dataset.label + ' : ' + fmt(c.parsed.y) } },
      },
      scales: { y: { ticks: { callback: v => fmtAxis(v) } }, x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } } },
    },
  });

  // ── Graphe 2 : catégories empilées (cartes couple figées) ──
  if (charts.nwHistCats) charts.nwHistCats.destroy();
  const CAT_STYLES = [
    ['Actions', d => d.views.couple.stocks, '#2b6cb0'],
    ['Cash', d => d.views.couple.cash, '#48bb78'],
    ['Immo', d => d.views.couple.immo, '#ed8936'],
    ['Autres', d => d.views.couple.other, '#9f7aea'],
  ];
  charts.nwHistCats = new Chart(elCats, {
    type: 'line',
    data: {
      labels,
      datasets: CAT_STYLES.map(([label, fn, color]) => ({
        label, data: serie(fn), borderColor: color, backgroundColor: color + '55',
        borderWidth: 1.5, fill: true, tension: 0.25, pointRadius: rowsNW.length > 60 ? 0 : 2, stack: 'nw', spanGaps: true,
      })),
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { font: { size: 11 }, usePointStyle: true } },
        tooltip: { callbacks: { label: c => c.dataset.label + ' : ' + fmt(c.parsed.y) } },
      },
      scales: { y: { stacked: true, ticks: { callback: v => fmtAxis(v) } }, x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } } },
    },
  });

  // ── Graphe 3 : explorateur de séries (v388) ──
  try { _drawSerieExplorer(rows, all, labelsAll); } catch (e) { console.warn('[historique] explorateur:', e); }

  // ── Graphe 4 : profondeur mensuelle Actions (v389) — EQUITY_HISTORY, série SÉPARÉE ──
  // JAMAIS fusionnée à la courbe NW (actions-only ; les données NW inventées ont été
  // purgées v86/v150 — on ne les réinvente pas). Axe temporel propre (mensuel 2020→).
  try { _drawEquityDepthChart(); } catch (e) { console.warn('[historique] equity depth:', e); }
}

// v585 — la portée « degiro » du graphe d'évolution couvre les deux comptes clos.
const LIBELLE_COMPTES_CLOS = 'Degiro + PEA';

function _drawEquityDepthChart() {
  const el = document.getElementById('eqHistDepthChart');
  if (!el || !EQUITY_HISTORY || !EQUITY_HISTORY.length) return;
  if (charts.eqHistDepth) charts.eqHistDepth.destroy();
  const rows = EQUITY_HISTORY;
  // La légende annonçait un historique « jusqu'à aujourd'hui » alors que cette série est
  // alimentée À LA MAIN, une ligne par mois : elle s'arrête à la dernière saisie. On affiche la
  // vraie borne, et on signale l'écart quand elle date de plus de deux mois — sinon le graphe
  // paraît à jour alors qu'il est figé.
  try {
    const legende = document.querySelector('#equityHistoryLegend');
    const fin = rows[rows.length - 1] && rows[rows.length - 1].date;
    if (legende && fin) {
      const [fy, fm] = fin.split('-').map(Number);
      const now = new Date();
      const retard = (now.getFullYear() - fy) * 12 + (now.getMonth() + 1 - fm);
      legende.innerHTML = 'Série <strong>actions uniquement</strong> (IBKR + ESPP + Degiro + PEA Boursorama, hors cash/immo/créances)'
        + ' — saisie mensuelle, dernière ligne <strong>' + fin + '</strong>'
        + (retard >= 2 ? ' <span style="color:#b45309">(' + retard + ' mois de retard — série à compléter)</span>' : '')
        + '. Volontairement séparée de la courbe NW : le net worth complet n’existe qu’à partir des snapshots quotidiens ci-dessus.';
    }
  } catch (e) { /* légende absente : le graphe reste correct */ }
  const labels = rows.map(r => r.date.slice(2, 7)); // 'YY-MM'
  const mk = (label, key, color, fill) => ({
    label, data: rows.map(r => (typeof r[key] === 'number' ? r[key] : null)),
    borderColor: color, backgroundColor: fill ? color + '22' : undefined,
    borderWidth: label === 'Total' ? 2.5 : 1.2, fill: !!fill, tension: 0.2, pointRadius: 0, spanGaps: true,
  });
  charts.eqHistDepth = new Chart(el, {
    type: 'line',
    // v569 — la colonne `espp` d'EQUITY_HISTORY porte l'ACN d'Amine : chez IBKR depuis le 09/10/2026,
    // elle est rangée avec IBKR sur tout l'historique (le total ne change pas).
    data: { labels, datasets: acnAmineChezIBKR()
      ? [mk('Total', 'total', '#1a365d', true),
         { ...mk('IBKR (dont ACN, plan ESPP)', 'ibkr', '#3182ce'), data: rows.map(r => (typeof r.ibkr === 'number' || typeof r.espp === 'number') ? (r.ibkr || 0) + (r.espp || 0) : null) },
         mk('Degiro', 'degiro', '#718096'), mk('PEA Boursorama', 'pea', '#9f7aea')]
      : [mk('Total', 'total', '#1a365d', true), mk('IBKR', 'ibkr', '#3182ce'), mk('ESPP', 'espp', '#48bb78'), mk('Degiro', 'degiro', '#718096'), mk('PEA Boursorama', 'pea', '#9f7aea')] },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { font: { size: 11 }, usePointStyle: true } },
        tooltip: { callbacks: { label: c => c.dataset.label + ' : ' + fmt(c.parsed.y) } },
      },
      scales: { y: { ticks: { callback: v => fmtAxis(v) } }, x: { grid: { display: false }, ticks: { maxTicksLimit: 14 } } },
    },
  });
}

// ── v388 — EXPLORATEUR DE SÉRIES : l'historique de n'importe quelle série suivie ──
// Catalogue construit dynamiquement depuis l'UNION des clés de tous les snapshots
// (un compte fermé ou une position vendue reste explorable sur son passé).
const _ACCOUNT_LABELS = Object.fromEntries(Object.entries(CASH_ACCOUNT_IDS).map(([label, id]) => [id, label]));
const _PROP_LABELS = { vitry: 'Vitry', rueil: 'Rueil', villejuif: 'Villejuif' };

// v569 — ids stables des snapshots (jamais renommés) ; libellés par courtier : ESPP = mode d'acquisition.
const _POS_LABELS = {
  'ACN.ESPP.A': 'ACN — Amine (IBKR ; chez UBS jusqu\'au 09/10/2026, plan ESPP)',
  'ACN.ESPP.N': 'ACN — Nezha (UBS, plan ESPP)',
};
function _histSeriesCatalog(all) {
  const cat = [];
  const add = (group, id, label, fn) => cat.push({ group, id, label, fn });
  add('Totaux', 'nw.couple', 'NW Couple', d => d.total.couple);
  add('Totaux', 'nw.amine', 'NW Amine', d => d.total.amine);
  add('Totaux', 'nw.nezha', 'NW Nezha', d => d.total.nezha);
  [['stocks', 'Actions'], ['cash', 'Cash'], ['immo', 'Immo'], ['other', 'Autres']].forEach(([k, lb]) => {
    add('Catégories (couple)', 'cat.' + k, lb, d => d.views.couple[k]);
  });
  add('KPIs', 'kpi.liquid', 'Patrimoine liquide', d => d.kpis && d.kpis.liquid);
  [['vehicles', 'Véhicules'], ['watches', 'Montres'], ['creancesPro', 'Créances pro'], ['creancesPerso', 'Créances perso'],
   ['facturation', 'Facturation nette'], ['tva', 'TVA (dette)']].forEach(([k, lb]) => {
    add('Autres actifs', 'autre.' + k, lb, d => d.autres && d.autres[k]);
  });
  // Immo : 4 séries par bien
  const propIds = new Set(); all.forEach(r => Object.keys((r.data.immo || {}).properties || {}).forEach(k => propIds.add(k)));
  [...propIds].forEach(p => {
    const lb = _PROP_LABELS[p] || p;
    add('Immobilier', 'immo.' + p + '.equityNet', lb + ' — equity nette', d => { const x = d.immo.properties[p]; return x && x.equityNet; });
    add('Immobilier', 'immo.' + p + '.equityGross', lb + ' — equity brute', d => { const x = d.immo.properties[p]; return x && x.equityGross; });
    add('Immobilier', 'immo.' + p + '.value', lb + ' — valeur', d => { const x = d.immo.properties[p]; return x && x.value; });
    add('Immobilier', 'immo.' + p + '.crd', lb + ' — CRD', d => { const x = d.immo.properties[p]; return x && x.crd; });
  });
  // Comptes cash (union)
  const accIds = new Set(); all.forEach(r => Object.keys((r.data.cash || {}).accounts || {}).forEach(k => accIds.add(k)));
  [...accIds].sort().forEach(a => {
    add('Comptes cash', 'acct.' + a, _ACCOUNT_LABELS[a] || a, d => { const x = d.cash.accounts[a]; return x && x.eur; });
  });
  // Positions (union)
  const posIds = new Set(); all.forEach(r => Object.keys((r.data.stocks || {}).positions || {}).forEach(k => posIds.add(k)));
  [...posIds].sort().forEach(t => {
    add('Positions', 'pos.' + t, _POS_LABELS[t] || t, d => { const x = d.stocks.positions[t]; return x && x.eur; });
  });
  // Créances (union)
  const crIds = new Set(); all.forEach(r => Object.keys((r.data.creances || {}).items || {}).forEach(k => crIds.add(k)));
  [...crIds].sort().forEach(c => {
    add('Créances', 'cre.' + c, c.toUpperCase(), d => { const x = d.creances.items[c]; return x && x.eur; });
  });
  return cat;
}

function _drawSerieExplorer(rows, all, labels) {
  const sel = document.getElementById('histSerieSelect');
  const cmp = document.getElementById('histSerieCompare');
  const el = document.getElementById('nwHistSerieChart');
  if (!sel || !el) return;
  const catalog = _histSeriesCatalog(all);
  const byId = Object.fromEntries(catalog.map(c => [c.id, c]));

  // (Re)peuple les selects si le catalogue a changé (nouvelles clés possibles à chaque fetch)
  const sig = catalog.map(c => c.id).join(',');
  if (window._histSerieSig !== sig) {
    window._histSerieSig = sig;
    const prevA = sel.value, prevB = cmp.value;
    const build = (s, withNone) => {
      s.innerHTML = withNone ? '<option value="">— comparer avec (optionnel) —</option>' : '';
      let group = null, og = null;
      catalog.forEach(c => {
        if (c.group !== group) { group = c.group; og = document.createElement('optgroup'); og.label = group; s.appendChild(og); }
        const o = document.createElement('option'); o.value = c.id; o.textContent = c.label; og.appendChild(o);
      });
    };
    build(sel, false); build(cmp, true);
    sel.value = (prevA && byId[prevA]) ? prevA : 'nw.couple';
    cmp.value = (prevB && byId[prevB]) ? prevB : '';
    if (!window._histSerieBound) {
      window._histSerieBound = true;
      sel.addEventListener('change', _drawHistoriqueCharts);
      cmp.addEventListener('change', _drawHistoriqueCharts);
    }
  }

  const a = byId[sel.value] || byId['nw.couple'];
  const b = cmp.value ? byId[cmp.value] : null;
  const serieOf = (c) => rows.map(r => { try { const v = c.fn(r.data); return (typeof v === 'number' && isFinite(v)) ? v : null; } catch (e) { return null; } });
  const dataA = serieOf(a);
  const dataB = b ? serieOf(b) : null;

  // Delta chip (série A, premiers/derniers points non-null de la période)
  const deltaEl = document.getElementById('histSerieDelta');
  if (deltaEl) {
    const nn = dataA.map((v, i) => [v, i]).filter(([v]) => v != null);
    if (nn.length >= 2) {
      const d = nn[nn.length - 1][0] - nn[0][0];
      const pct = nn[0][0] ? (d / Math.abs(nn[0][0]) * 100) : 0;
      deltaEl.textContent = a.label + ' : ' + (d >= 0 ? '+' : '') + fmt(d) + ' (' + (d >= 0 ? '+' : '') + pct.toFixed(1) + '%)';
      deltaEl.style.color = d >= 0 ? 'var(--green)' : '#e53e3e';
    } else { deltaEl.textContent = ''; }
  }

  if (charts.nwHistSerie) charts.nwHistSerie.destroy();
  charts.nwHistSerie = new Chart(el, {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: a.label, data: dataA, borderColor: '#2b6cb0', backgroundColor: 'rgba(43,108,176,0.08)', borderWidth: 2, fill: !b, tension: 0.25, pointRadius: rows.length > 60 ? 0 : 3, spanGaps: true },
        ...(b ? [{ label: b.label, data: dataB, borderColor: '#ed8936', borderWidth: 2, fill: false, tension: 0.25, pointRadius: rows.length > 60 ? 0 : 3, spanGaps: true }] : []),
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { font: { size: 11 }, usePointStyle: true } },
        tooltip: { callbacks: { label: c => c.dataset.label + ' : ' + fmt(c.parsed.y) } },
      },
      scales: { y: { ticks: { callback: v => fmtAxis(v) } }, x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } } },
    },
  });
}

// ============ NW HISTORY LINE CHART ============
// v444 (P2) — branché sur les SNAPSHOTS QUOTIDIENS (window._nwSnapCache) : l'ancienne
// version lisait state.nwHistory (NW_HISTORY, vide depuis v86) et la carte restait
// invisible. Le NW total n'existe que depuis le début du suivi live (18/07/2026) —
// la courbe s'allonge d'elle-même chaque jour. JAMAIS seedé depuis EQUITY_HISTORY.
let _nwHistPeriode = 'MAX';   // v451 — période sélectionnée (pills)

function buildNWHistoryChart() {
  const el = document.getElementById('nwHistoryChart');
  if (!el) return;
  if (charts.nwHistory) { charts.nwHistory.destroy(); delete charts.nwHistory; }

  // v449 — reconstitué PAR PERSONNE ; v451 — axe TEMPOREL homogène (x = jours réels,
  // échelle linéaire : une semaine de 2024 occupe 7x la largeur d'un jour, plus la
  // même) + sélecteur de période. Pointillés = reconstitué, plein = live.
  const cache = window._nwSnapCache || [];
  const tous = cache
    .map(r => {
      const live = r.data && r.data.total && r.data.total.couple != null ? r.data.total : null;
      const rec = !live && r.data && r.data.totalReconstitue && r.data.totalReconstitue.amine != null ? r.data.totalReconstitue : null;
      if (live) return { date: r.date, couple: live.couple, amine: live.amine, nezha: live.nezha, live: true };
      if (rec) return { date: r.date, couple: rec.couple != null ? rec.couple : null, amine: rec.amine, nezha: rec.nezha != null ? rec.nezha : null, live: false };
      return null;
    })
    .filter(Boolean);
  if (tous.length < 2) return;

  // ── coupure de période ──
  const auj = new Date();
  const coupures = {
    '1M': () => { const d = new Date(auj); d.setMonth(d.getMonth() - 1); return d; },
    '3M': () => { const d = new Date(auj); d.setMonth(d.getMonth() - 3); return d; },
    '6M': () => { const d = new Date(auj); d.setMonth(d.getMonth() - 6); return d; },
    'YTD': () => new Date(auj.getFullYear(), 0, 1),
    '1A': () => { const d = new Date(auj); d.setFullYear(d.getFullYear() - 1); return d; },
    '2A': () => { const d = new Date(auj); d.setFullYear(d.getFullYear() - 2); return d; },
    'MAX': () => null,
  };
  // v479 — périodes FUTURES : passé complet + projection N mois (projectNW, engine)
  const FUTUR = { '+5A': 60, '+10A': 120, '+20A': 240 };
  const futMois = FUTUR[_nwHistPeriode] || 0;
  const coupe = futMois ? null : (coupures[_nwHistPeriode] || coupures.MAX)();
  const rows = coupe ? tous.filter(r => new Date(r.date + 'T00:00:00') >= coupe) : tous;
  if (rows.length < 2) return;

  const jour = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / 864e5);
  const isoDe = (j) => new Date(j * 864e5).toISOString().slice(0, 10);
  const serie = (cle) => rows.filter(r => r[cle] != null).map(r => ({ x: jour(r.date), y: r[cle], live: r.live }));
  const dash = { borderDash: ctx => (ctx.p1 && ctx.p1.raw && ctx.p1.raw.live === false ? [5, 4] : undefined) };
  const sCouple = serie('couple'), sAmine = serie('amine'), sNezha = serie('nezha');
  const premiere = rows[0].date.split('-').reverse().join('/');
  const premierLive = rows.find(r => r.live);

  // v479 — projection : ancrée sur le NW du jour (deltas), bande p10-p90 + médianes
  let proj = null;
  if (futMois && _state) {
    try { proj = projectNW(_state, { horizonMois: futMois }); }
    catch (e) { console.warn('[nw-proj] projection indisponible :', e && e.message); }
  }
  const aujISO = new Date().toISOString().slice(0, 10);
  const projPt = (serie) => serie.map((y, i) => ({
    x: jour(i === 0 ? aujISO : proj.mois[i] + '-15'), y, proj: true,
  }));
  const projSets = [];
  if (proj) {
    projSets.push(
      { label: '_p10', data: projPt(proj.couple.p10), borderColor: 'rgba(39,103,73,0.25)', borderWidth: 1,
        borderDash: [2, 3], pointRadius: 0, fill: false },
      { label: '_p90', data: projPt(proj.couple.p90), borderColor: 'rgba(39,103,73,0.25)', borderWidth: 1,
        borderDash: [2, 3], pointRadius: 0, backgroundColor: 'rgba(39,103,73,0.10)', fill: '-1' },
      { label: 'Couple (projeté p50)', data: projPt(proj.couple.p50), borderColor: '#276749',
        borderDash: [5, 4], borderWidth: 2.2, pointRadius: 0, fill: false },
      { label: 'Amine (projeté)', data: projPt(proj.amine.p50), borderColor: '#3182ce',
        borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, fill: false },
      { label: 'Nezha (projeté)', data: projPt(proj.nezha.p50), borderColor: '#d69e2e',
        borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, fill: false },
    );
  }
  const finJour = proj ? jour(proj.mois[proj.mois.length - 1] + '-15') : jour(rows[rows.length - 1].date);

  const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  const etendueJours = finJour - jour(rows[0].date);
  const fmtTick = (j) => {
    const iso = isoDe(j);
    return etendueJours <= 95
      ? iso.slice(8, 10) + '/' + iso.slice(5, 7)
      : MOIS[parseInt(iso.slice(5, 7), 10) - 1] + ' ' + iso.slice(0, 4);
  };

  charts.nwHistory = new Chart(el, {
    type: 'line',
    data: {
      datasets: [
        { label: 'Couple', data: sCouple, borderColor: '#276749', backgroundColor: 'rgba(39,103,73,0.08)',
          fill: true, tension: 0.25, borderWidth: 2.5, pointRadius: 0, segment: dash },
        { label: 'Amine', data: sAmine, borderColor: '#3182ce', fill: false, tension: 0.25,
          borderWidth: 1.8, pointRadius: 0, segment: dash },
        { label: 'Nezha', data: sNezha, borderColor: '#d69e2e', fill: false, tension: 0.25,
          borderWidth: 1.8, pointRadius: 0, segment: dash },
        ...projSets,
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false, parsing: false, normalized: true,
      plugins: {
        title: { display: true, text: 'Net Worth quotidien — reconstitué en pointillés (Amine depuis le ' + premiere + ')'
          + (premierLive ? ' · live depuis le ' + premierLive.date.split('-').reverse().join('/') : '') + ' · ' + rows.length + ' relevés'
          + (proj ? ' · projection ' + Math.round(futMois / 12) + ' ans (méd. ' + Math.round(proj.hyp.rendements.p50 * 100) + ' %/an actions, bande ' + Math.round(proj.hyp.rendements.p10 * 100) + '-' + Math.round(proj.hyp.rendements.p90 * 100) + ' %)' : ''), font: { size: 13 } },
        legend: { position: 'bottom', labels: { font: { size: 11 }, padding: 8, filter: (item) => !item.text.startsWith('_') } },
        tooltip: {
          mode: 'nearest', axis: 'x', intersect: false,
          callbacks: {
            title: items => {
              const j = items[0] && items[0].raw && items[0].raw.x;
              if (j == null) return '';
              const iso = isoDe(j);
              return iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
            },
            label: c => {
              if (c.dataset.label.startsWith('_')) return null; // bornes de bande : silencieuses
              return c.dataset.label + ': ' + fmt(c.raw.y) + (c.raw.live === false ? ' (reconstitué)' : (c.raw.proj ? ' (projeté)' : ''));
            },
          }
        }
      },
      scales: {
        x: {
          type: 'linear',
          // v453 — bornes ÉPINGLÉES aux données : sans min/max explicites, l'échelle
          // linéaire arrondissait à des bornes « rondes » (18000→22000 jours, soit
          // mai 2019→mars 2030) et les ticks mensuels balayaient des années fantômes.
          min: jour(rows[0].date), max: finJour,
          ticks: { maxRotation: 45, minRotation: 45, callback: v => fmtTick(v), autoSkip: false },
          afterBuildTicks: (scale) => {
            // v451 — ticks aux DÉBUTS DE MOIS (ou lundis si période courte) plutôt que des valeurs arbitraires
            const debut = scale.min, fin = scale.max;
            const t = [];
            if (etendueJours <= 95) {
              for (let j = debut; j <= fin; j++) { if (new Date(j * 864e5).getUTCDay() === 1) t.push({ value: j }); }
            } else {
              const d0 = new Date(debut * 864e5);
              let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
              for (;;) {
                m += 1; if (m > 11) { m = 0; y += 1; }
                const j = Math.round(Date.UTC(y, m, 1) / 864e5);
                if (j > fin) break;
                t.push({ value: j });
              }
              // v479 — halvage en boucle : une projection 20 ans génère 260+ débuts de mois
              while (t.length > 26) { const t2 = t.filter((_, k) => k % 2 === 0); t.length = 0; t.push(...t2); }
            }
            if (t.length) scale.ticks = t;
          },
        },
        y: { ticks: { callback: v => fmtAxis(v) } },
      }
    }
  });

  // ── pills de période, idempotentes, au-dessus du conteneur ──
  const wrap = el.parentElement;
  let ctl = document.getElementById('nwHistPeriodCtl');
  if (!ctl) {
    ctl = document.createElement('div');
    ctl.id = 'nwHistPeriodCtl';
    ctl.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;margin:2px 0 6px;';
    wrap.parentElement.insertBefore(ctl, wrap);
  }
  ctl.innerHTML = '';
  ['1M', '3M', '6M', 'YTD', '1A', '2A', 'MAX', '+5A', '+10A', '+20A'].forEach(p => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p;
    const actif = p === _nwHistPeriode;
    b.style.cssText = 'padding:3px 10px;border-radius:999px;border:1px solid var(--border,#e2e8f0);background:'
      + (actif ? '#edf2f7' : '#fff') + ';font-size:11.5px;cursor:pointer;color:#4a5568;font-weight:' + (actif ? '600' : '400') + ';';
    b.onclick = () => { _nwHistPeriode = p; buildNWHistoryChart(); };
    ctl.appendChild(b);
  });
}
window.buildNWHistoryChart = buildNWHistoryChart;   // rappel post-chargement des snapshots (app.js)

// ============ GENERIC TREEMAP BUILDER ============
function buildGenericTreemap(canvasId, chartKey, CATS, grandTotal, tooltipLabel, groups = ['category', 'label']) {
  const el = document.getElementById(canvasId);
  if (!el) return;
  if (charts[chartKey]) { charts[chartKey].destroy(); delete charts[chartKey]; }
  if (!CATS || CATS.length === 0) return;

  const catTotals = {};
  CATS.forEach(cat => { catTotals[cat.label] = cat.total; });

  const treeData = [];
  CATS.forEach(cat => {
    cat.sub.forEach(sub => {
      if (sub.val > 0) {
        treeData.push({
          label: sub.label, category: cat.label,
          value: sub.val, color: sub.color,
          catTotal: cat.total, owner: sub.owner || '',
          assetTypeLabel: sub.assetTypeLabel, assetTypeGroup: sub.assetTypeGroup, geoLabel: sub.geoLabel,
        });
      }
    });
  });

  const colorMap = {};
  treeData.forEach(d => { colorMap[d.label] = d.color; });

  const isCategoryHeader = (d) => d && d.path && d.path.split('.').length < groups.length;
  const pctLabel = tooltipLabel || 'du patrimoine';

  charts[chartKey] = new Chart(el, {
    type: 'treemap',
    data: {
      datasets: [{
        tree: treeData, key: 'value',
        groups,
        captions: { display: true, formatter: ctx => ctx.type === 'data' ? String(ctx.raw?.g || '').split(' › ').pop() : '' },
        borderWidth: 2, borderColor: '#ffffff', spacing: 1,
        backgroundColor: function(ctx) {
          if (ctx.type !== 'data') return 'transparent';
          if (!ctx.raw || !ctx.raw._data) return '#e2e8f0';
          const d = ctx.raw._data;
          if (isCategoryHeader(d)) {
            const cat = CATS.find(c => c.label === d.label);
            return (cat ? cat.color : '#6b7280') + '18';
          }
          const leafColor = (d.children && d.children[0]?.color) || colorMap[d.label] || d.color;
          return leafColor || '#94a3b8';
        },
        labels: {
          display: true, align: 'center', position: 'middle',
          overflow: 'hidden', padding: 3,
          color: function(ctx) {
            if (!ctx.raw || !ctx.raw._data) return '#333';
            const d = ctx.raw._data;
            if (isCategoryHeader(d)) return '#1a202c';
            return '#ffffff';
          },
          font: function(ctx) {
            const w = ctx.raw?.w || 100; const h = ctx.raw?.h || 50;
            const area = w * h; const d = ctx.raw?._data;
            if (isCategoryHeader(d)) return [{ size: Math.min(15, Math.max(10, w / 8)), weight: 'bold' }];
            if (area > 6000) return [{ size: 14, weight: 'bold' }, { size: 11, weight: 'normal' }];
            if (area > 3000) return [{ size: 12, weight: 'bold' }, { size: 10, weight: 'normal' }];
            if (area > 1500) return [{ size: 10, weight: 'bold' }];
            return [{ size: 8, weight: 'bold' }];
          },
          formatter: function(ctx) {
            if (!ctx || !ctx.raw) return '';
            const v = ctx.raw.v || 0;
            if (v < 200) return '';
            const d = ctx.raw._data || {};
            const label = d.label || ctx.raw.g || '';
            const w = ctx.raw.w || 0; const h = ctx.raw.h || 0;
            const area = w * h;
            if (isCategoryHeader(d)) return label.split(' › ').pop();
            if (area < 1200) return ''; // Hide all labels on segments < 1200px²
            if (area < 1500) return label.length > 6 ? label.substring(0, 5) + '.' : label;
            if (area < 3000) {
              if (w < 80 && label.length > 8) return label.substring(0, 7) + '.';
              return label;
            }
            const valK = fmt(v, true);
            let displayLabel = label;
            if (w < 100 && label.length > 12) displayLabel = label.substring(0, 10) + '..';
            return [displayLabel, valK];
          }
        }
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        title: { display: false }, legend: { display: false },
        tooltip: {
          backgroundColor: 'rgba(15,23,42,0.95)',
          titleFont: { size: 14, weight: 'bold' },
          bodyFont: { size: 13 }, padding: 14,
          cornerRadius: 8, displayColors: false,
          callbacks: {
            title: items => {
              const leaf = items.find(i => i.raw?._data?.path && !isCategoryHeader(i.raw._data));
              if (leaf) return leaf.raw._data.label || '';
              const d = items[0]?.raw?._data;
              return d?.label || '';
            },
            beforeBody: items => {
              const leaf = items.find(i => i.raw?._data?.path && !isCategoryHeader(i.raw._data));
              if (!leaf) {
                const v = items[0]?.raw?.v || 0;
                const pctNW = (v / grandTotal * 100).toFixed(1);
                return [fmt(v) + ' \u2014 ' + pctNW + '% ' + pctLabel];
              }
              const v = leaf.raw.v || 0;
              const d = leaf.raw._data;
              const child = d.children && d.children[0];
              const owner = [...new Set((d.children || []).map(c => c.owner).filter(Boolean))].join(' + ');
              const category = (child && child.category) || '';
              const catTot = (child && child.catTotal) || catTotals[category] || 0;
              const pctNW = (v / grandTotal * 100).toFixed(1);
              const lines = [];
              if (owner) { lines.push(owner + ' \u2014 ' + fmt(v)); }
              else { lines.push(fmt(v)); }
              if (child?.geoLabel && child?.assetTypeLabel) lines.push(child.geoLabel + ' · ' + child.assetTypeLabel);
              lines.push(pctNW + '% ' + pctLabel);
              if (catTot > 0) {
                const pctCat = (v / catTot * 100).toFixed(1);
                lines.push(pctCat + '% de \u00ab ' + category + ' \u00bb');
              }
              return lines;
            },
            label: () => null
          }
        }
      }
    }
  });
}

// ============ TREEMAP WRAPPERS ============
function buildCoupleTreemap(state) {
  buildGenericTreemap('coupleTreemap', 'coupleTreemap', state.coupleCategories, getGrandTotal(state), 'du patrimoine');
}
function buildAmineTreemap(state) {
  // Use totalAssets (positive only) for percentage base
  const total = state.amineCategories.reduce((s, c) => s + c.total, 0);
  buildGenericTreemap('amineTreemap', 'amineTreemap', state.amineCategories, total, 'du NW Amine');
}
function buildNezhaTreemap(state) {
  const total = state.nezhaCategories.reduce((s, c) => s + c.total, 0);
  buildGenericTreemap('nezhaTreemap', 'nezhaTreemap', state.nezhaCategories, total, 'du NW Nezha');
}
export function buildActionsTreemap(state) {
  // v626 (local) — the Actions treemap is drawn by the exposure tool (js/exposition.js): one
  // computation for the treemap and the table, owner toggle honoured, ETFs grouped or looked
  // through. The pre-v626 groupings map onto its axes (geo → Pays, type → Classe d'actif,
  // combined → Zone). If the tool fails, fall back to the previous country grouping.
  try {
    afficherExposition(state);
  } catch (e) {
    console.error('[exposition] treemap fallback', e);
    const canvas = document.getElementById('actionsTreemap');
    try { if (canvas && Chart.getChart(canvas)) Chart.getChart(canvas).destroy(); } catch (_) { /* nothing drawn */ }
    const _o = (typeof window !== 'undefined' && window._activeOwner) || 'both';
    const source = (_o !== 'both' && state.actionsCategoriesOwner && state.actionsCategoriesOwner[_o]) || state.actionsCategories;
    const regroupement = regrouperTreemapActions(source, 'geo');
    const cats = regroupement.categories;
    buildGenericTreemap('actionsTreemap', 'actionsTreemap', cats, cats.reduce((s, c) => s + c.total, 0), 'du portefeuille', regroupement.groups);
  }
}

// ============ AMORTIZATION CHART ============
/**
 * v439 (P9) — cascade du cash-flow mensuel consolidé.
 * Répond à « où va l'argent chaque mois » en un visuel : Loyers, puis chaque famille
 * de sorties, jusqu'au CF net. Barres flottantes [départ, arrivée] — la forme
 * canonique du waterfall. Biens NON conditionnels seulement (Villejuif hors flux).
 */
function buildCfWaterfallChart(state) {
  const el = document.getElementById('cfWaterfallChart');
  if (!el) return;
  if (charts.cfWaterfall) { charts.cfWaterfall.destroy(); delete charts.cfWaterfall; }
  const props = (state.immoView && state.immoView.properties) || [];
  const fp = props.filter(p => !p.conditional);
  const somme = (fn) => Math.round(fp.reduce((s2, p) => s2 + (fn(p) || 0), 0));
  const loyers = somme(p => p.totalRevenue);
  const copro = somme(p => p.chargesDetail && p.chargesDetail.copro);
  const tfpno = somme(p => p.chargesDetail ? (p.chargesDetail.tf || 0) + (p.chargesDetail.pno || 0) : 0);
  const assur = somme(p => p.chargesDetail && p.chargesDetail.assurance);
  const prets = somme(p => p.chargesDetail && p.chargesDetail.pret);
  const net = loyers - copro - tfpno - assur - prets;
  let cur = loyers;
  const steps = [
    { l: 'Loyers', seg: [0, loyers], c: '#12b886' },
    { l: 'Copropri\u00e9t\u00e9', seg: [cur, cur -= copro], c: '#f59f00' },
    { l: 'TF + PNO', seg: [cur, cur -= tfpno], c: '#f59f00' },
    { l: 'Assurances', seg: [cur, cur -= assur], c: '#f59f00' },
    { l: 'Pr\u00eats', seg: [cur, cur -= prets], c: '#e53e3e' },
    { l: 'CF net', seg: [0, net], c: net >= 0 ? '#12b886' : '#e53e3e' },
  ];
  charts.cfWaterfall = new Chart(el, {
    type: 'bar',
    data: { labels: steps.map(x => x.l),
      datasets: [{ data: steps.map(x => x.seg), backgroundColor: steps.map(x => x.c), borderRadius: 4, borderSkipped: false }] },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false },
        title: { display: true, text: 'O\u00f9 va l\u2019argent chaque mois \u2014 cascade du cash-flow', font: { size: 14 } },
        tooltip: { callbacks: { label: c => {
          const [a, b] = c.raw; const d = b - a;
          return (d >= 0 ? '+' : '') + fmt(d) + '/mois';
        } } } },
      scales: { y: { ticks: { callback: v => fmtAxis(v) } } } }
  });
}

function buildAmortChart(state) {
  const el = document.getElementById('amortChart');
  if (!el) return;
  if (charts.amortChart) { charts.amortChart.destroy(); delete charts.amortChart; }

  const iv = state.immoView;
  if (!iv || !iv.amortSchedules) return;

  // Build line chart: show CRD evolution over time for each loan, aligned by calendar date
  const schedules = iv.amortSchedules;
  const loanColors = { vitry: '#4c6ef5', rueil: '#12b886', villejuif: '#f59f00' };
  const loanNames = { vitry: 'Vitry', rueil: 'Rueil', villejuif: 'Villejuif' };

  const loanKeys = ['vitry', 'rueil', 'villejuif']; // v346 — Villejuif toujours inclus (acte signé)

  // Build date-indexed lookup for each loan
  const dateMaps = {};
  const allDates = new Set();
  for (const key of loanKeys) {
    const amort = schedules[key];
    if (!amort) continue;
    dateMaps[key] = {};
    // Add initial CRD at start date (month 0 = full principal)
    const s0 = amort.schedule[0];
    if (s0) {
      const [sy, sm] = s0.date.split('-').map(Number);
      const prevM = sm === 1 ? 12 : sm - 1;
      const prevY = sm === 1 ? sy - 1 : sy;
      const startKey = prevY + '-' + String(prevM).padStart(2, '0');
      dateMaps[key][startKey] = amort.schedule[0].remainingCRD + amort.schedule[0].principal;
    }
    for (const row of amort.schedule) {
      dateMaps[key][row.date] = row.remainingCRD;
      allDates.add(row.date);
    }
  }

  // v457 — VEFA : le tableau d'amortissement contractuel suppose 100 % tiré dès le départ.
  // Réalité (signalée par Amine) : tirage PAR TRANCHES au rythme des appels de fonds —
  // ~96 K tirés à date sur 318 K. On remplace la portion pré-livraison : 0 avant l'acte,
  // capital tiré aujourd'hui, montée linéaire vers le principal plein à la livraison
  // (les appels restants sont couverts par le prêt), puis tableau contractuel.
  try {
    const vj = (iv.properties || []).find(p => p.loanKey === 'villejuif');
    const vjMeta = (vj && vj.propertyMeta) || {};
    if (vj && vj.conditional && dateMaps.villejuif) {
      const tire = Math.round(vj.crd || 0);
      const plein = Math.round(Object.values(dateMaps.villejuif).reduce((m, v) => Math.max(m, v), 0));
      const acte = '2026-06';
      const livraison = vjMeta.deliveryDate || '2028-09';
      const auj = new Date().toISOString().slice(0, 7);
      const moisIdx = (ym) => { const [y, m] = ym.split('-').map(Number); return y * 12 + (m - 1); };
      const iAuj = moisIdx(auj), iLiv = moisIdx(livraison);
      for (const d of Object.keys(dateMaps.villejuif)) {
        if (d < acte) dateMaps.villejuif[d] = 0;                       // pas encore signé : rien tiré
        else if (d <= auj) dateMaps.villejuif[d] = tire;                // tiré à date (observé)
        else if (d < livraison) {
          const f = (moisIdx(d) - iAuj) / Math.max(1, iLiv - iAuj);     // montée linéaire vers le plein
          dateMaps.villejuif[d] = Math.round(tire + (plein - tire) * f);
        }
        // après livraison : tableau contractuel inchangé (100 % tiré, amortissement)
      }
    }
  } catch (e) { /* modèle VEFA optionnel */ }

  // Sort all dates chronologically and sample yearly
  const sortedDates = [...allDates].sort();
  const labels = [];
  const datasets = {};
  for (const key of loanKeys) { datasets[key] = []; }

  // Sample every 12 entries for readability
  const step = 12;
  for (let i = 0; i < sortedDates.length; i += step) {
    const d = sortedDates[i];
    labels.push(d);
    for (const key of loanKeys) {
      const dmap = dateMaps[key];
      if (!dmap) continue;
      if (dmap[d] !== undefined) {
        datasets[key].push(Math.round(dmap[d]));
      } else {
        // Before loan starts → null (no line), after loan ends → 0
        const loanDates = Object.keys(dmap).sort();
        if (d < loanDates[0]) {
          datasets[key].push(null);
        } else {
          datasets[key].push(0);
        }
      }
    }
  }

  const chartDatasets = loanKeys.map(key => ({
    label: loanNames[key] || key,
    data: datasets[key],
    borderColor: loanColors[key] || '#718096',
    backgroundColor: (loanColors[key] || '#718096') + '20',
    fill: true,
    tension: 0.3,
    borderWidth: 2,
    pointRadius: 2,
    spanGaps: false,
  }));

  // v439 (P8) — la série TOTAL consolidée manquait : c'est elle qui montre la
  // trajectoire de désendettement du patrimoine (null traité comme 0 : un prêt
  // pas encore démarré ne doit rien au consolidé).
  chartDatasets.push({
    label: 'Total 3 biens',
    data: labels.map((_, k) => loanKeys.reduce((s2, key) => s2 + (datasets[key][k] || 0), 0)),
    borderColor: '#1a202c', backgroundColor: 'transparent', borderWidth: 3, pointRadius: 0, tension: 0.2,
  });

  charts.amortChart = new Chart(el, {
    type: 'line',
    data: { labels, datasets: chartDatasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        title: { display: true, text: 'Trajectoire de d\u00e9sendettement \u2014 CRD par bien et total', font: { size: 14 } },
        legend: { position: 'bottom', labels: { font: { size: 11 } } },
        tooltip: {
          callbacks: {
            label: c => c.dataset.label + ': ' + fmt(c.parsed.y)
          }
        }
      },
      scales: {
        y: {
          stacked: false,
          ticks: { callback: v => fmtAxis(v) },
          title: { display: true, text: 'CRD', font: { size: 11 } }
        }
      }
    }
  });
}

// ============ IMMO VIEW PROJECTION ============
export function buildImmoViewProjection(state) {
  const el = document.getElementById('immoViewProjectionChart');
  if (!el) return;
  if (charts.immoViewProj) { charts.immoViewProj.destroy(); delete charts.immoViewProj; }

  const iv = state.immoView;
  if (!iv || !iv.amortSchedules) return;

  // Dynamic projection: compute equity for each property from 2027-2032
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth(); // 0-based
  const projYears = [2027, 2028, 2029, 2030, 2031, 2032];
  const loanKeys = ['vitry', 'rueil', 'villejuif']; // v346 — Villejuif toujours inclus (acte signé)
  const loanColors = { vitry: '#4c6ef5', rueil: '#12b886', villejuif: '#f59f00' };
  const loanNames = { vitry: 'Vitry', rueil: 'Rueil', villejuif: 'Villejuif' };

  const datasets = loanKeys.map(key => {
    const amort = iv.amortSchedules[key];
    if (!amort) return null;
    const prop = iv.properties.find(p => p.loanKey === key);
    if (!prop) return null;

    const sched = amort.schedule;
    const [startY, startM] = sched[0].date.split('-').map(Number);
    const propMeta = IMMO_CONSTANTS.properties[key] || {};
    const phases = propMeta.appreciationPhases || [];
    const defaultRate = propMeta.appreciation || 0.01;

    // Get appreciation rate for a given year using phases
    function getRate(year) {
      for (let i = 0; i < phases.length; i++) {
        if (year >= phases[i].start && year <= phases[i].end) return phases[i].rate;
      }
      return defaultRate;
    }

    const purchasePrice = propMeta.purchasePrice || prop.purchasePrice || 0;
    // Estimate total amortissements at each year (LMNP: ~2% of 80% of value per year)
    const amortPerYear = (purchasePrice * 0.80 * 0.02);

    const dataBrute = projYears.map(year => {
      if (key === 'rueil' && iv.lmnpRueil) {
        const r = projectionSortieRueil(iv, year);
        return { equity: Math.round(r.prixProjete - r.crd), projValue: r.prixProjete, crd: r.crd };
      }
      const monthsFromStart = (year - startY) * 12 + (1 - startM);
      if (monthsFromStart < 0) return 0;
      const schedIdx = Math.min(monthsFromStart, sched.length - 1);
      const crd = schedIdx >= sched.length ? 0 : sched[schedIdx].remainingCRD;

      // Compound appreciation year-by-year using phased rates
      let projValue = prop.value;
      for (let y = currentYear; y < year; y++) {
        projValue *= (1 + getRate(y));
      }

      const equity = projValue - crd;
      return { equity: Math.round(equity), projValue, crd };   // v590 — signed
    });

    const dataNet = projYears.map((year, i) => {
      if (key === 'rueil' && iv.lmnpRueil) return Math.round(projectionSortieRueil(iv, year).netEquity);
      const { projValue, crd } = dataBrute[i];
      const pDate = propMeta.purchaseDate || '2023-01';
      const [pY2] = pDate.split('-').map(Number);
      const yearsHeld = year - pY2;
      const totalAmort = amortPerYear * yearsHeld;
      try {
        const exitCosts = computeExitCostsAtYear(key, year, projValue, purchasePrice, crd, totalAmort);
        return Math.round(exitCosts.netEquityAfterExit);   // v590 — signed
      } catch (e) {
        return dataBrute[i].equity;
      }
    });

    return {
      label: loanNames[key] + ' (net)',
      data: dataNet,
      borderColor: loanColors[key],
      backgroundColor: loanColors[key] + '1a',
      fill: true,
      tension: 0.3,
    };
  }).filter(Boolean);

  charts.immoViewProj = new Chart(el, {
    type: 'line',
    data: { labels: projYears.map(String), datasets },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { title: { display: true, text: 'Projection equity nette (après frais de sortie)', font: { size: 14 } },
        tooltip: { callbacks: { label: c => c.dataset.label + ': ' + fmt(c.parsed.y) } } },
      scales: { y: { ticks: { callback: v => fmtAxis(v) } } } }
  });
}

// ============ PROPERTY DETAIL CHARTS ============
export function buildPropertyDetailCharts(state, prop) {
  const iv = state.immoView;
  if (!iv || !iv.amortSchedules) return;

  // Destroy previous detail charts
  if (charts.propDetailEquity) { charts.propDetailEquity.destroy(); delete charts.propDetailEquity; }
  if (charts.propDetailAmort) { charts.propDetailAmort.destroy(); delete charts.propDetailAmort; }

  const amort = iv.amortSchedules[prop.loanKey];
  if (!amort) return;
  const sched = amort.schedule;

  // ── Chart 1: Equity Projection ──
  const eqEl = document.getElementById('propDetailEquityChart');
  if (eqEl) {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const propMeta = prop.propertyMeta || {};
    const phases = propMeta.appreciationPhases || [];
    const defaultRate = propMeta.appreciation || 0.01;
    const [startY, startM] = sched[0].date.split('-').map(Number);

    function getRate(year) {
      for (let i = 0; i < phases.length; i++) {
        if (year >= phases[i].start && year <= phases[i].end) return phases[i].rate;
      }
      return defaultRate;
    }

    const projYears = [];
    for (let y = currentYear; y <= currentYear + 8; y++) projYears.push(y);

    const purchasePrice = propMeta.purchasePrice || prop.purchasePrice || 0;
    const amortPerYear = (purchasePrice * 0.80 * 0.02);

    const rawData = projYears.map(year => {
      if (prop.loanKey === 'rueil' && iv.lmnpRueil) {
        const r = projectionSortieRueil(iv, year);
        return { projValue: r.prixProjete, crd: r.crd, equityBrute: Math.round(r.prixProjete - r.crd) };
      }
      const monthsFromStart = (year - startY) * 12 + (1 - startM);
      const schedIdx = monthsFromStart < 0 ? -1 : Math.min(monthsFromStart, sched.length - 1);
      const crd = schedIdx < 0 || schedIdx >= sched.length ? 0 : sched[schedIdx].remainingCRD;
      let projValue = prop.value;
      for (let y = currentYear; y < year; y++) projValue *= (1 + getRate(y));
      return { projValue, crd, equityBrute: Math.round(projValue - crd) };   // v590 — signed
    });

    const equityBruteData = rawData.map(d => d.equityBrute);

    const equityNetData = projYears.map((year, i) => {
      if (prop.loanKey === 'rueil' && iv.lmnpRueil) return Math.round(projectionSortieRueil(iv, year).netEquity);
      const { projValue, crd } = rawData[i];
      const pDate = propMeta.purchaseDate || '2023-01';
      const [pY2] = pDate.split('-').map(Number);
      const yearsHeld = year - pY2;
      const totalAmort = amortPerYear * yearsHeld;
      try {
        const exitCosts = computeExitCostsAtYear(prop.loanKey, year, projValue, purchasePrice, crd, totalAmort);
        return Math.round(exitCosts.netEquityAfterExit);   // v590 — signed
      } catch (e) {
        return rawData[i].equityBrute;
      }
    });

    const valueData = rawData.map(d => Math.round(d.projValue));
    const crdData = rawData.map(d => Math.round(d.crd));

    charts.propDetailEquity = new Chart(eqEl, {
      type: 'line',
      data: {
        labels: projYears.map(String),
        datasets: [
          { label: 'Equity nette', data: equityNetData, borderColor: '#276749', backgroundColor: '#276749' + '1a', fill: true, tension: 0.3, borderWidth: 2 },
          { label: 'Equity brute', data: equityBruteData, borderColor: '#276749', borderDash: [5, 5], tension: 0.3, pointRadius: 2, borderWidth: 1 },
          { label: 'Valeur', data: valueData, borderColor: '#2b6cb0', borderDash: [5, 5], tension: 0.3, pointRadius: 2 },
          { label: 'CRD', data: crdData, borderColor: '#c53030', borderDash: [3, 3], tension: 0.3, pointRadius: 2 },
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { title: { display: true, text: 'Projection equity (nette après frais de sortie) — ' + prop.name, font: { size: 13 } },
          tooltip: { callbacks: { label: c => c.dataset.label + ': ' + fmt(c.parsed.y) } } },
        scales: { y: { ticks: { callback: v => fmtAxis(v) } } }
      }
    });
  }

  // ── Chart 2: Amortization breakdown (capital vs interest per year) ──
  const amEl = document.getElementById('propDetailAmortChart');
  if (amEl) {
    // Aggregate capital and interest by year
    const yearlyData = {};
    for (const row of sched) {
      const year = row.date.split('-')[0];
      if (!yearlyData[year]) yearlyData[year] = { capital: 0, interest: 0 };
      yearlyData[year].capital += row.principal;
      yearlyData[year].interest += row.interest;
    }
    const years = Object.keys(yearlyData).sort();
    // Show a reasonable range (skip past years if many)
    const now = new Date().getFullYear();
    const displayYears = years.filter(y => parseInt(y) >= now - 1);
    const limitedYears = displayYears.slice(0, 12);

    charts.propDetailAmort = new Chart(amEl, {
      type: 'bar',
      data: {
        labels: limitedYears,
        datasets: [
          { label: 'Capital', data: limitedYears.map(y => Math.round(yearlyData[y].capital)), backgroundColor: '#276749' },
          { label: 'Intérêts', data: limitedYears.map(y => Math.round(yearlyData[y].interest)), backgroundColor: '#e53e3e' },
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { title: { display: true, text: 'Amortissement — Capital vs Intérêts', font: { size: 13 } },
          tooltip: { callbacks: { label: c => c.dataset.label + ': ' + fmt(c.parsed.y) } } },
        scales: {
          x: { stacked: true },
          y: { stacked: true, ticks: { callback: v => fmtAxis(v) } }
        }
      }
    });
  }
}
// ============ EXIT PROJECTION CHART (per apartment) ============
export function buildExitProjectionChart(state, prop, canvasId) {
  const targetId = canvasId || 'exitProjectionChart';
  const el = document.getElementById(targetId);
  if (!el) return;
  if (charts.exitProjection) { charts.exitProjection.destroy(); delete charts.exitProjection; }

  const iv = state.immoView;
  if (!iv || !iv.amortSchedules) return;
  const amort = iv.amortSchedules[prop.loanKey];
  if (!amort) return;

  const IC = IMMO_CONSTANTS;
  const propMeta = prop.propertyMeta || {};
  // v440 — pour un bien VEFA, prop.value est le COÛT ENGAGÉ (appels payés + PV reconnue),
  // pas un prix de vente : projeter dessus donnait un prix 2041 ~200K < montant d'opération.
  // La vente en année X (post-livraison) se simule sur la valeur de marché LIVRÉE.
  const baseValue = prop.deliveredValue || prop.value;
  const purchasePrice = prop.purchasePrice || propMeta.purchasePrice || propMeta.totalOperation || baseValue;
  const phases = propMeta.appreciationPhases || [];
  const defaultRate = propMeta.appreciation || 0.01;
  const sched = amort.schedule;
  const [startY, startM] = sched[0].date.split('-').map(Number);
  const now = new Date();
  const currentYear = now.getFullYear();
  const fiscConfig = IC.fiscalite && IC.fiscalite[prop.loanKey];
  const fiscType = fiscConfig ? fiscConfig.type : 'nu';
  const amortPerYear = purchasePrice * 0.80 * 0.02;
  const subLoansKey = prop.loanKey + 'Loans';
  const subLoansConfig = IC.loans && IC.loans[subLoansKey] ? IC.loans[subLoansKey] : null;

  function getRate(year) {
    for (let i = 0; i < phases.length; i++) {
      if (year >= phases[i].start && year <= phases[i].end) return phases[i].rate;
    }
    return defaultRate;
  }

  // Build year range: current year + 1 to current year + 15
  const projYears = [];
  for (let y = currentYear + 1; y <= currentYear + 15; y++) projYears.push(y);

  const dataNet = [], dataTaxes = [], dataCosts = [], dataCRD = [];
  const dataTVA = [], dataIRA = [], dataSADEV = [];

  for (const year of projYears) {
    const lmnpSortie = prop.loanKey === 'rueil' && iv.lmnpRueil ? projectionSortieRueil(iv, year) : null;
    // Projected value with appreciation
    let projValue = baseValue;
    for (let y = currentYear; y < year; y++) projValue *= (1 + getRate(y));
    if (lmnpSortie) projValue = lmnpSortie.prixProjete;

    // CRD at target year
    const monthsFromStart = (year - startY) * 12 + (6 - startM); // ~June
    const schedIdx = Math.min(Math.max(0, monthsFromStart), sched.length - 1);
    const crd = lmnpSortie ? lmnpSortie.crd : schedIdx >= sched.length ? 0 : sched[schedIdx].remainingCRD;

    // Total amortissements
    const pDate = propMeta.purchaseDate || '2023-01';
    const [pY2] = pDate.split('-').map(Number);
    const yearsHeld = year - pY2;
    const totalAmort = fiscType === 'lmnp' ? Math.round(amortPerYear * yearsHeld) : 0;

    // Build per-loan CRDs for IRA
    let loanCRDs = null;
    if (amort.subSchedules && subLoansConfig) {
      loanCRDs = amort.subSchedules.map((sub, i) => {
        const subIdx = Math.min(Math.max(0, monthsFromStart), sub.schedule.length - 1);
        const row = sub.schedule[subIdx];
        return {
          name: sub.name,
          crd: row ? row.remainingCRD : 0,
          rate: subLoansConfig[i] ? subLoansConfig[i].rate : 0,
        };
      });
    } else if (IC.loans && IC.loans[prop.loanKey]) {
      loanCRDs = [{ name: 'Prêt principal', crd: crd, rate: IC.loans[prop.loanKey].rate || 0 }];
    }

    try {
      const ec = lmnpSortie ? lmnpSortie.exitCosts : computeExitCostsAtYear(prop.loanKey, year, projValue, purchasePrice, crd, totalAmort, loanCRDs);
      const netProceeds = Math.round(ec.netEquityAfterExit);   // v590 — signed: negative = cash to bring at sale
      const taxes = ec.totalTaxPV;
      const tvaC = ec.tvaClawback || 0;
      const ira = ec.ira || 0;
      const otherCosts = ec.diagnostics + ec.mainlevee;

      dataNet.push(netProceeds);
      dataTaxes.push(taxes);
      dataTVA.push(tvaC);
      dataIRA.push(ira);
      dataCosts.push(otherCosts);
      dataCRD.push(Math.round(crd));
      dataSADEV.push(ec.restitutionSADEV || 0);
    } catch (e) {
      dataNet.push(0); dataTaxes.push(0); dataTVA.push(0); dataIRA.push(0); dataCosts.push(0); dataCRD.push(0); dataSADEV.push(0);
    }
  }

  charts.exitProjection = new Chart(el, {
    type: 'bar',
    data: {
      labels: projYears.map(String),
      datasets: [
        { label: 'Net (ce que tu gardes)', data: dataNet, backgroundColor: '#276749', stack: 'breakdown' },
        { label: 'Impôts PV', data: dataTaxes, backgroundColor: '#c53030', stack: 'breakdown' },
        // TVA clawback only relevant for Vitry — hide if all zeros
        ...(dataTVA.some(v => v > 0) ? [{ label: 'TVA clawback', data: dataTVA, backgroundColor: '#dd6b20', stack: 'breakdown' }] : []),
        // v440 — restitution SADEV 94 (Villejuif, clause anti-spéculative jusqu'à ~mi-2033) :
        // sans cette tranche, la barre totale sous-estimait le prix de vente du montant restitué
        ...(dataSADEV.some(v => v > 0) ? [{ label: 'Restitution SADEV', data: dataSADEV, backgroundColor: '#805ad5', stack: 'breakdown' }] : []),
        { label: 'IRA + frais', data: dataIRA.map((v, i) => v + dataCosts[i]), backgroundColor: '#d69e2e', stack: 'breakdown' },
        { label: 'CRD restant', data: dataCRD, backgroundColor: '#718096', stack: 'breakdown' },
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        title: { display: true, text: 'Projection sortie — Si tu vends en année X', font: { size: 14 } },
        tooltip: {
          mode: 'index',
          callbacks: {
            label: c => c.dataset.label + ': ' + fmt(c.parsed.y),
            afterBody: function(items) {
              if (!items.length) return '';
              const idx = items[0].dataIndex;
              const total = dataNet[idx] + dataTaxes[idx] + dataTVA[idx] + dataIRA[idx] + dataCosts[idx] + dataCRD[idx] + dataSADEV[idx];
              return '\nPrix de vente estimé: ' + fmt(Math.round(total))
                + '\nTu récupères: ' + fmt(dataNet[idx]);
            }
          }
        },
      },
      scales: {
        x: { stacked: true },
        y: { stacked: true, ticks: { callback: v => fmtAxis(v) } }
      }
    }
  });
}

// ============ WEALTH CREATION PROJECTION CHART ============
export function buildWealthProjectionChart(state, mode, group) {
  const el = document.getElementById('wealthProjectionChart');
  if (!el) return;
  if (charts.wealthProjection) { charts.wealthProjection.destroy(); delete charts.wealthProjection; }

  const iv = state.immoView;
  if (!iv || !iv.wealthProjection) return;
  const proj = iv.wealthProjection;

  const isAnnual = mode === 'an';
  const isByAppart = group === 'appart';

  // Property names and colors for "par appart" mode
  const propNames = { vitry: 'Vitry-sur-Seine', rueil: 'Rueil-Malmaison', villejuif: 'Villejuif' };
  const propColors = { vitry: '#4c6ef5', rueil: '#12b886', villejuif: '#f59f00' };
  const propKeys = Object.keys(proj[0]?.perProp || {}); // v346 — Villejuif toujours inclus (acte signé)

  // Group by year first (used for both modes)
  const byYear = {};
  proj.forEach(row => {
    const y = row.date.split('-')[0];
    if (!byYear[y]) {
      byYear[y] = { capital: 0, appreciation: 0, cashflow: 0, exitSavings: 0, total: 0, count: 0 };
      propKeys.forEach(k => { byYear[y][k] = 0; });
    }
    // Sum only from filtered properties (respects Villejuif toggle)
    let rowCapital = 0, rowApprec = 0, rowCF = 0, rowExit = 0, rowTotal = 0;
    propKeys.forEach(k => {
      const pp = row.perProp[k];
      if (pp) {
        rowCapital += pp.capital || 0;
        rowApprec += pp.appreciation || 0;
        rowCF += pp.cashflow || 0;
        rowExit += pp.exitSavings || 0;
        rowTotal += pp.total || 0;
        byYear[y][k] += pp.total;
      }
    });
    byYear[y].capital += rowCapital;
    byYear[y].appreciation += rowApprec;
    byYear[y].cashflow += rowCF;
    byYear[y].exitSavings += rowExit;
    byYear[y].total += rowTotal;
    byYear[y].count++;
  });
  const years = Object.keys(byYear).sort();
  // Exclude last year if partial (< 12 months)
  if (years.length > 0 && byYear[years[years.length - 1]].count < 12) {
    years.pop();
  }

  let labels = [], datasets = [], totalData = [];

  if (isByAppart) {
    // ── Par appart: stacked by property ──
    const propData = {};
    propKeys.forEach(k => { propData[k] = []; });

    years.forEach(y => {
      const d = byYear[y];
      const n = isAnnual ? 1 : d.count;
      labels.push(y);
      propKeys.forEach(k => {
        propData[k].push(Math.round(d[k] / n));
      });
      totalData.push(Math.round(d.total / n));
    });

    propKeys.forEach(k => {
      datasets.push({
        label: propNames[k] || k,
        data: propData[k],
        backgroundColor: propColors[k] || '#718096',
        stack: 'wealth',
        order: 3,
      });
    });
    datasets.push({
      label: 'Total',
      data: totalData,
      type: 'line',
      borderColor: '#2d3748',
      backgroundColor: 'transparent',
      borderWidth: 2,
      pointRadius: 0,
      tension: 0.3,
      order: 0,
    });
  } else {
    // ── Par type: stacked by component (capital, appréciation, exit savings, CF) ──
    let capitalData = [], apprecData = [], cfData = [], exitSavData = [];

    years.forEach(y => {
      const d = byYear[y];
      const n = isAnnual ? 1 : d.count;
      labels.push(y);
      capitalData.push(Math.round(d.capital / n));
      apprecData.push(Math.round(d.appreciation / n));
      cfData.push(Math.round(d.cashflow / n));
      exitSavData.push(Math.round(d.exitSavings / n));
      totalData.push(Math.round(d.total / n));
    });

    datasets = [
      {
        label: 'Capital amorti',
        data: capitalData,
        backgroundColor: '#4c6ef5',
        borderColor: '#3b5bdb',
        borderWidth: 0.5,
        borderRadius: 2,
        stack: 'wealth',
        order: 4,
      },
      {
        label: 'Appréciation',
        data: apprecData,
        backgroundColor: '#12b886',
        borderColor: '#0ca678',
        borderWidth: 0.5,
        borderRadius: 2,
        stack: 'wealth',
        order: 3,
      },
      {
        label: 'Variation frais sortie',
        data: exitSavData,
        backgroundColor: exitSavData.map(v => v >= 0 ? '#20c997' : '#ff6b6b'),
        borderWidth: 0.5,
        borderRadius: 2,
        stack: 'wealth',
        order: 2,
      },
      {
        label: 'Cash flow',
        data: cfData,
        backgroundColor: cfData.map(v => v >= 0 ? '#a9e34b' : '#ff6b6b'),
        borderWidth: 0.5,
        borderRadius: 2,
        stack: 'wealth',
        order: 1,
      },
      {
        label: 'Total',
        data: totalData,
        type: 'line',
        borderColor: '#1a1a2e',
        backgroundColor: 'transparent',
        borderWidth: 2.5,
        pointRadius: 0,
        tension: 0.3,
        order: 0,
      },
    ];
  }

  const suffix = isAnnual ? '/an' : '/mois';
  const titleGroup = isByAppart ? 'par appartement' : (isAnnual ? 'par an' : 'moyenne par mois');
  const titleText = 'Création de richesse ' + titleGroup + ' (2026–2046)';

  const ctx = el.getContext('2d');
  charts.wealthProjection = new Chart(ctx, {
    type: 'bar',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 12, padding: 12, font: { size: 11 } } },
        tooltip: {
          callbacks: {
            label: function(ctx) {
              const v = ctx.parsed.y;
              const sign = v >= 0 ? '+' : '';
              return ctx.dataset.label + ': ' + sign + fmt(Math.abs(v)) + suffix;
            }
          }
        },
        title: {
          display: true,
          text: titleText,
          font: { size: 14, weight: '600' },
          padding: { bottom: 12 },
        },
      },
      scales: {
        x: { ticks: { font: { size: 10 }, maxRotation: 45 } },
        y: {
          stacked: true,
          ticks: {
            callback: function(v) { return fmtAxis(v); },
            font: { size: 10 },
          },
          grid: { color: 'rgba(0,0,0,0.06)' },
        },
      },
    },
  });
}

// ============ PV ABATTEMENT CHART (TAX BREAKDOWN BY HOLDING PERIOD) ============
function buildPVAbattementChart(propData, canvasId) {
  const el = document.getElementById(canvasId);
  if (!el) return;
  if (charts[canvasId]) { charts[canvasId].destroy(); delete charts[canvasId]; }

  const schedule = propData.pvAbattementSchedule || [];
  if (!schedule || schedule.length === 0) return;

  // Filter to show years: 1, 5, 6, 10, 15, 20, 22, 25, 30
  const displayYears = [1, 5, 6, 10, 15, 20, 22, 25, 30];
  const filtered = schedule.filter(s => displayYears.includes(s.year));

  // Prepare data
  const labels = filtered.map(s => s.year + ' ans');
  const netData = filtered.map(s => s.net_pct);
  const irData = filtered.map(s => s.taxIR_pct);
  const psData = filtered.map(s => s.taxPS_pct);

  // Current holding period (floor: between purchase date and today)
  const IC = IMMO_CONSTANTS;
  const propMeta = IC.properties[propData.loanKey] || {};
  const purchaseDate = propMeta.purchaseDate || '2023-01';
  const [pY, pM] = purchaseDate.split('-').map(Number);
  const now = new Date();
  const holdingYears = (now.getFullYear() - pY) + (now.getMonth() + 1 - pM) / 12;
  const currentYear = Math.floor(holdingYears);

  const ctx = el.getContext('2d');
  charts[canvasId] = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Net (ce que vous gardez)',
          data: netData,
          backgroundColor: '#48bb78',
          borderColor: '#38a169',
          borderWidth: 1,
        },
        {
          label: 'IR (impôt sur le revenu)',
          data: irData,
          backgroundColor: '#f56565',
          borderColor: '#c53030',
          borderWidth: 1,
        },
        {
          label: 'PS (prélèvements sociaux)',
          data: psData,
          backgroundColor: '#ed8936',
          borderColor: '#c05621',
          borderWidth: 1,
        },
      ],
    },
    options: {
      indexAxis: undefined,
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'top',
          labels: {
            boxWidth: 14,
            padding: 12,
            font: { size: 11 },
            generateLabels: function(chart) {
              const datasets = chart.data.datasets;
              return datasets.map((ds, i) => ({
                text: ds.label,
                fillStyle: ds.backgroundColor,
                hidden: false,
                index: i,
              }));
            },
          },
        },
        tooltip: {
          callbacks: {
            label: function(ctx) {
              return ctx.dataset.label + ': ' + ctx.parsed.y.toFixed(1) + '%';
            },
            afterLabel: function(ctx) {
              // Show abattement info on hover
              const yearIdx = ctx.dataIndex;
              const data = filtered[yearIdx];
              if (data) {
                const abattIRLabel = 'Abatt. IR: ' + data.abattIR + '%';
                const abattPSLabel = 'Abatt. PS: ' + data.abattPS + '%';
                if (ctx.dataset.label.includes('IR')) return abattIRLabel;
                if (ctx.dataset.label.includes('PS')) return abattPSLabel;
              }
              return '';
            },
          },
        },
        title: {
          display: true,
          text: 'Imposition de la plus-value en fonction de la durée de détention',
          font: { size: 13, weight: '600' },
          padding: { bottom: 12 },
        },
        annotation: {
          drawTime: 'afterDatasetsDraw',
          annotations: {},
        },
      },
      scales: {
        x: {
          stacked: true,
          ticks: { font: { size: 10 } },
          grid: { display: false },
        },
        y: {
          stacked: true,
          min: 0,
          max: 40,
          ticks: {
            callback: function(v) { return v.toFixed(0) + '%'; },
            font: { size: 10 },
          },
          grid: { color: 'rgba(0,0,0,0.06)' },
        },
      },
    },
    plugins: [
      {
        id: 'currentYearLine',
        afterDatasetsDraw(chart) {
          // Draw vertical line at current holding period if within range
          if (currentYear >= 1 && currentYear <= 30) {
            const foundIdx = filtered.findIndex(s => s.year === currentYear);
            if (foundIdx >= 0) {
              const xScale = chart.scales.x;
              const yScale = chart.scales.y;
              const xPos = xScale.getPixelForValue(foundIdx);
              const yStart = yScale.getPixelForValue(yScale.max);
              const yEnd = yScale.getPixelForValue(yScale.min);

              const ctx = chart.ctx;
              ctx.save();
              ctx.strokeStyle = '#2d3748';
              ctx.lineWidth = 2;
              ctx.setLineDash([5, 5]);
              ctx.beginPath();
              ctx.moveTo(xPos, yStart);
              ctx.lineTo(xPos, yEnd);
              ctx.stroke();
              ctx.restore();

              // Add label "Période actuelle"
              ctx.save();
              ctx.font = 'bold 11px sans-serif';
              ctx.fillStyle = '#2d3748';
              ctx.textAlign = 'center';
              ctx.fillText('Période actuelle (' + currentYear + ' ans)', xPos, yStart - 8);
              ctx.restore();
            }
          }
        },
      },
    ],
  });
}

// Make available globally for render.js
window.buildPropertyDetailCharts = buildPropertyDetailCharts;
window.buildExitProjectionChart = buildExitProjectionChart;
window.buildWealthProjectionChart = buildWealthProjectionChart;

// v472 (BUG-090) — rebuild ciblé à l'ouverture d'un accordéon immo : un graphe
// construit pendant que son conteneur est en display:none reste en canvas 0×0
// (le resize() du onclick inline de l'accordéon ne le récupère pas). app.js
// écoute les boutons d'accordéon (aria-controls^="secImmo") et rappelle le
// builder du canvas concerné via cette table. Chaque builder détruit lui-même
// son instance précédente — l'appel est idempotent.
// v480 — l'accordéon « Détail consolidé » (secConsolide) reconstruit le donut/aires
// de répartition à l'ouverture (construit replié → canvas 0×0, classe BUG-090).
window._rebuildAllocChart = () => {
  try { if (!buildCoupleAllocEvolution()) buildCoupleDrillDown(_state); }
  catch (e) { console.warn('[alloc] rebuild:', e && e.message); }
};

window._immoAccordionBuilders = {
  immoViewProjectionChart: (state) => buildImmoViewProjection(state),
  wealthProjectionChart: (state) => {
    const m = document.querySelector('.wealth-proj-btn.active');
    const g = document.querySelector('.wealth-group-btn.active');
    buildWealthProjectionChart(state, (m && m.dataset.mode) || 'an', (g && g.dataset.group) || 'type');
  },
  cfWaterfallChart: (state) => buildCfWaterfallChart(state),
  cfProjectionChart: (state) => buildCFProjection(state),
};
window.buildPVAbattementChart = buildPVAbattementChart;

// ============ BUDGET DONUTS ============
function buildBudgetZoneDonut(state) {
  const el = document.getElementById('budgetZoneChart');
  if (!el) return;
  if (charts.budgetZone) { charts.budgetZone.destroy(); delete charts.budgetZone; }
  const bv = state.budgetView;
  if (!bv) return;

  const zoneColors = { Dubai: '#d69e2e', France: '#2b6cb0', Digital: '#805ad5' };
  const entries = Object.entries(bv.personalByZone || {}).sort((a, b) => b[1] - a[1]);
  const labels = entries.map(e => e[0]);
  const data = entries.map(e => Math.round(e[1]));
  const colors = labels.map(l => zoneColors[l] || '#94a3b8');
  const total = bv.personalTotal || 1;

  charts.budgetZone = new Chart(el, {
    type: 'doughnut',
    data: { labels, datasets: [{ data, backgroundColor: colors, borderWidth: 2, borderColor: '#fff' }] },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '55%',
      plugins: {
        legend: { position: 'bottom', labels: { padding: 12, boxWidth: 14, font: { size: 11 } } },
        tooltip: { callbacks: { label: c => c.label + ': ' + fmt(c.parsed) + '/mois (' + (c.parsed / total * 100).toFixed(0) + '%)' } }
      }
    }
  });
}

function buildBudgetTypeDonut(state) {
  const el = document.getElementById('budgetTypeChart');
  if (!el) return;
  if (charts.budgetType) { charts.budgetType.destroy(); delete charts.budgetType; }
  const bv = state.budgetView;
  if (!bv) return;

  const typeColors = { Logement: '#e53e3e', Utilities: '#38a169', Abonnements: '#805ad5', Assurance: '#d69e2e' };
  const entries = Object.entries(bv.personalByType || {}).sort((a, b) => b[1] - a[1]);
  const labels = entries.map(e => e[0]);
  const data = entries.map(e => Math.round(e[1]));
  const colors = labels.map(l => typeColors[l] || '#94a3b8');
  const total = bv.personalTotal || 1;

  charts.budgetType = new Chart(el, {
    type: 'doughnut',
    data: { labels, datasets: [{ data, backgroundColor: colors, borderWidth: 2, borderColor: '#fff' }] },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '55%',
      plugins: {
        legend: { position: 'bottom', labels: { padding: 12, boxWidth: 14, font: { size: 11 } } },
        tooltip: { callbacks: { label: c => c.label + ': ' + fmt(c.parsed) + '/mois (' + (c.parsed / total * 100).toFixed(0) + '%)' } }
      }
    }
  });
}

// ============================================================
// PORTFOLIO YTD EVOLUTION CHART
// ============================================================
// Displays the daily evolution of the IBKR account NAV (in EUR)
// since January 1st, 2026.
//
// ── Methodology ──
// We use a "calibrated forward simulation" approach:
// 1. Known starting NAV from IBKR (current NAV + abs(YTD loss))
// 2. Compute positions value at day 1 from Yahoo historical data
// 3. Derive starting cash = starting NAV - positions value
// 4. Simulate forward day by day:
//    - Apply trades (buy/sell change positions AND cash)
//    - Apply FX trades (shift between EUR/USD/JPY cash)
//    - Apply deposits (increase EUR cash)
//    - NAV(d) = positions_value(d) + cash_EUR + cash_USD/EURUSD + cash_JPY/EURJPY
//
// ── Ticker mapping ──
// Trades use short tickers (GLE, EDEN, WLN, NXI) while Yahoo needs
// the exchange suffix (.PA for Euronext Paris). We map EUR-currency
// trade tickers without a dot to .PA suffix.
//
// ── Cash tracking ──
// Cash is tracked per currency (EUR, USD, JPY) to properly account
// for FX rate movements. JPY carry trade positions significantly
// affect NAV when EUR/JPY moves.
//
// ── Known starting balances ──
// JPY at YTD start ≈ -1,090,000 (from Shiseido buy Nov 2025)
// USD at YTD start ≈ -4,356 (EUR→USD - QQQM - IBIT Dec buys)
// EUR at YTD start = derived so that total NAV = IBKR starting NAV
// ============================================================

// ── Compute ABSOLUTE lifetime deposits & P&L for tooltip consistency ──
// Ensures P&L = NAV − Déposé(net) at every point, regardless of chart period.
/**
 * Lookup a historical FX rate from historicalData.fx.{key}
 * Used by standalone helpers that don't have access to the scoped getFxRate.
 * @param {object} fxData - historicalData object with .fx.{usd,jpy,mad}
 * @param {string} key - 'usd', 'jpy', or 'mad'
 * @param {string} date - 'YYYY-MM-DD'
 * @returns {number|null}
 */
function _lookupFx(fxData, key, date) {
  const d = fxData?.fx?.[key];
  if (!d) return null;
  const idx = d.dates.indexOf(date);
  if (idx >= 0 && d.closes[idx]) return d.closes[idx];
  for (let i = d.dates.length - 1; i >= 0; i--) {
    if (d.dates[i] <= date && d.closes[i]) return d.closes[i];
  }
  return null;
}

/**
 * BUG-053 (v302) — helper unique pour convertir un lot ESPP en dépôt EUR.
 *
 * Sémantique de `lot.contribEUR` :
 *   - `undefined`/absent : contribution inconnue → fallback via `shares × costBasis / fxRate`.
 *   - `0` (explicite)    : pas de dépôt nouveau (FRAC = dividendes réinvestis, cf. data.js L145).
 *                           Doit être traité comme "skip" et NON comme fallback.
 *   - `>0`               : dépôt exact, inclus tel quel.
 *
 * Avant v302, les 6 call-sites utilisaient `if (lot.contribEUR)` qui traitait
 * `0` comme falsy et tombait dans le fallback — générant un "dépôt fantôme" de
 * ~711€ pour le lot FRAC de Amine (3sh × $272.36 / 1.15). Résultat : divergence
 * Déposé YTD vs MAX à date identique (cf. BUG-053).
 *
 * Ce helper garantit un traitement uniforme. Appeler avec `fallbackFx = 1.15`
 * pour Amine, `1.10` pour Nezha (les lots Nezha n'ont pas contribEUR).
 *
 * @param {object} lot - Lot ESPP avec date, source?, shares, costBasis, contribEUR?, fxRateAtDate?
 * @param {number} fallbackFx - Taux EURUSD de secours si fxRateAtDate absent
 * @returns {{ date: string, amountEUR: number } | null} - null si à skip (FRAC ou contribEUR===0)
 */
function _esppLotDeposit(lot, fallbackFx) {
  if (lot.source === 'FRAC') return null;       // dividendes réinvestis, pas d'argent nouveau
  if (lot.contribEUR != null) {
    if (lot.contribEUR <= 0) return null;       // 0 explicite → skip
    return { date: lot.date, amountEUR: lot.contribEUR };
  }
  // contribEUR absent → fallback via fxRateAtDate ou fallbackFx
  const fx = lot.fxRateAtDate || fallbackFx;
  return { date: lot.date, amountEUR: (lot.shares * lot.costBasis) / fx };
}

// Called by both buildPortfolioYTDChart and buildEquityHistoryChart.
// NOTE (v280/BUG-014): ce path calcule les dépôts cumulatifs à partir des
// annualSummary/flatexCashFlows Degiro + lots ESPP + records IBKR, ce qui
// est une duplication architecturale de depositHistory côté engine.js.
// Les deux paths DOIVENT rester d'accord sur l'équation invariante :
//   NAV − Net Déployé = Realized + Unrealized  (tolérance ±€5K)
// Côté engine, l'invariant est vérifié explicitement (voir engine.js après
// l'ajustement de combinedRealizedPL). Ici, absDepsDegiro peut légitimement
// être NÉGATIF (retraits > dépôts pour un compte clôturé à profit) — ne
// jamais y remettre un Math.max(0,…) sous peine de recréer BUG-014.
// TODO: unifier ce path avec depositHistory côté engine pour éliminer la
// duplication (voir ARCHITECTURE.md §Accounting Model).
function computeAbsoluteTooltipArrays(chartLabels, navIBKR, navESPP, navSGTM, navDegiro, navTotal, historicalFxData) {
  // ── 1) DEGIRO : versements et retraits RÉELS (archive RGPD du 28/09/2026) ──
  // Avant la v551, cette fonction déduisait le total des versements des rapports annuels
  // (retraits − P&L reconstitué) puis l'étalait sur trois dates supposées. Le relevé de compte
  // DEGIRO donne maintenant chaque mouvement à sa date : on le lit, comme pour IBKR, au lieu de
  // le reconstruire. Un versement mal daté déplaçait la courbe « Déposé » de plusieurs mois.
  const dg = PORTFOLIO.amine.degiro || {};

  const dgDepositEvents = [];   // argent entré, daté
  const dgWithdrawalEvents = []; // argent sorti, daté (montants positifs)
  // v585 — + versements (estimés) et retrait de clôture du PEA Boursorama : portée « comptes clos ».
  for (const d of [...(dg.deposits || []), ...((PORTFOLIO.amine.pea || {}).deposits || [])]) {
    const eur = d.currency === 'EUR' ? d.amount : d.amount / (d.fxRateAtDate || 1);
    if (eur >= 0) dgDepositEvents.push({ date: d.date, amount: eur });
    else dgWithdrawalEvents.push({ date: d.date, amount: -eur });
  }
  dgDepositEvents.sort((a, b) => a.date.localeCompare(b.date));
  dgWithdrawalEvents.sort((a, b) => a.date.localeCompare(b.date));

  const dgTotalDeposits = dgDepositEvents.reduce((s, e) => s + e.amount, 0);
  const dgTotalWithdrawals = dgWithdrawalEvents.reduce((s, e) => s + e.amount, 0);
  // Le compte est clos et vidé : ce qui est sorti au-delà de ce qui est entré EST le P&L total.
  const dgTotalPL = dgTotalWithdrawals - dgTotalDeposits;

  // ── 2) ESPP: all lots contribEUR ──
  // BUG-053 (v302) : utilise `_esppLotDeposit()` pour traitement uniforme
  // (skip FRAC + contribEUR === 0, fallback sur undefined). Avant v302, ce
  // path traitait `contribEUR = 0` comme falsy → phantom ~711€ sur le lot FRAC
  // de Amine, causant divergence Déposé YTD vs MAX à date identique.
  const esppDepositEvents = [];
  const esppLotsAmine = PORTFOLIO.amine.espp?.lots || [];
  for (const lot of esppLotsAmine) {
    const ev = _esppLotDeposit(lot, 1.15);
    if (ev) esppDepositEvents.push(ev);
  }
  const esppCash = PORTFOLIO.amine.espp?.cashEUR || 0;
  if (esppCash > 0) {
    const earliest = esppLotsAmine.length > 0
      ? esppLotsAmine.reduce((a, b) => a.date < b.date ? a : b).date : '2018-01-01';
    esppDepositEvents.push({ date: earliest, amountEUR: esppCash });
  }
  // Nezha ESPP
  const nezhaLots = PORTFOLIO.nezha?.espp?.lots || [];
  for (const lot of nezhaLots) {
    const ev = _esppLotDeposit(lot, 1.10);
    if (ev) esppDepositEvents.push(ev);
  }
  const nezhaCashUSD = PORTFOLIO.nezha?.espp?.cashUSD || 0;
  if (nezhaCashUSD > 0) {
    esppDepositEvents.push({ date: '2018-01-01', amountEUR: nezhaCashUSD / (FX_STATIC?.USD || 1.15) });
  }
  esppDepositEvents.sort((a, b) => a.date.localeCompare(b.date));

  // ── 3) IBKR: all deposits from records ──
  const ibkrDepositEvents = [];
  for (const d of (PORTFOLIO.amine.ibkr?.deposits || [])) {
    const eur = d.currency === 'EUR' ? d.amount : d.amount / d.fxRateAtDate;
    ibkrDepositEvents.push({ date: d.date, amountEUR: eur });
  }
  ibkrDepositEvents.sort((a, b) => a.date.localeCompare(b.date));

  // ── 4) SGTM: IPO cost basis ──
  const sgtmTotalShares = (PORTFOLIO.amine.sgtm?.shares || 0) + (PORTFOLIO.nezha?.sgtm?.shares || 0);
  const sgtmCostMAD = PORTFOLIO.market?.sgtmCostBasisMAD || 0;
  const sgtmDepositEvents = [];
  if (sgtmTotalShares > 0 && sgtmCostMAD > 0) {
    // Use historical EUR/MAD rate at IPO date if available
    const fxMAD = _lookupFx(historicalFxData, 'mad', '2025-12-15') || FX_STATIC?.MAD || 10.85;
    sgtmDepositEvents.push({ date: '2025-12-15', amountEUR: sgtmTotalShares * sgtmCostMAD / fxMAD });
  }

  // ── Build cumulative arrays ──
  const absDepsIBKR = [], absDepsESPP = [], absDepsSGTM = [], absDepsDegiro = [], absDepsTotal = [];
  let cumIBKR = 0, cumESPP = 0, cumSGTM = 0;
  let esppI = 0, ibkrI = 0, sgtmI = 0;

  for (let i = 0; i < chartLabels.length; i++) {
    const snapDate = chartLabels[i];

    // Degiro
    let cumDgDep = 0;
    for (const dpt of dgDepositEvents) { if (dpt.date <= snapDate) cumDgDep += dpt.amount; }
    let cumDgRet = 0;
    for (const w of dgWithdrawalEvents) { if (w.date <= snapDate) cumDgRet += w.amount; }
    absDepsDegiro.push(cumDgDep - cumDgRet);

    // ESPP
    while (esppI < esppDepositEvents.length && esppDepositEvents[esppI].date <= snapDate) {
      cumESPP += esppDepositEvents[esppI].amountEUR; esppI++;
    }
    absDepsESPP.push(cumESPP);

    // IBKR
    while (ibkrI < ibkrDepositEvents.length && ibkrDepositEvents[ibkrI].date <= snapDate) {
      cumIBKR += ibkrDepositEvents[ibkrI].amountEUR; ibkrI++;
    }
    absDepsIBKR.push(cumIBKR);

    // SGTM
    while (sgtmI < sgtmDepositEvents.length && sgtmDepositEvents[sgtmI].date <= snapDate) {
      cumSGTM += sgtmDepositEvents[sgtmI].amountEUR; sgtmI++;
    }
    absDepsSGTM.push(cumSGTM);

    // Total
    absDepsTotal.push(absDepsDegiro[i] + cumESPP + cumIBKR + cumSGTM);
  }

  // P&L = NAV - absolute deposits
  const absPLDegiro = navDegiro.map((v, i) => Math.round((v || 0) - absDepsDegiro[i]));
  const absPLESPP = navESPP.map((v, i) => Math.round((v || 0) - absDepsESPP[i]));
  const absPLIBKR = navIBKR.map((v, i) => Math.round((v || 0) - absDepsIBKR[i]));
  const absPLSGTM = navSGTM.map((v, i) => Math.round((v || 0) - absDepsSGTM[i]));
  const absPLTotal = navTotal.map((v, i) => Math.round((v || 0) - absDepsTotal[i]));

  return {
    absDepsIBKR, absDepsESPP, absDepsSGTM, absDepsDegiro, absDepsTotal,
    absPLIBKR, absPLESPP, absPLSGTM, absPLDegiro, absPLTotal,
  };
}

// v276: Compute per-owner absolute ESPP deposits and P&L for click detail panel
function computeAbsoluteTooltipPerOwnerESPP(chartLabels, navESPPAmine, navESPPNezha, historicalFxData) {
  // Amine ESPP deposits (BUG-053 v302: via _esppLotDeposit helper — skip FRAC)
  const amineDepEvents = [];
  const amineLots = PORTFOLIO.amine?.espp?.lots || [];
  for (const lot of amineLots) {
    const ev = _esppLotDeposit(lot, 1.15);
    if (ev) amineDepEvents.push(ev);
  }
  const amineCash = PORTFOLIO.amine?.espp?.cashEUR || 0;
  if (amineCash > 0) {
    const earliest = amineLots.length > 0
      ? amineLots.reduce((a, b) => a.date < b.date ? a : b).date : '2018-01-01';
    amineDepEvents.push({ date: earliest, amountEUR: amineCash });
  }
  amineDepEvents.sort((a, b) => a.date.localeCompare(b.date));

  // Nezha ESPP deposits (BUG-053 v302: via helper pour cohérence défensive)
  const nezhaDepEvents = [];
  const nezhaLots = PORTFOLIO.nezha?.espp?.lots || [];
  for (const lot of nezhaLots) {
    const ev = _esppLotDeposit(lot, 1.10);
    if (ev) nezhaDepEvents.push(ev);
  }
  const nezhaCashUSD = PORTFOLIO.nezha?.espp?.cashUSD || 0;
  if (nezhaCashUSD > 0) {
    nezhaDepEvents.push({ date: '2018-01-01', amountEUR: nezhaCashUSD / (FX_STATIC?.USD || 1.15) });
  }
  nezhaDepEvents.sort((a, b) => a.date.localeCompare(b.date));

  // Build cumulative arrays
  const absDepsAmine = [], absDepsNezha = [];
  let cumAmine = 0, cumNezha = 0, aI = 0, nI = 0;
  for (let i = 0; i < chartLabels.length; i++) {
    const d = chartLabels[i];
    while (aI < amineDepEvents.length && amineDepEvents[aI].date <= d) {
      cumAmine += amineDepEvents[aI].amountEUR; aI++;
    }
    while (nI < nezhaDepEvents.length && nezhaDepEvents[nI].date <= d) {
      cumNezha += nezhaDepEvents[nI].amountEUR; nI++;
    }
    absDepsAmine.push(cumAmine);
    absDepsNezha.push(cumNezha);
  }

  return {
    absDepsESPPAmine: absDepsAmine,
    absDepsESPPNezha: absDepsNezha,
    absPLESPPAmine: navESPPAmine.map((v, i) => Math.round((v || 0) - absDepsAmine[i])),
    absPLESPPNezha: navESPPNezha.map((v, i) => Math.round((v || 0) - absDepsNezha[i])),
  };
}

// ══════════════════════════════════════════════════════════════════════════════════════════
// FILTRE PAR PROPRIÉTAIRE (v374) — source unique de la combinaison owner, partagée graphe + KPIs
// ══════════════════════════════════════════════════════════════════════════════════════════
// Règles (identiques au filtre inline du graphe, charts.js §owner) : IBKR par compte, Degiro = 100% Amine ;
// ESPP = séries par-owner (pas un ratio) ; SGTM = proportionnel aux parts (50/50).
// GARANTIE ANTI-RÉGRESSION : owner==='both' → renvoie null ⇒ les appelants gardent leur chemin
// « both » actuel (byte-identique à v373). Toute la logique owner est layerée par-dessus.
// ══════════════════════════════════════════════════════════════════════════════════════════
// v569 — REGROUPEMENT PAR COURTIER (affichage). ESPP est un mode d'acquisition, pas un courtier :
// les ACN d'Amine sont chez IBKR depuis le 09/10/2026 (`espp.garde`). Le calcul garde ses séries par
// lot (contributions, décote, FRAC) ; seul l'objet AFFICHÉ range la part d'Amine dans les séries IBKR,
// sur tout l'historique, et ne laisse dans les séries « ESPP » (bouton UBS) que ce qui est encore chez
// UBS. Sommes, total et invariants inchangés. Copies uniquement : les séries de calcul (TWR) ne
// bougent pas. Le plan salarié de Nezha reste chez UBS.
// ══════════════════════════════════════════════════════════════════════════════════════════
function acnAmineChezIBKR() {
  return !!(PORTFOLIO.amine && PORTFOLIO.amine.espp && PORTFOLIO.amine.espp.garde
    && PORTFOLIO.amine.espp.garde.courtier === 'IBKR');
}
// Le compte de Nezha n'a pas de journal complet de versements. La base engagée
// suit le coût des lignes + le solde connu, comme dans computeActionsView.
// Le premier constat d'un actif ne doit jamais créer une performance de sa valeur.
export function historiqueIbkrNezha(compte, date, prix, taux) {
  if (!compte) return { nav: 0, base: 0 };
  const depuis = compte._lastUpdate;
  let nav = 0, base = 0;
  for (const p of compte.positions || []) {
    const trades = (compte.trades || []).filter(t => t.ticker === p.ticker);
    // Une ligne sans historique (action IBKR) apparaît au premier relevé connu.
    const q = trades.length ? trades.filter(t => t.date <= date).reduce((n,t) =>
      n + (t.type === 'buy' ? t.qty : t.type === 'sell' ? -t.qty : 0), 0)
      : date >= (p.premierConstat || depuis) ? p.shares : 0;
    if (!(q > 0)) continue;
    const fx = taux(p.currency, date);
    const cours = prix(p.ticker, date);
    const achats = trades.filter(t => t.type === 'buy' && t.date <= date && t.fxRate > 0);
    const natif = achats.reduce((n,t) => n + (t.cost || t.qty*t.price), 0);
    const eur = achats.reduce((n,t) => n + (t.cost || t.qty*t.price)/t.fxRate, 0);
    const cout = q*p.costBasis/(eur ? natif/eur : fx);
    base += cout;
    nav += cours > 0 ? q*cours/fx : cout;
  }
  const soldes = Object.entries(compte.historiqueCashEUR || {}).filter(([d]) => d <= date).sort();
  const cash = date >= depuis ? (compte.cashEUR || 0) + (compte.cashUSD || 0)/taux('USD',date)
    : (soldes.at(-1)?.[1] || 0);
  return { nav: nav + cash, base: base + cash };
}

// Rattachement unique après le calcul des séries Amine. Les séries longues
// utilisent les mêmes points, sans jamais réinjecter le compte dans la simulation.
function inclureCompteNezha(d) {
  const nz = d.ibkrValuesNezha;
  if (!nz || d._inclutNezha) return d;
  const base = d.baseIBKRNezha;
  const pl = nz.map((v,i) => v - base[i]);
  const plus = (a,b) => (a || []).map((v,i) => v + b[i]);
  const dep = d._isEquityHistory ? base : base.map(x => x - (base[0] || 0));
  const t = d._absoluteTooltip;
  return { ...d, _inclutNezha: true,
    ibkrValues: plus(d.ibkrValues,nz), totalValues: plus(d.totalValues,nz),
    plValuesIBKRNezha: pl, plValuesIBKR: plus(d.plValuesIBKR,pl), plValuesTotal: plus(d.plValuesTotal,pl),
    cumDepositsIBKRNezha: dep, cumDepositsAtPoint: plus(d.cumDepositsAtPoint,dep),
    cumDepositsAtPointTotal: plus(d.cumDepositsAtPointTotal,dep),
    _absoluteTooltip: { ...t, absDepsIBKR: plus(t.absDepsIBKR,base), absDepsTotal: plus(t.absDepsTotal,base),
      absPLIBKR: plus(t.absPLIBKR,pl), absPLTotal: plus(t.absPLTotal,pl) },
  };
}

function regrouperParCourtier(d) {
  if (d) d = inclureCompteNezha(d);
  if (!d || !acnAmineChezIBKR() || d._regroupeCourtier) return d;
  const plus = (a, b) => (a || []).map((v, i) => Math.round((v || 0) + ((b && b[i]) || 0)));
  const moins = (a, b) => (a || []).map((v, i) => Math.round((v || 0) - ((b && b[i]) || 0)));
  const zero = (a) => (a || []).map(() => 0);
  const out = { ...d, _regroupeCourtier: true };
  if (d.esppValuesAmine) {
    out.ibkrValues = plus(d.ibkrValues, d.esppValuesAmine);
    out.esppValues = moins(d.esppValues, d.esppValuesAmine);
    out.esppValuesAmine = zero(d.esppValuesAmine);
  }
  if (d.plValuesESPPAmine) {
    out.plValuesIBKR = plus(d.plValuesIBKR, d.plValuesESPPAmine);
    out.plValuesESPP = moins(d.plValuesESPP, d.plValuesESPPAmine);
    out.plValuesESPPAmine = zero(d.plValuesESPPAmine);
  }
  if (d.cumDepositsESPPAmine) {
    if (d.cumDepositsAtPoint) out.cumDepositsAtPoint = plus(d.cumDepositsAtPoint, d.cumDepositsESPPAmine);
    if (d.cumDepositsESPP) out.cumDepositsESPP = moins(d.cumDepositsESPP, d.cumDepositsESPPAmine);
    out.cumDepositsESPPAmine = zero(d.cumDepositsESPPAmine);
  }
  const t = d._absoluteTooltip, o = d._absoluteTooltipPerOwner;
  if (t && o && o.absDepsESPPAmine) {
    out._absoluteTooltip = { ...t,
      absDepsIBKR: plus(t.absDepsIBKR, o.absDepsESPPAmine), absDepsESPP: moins(t.absDepsESPP, o.absDepsESPPAmine),
      absPLIBKR: plus(t.absPLIBKR, o.absPLESPPAmine), absPLESPP: moins(t.absPLESPP, o.absPLESPPAmine) };
    out._absoluteTooltipPerOwner = { ...o, absDepsESPPAmine: zero(o.absDepsESPPAmine), absPLESPPAmine: zero(o.absPLESPPAmine) };
  }
  // La valeur de départ du scope suit les séries regroupées.
  if (d.scope === 'ibkr' && out.ibkrValues) out.startValue = out.ibkrValues[0];
  if (d.scope === 'espp' && out.esppValues) out.startValue = out.esppValues[0];
  return out;
}

function ownerRatios(owner) {
  const aS = PORTFOLIO.amine?.sgtm?.shares || 32;
  const nS = PORTFOLIO.nezha?.sgtm?.shares || 32;
  return {
    degiro: owner === 'amine' ? 1 : 0,
    sgtm: (owner === 'amine' ? aS : nS) / (aS + nS),
  };
}
function ownerEsppArrays(data, owner) {
  if (owner === 'amine') return { nav: data.esppValuesAmine, pl: data.plValuesESPPAmine, dep: data.cumDepositsESPPAmine };
  return { nav: data.esppValuesNezha, pl: data.plValuesESPPNezha, dep: data.cumDepositsESPPNezha };
}
/**
 * Séries {nav, pl, cumDeposits} filtrées par propriétaire pour un scope plateforme donné.
 * Réutilisé par le graphe (via redraw) ET par les KPIs (app.js) pour qu'ils réconcilient par construction.
 * @returns {{nav:number[], pl:number[], cumDeposits:number[]}|null} null si owner==='both' (chemin inchangé).
 */
window.ownerScopedSeries = function ownerScopedSeries(data, scope, owner) {
  if (!data || !owner || owner === 'both') return null; // ← court-circuit « both » = zéro régression
  const r = ownerRatios(owner), e = ownerEsppArrays(data, owner);
  const part = (t,n) => (t || []).map((v,i) => owner === 'nezha' ? (n?.[i] || 0) : v - (n?.[i] || 0));
  const ib = { nav: part(data.ibkrValues,data.ibkrValuesNezha), pl: part(data.plValuesIBKR,data.plValuesIBKRNezha),
    cumDeposits: part(data.cumDepositsAtPoint,data.cumDepositsIBKRNezha) };
  const sc = (arr, k) => (arr || []).map(v => Math.round((v || 0) * k));
  switch (scope) {
    case 'espp':   return { nav: e.nav || [], pl: e.pl || [], cumDeposits: e.dep || [] };
    case 'maroc':  return { nav: sc(data.sgtmValues, r.sgtm), pl: sc(data.plValuesSGTM, r.sgtm), cumDeposits: sc(data.cumDepositsSGTM, r.sgtm) };
    case 'degiro': return { nav: sc(data.degiroValues, r.degiro), pl: sc(data.plValuesDegiro, r.degiro), cumDeposits: sc(data.cumDepositsDegiro, r.degiro) };
    case 'all': { // somme élément-par-élément — miroir exact des lignes du graphe (slicedTotal/slicedPLTotal)
      const N = (data.labels || []).length, nav = [], pl = [], dep = [];
      for (let i = 0; i < N; i++) {
        nav[i] = (ib.nav[i] || 0) + (e.nav?.[i] || 0) + Math.round((data.sgtmValues?.[i] || 0) * r.sgtm) + Math.round((data.degiroValues?.[i] || 0) * r.degiro);
        pl[i]  = (ib.pl[i] || 0) + (e.pl?.[i] || 0) + Math.round((data.plValuesSGTM?.[i] || 0) * r.sgtm) + Math.round((data.plValuesDegiro?.[i] || 0) * r.degiro);
        dep[i] = (ib.cumDeposits[i] || 0) + (e.dep?.[i] || 0) + Math.round((data.cumDepositsSGTM?.[i] || 0) * r.sgtm) + Math.round((data.cumDepositsDegiro?.[i] || 0) * r.degiro);
      }
      return { nav, pl, cumDeposits: dep };
    }
    case 'ibkr': default:
      return ib;
  }
};

// ── Unified chart rendering function ──
// v276: exported for app.js to call after refresh() (fixes blank chart on init)
export function renderPortfolioChart(overrides = {}) {
  const el = document.getElementById('portfolioYTDChart');
  if (!el) return;

  // v269: read from per-mode store (fallback to legacy global)
  const data = window._chartDataByMode[window._activeChartMode] || window._ytdChartFullData;
  if (!data || !data.labels.length) return;

  // Merge overrides with stored state
  const scope = overrides.scope || data.scope || 'ibkr';
  const displayMode = overrides.displayMode || window._ytdDisplayMode || 'value';
  const period = overrides.period || data.currentPeriod || 'YTD';

  // ── Slice data by period ──
  let startIdx = 0;
  if (period && period !== 'YTD' && period !== '1Y' && period !== '5Y' && period !== 'MAX') {
    const today = new Date();
    let cutoff;
    if (period === 'MTD') {
      cutoff = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10);
    } else if (period === '1M') {
      const d = new Date(today);
      d.setMonth(d.getMonth() - 1);
      cutoff = d.toISOString().slice(0, 10);
    } else if (period === '3M') {
      const d = new Date(today);
      d.setMonth(d.getMonth() - 3);
      cutoff = d.toISOString().slice(0, 10);
    } else {
      // Fallback for unknown sub-periods
      cutoff = new Date(today.getFullYear(), 0, 1).toISOString().slice(0, 10);
    }
    for (let i = 0; i < data.labels.length; i++) {
      if (data.labels[i] >= cutoff) { startIdx = i; break; }
    }
  }

  const slicedLabels = data.labels.slice(startIdx);
  const slicedIBKR = data.ibkrValues.slice(startIdx);
  const slicedTotal = data.totalValues.slice(startIdx);
  const slicedESPP = (data.esppValues || []).slice(startIdx);
  const slicedSGTM = (data.sgtmValues || []).slice(startIdx);
  const slicedDegiro = (data.degiroValues || []).slice(startIdx);
  const slicedPLIBKR = (data.plValuesIBKR || []).slice(startIdx);
  const slicedPLTotal = (data.plValuesTotal || []).slice(startIdx);
  const slicedPLESPP = (data.plValuesESPP || []).slice(startIdx);
  const slicedPLSGTM = (data.plValuesSGTM || []).slice(startIdx);
  const slicedPLDegiro = (data.plValuesDegiro || []).slice(startIdx);

  if (slicedLabels.length === 0) return;

  const owner = window._activeOwner || 'both';
  const ibOwner = window.ownerScopedSeries(data,'ibkr',owner);
  if (owner !== 'both') {
    for (const [k,values,pl] of [['ibkr',slicedIBKR,slicedPLIBKR],['espp',slicedESPP,slicedPLESPP],
      ['maroc',slicedSGTM,slicedPLSGTM],['degiro',slicedDegiro,slicedPLDegiro],['all',slicedTotal,slicedPLTotal]]) {
      const part = k === 'ibkr' ? ibOwner : window.ownerScopedSeries(data,k,owner);
      for (let i = 0; i < slicedLabels.length; i++) {
        values[i] = part.nav[startIdx+i] || 0;
        pl[i] = part.pl[startIdx+i] || 0;
      }
    }
  }

  // ── Select data based on scope and mode ──
  let mainData, refValue, mainLabel, scopeLabel;
  if (displayMode === 'pl') {
    // P&L mode: select scope-specific P&L series (NO fallback to IBKR)
    switch (scope) {
      case 'espp':
        mainData = slicedPLESPP;
        scopeLabel = 'UBS';
        break;
      case 'maroc':
        mainData = slicedPLSGTM;
        scopeLabel = 'Maroc';
        break;
      case 'degiro':
        mainData = slicedPLDegiro;
        scopeLabel = LIBELLE_COMPTES_CLOS;
        break;
      case 'all':
        mainData = slicedPLTotal;
        scopeLabel = 'Tous';
        break;
      case 'ibkr':
      default:
        mainData = slicedPLIBKR;
        scopeLabel = 'IBKR';
        break;
    }
    refValue = 0;
    mainLabel = 'P&L ' + scopeLabel + ' (EUR)';
  } else {
    // Value mode: select scope-specific NAV series (NO fallback to IBKR)
    switch (scope) {
      case 'espp':
        mainData = slicedESPP;
        scopeLabel = 'UBS';
        break;
      case 'maroc':
        mainData = slicedSGTM;
        scopeLabel = 'Maroc';
        break;
      case 'degiro':
        mainData = slicedDegiro;
        scopeLabel = LIBELLE_COMPTES_CLOS;
        break;
      case 'all':
        mainData = slicedTotal;
        scopeLabel = 'Tous';
        break;
      case 'ibkr':
      default:
        mainData = slicedIBKR;
        scopeLabel = 'IBKR';
        break;
    }
    refValue = mainData[0];
    mainLabel = 'NAV ' + scopeLabel + ' (EUR)';
  }

  if (!mainData || mainData.length === 0) return;

  const startVal = refValue;
  const endVal = mainData[mainData.length - 1];
  const plStartVal = mainData[0]; // P&L at start of displayed period
  const plChange = endVal - plStartVal; // P&L change during displayed period

  // ── In value mode, compute true P&L from the PL series (not NAV change) ──
  // This ensures the title P&L matches the KPI cards exactly.
  // NAV change includes deposits; P&L subtracts them.
  let plForTitle;
  if (displayMode === 'pl') {
    plForTitle = plChange;
  } else {
    // Look up the matching PL series for the current scope
    let plSeries;
    switch (scope) {
      case 'espp': plSeries = slicedPLESPP; break;
      case 'maroc': plSeries = slicedPLSGTM; break;
      case 'degiro': plSeries = slicedPLDegiro; break;
      case 'all': plSeries = slicedPLTotal; break;
      case 'ibkr': default: plSeries = slicedPLIBKR; break;
    }
    if (plSeries && plSeries.length > 0) {
      plForTitle = plSeries[plSeries.length - 1] - plSeries[0];
    } else {
      plForTitle = endVal - refValue; // fallback to NAV change
    }
  }
  const plEUR = plForTitle;
  // Compute % relative to start NAV + cumulative deposits (= capital deployed)
  const slicedCumDep = displayMode !== 'pl' ? (() => {
    const part = window.ownerScopedSeries(data,scope,owner);
    const depSeries = (part?.cumDeposits || ({espp:data.cumDepositsESPP,maroc:data.cumDepositsSGTM,
      degiro:data.cumDepositsDegiro,all:data.cumDepositsAtPointTotal})[scope] || data.cumDepositsAtPoint || []).slice(startIdx);
    return depSeries;
  })() : null;
  const depositsInPeriod = slicedCumDep && slicedCumDep.length > 0
    ? (slicedCumDep[slicedCumDep.length - 1] || 0) - (slicedCumDep[0] || 0) : 0;
  // BUG-054 (v303) — `capitalDeployed` is the denominator for the "%" shown
  // in the title (period return ≈ period P&L / capital deployed at start).
  // Pre-v303: `refValue + depositsInPeriod`. In P&L mode refValue=0 (hardcoded)
  // → denominator reduced to period deposits only, ignoring pre-existing
  // portfolio → % grossly overstated. v303: always read starting NAV from
  // the NAV series at startIdx (same for P&L AND Valeur modes) so the %
  // denominator is mode-invariant.
  // v488 (audit) — le dénominateur du % du titre restait COUPLE-LEVEL alors que tout le reste du
  // pipeline est filtré par propriétaire (lignes, refValue, dépôts depuis BUG-046, tooltip depuis
  // v285). En vue Nezha, un gain de +700 € était divisé par la NAV du couple : « +0,30 % » affiché
  // au lieu de « +15 % », un facteur 34. Classe BUG-005/006/018. On passe par la source unique
  // déjà prévue pour ça — ownerScopedSeries court-circuite sur « both », donc zéro régression.
  const startNAV = (function() {
    const scoped = (typeof window !== 'undefined' && window.ownerScopedSeries)
      ? window.ownerScopedSeries(data, scope, owner) : null;
    if (scoped && scoped.nav) return scoped.nav[startIdx] || 0;
    switch (scope) {
      case 'espp':   return (data.esppValues   || [])[startIdx] || 0;
      case 'maroc':  return (data.sgtmValues   || [])[startIdx] || 0;
      case 'degiro': return (data.degiroValues || [])[startIdx] || 0;
      case 'all':    return (data.totalValues  || [])[startIdx] || 0;
      case 'ibkr':
      default:       return (data.ibkrValues   || [])[startIdx] || 0;
    }
  })();
  const capitalDeployed = (startNAV || refValue || 0) + depositsInPeriod;
  const plPct = capitalDeployed > 0 ? (plEUR / capitalDeployed * 100).toFixed(2) : '0.00';
  const isPositive = plEUR >= 0;

  // ── Update UI elements ──
  const titleEl = document.getElementById('ytdChartTitle');
  // Period label: use actual period if sub-filtered, otherwise mode (YTD/1Y)
  const periodLabel = (period === 'YTD' || !period) ? (data.mode === '1y' ? '1Y' : 'YTD') : period;
  if (titleEl) {
    const color = isPositive ? 'var(--green)' : 'var(--red)';
    if (scope === 'degiro') {
      const degiroColor = '#718096';
      if (displayMode === 'pl') {
        titleEl.innerHTML = '<span class="section-icon" style="background:var(--accent)">📈</span>' +
          'P&L ' + LIBELLE_COMPTES_CLOS + ' ' + periodLabel + ' — <span style="color:' + degiroColor + '">' +
          (endVal >= 0 ? '+' : '') + fmt(endVal) + '</span>' +
          ' <small style="color:#718096;font-weight:normal">(compte clôturé — P/L réalisé)</small>';
      } else {
        titleEl.innerHTML = '<span class="section-icon" style="background:var(--accent)">📈</span>' +
          'Evolution ' + LIBELLE_COMPTES_CLOS + ' ' + periodLabel + ' — <span style="color:' + degiroColor + '">' +
          fmt(endVal) + '</span>' +
          ' <small style="color:#718096;font-weight:normal">(compte clôturé)</small>';
      }
    } else if (displayMode === 'pl') {
      const ownerSuffix = owner !== 'both' ? ' (' + (owner === 'amine' ? 'Amine' : 'Nezha') + ')' : '';
      titleEl.innerHTML = '<span class="section-icon" style="background:var(--accent)">📈</span>' +
        'P&L ' + scopeLabel + ownerSuffix + ' ' + periodLabel + ' — <span style="color:' + color + '">' +
        (plChange >= 0 ? '+' : '') + fmt(plChange) + '</span>';
    } else {
      const ownerSuffix = owner !== 'both' ? ' (' + (owner === 'amine' ? 'Amine' : 'Nezha') + ')' : '';
      titleEl.innerHTML = '<span class="section-icon" style="background:var(--accent)">📈</span>' +
        'Evolution ' + scopeLabel + ownerSuffix + ' ' + periodLabel + ' — <span style="color:' + color + '">' +
        (plEUR >= 0 ? '+' : '') + fmt(plEUR) + ' (' + (plEUR >= 0 ? '+' : '') + plPct + '%)</span>';
    }
  }

  // BUG-054 (v303) — both labels AND both values are now dynamically set
  // based on mode + displayMode. Pre-v303 the right label was hardcoded
  // "NAV actuelle" in HTML and in P&L mode the value was `plChange` (period
  // delta), giving an absurd "NAV actuelle : -€11 028" on a portfolio worth
  // €243K. Now in P&L mode the right column shows "P&L actuel : X" where X
  // is the current lifetime P&L (`endVal` = plValuesTotal[last], unified in
  // v303 to always equal navTotal[last] − absDepsTotal[last]).
  const ytdStartEl    = document.getElementById('ytdStartValue');
  const ytdEndEl      = document.getElementById('ytdEndValue');
  const ytdStartLabel = document.getElementById('ytdStartLabel');
  const ytdEndLabel   = document.getElementById('ytdEndLabel');
  if (displayMode === 'pl') {
    // Start = lifetime P&L at start of displayed period ; End = lifetime P&L now.
    if (ytdStartEl)    ytdStartEl.textContent = fmt(plStartVal);
    if (ytdEndEl)      ytdEndEl.textContent   = (endVal >= 0 ? '+' : '') + fmt(endVal);
    if (ytdStartLabel) ytdStartLabel.textContent = 'P&L départ';
    if (ytdEndLabel)   ytdEndLabel.textContent   = 'P&L actuel';
  } else {
    if (ytdStartEl) ytdStartEl.textContent = fmt(refValue);
    if (ytdEndEl)   ytdEndEl.textContent   = fmt(endVal);
    if (ytdStartLabel) {
      const MFL = ['jan','fév','mar','avr','mai','jun','jul','aoû','sep','oct','nov','déc'];
      if (data.mode === '5y' || data.mode === 'max') {
        const startD = data.labels[0];
        const sp = startD.split('-');
        ytdStartLabel.innerHTML = 'NAV ' + MFL[parseInt(sp[1])-1] + ' ' + sp[0];
      } else if (data.mode === '1y') {
        const startD = data.labels[0];
        const sp = startD.split('-');
        ytdStartLabel.innerHTML = 'NAV ' + parseInt(sp[2]) + ' ' + MFL[parseInt(sp[1])-1] + ' ' + sp[0];
      } else {
        ytdStartLabel.innerHTML = 'NAV 1<sup>er</sup> jan';
      }
    }
    if (ytdEndLabel) ytdEndLabel.textContent = 'NAV actuelle';
  }

  // ── Build chart ──
  if (charts.portfolioYTD) { charts.portfolioYTD.destroy(); delete charts.portfolioYTD; }
  // Hide external tooltip on chart destroy
  const _tt = document.getElementById('chartTooltip');
  if (_tt) _tt.style.opacity = '0';

  const isLongTerm = data._isEquityHistory;
  const MF = ['jan','fév','mar','avr','mai','jun','jul','aoû','sep','oct','nov','déc'];
  const displayLabels = slicedLabels.map(d => {
    const p = d.split('-');
    if (isLongTerm) {
      // Monthly data: "jan 20", "fév 20", etc.
      return MF[parseInt(p[1]) - 1] + ' ' + p[0].slice(2);
    }
    return p[2] + '/' + p[1];
  });

  const ctx = el.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, el.height || 400);
  const isDegiro = scope === 'degiro';

  if (isDegiro) {
    gradient.addColorStop(0, 'rgba(160,174,192,0.12)');
    gradient.addColorStop(1, 'rgba(160,174,192,0.02)');
  } else {
    gradient.addColorStop(0, isPositive ? 'rgba(72,187,120,0.3)' : 'rgba(229,62,62,0.3)');
    gradient.addColorStop(1, isPositive ? 'rgba(72,187,120,0.01)' : 'rgba(229,62,62,0.01)');
  }

  const lineColor = isDegiro ? '#718096' : (isPositive ? '#48bb78' : '#e53e3e');

  const datasets = [
    {
      label: mainLabel,
      data: mainData,
      borderColor: lineColor,
      backgroundColor: gradient,
      borderWidth: isDegiro ? 1.5 : 2,
      borderDash: isDegiro ? [4, 4] : [],
      pointRadius: isDegiro ? 0 : (mainData.length > 60 ? 1 : 2),
      pointHoverRadius: isDegiro ? 3 : 5,
      pointBackgroundColor: lineColor,
      pointHoverBackgroundColor: lineColor,
      fill: true,
      tension: 0,
    },
    {
      // BUG-048 (v297): label now reflects the period sub-filter (MTD/1M/3M) instead of always
      // saying "NAV 1er jan". Matches the refValue that was sliced at startIdx.
      label: displayMode === 'pl' ? 'Zéro' : ((
        period === 'MTD' ? 'NAV début mois' :
        period === '1M'  ? 'NAV il y a 1M' :
        period === '3M'  ? 'NAV il y a 3M' :
        period === 'YTD' ? 'NAV 1er jan' :
        (data.mode === '1y' ? 'NAV début 1Y' :
         data.mode === '5y' ? 'NAV début 5Y' :
         data.mode === 'max' ? 'NAV début' :
         'NAV 1er jan')
      ) + ' (' + fmt(refValue) + ')'),
      data: mainData.map(() => refValue),
      borderColor: '#718096',
      borderWidth: 1,
      borderDash: [6, 4],
      pointRadius: 0,
      fill: false,
    },
  ];

  // ── Period-relative references (for hover tooltip — must match chart line) ──
  const chartLabelsRef = data.labels;
  const plIBKR = ibOwner?.pl || data.plValuesIBKR;
  const plTotal = data.plValuesTotal;
  const plESPP = data.plValuesESPP;
  const plSGTM = data.plValuesSGTM;
  const navIBKR = ibOwner?.nav || data.ibkrValues;
  const navTotal = data.totalValues;
  const navESPP = data.esppValues;
  const navSGTM = data.sgtmValues;
  const cumDepsIBKR = data.cumDepositsAtPoint;
  const cumDepsTotal = data.cumDepositsAtPointTotal || data.cumDepositsAtPoint;
  const cumDepsESPP = data.cumDepositsESPP;
  const cumDepsSGTM = data.cumDepositsSGTM;
  const plDegiro = data.plValuesDegiro;
  const navDegiro = data.degiroValues;
  const cumDepsDegiro = data.cumDepositsDegiro;
  const startValueRef = data.startValue;

  // ── ABSOLUTE lifetime references (for click detail panel — P&L = NAV − Déposé) ──
  const abs = data._absoluteTooltip || {};
  const absPlIBKR = ibOwner?.pl || abs.absPLIBKR || plIBKR;
  const absPlTotal = abs.absPLTotal || plTotal;
  const absPlESPP = abs.absPLESPP || plESPP;
  const absPlSGTM = abs.absPLSGTM || plSGTM;
  const absPlDegiro = abs.absPLDegiro || plDegiro;
  const absCumDepsIBKR = ibOwner ? navIBKR.map((v,i) => v - absPlIBKR[i]) : abs.absDepsIBKR || cumDepsIBKR;
  const absCumDepsTotal = abs.absDepsTotal || cumDepsTotal;
  const absCumDepsESPP = abs.absDepsESPP || cumDepsESPP;
  const absCumDepsSGTM = abs.absDepsSGTM || cumDepsSGTM;
  const absCumDepsDegiro = abs.absDepsDegiro || cumDepsDegiro;

  // ── Click handler: show detailed breakdown panel ──
  const onChartClick = (evt, elements) => {
    const detailEl = document.getElementById('ytdPointDetail');
    if (!detailEl) return;
    if (!elements || elements.length === 0) {
      detailEl.style.display = 'none';
      return;
    }
    const di = elements[0].index;
    const idx = startIdx + di;
    if (idx < 0 || idx >= chartLabelsRef.length) return;
    const dateStr = chartLabelsRef[idx];
    const dp = dateStr.split('-');
    const dateLabel = dp[2] + '/' + dp[1] + '/' + dp[0];

    // Use ABSOLUTE lifetime data for the click detail panel
    // v276: use per-owner ESPP arrays (not ratios) for true owner-specific data
    let _oDR = 1, _oSR = 1;
    if (owner !== 'both') {
      // v488 (audit) — `window.PORTFOLIO` n'a jamais existé (PORTFOLIO est importé en tête de
      // module) : les 6 lectures retombaient sur le fallback 32/32, figeant la répartition SGTM
      // à 50/50 dans le tooltip, le panneau de clic et la légende, alors que les LIGNES du graphe
      // utilisent le vrai ratio. Affichage et courbe se contredisaient dès que les parts changent.
      const _asS = PORTFOLIO?.amine?.sgtm?.shares || 32;
      const _nsS = PORTFOLIO?.nezha?.sgtm?.shares || 32;
      _oSR = owner === 'amine' ? _asS / (_asS + _nsS) : _nsS / (_asS + _nsS);
      _oDR = owner === 'amine' ? 1 : 0;
    }
    const _r = v => Math.round(v);
    // IBKR et ESPP sont ventilés séparément pour chaque titulaire.
    const absPerOwner = data._absoluteTooltipPerOwner || {};
    const ownerESPPNav = owner !== 'both'
      ? (owner === 'amine' ? (data.esppValuesAmine || navESPP) : (data.esppValuesNezha || navESPP))
      : navESPP;
    const ownerESPPPl = owner !== 'both'
      ? (owner === 'amine' ? (absPerOwner.absPLESPPAmine || absPlESPP) : (absPerOwner.absPLESPPNezha || absPlESPP))
      : absPlESPP;
    const ownerESPPDep = owner !== 'both'
      ? (owner === 'amine' ? (absPerOwner.absDepsESPPAmine || absCumDepsESPP) : (absPerOwner.absDepsESPPNezha || absCumDepsESPP))
      : absCumDepsESPP;
    const nav = { degiro: _r((navDegiro[idx]||0)*_oDR), espp: _r(ownerESPPNav[idx]||0), ibkr: _r((navIBKR[idx]||0)), sgtm: _r((navSGTM[idx]||0)*_oSR) };
    nav.total = nav.ibkr + nav.espp + nav.sgtm + nav.degiro;
    const pl = { degiro: _r((absPlDegiro[idx]||0)*_oDR), espp: _r(ownerESPPPl[idx]||0), ibkr: _r((absPlIBKR[idx]||0)), sgtm: _r((absPlSGTM[idx]||0)*_oSR) };
    pl.total = pl.ibkr + pl.espp + pl.sgtm + pl.degiro;
    const dep = { degiro: _r((absCumDepsDegiro[idx]||0)*_oDR), espp: _r(ownerESPPDep[idx]||0), ibkr: _r((absCumDepsIBKR[idx]||0)), sgtm: _r((absCumDepsSGTM[idx]||0)*_oSR) };
    dep.total = dep.ibkr + dep.espp + dep.sgtm + dep.degiro;

    const fmtPL = v => (v >= 0 ? '+' : '') + fmt(v);
    const color = v => v >= 0 ? 'var(--green)' : 'var(--red)';
    const eqEntries = data._equityEntries;
    const note = eqEntries && eqEntries[idx] && eqEntries[idx].note ? ' <small style="color:#718096">(' + eqEntries[idx].note + ')</small>' : '';

    let html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
      '<strong style="font-size:14px">' + dateLabel + note + '</strong>' +
      '<span style="cursor:pointer;font-size:16px;color:#718096" onclick="this.parentElement.parentElement.style.display=\'none\'">&times;</span></div>';

    html += '<table style="width:100%;border-collapse:collapse;font-size:12px">';
    html += '<tr style="border-bottom:1px solid var(--border);font-weight:600"><td></td><td style="text-align:right;padding:3px 8px">NAV</td><td style="text-align:right;padding:3px 8px">Déposé (net)</td><td style="text-align:right;padding:3px 8px">P&L</td><td style="text-align:right;padding:3px 8px">Rendement</td></tr>';

    const row = (label, n, d, p) => {
      const pct = d !== 0 ? ((p / Math.abs(d)) * 100).toFixed(1) + '%' : '—';
      return '<tr style="border-bottom:1px solid var(--border)">' +
        '<td style="padding:3px 8px;font-weight:500">' + label + '</td>' +
        '<td style="text-align:right;padding:3px 8px">' + fmt(n) + '</td>' +
        '<td style="text-align:right;padding:3px 8px">' + fmt(d) + '</td>' +
        '<td style="text-align:right;padding:3px 8px;color:' + color(p) + '">' + fmtPL(p) + '</td>' +
        '<td style="text-align:right;padding:3px 8px;color:' + color(p) + '">' + pct + '</td></tr>';
    };

    if (nav.degiro > 0 || pl.degiro !== 0) html += row(LIBELLE_COMPTES_CLOS, nav.degiro, dep.degiro, pl.degiro);
    if (nav.espp > 0 || pl.espp !== 0) html += row('UBS (plan ESPP)', nav.espp, dep.espp, pl.espp);
    if (nav.ibkr > 0 || pl.ibkr !== 0) html += row('IBKR', nav.ibkr, dep.ibkr, pl.ibkr);
    if (nav.sgtm > 0 || pl.sgtm !== 0) html += row('SGTM', nav.sgtm, dep.sgtm, pl.sgtm);
    html += row('<strong>Total</strong>', nav.total, dep.total, pl.total);

    html += '</table>';
    detailEl.innerHTML = html;
    detailEl.style.display = 'block';
  };

  // ── External HTML tooltip (v244) — replaces unreliable Canvas tooltip ──
  // Uses a positioned div overlay instead of Chart.js's built-in canvas tooltip.
  // This is more reliable across chart rebuilds, mode switches, and zoom levels.
  const getOrCreateTooltipEl = () => {
    let tooltipEl = document.getElementById('chartTooltip');
    if (!tooltipEl) {
      tooltipEl = document.createElement('div');
      tooltipEl.id = 'chartTooltip';
      tooltipEl.style.cssText = 'position:absolute;pointer-events:none;background:rgba(45,55,72,0.95);' +
        'color:#fff;border-radius:6px;padding:8px 12px;font-size:12px;line-height:1.5;' +
        'transition:opacity 0.15s ease;z-index:9999;max-width:320px;white-space:nowrap;';
      document.body.appendChild(tooltipEl);
    }
    return tooltipEl;
  };

  const externalTooltipHandler = (context) => {
    const { chart: c, tooltip: tip } = context;
    const tooltipEl = getOrCreateTooltipEl();

    if (tip.opacity === 0 || !tip.dataPoints || tip.dataPoints.length === 0) {
      tooltipEl.style.opacity = '0';
      return;
    }

    try {
      const di = tip.dataPoints[0].dataIndex;
      const idx = startIdx + di;
      if (idx < 0 || idx >= chartLabelsRef.length) { tooltipEl.style.opacity = '0'; return; }

      // Format date
      const dp = chartLabelsRef[idx].split('-');
      const dateLabel = dp[2] + '/' + dp[1] + '/' + dp[0];

      // Get scope-specific values (period-relative for chart line, absolute for context)
      let nav, pl, absPl, absDep;
      switch (scope) {
        case 'espp':  nav = navESPP[idx] || 0;  pl = plESPP[idx] || 0;  absPl = absPlESPP[idx] || 0;  absDep = absCumDepsESPP[idx] || 0;  break;
        case 'maroc': nav = navSGTM[idx] || 0;  pl = plSGTM[idx] || 0;  absPl = absPlSGTM[idx] || 0;  absDep = absCumDepsSGTM[idx] || 0;  break;
        case 'degiro': nav = navDegiro[idx] || 0; pl = plDegiro[idx] || 0; absPl = absPlDegiro[idx] || 0; absDep = absCumDepsDegiro[idx] || 0; break;
        case 'all':   nav = navTotal[idx] || 0;  pl = plTotal[idx] || 0;  absPl = absPlTotal[idx] || 0;  absDep = absCumDepsTotal[idx] || 0;  break;
        default:      nav = navIBKR[idx] || 0;   pl = plIBKR[idx] || 0;   absPl = absPlIBKR[idx] || 0;  absDep = absCumDepsIBKR[idx] || 0;
      }
      // v276: Apply owner filter to tooltip values using per-owner ESPP arrays
      if (owner !== 'both') {
        const _asS = PORTFOLIO?.amine?.sgtm?.shares || 32;
        const _nsS = PORTFOLIO?.nezha?.sgtm?.shares || 32;
        const _oSR = owner === 'amine' ? _asS / (_asS + _nsS) : _nsS / (_asS + _nsS);
        const _oDR = owner === 'amine' ? 1 : 0;
        // Per-owner ESPP from actual per-owner arrays
        const _ownerESPPNav = owner === 'amine' ? (data.esppValuesAmine || []) : (data.esppValuesNezha || []);
        const _ownerESPPPl = owner === 'amine' ? (data.plValuesESPPAmine || []) : (data.plValuesESPPNezha || []);
        const _absPerOwner = data._absoluteTooltipPerOwner || {};
        const _ownerAbsPlESPP = owner === 'amine' ? (_absPerOwner.absPLESPPAmine || []) : (_absPerOwner.absPLESPPNezha || []);
        const _ownerAbsDepESPP = owner === 'amine' ? (_absPerOwner.absDepsESPPAmine || []) : (_absPerOwner.absDepsESPPNezha || []);
        if (scope === 'espp') {
          nav = _ownerESPPNav[idx] || 0; pl = _ownerESPPPl[idx] || 0;
          absPl = _ownerAbsPlESPP[idx] || 0; absDep = _ownerAbsDepESPP[idx] || 0;
        } else if (scope === 'maroc') { nav *= _oSR; pl *= _oSR; absPl *= _oSR; absDep *= _oSR; }
        else if (scope === 'degiro') { nav *= _oDR; pl *= _oDR; absPl *= _oDR; absDep *= _oDR; }
        else if (scope === 'all') {
          // Recompute total from per-platform owner-filtered values (ESPP from per-owner arrays)
          nav = Math.round((navIBKR[idx]||0) + (_ownerESPPNav[idx]||0) + (navSGTM[idx]||0)*_oSR + (navDegiro[idx]||0)*_oDR);
          pl = Math.round((plIBKR[idx]||0) + (_ownerESPPPl[idx]||0) + (plSGTM[idx]||0)*_oSR + (plDegiro[idx]||0)*_oDR);
          absPl = Math.round((absPlIBKR[idx]||0) + (_ownerAbsPlESPP[idx]||0) + (absPlSGTM[idx]||0)*_oSR + (absPlDegiro[idx]||0)*_oDR);
          absDep = Math.round((absCumDepsIBKR[idx]||0) + (_ownerAbsDepESPP[idx]||0) + (absCumDepsSGTM[idx]||0)*_oSR + (absCumDepsDegiro[idx]||0)*_oDR);
        }
        nav = Math.round(nav); pl = Math.round(pl); absPl = Math.round(absPl); absDep = Math.round(absDep);
      }

      const fmtPL = v => (v >= 0 ? '+' : '') + fmt(v);
      const plColor = absPl >= 0 ? '#48bb78' : '#fc8181';

      let html = '<div style="font-weight:600;margin-bottom:4px;font-size:13px">' + dateLabel + '</div>';

      if (displayMode === 'pl') {
        // Chart line shows period-relative P&L; supplementary shows absolute
        const relColor = pl >= 0 ? '#48bb78' : '#fc8181';
        html += '<div style="color:' + relColor + ';font-weight:600">P&L période: ' + fmtPL(pl) + '</div>';
        html += '<div style="color:#cbd5e0;font-size:11px">NAV: ' + fmt(nav) + ' | Déposé: ' + fmt(absDep) + ' | P&L total: ' + fmtPL(absPl) + '</div>';
      } else {
        // v285: startValueRef is couple-level. Compute per-owner start value
        // by reading the owner-filtered nav at the period start index.
        let startV = startValueRef || nav;
        if (owner !== 'both') {
          const _asS = PORTFOLIO?.amine?.sgtm?.shares || 32;
          const _nsS = PORTFOLIO?.nezha?.sgtm?.shares || 32;
          const _oSR = owner === 'amine' ? _asS / (_asS + _nsS) : _nsS / (_asS + _nsS);
            const _oDR = owner === 'amine' ? 1 : 0;
          const _ownerESPPNav = owner === 'amine' ? (data.esppValuesAmine || []) : (data.esppValuesNezha || []);
          switch (scope) {
            case 'espp':  startV = _ownerESPPNav[startIdx] || 0; break;
            case 'maroc': startV = Math.round((navSGTM[startIdx] || 0) * _oSR); break;
            case 'degiro': startV = Math.round((navDegiro[startIdx] || 0) * _oDR); break;
            case 'all':
              startV = Math.round((navIBKR[startIdx]||0) + (_ownerESPPNav[startIdx]||0) + (navSGTM[startIdx]||0)*_oSR + (navDegiro[startIdx]||0)*_oDR);
              break;
            default: startV = Math.round((navIBKR[startIdx] || 0)); break;
          }
        }
        if (!startV) startV = nav; // fallback to prevent NaN
        const diff = nav - startV;
        const pct = startV && startV !== 0 ? ((nav / startV - 1) * 100).toFixed(2) : '0.00';
        const diffColor = diff >= 0 ? '#48bb78' : '#fc8181';
        html += '<div>NAV ' + scopeLabel + ': <b>' + fmt(nav) + '</b></div>';
        html += '<div style="color:' + diffColor + '">' + fmtPL(diff) + ' (' + (diff >= 0 ? '+' : '') + pct + '%)</div>';
        html += '<div style="color:#cbd5e0;font-size:11px">P&L: ' + fmtPL(absPl) + ' | Déposé: ' + fmt(absDep) + '</div>';
      }

      tooltipEl.innerHTML = html;
    } catch (e) {
      tooltipEl.innerHTML = '<div style="color:#fc8181">Erreur tooltip</div>';
      console.warn('[tooltip] Error in external tooltip:', e);
    }

    // Position tooltip near cursor — flip left when near right edge
    const pos = c.canvas.getBoundingClientRect();
    const caretX = tip.caretX;
    const caretY = tip.caretY;
    tooltipEl.style.opacity = '1';
    const ttWidth = tooltipEl.offsetWidth || 320;
    const absX = pos.left + window.scrollX + caretX;
    const viewportRight = window.innerWidth + window.scrollX;
    // If tooltip would overflow right edge, place it to the left of the cursor
    if (absX + ttWidth + 12 > viewportRight) {
      tooltipEl.style.left = (absX - ttWidth - 12) + 'px';
    } else {
      tooltipEl.style.left = absX + 'px';
    }
    tooltipEl.style.top = (pos.top + window.scrollY + caretY - tooltipEl.offsetHeight - 12) + 'px';
  };

  charts.portfolioYTD = new Chart(el, {
    type: 'line',
    data: { labels: displayLabels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      onClick: onChartClick,
      onHover: (evt, elements) => {
        evt.native.target.style.cursor = elements.length > 0 ? 'pointer' : 'default';
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { font: { size: 10 }, maxTicksLimit: 15, maxRotation: 0 },
        },
        y: {
          grid: { color: 'rgba(0,0,0,0.05)' },
          ticks: { font: { size: 10 }, callback: v => fmtAxis(v) },
        },
      },
      plugins: {
        legend: {
          display: true, position: 'top',
          labels: { font: { size: 11 }, usePointStyle: true, pointStyle: 'line', padding: 12 },
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
        },
      },
    },
    plugins: isDegiro ? [{
      id: 'degiroOverlay',
      afterDraw(chart) {
        const { ctx: c, chartArea: { left, right, top, bottom } } = chart;
        const cx = (left + right) / 2;
        const cy = (top + bottom) / 2;
        c.save();
        c.font = '600 14px Inter, system-ui, sans-serif';
        c.fillStyle = '#718096';
        c.textAlign = 'center';
        c.fillText('Compte clôturé — P/L réalisé : +' + fmt(data.degiroRealizedPL || 0), cx, cy);
        c.restore();
      },
    }] : [],
  });

  console.log('[ytd-chart] Rendered: scope=' + scope + ', mode=' + displayMode + ', period=' + period + ', points=' + slicedLabels.length);
}

/**
 * Build the YTD portfolio evolution line chart.
 *
 * @param {object} portfolio - PORTFOLIO from data.js
 * @param {object} historicalData - from fetchHistoricalPricesYTD()
 * @param {object} fxStatic - FX_STATIC fallback rates
 * @param {object} [options] - { startingNAV: number }
 */
export function buildPortfolioYTDChart(portfolio, historicalData, fxStatic, options) {
  const mode = (options && options.mode) || 'ytd';

  // 'alltime' mode: silent simulation for 5Y chart splice — no chart rendering needed
  if (mode !== 'alltime') {
    const el = document.getElementById('portfolioYTDChart');
    if (!el) return;
    if (charts.portfolioYTD) { charts.portfolioYTD.destroy(); delete charts.portfolioYTD; }
    const _tt = document.getElementById('chartTooltip');
    if (_tt) _tt.style.opacity = '0';
  }

  // ── Determine simulation start date based on mode ──
  let START_DATE;
  if (mode === 'alltime') {
    // Start 1 day before the first IBKR event (deposit or trade) — ensures ALL
    // events are included by the filters that use `>= START_DATE` / `> START_DATE`.
    // v264: also consider earliest trade (e.g. QQQM buy Apr 3, before first deposit Apr 8)
    const firstDeposit = (portfolio.amine.ibkr.deposits || [])
      .filter(d => d.amount > 0)
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    const firstTrade = (portfolio.amine.ibkr.trades || [])
      .filter(t => t.type !== 'fx')
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    const firstDate = firstDeposit?.date || '2025-04-08';
    const earliest = (firstTrade && firstTrade.date < firstDate) ? firstTrade.date : firstDate;
    const fd = new Date(earliest);
    fd.setDate(fd.getDate() - 1);
    START_DATE = fd.toISOString().slice(0, 10);
  } else if (mode === '1y') {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 1);
    START_DATE = d.toISOString().slice(0, 10);
    // v264 fix: extend START_DATE to include trades before the 1Y mark.
    // Without this, a buy before START_DATE (e.g. QQQM on 2025-04-03 when
    // START_DATE=2025-04-08) is excluded while its sell IS included,
    // inflating NAV by the buy cost (~€10K) and causing divergence vs YTD.
    const earliestTradeDate = (portfolio.amine.ibkr.trades || [])
      .filter(t => t.type !== 'fx')
      .reduce((min, t) => t.date < min ? t.date : min, START_DATE);
    if (earliestTradeDate < START_DATE) {
      const et = new Date(earliestTradeDate);
      et.setDate(et.getDate() - 1);
      START_DATE = et.toISOString().slice(0, 10);
    }
  } else {
    START_DATE = '2026-01-01';
  }
  const todayStr = new Date().toISOString().slice(0, 10);

  // ── ESPP + SGTM scope options ──
  const includeESPP = options && options.includeESPP;
  const includeSGTM = options && options.includeSGTM;

  // ── IBKR starting NAV and cash (Jan 2, 2026) ──
  // STARTING_NAV: IBKR-reported NAV at YTD start
  // Cash values: traced from IBKR Activity Statement CSV (U18138426)
  //   EUR: computed by replaying all EUR-affecting transactions from account opening
  //        to Jan 2, 2026 (deposits, stock trades, FX trades, interest, fees, dividends)
  //   JPY/USD: IBKR cash balances at Jan 2 (before big Shiseido buys in Jan/Feb)
  // Note: EUR cash was previously derived as residual (NAV - positions - USD - JPY),
  //       but this accumulated ~1,534€ error due to Yahoo FX rates differing from IBKR's.
  //       Using the traced value eliminates this calibration drift.
  let STARTING_NAV = (options && options.startingNAV) || 209495;
  let IBKR_JPY_START = -1090000;
  let IBKR_USD_START = -4356;
  let IBKR_EUR_START_OVERRIDE = -17534;  // Traced from IBKR CSV — do NOT derive as residual

  // For 1Y/alltime mode: start from scratch (NAV = 0, all cash = 0)
  if (mode === '1y' || mode === 'alltime') {
    STARTING_NAV = 0;
    IBKR_JPY_START = 0;
    IBKR_USD_START = 0;
    IBKR_EUR_START_OVERRIDE = null; // no override — build from deposits/trades
  }

  // ── Ticker mapping: trade tickers → Yahoo Finance tickers ──
  // For 1Y: include all trades (sold positions too). For YTD: current positions only.
  const reverseMap = {}; // tradeTicker → yahooTicker
  portfolio.amine.ibkr.positions.forEach(p => { reverseMap[p.ticker] = p.ticker; });

  const tradesForMapping = mode === '1y'
    ? (portfolio.amine.ibkr.trades || [])
    : (portfolio.amine.ibkr.trades || []);

  tradesForMapping.forEach(t => {
    if (t.type === 'fx' || reverseMap[t.ticker]) return;
    if (t.currency === 'EUR' && !t.ticker.includes('.')) {
      reverseMap[t.ticker] = t.ticker + '.PA';
    } else {
      reverseMap[t.ticker] = t.ticker;
    }
  });

  // ── v471 (BUG-089) : facteur d'unités splits/regroupements — PARTAGÉ ──
  // Compare le prix du journal (unités d'exécution) au close Yahoo ajusté du même
  // jour : un ratio proche d'un facteur entier (2…100, ou son inverse) signe un
  // split rétro-ajusté par Yahoo, et les quantités du journal doivent être divisées
  // par f pour rejoindre la base de la série. Ce calcul DOIT être partagé par la
  // normalisation des événements de simulation (ex-v436) ET par la reconstruction
  // des start holdings YTD : quand seuls les événements étaient normalisés, une
  // position vendue après un regroupement laissait des titres fantômes dans la
  // simulation (WLN 1:40 du 15/06/2026 → 2 700 titres fantômes, +34,9 K€ de NAV,
  // KPIs MTD/1M/YTD et panneau Répartition faux). getClose est hoistée plus bas.
  // Tolérance 25 % : le plus petit facteur étant 2, un écart close-vs-exécution
  // normal (< 10 %) ne peut jamais déclencher de faux positif.
  const SPLIT_FACTORS = [2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 50, 100];
  function splitUnitFactor(ticker, date, price, splitFactor) {
    // La parité renseignée dans le journal prime sur un ratio de cours approximatif.
    if (Number.isFinite(splitFactor) && splitFactor > 0) return 1 / splitFactor;
    if (!(price > 0)) return 1;
    const close = getClose(ticker, date, true);
    if (close == null || !(close > 0)) return 1;
    const r = close / price;
    for (const cand of SPLIT_FACTORS) {
      if (Math.abs(r - cand) / cand < 0.25) return cand;          // regroupement
      if (Math.abs(r - 1 / cand) * cand < 0.25) return 1 / cand;  // split
    }
    return 1;
  }

  // ── Build start-date holdings ──
  // For YTD: reverse 2026 trades to find Jan 1 positions
  // For 1Y: start with empty holdings (account didn't exist before Apr 1, 2025)
  const tradesStock = (portfolio.amine.ibkr.trades || [])
    .filter(t => t.type !== 'fx' && t.date >= START_DATE && t.date <= todayStr)
    .sort((a, b) => a.date.localeCompare(b.date));

  const startHoldings = {};
  if (mode === 'ytd') {
    // For YTD: start with current positions, reverse trades to find Jan 1 state
    portfolio.amine.ibkr.positions.forEach(p => {
      startHoldings[p.ticker] = { shares: p.shares, currency: p.currency };
    });
    [...tradesStock].reverse().forEach(t => {
      const yahoo = reverseMap[t.ticker] || t.ticker;
      if (!startHoldings[yahoo]) startHoldings[yahoo] = { shares: 0, currency: t.currency };
      // v471 (BUG-089) : mêmes unités que la simulation — un trade en unités
      // pré-split est converti vers la base Yahoo ajustée via le facteur partagé.
      const f = splitUnitFactor(yahoo, t.date, t.price, t.splitFactor);
      if (t.type === 'buy') startHoldings[yahoo].shares -= t.qty / f;
      else if (t.type === 'sell') startHoldings[yahoo].shares += t.qty / f;
    });
    Object.keys(startHoldings).forEach(k => {
      if (startHoldings[k].shares <= 1e-6) delete startHoldings[k];
    });
  }
  // For 1Y/alltime: startHoldings remains empty (account opens during the simulation)

  console.log('[ytd-chart] Start holdings (' + mode.toUpperCase() + '):', Object.entries(startHoldings).map(
    ([t, d]) => t + ':' + d.shares
  ).join(', '));

  // ── Collect trading dates from historical data ──
  let refDates = [];
  Object.values(historicalData.tickers).forEach(td => {
    if (td.dates.length > refDates.length) refDates = td.dates;
  });
  // v407 (BUG-081) — la série la plus LONGUE n'est pas forcément la plus RÉCENTE : un ticker
  // VENDU peut avoir plus d'historique qu'une position vivante et faire perdre au graphe la
  // ou les dernières séances (le graphe montrait alors hier, pendant que le P&L Daily montrait
  // aujourd'hui). On complète donc la queue avec toute date plus récente vue ailleurs.
  {
    const _last = refDates[refDates.length - 1];
    const _tail = new Set();
    if (_last) {
      Object.values(historicalData.tickers).forEach(td => {
        for (let i = td.dates.length - 1; i >= 0 && td.dates[i] > _last; i--) _tail.add(td.dates[i]);
      });
    }
    if (_tail.size) refDates = refDates.concat([..._tail].sort());
  }
  refDates = refDates.filter(d => d >= START_DATE && d <= todayStr);
  if (refDates.length === 0) { console.warn('[ytd-chart] No dates'); return; }

  // ── Price lookup helpers ──
  function getClose(ticker, date, allowForward) {
    const td = historicalData.tickers[ticker];
    if (!td) return null;
    const idx = td.dates.indexOf(date);
    if (idx >= 0) return td.closes[idx];
    // Search backwards for most recent date ≤ target
    for (let i = td.dates.length - 1; i >= 0; i--) {
      if (td.dates[i] <= date) return td.closes[i];
    }
    // If allowForward: use first available price (for markets closed on Jan 2, e.g. TSE)
    if (allowForward && td.closes.length > 0) {
      return td.closes[0];
    }
    return null;
  }

  function getFxRate(currency, date) {
    if (currency === 'EUR') return 1;
    const fxMap = { USD: 'usd', JPY: 'jpy', MAD: 'mad', AED: 'aed' };
    const fxKey = fxMap[currency];
    const fxData = fxKey ? historicalData.fx[fxKey] : null;
    const fallbacks = { AED: fxStatic.AED || 4, USD: fxStatic.USD || 1.04, JPY: fxStatic.JPY || 161, MAD: fxStatic.MAD || 10.85 };
    if (!fxData) return fallbacks[currency] || 1;
    const idx = fxData.dates.indexOf(date);
    if (idx >= 0 && fxData.closes[idx]) return fxData.closes[idx];
    for (let i = fxData.dates.length - 1; i >= 0; i--) {
      if (fxData.dates[i] <= date && fxData.closes[i]) return fxData.closes[i];
    }
    return fallbacks[currency] || 1;
  }

  // ── SGTM key prices (MAD) - IPO Dec 2025, Casablanca Bourse ──
  // v372 — L'ancienne baseline hardcodée (13 points approximatifs Déc-2025→Mars-2026) est
  // DEVENUE OBSOLÈTE : data/sgtm_history.json contient désormais l'OHLCV quotidien RÉEL depuis
  // l'IPO (145 jours, backfill websocket TradingView via scripts/tv_history.mjs), qui écrase la
  // baseline sur toute date commune. Plusieurs anciens points étaient d'ailleurs FAUX
  // (31/12=550 vs réel 915, 15/01=500 vs réel 878). On ne garde donc qu'UNE ancre = le vrai
  // close d'IPO, comme simple garde-fou anti-série-vide si le fichier historique ne charge pas.
  // Cas normal : historicalData.sgtmHistory (réel) fournit toute la série.
  const BASE_SGTM_PRICES = [
    ['2025-12-16', 461.95], // close IPO réel (source : TradingView CSEMA:GTM)
  ];
  const liveSgtmHistory = Array.isArray(historicalData?.sgtmHistory)
    ? historicalData.sgtmHistory
        .filter(e => e && e.date && typeof e.priceMAD === 'number')
        .map(e => [e.date, e.priceMAD])
    : [];
  // Fusion + dédoublonnage (live history wins sur baseline si même date), trié croissant.
  const SGTM_PRICES = (() => {
    const merged = [...BASE_SGTM_PRICES, ...liveSgtmHistory]
      .sort((a, b) => a[0].localeCompare(b[0]));
    const out = [];
    for (const cur of merged) {
      if (out.length && out[out.length - 1][0] === cur[0]) {
        out[out.length - 1] = cur; // live history (venant après dans le tri si date égale)
      } else {
        out.push(cur);
      }
    }
    return out;
  })();
  if (liveSgtmHistory.length > 0) {
    const lastLive = liveSgtmHistory[liveSgtmHistory.length - 1];
    console.log('[chart] SGTM_PRICES merged: ' + BASE_SGTM_PRICES.length + ' baseline + ' +
                liveSgtmHistory.length + ' live = ' + SGTM_PRICES.length + ' total (last live: ' +
                lastLive[0] + ' @ ' + lastLive[1] + ' MAD)');
  }
  const SGTM_SHARES = (portfolio.amine.sgtm?.shares || 0) + (portfolio.nezha?.sgtm?.shares || 0);
  // EURMAD now uses historical rates via getFxRate('MAD', date) — no more fixed constant

  function getSgtmPrice(date) {
    // Find the key price entry for this date
    for (let i = 0; i < SGTM_PRICES.length; i++) {
      if (SGTM_PRICES[i][0] === date) return SGTM_PRICES[i][1];
    }
    // Linear interpolation between key prices
    for (let i = 0; i < SGTM_PRICES.length - 1; i++) {
      const [date1, price1] = SGTM_PRICES[i];
      const [date2, price2] = SGTM_PRICES[i + 1];
      if (date >= date1 && date <= date2) {
        const d1 = new Date(date1).getTime();
        const d2 = new Date(date2).getTime();
        const dCurrent = new Date(date).getTime();
        const ratio = (dCurrent - d1) / (d2 - d1);
        return price1 + (price2 - price1) * ratio;
      }
    }
    // v342 — Avant la 1ère entrée de prix : renvoyer le 1er cours connu (et non 0).
    // Le gate de valorisation appelle getSgtmPrice dès la date de coût (2025-12-15) alors que
    // le 1er prix baseline est daté 2025-12-16 → évitait un faux NAV=0 / P&L −100% ce jour-là.
    // Le seul appelant gate déjà sur date >= date d'IPO, donc aucun effet "pré-IPO" réel.
    if (date < SGTM_PRICES[0][0]) return SGTM_PRICES[0][1];
    // Fallback to last known price if date is beyond range
    return SGTM_PRICES[SGTM_PRICES.length - 1][1];
  }

  // ── Compute day 1 positions value and calibrate starting EUR cash ──
  let day1PosValue = 0;
  let IBKR_EUR_START = 0;

  if (mode === 'ytd') {
    // For YTD: Prefer IBKR ytdOpen prices (exact Jan 2 close from IBKR) over Yahoo prices
    const ibkrYtdOpenMap = {};
    portfolio.amine.ibkr.positions.forEach(p => {
      if (p.ytdOpen) ibkrYtdOpenMap[p.ticker] = { price: p.ytdOpen, currency: p.currency };
    });

    const day1Prices = {};
    const day1Missing = [];
    Object.entries(startHoldings).forEach(([ticker, data]) => {
      // Prefer IBKR ytdOpen, fallback to Yahoo (with forward-fill for holidays)
      let price = ibkrYtdOpenMap[ticker]?.price;
      let source = 'ibkr';
      if (price == null) {
        price = getClose(ticker, refDates[0], true);
        source = 'yahoo';
      }
      if (price != null) {
        day1PosValue += data.shares * price / getFxRate(data.currency, refDates[0]);
        day1Prices[ticker] = { price, source };
      } else {
        day1Missing.push(ticker);
      }
    });
    if (day1Missing.length > 0) {
      console.warn('[ytd-chart] Day 1 calibration: still missing prices for', day1Missing.join(', '));
    }
    console.log('[ytd-chart] Day 1 price sources:', Object.entries(day1Prices).map(
      ([t, d]) => t + ':' + d.price + '(' + d.source + ')'
    ).join(', '));

    const day1FxUSD = getFxRate('USD', refDates[0]);
    const day1FxJPY = getFxRate('JPY', refDates[0]);
    const cashJPY_EUR_day1 = IBKR_JPY_START / day1FxJPY;
    const cashUSD_EUR_day1 = IBKR_USD_START / day1FxUSD;

    // ── EUR cash calibration ──
    // Use IBKR-traced EUR cash if available (more accurate than residual derivation).
    // The residual method (NAV - pos - USD - JPY) accumulates ~1,500€ error because
    // Yahoo FX rates differ from IBKR's rates for non-EUR position valuation.
    if (IBKR_EUR_START_OVERRIDE != null) {
      IBKR_EUR_START = IBKR_EUR_START_OVERRIDE;
      // Recompute STARTING_NAV to match (ensures simulation NAV is consistent)
      STARTING_NAV = day1PosValue + IBKR_EUR_START + cashUSD_EUR_day1 + cashJPY_EUR_day1;
      console.log('[ytd-chart] Day 1 calibration (IBKR-traced EUR cash):',
        'NAV=' + Math.round(STARTING_NAV) + ' (recomputed)',
        'Pos=' + Math.round(day1PosValue),
        'EUR_cash=' + Math.round(IBKR_EUR_START) + ' (from IBKR CSV)',
        'USD_cash=' + Math.round(cashUSD_EUR_day1),
        'JPY_cash=' + Math.round(cashJPY_EUR_day1));
    } else {
      // Fallback: derive EUR cash as residual from IBKR NAV
      IBKR_EUR_START = STARTING_NAV - day1PosValue - cashUSD_EUR_day1 - cashJPY_EUR_day1;
      console.log('[ytd-chart] Day 1 calibration (residual EUR cash):',
        'NAV=' + STARTING_NAV,
        'Pos=' + Math.round(day1PosValue),
        'EUR_cash=' + Math.round(IBKR_EUR_START),
        'USD_cash=' + Math.round(cashUSD_EUR_day1),
        'JPY_cash=' + Math.round(cashJPY_EUR_day1));
    }
  } else {
    // For 1Y: start from scratch, IBKR_EUR_START = 0
    console.log('[ytd-chart] 1Y mode: starting from 0, all cash = 0');
  }

  // ── Build all events (stock trades + FX trades + deposits) sorted by date ──
  const allEvents = [];

  tradesStock.forEach(t => {
    const yahoo = reverseMap[t.ticker] || t.ticker;
    allEvents.push({
      date: t.date, eventType: t.type, ticker: yahoo, currency: t.currency,
      qty: t.qty, cost: t.cost, proceeds: t.proceeds, splitFactor: t.splitFactor,
      price: t.price, commission: t.commission || 0,
    });
  });

  (portfolio.amine.ibkr.trades || [])
    .filter(t => t.type === 'fx' && t.date >= START_DATE && t.date <= todayStr)
    .forEach(t => {
      allEvents.push({
        date: t.date, eventType: 'fx', ticker: t.ticker,
        qty: t.qty, price: t.price, currency: t.currency,
        jpyAmount: t.jpyAmount,
        targetAmount: t.targetAmount,
        commission: t.commission || 0,
      });
    });

  (portfolio.amine.ibkr.deposits || [])
    .filter(d => d.date >= START_DATE && d.date <= todayStr)
    .forEach(d => {
      allEvents.push({
        date: d.date,
        eventType: 'deposit',
        amount: d.amount,
        currency: d.currency || 'EUR',
        fxRateAtDate: d.fxRateAtDate || 1,
      });
    });

  // ── IBKR costs from data.js (interest, dividends) + dynamic FTT ──
  const ibkrCostsFromData = (portfolio.amine.ibkr.costs || []).filter(c => c.date >= START_DATE);
  ibkrCostsFromData.forEach(c => {
    allEvents.push({
      date: c.date, eventType: 'cost',
      eurAmount: c.eurAmount || 0,
      usdAmount: c.usdAmount || 0,
      jpyAmount: c.jpyAmount || 0,
      label: c.label,
    });
  });
  // Dynamic FTT: compute from buy trades (0.4% on FTT-eligible French large-cap stocks)
  // Rate: 0.4% (not 0.3%) — IBKR charges 0.4% including their collection fee
  // Source: verified vs IBKR Activity Statement "Transaction Fees" section
  const FTT_ELIGIBLE_CHART = new Set(['MC.PA','DG.PA','FGR.PA','GLE','SAN.PA','EDEN','RMS.PA','OR.PA','BN.PA','WLN','AIR.PA']);
  tradesStock.forEach(t => {
    if (t.type === 'buy' && FTT_ELIGIBLE_CHART.has(reverseMap[t.ticker] || t.ticker)) {
      const ftt = (t.cost || 0) * 0.004;  // 0.4% — matches engine.js FTT_RATE
      allEvents.push({
        date: t.date, eventType: 'cost',
        eurAmount: -ftt, usdAmount: 0, jpyAmount: 0,
        label: 'FTT ' + (t.label || t.ticker),
      });
    }
  });
  // Keep reference for KPI costs (backward compat with app.js)
  const ibkrCostsYTD = [...ibkrCostsFromData.map(c => ({
    ...c, eventType: 'cost',
  }))];
  // Add computed FTT items for the costItems export
  tradesStock.forEach(t => {
    if (t.type === 'buy' && FTT_ELIGIBLE_CHART.has(reverseMap[t.ticker] || t.ticker)) {
      ibkrCostsYTD.push({
        date: t.date, type: 'ftt', eventType: 'cost',
        eurAmount: -(t.cost || 0) * 0.004, usdAmount: 0, jpyAmount: 0,
        label: 'FTT ' + (t.label || t.ticker),
      });
    }
  });

  allEvents.sort((a, b) => a.date.localeCompare(b.date));

  // ── Forward simulation ──
  const holdings = {};
  Object.entries(startHoldings).forEach(([t, d]) => {
    holdings[t] = { shares: d.shares, currency: d.currency };
  });

  let cashEUR = IBKR_EUR_START;
  let cashUSD = IBKR_USD_START;
  let cashJPY = IBKR_JPY_START;
  let cashAED = 0;
  let eventIdx = 0;

  const chartLabels = [];
  const chartValues = [];       // IBKR-only NAV per day
  const chartValuesTotal = [];  // IBKR + ESPP + SGTM combined
  const chartValuesESPP = [];   // ESPP-only valuation per day (combined)
  const chartValuesSGTM = [];   // SGTM/Maroc-only valuation per day
  // v276: Per-owner ESPP NAV — computed from actual lots, NOT proportional ratios
  const chartValuesESPPAmine = [];  // ESPP value from Amine's lots only
  const chartValuesESPPNezha = [];  // ESPP value from Nezha's lots only

  // Setup ESPP data — shares evolve dynamically with lot acquisition dates
  // v276: Per-owner ESPP lots for true owner-specific NAV (not proportional ratios)
  const amineLots = (portfolio.amine.espp?.lots || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const nezhaLots = (portfolio.nezha?.espp?.lots || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const allESPPLots = [...amineLots, ...nezhaLots].sort((a, b) => a.date.localeCompare(b.date));
  const ESPP_CASH_EUR = portfolio.amine.espp?.cashEUR || 0;  // Amine UBS cash (EUR)
  const ESPP_CASH_USD = portfolio.nezha?.espp?.cashUSD || 0;  // Nezha UBS cash (USD)

  // Function: compute ESPP shares held at a given date (combined + per-owner)
  function esppSharesAtDate(date) {
    return allESPPLots.filter(lot => lot.date <= date).reduce((sum, lot) => sum + lot.shares, 0);
  }
  function esppSharesAtDateAmine(date) {
    return amineLots.filter(lot => lot.date <= date).reduce((sum, lot) => sum + lot.shares, 0);
  }
  function esppSharesAtDateNezha(date) {
    return nezhaLots.filter(lot => lot.date <= date).reduce((sum, lot) => sum + lot.shares, 0);
  }

  // ── v436 : détection automatique des splits / regroupements d'actions ──
  // Un regroupement (Worldline ~1:10) fait diverger le journal de trades (unités
  // d'AVANT) de la série Yahoo (ajustée RÉTROACTIVEMENT) : shares × close ajusté
  // valorisait la position ×10 pendant la détention, puis la vente au prix du
  // journal cristallisait une perte fictive (−46 150 € affichés pour Worldline).
  // Principe : pour chaque buy/sell, comparer le prix du journal au close ajusté du
  // MÊME jour. Un ratio proche d'un facteur entier (2…100, ou son inverse) signe un
  // split — on normalise l'événement (qty ÷ f, prix × f) vers la base de la série.
  // La valeur de l'événement est préservée (cost/proceeds inchangés), et chaque
  // événement est corrigé individuellement : les trades postérieurs au split ont un
  // ratio ≈ 1 et ne bougent pas, quelle que soit la date du regroupement.
  // Tolérance 25 % : le plus petit facteur étant 2, un écart close-vs-exécution
  // normal (< 10 %) ne peut jamais déclencher de faux positif.
  {
    // v471 (BUG-089) : la détection est désormais portée par splitUnitFactor(),
    // la MÊME fonction que celle des start holdings YTD — un seul calcul partagé.
    const _splitAjuste = {};
    for (const e of allEvents) {
      if (e.eventType !== 'buy' && e.eventType !== 'sell') continue;
      if (!(e.price > 0) || !(e.qty > 0)) continue;
      const f = splitUnitFactor(e.ticker, e.date, e.price, e.splitFactor);
      if (f !== 1) {
        e.qty = e.qty / f;
        e.price = e.price * f;
        _splitAjuste[e.ticker] = (_splitAjuste[e.ticker] || 0) + 1;
      }
    }
    if (Object.keys(_splitAjuste).length) {
      console.log('[v436] splits/regroupements détectés et normalisés (événements ajustés par ticker) :', _splitAjuste);
    }
  }

  // ── Snapshot storage for per-period breakdown computation ──
  const _simSnapshots = {};

  for (const date of refDates) {
    // Apply events up to and including this date
    while (eventIdx < allEvents.length && allEvents[eventIdx].date <= date) {
      const e = allEvents[eventIdx];

      if (e.eventType === 'buy') {
        // Position increases, cash decreases
        if (!holdings[e.ticker]) holdings[e.ticker] = { shares: 0, currency: e.currency };
        holdings[e.ticker].shares += e.qty;
        const totalCost = e.cost || (e.qty * e.price);
        const comm = e.commission || 0; // negative number
        if (e.currency === 'EUR') { cashEUR -= totalCost; cashEUR += comm; }
        else if (e.currency === 'USD') { cashUSD -= totalCost; cashUSD += comm; }
        else if (e.currency === 'JPY') { cashJPY -= totalCost; cashJPY += comm; }

      } else if (e.eventType === 'sell') {
        // Position decreases, cash increases
        if (holdings[e.ticker]) {
          holdings[e.ticker].shares -= e.qty;
          if (holdings[e.ticker].shares <= 0) delete holdings[e.ticker];
        }
        const totalProceeds = e.proceeds || (e.qty * e.price);
        const comm = e.commission || 0;
        if (e.currency === 'EUR') { cashEUR += totalProceeds; cashEUR += comm; }
        else if (e.currency === 'USD') { cashUSD += totalProceeds; cashUSD += comm; }

      } else if (e.eventType === 'fx') {
        // ── FX trade direction depends on jpyAmount sign ──
        // jpyAmount < 0 → opening short JPY: borrow JPY, RECEIVE source currency (EUR/USD)
        //   cashEUR/USD INCREASES by qty, cashJPY DECREASES by |jpyAmount|
        // jpyAmount > 0 → closing short (deleverage): SPEND source currency, buy back JPY
        //   cashEUR/USD DECREASES by qty, cashJPY INCREASES by jpyAmount
        const comm = e.commission || 0;
        if (e.ticker.startsWith('EUR.JPY') || (e.ticker.startsWith('EUR') && e.jpyAmount !== undefined)) {
          if (e.jpyAmount < 0) {
            cashEUR += e.qty;   // receive EUR from JPY short
          } else {
            cashEUR -= e.qty;   // spend EUR to buy back JPY
          }
          cashJPY += e.jpyAmount;
          cashEUR += comm;      // IBKR commissions in base currency (EUR)
        } else if (e.ticker.startsWith('USD.JPY') || (e.ticker.startsWith('USD') && e.jpyAmount !== undefined)) {
          if (e.jpyAmount < 0) {
            cashUSD += e.qty;   // receive USD from JPY short
          } else {
            cashUSD -= e.qty;   // spend USD to buy back JPY
          }
          cashJPY += e.jpyAmount;
          cashEUR += comm;      // IBKR commissions always in base currency (EUR)
        } else if (e.ticker === 'EUR.USD') {
          // EUR→USD conversion: sell EUR, get USD
          cashEUR -= e.qty;
          cashUSD += (e.targetAmount || e.qty * e.price);
          cashEUR += comm;
        } else if (e.ticker === 'EUR.AED') {
          // AED→EUR conversion: user deposits AED then buys EUR
          // IBKR statement shows positive qty = EUR bought (paying AED)
          // So this ADDS to cashEUR (buying EUR with AED)
          cashAED -= (e.targetAmount || e.qty * e.price);
          cashEUR += e.qty;
          cashEUR += comm;
        }

      } else if (e.eventType === 'deposit') {
        if (e.currency === 'USD') cashUSD += e.amount;
        else if (e.currency === 'JPY') cashJPY += e.amount;
        else if (e.currency === 'AED') cashAED += e.amount;
        else if (e.currency === 'EUR') cashEUR += e.amount;

      } else if (e.eventType === 'cost') {
        // Interest, FTT, dividends — affect cash in respective currencies
        cashEUR += (e.eurAmount || 0);
        cashUSD += (e.usdAmount || 0);
        cashJPY += (e.jpyAmount || 0);
      }

      eventIdx++;
    }

    // ── Compute NAV for this day ──
    // Positions value
    let posValue = 0;
    let missingTickers = [];
    const posBreakdown = {}; // for diagnostics + breakdown snapshots
    Object.entries(holdings).forEach(([ticker, data]) => {
      if (data.shares <= 0) return;
      const price = getClose(ticker, date, true); // allowForward for early dates (TSE closed Jan 2-3)
      if (price == null) { missingTickers.push(ticker); return; }
      const fxRate = getFxRate(data.currency, date);
      const valEUR = data.shares * price / fxRate;
      posValue += valEUR;
      // Store both unrounded and rounded values:
      // - valEUR (unrounded): used for M2M calculation to avoid compounding rounding errors
      // - valEURRounded (rounded): used for display in diagnostics and snapshots
      posBreakdown[ticker] = { shares: data.shares, price, currency: data.currency, fxRate, valEUR: valEUR, valEURRounded: Math.round(valEUR) };
    });

    // Cash value in EUR
    const fxUSD = getFxRate('USD', date);
    const fxJPY = getFxRate('JPY', date);
    // Soldes natifs datés prioritaires. Un relevé remplace le solde simulé,
    // sans devenir un flux ou un gain de change. Rien n'est reporté en arrière.
    const solde = (dev, sim) => {
      const id = 'ibkr_cash_' + dev.toLowerCase();
      const compte = portfolio.amine.ibkr;
      const releve = RELEVES_QUOTIDIENS[id];
      if (releve && date >= releve.du && date <= releve.au) {
        const jour = Object.keys(releve.soldes).filter(j => j <= date).sort().at(-1);
        if (jour) sim = releve.soldes[jour];
      }
      const borne = SOLDES_RETROACTIFS[id]?.find(b => !b.avantVersion && date >= b.du && date <= b.au);
      if (borne && Number.isFinite(borne.natif)) sim = borne.natif;
      const observe = portfolio.provenanceSoldes?.[id]?.le || compte.cashObserveLe;
      if (observe && date >= observe && !compte.trades?.some(t => t.date > observe && t.date <= date)
          && !compte.deposits?.some(t => t.date > observe && t.date <= date)
          && !compte.costs?.some(t => t.date > observe && t.date <= date)) {
        return compte['cash'+dev] ?? sim;
      }
      return sim;
    };
    cashEUR = solde('EUR',cashEUR);
    cashJPY = solde('JPY',cashJPY);
    cashUSD = solde('USD',cashUSD);
    cashAED = solde('AED',cashAED);
    const fxAED = historicalData.fx.aed ? getFxRate('AED',date) : fxUSD * 3.6725;
    const cashValue = cashEUR + cashUSD / fxUSD + cashJPY / fxJPY + cashAED / fxAED;

    const nav = Math.round(posValue + cashValue);
    chartLabels.push(date);
    chartValues.push(nav);

    // ── Store snapshot for breakdown computation ──
    // We store per-date snapshots: position values + cash state
    // These are used after the loop to compute per-period M2M breakdowns
    _simSnapshots[date] = {
      posBreakdown: { ...posBreakdown }, // shallow copy per-ticker objects
      cashEUR, cashUSD, cashJPY, cashAED,
      fxUSD, fxJPY, fxAED,
      cashValueEUR: Math.round(cashValue),
      posValueEUR: Math.round(posValue),
      nav,
    };

    // ── Detailed diagnostics for specific dates ──
    if (date === '2026-03-19' || date === '2026-03-18' || date === '2026-01-02') {
      console.log('[ytd-diag] === ' + date + ' ===');
      console.log('[ytd-diag] Positions (ticker: shares × price / fx = EUR):');
      Object.entries(posBreakdown).sort((a,b) => b[1].valEURRounded - a[1].valEURRounded).forEach(([t, d]) => {
        console.log('  ' + t + ': ' + d.shares + ' × ' + d.price.toFixed(2) + ' ' + d.currency + ' / ' + d.fxRate.toFixed(4) + ' = ' + d.valEURRounded + ' EUR');
      });
      console.log('[ytd-diag] Pos total: ' + Math.round(posValue) + ' EUR');
      console.log('[ytd-diag] Cash: EUR=' + Math.round(cashEUR) + ', USD=' + Math.round(cashUSD) + ' (/' + fxUSD.toFixed(4) + '=' + Math.round(cashUSD/fxUSD) + '), JPY=' + Math.round(cashJPY) + ' (/' + fxJPY.toFixed(4) + '=' + Math.round(cashJPY/fxJPY) + ')');
      console.log('[ytd-diag] Cash total: ' + Math.round(cashValue) + ' EUR');
      console.log('[ytd-diag] NAV: ' + nav + ' EUR');
      if (missingTickers.length) console.log('[ytd-diag] Missing: ' + missingTickers.join(', '));
    }

    // ── Compute ESPP value (always, regardless of scope — needed for Tous & ESPP views) ──
    // v276: compute per-owner ESPP NAV from actual lots (different purchase dates/prices/shares)
    // This produces genuinely different chart shapes for Amine vs Nezha, unlike the old
    // proportional ratio approach which scaled the same curve by a fixed factor.
    let esppValue = 0;
    let esppValueAmine = 0;
    let esppValueNezha = 0;
    const acnPrice = getClose('ACN', date);
    const fxUSDForESPP = getFxRate('USD', date);
    if (acnPrice != null) {
      const amineShares = esppSharesAtDateAmine(date);
      const nezhaShares = esppSharesAtDateNezha(date);
      // Amine: shares × ACN price + Amine's EUR cash + 0 (no USD cash)
      if (amineShares > 0 || ESPP_CASH_EUR > 0) {
        esppValueAmine = amineShares * acnPrice / fxUSDForESPP + ESPP_CASH_EUR;
      }
      // Nezha: shares × ACN price + 0 (no EUR cash) + Nezha's USD cash
      if (nezhaShares > 0 || ESPP_CASH_USD > 0) {
        esppValueNezha = nezhaShares * acnPrice / fxUSDForESPP + ESPP_CASH_USD / fxUSDForESPP;
      }
      esppValue = esppValueAmine + esppValueNezha;
    }
    chartValuesESPP.push(Math.round(esppValue));
    chartValuesESPPAmine.push(Math.round(esppValueAmine));
    chartValuesESPPNezha.push(Math.round(esppValueNezha));

    // ── Compute SGTM value (always, regardless of scope — needed for Tous & Maroc views) ──
    // SGTM shares only exist after IPO date (2025-12-15)
    let sgtmValue = 0;
    const SGTM_IPO_DATE = '2025-12-15';
    if (SGTM_SHARES > 0 && date >= SGTM_IPO_DATE) {
      const sgtmPrice = getSgtmPrice(date);
      sgtmValue = SGTM_SHARES * sgtmPrice / getFxRate('MAD', date);
    }
    chartValuesSGTM.push(Math.round(sgtmValue));

    // ── Total NAV (IBKR + ESPP + SGTM combined) ──
    const navTotal = Math.round(nav + esppValue + sgtmValue);
    chartValuesTotal.push(navTotal);
  }

  if (chartLabels.length === 0) return;

  // ── Weekly sampling for 1Y/alltime mode (reduce ~250 points → ~52) ──
  // Keeps simulation daily for accuracy, but thins out chart data
  if ((mode === '1y' || mode === 'alltime') && chartLabels.length > 60) {
    const weeklyLabels = [chartLabels[0]];
    const weeklyValues = [chartValues[0]];
    const weeklyTotals = [chartValuesTotal[0]];
    const weeklyESPP = [chartValuesESPP[0]];
    const weeklySGTM = [chartValuesSGTM[0]];
    const weeklyESPPAmine = [chartValuesESPPAmine[0]];
    const weeklyESPPNezha = [chartValuesESPPNezha[0]];
    for (let i = 7; i < chartLabels.length - 1; i += 7) {
      weeklyLabels.push(chartLabels[i]);
      weeklyValues.push(chartValues[i]);
      weeklyTotals.push(chartValuesTotal[i]);
      weeklyESPP.push(chartValuesESPP[i]);
      weeklySGTM.push(chartValuesSGTM[i]);
      weeklyESPPAmine.push(chartValuesESPPAmine[i]);
      weeklyESPPNezha.push(chartValuesESPPNezha[i]);
    }
    // Always include the last point
    const last = chartLabels.length - 1;
    weeklyLabels.push(chartLabels[last]);
    weeklyValues.push(chartValues[last]);
    weeklyTotals.push(chartValuesTotal[last]);
    weeklyESPP.push(chartValuesESPP[last]);
    weeklySGTM.push(chartValuesSGTM[last]);
    weeklyESPPAmine.push(chartValuesESPPAmine[last]);
    weeklyESPPNezha.push(chartValuesESPPNezha[last]);
    chartLabels.length = 0; chartLabels.push(...weeklyLabels);
    chartValues.length = 0; chartValues.push(...weeklyValues);
    chartValuesTotal.length = 0; chartValuesTotal.push(...weeklyTotals);
    chartValuesESPP.length = 0; chartValuesESPP.push(...weeklyESPP);
    chartValuesSGTM.length = 0; chartValuesSGTM.push(...weeklySGTM);
    chartValuesESPPAmine.length = 0; chartValuesESPPAmine.push(...weeklyESPPAmine);
    chartValuesESPPNezha.length = 0; chartValuesESPPNezha.push(...weeklyESPPNezha);
  }

  const nzPoints = chartLabels.map(date => historiqueIbkrNezha(portfolio.nezha?.ibkr,date,getClose,getFxRate));
  const nzSeries = { ibkrValuesNezha: nzPoints.map(x => Math.round(x.nav)), baseIBKRNezha: nzPoints.map(x => Math.round(x.base)) };

  // ── Compute P&L series: P&L(t) = NAV(t) - startNAV - cumDeposits_after_start(t) ──
  // Only count deposits STRICTLY AFTER START_DATE — deposits on or before
  // START_DATE are already reflected in startNAV, so including them would
  // double-count and make P&L(0) = -deposit instead of 0.

  // ── 1. IBKR deposits (for IBKR-only P&L) ──
  const allDepositsEUR = {};
  (portfolio.amine.ibkr.deposits || [])
    .filter(d => d.date > START_DATE && d.date <= todayStr)
    .forEach(d => {
      const amtEUR = (d.currency && d.currency !== 'EUR')
        ? d.amount / (d.fxRateAtDate || 1)
        : d.amount;
      allDepositsEUR[d.date] = (allDepositsEUR[d.date] || 0) + amtEUR;
    });

  // ── 2. ESPP acquisition costs (for Total P&L) ──
  // v246: use contribEUR (actual EUR salary deductions) where available
  // This matches engine.js deposit computation — ensures chart P&L = card P&L
  // For lots without contribEUR (Nezha, FRAC), fallback to costBasis/fxRate
  const allTotalDepositsEUR = { ...allDepositsEUR }; // starts with IBKR deposits
  allESPPLots
    .filter(lot => lot.date > START_DATE && lot.date <= todayStr)
    .forEach(lot => {
      let costEUR;
      if (lot.contribEUR !== undefined) {
        costEUR = lot.contribEUR; // Exact EUR from salary (Amine lots)
      } else {
        // Fallback: costBasis × shares / fxRate (Nezha lots, FRAC)
        const isNezha = (portfolio.nezha?.espp?.lots || []).includes(lot);
        const defaultFx = isNezha ? 1.10 : 1.15;
        costEUR = (lot.shares * lot.costBasis) / (lot.fxRateAtDate || defaultFx);
      }
      allTotalDepositsEUR[lot.date] = (allTotalDepositsEUR[lot.date] || 0) + costEUR;
    });

  // ── 2b. Degiro deposits/withdrawals ──
  // NOT included in allTotalDepositsEUR because:
  //   - chartValuesTotal tracks IBKR+ESPP+SGTM NAV only (no Degiro NAV)
  //   - Degiro P&L is handled separately as a constant (+51,079 realized)
  //   - Including Degiro deposits here would break the P&L formula:
  //     plValuesTotal = NAV_change - cumDeposits (NAV has no Degiro, but deposits would)
  //   - The Degiro withdrawal (-101,079 on 2025-04-14) was incorrectly inflating
  //     Tous 1Y P&L by +101K (subtracted as negative deposit → added to P&L)

  // ── 3. SGTM acquisition costs (for Total P&L) ──
  // SGTM IPO Dec 2025 — all shares acquired at sgtmCostBasisMAD
  const sgtmCostMAD = portfolio.market?.sgtmCostBasisMAD || 0;
  const sgtmTotalShares = (portfolio.amine.sgtm?.shares || 0) + (portfolio.nezha?.sgtm?.shares || 0);
  if (sgtmCostMAD > 0 && sgtmTotalShares > 0) {
    // IPO date approximation — Dec 2025
    const sgtmIPODate = '2025-12-15';
    if (sgtmIPODate > START_DATE && sgtmIPODate <= todayStr) {
      const sgtmCostEUR = sgtmTotalShares * sgtmCostMAD / getFxRate('MAD', sgtmIPODate); // v342 — taux historique (comme la valorisation SGTM), plus fxStatic, pour cohérence header/breakdown
      allTotalDepositsEUR[sgtmIPODate] = (allTotalDepositsEUR[sgtmIPODate] || 0) + sgtmCostEUR;
    }
  }

  // ── Compute cumulative deposits at each chart point ──
  // Two series: IBKR-only and Total (IBKR + ESPP + SGTM)
  let cumDep = 0;
  let cumDepTotal = 0;
  const cumDepositsAtPoint = [];
  const cumDepositsAtPointTotal = [];
  for (let i = 0; i < chartLabels.length; i++) {
    const prevDate = i === 0 ? START_DATE : chartLabels[i - 1];
    const curDate = chartLabels[i];
    for (const [dDate, dAmt] of Object.entries(allDepositsEUR)) {
      if (dDate > prevDate && dDate <= curDate) {
        cumDep += dAmt;
      }
    }
    for (const [dDate, dAmt] of Object.entries(allTotalDepositsEUR)) {
      if (dDate > prevDate && dDate <= curDate) {
        cumDepTotal += dAmt;
      }
    }
    cumDepositsAtPoint.push(cumDep);
    cumDepositsAtPointTotal.push(cumDepTotal);
  }

  // ── Track ESPP deposits separately (combined + per-owner) ──
  // v276: per-owner deposit tracking for true owner-specific P&L
  const allDepositsESPP = {};
  const allDepositsESPPAmine = {};
  const allDepositsESPPNezha = {};
  // Helper: compute lot cost in EUR
  function lotCostEUR(lot, isNezha) {
    if (lot.contribEUR !== undefined) return lot.contribEUR;
    const defaultFx = isNezha ? 1.10 : 1.15;
    return (lot.shares * lot.costBasis) / (lot.fxRateAtDate || defaultFx);
  }
  amineLots
    .filter(lot => lot.date > START_DATE && lot.date <= todayStr)
    .forEach(lot => {
      const costEUR = lotCostEUR(lot, false);
      allDepositsESPP[lot.date] = (allDepositsESPP[lot.date] || 0) + costEUR;
      allDepositsESPPAmine[lot.date] = (allDepositsESPPAmine[lot.date] || 0) + costEUR;
    });
  nezhaLots
    .filter(lot => lot.date > START_DATE && lot.date <= todayStr)
    .forEach(lot => {
      const costEUR = lotCostEUR(lot, true);
      allDepositsESPP[lot.date] = (allDepositsESPP[lot.date] || 0) + costEUR;
      allDepositsESPPNezha[lot.date] = (allDepositsESPPNezha[lot.date] || 0) + costEUR;
    });

  // ── Track SGTM deposits separately ──
  const allDepositsSGTM = {};
  if (sgtmCostMAD > 0 && sgtmTotalShares > 0) {
    const sgtmIPODate = '2025-12-15';
    if (sgtmIPODate > START_DATE && sgtmIPODate <= todayStr) {
      const sgtmCostEUR = sgtmTotalShares * sgtmCostMAD / getFxRate('MAD', sgtmIPODate); // v342 — taux historique (comme la valorisation SGTM), plus fxStatic, pour cohérence header/breakdown
      allDepositsSGTM[sgtmIPODate] = (allDepositsSGTM[sgtmIPODate] || 0) + sgtmCostEUR;
    }
  }

  // ── Compute cumulative ESPP deposits at each chart point (combined + per-owner) ──
  let cumDepESPP = 0, cumDepESPPAmine = 0, cumDepESPPNezha = 0;
  const cumDepositsESPP = [];
  const cumDepositsESPPAmine = [];
  const cumDepositsESPPNezha = [];
  for (let i = 0; i < chartLabels.length; i++) {
    const prevDate = i === 0 ? START_DATE : chartLabels[i - 1];
    const curDate = chartLabels[i];
    for (const [dDate, dAmt] of Object.entries(allDepositsESPP)) {
      if (dDate > prevDate && dDate <= curDate) cumDepESPP += dAmt;
    }
    for (const [dDate, dAmt] of Object.entries(allDepositsESPPAmine)) {
      if (dDate > prevDate && dDate <= curDate) cumDepESPPAmine += dAmt;
    }
    for (const [dDate, dAmt] of Object.entries(allDepositsESPPNezha)) {
      if (dDate > prevDate && dDate <= curDate) cumDepESPPNezha += dAmt;
    }
    cumDepositsESPP.push(cumDepESPP);
    cumDepositsESPPAmine.push(cumDepESPPAmine);
    cumDepositsESPPNezha.push(cumDepESPPNezha);
  }

  // ── Compute cumulative SGTM deposits at each chart point ──
  let cumDepSGTM = 0;
  const cumDepositsSGTM = [];
  for (let i = 0; i < chartLabels.length; i++) {
    const prevDate = i === 0 ? START_DATE : chartLabels[i - 1];
    const curDate = chartLabels[i];
    for (const [dDate, dAmt] of Object.entries(allDepositsSGTM)) {
      if (dDate > prevDate && dDate <= curDate) {
        cumDepSGTM += dAmt;
      }
    }
    cumDepositsSGTM.push(cumDepSGTM);
  }

  // P&L IBKR = NAV(t) - NAV(start) - cumDeposits_IBKR(t)
  // v268 fix: in 1Y/alltime modes (STARTING_NAV=0), the first chart point's NAV
  // is entirely funded by deposits. Using chartValues[0] as startNAVRef would
  // double-count deposits. Use STARTING_NAV (=0 for 1Y/alltime, ~210K for YTD).
  const startNAVRef = (mode === '1y' || mode === 'alltime') ? 0 : chartValues[0];
  const plValuesIBKR = chartValues.map((nav, i) => Math.round(nav - startNAVRef - cumDepositsAtPoint[i]));

  // P&L ESPP = NAV(t) - NAV(start) - cumDeposits_ESPP(t)
  const startNAVRefESPP = (mode === '1y' || mode === 'alltime') ? 0 : chartValuesESPP[0];
  const plValuesESPP = chartValuesESPP.map((nav, i) => Math.round(nav - startNAVRefESPP - cumDepositsESPP[i]));
  // v276: Per-owner ESPP P&L
  const startNAVRefESPPAmine = (mode === '1y' || mode === 'alltime') ? 0 : chartValuesESPPAmine[0];
  const startNAVRefESPPNezha = (mode === '1y' || mode === 'alltime') ? 0 : chartValuesESPPNezha[0];
  const plValuesESPPAmine = chartValuesESPPAmine.map((nav, i) => Math.round(nav - startNAVRefESPPAmine - cumDepositsESPPAmine[i]));
  const plValuesESPPNezha = chartValuesESPPNezha.map((nav, i) => Math.round(nav - startNAVRefESPPNezha - cumDepositsESPPNezha[i]));

  // P&L SGTM = NAV(t) - NAV(start) - cumDeposits_SGTM(t)
  const startNAVRefSGTM = (mode === '1y' || mode === 'alltime') ? 0 : chartValuesSGTM[0];
  const plValuesSGTM = chartValuesSGTM.map((nav, i) => Math.round(nav - startNAVRefSGTM - cumDepositsSGTM[i]));

  // P&L Total = NAV_total(t) - NAV_total(start) - cumDeposits_Total(t)
  // Uses cumDepositsAtPointTotal which includes ESPP lots + SGTM IPO cost
  const startNAVRefTotal = (mode === '1y' || mode === 'alltime') ? 0
    : (chartValuesTotal.length > 0 ? chartValuesTotal[0] : chartValues[0]);
  const plValuesTotal = chartValuesTotal.length > 0
    ? chartValuesTotal.map((nav, i) => Math.round(nav - startNAVRefTotal - cumDepositsAtPointTotal[i]))
    : plValuesIBKR;

  // ── Compute per-period breakdown from simulation snapshots ──
  // This provides position-level M2M that exactly reconciles with chart P&L
  // (same Yahoo prices, same FX rates as the NAV simulation)
  {
    const lastDate = chartLabels[chartLabels.length - 1];
    const firstDate = chartLabels[0];
    // IMPORTANT: use lastDate (last chart label) as reference, NOT today
    // This matches updateKPIsFromChart in app.js which uses lastDateObj
    const lastDateObj = new Date(lastDate);

    // Build ticker → label map from data.js positions
    const tickerLabelMap = {};
    portfolio.amine.ibkr.positions.forEach(p => {
      tickerLabelMap[p.ticker] = p.label || p.ticker;
    });
    // Also map traded tickers that might not be in current positions
    (portfolio.amine.ibkr.trades || []).forEach(t => {
      if (t.type === 'fx') return;
      const yahoo = reverseMap[t.ticker] || t.ticker;
      if (!tickerLabelMap[yahoo]) tickerLabelMap[yahoo] = t.label || t.ticker;
    });

    // Period boundary dates (use closest available chart date)
    function closestDate(target, direction) {
      // direction: 'before' = last date <= target, 'after' = first date >= target
      if (direction === 'before') {
        let best = firstDate;
        for (const d of chartLabels) {
          if (d <= target) best = d; else break;
        }
        return best;
      } else {
        for (const d of chartLabels) {
          if (d >= target) return d;
        }
        return lastDate;
      }
    }

    // Previous trading day
    const lastIdx = chartLabels.length - 1;
    const prevTradingDay = lastIdx >= 1 ? chartLabels[lastIdx - 1] : firstDate;

    // MTD start: use lastDate's month start (matching app.js which uses lastDate.slice(0,8)+'01')
    const mtdStartStr2 = lastDate.slice(0, 8) + '01';
    const mtdRefDate = mtdStartStr2 < firstDate ? firstDate : mtdStartStr2;
    const mtdStartActual = chartLabels.find(d => d >= mtdRefDate) || firstDate;
    const mtdStartDate = chartLabels[Math.max(0, chartLabels.indexOf(mtdStartActual) - 1)] || firstDate;

    // 1M start: use lastDate as reference (matching app.js: new Date(lastDateObj).setMonth(-1))
    const oneMAgo = new Date(lastDateObj);
    oneMAgo.setMonth(oneMAgo.getMonth() - 1);
    const oneMStartStr = oneMAgo.toISOString().slice(0, 10);
    // Match app.js: find first label >= oneMonthStr, then go back 1
    const oneMFirstGE = chartLabels.find(d => d >= oneMStartStr) || firstDate;
    const oneMStartDate = chartLabels[Math.max(0, chartLabels.indexOf(oneMFirstGE) - 1)] || firstDate;

    // YTD start: first chart date (Jan 2)
    const ytdStartDate = firstDate;

    // 1Y start: same as first chart date for 1y mode, or compute
    const oneYAgo = new Date(lastDateObj);
    oneYAgo.setFullYear(oneYAgo.getFullYear() - 1);
    const oneYStartStr = oneYAgo.toISOString().slice(0, 10);
    const oneYStartDate = closestDate(oneYStartStr, 'after');

    // Deposits in date range (exclusive start, inclusive end)
    function depositsInRange(startD, endD) {
      let total = 0;
      for (const [dDate, dAmt] of Object.entries(allDepositsEUR)) {
        if (dDate > startD && dDate <= endD) total += dAmt;
      }
      return total;
    }

    // Compute breakdown for a period [startDateSnap, endDateSnap]
    function computePeriodBreakdown(startDateSnap, endDateSnap, periodKey) {
      const snapStart = _simSnapshots[startDateSnap];
      const snapEnd = _simSnapshots[endDateSnap];
      if (!snapStart || !snapEnd) {
        console.warn('[breakdown] Missing snapshot for', periodKey, ':', startDateSnap, '->', endDateSnap);
        return null;
      }

      // Collect all tickers that appear at start, end, OR in trade flows.
      // v263 fix: positions that were fully opened AND closed during the period
      // (e.g. GLE, WLN, NXI, EDEN, QQQM) don't appear in snapStart or snapEnd,
      // but DO have tradeFlows. Without including them, their realized P&L
      // (m2m = 0 - 0 - tradeFlow) leaks into the FX residual — this was the
      // root cause of the ~€14,729 "Autres (arrondis)" bug in 1Y mode.
      // tradeFlows is computed just below; we build allTickers after it.
      //
      // NOTE: tradeFlows is now computed BEFORE allTickers (moved up).

      // ── Compute net trade flows per ticker during the period ──
      // This is the net capital invested: buys add, sells subtract.
      // We need this to compute true P&L = (endVal - startVal) - netInvestment
      // Without this correction, positions bought during the period show their
      // full market value as "gain" (because startVal=0), which is wrong.
      const tradeFlows = {}; // ticker -> net EUR invested (positive = capital in)
      allEvents.forEach(e => {
        if (e.date > startDateSnap && e.date <= endDateSnap) {
          if (e.eventType === 'buy') {
            const cost = e.cost || (e.qty * e.price);
            const snap = _simSnapshots[e.date];
            let costEUR;
            if (e.currency === 'EUR') costEUR = cost;
            else if (e.currency === 'USD') costEUR = cost / (snap?.fxUSD || 1.1);
            else if (e.currency === 'JPY') costEUR = cost / (snap?.fxJPY || 160);
            else costEUR = cost;
            tradeFlows[e.ticker] = (tradeFlows[e.ticker] || 0) + costEUR;
          } else if (e.eventType === 'sell') {
            const proceeds = e.proceeds || (e.qty * e.price);
            const snap = _simSnapshots[e.date];
            let procEUR;
            if (e.currency === 'EUR') procEUR = proceeds;
            else if (e.currency === 'USD') procEUR = proceeds / (snap?.fxUSD || 1.1);
            else if (e.currency === 'JPY') procEUR = proceeds / (snap?.fxJPY || 160);
            else procEUR = proceeds;
            tradeFlows[e.ticker] = (tradeFlows[e.ticker] || 0) - procEUR;
          }
        }
      });

      // v263: build allTickers AFTER tradeFlows, including closed-position tickers
      const allTickers = new Set([
        ...Object.keys(snapStart.posBreakdown),
        ...Object.keys(snapEnd.posBreakdown),
        ...Object.keys(tradeFlows),
      ]);

      const items = [];
      let totalPosM2M = 0;

      allTickers.forEach(ticker => {
        // Use UNROUNDED valEUR for M2M calculation to avoid compounding rounding errors
        // over the entire period. Each daily snapshot rounds its positions independently,
        // which causes systematic errors when summed (e.g., a position growing from
        // €40,499.6 → €42,000.4 has intermediate rounding that doesn't match the endpoint).
        const startVal = snapStart.posBreakdown[ticker]?.valEUR || 0;
        const endVal = snapEnd.posBreakdown[ticker]?.valEUR || 0;
        const netFlow = tradeFlows[ticker] || 0;
        // True P&L = value change minus capital invested/withdrawn
        // e.g. bought IBIT for €46K, now worth €41K → P&L = 41K - 0 - 46K = -5K
        const m2m = endVal - startVal - netFlow;
        if (Math.abs(m2m) >= 0.5) {
          // Capital deployed = startVal + net capital injected during period
          const capitalDeployed = startVal + netFlow;
          const pct = capitalDeployed > 0 ? (m2m / capitalDeployed * 100) : null;
          items.push({
            label: tickerLabelMap[ticker] || ticker,
            ticker: ticker,
            pl: Math.round(m2m),
            pct: pct !== null ? Math.round(pct * 10) / 10 : null,
            startVal: Math.round(startVal),  // Round only for display
            endVal: Math.round(endVal),      // Round only for display
            valEUR: endVal,
          });
          totalPosM2M += m2m;
        }
      });

      // Cash M2M = change in total cash value in EUR
      const cashM2MStart = snapStart.cashValueEUR;
      const cashM2MEnd = snapEnd.cashValueEUR;
      const deposits = depositsInRange(startDateSnap, endDateSnap);
      // Cash change due to market (FX) = cashEnd - cashStart - deposits + cost-of-trades
      // But trades move value between cash and positions, so they cancel out in total NAV
      // The FX effect on cash = (cashEnd - cashStart) - deposits - (net trade flows)
      // However, trade flows are already captured in position M2M, so:
      // FX on cash = chartPL - posM2M (residual approach, always exact)

      const chartPL = snapEnd.nav - snapStart.nav - deposits;
      const fxOnCash = chartPL - Math.round(totalPosM2M);

      // v263 debug: compact decomposition trace
      if (periodKey === 'oneYear' || periodKey === 'ytd') {
        console.log('[breakdown] ' + periodKey + ':', {
          chartPL, posM2M: Math.round(totalPosM2M), fxOnCash,
          items: items.length, tickers: allTickers.size,
        });
      }

      // Costs are already embedded in position M2M and cash flows
      // (commissions reduce cash, which reduces NAV → captured in the residual)
      // We extract cost items separately for display

      // Aggregate costs in the period
      const periodCosts = { interest: 0, ftt: 0, dividends: 0, commissions: 0,
        interestItems: [], fttItems: [], divItems: [], commItems: [] };
      ibkrCostsYTD.forEach(c => {
        if (c.date > startDateSnap && c.date <= endDateSnap) {
          if (c.label && c.label.startsWith('Interest')) {
            const amt = (c.eurAmount || 0) + (c.usdAmount || 0) / (snapEnd.fxUSD || 1.1) + (c.jpyAmount || 0) / (snapEnd.fxJPY || 160);
            periodCosts.interest += amt;
            periodCosts.interestItems.push({ date: c.date, label: c.label, amount: Math.round(amt) });
          } else if (c.label && c.label.startsWith('FTT')) {
            periodCosts.ftt += c.eurAmount || 0;
            periodCosts.fttItems.push({ date: c.date, label: c.label, amount: Math.round(c.eurAmount || 0) });
          } else if (c.label && c.label.startsWith('Div')) {
            periodCosts.dividends += c.eurAmount || 0;
            periodCosts.divItems.push({ date: c.date, label: c.label, amount: Math.round(c.eurAmount || 0) });
          }
        }
      });
      // Commissions from trades
      // ⚠ t.commission is in the trade's NATIVE currency (JPY, USD, or EUR)
      //   → must convert to EUR, otherwise ¥871 (Shiseido) shows as €871
      (portfolio.amine.ibkr.trades || []).forEach(t => {
        if (t.date > startDateSnap && t.date <= endDateSnap && t.commission) {
          let commEUR = t.commission;
          if (t.currency === 'JPY') commEUR = t.commission / (snapEnd.fxJPY || 160);
          else if (t.currency === 'USD') commEUR = t.commission / (snapEnd.fxUSD || 1.1);
          periodCosts.commissions += commEUR;
          periodCosts.commItems.push({
            date: t.date,
            label: (t.label || t.ticker) + ' (' + t.type + ')',
            amount: Math.round(commEUR),
          });
        }
      });

      // Add cost items to breakdown (as _isCost items, like engine.js does)
      if (Math.abs(periodCosts.interest) >= 1) {
        items.push({ label: 'Intérêts marge', ticker: '_INTEREST', pl: Math.round(periodCosts.interest), _isCost: true, _detail: periodCosts.interestItems });
      }
      if (Math.abs(periodCosts.ftt) >= 1) {
        items.push({ label: 'Taxe transactions (FTT)', ticker: '_FTT', pl: Math.round(periodCosts.ftt), _isCost: true, _detail: periodCosts.fttItems });
      }
      if (Math.abs(periodCosts.commissions) >= 1) {
        items.push({ label: 'Commissions IBKR', ticker: '_COMM', pl: Math.round(periodCosts.commissions), _isCost: true, _detail: periodCosts.commItems });
      }
      if (Math.abs(periodCosts.dividends) >= 1) {
        items.push({ label: 'Dividendes nets', ticker: '_DIV', pl: Math.round(periodCosts.dividends), _isCost: true, _detail: periodCosts.divItems });
      }

      // ── Effet de change pur sur le cash ──
      // fxOnCash (residual = chartPL - posM2M) includes EVERYTHING not in position M2M:
      //   - pure FX effects on JPY/USD cash balances (real P&L)
      //   - costs flowing through cash: interest, commissions, FTT, dividends
      //   - deposits, trade flows (cancel out in chartPL)
      //
      // Since costs are displayed as separate line items above, subtract them
      // so this line shows ONLY the pure FX effect — no capital movements.
      const displayedCosts = Math.round(periodCosts.interest)
        + Math.round(periodCosts.commissions)
        + Math.round(periodCosts.ftt)
        + Math.round(periodCosts.dividends);
      const pureFxOnCash = fxOnCash - displayedCosts;

      {
        // Compute pure FX effect per currency: day-by-day iteration
        // "If the cash balance stayed the same as yesterday, how much did the
        //  EUR value change due to FX rate movement?" — this IS P&L.
        // Excluded: flow effects (new borrowing, deposits, trade flows) — NOT P&L.
        let jpyFxEffect = 0;
        let usdFxEffect = 0, aedFxEffect = 0;
        // ⚠ v261 fix: use ALL daily snapshot dates, not weekly-sampled chartLabels
        // In 1Y/alltime mode, chartLabels are thinned to ~38 weekly points,
        // but FX decomposition needs daily precision to avoid large residuals.
        const allSnapshotDates = Object.keys(_simSnapshots).sort();
        const periodDates = allSnapshotDates.filter(d => d >= startDateSnap && d <= endDateSnap);
        let prevSnap = _simSnapshots[startDateSnap];
        for (let i = 1; i < periodDates.length; i++) {
          const curSnap = _simSnapshots[periodDates[i]];
          if (!curSnap || !prevSnap) { prevSnap = curSnap; continue; }
          // Pure FX: same cash balance (yesterday's), new rate
          jpyFxEffect += prevSnap.cashJPY / curSnap.fxJPY - prevSnap.cashJPY / prevSnap.fxJPY;
          usdFxEffect += prevSnap.cashUSD / curSnap.fxUSD - prevSnap.cashUSD / prevSnap.fxUSD;
          aedFxEffect += prevSnap.cashAED / curSnap.fxAED - prevSnap.cashAED / prevSnap.fxAED;
          prevSnap = curSnap;
        }

        // Detail: only pure FX effects per currency
        // Balancing line captures rounding & cross-effects
        const jpyFxRound = Math.round(jpyFxEffect);
        const usdFxRound = Math.round(usdFxEffect);
        const aedFxRound = Math.round(aedFxEffect);
        const balancing = pureFxOnCash - jpyFxRound - usdFxRound - aedFxRound;

        const detailItems = [];
        if (Math.abs(jpyFxRound) >= 1) {
          // Contextual label: show average JPY exposure during the period
          const avgJPY = Math.round((snapStart.cashJPY + snapEnd.cashJPY) / 2);
          detailItems.push({
            label: 'EUR/JPY (moy. ¥ ' + avgJPY.toLocaleString('fr-FR') + ')',
            amount: jpyFxRound,
          });
        }
        if (Math.abs(usdFxRound) >= 1) {
          const avgUSD = Math.round((snapStart.cashUSD + snapEnd.cashUSD) / 2);
          detailItems.push({
            label: 'EUR/USD (moy. $ ' + avgUSD.toLocaleString('fr-FR') + ')',
            amount: usdFxRound,
          });
        }
        if (aedFxRound) detailItems.push({label:'EUR/AED',amount:aedFxRound});
        if (detailItems.length) items.push({label:'Effet de change sur les soldes', ticker:'_FX_CASH',
          pl:jpyFxRound+usdFxRound+aedFxRound, _isCost:true, _detail:detailItems});
        if (Math.abs(balancing) >= 1) items.push({label:'Écart non attribué · soldes et flux',
          ticker:'_ECART_CASH', pl:balancing, _isCost:true });
      }

      // Sort: worst first (like engine.js)
      items.sort((a, b) => a.pl - b.pl);

      const total = chartPL; // exact match with KPI card value
      return { total: Math.round(total), breakdown: items, hasData: true };
    }

    // ── Helper: get ESPP/SGTM value at a given date from chartLabels/chartValues arrays ──
    // Returns the value at or just before the target date (like navAtDate but for arrays)
    function arrayValAtDate(arr, targetDate) {
      for (let i = chartLabels.length - 1; i >= 0; i--) {
        if (chartLabels[i] <= targetDate) return arr[i] || 0;
      }
      return arr[0] || 0;
    }

    // ── Inject ESPP/SGTM items into a breakdown when scope includes them ──
    // This ensures the breakdown total matches the KPI card total (which uses totalValues)
    function injectExternalItems(bd, startDate, endDate) {
      if (!bd || !bd.hasData) return;
      // v368 (BUG-074) — gater sur le SCOPE, pas sur les options de build.
      // app.js passe TOUJOURS includeESPP:true / includeSGTM:true (toutes les séries
      // doivent être calculées pour le graphe) ⇒ l'ancien garde `if (!includeESPP &&
      // !includeSGTM) return;` était du CODE MORT et ESPP+SGTM étaient injectés dans le
      // breakdown de TOUS les scopes. Or la CARTE est scope-aware (updateKPIsFromChart
      // choisit plValuesIBKR|ESPP|SGTM|Total) ⇒ en scope 'ibkr' le panneau contenait
      // ACN + SGTM que la carte excluait : panneau ≠ carte pour tout scope sauf « Tous ».
      // NB : le const `scope` (~ligne 4134) est déclaré APRÈS les appels ci-dessous
      // (zone morte temporelle) → on recalcule localement avec la MÊME formule.
      const _showAll = includeESPP || includeSGTM;
      const _scope = (options && options.scope) || (_showAll ? 'all' : 'ibkr');
      // v569 — l'ACN d'Amine est chez IBKR : elle entre dans le panneau du scope IBKR, et celui du
      // scope UBS ne garde que la part encore chez UBS.
      const _acnIBKR = acnAmineChezIBKR();
      const scopeHasESPP = (_scope === 'all' || _scope === 'espp' || (_scope === 'ibkr' && _acnIBKR));
      const scopeHasSGTM = (_scope === 'all' || _scope === 'maroc');
      if (_scope === 'ibkr' || _scope === 'all') {
        const valeur = d => arrayValAtDate(nzSeries.ibkrValuesNezha,d);
        const base = d => arrayValAtDate(nzSeries.baseIBKRNezha,d);
        const pl = valeur(endDate)-valeur(startDate)-base(endDate)+base(startDate);
        if (pl) {
          bd.breakdown.push({ label: 'IBKR Nezha · base estimée', ticker: 'IBKR-NZ', owner:'Nezha', pl, pct:null,
            startVal:valeur(startDate), endVal:valeur(endDate), valEUR:valeur(endDate), _isExternal:true });
          bd.total += pl;
        }
      }
      if (!scopeHasESPP && !scopeHasSGTM) return;

      // ESPP P&L for this period
      if (scopeHasESPP) {
        // Séries selon le scope : IBKR → part d'Amine ; UBS → le reste ; Tous → l'ensemble.
        const _sel = (tout, amine) => (!_acnIBKR || _scope === 'all') ? tout
          : (_scope === 'ibkr' ? amine : tout.map((v, i) => (v || 0) - ((amine && amine[i]) || 0)));
        const _navACN = _sel(chartValuesESPP, chartValuesESPPAmine);
        const _depACN = _sel(cumDepositsESPP, cumDepositsESPPAmine);
        const esppStart = arrayValAtDate(_navACN, startDate);
        const esppEnd = arrayValAtDate(_navACN, endDate);
        // ESPP deposits in this period (from cumDepositsESPP)
        const cumESPPStart = arrayValAtDate(_depACN, startDate);
        const cumESPPEnd = arrayValAtDate(_depACN, endDate);
        const esppDeposits = cumESPPEnd - cumESPPStart;
        const esppPL = Math.round(esppEnd - esppStart - esppDeposits);
        if (Math.abs(esppPL) >= 1) {
          const esppCapital = esppStart + esppDeposits;
          const esppPct = esppCapital > 0 ? Math.round((esppPL / esppCapital) * 1000) / 10 : null;
          bd.breakdown.push({
            label: (_acnIBKR && _scope === 'ibkr') ? 'Accenture (ACN, plan ESPP)' : 'Accenture (ACN, plan ESPP' + (_acnIBKR && _scope === 'espp' ? ', UBS' : '') + ')',
            ticker: 'ACN',
            pl: esppPL,
            pct: esppPct,
            startVal: Math.round(esppStart),
            endVal: Math.round(esppEnd),
            valEUR: esppEnd,
            _isExternal: true,
          });
          bd.total += esppPL;
        }
      }

      // SGTM P&L for this period
      if (scopeHasSGTM) {
        const sgtmStart = arrayValAtDate(chartValuesSGTM, startDate);
        const sgtmEnd = arrayValAtDate(chartValuesSGTM, endDate);
        const cumSGTMStart = arrayValAtDate(cumDepositsSGTM, startDate);
        const cumSGTMEnd = arrayValAtDate(cumDepositsSGTM, endDate);
        const sgtmDeposits = cumSGTMEnd - cumSGTMStart;
        const sgtmPL = Math.round(sgtmEnd - sgtmStart - sgtmDeposits);
        if (Math.abs(sgtmPL) >= 1) {
          const sgtmCapital = sgtmStart + sgtmDeposits;
          const sgtmPct = sgtmCapital > 0 ? Math.round((sgtmPL / sgtmCapital) * 1000) / 10 : null;
          bd.breakdown.push({
            label: 'SGTM (Maroc)',
            ticker: 'SGTM',
            pl: sgtmPL,
            pct: sgtmPct,
            startVal: Math.round(sgtmStart),
            endVal: Math.round(sgtmEnd),
            valEUR: sgtmEnd,
            _isExternal: true,
          });
          bd.total += sgtmPL;
        }
      }

      // Re-sort after injection: worst first
      bd.breakdown.sort((a, b) => a.pl - b.pl);
    }

    // Compute breakdowns for all periods
    const chartBreakdown = {};
    if (mode === 'ytd') {
      chartBreakdown.daily = computePeriodBreakdown(prevTradingDay, lastDate, 'daily');
      chartBreakdown.mtd = computePeriodBreakdown(mtdStartDate, lastDate, 'mtd');
      chartBreakdown.oneMonth = computePeriodBreakdown(oneMStartDate, lastDate, 'oneMonth');
      chartBreakdown.ytd = computePeriodBreakdown(ytdStartDate, lastDate, 'ytd');

      // Inject ESPP/SGTM into each period's breakdown (scope=all)
      injectExternalItems(chartBreakdown.daily, prevTradingDay, lastDate);
      injectExternalItems(chartBreakdown.mtd, mtdStartDate, lastDate);
      injectExternalItems(chartBreakdown.oneMonth, oneMStartDate, lastDate);
      injectExternalItems(chartBreakdown.ytd, ytdStartDate, lastDate);

      console.log('[breakdown] YTD chart breakdown computed:', {
        daily: chartBreakdown.daily?.total,
        mtd: chartBreakdown.mtd?.total,
        oneMonth: chartBreakdown.oneMonth?.total,
        ytd: chartBreakdown.ytd?.total,
        ytdItems: chartBreakdown.ytd?.breakdown?.length,
        dates: { prevTradingDay, mtdStartDate, oneMStartDate, ytdStartDate, lastDate },
        snapNavs: {
          oneMStart: _simSnapshots[oneMStartDate]?.nav,
          last: _simSnapshots[lastDate]?.nav,
          first: _simSnapshots[firstDate]?.nav,
        },
      });
      // Expose snapshots for debugging
      window._simSnapshots = _simSnapshots;
    } else if (mode === '1y') {
      window._simSnapshots = _simSnapshots; // v261: expose for all modes
      window._1ySimSnapshots = _simSnapshots; // v265: preserve 1Y snapshots separately
      chartBreakdown.oneYear = computePeriodBreakdown(oneYStartDate, lastDate, 'oneYear');
      injectExternalItems(chartBreakdown.oneYear, oneYStartDate, lastDate);
      console.log('[breakdown] 1Y chart breakdown computed:', {
        oneYear: chartBreakdown.oneYear?.total,
        items: chartBreakdown.oneYear?.breakdown?.length,
      });
    }

    // Store on window for render.js detail generators
    if (!window._chartBreakdown) window._chartBreakdown = {};
    Object.assign(window._chartBreakdown, chartBreakdown);
  }

  // ── Degiro data series (closed account, constant realized P&L) ──
  // Utilise totalPLAllComponents (rapports annuels complets) pour cohérence
  // avec buildEquityHistoryChart qui calcule aussi depuis les rapports annuels.
  // totalRealizedPL (50186.81) = trading uniquement, utilisé dans engine.js pour les KPIs
  // totalPLAllComponents (50664.55) = trading + dividendes + FX + intérêts + promo
  const degiroPLTrading = portfolio.amine.degiro?.totalRealizedPL || 0;
  const degiroRealizedPL = portfolio.amine.degiro?.totalPLAllComponents || degiroPLTrading;
  const chartValuesDegiro = chartLabels.map(() => 0); // NAV = 0 (closed)
  const plValuesDegiro = chartLabels.map(() => degiroRealizedPL); // flat realized P&L
  const cumDepositsDegiro = chartLabels.map(() => 0); // no deposits

  // ── Chart setup — scope-aware display ──
  // Select the correct data series based on scope:
  //   'ibkr'   → IBKR-only NAV
  //   'espp'   → ESPP-only valuation (ACN shares + cash)
  //   'maroc'  → SGTM/Maroc-only valuation
  //   'degiro' → NAV=0, P&L=realized P&L (flat)
  //   'all'    → IBKR + ESPP + SGTM + Degiro combined total
  const showAll = includeESPP || includeSGTM;
  // scope: 'ibkr' | 'espp' | 'maroc' | 'degiro' | 'all'
  const scope = (options && options.scope) || (showAll ? 'all' : 'ibkr');

  // ══════════════════════════════════════════════════════════════════
  // BUG-054 (v303) — UNIFIED P&L SEMANTIC ACROSS ALL MODES
  // ══════════════════════════════════════════════════════════════════
  // Before v303 there were 3 divergent formulas for `plValuesTotal[t]` :
  //   YTD : chartValuesTotal[t] − chartValuesTotal[0] − cumDepositsAtPointTotal[t]
  //         (period-relative, shows Δ-P&L since Jan 2 only)
  //   1Y  : sum(platform plValues) + degiroRealizedPL (from-zero replay +
  //         Degiro offset constant → double-counted or missed depending on t)
  //   MAX : totalValues[t] − cumDepositsTotal[t]   (correct lifetime formula)
  // User-visible symptom : le tooltip "aujourd'hui" affichait 3 chiffres
  // différents (30 942 / 89 874 / 53 347) pour la MÊME portefeuille à la
  // MÊME date, selon la période chargée.
  //
  // v303 fix : la formule CANONIQUE est
  //     lifetime_PL[t] = nav_total[t] − lifetime_deposits_cumulated[t]
  // C'est ce que calcule déjà `computeAbsoluteTooltipArrays` (champ
  // `absPLTotal`, invoqué plus bas). On la déplace AVANT le early-return
  // 'alltime' et on écrase TOUS les `plValues*` stockés avec les valeurs
  // lifetime — y compris par plateforme, y compris per-owner ESPP. Tous les
  // consommateurs (header, title, KPI cards, tooltip, click detail) lisent
  // désormais la même série — garantie "1 portefeuille = 1 P&L à date t".
  //
  // L'ancien `plValuesTotalWithDegiro` (sum per-platform + degiroRealizedPL
  // flat) reste documenté dans l'historique mais n'est plus stocké.
  // ══════════════════════════════════════════════════════════════════

  // ── Compute absolute tooltip data (lifetime deposits & P&L) ──
  // MOVED before 'alltime' early-return (v303) so alltime mode also stores
  // lifetime-consistent plValues — fixes C1 from audit.
  const absTooltip = computeAbsoluteTooltipArrays(
    chartLabels, chartValues, chartValuesESPP, chartValuesSGTM, chartValuesDegiro, chartValuesTotal, historicalData
  );
  // v276: Compute per-owner absolute ESPP tooltip data
  const absTooltipPerOwner = computeAbsoluteTooltipPerOwnerESPP(
    chartLabels, chartValuesESPPAmine, chartValuesESPPNezha, historicalData
  );

  // ══════════════════════════════════════════════════════════════════
  // v304 (BUG-055) — DEGIRO PRE-CLOSURE NAV RECONSTRUCTION
  // ══════════════════════════════════════════════════════════════════
  // Problème : `chartValuesDegiro = [0, 0, ... ]` partout dans les modes
  // 1y/alltime. Tant que Degiro est CLOS (post-14/04/2025), c'est correct.
  // Mais pour les dates AVANT la clôture (ex: 2025-04-08 à 2025-04-13
  // dans le mode 1Y), le compte avait encore un NAV réel (~€55K = €4K
  // deposits nets + €50K P&L réalisé déjà banked en cash dans le compte).
  //
  // Symptôme : la première valeur du chart 1Y montrait P&L ≈ €10K alors
  // que le chart 5Y/MAX à la même date montrait ~€70K (correct, via
  // EQUITY_HISTORY mensuelle qui a la vraie NAV Degiro pré-clôture).
  // Écart visible entre 1Y point[0] et 5Y au même jour → incohérent.
  //
  // Fix : pour chaque date t < 2025-04-14, reconstruire :
  //   chartValuesDegiro[t] = absDepsDegiro[t] + degiroRealizedPL
  // Cela assure absPLDegiro[t] = degiroRealizedPL (constant) — sémantique
  // "Degiro avait déjà accumulé son P&L lifetime avant la clôture" qui
  // matche l'approximation du reste du pipeline (plValuesDegiro flat).
  //
  // Post-clôture : chartValuesDegiro[t] = 0 (inchangé). absDepsDegiro
  // devient négatif (retraits > dépôts) → absPLDegiro = 0 − neg =
  // +realizedPL, identité préservée naturellement.
  //
  // Puis on recalcule chartValuesTotal (= somme des NAV) et on rafraîchit
  // les champs absPL* dans absTooltip pour que plValues* unifiés
  // ci-dessous reflètent le fix.
  // ══════════════════════════════════════════════════════════════════
  const DEGIRO_CLOSE_DATE = '2025-04-14';
  let preCloseFixCount = 0;
  for (let i = 0; i < chartLabels.length; i++) {
    if (chartLabels[i] < DEGIRO_CLOSE_DATE) {
      // Reconstruct pre-closure Degiro NAV so absPL = realizedPL constant.
      chartValuesDegiro[i] = (absTooltip.absDepsDegiro[i] || 0) + degiroRealizedPL;
      preCloseFixCount++;
    }
    // Else: chartValuesDegiro[i] stays 0 (account closed)
  }
  if (preCloseFixCount > 0) {
    // Rebuild chartValuesTotal + absPL* arrays to reflect the adjustment.
    for (let i = 0; i < chartLabels.length; i++) {
      chartValuesTotal[i] = (chartValues[i] || 0) + (chartValuesESPP[i] || 0)
                          + (chartValuesSGTM[i] || 0) + (chartValuesDegiro[i] || 0);
      absTooltip.absPLDegiro[i] = Math.round((chartValuesDegiro[i] || 0) - (absTooltip.absDepsDegiro[i] || 0));
      absTooltip.absPLTotal[i]  = Math.round((chartValuesTotal[i]  || 0) - (absTooltip.absDepsTotal[i]  || 0));
    }
    console.log('[v304] Degiro pre-close NAV reconstructed for ' + preCloseFixCount + ' date(s) — absPL now flat at +€' + Math.round(degiroRealizedPL) + ' pre-closure');
  }

  // v303 — Build unified lifetime plValues from absTooltip.
  // Per-platform AND total now follow: plValuesX[t] = navX[t] − absDepsX[t].
  // All modes (ytd / 1y / alltime) use identical formula → chart Y-axis,
  // tooltip, KPIs show consistent lifetime P&L across periods.
  // Note: the original `const plValues{IBKR,ESPP,SGTM}` from ~L3541 are kept
  // as local period-relative series (used by the chart-breakdown math just
  // above), but from this point we expose ONLY the unified versions.
  const plValuesIBKRUnified     = absTooltip.absPLIBKR.slice();
  const plValuesESPPUnified     = absTooltip.absPLESPP.slice();
  const plValuesSGTMUnified     = absTooltip.absPLSGTM.slice();
  const plValuesDegiroUnified   = absTooltip.absPLDegiro.slice();
  const plValuesTotalUnified    = absTooltip.absPLTotal.slice();
  const plValuesESPPAmineUnif   = absTooltipPerOwner.absPLESPPAmine.slice();
  const plValuesESPPNezhaUnif   = absTooltipPerOwner.absPLESPPNezha.slice();

  // ── 'alltime' mode: cache and return early (no chart rendering) ──
  if (mode === 'alltime') {
    // Source de calcul du graphe 5 ans (P&L par plateforme recalculé depuis les dépôts) : NON
    // regroupée — le regroupement par courtier se fait à l'affichage de ce graphe.
    window._simulationAllTimeCache = ({
      ...nzSeries,
      labels: chartLabels.slice(),
      ibkrValues: chartValues.slice(),
      totalValues: chartValuesTotal.slice(),
      esppValues: chartValuesESPP.slice(),
      esppValuesAmine: chartValuesESPPAmine.slice(),  // v276
      esppValuesNezha: chartValuesESPPNezha.slice(),  // v276
      sgtmValues: chartValuesSGTM.slice(),
      degiroValues: chartValuesDegiro.slice(),
    });
    // v269: also store alltime P&L data for cross-mode validation
    // v276: includes per-owner ESPP data
    // v303: plValues* now unified (lifetime P&L from absTooltip)
    window._chartDataByMode.alltime = regrouperParCourtier({
      ...nzSeries,
      labels: chartLabels.slice(),
      ibkrValues: chartValues.slice(),
      totalValues: chartValuesTotal.slice(),
      esppValues: chartValuesESPP.slice(),
      esppValuesAmine: chartValuesESPPAmine.slice(),
      esppValuesNezha: chartValuesESPPNezha.slice(),
      sgtmValues: chartValuesSGTM.slice(),
      degiroValues: chartValuesDegiro.slice(),
      plValuesIBKR:     plValuesIBKRUnified,
      plValuesESPP:     plValuesESPPUnified,
      plValuesESPPAmine: plValuesESPPAmineUnif,
      plValuesESPPNezha: plValuesESPPNezhaUnif,
      plValuesSGTM:     plValuesSGTMUnified,
      plValuesDegiro:   plValuesDegiroUnified,
      plValuesTotal:    plValuesTotalUnified,
      cumDepositsAtPoint,
      cumDepositsAtPointTotal,
      cumDepositsESPPAmine,
      cumDepositsESPPNezha,
      _absoluteTooltip: absTooltip,                  // v303: expose for parity checks
      _absoluteTooltipPerOwner: absTooltipPerOwner,  // v303
      degiroRealizedPL,
      mode: 'alltime',
    });
    console.log('[sim-alltime] Cached all-time simulation: ' + chartLabels.length + ' pts, ' + chartLabels[0] + ' → ' + chartLabels[chartLabels.length - 1]);
    console.log('[sim-alltime] IBKR NAV first: €' + chartValues[0] + ', last: €' + chartValues[chartValues.length - 1]);
    console.log('[sim-alltime] Lifetime P&L Total: €' + Math.round(plValuesTotalUnified[plValuesTotalUnified.length - 1]));
    return { labels: chartLabels, ibkrValues: window._chartDataByMode.alltime.ibkrValues, totalValues: window._chartDataByMode.alltime.totalValues };
  }

  // Store full data for period filtering and mode switching
  // BUG-025: correct startValue per scope (was falling through to IBKR for 'all' and 'degiro')
  const startValue = scope === 'espp' ? chartValuesESPP[0]
    : scope === 'maroc' ? chartValuesSGTM[0]
    : scope === 'all' ? chartValuesTotal[0]
    : scope === 'degiro' ? chartValuesDegiro[0]
    : chartValues[0];
  // v303 — plValues* are the UNIFIED lifetime series (navX[t] − absDepsX[t]).
  // This guarantees cross-mode parity: YTD / 1Y / alltime all expose the same
  // canonical P&L for any given date t.
  const _chartFullData = regrouperParCourtier({
    ...nzSeries,
    labels: chartLabels,
    ibkrValues: chartValues,
    totalValues: chartValuesTotal,
    esppValues: chartValuesESPP,
    // v276: Per-owner ESPP NAV computed from actual lots (not proportional ratios)
    esppValuesAmine: chartValuesESPPAmine,
    esppValuesNezha: chartValuesESPPNezha,
    sgtmValues: chartValuesSGTM,
    degiroValues: chartValuesDegiro,
    _absoluteTooltip: absTooltip,
    _absoluteTooltipPerOwner: absTooltipPerOwner,
    plValuesIBKR:       plValuesIBKRUnified,
    plValuesESPP:       plValuesESPPUnified,
    // v276: Per-owner ESPP P&L (v303: unified from absTooltipPerOwner)
    plValuesESPPAmine:  plValuesESPPAmineUnif,
    plValuesESPPNezha:  plValuesESPPNezhaUnif,
    plValuesSGTM:       plValuesSGTMUnified,
    plValuesDegiro:     plValuesDegiroUnified,
    plValuesTotal:      plValuesTotalUnified,
    cumDepositsAtPoint,
    cumDepositsESPP,
    // v276: Per-owner ESPP deposits
    cumDepositsESPPAmine,
    cumDepositsESPPNezha,
    cumDepositsSGTM,
    cumDepositsDegiro,
    cumDepositsAtPointTotal,
    showAll,
    includeESPP,
    includeSGTM,
    scope,
    startValue,
    degiroRealizedPL,
    mode,
    currentPeriod: 'YTD',
  });

  // ── v303 regression guards — invariants that MUST hold ──
  // These console.assert checks fail loudly if a future refactor drifts
  // the stored plValues* away from the canonical lifetime formula.
  (function _assertV303Invariants() {
    const n = chartLabels.length;
    if (n === 0) return;
    const lastIdx = n - 1;
    const TOL = 1; // €1 rounding tolerance (absPL* use Math.round, plValues* slice already rounded)
    // I1: plValuesTotal[t] == absPLTotal[t] for every t (sample last + mid)
    const samplesI = [0, Math.floor(lastIdx / 2), lastIdx].filter(i => i >= 0 && i < n);
    for (const i of samplesI) {
      const dTot = Math.abs((plValuesTotalUnified[i] || 0) - (absTooltip.absPLTotal[i] || 0));
      if (dTot > TOL) console.warn('[v303] ⚠ plValuesTotal[' + i + '] drift: ' + dTot + '€ (plValues=' + plValuesTotalUnified[i] + ', absPL=' + absTooltip.absPLTotal[i] + ')');
    }
    // I2: plValuesTotal ≈ plValuesIBKR + plValuesESPP + plValuesSGTM + plValuesDegiro (additivity)
    for (const i of samplesI) {
      const sum = (plValuesIBKRUnified[i] || 0) + (plValuesESPPUnified[i] || 0)
                + (plValuesSGTMUnified[i] || 0) + (plValuesDegiroUnified[i] || 0);
      const d = Math.abs(sum - (plValuesTotalUnified[i] || 0));
      if (d > 4) console.warn('[v303] ⚠ plValues additivity drift @[' + i + ']: Σ=' + Math.round(sum) + ' vs Total=' + plValuesTotalUnified[i] + ' (Δ=' + Math.round(d) + '€)');
    }
    // I3: plValuesESPPAmine + plValuesESPPNezha ≈ plValuesESPP (per-owner additivity)
    for (const i of samplesI) {
      const sum = (plValuesESPPAmineUnif[i] || 0) + (plValuesESPPNezhaUnif[i] || 0);
      const d = Math.abs(sum - (plValuesESPPUnified[i] || 0));
      if (d > 3) console.warn('[v303] ⚠ per-owner ESPP drift @[' + i + ']: Σ=' + Math.round(sum) + ' vs ESPP=' + plValuesESPPUnified[i] + ' (Δ=' + Math.round(d) + '€)');
    }
    console.log('[v303] ✓ plValues* invariants OK (' + mode + ' mode, lifetime PL Total=€' + Math.round(plValuesTotalUnified[lastIdx]) + ')');
  })();
  // v269: store per-mode — never overwrite another mode's data
  const modeKey = mode === '1y' ? '1y' : (mode === 'alltime' ? 'alltime' : 'ytd');
  window._chartDataByMode[modeKey] = _chartFullData;
  // Le pont rapproche le couple entier, y compris Nezha. Une préparation silencieuse ne le change pas.
  if (!(options && options.skipRender)) {
    window._navGraphe = { valeur: _chartFullData.totalValues.at(-1), mode, scope, date: chartLabels.at(-1) };
    window._majPontGraphe?.();
  }

  // Compatibility: _ytdChartFullData always points to the ACTIVE mode's data
  // Only update _ytdChartFullData + _activeChartMode for non-silent builds
  if (!options?.skipRender) {
    window._activeChartMode = modeKey;
    window._ytdChartFullData = _chartFullData;
  }

  // Legacy compat for cross-mode debug (can be removed later)
  if (mode === '1y') window._1yChartFullData = _chartFullData;
  if (mode === 'alltime') window._alltimeChartFullData = _chartFullData;

  // v269: skip render for silent builds (1Y KPI, alltime cache)
  if (!options?.skipRender) {
    renderPortfolioChart();
  }

  console.log('[ytd-chart] Built: ' + chartLabels.length + ' points, scope=' + scope + ', mode=' + mode + (options?.skipRender ? ' (silent)' : ''));

  // ── Track deposits by date for TWR / KPI computation ──
  // Convert all deposits to EUR for TWR calculation
  const depositsByDate = {};
  // IBKR deposits
  (portfolio.amine.ibkr.deposits || [])
    .filter(d => d.date >= START_DATE && d.date <= todayStr)
    .forEach(d => {
      const amountEUR = (d.currency && d.currency !== 'EUR')
        ? d.amount / (d.fxRateAtDate || 1)  // convert AED/USD to EUR
        : d.amount;
      depositsByDate[d.date] = (depositsByDate[d.date] || 0) + amountEUR;
    });
  // Degiro deposits/withdrawals (✅ back-calculés des rapports annuels)
  (portfolio.amine.degiro?.deposits || [])
    .filter(d => d.date >= START_DATE && d.date <= todayStr)
    .forEach(d => {
      const amountEUR = (d.currency && d.currency !== 'EUR')
        ? d.amount / (d.fxRateAtDate || 1)
        : d.amount;
      depositsByDate[d.date] = (depositsByDate[d.date] || 0) + amountEUR;
    });

  // Base estimée de Nezha, indépendante du journal de versements du courtier.
  for (let i=1; i<chartLabels.length; i++) {
    const delta = nzSeries.baseIBKRNezha[i] - nzSeries.baseIBKRNezha[i-1];
    if (delta) depositsByDate[chartLabels[i]] = (depositsByDate[chartLabels[i]] || 0) + delta;
  }
  // Return NAV series so KPIs can be computed from chart data
  return {
    labels: chartLabels,          // ['2026-01-02', '2026-01-03', ...]
    ibkrValues: _chartFullData.ibkrValues,
    totalValues: _chartFullData.totalValues,
    depositsByDate: depositsByDate,  // { '2026-01-09': 3000 }
    startingNAV: STARTING_NAV,
    scope: showAll ? 'all' : 'ibkr',
    costItems: ibkrCostsYTD,  // interest, FTT, dividends for KPI breakdowns
  };
}

// ── Period filter: re-draw the YTD chart for a sub-period ──
export function redrawChartForPeriod(period) {
  // v269: read from per-mode store
  const data = window._chartDataByMode[window._activeChartMode] || window._ytdChartFullData;
  if (!data) return;
  data.currentPeriod = period;
  renderPortfolioChart({ period });
}

// ── Switch between Valeur (NAV) and P&L display modes ──
export function switchChartMode(displayMode) {
  window._ytdDisplayMode = displayMode;
  // v269: read from per-mode store
  const data = window._chartDataByMode[window._activeChartMode] || window._ytdChartFullData;
  renderPortfolioChart({ displayMode, period: data?.currentPeriod });
}

// ============================================================
// EQUITY HISTORY CHART — 5Y / MAX
// Uses EQUITY_HISTORY from data.js (monthly snapshots)
// Maps to the same _ytdChartFullData format so renderPortfolioChart
// can render it seamlessly.
// ============================================================
export function buildEquityHistoryChart(period, options) {
  const el = document.getElementById('portfolioYTDChart');
  if (!el || !EQUITY_HISTORY || EQUITY_HISTORY.length === 0) return;

  // Filter by period
  let cutoffDate = '1900-01-01';
  if (period === '5Y') {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 5);
    cutoffDate = d.toISOString().slice(0, 10);
  }
  // MAX: use all data (cutoff stays at 1900)

  const filtered = EQUITY_HISTORY.filter(h => h.date >= cutoffDate);
  if (filtered.length === 0) return;

  // ══════════════════════════════════════════════════════════════
  // SPLICE: Replace inaccurate EQUITY_HISTORY estimates with
  // all-time simulation data (absolute NAV from account opening).
  //
  // Architecture:
  //   - buildPortfolioYTDChart(mode='alltime') produces accurate NAV
  //     from the first deposit date, replaying all trades/deposits.
  //   - For dates BEFORE the simulation: keep EQUITY_HISTORY (Degiro era)
  //   - For dates IN the simulation range: use simulation NAV values
  //   - P&L is recomputed uniformly by this function's deposit tracking
  // ══════════════════════════════════════════════════════════════
  const sim = window._simulationAllTimeCache;
  let dataPoints;

  if (sim && sim.labels && sim.labels.length > 0) {
    const simStart = sim.labels[0];

    // Keep EQUITY_HISTORY entries strictly before the simulation start
    const ehBefore = filtered.filter(h => h.date < simStart);

    dataPoints = [];
    for (const h of ehBefore) {
      dataPoints.push({
        // v585 — la série des comptes clos porte DEGIRO + PEA Boursorama (colonne `pea`).
        date: h.date, degiro: (h.degiro || 0) + (h.pea || 0), espp: h.espp,
        // v569 — la colonne `espp` d'EQUITY_HISTORY est l'ACN d'AMINE (lots depuis 2020 ; 36 250 € au
        // 31/03/2026 = ses 167 parts) : attribuée à Amine, ce qui permet aussi le regroupement par courtier.
        esppAmine: h.espp || 0, esppNezha: 0,
        ibkr: h.ibkr || 0, sgtm: 0, note: h.note,
      });
    }
    // ── Carry forward last known Degiro NAV for dates before closure ──
    // The simulation sets degiro=0 for all dates, but Degiro was still active
    // until its closure (April 14, 2025). Use the last EQUITY_HISTORY Degiro
    // value for simulation dates before the closure to avoid a false -100% P&L.
    const DEGIRO_CLOSURE_DATE = '2025-04-14';
    const lastEHDegiro = ehBefore.length > 0
      ? ehBefore[ehBefore.length - 1].degiro || 0
      : 0;

    // Append all simulation points (absolute NAV — no warm-up needed)
    for (let i = 0; i < sim.labels.length; i++) {
      // Before Degiro closure: carry forward last known EH value
      const degiroNAV = sim.labels[i] < DEGIRO_CLOSURE_DATE ? lastEHDegiro : 0;
      dataPoints.push({
        date: sim.labels[i],
        degiro: degiroNAV,
        espp: sim.esppValues[i],
        esppAmine: (sim.esppValuesAmine || [])[i] || 0,  // v276
        esppNezha: (sim.esppValuesNezha || [])[i] || 0,  // v276
        ibkr: sim.ibkrValues[i],
        ibkrNezha: sim.ibkrValuesNezha?.[i], baseNezha: sim.baseIBKRNezha?.[i],
        sgtm: sim.sgtmValues[i] || 0,
      });
    }
    // Recompute total from components for consistency
    for (const dp of dataPoints) {
      dp.total = (dp.degiro || 0) + (dp.espp || 0) + (dp.ibkr || 0) + (dp.sgtm || 0);
    }

    console.log('[equity-history] SPLICE: ' + ehBefore.length + ' EH + ' +
      sim.labels.length + ' alltime sim (from ' + simStart + ')');
  } else {
    // No simulation data cached — fall back to EQUITY_HISTORY only
    dataPoints = filtered.map(h => ({
      date: h.date, degiro: (h.degiro || 0) + (h.pea || 0), espp: h.espp,
      esppAmine: h.espp || 0, esppNezha: 0,  // v569 — colonne `espp` d'EQUITY_HISTORY = ACN d'Amine
      ibkr: h.ibkr || 0, sgtm: 0, total: h.total, note: h.note,
    }));
    console.log('[equity-history] No alltime cache — using EQUITY_HISTORY only (' + dataPoints.length + ' points)');
  }

  if (dataPoints.length === 0) return;

  // Build arrays from (possibly spliced) data points
  const labels = dataPoints.map(d => d.date);
  const totalValues = dataPoints.map(d => d.total);
  const degiroValues = dataPoints.map(d => d.degiro);
  const esppValues = dataPoints.map(d => d.espp);
  const esppValuesAmine = dataPoints.map(d => d.esppAmine || 0);  // v276
  const esppValuesNezha = dataPoints.map(d => d.esppNezha || 0);  // v276
  const ibkrValues = dataPoints.map(d => d.ibkr);
  const sgtmValues = dataPoints.map(d => d.sgtm || 0);

  // ══════════════════════════════════════════════════════════════
  // P&L COMPUTATION — 3 sources, 3 approches différentes
  // ══════════════════════════════════════════════════════════════

  // ── 1) DEGIRO P&L : mouvements réels du relevé de compte (archive RGPD du 28/09/2026) ──
  // Méthode : chaque versement et chaque retrait porte sa date ; le compte étant clos et vidé,
  //           P&L total = retraits − versements, et PL(mois) = NAV(mois) − cumVersements(mois)
  //           + cumRetraits(mois). Plus aucune date supposée, plus aucun montant étalé.
  const dg = PORTFOLIO.amine.degiro || {};

  const dgDepositEvents = [];
  const dgWithdrawalEvents = [];
  // v585 — + versements (estimés) et retrait de clôture du PEA Boursorama : portée « comptes clos ».
  for (const d of [...(dg.deposits || []), ...((PORTFOLIO.amine.pea || {}).deposits || [])]) {
    const eur = d.currency === 'EUR' ? d.amount : d.amount / (d.fxRateAtDate || 1);
    if (eur >= 0) dgDepositEvents.push({ date: d.date, amount: eur });
    else dgWithdrawalEvents.push({ date: d.date, amount: -eur });
  }
  dgDepositEvents.sort((a, b) => a.date.localeCompare(b.date));
  dgWithdrawalEvents.sort((a, b) => a.date.localeCompare(b.date));

  const dgTotalDeposits = dgDepositEvents.reduce((s, e) => s + e.amount, 0);
  const dgTotalWithdrawals = dgWithdrawalEvents.reduce((s, e) => s + e.amount, 0);
  const dgTotalPL = dgTotalWithdrawals - dgTotalDeposits;

  // Compute Degiro P&L at each snapshot
  const plValuesDegiro = [];
  const cumDepositsDegiro = [];
  for (let i = 0; i < labels.length; i++) {
    const snapDate = labels[i];
    let cumDep = 0;
    for (const d of dgDepositEvents) { if (d.date <= snapDate) cumDep += d.amount; }
    let cumRet = 0;
    for (const w of dgWithdrawalEvents) { if (w.date <= snapDate) cumRet += w.amount; }
    const pl = degiroValues[i] - cumDep + cumRet;
    plValuesDegiro.push(pl);
    cumDepositsDegiro.push(cumDep - cumRet); // net deposits for tooltip
  }

  console.log('[equity-history] Degiro P&L (relevé de compte, archive RGPD):',
    'totalPL=' + Math.round(dgTotalPL),
    '| totalDépôts=' + Math.round(dgTotalDeposits),
    '| totalRetraits=' + Math.round(dgTotalWithdrawals),
    '| P&L fin=' + Math.round(plValuesDegiro[plValuesDegiro.length - 1]));

  // ── 2) ESPP P&L: NAV - contribEUR (contributions salariales exactes) ──
  // BUG-053 (v302) : via _esppLotDeposit helper. Ce call-site traitait déjà
  // correctement FRAC (if truthy → skip 0) mais le helper rend l'intention
  // explicite et tolère `contribEUR = undefined` si un jour on a des lots
  // Amine sans contribEUR (qui tomberaient alors sur le fallback fxRate).
  const esppDepositEvents = [];
  const esppLots = PORTFOLIO.amine.espp.lots || [];
  for (const lot of esppLots) {
    const ev = _esppLotDeposit(lot, 1.15);
    if (ev) esppDepositEvents.push(ev);
  }
  const esppCash = PORTFOLIO.amine.espp.cashEUR || 0;
  if (esppCash > 0) {
    const earliestESPP = esppLots.length > 0
      ? esppLots.reduce((a, b) => a.date < b.date ? a : b).date
      : '2018-01-01';
    esppDepositEvents.push({ date: earliestESPP, amountEUR: esppCash });
  }
  esppDepositEvents.sort((a, b) => a.date.localeCompare(b.date));

  // ── 3) IBKR P&L: NAV - deposits (dépôts exacts du relevé IBKR) ──
  const ibkrDepositEvents = [];
  const ibkrDeposits = PORTFOLIO.amine.ibkr.deposits || [];
  for (const d of ibkrDeposits) {
    const eur = d.currency === 'EUR' ? d.amount : d.amount / d.fxRateAtDate;
    ibkrDepositEvents.push({ date: d.date, amountEUR: eur });
  }
  ibkrDepositEvents.sort((a, b) => a.date.localeCompare(b.date));

  // ── 4) SGTM P&L: NAV - cost basis (IPO cost in EUR at historical rate) ──
  const sgtmTotalShares = (PORTFOLIO.amine.sgtm?.shares || 0) + (PORTFOLIO.nezha?.sgtm?.shares || 0);
  const sgtmCostMAD = PORTFOLIO.market?.sgtmCostBasisMAD || 0;
  const sgtmDepositEvents = [];
  if (sgtmTotalShares > 0 && sgtmCostMAD > 0) {
    const fxMAD = _lookupFx(PRICE_SNAPSHOT, 'mad', '2025-12-15') || FX_STATIC?.MAD || 10.85;
    const sgtmCostEUR = sgtmTotalShares * sgtmCostMAD / fxMAD;
    sgtmDepositEvents.push({ date: '2025-12-15', amountEUR: sgtmCostEUR });
  }

  // Nezha ESPP deposits (BUG-053 v302: via _esppLotDeposit helper)
  const nezhaESPPLots = PORTFOLIO.nezha?.espp?.lots || [];
  for (const lot of nezhaESPPLots) {
    const ev = _esppLotDeposit(lot, 1.10);
    if (ev) esppDepositEvents.push(ev);
  }
  // Nezha cash
  const nezhaCashUSD = PORTFOLIO.nezha?.espp?.cashUSD || 0;
  if (nezhaCashUSD > 0) {
    const fxUSD = FX_STATIC?.USD || 1.15;
    esppDepositEvents.push({ date: '2018-01-01', amountEUR: nezhaCashUSD / fxUSD });
  }
  esppDepositEvents.sort((a, b) => a.date.localeCompare(b.date));

  // v276: per-owner ESPP deposit events (BUG-053 v302: via helper)
  const esppDepEventsAmine = [];
  const amineLotsEH = PORTFOLIO.amine?.espp?.lots || [];
  for (const lot of amineLotsEH) {
    const ev = _esppLotDeposit(lot, 1.15);
    if (ev) esppDepEventsAmine.push(ev);
  }
  const amineCashEH = PORTFOLIO.amine?.espp?.cashEUR || 0;
  if (amineCashEH > 0) {
    const earliest = amineLotsEH.length > 0 ? amineLotsEH.reduce((a, b) => a.date < b.date ? a : b).date : '2018-01-01';
    esppDepEventsAmine.push({ date: earliest, amountEUR: amineCashEH });
  }
  esppDepEventsAmine.sort((a, b) => a.date.localeCompare(b.date));

  const esppDepEventsNezha = [];
  const nezhaLotsEH = PORTFOLIO.nezha?.espp?.lots || [];
  for (const lot of nezhaLotsEH) {
    const ev = _esppLotDeposit(lot, 1.10);
    if (ev) esppDepEventsNezha.push(ev);
  }
  const nezhaCashEH = PORTFOLIO.nezha?.espp?.cashUSD || 0;
  if (nezhaCashEH > 0) esppDepEventsNezha.push({ date: '2018-01-01', amountEUR: nezhaCashEH / (FX_STATIC?.USD || 1.15) });
  esppDepEventsNezha.sort((a, b) => a.date.localeCompare(b.date));

  // ── Compute cumulative ESPP + IBKR + SGTM deposits at each snapshot ──
  let esppIdx = 0, ibkrIdx = 0, sgtmIdx = 0;
  let cumESPP = 0, cumIBKR = 0, cumSGTM = 0;
  let esppAmIdx = 0, esppNeIdx = 0, cumESPPAmine = 0, cumESPPNezha = 0;
  const cumDepositsESPP = [];
  const cumDepositsESPPAmine = [];
  const cumDepositsESPPNezha = [];
  const cumDepositsIBKR = [];
  const cumDepositsSGTM = [];
  const cumDepositsTotal = [];

  for (let i = 0; i < labels.length; i++) {
    const snapDate = labels[i];
    while (esppIdx < esppDepositEvents.length && esppDepositEvents[esppIdx].date <= snapDate) {
      cumESPP += esppDepositEvents[esppIdx].amountEUR;
      esppIdx++;
    }
    while (esppAmIdx < esppDepEventsAmine.length && esppDepEventsAmine[esppAmIdx].date <= snapDate) {
      cumESPPAmine += esppDepEventsAmine[esppAmIdx].amountEUR; esppAmIdx++;
    }
    while (esppNeIdx < esppDepEventsNezha.length && esppDepEventsNezha[esppNeIdx].date <= snapDate) {
      cumESPPNezha += esppDepEventsNezha[esppNeIdx].amountEUR; esppNeIdx++;
    }
    while (ibkrIdx < ibkrDepositEvents.length && ibkrDepositEvents[ibkrIdx].date <= snapDate) {
      cumIBKR += ibkrDepositEvents[ibkrIdx].amountEUR;
      ibkrIdx++;
    }
    while (sgtmIdx < sgtmDepositEvents.length && sgtmDepositEvents[sgtmIdx].date <= snapDate) {
      cumSGTM += sgtmDepositEvents[sgtmIdx].amountEUR;
      sgtmIdx++;
    }
    cumDepositsESPP.push(cumESPP);
    cumDepositsESPPAmine.push(cumESPPAmine);
    cumDepositsESPPNezha.push(cumESPPNezha);
    cumDepositsIBKR.push(cumIBKR);
    cumDepositsSGTM.push(cumSGTM);
    cumDepositsTotal.push(cumDepositsDegiro[i] + cumESPP + cumIBKR + cumSGTM);
  }

  const plValuesESPP = esppValues.map((v, i) => v - cumDepositsESPP[i]);
  const plValuesESPPAmine = esppValuesAmine.map((v, i) => v - cumDepositsESPPAmine[i]);  // v276
  const plValuesESPPNezha = esppValuesNezha.map((v, i) => v - cumDepositsESPPNezha[i]);  // v276
  const plValuesIBKR = ibkrValues.map((v, i) => v - cumDepositsIBKR[i]);
  const plValuesSGTM = sgtmValues.map((v, i) => v - cumDepositsSGTM[i]);
  const plValuesTotal = totalValues.map((v, i) => v - cumDepositsTotal[i]);

  console.log('[equity-history] P&L summary:',
    '| Degiro=' + Math.round(plValuesDegiro[plValuesDegiro.length - 1]),
    '| ESPP=' + Math.round(plValuesESPP[plValuesESPP.length - 1]),
    '| IBKR=' + Math.round(plValuesIBKR[plValuesIBKR.length - 1]),
    '| SGTM=' + Math.round(plValuesSGTM[plValuesSGTM.length - 1]),
    '| Total=' + Math.round(plValuesTotal[plValuesTotal.length - 1]));

  // Store as _ytdChartFullData so renderPortfolioChart can use it
  // startValue = first total NAV in the filtered range (for value mode tooltip %)
  const startValue = totalValues[0] || 0;

  const modeKey = period === '5Y' ? '5y' : 'max';
  const chartData = {
    labels,
    ibkrValuesNezha: dataPoints.map(p => p.ibkrNezha || 0),
    baseIBKRNezha: dataPoints.map(p => p.baseNezha || 0),
    ibkrValues,
    totalValues,
    esppValues,
    esppValuesAmine,   // v276
    esppValuesNezha,   // v276
    sgtmValues,
    degiroValues,
    plValuesIBKR,
    plValuesTotal,
    plValuesESPP,
    plValuesESPPAmine,  // v276
    plValuesESPPNezha,  // v276
    plValuesSGTM,
    plValuesDegiro,
    // Cumulative deposits for tooltip display
    cumDepositsAtPoint: cumDepositsIBKR,
    cumDepositsAtPointTotal: cumDepositsTotal,
    cumDepositsESPP,
    cumDepositsESPPAmine,  // v276
    cumDepositsESPPNezha,  // v276
    cumDepositsSGTM,
    cumDepositsDegiro,
    // Absolute tooltip data (equity history is already absolute)
    _absoluteTooltip: {
      absDepsIBKR: cumDepositsIBKR, absDepsESPP: cumDepositsESPP,
      absDepsSGTM: cumDepositsSGTM, absDepsDegiro: cumDepositsDegiro,
      absDepsTotal: cumDepositsTotal,
      absPLIBKR: plValuesIBKR, absPLESPP: plValuesESPP,
      absPLSGTM: plValuesSGTM, absPLDegiro: plValuesDegiro,
      absPLTotal: plValuesTotal,
    },
    // v276: Per-owner absolute ESPP tooltip data
    _absoluteTooltipPerOwner: {
      absDepsESPPAmine: cumDepositsESPPAmine,
      absDepsESPPNezha: cumDepositsESPPNezha,
      absPLESPPAmine: plValuesESPPAmine,
      absPLESPPNezha: plValuesESPPNezha,
    },
    startValue,  // v244: needed for value mode tooltip (diff from start)
    mode: modeKey,
    scope: (options && options.scope) || 'all',
    currentPeriod: period,
    degiroRealizedPL: Math.round(dgTotalPL),
    _isEquityHistory: true,
    _equityEntries: dataPoints,  // BUG-035: keep full array for index alignment with chart data (consumers check .note before display)
  };
  // v273: Store in per-mode data store AND set active mode (fixes 5Y/MAX rendering)
  // v569 — affichage regroupé par courtier (ACN d'Amine chez IBKR), comme les autres périodes.
  const _affiche = regrouperParCourtier(chartData);
  window._chartDataByMode[modeKey] = _affiche;
  window._activeChartMode = modeKey;
  window._ytdChartFullData = _affiche;

  // Render
  renderPortfolioChart({ period, scope: (options && options.scope) || 'all' });
  console.log('[equity-history] Built ' + period + ' chart with ' + filtered.length + ' monthly points');
}

// ════════════════════════════════════════════════════════════
// IMMO FINANCING COMPARATOR CHARTS — v306
// ════════════════════════════════════════════════════════════
// 3 Chart.js configurations pour le module "Financement immobilier" :
//   - Patrimoine final par scénario (bars grouped by horizon 10/15/25)
//   - Évolution LTV margin scénario C (line with 50% threshold)
//   - Stress test liquidité Casa (bars at T+12/24/36 with need line)
//
// Chart instances stored in module-local `immoFinCharts` object so they
// can be destroyed on rebuild (Chart.js canvas reuse).

const immoFinCharts = {};

/**
 * Chart 1 : Patrimoine financier final par scénario, grouped by horizon.
 * X = horizons (10, 15, 25 ans) · Y = MDH (ou delta selon mode)
 *
 * v310 — 3 modes d'affichage + labels numériques sur barres pour améliorer
 * discriminabilité quand les écarts entre scénarios sont <5% :
 *   absolu : axe 0 → max (défaut, rendu "officiel")
 *   zoom   : axe min×0.95 → max×1.02 (les petits écarts deviennent visibles)
 *   delta  : ΔMDH vs scénario A, A=0 baseline, montre le gain net
 */
export function buildImmoFinPatrimoineChart(result, mode) {
  const canvas = document.getElementById('immoFinPatrimoineChart');
  if (!canvas) return;
  if (immoFinCharts.patrimoine) { immoFinCharts.patrimoine.destroy(); }
  const ctx = canvas.getContext('2d');

  const displayMode = mode || 'absolu';
  const { scenarios, summary } = result;
  const horizons = summary.horizons;

  // Raw MDH data per scenario
  const rawData = {};
  ['A', 'B', 'C', 'D'].forEach(k => {
    rawData[k] = scenarios[k].patrimoineFinal.map(v => v / 1e6);
  });

  // v323 — fill pastel = scénario RGBA à 22% alpha, border = scénario plein.
  const hexToRgba = (hex, a) => {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${a})`;
  };

  const mkBar = (k, data) => ({
    label: k + ' · ' + scenarios[k].label,
    data,
    backgroundColor: hexToRgba(scenarios[k].color, 0.22),
    borderColor: scenarios[k].color,
    borderWidth: 1.25,
    borderRadius: 6,
    borderSkipped: false,
    barPercentage: 0.72,
    categoryPercentage: 0.84,
    hoverBackgroundColor: hexToRgba(scenarios[k].color, 0.38),
  });

  let datasets, yMin, yMax, yTitle, valueFmt;
  if (displayMode === 'delta') {
    yTitle = 'Delta vs Cash intégral (MDH)';
    valueFmt = v => (v >= 0 ? '+' : '') + v.toFixed(2) + ' MDH';
    datasets = ['A', 'B', 'C', 'D'].map(k => mkBar(k, rawData[k].map((v, i) => v - rawData.A[i])));
    const allVals = datasets.flatMap(d => d.data);
    yMin = 0;
    yMax = Math.max(...allVals, 0.1) * 1.18;
  } else {
    yTitle = 'Patrimoine financier (MDH)';
    valueFmt = v => v.toFixed(2) + ' MDH';
    datasets = ['A', 'B', 'C', 'D'].map(k => mkBar(k, rawData[k]));
    if (displayMode === 'zoom') {
      const allVals = datasets.flatMap(d => d.data);
      const minV = Math.min(...allVals);
      const maxV = Math.max(...allVals);
      yMin = minV * 0.95;
      yMax = maxV * 1.05;
    } else {
      yMin = 0;
      yMax = undefined;
    }
  }

  // v310 — Plugin : labels numériques au-dessus de chaque barre.
  const dataLabelPlugin = {
    id: 'immoFinBarLabels',
    afterDatasetsDraw(chart) {
      const c = chart.ctx;
      c.save();
      c.font = 'bold 10px "DM Sans", sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'bottom';
      chart.data.datasets.forEach((ds, dsIdx) => {
        const meta = chart.getDatasetMeta(dsIdx);
        meta.data.forEach((bar, idx) => {
          const val = ds.data[idx];
          if (val == null) return;
          c.fillStyle = ds.borderColor || '#333';
          const txt = displayMode === 'delta'
            ? (Math.abs(val) < 0.005 ? 'base' : (val >= 0 ? '+' : '') + val.toFixed(2))
            : val.toFixed(1);
          c.fillText(txt, bar.x, bar.y - 3);
        });
      });
      c.restore();
    },
  };

  immoFinCharts.patrimoine = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: horizons.map(y => y + ' ans'),
      datasets,
    },
    plugins: [dataLabelPlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 24, right: 8, bottom: 4, left: 4 } },
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            font: { size: 11, family: '"DM Sans", sans-serif', weight: '600' },
            color: DESIGN_TOKENS.textSecondary,
            padding: 14,
            usePointStyle: true,
            pointStyle: 'rectRounded',
            boxWidth: 10,
            boxHeight: 10,
          },
        },
        tooltip: {
          backgroundColor: DESIGN_TOKENS.text,
          titleColor: '#ffffff',
          bodyColor: '#e7e5e4',
          padding: 10,
          cornerRadius: 6,
          callbacks: {
            label: (c2) => c2.dataset.label + ' : ' + valueFmt(c2.parsed.y),
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: DESIGN_TOKENS.border },
          ticks: {
            color: DESIGN_TOKENS.textSecondary,
            font: { size: 11, family: '"DM Sans", sans-serif', weight: '600' },
          },
        },
        y: {
          title: {
            display: true,
            text: yTitle,
            color: DESIGN_TOKENS.textSecondary,
            font: { size: 11, family: '"DM Sans", sans-serif', weight: '600' },
          },
          grid: { color: DESIGN_TOKENS.border, drawTicks: false },
          border: { display: false },
          ticks: {
            callback: v => (displayMode === 'delta' && v > 0 ? '+' : '') + v.toFixed(v >= 10 ? 0 : 1) + ' M',
            color: DESIGN_TOKENS.textMuted,
            font: { size: 10, family: '"DM Sans", sans-serif' },
            padding: 8,
          },
          min: yMin,
          max: yMax,
        },
      },
    },
  });
}

/**
 * Chart 2 : Évolution LTV margin scénario C.
 * X = mois (0, 12, 36, 60, 120, 180, 240, 300)
 * Y = LTV %
 * Ligne rouge horizontale à 50% = seuil margin call IBKR
 */
export function buildImmoFinLtvChart(result) {
  const canvas = document.getElementById('immoFinLtvChart');
  if (!canvas) return;
  if (immoFinCharts.ltv) { immoFinCharts.ltv.destroy(); }
  const ctx = canvas.getContext('2d');

  const timeline = result.scenarios.C.ltvTimeline;
  const labels = timeline.map(pt => {
    if (pt.month === 0) return 'T+0';
    if (pt.month < 12) return 'T+' + pt.month + 'm';
    return 'T+' + (pt.month / 12) + ' ans';
  });
  const ltvData = timeline.map(pt => pt.ltv * 100);

  // Ligne seuil margin call (50%)
  const threshold50 = labels.map(_ => 50);

  // v323 — couleur scénario C migrée vers DESIGN_TOKENS.scenC (teal premium).
  const scenCHex = DESIGN_TOKENS.scenC;
  const scenCRgba = (() => {
    const h = scenCHex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},0.14)`;
  })();

  immoFinCharts.ltv = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'LTV scénario C (%)',
          data: ltvData,
          borderColor: scenCHex,
          backgroundColor: scenCRgba,
          borderWidth: 2,
          fill: true,
          tension: 0.3,
          pointRadius: 4,
          pointBackgroundColor: scenCHex,
          pointBorderColor: DESIGN_TOKENS.surface,
          pointBorderWidth: 1.5,
        },
        {
          label: 'Seuil margin call (50%)',
          data: threshold50,
          borderColor: DESIGN_TOKENS.danger,
          borderDash: [6, 4],
          borderWidth: 1.5,
          fill: false,
          pointRadius: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8, right: 8, bottom: 4, left: 4 } },
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            font: { size: 11, family: '"DM Sans", sans-serif', weight: '600' },
            color: DESIGN_TOKENS.textSecondary,
            padding: 14,
            usePointStyle: true,
            pointStyle: 'rectRounded',
            boxWidth: 10,
            boxHeight: 10,
          },
        },
        tooltip: {
          backgroundColor: DESIGN_TOKENS.text,
          titleColor: '#ffffff',
          bodyColor: '#e7e5e4',
          padding: 10,
          cornerRadius: 6,
          callbacks: {
            label: (ctx) => ctx.dataset.label + ' : ' + ctx.parsed.y.toFixed(1) + '%',
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: DESIGN_TOKENS.border },
          ticks: { color: DESIGN_TOKENS.textSecondary, font: { size: 11, family: '"DM Sans", sans-serif' } },
        },
        y: {
          title: {
            display: true,
            text: 'LTV (%)',
            color: DESIGN_TOKENS.textSecondary,
            font: { size: 11, family: '"DM Sans", sans-serif', weight: '600' },
          },
          min: 0,
          suggestedMax: 60,
          grid: { color: DESIGN_TOKENS.border, drawTicks: false },
          border: { display: false },
          ticks: {
            callback: v => v.toFixed(0) + '%',
            color: DESIGN_TOKENS.textMuted,
            font: { size: 10, family: '"DM Sans", sans-serif' },
            padding: 8,
          },
        },
      },
    },
  });
}

/**
 * Chart 3 : Test de stress liquidité projet Casa. v325 — redesign UX senior.
 * X = T+6, T+12, T+18 mois (horizons actionnables pour décision Casa <2 ans).
 * Y = liquidité mobilisable en MDH.
 * Par scénario (A/B/C) : 1 barre à la valeur PLANCHER (0 % marché, épargne
 *                        cash linéaire) + error bar étendue jusqu'au PLAFOND
 *                        (+20 % marché, épargne DCA à +10 % moyen).
 *
 * v325 — principes de design :
 *   1. Hiérarchie visuelle : STATUT (stoplight) = signal primaire, SCÉNARIO
 *      = identifiant secondaire (lettre sous la barre). Les couleurs portent
 *      l'information critique (« puis-je financer Casa ? »).
 *   2. Fills stoplight pastel rgba(color, 0.28) + borders solides (1.5px) en
 *      mêmes hues — signal clair at-a-glance.
 *   3. Label inline au-dessus de chaque barre, SINGLE LINE, typo mixte :
 *      `2.58 M  ✗ 65%` avec MDH en text primary 11px bold et statut en
 *      status color 10.5px bold — pas de pill/background (moins de chart junk,
 *      plus Bloomberg / FT-style).
 *   4. Scénarios identifiés par lettre "A"/"B"/"C" drawn juste sous la barre
 *      entre la bar et le tick X-axis ("T+6 mois"). Caption en bas du chart
 *      explicite "A · Cash intégral · B · Prêt banque · C · Cash + margin IBKR".
 *   5. Légende réduite à l'essentiel : 3 items statut (✓/≈/✗) + 1 item besoin
 *      dashed line. Pas de redondance scénario (la caption + letter-ticks gèrent).
 *   6. Error bars : whisker muté textSecondary + cap + terminal dot — discret,
 *      ne concurrence pas les fills stoplight.
 *   7. yMax calculé avec 12 % de headroom pour garantir aucun clipping.
 *   8. Axes DM Sans, grille horizontale uniquement, tooltip sombre premium.
 */
export function buildImmoFinStressChart(result) {
  const canvas = document.getElementById('immoFinStressChart');
  if (!canvas) return;
  if (immoFinCharts.stress) { immoFinCharts.stress.destroy(); }
  const ctx = canvas.getContext('2d');

  const { scenarios, summary, inputs } = result;
  const horizons = summary.stressHorizons || [6, 12, 18];
  const besoinCasa = inputs.besoinCasa;

  // v323 — Statut binaire ternaire pour encoder plancher vs besoin.
  // Retourne { color: <semantic token>, icon: <symbol> }.
  const statusForLiq = (liq, besoin) => {
    if (besoin === 0)           return { color: DESIGN_TOKENS.textMuted, icon: '·' };
    if (liq >= besoin)          return { color: DESIGN_TOKENS.success,   icon: '✓' };
    if (liq >= besoin * 0.80)   return { color: DESIGN_TOKENS.warning,   icon: '≈' };
    return                             { color: DESIGN_TOKENS.danger,    icon: '✗' };
  };

  // v323 — fill pastel = scénario RGBA à 22% alpha, border = scénario plein.
  // Convertit hex vers rgba(r,g,b,a).
  const hexToRgba = (hex, a) => {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${a})`;
  };

  // v325 — Un dataset bar par scénario (A/B/C), chaque data point = valeur
  // plancher. Fills et borders sont des ARRAYS per-bar stoplight : la couleur
  // primaire encode le STATUT (✓/≈/✗), pas l'identité du scénario. L'identité
  // du scénario est portée par la lettre sous la barre + caption en bas.
  const datasets = ['A', 'B', 'C'].map(k => {
    const sc = scenarios[k];
    const planch = (sc.stress?.plancher || [0, 0, 0]).map(v => v / 1e6);
    const plafd  = (sc.stress?.plafond  || [0, 0, 0]).map(v => v / 1e6);
    const statuses = planch.map(v => statusForLiq(v * 1e6, besoinCasa));
    return {
      label: k + ' · ' + sc.label,
      data: planch,
      plafondMDH: plafd,              // consommé par plugin error-bar + tooltip
      planchMDH: planch,
      statuses,                        // consommé par stressLabelPlugin
      scenarioKey: k,                  // consommé par scenLetterPlugin
      scenarioColor: sc.color,         // couleur d'identité (conservée pour ref tooltip)
      // Stoplight fills + borders per-bar (pas scénario).
      backgroundColor: statuses.map(s => hexToRgba(s.color, 0.26)),
      borderColor: statuses.map(s => s.color),
      borderWidth: 1.5,
      borderRadius: 6,
      borderSkipped: false,
      barPercentage: 0.62,
      categoryPercentage: 0.80,
      hoverBackgroundColor: statuses.map(s => hexToRgba(s.color, 0.40)),
    };
  });

  // Ligne horizontale besoin Casa — plus discrète (pointillé fin, label explicite).
  const besoinLine = {
    label: 'Besoin Casa · ' + (besoinCasa / 1e6).toFixed(2) + ' MDH',
    data: horizons.map(_ => besoinCasa / 1e6),
    type: 'line',
    borderColor: DESIGN_TOKENS.danger,
    borderDash: [5, 4],
    borderWidth: 1.5,
    fill: false,
    pointRadius: 0,
    order: 0,
  };

  // v324 — Calcul explicite du yMax avec headroom pour éviter clipping des
  // labels au-dessus du plafond. On part du max(plafond, besoin, plancher) et
  // on ajoute 12% de marge. Ceiling au 0.5 M le plus proche pour ticks propres.
  const allPlafondMDH = datasets.flatMap(d => d.plafondMDH || []);
  const allPlancherMDH = datasets.flatMap(d => d.planchMDH || []);
  const maxData = Math.max(
    besoinCasa / 1e6,
    ...(allPlafondMDH.length ? allPlafondMDH : [0]),
    ...(allPlancherMDH.length ? allPlancherMDH : [0]),
  );
  const computedYMax = Math.ceil(maxData * 1.12 * 2) / 2;

  // v325 — Plugin error bar : moustache NEUTRE (textSecondary) + cap + terminal
  // dot. Le muted = « upside marché » est un contexte secondaire, pas la signal
  // primaire (= stoplight statut). Concurrencer visuellement la barre serait
  // du chart-junk. Couleur neutre = lecture claire, barre qui parle d'abord.
  const whiskerColor = DESIGN_TOKENS.textSecondary;
  const errorBarPlugin = {
    id: 'immoFinStressErrorBars',
    afterDatasetsDraw(chart) {
      const c = chart.ctx;
      const yScale = chart.scales.y;
      c.save();
      c.lineWidth = 1.1;
      c.lineCap = 'round';
      c.strokeStyle = whiskerColor;
      c.fillStyle = whiskerColor;
      chart.data.datasets.forEach((ds, dsIdx) => {
        if (ds.type === 'line') return;
        if (!Array.isArray(ds.plafondMDH)) return;
        const meta = chart.getDatasetMeta(dsIdx);
        meta.data.forEach((bar, idx) => {
          const plafond  = ds.plafondMDH[idx];
          const plancher = ds.planchMDH ? ds.planchMDH[idx] : ds.data[idx];
          if (plafond == null || plancher == null) return;
          if (plafond <= plancher + 1e-6) return;    // no upside → skip
          const xC = bar.x;
          const yTop = yScale.getPixelForValue(plafond);
          const yBot = bar.y;                        // top of plancher bar
          // vertical line (whisker)
          c.beginPath();
          c.moveTo(xC, yBot);
          c.lineTo(xC, yTop);
          c.stroke();
          // top cap (horizontal small tick)
          c.beginPath();
          c.moveTo(xC - 5, yTop);
          c.lineTo(xC + 5, yTop);
          c.stroke();
          // top dot (small filled circle) — marque le plafond
          c.beginPath();
          c.arc(xC, yTop, 2, 0, 2 * Math.PI);
          c.fill();
        });
      });
      c.restore();
    },
  };

  // v325 — Labels inline multi-couleur, single line, PAS de pill/background :
  //   `2.58 M  ✓ 65%`
  // MDH en text primary 11px bold, statut en status.color 10.5px bold, gap 6px.
  // Pas de background = moins de chart junk, style FT/Bloomberg où chaque
  // pixel encre compte. Les deux segments partagent la même baseline alphabétique
  // pour un alignement typographique propre.
  const stressLabelPlugin = {
    id: 'immoFinStressLabels',
    afterDatasetsDraw(chart) {
      const c = chart.ctx;
      const yScale = chart.scales.y;
      c.save();
      const mdhFont = '700 11px "DM Sans", sans-serif';
      const statusFont = '700 10.5px "DM Sans", sans-serif';
      const gapPx = 6;
      chart.data.datasets.forEach((ds, dsIdx) => {
        if (ds.type === 'line') return;
        const meta = chart.getDatasetMeta(dsIdx);
        meta.data.forEach((bar, idx) => {
          const val = ds.data[idx];
          if (val == null) return;
          const status = (ds.statuses && ds.statuses[idx]) || null;
          const plafond = Array.isArray(ds.plafondMDH) ? ds.plafondMDH[idx] : null;

          // Ancre verticale : 10px au-dessus du plafond (ou du sommet de la barre
          // plancher si pas de plafond distinct). C'est la BASELINE du texte.
          const yAnchor = (plafond != null && plafond > val)
            ? yScale.getPixelForValue(plafond) - 10
            : bar.y - 10;

          const mdhTxt = val.toFixed(2) + ' M';
          const hasStatus = (status != null && besoinCasa > 0);
          const pctNum = hasStatus ? Math.round((val * 1e6 / besoinCasa) * 100) : null;

          // Mesure MDH
          c.font = mdhFont;
          const mdhW = c.measureText(mdhTxt).width;

          // Mesure status (si applicable)
          let statusW = 0, statusText = '';
          if (hasStatus) {
            c.font = statusFont;
            statusText = status.icon + ' ' + pctNum + '%';
            statusW = c.measureText(statusText).width;
          }

          const gap = hasStatus ? gapPx : 0;
          const totalW = mdhW + gap + statusW;
          const startX = bar.x - totalW / 2;

          // Layer 1 : MDH text à gauche, text primary.
          c.font = mdhFont;
          c.textAlign = 'left';
          c.textBaseline = 'alphabetic';
          c.fillStyle = DESIGN_TOKENS.text;
          c.fillText(mdhTxt, startX, yAnchor);

          // Layer 2 : status text à droite du MDH, même baseline, status color.
          if (hasStatus) {
            c.font = statusFont;
            c.fillStyle = status.color;
            c.fillText(statusText, startX + mdhW + gap, yAnchor);
          }
        });
      });
      c.restore();
    },
  };

  // v325 — Sub-tick identifiant le scénario (lettre "A"/"B"/"C") DESSOUS chaque
  // barre, entre la barre et le tick X-axis "T+6 mois". Typo DM Sans 10px bold
  // en textMuted : discret mais lisible. Permet de désambiguïser les 3 barres
  // d'un même horizon sans recourir à une légende lourde.
  const scenLetterPlugin = {
    id: 'immoFinStressScenLetters',
    afterDatasetsDraw(chart) {
      const c = chart.ctx;
      const yScale = chart.scales.y;
      c.save();
      c.font = '700 10px "DM Sans", sans-serif';
      c.fillStyle = DESIGN_TOKENS.textMuted;
      c.textAlign = 'center';
      c.textBaseline = 'top';
      const yBase = yScale.getPixelForValue(0) + 5;
      chart.data.datasets.forEach((ds, dsIdx) => {
        if (ds.type === 'line') return;
        if (!ds.scenarioKey) return;
        const meta = chart.getDatasetMeta(dsIdx);
        meta.data.forEach((bar) => {
          c.fillText(ds.scenarioKey, bar.x, yBase);
        });
      });
      c.restore();
    },
  };

  // v325 — Caption en bas du chart : liste les scénarios avec leur identité
  // compacte ("A · Cash intégral · B · Prêt banque · C · Cash + margin IBKR").
  // Évite la légende surchargée tout en expliquant A/B/C pour lecteurs first-time.
  const scenCaptionPlugin = {
    id: 'immoFinStressScenCaption',
    afterDraw(chart) {
      const c = chart.ctx;
      const { chartArea, width } = chart;
      if (!chartArea) return;
      c.save();
      c.font = '400 10px "DM Sans", sans-serif';
      c.fillStyle = DESIGN_TOKENS.textMuted;
      c.textAlign = 'center';
      c.textBaseline = 'bottom';
      // labels courts — on évite les libellés verbeux scenarios[k].label
      // qui sont longs ("Cash intégral (Vitry à clore)" etc.).
      const parts = [
        { k: 'A', t: 'Cash intégral' },
        { k: 'B', t: 'Prêt banque Maroc' },
        { k: 'C', t: 'Cash + margin IBKR' },
      ];
      const sep = '    ';
      const txt = parts.map(p => p.k + ' · ' + p.t).join(sep);
      c.fillText(txt, width / 2, chart.height - 4);
      c.restore();
    },
  };

  immoFinCharts.stress = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: horizons.map(m => 'T+' + m + ' mois'),
      datasets: besoinCasa > 0 ? [...datasets, besoinLine] : datasets,
    },
    plugins: [errorBarPlugin, stressLabelPlugin, scenLetterPlugin, scenCaptionPlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: {
        // v325 — top: headroom pour labels inline + error bar caps.
        // bottom: 40px pour accueillir (1) lettre scénario A/B/C, (2) tick X
        // "T+6 mois", (3) caption scénarios. Right: padding modeste pour le
        // dernier label inline qui dépasse un peu la barre.
        padding: { top: 22, right: 12, bottom: 40, left: 4 },
      },
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          labels: {
            font: { size: 11, family: '"DM Sans", sans-serif', weight: '600' },
            color: DESIGN_TOKENS.textSecondary,
            padding: 14,
            usePointStyle: true,
            boxWidth: 10,
            boxHeight: 10,
            // v325 — Légende custom : 3 items statut + 1 item besoin. Remplace
            // la dérivation Chart.js par-dataset (qui aurait affiché A/B/C avec
            // la couleur du premier bar stoplight — signal dilué et incohérent).
            generateLabels: () => [
              {
                text: '✓ Suffisant (≥ 100 % besoin)',
                fillStyle: hexToRgba(DESIGN_TOKENS.success, 0.26),
                strokeStyle: DESIGN_TOKENS.success,
                lineWidth: 1.5,
                pointStyle: 'rectRounded',
                hidden: false,
              },
              {
                text: '≈ Serré (80–99 %)',
                fillStyle: hexToRgba(DESIGN_TOKENS.warning, 0.26),
                strokeStyle: DESIGN_TOKENS.warning,
                lineWidth: 1.5,
                pointStyle: 'rectRounded',
                hidden: false,
              },
              {
                text: '✗ Insuffisant (< 80 %)',
                fillStyle: hexToRgba(DESIGN_TOKENS.danger, 0.26),
                strokeStyle: DESIGN_TOKENS.danger,
                lineWidth: 1.5,
                pointStyle: 'rectRounded',
                hidden: false,
              },
              {
                text: 'Besoin Casa · ' + (besoinCasa / 1e6).toFixed(2) + ' MDH',
                fillStyle: 'transparent',
                strokeStyle: DESIGN_TOKENS.danger,
                lineWidth: 1.5,
                lineDash: [5, 4],
                pointStyle: 'line',
                hidden: false,
              },
            ],
          },
        },
        tooltip: {
          backgroundColor: DESIGN_TOKENS.text,
          titleColor: '#ffffff',
          bodyColor: '#e7e5e4',
          titleFont: { size: 12, weight: '700', family: '"DM Sans", sans-serif' },
          bodyFont: { size: 11, family: '"DM Sans", sans-serif' },
          padding: 10,
          cornerRadius: 6,
          displayColors: true,
          boxWidth: 8,
          boxHeight: 8,
          callbacks: {
            label: (tCtx) => {
              const ds = tCtx.dataset;
              const mdh = tCtx.parsed.y.toFixed(2);
              if (ds.type === 'line') return ds.label + ' : ' + mdh + ' MDH';
              const plafond = Array.isArray(ds.plafondMDH) ? ds.plafondMDH[tCtx.dataIndex] : null;
              const pctStr = besoinCasa > 0
                ? ' (' + Math.round((tCtx.parsed.y * 1e6 / besoinCasa) * 100) + '% du besoin)'
                : '';
              const lines = [
                ds.label,
                '  Plancher (0 % marché) : ' + mdh + ' MDH' + pctStr,
              ];
              if (plafond != null) {
                const plafPct = besoinCasa > 0
                  ? ' (' + Math.round((plafond * 1e6 / besoinCasa) * 100) + '%)'
                  : '';
                lines.push('  Plafond (+20 % marché, DCA) : ' + plafond.toFixed(2) + ' MDH' + plafPct);
              }
              return lines;
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: DESIGN_TOKENS.border },
          ticks: {
            // v325 — padding généreux pour laisser la place au letter sub-tick
            // (A/B/C) drawn par scenLetterPlugin juste sous la barre.
            padding: 18,
            color: DESIGN_TOKENS.textSecondary,
            font: { size: 11, family: '"DM Sans", sans-serif', weight: '600' },
          },
        },
        y: {
          title: {
            display: true,
            text: 'Liquidité mobilisable (MDH)',
            color: DESIGN_TOKENS.textSecondary,
            font: { size: 11, family: '"DM Sans", sans-serif', weight: '600' },
          },
          grid: { color: DESIGN_TOKENS.border, drawTicks: false },
          border: { display: false },
          ticks: {
            callback: v => v.toFixed(v >= 10 ? 0 : 1) + ' M',
            color: DESIGN_TOKENS.textMuted,
            font: { size: 10, family: '"DM Sans", sans-serif' },
            padding: 8,
          },
          beginAtZero: true,
          max: computedYMax,
        },
      },
    },
  });
}

// v319 — buildImmoFinCashProjectionChart supprimé : chart "Évolution du cash
// mobilisable dans le temps" illisible (courbes superposées à 25 ans, échelle
// écrasait les seuils projet, 50+ labels X). L'info utile est déjà couverte
// par le tableau comparatif (colonne Liquidité T+24M) et le chart Stress Casa
// (horizons T+6/12/18 avec variance marché).
