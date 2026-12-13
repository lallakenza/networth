// ============================================================
// EXPOSURE TOOL — Actions › Allocations (« Décomposer les ETF » / « Grouper les ETF »)
// ============================================================
// DOM only. Every figure comes from engine.calculerExpositions() applied to
// state.expositionSupports: the securities held, at the site's current prices and FX, without
// cash or debt. The treemap, the overview bar, the table and the detail panel all read that one
// result, so they always agree with each other and with the securities total.

import { calculerExpositions, preparerCompositions, filtrerExpositions, lignesTreemapExposition, EXPO_AXES, FONDS_EXPOSITION } from './engine.js?v=626';
import { fmt } from './render.js?v=626';

const CLE_PREFERENCES = 'nw_expo_v1';
const ANCIEN_MODE = 'nw_actions_treemap_mode';   // pre-v626 treemap grouping, mapped once
const MAX_CASES = 40;                            // largest rows drawn one by one in the treemap
const MAX_CASES_MOBILE = 15;                     // same, on a phone (the table still lists every row)
const estMobile = () => typeof matchMedia === 'function' && matchMedia('(max-width: 800px)').matches;
const PAS_LISTE = 50;
const LISTE_INITIALE = 12;

const AXES = {
  entreprise: { bouton: 'Entreprise', colonne: 'Entreprise / actif', cherche: 'Entreprise, ticker…', autres: 'Autres entreprises', un: 'une entreprise' },
  secteur: { bouton: 'Secteur', colonne: 'Secteur', cherche: 'Secteur, ticker…', autres: 'Autres secteurs', un: 'un secteur' },
  pays: { bouton: 'Pays', colonne: 'Pays de l’entreprise', cherche: 'Pays, ticker…', autres: 'Autres pays', un: 'un pays' },
  zone: { bouton: 'Zone', colonne: 'Zone', cherche: 'Zone, ticker…', autres: 'Autres zones', un: 'une zone' },
  classe: { bouton: 'Classe d’actif', colonne: 'Classe d’actif', cherche: 'Classe, ticker…', autres: 'Autres classes', un: 'une classe d’actif' },
};
const TITULAIRES = { both: 'Couple', amine: 'Amine', nezha: 'Nezha' };

// One colour per kind of holding; the second shade marks Nezha's share in the couple view.
const COULEURS = {
  direct: ['#1e3a5f', '#4d6f99'],
  etf: ['#108378', '#3f9e94'],
  crypto: ['#6d28d9', '#8f63e0'],
  or: ['#b45309', '#d4812e'],
  liquidite: ['#d6d3d1', '#d6d3d1'],
  residuel: ['#9aa3ae', '#9aa3ae'],
};
// Amounts below 50 cents (composition rounding, e.g. weights summing to 100.00001 %) are not
// worth a legend entry; they stay in the totals and in the detail.
const SEUIL_AFFICHAGE = 0.5;
const ORDRE_NATURES = ['direct', 'etf', 'crypto', 'or', 'liquidite', 'residuel'];
const TEXTE_SOMBRE = new Set(['liquidite', 'residuel']);

let preferences = lirePreferences();
let recherche = '';
let selection = null;
let visibles = LISTE_INITIALE;
let modele = null, cacheBrut = null, cachePartiel = null, chargement = null, compositionsAbsentes = false;
let dernierEtat = null;
let delaiRecherche = null;

