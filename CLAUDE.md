# Dashboard Patrimonial — Networth

## Project overview
Static GitHub Pages app (zero backend) that computes and displays the net worth of couple Amine & Nezha.
- **URL**: https://lallakenza.github.io/networth/
- **Repo**: `lallakenza/networth` on GitHub Pages (main branch auto-deploys)
- **Current version**: v622 (30 novembre 2026)

## Architecture

```
index.html              ← Structure HTML + CSS (single page, section-based navigation)
  └─ js/app.js          ← Orchestrator (imports, init, event handlers)
       ├─ js/data.js         ← Raw data (positions, trades, deposits, FX, config)
       ├─ js/engine.js       ← Pure computation (NAV, P/L, costs, immo sims, créances, budget)
       ├─ js/render.js       ← DOM write-only (formatting, tables, insights, KPI cards, treemaps)
       ├─ js/charts.js       ← Chart.js (NAV evolution, allocations, CF projection, breakdown)
       ├─ js/simulators.js   ← 20-year wealth projection simulators
       ├─ js/api.js          ← Yahoo Finance API (live FX, stock prices, historical)
       └─ js/price_snapshot.js ← Static price fallback when API is down
```

Read `ARCHITECTURE.md` for full documentation (pipeline, state flow, version history, and audit changelog).
Read `BUG_TRACKER.md` for all known bugs, root causes, fixes, and regression test checklists.

## Key principles

1. **Strict separation**: `data` → `engine` → `render`. No module goes upstream.
2. **Zero hardcoded values**: All costs (commissions, FTT, interest, dividends) computed dynamically from raw data in `data.js`.
3. **Multi-currency native**: EUR, USD, JPY, AED, MAD. Every amount stored in native currency. Conversion via `toEUR(amount, currency, fx)` in `engine.js`.
4. **Cache-busting**: Every import uses `?v=N`. **ALWAYS bump version on ALL imports in `app.js` AND `index.html`** when deploying.
5. **Fallback static**: If Yahoo API is unavailable, static prices in `data.js` / `price_snapshot.js` are used.

## Critical data flows

### Rueil LMNP (v606)
- `IMMO_CONSTANTS.lmnp.rueil` separates confirmed ELM/JD2M 2025 figures from projection assumptions. Land €43,500 is not depreciated; building €246,500 and furniture €6,185 use six component lives (full-year total €9,888.67).
- `computeProjectionLmnpRueil` tracks annual depreciation, deductible amounts, 39 C carry and ten-year deficit cohorts. Loan principal affects cash only. No permanent zero-tax shortcut; Villejuif without a plan has unknown tax, not zero.
- Current rent remains €1,300 HC + €150 provisions. Future indexation, inflation, CFE, quoted accounting fees, PNO and IR 20% are labeled assumptions. Future LMNP maintenance is a conditional isolated Rueil scenario: household LMP needs both legal conditions and verified income/residency.
- Furnished-income PS is 18.6% from income 2025; bare rental and private capital gains remain 17.2%. `normaliserFiscaliteImmo` prevents stale Neon fiscal data from overriding the dated statutory rate.
- Current Rueil exit costs use only approximately €1,882 of documented 2025 building depreciation deducted (liasse rounded fiscal net value). Future exits use projected admitted building deductions, excluding furniture. Accounting entry €290,000 never replaces the deed price or market value.
- `cfProjection`, property LMNP panels and the NW projection share this engine. The budget chart is before tax; Rueil's NW cash-flow includes scenario tax and estimated fees. PLF 2027 proposals are not applied as enacted law.
- v607 propagation audit: `fluxLmnpMensuel` feeds Couple/Nezha simulators and `projectNW`. Accumulate cash **per property before adding by owner**: Villejuif must never overwrite Rueil. The final point of a simulator must not add a thirteenth contribution to a twelve-month horizon.
- Rueil `cfNetFiscal` and `yieldNetFiscal` now use the complete annual scenario (about €44.39/month in 2026); current `cf` stays €126/month before estimated accounting/CFE/TF adjustments. Budget and structural surplus retain their current scope and display a separate LMNP scenario reconciliation; declared savings stay unchanged.
- `projectionSortieRueil` supplies property tables, three exit/equity charts, simulators and the main NW projection. Current date uses documented exit costs; future price/debt/admitted building deductions share one date, with a linear within-year proration assumption. Never use the old 2%-of-80%-since-purchase shortcut for Rueil.
- `tests/lmnp-propagation.test.js` exercises actual chart/simulator producers. A €1,200/year additional-tax shock must reduce Nezha/Couple monthly cash by €100, leave Amine unchanged, and be independent of property order. Confirmed accounting entries are not current cash balances or market values.
- v608: `nezhaProjectionTable` renders the actual Nezha simulator series via `renderNezhaProjectionTable`, including all its cash/assets and the LMNP flows. Never rebuild it by multiplying current wealth creation or CF by a number of months. Slider changes must refresh the table and graph together; their current and final totals must match.
- v609: simulator input listeners consume `_simLastState`, refreshed by `initSimulators`, rather than capturing the initial load state. Live price/FX/reference updates must not be discarded when a user moves a slider; regression tested after a simulated balance update.
- v610: Plan sensitivity cells use `projectNW`, including LMNP cash and exit costs. The central cell and its NW objective must match at the same return/contribution inputs; Plan defaults to the main graph's nominal p50 return. Objectif overrides for return/contribution are honored; never compound the entire net worth as if it were an equity portfolio.

