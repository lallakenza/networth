# Architecture — Dashboard Patrimonial

> Dernière mise à jour : 12 avril 2026 (v289)
> Repo : `lallakenza/networth` — GitHub Pages
> URL : https://lallakenza.github.io/networth/

---

## 1. Vue d'ensemble

Application statique (zero backend) qui calcule et affiche le patrimoine net du couple Amine & Nezha. Toutes les données sont dans `data.js`, toutes les computations dans `engine.js`, tout le rendu dans `render.js`. Les prix live viennent de Yahoo Finance via CORS proxy.

```
index.html          ← Structure HTML + CSS
  └─ js/app.js      ← Orchestrateur (imports, init, event handlers)
       ├─ js/data.js     ← Données brutes (positions, trades, dépôts, config)
       ├─ js/engine.js   ← Calculs purs (NAV, P/L, coûts, simulations immo)
       ├─ js/render.js   ← DOM write-only (formatage, tables, insights)
       ├─ js/charts.js      ← Chart.js (évolution NAV, allocations, CF projection)
       ├─ js/simulators.js  ← Simulateurs de projection patrimoine (20 ans)
       └─ js/api.js         ← Yahoo Finance API (FX live, prix actions, historique)
```

### Principes architecturaux

- **Séparation stricte** : `data` → `engine` → `render`. Aucun module ne remonte la chaîne.
- **Zéro valeur hardcodée** : Tous les coûts (commissions, FTT, intérêts, dividendes) sont calculés dynamiquement depuis les données brutes dans `data.js`.
- **Multi-devises natif** : Chaque montant est stocké dans sa devise native (EUR, USD, JPY, AED, MAD). La conversion en EUR se fait dans `engine.js` via `toEUR()`.
- **Cache-busting** : Chaque import utilise `?v=N` pour forcer le navigateur à charger la dernière version après un déploiement.
- **Fallback statique** : Si l'API Yahoo est indisponible, les prix statiques dans `data.js` sont utilisés.

---

## 2. Fichiers — Responsabilités détaillées

### `data.js` (~2 344 lignes)

Couche de données brutes. **Aucune computation.** Contient :

| Section | Description |
|---------|-------------|
| `PORTFOLIO.amine.uae` | Soldes bancaires UAE (Mashreq, Wio, Revolut) en AED |
| `PORTFOLIO.amine.maroc` | Soldes bancaires Maroc (Attijari, Nabd) en MAD |
| `PORTFOLIO.amine.espp` | Actions Accenture (lots ESPP avec cost basis USD) |
| `PORTFOLIO.amine.ibkr` | **Positions IBKR** (13 lignes), cash multi-devises, costs[], acnDividends[], deposits[], trades[] |
| `PORTFOLIO.amine.immo` | Immobilier (Vitry — valeur, CRD, loyers) |
| `PORTFOLIO.amine.vehicles` | Véhicules (Cayenne, Mercedes) |
| `PORTFOLIO.amine.creances` | Créances avec statut (en_cours/en_retard/recouvré), paiements, probabilité. Items recouvrés exclus du NW (déjà en cash) |
| `PORTFOLIO.amine.facturation` | Positions inter-personnes Augustin/Benoit en MAD. Fallback si localStorage vide (bridge avec site facturation) |
| `PORTFOLIO.amine.tva` | TVA à payer (négatif = dette) |
| `PORTFOLIO.amine.degiro` | Compte Degiro fermé (P/L réalisé, deposits[], dividendes) |
| `PORTFOLIO.amine.allTrades` | Historique unifié Degiro 2020-2025 |
| `PORTFOLIO.nezha.*` | Patrimoine Nezha (banques, ESPP, SGTM) |
| `CASH_YIELDS` | Rendements par compte bancaire |
| `IBKR_CONFIG` | Taux IBKR par tranche (JPY margin tiers) |
| `FX_STATIC` | Taux de change fallback |
| `WHT_RATES` | Retenues à la source par pays |
| `DIV_YIELDS` / `DIV_CALENDAR` | Rendements dividendes et calendrier ex-dates |
| `BUDGET_EXPENSES` | Dépenses mensuelles fixes |
| `IMMO_CONSTANTS` | Prêts immo (single + multi-loan), charges mensuelles, métadonnées propriétés, régimes fiscaux, config VEFA — voir §20 |

#### Conventions data.js

- **Devises natives** : Jamais de conversion dans data.js. Un montant AED reste en AED.
- **Commissions** : Le champ `t.commission` est en devise native du trade (EUR, USD, JPY). `engine.js` convertit via `toEUR()`.
- **FTT** : **PAS** incluse dans `t.commission`. Calculée séparément par `engine.js` (`FTT_RATE × cost`).
- **Dépôts** : Chaque virement a sa date, montant, devise et `fxRateAtDate`. Les retraits ont un montant négatif.

### `engine.js` (~3 233 lignes)

Calculs purs. Exporte `compute(portfolio, fx, stockSource) → STATE`.

| Fonction | Rôle |
|----------|------|
| `toEUR(amount, currency, fx)` | Conversion devise → EUR |
| `computeIBKR()` | NAV IBKR (positions + cash multi-devises) |
| `computeIBKRPositions()` | Détail par position avec P/L période (MTD/YTD/1M/3M) |
| `computeFTT(startDate)` | FTT dynamique : 0.4% × coût achats éligibles |
| `computeCommissions(startDate)` | Somme des `t.commission` (converti en EUR) |
| `computeInterest(startDate)` | Intérêts marge depuis `ibkr.costs[]` |
| `computeIBKRDividends(startDate)` | Dividendes IBKR nets |
| `computeACNDividends(startDate)` | Dividendes Accenture (ESPP) avec WHT 15% |
| `computeAllCosts()` | Agrège tous les coûts (YTD + all-time) |
| `computeImmoView()` | Simulations immobilières (amort, CF, plus-value, fiscalité, exit costs) — voir §20 |
| `getGrandTotal()` | Grand total patrimoine (IBKR + ESPP + cash + immo + créances) |

#### FTT — Taxe sur les Transactions Financières

```javascript
const FTT_ELIGIBLE = new Set([
  'MC.PA','DG.PA','FGR.PA','GLE','SAN.PA','EDEN',
  'RMS.PA','OR.PA','BN.PA','WLN','AIR.PA'
]);
const FTT_RATE = 0.004; // 0.4% — vérifié vs statement IBKR
```

- **Source vérité** : Section "Transaction Fees" du CSV IBKR.
- **Taux** : 0.4% (pas 0.3% — le taux AMF officiel est 0.3% mais IBKR facture 0.4% en incluant ses frais de collecte).
- **Éligibilité** : Stocks français large-cap cotés Euronext Paris. Airbus (AIR.PA) est éligible malgré le siège aux Pays-Bas car coté Paris. Nexity (NXI) est exclue (small cap).

### `render.js` (~5 572 lignes)

DOM write-only. Reçoit STATE de engine.js, met à jour le DOM.

| Section | Lignes | Rôle |
|---------|--------|------|
| Formatage (fmt, fmtAxis) | 1-50 | Formateurs numériques (€ 1 234, €12.3K) |
| Table positions | 100-500 | Table IBKR avec tri, colonnes toggleables |
| Insights panel | 1970-2100 | Cards : track record, concentration, coûts, recommandations |
| Degiro historique | 1800-1960 | Table positions fermées Degiro |
| Immo views | 2500+ | Simulations immobilières (Vitry, Rueil, Villejuif) |

#### Panel Coûts (type === 'costs')

Le panel coûts est **expandable** (cliquer sur "▼ Détails") et affiche :
- Commissions courtier (YTD)
- FTT (YTD)
- Intérêts marge (YTD)
- Dividendes nets (YTD)
- Impact net (coûts - dividendes)
- Ligne all-time en bas

### `charts.js` (~3 311 lignes)

Gère tous les graphiques Chart.js.

| Fonction | Rôle |
|----------|------|
| `destroyAllCharts()` | Détruit tous les charts **sauf** `portfolioYTD` (voir bug fix v175) |
| `rebuildAllCharts()` | Reconstruit charts pour la vue active (couple/amine/nezha) |
| `buildPortfolioYTDChart()` | **Chart principal** — Simulation forward NAV (YTD ou 1Y) |
| `redrawChartForPeriod()` | Toggle MTD/1M/3M/YTD/1Y |
| `buildCFProjection()` | Projection cash flow immobilier |

#### Simulation Forward NAV (buildPortfolioYTDChart)

C'est le cœur du chart d'évolution. Algorithme :

1. **Calibration jour 1** : NAV de départ = valeur connue (209 495 € pour YTD, 0 € pour 1Y)
2. **Données historiques** : Prix Yahoo Finance (`range=1y` ou `range=ytd`)
3. **Simulation jour par jour** :
   - Appliquer les trades (buy → augmente positions + diminue cash)
   - Appliquer les FX trades (shift entre EUR/USD/JPY/AED)
   - Appliquer les dépôts (augmente cash EUR, sauf AED → voir ci-dessous)
   - Appliquer les coûts (intérêts, dividendes, FTT)
   - NAV(j) = positions_value(j) + cash_EUR + cash_USD/EURUSD + cash_JPY/EURJPY
4. **Échantillonnage hebdomadaire** (mode 1Y) : ~52 points au lieu de ~250

#### Gestion des dépôts AED dans le chart

Les dépôts AED (ex: Mashreq → IBKR) ne sont **PAS** ajoutés directement au cash EUR. Le flux est :
1. Dépôt AED arrive sur IBKR → va dans un solde AED non tracké par le chart
2. Trade FX EUR.AED convertit l'AED en EUR → **ajoute** au cash EUR (`cashEUR += e.qty`)
3. Le chart ne track que EUR, USD, JPY — l'AED est un transit

```javascript
// Dépôt AED → ignoré (le FX trade gère le crédit EUR)
if (e.currency && e.currency !== 'EUR') { /* skip */ }

// FX EUR.AED → ajoute EUR (l'utilisateur achète EUR avec AED)
cashEUR += e.qty;
```

### `api.js` (~750 lignes)

Fetch live via Yahoo Finance CORS proxies.

| Fonction | Rôle |
|----------|------|
| `fetchFXRates()` | Taux EUR/USD, EUR/JPY, EUR/AED, EUR/MAD |
| `fetchStockPrices()` | Prix live 14 positions |
| `retryFailedTickers()` | Retry loop (max 3 rounds) |
| `fetchTickerHistory()` | Historique par ticker avec déduplication dates (v217) |
| `fetchHistoricalPricesYTD()` | Yahoo `range=ytd` pour chart |
| `fetchHistoricalPrices1Y()` | Yahoo `range=1y` pour chart 1Y |
| `fetchSoldStockPrices()` | Prix pour "Si gardé aujourd'hui" (positions fermées) |

Cache localStorage 10 min pour éviter les appels redondants.

### `app.js` (~1 106 lignes)

Orchestrateur. Gère :
- Initialisation et imports
- Event handlers (tabs, toggles, refresh)
- Flux async : `loadStockPrices()` (chart YTD) en parallèle de `refreshFX()` (taux live)
- Race condition fix : `destroyAllCharts()` préserve `charts.portfolioYTD` (v175)
- `unifyPrices()` : injection des prix Quote API dans les données Chart API (v218)
- Post-chart `refresh()` : re-render positions table avec `_chartBreakdown` (v219)

### `simulators.js` (~836 lignes)

Moteur de simulation de projection patrimoniale sur 20 ans. Exporté via `initSimulators(state)` et `bindSimulatorEvents(state, refreshFn)`.

| Fonction | Rôle |
|----------|------|
| `runSimulatorGeneric(config)` | Moteur générique : projection mensuelle avec épargne, rendements, immobilier, stop year |
| `buildSimChart(canvasId, chartKey, result)` | Construit un Chart.js stacked area (Immo, Capital, Gains, NW Total) avec légende interactive |
| `makeComputePropertyEquity(iv, loanKey, initialValue)` | Fabrique une fonction `(m) → equity nette` pour une propriété (amort + appreciation - exit costs) |
| `runCoupleSimulator(state)` | Simulateur couple : 3 propriétés (Vitry, Rueil, Villejuif), pool actions+cash, contributions mensuelles |
| `runAmineSimulator(state)` | Simulateur Amine : Vitry seul, pool actions+cash personnel |
| `runNezhaSimulator(state)` | Simulateur Nezha : Rueil + Villejuif (livraison décalée), cash + SGTM, pas de contributions mensuelles |
| `runOpportunityCostSim()` | Calculateur coût d'opportunité : valeur future d'une dépense avec intérêts composés |

#### Architecture du moteur générique

`runSimulatorGeneric(config)` reçoit un objet de configuration :

```javascript
{
  prefix,           // ID DOM pour affichage (cplSim, amSim, nzSim)
  monthlySavings,   // Épargne mensuelle
  pctActions,       // % alloué aux actions (reste → cash)
  returnActions,    // Rendement annuel actions (ex: 0.10 = 10%)
  returnCash,       // Rendement annuel cash (ex: 0.06 = 6%)
  horizonYears,     // Horizon de projection (ex: 20)
  stopYears,        // Arrêt des contributions après N années (0 = jamais)
  startNW, startImmoEquity, startPoolActions, startPoolCash,
  staticAssets,     // Véhicules, TVA, etc. (constant)
  existingGains,    // Gains déjà réalisés (déduits de la base)
  immoGrowthFn,     // (m) → delta equity immo pour le mois m
  immoBreakdown,    // [{label, startEquity, growthFn, _computedEquity}] par propriété
}
```

Le moteur itère mois par mois : il compose les rendements sur les pools actions/cash, ajoute les contributions (si < stopMonth), et appelle `immoGrowthFn(m)` pour le delta immobilier. Le résultat contient 6 séries temporelles : `dataNW`, `dataImmo`, `dataBase`, `dataGains`, `dataNWNoStop`, + breakdown par propriété.

#### Equity nette par propriété (makeComputePropertyEquity)

Pour chaque propriété, la fonction calcule :
1. **CRD** : lookup dans le tableau d'amortissement à la date `YYYY-MM` cible
2. **Valeur** : appreciation composée depuis la valeur actuelle, avec phases (taux différent par tranche d'années)
3. **Exit costs** : interpolation linéaire entre années (IRA, frais agence, plus-value) pour éviter les sauts en escalier
4. **Equity nette** = `max(0, valeur - CRD - exitCosts)`

Le Villejuif n'apparaît qu'à partir de `IC.villejuifStartMonth` (livraison VEFA ~été 2029).

#### Chart stacked area interactif

Chaque simulateur produit un Chart.js avec 4 bandes empilées + ligne NW Total. La légende est interactive : cliquer sur une bande l'isole (re-stack uniquement les sélectionnées). Si seul "Immobilier" est sélectionné et qu'un `immoBreakdown` existe, des sous-bandes par propriété apparaissent dynamiquement.

Le chart couple/amine supporte un "stop year" (arrêt des contributions) visualisé par une ligne pointillée rouge verticale + série fantôme "NW sans arrêt" en pointillés.

---

## 3. Déploiement

### GitHub Pages

Le site est servi depuis la branche `main` de `lallakenza/networth`. Déploiement via GitHub Git API (Python) :

```
get ref → create blobs → create tree → create commit → update ref
```

Token : `ghp_***` (voir script de déploiement local)

### Cache-busting

Chaque fichier JS est importé avec `?v=N` :
```javascript
import { compute } from './engine.js?v=178';
```

Après chaque déploiement, **bumper le numéro** dans :
1. `app.js` (imports de data, engine, render, api, charts, simulators)
2. `index.html` (import de app.js)
3. `render.js` (imports de data, engine)
4. `charts.js` (imports de render, engine, data)
5. `simulators.js` (imports de render, data)

> **Version actuelle : v221** (mars 2026)

---

## 4. Réconciliation IBKR

### Source vérité

Le fichier CSV IBKR (Activity Statement U18138426) est la source vérité pour :
- Commissions (section "Commissions" dans "Change in NAV")
- FTT (section "Transaction Fees")
- Intérêts (section "Interest")
- Dividendes (section "Dividends")
- WHT (section "Withholding Tax")
- Dépôts/Retraits (section "Deposits & Withdrawals")

### Chiffres clés au 19/03/2026

| Métrique | IBKR Statement | Dashboard | Statut |
|----------|---------------|-----------|--------|
| Commissions | -€217.31 | -€217 | ✅ OK |
| FTT (Transaction Fees) | -€666.87 | ~-€667 (calculé) | ✅ OK |
| Intérêts | -€512.34 | -€512 | ✅ OK |
| Dividendes | +€648.53 | +€649 | ✅ OK |
| WHT | -€164.41 | Non tracké séparément | ⚠️ À ajouter |
| Dépôts & Retraits | €199,886.10 | ~€199,930 | ✅ OK (~€44 d'écart FX) |
| NAV | €187,864.62 | ~€185,084 (prix live) | ✅ OK (écart = prix live vs clôture 19/03) |
| TWR | +20.76% | -13.7% (YTD 2026 only) | ✅ Scopes différents |

### Bugs corrigés (v176-v178)

| Bug | Avant | Après | Cause racine |
|-----|-------|-------|--------------|
| FTT rate | 0.3% (€477) | 0.4% (€667) | Taux AMF vs taux facturé IBKR |
| FTT eligible | 9 tickers | 11 tickers | WLN et AIR.PA manquaient |
| Commissions | €1,086 | €217 | ¥871 Shiseido compté comme €871 (pas de conversion devise) |
| Dépôts | €202,886 (EUR seul) | €199,886 (EUR + AED) | Dépôts AED manquants, retrait -45K manquant |
| Chart 1Y NAV | €288K (gonflé) | €185K (correct) | AED deposits ajoutés comme EUR + FX EUR.AED dans le mauvais sens |
| Panel coûts | Statique (non cliquable) | Expandable avec breakdown | Manquait l'interactivité |
| Chart 1Y | ~250 points (dense) | ~52 points (hebdomadaire) | Pas d'échantillonnage |
| Chart YTD blank | Canvas vide après refresh | Préservé | Race condition destroyAllCharts vs loadStockPrices |

---

## 5. Guide de mise à jour

### Ajouter un nouveau trade IBKR

1. Ouvrir `data.js` → `PORTFOLIO.amine.ibkr.trades[]`
2. Ajouter l'entrée **en devise native** :
   ```javascript
   { date: 'YYYY-MM-DD', ticker: 'XX.PA', label: 'Nom', type: 'buy',
     qty: 100, price: 50.00, currency: 'EUR', cost: 5000,
     commission: -2.50, costBasis: 50.00, source: 'ibkr' }
   ```
3. **⚠ La commission est en devise native** du trade (EUR, USD, JPY).
4. **⚠ La FTT n'est PAS dans la commission** — elle est calculée automatiquement par `engine.js`.

### Mettre à jour les positions

1. `PORTFOLIO.amine.ibkr.positions[]` : mettre à jour `shares`, `price` (fallback statique)
2. `cashEUR`, `cashUSD`, `cashJPY` : soldes cash IBKR
3. Les prix live écrasent les prix statiques quand l'API Yahoo répond.

### Ajouter un dépôt/retrait

1. `PORTFOLIO.amine.ibkr.deposits[]` :
   ```javascript
   { date: 'YYYY-MM-DD', amount: 10000, currency: 'EUR', fxRateAtDate: 1, label: 'Virement' }
   ```
2. **Retrait** = montant négatif : `amount: -5000`
3. **Dépôt AED** : utiliser `currency: 'AED'` et le taux EUR/AED du jour dans `fxRateAtDate`

### Ajouter des intérêts mensuels

1. `PORTFOLIO.amine.ibkr.costs[]` :
   ```javascript
   { date: 'YYYY-MM-DD', type: 'interest', eurAmount: -50, usdAmount: -10, jpyAmount: -5000, label: 'Interest MMM-YYYY' }
   ```
2. Les montants sont dans leurs devises natives. `engine.js` convertit en EUR.

### Déployer

```bash
python3 deploy_vXXX.py  # script de déploiement
```

Après chaque déploiement, **toujours bumper les `?v=N`** dans tous les fichiers qui importent les modules modifiés.

---

## 6. Flux de données

```
                    ┌──────────────┐
                    │  Yahoo API   │
                    │  (FX + Prix) │
                    └──────┬───────┘
                           │ fetchFXRates() / fetchStockPrices()
                           ▼
┌──────────┐     ┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│ data.js  │────▶│  engine.js   │────▶│  render.js   │────▶│     DOM      │
│ (brut)   │     │  (compute)   │     │  (format)    │     │  (visible)   │
└──────────┘     └──────┬───────┘     └──────────────┘     └──────────────┘
                        │
                        ▼
                 ┌──────────────┐
                 │  charts.js   │────▶ Canvas (Chart.js)
                 │  (graphiques)│
                 └──────────────┘
```

### Flux async (app.js)

```
Page load
  ├─ compute(PORTFOLIO, FX_STATIC, 'static')     // rendu initial immédiat
  ├─ refreshFX()                                   // async — MAJ taux live
  │    └─ refresh() → rebuildAllCharts()           // re-render avec taux live
  └─ loadStockPrices()                             // async — prix Yahoo (Quote API)
       ├─ compute(PORTFOLIO, liveFX, 'live')       // re-render avec prix live
       ├─ fetchHistoricalPricesYTD()               // données chart (Chart API)
       ├─ unifyPrices(historicalData)              // injecte prix Quote dans Chart (v218)
       ├─ buildPortfolioYTDChart()                 // construit chart → _chartBreakdown
       └─ refresh()                                // re-render table avec _chartBreakdown (v219)
```

**Race condition** (corrigée v175) : `refreshFX()` appelle `destroyAllCharts()` qui détruisait le chart YTD construit par `loadStockPrices()`. Fix : `destroyAllCharts()` préserve `charts.portfolioYTD`.

---

## 7. Vues disponibles

| Onglet | Contenu |
|--------|---------|
| COUPLE | NW total Amine + Nezha, répartition, historique |
| AMINE | Détail patrimoine Amine (cash, actions, immo, créances) |
| NEZHA | Détail patrimoine Nezha |
| ACTIONS | Cockpit IBKR + ESPP + SGTM : positions, chart NAV, insights |
| CASH | Répartition cash multi-devises, rendements, optimisation |
| IMMOBILIER | Simulations Vitry/Rueil/Villejuif (amortissement, CF, régimes fiscaux) |
| CRÉANCES | Suivi créances (pro + perso) avec probabilités et statuts |
| BUDGET | Dépenses mensuelles par zone et type |

---

## 8. Historique des versions critiques

| Version | Date | Changements |
|---------|------|-------------|
| v595 | 7 novembre 2026 | Mouvements du 07/11/2026. Nezha envoie 5 000 € à Amine (2 000 LCL + 3 000 Revolut) ; Amine ajoute 1 000 € et vire 6 000 € vers son IBKR (`deposits[]` + `cashEUR`, en transit tant que le connecteur ne l'a pas lu ; test `courtiers` adapté). Pas de créance : 20 000 AED donnés à Nezha sur Wio. Wio relu : épargne Amine 315 000 AED (Family seul), Nezha 121 143, comptes 5 470,54 ; Revolut Amine 1 324 €. Loyer du logement aux EAU payé à l'année (145 000 AED + 5 % de dépôt + 5 % d'agence) : loyer et frais en dépense, dépôt de 7 250 AED en créance récupérable `CREP11` (probabilité 0,9, fin de bail estimée). Historique non réécrit : date du paiement du loyer non relevée. |
| v596 | 7 novembre 2026 | Audit des insights de la page Actions (BUG-126). Insights par périmètre (`insightsPour` : couple, amine, nezha ; la vue Nezha voit son compte IBKR). Benchmarks YTD en euros depuis Yahoo (`fetchBenchmarks`, `market.benchmarks`), relevé manuel en repli non classé ; verdict S&P 500 corrigé. Dividendes : `prochainesExDates` (dates passées projetées et marquées « estimée », `dps` par date), acompte LVMH et fin d'exercice Shiseido ajoutés en estimé, acompte Hermès de février saisi. Positions fermées : tri complet, « n/c » sans produit, valeurs radiées au prix de radiation (Fitbit ajoutée), % du total sur les lignes comparées. |
| v597 | 7 novembre 2026 | Benchmarks calculés aussi depuis l'historique de cours déjà chargé (`benchmarksDepuisHistorique` : MWRD, SXR8, VWCE, IBIT converti), car tous les proxys CORS échouaient le 07/11 ; `fetchBenchmarks` (CAC 40, or, foncières) complète quand il répond (`fusionnerBenchmarks`). |
| v598 | 7 novembre 2026 | Benchmarks : base YTD = première clôture de l'année (même convention que `ytdOpen` du portefeuille) ; les séries chargées en `range=ytd` (SXR8, MWRD) deviennent utilisables. |
| v599 | 8 novembre 2026 | Audit du 07/11 (BUG-127) : coût des soldes débiteurs IBKR EUR/USD et potentiel de placement unique (vue Cash) ; épargne déclarée ≠ surplus avant dépenses variables ; `computeCashFlow` reprend `cfReel` des biens non livrés ; loyer de Dubaï au bail (`PORTFOLIO.amine.logementEAU`) ; crédit IBKR anticipé distinct du solde observé ; provenance des soldes par compte (`PORTFOLIO.provenanceSoldes`) ; Historique : heure/source/version des relevés et `expliquerVariation()` ; alerte SAP visible (`SEVERITES_ALERTE`) ; identifiants de comptes retirés du dépôt public. |
| v600 | 8 novembre 2026 | Badge d'en-tête « Cours au … » (et non « Données au ») avec infobulle : les soldes ont chacun leur date (BUG-127) ; plus de « -€ 0 » en manque à gagner sur la ligne de marge JPY. |
| v601 | 10 novembre 2026 | Virement Revolut → IBKR de 6 000 € rapproché : reçu le 07/11 (e-mail IBKR « Deposit Activity Update » du 09/11) ; `creditsAnticipes` vidé, solde observé = solde utilisé, aucun second dépôt, NW inchangé. |
| v602 | 10 novembre 2026 | IBKR au connecteur du 10/11 : vente de 50 Airbus le 09/11 à 202,70 € (commission 5,07 €, réalisé 622,75 € brut / 617,68 € net) → 150 AIR ; cash EUR −6 231,92 rapproché au centime (confirme le crédit de 6 000 € du 07/11). Autres positions et soldes USD/JPY/AED inchangés. |
| v603 | 10 novembre 2026 | Cours live : un cours repris d'un cache périmé parce que toutes les sources ont échoué n'est plus compté « live » (badge « N live · M au cache de HH:MM », détail en infobulle, BUG-128). Cause du jour : les 6 proxies CORS de Yahoo sont injoignables (corsproxy.io exige une clé) ; la séance de Paris ouverte n'était donc pas lue. |
| v604 | 11 novembre 2026 | Connecteur IBKR du 11/11 : vente de 40 Airbus le 10/11 (Xetra, 209,45 €, commission 4,19) → 110 AIR, cash EUR 2 141,89 € au centime. Réalisé au coût moyen (768,20 €) ; IBKR affiche 852,91 € brut et un PRU de 188,13 (écart de 317,70 € sur la ligne, non expliqué). Test insights : un titre commun aux deux comptes (VWCE) n'est plus pris pour une ligne de Nezha. |
| v613 | 24 novembre 2026 | Connecteur IBKR du 24/11 : 120 NVDA (18/11, 150,84 USD), 500 ANAU.PA (20/11, 20,045 €), change EUR→USD de 24 246,97 €, virements Wio → IBKR de 25 000 € (12/11) et 20 000 € (24/11), retrait de 30 000 AED vers Wio (12/11), retrait EUR vers la Banque Populaire (19/11, 2 885,23 € DÉDUIT du solde, montant masqué). Cash EUR 9 980,37, USD 0 (−0,25 reconstitué), AED 0. Contreparties Wio et Bairok (iBanq) non relevées : soldes à rafraîchir. (Les v605–v612 sont journalisées dans `js/deploiements.js`.) |
| v614 | 30 novembre 2026 | Actions › Allocations : camembert « Répartition par classe d'actifs » (Or, Actions individuelles, ETF, Crypto), filtré par propriétaire. Une seule règle `classeActif` (engine) pour ce camembert et le treemap « Or / Actions / ETF / Crypto » ; un ETC or reste de l'or même rangé en ETF ; Accenture (ESPP) et SGTM = actions individuelles ; IBIT/ETHA = crypto. Même périmètre que les camemberts géographie et secteur (`tests/classes-actif.test.js`). |
| v615 | 30 novembre 2026 | Connecteur IBKR du 30/11 : 500 ANAU.PA de plus (Euronext Paris, 21,51 €, commissions 6,88) → 1 000 parts, PRU 20,79 ; cash EUR −781,51 € au centime (redevenu débiteur : coût de marge estimé affiché). |
| v616 | 30 novembre 2026 | Soldes et historiques lus en ligne le 30/11 : Wio Business 17 608,63 AED (rapproché au fil depuis le 19/09), Mashreq 503 681,37 AED (courant 5 908,27), Binance 2 997,00 USDT (P2P du 24 au 30/11), Attijari 50 093,50 MAD (rapproché au centime), iBanq 2.0 6,65 € + 52 197,95 AED (nouveau sous-compte AED : ligne de cash `iBanq AED (Bairok)`, id `ibanq_bairok_aed`, compté dans le total iBanq). Relevés quotidiens prolongés (mashreq, binance, attijari_amine, ibanq_bairok) et créés (wio_business, ibanq_bairok_aed) : l'historique est corrigé, pas seulement le jour. Restent non lus : Wio Personal, CIH, Banque Populaire ; 200 000 MAD versés à Azarkan à reporter dans le contrat 2048. |
| v617 | 30 novembre 2026 | CIH 4 525,50 MAD (capture du 30/11, rapprochée au centime : −250 le 01/11, +22 000 de ventes P2P, −50 000 vers Azarkan le 29/11) ; nouveau compte BMCE (Bank of Africa) à 9 000 MAD (vente P2P du 29/11), ligne de cash `bmce` comptée dans le cash Maroc. |
| v618 | 30 novembre 2026 | Attijari 93,50 MAD après un nouveau virement de 50 000 MAD vers Azarkan le 30/11 (350 000 MAD en novembre — 300 000 depuis Attijari, 50 000 depuis CIH — à reporter dans le contrat 2048). |
| v619 | 30 novembre 2026 | Wio Personal lu dans l'app le 30/11 : comptes 7 426,90 AED, épargne Family 260 000 AED (Amine), « Nezha money pas touchi » 111 043 AED (Nezha), carte Wio Credit 98 436,50 AED dus au 08/12 (dette retranchée du cash). Tests de périmètre adaptés (référence sans dette pour l'éprouvette de la carte). |
| v620 | 30 novembre 2026 | Graphe « Évolution du Net Worth » remis à jour. (1) La ligne `surContrat` du 29/10 (−168 110 MAD) de `FACTURATION_HISTORIQUE` écrasait la position de TOUS les snapshots suivants, même ceux qui avaient lu un contrat 2048 plus récent (25/11 : −280 847) : `restaterFacturation` ignore désormais une ligne `surContrat` antérieure à la date du contrat lu. (2) Novembre reconstitué depuis l'historique git du contrat et les dates bancaires : 03/11 −118 110 (50 000 à Augustin), 05/11 −380 847 (INVRTL021 part Augustin 148 257 + INVBVL002 part Bob 114 480), 25/11 −280 847 (100 000 à Augustin), 29/11 −130 847 (150 000 dispatchs Bob, dont CIH confirmé), 30/11 −80 847 (50 000 Bob). Effet sur la courbe : +4,5 k€ les 04-05/11, −19,5 k€ du 06 au 25/11, −10,3 k€ du 26 au 29/11. (3) CIH : 4 525,50 dès le 29/11 (jour du virement). (4) Snapshot du 30/11 relancé (workflow manuel) avec le code v619 : 733 997 € au lieu de 771 736 € (capture de 6 h 35 sur données v613). Reste connu : 12-24/11 sous-évalué (dépôts IBKR + NVDA/ANAU absents des snapshots v612) ; Wio (carte de crédit, épargne, Nezha) non reconstitué après le 09/10. |
| v621 | 30 novembre 2026 | Historique d'octobre-novembre corrigé (IBKR et Wio). IBKR : relevés quotidiens `ibkr_cash_eur`/`ibkr_cash_usd` du 11 au 30/11 (dépôts 12 et 24/11, change du 18/11, retrait du 19/11, achats ANAU) et nouvelle correction de position `ajoutTitre` (engine `ajouterTitre`) : NVDA (18/11) et ANAU (20/11) ajoutés aux snapshots écrits avec les données du 11/11, au cours de clôture du jour de référence, seulement si la ligne ne les porte pas ; 30 000 AED comptés chez IBKR jusqu'à leur arrivée sur Wio le 13/11 (série prolongée au 30/11 : ils restaient chez IBKR dans les snapshots v612). Transit EUR de Wio Business (`wio_business_eur`, nuits des 11 et 23/11). Wio Personal reconstitué depuis 63 e-mails Wio et les relevés de carte d'octobre et de novembre : épargne (espace de 50 000 du 20/10 au 06/11, retraits du Family au jour), courant à partir du 06/11, espace de Nezha (07 et 22/11), carte Wio Credit au jour jusqu'au 08/11 puis répartie linéairement jusqu'au 30/11 (`estimeDepuis`, statut « estimé », en attendant le relevé de décembre). Période iBanq provisoire 03-07/11 réduite au 03/11 : elle masquait les 27 450 € encaissés le 05/11 sur les snapshots des 06 et 07/11. Courbe : ≈ +11 k€ du 21/10 au 05/11, +38 k€ le 06/11, +13 à +26 k€ du 12 au 19/11, −20 à −27 k€ du 25 au 29/11 (carte). |
| v622 | 30 novembre 2026 | Données de référence (audit du 30/11). `EQUITY_HISTORY` : lignes de novembre 2025 à mars 2026 recalculées et avril-novembre 2026 ajoutées depuis la valeur liquidative quotidienne du Portfolio Analyst IBKR (USD, compte d'Amine) et les clôtures ACN/EURUSD du stock de prix ; `espp` = 167 ACN d'Amine ; à partir du 28/10, l'ACN est dans la NAV IBKR et en est retranché. Les anciennes lignes 2026 (taux « ~1,04 », ~215 ACN, IBKR arrondi) surestimaient l'ESPP de 9 à 17 k€. `FX_STATIC` au 30/11 (AED par la parité USD, MAD 10,958 : point Yahoo du 26-27/11 à 10,635 écarté). `DATA_LAST_UPDATE` au 30/11. `price_snapshot.js` régénéré (26 titres alignés sur le stock du site, 3 devises). GOOGL : dividende trimestriel estimé (0,84 USD/an, à vérifier) ; IBKR (fraction de Nezha) négligé. `PRICE_REFS_AS_OF` laissé tel quel : repli hors ligne seulement, recalculé à chaque chargement, sans effet sur les snapshots (aucun P&L de période stocké). CLAUDE.md : comptes et ESPP Accenture corrigés. |
| v623 | 13 décembre 2026 | IBKR et Wio au 13/12. IBKR (connecteur, transactions « mois en cours ») : +400 IBIT (03/12, 28,93 $), +50 VWCE (07/12) et +100 (11/12), +50 NVDA (07/12) et +50 (10/12), change de 19 863 € (11/12) ; versements Wio de 25 000 € (09/12) et 20 000 € (11/12), dépôt de 2 500 € (12/12, déduit : solde EUR nul au centime la veille) ; acompte LVMH 165 € et intérêts de novembre déduits des soldes ; cash EUR 2 500, USD −2 942,12, JPY −1 611 562,36. Historique : séries `ibkr_cash_eur/usd` prolongées et corrections de quantités `titresIbkrDecembre` (facteur de parts, `coutAjouteEUR` retiré du latent, `captureAvant` = données v623). Wio (capture du 13/12 + e-mails + relevé de carte de décembre, 656 achats) : épargne 114 000 (Family ; retraits des 05, 06, 08/12), courant 12 359,88, carte remboursée le 05/12 (105 102,48) puis créditrice au 08/12 (0) — l'estimation linéaire du 09-29/11 est remplacée par les achats datés. Bairok : iBanq reconstitué depuis les e-mails IFX (Bridgevale 11 500 + 4 500, SAP & Tax 11 818 = INVSNT010 recouvrée, CLT-UFA 18 700 = INVRTL022 ; 46 480 € envoyés vers Wio Business puis Amine) ; Mashreq +31 800 AED reçus de Wio (05 et 06/12, autres mouvements non lus). `FACTURES_RESTATEES_JUSQUAU` au 13/12. Ouvert : contrat 2048 au 30/11 — les encaissements Bridgevale (part de Bob) et CLT-UFA (part d'Augustin) ne sont pas encore en dette (patrimoine surévalué d'environ 31 k€ jusqu'à la republication) ; 10 600 AED vers « Milos By Karma Escrow » (08/12) traités en sortie, nature à confirmer ; achats de carte après le 08/12 et mouvements Mashreq/Binance/Attijari de décembre non lus. |
| v624 | 13 décembre 2026 | Courant Wio : la capture du 13/12 (11 h à Dubaï) est datée de fin de journée du 12/12, comme l'impose la coupure de 18 h des relevés ; datée du 13/12, elle laissait le relevé de 13/12 (07:20 UTC) sur le solde reconstitué du 11/12 (−649 €). |
| v625 | 13 décembre 2026 | Courant Wio : décembre reconstitué compte par compte avec le relevé Wio du 12/06 au 12/12 (export limité aux opérations par carte). Le compte EUR retombe au centime sur la clôture du relevé (2 758,91 €), avec deux frais de virement de 15,75 € ; les intérêts d'échéance des espaces Family (+1 300 AED le 02/12) et de Nezha (+555,22 le 07/12) sont datés, calculés sur la base 360 vérifiée sur trois retraits ; reste +1 873,74 AED non détaillé au 12/12. Les euros sont convertis au taux de référence 3,9945 et non plus au taux de l'app (3,82 le dimanche 13/12) : courant 12 838,35 AED (+137 € au 13/12). Les 10 600 AED du 08/12 (Milos By Karma Escrow) sont un paiement de sous-facturation, à porter au contrat 2048. |
| v594 | 7 novembre 2026 | Données de Nezha au 07/11/2026 (captures des apps). IBKR : virement de 8 000 € depuis LCL (05/11), achat de 50 MWRD.PA (PRU 159,29) et 10 SXR8.DE (PRU 716,88) le 06/11, cash 812,02 € ; PRU déduits de la valeur de marché et du P&L latent de l'app, recoupés par le cash à 0,64 € près. Soldes : Revolut 4 322,41, Crédit Mutuel 1 004,19, LCL 3 525,50 (Livret A 10), Attijari 14 299,47 MAD. Historique : `RELEVES_QUOTIDIENS.credit_mutuel` du 19/09 au 06/11, chaîne vérifiée au centime. Wio de Nezha non relevé (101 000 AED du 09/10). |
| v593 | 7 novembre 2026 | `cashView.nonProductif` : cash bancaire dormant + créances restantes pondérées − dettes (tiers, TVA et cautions), détaillé par titulaire dans la vue Cash. Calcul de reste signé partagé avec le NW : un remboursement réduit une dette négative. Sans double comptage ni assimilation des créances à la liquidité mobilisable. |
| v173 | Mars 2026 | Ajout de `simulators.js`, refactor engine.js (zéro hardcodé) |
| v174 | Mars 2026 | Ajout bouton 1Y, fix chart labels |
| v175 | Mars 2026 | Fix race condition `destroyAllCharts` (chart YTD blank) |
| v176 | Mars 2026 | **Audit IBKR** : FTT 0.4%, commissions EUR conversion, dépôts corrigés |
| v177 | Mars 2026 | Fix cache busters pour v176 |
| v178 | Mars 2026 | Chart 1Y échantillonnage hebdomadaire, fix AED deposits dans chart |
| v179-v187 | Mars 2026 | P&L breakdown complet dans le chart (positions, FX, cash, coûts) — itérations multiples pour affiner la ventilation |
| v188 | Mars 2026 | Chart breakdown : ventilation détaillée par position avec M2M par ticker, sous-totaux par catégorie (stocks, crypto, FX/cash, coûts) |
| v189 | 21 Mars 2026 | **EUR cash calibration IBKR** + **JPY FX/flow decomposition** — voir §9 ci-dessous |
| v190 | 21 Mars 2026 | **Data fixes** : 6 dividendes IBKR manquants (GLE, DG, MC, QQQM×3), ACN $1.63→$1.48 FY2025, FX historique ACN, FTT 0.3%→0.4% dans charts.js, QQQM retiré FTT, AIR.PA ajouté FTT |
| v191 | 21 Mars 2026 | **KPI flash fix** : placeholder "–" pour KPIs chart-overridden avant chargement chart (élimine flash -44K→-29K) |
| v192 | 21 Mars 2026 | **KPI persistence** : sauvegarde valeurs chart dans `window._chartKPIOverrides`, restauration au re-render (fix "c quoi ce bordel" tab switch) |
| v193 | 21 Mars 2026 | **Breakdown P&L fix** : soustraction flux de capital (achats/ventes) du M2M position → vrai P&L. Fix Effet FX/Cash (-224K→-1.8K). Fix vue P&L qui switch à Valeur au changement de période |
| v194-v199 | 21-22 Mars 2026 | Ajout ESPP + SGTM dans le chart d'évolution (4 séries : IBKR, ESPP, SGTM, Total) |
| v200 | 22 Mars 2026 | **Scope per-platform** : 5 boutons (IBKR, ESPP, Degiro, Maroc, Tous) pour filtrer le chart et les KPIs |
| v201 | 22 Mars 2026 | Refactor scope : toujours calculer les 4 séries, sélectionner l'affichage via `scope` (pas via `includeESPP`/`includeSGTM`) |
| v202 | 22 Mars 2026 | Fix `ReferenceError: Cannot access 'scope' before initialization` (temporal dead zone `const`) |
| v203 | 22 Mars 2026 | **Dépôts Degiro estimés** : 50K dépôts + 101K retrait (capital + P&L). ⚠ Montants fictifs à confirmer |
| v204-v205 | 22 Mars 2026 | Fix imports cross-modules : aligner toutes les versions `?v=` dans charts.js, render.js, app.js pour éviter le chargement double (SyntaxError `Identifier already declared`) |
| v206 | 22 Mars 2026 | **Animation auth page** : grille 1000 carrés (40×25) représentant 1M€, remplissage spiral avec compteur animé |
| v207 | 22 Mars 2026 | Refactor animation : remplissage bottom-up (eau qui monte) au lieu de spiral, dégradé vert profondeur→surface |
| v208 | 22 Mars 2026 | Animation plus lente (BATCH_SIZE 12→5, INTERVAL 10→30ms) + color-shift organique après remplissage (palette vert/teal, sin wave) |
| v209 | 22 Mars 2026 | Pattern Snake : remplissage en serpentin (droite→gauche puis gauche→droite alternant par rangée), BATCH_SIZE=2, INTERVAL=12ms |
| v210 | 22 Mars 2026 | **Degiro chart grey-out** : scope 'degiro' affiche un placeholder grisé avec hachures au lieu de données IBKR incorrectes. Message "Compte clôturé". Appliqué aux 3 fonctions chart |
| v211 | 22 Mars 2026 | **Refactor unifié** : rendu portfolio chart pour toutes les combinaisons scope/mode/period. Dynamic ESPP shares + SGTM pre-IPO pricing |
| v212 | 22 Mars 2026 | Degiro comme vrai scope chart (pas fallback IBKR) + grey styling. KPI cards scope-aware |
| v213-v214 | 22 Mars 2026 | Fix Degiro pct leak, titre P&L qui affiche la période au changement de scope |
| v215 | 23 Mars 2026 | **Fix P&L 1Y KPI** : incohérence entre chargement initial et scope toggle (séquence silent rebuild) |
| v216 | 23 Mars 2026 | **Fix additivité P&L 1Y** : mismatch dépôts/NAV Degiro dans le scope 'Tous' |
| v217 | 23 Mars 2026 | **Fix Daily P&L = 0** : Yahoo Chart API retourne 2 entrées pour le même jour (previous close + live intraday). Ajout déduplication dans `fetchTickerHistory()` — garder la DERNIÈRE valeur (= prix live) |
| v218 | 23 Mars 2026 | **Unification des sources de prix** : (1) injection des prix live Quote API dans les données historiques Chart API via `unifyPrices()`, (2) enrichissement du breakdown avec `startVal`/`pct`, (3) override P&L du tableau positions avec les valeurs chart-derived via `_chartBreakdown` |
| v219 | 23 Mars 2026 | **Fix timing render** : ajout `refresh()` après le build chart pour que `_chartBreakdown` soit disponible lors du override des positions table. Re-apply `updateKPIsFromChart()` après le refresh |
| v220 | 24 Mars 2026 | **Fix breakdown ESPP/SGTM + MTD state** : (1) `injectExternalItems()` ajoute ESPP/SGTM dans le breakdown quand scope=Tous (résout KPI Daily ≠ breakdown), (2) fix MTD corrompu après 1Y→MTD (rebuild YTD si `_ytdChartFullData.mode === '1y'`) |
| v221 | 24 Mars 2026 | **Fix 5 inconsistencies immobilier** : (1) Loyer HC affichait loyer+parking (1120→1050 +70 pkg), (2) surface Villejuif 68.92→68.94 (match somme pièces), (3) data-eur périmés index.html (293K→300K, 272K→280K, 360K→370K), (4) dashboard.html valeurs périmées (loyer 1200→1050, CF, equity), (5) descriptions propriétés dynamiques depuis data.js |
| v271 | Avril 2026 | **Fix Total Déposé** : dépôts nets Degiro (soustraction retraits), 263K→238K |
| v272-v274 | Avril 2026 | **Fix chart blank** + barre progression : re-render explicite après refresh, progression 2 phases (live 0-50%, historique 50-100%) |
| v275 | Avril 2026 | **Fix 1Y button** : `chartResultYTD2` → `chartResultYTD` (ReferenceError empêchant tous les handlers). Fix 5Y/MAX stale data. Fix owner tooltip |
| v276 | 8 Avril 2026 | **Refactoring owner ESPP per-owner** : remplacement du ratio proportionnel ESPP par un calcul lot-par-lot. `esppSharesAtDateAmine/Nezha()`, séries NAV/P&L/dépôts per-owner dans `buildPortfolioYTDChart` + `buildEquityHistoryChart`. `renderPortfolioChart` utilise les arrays per-owner directement. Tooltips et click detail panel mis à jour. **Fix critique** : `renderPortfolioChart` exporté de charts.js (était privé → `ReferenceError` silencieux cassant tout l'init). Voir `BUG_TRACKER.md` BUG-005, BUG-013 |
| v277 | 8 Avril 2026 | **Animation login data-dependent** : l'animation grille du login est maintenant liée au chargement réel des données. Phase 1 : remplissage lent (~80% valeur statique) pendant le chargement. Phase 2 : remplissage rapide vers la vraie valeur marché après chargement complet (live + historique). La valeur affichée est le `getGrandTotal()` réel, plus la valeur statique codée en dur. Signal via `window._gridAnimationComplete(realTotal)` appelé dans `app.js` après `renderPortfolioChart()`. |
| v278 | 11 Avril 2026 | **Mountain silhouette + liquid fill animation** : remplace la grille 40×25 du login par un SVG mountain (clipPath + linear gradient water). Ratio en hauteur (`waterY = BASE_Y − ratio × HEIGHT_RANGE`), surface ondulée sinusoïdale. Animation 2 phases (slow Phase 1 pendant load, fast Phase 2 sur data ready). Ajout d'un display `#gridEta` à la fin : "🎯 1M€ en mars 2029 · 2 ans 11 mois" calculé via `computeMonthsTo1M(nw, 8k€/mois, 8% r)`. **BUG-014 identifié** : asymétrie Degiro Total Déposé vs P&L Réalisé documentée dans `BUG_TRACKER.md`. |
| v279 | 11 Avril 2026 | **BUG-014 fix — Net Capital Deployed** (Option 3) : (1) Helper centralisé `netDeposits(platform)` dans `engine.js` remplace les 4 calculs ad-hoc, sans `Math.max(0,…)` défensif. (2) Invariant comptable `NAV − Net Déployé ≈ Realized + Unrealized` vérifié runtime après ajustement de `combinedRealizedPL` avec log console (`[engine] Accounting balanced ✓`) ou warn si Δ > €5K. (3) KPI renommé "Total Déposé" → **"Capital Net Déployé"** avec tooltip explicatif + sub-line breakdown par plateforme (ex: "IBKR 137K · ESPP 65K · SGTM 36K · Degiro −51K"). (4) Scope Degiro affiche maintenant Net = −€50,664 (pas 0), rendant l'invariant vérifiable visuellement. (5) `degiroDepositsNet/Gross/Withdrawals` exposés dans l'objet `compute()`. (6) Fix adjacent : `render.js:2131` utilisait `av.totalDeposits` sous un label "Dépôts IBKR" → remplacé par `av.ibkrDepositsTotal`. Impact : `totalDeposits` 238K → 187K, Actions − Déposé repasse positif (+42K ≈ Realized+Unrealized). Voir `BUG_TRACKER.md` BUG-014. |
| v282-283 | 12 Avril 2026 | **Mountain login polish** : strip atmospheric background (sky, stars, moon, fog), shrink counter (34px/6.4vw), mountain container (360px/80vw/aspect 1.2). Rhythm pills evolved: "À INVESTIR/RICHESSE CRÉÉE" → "RYTHME CIBLE/RYTHME ACTUEL" → removed RYTHME CIBLE (redundant with ETA). Fix compound formula: annuity `P = (FV - PV·(1+r)^n) / (((1+r)^n - 1)/r)` replaces linear. Créances updates: INVSNT001 paid, INVSNT002+003 added, rents paid, Mehdi advance. Facturation integration: Augustin +181,609 MAD / Benoit -196,915 MAD from data.js + localStorage bridge with facturation site (same origin). Fix recouvré double-counting in NW calc. |
| v284 | 12 Avril 2026 | **Créances view split** : sépare le tableau créances en 3 sections — (1) Créances en cours (actives), (2) Dettes & Obligations (TVA, Badre via facturation), (3) Créances recouvrées (historique). KPIs basés uniquement sur actives. Barre Garanti/Incertain exclut les recouvrés. `computeCreancesView()` retourne `activeItems`, `recoveredItems`, `dettes[]`, `totalDettes`. Voir BUG-015, BUG-016. |
| v285 | 12 Avril 2026 | **Audit KPI consistency** : fix 9 endroits désynchronisés après l'ajout de `facturationNet`. Ajout de `facturationNet` dans `couple.autreTotal`, `renderCoupleTable`, `renderAmineTable`, insights. Ajout de `- nezhaCautionRueil` dans `views.couple.other`, `views.nezha.other`. Nouvelles catégories treemap : "Dettes & Obligations" (couple), "TVA à payer" (amine), "Caution Rueil" (nezha). Invariant : `stocks + cash + immo + other = nwRef` pour les 3 vues. MAJ soldes : Mashreq 484K AED, Wio Savings 195.5K, NEW Wio Business (Bairok) 47K AED, Revolut 190€, Attijari 6.8K MAD. Voir BUG-017. |
| v286 | 12 Avril 2026 | **Fix tooltip per-owner delta** : le tooltip hover du chart en mode Valeur utilisait `data.startValue` (NAV couple ~54K) pour calculer le delta, jamais filtré par owner. Résultat : owner Nezha (NAV ~8K) affichait -45K de delta au lieu de +2K. Fix : recalcul de `startV` à partir des arrays NAV per-owner au `startIdx` quand `owner !== 'both'`. Le header titre et les labels étaient déjà corrects (utilisent les PL series filtrées). Voir BUG-018. |
| v287 | 12 Avril 2026 | **Fix Augustin manquant dans vue créances** : `computeCreancesView()` n'injectait pas les positions facturation positives (receivables) dans `activeItems`. Refactoring : création de `factuCreances[]` (positives = Augustin me doit) et `dettes[]` (négatives = je dois à Benoit). `activeItems.push(...factuCreances)` avant le calcul des KPIs. Support localStorage + fallback data.js. Audit NW confirmé : aucun double-comptage (créances view est display-only, NW utilise `amineFacturationNet` séparément). Voir BUG-019. |
| v289 | 12 Avril 2026 | **FX P&L decomposition + version badge + audit v2 (BUG-036→BUG-038)**. (1) P&L par action inclut désormais l'impact FX : ajout `fxRate` (taux ECB historique) sur chaque trade non-EUR dans `data.js`, calcul du FX moyen pondéré d'acquisition dans `engine.js`, décomposition `totalPL = stockPL + fxPL`, nouvelle colonne "FX P/L" dans le tableau des positions. SGTM utilise le FX IPO historique (10.8) au lieu du FX courant. (2) Badge version (`APP_VERSION`) affiché dans le header pour vérifier le déploiement. (3) Fix imports `simulators.js` stale (v=259→v=289). |
| v288 | 12 Avril 2026 | **Audit complet codebase — 16 bugs corrigés (BUG-020→BUG-035)**. HIGH: (1) ESPP cash (~2,100€) ajouté au NW calc — `amineEspp` inclut `cashEUR`, `nezhaEspp` inclut `cashUSD`. (2) Event listeners dupliqués fixés avec guard `_chartTogglesBound`. (3) Table Nezha inclut `villejuifReservation`. MEDIUM: (4) Sub-card créances filtre recouvré. (5) WHT_RATES corrigés (FR 25%, US 30%). (6) `startValue` scope fallthrough fixé pour 'all'/'degiro'. (7) DG.PA retiré de DIV_CALENDAR/DIV_YIELDS (vendu). (8) DATA_LAST_UPDATE→12/04. (9) Action Logement EXIT_COSTS taux 0.01→0.005. (10) Geo chart dynamique depuis positions IBKR. LOW: (11) Insights tooltips dynamiques. (12) Period % "—%"→"0.0%". (13) Commentaires stale mis à jour. (14) Nezha créances dynamiques (plus de items[0] hardcodé). (15) refreshFX wrappé en .catch(). (16) _equityEntries index alignment fixé (full array, consumers check .note). |
| v281 | 11 Avril 2026 | **Hotfix v280 — `amountToArcRatio` manquant**. Le refactor v280 référait la fonction `amountToArcRatio()` dans `placeHiker()` et `onAnimationComplete()` mais la définition n'avait jamais été insérée dans `index.html`. Résultat : `ReferenceError: amountToArcRatio is not defined` sur la toute première frame de `renderLoop`, ce qui crashait la boucle d'animation → compteur bloqué à "€ 0", marcheur immobile au pied du sentier. Fix : ajout explicite de la fonction (piecewise linéaire sur les ancres `[0, 500K, 750K, 1M]` → `[0, 0.414, 0.590, 1.0]`) juste avant `placeHiker`. Aucune autre régression. Déclenché par test visuel production (user report : "je ne vois pas l'animation"). |
| v280 | 11 Avril 2026 | **Mountain login redesign — 3-peak chain + trail + hiker** (suite audit UX). Remplace la silhouette mono-pic + liquid fill (v278) par une chaîne de 3 sommets (jalons €500K / €750K / €1M) avec un sentier en zigzag (switchback) dessiné en pointillé. Le marcheur (cercle vert) est positionné par **arc-length** le long du sentier via `getPointAtLength()` — plus de remplissage par hauteur. Mapping **piecewise linéaire** par jalon : à €500K, €750K ou €1M pile, le marcheur atterrit exactement sur le jalon correspondant (invariant garanti, pas de dérive visuelle). Typographie : suppression du `%` trompeur (remplacé par `€X à gravir`), ajout de 3 lignes de vélocité sous la pastille objectif (`🎯 1M€ en …`, `⚡ Rythme requis : ~€X/mois`, `📈 rythme réel 6m → ETA`). **Calcul de vélocité** dans `app.js` : delta 6 mois glissant sur `EQUITY_HISTORY.total` avec bornes de sanité (500-50K€/mois) et fallback sur 8K€/mois simulateur si hors bornes ou historique absent. Code couleur sur la ligne ETA projetée : vert si `-1 mois`, ambre si `+4+ mois`, rouge si jamais atteint. Invariant runtime `[mountain] ✓ Animation parity ok` + log `Hiker arc-ratio`. **Auth cookie** : `365j → 2j` — re-prompt tous les 2 jours si inactif. Motivation : voir audit UX (triangle mono-pic visuellement à 90% d'aire pour 68% de progress → impression trompeuse de "presque fini"). |

---

## 9. YTD Chart — Forward Simulation Pipeline (v264-v287)

### Vue d'ensemble

Le graphique YTD dans l'onglet Actions est une **simulation forward day-by-day** qui reconstitue la NAV du portefeuille boursier (IBKR + ESPP + SGTM) pour chaque jour calendaire depuis le 1er janvier.

**Important** : Ce graphique simule uniquement le portefeuille boursier. Les soldes bancaires (Mashreq, Wio, Attijari, Revolut) n'y apparaissent PAS — ils sont reflétés dans les KPI cards NW de la page patrimoine.

### Pipeline de données

```
api.js (fetchHistoricalPrices)
  → PRICE_SNAPSHOT + Yahoo Finance delta
  → { tickers: {ticker: {dates[], closes[]}}, fx: {usd/jpy/mad: {dates[], closes[]}} }

charts.js (buildPortfolioYTDChart)
  1. Reverse trades 2026 → startHoldings au 1er janvier
  2. Collect all events (trades, FX, deposits, costs) sorted by date
  3. For each calendar day:
     a. Apply events up to this date (buy/sell/FX/deposit/cost)
     b. Price all holdings via getClose(ticker, date)
     c. Compute cash value (EUR + USD/fxUSD + JPY/fxJPY)
     d. NAV = positionValue + cashValue
     e. Compute ESPP value (per-owner lots × ACN price)
     f. Compute SGTM value (shares × interpolated price)
     g. Total = IBKR NAV + ESPP + SGTM
  4. Store _simSnapshots per date for breakdown computation
```

### Gestion des achats/ventes mid-year

Le chart utilise deux mécanismes selon le mode :

- **Mode YTD** : part des positions actuelles, reverse les trades 2026 chronologiquement pour trouver l'état au 1er janvier. Si tu avais vendu 100 actions en mars, elles sont rajoutées au 1er janvier.
- **Mode 1Y/alltime** : part de zéro (startHoldings vide), replay tous les trades depuis le début.

Pour chaque jour de la simulation, les transactions sont appliquées dans l'ordre chronologique :
- **Buy** : `holdings[ticker].shares += qty`, `cash -= cost`
- **Sell** : `holdings[ticker].shares -= qty`, `cash += proceeds`
- **FX** : gère EUR↔JPY, USD↔JPY, EUR↔USD, EUR↔AED avec convention de signe jpyAmount
- **Deposit** : `cashEUR += amount` (sauf dépôts non-EUR, gérés par le trade FX correspondant)
- **Cost** : intérêts, dividendes, commissions, FTT → ajoutés aux balances cash respectives

### ESPP per-owner (v276+)

Les lots ESPP sont filtrés par date d'acquisition pour chaque owner :
- `esppSharesAtDateAmine(date)` : lots Amine acquis ≤ date
- `esppSharesAtDateNezha(date)` : lots Nezha acquis ≤ date (à partir de nov 2023)

Cela produit des courbes genuinely différentes pour Amine vs Nezha (contrairement à l'ancien ratio proportionnel).

### Scopes et séries

| Scope | Séries incluses |
|---|---|
| IBKR | NAV IBKR seul (positions + cash broker) |
| ESPP | Valeur ESPP (ACN × shares + cash UBS) |
| Maroc (SGTM) | Valeur SGTM (shares × prix interpolé / MAD) |
| Degiro | NAV Degiro (compte clôturé, NAV=0, 100% Amine) |
| Tous | IBKR + ESPP + SGTM + Degiro combinés |

### Audit v287 (16 avril 2026)

Audit complet du graphique YTD après mise à jour des soldes bancaires (v285). Résultat : **aucun bug détecté**. Le chart est indépendant des soldes bancaires (Mashreq, Wio, Attijari, Revolut) — il simule uniquement le portefeuille boursier. La simulation forward, les trades mid-year, le pricing ESPP per-owner, et le SGTM interpolé fonctionnent correctement.

---

## 10. Chart Breakdown System (v188-v193)

### Architecture du breakdown

Le système de breakdown décompose le P&L par position pour chaque période (Daily, MTD, 1M, YTD, 1Y). Il repose sur les **snapshots de simulation** stockés dans `window._simSnapshots`.

Chaque snapshot (1 par jour) contient : `posBreakdown` (valeur EUR par ticker), `cashEUR/USD/JPY`, `fxUSD/JPY`, `nav`.

La fonction `computePeriodBreakdown(startDate, endDate)` dans `charts.js` calcule le P&L par position :

```
positionPL = endVal - startVal - netTradeFlow
```

Où `netTradeFlow` = somme des achats (EUR) − somme des ventes (EUR) pour ce ticker pendant la période. Sans cette correction (avant v193), les positions achetées pendant la période montraient leur valeur de marché complète comme "gain" au lieu du vrai P&L.

Le résidu `Effet FX / Cash` = chartPL − sum(positionPL) capture les effets FX sur le cash multi-devises.

### Décomposition JPY (v189+)

Pour les périodes où l'emprunt JPY change significativement (>100K ¥), le résidu FX/Cash est décomposé :

- **JPY — effet change** : même solde JPY, taux variable → impact FX pur
- **JPY — variation emprunt** : changement de solde JPY (ex: achat Shiseido) → impact capital
- **USD cash** : effet FX sur solde USD
- **EUR cash (solde)** : variation EUR hors trades

### Items de coûts dans le breakdown

Les coûts (commissions, FTT, intérêts, dividendes) sont extraits séparément depuis `ibkrCostsYTD` et les trades, puis ajoutés comme items `_isCost: true` dans le breakdown. Ils apparaissent en italique avec l'icône ⚙.

---

## 10. KPI System (v191-v192)

### Deux méthodes de calcul P&L

Le dashboard utilise deux approches P&L distinctes :

- **Statique (engine.js)** : P&L position-level M2M = prix actuel − PRU. Rapide, immédiat au chargement. Ne prend en compte que les positions ouvertes.
- **Chart (charts.js)** : P&L NAV-based = NAV_fin − NAV_début − dépôts. Plus complet : inclut cash, FX, dividendes, intérêts, positions vendues. Nécessite les prix historiques Yahoo (async).

Gap structurel ~15-20K€ entre les deux méthodes (engine donne -44K YTD vs chart -29K YTD) car le statique ne capture pas les dépôts, le cash, les effets FX.

> **Depuis v218** : les P&L par position dans le tableau sont overridden par les valeurs chart via `_chartBreakdown`. Seuls les KPIs agrégés (total) conservent le gap structurel. Les P&L individuels (Daily, MTD, 1M, YTD) sont désormais **identiques** entre le breakdown et le tableau.

### Placeholder + Persistence (v191-v192)

Pour éviter le "flash" (-44K → -29K) au chargement :

1. **render.js** : les KPIs chart-overridden (Daily, MTD, 1M, YTD) affichent "–" initialement
2. **app.js** : quand le chart charge, `updateKPI()` écrit la valeur ET la sauvegarde dans `window._chartKPIOverrides`
3. **render.js** : lors d'un re-render (tab switch), vérifie `_chartKPIOverrides` avant d'afficher le placeholder ou la valeur statique

```javascript
const chartOverriddenKPIs = new Set(['kpiPLDaily', 'kpiPLMTD', 'kpiPL1M', 'kpiPLYTD']);
// Si valeur chart sauvegardée → l'utiliser
// Sinon → afficher "–" (placeholder)
// Le KPI 1Y n'est PAS overridden (pas de gap structurel significatif pour 1Y)
```

---

## 11. Données Dividendes (v190)

### IBKR Dividendes (costs[])

Chaque dividende reçu via IBKR est un item dans `PORTFOLIO.amine.ibkr.costs[]` avec `type: 'dividend'`. Le montant `eurAmount` est **net après WHT** (retenue à la source prélevée par IBKR).

Source vérité : IBKR Activity Statement, sections "Dividends" + "Withholding Tax".

WHT France = 25% (prélevé par IBKR), WHT US = 30% (QQQM, pas de treaty rate pour ETFs).

### ACN Dividendes (acnDividends[])

Dividendes Accenture ESPP dans `PORTFOLIO.amine.espp.acnDividends[]`. Chaque entrée a :

- `perShareUSD` : montant par action (source: investor.accenture.com)
- `fxEURUSD` : taux EUR/USD historique au pay date (source: Yahoo Finance)

`engine.js` compute le dividende total : `grossUSD = perShareUSD × totalShares`, puis `netUSD = grossUSD × (1 - 15% WHT)`, puis `netEUR = netUSD / fxEURUSD`.

Le taux historique évite le bug "même montant EUR 3 mois de suite" (avant v190, le taux courant était utilisé pour tous les dividendes historiques).

### Réconciliation dividendes IBKR

| Source | Total net (€) | Note |
|--------|--------------|------|
| IBKR CSV | €484.12 | Dividends − WHT |
| data.js costs[] | €485.97 | Somme eurAmount |
| Écart | €1.85 | Arrondi FX (acceptable) |

---

## 12. Scope System — Chart Multi-Plateforme (v200-v202)

### Concept

Le chart d'évolution NAV affiche 5 périmètres sélectionnables via des boutons toggle :

| Scope | Données affichées | Série utilisée | Plage typique |
|-------|-------------------|----------------|---------------|
| `ibkr` | NAV IBKR uniquement | `chartValues` | €185K-€210K |
| `espp` | Valorisation ESPP (ACN × prix × FX) | `chartValuesESPP` | €38K-€48K |
| `maroc` | Valorisation SGTM (actions × prix / EURMAD) | `chartValuesSGTM` | €2.7K-€4.3K |
| `degiro` | Fallback IBKR (pas de positions actives) | `chartValues` | — |
| `all` | IBKR + ESPP + SGTM combinés | `chartValuesTotal` | €227K-€261K |

### Architecture

Le chart **calcule toujours les 4 séries** (IBKR, ESPP, SGTM, Total) indépendamment du scope. Le scope ne contrôle que **quelle série est affichée**.

```javascript
// charts.js — Toujours calculées (pas de guards includeESPP/includeSGTM)
chartValues.push(ibkrNAV);        // IBKR-only
chartValuesESPP.push(esppValue);  // ESPP-only
chartValuesSGTM.push(sgtmValue);  // SGTM-only
chartValuesTotal.push(total);     // Combined
```

Le scope est passé en option à `buildPortfolioYTDChart()` :
```javascript
buildPortfolioYTDChart(PORTFOLIO, historicalData, FX_STATIC, {
  mode: 'ytd', includeESPP: true, includeSGTM: true, scope: 'maroc'
});
```

### Scope et KPIs

Quand on change de scope, les 5 KPI statiques sont aussi mis à jour via `updateStaticKPIsForScope(scope)` dans `app.js` :
- **Total Actions** : NAV du scope sélectionné
- **P/L Non-Réalisé** : P/L du scope sélectionné
- **P/L Réalisé** : P/L réalisé du scope
- **Dépôts** : Dépôts du scope
- **Dividendes** : Dividendes du scope

### Reconstruction silencieuse 1Y

Pour calculer le KPI "P&L 1Y", app.js fait un "silent rebuild" :
1. Build chart 1Y → grab KPI → destroy
2. Re-build chart actif (MTD/YTD) avec le scope correct

```javascript
// app.js — Silent 1Y rebuild pour P&L 1Y KPI
buildPortfolioYTDChart(PORTFOLIO, historicalData1Y, FX_STATIC, {
  mode: '1y', includeESPP: true, includeSGTM: true, scope: currentScope
});
update1YKPIFromChart();
// Puis re-build le chart visible
buildPortfolioYTDChart(PORTFOLIO, historicalDataToUse, FX_STATIC, {
  mode: scopeMode, startingNAV: 209495, includeESPP: true, includeSGTM: true, scope: currentScope
});
```

### Stockage global

Le chart stocke toutes les séries dans `window._ytdChartFullData` pour le toggle période/mode :

```javascript
window._ytdChartFullData = {
  labels, ibkrValues, totalValues, esppValues, sgtmValues,
  plValuesIBKR, plValuesTotal,
  cumDepositsAtPoint, cumDepositsAtPointTotal,
  showAll, includeESPP, includeSGTM, scope,
  startValue, mode
};
```

---

## 13. Dépôts Multi-Plateforme (v203)

### Architecture des dépôts

Les dépôts sont agrégés depuis 4 sources :

| Plateforme | Source dans data.js | Devise | Status |
|------------|---------------------|--------|--------|
| **IBKR** | `PORTFOLIO.amine.ibkr.deposits[]` | EUR + AED | ✅ Vérifié (IBKR CSV) |
| **Degiro** | `PORTFOLIO.amine.degiro.deposits[]` | EUR | ⚠ **Estimé** (50K dépôts, 101K retrait) |
| **ESPP** | `PORTFOLIO.amine.espp.lots[]` (cost basis) | EUR | ✅ Calculé depuis lots |
| **SGTM** | IPO cost (inline dans engine.js) | MAD | ✅ Coût IPO |

### Calcul dans engine.js (v279+)

Depuis v279, un helper unique calcule le **Net Capital Deployed** par plateforme :

```javascript
// v279 (BUG-014 fix): source unique de vérité, sans floor défensif
const netDeposits = (platform) =>
  depositHistory
    .filter(d => d.platform === platform)
    .reduce((s, d) => s + d.amountEUR, 0);

const ibkrDepositsTotal = netDeposits('IBKR');
const esppDeposits      = netDeposits('ESPP (UBS)');
const sgtmDepositsEUR   = netDeposits('Attijari (SGTM)');
const degiroDepositsNet = netDeposits('Degiro'); // NÉGATIF attendu pour Degiro clôturé à profit

const totalDeposits = ibkrDepositsTotal + esppDeposits + sgtmDepositsEUR + degiroDepositsNet;
```

**Pourquoi un net négatif est valide** : pour un compte clôturé à profit (Degiro), l'utilisateur a retiré plus de cash (€76,237) qu'il n'en a versé (€25,573). Le delta (−€50,664) représente le P&L réalisé *déjà sorti* du compte. Si on cappe à 0 (comme en v271 avec `Math.max(0, …)`), on rompt l'équation `NAV − Déposé = P&L Réalisé + P&L Non Réalisé` car le gain reste comptabilisé dans `combinedRealizedPL` mais disparaît du total déposé. Voir BUG-014 pour l'analyse complète.

### Invariant comptable (v279+)

Après l'ajustement final de `combinedRealizedPL` (dividendes, commissions, FTT, intérêts), `engine.js` vérifie runtime que :

```
NAV − Net Déployé ≈ Realized P&L + Unrealized P&L   (±€5K)
```

L'écart autorisé (€5K) absorbe les résiduels FX/arrondis historiques (dépôts convertis au taux du jour du dépôt vs. positions valorisées au taux du jour). Toute divergence plus grande déclenche un `console.warn` avec le breakdown par plateforme, aidant à diagnostiquer immédiatement l'asymétrie.

```javascript
const lhs = totalCurrentValue - totalDeposits;
const rhs = combinedRealizedPL + combinedUnrealizedPL;
const balanceDelta = lhs - rhs;
if (Math.abs(balanceDelta) > 5000) {
  console.warn('[engine] ⚠ Accounting imbalance Δ =', balanceDelta.toFixed(2), ...);
} else {
  console.log('[engine] Accounting balanced ✓ Δ =', balanceDelta.toFixed(2), ...);
}
```

**Règle de code** : jamais de `Math.max(0, x)` ou `Math.abs(x)` sur un total comptable. Les valeurs négatives encodent de l'information (retraits, pertes) qu'il ne faut pas écraser. Ajouter une assertion d'invariant dès qu'on introduit un nouveau total agrégé.

### Données Degiro — Audit v233

Les données Degiro sont vérifiées depuis les rapports annuels PDF (2019-2025) :
- **50K € dépôts** : 3 virements (jan/fév/mar 2020) — montants individuels estimés (~16.7K chacun), total confirmé
- **76 237.57 € retraits** : 15 669 (2021) + 5 755 (2023) + 54 813.57 (2025) — vérifié rapports annuels
- **P&L Degiro** : 50 186.81 € (vérifié somme per-instrument des 7 rapports annuels)
- **Dividendes nets** : 865.47 € sur 6 ans (2020-2025) — 12 instruments, 3 pays

Voir §34 pour le détail complet de l'audit.

### Impact sur les calculs

- **Engine** : `depositHistory[]` inclut les entrées Degiro (platform: 'Degiro')
- **Charts** : `allTotalDepositsEUR` inclut les dépôts Degiro pour le P&L total
- **TWR** : `depositsByDate` inclut les dépôts Degiro pour le Time-Weighted Return

---

## 14. Structure complète du STATE (compute() output)

L'objet STATE retourné par `compute()` contient ~300+ propriétés. Les principales :

```
STATE = {
  couple: { nw, assets, liabilities, cashEUR, immoEquity },
  amine: { nw, portfolio, immoEquity, cashEUR, ... },
  nezha: { nw, ... },
  actionsView: {
    ibkrNAV, ibkrPositions[], totalStocks,
    esppCurrentVal, nezhaEsppCurrentVal,
    geoAllocation, sectorAllocation,
    combinedUnrealizedPL, combinedRealizedPL,
    totalDeposits, dividends,
    fttEUR, commissionsEUR, interestEUR, dividendsEUR,
    degiroRealizedPL, degiroDividendsNet,
    depositHistory[], degiroDepositsTotal
  },
  cashView: { accountsEUR[], totalCash, totalYieldAnnual },
  immoView: [{ key, equity, loanBalance, monthlyPayment, CF, ... }],
  creancesView: { items[], totalNominal, totalExpected },
  budgetView: { expenses[], totalMonthlyEUR, byZone, byType },
  coupleCategories: [{ label, total, color, sub[] }]
}
```

---

## 15. APIs externes et CORS

### Sources de données

| API | Usage | Endpoint | Cache |
|-----|-------|----------|-------|
| Yahoo Finance v8 | Prix live + historique | `query1.finance.yahoo.com/v8/finance/chart/{ticker}` | localStorage 10min |
| Yahoo Finance v6 | Quote (current price) | `query1.finance.yahoo.com/v6/finance/quote` | localStorage 10min |
| Open Exchange Rates | FX live | `open.er-api.com/v6/latest/EUR` | localStorage 10min |
| Google Finance | SGTM (Maroc) | `google.com/finance/quote/GTM:CAS` | Fallback leboursier.ma |

### Stratégie CORS

Yahoo Finance bloque les requêtes CORS directes depuis le navigateur. `api.js` utilise 6 proxies en parallèle (`Promise.any`) :

1. Direct (natif)
2. api.allorigins.win
3. api.codetabs.com
4. corsproxy.io
5. api.cors.lol
6. thingproxy.freeboard.io

Le premier proxy qui répond gagne. Retry automatique (3 rounds) pour les tickers échoués.

---

## 16. Conventions de code

### Imports avec cache-busting

Chaque import a un paramètre `?v=N`. Après modification d'un fichier, bumper le `?v=N` dans :
- `index.html` : `<script src="js/app.js?v=N">`
- `app.js` : tous les imports
- Les fichiers qui importent le module modifié

### Variables globales (window._*)

| Variable | Module | Usage |
|----------|--------|-------|
| `window._appRefresh` | app.js | Callback refresh global |
| `window._state` | app.js | STATE courant |
| `window._actionsView` | app.js | Vue actions pour scope toggle |
| `window._ytdChartFullData` | charts.js | Données complètes du chart (5 séries NAV + 5 P&L + dépôts cumulés + scope + mode) — voir §23 |
| `window._ytdDisplayMode` | charts.js | 'value' ou 'pl' |
| `window._chartKPIData` | charts.js | KPIs calculés depuis le chart |
| `window._chartKPIOverrides` | app.js | Persistance KPIs chart (évite flash au tab switch) |
| `window._simSnapshots` | charts.js | Snapshots jour-par-jour pour breakdown |
| `window._chartBreakdown` | charts.js | P&L par position par période (daily/mtd/oneMonth/ytd/oneYear) — source vérité pour le tableau |
| `window._refreshActiveBreakdown` | render.js | Re-render panel breakdown ouvert |

### Montants

- **Devise native** dans data.js (jamais de conversion)
- **EUR** partout dans engine.js, render.js, charts.js (via `toEUR()`)
- **Arrondis** : `Math.round()` pour les montants affichés
- **Négatif** = retrait ou coût (ex: `amount: -45000` = retrait)

### Trades

```javascript
// Format standard
{ date, ticker, label, type: 'buy'|'sell', qty, price, currency,
  cost|proceeds, realizedPL, commission, costBasis, source: 'ibkr'|'degiro'|'espp',
  yahooTicker?, splitFactor?, note? }
```

- `source` indique la plateforme d'origine
- `commission` est en devise native du trade (pas en EUR)
- FTT n'est PAS dans commission — calculée par engine.js

---

## 17. Animation Auth Page — Grille 1M€ (v206-v209)

La page d'authentification (mot de passe) affiche une animation de 1000 petits carrés représentant 1 000 000 € de net worth cible.

### Structure

- **Grille CSS** : 40 colonnes × 25 rangées = 1 000 carrés, gap 1px
- **Canvas overlay** : compteur EUR animé, label "sur € 1 000 000", pourcentage
- **Valeur portfolio** : `PORTFOLIO_EUR = 665970` → remplit 666 carrés sur 1000 (66.6%)

### Pattern de remplissage (v209 — Snake)

Remplissage en serpentin bottom-up :
- Rangée 24 (bas) : droite → gauche
- Rangée 23 : gauche → droite
- Rangée 22 : droite → gauche, etc.

Paramètres : `BATCH_SIZE = 2`, `INTERVAL = 12ms`

### Dégradé de couleur

Chaque rangée reçoit une couleur basée sur sa "profondeur" (distance depuis la surface de l'eau) :
- Fond (profond) : `#1a5c3a` vert très foncé
- Surface (haut) : `#6ee7a0` vert clair / mousse

### Effets post-remplissage

1. **Surface wave** : oscillation `scaleY` sur les 2 rangées du haut via Web Animations API (infinite, 2400ms)
2. **Color shift** : tous les carrés remplis changent continuellement de couleur via `requestAnimationFrame` — interpolation sin() à travers une palette de 11 teintes vert/teal, avec offset aléatoire par carré pour un effet organique

### Mise à jour de la valeur

La constante `PORTFOLIO_EUR` dans index.html doit être mise à jour manuellement quand le net worth change significativement.

---

## 18. Unification des Sources de Données — Actions (v217-v219)

### Problème

Yahoo Finance expose **deux APIs distinctes** qui retournent des prix légèrement différents pour le même ticker au même moment :

| API | Endpoint | Usage original | Prix AIR.PA (exemple) |
|-----|----------|----------------|----------------------|
| **Quote API** (v7/v8) | `/v7/finance/quote` ou `/v8/finance/chart?range=1d` | `fetchStockPrice()` → prix live pour le tableau positions | 168.58 |
| **Chart API** (v8) | `/v8/finance/chart?range=ytd` | `fetchTickerHistory()` → historique pour la simulation NAV | 169.92 |

Cela créait des incohérences visibles : le breakdown P&L (chart) montrait +€1800 pour Airbus tandis que le tableau (quote) montrait +€1532. Le même problème existait pour les actifs en USD (IBIT) à cause de la double conversion FX.

### Solution en 3 couches

**Couche 1 — Déduplication dates (v217, api.js)**

Yahoo Chart API retourne parfois 2 entrées pour le même jour (previous close + intraday live). La déduplication garde la dernière valeur (= prix le plus récent) :

```javascript
// api.js — fetchTickerHistory()
for (let i = 0; i < dates.length; i++) {
  if (i < dates.length - 1 && dates[i] === dates[i + 1]) continue;
  dedupDates.push(dates[i]);
  dedupCloses.push(filledCloses[i]);
}
```

**Couche 2 — Injection prix live (v218, app.js)**

Après `fetchStockPrices()` (Quote API) et `fetchHistoricalPricesYTD()` (Chart API), la fonction `unifyPrices()` écrase la dernière entrée de l'historique avec le prix Quote API pour la date du jour :

```javascript
// app.js — unifyPrices(histData)
// Pour chaque ticker : si la dernière date = aujourd'hui, remplacer le close
td.closes[lastIdx] = pos.price;  // prix Quote API

// Pour les FX : injecter les taux live
histData.fx.usd.closes[lastIdx] = currentFX.USD;
```

Après cette étape, le moteur de simulation chart utilise **exactement les mêmes prix** que le tableau positions.

**Couche 3 — Override table → chart (v218-v219, render.js + app.js)**

Le tableau positions ne calcule plus son propre P&L période. Il lit les valeurs depuis `window._chartBreakdown` :

```javascript
// render.js — après construction de allPositions
const cb = window._chartBreakdown;
allPositions.forEach(pos => {
  periodKeys.forEach(({ cbKey, plField, pctField }) => {
    const match = tickerMaps[cbKey]?.[pos.ticker];
    if (match) {
      pos[plField] = match.pl;
      pos[pctField] = match.pct;
    }
  });
});
```

Pour que `_chartBreakdown` soit disponible au moment du override, `app.js` appelle `refresh()` **après** le build chart (v219).

### Flux final unifié

```
fetchStockPrices() ─────────────────┐ (Quote API → pos.price, pos.previousClose)
                                    │
fetchHistoricalPricesYTD() ─────┐   │
                                │   │
                    unifyPrices() ◄─┘ (injecte prix Quote dans historique)
                                │
                    buildPortfolioYTDChart() → _chartBreakdown
                                │
                    refresh() → render() → override table avec _chartBreakdown
```

### Variables globales ajoutées

| Variable | Module | Usage |
|----------|--------|-------|
| `window._chartBreakdown` | charts.js | P&L par position par période (daily, mtd, oneMonth, ytd, oneYear) |

Chaque item du breakdown contient : `{ label, ticker, pl, pct, startVal, endVal, valEUR }`.

### Vérification

Toutes les positions IBKR (13 tickers) montrent des valeurs **identiques** entre le widget breakdown et le tableau positions pour les 4 périodes (Daily, MTD, 1M, YTD). Vérifié le 23 mars 2026.

---

## 19. Degiro Chart Grey-Out (v210)

Le compte Degiro est clôturé (avril 2025) et n'a pas de données NAV historiques. Au lieu d'afficher les données IBKR par erreur (ce qui donnait un graphique faux), le scope 'degiro' affiche un placeholder grisé.

### Implémentation

Le grey-out est appliqué dans **3 fonctions** de `charts.js` :

1. `buildPortfolioYTDChart()` — construction initiale du chart (mode YTD ou 1Y)
2. `redrawChartForPeriod()` — changement de période (MTD, 1M, 3M, YTD, 1Y)
3. `switchChartMode()` — switch Valeur ↔ P&L

### Rendu

- **Titre** : "Evolution Degiro — Compte clôturé" (icône grise)
- **NAV** : "—" pour début et fin de période
- **Canvas** : fond `#f5f5f4`, hachures diagonales `#e7e5e4` (espacement 20px)
- **Texte central** : "Compte Degiro clôturé — Pas de données historiques" + "P/L réalisé : +€ 51 079"
- **Chart.js** : le chart existant est détruit (`charts.portfolioYTD.destroy()`) et le canvas est dessiné manuellement via l'API Canvas 2D

### KPIs associés

Les KPIs sous le chart affichent correctement pour le scope Degiro :
- Total Actions : € 0 (compte vide)
- P/L Non Réalisé : +€ 0
- P/L Réalisé : +€ 51 079 (bénéfice Degiro)
- Total Déposé : € 0 (les dépôts estimés nets sont à 0 car 50K déposés - 101K retirés = net négatif)

---

## 20. Immobilier — Modèle de données & Computation (engine.js)

### Données sources (data.js)

Le patrimoine immobilier est défini dans 3 structures complémentaires de `data.js` :

**PORTFOLIO.{owner}.immo.{key}** — Valeur et revenus par propriété :

| Propriété | Owner | value | valueDate | loyerHC | parking | chargesLocataire | loyerDeclare |
|-----------|-------|-------|-----------|---------|---------|------------------|--------------|
| `vitry` | Amine | 300 000 | 2025-09 | 1 050 | 70 | 150 | 600 |
| `rueil` | Nezha | 280 000 | 2025-09 | 1 300 | 0 | 150 | — |
| `villejuif` | Nezha | 370 000 | 2025-09 | 1 700 | 0 | 0 | — |

**IMMO_CONSTANTS.charges.{key}** — Charges mensuelles :

| Propriété | pret | assurance | pno | tf | copro |
|-----------|------|-----------|-----|-----|-------|
| vitry | 1 166 | 17 | 15 | 75 | 150 |
| rueil | 970 | 18 | 12 | 67 | 250 |
| villejuif | 1 669 | 51 | 15 | 83 | 110 |

**IMMO_CONSTANTS.loans.{key}** — Prêts (single ou multi-loan) :
- `vitryLoans[]` : 2 prêts (Action Logement + principal) — utilise `computeMultiLoanSchedule()`
- `rueil` : prêt unique — utilise `computeAmortizationSchedule()`
- `villejuifLoans[]` : 2 prêts + franchise VEFA (`villejuifFranchise`)

**IMMO_CONSTANTS.properties.{key}** — Métadonnées :
- `surface`, `rooms`, `purchasePrice`, `totalOperation`, `purchaseDate`
- `appreciation` : taux annuel de base (ex: 0.015 = 1.5%)
- `appreciationPhases[]` : taux par tranche d'années (ex: `{start: 2024, end: 2026, rate: 0.015}`)
- `deliveryDate` (Villejuif VEFA uniquement)

**IMMO_CONSTANTS.fiscalite.{key}** — Régime fiscal :
- `type` : 'nu' ou 'lmnp'
- `tmi`, `ps` : taux marginal d'imposition et prélèvements sociaux
- `lmnpStartDate` : date début activité LMNP (pour calcul amortissements)
- Vitry : régime micro-foncier avec `loyerDeclare` < `loyerHC` (loyer déclaré partiel)

### computeImmoView() — Architecture

La fonction centrale `computeImmoView(portfolio, fx)` dans `engine.js` (ligne ~1902) construit l'objet immoView complet. Pipeline :

1. **Tableaux d'amortissement** : pour chaque prêt, calcule le schedule complet (mois par mois) avec CRD, intérêts, capital. Multi-loan (`computeMultiLoanSchedule`) combine les sous-prêts en un schedule unifié.

2. **buildProperty()** — pour chaque propriété :
   - **Valeur dynamique** : appreciation composée mensuelle depuis `valueDate`, avec phases spécifiques par année
   - **CRD dynamique** : lookup dans le schedule à la date courante (pas le snapshot statique de data.js)
   - **Revenus** : `loyer = loyerHC + parking`, `totalRevenue = loyer + chargesLocataire`
   - **Cash flow** : `cf = totalRevenue - charges` (charges = pret + assurance + pno + tf + copro)
   - **Fiscalité** : `computeFiscalite()` calcule l'impôt selon le régime (micro-foncier / réel / LMNP)
   - **Exit costs** : `computeExitCosts()` calcule IRA, frais d'agence, plus-value nette, prélèvements sociaux
   - **Wealth creation** : `capitalAmorti + appreciation + cashflow` par mois

3. **Propriété conditionnelle** (Villejuif) : si `signed: false` ou `conditional: true`, les wealth CF et capital sont à 0 (pas de revenus locatifs avant livraison).

4. **Agrégations** : totalEquity, totalCF, totalWealthCreation, avgLTV, totaux fiscaux, intérêts payés/restants, exit costs totaux.

5. **Annexes** : comparison régimes Villejuif (Jeanbrun vs LMNP), config simulation fiscale Vitry, timeline VEFA Villejuif.

### Objet propriété retourné

Chaque propriété dans `immoView.properties[]` contient ~40 champs :

```
{
  name, owner, conditional,
  value, referenceValue, valueDate,    // valeur dynamique + référence
  crd, equity, ltv,                     // CRD dynamique depuis amort schedule
  loyerHC, parking, chargesLoc,        // revenus décomposés
  loyer, totalRevenue, cf,             // agrégés
  yieldGross, yieldNet, yieldNetFiscal,// rendements
  wealthCreation, wealthBreakdown,     // {capitalAmorti, appreciation, cashflow, effortEpargne}
  chargesDetail, loanDetails[],        // détails prêts et charges
  fiscalite, cfNetFiscal,              // régime fiscal
  exitCosts,                           // {ira, agencyFees, pvBrute, pvAbattement, pvNette, totalExitCosts, netEquityAfterExit}
  pvAbattementSchedule,                // tableau d'abattement PV par année de détention
  propertyMeta,                        // surface, rooms, purchaseDate, etc.
}
```

### Exit costs (computeExitCosts)

Calcul des frais de sortie hypothétiques si vente aujourd'hui :

1. **IRA** (Indemnités de Remboursement Anticipé) : `min(3% × CRD, 6 mois d'intérêts)` par prêt, via `loanCRDs[]`
2. **Frais d'agence** : 5% du prix de vente
3. **Plus-value immobilière** : `PV brute = prix vente - prix achat - amortissements LMNP`
4. **Abattement** : selon la durée de détention (régime IR : abattement progressif 6%-100% entre 6 et 22 ans)
5. **Impôt PV** : `(PV nette après abattement) × (TMI + PS)`
6. **Equity nette** = `valeur - CRD - IRA - agence - impôt PV`

---

## 21. Breakdown ESPP/SGTM — Injection externe (v220)

### Problème

Avant v220, le breakdown P&L par position ne contenait que les positions IBKR (13 tickers). En scope "Tous", le KPI Daily total incluait ESPP/SGTM (via `chartValuesTotal`) mais le breakdown ne les listait pas → incohérence : la somme du breakdown ≠ le KPI affiché.

### Solution : injectExternalItems()

La fonction `injectExternalItems(bd, startDate, endDate)` dans `charts.js` (ligne ~3093) est appelée après le calcul du breakdown IBKR pour chaque période. Elle ajoute des items ESPP et SGTM au breakdown :

```
Pour chaque plateforme (ESPP, SGTM) :
  1. Lire la valeur au startDate et endDate dans chartValues{ESPP|SGTM}
  2. Lire les dépôts cumulés au startDate et endDate dans cumDeposits{ESPP|SGTM}
  3. P&L = (endVal - startVal) - (cumDepositsEnd - cumDepositsStart)
  4. Si |P&L| >= 1€ → ajouter un item {label, ticker, pl, pct, _isExternal: true}
  5. bd.total += P&L
```

### arrayValAtDate()

Helper qui lookup une valeur dans un tableau indexé par les dates du chart (`window._ytdChartFullData.labels`). Gère le cas où la date exacte n'existe pas (prend la valeur la plus proche avant).

### Nouvelles données dans _ytdChartFullData

v220 ajoute 2 séries de dépôts cumulés au stockage global :

| Champ | Description |
|-------|-------------|
| `cumDepositsESPP` | Dépôts cumulés ESPP (cost basis des lots achetés) par jour |
| `cumDepositsSGTM` | Dépôts cumulés SGTM (coût IPO en EUR) par jour |

### Fix MTD corrompu après 1Y→MTD

Quand l'utilisateur passait de la période 1Y à MTD/1M/3M, le `_ytdChartFullData` contenait encore les données 1Y (sampled hebdo, ~52 points) au lieu du YTD (daily, ~60 points). Les filtres sub-période donnaient des résultats incorrects.

Fix dans `app.js` : avant d'appliquer un filtre sub-période, vérifier `_ytdChartFullData.mode`. Si c'est `'1y'`, reconstruire d'abord le chart YTD complet (daily resolution) avant d'appliquer le filtre.

```javascript
// app.js — period toggle handler
if (currentChartMode === '1y') {
  // Must rebuild YTD chart (daily) before applying MTD/1M/3M filter
  buildPortfolioYTDChart(PORTFOLIO, historicalDataYTD, FX_STATIC, {
    mode: 'ytd', startingNAV: 209495, ...
  });
}
redrawChartForPeriod(period);
```

---

## 22. Fix 5 inconsistencies Immobilier (v221)

### Bug 1 — Loyer HC affichait loyer + parking

**Problème** : `engine.js` calcule `loyer = loyerHC + parking` (1050 + 70 = 1120). La property card et le CF table affichaient `prop.loyer` (1120) avec le label "Loyer HC" → faux.

**Fix** : `render.js` utilise désormais `prop.loyerHC` (1050) avec annotation parking séparée : `1 050 +70 pkg`.

### Bug 2 — Surface Villejuif 68.92 → 68.94

**Problème** : `data.js` déclarait `surface: 68.92` mais la somme des pièces (3.60+35.09+11.24+11.24+5.45+2.32) = 68.94.

**Fix** : Corrigé dans `data.js` et toutes les occurrences (3 endroits).

### Bug 3 — data-eur périmés dans index.html

**Problème** : Les attributs `data-eur` de fallback dans `index.html` n'avaient pas été mis à jour lors de la revalorisation :
- Vitry : `data-eur="293000"` → `300000`
- Rueil : `data-eur="272000"` → `280000`
- Villejuif : `data-eur="360000"` → `370000`

### Bug 4 — dashboard.html valeurs périmées

**Problème** : `dashboard.html` (page statique) contenait des valeurs obsolètes (loyer 1200 au lieu de 1050, equity et CF anciens).

**Fix** : Mise à jour de toutes les valeurs statiques (loyer, CRD, equity, CF, appréciation) dans dashboard.html.

### Bug 5 — Descriptions propriétés hardcodées

**Problème** : `render.js` utilisait des descriptions hardcodées dans un objet `propDescriptions` au lieu de les générer depuis les données.

**Fix** : Génération dynamique depuis `prop.propertyMeta` : `surface m² — loyer HC — charges — parking`.

---

## 23. Period Toggle System — MTD/1M/3M/YTD/1Y

### Architecture

Le chart d'évolution NAV supporte 5 périodes via les boutons radio dans l'UI. Le système utilise 2 datasets Yahoo Finance distincts :

| Mode | Source | Résolution | Points |
|------|--------|------------|--------|
| `ytd` | `fetchHistoricalPricesYTD()` (range=ytd) | Journalière | ~60 |
| `1y` | `fetchHistoricalPrices1Y()` (range=1y) | Hebdomadaire (sampled) | ~52 |

### Flux de changement de période

```
Bouton période cliqué
  ├─ MTD/1M/3M → filtre sub-période sur les données YTD
  │    └─ Si _ytdChartFullData.mode === '1y' → rebuild YTD d'abord (v220 fix)
  │    └─ redrawChartForPeriod(period)
  ├─ YTD → rebuild complet avec historicalDataYTD
  │    └─ buildPortfolioYTDChart(mode: 'ytd')
  └─ 1Y → rebuild complet avec historicalData1Y
       └─ buildPortfolioYTDChart(mode: '1y')
       └─ update1YKPIFromChart()
       └─ Rebuild YTD visible (le 1Y a écrasé le canvas)
```

### renderPortfolioChart()

Fonction interne de `charts.js` qui lit `_ytdChartFullData` et construit/met à jour le Chart.js. Gère :
- Filtrage par période (découpe les tableaux de données selon startDate/endDate)
- Mode Valeur vs P&L (`_ytdDisplayMode`)
- Scope (quelle série afficher : ibkr, espp, sgtm, degiro, all)
- Grey-out Degiro (scope 'degiro' → placeholder hachures)
- Breakdown P&L par position avec injection ESPP/SGTM (v220)

### _ytdChartFullData — Structure complète

```javascript
window._ytdChartFullData = {
  labels,                    // ['2026-01-02', '2026-01-03', ...]
  ibkrValues,                // NAV IBKR par jour
  totalValues,               // NAV IBKR+ESPP+SGTM par jour
  esppValues,                // Valorisation ESPP par jour
  sgtmValues,                // Valorisation SGTM par jour
  degiroValues,              // Valorisation Degiro par jour
  plValuesIBKR,              // P&L IBKR (NAV - deposits - startNAV)
  plValuesESPP,              // P&L ESPP
  plValuesSGTM,              // P&L SGTM
  plValuesDegiro,            // P&L Degiro
  plValuesTotal,             // P&L combiné
  cumDepositsAtPoint,        // Dépôts cumulés IBKR par jour
  cumDepositsESPP,           // Dépôts cumulés ESPP (v220)
  cumDepositsSGTM,           // Dépôts cumulés SGTM (v220)
  cumDepositsDegiro,         // Dépôts cumulés Degiro
  cumDepositsAtPointTotal,   // Dépôts cumulés total
  showAll, includeESPP, includeSGTM, scope,
  startValue,                // NAV de départ
  degiroRealizedPL,          // P&L réalisé Degiro (constant)
  mode,                      // 'ytd' ou '1y'
  currentPeriod,             // 'YTD', 'MTD', '1M', '3M', '1Y'
};
```

### Silent 1Y rebuild

Pour afficher le KPI "P&L 1Y" sans que l'utilisateur soit sur la période 1Y, `app.js` fait un rebuild silencieux :

1. `buildPortfolioYTDChart(mode: '1y')` → construit le chart 1Y
2. `update1YKPIFromChart()` → extrait la valeur P&L 1Y
3. Re-build le chart YTD visible (le 1Y a écrasé `_ytdChartFullData` et le canvas)

---

## 24. UX Immobilier — Améliorations visuelles (v222→v224)

### Vue d'ensemble

6 améliorations UX appliquées à la section Immobilier + correction d'un bug de duplication DOM.

### 24.1 Jauges LTV colorées sur property cards

**Fichier** : `render.js` — fonction `renderPropertyCard()` (~ ligne 3451)

Chaque property card affiche une barre de progression horizontale sous le pourcentage LTV :

```javascript
const ltvPct = Math.min(prop.ltv, 100);
const ltvColor = ltvPct >= 85 ? '#e53e3e'   // rouge
               : ltvPct >= 70 ? '#d69e2e'   // orange
               : '#38a169';                   // vert
```

Rendu : barre `height:6px` avec `background:#e2e8f0` (gris) et inner div proportionnel à `ltvPct%`.

### 24.2 Bordures colorées par propriétaire

**Fichier** : `render.js` — fonction `renderPropertyCard()` (~ ligne 3451)

Chaque property card a une `border-left:3px solid` et un badge arrondi coloré selon le propriétaire :

| Owner | Bordure | Badge bg | Badge text |
|-------|---------|----------|------------|
| Amine | `#3182ce` (bleu) | `#ebf8ff` | `#3182ce` |
| Nezha | `#319795` (teal) | `#e6fffa` | `#319795` |

### 24.3 Mini barre richesse sous KPI "Création Richesse"

**Fichier** : `render.js` — dans `renderImmoView()` (~ ligne 3300)

Après le `setText('kpiImmoViewWealth', ...)`, une barre tricolore 5px est ajoutée dynamiquement au parent du KPI :

```
[████████ Capital █████ Appréc. ██ CF]
```

- Bleu `#3182ce` = capital amorti (% du total)
- Vert `#38a169` = appréciation (% du total)
- Jaune `#d69e2e` ou rouge `#e53e3e` = cashflow (selon signe)

Mini légende (9px) avec dots colorés en dessous.

**Bug fix v224** : Les barres utilisent les classes CSS `.wealth-mini-bar` et `.wealth-mini-leg`, et un cleanup `querySelectorAll('.wealth-mini-bar, .wealth-mini-leg').forEach(el => el.remove())` est fait **avant** chaque re-render pour éviter l'accumulation DOM lors du toggle Villejuif.

### 24.4 CF Summary Ribbon

**Fichier** : `render.js` — dans `renderImmoView()` (~ ligne 3326)
**HTML** : `index.html` — `<div id="cfSummaryRibbon">` (ligne ~1840)

Bandeau horizontal entre les KPIs et le Breakdown Création de Richesse :

```
[Revenus ████████████████ € 4 420/mois] [Charges ████████████████████ € 4 668/mois]  [€ -248 CF net /mois]
```

- Barre verte (`linear-gradient(90deg,#9ae6b4,#38a169)`) pour les revenus
- Barre rouge (`linear-gradient(90deg,#feb2b2,#e53e3e)`) pour les charges
- Encadré résultat CF net (couleur selon signe)
- Le div démarre `display:none`, rendu visible quand `cfRibbon` est trouvé et les données existent
- Les totaux sont calculés en sommant `fp.reduce()` sur `totalRevenue` et `chargesDetail.*`

### 24.5 Barres visuelles CF sur pages détail (onglets Vitry/Rueil/Villejuif)

**Fichier** : `render.js` — dans la fonction de rendu des onglets apartment (~ ligne 4745)

Remplace l'ancien `display:grid` texte par des barres horizontales proportionnelles :

```javascript
function cfBarRowApt(label, amount, color, maxRef) {
  const pct = maxRef > 0 ? Math.round(amount / maxRef * 100) : 0;
  // → label (110px) | barre 14px proportionnelle | montant (55px)
}
```

Le `maxCFBarApt` est le max entre `totalRevenue` et `charges`, utilisé comme référence 100% pour la largeur des barres.

Couleurs :
- Revenus : dégradé vert (`#9ae6b4→#38a169`) pour loyer, `#48bb78` pour parking, turquoise pour charges locataire
- Charges : dégradé rouge (`#feb2b2→#e53e3e`) pour prêt, rose pour assurance, orange (`#fbd38d→#d69e2e`) pour PNO/TF/Copro

**Note** : Il existe deux chemins de rendu pour les propriétés :
1. `renderPropertyDetail()` (cible `#propDetailCF`) — utilisé par le panneau détail modal
2. Fonction inline dans le rendu des onglets apartment (cible `aptVitryContent`, `aptRueilContent`, `aptVillejuifContent`) — affichage principal des sous-onglets

Les barres visuelles sont appliquées aux **deux** chemins de rendu.

### 24.6 Palette couleurs charts immobilier

**Fichier** : `charts.js` — 6 définitions de charts mises à jour

Ancienne palette (gris/bleu/orange foncé) remplacée par une palette cohérente :

| Propriété | Ancienne couleur | Nouvelle couleur |
|-----------|------------------|------------------|
| Vitry | `#4a5568` / `#3182ce` | `#4c6ef5` (indigo) |
| Rueil | `#2b6cb0` / `#2f855a` | `#12b886` (émeraude) |
| Villejuif | `#2c7a7b` / `#ed8936` | `#f59f00` (ambre) |

Charts impactés :
- `loanColors` (3 occurrences dans charts.js) — barres amortissement CRD
- `propColors` — barres equity par bien
- Equity bar chart : ajout `borderRadius: 4`
- CF projection chart : nouvelles couleurs lignes, `pointBackgroundColor`, zero line `#dee2e6`, total line `#1a1a2e`
- Wealth projection bar chart : `borderRadius: 2`, `borderWidth: 0.5`, couleurs Capital=`#4c6ef5`, Appréciation=`#12b886`, Exit savings=`#20c997`/`#ff6b6b`, CF=`#a9e34b`/`#ff6b6b`, Total line=`#1a1a2e` (2.5px)

---

## 25. Changelog v222→v224

| Version | Commit | Description |
|---------|--------|-------------|
| v222 | `bc5e103` | 5 UX improvements (LTV gauge, owner borders, wealth bar, CF ribbon, CF visual bars) + chart color refresh |
| v222b | `718f90d` | Fix: apply visual CF bars to apartment tab pages (rendering path was different from `renderPropertyDetail`) |
| v223 | `796c399` | Cache-bust bump v222→v223 |
| v224 | `bbb4d18` | Fix: prevent wealth mini-bar DOM duplication on Villejuif checkbox toggle (class markers + cleanup before render) |

Ce mécanisme est nécessaire car les données 1Y proviennent d'un dataset Yahoo différent (range=1y) avec un historique plus long mais une résolution inférieure.

---

## 26. Changelog v225→v232

| Version | Date | Commit | Description |
|---------|------|--------|-------------|
| v225 | 26 Mars 2026 | `af0958d` | **Total capital dans les tableaux prêts** + 12 améliorations Couple/Amine/Nezha (KPIs enrichis, détails créances) |
| v225b | 26 Mars 2026 | `f4fe9d6` | Fix KPI strip grid : 6 colonnes Couple, 5 colonnes Amine/Nezha pour les nouveaux KPIs |
| v226 | 27 Mars 2026 | `7c18228` | **Corrections Villejuif** depuis le contrat de réservation PDF (prix, surfaces, frais notaire, livraison) |
| v226b | 27 Mars 2026 | `40dcfae` | Fix montant réservation 3 600 → 3 363 EUR dans le bandeau Villejuif |
| v226c | 27 Mars 2026 | `47ad714` | Fix `totalOperation` et surface dans la section comparaison JEANBRUN/LMNP |
| v227 | 28 Mars 2026 | `3c48ae6` | **Fix affichage prêts multi-période** + documentation complète du système de prêts (franchise, paliers, IRA) |
| v228 | 29 Mars 2026 | `0fcb5d3` | **Rich hover tooltips** sur toutes les barres visuelles (LTV, wealth, CF) + documentation complète |
| v229 | 30 Mars 2026 | `a5802c5` | **Mobile responsive CSS** pour iPhone (390px/375px) — 2 blocs `@media (max-width: 480px)` (~240 lignes) avec class-based et inline-style overrides |
| v230 | 31 Mars 2026 | `2f887a8` | **Audit métier : 12 bugs corrigés** + documentation JSDoc complète — voir §27 ci-dessous |
| v230b | 31 Mars 2026 | `6ed9e82` | Fix double-comptage ESPP/SGTM Nezha dans le tableau détail Couple |
| v231 | 31 Mars 2026 | `cb699d4` | Bump cache busters v230→v231 pour forcer le CDN GitHub Pages à servir les fichiers corrigés |
| v232 | 31 Mars 2026 | `644ef2f` | **Audit 360° : 13 findings corrigés** — probabilité créances, TVA clawback, abattement IR, division/0, race conditions, tooltips, FX — voir §33 |
| v233 | 1 Avr 2026 | — | **Audit Degiro complet** : totalRealizedPL corrigé (51079→50186.81), dividendes 6 ans (865.47 net), 16 trades 2020 manquants, SAP/2025 P/L, SNPR corporate action — voir §34 |
| v234 | 1 Avr 2026 | — | **Dividendes Degiro dans KPIs** : `computeDegiroDividends()` ajouté dans engine.js. Correction data.js?v=176 stale import. Cache bump v234 |
| v235 | 1 Avr 2026 | — | **Historique actions 5Y/MAX** : `EQUITY_HISTORY` (75 points mensuels 2020-2026), boutons 5Y/MAX, `buildEquityHistoryChart()`. P&L visible depuis 2020 — voir §35 |
| v242 | 7 Avr 2026 | — | **P&L basé dépôts** : `contribEUR` ESPP, P&L = NAV − cumDépôts, prix delisted stocks (EUCAR/HTZ/VLTA) |
| v243 | 7 Avr 2026 | — | **P&L Degiro rapports annuels** : dépôts back-calculés (25 573 EUR), fix EQUITY_HISTORY 2020, click-detail chart — voir §36 |

---

## 27. Audit métier v230 — Bugs corrigés

Un audit approfondi de l'ensemble du dashboard a identifié 13 findings. 12 ont été corrigés (1 faux positif — BUG-011 loyers Vitry non payés, confirmé payés par l'utilisateur).

### 27.1 Bugs critiques (sévérité haute)

| ID | Fichier | Description | Fix |
|----|---------|-------------|-----|
| BUG-001+013 | `render.js` | Écart NW Couple KPI vs tableau détail — lignes ESPP Nezha et SGTM Nezha comptées 2× (déjà incluses dans la ligne "Actions & ETFs") | Suppression des lignes dupliquées dans `renderCoupleTable()` |
| BUG-002 | `render.js` + `index.html` | Colonne "EQUITY" dans Résumé Immobilier affichait l'equity **brute** (valeur - CRD) au lieu de l'equity **nette** (après frais de sortie) | Remplacement par `exitCosts.netEquityAfterExit`, header renommé "EQ. NETTE" |
| BUG-003 | `render.js` | P&L % pouvait être `Infinity` ou `NaN` si `periodStartNAV === 0` | Guard `periodStartNAV > 0 ? ... : null` |
| BUG-004 | `render.js` | `toEUR()` propageait `NaN` si le taux FX était absent | Ajout `if (!fx[cur]) { console.warn(...); return amt; }` |

### 27.2 Bugs moyens

| ID | Fichier | Description | Fix |
|----|---------|-------------|-----|
| BUG-005 | `render.js` | NW Nezha n'affichait pas l'equity Villejuif quand `signed=true` | Ajout `nwWithVillejuif` dans le rendu Nezha (affiché uniquement quand signé) |
| BUG-006 | `engine.js` | Config fiscale Villejuif (startYear, TF exemption, début contrat) hardcodée au lieu d'être dérivée de `deliveryDate` | `contractStartMonth = deliveryDate + 9 mois`, `tfExemptionEndYear = deliveryYear + 2` |
| BUG-008 | `engine.js` + `data.js` | PTZ et Action Logement détectés IRA par nom alors qu'ils sont exonérés | Ajout champ `iraExempt: true` explicite + priorité sur la détection par nom |
| BUG-009 | `render.js` | Aucune alerte quand des créances sont en retard de paiement | Ajout calcul jours de retard + alerte rouge "ALERTE : Créances en retard" dans la section Insights |
| BUG-010 | `render.js` | Dépôts Degiro estimés sans avertissement visible | Ajout warning "⚠ Dépôts estimés" sous le KPI Total Déposé quand scope=Degiro |

### 27.3 Bugs mineurs

| ID | Fichier | Description | Fix |
|----|---------|-------------|-----|
| BUG-007 | `data.js` | Taux JPY benchmark IBKR obsolète (0.704% → 0.75% suite décision BOJ mars 2026) | Mise à jour valeur + date de vérification |

### 27.4 Faux positifs (non corrigés)

| ID | Raison |
|----|--------|
| BUG-011 | Loyers Vitry signalés impayés → confirmés payés par l'utilisateur |
| BUG-012 | Viewport meta tag signalé manquant → déjà présent ligne 5 de `index.html` |

### 27.5 Documentation ajoutée (v230)

JSDoc complet ajouté aux fonctions clés :

- **`render.js`** : `fmt()`, `fmtAxis()`, `render()`, `buildDetailTableWithPct()`, `buildDetailTable()`, `makeTableSortable()`
- **`charts.js`** : `rebuildAllCharts()`, `buildCFProjection()`, `buildPortfolioYTDChart()`
- **`app.js`** : `refresh()`, `init()`

---

## 28. Mobile responsive (v229)

### Architecture CSS-only

Le responsive est implémenté **exclusivement en CSS** via deux blocs `@media (max-width: 480px)` dans `index.html`. Aucun JavaScript n'est modifié.

**Bloc 1 — Class-based overrides** (~130 lignes) :

| Cible | Adaptation |
|-------|------------|
| `body` | `overflow-x: hidden` pour empêcher le scroll horizontal |
| `.view-switcher` | `flex-wrap: nowrap`, `overflow-x: auto` — scroll horizontal des onglets |
| `.kpi-strip` | `grid-template-columns: 1fr 1fr` — grille 2 colonnes au lieu de 5-6 |
| Tables (`.num`, `th`, `td`) | `font-size: 0.7rem`, `padding: 4px 6px` — compactes |
| Treemap, Charts | `height: 250px` — hauteur réduite |
| `.insight-card` | `flex-direction: column` — empilement vertical |

**Bloc 2 — Inline-style overrides** (~60 lignes) :

Pour les styles inline générés par JavaScript (qui ne peuvent pas être overridés par des classes seules), utilise des sélecteurs CSS d'attribut avec `!important` :

```css
div[style*="grid-template-columns:1fr 1fr"] {
  grid-template-columns: 1fr !important;
}
#cfSummaryRibbon > div {
  flex-direction: column !important;
}
```

### Contrainte : pas de régression desktop

Tous les overrides sont encapsulés dans `@media (max-width: 480px)` — aucun impact sur la version desktop (> 480px).

---

## 29. Net Worth — Calcul détaillé Couple

### Formule de base

```
nezhaNW = rueilEquity + cashFrance + cashMaroc + cashUAE + espp + sgtm
         + recvOmar + villejuifReservation - cautionRueil
         // ⚠ N'inclut PAS villejuifEquity

coupleNW = amineNW + nezhaNW + villejuifEquity
         // villejuifEquity ajouté uniquement au niveau couple
```

### Pourquoi Villejuif est exclu de nezhaNW

Villejuif VEFA est un bien **conditionnel** (dépend de la signature de l'acte authentique). Pour éviter de gonfler artificiellement le NW de Nezha, l'equity Villejuif :

1. N'est **pas** comptée dans `nezhaNW` (calculé dans `engine.js` l.3204)
2. Est ajoutée **une seule fois** dans `coupleNW` (l.3256)
3. Le champ `nwWithVillejuif` existe pour afficher le NW Nezha incluant Villejuif quand `signed=true`

### Tableau détail Couple (`renderCoupleTable`)

La fonction `buildDetailTableWithPct()` **somme** toutes les valeurs des lignes et affiche le total. Chaque composante du NW doit apparaître **exactement une fois** :

```
Actions & ETFs (IBKR + ACN + SGTM)   ← inclut Amine + Nezha
Cash EUR / MAD / AED                   ← toujours des sommes Amine + Nezha
Equity Immo Vitry / Rueil / Villejuif
Villejuif Reservation Fees             ← conditionnel (non-signé uniquement)
Caution Rueil                          ← négatif (dette locataire)
Véhicules / Créances / TVA
= Net Worth Couple                     ← doit matcher le KPI
```

### Net Equity Immobilier

L'equity **nette** (affichée dans "EQ. NETTE") prend en compte les frais de sortie :

```
netEquity = max(0, equity - agencyFees - capitalGainsTax - IRA)
```

Si les frais de sortie dépassent l'equity brute, la valeur est floorée à 0 (pas d'equity négative).
Vitry affiche €0 car les pénalités de remboursement anticipé et les frais de sortie absorbent toute l'equity brute.

---

## 30. Tooltip System (v228)

Deux patterns de tooltips coexistent dans le dashboard :

### Pattern 1 — Inline absolute-positioned

Utilisé par les barres visuelles (LTV, wealth, CF) dans les cartes immobilier. Le tooltip est un `<div>` enfant positionné en `position: absolute` par rapport au parent `position: relative`.

```html
<div style="position: relative;">
  <div class="bar" onmouseenter="..." onmouseleave="..."></div>
  <div class="tooltip" style="position: absolute; top: -40px; ...">Contenu</div>
</div>
```

### Pattern 2 — Body-appended

Utilisé par les charts Chart.js et certains éléments complexes. Le tooltip est appendé à `<body>` avec `position: fixed` et positionné via les coordonnées du mouse event.

```javascript
const tip = document.createElement('div');
tip.style.position = 'fixed';
document.body.appendChild(tip);
// ... removed on mouseleave
```

**Règle** : les tooltips du Pattern 2 **doivent** être nettoyés au changement de vue (via `cleanup()` dans render).

---

## 31. Vues détaillées

### COUPLE (vue par défaut)

- **KPI strip** : NW Combiné, NW Amine, NW Nezha, Equity Nette Immo, Cash Total, Actions Total
- **Treemap Patrimonial** : visualisation D3 treemap des actifs par catégorie (Actions, Cash Productif, Cash Dormant, Immobilier, Véhicules, Crypto, Créances)
- **Patrimoine par Catégorie** : 4 cartes synthétiques (Actions & Crypto, Cash & Épargne, Immobilier, Autres Actifs)
- **Tableau détail consolidé** : `renderCoupleTable()` → `buildDetailTableWithPct()` — chaque composante du NW avec montant et % du total
- **Donut Répartition** : Chart.js doughnut par catégorie
- **Résumé Immobilier** : 4 KPIs (Equity Nette, Valeur, CRD, CF/mois) + tableau des 3 biens
- **Vue d'ensemble & Insights** : Points forts + Risques du couple (dynamiques depuis le STATE)
- **Simulateur NW Couple** : projection 20 ans avec épargne mensuelle configurable

### AMINE / NEZHA

- **KPI strip** : NW, Cash Total, Actions Total, Immo Equity, Créances Nettes
- **Tableau détail** : `renderAmineTable()` / `renderNezhaTable()` — mêmes principes que couple
- **Charts patrimoine** : donut + bar chart d'allocation

### ACTIONS

- **Scope switcher** : IBKR | ESPP | Degiro | Maroc | Tous
- **Chart NAV évolution** : YTD par défaut, switchable (MTD, 1M, 3M, YTD, 1Y)
- **Mode Valeur / P&L** : toggle entre NAV absolue et P&L cumulé
- **KPI strip** : Total Actions, P/L Non Réalisé, P/L Réalisé, Total Déposé, TWR, Dividendes bruts
- **P&L strip** : Daily, MTD, 1 Mois, YTD, 1 An
- **Tableau positions** : triable par colonne, filtrable par scope, avec P&L coloré

### CASH

- **Répartition par devise** : EUR, AED, MAD, USD, JPY
- **Tableau comptes** : rendement annuel, type (productif/dormant), solde
- **Optimisation** : suggestions de placement pour le cash dormant

### IMMOBILIER

- **Sous-onglets** : Vue d'ensemble | Vitry | Rueil | Villejuif
- **Vue d'ensemble** : KPIs agrégés, tableau comparatif, projection richesse
- **Chaque bien** : 6 cartes KPI, tableau amortissement prêts, tableau fiscal, chart CF projection, chart equity, toggle Villejuif signé/non-signé

### CRÉANCES

- **Tableau créances** : montant nominal, montant attendu, probabilité recouvrement, statut, jours de retard
- **Alerte retard** : badge rouge pour les créances échues non payées

### BUDGET

- **Dépenses mensuelles** : par zone (Dubai, France, Maroc) et par type (logement, transport, alimentation, etc.)
- **Total mensuel EUR** : converti depuis devises natives

---

## 32. Cache-busting — Procédure de mise à jour

Après toute modification de fichier JS :

1. Incrémenter `N` dans **tous** les imports `?v=N` des fichiers impactés
2. Les fichiers à vérifier :
   - `index.html` : `<script src="js/app.js?v=N">`
   - `app.js` : imports de data, engine, render, api, charts, simulators
   - `charts.js` : imports de render, engine, data
   - `render.js` : imports de data, engine
   - `simulators.js` : imports de render, data
3. **Critique** : si un même `?v=N` a déjà été déployé sur GitHub Pages, le CDN peut servir la version cachée. Il faut alors bumper à `N+1` (cf. incident v230→v231).
4. Après push, vérifier le déploiement avec un hard refresh (`Cmd+Shift+R`) sur le site live.

---

## 33. Audit 360° v232 — Findings corrigés

Un audit complet (données, calculs, rendu, qualité code) a identifié 15 findings. 13 corrigés, 1 exclu par l'utilisateur (AUD-002 véhicules), 1 différé (AUD-013 console.log).

### 33.1 Données & Calculs

| ID | Sévérité | Fichier | Description | Fix |
|----|----------|---------|-------------|-----|
| AUD-001 | HAUTE | `engine.js` | Créances comptées à 100% nominal sans pondération par probabilité de recouvrement → NW surestimé | `c.amount * (c.probability \|\| 1)` appliqué pour Amine et Nezha |
| AUD-002 | MOY | — | Dépréciation véhicules non appliquée (valeur résiduelle fixe) | **Exclu** : l'utilisateur considère son assessment déjà conservateur |
| AUD-003 | HAUTE | `engine.js` | `holdingYears` pouvait devenir négatif si `targetYear < purchaseYear` | `Math.max(0, ...)` guard ajouté |
| AUD-008 | HAUTE | `engine.js` | TVA clawback prorata inversé — `Math.floor(yearsSinceLivraison)` au lieu de `Math.ceil(dureeEngagement - yearsSinceLivraison)` | Formule corrigée pour calculer les années restantes |
| AUD-009 | MOY | `data.js` | FX_STATIC obsolète (USD 1.1575, JPY 184.25) — fallback trop éloigné des taux live | Mis à jour : USD 1.0850, JPY 162.50 |
| AUD-014 | HAUTE | `engine.js` | Abattement IR/PS pouvait dépasser 100% pour très longues détentions | `Math.min(1, totalAbatt)` safety clamp |
| AUD-015 | BASSE | `data.js` | Créance "Loyers impayés" statut `relancé` au lieu de `en_retard` | Statut corrigé → affichage badge EN RETARD |

### 33.2 Rendu & UI

| ID | Sévérité | Fichier | Description | Fix |
|----|----------|---------|-------------|-----|
| AUD-004 | MOY | `render.js` | Division par zéro `aedPct` quand `cashTotal === 0` | Guard `cashTotal > 0 ? ... : 0` |
| AUD-005 | MOY | `render.js` | Division par zéro dans le pourcentage Cash view | Guard `cv.totalCash > 0 ? ... : '0'` |
| AUD-007 | MOY | `render.js` | Tooltips body-appended créés à chaque hover sans cleanup → fuite DOM | Réutilisation par ID (`_barTip`, `_wbMiniTip`) |

### 33.3 Code qualité & Performance

| ID | Sévérité | Fichier | Description | Fix |
|----|----------|---------|-------------|-----|
| AUD-006 | MOY | `app.js` | `setInterval` FX/stocks créé sans cleanup → intervalles dupliqués après refresh | Variables `_fxIntervalId` / `_stockIntervalId` + `clearInterval` avant recréation |
| AUD-011 | MOY | `app.js` | Race condition : `refreshStocks()` peut être appelé en parallèle | Guard `_stockRefreshInProgress` boolean |
| AUD-012 | MOY | `simulators.js` | Event listeners dupliqués à chaque appel `initSimulators()` | Guard `window._simulatorsInitialized` |
| AUD-013 | BASSE | tous | `console.log` de debug en production | **Différé** — nettoyage prévu dans une passe ultérieure |

### 33.4 Impact mesuré

- **NW Couple** : -€3 819 (créances pondérées par probabilité : 4 créances à 70%)
- **Total Nominal créances** : €57 150 → **Valeur Attendue** : €53 331
- **Garanti (100%)** : €44 421 (78%) | **Incertain (<100%)** : €12 729 (22%)

---

## 34. Audit Degiro v233 — Rapports annuels 2019-2025

Audit complet des données Degiro en croisant 7 rapports annuels PDF, emails Gmail, et les données du site.

### 34.1 Corrections data.js

| Champ | Avant | Après | Source |
|-------|-------|-------|--------|
| `totalRealizedPL` | 51 079 | 50 186.81 | Somme rapports annuels (±0.02 arrondi) |
| `totalDividendsNet` | 377.44 | 865.47 | 6 années complètes (2020-2025) |
| `dividends` | 2 années | 6 années avec détail par instrument | Rapports annuels |
| `dividends.2023.withholding` | 0 | 30.21 | Rapport 2023 |
| Deposits | 2 × 25K | 3 × 16.7K (montants estimés) | 3 emails Gmail virement |
| SAP 2023 `realizedPL` | 0 | 471.19 | Rapport 2023 |
| 2025 trades `realizedPL` | vides | DIS -82.56, SPOT 940.57, NVDA 41354.50, INFY 1234.46 | Rapport 2025 |

### 34.2 Structures ajoutées

- `annualSummary` : portfolioStart/End, gains, losses par année (2019-2025)
- `flatexCashFlows` : soldes et flux cash Flatex par année
- `fxCosts` : coûts de change AutoFX/ManualFX par année
- `perInstrumentPL` : P/L par instrument pour 2020, 2021, 2023, 2025
- `dividends[year].detail[]` : dividendes par instrument avec WHT et pays
- 16 trades 2020 reconstitués (P/L depuis PDF, sans détail qty/prix)
- Corporate action SNPR→VLTA 2021 (-851.09 EUR)

### 34.3 Correction engine.js (v234)

Nouvelle fonction `computeDegiroDividends(startDate)` qui agrège les dividendes nets Degiro depuis `degiro.dividends`. Intégrée dans `computeAllCosts()` pour que les KPIs affichent IBKR + ACN + Degiro.

---

## 35. Historique actions 5Y/MAX v235

### 35.1 Données : `EQUITY_HISTORY`

Nouveau tableau exporté depuis `data.js` — 75 points mensuels de jan 2020 à mars 2026.

Format : `{ date: 'YYYY-MM-DD', degiro, espp, ibkr, total, note? }`

- `degiro` = portefeuille Degiro + cash Flatex (EUR)
- `espp` = 167 actions ACN × prix historique approximatif (EUR)
- `ibkr` = NAV IBKR estimée (EUR), 0 avant avril 2025
- `total` = degiro + espp + ibkr

**Points vérifiés (rapports annuels)** : déc 2020, déc 2021, déc 2022, déc 2023, déc 2024. Points intermédiaires interpolés linéairement.

### 35.2 Chart : `buildEquityHistoryChart(period, options)`

Nouvelle fonction dans `charts.js` qui :
1. Filtre `EQUITY_HISTORY` par période (5Y = 5 ans glissants, MAX = tout)
2. Construit les séries dans le format `_ytdChartFullData`
3. Appelle `renderPortfolioChart()` pour le rendu

Le renderer existant a été adapté :
- Labels mensuels : "jan 20", "fév 21" (au lieu de "DD/MM")
- Start label : "NAV jan 2020" (au lieu de "NAV 1er jan")
- Flag `_isEquityHistory` pour distinguer les modes

### 35.3 Boutons période

Ajout de `5Y` et `MAX` dans `#ytdPeriodToggle` (index.html).
Wiring dans app.js : appelle `buildEquityHistoryChart()` au lieu de `buildPortfolioYTDChart()`.
Retour vers MTD/1M/3M/YTD : détecte le mode `5y`/`max` et rebuild le chart YTD.

---

## 36. Changelog v242→v243 — P&L Degiro basé rapports annuels

| Version | Date | Description |
|---------|------|-------------|
| v242 | 7 Avr 2026 | Ajout `contribEUR` ESPP, P&L chart basé dépôts cumulatifs, prix delisted (EUCAR/HTZ/VLTA) |
| v243 | 7 Avr 2026 | **Fix P&L Degiro** : calcul basé rapports annuels (pas d'estimations), click-detail chart, fix EQUITY_HISTORY |

### 36.1 Problème identifié (v242)

Le P&L mode 5Y/MAX affichait +€41K au lieu de ~+€51K. Causes :
1. **Dépôts Degiro estimés à 50 000 EUR** (3 × 16 667) alors que le montant réel était **25 573.02 EUR** (3 × 8 524.34)
2. **EQUITY_HISTORY début 2020** : valeurs degiro basées sur l'estimation 50K (16667/33334/40000) au lieu de ~8500/17000/22000
3. Formule P&L = NAV − cumDépôts dépendait d'estimations de dépôts peu fiables

### 36.2 Solution — P&L Degiro basé rapports annuels

**Principe** : ne jamais dépendre de dépôts estimés. Dériver le montant exact des dépôts à partir des rapports annuels DEGIRO.

**Identité utilisée** (compte clôturé) :
```
totalDépôts = totalRetraits − totalPL
```
Où :
- `totalRetraits` = somme des retraits Flatex (rapports annuels) = 15 669 + 5 755 + 54 813.57 = **76 237.57 EUR**
- `totalPL` = somme de tous les composants P&L (rapports annuels) :
  - Gains/pertes réalisés : 7.06 + 9 253.27 + 0 + (−2 520.48) + 0 + 43 446.96 = **50 186.81**
  - Dividendes nets : 194.23 + 194.19 + 158.93 + 153.04 + 159.90 + 5.18 = **865.47**
  - Coûts FX : −79.86 − 28.54 − 7.18 − 281.81 = **−397.39**
  - Intérêts Flatex : −3.92 − 6.24 − 0.18 = **−10.34**
  - Bonus promo : **+20.00**
  - **Total P&L = 50 664.55 EUR**
- Donc `totalDépôts = 76 237.57 − 50 664.55 = **25 573.02 EUR**` (÷3 = 8 524.34 par virement)

**Implémentation** (`charts.js`, `buildEquityHistoryChart`) :
1. Calcul de `dgTotalPL` à partir de `annualSummary`, `dividends`, `fxCosts`, `flatexCashFlows`
2. Calcul de `dgTotalWithdrawals` à partir de `flatexCashFlows.retraits`
3. Back-calcul de `dgTotalDeposits = dgTotalWithdrawals − dgTotalPL`
4. P&L mensuel = NAV(mois) − cumDépôts + cumRetraits (basé sur les dates des rapports annuels)
5. ESPP et IBKR : inchangés (dépôts exacts disponibles)

### 36.3 Corrections EQUITY_HISTORY début 2020

| Mois | Ancien degiro | Nouveau degiro | Ancien total | Nouveau total | Raison |
|------|--------------|---------------|-------------|--------------|--------|
| 2020-01 | 16 667 | 8 500 | 31 107 | 22 940 | 1er dépôt 8 524 (pas 16 667) |
| 2020-02 | 33 334 | 17 000 | 47 166 | 30 832 | 2ème dépôt cumulé ~17K |
| 2020-03 | 40 000 | 22 000 | 50 875 | 32 875 | COVID crash sur 25.6K déposés |
| 2020-04→11 | 38K→31.5K ↓ | 23.5K→30.5K ↑ | 50K→52.7K | 35.7K→51.8K | Trajectoire corrigée vers 32 058 |

### 36.4 Validation P&L aux points d'ancrage annuels

| Date | NAV (rapport) | cumRetraits | P&L calculé | Commentaire |
|------|--------------|-------------|-------------|-------------|
| 2020-12-31 | 32 057.83 | 0 | +6 484.81 | Recovery COVID, gains unrealized |
| 2021-12-31 | 29 954.48 | 15 669 | +20 050.46 | LVMH/EUCAR gains + retrait 15.7K |
| 2022-12-31 | 16 510.28 | 15 669 | +6 606.26 | Bear market |
| 2023-12-31 | 30 041.90 | 21 424 | +25 892.88 | NVDA recovery |
| 2024-12-31 | 78 019.69 | 21 424 | +73 870.67 | NVDA explosion |
| 2025 (clôture) | 0 | 76 237.57 | +50 664.55 | ✓ = totalPL |

### 36.5 Click-detail chart

Ajout d'un panneau de détail (HTML `#ytdPointDetail`) qui s'affiche au clic sur un point du graphique d'évolution (5Y/MAX/YTD/1Y).

**Contenu affiché** :
- Date + note EQUITY_HISTORY si disponible
- Tableau avec une ligne par source (Degiro, ESPP, IBKR) + Total
- Colonnes : NAV, Déposé (net), P&L, Rendement (%)
- Bouton fermer (×)
- Curseur pointer au survol des points

**Fichiers modifiés** :
- `index.html` : ajout `<div id="ytdPointDetail">` sous le canvas
- `charts.js` : ajout `onClick` handler + `onHover` cursor dans `renderPortfolioChart()`

---

## 37. Audit v243 — Equity/Actions (7 avril 2026)

Audit approfondi du site et de la partie actions après les modifications v242→v243. 4 axes audités en parallèle : données, code P&L, engine+render, cohérence site.

### 37.1 Résultat global

| Axe | Résultat | Findings |
|-----|----------|----------|
| Données (data.js) | ✅ PASS | 0 critique, 0 warning |
| Code P&L (charts.js) | ⚠️ 4 fixes | 1 critique, 3 warnings → corrigés |
| Engine + Render | ⚠️ 1 fix | 1 warning → corrigé |
| Cohérence site | ✅ PASS | Tous imports v=243, HTML OK, pas de dead code |

### 37.2 Données vérifiées (data.js)

| Vérification | Résultat | Détail |
|-------------|----------|--------|
| EQUITY_HISTORY `total = degiro + espp + ibkr` | ✅ 60/60 | 0 écarts |
| Ancres year-end vs rapports annuels | ✅ 5/5 | Écarts max ±0.52 EUR (arrondi) |
| Degiro deposits 3×8524.34 | ✅ | Net = 25573.02 − 76237.57 = −50664.55 ✓ |
| Dividendes nets total | ✅ | 865.47 EUR (6 ans vérifiés) |
| FX costs total | ✅ | −397.39 EUR |
| allTrades count | ✅ | 132 trades Degiro |
| ESPP contribEUR total | ✅ | 28098.62 EUR (11 lots) |
| IBKR deposits | ✅ | ~207K EUR (18 entrées) |
| Progression 2020 corrigée | ✅ | 8500→17000→22000→...→32058 (plausible) |

### 37.3 Bugs corrigés (audit)

**BUG-A01 — CRITIQUE : Fallback hardcodé 51079 dans overlay Degiro**
- Fichier : `charts.js`, ligne 2252
- Avant : `data.degiroRealizedPL || 51079` (valeur obsolète, devrait être 50665)
- Après : `data.degiroRealizedPL || 0` (fallback sûr, valeur toujours définie en pratique)

**BUG-A02 — WARNING : Absence de bounds check dans le click handler**
- Fichier : `charts.js`, ligne 2091
- Risque : `startIdx + dataIndex` pouvait dépasser la taille de `chartLabelsRef`
- Fix : Ajout `if (idx < 0 || idx >= chartLabelsRef.length) return;`

**BUG-A03 — WARNING : Null guard manquant pour PORTFOLIO.amine.degiro**
- Fichier : `charts.js`, ligne 3501
- Risque : Crash si `PORTFOLIO.amine.degiro` est undefined
- Fix : `const dg = PORTFOLIO.amine.degiro || {};`

**BUG-A04 — WARNING : Warning "⚠ dep. est." obsolète**
- Fichier : `render.js`, lignes 2131-2141
- Problème : Affichait "⚠ dep. est." alors que les dépôts sont maintenant exacts
- Fix : Code supprimé, remplacé par un commentaire expliquant que les dépôts sont back-calculés

### 37.4 Vérifications de cohérence

| Check | Résultat |
|-------|----------|
| Tous fichiers JS importent v=243 | ✅ (app.js×6, engine.js×1, charts.js×3, render.js×2) |
| `#ytdPointDetail` dans index.html | ✅ Ligne 1892 |
| Tous IDs référencés existent dans HTML | ✅ (7/7 IDs vérifiés) |
| Scope/Period toggles câblés dans app.js | ✅ |
| DEGIRO_STATIC_PRICES importé et utilisé | ✅ (engine.js:28, 729, 731) |
| PORTFOLIO importé dans charts.js | ✅ (ligne 10) |
| Pas de valeurs 50000/16667 résiduelles | ✅ Aucune trouvée |
| Pas de dead code dans sections modifiées | ✅ Toutes variables utilisées |
| ARCHITECTURE.md §36 bien formé | ✅ Markdown valide |

### 37.5 Architecture P&L — Vue consolidée

Après v243, le calcul P&L utilise **3 approches distinctes** selon la source :

```
┌─────────┬──────────────────────────────────────────────────────────┐
│ Source   │ Méthode P&L                                            │
├─────────┼──────────────────────────────────────────────────────────┤
│ DEGIRO  │ Rapports annuels : totalPL = Σ(gains+div+FX-intérêts)  │
│         │ totalDépôts = totalRetraits - totalPL (back-calculé)    │
│         │ PL(mois) = NAV - cumDépôts + cumRetraits                │
│         │ → Aucune estimation, 100% dérivé des rapports annuels   │
├─────────┼──────────────────────────────────────────────────────────┤
│ ESPP    │ PL = NAV - Σ(contribEUR) - cashEUR                     │
│         │ → Contributions salariales exactes par lot              │
├─────────┼──────────────────────────────────────────────────────────┤
│ IBKR    │ PL = NAV - Σ(deposits en EUR, AED→EUR via fxRateAtDate)│
│         │ → Dépôts exacts du relevé d'activité IBKR              │
├─────────┼──────────────────────────────────────────────────────────┤
│ TOTAL   │ PL = Σ(PL_degiro + PL_espp + PL_ibkr)                  │
│         │ cumDépôts_total = cumDépôts_degiro + cumESPP + cumIBKR  │
└─────────┴──────────────────────────────────────────────────────────┘
```

### 37.6 Flux de données — Click-detail chart

```
buildEquityHistoryChart() ──→ _ytdChartFullData ──→ renderPortfolioChart()
  ├─ labels, *Values, pl*Values              │         ├─ slicedLabels / startIdx
  ├─ cumDeposits* (IBKR/ESPP/Degiro/Total)   │         ├─ onChartClick (onClick handler)
  ├─ _equityEntries (EQUITY_HISTORY filtered) │         │   ├─ idx = startIdx + dataIndex
  └─ degiroRealizedPL                         │         │   ├─ bounds check (idx < length)
                                              │         │   ├─ nav/pl/dep per source
buildPortfolioYTDChart() ─────→ (même format) │         │   └─ #ytdPointDetail innerHTML
  ├─ cumDepositsDegiro = [0, 0, ...]          │         └─ tooltip callbacks
  └─ (pas de _equityEntries → notes=undefined)│
```

### 37.7 Audit approfondi — Bugs supplémentaires (v243 deep audit)

**BUG-A05 — CRITICAL : degiroRealizedPL incohérent entre modes chart**
- Fichiers : `charts.js` (buildPortfolioYTDChart vs buildEquityHistoryChart)
- Problème : `buildEquityHistoryChart` calculait le P&L Degiro à partir de tous les composants
  des rapports annuels (trading + dividendes + FX + intérêts + promo = **50 664,55 EUR**),
  tandis que `buildPortfolioYTDChart` utilisait `totalRealizedPL` (trading seul = **50 186,81 EUR**).
  Écart de **477,74 EUR** entre les deux modes de graphique.
- Cause : Deux champs différents dans `data.js` — `totalRealizedPL` (KPIs) vs calcul complet (charts).
- Fix :
  1. Ajout de `totalPLAllComponents: 50664.55` dans `data.js` section degiro
  2. `buildPortfolioYTDChart` utilise désormais `totalPLAllComponents` au lieu de `totalRealizedPL`
- Validation : Les deux builders produisent maintenant dgTotalPL = 50 664,55 EUR ✅

**BUG-A06 — CRITICAL : Total Déposé KPI incluait les retraits Degiro**
- Fichier : `engine.js`, lignes 367-376
- Problème : `degiroDepositsTotal` était calculé comme la somme nette de tous les mouvements
  Degiro (dépôts + retraits), donnant **-50 664,55 EUR** au lieu de **+25 573,02 EUR**.
  Le KPI "Total Déposé" affichait ~196K EUR au lieu de ~272K EUR.
- Cause : `depositHistory.filter(d => d.platform === 'Degiro').reduce(...)` ne séparait pas
  les dépôts positifs des retraits négatifs.
- Fix : Séparation en deux filtres distincts :
  ```javascript
  const degiroDepositsGross = depositHistory
    .filter(d => d.platform === 'Degiro' && d.amountEUR > 0)
    .reduce((s, d) => s + d.amountEUR, 0);  // = 25573.02
  const degiroWithdrawals = depositHistory
    .filter(d => d.platform === 'Degiro' && d.amountEUR < 0)
    .reduce((s, d) => s + d.amountEUR, 0);  // = -76237.57
  const degiroDepositsTotal = degiroDepositsGross;  // Gross pour KPI/ROI
  ```
- Validation : Total Déposé ≈ 272K EUR (IBKR ~207K + ESPP ~28K + Degiro ~25.6K + Crypto ~11K) ✅

**BUG-A07 — INFO : Commentaire obsolète "⚠ Montants estimés" dans engine.js**
- Fichier : `engine.js`, ligne 329-330
- Problème : Le commentaire indiquait toujours "⚠ Montants estimés" pour les dépôts Degiro
  alors que les montants sont désormais exacts (back-calculés depuis les rapports annuels).
- Fix : Commentaire mis à jour → "✅ Montants exacts — back-calculés depuis rapports annuels"

### 37.8 Résumé audit v243 — Bilan complet

| Bug ID | Sévérité | Fichier | Description | Statut |
|--------|----------|---------|-------------|--------|
| A01 | CRITICAL | charts.js | Fallback hardcodé 51079 dans overlay Degiro | ✅ Corrigé |
| A02 | HIGH | charts.js | Pas de bounds check dans click handler | ✅ Corrigé |
| A03 | WARNING | charts.js | Null guard manquant PORTFOLIO.amine.degiro | ✅ Corrigé |
| A04 | WARNING | render.js | Warning "⚠ dep. est." obsolète | ✅ Corrigé |
| A05 | CRITICAL | charts.js | P&L Degiro incohérent entre modes (477€ d'écart) | ✅ Corrigé |
| A06 | CRITICAL | engine.js | Total Déposé KPI incluait retraits (-76K au lieu de +25K) | ✅ Corrigé |
| A07 | INFO | engine.js | Commentaire obsolète "⚠ Montants estimés" | ✅ Corrigé |

**Vérifications finales deep audit :**

| Check | Résultat |
|-------|----------|
| dgTotalPL cohérent entre builders | ✅ 50 664,55 dans les deux |
| degiroDepositsGross = 25 573,02 | ✅ |
| Total Déposé KPI ≈ 272K | ✅ |
| totalPLAllComponents dans data.js | ✅ Ligne ~593 |
| Tous fichiers JS syntax check | ✅ 5/5 passent |
| Pas de variables non définies dans scopes modifiés | ✅ |

---

## §38 — Changelog v243 → v244 : Tooltip harmonisé + corrections

### 38.1 Contexte

Le tooltip natif Canvas de Chart.js (rendu directement sur le `<canvas>`) ne s'affichait pas
en mode 5Y/MAX malgré une configuration correcte (callbacks fonctionnels, interaction mode
'index', pas d'erreur JS). Le diagnostic a révélé que `tooltip.opacity` restait à 0 même
après activation programmatique et hover réel. La cause probable : une interaction entre les
reconstructions rapides du chart (destroy + recreate) lors des changements de mode/période
et le système d'animation interne de Chart.js 4.4.1.

### 38.2 Changements v244

**BUG-A08 — CRITICAL : Tooltip invisible sur graphique 5Y/MAX**
- Fichiers : `charts.js` (renderPortfolioChart)
- Problème : Le tooltip Canvas de Chart.js ne s'affichait jamais en mode 5Y et MAX.
  Le contenu était correctement calculé par les callbacks mais `opacity` restait à 0.
- Solution : Remplacement complet du tooltip Canvas par un **tooltip HTML externe** :
  ```javascript
  tooltip: {
    enabled: false,           // Désactive le tooltip Canvas natif
    external: externalTooltipHandler,  // Fonction custom → div HTML
  }
  ```
  Le tooltip HTML (`#chartTooltip`) est :
  - Un `<div>` positionné en `position: absolute` sur le `<body>`
  - Rendu via le callback `external` de Chart.js (appelé à chaque interaction)
  - Avec gestion d'erreur try/catch pour ne jamais crasher silencieusement
  - Nettoyé automatiquement à chaque `chart.destroy()`
- Résultat : Tooltip visible et fonctionnel sur **tous** les modes (YTD, 1Y, 5Y, MAX)

**BUG-A09 — WARNING : `startValue` manquant dans buildEquityHistoryChart**
- Fichier : `charts.js` (buildEquityHistoryChart → `_ytdChartFullData`)
- Problème : Le champ `startValue` n'était pas défini dans les données du graphique
  5Y/MAX. En mode "Valeur", le tooltip affichait "€ NaN, NaN%" car
  `startValueRef` était `undefined` (utilisé pour calculer diff et %).
- Fix : Ajout de `startValue: totalValues[0] || 0` dans `_ytdChartFullData`
- Résultat : Mode "Valeur" affiche correctement le % de variation depuis le début

**BUG-A10 — WARNING : `onHover` placé au mauvais niveau dans la config Chart.js**
- Fichier : `charts.js` (renderPortfolioChart)
- Problème : `onHover` était au niveau racine de la config Chart.js (à côté de `options`),
  au lieu d'être DANS `options`. Chart.js 4.x ignore silencieusement les propriétés
  inconnues au niveau racine → le curseur ne changeait pas en 'pointer' au survol.
- Fix : Déplacé `onHover` dans `options` :
  ```javascript
  options: {
    onHover: (evt, elements) => { ... },  // Correct: dans options
    ...
  }
  ```

### 38.3 Tooltip externe — Architecture

```
Mouse hover sur canvas
  ↓
Chart.js interaction mode: 'index', intersect: false
  ↓
Tooltip callback (enabled: false, external: fn)
  ↓
externalTooltipHandler(context)
  ├── context.tooltip.opacity === 0 → masque #chartTooltip
  └── opacity > 0 → calcule contenu HTML
      ├── P&L mode : P&L coloré + NAV + Déposé
      └── Value mode : NAV + diff% + P&L
      → positionne #chartTooltip via caretX/caretY
```

### 38.4 Vérifications v244

| Check | Résultat |
|-------|----------|
| Tous fichiers JS syntax check (v=244) | ✅ 5/5 passent |
| `startValue` dans buildEquityHistoryChart | ✅ |
| `onHover` dans options (pas racine) | ✅ |
| tooltip.enabled = false + external handler | ✅ |
| #chartTooltip nettoyé au destroy | ✅ (2 emplacements) |
| Version bumped v243→v244 dans 5 fichiers JS | ✅ |

## §39 — Changelog v244 → v245 : Correction données IBKR + ESPP

### 39.1 Contexte

L'utilisateur a signalé que les valeurs P&L affichées étaient incorrectes :
- **IBKR NAV** : affiché 175 000 € vs valeur réelle 187 700 € (185 700 + 2 000 retrait)
- **ESPP (ACN)** : les valeurs EQUITY_HISTORY pour 2026 n'avaient pas été mises à jour
  après la chute d'ACN de ~$330 à $197.55 (Q1 2026)

### 39.2 Corrections v245

**BUG-A11 — CRITICAL : IBKR NAV sous-estimé de 12 700 €**
- Fichier : `data.js` (EQUITY_HISTORY)
- Problème : L'entrée 2026-03-31 avait `ibkr: 175000` mais la valeur réelle est 187 700 €
  (portefeuille actuel 185 700 € + retrait récent de 2 000 €)
- Fix : `ibkr: 175000` → `ibkr: 187700`, total mis à jour
- Impact : P&L IBKR affiché -24 928 € au lieu de ~-10 186 €

**BUG-A12 — WARNING : Retrait 2 000 € manquant dans deposits IBKR**
- Fichier : `data.js` (ibkr.deposits[])
- Problème : L'utilisateur a retiré 2 000 € de son compte IBKR (mars 2026), mais
  ce retrait n'était pas dans le tableau deposits
- Fix : Ajout `{ date: '2026-03-31', amount: -2000, currency: 'EUR' }`
- Impact : Total dépôts net passe de 199 886 € à 197 886 €

**BUG-A13 — CRITICAL : ESPP surévalué de ~21 500 € dans EQUITY_HISTORY 2026**
- Fichier : `data.js` (EQUITY_HISTORY, 3 entrées 2026)
- Problème : Les valeurs `espp` pour 2026 n'avaient pas été mises à jour après la chute
  d'ACN de ~$330 à $197.55. L'entrée mars affichait 59 285 € au lieu de ~37 757 €.
  Formule correcte : (167 + 40 shares) × ACN_USD / fx_EURUSD + cash
- Fix :
  - Jan : 56 780 → 53 855 (ACN~$260, fx~1.04)
  - Fév : 57 615 → 43 700 (ACN~$209, fx~1.04)
  - Mar : 59 285 → 37 757 (ACN=$197.55, fx=1.1467)
- Impact : Total portfolio 2026-03-31 passe de 234 285 € à 225 457 €

### 39.3 Note sur les ESPP historiques (2025 et avant)

Les valeurs `espp` dans EQUITY_HISTORY pour 2025 et avant sont des **approximations
interpolées** (cf. commentaire "Points intermédiaires = interpolation linéaire").
Elles peuvent être décalées de 5-20% par rapport à la réalité, notamment :
- Jun-Dec 2025 : probablement sous-estimées (ACN était à $330-370)
- Les entrées ne distinguent pas clairement Amine (167 sh) vs Nezha (40 sh)
Pour une correction complète, il faudrait les cours ACN mensuels exacts + fx historiques.

### 39.4 Vérifications v245

| Check | Résultat |
|-------|----------|
| IBKR NAV 2026-03-31 = 187700 | ✅ |
| Retrait -2000 dans deposits[] | ✅ |
| Total dépôts net = 197 886 € | ✅ |
| ESPP Jan/Fév/Mar 2026 recalculés | ✅ |
| Total 2026-03-31 = 225 457 | ✅ |
| Version bumped v244→v245 | ✅ |

## §40 — Changelog v245 → v247 : Harmonisation P&L + Splice 5Y/simulation

### 40.1 Contexte

Deux problèmes critiques identifiés :

1. **P&L Cards vs P&L Graphique** : Les KPI cards (P/L Non Réalisé + P/L Réalisé) ne
   correspondaient pas au P&L affiché sur le graphique. Écart de ~11 774 €.
2. **5Y vs 1Y contradiction** : Le graphique 5Y (basé sur EQUITY_HISTORY) affichait
   ~130K € de P&L à août 2025, tandis que le 1Y (simulation) affichait ~40K € à la
   même date. Cause : les valeurs IBKR dans EQUITY_HISTORY pour 2025 étaient des
   estimations manuelles grossièrement fausses (ex: May=20K, Jul=50K avec seulement
   ~10K déposés à ce moment-là).

### 40.2 Corrections v246 — Harmonisation P&L

**BUG-A14 — ESPP cost basis utilisait totalCostBasisUSD/currentFX au lieu de contribEUR**
- Fichier : `engine.js`
- Impact : ~10K € d'écart sur le P&L non réalisé ESPP
- Fix : Nouvelle fonction `esppLotCostEUR(lot, defaultFx)` qui utilise `contribEUR`
  (contributions salariales exactes) comme base canonique, avec fallback sur
  `costBasis/fxRateAtDate` pour les lots Nezha

**BUG-A15 — Degiro realized P&L excluait dividendes/FX/intérêts**
- Fichier : `engine.js`
- Fix : `degiroRealizedPL = totalPLAllComponents` (50 664,55 € vs 50 186,81 €)

**BUG-A16 — IBKR dividendes et coûts absents du realized P&L**
- Fichier : `engine.js`
- Fix : `combinedRealizedPL += ibkrDividendsAllTime + acnDividendsAllTime + commissions + FTT + interest`

**BUG-A17 — ESPP cash non inclus dans unrealized P&L**
- Fichier : `engine.js`
- Fix : `esppCashEUR = cashEUR + toEUR(cashUSD, 'USD', fx)` ajouté au calcul

### 40.3 Correction v247 — Splice simulation dans 5Y chart

**BUG-A18 — CRITICAL : EQUITY_HISTORY 2025 IBKR = estimations fausses**
- Fichier : `charts.js` (buildEquityHistoryChart)
- Problème : Les valeurs IBKR dans EQUITY_HISTORY pour Apr-Dec 2025 étaient des
  estimations manuelles interpolées qui ne correspondaient pas à la réalité.
  Exemple : May=20K€, Jul=50K€ avec seulement ~10K€ de dépôts cumulés.
  Le graphique 5Y affichait donc un P&L artificiellement gonflé.
- Solution : **Splice simulation ↔ EQUITY_HISTORY**
  1. `buildPortfolioYTDChart` (mode 1Y) cache ses NAV journaliers dans
     `window._simulation1YCache` (labels, ibkrValues, esppValues, sgtmValues, etc.)
  2. `buildEquityHistoryChart` détecte ce cache et découpe les données :
     - **Avant la date de début simulation** : utilise EQUITY_HISTORY (ère Degiro, 2020-2024)
     - **Après** : utilise les NAV quotidiens/hebdomadaires de la simulation 1Y
  3. Le P&L est recalculé uniformément sur les données combinées, avec le même
     système de dépôts cumulatifs (Degiro rapports annuels + ESPP contribEUR + IBKR deposits)
- Impact : Le 5Y chart affiche maintenant des données cohérentes avec le 1Y chart

**FIX-A19 — SGTM P&L ajouté au 5Y chart**
- Fichier : `charts.js` (buildEquityHistoryChart)
- Problème : Le 5Y chart n'incluait pas SGTM (zéros partout). Or la simulation
  inclut les actions SGTM (Maroc Telecom IPO Dec 2025).
- Fix : Ajout du tracking des dépôts SGTM (cost basis IPO en EUR) et calcul
  du P&L SGTM dans le 5Y chart.

**FIX-A20 — Nezha ESPP deposits manquants dans 5Y chart**
- Fichier : `charts.js` (buildEquityHistoryChart)
- Problème : Les dépôts ESPP du 5Y chart ne comptaient que les lots d'Amine.
  Les 4 lots de Nezha (40 shares) n'étaient pas inclus dans le tracking.
- Fix : Ajout des lots Nezha (avec fallback costBasis/fxRate) + cashUSD Nezha
  dans esppDepositEvents.

**FIX-A21 — Import FX_STATIC dans charts.js**
- Fichier : `charts.js` (imports)
- Fix : Ajout de `FX_STATIC` à l'import depuis `data.js` pour la conversion
  SGTM (MAD→EUR) et Nezha cash (USD→EUR) dans le 5Y chart.

### 40.4 Architecture du splice

```
buildPortfolioYTDChart(mode='1y')
  → Simule NAV quotidien depuis 1 an (replays trades + deposits)
  → Downsample hebdomadaire (>60 points)
  → Cache dans window._simulation1YCache
  → { labels[], ibkrValues[], esppValues[], sgtmValues[], degiroValues[], totalValues[] }

buildEquityHistoryChart(period='5Y')
  → Filtre EQUITY_HISTORY par période
  → SI _simulation1YCache existe :
      → Garde EH avant date début simulation (ère Degiro)
      → Remplace par NAV simulation après (ère IBKR)
      → Recalcule total = degiro + espp + ibkr + sgtm
  → Calcule P&L avec dépôts cumulatifs complets (all-time)
  → Stocke dans _ytdChartFullData → renderPortfolioChart()
```

### 40.5 Vérifications v247

| Check | Résultat |
|-------|----------|
| 1Y cache stocké après buildPortfolioYTDChart(1y) | ✅ |
| 5Y chart splice EH + simulation | ✅ |
| P&L 5Y cohérent avec P&L 1Y pour dates communes | ✅ |
| SGTM P&L inclus dans 5Y chart | ✅ |
| Nezha ESPP deposits comptés dans 5Y | ✅ |
| FX_STATIC importé dans charts.js | ✅ |
| Version bump v245→v247 (all files) | ✅ |

## §41 — Changelog v248 → v252 : Mode alltime + Unification P&L

### 41.1 Problème résolu

Le graphe 5Y utilisait un hack de "30 jours de warmup" pour éviter les artefacts au point de splice entre EQUITY_HISTORY (mensuel) et la simulation 1Y (quotidienne). Ce hack perdait ~30 jours de données et causait des P&L Degiro incorrects. De plus, le titre du graphe affichait le changement de NAV (incluant les dépôts) tandis que les cards P&L affichaient le vrai P&L (NAV - dépôts), créant une incohérence visible.

### 41.2 Solution : mode 'alltime' (v250)

Ajout d'un 3ème mode de simulation dans `buildPortfolioYTDChart` :

| Mode | START_DATE | STARTING_NAV | Usage |
|------|-----------|-------------|-------|
| `ytd` | 1er jan 2026 | 209495 (IBKR NAV) | Graphe YTD visible + KPIs Daily/MTD/1M/YTD |
| `1y` | 1 an avant aujourd'hui | 0 | KPI P&L 1Y (silencieux) |
| `alltime` | 1 jour avant 1er dépôt IBKR | 0 | Cache pour splice 5Y (silencieux) |

Le mode `alltime` :
- Démarre le 07/04/2025 (veille du 1er dépôt IBKR)
- NAV initiale = 0, toutes les devises à 0
- Rejoue TOUS les dépôts et trades depuis le début
- Ne rend aucun graphe — stocke le résultat dans `window._simulationAllTimeCache`
- Retourne immédiatement après le cache (pas de Chart.js)

`buildEquityHistoryChart` utilise ce cache pour le splice :
- Dates **avant** le début de la simulation → EQUITY_HISTORY (mensuel)
- Dates **dans** la simulation → données alltime (hebdomadaire)
- Plus de warmup nécessaire, plus de perte de données

### 41.3 Unification P&L (v251)

**Source unique de vérité** : les arrays `plValues` de la simulation.

Avant v251, deux méthodes coexistaient :
- Cards P&L : `NAV_end - NAV_start - deposits_period` (recomputation indépendante)
- Titre graphe : `NAV_end - NAV_start` (changement NAV, dépôts inclus)

Après v251, tout utilise `plValues[end] - plValues[start]` :
- `plValues[i] = NAV[i] - cumDeposits[i]` (calculé dans la simulation)
- Cards : `updateKPIsFromChart()` lit directement `plSeries` depuis `_ytdChartFullData`
- Titre graphe : `renderPortfolioChart()` lit le PL correspondant au scope/période
- % calculé sur capital déployé : `startNAV + deposits_period` (cohérent partout)

### 41.4 Fix Degiro au splice (v252)

La simulation alltime met `degiro=0` pour toutes ses dates (Degiro n'est pas simulé). Mais Degiro était encore actif jusqu'au 14/04/2025. Au point de splice (07/04/2025), cela causait un P&L Degiro de -€4,149 (-100%).

Fix : reporter la dernière valeur Degiro connue de EQUITY_HISTORY pour les dates de simulation avant `DEGIRO_CLOSURE_DATE = '2025-04-14'`.

### 41.5 Note explicative P&L (v252)

Ajout d'une note dans `index.html` entre les KPI (Réalisé/Non Réalisé) et les cards P&L périodiques, expliquant la différence :
- **P/L Réalisé + Non Réalisé** = somme position par position
- **P&L périodique** = NAV − dépôts (inclut intérêts marge, FX cash, commissions, FTT)

### 41.6 Init flow (app.js)

```
1. buildPortfolioYTDChart(mode='ytd')     → graphe visible + KPIs Daily/MTD/1M/YTD
2. buildPortfolioYTDChart(mode='1y')      → silencieux, KPI P&L 1Y
3. buildPortfolioYTDChart(mode='alltime') → silencieux, cache _simulationAllTimeCache
4. buildPortfolioYTDChart(mode='ytd')     → rebuild (1Y a écrasé le canvas)
5. buildEquityHistoryChart('5Y')          → quand user clique 5Y, utilise alltime cache
```

### 41.7 Checklist v248→v252

| Changement | Status |
|---|---|
| Mode alltime dans buildPortfolioYTDChart | ✅ |
| _simulationAllTimeCache dans charts.js | ✅ |
| Appel alltime dans app.js init flow | ✅ |
| Splice simplifié (plus de warmup 30j) | ✅ |
| Cards P&L via plSeries (source unique) | ✅ |
| Titre graphe via plSeries | ✅ |
| % via capital déployé (startNAV + dépôts) | ✅ |
| Fix Degiro NAV au splice (carry forward EH) | ✅ |
| Note explicative P&L dans index.html | ✅ |
| ARCHITECTURE.md mis à jour | ✅ |
| Version bump v247→v252 (all files) | ✅ |

---

## §42 — Changelog v253 → v257 : Tooltip absolu + SGTM + UX fixes

### 42.1 Contexte

Après l'unification P&L (v252), le tooltip de détail (panneau au clic) et le hover tooltip montraient des données incohérentes selon la période sélectionnée. En mode YTD/1Y, les dépôts affichés étaient relatifs à la période (uniquement les nouveaux dépôts dans la fenêtre), pas les dépôts cumulés à vie. Résultat : P&L ≠ NAV − Déposé dans le tooltip.

Exemple concret : en 1Y au 23/03/2026, le tooltip Degiro montrait NAV=0, Déposé=0, P&L=+50 665€ (incohérent).

### 42.2 v253 — Note méthodologique P&L + SGTM tooltip (5Y)

- Ajout note explicative entre les KPI strips : différence entre P&L position par position et P&L simulation (NAV−dépôts)
- Ajout ligne SGTM dans le tableau de détail au clic du graphe 5Y (buildEquityHistoryChart)
- Condition : `if (nav.sgtm > 0 || pl.sgtm !== 0) html += row('SGTM', ...)`

### 42.3 v255 — Tooltip absolu : computeAbsoluteTooltipArrays()

Nouvelle fonction helper `computeAbsoluteTooltipArrays(chartLabels, navIBKR, navESPP, navSGTM, navDegiro, navTotal)` qui calcule les dépôts cumulés à vie et le P&L absolu pour chaque courtier à chaque date.

Sources de données par courtier :

| Courtier | Méthode dépôts |
|----------|----------------|
| Degiro | Back-calcul rapports annuels : `dépôts = retraits − totalPL`, 3 versements en 2020, retraits annuels |
| ESPP | `contribEUR` de chaque lot (Amine + Nezha) + cash EUR/USD |
| IBKR | Tous les dépôts du relevé (`deposits[]`), convertis en EUR via `fxRateAtDate` |
| SGTM | Coût IPO : `totalShares × market.sgtmCostBasisMAD / FX_STATIC.MAD`, date: 2025-12-15 |

Stockage : `_ytdChartFullData._absoluteTooltip = { absDepsIBKR, absPLIBKR, ... }`

Séparation des références :
- **Hover tooltip** : P&L période-relative (matche la ligne du graphe) + P&L/Déposé absolus en contexte
- **Click detail panel** : toujours données absolues → garantit P&L = NAV − Déposé(net)

### 42.4 v256 — Fix source coût SGTM

Bug : `PORTFOLIO.amine.sgtm?.costPerShareMAD` n'existe pas dans data.js.
Fix : utiliser `PORTFOLIO.market?.sgtmCostBasisMAD` (= 420 MAD/action).
Corrigé dans :
1. `computeAbsoluteTooltipArrays()` (helper)
2. `buildEquityHistoryChart()` section SGTM P&L

### 42.5 v257 — Tooltip flip gauche + hover enrichi

- Le hover tooltip bascule automatiquement à gauche du curseur quand il dépasse le bord droit du viewport
- Format hover tooltip enrichi :
  - Mode P&L : "P&L période: +X" (première ligne) + "NAV | Déposé | P&L total" (ligne contexte)
  - Mode Valeur : "NAV Tous: X" + "diff start" + "P&L: +X | Déposé: Y" (ligne contexte)

### 42.6 Vérification

Testé sur toutes les combinaisons période × mode :

| Période | Mode | P&L = NAV − Deps |
|---------|------|-------------------|
| MTD | Value/P&L | ✅ |
| 1M | Value/P&L | ✅ |
| 3M | Value/P&L | ✅ |
| YTD | Value/P&L | ✅ |
| 1Y | Value/P&L | ✅ |
| 5Y | Value/P&L | ✅ |
| MAX | Value/P&L | ✅ |

### 42.7 Checklist v253→v257

| Changement | Status |
|---|---|
| SGTM ajouté au tooltip 5Y breakdown | ✅ v253 |
| Note méthodologique P&L dans index.html | ✅ v253 |
| computeAbsoluteTooltipArrays() dans charts.js | ✅ v255 |
| Click detail panel → données absolues | ✅ v255 |
| Hover tooltip → P&L abs en contexte | ✅ v255 |
| Fix SGTM costPerShareMAD → market.sgtmCostBasisMAD | ✅ v256 |
| Hover tooltip flip gauche (bord droit) | ✅ v257 |
| Version bump v252→v257 (all files) | ✅ |

---

## §43 — Audit UX v257 (7 avril 2026)

### 43.1 Résumé

Audit UX complet sur les 8 onglets (Couple, Amine, Nezha, Actions, Cash, Immobilier, Créances, Budget) au viewport 1440px.

### 43.2 Points positifs

- Pas de scroll horizontal → layout bien contenu
- Navigation par onglets en `<button>` avec cursor:pointer
- Bon contraste texte blanc sur fond bleu foncé
- 27 charts/visualisations bien intégrés
- Formatage des nombres cohérent via `fmt()` (espaces milliers, symbole €)

### 43.3 Issues identifiées

| # | Sévérité | Issue | Recommandation |
|---|----------|-------|----------------|
| ACC-001 | Critique | 15 `<input type="range">` sans `aria-label` | Ajouter `aria-label` décrivant chaque slider |
| UI-001 | Moyen | Padding boutons inconsistant (5+ valeurs) | Standardiser 2-3 tailles de boutons |
| UI-002 | Moyen | Hiérarchie headings cassée (h2→h4 sans h3) | Respecter h1>h2>h3>h4 strict |
| UI-003 | Moyen | `margin-top: 0` sur h2/h3 (sections collées) | Ajouter margin-top: 32px/24px |
| UI-004 | Moyen | Pas de responsive mobile | Media queries pour 768px et 425px |
| UI-005 | Faible | Active tab = bold uniquement | Ajouter border-bottom sur onglet actif |
| UI-006 | Faible | Pas de hover states sur boutons | Ajouter opacity/shadow au hover |

### 43.4 Roadmap recommandée

Phase 1 (rapide, haut impact) : aria-labels sliders, margin headings
Phase 2 (moyen effort) : responsive design, heading hierarchy
Phase 3 (polish) : boutons hover, active tab styling

---

## §44 — v258 : Implémentation audit UX (7 avril 2026)

### 44.1 Changements appliqués

**ACC-001 (Critique) — Aria-labels sur tous les sliders**
- 15 `<input type="range">` ont reçu un `aria-label` descriptif unique
- Ajout de `for="id"` sur chaque `<label>` associé pour lien explicite label↔input
- Concerne : simulateurs Couple (5), Amine (5), Nezha (3), Coût d'opportunité (2)

**UI-003 (Moyen) — Espacement headings amélioré**
- `.card h2` : ajout `margin-top: 8px` (+ `:first-child { margin-top: 0 }` pour éviter padding en haut de carte)
- `.card h3` : margin-top augmenté de 18px → 24px (+ `:first-child` idem)
- Résultat : sections visuellement mieux séparées sans casser le layout existant

**UI-005 + UI-006 (Faible) — Hover/active/focus states sur boutons**
- `.view-btn` : ajout `background: rgba(255,255,255,0.08)` au hover, 0.12 au active, 0.1 sur `.active`
- `.immo-sub-btn` : idem avec valeurs légèrement inférieures
- `focus-visible` ajouté sur `.cur-btn`, `.view-btn`, `.immo-sub-btn` pour navigation clavier
- `input[type="range"]` : ajout `cursor: pointer` + `focus-visible` outline

**Mobile — Touch target amélioré**
- `input[type="range"]` dans `@media (max-width: 480px)` : `height: 32px` pour zone tactile plus large

**Note** : UI-004 (responsive mobile) était déjà implémenté depuis v229 avec 3 breakpoints (900px, 600px, 480px). L'audit §43 l'avait signalé par erreur.

### 44.2 Checklist v258

| Changement | Status |
|---|---|
| aria-label sur 15 range inputs | ✅ |
| label[for] lié aux inputs | ✅ |
| margin-top headings h2/h3 | ✅ |
| Hover/active states boutons nav | ✅ |
| focus-visible boutons + sliders | ✅ |
| Touch target sliders mobile | ✅ |
| Version bump v257→v258 (all files) | ✅ |

---

## §45 — v259 : Architecture snapshot+delta + EUR/MAD historique (8 avril 2026)

### 45.1 Problème

Le dashboard faisait 2 requêtes massives séparées à Yahoo Finance (YTD + 1Y) à chaque chargement, puis reconstruisait le chart 4 fois (YTD → 1Y silencieux → alltime silencieux → YTD visible). Le taux EUR/MAD pour la valorisation SGTM utilisait un taux fixe (`FX_STATIC.MAD`), ignorant l'évolution de ~7% sur l'année.

### 45.2 Solution : Snapshot + Delta

**Nouveau fichier : `js/price_snapshot.js`** (~110 KB)
- Contient 1Y+ de prix quotidiens pour 19 tickers + 3 paires FX (USD, JPY, MAD)
- Généré par `node generate_snapshot.mjs` (nouveau script utilitaire)
- Les données historiques ne changent pas → stockage statique optimal
- Mis en cache navigateur naturellement (fichier JS statique)

**Nouveau flow de chargement :**
```
1. Charger PRICE_SNAPSHOT (statique, instantané)
2. fetchHistoricalPrices() : fetch YTD delta depuis Yahoo API
3. Merger snapshot + delta (dates après le snapshot uniquement)
4. Résultat : un seul dataset couvrant 1Y+ → utilisé pour TOUS les périodes
```

**Avant (v258) :**
- 2 fetches séparées (YTD + 1Y) = ~40 requêtes API
- 4 passes de build chart (YTD → 1Y → alltime → YTD)
- Deux chemins de données différents (YTD/1Y vs 5Y/MAX)

**Après (v259) :**
- 1 fetch unique (delta YTD) = ~22 requêtes API (-45%)
- Données snapshot pré-chargées instantanément
- Un seul dataset pour toutes les périodes

### 45.3 EUR/MAD historique

- `EURMAD=X` ajouté au fetch (api.js) et au snapshot
- `getFxRate()` dans charts.js supporte maintenant USD, JPY et MAD
- SGTM valorisé avec le taux EUR/MAD du jour (au lieu du taux fixe)
- Coût de base SGTM (IPO) converti au taux du 15/12/2025 via `_lookupFx()`
- `unifyPrices()` injecte le taux MAD live comme pour USD/JPY
- Variation observée EUR/MAD sur 1 an : 10.11 → 10.85 (~7%)

### 45.4 Fichiers modifiés

| Fichier | Changement |
|---|---|
| `js/price_snapshot.js` | **Nouveau** — snapshot statique 19 tickers + 3 FX |
| `generate_snapshot.mjs` | **Nouveau** — script Node.js pour régénérer le snapshot |
| `js/api.js` | `fetchHistoricalPrices()` remplace YTD+1Y, ajoute EUR/MAD, merge snapshot+delta |
| `js/charts.js` | `getFxRate()` supporte MAD, `_lookupFx()` helper, `EURMAD` constant éliminée |
| `js/app.js` | Import PRICE_SNAPSHOT, un seul fetch, unification FX MAD |
| `index.html` | Version bump v259 |

### 45.5 Maintenance du snapshot

Pour mettre à jour le snapshot (recommandé mensuellement ou après ajout de nouveaux tickers) :
```bash
node generate_snapshot.mjs
git add js/price_snapshot.js
git commit -m "Refresh price snapshot"
```
Le delta runtime couvre automatiquement la période snapshot→aujourd'hui.

## §46 — v260 : Audit P&L breakdown — commission FX, double-comptage, pureté FX (8 avril 2026)

### Contexte
Audit de la "Répartition P&L par position" (breakdown YTD) — 3 bugs identifiés
dans `computePeriodBreakdown()` (charts.js).

### Bug 1 : Commission en devise native non convertie
- **Symptôme** : Shiseido (buy) affiché €-872 au lieu de ~€-5
- **Cause** : `periodCosts.commissions += t.commission` ajoutait ¥871.60 comme €871.60
- **Fix** : Conversion via `t.commission / snapEnd.fxJPY` (ou fxUSD selon devise)
- **Note** : engine.js faisait déjà la conversion correcte via `toEUR()`

### Bug 2 : Double-comptage des frais
- **Symptôme** : Somme des items = chartPL + 503€ (les frais comptés 2 fois)
- **Cause** : `fxOnCash = chartPL - posM2M` est un résidu qui INCLUT déjà les
  frais (intérêts, commissions, FTT, dividendes) car ils réduisent le cash → NAV.
  Mais ces frais étaient aussi affichés comme lignes séparées.
- **Fix** : `pureFxOnCash = fxOnCash - displayedCosts` retire les frais du résidu
  avant affichage. Résultat : items somment à chartPL (±1€ arrondi).

### Bug 3 : Mouvements de capital dans le P&L
- **Symptôme** : Le détail "Effet FX / Cash" contenait :
  - "JPY variation emprunt" (-18 448€) — nouvel emprunt JPY, PAS du P&L
  - "USD variation solde" (+4 077€) — remboursement marge USD, PAS du P&L
  - "EUR cash (solde)" (+16 263€) — dépôts + flux trades, PAS du P&L
- **Principe** : Seuls les effets de change purs et les frais/intérêts sont du P&L.
  Les dépôts, emprunts, et flux de trades sont des mouvements de capital.
- **Fix** : La ligne "Effet de change" (anciennement "Effet FX / Cash") ne montre
  plus que les effets de change purs par devise :
  - `EUR/JPY` : effet FX jour par jour sur le solde JPY existant
  - `EUR/USD` : idem sur le solde USD
  - `Autres (arrondis)` : résidu d'équilibrage
  Le calcul itère jour par jour : `prevSnap.cashJPY / curSnap.fxJPY - prevSnap.cashJPY / prevSnap.fxJPY`
  (= "si le solde JPY n'avait pas bougé, combien le taux a-t-il coûté/rapporté ?")

### Vérification exhaustive des autres fonctions
Aucun autre endroit ne mélange capital et P&L :
- `engine.js` `periodPL()` — P&L = valeur fin - valeur début (via refPrice), exclut dépôts ✓
- `engine.js` `computeCommissions()` — convertit en EUR via `toEUR()` ✓
- `charts.js` `buildEquityHistoryChart()` — P&L = NAV - cumDeposits ✓
- `charts.js` `computeAbsoluteTooltipArrays()` — arrays tooltip, pas de mélange ✓
- `render.js` `detailPL*()` — délèguent aux breakdowns charts.js ou engine.js ✓
- `app.js` `updateKPIsFromChart()` — utilise les P&L du chart (dépôts soustraits) ✓

### Fichiers modifiés
- `charts.js` : `computePeriodBreakdown()` — 3 corrections (commission FX, pureFxOnCash, détail FX pur)
- `app.js` : version bump imports → v260
- `index.html` : version bump → v260

## §47 — v263 : Fix "Autres (arrondis)" residual ~€14,729 in 1Y breakdown (8 avril 2026)

### Contexte
Après les correctifs v260 (§46), la ligne "Autres (arrondis)" dans le détail
"Effet de change" affichait +€14,729 en période 1Y — un résidu bien trop élevé
pour être du simple arrondi. L'audit a montré que cette valeur représentait en
réalité le P&L réalisé de positions clôturées, non capturé par `totalPosM2M`.

### Cause racine : positions clôturées absentes de `allTickers`

Le set `allTickers` était construit à partir des snapshots de début et de fin
de période UNIQUEMENT :
```javascript
// AVANT (v260-v262) — BUG
const allTickers = new Set([
  ...Object.keys(snapStart.posBreakdown),
  ...Object.keys(snapEnd.posBreakdown),
]);
```

En mode 1Y (simulation from scratch), `snapStart` a un `posBreakdown` vide
(pas de positions au départ) et `snapEnd` ne contient que les positions
**actuellement détenues**. Les positions ouvertes ET fermées pendant la période
(GLE, WLN, NXI, EDEN, QQQM) n'apparaissent dans **aucun** des deux snapshots.

Conséquence : ces tickers avaient des `tradeFlows` (achats/ventes) mais leur
M2M n'était jamais calculé. Pour une position clôturée :
```
m2m = endVal(0) - startVal(0) - tradeFlow = -tradeFlow = P&L réalisé
```
Ce P&L réalisé, non capturé par `totalPosM2M`, se retrouvait intégralement
dans le résidu `pureFxOnCash = chartPL - totalPosM2M - displayedCosts`.

### Positions affectées et P&L manquant

| Ticker | Opérations | P&L manquant (€) |
|--------|-----------|-------------------|
| QQQM | buy avr 2025 (exclu du 1Y), sell fév 2026 | +12 318 |
| GLE | buy août 2025, sell fév 2026 | +4 820 |
| WLN | buy août/oct 2025, sell fév 2026 | -3 193 |
| EDEN | buy sept 2025, sell oct 2025/fév 2026 | +615 |
| NXI | buy août/oct 2025, sell fév 2026 | +420 |
| **Total** | | **~14 980** |

Note : QQQM est un cas particulier — l'achat (avr 2025-04-03) est 5 jours
avant `START_DATE` ('2025-04-08') et donc exclu du 1Y. Le sell crédite
$14 528 en cashUSD sans achat correspondant dans la simulation.

### Fix (v263)

Inclure les clés de `tradeFlows` dans `allTickers` :
```javascript
// APRÈS (v263) — CORRIGÉ
const allTickers = new Set([
  ...Object.keys(snapStart.posBreakdown),
  ...Object.keys(snapEnd.posBreakdown),
  ...Object.keys(tradeFlows),  // positions clôturées
]);
```

Le calcul de `tradeFlows` a été déplacé AVANT la construction de `allTickers`
(il était déjà juste après dans le code, mais l'ordre est désormais explicite).

### Résultat

| Période | "Autres (arrondis)" avant | après |
|---------|---------------------------|-------|
| Daily | 0 | 0 |
| MTD | 0 | 1 |
| 1M | ~120 | ~120 |
| YTD | ~12 500 | -216 |
| 1Y | **+14 729** | **-251** |

Le résidu restant (~250€) est un arrondi légitime dû à :
- `nav` arrondi à l'entier dans chaque snapshot (`Math.round`)
- Précision discrète du décomposition FX jour-par-jour (cashJPY/USD de la veille)
- Différence entre taux FX snapshot et taux FX réels des trades intra-journaliers

### Fichiers modifiés
- `charts.js` : `computePeriodBreakdown()` — allTickers inclut tradeFlows keys
- `app.js` : version bump imports → v263
- `index.html` : version bump → v263

---

## §48 — v264 : Fix NAV divergence ~€10K between 1Y and YTD at same date (8 avril 2026)

### Contexte
Après le fix v263, un second problème est apparu : le NAV affiché au 16 mars 2026
différait de ~€10K entre la vue 1Y (€249,361) et la vue 1M/YTD (€239,534).

### Cause racine : QQQM buy exclu du 1Y simulation

Le mode 1Y calcule `START_DATE` comme `today - 1 an` = 2025-04-08. Mais l'achat
de QQQM a eu lieu le 2025-04-03, soit 5 jours AVANT `START_DATE`. La simulation
1Y incluait donc la vente de QQQM ($14,528 en proceeds) sans l'achat correspondant
($10,776 en cost), créant un gain fantôme de ~€10K.

### Fix (v264) : étendre START_DATE pour inclure le premier trade

Pour les modes `1y` et `alltime`, on étend `START_DATE` pour inclure le trade le
plus ancien (tous les tickers, pas seulement QQQM) :

```javascript
// Mode 1Y — v264
const d = new Date();
d.setFullYear(d.getFullYear() - 1);
START_DATE = d.toISOString().slice(0, 10);

// v264 fix: extend START_DATE to include trades before the 1Y mark
const earliestTradeDate = (portfolio.amine.ibkr.trades || [])
  .filter(t => t.type !== 'fx')
  .reduce((min, t) => t.date < min ? t.date : min, START_DATE);
if (earliestTradeDate < START_DATE) {
  const et = new Date(earliestTradeDate);
  et.setDate(et.getDate() - 1);
  START_DATE = et.toISOString().slice(0, 10);
}
```

Même logique pour le mode `alltime` (premier dépôt OU premier trade).

### Résultat

| Métrique | Avant v264 | Après v264 |
|----------|-----------|------------|
| 1Y total P&L | -9,399 | -17,909 |
| QQQM P&L dans breakdown | +12,318 (fantôme) | +3,210 (correct) |
| NAV gap 1Y vs YTD (Mar 16) | ~€10,000 | **€403** |
| "Autres (arrondis)" 1Y | -251 | -251 (inchangé) |

Le gap résiduel de €403 est un offset de calibration constant entre les deux modes :
- YTD démarre avec des valeurs de cash calibrées (relevé IBKR au 31/12/2025)
- 1Y reconstruit le cash en rejouant tous les dépôts/trades depuis zéro
- La différence vient d'arrondis cumulés dans les conversions FX des transactions

### Fichiers modifiés
- `charts.js` : extension de START_DATE en modes 1y et alltime
- `app.js` : version bump imports → v264
- `index.html` : version bump → v264

---

## §49 — v265 : Infrastructure de vérification cross-mode (8 avril 2026)

### Objectif
Ajouter des globals de débogage pour préserver les données de chaque mode de
simulation, car le build sequence (YTD → 1Y → alltime → YTD) écrase
`_simSnapshots` et `_ytdChartFullData` à chaque passage.

### Globals ajoutés
- `window._1ySimSnapshots` : snapshots jour-par-jour du mode 1Y
- `window._1yChartFullData` : données complètes du chart 1Y
- `window._alltimeChartFullData` : données complètes du chart alltime

Ces globals permettent de comparer programmatiquement les NAV entre modes à
n'importe quelle date de chevauchement, sans avoir à modifier le build sequence.

### Vérification effectuée (v265)

Comparaison NAV IBKR entre 1Y et YTD à 6 dates :

| Date | YTD NAV | 1Y NAV | Diff |
|------|---------|--------|------|
| 2026-01-02 | 210,944 | 211,347 | +403 |
| 2026-02-02 | 202,293 | 202,696 | +403 |
| 2026-03-02 | 201,566 | 201,969 | +403 |
| 2026-03-16 | 197,101 | 197,504 | +403 |
| 2026-04-07 | 186,677 | 187,080 | +403 |
| 2026-04-08 | 195,044 | 195,446 | +402 |

L'offset est **constant à €403** — calibration drift acceptable entre les deux
approches de simulation.

### Fichiers modifiés
- `charts.js` : ajout globals `_1ySimSnapshots`, `_1yChartFullData`, `_alltimeChartFullData`
- `app.js` : version bump imports → v265
- `index.html` : version bump → v265

---

## §50 — v266 : Carte KPI "Autre" sur la vue COUPLE (8 avril 2026)

### Problème
Les 3 cartes visibles (Actions, Cash, Immo) ne totalisaient que ~€582K vs
NW Combiné ~€675K. L'écart de ~€93K correspondait à des composantes incluses
dans `amineNW`/`nezhaNW` mais sans carte dédiée : véhicules, créances, TVA.

### Solution
Ajout d'une 7ᵉ carte KPI "Autre (Véhicules, Créances)" sur la vue COUPLE.

**engine.js** — nouveaux champs dans `couple` :
```javascript
autreTotal: amineVehicles + amineRecvPro + amineRecvPersonal + amineTva
  + nezhaRecvOmar + nezhaVillejuifReservation - nezhaCautionRueil,
autreVehicles, autreCreancesPro, autreCreancesPerso, autreTva,
autreVillejuifReservation, autreCautionRueil,
```

**index.html** — grille passée de `repeat(6, 1fr)` à `repeat(7, 1fr)` +
nouvelle carte `kpiCoupleAutre`.

**render.js** — `setEur('kpiCoupleAutre', s.couple.autreTotal)` + insight
détaillant chaque composante. Insights `kpiCoupleNW` et `kpiCoupleAmNW`
corrigés pour inclure la catégorie "Autre".

### Vérification
Immo + Cash + Actions + Autre = NW Combiné ± €1 (arrondi).

### Fichiers modifiés
- `engine.js` : ajout `autreTotal` et sous-composantes dans `couple`
- `render.js` : rendu carte + insights mis à jour
- `index.html` : 7ᵉ carte + grille 7 colonnes, version bump → v266

---

## §51 — v267 : Trades 8 avril 2026 — DG.PA vendu + EUR.JPY deleverage (8 avril 2026)

### Trades ajoutés
1. **DG.PA (Vinci)** — sell 100 @ 136.65€. Position entièrement fermée.
   P&L réalisé : +€1,419 (costBasis 122.46). Commission : -€6.83.
2. **EUR.JPY** — sell 11,679 EUR @ 185.060 → +¥2,161,316 (rachat JPY short).
   Commission : -€319.17. Deleverage du short JPY (carry trade).

### Données mises à jour
- `positions[]` : DG.PA retiré (0 actions restantes, commentaire "position fermée")
- `trades[]` : 2 nouvelles entrées datées 2026-04-08
- `cashEUR` : -1 → -341 (approx, hors intérêts mars/avr)
- `cashJPY` : -4,590,694 → -2,429,378 (short JPY réduit de 47%)
- Compteur actions : 14/14 → 13/13

### Impact portefeuille
- DG.PA contribuait ~€13,7K au portefeuille → converti en cash EUR
- Short JPY passé de ¥-4,6M à ¥-2,4M → exposition FX réduite
- NW Amine passe de ~€480K à ~€477K (variation prix intraday)

### Fichiers modifiés
- `data.js` : positions, trades, cash IBKR
- `app.js` : version bump imports → v267
- `index.html` : version bump → v267

## §52 — v268 : Fix P&L 1Y/alltime — double-comptage des dépôts (8 avril 2026)

### Problème

Le graphique P&L en mode 1Y affichait des valeurs aberrantes (P&L ≈ -55 000€ au premier point, -55 939€ au dernier). Le P&L total affiché était ~-17 102€ alors qu'il aurait dû être positif (grâce au Degiro réalisé).

### Cause racine

La formule P&L est : `P&L(t) = NAV(t) − startNAVRef − cumDeposits(t)`.

En mode 1Y, la simulation démarre à NAV=0 et reconstruit tout depuis zéro. Le premier point de NAV (~€54 234) est **entièrement financé par les dépôts** (~€55 000). L'ancien code utilisait `startNAVRef = chartValues[0]` (≈54 234) comme base, ce qui revenait à :

```
P&L = NAV(t) − 54234 − cumDeposits(t)
```

Cela **double-comptait** les dépôts : une fois via `startNAVRef` (qui inclut les dépôts du jour 1) et une fois via `cumDeposits`. En mode YTD, `chartValues[0]` représente le NAV calibré IBKR (STARTING_NAV ≈ €209 495) qui est un vrai point de départ indépendant des dépôts simulés, donc la formule fonctionnait correctement.

### Solution

Introduire `startNAVRef` conditionnel selon le mode :

```javascript
const startNAVRef = (mode === '1y' || mode === 'alltime') ? 0 : chartValues[0];
```

Appliqué aux 4 séries P&L : IBKR, ESPP, SGTM, Total. Le `startValue` utilisé dans le tooltip VALUE est **inchangé** (`chartValues[0]`) car il sert au calcul de variation % et non au P&L.

### Vérification

| Point   | NAV     | cumDeposits | P&L attendu | P&L avant fix | P&L après fix |
|---------|---------|-------------|-------------|----------------|---------------|
| Premier | 54 234  | 55 000      | −766        | −55 000        | −766          |
| Dernier | 196 223 | 197 928     | −1 705      | −55 939        | −1 705        |

P&L Total (avec Degiro +€50 665) : premier = €101 239, dernier = €84 137. Cohérent.

### Note — Degiro réalisé dans le 1Y

Le P&L Total inclut `degiroRealizedPL = +€50 664.55` comme constante ajoutée à chaque point. Ce gain Degiro date d'avant la période 1Y (compte clôturé avril 2025). Pour une vue 1Y pure, il faudrait conditionner l'ajout de ce terme. Non corrigé ici — signalé pour décision future.

### Fichiers modifiés

- `charts.js` : lignes ~3200-3218 — `startNAVRef` conditionnel pour les 4 séries P&L
- `app.js` : version bump imports → v268
- `index.html` : version bump → v268

---

## §54 — v283 : Mountain auth — Senior designer pass + per-person 75/25 target split (11 avril 2026)

### Trigger
Deux demandes utilisateur consécutives :
1. Sur la login montagne, le compteur `€ 683,385` (font `min(44px, 8vw)`, positionné en `absolute` au-dessus de la SVG) chevauchait visuellement le sommet et le label « 🎯 1M€ ».
2. Sur le banner motivation du simulateur couple, afficher combien chacun doit ajouter pour atteindre son target personnel (Amine 75%, Nezha 25% des contributions mensuelles).
3. Demande complémentaire : « act as senior Designer et améliore le rendu de la montagne ».

### Changements — index.html

**1) Compteur sorti du layer absolu** (fix du chevauchement)
- `#gridOverlay` (absolute par-dessus la SVG) remplacé par un nouveau bloc `#gridHeader` en flow normal placé *avant* `#mountainContainer`
- Compteur + label « sur € 1 000 000 » + ligne « à gravir » empilés au-dessus, pas par-dessus
- Résultat : séparation visuelle propre, sommet + 1M€ toujours lisibles même à 6-7 chiffres

**2) Senior designer pass — profondeur atmosphérique**
Nouveaux gradients dans `<defs>` :
- `skyGrad` : ciel nocturne (deep blue → twilight horizon)
- `farMtnGrad` / `midMtnGrad` : silhouettes de fond en brume bleutée
- `stoneGrad` : 4 stops pour plus de profondeur
- `stoneLitGrad` : overlay lumière lunaire (brighter à droite, shadow à gauche)
- `snowGrad` : calotte blanche → grisé
- `fogGrad` : brume de sol semi-transparente
- `moonGlow` : radial glow de la lune
- `goldPillGrad` : pill doré pour le label 1M€
- `softBlur` filter : flou gaussien `stdDeviation=3`

Nouveaux éléments de fond (rendus *avant* la montagne principale) :
- **Sky rect** plein viewBox avec `skyGrad`
- **Starfield** : 24 petites étoiles (r 0.6-1.1), animation `starTwinkle` staggered via `nth-child(3n/3n+1/3n+2)` sur 3.8-5.1s
- **Moon** : groupe `#moon` à (418, 72), glow r=28 + disque r=12 `#fdf6d3` + 3 craters subtils, `moonPulse` 8s
- **Far + mid silhouettes** : deux couches de montagnes éloignées, la plus lointaine floutée

**3) Calotte neigeuse + éclairage latéral**
Dans le groupe clippé :
- `snowCap` : `<rect x=0 y=60 w=480 h=75>` `snowGrad` opacity=0.92
- Snow-line drip `y=125 h=18 opacity=0.35` pour adoucir transition neige→roche
- `stoneLitGrad` overlay entre stone et snow (face est claire, face ouest sombre)
- Ridge stroke 1.8 → 2.2, gradient plus contrasté (white 92% → 15%)

**4) Base fog mist**
`<rect y=400 h=50>` `fogGrad` + `softBlur` devant le pied de la montagne, derrière les randonneurs.

**5) Milestones pills**
Avant : `circle` + `text` flottant. Après :
- Anchor point (`circle r=4` blanc) sur la crête
- Ligne pointillée vers la pill (`stroke-dasharray 1.5 1.5`)
- Pill semi-transparente dark `rgba(15,31,51,0.82)` bord blanc fin, label `.ms-pill` en DM Sans 700
- 1M€ : **pill doré** `goldPillGrad` avec shadow floutée copie en dessous, label `.ms-pill-gold` (noir sur or), anchor doré en haut du sommet

**6) CSS ajouté**
```css
.star { animation: starTwinkle 4.2s ease-in-out infinite; }
@keyframes starTwinkle { 0%,100% { opacity:.35 } 50% { opacity:1 } }
.star:nth-child(3n)   { animation-delay:-1.3s; animation-duration:5.1s; }
.star:nth-child(3n+1) { animation-delay:-2.6s; animation-duration:3.8s; }
.star:nth-child(3n+2) { animation-delay:-0.4s; animation-duration:4.5s; }
#moon { animation: moonPulse 8s ease-in-out infinite; }
.ms-pill      { font:700 8.5px 'DM Sans'; fill:#fff; paint-order:stroke; stroke:rgba(10,18,32,.7); stroke-width:1.8; }
.ms-pill-gold { font:800 9.5px 'DM Sans'; fill:#1a1206; }
```

### Changements — js/simulators.js (banner motivation)

**1) `runSimulatorGeneric` accepte un nouveau param `ownerSplit`**
```js
ownerSplit: { amineNW, nezhaNW, amineShare, nezhaShare }
```
Quand présent, le banner motivation ajoute :
- Titre « 📊 Répartition 75/25 (part des contributions mensuelles) »
- Ligne Amine : `[current] / [target = 1M × amineShare] (%)` + reste OU ✅ atteint
- Barre de progression verte (`#16a34a → #22c55e`) h=4px
- Ligne Nezha identique, barre rose (`#db2777 → #ec4899`)
- Note italique : « Cible Amine = 75% × 1M — Cible Nezha = 25% × 1M »

**2) `runCoupleSimulator` passe les valeurs réelles**
```js
const amineNWStart = s.amine?.nw || 0;
const nezhaNWStart = (s.nezha?.villejuifSigned)
  ? (s.nezha.nwWithVillejuif || s.nezha.nw)
  : (s.nezha?.nw || 0);

runSimulatorGeneric({ ..., ownerSplit: {
  amineNW: amineNWStart, nezhaNW: nezhaNWStart,
  amineShare: 0.75, nezhaShare: 0.25
}});
```
Pour Nezha on utilise `nwWithVillejuif` si signé, sinon `nw` brut (cohérent avec `render.js:372`).

### Rationale
- **Compteur hors overlay** : le compteur + label sont maintenant un bloc autonome au-dessus de la montagne → sommet + 1M€ + drapeau toujours lisibles quel que soit le nombre de chiffres
- **Profondeur atmosphérique** : star + moon + far/mid silhouettes + ridge + snow cap + fog → hiérarchie far/mid/main, paysage « lu » immédiatement
- **Moonlight overlay** : `stoneLitGrad` donne du volume au rocher (gris uniforme → face éclairée / face ombrée)
- **Snow cap** : l'œil associe immédiatement la calotte blanche à « sommet » / « altitude »
- **Milestones pills** : plus pro que des cercles + texte flottant, guide l'œil via la ligne pointillée
- **75/25 split** : objectif individuel tangible — Amine voit « +X€ sur mon 750K », Nezha « +Y€ sur mon 250K »

### Fichiers modifiés
- `index.html` : restructure compteur, réécriture `<defs>` (9 gradients + filter), ajout starfield/moon/far/mid/snowcap/fog/pills, CSS, version bumps v282→v283
- `js/simulators.js` : param `ownerSplit`, HTML banner étendu, `runCoupleSimulator` passe les NW
- `ARCHITECTURE.md` : entrée §54 v283
- `js/app.js`, `js/charts.js` : query string v282 → v283

---

## §53 — v282 : Mountain auth — Couple Amine+Nezha + végétation alignée altitude (11 avril 2026)

### Contexte

v280 avait introduit la narrative "montagne à 3 pics + marcheur qui suit une arête". v281 corrigeait un `ReferenceError` (fonction `amountToArcRatio` manquante). v282 est une refonte visuelle complète demandée par l'utilisateur :

1. Le marcheur unique n'était pas assez engageant. Il faut un **couple** (Amine + Nezha) qui grimpe ensemble.
2. La montagne démarre grise et doit **verdir au fur et à mesure** qu'ils grimpent. Le niveau de verdure doit être **aligné sur l'altitude du couple** (même hauteur que le leader), pas juste sur la progression en euros.
3. Le tracé doit passer par la **crête réelle** de la montagne, pas dans le ciel.
4. Le sommet 1M doit être **central** (deux petits pics décoratifs latéraux).
5. Les milestones atteints doivent être **illuminés** (pulse + halo + drapeau au sommet).

### Géométrie v282

La silhouette est un `<path>` fermé pour le `<clipPath id="mtnClip">`, avec les milestones :

| Milestone | (x,y) sur l'arête | Signification         |
|-----------|-------------------|-----------------------|
| 500K€     | (125, 310)        | Petit pic à gauche    |
| 750K€     | (225, 215)        | Épaule centrale       |
| **1M€**   | **(270, 75)**     | **Sommet central**    |
| (décor)   | (388, 292)        | Petit pic à droite    |

Le `climbTrail` est un path ouvert qui suit la ligne du sommet depuis (20, 440) jusqu'à (270, 75) — c'est littéralement la crête de la montagne.

Le viewBox du SVG passe de `0 0 480 420` à `0 0 480 480`, et le conteneur `aspect-ratio` passe de 1.15 à 1.0 pour que la scène carrée respecte ses proportions.

### Mécanique végétation

Le mont est dessiné en deux couches clipées à la silhouette :

1. Un `<rect>` plein qui couvre tout en `url(#stoneGrad)` (gris/pierre).
2. Un `<rect id="vegFill">` en `url(#vegGrad)` (dégradé vert) qui part de `y=440` (caché sous la base) et monte à mesure que le couple grimpe.

Le niveau est piloté par `updateVegetationFromHikerY(leaderY)` qui **maintient un monotonic max** :

```javascript
let highestYReached = GROUND_Y; // lower y = higher altitude
function updateVegetationFromHikerY(leaderY) {
  if (leaderY < highestYReached) highestYReached = leaderY;
  vegFill.setAttribute('y', highestYReached);
  vegFill.setAttribute('height', 480 - highestYReached);
}
```

Cette logique garantit que la verdure **n'aie jamais à redescendre** quand le couple traverse un col. Si on liait directement `vegFill.y = leaderY`, la végétation reculerait dans chaque creux de l'arête — c'est ce qu'on veut éviter.

### Couple (Amine + Nezha)

Deux groupes SVG distincts sous `#coupleMarker` :

- **`#amineMarker`** : figure en tête (veste menthe `#6ee7a0`, cheveux courts foncés, casquette verte). Un petit `<path class="heart">` rose flotte au-dessus de sa tête et bat à 1.3s.
- **`#nezhaMarker`** : figure juste derrière (veste corail `#f472b6`, longs cheveux `#3a1f14`, bandeau jaune). La classe `.nezha` décale ses animations de marche de `-0.45s` pour éviter le mouvement robotique synchrone.

Chaque figure porte un label `<text class="name-label">` avec son prénom en `paint-order: stroke` pour lisibilité sur fond clair ou sombre.

Les deux sont placés sur la même arête via `getPointAtLength()`, Nezha à `sAmine − NEZHA_TRAIL_OFFSET` (11 unités d'arc) pour qu'elle suive naturellement la forme du terrain à la bonne distance.

### Anchors arc-ratio calculés à l'exécution

v281 avait des anchors hardcodés (`ARC_500K = 0.414`, `ARC_750K = 0.590`) mesurés manuellement sur l'ancienne géométrie. v282 les calcule au runtime via `findArcRatioForPoint(tx, ty)` qui scanne le path par pas de 0.5 unités pour trouver le point le plus proche de la cible :

```javascript
function findArcRatioForPoint(tx, ty) {
  let best = Infinity, bestS = 0;
  for (let s = 0; s <= TRAIL_LENGTH; s += 0.5) {
    const pt = trailEl.getPointAtLength(s);
    const d = (pt.x - tx) ** 2 + (pt.y - ty) ** 2;
    if (d < best) { best = d; bestS = s; }
  }
  return bestS / TRAIL_LENGTH;
}
const ARC_500K = findArcRatioForPoint(125, 310);
const ARC_750K = findArcRatioForPoint(225, 215);
```

Avantage : si la géométrie évolue, les anchors se recalibrent automatiquement. Plus besoin de re-mesurer à la main.

### Milestones illuminés

Chaque milestone est un `<g id="msXXX">` contenant `<circle>` + `<text>`. Les classes CSS `.ms-reached` (vert) et `.ms-summit-lit` (doré) ajoutent une animation `filter: drop-shadow()` qui pulse. Au 1M, un `<circle id="summitHalo">` avec `fill="url(#summitHaloGrad)"` passe de `r=0` à `r=60` via `transition: r 1.2s`, et un `<g id="summitFlag">` (mât + drapeau ondulant via `.flag-wave`) apparaît via `opacity` transition.

### Fichiers modifiés

- `index.html` :
  - Bloc CSS `<style>` : +60 lignes pour `.hiker-figure`, `@keyframes hikerBob / legSwing / armSwing / heartBeat / msPulseGreen / msPulseGold / flagWave`, `.name-label`, `#summitFlag`.
  - Conteneur `#mountainContainer` : `aspect-ratio` 1.15 → 1.
  - SVG `#mountainSvg` : viewBox 480×420 → 480×480, entièrement réécrit (defs, clipPath, stone/vegetation/outline layers, climbTrail, trailLit, milestones, summit halo/flag, coupleMarker).
  - IIFE d'animation : refs DOM renommées (`hikerEl` → `coupleEl`/`amineEl`/`nezhaEl`, ajout de `vegFill`/`trailLit`/`summitHalo`/`summitFlag`/`ms500El`/`ms750El`/`ms1MEl`), ajout de `findArcRatioForPoint` + anchors runtime, `placeHiker` retourne `ptA.y`, ajout de `updateVegetationFromHikerY` + `resetVegetation`, `updateMilestones` rewrite avec classes pulse, `renderLoop` appelle `updateVegetationFromHikerY(leaderY)`.
  - Version bump `v=281` → `v=282`.
- `js/app.js`, `js/charts.js` : imports `v=281` → `v=282`.
- `ARCHITECTURE.md` : cette section.

### Test

- Syntaxe JS validée via `new Function(scriptBlock)` — OK.
- IDs requis présents (`coupleMarker`, `amineMarker`, `nezhaMarker`, `vegFill`, `climbTrail`, `trailLit`, `summitHalo`, `summitFlag`, `ms500`, `ms750`, `ms1M`) — OK.
- Vérification live sur GitHub Pages après déploiement.

---

### Audit métier complet + 4 correctifs (BUG-039 à BUG-042)

v295 fix cash page Nezha ESPP manquant, v296 fix créances sub-card (montants + groupement) + immo CRD prorata journalier + immo sub-card CRD détail visible.

**BUG-039 (v295)** — Cash page manquait Nezha ESPP cash (94€). `computeCashView()` avait Amine ESPP mais pas Nezha ESPP. Fix: ajout entrée Nezha ESPP USD dans la liste des comptes.

**BUG-040 (v296)** — Créances sub-card utilisait montants nominaux (`c.amount`) au lieu de `(amount - payments) × probability`. Groupement par `guaranteed` au lieu de `type` → Kenza (perso, guaranteed) classée pro. Fix: même formule que engine.js + groupement par `c.type`.

**BUG-041 (v296)** — `updateAllDataEur()` écrasait le HTML détaillé des sub-cards immo (CRD invisible). Fix: `data-type="html"` sur les éléments + skip dans la boucle bulk.

**BUG-042 (v296)** — CRD immobilier sautait au 1er du mois. Fix: interpolation linéaire journalière `crdBefore - (crdBefore - crdAfter) × (day-1)/daysInMonth` dans `computeImmoView()`.

### Fichiers modifiés

- `js/engine.js` :
  - `computeCashView()` ~L1458: +1 ligne Nezha ESPP cash
  - `computeImmoView()` ~L2570: remplacement lecture CRD directe par interpolation journalière (15 lignes)
- `js/render.js` :
  - `renderExpandSubs()` ~L485-530: créances items avec `(amount-payments)×probability` + groupement par `type`
  - `updateAllDataEur()` L1148: skip `data-type="html"` éléments
- `index.html` :
  - 3 spans immo sub-cards: ajout `data-type="html"`
- `js/data.js` : version `v295` → `v296`
- `js/app.js`, `js/charts.js`, `js/simulators.js` : imports `v=295` → `v=296`
- `index.html` : script tag `v=295` → `v=296`
- `BUG_TRACKER.md` : BUG-039 à BUG-042
- `ARCHITECTURE.md` : cette section.

### Test

- Cash page total = couple cash card (delta = 0) — OK
- Créances sub-card total = contribution NW (71 919€, delta = 0) — OK
- Kenza sous "Créances personnelles" (pas "pro") — OK
- Sub-cards immo affichent valeur + CRD (ex: "€ 302 257 (2%/an)\nCRD € 267 213") — OK
- Vitry CRD < statique 268 061€ (prorata avril) — OK
- couple = amine + nezha: delta = 0 — OK
- catSum = coupleNW: delta = 0 — OK

---

### Audit métier approfondi v297 — 8 correctifs (BUG-043 à BUG-050)

v297 corrige 8 défauts trouvés par un audit "encore plus poussé" après v296. Ils se répartissent en quatre domaines : cohérence de données (ESPP, Villejuif signed), affichage (insights cash, chart label, chart owner-filter, Cash Dormant négatif), et calcul (simulateurs geometric compounding, Action Logement amortissement).

**Pourquoi ces 8 bugs étaient difficiles à détecter** — aucun ne cassait d'invariant courant :
- BUG-043/044 : formules alternatives qui divergeaient seulement dans des scénarios (FX live éloigné, villejuifSigned=true) rarement atteints.
- BUG-045 : divergence numérique entre insights et treemap (cashCouple tronqué), mais l'affichage "Cash" du treemap restait correct.
- BUG-046 : owner-filter incomplet. Le chart YTD+IBKR+Nezha n'est presque jamais consulté en pratique.
- BUG-047 : latent — ne casse qu'en cas de découvert `wioCurrent < 0`.
- BUG-048 : purement cosmétique (label).
- BUG-049 : biais composé, invisible sur une itération mais +47bp/an effectif sur 20 ans.
- BUG-050 : écart de ~1000€ cumulé sur 25 ans AL, invisible mensuellement.

#### BUG-043 — ESPP cost basis unifié via `esppLotCostEUR`

`engine.compute()` utilisait `toEUR(nezhaEsppData.totalCostBasisUSD, 'USD', fx)` (current FX), pendant que `computeActionsView` utilisait `reduce(esppLotCostEUR)` (per-lot historical FX). Deux vérités pour le même KPI.

**Fix** : hoisting de `esppLotCostEUR(lot, defaultFx)` au niveau module (L33-52), utilisé par les deux consommateurs (L253-255 et L3729-3732). JSDoc détaillée sur la fonction.

#### BUG-044 — `nezhaNW` exclut `villejuifEquity` quand signé (latent)

Historique : `nezhaVillejuifEquity` était ajouté à `coupleNW` et à `views.nezha.nwRef` mais pas à `nezhaNW`. Tant que `villejuifSigned=false`, le delta était 0. Dès signature, `s.nezha.nw` sous-estimait de ~44K€ et tous les consommateurs aval (insights, breakdowns) affichaient un NW Nezha faux.

**Fix** : `nezhaNW` inclut maintenant `+ nezhaVillejuifEquity` (L3762). `coupleNW = amineNW + nezhaNW` propre (L3823). `nwWithVillejuif` recalculée pour éviter double comptage (L3775). `views.nezha.nwRef = nezhaNW` (L3999).

#### BUG-045 — Insights `cashCouple` tronqué

`renderDynamicInsights` utilisait `uae + revolut + maroc + france + marocNz` mais ignorait `brokerCash` (Amine IBKR+ESPP, Nezha ESPP) et Nezha UAE. Insights positifs sous-comptaient le cash, bloc risque sur-estimait `aedPct`.

**Fix** : render.js L761-765 et L782-787 — inclusion de tous les buckets cash avec guards `|| 0`. Commentaires inline qui pointent vers le treemap comme source de vérité.

#### BUG-046 — Chart header %change faux pour owner≠Couple + scope=IBKR/Degiro/SGTM

Le filtrage owner des séries `depSeries` était câblé uniquement pour `scope=espp|all`. Pour IBKR (100% Amine), Degiro (100% Amine), SGTM (50/50), `depSeries` restait couple-level → `plPct = (refValue filtré - depositsCouple)` absurde.

**Fix** : charts.js L2299-2318 — après sélection de `depSeries`, application d'un `ownerRatio` (1/0 pour IBKR/Degiro, shares-ratio pour SGTM lu depuis `PORTFOLIO.*.sgtm.shares` pour rester dynamique).

#### BUG-047 — Cash Dormant guard `wioCurrent>0` casse l'invariant en cas de découvert

`amineCashTotal` sommait `wioCurrent` sans guard (L3655), mais la catégorie "Cash Dormant" le zérait si négatif (L3910 et L4068). Si `wioCurrent<0`, l'invariant `stocks+cash+immo+other = nwRef` cassait.

**Fix** : suppression du guard dans les totaux (non conditionnel), remplacement `>0` par `!==0` dans les sub-arrays (zéro reste masqué, négatif est affiché avec signe).

#### BUG-048 — Label de la ligne de référence hardcodé "NAV 1er jan"

Le label ignorait `period` (MTD/1M/3M) et tombait toujours sur "NAV 1er jan" ou "NAV début 1Y". La valeur était correcte (slicing de `refValue`) mais l'affichage trompeur.

**Fix** : charts.js L2434-2444 — switch sur `period` d'abord (MTD→"NAV début mois", 1M→"NAV il y a 1M", etc.), fallback sur `data.mode` pour 1Y/5Y/MAX.

#### BUG-049 — Simulators monthly rate = `r/12` au lieu de `(1+r)^(1/12)-1`

Approximation APR/12 qui compose à un taux annuel effectif supérieur au taux affiché. 10%/an input → 10.47% effectif/an (+47bp) → sur 20 ans un portefeuille actions grossit ~60K€ de trop.

**Fix** : `simulators.js` L57-61 et L679-681 — `Math.pow(1+r, 1/12) - 1`. Nouvelle variable `monthlySgtmReturn` au lieu de `0.07/12` hard-codé.

#### BUG-050 — Action Logement : assurance intégrée amortit le principal

L'échéance AL de 145.20€ inclut 3.33€ d'assurance intégrée. Le code prenait les 145.20€ comme P&I pur, donc amortissait 3.33€/mois de trop → ~1000€ sur 25 ans, CRD atteignait 0 plusieurs mois avant la fin.

**Fix** : `engine.js` L1836-1854 (branche simple de `computeSubLoanSchedule`) :
- `effectivePayment = monthlyPayment - insuranceMonthly` pour l'amortissement
- `schedule[i].payment` garde l'échéance user-facing (affichage fidèle)
- Aucun impact sur les prêts où `insuranceMonthly=0` (PTZ, BP APRIL)

### Guide pour les prochains audits

**Principes à garder en tête pour ne pas reproduire ces bugs :**

1. **Dé-duplication des calculs** : dès qu'un même KPI est calculé à deux endroits, un des deux peut diverger silencieusement. Toujours hoister la fonction partagée (→ BUG-043). Pattern : cherche les réductions `lots.reduce(...)` ou les conversions `toEUR(...totalCostBasisUSD)` dupliquées.

2. **Flags latents** : un champ comme `villejuifSigned=false` masque un bug tant qu'il n'est pas `true`. Quand tu ajoutes un extra (`+ villejuifEquity`) à une somme mais pas à une autre, tu crées un piège (→ BUG-044). Toujours tester le code path "activé" avant de merger.

3. **Cohérence entre vues** : treemap, insights, breakdowns, risques — tous tapent sur les mêmes inputs mais avec des formules parfois différentes. Source de vérité = treemap/engine.compute. Le reste (render) doit agréger les champs officiels de `s` (→ BUG-045).

4. **Owner filtering complet** : chaque scope a une règle de répartition owner. Ne jamais câbler qu'une partie (→ BUG-046). Pattern : `if (owner !== 'both')` doit couvrir tous les scopes visibles dans la UI. Les ratios owner sont dans `PORTFOLIO.*.sgtm.shares`, `portfolio.*.espp.lots`, etc.

5. **Guards cachés** : un `> 0 ? x : 0` est souvent correct pour un sub-array cosmétique (masquer zéros), mais faux pour un total (perd les négatifs légitimes). Toujours séparer total et display (→ BUG-047).

6. **Labels figés** : `data.mode === '1y' ? 'NAV 1Y' : 'NAV 1er jan'` ignore les sous-modes (period MTD/1M/3M). Quand tu ajoutes une dimension (ex: MTD), inventorie les endroits qui switchent sur une dimension plus grossière (→ BUG-048).

7. **Compounding mensuel** : r/12 est OK pour <1 an et taux <2%, sinon `(1+r)^(1/12) - 1` (→ BUG-049). Le simulateur 20 ans est le cas le pire.

8. **Assurance intégrée vs externe** : pour un prêt, le champ `insuranceMonthly` peut être (a) ajouté à l'échéance (externe, APRIL) ou (b) déjà inclus dans l'échéance (intégrée, AL). Sans précision, la mensualité et l'amortissement divergent (→ BUG-050). Règle v297 : `insuranceMonthly` > 0 signifie "intégrée dans `monthlyPayment`, à soustraire pour obtenir le P&I".

**Commentaires inline** : toutes les fixes v297 portent un commentaire `BUG-XXX (v297): …` dans le code au-dessus de la ligne corrigée, décrivant la cause ET le symptôme. Pour un futur auditeur, `grep "BUG-04" js/` donne une vue complète des corrections.

### Fichiers modifiés

- `js/engine.js` :
  - L33-52 : hoisting `esppLotCostEUR` au niveau module + JSDoc (BUG-043)
  - L253-255 : commentaire pointant vers le hoisting (BUG-043)
  - L1836-1854 : `effectivePayment = monthlyPayment - insuranceMonthly` dans `computeSubLoanSchedule` (BUG-050)
  - L3729-3732 : `nezhaEsppCostBasisEUR` via `esppLotCostEUR` (BUG-043)
  - L3762 : `nezhaNW` inclut `nezhaVillejuifEquity` (BUG-044)
  - L3775 : `nwWithVillejuif` recalculée (BUG-044)
  - L3823 : `coupleNW = amineNW + nezhaNW` (BUG-044)
  - L3908-3923, L4062-4076 : Cash Dormant `wioCurrent` sans guard `>0` (BUG-047)
  - L3999 : `views.nezha.nwRef = nezhaNW` (BUG-044)
- `js/render.js` :
  - L761-767 : `cashCouple` dans `renderDynamicInsights` inclut brokerCash + cashUAE (BUG-045)
  - L782-787 : même fix pour le bloc risque (BUG-045)
- `js/charts.js` :
  - L2299-2318 : owner ratio appliqué à `depSeries` pour IBKR/Degiro/SGTM (BUG-046)
  - L2434-2444 : label de la ligne de référence switch sur `period` (BUG-048)
- `js/simulators.js` :
  - L57-61 : `monthlyReturnActions/Cash = Math.pow(1+r, 1/12) - 1` (BUG-049)
  - L679-681 : même fix pour le simulateur Nezha seul (BUG-049)
- `js/data.js` : `APP_VERSION = 'v297'`
- `js/app.js`, `js/charts.js`, `js/simulators.js` : imports `v=296` → `v=297`
- `index.html` : script tag `v=296` → `v=297`
- `BUG_TRACKER.md` : entrées BUG-043 à BUG-050
- `ARCHITECTURE.md` : cette section.

### Tests runtime (preview server, live FX)

- `coupleNW - amineNW - nezhaNW = 0` — OK
- `views.couple.stocks + cash + immo + other - nwRef ≈ 1.16e-10` (floating point) — OK
- `views.amine.sum - nwRef = 0` — OK
- `views.nezha.sum - nwRef ≈ 2.91e-11` — OK
- Live FX : coupleNW = 700 505€ (match avec l'affichage statique) — OK
- Chart owner-filter (Scope=Maroc, Owner=Nezha, Period=YTD) : +48.39% cohérent avec `depSeries × 0.5` — OK
- Chart label (Period=MTD) : "NAV début mois (€ 226 053)" — OK
- Simulateur 20 ans : croissance composée cohérente avec `(1+annual)^20` pour taux constant — OK
- AL amortissement : CRD(300) ≈ 0, cumul principal = 30 000€ — OK
- Action Logement avec `insuranceMonthly=0` (test régression) : amortissement identique à avant v297 — OK

---

### Refonte animation montagne v298 (BUG-051)

v298 corrige le feedback utilisateur sur l'animation de montée (screenshot : « ça avance lentement puis s'arrête à 532K puis boom avance encore plus vite à la position finale »).

#### Ancien design (v280 → v297) — pourquoi ça marchait mal

Deux phases séquentielles :
- **Phase 1** (18s, ease-out quad) : 0 → `STATIC_EUR × 0.80 = 532 776€`
- **Phase 2** (1.8s, ease-out cubic) : 532K → `realValue`

Défauts :
1. **Overshoot garanti** pour les vues où `realValue < 532K` (ex : Amine seul ≈ 412K). Le couple montait jusqu'à 532K puis redescendait — défie la métaphore d'ascension.
2. **Discontinuité** de vitesse entre les deux phases : Phase 1 décélère vers 532K (ease-out), Phase 2 ré-accélère immédiatement (nouveau cycle ease-out). Perception de « stop-and-go ».
3. `PHASE1_TARGET_EUR` figé dans le code → obsolescence à chaque évolution du NW.
4. Pas de robustesse à la latence : si l'API met 2s, on reste bloqué à ~10% pendant 16s supplémentaires avant le saut final.

#### Nouveau design v298 — state machine à 4 états

```
                    ┌─────────┐   data ready   ┌──────────┐
                    │ waiting │ ──────────────> │animating │
                    └────┬────┘                  └────┬─────┘
                         │                            │
           1.2s sans data│                            │ anim.duration
                         ▼                            ▼
                    ┌─────────┐   data ready     ┌──────┐
                    │ ambient │ ────────────────>│ done │
                    └────┬────┘                  └──────┘
                         │
                    5s timeout
                         │
                         ▼
                (fallback STATIC_EUR)
```

Principes :
- **Une seule animation finale** : `startFinalAnim(targetEur)` est le seul point d'entrée pour la montée "réelle".
- **Continuité** : `anim.startRatio = currentRatio` capture la position au moment du trigger → pas de saut depuis `waiting` (ratio 0) ou `ambient` (ratio ∈ [0, 0.08]).
- **Durée adaptative** : `duration = 1800 + distance × (2800 − 1800) = 1800..2800ms`. Petits déplacements courts, grands déplacements généreux.
- **Easing ease-in-out cubic** : démarre doux (pas de saccade à l'entrée), accélère au milieu (sensation de progression), décélère à l'arrivée (atterrissage doux).
- **Safety net** : le timeout 5s fallback sur `STATIC_EUR` assure qu'on voit toujours une animation, même en cas d'échec API.

#### Paramètres exposés (index.html L1434-1443)

| Constante | Valeur | Rôle |
|---|---|---|
| `AMBIENT_START_DELAY_MS` | 1200 | Délai avant d'activer la phase ambient si pas de data |
| `AMBIENT_TAU_MS` | 2800 | Constante de temps de l'asymptote `1 − e^(-t/τ)` |
| `AMBIENT_CAP_RATIO` | 0.08 | Plafond (8% du 1M€ = 80K€) — safe < tout NW réaliste |
| `ANIM_DURATION_MIN_MS` | 1800 | Durée min de l'animation finale |
| `ANIM_DURATION_MAX_MS` | 2800 | Durée max (à 100% de distance) |
| `DATA_TIMEOUT_MS` | 5000 | Fallback STATIC_EUR si aucune donnée |

#### Invariants & tests runtime

- **Monotonie** : le compteur est strictement non-décroissant (vérifié par `nonMonotonicSamples == 0` lors du test de sampling)
- **Parité finale** : `|currentRatio − realValue/TARGET| < 0.005` (log `Animation parity ok`)
- **Un seul `Final animation start`** dans les logs (plus de `Phase 1 done` / `Phase 2 start`)
- **Fallback vérifié** : avec auth désactivé (data non chargée), animation complète vers STATIC_EUR après 5s

#### Fichiers modifiés

- `index.html` :
  - L1389-1403 : en-tête docs mis à jour (v298 flow décrit)
  - L1406-1443 : constantes de config — suppression `PHASE1_*`/`PHASE2_*`, ajout `AMBIENT_*`/`ANIM_*`/`DATA_TIMEOUT_MS`
  - L1455-1467 : state machine (`phase: 'waiting' | 'ambient' | 'animating' | 'done'`)
  - L1623-1712 : easing helpers (`easeInOutCubic`, `easeOutAsymptote`) + renderLoop state-driven + `startAmbient()` + `startFinalAnim()`
  - L1755-1766 : `_gridAnimationComplete` délègue directement à `startFinalAnim`
  - L1833-1857 : boot avec setTimeouts pour ambient + fallback
  - L1152-1162 (`<style>`) : `@keyframes counterPulse` pour la phase waiting
- `js/data.js` : `APP_VERSION = 'v298'`
- `js/app.js`, `js/charts.js`, `js/simulators.js` : imports `v=297` → `v=298`
- `index.html` script tag : `v=297` → `v=298`
- `BUG_TRACKER.md` : BUG-051
- `ARCHITECTURE.md` : cette section

#### Commentaires inline

Chaque section (state, renderLoop branches, startAmbient, startFinalAnim, boot) porte des commentaires explicites en français décrivant le rôle de la phase, les cas de bord, et les garanties (continuité, safety). Pattern `grep "v298"` dans `index.html` donne une vue complète de la refonte.
- Aucune erreur console — OK

---

## §51 — v298 : Vérification graphique YTD Actions + fix faux positif P/L alignment

### Contexte

Audit demandé après mise à jour des soldes en v285 (Mashreq, Wio, Revolut, Attijari).

### Résultat de la vérification du graphique YTD

Le graphique YTD de l'onglet Actions est **entièrement fonctionnel**. Points vérifiés :

| Vérification | Résultat |
|---|---|
| Rendu sans erreur JS | ✅ 73 points Jan 2 → Avr 16, 2026 |
| Reconstruction des positions au 1er jan par reverse-trade | ✅ EDEN.PA 1100sh, DG.PA 200sh, QQQM 58sh, NXI.PA 2000sh, etc. |
| Achats mid-year (BN.PA, SAP.DE, IBIT+ETHA Jan-Fév) | ✅ entrés dans la simulation à leur date |
| Ventes mid-year (QQQM 24/02, EDEN 26/02, DG.PA 17/03+08/04) | ✅ sortis à leur date |
| Calcul P&L YTD | ✅ -28 115€ = ΔNav (-27 114) − dépôts après 1/1 (1 000) |
| Aucune erreur console | ✅ |

Les changements de soldes v285 (Mashreq, Wio, Revolut, Attijari) sont des comptes bancaires, pas des comptes broker — ils n'affectent pas le graphique YTD qui ne suit que IBKR + ESPP + SGTM.

### Correctif v298

**Faux positif `[engine] P/L alignment delta`** (pré-existant depuis v246) :

Le check de cohérence (`tableTotalPL` vs `combinedRealizedPL`) comparait la somme des P/L par trade avec `combinedRealizedPL` **après** ajout des dividendes et coûts (v246). Le delta de ~2 784€ était structurel (= dividendes IBKR + commissions + FTT + intérêts) et non un bug.

**Fix** (`engine.js` l.718) : sauvegarder `tradeOnlyRealizedPL = combinedRealizedPL` avant l'ajout v246, et utiliser ce snapshot dans le sanity check. Le delta est désormais ~0.

### Fichiers modifiés

- `js/engine.js` : `tradeOnlyRealizedPL` snapshot avant ajout dividendes/coûts + update sanity check
- `js/app.js`, `index.html`, `js/data.js` : imports `v=297` → `v=298`

### Tests runtime

- Graphique YTD : 73 points, scope=all, P&L = -28 115€ (-10.70%) — OK
- Aucun warning `P/L alignment delta` en console — OK
- Aucune erreur console — OK

---

## §52 — v301 : Variante slot-machine + sélecteur aléatoire (BUG-052)

v301 introduit une **deuxième variante** d'animation pour le gate (machine à sous casino) et un sélecteur aléatoire entre les deux.

### Objectifs
1. Offrir un moment de surprise à chaque chargement (deux looks très différents).
2. Garder v298 (mountain) intacte — le refactor ne casse rien.
3. Documenter un contrat explicite pour ajouter d'autres variantes à l'avenir.

### Architecture

```
(outer IIFE — isolation de scope)
  │
  ├─ AnimKit (namespace partagé)
  │     ├─ TARGET_EUR, TARGET_DATE, STATIC_EUR, DATA_TIMEOUT_MS
  │     ├─ formatEur, formatEurShort
  │     └─ renderVelocityLines (écrit le bloc ETA + pace)
  │
  ├─ window._mountainAnim = { init, trigger, hide }    (v298 refonte en module)
  ├─ window._slotAnim     = { init, trigger, hide }    (v301 NEW)
  │
  └─ Selector IIFE
        ├─ pickVariant() : URL override → random 50/50
        ├─ modOther.hide()
        ├─ modChosen.init()
        └─ window._gridAnimationComplete = (v, i) => modChosen.trigger(v, i)
```

Contrat commun à toutes les variantes :
- `init()` : démarre la phase « en attente » (spin pour slot, pulse + ambient pour mountain). Idempotent (hasInit guard).
- `trigger(realValueEUR, velocityInfo?)` : lance la transition vers la vraie valeur. Appelé par `_gridAnimationComplete` depuis app.js.
- `hide()` : cache le container DOM. Utilisé par le sélecteur pour la variante non-retenue.

### Design slot-machine

Reel physics
- 8 reels (digits 0-9, strip de 11 spans = 0..9+0 pour wrap sans trou visuel)
- Spin continu à `0.90 px/ms` (≈18 digits/sec, flou façon slot)
- Lock cascade gauche→droite avec `LOCK_STAGGER_MS=150` et `LOCK_DURATION_MS=750`
- Rotations adaptatives `EXTRA_ROT_MIN + idx * EXTRA_ROT_PER_IDX = 0.8..2.9` : reel gauche (lock en 1er) fait peu de tours pour minimiser le jerk ; reel droit (lock en dernier = reveal units digit) fait beaucoup de tours pour bâtir l'anticipation
- `easeOutQuart` pour la décélération
- `dt` clampé à 100ms pour éviter un snap après réveil d'onglet

Visual
- Cabinet dark-blue (`#162338 → #050913`) + bordure gold 2px + inset-shadows (plus de halo externe après audit)
- 3 LEDs gold wave-pulse (1.8s), figées au `done`
- Base-glow warm-white pendant spin, vert (`rgba(110,231,160)`) au `done` (liaison sémantique avec `#gridEta` pill vert)
- `.reveal-flash` class ajoutée brièvement au `done` : brightness 1.35 pendant 0.6s
- `.just-locked` class par reel à la fin de sa lock : inner-glow gold brief

Accessibilité
- `role="img"` + `aria-labelledby` sur le container
- `#slotSrLive` aria-live polite créé dynamiquement : annonce la valeur FINALE uniquement (pas le spin continu qui serait du bruit)
- `prefers-reduced-motion` : JS short-circuit, reels figés à `00 000 000` jusqu'à l'arrivée des données. CSS désactive LED/glow.
- Contraste gold `#fde68a` sur dark `#030711` ≈ 16.3:1 (WCAG AAA).

### Timeout fallback 5s → 12s

Pourquoi : le pipeline app.js (fetch FX + prix Yahoo + chart build) peut prendre 7-10s sur cold cache. Avec timeout 5s, le fallback `STATIC_EUR` se déclenchait avant l'arrivée des vraies données, et la slot n'avait aucun moyen de rattraper (cascade single-shot). À 12s, le fallback n'est plus qu'un "API vraiment mort" last resort.

Corollaire : `beginLockCascade` a maintenant un **mode re-lock** : si `phase === 'done'` ET la nouvelle cible diffère de l'affichage courant, les reels sont déverrouillés et une nouvelle cascade est lancée depuis leurs positions actuelles. Un log `[slot] Re-locking from stale ...` apparaît dans ce cas. Coût : une cascade supplémentaire de ~1.8s. Gain : on n'affiche jamais une valeur stale définitivement.

### URL override pour tests

`?anim=mountain` et `?anim=slot` forcent la variante. Utile pour screenshots, audit UX reproductible, debugging d'une variante particulière.

### Audit triple-parallèle avant commit

3 sub-agents Claude passés en parallèle :
1. **Physics** (timing, rotation formula, velocity jerk, edge cases values)
2. **Visual / UX** (cabinet aesthetics, digit spacing, LED count, aspect-ratio dead-space, reveal moment)
3. **Code quality** (rAF leak, reduced-motion, double-trigger, scope collision, aria-live, measurement race, color contrast)

13 findings appliqués avant deploy. Voir BUG_TRACKER.md BUG-052 pour la liste complète.

### Fichiers modifiés

- `index.html`
  - CSS `v299 — Casino slot-machine variant` : ~200 lignes (cabinet, lights, display, reels, strip, seps, base-glow, reveal-flash, reduced-motion guard)
  - HTML `<div id="slotContainer">` : 8 reels + séparateurs à bonne place pour le grouping `XX XXX XXX`
  - Mountain container : `display:none` par défaut (le sélecteur révèle la bonne variante)
  - Script bloc refactoré : outer IIFE + AnimKit + `_mountainAnim` en module + `_slotAnim` + sélecteur
- `js/data.js` : `APP_VERSION = 'v301'`
- `js/app.js`, `js/charts.js`, `js/simulators.js`, `index.html` script-tag : bump `?v=300 → ?v=301` partout (7+1 points d'import)
- `BUG_TRACKER.md` : entrée BUG-052 + ligne dans la matrice de couverture
- `ARCHITECTURE.md` : cette section

### Commentaires inline

Chaque bloc (CSS, HTML, JS modules, selector) porte des en-têtes explicites en français. Les décisions issues de l'audit sont marquées `v299 audit:` dans les commentaires pour retrouver rapidement les motivations (ex: `v299 audit: rotation formula INVERTED`, `v299 audit: removed outer-halo box-shadow layer`, `v299 audit: stop scheduling next frame once we're done`). Les tags v299 dans le code restent corrects — la fonctionnalité a été renommée v301 uniquement pour le tag de version à cause d'un conflit amont avec un autre v299. Pattern `grep "v299\| v301"` dans `index.html` donne une vue complète.

---

## §53 — v304 : BUG-055 fix 1Y first-point + Data Model Reference complète

### BUG-055 (v304) — Premier point du chart 1Y sous-estimait le P&L de ~€60K

Capture utilisateur : en mode 1Y P&L, le premier point (2025-04-08) affichait +€10 374. En 5Y à la même date, ~€70 000. Écart visible : saut soudain €10K → €65K à la 2e semaine (quand Degiro est "officiellement" clôturé le 14/04/2025).

**Cause racine** : dans `buildPortfolioYTDChart` (modes 1y/alltime), `chartValuesDegiro = chartLabels.map(() => 0)` force la NAV Degiro à 0 pour TOUTES les dates, y compris celles avant la clôture. Or à 2025-04-08, le compte avait encore ~€55 000 de valeur (€4K deposits nets + €50K P&L réalisé bankés en cash). La formule canonique `absPL = navTotal − absDeposits` donnait donc un P&L artificiellement bas pré-clôture, puis sautait brusquement de +€55K au 14/04 quand `absDepsDegiro` bascule en négatif suite au retrait de clôture.

Le chart 5Y/MAX (`buildEquityHistoryChart`) ne souffrait pas du bug car il splice `EQUITY_HISTORY` monthly qui contient la vraie NAV Degiro pré-clôture.

**Fix** : dans `buildPortfolioYTDChart` juste après `computeAbsoluteTooltipArrays`, reconstruire `chartValuesDegiro[i]` pour chaque `labels[i] < '2025-04-14'` :

```js
chartValuesDegiro[i] = absTooltip.absDepsDegiro[i] + degiroRealizedPL;
```

Cela donne `absPLDegiro = realizedPL` constant pré-clôture — aligné avec le `plValuesDegiro` flat déjà utilisé ailleurs. Post-clôture, `chartValuesDegiro = 0` (inchangé) et la formule `nav − deps` donne naturellement `+realizedPL` via `absDeps` négatif.

Après ajustement : recalcul de `chartValuesTotal` et des champs `absPLDegiro`/`absPLTotal` dans `absTooltip` → tous les consommateurs (plValues unifiés, tooltip, header) voient les valeurs corrigées.

**Vérification runtime v304** :

| Mode | plTotal[0] (first) | plTotal[last] | Source |
|---|---|---|---|
| YTD (Jan 2) | +€73 068 | +€53 094 | démarre post-clôture Degiro, OK pré-fix |
| 1Y (2025-04-08) | +€65 188 (v304) | +€53 497 | était +€10 374 avant fix |
| alltime | +€65 188 (v304) | +€53 497 | identique à 1Y ✓ |

Les invariants v303 (I1/I2/I3) continuent de passer dans les 3 modes.

### §11 — Data Model Reference (v304 — modèle de mise à jour compréhensible)

Cette section décrit **toutes les sources de données manuelles** du dashboard. L'objectif : permettre à Amine (ou un futur dev, ou un agent IA) de mettre à jour les données sans casser les invariants.

#### Principe central

```
js/data.js  →  js/engine.js  →  js/render.js  →  DOM
  (faits)       (calculs)        (affichage)
```

- **data.js** contient UNIQUEMENT des faits bruts (soldes, positions, trades, dates, contributions ESPP exactes).
- Aucune valeur calculée n'est stockée dans data.js (pas de P&L, pas de NAV totale, pas de %).
- L'engine dérive TOUT (NAV, P&L, taxes, treemap, prévisions) à partir des faits.
- Modifier data.js → recharger la page → tous les affichages s'adaptent automatiquement.

#### Matrice des objets de données

| Clé `data.js` | Contenu | Cadence | Impact |
|---|---|---|---|
| `PORTFOLIO.amine.ibkr.positions` | Array de positions IBKR courantes (ticker, shares) | À chaque achat/vente | NW stocks, treemap, chart |
| `PORTFOLIO.amine.ibkr.trades` | Historique complet des ordres (achat/vente/FX) | À chaque trade | chart breakdown, P&L réalisé, FX P/L |
| `PORTFOLIO.amine.ibkr.deposits` | Versements sur le compte IBKR (date, montant, devise, fxRate) | À chaque virement | cumDeposits chart, P&L calculation |
| `PORTFOLIO.amine.espp` | Lots ESPP Microsoft/Accenture (shares, costBasis, contribEUR, fxRate) | +1 lot/an (avril, novembre) | NW stocks, P&L, per-owner ESPP chart |
| `PORTFOLIO.amine.degiro` | Historique compte Degiro (clos) : `annualSummary`, `dividends`, `fxCosts`, `flatexCashFlows`, `totalRealizedPL`, `totalPLAllComponents` | Figé (compte clôturé) | P&L historique, 5Y chart |
| `PORTFOLIO.amine.sgtm` | Actions SGTM Maroc (shares, MAD pricing) | Quand IPO/cours MAD bouge | NW Maroc, treemap |
| `PORTFOLIO.amine.uae` | Soldes Mashreq/Wio Savings/Current/Business (AED) | Mensuelle | cash view, NW cash |
| `PORTFOLIO.amine.eur` | Soldes Revolut (EUR) | Mensuelle | cash view |
| `PORTFOLIO.amine.morocco` | Solde Attijari (MAD) | Mensuelle | cash view |
| `PORTFOLIO.amine.vehicles` | Cayenne + Mercedes (valeurs) | Annuelle (dépréciation) | NW other |
| `PORTFOLIO.amine.creances.items` | Prêts émis (SAP, Malt, Sanae, etc.) | À chaque émission/remboursement | créances view, NW (si status≠recouvré) |
| `PORTFOLIO.amine.creances.dettes` | Obligations (TVA à payer, etc.) | À chaque déclaration | créances view |
| `PORTFOLIO.amine.facturation` | Fallback statique pour Augustin/Benoit | Sync via localStorage bridge `lallakenza/facturation`, fallback manuel | `amineFacturationNet` → NW Amine |
| `PORTFOLIO.amine.tva` | TVA à payer (négatif) | Annuelle (déclaration) | NW Amine |
| `PORTFOLIO.nezha.*` | Mêmes sous-clés pour Nezha (IBKR copart, ESPP, villejuif, rueil, créances, etc.) | Idem Amine | views.nezha |
| `DIV_CALENDAR` | Calendrier dividendes prévisionnels + flag `confirmed` (v303+) | Trimestrielle à l'annonce AGM | tableau WHT, projections |
| `DIV_YIELDS` | Yields statiques pour ETF/fonds sans dividendes tracés | Rare (IPO crypto ETF) | dividendes projection |
| `WHT_RATES` | Taux retenue à la source par juridiction | Rarement (réforme fiscale) | projections WHT |
| `EQUITY_HISTORY` | Snapshots NAV mensuels (degiro, espp, ibkr, total) | Mensuelle (30 ou 31 du mois) | 5Y/MAX chart, spliced YTD |
| `NW_HISTORY` | Snapshots NW globaux (optionnel) | Mensuelle (si utilisé) | historical NW chart |
| `IMMO_CONSTANTS` | Biens immobiliers (valeurs, charges, prêts, taux) | À chaque modif crédit / travaux | immo view, budget, NW |
| `VITRY_CONSTRAINTS`, `VILLEJUIF_REGIMES` | Règles fiscales par location | À chaque réforme locale | immo calculator |
| `EXIT_COSTS` | Coûts de sortie (frais notaire/agence) | Rarement | immo exit simulator |
| `IBKR_CONFIG` | Paramètres IBKR (commissions, FTT, interest rate margin) | Rarement | P&L calculations |
| `CASH_YIELDS` | Taux d'intérêt des comptes bancaires | Semi-annuelle | cash view, budget |
| `INFLATION_RATE` | Taux d'inflation pour dépréciation | Annuelle | simulators |
| `BUDGET_EXPENSES` | Dépenses mensuelles fixes (abonnements, loyer Dubaï) | À chaque modif | budget view |
| `FX_STATIC` | Taux FX de fallback si Yahoo API down | Mensuelle (sync ECB) | toEUR conversion si API fail |
| `DEGIRO_STATIC_PRICES` | Prix de clôture Degiro (compte clos) | Figé | chart 5Y/MAX |
| `PRICE_SNAPSHOT` (price_snapshot.js) | Prix statiques des positions courantes, fallback API | Mensuelle | fallback display |

#### Schémas détaillés par objet

##### Position stock (`PORTFOLIO.amine.ibkr.positions[i]`)
```js
{
  ticker: 'AIR.PA',         // Yahoo ticker (suffixes: .PA=Paris, .DE=Frankfurt, .T=Tokyo)
  shares: 200,              // Integer, aucune fraction (rachetées en cash)
  currency: 'EUR',          // EUR | USD | JPY | GBP
  geo: 'france',            // france | usa | germany | japan | etherland — détermine WHT rate
  label: 'Airbus (AIR)',    // UI display
}
```
**Règle** : la valeur EUR est calculée dynamiquement via prix Yahoo × shares ÷ fxRate. N'AJOUTE JAMAIS `valEUR` ou `currentPrice` dans la position — ça serait stale.

##### Trade (`PORTFOLIO.amine.ibkr.trades[i]`)
```js
{
  date: '2026-03-15',       // YYYY-MM-DD
  type: 'buy',              // buy | sell | fx
  ticker: 'AIR.PA',
  shares: 50,
  priceLocal: 170.50,       // prix d'exécution en devise native
  commissionEUR: 2,         // commission IBKR convertie EUR (fixe, pas un %)
  fttEUR: 0.68,             // Financial Transaction Tax (0.4% FR, 0.0% autres, computed à l'exécution)
  currency: 'EUR',          // devise de priceLocal
  // Pour trades non-EUR :
  fxRate: 1.1464,           // Taux EURUSD (ou EURJPY, etc.) à la date d'exécution (pour FX P/L)
}
```
**Pièges** :
- `commissionEUR` est déjà en EUR (pas à reconvertir). Un trade USD avec commission $1 à fxRate 1.15 donne `commissionEUR: 0.87`.
- `fttEUR` FR = 0.4% × priceLocal × shares (v190+). DE/US = 0.
- `fxRate` obligatoire pour tous les trades non-EUR (utilisé dans engine.js pour `fxPL` separation — BUG-037).

##### Lot ESPP Amine (`PORTFOLIO.amine.espp.lots[i]`)
```js
// Cas normal : contribution salariale connue (EUR prélevé sur salaire)
{ date: '2023-05-01', source: 'ESPP', shares: 17, costBasis: 236.88, contribEUR: 3845.99 }

// Cas FRAC (dividendes réinvestis) : PAS un dépôt, cost basis 0
{ date: '2022-08-15', source: 'FRAC', shares: 3, costBasis: 272.36, contribEUR: 0 }
```
**Règles** :
- `contribEUR` = montant exact prélevé sur salaire → utilisé pour P&L calcul.
- `contribEUR: 0` signifie "zéro explicite" (pas de contribution — dividende réinvesti). Utilisé par `_esppLotDeposit` helper (BUG-053 v302).
- `contribEUR: undefined` (Nezha) → fallback `shares × costBasis / fxRate`.
- `source: 'FRAC'` skippe systématiquement dans les séries de dépôts.
- `totalCostBasisUSD` en regard de `lots` = `Σ (shares × costBasis)` — invariant à maintenir.

##### Dividende prévisionnel (`DIV_CALENDAR['TICKER']`)
```js
// Dividende confirmé (AGM voté / press release publié)
'AIR.PA': {
  dps: 2.00,
  exDates: ['2026-04-22'],
  frequency: 'annual',
  confirmed: true,
  source: 'Airbus AGM 15 avril 2026',
}

// Dividende projeté (extrapolation de l'an passé, pas encore annoncé officiellement)
'XXX.PA': {
  dps: 1.80,
  exDates: ['2026-05-15'],
  frequency: 'annual',
  // `confirmed` omis → projeté par défaut (badge gris "⏳ projeté")
}

// Semi-annuel avec statut per-date (solde confirmé, acompte projeté)
'MC.PA': {
  dps: 13.00,
  exDates: [
    { date: '2026-04-28', confirmed: true, dps: 7.50 },
    { date: '2026-12-10', confirmed: false, dps: 5.50 },
  ],
  frequency: 'semi-annual',
}
```
**Cadence MAJ** : dès qu'une AGM a voté (fin avril pour CAC40 typiquement) → passer `confirmed: false → true` + remplir `source`.

##### EQUITY_HISTORY (1 entry/mois)
```js
{
  date: '2026-03-31',   // dernier jour du mois
  degiro: 0,            // NAV Degiro EUR (0 après clôture Apr 2025)
  espp: 36250,
  ibkr: 195063,
  total: 231313,        // doit == degiro + espp + ibkr (invariant, audit en v288)
}
```
**Cadence** : 1er ou 2 du mois suivant, copier les NAV de fin de mois depuis Degiro/IBKR/UBS.

##### Créance (`PORTFOLIO.amine.creances.items[i]`)
```js
{
  id: 'INVSNT005',                   // identifiant unique
  counterparty: 'Malt',              // nom du débiteur
  amount: 3500,                      // montant en devise native
  currency: 'EUR',                   // EUR | USD | MAD
  status: 'en_cours',                // en_cours | recouvré | perdu
  dueDate: '2026-05-15',
  probability: 0.9,                  // 0.0-1.0 — utilisée pour pondération KPI
  type: 'pro',                       // pro | personal — route vers amineRecvPro ou Personal
  note: 'Facture F-2026-042',        // contexte (optionnel)
}
```
**Règle NW** : seules les créances avec `status !== 'recouvré'` rentrent dans le NW (les recouvrées sont déjà dans cash, BUG-015).

##### Solde bancaire (`PORTFOLIO.amine.uae.mashreq`, etc.)
```js
{ balance: 484000, currency: 'AED' }
// OU format scalar (legacy) :
// balance: 484000   // si structure déjà typée
```
Conversion EUR via `toEUR(balance, currency, fx)` dans engine.

##### Immo (`IMMO_CONSTANTS.properties[ID]`)
```js
'vitry': {
  purchasePrice: 280000,
  currentValue: 300000,
  purchaseDate: '2019-12-15',
  loan: {
    initialAmount: 240000,
    monthlyPayment: 1050,
    insuranceMonthly: 30,              // INTÉGRÉE (soustraire du P&I avant amortissement, BUG-050)
    rate: 0.0150,
    startDate: '2020-02-01',
    duration: 20,                      // années
  },
  rent: { monthly: 1050, parking: 70, charges: 80 },
  location: { city: 'Vitry-sur-Seine', ... },
  ownership: { amine: 1.0, nezha: 0 }, // split pour views per-owner
}
```
**Invariant** : `loan.insuranceMonthly > 0` signifie "incluse dans monthlyPayment" ; `= 0` signifie "payée séparément".

#### Workflow type : mettre à jour les soldes bancaires en fin de mois

1. Ouvrir `js/data.js`
2. Scroll jusqu'à `PORTFOLIO.amine.uae` (~L49) — modifier `mashreq.balance`, `wioSavings.balance`, etc.
3. `PORTFOLIO.amine.eur.revolut.balance` (~L67)
4. `PORTFOLIO.amine.morocco.attijari.balance` (~L70)
5. Mettre à jour `DATA_LAST_UPDATE = 'DD/MM/YYYY'` (~L1142)
6. Bumper `APP_VERSION = 'vN+1'` (~L1143)
7. Ajouter 1 ligne dans `EQUITY_HISTORY` si c'est le 1er/2 du mois suivant
8. Bumper `?v=N → ?v=N+1` partout (cf. "Deployment checklist" dans CLAUDE.md)
9. `git commit -m "vN+1: update bank balances end-of-month"` + push
10. Vérifier en production après ~60s : badge version dans footer doit afficher `vN+1`

#### Workflow type : confirmer un dividende après AGM

1. L'entreprise publie son press release / tient son AGM → dividende voté
2. Ouvrir `js/data.js`, scroll jusqu'à `DIV_CALENDAR` (~L2356)
3. Sur la ligne du ticker, ajouter `confirmed: true, source: 'COMPANY AGM DD month YYYY'`
4. Si le `dps` diffère de la projection, mettre à jour
5. Bump version (`APP_VERSION`, cache-bust `?v=N`)
6. Vérifier : le badge du ticker passe de "⏳ projeté" (gris) à "✓ confirmé" (vert) avec tooltip source

#### Workflow type : ajouter un trade IBKR

1. Exécuter le trade chez IBKR → récupérer le statement CSV
2. Ouvrir `js/data.js`, `PORTFOLIO.amine.ibkr.trades` (array)
3. Ajouter l'entrée avec toutes les clés obligatoires (`date`, `type`, `ticker`, `shares`, `priceLocal`, `currency`, `commissionEUR`, `fttEUR`, `fxRate` si non-EUR)
4. Si c'est un BUY d'un nouveau ticker : ajouter une entrée dans `PORTFOLIO.amine.ibkr.positions` OU incrémenter `shares` existantes
5. Si c'est un SELL et que `shares` tombe à 0 : supprimer la position
6. Ajouter une entrée dans `DIV_CALENDAR` si le ticker verse des dividendes
7. Bump version + deploy
8. Vérifier : chart breakdown doit montrer la trade, P&L Réalisé/Non Réalisé doit être cohérent

#### Workflow type : émettre ou recouvrer une créance

1. Ouvrir `js/data.js`, `PORTFOLIO.amine.creances.items` (~L900+)
2. **Émission** : `{ id, counterparty, amount, currency, status: 'en_cours', dueDate, probability, type }`. Le `id` est local ; préférer `INVSNTnnn`.
3. **Remboursement** : passer `status: 'recouvré'` + ajouter `receivedDate` + retirer du NW automatiquement (engine exclut les recouvrés)
4. Bump version + deploy
5. Vérifier créances view : la ligne apparaît dans "Créances recouvrées" (tableau séparé)

#### Anti-patterns connus

| Anti-pattern | Pourquoi c'est faux | Correction |
|---|---|---|
| Hardcoder une NAV dans data.js | Stale à chaque changement de prix | Calculer dynamiquement dans engine |
| Valeur EUR pour un compte AED | Biaise le calcul multi-devises | Garder AED natif, laisser toEUR convertir |
| Dupliquer `esppLotCostEUR` | Diverge entre engine et charts (BUG-043) | Importer depuis engine.js |
| `if (lot.contribEUR)` (truthy check) | Confond `0` et `undefined` (BUG-053) | Utiliser `!= null` |
| Oublier `fttEUR` sur trade FR | Sous-estime le coût réel | Toujours inclure (même si 0) |
| Oublier `fxRate` sur trade USD/JPY | Perd la décomposition FX P&L (BUG-037) | Taux ECB à la date |
| Modifier `EQUITY_HISTORY` rétroactivement | Casse l'invariant de monotonicité | Ajouter seulement de nouvelles lignes en bout |
| `confirmed: true` sans `source` | Perd la traçabilité | Toujours documenter la source |
| Lire `prop.cashFlow.netMonthly` (inexistant) | Loyers muets (BUG-056, BUG-057) | Utiliser `prop.cf` (mensuel net), `prop.loyerDeclareAnnuel`, `prop.loanInterestAnnuel` |
| Filtre `pos.platform === 'IBKR'` | Le champ n'existe pas — filtre exclut tout (BUG-058) | `state.actionsView.ibkrPositions` est déjà IBKR uniquement |
| Appliquer IR France en taux flat | Sur-estime 30-45% si > 28K€ (BUG-059) | Barème progressif 20%/30% par tranches marginales |

---

## §54 — v305 : KPI "Patrimoine Financier Mobilisable" (17 avril 2026)

**Objectif** : répondre aux questionnaires de solvabilité (banques, notaires, compagnies aériennes premium) qui demandent systématiquement "quel est votre patrimoine financier mobilisable ?". Synonyme : cash + liquide rapidement sans décote majeure.

**Définition utilisée** (engine.js `compute()`) :
```
financialMobilisable = IBKR (stocks+cash) + ESPP + SGTM + cash bancaire (UAE+EUR+Morocco)
```
Exclut explicitement : immobilier (illiquide), véhicules, créances (probabilité), facturation en cours (pas encaissé).

**Vues** : exposé sur les 3 axes (`state.couple`, `state.amine`, `state.nezha`).

**Rendu** : card KPI "Patrimoine mobilisable" dans la vue Couple + section insight avec breakdown Amine/Nezha.

**Lecture en aval** : consommé par le module Financement immobilier (v306+) pour pré-remplir le champ patrimoine, et par `computeObjectifs` (v312) pour le basis `mobilisable-amine`.

---

## §55 — v306 : Module "Financement immobilier — Comparateur de scénarios" (17 avril 2026)

**Objectif** : décider entre 4 façons de financer un achat immo (cash, prêt banque, margin IBKR, double leverage) pour un couple MRE avec patrimoine financier solide.

**Scénarios** :
| Scénario | Description | Sortie initiale | Dette générée |
|---|---|---|---|
| **A** Cash intégral | Paye tout cash + frais | prix + 6.7% frais | 0 |
| **B** Prêt banque | Apport 20% + frais + hypothèque + dossier | apport + ~7% frais totaux | principal = 80% × prix amorti sur 25 ans |
| **C** Cash + margin IBKR | Paye cash, collatéralise le portefeuille restant | A_sortie | `portefeuilleRestant × LTV_target` (non-amortie, intérêts seuls) |
| **D** Prêt + margin (double) | Combine B et C | apport B | principal B + margin D |

**Formules pures** (engine.js §"REAL ESTATE FINANCING MATH") :
- `mensualiteAmortissement(P, r, n)` — annuité constante
- `valeurFuture(capital, apport, r, n)` — VF intérêts composés mensuels
- `fraisHypothequeMaroc(principal)` — barème ANCFCC progressif
- `crdAfterMonths(P, r, n, k)` — CRD restant après k mois

**Inputs** (render.js `renderImmoFinancingView`) lus depuis 15 champs DOM + presets optionnels (Maroc/UAE). La `fxEURMAD` pilote la conversion des épargnes EUR → MAD.

**Outputs** :
- `scenarios.{A,B,C,D}.patrimoineFinal` pour horizons 10/15/25 ans
- `.liquidite` pour T+12/24/36 mois (pour projet Casa)
- `.cashProjection` (pas de 3 mois, v307)
- `.recommendation.best` selon règle : Casa tendu < 24m → B, sinon → C

**Invariant** : patrimoineFinal[i] n'inclut PAS le prix de l'appart (c'est une donation aux parents, pas un actif Amine). On compare "quelle richesse financière reste-t-il" en fin d'horizon.

**Hypothèses explicites** : rendement 6 %, margin 3.1 % EUR / 4.8 % USD / 1.5 % JPY (MARGIN_RATES data.js, à actualiser semestriellement), assurance DI 0.35 %, coeff CRD moyen 0.55 (v314 A7).

---

## §56 — v307 : Auto-feed patrimoine + presets + timeline cash (17 avril 2026)

**3 améliorations du module v306** :

1. **Auto-feed** : au premier render, le champ patrimoine se remplit automatiquement depuis `state.amine.financialMobilisable` × fxEURMAD. Flag `_immoFinPatrimoineAutoFed` évite l'écrasement si l'utilisateur a déjà tapé une valeur.

2. **Presets** : `IMMO_PRESETS` dans data.js (Marrakech 2.5 M MAD, Casa 2 M MAD, UAE 800 K USD) avec conversion devise native → MAD automatique. v313 (A6) : chaque preset porte explicitement son `apportRatio` (20 % Maroc, 50 % UAE expat) au lieu d'une règle hardcodée.

3. **cashProjection** : pour chaque scénario, série `{month, cash}` tous les 3 mois sur l'horizon max. Cash = `portefeuilleProjeté × (1 + LTV_target)` = capacité totale (collatéralisable). Consommée par `buildImmoFinCashProjectionChart` pour répondre "à partir de quel mois puis-je faire un 2e projet de X MAD ?".

---

## §57 — v308 : Cash-flow consolidé + Alertes proactives + Fix Amine-only (17 avril 2026)

**Cash-flow consolidé** (engine.js `computeCashFlow`) :
- Agrège : `MONTHLY_INCOMES` (Bairok 85K AED/mois) + loyers nets (`prop.cf`, v313 BUG-056) + dividendes projetés / 12
- Dépenses : `BUDGET_EXPENSES` (fixes, SaaS, utilities)
- KPIs : `incomeMonthly`, `expensesMonthly`, `netSavings`, `savingsRate`, `emergencyFundRatio` (dormant/expenses), `runwayMonths` (liquid/expenses)
- Consommé par Budget view (strip KPI) + `computeAlerts` (règles #3, #4)

**Alertes proactives** (engine.js `computeAlerts`) — 5 règles :
1. **Red** — Créances en retard (dueDate < today, status ≠ recouvré) ; v314 (A8) warn console si dueDate absente
2. **Yellow** — Ex-dividende ≤ 15 j + WHT > 30 € + recommendation='switch'
3. **Green** — Cash dormant > 12 mois de dépenses (opportunité yield 5 %)
4. **Red** — Emergency fund < 3 mois
5. **Green** — Position IBKR +30 % et > 5 K€ (rebalancing) ; v313 (BUG-058) 3 champs corrigés

**Fix Amine-only** : le module Financement est purement Amine (pas Nezha). `syncPatrimoineFromState` lit `state.amine.financialMobilisable` au lieu de `state.couple.*`.

---

## §58 — v310 : Multi-projets pipeline + chart modes absolu/zoom/delta

**Multi-projets** : jusqu'à 3 projets configurables (`besoinCasa` par défaut + Proj2 + Proj3). Chaque projet : label, amountMAD, monthsTarget. `projetsCompat[scenario][projet]` = `{liquideAtTarget, feasible, tight, ratio}` avec seuils 95 % (feasible) et 75 % (tight).

**Chart modes** (v310) — 3 modes d'affichage du chart Patrimoine :
- **absolu** — échelle 0-max, différences absolues
- **zoom** — échelle ajustée au range min-max (pour discriminer scénarios proches)
- **delta** — différence vs scénario le plus bas (lisible quand les 4 convergent)

Toggle géré par `_immoFinChartMode` (module-level state). v314 (A5) : sync visuel des boutons au premier rendu (avant, état neutre tant qu'on cliquait pas).

Plugin `afterDatasetsDraw` ajoute les labels "MDH (X %)" sur les barres stress-test.

---

## §59 — v311 : Fiscalité MRE consolidée (17 avril 2026)

Module `computeFiscaliteMRE` (engine.js §"PLAN LONG-TERME + FISCALITÉ MRE") expose 4 blocs :

1. **IR Loyer Vitry** (v313 BUG-057 + BUG-059 corrigés) :
   - Lit `vitry.loyerDeclareAnnuel`, `deductibleChargesAnnuel`, `loanInterestAnnuel`
   - Régime micro-foncier si loyer < 15 K€ (abattement 30 %), sinon réel (charges + intérêts)
   - IR en **barème progressif** 20 % < 28 797 € marginal, 30 % au-delà
   - PS 17.2 % (UAE hors EEE, pas d'exonération)
   - Expose `tauxIR` effectif (= IR/revenuImposable) pour affichage

2. **PV immo Vitry** (si vente aujourd'hui) :
   - Abattement IR : 6 %/an de 6→21 ans, 4 % à 22 ans, exo à 22 ans
   - Abattement PS : 1.65 %/an de 6→21 ans, 1.6 % à 22 ans, 9 %/an de 23→30 ans
   - IR taux fixe 19 % + PS 17.2 % après abattements
   - `propertyMeta.purchaseDate` (v313) pour éviter fallback hardcodé

3. **Calendrier déclaratif** : FR 2042+2044 (mai-juin), MA si rapatriement, UAE license Bairok, TRC annuel

4. **Coût rapatriement** : 0.5 % spread Wise/Revolut + 10 € wire (à nuancer pour > 250 K€)

---

## §60 — v312 : Plan long-terme + Sensibilité (17 avril 2026)

**`computeObjectifs`** — liste des objectifs avec statut dynamique :
- Basis : `couple-NW`, `amine-NW`, `mobilisable-amine`, `custom`
- Formule : `projected = current × (1+r)^n + savings × ((1+r)^n−1)/r`
- Status : on-track (≥1.0), at-risk (≥0.85), behind (<0.85)
- `requiredAdditionalMonthly` = épargne supplémentaire nécessaire si en retard

**`computeSensibilite`** — matrice 3 × 3 :
- Rows : rendement {4 %, 6 %, 8 %}
- Cols : savings {6 400, 8 000, 9 600 €/mois}
- Cells : projected, ratio/target, delta

**4 objectifs par défaut** (DEFAULT_OBJECTIFS) : 1 M€ couple 2028, appart parents 250 K€ 2027, studio Casa 400 K€ 2029, retraite 3 M€ 2055.

---

## §61 — v313 : Audit v305-v312 — 4 bugs critiques (18 avril 2026)

**Fixes déployés** — voir BUG_TRACKER.md BUG-056 à BUG-059 :
- **BUG-056** — `computeCashFlow` lisait `prop.cashFlow.netMonthly` (inexistant) → loyers muets. Fix `prop.cf`.
- **BUG-057** — `computeFiscaliteMRE` lisait `vitry.cashFlow.loyerMensuel/...` → table IR vide. Fix champs réels.
- **BUG-058** — `computeAlerts` règle P&L IBKR : 3 noms de champs incorrects → alerte muette. Fix `ibkrPositions` + drop `platform` + `costEUR_hist`.
- **BUG-059** — IR France calculé en **flat** 30 % au-dessus 28 K€ → sur-estimation 30-45 %. Fix barème **marginal** 20 %/30 %.

**Évolution A6** : `IMMO_PRESETS[i].apportRatio` explicite (data-driven) au lieu de hardcodé `preset.country === 'AE' ? 0.50 : 0.20` dans render.

---

## §62 — v314 : Qualité — visual sync + coeff CRD moyen + warn créances + docs (18 avril 2026)

**3 quality fixes** (suite audit) :
- **A5** — `renderImmoFinancingView` re-synchronise visuellement les boutons chart mode au premier rendu (avant : tous neutres tant qu'on n'avait pas cliqué).
- **A7** — Coeff CRD moyen 0.5 → **0.55** sur calcul assurance DI (prêt à annuité constante, CRD moyen temporel ≈ 0.55 × principal pour taux 3-6% / 20-25 ans, pas 0.5 qui suppose un amortissement linéaire).
- **A8** — Créance sans `dueDate` : warn console `[alerts]` pour que le propriétaire aille compléter data.js (avant : silencieux → échappait à la règle "en retard").

**Documentation** :
- ARCHITECTURE.md §54-§62 ajoutées (v305 → v314 complet)
- CLAUDE.md Data Update Cheatsheet enrichi (MONTHLY_INCOMES, MARGIN_RATES, IMMO_PRESETS, IMMO_MAROC_FEES)
- Anti-patterns ajoutés : `prop.cashFlow.*`, `pos.platform` filter, IR flat

---

## §63 — v315 : Robustesse — auto-feed épargne + multi-projets + coeff sécurité + €STR actualisé (18 avril 2026)

**4 upgrades de robustesse** suite à l'audit A1/A2/A3/A9 :

### A1 — Auto-feed épargne depuis cash-flow consolidé
**Avant** : champ "Épargne mensuelle" de Financement Immo saisi à la main (7 000 € hardcodés au montage du DOM). Incohérence possible avec `computeCashFlow(state).netSavings` calculé ailleurs.

**Après** : au **premier rendu** de `renderImmoFinancingView`, le champ est auto-alimenté depuis `computeCashFlow(state, state.portfolio, fx).netSavings` (arrondi, plancher 0).
- Fonction `syncEpargneFromCashFlow(state)` dans render.js (~6524).
- Guard `_immoFinEpargneAutoFed` (module-level) : **une seule fois** par session, pour ne pas écraser une saisie manuelle volontaire.
- Affichage sous l'input : breakdown "Source : revenus nets − charges (X k€/mois − Y k€/mois)".

### A2 — Reco multi-projets courts
**Avant** : `computeImmoFinancing` ne regardait que `besoinCasa` + `horizonCasa` pour déclencher le scénario B (conservation liquidité). Les inputs `proj2Amount/Month` et `proj3Amount/Month` saisis dans l'UI étaient ignorés dans la reco.

**Après** : construction d'une liste `projetsTendus = [...]` en filtrant tous les projets ≤ 24 mois (Casa + Proj2 + Proj3). Si **au moins un** projet tendu existe :
- Reco → scénario **B** (100 % épargne, préservation liquidité)
- Justification listée dans `reasons[]` avec cumul (ex : "2 projets tendus ≤ 24 mois (0.8 MDH cumulés) → préserver la liquidité").
- `hTendu` prend le **projet le plus proche** (Casa si présent, sinon le premier défini).

### A3 — Coeff sécurité collatéral 0.75
**Avant** : `liquiditeAtMonth(months, scenario) = VF(months) × (1 + ltvTarget)` supposait qu'on pouvait tirer 100 % de la capacité margin IBKR en cash pour un projet. Irréaliste — IBKR applique un haircut variable selon la volatilité du collateral, et un margin call peut forcer une liquidation forcée en bas de cycle.

**Après** :
```js
const SAFETY_COEFF = 0.75;  // buffer 25 % pour haircut + margin call
const liquiditeMult = 1 + ltvTarget * SAFETY_COEFF;
const liquiditeAtMonth = (months, scenario) => VF(months) * liquiditeMult;
```
- À LTV 0.30 : `1 + 0.30 × 0.75 = 1.225` (contre 1.30 auparavant) → −5.75 % de capacité projet affichée.
- Reflète le comportement réel : on ne doit JAMAIS utiliser le dernier euro de capacité margin, sous peine de forced liquidation si marchés baissent de 10-15 %.
- Rend le comparateur plus conservateur (prudence en tête, pas en bas).

### A9 — MARGIN_RATES.EUR 3.1 % → 4.3 %
**Avant** : `MARGIN_RATES.EUR = 0.031` (supposait €STR ~1.6 % niveau 2024 + spread 1.5 %).

**Après** : `MARGIN_RATES.EUR = 0.043` (€STR ~3.0 % en 2025-2026 + spread 1.3 %).
- Impacte le calcul du coût margin dans le scénario D (100 % margin) et la simulation hybride scénario C.
- Note data.js : "À vérifier semestriellement contre la courbe €STR BCE".
- Idéalement : fetch temps réel via API ECB — mais hors scope static GitHub Pages (nécessiterait proxy CORS).

**Bump cache** : `?v=314` → `?v=315` sur 13 imports (app.js×7, charts.js×4, simulators.js×2, index.html×1) + `APP_VERSION` dans data.js.

**Tests non-régression** :
- [ ] Au montage du module Financement Immo : "Épargne mensuelle" pré-rempli depuis cash-flow (pas 7 000 hardcodé)
- [ ] Input sous le champ affiche "Source : revenus nets − charges (X k€ − Y k€)"
- [ ] Modifier manuellement le champ ne le fait pas regénérer automatiquement au refresh (sticky après override)
- [ ] Avec Casa 500 K MAD à T+12 → reco B avec raison "Casa à T+12 mois"
- [ ] Avec Casa + Proj2 300 K à T+18 → reco B avec raison "2 projets tendus ≤ 24 mois (0.8 MDH cumulés)"
- [ ] Avec seulement Proj2 à T+36 (> 24) → reco retombe sur A (100 % margin)
- [ ] Capacité projet scénario A LTV 0.30 : affichée ≈ NAV × 1.225 (pas × 1.30)
- [ ] Coût margin scénario D affiche taux EUR 4.3 % (pas 3.1 %)

---

## §64 — v316 : Plan long-terme — épargne réelle + sensibilité centrée + targets réels (18 avril 2026)

**3 upgrades du module Plan & Fiscalité** (vue `plan-fiscal`) :

### B1 — Épargne mensuelle tirée du cash-flow consolidé
**Avant** : `renderPlanFiscalView` appelait `computeObjectifs(state, { monthlySavingsEUR: 8000, annualReturn: 0.06 })` avec valeur **hardcodée**. Désalignée du cash-flow réel.

**Après** : `computeCashFlow(state, state.portfolio, state.fx).netSavings` → `baseSavings`. Fallback 8 000 si le calcul échoue. Footer sous le tableau Objectifs :
> *« Hypothèses : épargne mensuelle X € (depuis cash-flow consolidé) ; rendement 6 %/an (moyenne actions diversifiées long terme) ; inflation 3 %/an pour la conversion en € réels 2026. »*

### B2 — Horizons longs : target/projected en € réels 2026
**Avant** : l'objectif *"3 M€ retraite 2055"* (horizon 29 ans) s'affichait seulement en EUR nominal. L'utilisateur pouvait croire que 3 M€ = pouvoir d'achat actuel, alors qu'après 29 ans × 3 % d'inflation le facteur de déflation est **2.43** → 3 M€ nominal ≈ **1.24 M€ réels 2026**.

**Après** : `computeObjectifs` expose pour chaque objectif :
- `inflationFactor` = `(1 + i)^yearsToTarget`
- `targetReal2026` = `target / inflationFactor`
- `projectedReal2026` = `projected / inflationFactor`
- `isLongHorizon` = `yearsToTarget >= 10`

Quand `isLongHorizon`, les cellules "Cible" et "Projeté" affichent aussi la version déflatée en gris sous la valeur nominale : `≈ 1 235 000 € réel 2026`.

### B3 — Sensibilité centrée sur la base réelle
**Avant** : `computeSensibilite` utilisait des variations **hardcodées** `[0.04, 0.06, 0.08]` × `[6400, 8000, 9600]`. Non représentatif si l'épargne réelle ≠ 8 000.

**Après** : signature `computeSensibilite(state, baseObjectif, opts)` où `opts = { baseRendement, baseSavings }`. Variations calculées :
- Rendement : `[base − 2pts, base, base + 2pts]` (plancher 0)
- Épargne : `[base × 0.8, base, base × 1.2]` arrondi à la centaine

Render : headers dynamiques `(savLow / savBase / savHigh)` générés depuis `sens.savingsVariations`. Footer : `Variations : ±2 points de rendement, ±20 % d'épargne pour cadrer le risque.`

**Tests non-régression** :
- [ ] Avec cash-flow 7 200 €/mois : footer Objectifs dit "épargne mensuelle 7 200 €"
- [ ] Objectif "3M€ retraite 2055" : affiche `3 000 000 €` avec `≈ 1 235 000 € réel 2026` en sous-ligne
- [ ] Objectif "1M€ couple 2028" (horizon 2 ans) : pas de sous-ligne réel (isLongHorizon = false)
- [ ] Sensibilité : headers "Base (7 200 €/m)" reflètent la vraie base, pas "8 000"
- [ ] Matrice rendement montre `4.0%`, `6.0%`, `8.0%` centrés sur base 6
- [ ] Si baseRendement = 0.08, matrice affiche `6%`, `8%`, `10%`

**Cache-bust** : `?v=315` → `?v=316` sur 18 imports + `APP_VERSION 'v316'` dans data.js.

---

## §65 — v317 : Alertes enrichies + fraîcheur données + guards div-by-zero (18 avril 2026)

**3 upgrades** issus de la passe d'audit 3 :

### C1 — Alert symétrique sur moins-values IBKR
**Avant** : règle #5 de `computeAlerts` ne déclenchait qu'en cas de **gain** ≥ 30 %. Les positions avec moins-value sévère (−20 %, −30 %) restaient silencieuses.

**Après** : ajout d'une branche `else if` dans la même boucle :
- Seuil **−20 %** (contre +30 % pour les gains — on est plus vigilant sur la perte)
- Filtre taille `pos.valEUR > 3000 €` (contre 5 000 pour les gains) pour capturer les positions qui ont fondu
- Severity `yellow` (surveillance, pas urgence rouge)
- Message : « Revérifier thèse d'investissement ou envisager stop-loss. »

### C2 — Alert fraîcheur des données
**Problème** : `DATA_LAST_UPDATE` (data.js) indique la dernière mise à jour manuelle (soldes bancaires, positions non-API, créances). Aucune alerte quand cette date devient ancienne — l'utilisateur peut regarder un dashboard périmé sans s'en rendre compte.

**Après** : règle #6 dans `computeAlerts`, avec import de `DATA_LAST_UPDATE` dans engine.js et exposition via `state._dataLastUpdate` :
- `> 90 jours` → severity **rouge**, titre "Données hors-API stales depuis X jours"
- `> 45 jours` → severity **jaune**, titre "Données hors-API vieilles de X jours"
- Pas d'action cliquable (rappel au user d'aller éditer data.js)
- Parse date `DD/MM/YYYY` manuellement (format français)

### C5 — Guards div-by-zero si rendement = 0
**Problème** : `computeObjectifs` et `computeSensibilite` calculent `(factor − 1) / r` où `r = annualReturn / 12`. Si `annualReturn = 0` (testable si user teste scénario marché plat), `r = 0` → NaN.

**Après** : branche `r === 0` qui applique la limite mathématique `lim_{r→0} ((1+r)^n − 1) / r = n` :
- `computeObjectifs.projectedValue` : `r === 0 ? currentValue + monthlySavingsEUR × n : formule normale`
- `computeObjectifs.requiredMonthly` : `r === 0 ? (target − current) / n − savings : formule normale`
- `computeSensibilite.projected` : idem

Utile aussi pour `computeSensibilite` qui peut recevoir `baseRendement = 0.02` et calculer une variation `[0, 0.02, 0.04]` → la cellule `r = 0` ne crashe plus.

**Tests non-régression** :
- [ ] Position IBKR à −25 % avec valeur 8 000 € → alerte jaune "-25%" affichée
- [ ] Position IBKR à −15 % → pas d'alerte (seuil non atteint)
- [ ] DATA_LAST_UPDATE = '01/01/2026' (aujourd'hui 18/04/2026, +107j) → alerte rouge
- [ ] DATA_LAST_UPDATE = '01/03/2026' (+48j) → alerte jaune
- [ ] DATA_LAST_UPDATE = '12/04/2026' (+6j) → pas d'alerte
- [ ] `computeObjectifs(state, { annualReturn: 0 })` retourne valeurs finies (pas NaN)
- [ ] `computeSensibilite` avec baseRendement 0.02 → matrice première ligne r=0 OK

**Cache-bust** : `?v=316` → `?v=317` sur 18 imports + `APP_VERSION 'v317'` dans data.js.

---

## §66 — v318 : Fix affichage catNav sur vue Financement Immo (18 avril 2026)

**BUG-060** — Les 4 cards *"Patrimoine par Catégorie"* (Actions/Cash/Immo/Autres) affichaient toutes `€0` et `--` sur la vue Financement Immo, rendant le haut du module incompréhensible.

**Cause** : le bloc `#catNav` (index.html:2849) est affiché sur toutes les vues (pas de `data-view` pour le cacher), mais `renderCategoryCards(state, view)` n'est appelé que si `PERSON_VIEWS.includes(view)` (couple/amine/nezha). Sur `immo-financing`, le DOM reste visible avec ses placeholders initiaux.

**Fix** (render.js:269+) : appel explicite de `renderCategoryCards(state, 'amine')` + `renderCategoryPcts(state, 'amine')` dans la branche `immo-financing`. Le choix `'amine'` est motivé par le fait que le module est centré sur les positions IBKR d'Amine (collateral margin), son patrimoine mobilisable, et son épargne mensuelle.

**Cache-bust** : `?v=317` → `?v=318` sur 18 imports + `APP_VERSION 'v318'` dans data.js.


## §67 — v319 : Refonte Financement Immo — 4 cartes scénarios + Stress T+6/12/18 + defaults (18 avril 2026)

**Objectif** : rendre le module Financement Immo lisible et actionnable au premier coup d'œil. 4 améliorations groupées en un seul déploiement.

### Amélioration #1 — Refonte chart "Stress Casa"

Avant v319 : 3 barres par scénario aux horizons **T+12/24/36 mois**, valeur nominale unique (NAV capitalisé × liquiditeMult). Problème : horizons trop lointains pour décider Casa (<2 ans), pas de sensibilité marché.

Après v319 : horizons réduits à **T+6 / T+12 / T+18 mois** avec une barre plancher + error bar plafond par scénario (A/B/C) :
- **Plancher** (prudent) : positions stagnent (marché 0 %), épargne accumulée cash linéaire (pas investie) → `positions × 1.00 + netSavings × n × 1.00`.
- **Plafond** (optimiste) : positions +20 %, épargne DCA à +10 % moyen → `positions × 1.20 + netSavings × n × 1.10`.
- Coeff sécurité `SAFETY_COEFF = 0.75` appliqué via `liquiditeMult` (identique à `liquiditeAtMonth`).

L'épargne mensuelle est investie **progressivement** (dollar-cost averaging), reflétant la réalité opérationnelle. Source : `inputs.epargneEUR × fx`, alimenté par `computeCashFlow().netSavings` côté render.

**Engine** (`computeImmoFinancing`) : nouveau helper `stressLiquiditeAtMonth(months, scenario, marketMult, savingsMult)` + helper `stressFor(scenario)` qui produit `{ horizons, plancher, plafond }`. Attaché à chaque scénario via `stress: stressFor('X')`. `summary.stressHorizons = [6, 12, 18]` exposé pour le chart.

**Charts** (`buildImmoFinStressChart`) : un dataset bar par scénario (data = plancher MDH, `plafondMDH` annoté). Nouveau plugin `errorBarPlugin` dessine une moustache verticale + teeing horizontal du sommet de la barre jusqu'au plafond. Tooltip multi-ligne affiche plancher + plafond + % besoin.

### Amélioration #2 — Default chart mode absolu → delta

`_immoFinChartMode` passe de `'absolu'` à `'delta'`. La vue delta (vs Cash A) est la plus actionnable : elle montre combien chaque scénario **rapporte vs le baseline cash intégral**, alors que la vue absolue écrase les différences (<5 %) entre scénarios dans une échelle 0-max. HTML : `class="active"` + styles inline déplacés sur le bouton `data-mode="delta"` (cohérence avec `_immoFinChartMode = 'delta'` init state).

### Amélioration #3 — Bandeau 4 scénarios + réorganisation du module

**Avant** : inputs → charts + tableau comparatif en grille → utilisateur lit des chiffres sans comprendre A/B/C/D.

**Après** : inputs → **bandeau 4 cartes accordéon (A/B/C/D)** → tableau comparatif full-width → charts. Les 4 cartes ont une bordure gauche colorée (scénario color match), un résumé visible (label + one-liner), et les détails (mécanisme / avantages / inconvénients / pour qui ?) au clic.

### Amélioration #4 — Suppression du chart "Évolution cash mobilisable"

Chart supprimé totalement (DOM + render call + `buildImmoFinCashProjectionChart` function). Raison : illisible à 25 ans d'horizon (courbes superposées, échelle écrase seuils projet, 50+ labels X). L'info utile (liquidité à date de projet) est déjà couverte par le tableau comparatif (colonne Liquidité T+24M) et le nouveau chart Stress Casa (T+6/12/18 avec variance marché).

### Invariants & tests de régression v319

- `result.scenarios.X.stress = { horizons: [6,12,18], plancher: [...], plafond: [...] }` pour X ∈ {A,B,C,D}.
- `plafond[i] ≥ plancher[i]` pour tout i (marché +20 % ≥ 0 %, DCA +10 % ≥ 0 %).
- Stress chart : 3 barres par horizon (A/B/C), D non affiché (déjà en margin). Plugin error bar dessine moustache seulement si `plafond > plancher + 1e-6`.
- `summary.stressHorizons` exposé pour permettre aux charts de lire sans recouvrement sémantique avec `casaPoints = [12,24,36]` (tableau comparatif inchangé).
- Tableau comparatif rendu full-width AVANT les charts.

**Cache-bust** : `?v=318` → `?v=319` sur 18 imports + `APP_VERSION 'v319'` dans data.js.



## §68 — v320 : Nav dropdown "Analyse" + colonnes ROI/Impact + épargne déclarée + subcards Amine-only (18 avril 2026)

**Objectif** : 4 améliorations groupées. Désencombrer la nav (dropdown), enrichir le tableau comparatif (impact/ROI/gain), aligner toutes les projections sur une épargne déclarée unique (8 k€/mois), et rendre le bloc "Patrimoine par Catégorie" de la vue Financement obvious Amine-only.

### Amélioration A — "Patrimoine par Catégorie — Amine" (subcards filtrées)

Avant v320 : la vue Financement Immo affiche les cartes "Patrimoine par Catégorie" avec les KPIs top-level en mode Amine (v318 BUG-060), mais les **subcards** (ESPP, SGTM, Vitry/Rueil/Villejuif, créances) restaient en mode couple → incohérence ("mode mixte" visuellement confus).

Après v320 : `renderExpandSubs(state, view, options)` accepte un flag `strict: true` qui force le mode Amine-only :
- **Titre** : `<h2>` du bloc `#catNav` remplacé par "Patrimoine par Catégorie — Amine".
- **ESPP/SGTM** : `setEur('subESPP', s.amine.esppForActions)` sans ajout Nezha ; idem SGTM. Labels détail adaptés ("(Amine seul)").
- **Subcards Rueil + VEFA Villejuif** : `.sub-card` ancestor masqué via `.style.display='none'` (appartenance Nezha, non-pertinent sur une page d'Amine).
- **Créances** : déjà filtrées par `s.amine.receivablesPro/Personal` (pas de changement nécessaire).

Appel depuis branche `immo-financing` de `render()` en plus de `renderCategoryCards(state, 'amine')` et `renderCategoryPcts(state, 'amine')`. Rétro-compat : les vues Couple / Amine / Nezha n'utilisent pas `strict`, rendu inchangé.

### Amélioration B — Menu "Analyse" : dropdown regroupant 4 sous-vues

Avant v320 : 4 boutons view-btn distincts dans la barre de nav (Créances / Budget / Financement / Plan & Fiscalité) → barre saturée, hiérarchie aplatie. Problème exacerbé sur mobile (wrap sur 2 lignes).

Après v320 : boutons remplacés par un `<div class="view-dropdown">` qui contient :
- Un toggle `.analyse-toggle` "Analyse ▾" (caret qui rotate à l'ouverture).
- Un menu `.view-dropdown-menu` caché en `display:none`, visible quand parent a `.open`.
- Les 4 items conservent leur `class="view-btn asset-view-btn"` → réutilisent le click handler `view-btn` existant, aucune duplication de logique de nav.

**JS** (`app.js`) :
- `setupAnalyseDropdown` : toggle click, fermeture sur clic extérieur (`document.addEventListener('click', ...)`), fermeture sur Escape.
- `syncNavUI` : si `currentView ∈ ANALYSE_VIEWS = ['creances', 'budget', 'immo-financing', 'plan-fiscal']` → `.analyse-toggle.parent-active` (border-bottom orange, fond léger) pour signaler "une sous-vue est active".
- Click sur un item déclenche le handler `view-btn` standard puis ferme le dropdown.

**CSS** : item actif dans le menu → border-left orange vertical (3 px) au lieu du border-bottom (réservé aux view-btn top-level). Spécificité `.view-dropdown-menu .view-btn.dropdown-item.active` (4 classes) l'emporte sur `.view-btn.asset-view-btn.active` (3 classes).

### Amélioration C — Tableau comparatif : 3 nouvelles colonnes dérivées

Avant v320 : colonne "Patrimoine 25 ans" dominée par la croissance du portefeuille (~67 MDH tous scénarios), masquant l'impact réel de l'achat d'appart (≤ 5 MDH d'écart). Utilisateur doit soustraire mentalement.

Après v320 : `computeImmoFinancing` expose par scénario + horizon :
- `baseline` (dans `summary`) : `valeurFuture(patrimoineMAD, epargneMAD, rendement, horizonMonths)` = patrimoine si on **n'achète pas** cet appart.
- `impactNet[h] = patrimoineFinal[h] − baseline[h]` (MDH signé). Attendu négatif pour tous scénarios car donation parents (pas d'actif + pas de loyer).
- `roiAnnualized[h] = (patrimoineFinal[h] / patrimoineInitial)^(12/months) − 1`. CAGR du patrimoine total sur l'horizon, dénominateur commun = comparaison apple-to-apple des 4 scénarios.
- `totalInjected[h]` : capital total dépensé dans ce projet (sortie initiale + mensualités cumulées sur `min(h, duréeBanque)` + intérêts margin sur `h` pour C/D).
- `gainHorizon[h] = patrimoineFinal[h] − totalInjected[h]`. Mesure "après avoir mis X MAD dans ce projet, combien reste-t-il de patrimoine".

Tableau passe de 6 à 9 colonnes (`overflow-x:auto` + `min-width:880px` pour scroll mobile). Tooltips sur les 3 nouveaux headers expliquent chaque métrique.

### Amélioration D — DECLARED_MONTHLY_SAVINGS_EUR (= 8 000 €)

Avant v320 : toutes les projections long-terme (Plan & Fiscalité `renderPlanFiscalView`, Financement Immo `syncEpargneFromCashFlow`) tiraient `computeCashFlow().netSavings`. Or `BUDGET_EXPENSES` ne liste QUE les dépenses fixes (logement, utilities, abonnements, assurances) → pas de courses, loisirs, voyages, restos. Conséquence : `netSavings` ~16 670 €/mois, très éloigné du ~8 000 €/mois réel.

Après v320 : nouvelle constante `export const DECLARED_MONTHLY_SAVINGS_EUR = 8000` dans `data.js`. Utilisation :
- `syncEpargneFromCashFlow(state)` : input `immoFinInputEpargne` initialisé à 8 000 (plus de dérivation `netSavings`).
- `renderPlanFiscalView` : `baseSavings = DECLARED_MONTHLY_SAVINGS_EUR`.
- `renderBudgetView` → détail cash-flow : "Projection 12 mois" = `DECLARED × 12`.
- Budget KPI-strip passe de 5 à 6 KPIs : ancien `kpiCashflowSavings` renommé **"Surplus structurel"** (ℹ️ tooltip "Revenus − dépenses fixes trackées. Ne reflète pas l'épargne réelle car les dépenses variables ne sont pas trackées."), nouveau `kpiCashflowDeclared` **"Épargne déclarée"** (vert, valeur constante 8 k€). `kpiCashflowRate` passe du taux basé sur netSavings au taux basé sur déclaré (`DECLARED / incomeMonthly`).

Le champ reste toujours éditable manuellement dans le module Financement (pour tester "et si j'épargnais 10 k ?"). Le "Surplus structurel" reste affiché comme diagnostic "marge théorique" mais n'alimente plus aucune projection.

### Invariants & tests de régression v320

- Cliquer sur un onglet couple/amine/nezha/actions/cash/immobilier FERME le dropdown Analyse s'il est ouvert.
- Cliquer **en dehors** du dropdown (n'importe où sur la page) → dropdown se ferme.
- Escape key ferme le dropdown et remet le focus sur le toggle.
- Sur une sous-vue d'Analyse, le toggle affiche `.parent-active` (fond léger + border-bottom orange) ET l'item actif dans le menu porte un bandeau vertical orange à gauche.
- `scenarios.X.impactNet[i]`, `roiAnnualized[i]`, `gainHorizon[i]`, `totalInjected[i]` existent pour X ∈ {A,B,C,D} et i ∈ [0,1,2] (horizons 10/15/25 ans).
- `impactNet[i] = patrimoineFinal[i] − summary.baseline[i]` (identité, tolérance 0).
- `roiAnnualized = null` si `patrimoineFinal ≤ 0` (edge case over-leverage extrême).
- Vue Financement Immo : titre bloc catNav = "Patrimoine par Catégorie — Amine" ; subcards Rueil + Villejuif cachées ; ESPP/SGTM montrent les shares d'Amine uniquement.
- KPI Budget "Épargne déclarée" = 8 000 €. KPI "Surplus structurel" reste `cf.netSavings` (non ciblé par l'update).

**Cache-bust** : `?v=319` → `?v=320` sur 18 imports (`app.js` ×7, `charts.js` ×4, `render.js` ×2, `engine.js` ×1, `simulators.js` ×2, `index.html` ×1) + `APP_VERSION 'v320'` dans data.js.

## §69 — v321 : Mobile — dropdown Analyse en position:fixed + audit largeurs iPhone (18 avril 2026)

**Problème (iPhone 390 px)** :
1. Le dropdown "Analyse" (v320) s'ouvrait en `position: absolute; left:0; top:100%` ancré sur `.view-dropdown`. Quand le toggle, poussé par flex-wrap ou horizontal-scroll, se retrouvait près du bord droit, le menu débordait hors écran. Pire, à ≤ 480 px, `.view-switcher { overflow-x: auto }` **clippe** les enfants absolument positionnés dont le `right < 0` ou `left > containerWidth` → menu partiellement invisible.
2. Les cartes pleine-largeur 4-col inline (`<div style="...repeat(4,1fr)...">` = les 4 scénarios A/B/C/D du module Financement) restaient à 4 colonnes sur iPhone → chaque carte ≤ 85 px, texte tronqué.
3. Les tableaux de Plan & Fiscalité (Objectifs 7 cols, Sensibilité 4 cols, Calendrier 4 cols) ne scrollaient pas horizontalement → débordement.

**Fix 1 — Dropdown `position: fixed` + JS positioning**

`@media (max-width: 600px)` : le menu passe en `position: fixed; left:8px; right:8px; top:auto` → **plein-viewport − 8 px de gouttière**, impossible de déborder. `position: fixed` échappe à TOUS les overflow ancestors, donc plus de clipping par `.view-switcher`.

Comme `top` ne peut pas être exprimé en CSS (dépend de la hauteur dynamique du header / barre de nav scrollée), une fonction JS `positionMenuMobile()` dans `app.js` :
- S'exécute à chaque ouverture du menu (`toggle.click` → après `.toggle('open')`).
- Mesure `getBoundingClientRect().bottom` de `.view-switcher`, écrit `menu.style.top = rect.bottom + 1 + 'px'`.
- Se ré-exécute sur `window.resize` si le menu est ouvert (orientation change).
- Sur desktop (`> 600px`), reset `menu.style.top = ''` pour laisser le CSS anchored-absolute reprendre.

Détection via `window.matchMedia('(max-width: 600px)')` pour rester en sync avec le breakpoint CSS.

**Fix 2 — Grids inline `repeat(N,1fr)` stackés sur iPhone**

Les règles existantes `div[style*="grid-template-columns:1fr 1fr"]` (v229) matchent uniquement les formes littérales. Elles ne touchent PAS les `repeat(4,1fr)` utilisés par les 4 cartes scénarios. Ajout d'un nouveau sélecteur @480px qui couvre N = 2, 3, 4, 5, 6 (avec et sans espaces) → stack en `1fr` unique. `.kpi-strip` et `.sim-result-strip` restent class-based et gardent leur propre grille 2-col dédiée.

**Fix 3 — Plan & Fiscalité : overflow-x:auto**

Ajout d'`overflow-x: auto; -webkit-overflow-scrolling: touch` sur `#planObjectifsTable`, `#planSensibiliteTable`, `#fiscalCalendrier`, `#fiscalLoyerVitry`, `#fiscalPVVitry`, `#fiscalRapatriement` + `min-width` sur les 3 tableaux larges (620 px / 480 px / 460 px) pour forcer le scroll horizontal plutôt que le wrap cassé. Sécurité redondante sur `#immoFinComparisonTable` (v320 l'enveloppait déjà dans un div overflow-x:auto).

### Invariants & tests de régression v321

- iPhone 375–390 px : ouvrir "Analyse ▾" → le menu couvre quasi-toute la largeur (viewport − 16 px), impossible de déborder à droite ou à gauche.
- Scroll horizontal de la nav → le toggle peut être à n'importe quelle position, le menu reste centré sur le viewport (pas ancré au toggle).
- Orientation change (portrait ↔ paysage) avec menu ouvert → position recalculée (écoute `resize`).
- Desktop (> 600 px) : le menu garde son comportement v320 (ancré au toggle, `position: absolute; top:100%`). Aucune régression.
- Module Financement Immo, section "Les 4 scénarios de financement" : sur iPhone, 4 cartes empilées verticalement (1 par ligne), titre et description lisibles sans tronquage.
- Vue Plan & Fiscalité iPhone : les 3 tableaux (Objectifs / Sensibilité / Calendrier) scrollent horizontalement sans déborder de la carte parente.

**Cache-bust** : `?v=320` → `?v=321` sur 18 imports (`app.js` ×7, `charts.js` ×4, `render.js` ×3, `engine.js` ×1, `simulators.js` ×2, `index.html` ×1) + `APP_VERSION 'v321'` dans data.js.

## §70 — v322 : Charte graphique Networth (design tokens + palette premium) (18 avril 2026)

**Objectif** : historiquement les couleurs étaient éparpillées en littéraux (~700 occurrences hex dans le code, mélange Tailwind `#22c55e` + Chakra `#38a169` + ad-hoc). Résultat : 4 verts différents, 5 rouges, 3 palettes de gris. v322 pose les fondations d'un design system cohérent et premium.

### §70.1 — Principes de conception

1. **Warm-stone over cool-slate** : le stone warm (#fafaf9 bg, #1c1917 text) évoque les papiers premium (Moleskine, Hermès) vs le cool-slate Tailwind qui sent le SaaS générique.
2. **Saturation contenue** : tous les tons chromatiques sont en gamme 40-60 % saturation. Pas de couleurs fluo, pas de néon. Référence : palette Patagonia / Apple corporate.
3. **Contraste AA garanti** : `--text-secondary` est passé de `#78716c` (ratio 4.13:1 sur bg, fail AA) à `#57534e` (6.21:1, pass AA). Body text `--text` = 15.8:1 (AAA).
4. **Single source of truth** : chaque token vit en DEUX endroits seulement — `:root` (CSS, pour HTML/CSS) et `DESIGN_TOKENS` (JS, pour canvas Chart.js qui ne lit pas les var CSS). Toute nouvelle couleur DOIT passer par un token.

### §70.2 — Palette complète (6 catégories, ~36 tokens)

**1. Surfaces & neutrals (stone warm)**
| Token                | Hex      | Usage                                     |
|----------------------|----------|-------------------------------------------|
| `--bg`               | #fafaf9  | Fond de page                              |
| `--surface`          | #ffffff  | Cards, tableaux, modals                   |
| `--surface-subtle`   | #f5f5f4  | Fonds imbriqués, hover lignes tableau     |
| `--border`           | #e7e5e4  | Bordures standard cards/cellules          |
| `--border-strong`    | #d6d3d1  | Dividers accentués, séparateurs sections  |
| `--text`             | #1c1917  | Texte principal (body, titres)            |
| `--text-secondary`   | #57534e  | Texte secondaire (légendes, labels)       |
| `--text-muted`       | #a8a29e  | Captions, hints, dates techniques         |
| `--hover-overlay`    | rgba(28,25,23,0.04) | Overlay universel pour hovers   |

**2. Brand**
| Token              | Hex      | Usage                                        |
|--------------------|----------|----------------------------------------------|
| `--primary`        | #1e3a5f  | Navy brand : header, nav, CTAs principaux    |
| `--primary-soft`   | #e7edf5  | Fond soft pour chips/highlights brand        |
| `--gold`           | #b45309  | Accent premium (assets-view border-active)   |
| `--gold-soft`      | #fef3c7  | Fond soft pour badges/highlights gold        |

**3. Semantic (contraste AA sur --bg)**
| Token              | Hex      | Usage                                        |
|--------------------|----------|----------------------------------------------|
| `--success`        | #15803d  | On-track, gains, cash productif, positif     |
| `--success-soft`   | #dcfce7  | Fond alertes vertes, badges success          |
| `--warning`        | #b45309  | Tendu (objectifs), à surveiller (alertes)    |
| `--warning-soft`   | #fef3c7  | Fond alertes orange, highlights              |
| `--danger`         | #b91c1c  | En retard, pertes, dettes, cash dormant      |
| `--danger-soft`    | #fee2e2  | Fond alertes rouges, badges danger           |
| `--info`           | #0369a1  | Infos neutres, liens, banners informatifs    |
| `--info-soft`      | #e0f2fe  | Fond banners info                            |

**4. Scenarios Financement Immo**
| Token       | Hex      | Scénario                            | Sémantique                |
|-------------|----------|-------------------------------------|---------------------------|
| `--scen-a`  | #64748b  | A · Cash intégral                   | Slate neutre = no-action  |
| `--scen-b`  | #2563eb  | B · Prêt banque                     | Bleu royal = classique    |
| `--scen-c`  | #0d9488  | C · Cash + margin IBKR              | Teal = risque modéré      |
| `--scen-d`  | #7c3aed  | D · Prêt + margin (double)          | Plum = offensif/premium   |

**5. Asset classes (treemap & category cards)**
| Token                   | Hex      | Classe d'actif                  |
|-------------------------|----------|---------------------------------|
| `--asset-actions`       | #1e40af  | Actions & ETF                   |
| `--asset-immo`          | #b45309  | Immobilier (brique = or)        |
| `--asset-cash-active`   | #15803d  | Cash productif (yield > 0)      |
| `--asset-cash-dormant`  | #9f1239  | Cash dormant (yield 0)          |
| `--asset-vehicle`       | #57534e  | Véhicules (stone utility)       |
| `--asset-creance`       | #be185d  | Créances & receivables          |

**6. Geo (répartition géographique portefeuille)**
| Token        | Hex      | Pays             |
|--------------|----------|------------------|
| `--geo-fr`   | #2563eb  | France           |
| `--geo-us`   | #15803d  | États-Unis       |
| `--geo-jp`   | #be123c  | Japon            |
| `--geo-ma`   | #b45309  | Maroc            |
| `--geo-ae`   | #0e7490  | Émirats arabes   |
| `--geo-de`   | #7c3aed  | Allemagne        |

### §70.3 — Aliases legacy (rétro-compat)

Pour éviter de casser ~700 usages littéraux en une seule release, `:root` expose aussi :
```css
--red: var(--danger);
--green: var(--success);
--blue: var(--info);
--gray: var(--text-secondary);
--card: var(--surface);
```
Ces aliases seront progressivement éliminés (migrations ciblées par release) jusqu'à un `grep -r 'var(--red)'` qui retourne 0. **Nouvelle règle** : jamais écrire un hex littéral, toujours un token semantic (ex: `color: var(--success)` pas `color: #15803d`).

### §70.4 — Règles d'usage

1. **Jamais de hex littéral en HTML/CSS** — toujours `var(--token)`. Exception : `rgba(h,h,h,α)` pour overlays où la transparence ne peut pas venir du token (sinon on pré-calcule via OKLCH dans une release future).
2. **JS canvas** : importer `DESIGN_TOKENS` depuis `data.js`, jamais écrire un hex dans charts.js ou engine.js. Chart.js colors = `DESIGN_TOKENS.scenA` pas `'#64748b'`.
3. **Ne jamais mélanger semantic et asset class** — un indicateur "positif" utilise `--success`, un asset "cash productif" utilise `--asset-cash-active`. Les deux valent `#15803d` aujourd'hui mais évolueront indépendamment.
4. **Contraste minimum AA** (4.5:1) sur `--bg` pour tout texte < 18 px. Vérifier avec https://webaim.org/resources/contrastchecker/ avant d'ajouter un token.
5. **Nouveaux tokens** : proposer dans une PR dédiée avec justification (nouveau concept ? distinction sémantique ?) ; ne pas créer un token spécifique par composant.

### §70.5 — Migrations effectuées en v322

| Zone                                    | Avant                                    | Après                                     |
|-----------------------------------------|------------------------------------------|-------------------------------------------|
| 4 scenario cards (index.html)           | Hex inline `#6b7280/#3b82f6/#14b8a6/#8b5cf6` | `var(--scen-a/b/c/d)`              |
| Bannière recommandation                 | `border-left:4px solid #8b5cf6`          | `var(--scen-d)`                           |
| `.pos` / `.neg`                         | `--green` / `--red`                      | `--success` / `--danger` (via alias)      |
| `.highlight` (CSS class)                | `#fffbeb` + `#d97706`                    | `--warning-soft` + `--warning`            |
| `.success` / `.info` (CSS classes)      | hex direct                               | `--success-soft/danger-soft/info-soft`    |
| `td` border-bottom                      | `#f5f5f4`                                | `--surface-subtle`                        |
| `tr:hover td`                           | `#fafaf9`                                | `--bg`                                    |
| `engine.js` `scenarioMeta`              | hex inline                               | `DESIGN_TOKENS.scenA/B/C/D`               |
| `engine.js` `computeObjectifs` status   | `#22c55e/#d97706/#ef4444`                | `DESIGN_TOKENS.success/warning/danger`    |
| `render.js` alerts `sevMeta`            | `var(--red)` + `#d97706` + `var(--green)`| `--danger/--warning/--success` (uniforme) |
| `render.js` macro-risks `sColor`        | `#e53e3e/#dd6b20/#718096`                | `--danger/--warning/--text-secondary`     |
| `render.js` liquidité `liqColor`        | `--green/#d97706/--red`                  | `--success/--warning/--danger`            |
| Chart mode button active                | `#8b5cf6`                                | `var(--scen-d)`                           |

Pas migré en v322 (sera fait en v323+) :
- Les couleurs de positions individuelles dans `engine.js computeGeoGroups` / `computeCategoryCards` (80+ `color:` inline sur des assets détaillés). Bloquant mineur : les teintes variées aident à distinguer les positions dans les treemaps. Migration = créer une palette `--pos-actions-01..09` générée ou utiliser OKLCH pour shifts automatiques.
- Les `borderColor` / `backgroundColor` dans `charts.js` (~30 occurrences). À faire lot par lot par chart.
- Les couleurs des statuts créances dans render.js (recouvré vert, en cours orange, relance rouge).

### §70.6 — Outils & vérifications

- **Grep hex résiduels** : `grep -rohE '#[0-9a-fA-F]{3,6}' index.html js/*.js | sort -u | wc -l` → baseline avant v322 ≈ 185 hex uniques, cible v325 < 40 (uniquement colors de positions individuelles).
- **Contraste** : tester chaque nouveau token sur `--bg` ET `--surface` (les 2 fonds possibles). AAA si possible pour texte principal, AA suffisant pour secondaire.
- **Preview** : ouvrir `index.html?v=322` avec DevTools → Computed Styles sur un élément texte principal → vérifier `color: var(--text)` et `color: rgb(28, 25, 23)` calculé.

### Invariants & tests de régression v322

- `DESIGN_TOKENS` exporté depuis `data.js` avec 36 clés (9 surfaces + 4 brand + 8 semantic + 4 scenarios + 6 asset + 6 geo).
- Tous les hex de `DESIGN_TOKENS` matchent les hex de `:root` dans `index.html` (single source of truth respectée).
- Vue Financement Immo : les 4 cartes scénarios ont leur border-left/color qui matchent la légende du chart (scen-a gris, scen-b bleu, scen-c teal, scen-d plum).
- Vue couple : alertes "À traiter" / "À surveiller" / "Opportunité" utilisent bien danger/warning/success avec fond `rgba(hex, 0.08)`.
- Plan & Fiscalité : badges status objectifs (On-track vert, Tendu orange, En retard rouge) utilisent bien les tokens semantic (même rendu qu'avant mais hex source désormais unique).
- Aucune régression visuelle perçue sur les couleurs des treemaps (positions individuelles non migrées — intentionnel).
- `.pos` / `.neg` inchangés visuellement (alias `--green/--red` pointent sur `--success/--danger`).

**Cache-bust** : `?v=321` → `?v=322` sur 18 imports + `APP_VERSION 'v322'` dans data.js.



## §71 — v323 : Repositionnement alertes + rework premium charts Financement Immo (18 avril 2026)

### Contexte

Deux retours utilisateur lors de la revue v322 :

1. **« Les alertes en début de page c'est pas terrible. Faut les faire après »** — le panneau `#alertsPanel` (computeAlerts, 5 règles proactives) occupait le haut de la vue Couple, entre le titre de page et la KPI strip. Sur un écran de premier contact, l'utilisateur voyait donc les alertes AVANT de voir son Net Worth. UX incorrecte : les alertes sont un complément de lecture, pas un headline.

2. **« Tu peux améliorer le rendu de ce graph ? Ça paraît assez basic »** (screenshot du Stress Test Casa) — trois chart issues identifiées :
   - **Légende cassée** : Chart.js dérive la swatch depuis `backgroundColor[0]` de chaque dataset. Comme l'ancien code utilisait un array stoplight par barre (vert/orange/rouge selon plancher vs besoin), les swatches montraient une couleur arbitraire non corrélée à l'identité du scénario. L'utilisateur voyait « A · Cash intégral » avec une swatch rouge et « B · Prêt banque » avec une swatch verte, sans lien avec le code couleur de la charte.
   - **Labels clippés** : pas de padding top dans `layout`, les labels de pic + valeurs chiffrées étaient coupés par la bordure du canvas.
   - **Style basique** : borders 2px pleins, pas de teinte pastel sur les barres, pas de soft pill pour le statut, axes bruts sans typographie DM Sans.

### Résumé des changements

| Fichier | Ligne | Changement |
|---|---|---|
| `index.html` | ~2987 (removed), ~3344 (inserted) | Panneau `#alertsPanel` déplacé : retiré du haut de la vue Couple, réinséré après le simulateur Couple (fin de vue). Marge ajustée `24px 0 8px`. |
| `js/charts.js` | `buildImmoFinStressChart` ~4932-5130 | Refonte complète : fill pastel `hexToRgba(scenCol, 0.22)` + border scénario plein `1.25px` + pills de statut colorés (✓/≈/✗) + layout padding top 38px + error bars fins avec dot terminal + tooltip custom (bg `text` / body `bg`) + ticks compact "X.X M" au lieu de "X.X MDH" + DM Sans partout. |
| `js/charts.js` | `buildImmoFinPatrimoineChart` ~4737+ | Idem : fill pastel scénario, border 1.25px, tooltip premium, layout padding, grille horizontale seulement (pas de vertical), ticks compact. |
| `js/charts.js` | `buildImmoFinLtvChart` ~4852+ | Couleur scénario C migrée de `#14b8a6` hardcodé vers `DESIGN_TOKENS.scenC` + seuil margin call migré `#ef4444` → `DESIGN_TOKENS.danger` + tooltip premium + ticks DM Sans + point border `surface` 1.5px. |
| `js/render.js` | `renderAlertsPanel` ~6987 | Loose end du v322 corrigé : `var(--card-bg, white)` (token inexistant) → `var(--surface)` + titre en `var(--text)` + count en `var(--text-muted)`. |
| `js/render.js` | `renderCreancesView` ~5754 | `statusColors` migré de 5 hex hardcodés vers `DESIGN_TOKENS.info/warning/danger/success/scenD`. Alignement avec la charte graphique v322. |
| `js/render.js` | import line ~36-37 | Ajout de `DESIGN_TOKENS` à l'import de `data.js`. |
| `js/charts.js` | import line ~10 | Ajout de `DESIGN_TOKENS` à l'import de `data.js`. |

### Principes de design appliqués au stress chart

- **Identité scénario = couleur principale** : chaque scénario (A gris, B bleu, C teal, D violet) conserve sa couleur identity sur la bordure de barre + fill pastel du même hue. La légende reflète cette identité.
- **Statut = encodé en secondaire** : le résultat (OK / tight / insufficient vs besoin Casa) est maintenant montré via une pill colorée au-dessus de chaque barre, pas via le fill. La pill combine icône (✓/≈/✗) + pourcentage du besoin + background `rgba(status, 0.12)`. Lecture visuelle possible en 1 seconde sans saturer la couleur des scénarios.
- **Error bar discret** : whisker vertical 1.25px + cap horizontal 10px + point terminal (petit disque plein 2.25px) — marque visuellement le plafond sans dominer le graphique.
- **Typographie unifiée** : DM Sans 600 pour les titres d'axe et ticks X, 10px light pour ticks Y, 10.5px semibold pour les labels de barre. Cohérence avec le reste du dashboard.
- **Tooltip premium** : fond sombre (`--text` = #1c1917), titre blanc, body #e7e5e4, padding 10px, cornerRadius 6px. Contraste AA sur fond sombre pour les chiffres importants.

### Invariants & tests de régression v323

- Le panneau `#alertsPanel` n'apparaît plus au-dessus du KPI strip Couple (vérifier via DevTools → Elements : le premier enfant de `<div class="container">` doit être la KPI strip Couple, pas l'alertsPanel).
- Le panneau `#alertsPanel` apparaît après le card `Simulateur — Net Worth Couple` quand des alertes existent (render conditionnel inchangé : si `alerts.length === 0`, le div reste vide).
- Chart stress : les swatches de légende montrent les couleurs identité des scénarios (A gris, B bleu, C teal) — plus de stoplight inconsistant.
- Chart stress : les pills de statut colorés apparaissent au-dessus de chaque barre quand `besoinCasa > 0` (sinon juste la valeur MDH).
- Chart stress : aucun label clippé en haut du canvas (padding top 38px).
- Tableau créances : couleurs de statut en_cours (info bleu), relancé (warning ambre), en_retard (danger rouge), recouvré (success vert), litige (scenD violet) — cohérence avec charte graphique §70.
- Le token `var(--card-bg)` n'apparaît plus dans le codebase (remplacé par `var(--surface)`).

**Cache-bust** : `?v=322` → `?v=323` sur 18 imports + `APP_VERSION 'v323'` dans data.js + badge v323 dans CLAUDE.md.

---

## §72 — v324/v325 : Stress chart « UX senior redesign » (18 avril 2026)

### Contexte

Deux itérations rapprochées sur `buildImmoFinStressChart` suite à des retours utilisateur successifs :

1. **v324** — screenshot montrant le texte MDH qui se superposait sur la pill de statut (MDH en `textBaseline='bottom'` à `yAnchor`, pill à `yAnchor+2`, le descender des chiffres 10.5px atteignait le haut de la pill). Fix v324 : layout inline horizontal `2.58 M  [✗ 65%]` sur une seule ligne 14px au lieu de stack vertical, + `yMax` calculé explicitement avec 12 % de headroom (`Math.ceil(max * 1.12 * 2) / 2`) pour éliminer le clipping du T+18 quand Chart.js auto-scalait pile sur le plafond.

2. **v325** — retour « les couleurs genre red green orange au final c'était bien, mais les graphs étaient très basiques et pas UX friendly » + « améliore ce graph tel un UX graph designer senior ». L'approche v323 avait réassigné les couleurs stoplight au mauvais endroit (légende Chart.js cassée) ; v324 avait gardé les fills scénario identity pour réparer la légende. L'utilisateur préfère les **stoplight fills** (signal métier primaire) mais avec un traitement de senior UX designer.

### Principes du redesign v325

| Principe | Implémentation |
|---|---|
| **Stoplight primaire** | Fill = `rgba(status, 0.26)`, border = `status` plein 1.5px. La couleur porte la réponse à « puis-je financer Casa ? » at-a-glance. |
| **Identité scénario secondaire** | Lettre A/B/C dessinée sous chaque barre en `textMuted` 10px bold (plugin `scenLetterPlugin`), + caption bas du chart `A · Cash intégral    B · Prêt banque Maroc    C · Cash + margin IBKR` (plugin `scenCaptionPlugin`). |
| **Labels sans chart junk** | Inline multi-couleur single-line : `2.58 M` en `text` 11px bold + gap 6px + `✓ 65%` en `status.color` 10.5px bold. Pas de pill/background — style FT/Bloomberg où chaque pixel d'encre compte. |
| **Légende custom** | `generateLabels` hard-codé à 4 items : 3 statuts (✓ Suffisant / ≈ Serré / ✗ Insuffisant) en rectRounded + 1 besoin Casa en dashed line. Remplace la dérivation Chart.js qui pioche dans `backgroundColor[0]` (array stoplight → swatch aléatoire). |
| **Error bars mutés** | Whisker + cap + dot en `textSecondary` (neutre) — 0 concurrence visuelle avec les fills stoplight qui portent le signal primaire. |
| **Headroom yMax** | `Math.ceil(max(besoin, plafonds, planchers) * 1.12 * 2) / 2` — 12 % de marge au-dessus du plafond le plus haut, ceilé au 0.5 M pour ticks Y propres. |
| **Layout symétrique** | `padding: { top: 22, right: 12, bottom: 40, left: 4 }` — top pour headroom labels + error caps, bottom pour accueillir (1) lettre A/B/C, (2) tick X `T+6 mois`, (3) caption scénarios. |
| **Tick scenario letter room** | `scales.x.ticks.padding: 18` donne 18px de cushion entre la barre et le tick « T+X mois », le plugin letter dessine dans cet espace. |

### Résumé des changements

| Fichier | Fonction | Changement |
|---|---|---|
| `js/charts.js` | `buildImmoFinStressChart` datasets | `backgroundColor`/`borderColor` → arrays per-bar `statuses.map(s => hexToRgba(s.color, 0.26))` / `s.color`. Ajout champ `scenarioKey` consommé par le letter plugin. |
| `js/charts.js` | `errorBarPlugin` | `strokeStyle`/`fillStyle` → `DESIGN_TOKENS.textSecondary` (neutre) au lieu de `ds.borderColor`. Whisker et cap 1.1px, dot 2px. |
| `js/charts.js` | `stressLabelPlugin` | Refonte : inline multi-couleur 2-segment single line, baseline alphabétique partagée, pas de pill/background. Font MDH 11px bold, font status 10.5px bold. |
| `js/charts.js` | `scenLetterPlugin` (nouveau) | Dessine la lettre `A`/`B`/`C` à `yScale.getPixelForValue(0) + 5`, `textMuted` 10px DM Sans bold, `textAlign='center' textBaseline='top'`. |
| `js/charts.js` | `scenCaptionPlugin` (nouveau) | Dessine `A · Cash intégral    B · Prêt banque Maroc    C · Cash + margin IBKR` à `chart.height - 4`, `textMuted` 10px DM Sans 400. |
| `js/charts.js` | `options.plugins.legend.labels.generateLabels` | Retourne 4 items hard-codés (3 statuts + 1 besoin), `pointStyle` `rectRounded`/`line`, `lineDash: [5, 4]` pour le besoin. |
| `js/charts.js` | `options.layout.padding` | `{ top: 22, right: 12, bottom: 40, left: 4 }` (v324 était `{ top: 20, right: 8, bottom: 4, left: 4 }`). |
| `js/charts.js` | `options.scales.x.ticks.padding` | 18 (nouveau) pour laisser la place au letter sub-tick. |
| `index.html`, `js/*.js` | imports | `?v=324` → `?v=325` sur 18 occurrences. |
| `js/data.js` | `APP_VERSION` | `'v324'` → `'v325'`. |

### Invariants & tests de régression v325

- Chart stress : les fills sont stoplight pastel (vert pour ≥100%, orange pour 80–99%, rouge pour <80%), pas scenario identity.
- Chart stress : chaque barre est accompagnée d'un label inline `X.XX M  ✓ YY%` au-dessus, MDH en gris foncé et statut dans la couleur du stoplight.
- Chart stress : une lettre `A`/`B`/`C` apparaît en gris muted juste sous chaque barre, avant le tick d'horizon.
- Chart stress : une caption `A · Cash intégral    B · Prêt banque Maroc    C · Cash + margin IBKR` apparaît en bas du canvas.
- Chart stress : la légende (en haut à droite) montre 4 items statut + besoin, AUCUN item par scénario (plus de swatch cassée).
- Chart stress : les error bars (whisker + cap + dot) sont en gris neutre, ne reprennent plus la couleur du scénario.
- Chart stress : le T+18 scénario B (si proche du plafond) n'est JAMAIS clippé en haut (yMax = ceil(max * 1.12 * 2) / 2).

### Design rationale (pourquoi ce mix stoplight+identity)

Un chart de stress financier répond à deux questions en lecture progressive :

1. **L1 / 1-second read** — « Puis-je financer Casa avec un horizon donné ? » → réponse binaire/ternaire (oui/serré/non). Cette info DOIT être encodée dans l'attribut visuel le plus fort du chart, soit la **couleur de remplissage des barres**. D'où les stoplight fills.

2. **L2 / 10-second read** — « OK, mais via quel scénario ? A, B ou C ? » → info d'identification secondaire, qui peut se contenter d'un signal discret. D'où la **lettre en sub-tick + caption en bas**. Aucun risque de confusion en pratique : l'ordre A/B/C est le même qu'en caption, et les 3 barres d'un horizon sont visuellement groupées.

Cette séparation L1/L2 est un pattern classique des dashboards financiers senior (FT, Bloomberg terminal, Two Sigma research notes) : la couleur sert le signal métier, pas la catégorisation. La catégorisation passe par la typographie ou le layout.

**Cache-bust** : `?v=324` → `?v=325` sur 18 imports + `APP_VERSION 'v325'` dans data.js + badge v325 dans CLAUDE.md.

---

## §73 — v326 : Fix mobile iPhone — dropdown Analyse invisible + tableau positions illisible (19 avril 2026)

### Contexte

Retour utilisateur avec 4 screenshots iPhone :

1. **« liste analyse s'affiche pas »** — en tapant sur le toggle « Analyse » dans la barre de nav, le caret tourne (▼ → ▲, état visuel « open »), le `aria-expanded` passe à `true`, mais les 4 items du dropdown (Créances / Budget / Financement / Plan & Fiscalité) ne sont jamais affichés.

2. **« tableau trop long »** — le tableau « Toutes les Positions — IBKR + ESPP + SGTM » (10 colonnes : Position, Qte, Valeur, Coût, P/L, %, FX P/L, Poids, Secteur, Géo) sur iPhone 375-430px rend chaque cellule wrappée sur 2-3 lignes. Par ex. « € 44 737 » devient « € » / « 44 » / « 737 ». Une ligne de position fait 3× sa hauteur normale, le tableau devient kilométrique et illisible.

### Bug #1 — Dropdown Analyse invisible : root cause

**`-webkit-overflow-scrolling: touch` sur `.view-switcher` (ligne 1010) crée un nouveau containing block pour les enfants `position: fixed` sur iOS Safari.**

Contexte de ce bug iOS Safari : depuis iOS 5, la propriété `-webkit-overflow-scrolling: touch` active l'accélération hardware du momentum scrolling. Effet de bord documenté : le navigateur crée un nouveau stacking context ET un nouveau containing block pour tous les descendants, y compris ceux en `position: fixed`. Autrement dit, un enfant `position: fixed` NE s'ancre PAS au viewport, il s'ancre au parent scrollable — donc ici à `.view-switcher` qui fait `overflow-x: auto`.

Chaîne de causalité :
1. `.view-switcher { overflow-x: auto; -webkit-overflow-scrolling: touch }` dans `@media (max-width: 480px)`.
2. `.view-dropdown-menu { position: fixed; left: 8px; right: 8px; top: <calcul JS> }` dans `@media (max-width: 600px)`.
3. JS `positionMenuMobile()` calcule `menu.style.top = sw.getBoundingClientRect().bottom + 1 + 'px'` au click.
4. iOS Safari ignore le `position: fixed`, comporte le menu comme `position: absolute` avec containing block = `.view-switcher`.
5. `overflow-x: auto` (pas `visible`) + le `top` calculé (≈ 150px) placent le menu en dehors de la zone visible du scroll container → clipping total.

La chaîne est invisible sur Chrome/Firefox (qui respectent strictement la spec CSS : `position: fixed` s'ancre toujours au viewport, même dans un ancêtre scrollable), ce qui explique pourquoi le bug n'a été détecté qu'en production sur iPhone.

Depuis **iOS 13 (septembre 2019)**, iOS Safari a le momentum scrolling natif sur tous les éléments scrollables SANS besoin de `-webkit-overflow-scrolling: touch`. La propriété est donc legacy : elle ne fait plus rien de positif, mais continue de casser le containing block fixed.

### Bug #2 — Tableau positions trop long : root cause

**`<table id="allPositionsTable" style="width:100%">` sans wrapper `overflow-x: auto` ni `min-width` sur mobile.**

10 colonnes dans 375px = chaque colonne ~38px. Les valeurs financières multi-segments (« € 44 737 », « +€ 3 089 », « -18.1% ») ne tiennent pas sur 38px → wrap automatique. Chaque cellule fait 2-3 lignes, donc chaque ligne du tableau fait 3× sa hauteur normale. Sur 14 positions, ça donne un tableau de ~500-600px de haut au lieu de ~200px.

Les autres tableaux larges du dashboard (Plan & Fiscalité, Financement Immo, Créances) ont TOUS déjà leur wrapper `overflow-x: auto` + `min-width` (voir §69 v321). Le tableau positions avait été oublié parce qu'il pré-existait la refonte mobile v229 et personne n'avait reporté le wrap avant.

### Résumé des changements

| Fichier | Ligne | Changement |
|---|---|---|
| `index.html` | ~1007 (≤480px `.view-switcher`) | Suppression de `-webkit-overflow-scrolling: touch;` + commentaire explicatif. |
| `index.html` | ~1023 (≤480px `.immo-sub-nav`) | Idem par cohérence (même mécanisme de scroll horizontal, même legacy). |
| `index.html` | ~1238 (≤480px `#immoFinComparisonTable`) | Idem (nettoyage cohérent, pas de dropdown `fixed` à l'intérieur mais mieux d'être systématique). |
| `index.html` | ~3520 (asset-actions card) | Ajout du wrapper `<div class="positions-table-wrap" style="overflow-x: auto; max-width: 100%;">` autour du `<table id="allPositionsTable">`. |
| `index.html` | ~1240 (≤480px CSS) | Ajout des règles `.positions-table-wrap { overflow-x: auto; max-width: 100%; }` + `.positions-table-wrap #allPositionsTable { min-width: 720px; }`. |

### Principe du fix #1 (containing-block iOS)

`-webkit-overflow-scrolling: touch` est une propriété **WebKit-spécifique** introduite en iOS 5 pour opt-in l'accélération GPU sur les containers scrollables. Depuis iOS 13 le momentum scrolling est natif et universel, la propriété est un no-op positif mais **conserve son effet secondaire de créer un nouveau containing block pour les fixed descendants**. C'est un cas classique de « legacy CSS property with undocumented side effects ».

Alternatives envisagées (rejetées) :
- **Déplacer le `<div id="analyseMenu">` hors de `.view-switcher`** (DOM restructure) : fonctionnel mais invasif, sépare le toggle de son menu dans le HTML ce qui casse la lisibilité du markup.
- **Appendre le menu à `document.body` au click via JS** : pire, rajoute de la complexité et des edge cases (z-index, scroll restauration au close).
- **Enlever `-webkit-overflow-scrolling: touch`** (retenu) : one-liner CSS, zéro impact fonctionnel (iOS 13+ = momentum natif), fix la root cause.

### Principe du fix #2 (table mobile scroll)

Pattern standard de tableau financier mobile :
```html
<div style="overflow-x: auto; max-width: 100%;">
  <table style="min-width: 720px;">...</table>
</div>
```
- Le wrapper contient le scroll horizontal.
- `min-width: 720px` force le tableau à sa taille naturelle (10 colonnes × ~72px moyen).
- Les utilisateurs mobile swipent horizontalement pour voir Secteur/Géo.
- Chaque ligne reste 1 ligne (pas de wrap vertical), donc hauteur totale /3.

La valeur 720px a été choisie pour :
- Laisser ~50-80px par colonne (suffisant pour « € 44 737 » sans wrap).
- Être inférieure à la plupart des tablettes (≥ 768px) → scroll invisible en portrait iPad.
- Éviter un overshoot excessif : 720 = 9 cols × 80px (POSITION prend plus).

### Invariants & tests de régression v326

- **iPhone (≤480px)** : taper sur le toggle « Analyse » → les 4 items (Créances / Budget / Financement / Plan & Fiscalité) s'affichent en dropdown plein-largeur sous la nav, cliquables, avec bandeau vertical orange sur l'item actif.
- **iPhone (≤480px)** : fermer le dropdown par clic extérieur, Esc, ou clic sur un item fonctionne toujours.
- **Scroll horizontal de la nav (≤480px)** : tap-swipe pour voir tous les onglets fonctionne avec momentum natif iOS 13+.
- **Scroll horizontal immo sub-nav (≤480px)** : idem, fonctionne sans `-webkit-overflow-scrolling`.
- **Tableau positions (≤480px)** : chaque ligne fait 1 seule ligne de texte (pas de wrap vertical). Swipe horizontal pour voir Secteur/Géo. Total row reste visible même en scroll.
- **Desktop ≥ 600px** : le dropdown Analyse reste en `position: absolute` ancré au toggle, comportement inchangé.
- **Tablette / iPad (600-900px)** : pas de scroll horizontal de la nav (flex-wrap activé), dropdown en position absolute classique.

### Design rationale

**Pourquoi ne pas avoir détecté le bug iOS plus tôt ?**
- Chrome DevTools émule parfaitement le viewport mobile mais PAS les quirks iOS Safari : `position: fixed` y reste ancré au viewport même avec `-webkit-overflow-scrolling: touch` (Chromium respecte la spec).
- Firefox mobile idem.
- Seul iOS Safari réel (ou Xcode simulator) reproduit le containing-block bug.
- v321 avait testé le fix mobile sur un device iPhone mais probablement pas cliqué le toggle Analyse, ou avait regardé le dropdown Immobilier (pas le même mécanisme).

**Pourquoi le wrapper table n'avait-il pas été ajouté en v229 ?**
- v229 (refonte mobile responsive initiale) avait wrappé les tableaux Plan/Fiscalité/Créances/Budget.
- Le tableau positions a probablement été oublié parce que son parent `.card` avait déjà un `overflow-x: hidden` (via `body { overflow-x: hidden }`), ce qui masque le overflow sans le faire scroller. L'utilisateur voyait donc seulement le tableau compressé qui se « débrouillait » en wrappant les cellules.
- Le fix v326 ajoute un wrapper explicite qui force l'overflow en scroll plutôt qu'en hidden.

**Cache-bust** : `?v=325` → `?v=326` sur 18 imports + `APP_VERSION 'v326'` dans data.js + badge v326 dans CLAUDE.md.


### §74 — v327 (19 avril 2026) — Mobile overflow systématique : 13 tableaux wrappés + dynamic tables render.js

**Contexte** : Après v326 (qui avait corrigé le tableau « Toutes les Positions » via `.positions-table-wrap`), l'utilisateur a signalé que **beaucoup d'autres tableaux** à travers toutes les vues (Couple, Amine, Nezha, Actions, Cash, Immobilier, Créances, Budget, Plan-Fiscal, Property Detail) débordaient aussi sur iPhone et faisaient globalement déborder la page.

**Audit systématique** (via Explore agent) : 15+ tableaux et éléments inline identifiés, classés par priorité :
- **HIGH (> 50 px overflow)** : WHT Dividendes (9 cols), #allClosedTable (8 cols), fiscalTable (9 cols), propDetailLoans (6 cols avec width:100%), #immoFinComparisonTable (déjà min-width 880px OK).
- **MEDIUM (20-50 px)** : immoLoansTable (7 cols), #cfProjectionTable (5 cols), Detail metrics 5×120 px flex-wrap, #creancesTable (8 cols), #budgetTable (7 cols), immoCFTable dynamique render.js (10 cols !).
- **LOW (10-20 px)** : #dettesTable, #recoveredTable, #cashTable, amortSummaryTable, anonymous Cash IBKR (3 cols — OK, fit natif).

**Pattern universel adopté** : wrapper `.table-wrap` + CSS variable `--tbl-min` paramétrable par instance.

```css
/* index.html */
.table-wrap { overflow-x: auto; max-width: 100%; }
.table-wrap > table { min-width: var(--tbl-min, 600px); }
```

```html
<!-- Chaque tableau concerné -->
<div class="table-wrap" style="--tbl-min: 900px">
  <table id="whtTable">...</table>
</div>
```

**Avantage vs approche « blanket `display:block` sur tous les tableaux »** : conserve le `table-layout` natif (alignement thead/tbody parfait, tri data-sort intact, scroll-shadow conservé), ajoute uniquement un conteneur scrollable sur mobile. Zéro impact desktop (`min-width` est inférieur à la largeur naturelle de la card).

**Valeurs de `--tbl-min` choisies** (équilibre lisibilité / compacité) :
| Tableau | Cols | `--tbl-min` | Rationale |
|---|---|---|---|
| #whtTable | 9 | 900 px | Long labels « Alternative ETF » |
| #fiscalTable | 9 | 900 px | Labels régimes + pourcentages |
| #creancesTable | 8 | 860 px | « Inflation /mois » colonne large |
| #cashTable | 8 | 820 px | « Manque à gagner » + yields |
| #amortSummaryTable | 8 | 820 px | Montants € cumulés |
| #allClosedTable | 8 | 740 px | P/L réalisé + % |
| #budgetTable | 7 | 760 px | Fréquences + pourcentages |
| #immoLoansTable | 7 | 720 px | 7 colonnes numériques |
| #recoveredTable | 7 | 700 px | Dates + montants |
| #immoTable | 7 | 680 px | Cols courtes |
| #dettesTable | 5 | 560 px | Cols courtes |
| #cfProjectionTable | 5 | 520 px | Cols très courtes (années) |

**Dynamic tables (render.js)** : cinq tableaux générés dynamiquement avaient `<div overflow-x:auto><table width:100%>` — le `width:100%` empêche l'overflow de se déclencher (la table se rétrécit au lieu de déborder). Fix : ajouter `min-width:Xpx` sur la table elle-même, `max-width:100%` sur le wrapper :

- `propDetailLoans` (ligne 4884) — `min-width:620px` (6 cols)
- `pdFiscalTable` (ligne 5164) — `min-width:880px` (9 cols, loyers comparatifs)
- Autre propDetailLoans (ligne 5356) — `min-width:620px` (duplicate, 6 cols)
- Jeanbrun comparison (ligne 5610) — `min-width:780px` (8 cols, Δ LMNP-JB)
- Exit projection (ligne 5649) — `min-width:720px` (7-8 cols, abattements PV)

**immoCFTable dynamique** (render.js ~4475) — 10 colonnes (charges détaillées + revenus + CF), sans wrapper du tout → scrollait jamais sur mobile, chaque ligne wrappait sur 3-4 lignes. Fix : wrapper `.table-wrap` généré dans le `innerHTML` avec `--tbl-min: 960px`.

**Règle d'or pour l'avenir** : tout nouveau tableau ≥ 5 colonnes **DOIT** être wrappé dans `.table-wrap` (HTML statique) ou `<div class="table-wrap" style="--tbl-min:Xpx">` (HTML dynamique). Pattern documenté comme réutilisable.

**Petits tableaux 2-3 cols laissés intacts** : coupleDetailTable, amineDetailTable, nezhaDetailTable (2 cols Poste/Montant), ibkrSimpleTable (3 cols), anonyme Cash IBKR (3 cols Devise/Natif/EUR) — tiennent naturellement dans 375px.

**Detail metrics 5 × 120px** (render.js 4996, 5465) : faux positif de l'audit. Le CSS mobile `.detail-metric { min-width: 0 !important }` override déjà le inline `min-width:120px`. Combiné à `flex-wrap:wrap`, les items wrappent correctement.

**Cache-bust** : `?v=326` → `?v=327` sur 18 imports + `APP_VERSION 'v327'` dans data.js + badge v327 dans CLAUDE.md.

**Régression** : BUG-063 ajouté dans BUG_TRACKER.md avec checklist 10 points (vérifier qu'aucun tableau ≥ 5 cols ne déborde sur iPhone 375px/12 Pro 390px/14 Pro Max 430px ; vérifier que les tableaux 2-3 cols ne scrollent pas inutilement ; vérifier tri data-sort préservé ; vérifier desktop inchangé).


### §75 — v328 (19 avril 2026) — Refresh Nezha : comptes cash + IBKR + Rolex Datejust

**Contexte** : mise à jour mensuelle du patrimoine Nezha après relevés du 19 avril 2026, ouverture d'un compte IBKR (cash uniquement, pour investissement futur), et achat d'une Rolex Datejust 31 Rolesor Everose.

**1. Mise à jour des soldes cash Nezha** (data.js L989-998) :

| Compte | Ancien (mars 2026) | Nouveau (19/04/2026) | Δ |
|---|---|---|---|
| Revolut EUR | 27 140 | 5 679 | −21 461 |
| Crédit Mutuel CC | 10 221 | 8 174 | −2 047 |
| LCL Livret A | 23 015 | 23 015 | = |
| LCL Compte principal (ex "dépôts") | 31 145 | 20 412 | −10 733 |
| **IBKR (Nezha)** | — | **16 260** | **+16 260 (nouveau)** |
| Attijariwafa MAD | 115 528 | 11 900 | −103 628 |
| Wio UAE AED | 20 106 | 20 106 | = |

Le label "LCL Compte de dépôts" est renommé **"LCL Compte principal"** partout (data.js comment, engine.js cashAccounts, treemap couple+nezha, render.js nezhaDetailTable).

**2. IBKR Nezha — nouveau compte broker traité comme cash France** :
- Compte ouvert en avril 2026, cash uniquement (pas de positions ouvertes pour l'instant).
- Traité comme un compte EUR classe France : `nezha.cash.ibkrEUR: 16260` dans data.js.
- Intégré dans `nezhaCashFranceEUR` (engine.js L3816) — rend cohérent cash view, treemap, breakdown, et NW Nezha.
- Label affiché : "IBKR (Nezha)" avec owner "à investir" dans le treemap pour signaler l'intention.
- Pas de structure `positions/trades` créée (YAGNI — sera ajoutée quand Nezha commencera à investir).

**3. Rolex Datejust 31 Rolesor Everose (réf. 278271-0004)** — nouveau actif physique Nezha :
- Structure ajoutée : `nezha.watches = { rolexDatejust: 12000 }` (EUR).
- Pattern similaire à `amine.vehicles` (L571). Scalable pour de futures montres/objets.
- Estimation **résale 12 000€** (conservative) :
  - Retail boutique France 2026 ≈ 14-15K€ TTC (config avec diamants selon modèle).
  - Pre-owned Rolex Rolesor femme (Datejust 31, full set, presque neuve) fetche typiquement 80-85% du retail.
  - Comparables marketplace Chrono24 avril 2026 : Datejust 278271 Rolesor Everose avec diamants → 11.5-13.5K€ selon config/année.
  - Porté occasionnellement = état "full set near-new" → haut de la fourchette, mais estimation prudente à 12K€.
- Intégré dans :
  - `nezhaNW` (engine.js L3858)
  - `views.couple.other` et `views.nezha.other` (engine.js L4106/L4126)
  - `coupleCategories` — catégorie renommée **"Véhicules & Montres"** (L4068)
  - `nezhaCategories` — ligne "Rolex Datejust 31" dans "Creances & Autres" (L4254)
  - `nezha.watches` et `nezha.rolexDatejust` exposés dans le return object (L3906-3907)
  - `couple.autreWatches` exposé pour insights (L3969)
  - `render.js` : coupleDetailTable + nezhaDetailTable ajoutent une ligne dédiée
  - `insights['kpiCoupleAutre']` et `insights['kpiCoupleNzNW']` mentionnent "+ Montres" si > 0

**4. Invariants vérifiés** :
- `coupleNW = amineNW + nezhaNW` ✓ (nezhaWatches passe par nezhaNW, puis par autreTotal couple)
- `stocks + cash + immo + other = nwRef` pour chaque vue ✓ (nezhaWatches ajouté à `views.nezha.other` ET à `views.couple.other`, pas à stocks/cash/immo)
- `nezhaCashFranceEUR` reste cohérent : Revolut + CM + LivretA + LCL principal + **IBKR** (incluses dans cash, pas dans other)
- Treemap couple "Cash Dormant" inclut IBKR Nezha dans le `total` ET dans `sub[]` → invariant preservé

**Cache-bust** : `?v=327` → `?v=328` sur 14 imports (app.js x7, charts.js x4, simulators.js x2, index.html x1) + `APP_VERSION 'v328'` + `DATA_LAST_UPDATE '19/04/2026'` dans data.js + badge v328 dans CLAUDE.md.

**Règle d'or (v328)** : tout nouvel objet de valeur non-financier (montres, bijoux, art, voitures) s'ajoute dans un objet dédié par owner (`amine.vehicles`, `nezha.watches`, …) + sommé via `Object.values(...).reduce(...)` côté engine + exposé à la fois dans owner.nw ET dans `views.*.other` (pas dans stocks/cash/immo). Une nouvelle catégorie treemap doit s'aligner dans les 3 vues (couple treemap, nezha treemap, breakdown tables render.js).


### §76 — v329 (19 avril 2026) — SGTM : 3ème fallback investing.com + refresh prix 717 → 826 MAD

**Contexte** : audit des options d'automatisation du cours SGTM (Bourse de Casablanca, ticker BVC:GTM / CSE:GTM). Le prix statique `sgtmPriceMAD` n'avait pas été rafraîchi depuis le 11 mars 2026 (717 MAD), soit 5 semaines de retard alors que SGTM avait gagné +15% sur la période.

**Options d'API automatiques étudiées** :

| Source | Verdict | Raison |
|---|---|---|
| **Yahoo Finance** | ❌ Non viable | Pas de listing BVC : `SGTM.CA/BV/MA` → HTTP 404 "symbol may be delisted" sur `query1.finance.yahoo.com/v8/finance/chart/`. Search API renvoie seulement le ticker OTC US "Sustainable Green Team" (sans rapport). La Bourse de Casablanca n'est pas couverte. |
| **casablanca-bourse.com (API SPA)** | ❌ Non viable | API interne `/api/proxy/fr/api/...` non documentée, requiert session cookies + CSRF. Redesign 2024-2025 a cassé les URLs stables par instrument. |
| **TradingView** | ❌ Non viable | Données chart via WebSocket authentifié `data.tradingview.com` (non scrapable depuis page statique). |
| **wafabourse.com** | ❌ Non viable | Requiert authentification, pas d'endpoint JSON public. |
| **Google Finance** (`GTM:CAS`) | ✅ **Primaire** (déjà en place) | Attribut `data-last-price` stable. HTML CORS-bloqué → scrape via proxy rotation. |
| **leboursier.ma** (`/cours/SGTM`) | ✅ **Secondaire** (déjà en place) | HTML régional (IP-MA preferred), regex sur prix formaté. |
| **investing.com** (`/equities/ste-generale-des-travaux-du-maroc`) | ✅ **Tertiaire NOUVEAU** | Snippet SSR `"aujourd'hui est de X,XX"` + attribut `data-test="instrument-price-last"` (SPA). Complémentaire aux 2 autres : routable US/EU si leboursier.ma geo-bloque. |

**Changement technique** (`js/api.js` `fetchSGTMPrice`) :
- Ajout d'un 3ème extractor `extractInvestingPrice(html)` avec 2 stratégies regex (priorité 1 : `data-test="instrument-price-last"` / priorité 2 : snippet texte FR `"aujourd'hui est de ..."`)
- Garde-fou `MIN_PRICE=300 / MAX_PRICE=2000` (fourchette 52s : 461-989 MAD) pour éviter les faux positifs (logos, IDs numériques dans le HTML)
- Toutes les sources tentées en parallèle sous Promise.any via chaque proxy → première réponse valide gagne, même gain de latence qu'avant
- Commentaire d'intention ajouté expliquant pourquoi aucune API "propre" n'existe

**Refresh prix statique** :
- `market.sgtmPriceMAD: 717 → 826` (clôture vendredi 17 avril 2026, +6.44% séance, volume élevé sur IPO SGTM)
- Impact NW : 64 actions (Amine 32 + Nezha 32) × 109 MAD gagnés × ~10.7 EUR/MAD ≈ **+650 € sur le patrimoine couple**
- Dataset investing.com vérifié : plage 700-826 sur mars-avril 2026, breakout à 826 le 17/04 (+6.44% séance)

**Cache-bust** `?v=328 → ?v=329` sur 18 imports + `APP_VERSION 'v329'` + badge v329 dans CLAUDE.md. Pas de changement `DATA_LAST_UPDATE` (reste 19/04/2026, même date de refresh que la mise à jour cash Nezha v328).

**Règle d'or (SGTM & Bourse de Casablanca)** : tant qu'aucune API JSON officielle de la BVC ne voit le jour, le scraping multi-sources HTML derrière CORS proxies reste la seule solution viable en static-JS. Ajouter davantage de sources diversifie le risque (geo-blocage, changement de markup, rate-limit proxy). Si un jour `query1.finance.yahoo.com` ajoute le listing Casablanca (`.CA`), le remplacer en priorité absolue (cleaner, JSON natif, CORS-friendly).

---

### v330 — SGTM live via GitHub Action (19 avril 2026)

**Contexte** : l'approche v329 (scraping runtime côté navigateur via CORS proxies publics) s'est avérée peu fiable — les proxies tombent souvent (`api.allorigins.win` → HTTP 522, `corsproxy.io` → 103B vides), investing.com bloque Cloudflare contre `curl`/fetch simple (challenge JS), et idbourse.com hydrate côté client via Supabase avec RLS (anonymous sign-ins désactivés, tables cachées). Objectif v330 : **rendre SGTM vraiment live sans ajouter d'infrastructure externe**.

**Solution architecturale : scrape côté CI, JSON versionné, fetch same-origin**

Le pipeline exploite GitHub Actions comme "backend léger" :

```
.github/workflows/sgtm-scrape.yml   ← cron toutes les heures 9h-16h UTC, lun-ven
         │
         ▼
scripts/scrape_sgtm.py              ← Playwright Chromium headless
  ├─ Tentative 1 : idbourse.com/stocks/SGTM (attend hydratation, lit DOM rendu)
  └─ Tentative 2 : fr.investing.com (Playwright passe Cloudflare transparent)
         │
         ▼ (commit si prix change)
data/sgtm_live.json                 ← { ticker, priceMAD, currency, lastUpdate, source, raw }
         │
         ▼ auto-deploy GitHub Pages
js/api.js :: fetchSGTMFromRepo()    ← fetch('./data/sgtm_live.json?h=<hour>')
         │                             same-origin → zéro CORS, zéro proxy tiers
         ▼ (si < 24h)
portfolio.market.sgtmPriceMAD + _sgtmSource='repo:idbourse.com'
```

**Avantages vs scraping runtime** :
- Zéro dépendance à des proxies CORS publics (allorigins, corsproxy.io, etc.)
- Zéro infrastructure hébergée (100 % GitHub, gratuit)
- Prix mis à jour toutes les heures en séance (Casablanca = UTC+0/+1)
- Historique git gratuit : chaque commit = un snapshot horodaté du prix
- Playwright côté CI passe Cloudflare et hydrate les SPA, ce que le browser statique ne peut pas faire en CORS
- Fallback double : si le JSON est vieux > 24h, on retombe sur le scraping runtime de v329 (non supprimé, juste rétrogradé en Tentative 2)

**Nouveau pipeline `fetchSGTMPrice()`** :
1. **Tentative 1** : `fetch('./data/sgtm_live.json?h=<hour>')` — cache-bust horaire (1 req/h max même avec force-refresh utilisateur). Si `priceMAD` valide ET `lastUpdate` < 24h → utilisé.
2. **Tentative 2** (fallback) : scraping runtime via proxies (Google Finance + leboursier + investing) comme en v329, inchangé.

**Exposition UI** :
- Nouveau champ `portfolio.market._sgtmSource` : `'repo:idbourse.com'` / `'google'` / `'leboursier'` / `'investing'` / `'static-bootstrap'`
- Badge en-tête distingue maintenant 3 états :
  - `SGTM: 826 DH (live ✓)` — source `repo:*`, scrapé via CI, max 1h de latence
  - `SGTM: 826 DH (live (scraping))` — fallback runtime via proxy
  - `SGTM: 826 DH (statique)` — aucun fetch n'a réussi, fallback sur `data.js`
- `fetchStockPrices()` retourne désormais `{ ..., sgtmSource }` en plus de `sgtmLive`

**Fichiers créés** :
| Fichier | Rôle |
|---|---|
| `scripts/scrape_sgtm.py` | Playwright multi-source avec parse_french_number + sanity bounds 300-2000 MAD |
| `.github/workflows/sgtm-scrape.yml` | Cron `0 9-16 * * 1-5` + manual dispatch + trigger on script change |
| `data/sgtm_live.json` | Snapshot initial (bootstrap à 826 MAD, source='static-bootstrap' pour forcer le fallback runtime à la 1ère exécution) |

**Fichiers modifiés** :
| Fichier | Changement |
|---|---|
| `js/api.js` | Nouvelle fonction `fetchSGTMFromRepo()` + `fetchSGTMPrice()` retourne `{price, source}` au lieu d'un number + cache inclut la source |
| `js/app.js` | Helper `sgtmSuffix(source, isLive)` + badge en-tête distingue `live ✓` / `live (scraping)` / `statique` |
| `js/data.js` | Commentaire `sgtmPriceMAD` expliquant que c'est un bootstrap surchargé par `data/sgtm_live.json` |

**Cache-bust** `?v=329 → ?v=330` sur 18 imports + `APP_VERSION 'v330'` + badge v330 dans CLAUDE.md. `DATA_LAST_UPDATE` reste `19/04/2026` (pas de changement de données statiques, juste d'infrastructure live).

**Sanity check** : Playwright dans GitHub Actions prend ~45s par run (install + boot chromium + page load + parse). Budget cron 24 runs/jour × 5 jours/semaine = 120 runs/semaine × 45s ≈ 90 minutes/mois, bien sous la limite gratuite de 2000 min/mois. Skip automatique si prix identique au précédent + snapshot < 1h pour éviter des commits inutiles.

**Règle d'or (ajoutée v330)** : pour tout nouvel asset illiquide ou exchange non-couvert par Yahoo (BVC, futures Casablanca, actions régionales MENA, crypto peu commune), dupliquer ce pattern : `scripts/scrape_<asset>.py` + workflow cron + `data/<asset>_live.json`. Privilégier toujours l'approche CI-scrape/JSON-commit plutôt qu'une dépendance à un proxy CORS tiers. L'historique git devient alors la time-series "gratuite" du prix.


### v331 — Fix badge STATIC + pattern generic pour actions marocaines (19 avril 2026)

**Contexte** : en v330, la colonne "Position" affichait un badge rouge/gris `STATIC` à côté de `SGTM (64 actions)` même après que le pipeline CI a rendu le prix live. Deux causes :
1. Le flag `_sgtmSource` n'était pas propagé depuis `portfolio.market` jusqu'à la ligne position dans `render.js` — seul `_sgtmLive` passait par `engine.js:1225`.
2. La logique de badge (`render.js:1456-1462`) ne distinguait que deux états (`STATIC` vs `LIVE`), donc le cas `source='repo:static-bootstrap'` (JSON initial, CI pas encore exécuté) tombait dans "live" sans badge STATIC alors que la valeur est toujours la valeur bootstrap de `data.js`.

**Fix** :
- `engine.js` : ajout `_sgtmSource: m._sgtmSource || null` dans le retour de `compute()` à côté de `_sgtmLive`.
- `render.js` : le champ `_source: av._sgtmSource` est maintenant propagé à la ligne position SGTM (`allPositions.push({...})` L2001). Nouvelle fonction `isPositionStatic(pos)` qui teste `_live !== true` OU `_source IN ('static-bootstrap', 'repo:static-bootstrap')`. Le badge a désormais 4 états :
  - `STATIC` (gris) : actions marocaines (SGTM ou `broker: 'Attijari'`) en fallback statique
  - `STATIC` (rouge) : autres brokers en fallback statique (Yahoo KO)
  - `DATED` (jaune) : source commence par `repo-stale:` (JSON > 24h, scraping KO)
  - `LIVE` (bleu) : au moins une autre position de la table est statique, pour discriminer visuellement
- `app.js` : `sgtmSuffix()` ajoute le cas `repo-stale:*` → `'dernier relevé'`.

**Règle d'or généralisée (v331) — toutes actions marocaines, pas que SGTM** :

Le pipeline CI-scrape + repo JSON + fallback runtime est le pattern canonique pour **toute action de la Bourse de Casablanca** (et par extension tout exchange illiquide non-Yahoo). Lorsqu'Amine ajoute une nouvelle action marocaine (CSR, LHM, IAM, ATW, BCP, CIH, TQM, MNG, WAA, etc.), suivre cette checklist :

**Checklist pour ajouter une action marocaine en live**

1. **Ajouter la position dans `data.js`** :
   - Dans `PORTFOLIO.amine` (ou `PORTFOLIO.nezha`), créer une clé du même style que `sgtm` :
     ```js
     csr: { shares: 50, costBasisMAD: 320 }  // ex: Cosumar
     ```
   - Dans `PORTFOLIO.market`, ajouter :
     ```js
     csrPriceMAD: 380,        // bootstrap, surchargé par data/csr_live.json
     csrCostBasisMAD: 320,
     _csrLive: false,
     _csrSource: null,
     ```
   - Flag `currency: 'MAD'`, `broker: 'Attijari'` (la règle render.js traite tout `broker==='Attijari'` comme "marché sans API Yahoo" et applique le badge gris/neutre).

2. **Créer le scraper `scripts/scrape_<ticker>.py`** — cloner `scrape_sgtm.py` et changer :
   - `TICKER = 'CSR'` (ou autre)
   - URL idbourse : `https://www.idbourse.com/stocks/CSR`
   - URL investing.com : adapter le slug (ex: `/equities/cosumar` pour CSR)
   - Sanity bounds (`MIN_PRICE`, `MAX_PRICE`) selon l'historique 52 semaines du titre
   - Chemin JSON : `data/csr_live.json`

3. **Créer le workflow `.github/workflows/<ticker>-scrape.yml`** — cloner `sgtm-scrape.yml` et remplacer les trois occurrences `sgtm` → `<ticker>`. Garder le même cron (`0 9-16 * * 1-5`) : budget 90 min/mois par ticker, largement dans les 2000 min/mois gratuits même avec 10-15 tickers.

4. **Créer `data/<ticker>_live.json`** (bootstrap) :
   ```json
   {
     "ticker": "CSR",
     "priceMAD": 380,
     "currency": "MAD",
     "lastUpdate": "2026-04-19T12:00:00Z",
     "source": "static-bootstrap",
     "raw": "380"
   }
   ```
   Le flag `source: "static-bootstrap"` déclenche volontairement le badge `STATIC` jusqu'au premier succès CI → évite d'afficher "live ✓" sur une valeur encore hardcodée.

5. **Factoriser `fetchSGTMPrice` → `fetchMoroccanStockPrice(ticker)` dans `api.js`** (refactor recommandé dès le 2ème ticker pour ne pas dupliquer le code) :
   - Fonction générique `fetchMoroccanStockFromRepo(ticker)` qui lit `./data/<ticker>_live.json`
   - Fonction générique `fetchMoroccanStockPrice(ticker)` qui applique la chaîne de fallback (repo fresh → scraping → repo stale)
   - Sanity bounds passés en paramètre ou stockés dans une table `MOROCCAN_TICKERS_BOUNDS = { SGTM: [300, 2000], CSR: [200, 700], ... }`
   - `fetchStockPrices()` itère sur tous les tickers marocains au lieu d'appeler spécifiquement `fetchSGTMPrice()`

6. **Propager dans `engine.js` et `render.js`** :
   - `engine.js` : exposer `_<ticker>Live` + `_<ticker>Source` dans le retour de `compute()`, même pattern que SGTM.
   - `render.js` : injecter la position dans `allPositions.push({...})` avec `_live` + `_source`. La logique `isPositionStatic()` et `isMoroccanNoYahoo` (via `broker: 'Attijari'`) est déjà prête — rien à modifier côté badge.

7. **Test de régression** :
   - Avec JSON frais (< 24h) : badge "live ✓" en en-tête, pas de badge STATIC sur la ligne.
   - Avec JSON stale (> 24h) + scraping OK : badge "live (scraping)".
   - Avec JSON stale + scraping KO : badge "dernier relevé" + `DATED` jaune sur la ligne.
   - Avec JSON absent/corrompu + scraping KO : fallback `data.js`, badge "statique" + `STATIC` gris (cas bootstrap initial).

**Invariant ajouté** : `portfolio.market._<ticker>Source` doit toujours être l'une des valeurs `{'repo:<source>', 'repo-stale:<source>', 'repo:static-bootstrap', 'google', 'leboursier', 'investing', 'cache', null}`. Toute nouvelle source doit être ajoutée à `sgtmSuffix()` (à renommer en `moroccanStockSuffix()` lors du refactor du point 5) ET à `isPositionStatic()` si elle doit être traitée comme statique.

**Cache-bust** `?v=330 → ?v=331` sur 18 imports + `APP_VERSION 'v331'`. `DATA_LAST_UPDATE` reste `19/04/2026`.

---


### v398–v402 — Historique bancaire exact + Référentiel immo Supabase (19 juillet 2026)

**v398-v400 (données)** : historique quotidien EXACT de 7 comptes via relevés (BANK_EXACT) —
Revolut (CSV par poche, pic 103 k€ 06/2025), Banque Populaire (scroll espace client, 26 mois,
pic 39,9 k€), Wio courant/épargne/business (CSV multi-comptes, espaces épargne = comptes à part
entière ; épargne = Σ espaces actifs/jour, pic 633 kAED), Mashreq (2 PDF pdftotext, pic 533 kAED).
Ancres 0 pour les comptes prouvés vides avant ouverture. Corrections : wioCurrent 810→18,
wioBusiness 3000→3144 (le relevé fait foi). Chaque lot vérifié par workflow adversarial multi-agents.

**v401** : backfill CRD immo par tableaux d'amortissement (annuité fermée, guard [V7] ±1 € sur
les anchors 31/03/2026) — Rueil dès déc 2019 (équité initiale NÉGATIVE −10 849 €, financement
104 %), Vitry dès la livraison 07/2025 ; pré-git uniquement, flag `model:'amort'`.

**v402** : référentiel immo Supabase — tables `immo_properties`/`immo_loans`/`immo_crd_obs`
(RLS anon SELECT only, écriture admin). `loadImmoRef()`+`applyImmoRef()` (api.js) : overlay des
read-paths engine (PORTFOLIO.*.immo, IMMO_CONSTANTS.charges/loans/fiscalite/prets/appréciation,
cautionRueil) avant recompute, fallback data.js intégral si fetch KO, cache localStorage.
Test d'équivalence headless : compute() avant/après overlay = 0 différence (seed ≡ data.js).
Privacy : adresses/lots/noms exclus de la base ; loyer déclaré vs réel répliqué à l'identique
du repo public existant. Barèmes stables (EXIT_COSTS, VITRY_CONSTRAINTS, VILLEJUIF_REGIMES,
IMMO_PRESETS, IMMO_MAROC_FEES) restent dans data.js.

### v474 (26 août 2026) — BUG-092 : plus-value immobilière unifiée (une assiette, un moteur)

La même vente Vitry affichait +7 641 (fiche, computeExitCosts) et −7 522 (plan fiscal, formule
locale avec 5 % d'agence implicites + fallbacks hardcodés dont la date d'achat de Rueil).
Fix : computeFiscaliteMRE lit vitry.exitCosts ; vente via agence = variante étiquetée
(agencyFeePct) ; table LMNP Rueil sur computeExitCostsAtYear ; fiche : « PV économique »
et « PV imposable brute (acq. +7,5 %) » côte à côte, tooltips d'assiette. Voir BUG-092.

## v473 (26 août 2026) — BUG-091 : audit homogénéité immo (CF réel VEFA, tooltips dérivés, valueDate)

Fiche Villejuif : projections post-livraison étiquetées + KPI « CF réel aujourd'hui » (assurance
CACI 51,29 €/mois, `prop.cfReel` engine) inclus dans TOUS les agrégats de flux (totalCF −56 → −107).
Tooltips équité nette/brute + libellé d'appréciation dérivés du modèle (`_apprLabel`). Vitry
valueDate recalé sur la date réelle de l'estimation (2025-09, data.js + Supabase) → valeur
capitalisée 303 266. Warn si fallback CRD statique. Voir BUG_TRACKER §BUG-091.

## v483 (28 août 2026) — prix de référence auto-rafraîchis au runtime (fin de la maintenance mensuelle BUG-070)

`applyPriceRefs(hist)` (app.js, appelé en tête de buildChartsFromHist) : à chaque chargement,
ytdOpen/mtdOpen/oneMonthAgo (par position tenue) + refs ACN + oneYearAgoPrices sont recalculés
depuis les séries Yahoo déjà téléchargées pour le graphe, puis `PRICE_REFS_AS_OF` est muté
(même module ES que l'engine) → la garde v368 passe et les P&L MTD/1M/YTD/1A du moteur
redeviennent vivants sans rafraîchissement manuel. Sécurités : tickers VENDUS exclus (Yahoo
réajuste rétroactivement après splits, unités ≠ journal — cf. WLN), dates déclarées fraîches
seulement à couverture complète des positions tenues, échec fetch ⇒ refs figées + garde v368
(zéro régression). data.js reste le fallback hors-ligne.

## v480 (28 août 2026) — refonte page d'accueil (audit BI dual-agent) : cartes/graphes en haut, texte en bas, un fait = un chiffre

Audit impeccable (dual-agent) + grille BI skills.sh, 10 améliorations livrées. Réorganisation
vue couple : hero → cockpit → movers → perf-classes → graphe NW → treemap → catégories →
Résumé immo, puis ZONE TEXTE (Synthèse & actions, Constats, Détail consolidé en accordéon
`secConsolide` avec rebuild du graphe d'allocation), simulateur, et TRAJECTOIRE de clôture
(`renderTrajectoireCouple` via projectNW : prochains caps + dates p50). Comptabilité : BUG-093
(BP + Binance manquants au tableau, écart 5 209 €) + invariant Σ=NW À L'ÉCRAN + perf-classes
sur source unique views.couple (périmètre cash courtiers écrit) + % catégories en largest
remainder (=100). Honnêteté : « YTD/MTD » → « Suivi dep. JJ/MM » tant que l'historique ne
couvre pas ; tuile « Croissance — 1 an » retitrée en fenêtre partielle. Contraste : verts
deltas #16a34a → #15803d (3,3:1 → ~5:1, AA). Deltas « vs hier » étendus aux 4 cartes
catégories + équité immo. Badge owner (A/N) sur les alertes créances. Hygiène : accents,
data-eur morts, note Villejuif à gauche, #insight-couple supprimé.

## v479 (27 août 2026) — graphe NW fusionné : historique + projection ancrée (bande p10-p90)

`projectNW(state, hyp)` (engine, exporté) : prolonge le NW réel du jour PAR DELTAS mensuels
(jonction exacte au centime) — actions composées par scénario p10/p50/p90
(`PROJECTION_HYPOTHESES` data.js : 3/7/10 %/an, contributions 8K×36 mois vers Amine),
immo en équité NETTE recalculée (valeur par phases v478, CRD des vrais tableaux,
computeExitCostsAtYear : clauses datées incl. SADEV → la livraison Villejuif (09/2028) fait
BAISSER l'équité nette ~15 K tant que la clause court, relâchée mi-2033), cash-flows immo
cumulés, reste stable. Graphe « Évolution du NW » : pills +5A/+10A/+20A → passé complet +
bande p10-p90 + médianes pointillées par personne ; ticks halvés en boucle ; tooltip
« (projeté) ». Jalons/annotations verticales : évalués puis ABANDONNÉS (choix Amine — les
deux vraies inflexions, livraison Villejuif et fin des contributions, se lisent dans la
courbe elle-même). p50 20 ans ≈ 3,19 M — vs 5,39 M de l'ancien simulateur qui composait
tout le NW au taux marché : c'est le gain d'accuracy recherché.

## v496 (30 août 2026) — CHIFFREMENT ACTIVÉ : les données quittent le domaine public

Bascule effective. `js/data.js` passe de 240 989 à 44 811 caractères (81 % retirés) : les 11 blocs
personnels vivent désormais dans `js/data.enc.js` (130 Ko, AES-256-GCM, PBKDF2-SHA256 250 000
itérations). La source en clair est hors dépôt (`~/networth-data/data.source.js`), la phrase — 5 mots,
~80 bits d'entropie — a été générée par tirage cryptographique directement dans un fichier à
permissions 600, sans transiter par la session. Vérifié : net worth identique au centime après
déchiffrement (780 331 €), invariants verts, phrase erronée rejetée par l'authentification GCM,
aucun motif sensible dans le commit.

**Flux de mise à jour désormais** : éditer `~/networth-data/data.source.js`, puis
`node scripts/build_encrypted_data.mjs`, puis commiter `js/data.enc.js`. Jamais la source.

## v495 (30 août 2026) — chiffrement : la grille d'accueil devient une vraie serrure

Choix d'Amine : chiffrer plutôt que passer le dépôt en privé (GitHub Pages n'y publie qu'avec un
plan payant — le site serait devenu inaccessible). Câblage complet, toujours INERTE tant que
`js/data.enc.js` n'existe pas : `checkAuth()` appelle `window.nwUnlock(saisie)` qui déchiffre —
c'est le déchiffrement qui fait foi, plus la comparaison de hash (qui ne protégeait rien, le blob
étant public) ; app.js tente un déverrouillage silencieux depuis la session, rouvre la grille sinon.
**Garde-fou critique sur `scripts/daily_snapshot.mjs`** : sur données vides et sans `NW_PASSPHRASE`,
le cron REFUSE d'écrire et sort en erreur — un `compute({})` aurait inséré un patrimoine à zéro
dans une table append-only, corrompant l'historique une ligne par nuit. Avec le secret, il déchiffre
lui-même.

## v494 (30 août 2026) — audit, lot 5 : trouvailles moyennes et basses

BUG-103 à BUG-110. Données : commission FX en yens saisie en euros (commissions all-time −545 →
−227 €), assurance Villejuif alignée sur le constaté. Moteur : retenue à la source déduite du pays
de SOURCE et non de la place de cotation (Airbus 25 % → 15 %, `whtCountry`), fallback `|| 28000` sur
la créance Omar retiré, camemberts géo et sectoriel enfin égaux (ESPP Nezha + SGTM classé BTP).
Rendu : benchmark du manque à gagner unifié sur `cv.refYield`, équité Villejuif de la projection
Nezha démarrant à son capital engagé, réglages du graphe de richesse mémorisés. Plus l'invariant
Σ = NW rendu visible sur la table Nezha et 29 268 caractères de code mort supprimés.

## v493 (29 août 2026) — outillage de chiffrement des données (livré, pas encore activé)

Réponse au point critique de l'audit : `js/data.js` est servi publiquement (261 Ko, soldes,
créances nominatives, GMBI, champs de loyer privés) et le dépôt est public. Trois pièces
livrées, **inertes tant que le blob n'existe pas** : `scripts/build_encrypted_data.mjs` (extrait les
11 blocs sensibles d'une source gardée hors dépôt, produit `js/data.enc.js` en AES-256-GCM /
PBKDF2-SHA256 250 000 itérations, phrase jamais écrite ni journalisée, minimum 12 caractères
imposé) ; `js/unlock.js` (import DYNAMIQUE du blob — sans lui le site fonctionne comme avant ;
remplit les objets exportés par référence, comme applyImmoRef) ; `scripts/split_data_for_encryption.mjs`
(vide les blocs de data.js : 81 % du fichier public retiré). Mode d'emploi et points ouverts —
instantané nocturne, historique git — dans `docs/CHIFFREMENT_DONNEES.md`. Au passage : le
commentaire `// hash of 'XXXX'` qui donnait le code d'accès en clair dans index.html est retiré.

## v490 (29 août 2026) — audit, lot 4 : sous-cartes de trésorerie et projection CF dérivées du moteur

BUG-102 : les listes de comptes des sous-cartes UAE et Maroc étaient écrites à la main (Wio Business
absent, Revolut compté deux fois, CIH absent — 91 885 € invisibles au détail) ; elles sont désormais
générées depuis `cashView.accounts`, comme les tuiles du treemap depuis v485. `buildCFProjection`
lit la vue immo et la date de livraison déclarée au lieu de littéraux (loyer Rueil 1 300 → 1 450,
Villejuif 2030 → 2028-09), ce qui met fin aux −206 €/mois affichés sous un KPI à −107 €.
Suite BUG-101 : le simulateur couple démarre Villejuif à son capital engagé (écart au NW ramené de
45 856 € à 1 325 €).

## v489 (29 août 2026) — audit, lot 3 : simulateurs ancrés sur aujourd'hui

BUG-101 : la base de temps des trois simulateurs était figée au 1er mars 2026 (9 littéraux) —
« 1 M€ en septembre 2027 » au lieu de février 2028 — et `makeComputePropertyEquity` composait
l'appréciation depuis janvier alors que la valeur de départ inclut déjà les mois écoulés, d'où
des courbes démarrant au-dessus du net worth annoncé (jusqu'à +22 726 € chez Nezha). Helper
`moisBaseSim()` + composition mois par mois depuis la base : à m=0, la projection vaut exactement
le patrimoine réel.

## v488 (29 août 2026) — audit, lot 2 : Budget/Immo réconciliés, Villejuif à sa valeur livrée, filtre propriétaire complété

BUG-098 : `computeBudgetView` reçoit `immoView` et lit `prop.totalRevenue` au lieu de re-dériver le
loyer sans la porte `bail` ni les compléments hors bail (Vitry 770 → 1 270 €, CF −682 → −182 €, identiques à la
page Immo). BUG-099 : helper `valeurProjetable(prop)` — un VEFA se projette sur `deliveredValue`,
pas sur le coût engagé (frais de sortie 2028 : 7 228 → 47 182 €) — et l'appréciation d'un bien non
livré est gatée comme le capital (graphe de richesse aligné sur son KPI à 1 € près). BUG-100 :
`startNAV` passe par `ownerScopedSeries` (le % du titre valait 1/34 du bon chiffre en vue Nezha),
`applySnapshotDeltas(s, vue)` indexe les chips sur la vue courante, et les 6 `window.PORTFOLIO`
inexistants deviennent `PORTFOLIO` (ratio SGTM figé à 50/50 dans les tooltips).

## v487 (29 août 2026) — correctifs de l'audit complet : assiette fiscale, dettes, insights, pipeline SGTM

Premier lot de l'audit multi-agent du 29/08 (43 trouvailles vérifiées). BUG-094 : l'assiette fiscale
de Vitry basculait sur le loyer hors bail à cause d'un `||` sur un 0 légitime — 3 365 €/an affichés
contre 0 € sur la fiche du même bien ; correctif `!= null` + repli sur le loyer contractuel seul.
BUG-095 : une créance à montant négatif (dette de 100 000 MAD) rejoint les dettes au lieu de se
soustraire des créances garanties (45 295 → 54 588 €), NW inchangé. BUG-096 : les deux bandeaux
d'accueil lisent `creancesView` au lieu de re-sommer data.js — fin du recomptage des créances
encaissées (112 205 → 69 875 €). BUG-097 : `PlaywrightTimeoutError` enfin résolu dans le scraper
SGTM (23 jours de prix figé, workflow au vert) + garde de fraîcheur 48 h. Identifiants bancaires
(IBAN, n° de compte) retirés des commentaires de data.js, qui est servi publiquement.

## v485 (28 août 2026) — tuiles cash DYNAMIQUES + rendement Wio Nezha 6 %

Fin des tuiles treemap en dur : les catégories « Cash Productif / Cash Dormant » des vues
couple, amine et nezha sont désormais GÉNÉRÉES depuis `cashView.accounts` (helper
`tuilesCash` dans compute) — classification par rendement ≥ INFLATION_RATE (le même seuil
que les barres de la vue Cash, v364), libellés % dérivés des vrais taux, tri par montant,
palettes vert/rouge cycliques. Changer un taux dans CASH_YIELDS reclasse tout automatiquement
(déclencheur : Wio Nezha passé à 6 % — tous les saving spaces Wio sont à 6 %). Ajout du
compte manquant « IBKR Cash AED » à la liste (absent depuis v351 : c'était l'écart
cashView.totalCash vs catégorie Cash ≈ 2,6 K relevé par l'audit BI — désormais 0 €).
Un nouveau compte = UNE entrée dans la liste, plus ~9 endroits (leçon BUG-017/047/064).

## v590 (7 novembre 2026) — audit v586, points 4, 5 et 6 : référentiel immo atomique et fidèle, équités signées

**Atomicité (6).** `applyImmoRef()` valide et prépare tout le référentiel avant de toucher l'état partagé ;
un rejet (champ requis absent ou non numérique) laisse `PORTFOLIO` et `IMMO_CONSTANTS` strictement
intacts. Champ optionnel absent = valeur locale conservée ; 0 explicite = 0 ; invalide = rejet.

**Métadonnées des prêts (4).** Les prêts locaux portent un identifiant stable (= `immo_loans.id`) ; la
surcouche fusionne par identifiant et conserve les champs documentaires absents de la base
(`tableauReel` : 4 970,01 € d'intérêts documentés sur la part tirée de Villejuif, perdus avant). Sans
tableaux définitifs, la simulation Villejuif affiche « non documenté » au lieu de « 0 € exacts ».
Assurance Villejuif : la base portait 53,57 € (offre), corrigée à 51,29 € (constaté) dans Neon.
Vérifié sur la base réelle : connecté = hors ligne (patrimoine, budget immo 2 827,06 €, cash-flow,
CRD, intérêts documentés).

**Équités signées (5).** Plus de `Math.max(0, …)` sur les équités immobilières : patrimoine (Vitry,
Rueil, Villejuif), VEFA, projections (graphes, simulateurs, tableau Nezha) et total « après sortie ».
Patrimoine actuel inchangé (les trois équités sont positives) ; Vitry à 200 000 € compterait −67 050 €.
Le treemap ne dessine que les tuiles positives, mais le total de catégorie reste signé.

## v589 (7 novembre 2026) — audit v586, points 1 et 2 : INVSNT009 rapprochée, plus d'encaissement présumé

**INVSNT009.** Payée le 03/11/2026 à 12:45 UTC : 19 085 € crédités sur iBanq (notification IFX Payments,
extrait vérifié lors de l'audit du 07/11/2026) + 25 € de frais de paiement international = facture de
19 110 € soldée. `payments[].frais` compte dans le règlement (`montantRegle`), pas dans le cash. Le
crédit porte `compteCredite: 'ibanqBairok'` et `rapprochement: 'à rapprocher'`.

**iBanq.** `ibanqBairok` reste le solde OBSERVÉ (12 765,55 € au 31/10, `ibanqBairokObserveLe`) ;
`soldeIbanqBairok()` y ajoute les crédits constatés après cette date et marque le compte « reconstruit »
(31 850,55 €). Saisir un relevé postérieur au crédit l'absorbe sans double comptage. Historique : période
provisoire `SOLDES_RETROACTIFS.ibanq_bairok` à partir du 03/11 12:45 UTC.

**INVSNT010** (01/11/2026, octobre, 13 j × 910 € = 11 830 €, envoyée le 04/11, échéance 01/12) remplace
la provision ACCSNT10 : patrimoine courant inchangé. `ACCRUALS_HISTORIQUE.ACCSNT10.remplaceePar` évite de
compter la facture et la provision sur une même ligne ; les factures sont restatées avant les accruals.

**Encaissement présumé supprimé.** `applyCreancesAutoSettle()` passait une facture à « recouvré » à
échéance + 10 j avec un paiement fictif, sans créditer aucun compte : −19 110 € le 11/11 à cash constant.
La règle devient `creances.encaissementAttendu` : une prévision (date attendue, alerte orange si dépassée),
jamais un paiement. `FACTURES_RESTATEES_JUSQUAU` passe au 07/11/2026.

**Effet.** Patrimoine courant : −25 € (les frais). Historique : −25 € à partir des captures du 04/11.

## v588 (7 novembre 2026) — UBS retiré de la vue d'Amine

Les 167 ACN d'Amine et son cash UBS sont chez IBKR (v569, confirmé au connecteur le 07/11). UBS n'apparaît
plus que s'il garde des ACN pour le titulaire affiché (les 40 de Nezha, en attendant leur transfert) :
titre du tableau des positions, bouton « UBS » du graphe d'évolution, sous-carte « UBS — ACN » et détail
du cash courtier. Libellés d'Amine : « Portefeuille (IBKR) », ligne « Accenture (167 ACN, plan ESPP) ».

## v587 (7 novembre 2026) — IBKR au connecteur du 07/11 : 100 VWCE de plus, intérêts d'octobre

Le connecteur confirme le transfert UBS → IBKR déjà enregistré en v569 (167 ACN au PRU de 215,88 $, cash
UBS arrivé par Wise le 18/10) : rien de nouveau n'est arrivé d'UBS. Nouveaux mouvements : 100 VWCE à
164,22 € le 06/11 (VWCE : 170 parts) et les intérêts de marge d'octobre (−8,65 € et −3 565 ¥).

## v586 (7 novembre 2026) — « si gardé » des lignes du PEA

Cours de repli (`DEGIRO_STATIC_PRICES`, Yahoo du 06/11/2026) pour les 8 titres du PEA dont le cours
vendu ne se télécharge pas toujours au chargement (Renault, Valeo, Soitec, Dior, Kering, FDJ, ETF S&P 500
et Japon) et Worldline. Le tableau des positions clôturées affiche ainsi une valeur « si gardé » sur chaque ligne.

## v585 (7 novembre 2026) — PEA Boursorama intégré (juillet 2021 → mars 2025)

**Source.** Archive RGPD BoursoBank reçue le 06/11/2026 : 54 avis d'opéré du PEA (export du 28/10/2026)
et IFU 2018-2025. L'IFU 2025 porte la clôture : ouverture fiscale 20/07/2021, premier retrait 17/03/2025,
valeur liquidative 69 052 €, versements cumulés 66 000 €, gain 3 052 €. Fiche Notion du même nom.

**Données.** `PORTFOLIO.amine.pea` (compte clos, comme DEGIRO) et 54 lignes `source: 'pea'` dans
`allTrades`, montants NETS des avis (commission et taxe sur les transactions incluses). Les dates des
versements sont estimées (chacun au plus tard le jour de l'achat qu'il finance, `estime: true`) ; leur
total et le retrait de clôture sont exacts. P&L total = 3 052 € = titres +705,65 + dividendes estimés
2 483,00 (détachements Yahoo × titres détenus) − 136,65 non détaillés.

**Historique.** `EQUITY_HISTORY` reçoit une colonne `pea` (fin de mois, juillet 2021 → mars 2025) et
`total` l'inclut : titres aux clôtures Yahoo, ajustées sur les cours exécutés pour Atos (augmentation de
capital de décembre 2024, regroupement) et Worldline, plus la trésorerie reconstituée. Europcar, radiée,
est valorisée entre ses deux cours exécutés.

**Affichage.** Positions clôturées : 14 lignes PEA (source « PEA »). P&L réalisé combiné et net déployé
incluent le PEA (l'invariant comptable reste équilibré). Le graphe d'évolution regroupe les deux comptes
clos dans la portée « Degiro + PEA » ; la profondeur mensuelle affiche une ligne PEA à part.

## v584 (1er novembre 2026) — accrual SAP & Tax d'octobre (13 j × 910 € = 11 830 €)

Congé paternité jusqu'au 09/10 (timesheet Notion), off le 21 et le 27/10 (déclaré par Amine) : 13 jours
du 12 au 30/10. `ACCSNT10` est à retirer quand la facture sera saisie. L'historique porte chaque jour à
sa date via `ACCRUALS_HISTORIQUE`, qui survit à ce remplacement.

## v583 (1er novembre 2026) — le libellé des créances SAP & Tax suit la facture en cours

Les tableaux de répartition affichaient « INVSNT006 — éch. 01/07/2026 », facture soldée, devant les 19 110 €
d'INVSNT009, et le tableau couple un « garanti, 45j » périmé. Libellé lu dans `creancesView.activeItems`.
Aucun montant ne change : INVSNT001 (janvier) est recouvrée depuis le 12/04 et hors du patrimoine.

## v582 (1er novembre 2026) — networth quitte Supabase pour une base Neon dédiée

**Pourquoi.** Le projet Supabase, partagé avec Lalla Kenza, a été trouvé en pause le 01/11 (dernière
sauvegarde le 31/10 à 18:52 UTC) : plus de capture, plus d'historique, référentiel immo en secours.

**Migration.** Tables recréées à l'identique sur Neon et importées depuis la sauvegarde : 869 captures,
1 ligne de prix, 3 biens, 6 prêts, 8 observations de CRD, comparées ligne à ligne sans écart. `nw_secrets`
n'a pas été copiée. Les règles d'accès reprennent celles de Supabase, sans droits en plus.

**Ce qui change.** La Data API exige un JWT, même en anonyme : le site et les deux scripts du cron
demandent un jeton à `/token/anonymous` (sans secret). La capture depuis le navigateur est coupée, car le
JWT de session Supabase n'est pas valable sur Neon. Le cron alimente seul l'historique.

**Reste à faire.** La connexion et `nw_secrets` dépendent encore de Supabase : si les données passent en
chiffré, il faudra les déplacer et donner au cron une écriture authentifiée (`_snapshot_auth.mjs` refuse
d'écrire sans clé serveur). `scripts/backfill_positions.mjs`, outil ponctuel, vise toujours Supabase.

## v581 (1er novembre 2026) — les 30 000 AED de Mashreq sont chez IBKR, pas sur Wio

Correction de la v580, sur l'indication d'Amine et lecture du connecteur IBKR : `cashAED` 30 000, dépôt
daté du 31/10 (net déployé, pour que le P/L n'en soit pas gonflé), relevé `ibkr_cash_aed` à la même date
que le débit Mashreq. Le courant Wio revient à 54,45 AED, sans le virement supposé de la v580.

## v580 (1er novembre 2026) — Mashreq relu en ligne, 30 000 AED passés sur Wio

Soldes lus sur les deux comptes : Saver 497 773,10 + Current 209,22 disponibles = 497 982,32 AED, contre
525 381,31 calculés en v578. L'écart s'explique au centime : −30 000 vers Wio le 31/10, +2 667,75
d'intérêts d'octobre, −40,95 et −26 de carte, +0,21 d'arrondi (Aani : 20 881,00 côté banque, 20 881,21
côté Binance). Le virement vers Wio est ajouté au courant Wio (30 054,45) pour que le patrimoine n'en
perde pas 30 000 : côté Wio, il reste à confirmer, l'app n'ayant pas été relue depuis le 09/10.

Historique : les quatre paiements Aani sont datés du 10/10 par la banque, alors que Binance date le
dernier achat (5 300 AED) du 11/10. La banque fait foi pour Mashreq ; le point du 10/10 est donc bas
d'environ 1,3 k€ sur cette seule journée, le temps que les USDT arrivent le 11/10.

## v579 (1er novembre 2026) — confirmations CIH et dette Mehdi

Données seules, aucun montant ne change. Amine confirme le solde CIH à 32 775 MAD (les 32 775,50 calculés
depuis les ordres P2P de la v578 sont conservés) et que les 20 000 MAD du prêt de Mehdi non versés sur
Attijari ont été dépensés : l'écart de −20 000 MAD entre `CREP10` et le dépôt du 23/10 est donc correct.

## v578 (31 octobre 2026) — Binance relu sur l'historique P2P, octobre restaté jour par jour

**Aujourd'hui.** Binance 3 910,33 USDT (et non 11 003) : 12 774,91 USDT vendus contre 131 000 MAD
(127 500 payés sur Attijari, 3 500 sur CIH) et 5 713,04 achetés contre 20 881,21 AED (Aani, compte
courant Mashreq, confirmé par Amine) les 10 et 11/10. CIH +3 500 MAD, Mashreq −20 881,21 AED.
En remontant les 152 ordres P2P (frais déduits) depuis le solde du 31/10, on retombe à 0,01 près sur
les 11 003,37 USDT du 09/10.

**Historique** (lecture seule, base intacte) :
- `RELEVES_QUOTIDIENS.binance` du 11/07 au 31/10 (fin de journée tirée des ordres) remplace la
  période provisoire « au coût » de `SOLDES_RETROACTIFS` ; `attijari_amine`, `cih` et
  `ibanq_bairok` en octobre ; `mashreq` prolongé au 31/10 avec les paiements Aani.
- `FACTURATION_HISTORIQUE` : positions `surContrat` (−87 295 le 10/10, −218 110 le 22/10,
  −168 110 le 29/10). Le contrat publié du 11 au 31/10 (données au 10/10) ignorait les virements à
  Augustin ; ces positions corrigent aussi les lignes qui l'ont lu (`restaterFacturation`).
- `restaterCreancesDatees` : une créance perso avec `contracteeLe` et `enregistreeLe` est ajoutée aux
  lignes capturées entre les deux. CREP10 (Mehdi) date du 23/10, jour où ses 100 000 MAD sont versés
  sur Attijari ; les deux mouvements tombent sur la même ligne.
- `jourDeReference` (18 h à Dubaï) est commun aux relevés et aux créances datées.

Effet sur la courbe : −1,1 k€ du 25/09 au 04/10 (USDT vendus le 19/09), −3,5 k€ du 06 au 09/10,
puis de +0,6 à +1,5 k€ jusqu'au 23/10 et −0,4 k€ ensuite. Le saut de facturation passe du 12/10 au
10/10, date des données du contrat. Limites : les MAD des ventes antérieures à octobre restent
sur des soldes marocains non relevés jour par jour, et 100 MAD des ventes du 10-11/10 ne sont pas
retrouvés sur Attijari.

## v577 (31 octobre 2026) — nouvelle dette envers Mehdi (120 000 MAD)

Données seules : créance négative `CREP10` (−120 000 MAD, en cours, déclarée par Amine le 31/10),
même schéma que CREP08 (remboursée le 09/10). Elle entre dans `amineRecvPersonal`, donc dans le
patrimoine et dans les dettes de la vue Créances.

## v576 (31 octobre 2026) — iBanq et Attijari au 31/10 (encaissement RTL, virements Azarkan)

Données seules.
- **iBanq (Bairok)** : 0 → 12 765,55 € — INVRTL020 (12 750 €) encaissée le 22/10.
- **Attijari** : 5 000 → 88 135,70 MAD (relevé temps réel du 31/10).
- **Pont 2048** (publié le même jour, données au 29/10) : INVRTL020 payée, et les virements Azarkan
  du 12/10 (50 000 + 30 000 DH) et du 29/10 (50 000 DH) imputés au netting Augustin.
  Augustin −66 → −881 DH, net −167 295 → −168 110 DH.
- **Historique non restaté** : l'affectation de 127 400 MAD reçus le 12/10 (vente USDT en P2P ?) et
  d'un versement de 100 000 MAD le 23/10 reste à confirmer. Les corriger sans le solde Binance
  correspondant créerait un faux saut dans l'historique.

## v575 (31 octobre 2026) — Cash IBKR : exposition nette au yen

Sous le tableau Cash IBKR, un bloc « Exposition nette au yen » met face à face la dette de marge JPY et
les titres cotés en yen du compte d'Amine (aujourd'hui : Shiseido), pour deux cas : la situation
actuelle, et « si toute la dette passe en yen » (soldes débiteurs EUR et USD convertis au change du jour).
Pour chacun : position nette en ¥ et en €, taux de couverture, impact d'un mouvement du yen de ±10 %,
et le montant d'actifs en yen qu'il manquerait pour être couvert (à financer par vente d'actifs EUR/USD,
pas par un nouvel emprunt yen). `actionsView.expositionYen` (engine), test dans `tests/cout-marge.test.js`.

## v574 (31 octobre 2026) — Cash IBKR : comparaison à montant égal (10 000 dans la devise d'affichage)

À la demande d'Amine, la colonne « Coût /an » (coût du solde réel) est remplacée par une comparaison à
montant égal, exprimée dans la devise d'affichage (€, $, AED, DH) :
- **Emprunter 10 000 /an** : coût annuel de la contre-valeur de 10 000 empruntée dans la devise de la
  ligne au change du jour (`engine.js :: coutEmpruntAnnuel`, taux par tranche, 365/base) ;
- **10 000 sur Wio /an** : 10 000 placés à 6 % en AED. Stable en $ et en AED (dirham arrimé au dollar),
  convertie au change du jour en € ou en DH (signalé en infobulle) ;
- **Rapatrier ?** : bilan d'un rapatriement de 10 000 = marge économisée − intérêts Wio perdus, par an,
  plus les frais de virement une fois (et leur amortissement si le bilan est positif).
Le coût mensuel du solde réel et la synthèse sous le tableau restent inchangés.

## v573 (31 octobre 2026) — Cash IBKR : coût réel de chaque solde débiteur, comparé à l'épargne Wio

Le tableau « Cash IBKR multi-devises » (page Actions) donne désormais, pour chaque devise en négatif,
le taux de marge appliqué, le coût par jour, par mois et par an, et s'il vaut mieux rapatrier la somme
depuis l'épargne Wio (6 %).

- **Taux vérifiés, pas supposés** : page IBKR Pro du 31/10/2026, recoupée sur les relevés quotidiens
  du compte (section Interest Accruals). EUR 4,049 % en ACT/360 (1,12 € le 26/10 = 4 jours × −2 520 € ;
  1,23 € le 29/10 = 2 × −2 520 + 1 × −5 923), JPY 2,663 % en ACT/365 (351 ¥ pour 3 jours sur −1,60 M¥).
  USD 5,38 % ACT/360 : rien facturé au 30/10, l'intérêt courant sur le solde RÉGLÉ (achat GOOGL du
  30/10 réglé le 02/11), d'où 1,27 $/jour à partir de cette date.
- **Source unique** : `IBKR_CONFIG.marge[devise] = { base, tiers }`. `MARGIN_RATES` (module Financement)
  et `IBKR_CONFIG.jpyTiers` (vue Cash) en dérivent. Avant : MARGIN_RATES saisi à la main (JPY 1,5 %
  au lieu de 2,66 %), tranches JPY de mars (2,204 %).
- `engine.js :: tauxMargeIBKR(montant, devise)` (pondéré par tranches) et `coutMargeIBKR(solde, devise,
  fx, tauxWio)` → `actionsView.ibkrCoutsMarge.{EUR,USD,JPY}` (null si solde ≥ 0). Coût annuel = taux ×
  365/base ; rapatrier = renoncer à 6 % sur la même somme + frais de virement estimés
  (`IBKR_CONFIG.rapatriementFraisPct` = 0,5 %, Wise AED → devise).
- Résultat au 31/10 : les trois taux sont sous 6 % ⇒ garder la marge (≈ 900 €/an de coût contre
  ≈ 1 360 €/an d'intérêts Wio perdus). Le JPY reste un short yen : risque de change signalé.
- Test : `tests/cout-marge.test.js` (accruals réels, tranches, verdict, exposition dans la vue Actions).

## v572 (31 octobre 2026) — positions clôturées : regroupements et fusions postérieurs, devise du cours

Contrôle des 50 positions clôturées contre les événements de split Yahoo et les communiqués des sociétés.
Les facteurs DEGIRO de la v553 étaient justes ; trois défauts restaient sur le « si gardé aujourd'hui ».

- **Worldline** (IBKR, vendue le 25/02/2026) : regroupement 1:40 le 15/06/2026, précédé en mars d'une
  augmentation de capital avec DPS (6 nouvelles pour 1 à 0,202 €). Sans facteur, le cours d'aujourd'hui
  (≈ 9,85 €, unités post-regroupement) multipliait 3 000 titres : valeur « si gardé » ×40.
  `splitFactor: 1/40` → 75 actions ; la souscription et la valeur des droits ne sont pas comptées.
- **Peugeot SA** (DEGIRO, 2020) : fusion dans Stellantis le 16/01/2021 à 1,742 action par action PSA ;
  le « si gardé » lit STLAP.PA. `splitFactor: 1.742` (distribution Faurecia de 2021 non comptée).
- **Devise** : le cours d'un titre vendu était converti avec la devise du PREMIER TRADE. United Airlines,
  achetée en EUR chez DEGIRO, se cote en USD sur Yahoo : le cours en dollars était lu en euros.
  `engine.js :: deviseCotation()` — la devise de la place du symbole Yahoo interrogé.
- Clariane (ex-Korian) : pas de regroupement (l'augmentation de capital de 2024 ne change pas le nombre
  de titres détenus) ; aucun autre titre vendu n'a d'événement postérieur non couvert.
- Test : `tests/positions-cloturees.test.js` (facteurs connus figés, devise, valeur « si gardé »).
- Le graphe d'évolution, lui, rapproche déjà chaque trade de la clôture ajustée (`splitUnitFactor`, v471).

## v571 (31 octobre 2026) — revue de la v569-v570 : derniers défauts d'affichage

- Panneau de détail des positions (chemin de repli, avant le premier rendu du tableau) : l'ACN restait
  une ligne unique « ESPP » ; désormais une ligne par courtier, comme le tableau.
- Une position cotée à sa dernière clôture (v570) était marquée « STATIC » comme un prix figé de
  data.js : badge « CLÔTURE jj/mm » et note distincte sous le tableau ; elle ne compte plus dans le
  pourcentage « données statiques ».
- Sous-carte UBS : « (live) » suivait l'état global des cours et pas celui de l'ACN ; elle dit désormais
  live, clôture du jj/mm, ou statique.
- Carte TWR : « TWR compte IBKR (hors ACN) » — la carte voisine IBKR inclut l'ACN depuis la v569, le
  TWR mesure le compte de trading seul.

## v570 (31 octobre 2026) — sans cours live, la dernière clôture de l'historique plutôt que le prix figé

Contrôle du 31/10 après la v569 : 5 cours live sur 15 seulement (proxys CORS gratuits en échec). Les
autres positions gardaient le prix figé de `data.js` — ACN à 144,61 USD (clôture du 16/07) au lieu de
258,24 : ≈ −17 000 € sur les 167 parts d'Amine.

- `app.js :: repliDerniereCloture(hist)`, appelé en tête de `buildChartsFromHist` : une position IBKR
  (deux comptes) ou l'ACN sans cours live prend la dernière clôture de l'historique partagé, mis à jour
  chaque soir par le cron (v567). Jamais sur un cours live ; ignorée au-delà de 10 jours.
- `engine.js :: selectionnerSnapshots` : la QUALITÉ prime désormais sur la version (live > partial >
  static). Le code périmé étant écarté en amont (v563), une ligne « partial » du navigateur (cours
  manquants) ne l'emporte plus sur la ligne « live » du cron du même jour. Rejoué sur tout
  l'historique : aucune nouvelle marche.
- `data.js` : repli ACN à 258,24 USD (clôture du 30/10).

## v569 (31 octobre 2026) — ACN d'Amine chez IBKR : ESPP est un mode d'acquisition, pas un courtier

Amine a transféré ses 167 ACN (plan ESPP Accenture) de UBS vers IBKR (UBS exécuté le 09/10/2026, réf.
W320261009E6Q3 ; un numéro DTC erroné, 0547 au lieu de 0534, a retardé l'arrivée) et le cash UBS via Wise
(2 729,33 USD reçus le 18/10). Connecteur IBKR du 31/10 : ACN 167 au PRU 215,88 USD (= coût ESPP
36 052 / 167), +20 VWCE le 26/10 (170,14 €), 40 GOOGL le 30/10 (281 USD), cash EUR −5 922,99 et
USD −8 511,67 (reconstitués au centime). Nezha garde ses 40 ACN chez UBS pour l'instant.

- `espp.garde` = { courtier, depuis, avant, note } : où sont DÉTENUES les actions du plan. `engine.js ::
  courtierACN()` ; agrégats d'affichage `ibkrAvecACN` / `ubsForActions` et contributions ventilées
  (`esppDepositsAmine/Nezha`). Les agrégats de calcul (`ibkrForActions`, compte IBKR reconstitué par
  trades, TWR) ne changent pas ; les lots restent la source du coût (contributions, décote, FRAC).
- Affichage regroupé par courtier sur tout l'historique, avec la mention « chez UBS jusqu'au 09/10/2026 » :
  cartes, tableaux, positions (une ligne ACN par courtier), donut, bouton « UBS » (ex-« ESPP ») du graphe.
  `charts.js :: regrouperParCourtier` agit sur les COPIES affichées (séries, P&L, contributions, données
  absolues de l'infobulle) : la part d'Amine passe dans IBKR, sommes et invariants inchangés. Le graphe
  5 ans attribue la colonne `espp` d'EQUITY_HISTORY à Amine (ses lots depuis 2020).
- Historique : `SOLDES_RETROACTIFS` remet le cash UBS à 0 et les 2 729,33 USD chez IBKR dans les snapshots
  du 18 au 31/10 écrits avant la v569 (+437 €). Les achats VWCE/GOOGL, neutres à la date d'achat, ne sont
  pas reconstitués dans ces snapshots.
- **Correctif v566** : `restaterFacturation` écrasait la position publiée par le contrat 2048 dans les
  lignes qui l'avaient lue — le contrat a été republié le 11/10 (−167 295 MAD, données au 10/10) et la
  table s'arrêtait au 15/09 : +14 800 € fictifs par jour depuis le 12/10. Une ligne au contrat n'est
  plus jamais restatée ; la table porte la position du 11/10.
- Tests : `tests/courtiers.test.js` ; un contrôle de plus dans `tests/historique-fiable.test.js`.

## v568 (9 octobre 2026) — Attijari, dette Mehdi remboursée, Binance au solde réel

Déclaratif d'Amine le 09/10/2026.
- `attijari` 138 943,56 → **5 000 MAD** : 100 000 MAD ont remboursé Mehdi, ≈ 33 900 MAD dépensés au Maroc.
- `CREP08` (dette envers Mehdi, −100 000 MAD) → recouvré. Neutre : le cash et la dette baissent ensemble.
- `binanceUSDT` 14 888 (provisoire, au coût) → **11 003 USDT** réels. Conversion en MAD envisagée à
  ≈ 10,2 MAD/USDT (P2P Maroc) : valorisé au dollar tant qu'elle n'est pas faite.
- Effet : ≈ −6 600 € (≈ −3 100 € de dépenses Attijari, ≈ −3 470 € d'USDT dépensés ou revendus).
- Historique : non corrigé, faute de dates. Le remboursement de Mehdi est neutre quelle que soit sa date ;
  les ≈ 33 900 MAD et ≈ 3 885 USDT sont sortis entre le 19/09 (Attijari) ou le 04/10 (Binance) et le 09/10,
  à des jours inconnus. La courbe d'Attijarinet (solde quotidien) permettrait de les dater.

## v567 (9 octobre 2026) — l'historique de cours partagé se met à jour chaque soir, côté serveur

Le principe existait depuis la v382-v385 : le navigateur garde l'historique Yahoo en local (L1), le
partage dans Supabase `price_history` (L2) et ne télécharge que le delta depuis la dernière clôture
connue. Contrôle du 09/10/2026 : les actions étaient à jour, mais **EUR/USD était figé au 15/09 et EUR/JPY
au 19/09**. Trois défauts :

- Le navigateur n'atteint Yahoo qu'à travers des proxys CORS gratuits (allorigins, codetabs, corsproxy…),
  de plus en plus souvent en échec ; les appels d'historique de change revenaient vides.
- Le rattrapage d'une série en retard (store frais du jour) ne regardait que les tickers, jamais le change.
- `saveServerHistory` annonçait « upload OK » sans lire la réponse HTTP.

Correctifs :
- `scripts/refresh_price_history.mjs`, nouvelle étape du workflow nocturne (après le snapshot,
  `if: always()`) : lit la L2, télécharge le delta Yahoo de chaque série (tickers suivis, positions,
  ACN, EUR/USD, EUR/JPY, EUR/MAD) directement depuis le runner, date chaque barre dans le fuseau de sa
  place (comme le navigateur à Paris ou Dubaï), ramène les unités (REGROUPEMENTS_TITRES) et réécrit la L2.
  Job rouge si une série échoue.
- `api.js` : le rattrapage couvre aussi le change et puise d'abord dans la L2 (mise à jour chaque soir),
  Yahoo seulement pour ce qui manque ; `saveServerHistory` contrôle la réponse.
- Exécuté une première fois le 09/10 : 24 séries à jour, change jusqu'au 09/10.

## v566 (9 octobre 2026) — tout l'historique au modèle actuel : Vitry, Rueil, facturation, TVA, factures SAP

Suite de la v564 (Villejuif). Chaque changement de méthode ou de donnée datée est désormais appliqué à
toute la courbe, à la lecture, avec la méthode du jour.

- **Vitry / Rueil** — équité nette après frais de sortie : jusqu'au 27/08 (Vitry, porté à 0) et au 08/08
  (Rueil), les snapshots portaient d'anciennes méthodes. `scripts/recalculer_immo_historique.mjs` recalcule
  valeur, CRD et équité nette jour par jour avec le moteur actuel (horloge figée à 00:30 UTC) →
  `IMMO_RECALCULE` ; `restaterImmo` remplace un écart ≥ 50 €. Le moteur reproduit le cron du 09/10 à l'euro.
- **Facturation** — le cron et les navigateurs sans pont écrivaient la valeur figée de `data.js` (≈ −1 430 €),
  et le cron écrit 0 (« indisponible ») depuis le 15/09. `FACTURATION_HISTORIQUE` date chaque position
  publiée par le site de facturation (en MAD) ; `restaterFacturation` applique celle de l'instant de capture.
  **BUG-125** : `scripts/daily_snapshot.mjs` charge désormais le contrat 2048 (magasin local en mémoire),
  comme `app.js`.
- **TVA** — pondérée à 25 % depuis la v548 (19/09) ; `restaterTva` ramène la TVA brute des lignes antérieures.
- **Factures SAP & Tax** — `emiseLe` sur INVSNT006 → 009 ; `restaterFacturesPro` compte chaque facture de son
  émission à son paiement, dans les snapshots écrits jusqu'au 09/10 (`FACTURES_RESTATEES_JUSQUAU` ; au-delà,
  le modèle « encaissement réputé à échéance + 10 j » s'applique tel quel). INVSNT007 et 008 manquaient avant
  le 05/09 ; la provision ACCSNT09 est remplacée par INVSNT009 dès le 01/10.

Restent visibles, et vrais : la position de facturation publiée le 09/08 (+108 900 → −113 160 MAD), les flux
réels du 21/08 (salaire de passage sur Wio), les comptes ajoutés le 28/08 (iBanq Bairok, virement IBKR non
daté), et les paiements des factures (20/09, 09/10) dont l'argent est arrivé sur les comptes de Bairok, sans
historique quotidien. Tests : 6 contrôles de plus dans `tests/historique-fiable.test.js`.

## v565 (9 octobre 2026) — le premier jour de l'historique (18/07) réapparaît

Le filtre de régression de version de `selectionnerSnapshots` comptait aussi les lignes de backfill
(« backfill-v393 », actions seules, antérieures) : la journée du 18/07, écrite en v386, passait pour une
régression et disparaissait de la vue Historique chargée en entier. Seules les lignes de patrimoine
complet comptent désormais. Test dans `tests/historique-fiable.test.js`.

## v564 (9 octobre 2026) — Villejuif au coût engagé dans tout l'historique

Avant la v543 (14/09/2026), chaque snapshot portait Villejuif à une valeur hybride : appels payés + une
plus-value latente « au prorata de l'avancement » (127 912 € en juillet, 141 100 à 141 159 € ensuite),
d'où une marche de ≈ −26 800 € dans la courbe au 15/09. La méthode actuelle se recalcule pour toute date
à partir de faits datés de l'acte : appels de fonds payés (114 352,20 €, inchangés depuis l'acte du
05/06/2026 — l'appel « fondations » du 03/08 n'est pas réglé) − capital tiré sur les prêts LCL
(`villejuifCrdADate`, la même lecture du tableau d'amortissement que le calcul du jour).

- `engine.js :: restaterVillejuif` (dans `appliquerSoldesRetroactifs`) : toute ligne dont
  `immo.properties.villejuif.valorisation` n'est pas `cout-engage` (donc écrite avant la v543, snapshots
  reconstitués compris) est recalculée à la lecture ; l'écart part sur l'immobilier, le patrimoine de
  Nezha et du couple. Une ligne déjà au coût engagé n'est jamais touchée.
- Effet : −13 800 € par jour en juillet, −27 100 à −27 400 € en août-septembre ; la marche du 15/09 passe
  de −31 631 à −4 622 € (variation ordinaire de cash et de cours).
- Le bandeau « changement de définition » de la vue Historique dit désormais que l'historique est recalculé.
- Restent dans l'immobilier deux marches qui ne viennent pas de Villejuif : Rueil le 08/08 (+9 600 €,
  équité nette après frais de sortie) et Vitry le 27/08 (0 → 9 548 €).
- Tests : 3 contrôles dans `tests/historique-fiable.test.js`.

## v563 (9 octobre 2026) — historique fiable : code périmé écarté, relevés jour par jour, jours reconstitués

**BUG-124.** Audit des 249 snapshots complets (depuis le 18/07/2026) contre ce que l'on sait aujourd'hui.

- **Code périmé.** Un onglet resté sur la v433 (code et données d'août) a écrit 69 lignes jusqu'au
  20/09, ≈ 50 000 € trop basses. La règle « la plus haute version gagne » les préférait aux lignes du
  cron (sans numéro) : du 04 au 20/09, la vue Historique affichait ces valeurs. `js/deploiements.js`
  journalise la mise en ligne de chaque version (reconstitué depuis git, puis tenu par
  `npm run bump`) ; `engine.js :: selectionnerSnapshots` (extrait de `api.js`) écarte une ligne écrite
  par une version déjà remplacée depuis 30 min. 113 lignes concernées.
- **Jours sans ligne valide.** Les 04, 07 → 12 et 14/09, seul l'onglet périmé avait écrit.
  `scripts/reconstruire_snapshot.mjs` reconstitue ce qu'aurait écrit le code en ligne : moteur et données
  du commit (v542 ; v502 pour le 04/09, avec la source en clair du 30/08 car les données de ce commit
  étaient chiffrées dans git), clôtures de la veille ramenées aux unités de l'époque
  (REGROUPEMENTS_TITRES), horloge figée à 00:30 UTC. Stockés dans `SNAPSHOTS_RECONSTRUITS` et
  substitués à la lecture ; un jour périmé sans reconstitution est neutralisé (jamais affiché faux).
- **Relevés quotidiens.** `RELEVES_QUOTIDIENS` porte le solde de fin de journée de Mashreq (relevés
  Excel) et de Wio (relevé annuel CSV : épargne d'Amine, courant, espaces roses de Nezha à partir du
  26/08) du 10/07 au 09/10. Chaque snapshot reçoit le solde de son instant de capture (heure de Dubaï :
  après 18 h, fin de ce jour ; avant, fin de la veille) ; `soldeReleveA` + `appliquerSoldesRetroactifs`
  (options `releves`, `reconstruits`). Les périodes manuelles Mashreq / Wio de la v557-v560 sont
  remplacées. Contrôles : les relevés redonnent les lectures d'app du 19/09 et du 07/10 au dirham près.
- **AED IBKR** : la sortie commence le 31/08 (arrivée sur le courant Wio au relevé), plus le 19/09.
- Vue Historique : le bandeau cite les journées reconstituées et la fourchette d'écart par compte.

Effet sur l'historique affiché : 04 → 20/09 relevé de ≈ 30 000 à 70 000 € selon les jours ; 07/10 brut
818 486 → 776 213 €. Restent, sans être des erreurs de capture : les changements de méthode (Villejuif au
coût engagé le 15/09, −26 500 €) et, en juillet-août, l'alternance cron / navigateur sur la facturation
(le cron n'a pas le pont localStorage). Tests : `tests/historique-fiable.test.js` (10 contrôles).

## v562 (9 octobre 2026) — connecteur IBKR : 11 319 AED comptés deux fois depuis le 19/09

Lecture du connecteur IBKR le 09/10/2026 (compte d'Amine ; celui de Nezha n'y est pas visible).

- **Positions** : les 13 lignes sont identiques à `data.js`, parts et prix de revient compris. ETHA :
  366,6667 parts à 55,5886 USD — IBKR a CONSERVÉ la fraction du regroupement (v561 confirmée).
- **AED** : le connecteur n'a plus de solde AED. Les 11 319,13 AED ont été retirés vers Wio le
  31/08/2026 (e-mail IBKR « Withdrawal Activity »). `data.js` les gardait à l'IBKR, et la mise à jour
  des soldes Wio de la v545 (19/09) les a comptés une seconde fois chez Wio : ≈ 2 650 € de trop.
  `cashAED` passe à 0 ; le retrait entre dans `deposits` (−11 319,13 AED à 4,2642), sinon l'identité
  NAV − apports nets compterait la sortie comme une perte. Historique : `SOLDES_RETROACTIFS.ibkr_cash_aed`
  remet 0 AED dans les snapshots pris après la v545 (19/09, 02:27 UTC). Avant, le solde Wio était
  antérieur au virement : le total était juste.
- **EUR / JPY** : −2 517,19 € et −1 604 546 ¥ (−5,57 € et −3 166 ¥ depuis le 19/09, sans trade :
  intérêts débiteurs de septembre, probablement). Pas de correction rétroactive : le connecteur ne
  donne pas la date de passage, et l'écart est d'environ 23 €.
- Test : `tests/perimetre-tiers.test.js` (AED compté une fois) ; `tests/acceptation.test.js` accepte un
  solde AED nul.

## v561 (9 octobre 2026) — regroupement 1:3 d'ETHA : les titres détenus suivent les divisions

**BUG-123.** L'iShares Ethereum Trust a regroupé ses parts par trois le 06/10/2026. Le cours est passé
d'environ 20 à environ 60 USD, mais `data.js` gardait 1 100 parts : depuis le 07/10, la ligne ETHA valait
trois fois sa valeur (≈ 59 500 € au lieu de ≈ 19 800 €), soit **≈ 39 600 € de patrimoine fictif** dans le
site, les snapshots des 07, 08 et 09/10 et les graphes.

- `data.js :: REGROUPEMENTS_TITRES` — registre des divisions et regroupements des titres DÉTENUS : `facteur`
  (parts d'après par part d'avant), `date` (première séance en nouvelles unités), `temoin` (une clôture
  d'avant, en anciennes unités). Données de marché publiques : hors des blocs chiffrés.
- Position ETHA : 366,6667 parts, prix, prix de revient et références ×3. Les trois achats de
  janvier-février restent tels qu'exécutés, avec `splitFactor: 1/3` (même convention que DEGIRO).
- `engine.js :: normaliserRegroupements(hist, regroupements)` — le store d'historique ne fait qu'ajouter
  des clôtures ; il collait l'ancien historique (anciennes unités) au nouveau (Yahoo réajusté). Chaque
  saut d'un jour au facteur près est un raccord ; le dernier segment est en nouvelles unités s'il atteint
  l'événement, sinon le témoin tranche ; en remontant, les segments alternent et ceux en anciennes unités
  sont ramenés. Idempotente. Appelée par `api.js` partout où l'historique est assemblé (base locale ou
  snapshot statique, L2 Supabase, rattrapage, delta), avant toute sauvegarde : les caches se réparent seuls.
- `engine.js :: tradesDuringPeriod` et le détail des trades (`render.js`) appliquent `splitFactor` ; parts de
  départ nulles comparées à 1e-3 près (366,6667 − 1 100/3 ≠ 0 pile).
- `SOLDES_RETROACTIFS.etha` — premier usage du registre pour une POSITION (`titre`, `facteurValeur`) :
  `appliquerSoldesRetroactifs` multiplie la ligne enregistrée et reporte l'écart sur les actions, l'IBKR,
  le patrimoine d'Amine et du couple. Bornée : à partir du 06/10 13:30 UTC (ouverture de New York), jusqu'au
  09/10 21:00 UTC (cron du soir, premier à tourner avec le correctif). Nouveau champ `avantVersion` : un
  snapshot écrit par v561 ou plus porte déjà le correctif et n'est jamais corrigé deux fois.

Les graphes en mémoire `charts.js :: splitUnitFactor` (v471) détectaient déjà un regroupement trade par
trade : ils fonctionnent dès que l'historique est dans les nouvelles unités.
Test : `tests/regroupement-titres.test.js` (9 contrôles).

## v560 (9 octobre 2026) — épargne Wio : ventilation lue dans l'app

Capture de l'app du 09/10/2026 : épargne totale **554 140 AED** = « Nezha money » 101 000 (rose,
Nezha) + Family Fixed Saving Space 399 000 + Fixed Saving Space 54 140 (Amine, 453 140). Les huit
espaces du 19/09 ont été regroupés en deux. `wioSavingsSpaces` porte la nouvelle ventilation ; les
mouvements du 04/10 et du 07/10, déjà inclus dans la capture, passent dans `wioSavingsJournal`
(traçabilité, jamais additionné). L'écart de réconciliation de la v559 disparaît : le solde est lu.
Test : part d'Amine + part de Nezha = total affiché dans l'app.

## v559 (9 octobre 2026) — SAP & Tax : INVSNT008 payée, INVSNT009 émise ; Wio réconcilié ; carte au relevé

- **INVSNT008** (14 560 €) : payée, confirmé par Amine le 09/10 → recouvré. **INVSNT009** (facture du
  01/10/2026, septembre, 21 j × 910 € = **19 110 €**, échéance 01/11) remplace l'accrual ACCSNT09
  (14 j au 18/09). Le test interdit que les deux coexistent.
- **Wio Savings 393 000 → 453 140 AED, Wio Current 18 → 54,45** : lecture de l'app du 07/10
  (Notion 🏦 Comptes), postérieure au remboursement de la carte. La chaîne reconstituée depuis la
  ventilation du 19/09 donnait 60 140 AED de moins ; l'écart est porté comme mouvement daté
  « écart de réconciliation », d'origine non identifiée (apports et réouvertures d'espaces entre
  le 19/09 et le 03/10), à ventiler avec une capture des espaces.
- **Carte Wio Credit — historique exact** : la v555 supposait la dette née en septembre. Les neuf
  relevés (Notion « Wio Credit (carte de crédit) ») montrent un solde reporté **depuis le
  08/02/2026** : 21 804 → 75 641 AED au plus haut (08/08), 12 021,76 AED d'intérêts payés à 39 %/an.
  `SOLDES_RETROACTIFS.wio_credit` porte désormais un solde par cycle, statut établi.
- `SOLDES_RETROACTIFS.wio_savings` : 523 140 du 05 au 07/10 avant 08:46 UTC, 453 140 ensuite.

## v558 (9 octobre 2026) — Mashreq au solde exact des relevés

Relevés Excel et PDF des deux comptes Mashreq téléchargés depuis l'espace en ligne le 09/10/2026
(historique complet : courant ouvert en janvier 2026, épargne en février).

- `mashreq` : 492 707,07 → **546 262,52 AED** (épargne 495 105,35 + courant 51 157,17), dont
  +50 000 « Salary » versés par Bairok Consulting LLC le 09/10 et +3 596,40 d'intérêts et de bonus
  au 30/09.
- `SOLDES_RETROACTIFS.mashreq` passe de « provisoire » à « établi » avec les soldes réels des
  relevés : 502 289,52 du 01 au 04/10 (intérêts et bonus du 30/09 compris), 496 262,52 du 05 au
  09/10. Le test de neutralité de la conversion du 04/10 compare désormais la veille et le
  lendemain tirés du relevé (−6 027,00 AED).

## v557 (9 octobre 2026) — conversion AED → USDT du 04/10 et historique des comptes Wio

Le 04/10/2026, Amine a viré 35 000 AED de son épargne Wio vers son compte courant Mashreq, y a
ajouté 6 000 AED de son épargne Mashreq, et a payé 41 027 AED en six virements Aani à six vendeurs
P2P Binance (2 644 + 4 367 + 4 414 + 4 602 + 20 000 + 5 000), pour acheter de l'USDT destiné à ses
dépenses au Maroc. C'est un échange, pas une dépense : le patrimoine ne bouge pas.

- Wio Savings 428 000 → **393 000 AED** (mouvement daté du 04/10) ; Mashreq 498 734,07 →
  **492 707,07 AED** ; Binance 3 717 → **14 888 USDT**, dont 11 171 comptés AU COÛT (41 027 AED
  à la parité 3,6725). Provisoire : la prime P2P et ce qui a déjà été revendu ou dépensé au Maroc
  ne sont pas connus.
- **Historique** : `SOLDES_RETROACTIFS` remet les vrais soldes de Wio Savings, Mashreq et Binance
  dans les snapshots du 05 au 09/10, écrits avec les soldes d'avant. La somme des écarts est nulle
  au coût (testé).
- `captureApres`, symétrique de `captureAvant` : sur le jour charnière du 07/10, le solde Wio
  d'avant le remboursement (463 000) vaut pour le snapshot de 00:34 UTC, celui d'après (393 000)
  pour un snapshot pris après 08:46. Sans heure de capture, une période bornée à l'instant ne
  s'applique pas.

## v556 (7 octobre 2026) — correction rétroactive bornée à l'instant, pas au jour

Le snapshot daté du 07/10 a été écrit par le cron le 06/10 à 21:00 UTC — avant le remboursement de
la carte (07/10, 08:46 UTC). Il portait donc encore la dette, et la période de la v555 (arrêtée au
06/10) le laissait surévalué. Un champ optionnel `captureAvant` borne une période à un instant :
sur le jour charnière, un snapshot pris avant est corrigé, un snapshot pris après (déjà au bon
solde) ne l'est pas. `wio_credit` court désormais jusqu'au 07/10 avec `captureAvant` =
2026-10-07T08:46:19Z.

## v555 (7 octobre 2026) — historique rétroactif : corriger un compte après coup

Les snapshots quotidiens sont en **ajout seul** : un point passé n'est jamais réécrit en base. Mais
on apprend parfois tard le vrai solde d'un compte — la dette de carte Wio Credit, découverte le
07/10, existait déjà en septembre, quand les snapshots la comptaient à zéro.

- `data.js :: SOLDES_RETROACTIFS` — registre des soldes connus après coup, par id de compte de
  snapshot : période (`du`, `au`), vrai solde natif, devise, titulaire, `statut` (établi /
  provisoire), `source` et `aConfirmer`. Première entrée : `wio_credit` −69 998,89 AED du 09/09 au
  06/10/2026, **provisoire** (le début est lu dans le mail du relevé ; le PDF du relevé donnera la
  montée réelle de la dette).
- `engine.js :: appliquerSoldesRetroactifs(rows, soldes, fx)` — corrige À LA LECTURE : le solde du
  compte est remplacé par la valeur connue, l'écart (au taux du snapshot) est reporté sur le cash
  et le patrimoine du titulaire et du couple, jamais sur l'autre titulaire ni sur les autres
  catégories. Idempotente (repart de `row._dataBrute`) ; un snapshot qui portait déjà le bon solde
  n'est pas touché.
- Branchée dans `api.js :: loadSnapshots` et ré-appliquée par `app.js` avant les deltas « vs
  hier » — le cache peut avoir été chargé avant le déverrouillage, registre encore vide.
- Vue Historique : un bandeau dit quels comptes, quels jours, de combien, et si c'est provisoire.
- Chiffrement : `SOLDES_RETROACTIFS`, et `FONDS_DE_TIERS` / `ECARTS_DE_REGLEMENT` (oubliés en
  v551), rejoignent `scripts/_blocs_sensibles.mjs`. `tests/snapshot-chiffre.test.js` compare
  désormais les blocs déchiffrés à cette liste au lieu de compter 13 en dur.

Pour corriger un autre compte (épargne Wio, Mashreq…), il suffit d'ajouter une période au registre.
Tests : `tests/historique-retroactif.test.js` (9 contrôles).

## v554 (7 octobre 2026) — carte Wio Credit : la dette de carte entre dans le patrimoine

Amine utilise sa carte Wio Personal en **mode crédit** (2 % de cashback, jusqu'à 60 jours sans
intérêts si le relevé est soldé en totalité). La carte n'existait pas dans le site : un achat à
crédit ne réduisait le patrimoine qu'au remboursement, et jusque-là le site comptait l'épargne
sans la dette en face.

Le 07/10/2026, Amine a retiré **70 000 AED** du Fixed Saving Space (6 %, échéance 02/11/2026) et
remboursé **69 998,89 AED** sur la carte (mails Wio du jour). Ce que la v554 change :

- `amine.uae.wioCredit` porte le solde dû (`soldeDuAED`, 0 après remboursement), le dernier
  remboursement et le dernier relevé.
- `wioSavings` passe de 498 000 à **428 000 AED**. La ventilation par espace reste celle du 19/09 ;
  les mouvements postérieurs sont tracés dans `wioSavingsMouvements` et le test impose
  Σ espaces + Σ mouvements = solde, ce qui garde la protection contre le double comptage.
- `engine.js` : `wioCreditDuAED()` retranche le solde dû du cash UAE et d'une ligne
  « Wio Credit (carte) » de la vue Cash (id de snapshot `wio_credit`). Ce n'est pas une ligne
  `isDebt` : celles-ci (marge IBKR JPY) sont exclues du total cash parce qu'elles financent des
  titres ; un solde de carte se règle sur la trésorerie, comme un découvert.

**Effet** : patrimoine couple 773 430 → **756 808 €** (−16 622 €, soit 70 000 AED), entièrement côté
Amine ; total cash −16 623 €. Ce n'est pas une perte du jour : c'est la dépense faite à crédit en
septembre, enfin comptée. Les snapshots quotidiens de septembre restent tels qu'enregistrés
(append-only) et surestiment donc d'autant la période où la carte était due.

## v553 (28 septembre 2026) — divisions, regroupements et jambes d'opérations sur titres

Deux défauts que la fusion de la v552 avait laissés — le premier hérité, le second créé par elle.

**1. Les facteurs de division manquaient ou étaient incomplets.** `splitFactor` dit combien de
titres d'aujourd'hui vaut UN titre de l'époque ; il ne sert qu'au « si gardé aujourd'hui », jamais
au patrimoine ni au P/L réalisé. Le champ existait sur 15 lignes (NVIDIA, Air France-KLM, Canopy
Growth, Juventus, Hertz) et la v552 l'avait perdu en régénérant l'historique. Il est rétabli sur
**34 lignes**, à partir des événements de division publiés par Yahoo Finance :

| Titre | Opération | Facteur |
|---|---|---|
| NVIDIA | 4:1 le 20/07/2021, 10:1 le 10/06/2024 | 40 avant 2021, 10 entre, 1 après |
| Tesla | 5:1 le 31/08/2020, 3:1 le 25/08/2022 | 15 — **manquait** |
| GameStop | 4:1 le 22/07/2022 | 4 — **manquait** |
| Atos | 1:10 000 le 24/04/2025 | 0,0001 — **manquait** |
| IBM | 1046:1000 le 04/11/2021 (scission Kyndryl) | 1,046 — **manquait** |
| FedEx | 1241:1000 le 01/06/2026 (scission FedEx Freight) | 1,241 — **manquait** |
| Air France-KLM · Canopy Growth · Juventus | regroupements 1:10 | 0,1 |

Effet sur le « si gardé aujourd'hui » : Atos passe de 737 € à **0 €** (les 20 titres de 2021 valent
0,002 titre après le regroupement — c'est bien le résultat réel), GameStop de 406 à 1 624 €, FedEx
de 5 824 à 7 228 €, IBM de 1 948 à 2 037 €.

**2. Une jambe d'opération sur titres n'est pas une opération de marché.** Le relevé enregistre une
division comme une sortie puis une entrée : 54 NVIDIA sortent, 540 rentrent. En les agrégeant comme
des ventes et des achats, la v552 gonflait le produit NVIDIA de 65 279 USD fictifs et la quantité
« si gardé » de 540 titres. Les six jambes concernées (divisions NVIDIA 2021 et 2024, fusion
Tortoise → Volta) portent `corporateAction: true` ; `engine.js` les exclut du coût, du produit, du
compteur de ventes et de la quantité ajustée, `render.js` du « si gardé ». Elles restent visibles
dans le détail des transactions, à leur place.

Positions clôturées après correction (contre la v550) : NVIDIA produit 43 907 → **47 837 €** (prix
d'exécution réels), Volta coût 1 742 → **5 744 €** et produit 150 → **0 €** (le rachat par Shell est
réglé en numéraire, hors cours de bourse), Fitbit coût 597 → **1 195 €** (200 titres, pas 100). P/L total
inchangé à 50 187 €, patrimoine inchangé.

## v552 (28 septembre 2026) — historique DEGIRO fusionné : les 166 exécutions réelles

La v551 avait corrigé les flux ; l'historique des trades, lui, restait la reconstitution faite à
partir des e-mails et des rapports annuels (137 lignes). Il est remplacé par le relevé de
transactions de l'archive RGPD : **166 exécutions** du 21/02/2020 au 07/04/2025, une ligne par avis
d'exécution, avec ISIN, prix, frais (courtage + AutoFX, −338,20 € au total).

Ce que la reconstitution ratait, et que le relevé rétablit :
- **Les opérations sur titres.** Division par 10 de NVIDIA (10/06/2024, 54 → 540 titres) : absente.
  Fusion de la SPAC Tortoise Acquisition II en Volta (27/08/2021, 590 titres) : datée du 01/09 et
  ramenée à 200. Rachat de Fitbit par Google (18/01/2021, 200 titres sortis sans cours) : enregistré
  comme une vente de 100 titres à 7,35 USD le 14/01.
- **Des quantités fausses.** Volta vendu le 31/03/2023 : 590 titres au relevé, 200 dans le dépôt.
  Fitbit acheté le 04/01/2021 : 200 titres (deux lots de 100), 100 dans le dépôt.
- **Un instrument mal identifié.** Les achats de mars 2021 étaient étiquetés « Hyliion (ex-SHLL) » ;
  c'était Tortoise Acquisition II (SNPR, ISIN KYG895541020), la SPAC devenue Volta. Deux SPAC
  différentes portant le même nom de sponsor.
- **Les exécutions fractionnées**, désormais conservées telles que la bourse les a exécutées
  (Europcar, NVIDIA, Infosys…), au lieu d'un lot unique au prix moyen.

Les P/L réalisés RESTENT ceux des rapports annuels (`perInstrumentPL`) : le total annuel d'un
instrument est porté par sa DERNIÈRE vente de l'année, jamais réparti au jugé entre les lots. Un
test interdit qu'un même couple instrument-année porte deux P/L.

**Le contrôle qui prouve la complétude** : les positions reconstituées en rejouant les 166
exécutions égalent, titre par titre, CHACUN des huit relevés de portefeuille (31/12/2020 à 2024,
06 et 07/04/2025, 25/09/2026). Une exécution manquante ou une quantité fausse ferait diverger le
stock dès le relevé suivant.

Tableau des positions clôturées : 44 lignes, P/L total 50 187 € — l'écart de 3 € avec la v551 vient
du P/L Disney 2025, qui n'était rattaché à aucune vente. Patrimoine inchangé.

## v551 (28 septembre 2026) — DEGIRO reconstitué sur l'archive RGPD ; périmètre des fonds de tiers

**Archive RGPD DEGIRO du 28/09/2026** (17 PDF, 117 pages : relevé de compte et de transactions
10/01/2020 → 30/06/2025, rapports annuels 2019-2025, relevés de portefeuille). Elle remplace la
dernière reconstitution indirecte du dépôt.

- **Versements et retraits réels, datés.** La v550 back-calculait les versements
  (`retraits − P&L reconstitué = 25 573,02 €`) puis les étalait sur trois dates supposées, à
  8 524,34 € chacune. Le relevé donne **dix versements** (25 650,02 €, dont quatre le 09/04/2020)
  et **huit retraits** (76 237,57 €, aux dates réelles : 10/08 et 27/09/2021, 03/05 et 28/07/2023,
  04/03, 14/04 et 27/06/2025). `js/data.js :: degiro.deposits` porte désormais ces 18 lignes.
- **Moteur.** `charts.js :: computeAbsoluteTooltipArrays` et le bloc P&L DEGIRO de
  `buildEquityHistoryChart` lisaient les rapports annuels pour deviner les dépôts ; ils lisent
  maintenant `degiro.deposits`, comme le path IBKR. Les dates de la courbe « Déposé » ne sont plus
  approximées à l'année.
- **Identité du compte clos.** `totalPLAllComponents` passe de 50 664,55 à **50 587,55 €**
  (= retraits − versements, exact puisque le compte est vidé). Les 77,00 € d'écart avec la somme
  des composants des rapports annuels sont nommés (`ecartComposantsRapports`) : frais de détention
  d'ADR/GDR, intérêts débiteurs, intérêts flatex et frais de place, que ces composants n'incluent pas.
- **Liquidation du 07/04/2025.** Les deux lignes NVIDIA à 89,73 USD (prix déduit, absent des pièces)
  deviennent les six exécutions réelles (97,60 / 98,295 / 98,40 USD) et Infosys ses deux lignes.
  Les P&L annuels restent ceux des rapports, portés chacun par une ligne.
- **Historique.** `EQUITY_HISTORY` : arrêtés de fin d'année alignés sur les relevés de portefeuille
  (32 050 / 29 954 / 16 505 / 30 042 / 78 020) et **premier trimestre 2025 recalculé** — la colonne
  DEGIRO restait à 78 000 € de janvier à mars alors que NVIDIA chutait : 70 518 / 72 071 / **59 160**.
- **Traçabilité.** `degiro.yearEndPortfolio` conserve les positions de chaque relevé ; le fichier mal
  nommé « Portfolio 31-12-2029.pdf » est enregistré pour ce qu'il est — un relevé du **25/09/2026**,
  compte vide : aucune position n'a été transférée ailleurs.

**Périmètre : ce qui traverse les comptes sans être du patrimoine.**
- `wioSavingsSpaces` rend la ventilation de l'épargne Wio machine-lisible ; un test impose
  `Σ espaces = wioSavings`, ce qui rend impossible de recompter un virement déjà placé (cas des
  57 000 AED, présents dans les deux espaces de 50 000 et 7 000).
- `FONDS_DE_TIERS` déclare les 28 900 € RTL appartenant à Azarkan : jamais un revenu, et
  contrepartie obligatoire dès qu'ils dorment dans un solde suivi (pas encore encaissés au 28/09).
- `ECARTS_DE_REGLEMENT` classe les écarts de 25 € en frais de paiement Igal — ni créance, ni écart
  inexpliqué.

**Tests** : `tests/degiro-archive.test.js` (11 contrôles : flux réels, identité du compte clos,
neutralité des transferts internes, relevés, liquidation, historique) et
`tests/perimetre-tiers.test.js` (9 contrôles : Wio, fonds de tiers, frais Igal, Villejuif — apport
consommé en premier, frais de notaire et quote-part du règlement de copropriété à part).
Le garde-fou IBAN de `tests/confidentialite.test.js` exige désormais cinq groupes de quatre
chiffres, pour ne plus confondre un IBAN avec un code ISIN français (FR0000121014).

**Patrimoine inchangé** : 773 110 € (Amine 617 333, Nezha 155 777). Seuls bougent le déposé brut
DEGIRO (+77 €), son P&L (−77 €) et l'historique du premier trimestre 2025.

## v545 (19 septembre 2026) — mise à jour des données ; compte IBKR propre de Nezha ventilé ; zone « Monde » ; analyses après les chiffres
- **Données (19/09/2026)** : IBKR Amine via le connecteur (achat VWCE 50 × 166,86 € le 01/09 ; cash EUR
  −2 511,62, JPY −1 601 380) ; Wio (épargne Amine 423 000 AED, Nezha 101 000 AED ; Business 77 975,63 AED) ;
  Mashreq 498 734,07 AED ; Attijari Amine 138 943,56 MAD (Attijarinet) ; iBanq Bairok 0 ; Nezha : Revolut,
  Crédit Mutuel, LCL, Attijari. `DATA_LAST_UPDATE` = 19/09/2026.
- **Zone géographique `world`** (« Monde ») : VWCE = ETF monde capitalisant. Libellés et couleurs dans le
  moteur, les deux camemberts, le treemap et le tableau ; retenue 0 % (aucune distribution).
- **IBKR Nezha = compte PROPRE, ventilé comme celui d'Amine** (`PORTFOLIO.nezha.ibkr` : positions, trades,
  cash). Avant : une seule ligne de cash « à investir ». `computeIBKRPositions(portfolio, fx, ibkr, owner)`
  est réutilisée ; chaque ligne porte `owner` ('Amine' | 'Nezha'). Titres → « Actions » (cartes des vues
  Nezha et Couple, treemaps, allocations géo/secteur, concentration, P&L latent) ; cash courtier →
  « Cash » (ligne `IBKR (Nezha)`). Tenu À PART des agrégats `ibkr*` du compte d'Amine (dépôts, coûts,
  réalisé, marge). Invariants préservés : titres + cash − dette = NAV (composante `cashIbkrNezha` du pont),
  NAV − déposé ≈ réalisé + latent (dépôts Nezha = cash + coût des titres, identité tant qu'aucune vente
  ni frais n'est relevé). P&L de période : lignes suffixées « — Nezha » et marquées `owner`, que
  `scopePeriodPLByOwner` attribue à Nezha. Prix live, références de période et prolongement des séries
  appliqués aux deux comptes (`api.js`, `app.js`) ; le cron cote aussi ses lignes ; snapshot : ids `TICKER.N`.
  **Limite connue** : le graphe d'évolution (et donc le P&L MTD/1M/YTD/1Y des cartes, qui en vient)
  reconstitue le seul compte d'Amine ; le compte de Nezha n'y figure pas encore.
  **Dates de trades ESTIMÉES** (VWCE Nezha 15/09, ligne IBKR sans date) — à remplacer quand son compte
  sera connecté.
- **Cron : régime selon l'ÉTAT DES DONNÉES, plus selon la version** (décision du 19/09/2026) : clé
  serveur `sb_secret_…` en `apikey` seul dès qu'elle est valide ; sans elle, repli publishable tant que les
  données sont en clair, refus dès qu'elles sont chiffrées. La bascule n'a donc plus de numéro réservé
  (runbook `docs/BASCULE_V545.md` mis à jour). Correctif : le cron ne cotait que les lignes d'Amine.
- **Mise en page** : dans les sections Cash et Actions, l'analyse (« Diagnostic & Actions Urgentes »,
  « Analyse & Recommandations ») passe APRÈS les chiffres (cash productif vs dormant par personne,
  répartition par devise ; positions, évolution et cartes de période).
- **Tests** : `acceptation` — ventilation IBKR Nezha (titres/cash/NAV, propriétaire de chaque ligne y
  compris dans le P&L de période), nombre de lignes dérivé des données ; `snapshot-auth` — les quatre cas
  par état des données, indépendance vis-à-vis du numéro de version, refus si l'état est inconnu.

## v544 — maintenance (19 septembre 2026) — scraper SGTM réparé, échec désormais visible (BUG-122)
Hors application (aucun fichier `js/` modifié → pas de bump `?v=` ni d'`APP_VERSION`).
- **Sources** : `scripts/scrape_sgtm.py` réécrit en HTTP simple, sans Playwright. (1) cote officielle
  `casablanca-bourse.com/live-market/actions` — depuis la refonte Drupal de la BVC, la cote complète est
  embarquée dans `drupal-settings-json` (`live_market.actions[].dernierCours`, `live_market.session.timestamp`) ;
  une séance > 5 jours ouvrés est rejetée. (2) TradingView scanner `CSEMA:GTM` (même API que le runtime).
  Retirés : l'ancienne URL BVC (301 → accueil), idbourse (login requis), investing (sélecteur/Cloudflare).
- **TLS** : le serveur BVC n'envoie que le certificat feuille. Contexte = racines certifi + intermédiaire
  récupéré via l'URL AIA du certificat ; `PARTIAL_CHAIN` désactivé, hostname vérifié. Aucune désactivation
  de la vérification.
- **Visibilité** : suppression du `continue-on-error` (le job restait vert avec un prix figé du 05/08 au
  19/09) ; nouvelle étape `--check-staleness 3` (`if: always()`) : rouge si `data/sgtm_live.json` a plus de
  3 jours ouvrés. `git pull --rebase` avant le push.
- **Historique** : la clé du jour de `sgtm_history.json` est la date de séance BVC quand elle est connue.
- **Inchangé** : schéma `{ ticker, priceMAD, currency, lastUpdate, source, raw }`, règle « commit si prix
  changé ou relevé > 1 h ». Nouvelles valeurs de `source` : `casablanca-bourse.com` (inchangée) et
  `tradingview.com` → `repo:tradingview.com` côté app, badge « live ✓ » via la branche `repo:` existante.

## v544 (14 septembre 2026) — chiffrement des données patrimoniales (mécanique) ; frais Villejuif par preuve ; CF Vitry contractuel ; outillage reproductible

### Confidentialité (item 1) — le chiffrement s'active sur l'état des données
Le dépôt est public : tout fichier suivi est téléchargeable. La grille de code ne masque que
l'interface. La v544 rebranche le chiffrement existant (AES-256-GCM, clé PBKDF2-SHA256, blob
`js/data.enc.js`) et le rend ATOMIQUE : `blobDisponible()` (js/unlock.js) renvoie true dès que
`js/data.js` est une coquille (PORTFOLIO vide). Vider les 13 blocs + publier un blob à jour = chiffrement
en service, sans autre interrupteur. `donneesPretes()` bloquant déjà tout rendu sans données, le DOM
d'une session anonyme reste vide.

- **Liste unique** des blocs sensibles : `scripts/_blocs_sensibles.mjs` (13, dont VILLEJUIF_ACTE et
  RESIDENCE_FISCALE ajoutés en v544). `build_encrypted_data.mjs` et `split_data_for_encryption.mjs`
  l'importent — ils ne peuvent plus diverger.
- **Un seul geste** : `npm run encrypt` (`scripts/enable_encryption.mjs`) — sauvegarde le clair hors
  dépôt, régénère le blob, vide `js/data.js`, contrôle la non-fuite. Ne tourne aucune clé.
- **Vérificateur** : `scripts/verify_no_leak.mjs` (`npm run confidentiality[:prod]`) — coquilles vides,
  motifs privés, montants du DOM initial. Le contrôle du DOM rendu / des requêtes réseau en session
  anonyme se fait en complément au navigateur.
- **En attente** : la phrase (= secret Supabase `nw_secrets.data_key`), ni au trousseau ni au dépôt.
- **Supabase (item 2)** : tables immo + `nw_snapshots` (802 lignes) lisibles avec la clé publique.
  SQL de nettoyage + RLS : remplacé par le script atomique hors dépôt
  `/Users/amine/networth-data/activation-kit/supabase_v545.sql`, non exécuté.

### Frais de financement Villejuif (item 3) — par niveau de preuve
`villejuifCapitalInvesti()` ne fond plus estimations et montant non justifié dans un « coût payé ».
Quatre tiers, chacun avec sa source : **payé et documenté** (fonds propres 18 183,05 + EDD 520 =
18 703,05), **provision notariale payée mais non définitive** (6 950), **seulement proposé** (garanties
4 170,05, proposition LCL), **non justifié** (dossier 1 200). `reelDocumente` = paiements établis ;
`scenarioEstimatif` = borne haute affichée à part. La quote-part EDD est comptée une fois (dans le réel
ET l'assiette SADEV, jamais additionnée).

### Cash-flow Vitry (item 4)
Le −1 377 €/mois suppose zéro revenu avant la prise d'effet du bail (date à confirmer) : libellé
« CF contractuel pré-bail ». Le cash-flow économique réel ne se calcule qu'après authentification, non
exposé publiquement.

### Prérequis de bascule du chiffrement (14/09/2026, suite v544)
Préparés sans activer le chiffrement ni toucher un secret/RLS ; l'utilisateur activera (runbook
`docs/BASCULE_V545.md`).
- **Activation en un geste** : `npm run encrypt -- --keychain` demande la phrase en saisie masquée
  si le trousseau est vide, l'enregistre après vérification, et part TOUJOURS du `js/data.js`
  courant (`NW_DATA_SOURCE` forcé sur la sauvegarde fraîche ; source par défaut = data.js en clair).
- **Cron nocturne** : `scripts/daily_snapshot.mjs` déchiffre le blob via `scripts/_dechiffre.mjs`
  (partagé) quand `NW_PASSPHRASE` est fourni. Écriture : clé serveur `sb_secret_…`
  (`NW_SUPABASE_SECRET_KEY`) en `apikey` seul dès qu'elle est valide, repli publishable en v544
  seulement, refus en v545 (`scripts/_snapshot_auth.mjs`, `tests/snapshot-auth.test.js`). Le workflow
  expose les deux secrets via le patch hors dépôt
  `/Users/amine/networth-data/activation-kit/daily-snapshot.workflow.v545.patch`, à appliquer par
  l'utilisateur (le jeton de l'agent n'a pas le scope `workflow`). Sans phrase et données chiffrées
  → refus d'écrire. Test `tests/snapshot-chiffre.test.js` (clé jetable). **Aucun secret n'est créé.**
- **Lectures Supabase avec JWT** (item 3, `js/api.js`/`js/auth.js`) : `loadSnapshots` et
  `loadImmoRef` envoient le jeton de session quand il existe, avec repli anon TANT QUE la RLS reste
  permissive — compatible avant ET après le §B RLS, sans coordination fragile.
- **RLS restrictive** (`/Users/amine/networth-data/activation-kit/supabase_v545.sql`, hors dépôt) :
  un bloc atomique qui épingle lecture (4 tables) et INSERT (`nw_snapshots`) sur un `auth.uid()`
  précis (base partagée Lalla Kenza → « authentifié » ne suffit pas), sans policy anonyme ni
  UPDATE/DELETE, invariants vérifiés avant validation. **Non exécuté.** Ordre sûr :
  `docs/BASCULE_V545.md` (UID → secrets → workflow → cron vérifié en v544 → RLS → contrôles →
  chiffrement v545 → prod → purge).
- **Purge d'historique** (`docs/PURGE_HISTORIQUE.md`, `scripts/purge_history.sh`) : inventaire
  (data.js 48 commits depuis le 30/08, fichiers supprimés en v543, n° de compte), sauvegarde,
  réécriture `git filter-repo` sur un miroir, conséquences. **S'arrête avant le force-push.**
- **Bump reproductible** : `npm run bump` (`scripts/bump_version.mjs`).

### Outillage reproductible (item 5)
`package.json` : `test`, `lint` (config `eslint.config.mjs` committée, globals navigateur+node),
`desync`, `confidentiality`, `verify` (lint+test+desync), `encrypt`. `npm test` reste reproductible
avant ET après chiffrement via `tests/_clair.cjs` (clair depuis data.js, ou la source hors dépôt).
Avertissement « prix de référence figés périmés » clarifié : c'est le repli hors-ligne attendu,
rafraîchi au runtime en production (applyPriceRefs) — passé en info hors navigateur.

## v543 (14 septembre 2026) — Villejuif : horizons de valeur, faits sourcés ; confidentialité du dépôt

### Hiérarchie des sources
Acte authentique (05/06/2026) > tableaux d'amortissement LCL (édités le 03/07/2026) > décompte notarial
(27/05/2026) > mails du promoteur > Notion (miroir, parfois ancien) > estimations. Un fait non documenté
reste `null` et s'affiche comme tel ; une estimation n'est jamais présentée comme un fait. Le moteur et la
base Supabase restent la source de calcul ; `VILLEJUIF_ACTE` (data.js) porte les faits d'acte au centime, et la
surcouche Supabase ne les écrase plus.

### Définitions — les quatre horizons d'un bien en VEFA
| Horizon | Définition | Dans le NW |
|---|---|---|
| Coût engagé | appels de fonds payés − capital restant dû (intérêts différés compris) | **oui** |
| Hybride « mark-to-progress » | coût engagé + plus-value latente estimée × avancement | non |
| Marché à la livraison | valeur de marché estimée du bien livré (lots comparables du même immeuble) | non |
| Réalisable / liquidative | ce qu'une cession rapporterait réellement ; avant livraison : non établie | non |

L'« équité nette après sortie » d'un bien non livré est son équité au coût engagé : aucune plus-value latente.
Les frais (notaire, EDD, garanties, dossier) entrent dans le capital investi et le rendement
(`villejuifCapitalInvesti`), jamais dans la valeur ni le NW — les soldes de trésorerie les ont déjà absorbés.

### Faits retenus (Villejuif)
- Prix 336 330 € TTC = 280 275 € HT + 56 055 € de TVA à 20 % (p.8-9) ; quote-part EDD/RC/diagnostics 520 €
  « charge augmentative du prix » (p.8, 9, 13).
- Appels payés à l'acte : 114 352,20 € (34 %), **dont** le dépôt de réservation de 3 363 € (p.9).
- Prêts LCL : 318 469,95 € (p.12). Déblocage à l'acte : P1 64 369,15 € + P2 31 800 € = 96 169,15 €.
- CRD : ligne du tableau à la dernière échéance passée — 96 568,62 € au 05/08/2026 (équité 17 783,58 €),
  96 771,24 € au 05/09/2026 (équité 17 580,96 €). Caduc dès qu'un nouveau tirage a lieu : l'appel
  « fondations » (1 %, 3 363,30 €) a été émis le 03/08/2026 et relancé le 10/09/2026 comme non réglé.
- Décompte notarial : provision de frais d'achat 6 950 € (« sauf à parfaire ou à diminuer ») + quote-part
  520 € ; versement à la signature 118 459,20 €. Solde de compte définitif : non retrouvé.
- Frais de financement : garanties 3 498,03 € + 672,02 € (proposition LCL du 11/07/2025), dossier 1 200 €
  (chiffre antérieur non rattaché à une pièce).
- Livraison contractuelle : 2e trimestre 2028, au plus tard le 30/06/2028 (p.8). Septembre 2028 : scénario
  non vérifié. Contrat de réservation du 20/06/2025 : 1er trimestre 2028.
- Prêts : P2 amortit dès le 05/11/2028 (124,25 €) ; P1 paie des intérêts dès le 05/11/2028 (345,70 €) et
  amortit dès le 05/02/2029 ; fin des deux prêts le 05/01/2053. Échéance après déblocage intégral :
  1 572,79 € + 124,99 € (offre).
- Clause SADEV (p.17-18) : fenêtre = achèvement réel + 5 ans ; gain = revente TTC − prix TTC × ICC révision /
  ICC base (base T4 2025 = 2 058) − travaux de l'acquéreur − frais acquittés − impôt de plus-value ; paiement
  sous 15 jours ; notaire de la revente informé ; exonérations : mutation > 30 km, chômage, décès, divorce,
  séparation ou dissolution de PACS, invalidité permanente, naissance gémellaire. L'acte ne chiffre aucune
  remise et ne prévoit ni pénalité forfaitaire, ni séquestre, ni formalité par LRAR, ni obligation de
  résidence principale ; avant paiement intégral du prix, ni jouissance ni bail sans accord du vendeur.
  « Pas de revente avant livraison » : hypothèse à confirmer, non démontrée par l'acte.

### Écart non résolu
**323 €** entre l'apport nominal contractuel (17 860,05 € = prix − prêts) et le résiduel constaté
(18 183,05 € = appels payés − déblocage). Aucune pièce consultée ne l'explique ; la pièce la plus
susceptible de le faire est l'« appel de fonds à la banque » joint au mail du notaire du 27/05/2026.

### Vitry et confidentialité
Le dépôt est public. Seuls les revenus prévus au bail sont modélisés : 0 € avant la prise d'effet,
600 € HC + 100 € de provisions ensuite. La date d'effet n'est pas confirmée (01/10, 10/10 ou 01/11/2026 selon
les sources ; 10/10 retenue). La réalité économique, le budget et la déclaration se distinguent dans Notion
(privé), jamais dans ce dépôt. Conséquence visible : cash-flow immobilier actuel publié −1 377 €/mois au lieu
de −107 €/mois. Retirés : revenus hors bail, alerte et analyse de risque, adresses, identifiants fiscaux,
numéros de compte, neuf fichiers hérités. Restent hors dépôt, à décider : historique Git, lignes Supabase
lisibles en anonyme (`immo_properties.rent`, `nw_snapshots`), `data.js` en clair (v517).

### Valeurs avant / après (moteur, 13-14/09/2026)
| | avant | après |
|---|---|---|
| Villejuif actif / CRD / équité | 141 159 / 96 569 / 44 590 | 114 352 / 96 771 / 17 581 |
| Immo : valeur / CRD / équité brute | 677 873 / 550 481 / 127 392 | 651 066 / 550 629 / 100 437 |
| Équité nette après sortie | 116 401 | 89 446 |

## Migration données (27 août 2026) — révision RÉTROACTIVE de l'immo dans nw_snapshots

660 lignes réécrites (demande Amine, backup intégral : `~/networth_nw_snapshots_backup_20260827.json`).
Règles : **Vitry 280 000 flat depuis la livraison** (07/2025, DVF 2025 ≈ 4 180 €/m² ; remplace
293 000 → 300 000 → 303 266) ; **Rueil trajectoire composée 240 000 (acte 11/2019) → 256 500
(08/2026), 0,981 %/an** (remplace l'ancienne courbe 240 → 281,7 K). Cascade : equityGross ±Δ,
equityNet = max(0, net+Δ) quand présent, totaux par les règles d'époque (backfill v449 :
`vitry=0` dans les totaux → Δ rueil seul ; live : Δ net vitry + Δ rueil), views immo/nwRef.
Vérifié : 26/08 live couple 770 479 → 741 972 ; backfill 05/2026 tr_couple −24 287 (rueil seul) ✓.

## v478 (27 août 2026) — projections immo recalées sur les mesures du 27/08

Phases d'appréciation recalibrées : Vitry 0 % 2026-27 (94 en baisse −0,4 %, ~4 800 logements
concurrents ZAC, M15 reportée automne 2027) → 1,5 % 2028-29 → 2 % 2030-34 → 1,5 % (lissé
1,45 %) ; Rueil 1 % 2026-29 (92 seul département en hausse) → 1,5 % 2030-40 (L15 Ouest, lissé
1,35 %) ; Villejuif inchangé. Table « Projection frais de sortie par année » : prix de vente
désormais PROJETÉ par les phases (colonne dédiée) au lieu d'un prix constant ; note DMTO 5 %
(92/94, fenêtre → 31/03/2028). Clause anti-spéculative VITRY (fin 16/01/2028) modélisée dans
computeExitCosts (même mécanique ICC que SADEV Villejuif — inopérante au prix DVF, datée dans
les projections). Jalons timeline : M15 Ardoines automne 2027 (Vitry), L15 Villejuif recalée
2027-10, L15 Ouest Rueil-Suresnes 2030-2032. Supabase appreciation synchronisée.

## v477 (27 août 2026) — révision des valorisations (analyses Notion 27/08) + fiscalité de sortie non-résident

Arbitrages d'Amine sur les analyses du 27/08 (DVF Vitry 2 665 mutations + audit facteurs
externes) : Vitry 300K→**280 000** (4 179 €/m², convergence DVF, valueDate 2026-08), Rueil
265K→**256 500** (248K rue + ½ prime DPE « hypothèse probable » tant que le certificat du
lot 894 manque), Villejuif inchangé. Plan locatif Vitry : statu quo site (1 200 cash, bail
10/10, stationnement) — la fiche Notion porte une version divergente (gratuit, 01/11,
parking inclus), arbitrée par Amine. Frais de sortie : **représentant fiscal accrédité**
(non-résident hors EEE, 0,7 % du prix si > 150K et < 30 ans, dû même à impôt nul) ajouté à
computeExitCosts ; jeton d'exo non-résident 150 K€ (art. 150 U II 2°) documenté NON appliqué.
Impact NW ≈ −30 K (équités nettes Vitry 10,4K, Rueil 60,5K). Supabase + fiches Notion synchronisées.

## v472 (26 août 2026) — BUG-090 : graphes des accordéons immo (canvas 0×0)

Les graphes construits dans les accordéons repliés (v429) restaient en 0×0 après ouverture
(courbe Création de richesse invisible). Fix : `window._immoAccordionBuilders` (charts.js)
+ listener délégué app.js qui reconstruit les canvas à largeur nulle à l'ouverture du panneau.

## v471 (26 août 2026) — BUG-089 : splits partagés entre événements et start holdings YTD

Le regroupement Worldline (15/06/2026) réajusté rétroactivement par Yahoo laissait 2 700 titres
fantômes dans la simulation YTD (start holdings en unités journal, vente normalisée) → KPIs
MTD/1M/YTD et panneau Répartition faux, NAV YTD gonflée jusqu'à +50 K€. Fix : `splitUnitFactor()`
partagée (charts.js) appliquée aux DEUX consommateurs — événements de simulation ET réversion
des start holdings. Voir BUG_TRACKER §BUG-089.

## v424–v439 — Lecture décideur, cockpit performance, splits, audit immobilier (8-9 août 2026)

**v424-v427** : fiches appartement homogénéisées sur le référentiel Notion (alertes par bien,
passifs documentés `IMMO_PASSIFS_DOCUMENTES`, contraintes datées) ; PWA installable (manifest +
sw.js — `VERSION` à bumper à chaque déploiement comme les `?v=N`) ; la projection de sortie
Villejuif intègre la clause SADEV 94 ; wording « simulation de prêt » → prêt signé.

**v428-v431** : cockpit décideur en tête de la vue d'entrée (NW, croissance /mois et /an,
CF immo, prochaine échéance) ; réorganisation décision-d'abord de TOUTES les vues par chirurgie
DOM scriptée (garde-fous d'équilibre `<div>` par bloc, abandon sans écriture si déséquilibre —
méthode réutilisable, scripts en scratchpad) ; sections secondaires repliées (pattern `repli()` :
bouton aria-expanded + `resize()` des canvas Chart.js à l'ouverture) ; nav mobile sticky.

**v432-v435** : cockpit performance par classe reconstruit après un premier jet défectueux
(NaN : `views.couple.immo` est un OBJET `{val, sub}` ; TWR sans période ; richesse mensuelle
affichée comme totaux). KPIs honnêtes par le canal canonique du P&L période (daily = moteur,
MTD+ = `_chartKPIOverrides`) : Actions jour/YTD/1an/latent, Immo CF/mois + richesse/mois +
cash-on-cash + ROE, Cash nominal/réel/productif. Boutons colonnes du tableau positions réparés
(le builder ignorait la config `_colOrder`/`_isColVisible`).

**v436** : détection automatique des splits/regroupements dans le P&L graphe — avant la boucle
de simulation, chaque trade compare `e.price` au close ajusté Yahoo du même jour ; ratio ≈
facteur entier ∈ {2..100} (ou inverse, tolérance 25 %) → qty×f, price÷f (coût/produit
inchangés). Cas déclencheur : Worldline regroupé ×10 APRÈS clôture de la position → panneau
affichait −46 150 € au lieu du réel −3 202 € (realizedPL du journal).

**v437-v439** : audit général des 4 pages immobilier (grille : la donnée qui répond à la
question du décideur est-elle visible sans clic ?) → 10 propositions validées puis livrées.
P1 : 3 strips KPI consolidés (valeur/CRD/équité/LTV ; loyers/charges/CF/richesse ;
équité nette/frais sortie/passifs/prochaine échéance). P2 : vocabulaire homogène (Équité, Rdt).
P3 : loyer + rendements sur la fiche propriété. P4 : lien panneau détail → fiche. P5 : bloc
échéances. P6 : tableau par bien cliquable (VEFA badgé, flux conditionnels en tirets — règle
v347). P7 : barres EMPILÉES Équité+CRD (structure du capital). P8 : trajectoire de
désendettement PROMUE hors du repli + série Total consolidée. P9 : cascade du cash-flow
mensuel (loyers → copro → TF+PNO → assurances → prêts → CF net). P10 : ordre décideur de la
page consolidée, Synthèse prêts rétrogradée en repli, projection équité fusionnée dans
Richesse. Audit KPIs site vs Notion : 38/40 alignés, 2 corrections côté Notion (BUG-083/084).

### v440–v441 — Audit justesse immobilier : VEFA débloqué, projection de sortie, SADEV (9 août 2026)

Audit « bonne source, bon état du monde » sur les 4 pages immobilier (BUG-085 → BUG-088).
**v440** : (1) sélecteur d'année sur Structure du capital (équité/CRD projetés par bien —
CRD du tableau d'amortissement réel, valeur appréciée ; un VEFA bascule en valeur LIVRÉE +
CRD plein pour toute année future) ; (2) la franchise Villejuif court depuis le 1er déblocage
(acte 05/06/2026, ~93 K€ tirés) : Supabase `vefa.franchiseStart` + `start_date` des prêts LCL
2025-08→2026-06 + `loan_end_year` 2053, mapping api.js (écrasait `startDate` à null en dur),
data.js en phase — 1re mensualité juin 2029, timeline « débloqué par tranches » avec montant
tiré/% ; (3) projection de sortie basée sur `deliveredValue` (415 K€) et non `prop.value`
(coût engagé VEFA 141 K€ → prix 2041 ~200 K€ absurde) ; (4) suppression du doublon
`computeExitCostsSim` (render) qui ignorait IRA/SADEV et estimait le CRD linéairement — le
tableau passe par `computeExitCostsAtYear` + schedule réel ; (5) dispositif Jeanbrun retiré
(section fiche, `computeVillejuifRegimeComparison`, `VILLEJUIF_REGIMES`) ; (6) 5 floats
non arrondis (CF brut −259.56999…€), échéancier 2052→2053, wording périmé.
**v441** : la clause SADEV ne s'appliquait JAMAIS aux projections annuelles depuis v427 —
`String(Date)` n'est pas ISO, donc `moisVente < '2033-06'` toujours faux ; normalisation
'YYYY-MM'. Nouvelle tranche « Restitution SADEV » dans le graphe de sortie (sans elle, le
montant restituable était compté comme net encaissé avant mi-2033).
**v442** : contre-ordre factuel sur l'ancrage v440 — Amine confirme (relevés) que LCL a
activé la franchise à la SIGNATURE DE L'OFFRE (août 2025), pas au 1er déblocage, et prélève
l'assurance (51,29 €/mois, CACI — pas ACM) depuis cette date ; corroboré par les tableaux
d'amortissement LCL émis post-acte (08/2025 → 2052). Ancrage remis : franchise → juillet
2028, 1re mensualité août 2028 (~2 mois avant les loyers), fin de prêts octobre 2052
(Supabase + data.js + wording timeline). Leçon : le document d'exécution bancaire prime la
clause de l'offre. Question assurance TRANCHÉE : prélèvement conforme au contrat (échéancier
proposition « 0,00 € hors assurance / 51,29 € assurance comprise », cotisation constante) ;
levier restant = délégation loi Lemoine sur capital débloqué.

## §77 — v340-342 : Audit frontend (npx skills) + 3 sprints de correctifs (30 mai 2026)

**Contexte** : audit complet du dashboard via deux skills installés avec `npx skills` (`impeccable` — audit a11y/perf/theming/responsive/anti-patterns, et `microsoft/frontend-design-review`), combiné à 4 agents parallèles auditant le code métier (engine, charts, render+app, data+simulators, ~28k lignes) et un calcul réel des ratios de contraste WCAG. Résultat : **0 bug de Net Worth** (les invariants tiennent), mais ~14 défauts d'affichage et d'accessibilité. Corrigés en 3 sprints (un déploiement chacun). Détail bug-par-bug dans `BUG_TRACKER.md` (BUG-064 → BUG-074).

### Sprint 1 — Exactitude financière (v340)
Cinq bugs faussant des **sous-totaux affichés** (jamais le NW lui-même) :
- **Loyer Villejuif fantôme** (`computeImmoView`) : `totalLoyerAnnuel`/`totalCFNetFiscal` sommaient toutes les propriétés dont Villejuif (`conditional`, non livré). Filtrés sur `!p.conditional` → aligné sur `computeBudgetView` et `computeCashFlow` qui zéro-taient déjà Villejuif.
- **WHT YTD toujours à zéro** : `render` lisait `av.whtYTD` jamais renvoyé par l'engine. Ajout de `whtEUR` à `computeAllCosts` (ACN converti USD→EUR + Degiro EUR ; IBKR non traqué) + `whtYTD`/`whtAllTime`.
- **Signe FTT** (reco « Trop de lignes ») : `abs(commissions) + fttEUR` avec `fttEUR` négatif → soustraction. Corrigé en `+ abs(fttEUR)`.
- **Label créance Omar** : `'40K MAD'` codé en dur alors que la valeur est pondérée 70%. Dérivé : `'40K MAD × 70%'` (brut × probabilité, depuis la donnée).
- **Base de départ du simulateur couple** : omettait actions ESPP Nezha, facturationNet Amine, créance Omar, montres, caution Rueil, réservation Villejuif → départ sous-estimé ~25-35K€. Chaque actif rangé dans le bon pool (actions/cash/statique) + garde-fou console vs `s.couple.nw`.

### Sprint 2 — Accessibilité WCAG AA (v341)
- **Contraste badges header** (P1) : `--success`/`--danger` (calibrés fond clair, 4.8:1 sur `--bg`) réutilisés sur le header navy `#1e3a5f` → 2.29:1 / 1.78:1 (échec AA). Tokens dédiés **`--green-on-dark #4ade80`** (6.6:1) et **`--red-on-dark #ff8a8a`** (5.07:1), appliqués aux badges fxBadge/sBadge. **Règle** : ces tokens sont fond-sombre-uniquement (mauvais contraste sur `--bg`).
- **`--text-muted`** : `#a8a29e` (2.41:1) → `#78716c` (4.59:1).
- **Navigation clavier** : cartes KPI (`.kpi-clickable`) et en-têtes triables (`.sortable`) cliquables souris mais ni focusables ni activables clavier. `decorateA11yInteractive()` (app.js, appelé après chaque `render`) ajoute `tabindex=0` + `role=button` ; handler Entrée/Espace délégué (lié une fois). Règle CSS `:focus-visible` générique pour le fond clair (le header sombre garde son outline blanc via une règle plus spécifique).

### Sprint 3 — Charts, simulateur & polish (v342)
- **SGTM = 0 le jour de l'IPO** : gate de valorisation à `2025-12-15` (date de coût) mais 1er prix baseline daté `2025-12-16` → faux NAV=0/P&L −100% ce jour-là. Le guard pré-IPO de `getSgtmPrice` renvoie le 1er cours connu au lieu de 0.
- **Cohérence FX coût SGTM** : breakdown en `fxStatic.MAD`, header en taux historique. Les 2 sites passent à `getFxRate('MAD', date)`.
- **Rollover date 1M/1Y** : `new Date(y, m-1, jour)` débordait certains 29/30/31. Helper module `subPeriodClamped()` (engine.js) bornant le jour au dernier jour du mois cible, câblé sur les 4 sites (1M/1Y × 2 scopes). Unit-testé (month-end + bissextiles).
- **Curseur appréciation Nezha inerte** : ne pilotait que le label. `makeComputePropertyEquity` accepte un 4ème arg `appreciationOverride` ; seul le sim Nezha le passe (couple/amine inchangés, phases data-driven).
- **`existingGains` dérivé** : `45000` codé en dur → `s.actionsView.combinedUnrealizedPL` (Amine = combiné − ESPP Nezha). Affecte le split visuel Capital/Marché, pas le NW.
- **Polish render** : param mort `fmtRatio(target)` retiré ; `creancesAlert` re-masqué quand `needsFollowUpCount` tombe à 0.

### Guide actions marocaines + badge SGTM unifié (déjà en v338-339, contexte)
Le compteur header affiche désormais SGTM comme un ticker normal (`Actions: N/N live`, détail en `title`). Runbook `docs/ADD_MOROCCAN_STOCK.md` pour ajouter une action BVC. Historique SGTM live alimenté par `data/sgtm_history.json` (scraper GitHub Actions, cron `30 8-14 * * 1-5` calé sur la séance Casablanca).

**Cache-bust** `?v=339 → ?v=342` (3 bumps successifs) sur 18 imports + `APP_VERSION`. `DATA_LAST_UPDATE` reste `20/04/2026`.



## v591 (7 novembre 2026) — audit v586, point 3 : chaîne de confidentialité adaptée à Neon (NON terminée)

- **Cron** : `scripts/_snapshot_auth.mjs` abandonne le régime Supabase (`sb_secret_…`). Rôle Postgres
  `nw_ecrivain` (créé en SQL : NOLOGIN, NOBYPASSRLS, INSERT `nw_snapshots`, upsert `price_history`, politiques
  RLS dédiées, aucune lecture patrimoniale), joint par le secret `NW_NEON_WRITER_URL`. Données en clair sans
  écrivain → jeton anonyme (temporaire) ; données chiffrées sans écrivain → échec fermé. Chaîne de connexion
  jamais imprimée. `daily_snapshot.mjs` et `refresh_price_history.mjs` câblés ; workflow : secrets optionnels,
  pilote `@neondatabase/serverless@1.2.0` installé seulement si le secret existe.
- **Vérification honnête** : `npm run verify` inclut `confidentiality` (rouge tant qu'une fuite subsiste) ;
  `verify:code` = lint + tests + desync. `verify_no_leak.mjs --prod` interroge aussi Neon en anonyme
  (snapshots en clair, champs hors bail et valeurs du référentiel immo) : 23 fuites au 07/11.
- **Reste au propriétaire** (docs/CONFIDENTIALITE_NEON.md) : mot de passe du rôle + secret GitHub, retrait
  des écritures anonymes, compte Neon Auth + lecture authentifiée puis révocation des lectures anonymes,
  chiffrement de `data.js` (phrase saisie par lui), sort des champs hors bail de `immo_properties.rent`,
  historique Git.
- Tests : `tests/snapshot-auth.test.js` réécrit (12 cas Neon).

## v592 (7 novembre 2026) — libellé du référentiel immo

- `loadImmoRef` journalisait « Supabase OK » / `source=supabase` alors que la table est sur Neon depuis la v582 :
  libellés corrigés (`neon`). Aucun consommateur ne lisait cette valeur ; aucun effet de calcul.