function lirePreferences() {
  const defaut = { decompose: false, axe: 'pays' };
  try {
    const p = JSON.parse(localStorage.getItem(CLE_PREFERENCES) || 'null');
    if (p && typeof p === 'object') return { decompose: p.decompose === true, axe: EXPO_AXES.includes(p.axe) ? p.axe : defaut.axe };
    const axe = { geo: 'pays', type: 'classe', combined: 'zone' }[localStorage.getItem(ANCIEN_MODE)];
    if (axe) return { ...defaut, axe };
  } catch (_) { /* storage unavailable: defaults */ }
  return defaut;
}
function enregistrerPreferences() {
  try { localStorage.setItem(CLE_PREFERENCES, JSON.stringify(preferences)); } catch (_) { /* optional */ }
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => {
  const v = 100 * (Number.isFinite(x) ? x : 0);
  return v.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: Math.abs(v) < 1 ? 2 : 1 }) + ' %';
};
const poidsFonds = (p) => (Number(p) || 0).toLocaleString('fr-FR', { maximumFractionDigits: Math.abs(p) < 0.1 ? 3 : 2 }) + ' %';
const dateFr = (d) => (/^\d{4}-\d{2}-\d{2}/.test(d || '') ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : '');
const pluriel = (n, un, plusieurs) => n + ' ' + (n > 1 ? plusieurs : un);
const lienSur = (url) => (/^https:\/\//.test(url || '') ? url : null);

// Le robot GitHub peut mettre à jour main avant le prochain déploiement Pages.
// Charger le cache du site d'abord, puis comparer chaque date avec la version
// publique de main. Aucune information sur les comptes ne sort du navigateur.
let prochainControle = 0;
function chargerCompositions() {
  if (chargement || Date.now()<prochainControle) return;
  const lire = (url) => fetch(url,{cache:'no-cache',credentials:'omit',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(12000)}).then(r=>r.ok?r.json():null).catch(()=>null);
  const lot = prefixe => Promise.all(['compositions_fonds.json','fonds_partiels.json'].map(f=>lire(prefixe+f)));
  const appliquer = (cache,partiels) => {
    if (!cache && !partiels && modele) return;
    if (cacheBrut?.fonds && cache?.fonds) for (const [k,f] of Object.entries(cacheBrut.fonds)) {
      if (f.dateComposition && f.dateComposition > (cache.fonds[k]?.dateComposition||'')) cache.fonds[k]=f;
    }
    for (const [k,f] of Object.entries(cachePartiel || {})) {
      if (f.date && f.date > (partiels?.[k]?.date || '')) (partiels ||= {})[k]=f;
    }
    cachePartiel = partiels;
    cacheBrut = cache;
    compositionsAbsentes = !cache && !partiels;
    try { modele = preparerCompositions(cache, partiels); } catch (e) {
      console.warn('[exposition] compositions illisibles', e);
      modele = preparerCompositions(null, null);
      compositionsAbsentes = true;
    }
    if (dernierEtat) afficherExposition(dernierEtat);
  };
  chargement = (async()=>{
    const [local,secours]=await lot('./data/');
    if (!modele) appliquer(local,secours);
    if (location.hostname !== 'lallakenza.github.io') return;
    const [distant,part]=await lot('https://raw.githubusercontent.com/lallakenza/networth/main/data/');
    const cache={...local,fonds:{...local?.fonds}}, partiels={...secours};
    let nouveau=false;
    for (const [k,meta] of Object.entries(FONDS_EXPOSITION)) {
      const f=distant?.fonds?.[k], p=part?.[k];
      if (f?.isin===meta.isin && f.type==='complete' && f.dateComposition >= (cache.fonds[k]?.dateComposition||'')
          && f.recupere > (cache.fonds[k]?.recupere||'') && Array.isArray(f.lignes) && f.lignes.length===f.controles?.lignes) {
        cache.fonds[k]=f; cache.genere=distant.genere; nouveau=true;
      }
      if (p?.isin===meta.isin && p.date >= (partiels[k]?.date||'') && p.entreprise?.length===10
          && JSON.stringify(p)!==JSON.stringify(partiels[k])) { partiels[k]=p; nouveau=true; }
    }
    if (nouveau || (prochainControle && (local || secours))) appliquer(cache,partiels);
  })().finally(()=>{
    prochainControle = Date.now()+(compositionsAbsentes?60000:3600000);
    chargement=null;
  });
}
if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange',()=>{
  if (dernierEtat && !document.hidden) chargerCompositions();
});

function lierCommandes(racine) {
  if (racine.dataset.lie) return;
  racine.dataset.lie = '1';
  const bouton = racine.querySelector('#expoBascule');
  bouton?.addEventListener('click', () => {
    preferences.decompose = !preferences.decompose;
    enregistrerPreferences();
    visibles = LISTE_INITIALE;
    afficherExposition(dernierEtat);
  });
  const axes = racine.querySelector('#expoAxes');
  if (axes && !axes.children.length) {
    for (const axe of EXPO_AXES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.axe = axe;
      b.textContent = AXES[axe].bouton;
      b.setAttribute('aria-controls', 'actionsTreemap expoListe');
      b.addEventListener('click', () => {
        if (preferences.axe === axe) return;
        preferences.axe = axe;
        enregistrerPreferences();
        visibles = LISTE_INITIALE;
        selection = null;
        afficherExposition(dernierEtat);
      });
      axes.appendChild(b);
    }
  }
  const champ = racine.querySelector('#expoRecherche');
  champ?.addEventListener('input', () => {
    clearTimeout(delaiRecherche);
    delaiRecherche = setTimeout(() => {
      recherche = champ.value;
      visibles = LISTE_INITIALE;
      afficherExposition(dernierEtat);
    }, 120);
  });
  // Re-place the detail panel when the layout switches between desktop and mobile.
  if (typeof matchMedia === 'function') {
    const mq = matchMedia('(max-width: 800px)');
    const surChangement = () => { if (dernierEtat) afficherExposition(dernierEtat); };
    if (mq.addEventListener) mq.addEventListener('change', surChangement);
  }
}