### Net Worth calculation (engine.js `compute()`)
```
amineNW = amineTotalAssets + amineTva + amineFacturationNet
nezhaNW = nezhaTotalAssets
coupleNW = amineNW + nezhaNW
```
Where:
- `amineTotalAssets` = IBKR + ESPP + cash (UAE + EUR + Morocco) + SGTM + Vitry equity + vehicles + `amineRecvPro` + `amineRecvPersonal`
- `amineRecvPro/Personal` = from `portfolio.amine.creances.items` only (excludes recouvré)
- `amineFacturationNet` = from localStorage bridge OR `portfolio.amine.facturation` fallback. Nets Augustin (+181,609 MAD) and Benoit (-196,915 MAD)
- `amineTva` = negative (tax liability)

### Créances view (engine.js `computeCreancesView()`)
- **DISPLAY-ONLY** — does NOT feed back into NW calculation
- Splits items into: `activeItems` (en cours), `recoveredItems` (recouvré), `dettes` (TVA + facturation negatives)
- Facturation receivables (positive amounts like Augustin) are injected into `activeItems` for display
- KPIs computed AFTER injection so totals include facturation items

### Encaissements Vitry — instruction propriétaire du 11/11/2026
- À sa demande explicite, `encaissements` porte le total réellement perçu et sa ventilation, même hors ancien bail. Cette instruction remplace la restriction v543 sur ces seuls montants ; aucune autorisation supplémentaire sur les adresses ou identifiants.
- Flux depuis le 01/10/2026 ; historique antérieur non daté, aucun solde de cash inventé ni ajout au NW. Le nouveau contrat et sa ventilation HC/provisions restent à obtenir.
- La demande d'exonération de la part en cash est consignée « règle non vérifiée », sans l'appliquer. L'estimation inclut tout le loyer hors provision historique à confirmer ; l'ancien prévisionnel fiscal 2026 est suspendu faute d'historique.
- L'overlay Neon conserve ces informations locales ; ne pas rétablir les seuls anciens montants du bail dans les recettes ou la simulation fiscale.

### Cash non productif net (v593)
- `cashView.nonProductif` = cash bancaire sous l'inflation + créances restantes pondérées − dettes restant à payer. Ventilation `byOwner.Amine/Nezha`, détail signé dans `lignes`.
- Inclut les positions brutes du contrat 2048, TVA pondérée et caution locataire à restituer. Un paiement partiel réduit le reste dû ; frais retenus et créances recouvrées ne recréent pas d'actif.
- Indicateur d'analyse uniquement : aucun ajout au NW, aux soldes bancaires, au fonds d'urgence ou au cash immédiatement mobilisable. Les prêts immobiliers et la marge restent dans leurs catégories ; les cartes/découverts déjà inclus dans les soldes ne sont pas redéduits. Le net peut être négatif.