/**
 * Entry point, called by charts.buildActionsTreemap(state) on every refresh (owner toggle,
 * currency, live prices) and by the controls of the tool itself.
 */
export function afficherExposition(state) {
  if (!state) return;
  dernierEtat = state;
  const racine = document.getElementById('expoOutil');
  if (!racine || !Array.isArray(state.expositionSupports)) return;
  lierCommandes(racine);
  chargerCompositions();

  const proprietaire = (typeof window !== 'undefined' && window._activeOwner) || 'both';
  const enAttente = preferences.decompose && !modele;
  const decompose = preferences.decompose && !!modele;
  const res = calculerExpositions(state.expositionSupports, modele, { proprietaire, axe: preferences.axe, decompose });
  const classeDe = new Map(state.expositionSupports.map((s) => [s.base, s.classe]));
  const nature = (c) => {
    const k = classeDe.get(c.base);
    if (k === 'crypto' || k === 'or') return k;
    if (c.type === 'residuel' || c.type === 'liquidite') return c.type;
    return c.type === 'via' || c.type === 'support' ? 'etf' : 'direct';
  };
  const couleur = (c) => (COULEURS[nature(c)] || COULEURS.direct)[proprietaire === 'both' && c.proprietaire === 'Nezha' ? 1 : 0];
  const ctx = { res, proprietaire, decompose, enAttente, nature, couleur };

  majCommandes(racine, ctx);
  const correspondances = filtrerExpositions(res.lignes, recherche);
  const lignesListe = correspondances;
  const cles = new Set(correspondances.map((l) => l.cle));
  if (!selection || !res.lignes.some((l) => l.cle === selection) || (recherche && !cles.has(selection))) {
    selection = (correspondances.find((l) => !l.special || l.special === 'fonds' || l.special === 'crypto' || l.special === 'or') || correspondances[0] || {}).cle || null;
  }
  rendreApercu(racine, ctx);
  const lignesT = lignesTreemapExposition(res, estMobile() ? MAX_CASES_MOBILE : MAX_CASES);
  dessinerTreemap(lignesT, ctx, recherche ? cles : null);
  rendreListe(racine, lignesListe, ctx, lignesT);
  rendreFonds(racine, ctx);
  rendreSources(racine, state, ctx);
}

function majCommandes(racine, { res, proprietaire, decompose, enAttente }) {
  const bouton = racine.querySelector('#expoBascule');
  if (bouton) {
    bouton.textContent = preferences.decompose ? 'Grouper les ETF' : 'Décomposer les ETF';
    bouton.setAttribute('aria-pressed', String(preferences.decompose));
  }
  const etat = racine.querySelector('#expoEtat');
  if (etat) {
    let texte;
    if (enAttente) texte = 'ETF décomposés · chargement des compositions…';
    else if (!decompose) texte = 'ETF groupés · un bloc par fonds, tel que détenu';
    else if (compositionsAbsentes) texte = 'Compositions indisponibles · les ETF restent non ventilés';
    else {
      const couverture = res.totalEtf > 0 ? 1 - res.nonVentile / res.totalEtf : 1;
      texte = 'ETF décomposés · ' + pct(couverture) + ' de leur valeur ventilée par ' + AXES[preferences.axe].bouton.toLowerCase();
    }
    etat.textContent = texte;
  }
  racine.querySelectorAll('#expoAxes button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.axe === preferences.axe)));
  const champ = racine.querySelector('#expoRecherche');
  if (champ) {
    champ.placeholder = AXES[preferences.axe].cherche;
    champ.setAttribute('aria-label', 'Rechercher ' + AXES[preferences.axe].un + ', un ticker ou un ETF');
    if (champ.value !== recherche && document.activeElement !== champ) champ.value = recherche;
  }
  const perimetre = racine.querySelector('#expoPerimetre');
  if (perimetre) {
    perimetre.textContent = TITULAIRES[proprietaire] + ' · ' + fmt(res.total) + ' de titres, dont ' + fmt(res.totalEtf)
      + ' en ETF actions · hors cash, marge et dettes';
  }
}

function sommesParNature(contributions, nature) {
  const s = new Map();
  for (const c of contributions) {
    if (!(c.valeur > 0)) continue;
    const k = nature(c);
    s.set(k, (s.get(k) || 0) + c.valeur);
  }
  return s;
}

function rendreApercu(racine, { res, nature, decompose, proprietaire }) {
  const toutes = res.lignes.flatMap((l) => l.contributions);
  const sommes = sommesParNature(toutes, nature);
  const total = [...sommes.values()].reduce((n, v) => n + v, 0) || 1;
  const apercu = racine.querySelector('#expoApercu');
  if (apercu) {
    apercu.innerHTML = ORDRE_NATURES.filter((k) => sommes.get(k) >= SEUIL_AFFICHAGE)
      .map((k) => '<i style="width:' + (100 * sommes.get(k) / total).toFixed(3) + '%;background:' + COULEURS[k][0] + '"></i>').join('');
    apercu.setAttribute('aria-label', ORDRE_NATURES.filter((k) => sommes.get(k) >= SEUIL_AFFICHAGE)
      .map((k) => libelleNature(k, decompose) + ' ' + pct(sommes.get(k) / total)).join(', '));
  }
  const legende = racine.querySelector('#expoLegende');
  if (legende) {
    legende.innerHTML = ORDRE_NATURES.filter((k) => sommes.get(k) >= SEUIL_AFFICHAGE).map((k) => '<span><i class="expo-pastille" style="background:'
      + COULEURS[k][0] + '"></i>' + esc(libelleNature(k, decompose)) + ' <b>' + esc(fmt(sommes.get(k))) + '</b></span>').join('')
      + (proprietaire === 'both' ? '<span class="expo-legende-note">Teinte claire : part de Nezha</span>' : '');
  }
}

function libelleNature(k, decompose) {
  return {
    direct: 'Actions en direct', etf: decompose ? 'Via les ETF' : 'ETF actions (fonds entiers)', crypto: 'Crypto (Bitcoin, Ether)',
    or: 'Or', liquidite: 'Liquidités et dérivés des ETF', residuel: 'Non ventilé (ETF)',
  }[k] || k;
}

function libelleContribution(c, avecTitulaire) {
  const qui = avecTitulaire ? ' · ' + c.proprietaire : '';
  if (c.type === 'via') return 'via ' + c.base + qui;
  if (c.type === 'residuel') return c.base + ' non ventilé' + qui;
  if (c.type === 'liquidite') return c.base + ' liquidités' + qui;
  return c.base + qui;
}

function libelleLigne(l) {
  return l.special === 'autres' ? AXES[preferences.axe].autres + ' (' + l.nb + ')' : l.libelle;
}

function dessinerTreemap(lignesT, ctx, correspondances) {
  const canvas = document.getElementById('actionsTreemap');
  if (!canvas || typeof Chart === 'undefined') return;
  const ancien = Chart.getChart(canvas);
  if (ancien) ancien.destroy();
  const { res, proprietaire, nature, couleur, decompose } = ctx;
  const avecTitulaire = proprietaire === 'both';
  const noeuds = new Map();
  const arbre = [];
  lignesT.forEach((l, i) => {
    noeuds.set('r' + i, { ligne: l });
    l.contributions.forEach((c, j) => {
      if (!(c.valeur > 0)) return;   // a treemap cannot draw a negative or empty part
      const cle = 'r' + i + '-' + j;
      noeuds.set(cle, { ligne: l, c });
      arbre.push({ r: 'r' + i, f: cle, v: c.valeur });
    });
  });
  const description = document.getElementById('actionsTreemapDescription');
  if (description) {
    const nbCases = lignesT.filter((l) => l.total > 0).length;
    const autres = lignesT.find((l) => l.special === 'autres');
    description.textContent = 'Une case par ' + AXES[preferences.axe].bouton.toLowerCase().replace('classe d’actif', 'classe d’actif')
      + ', subdivisée par support (titre direct ou ETF) et par titulaire. '
      + (decompose ? 'Les ETF sont répartis selon leur dernière composition publiée ; leur solde non détaillé reste « Non ventilé ». '
        : 'Chaque ETF reste un bloc entier. ')
      + pluriel(nbCases, 'case', 'cases') + (autres ? ', dont « ' + AXES[preferences.axe].autres + ' » pour les ' + autres.nb + ' plus petites (toutes dans le tableau)' : '') + '.';
  }
  canvas.setAttribute('aria-label', 'Treemap des titres par ' + AXES[preferences.axe].bouton.toLowerCase() + ' : '
    + res.lignes.filter((l) => l.total > 0).slice(0, 6).map((l) => l.libelle + ' ' + pct(l.total / (res.total || 1))).join(', '));
  if (!arbre.length) return;

  const noeudDe = (raw) => noeuds.get(raw && raw._data && raw._data.label);
  const estFeuille = (raw) => !!(noeudDe(raw) || {}).c;
  const graphe = new Chart(canvas, {
    type: 'treemap',
    data: { datasets: [{
      tree: arbre, key: 'v', groups: ['r', 'f'], spacing: 1, borderWidth: 1,
      borderColor: (c) => {
        const n = noeudDe(c.raw);
        return n && !n.c && n.ligne.cle === selection ? '#1c1917' : '#ffffff';
      },
      backgroundColor: (c) => {
        if (c.type !== 'data') return 'transparent';
        const n = noeudDe(c.raw);
        if (!n) return '#e7e5e4';
        const attenue = correspondances && !(correspondances.has(n.ligne.cle) || (n.ligne.special === 'autres'
          && n.ligne.contributions.length && [...correspondances].some((k) => !lignesT.some((l) => l.cle === k))));
        if (!n.c) return n.ligne.cle === selection ? '#fef3c7' : '#f5f5f4';
        return couleur(n.c) + (attenue ? '38' : '');
      },
      captions: {
        display: true, align: 'left', padding: 3, color: '#1c1917', font: { size: 11, weight: '600' },
        formatter: (c) => { const n = noeudDe(c.raw); return n ? libelleLigne(n.ligne) + ' · ' + fmt(n.ligne.total, true) : ''; },
      },
      labels: {
        display: true, align: 'center', position: 'middle', overflow: 'hidden', padding: 2,
        color: (c) => { const n = noeudDe(c.raw); return n && n.c && TEXTE_SOMBRE.has(nature(n.c)) ? '#1c1917' : '#ffffff'; },
        font: (c) => {
          const aire = (c.raw?.w || 0) * (c.raw?.h || 0);
          return aire > 6000 ? [{ size: 12, weight: 'bold' }, { size: 10 }] : [{ size: 10, weight: 'bold' }];
        },
        formatter: (c) => {
          const n = noeudDe(c.raw);
          if (!n || !n.c) return '';
          const w = c.raw.w || 0, h = c.raw.h || 0;
          if (w * h < 1100 || w < 34 || h < 16) return '';
          const lib = libelleContribution(n.c, avecTitulaire && w > 90);
          const court = w < 90 && lib.length > 8 ? lib.slice(0, 7) + '…' : lib;
          return w * h > 6000 && h > 34 ? [court, fmt(n.c.valeur, true)] : court;
        },
      },
    }] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      onHover: (e, el) => { if (e?.native?.target) e.native.target.style.cursor = el.length ? 'pointer' : 'default'; },
      onClick: (e, el) => {
        if (!el.length) return;
        const raw = graphe.data.datasets[0].data[el[el.length - 1].index];
        const n = noeudDe(raw);
        if (!n) return;
        selection = n.ligne.cle;
        const racine = document.getElementById('expoOutil');
        if (n.ligne.special === 'autres') visibles = Math.max(visibles, lignesT.length + PAS_LISTE);
        rendreListe(racine, filtrerExpositions(res.lignes, recherche), ctx, lignesT);
        graphe.update('none');
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: 'rgba(15,23,42,0.95)', padding: 12, cornerRadius: 8, displayColors: false,
          titleFont: { size: 13, weight: 'bold' }, bodyFont: { size: 12 },
          callbacks: {
            title: (items) => {
              const it = items.find((i) => estFeuille(i.raw)) || items[0];
              const n = it && noeudDe(it.raw);
              return n ? libelleLigne(n.ligne) : '';
            },
            label: () => null,
            beforeBody: (items) => {
              const it = items.find((i) => estFeuille(i.raw)) || items[0];
              const n = it && noeudDe(it.raw);
              if (!n) return [];
              const l = n.ligne;
              const lignes = [fmt(l.total) + ' · ' + pct(l.total / (res.total || 1)) + ' des titres'];
              if (l.direct > 0 && l.via > 0) lignes.push('Direct ' + fmt(l.direct) + ' · via ETF ' + fmt(l.via));
              if (n.c) {
                lignes.push('');
                lignes.push(phraseContribution(n.c) + ' : ' + fmt(n.c.valeur) + ' (' + pct(n.c.valeur / (l.total || 1)) + ' de la case)');
                const s = sousTitreContribution(n.c);
                if (s) lignes.push(s);
              } else {
                lignes.push(pluriel(l.contributions.length, 'contribution', 'contributions') + ' — cliquer pour le détail');
              }
              return lignes;
            },
          },
        },
      },
    },
  });
}