### Base de données Neon (v582)
- Projet Neon `curly-cherry-82481284` (Frankfurt, branche `production`), dédié à networth : `nw_snapshots`, `price_history`, `immo_*`. Avant la v582 : projet Supabase partagé avec Lalla Kenza.
- Accès : Data API compatible PostgREST, avec un jeton anonyme demandé à `<authUrl>/token/anonymous` (sans compte ni secret, 1 h). URL dans `SERVER_STORE` (`js/api.js`) et `scripts/daily_snapshot.mjs`.
- Droits du rôle `anonymous` : lecture de tout, INSERT `nw_snapshots`, INSERT/UPDATE `price_history`. Aucun droit pour `authenticated`. Écriture immo : SQL admin uniquement.
- Le cron quotidien alimente seul l'historique : la capture navigateur est coupée. La connexion (`js/auth.js`) et `nw_secrets` restent sur Supabase, hors de la v582 ; ils ne servent qu'au déverrouillage du blob chiffré, inactif tant que `js/data.js` est en clair.

### Référentiel immo (v402, table Neon depuis la v582)
- Tables `immo_properties` (valeurs, loyers, charges, VEFA, fiscal, appréciation) + `immo_loans`
  (6 prêts, paliers `periods` JSONB) + `immo_crd_obs` (observations datées). RLS : anon SELECT
  uniquement, écriture via Management API (admin).
- `api.js :: loadImmoRef()` (fetch + cache localStorage `nw_immo_ref_v1`) puis
  `applyImmoRef(ref)` : OVERLAY qui mute les read-paths (`PORTFOLIO.*.immo.*`,
  `IMMO_CONSTANTS.{charges,loans,fiscalite,prets,properties[].appreciation*,villejuifStartMonth}`,
  `cautionRueil`) AVANT recompute. Échec fetch ⇒ data.js intégral (zéro régression).