function phraseContribution(c) {
  if (c.type === 'via') return 'Via ' + c.base;
  if (c.type === 'residuel') return c.base + ' · non ventilé';
  if (c.type === 'liquidite') return c.base + ' · liquidités et dérivés';
  if (c.type === 'support') return c.base + ' · fonds entier';
  return c.base + ' · en direct';
}

function sousTitreContribution(c) {
  const parts = [c.proprietaire + ' · ' + c.compte];
  const f = FONDS_EXPOSITION[c.base];
  if (c.type === 'via' || c.type === 'liquidite') parts.push(poidsFonds(c.poids) + ' du fonds');
  if (c.type === 'residuel') parts.push(poidsFonds(c.poids) + ' du fonds sans détail publié');
  if (c.type === 'support' && f) parts.push(f.nom);
  if (c.date && c.type !== 'direct' && c.type !== 'support') parts.push('composition au ' + dateFr(c.date));
  return parts.join(' · ');
}

function resumeLigne(l, nature) {
  const directs = l.contributions.filter((c) => c.type === 'direct' && nature(c) !== 'crypto').length;
  const supports = l.contributions.filter((c) => c.type === 'support').length;
  const via = new Set(l.contributions.filter((c) => c.type === 'via').map((c) => c.base)).size;
  const crypto = l.contributions.filter((c) => nature(c) === 'crypto').length;
  const morceaux = [];
  if (directs) morceaux.push(pluriel(directs, 'ligne directe', 'lignes directes'));
  if (supports) morceaux.push(pluriel(supports, 'ligne d’ETF', 'lignes d’ETF'));
  if (crypto) morceaux.push(pluriel(crypto, 'ETF crypto', 'ETF crypto'));
  if (via) morceaux.push('via ' + pluriel(via, 'ETF', 'ETF'));
  if (l.special === 'nonVentile') return 'solde des ETF sans détail publié';
  if (l.special === 'liquidites') return 'trésorerie et dérivés des fonds';
  return morceaux.join(' · ');
}

function rendreListe(racine, lignes, ctx, lignesT) {
  const liste = racine?.querySelector('#expoListe');
  const detail = racine?.querySelector('#expoDetail');
  if (!liste || !detail) return;
  const { res, nature } = ctx;
  const speciales = lignes.filter((l) => l.special === 'nonVentile' || l.special === 'liquidites');
  const ordinaires = lignes.filter((l) => !speciales.includes(l));
  const autres = lignesT.find((l) => l.special === 'autres');
  const montrees = [...ordinaires.slice(0, visibles), ...speciales];
  let choisie = montrees.find((l) => l.cle === selection) || (selection === 'autres' ? autres : null) || ordinaires.find((l) => l.cle === selection);
  if (choisie && !montrees.includes(choisie) && choisie !== autres) montrees.splice(Math.min(visibles, ordinaires.length), 0, choisie);
  const max = Math.max(1, ...res.lignes.map((l) => l.total));
  const mobile = estMobile();

  liste.innerHTML = '<div class="expo-entete" aria-hidden="true"><span>' + esc(AXES[preferences.axe].colonne) + '</span><span>Répartition</span><span>Valeur</span><span>Poids</span></div>';
  if (!montrees.length) {
    liste.insertAdjacentHTML('beforeend', '<p class="expo-vide">Aucun résultat pour « ' + esc(recherche)
      + ' ». Essayez un nom, un ticker (NVDA, VWCE) ou ' + esc(AXES[preferences.axe].un) + '.</p>');
  }
  for (const l of montrees) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'expo-ligne';
    b.dataset.cle = l.cle;
    b.setAttribute('aria-pressed', String(l === choisie));
    b.setAttribute('aria-controls', 'expoDetail');
    const sommes = sommesParNature(l.contributions, nature);
    b.innerHTML = '<span class="expo-nom"><b></b><small></small></span><span class="expo-piste" aria-hidden="true">'
      + ORDRE_NATURES.filter((k) => sommes.get(k) > 0).map((k) => '<i style="width:' + (100 * sommes.get(k) / max).toFixed(3) + '%;background:' + COULEURS[k][0] + '"></i>').join('')
      + '</span><span class="expo-valeur">' + esc(fmt(l.total)) + '</span><strong class="expo-poids">' + esc(pct(l.total / (res.total || 1))) + '</strong>';
    b.querySelector('b').textContent = l.libelle;
    b.querySelector('small').textContent = resumeLigne(l, nature);
    b.addEventListener('click', () => {
      selection = l.cle;
      rendreListe(racine, lignes, ctx, lignesT);
      const g = Chart.getChart(document.getElementById('actionsTreemap'));
      if (g) g.update('none');
      racine.querySelector('.expo-ligne[aria-pressed="true"]')?.focus({ preventScroll: true });
    });
    liste.appendChild(b);
    if (mobile && l === choisie) liste.appendChild(detail);
  }
  const reste = ordinaires.length - Math.min(visibles, ordinaires.length);
  if (reste > 0 || visibles > LISTE_INITIALE) {
    const plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'expo-plus';
    plus.textContent = reste > 0 ? 'Afficher ' + Math.min(PAS_LISTE, reste) + ' de plus (' + reste + ' restantes sur ' + ordinaires.length + ')' : 'Réduire la liste';
    plus.addEventListener('click', () => {
      visibles = reste > 0 ? visibles + PAS_LISTE : LISTE_INITIALE;
      rendreListe(racine, lignes, ctx, lignesT);
    });
    liste.appendChild(plus);
  }
  if (!mobile) racine.querySelector('.expo-tableau')?.appendChild(detail);
  rendreDetail(detail, choisie, ctx);
}