- `IMMO_CONSTANTS.loans.vitryLoans[0]` DOIT rester Action Logement (l'engine lit `[0]`).
- HORS base (privacy/stabilité) : adresses & lots, EXIT_COSTS, VITRY_CONSTRAINTS,
  VILLEJUIF_REGIMES, IMMO_PRESETS, IMMO_MAROC_FEES.
- Éditer une valeur : SQL admin sur Neon puis hard-refresh ; garder data.js en phase
  (c'est le fallback ET la source du test d'équivalence).

### Facturation localStorage bridge
- Same origin: `lallakenza.github.io` → facturation site writes `localStorage.facturation_positions`
- Schema: `{ augustin: { mad }, benoit: { dh }, combined: { mad }, updatedAt }`
- Falls back to `portfolio.amine.facturation` in `data.js` if localStorage is empty

### Views system (3 views: couple, amine, nezha)
- Each view has: `stocks`, `cash`, `immo`, `other` KPI cards
- **Treemap invariant**: `stocks + cash + immo + other = nwRef` for each view
- `views.couple.other` includes: vehicles + créances pro/perso + facturationNet + TVA + nezha receivables + villejuif reservation - cautionRueil
- `views.amine.other` includes: vehicles + créances pro/perso + facturationNet + TVA
- `views.nezha.other` includes: nezha receivables + villejuif reservation - cautionRueil

### Chart system (charts.js)
- Actions treemap (v611): three persistent grouping modes, geography / asset type / geography → type. `regrouperTreemapActions` changes presentation only and preserves all positive positions, including <€100, plus owner filtering. IBIT/ETHA are Crypto exposure (not counted twice as ETF); crypto and diversified World ETF exposures use Monde in geographical grouping. `_state` supplies fresh data to grouping button handlers.
- Combined treemap subgroups use a unique zone + type key (`assetTypeGroup`), with a short type-only caption. Shared labels such as Actions must never merge child positions across different geographic parents.
- 3 levels of data coexist: (1) raw series (couple-level), (2) owner-filtered series (render loop lines ~2143-2154), (3) metadata like `startValue` stays couple-level
- **Every consumer** (tooltip, header, click panel) must apply owner filter consistently
- Tooltip computes per-owner `startV` from filtered NAV arrays at `startIdx`
- Chart breakdown uses `window._simSnapshots` for per-position P&L decomposition

### Moroccan stocks live pipeline (v330+, generalized in v331)
Yahoo Finance ne couvre AUCUNE action de la Bourse de Casablanca (BVC). Pour rendre une action marocaine "live" (SGTM aujourd'hui, CSR/LHM/IAM/ATW/BCP/CIH/TQM/MNG/WAA dans le futur), on utilise un pipeline dédié via GitHub Actions :

```
.github/workflows/<ticker>-scrape.yml  ← cron '30 8-14 * * 1-5' (hourly, séance BVC, Mon-Fri)
         │
         ▼
scripts/scrape_<ticker>.py             ← HTTP simple (urllib + certifi, chaîne TLS complétée par AIA)
  ├─ casablanca-bourse.com/live-market/actions  (officiel, JSON Drupal embarqué `dernierCours`)
  └─ scanner.tradingview.com CSEMA:<code BVC>   (relais ; SGTM = GTM)
         │
         ▼ (commit only if price changed OR snapshot > 1h ; toutes sources KO = job ROUGE,
         ▼  + étape --check-staleness 3 : rouge si JSON > 3 jours ouvrés)
data/<ticker>_live.json                ← { ticker, priceMAD, currency, lastUpdate, source, raw }
         │
         ▼ auto-deploy GitHub Pages (~60s)
js/api.js :: fetchSGTMFromRepo()       ← fetch('./data/<ticker>_live.json?h=<hour>')
         │                                same-origin → zéro CORS, zéro proxy tiers
         ▼ (chaîne de fallback)
1. repo JSON < 24h                → source='repo:<provider>'        → badge "live ✓"
2. scraping runtime (Google/leboursier/investing via CORS proxy)    → badge "live (scraping)"
3. repo JSON > 24h                → source='repo-stale:<provider>'  → badge "dernier relevé"
4. data.js bootstrap              → source=null                     → badge "statique"
```

**Pour ajouter une nouvelle action marocaine** : runbook pratique dans [`docs/ADD_MOROCCAN_STOCK.md`](docs/ADD_MOROCCAN_STOCK.md) (checklist opérationnelle en 9 étapes, ~10 min de copie-colle à partir du 2ème ticker), spec architecturale complète dans `ARCHITECTURE.md §v331`. Règle-clé : tout ticker avec `broker: 'Attijari'` est automatiquement traité comme "marché sans API Yahoo" par le badge UI (gris neutre, pas rouge alarmiste).

**Invariant source** : `portfolio.market._<ticker>Source` doit toujours ∈ `{'repo:<src>', 'repo-stale:<src>', 'repo:static-bootstrap', 'google', 'leboursier', 'investing', 'cache', null}`. Toute nouvelle source ajoute une branche dans `sgtmSuffix()` (app.js) ET dans `isPositionStatic()` (render.js).

## Common pitfalls (from 19 past bugs)

1. **Owner filtering inconsistency**: Chart series are filtered per-owner, but metadata stays couple-level. Always check that new tooltip/panel code applies owner filter. (BUG-005, BUG-006, BUG-018)
2. **Recouvré double-counting**: Recouvré créances are already in cash. Skip with `if (c.status === 'recouvré') return;` in NW calc. (BUG-015)
3. **views.*.other desync**: When adding a new NW component, it MUST be added to `autreTotal`, both breakdown tables, treemap categories, insights, AND all 3 `views.*.other` cards. Check 9+ locations. (BUG-017)
4. **KPI timing in créances**: KPIs must be computed AFTER injecting facturation items into `activeItems`. (BUG-019)
5. **Cache-busting forgotten**: Always bump `?v=N` on ALL 7 imports in `app.js` + the script tag in `index.html`. Missing one = stale JS in production. (BUG-008)
6. **Degiro closed account**: NAV=0, net deposits negative (-50K). Don't use `Math.max(0, ...)` on deposits. Invariant: `NAV - NetDeployed ≈ Realized + Unrealized`. (BUG-014)
8. **Villejuif (VEFA) — v543**: before delivery the NW carries the ENGAGED COST only (calls paid − LCL CRD). Sourced facts live in `VILLEJUIF_ACTE` (data.js, with deed pages); the hybrid mark-to-progress value, the delivered market value and the realisable value are separate `horizons`, outside the NW. Never hardcode the SADEV end date (actual completion + 5 years), never use the 7.5 % tax proxy as the fees actually paid, and keep the unreconciled 323 € gap as such.
9. **Public repository — v543**: every tracked file is public. Never commit non-lease rental income, property addresses, tax/land identifiers, bank account numbers or IBANs. `tests/confidentialite.test.js` enforces it.
7. **Chart init order**: `refresh()` destroys charts. Always call `renderPortfolioChart()` after `refresh()` in init sequence. (BUG-003)

## File locations for common tasks

| Task | File | Approximate line |
|---|---|---|
| Add/update cash balances | `js/data.js` | ~49-65 (UAE), ~67 (EUR), ~70 (Morocco) |
| Add new stock position | `js/data.js` | ~75+ (positions object) |
| Add new créance | `js/data.js` | ~900+ (creances.items array) |
| Update facturation amounts | `js/data.js` | ~961 (facturation object) |
| NW calculation | `js/engine.js` | ~3535-3585 |
| Créances view computation | `js/engine.js` | ~3057-3199 |
| Breakdown tables (couple/amine) | `js/render.js` | ~947-969 |
| Créances view rendering | `js/render.js` | ~5598+ |
| Treemap categories | `js/engine.js` | ~3800-3870 |
| Chart tooltip handler | `js/charts.js` | ~2500+ |
| Immo simulation | `js/engine.js` | ~2800-3052 |
| Budget view | `js/engine.js` | ~3233+ |
| Financement immo (4 scénarios) | `js/engine.js` | `computeImmoFinancing` ~4449 |
| Cash-flow consolidé | `js/engine.js` | `computeCashFlow` ~4792 |
| Alertes proactives (5 règles) | `js/engine.js` | `computeAlerts` ~4919 |
| Plan long-terme + Sensibilité | `js/engine.js` | `computeObjectifs` ~5048, `computeSensibilite` ~5100 |
| Fiscalité MRE (IR/PV/calendrier) | `js/engine.js` | `computeFiscaliteMRE` ~5138 |
| Presets immo Maroc/UAE | `js/data.js` | `IMMO_PRESETS` ~2452 |
| Module Financement render | `js/render.js` | `renderImmoFinancingView` ~6595 |
| Plan & Fiscalité render | `js/render.js` | `renderPlanFiscalView` ~6908 |
| Snapshot quotidien NW (builder + ids stables) | `js/engine.js` | `buildDailySnapshot`, `CASH_ACCOUNT_IDS` (fin de fichier) |
| Snapshots Neon (append-only) | `js/api.js` | `saveDailySnapshot`/`loadSnapshots`/`maybeSaveDailySnapshot` |
| Capture snapshot (gating live) | `js/app.js` | après `buildChartsFromHist` (try/catch dédié) |
| Vue Historique (courbes + explorateur) | `js/charts.js` | `buildHistoriqueCharts`/`_drawSerieExplorer` |
| Deltas « vs hier » cartes NW | `js/render.js` | `applySnapshotDeltas` |

## Data Update Cheatsheet (v304+)

**Tous les "faits" (soldes, positions, trades, dates) vivent dans `js/data.js`.**
Le pipeline est 100% dérivé : modifier data.js → engine recalcule → render affiche.
Aucune valeur calculée ne doit être hardcodée ailleurs. Pour la doc complète avec
schémas détaillés + exemples, voir `ARCHITECTURE.md §11 "Data Model Reference"`.

### Cadence de mise à jour typique

| Fréquence | Quoi mettre à jour | Où (data.js) | Trigger recompute |
|---|---|---|---|
| **Temps réel (auto)** | Prix actions, taux FX | API Yahoo (`js/api.js`) | fetchStockPrices / fetchFXRates |
| **Quotidienne** | — | — | (pas d'action manuelle) |
| **Mensuelle** | Soldes bancaires (Mashreq, Wio, Attijari, Revolut) | `PORTFOLIO.amine.{uae,eur,morocco}` | cash view, NW couple |
| **Mensuelle** | `EQUITY_HISTORY` (1 ligne par mois) | `EQUITY_HISTORY` array | 5Y/MAX chart, YTD spliced pipeline |
| **Au trade** | Achats/ventes actions IBKR | `PORTFOLIO.amine.ibkr.trades` | chart breakdown, P&L, positions table |
| **Au trade** | Soldes de positions IBKR | `PORTFOLIO.amine.ibkr.positions` | NW stocks, treemap, chart |
| **Trimestrielle** | Calendrier dividendes (DPS, exDates, confirmed) | `DIV_CALENDAR` | tableau WHT, `projectedDiv*` |
| **À la réception AGM** | Flag `confirmed: true` + `source` | `DIV_CALENDAR['TICKER'].confirmed` | badge "✓ confirmé" dans tableau |
| **Annuelle (janvier)** | `DATA_LAST_UPDATE` + version badge | `DATA_LAST_UPDATE` | footer, header badge |
| **Événementiel** | Nouvelle créance / remboursement | `PORTFOLIO.amine.creances.items` | créances view, NW (si statut ≠ recouvré) |
| **Événementiel** | Facturation (Augustin/Benoit) | `PORTFOLIO.amine.facturation` OR localStorage | `amineFacturationNet`, créances view |
| **Événementiel** | Nouveau prêt immo / modification CRD | **Neon `immo_properties`/`immo_loans`** (v402, admin SQL) — `data.js` = fallback à garder en phase | immo view, NW, budget |
| **Événementiel** | Nouveau projet immo (preset) | `IMMO_PRESETS` (prix, devise, feesPct, apportRatio) | Module Financement (v306+) |
| **Mensuelle** | Facturation / salaires (cash-flow) | `MONTHLY_INCOMES` | Budget view, Alertes (v308+) |
| **Semestrielle** | Taux margin IBKR (suivi BCE/Fed) | `MARGIN_RATES` (EUR/USD/JPY) | Module Financement scénarios C/D |
| **Annuelle** | Barèmes notaire/hypothèque Maroc | `IMMO_MAROC_FEES` | Module Financement scénarios B/D |
| **Annuel** | Lots ESPP (+1 lot par an) + `totalCostBasisUSD` | `PORTFOLIO.amine.espp.lots` | stocks view, NW, chart |
| **Jamais sans justif** | TVA à payer, taux d'actualisation | `PORTFOLIO.amine.tva`, `INFLATION_RATE` | NW, simulator |

### Schémas rapides (pour détails → ARCHITECTURE.md §11)

**Position stock** :
```js
{ ticker: 'AIR.PA', shares: 200, currency: 'EUR', geo: 'france', label: 'Airbus (AIR)' }
```

**Trade IBKR** :
```js
{ date: '2026-03-15', type: 'buy', ticker: 'AIR.PA', shares: 50, priceLocal: 170.50,
  commissionEUR: 2, fttEUR: 0.68, currency: 'EUR' }
// Pour non-EUR: ajouter fxRate (taux ECB à la date)
```

**Dividende confirmé** (v303+) :
```js
'AIR.PA': { dps: 2.00, exDates: ['2026-04-22'], frequency: 'annual',
            confirmed: true, source: 'Airbus AGM 15 avril 2026' }
```

**EQUITY_HISTORY (1 ligne par mois)** :
```js
{ date: '2026-03-31', degiro: 0, espp: 36250, ibkr: 195063, total: 231313 }
```

**Créance** :
```js
{ id: 'INVSNT005', counterparty: 'Malt', amount: 3500, currency: 'EUR',
  status: 'en_cours', dueDate: '2026-05-15', probability: 0.9, type: 'pro' }
// status='recouvré' → exclu du NW (déjà dans cash)
```

**Lot ESPP Amine (cost basis exact)** :
```js
{ date: '2023-05-01', source: 'ESPP', shares: 17, costBasis: 236.88, contribEUR: 3845.99 }
// FRAC (dividendes réinvestis): contribEUR = 0 (PAS absent — explicite)
```

### Règles d'or (anti-régression)

1. **Ne JAMAIS dupliquer un calcul** : si tu as besoin d'une valeur dérivée, l'importer depuis engine.js (exemple : `esppLotCostEUR`, `getGrandTotal`).
2. **Toujours bumper `?v=N`** sur TOUS les imports (app.js x7, charts.js x4, simulators.js x2, index.html script tag x1) + `APP_VERSION` dans data.js. Sinon cache = stale JS.
3. **Invariants engine** (vérifiés au runtime, `[engine] Accounting balanced ✓`) :
   - `NAV − Net Déployé ≈ Realized + Unrealized` (tolérance ±€5K)
   - `views.couple.other = views.amine.other + views.nezha.other`
   - `stocks + cash + immo + other = nwRef` par vue (treemap invariant)
4. **Invariants chart** (v303+, `[v303] ✓ plValues*` dans la console) :
   - `plValuesTotal[t] ≈ absPLTotal[t]` (formule canonique : NAV − absDeposits)
   - `plValuesTotal = Σ plValues{IBKR,ESPP,SGTM,Degiro}` (additivité)
   - `plValuesESPP = plValuesESPPAmine + plValuesESPPNezha` (per-owner)
5. **Multi-devises** : TOUS les montants stockés en devise NATIVE. Conversion uniquement via `toEUR(amount, currency, fx)` côté engine. Ne jamais pré-convertir en EUR dans data.js.
6. **Sémantique `0` vs `undefined`** : pour `contribEUR` (lots ESPP) et similaires, `0` signifie "zéro explicite" (ex: FRAC = dividendes réinvestis, pas de coût). `undefined` signifie "fallback sur le calcul par défaut" (ex: Nezha sans contrib tracée). Utiliser `!= null` pas `if (x)` pour distinguer.
7. **Shapes de données inter-modules (v313+ BUG-056/057/058)** : avant de lire une sous-propriété d'un objet `state.xxx`, vérifier le shape réel dans engine.js (les `return {…}`). Anti-pattern : inventer des noms de champs. Exemples :
   - `immoView.properties[i]` expose `cf` (mensuel net), `loyer`, `loyerDeclareAnnuel`, `deductibleChargesAnnuel`, `loanInterestAnnuel`, `purchasePrice`, `propertyMeta` — **PAS** de `cashFlow.netMonthly` / `loyerMensuel` / etc.
   - `actionsView.ibkrPositions[i]` expose `ticker`, `valEUR`, `costEUR_hist`, `unrealizedPL` — **PAS** de `platform` ni `costBasisEUR`.
   - Si un champ calculé est absent, soit l'ajouter à la source (engine), soit dériver à partir des champs existants — **jamais** inventer un chemin.

## Git conventions

```bash
# Always commit with:
git -c user.name="Amine" -c user.email="amine.koraibi@gmail.com" commit -m "vN: Short description"

# Commit message format:
# vN: Short description of what changed
# 
# Detailed explanation if needed.
# Reference BUG-XXX if fixing a tracked bug.
```

- Push to `main` triggers GitHub Pages deploy (~60 seconds)
- Always document new bugs in `BUG_TRACKER.md` with: version, severity, detection, symptom, root cause, fix, regression tests
- Always add version entry in `ARCHITECTURE.md` §8

## Deployment checklist

1. Bump `?v=N` → `?v=N+1` on all 7 imports in `js/app.js`
2. Bump `?v=N` → `?v=N+1` on the `<script>` tag in `index.html`
3. `git add` changed files → commit → `git push origin main`
4. Wait ~60s for GitHub Pages deploy
5. Hard-refresh browser (`Cmd+Shift+R`) or use `?v=N+1` URL to verify

## Currency codes & FX

| Currency | Used for | FX source |
|---|---|---|
| EUR | Base currency, France assets | — |
| USD | IBKR, ESPP stocks | Yahoo Finance EURUSD=X |
| JPY | Rakuten (Japanese stock) | Yahoo Finance EURJPY=X |
| AED | UAE bank accounts (Mashreq, Wio) | Yahoo Finance EURAED=X |
| MAD | Morocco (Attijari, SGTM, facturation) | Yahoo Finance EURMAD=X |

## Account structure

**Amine**:
- IBKR (AIR, BN, FGR, MC, OR, P911, RMS, SAN, SAP, 4911.T, IBIT, ETHA, VWCE, GOOGL, NVDA, ANAU + the ESPP ACN; cash EUR/USD/JPY/AED — verify against the IBKR connector)
- ESPP (Accenture employee stock purchase plan: 167 ACN, held at IBKR since 09/10/2026 after leaving UBS; `espp.garde`)
- SGTM (stock listed on the Casablanca exchange, 32 shares, live price via `data/sgtm_live.json`)
- PEA Boursorama (closed 17/03/2025, `PORTFOLIO.amine.pea` + `allTrades` source `pea`; deposit dates estimated, total exact from IFU 2025)
- UAE: Mashreq, Wio Savings, Wio Current, Wio Credit card (debt), Wio Business (Bairok), iBanq EUR + AED (Bairok), Binance USDT
- EUR: Revolut, Wise (Bridgevale), Banque Populaire
- Morocco: Attijari, CIH, BMCE, Nabd
- Immo: Vitry (apartment, loan active)
- Vehicles: Cayenne, Mercedes
- Créances: SAP, Malt, loyers, personal loans
- Facturation: Augustin (Azarkan) owes Amine, Amine owes Benoit (Badre)
- TVA: negative (tax liability)

**Nezha**:
- IBKR (her OWN account since v545, `PORTFOLIO.nezha.ibkr` — positions/trades/cash, same schema as Amine's; lines carry `owner: 'Nezha'`; not in the evolution chart yet)
- ESPP (her own Accenture plan from Nov 2023: 40 ACN at UBS)
- Immo: Villejuif (reservation deposit), Rueil (caution/deposit)
- Créances: Omar