function rendreDetail(detail, l, { res, nature, couleur }) {
  if (!l) { detail.innerHTML = ''; return; }
  const fonds = new Set(l.contributions.filter((c) => c.type === 'via').map((c) => c.base));
  const resume = [pct(l.total / (res.total || 1)) + ' des titres'];
  if (l.direct > 0 && (l.via > 0 || l.nonVentile > 0)) resume.push(fmt(l.direct) + ' en direct');
  if (l.via > 0) resume.push(fmt(l.via) + ' via ' + pluriel(fonds.size, 'ETF', 'ETF'));
  detail.innerHTML = '<h4></h4><div class="expo-detail-total">' + esc(fmt(l.total)) + '</div><p>' + esc(resume.join(' · ')) + '</p>'
    + '<ul class="expo-parts">' + l.contributions.filter((c) => Math.abs(c.valeur) >= 0.005).map((c) => '<li><span><i class="expo-pastille" style="background:'
      + couleur(c) + '"></i><span><b class="expo-part-nom">' + esc(phraseContribution(c)) + '</b><small>' + esc(sousTitreContribution(c)) + '</small></span></span><span class="expo-part-val"><b>'
      + esc(fmt(c.valeur)) + '</b><small>' + esc(pct(c.valeur / (l.total || 1))) + '</small></span></li>').join('') + '</ul>';
  detail.querySelector('h4').textContent = libelleLigne(l);
  if (l.special === 'nonVentile') detail.insertAdjacentHTML('beforeend', '<p class="expo-note">Part des ETF que la source ne détaille pas sur cet axe. Elle n’est jamais répartie au prorata : la ventilation publiée seule est utilisée.</p>');
  if (l.special === 'liquidites') detail.insertAdjacentHTML('beforeend', '<p class="expo-note">Trésorerie, contrats à terme, change à terme et swaps détenus par les fonds eux-mêmes (pas votre cash).</p>');
}

function rendreFonds(racine, { res, decompose }) {
  const zone = racine.querySelector('#expoFonds');
  if (!zone) return;
  if (!res.fonds.length) { zone.innerHTML = ''; return; }
  const nvParFonds = new Map();
  for (const l of res.lignes) for (const c of l.contributions) if (c.type === 'residuel') nvParFonds.set(c.base, (nvParFonds.get(c.base) || 0) + c.valeur);
  zone.innerHTML = '<span class="expo-fonds-titre">Compositions</span>' + res.fonds.map((f) => {
    const m = modele && modele.fonds ? modele.fonds[f.base] : null;
    const etat = !m ? 'chargement…' : m.type === 'complete' ? 'complète au ' + dateFr(m.date)
      : m.type === 'partielle' ? 'partielle au ' + dateFr(m.date) : 'non publiée';
    const couverture = decompose && f.valeur > 0 ? ' · ' + pct(1 - (nvParFonds.get(f.base) || 0) / f.valeur) + ' ventilé' : '';
    return '<span class="expo-fonds-puce' + (m && m.type !== 'complete' ? ' expo-fonds-partiel' : '') + '"><b>' + esc(f.base) + '</b> ' + esc(fmt(f.valeur, true)) + ' · ' + esc(etat + couverture) + '</span>';
  }).join('');
}

function rendreSources(racine, state, { proprietaire }) {
  const zone = racine.querySelector('#expoSources');
  if (!zone) return;
  const details = zone.closest('details');
  if (details && !details.dataset.lie) {
    details.dataset.lie = '1';
    details.addEventListener('toggle', () => { if (details.open && dernierEtat) rendreSources(racine, dernierEtat, { proprietaire: window._activeOwner || 'both' }); });
  }
  if (details && !details.open) return;   // the per-axis coverage table is computed on demand
  const lignesFonds = Object.entries(FONDS_EXPOSITION).map(([base, meta]) => {
    const m = modele && modele.fonds ? modele.fonds[base] : null;
    const lien = m && lienSur(m.source);
    const quoi = !m ? 'chargement…' : m.type === 'complete'
      ? 'Composition complète de l’émetteur (' + esc(m.emetteur || meta.emetteur) + ') au ' + dateFr(m.date) + ', ' + (m.nbLignes || 0).toLocaleString('fr-FR') + ' lignes'
      : m.type === 'partielle' ? 'Ventilation partielle publique (justETF) au ' + dateFr(m.date) + ' : dix premières lignes, pays et secteurs. ' + esc(meta.emetteur) + ' ne publie pas de fichier de composition en accès direct.'
        : 'Aucune composition disponible : le fonds reste entièrement non ventilé.';
    return '<li><b>' + esc(base) + '</b> · ' + esc(meta.nom) + ' (' + esc(meta.isin) + ') — ' + quoi + (lien ? ' — <a href="' + esc(lien) + '" target="_blank" rel="noopener noreferrer">source</a>' : '') + '</li>';
  }).join('');
  let tableau = '';
  if (modele) {
    const axes = ['entreprise', 'secteur', 'pays', 'zone'];
    const couverture = axes.map((axe) => {
      const r = calculerExpositions(state.expositionSupports, modele, { proprietaire, axe, decompose: true });
      const nv = new Map();
      for (const l of r.lignes) for (const c of l.contributions) if (c.type === 'residuel') nv.set(c.base, (nv.get(c.base) || 0) + c.valeur);
      return { axe, nv, fonds: new Map(r.fonds.map((f) => [f.base, f.valeur])) };
    });
    const bases = [...new Set(couverture.flatMap((c) => [...c.fonds.keys()]))];
    if (bases.length) {
      tableau = '<table class="expo-couverture"><caption>Part de chaque ETF détenu ventilée, par axe (' + esc(TITULAIRES[proprietaire]) + ')</caption><thead><tr><th scope="col">ETF</th>'
        + axes.map((a) => '<th scope="col">' + esc(AXES[a].bouton) + '</th>').join('') + '</tr></thead><tbody>'
        + bases.map((b) => '<tr><th scope="row">' + esc(b) + '</th>' + couverture.map((c) => {
          const v = c.fonds.get(b) || 0;
          return '<td>' + (v > 0 ? esc(pct(1 - (c.nv.get(b) || 0) / v)) : '—') + '</td>';
        }).join('') + '</tr>').join('') + '</tbody></table>';
    }
  }
  const genere = cacheBrut && cacheBrut.genere ? ' Fichier de compositions régénéré le ' + dateFr(cacheBrut.genere) + '.' : '';
  zone.innerHTML = '<ul class="expo-sources-fonds">' + lignesFonds + '</ul>' + tableau
    + '<p><b>Périmètre.</b> Titres détenus par les deux titulaires (IBKR, plan Accenture, SGTM), aux cours et taux de change affichés par le site. Le cash, la marge et les dettes sont exclus. La somme des cases est égale, au centime, à la valeur des titres ; aucun prix, PRU, NAV ni résultat n’est modifié.</p>'
    + '<p><b>Décomposition.</b> Valeur de chaque ligne d’ETF × poids de chaque titre dans la dernière composition publiée. Les compositions sont datées : entre deux publications, les poids réels dérivent avec les cours.' + esc(genere) + '</p>'
    + '<p><b>Non ventilé.</b> Part d’un ETF que la source ne détaille pas (ventilation partielle, arrondis). Elle n’est jamais répartie au prorata.</p>'
    + '<p><b>Entreprises.</b> Une même société est reconnue par ISIN, puis par nom et pays (Alphabet A et C réunies), puis par ticker et pays. Deux homonymes de pays différents restent séparés.</p>'
    + '<p><b>Pays, zones, secteurs.</b> Les sociétés du portefeuille direct gardent le même pays et secteur dans les compositions détaillées. Pour les autres, on utilise le pays et le secteur du gérant. Les répartitions agrégées des fonds partiels suivent leur source. Bitcoin et Ether sont isolés : sans pays, sans zone et hors secteurs.</p>';
}
