// ============================================================
// DATA LAYER — Central data store for patrimonial dashboard
// ============================================================
// See ARCHITECTURE.md for full documentation (data schema,
// pipeline, property configs, loan structures, and version history).
//
// Purpose: Source of truth for all portfolio, property, debt,
// and financial data used by the wealth tracking system.
//
// Architecture: data.js → engine.js → render.js pipeline
// - data.js: Raw portfolio data in native currencies
// - engine.js: Financial calculations, conversions, schedules
// - render.js: DOM rendering and visualization
//
// Data sources:
// - PDF amortization tables (Banque Populaire, Action Logement, LCL)
// - Notaire acts (actes de vente immobilier)
// - Bank statements (Mashreq, Wio, Attijari, Nabd, IBKR, Degiro)
// - Market data (Yahoo Finance API, broker statements)
// - Tax/fiscal documents (TVA, PTZ, LMNP constraints)
//
// Last updated: 12 April 2026
// Version: v289 (v288 → v289 : FX P&L decomposition, version badge, simulators fix)
// All amounts are in their NATIVE currency (AED, MAD, USD, EUR, JPY)
// Never converted here. Engine does all conversions.
//
// ╔══════════════════════════════════════════════════════════╗
// ║  GUIDE MISE À JOUR RAPIDE                               ║
// ║                                                          ║
// ║  1. SOLDES BANCAIRES : modifier les montants dans        ║
// ║     PORTFOLIO.amine.uae / maroc / ibkr                   ║
// ║  2. IBKR POSITIONS : mettre à jour price + shares        ║
// ║     dans PORTFOLIO.amine.ibkr.positions[]                ║
// ║  3. TAUX D'INTÉRÊTS : modifier CASH_YIELDS               ║
// ║     → Les taux IBKR par tranche sont dans engine.js      ║
// ║       (fonction ibkrJPYBorrowCost)                       ║
// ║  4. TAUX DE CHANGE : modifier FX_STATIC (fallback)       ║
// ║     → Les taux live sont récupérés automatiquement        ║
// ║  5. IMMOBILIER : valeurs + CRD dans amine.immo / nezha   ║
// ║  6. CRÉANCES : ajouter/supprimer dans creances.items[]   ║
// ╚══════════════════════════════════════════════════════════╝

export const PORTFOLIO = {
  amine: {
    // v599 — LOGEMENT AUX EAU : nouveau bail, quatre flux à ne pas confondre.
    //   loyer annuel  → charge RÉCURRENTE du budget (÷ 12), à partir du début du bail ;
    //   paiement      → décaissement unique du 06/11/2026 (loyer de l'année en un virement), déjà
    //                   sorti de l'épargne Wio (wioSavingsJournal) : il n'est PAS une dépense du mois ;
    //   frais agence  → frais PONCTUELS (5 %), hors budget récurrent ;
    //   dépôt         → récupérable en fin de bail : une CRÉANCE (CREP11), jamais une dépense.
    // Sources : déclaration d'Amine du 07/11/2026 (145 000 + 5 % + 5 % = 159 500 AED) ; e-mails Wio du
    // 06/11/2026 « Your local transfer was processed » : 152 250 AED au bailleur (loyer 145 000 + dépôt
    // 7 250) et 7 612,50 AED à l'agence (7 250 + 5 % de TVA) ; e-mail DLD du 06/11 « Ejari Tenancy
    // Certificate » (nouveau contrat enregistré) ; e-mail DEWA du 06/11 (mise en service, nouveau
    // logement). L'ancien bail (143 000 AED/an) courait jusqu'au 09/11/2026. La déclaration omettait
    // la TVA sur les frais d'agence (362,50 AED).
    // HYPOTHÈSES restantes : dates de début et de fin du nouveau bail (certificat Ejari dans l'app
    // Dubai REST, non lu) — durée supposée de 12 mois ; caution DEWA et frais Ejari non chiffrés.
    logementEAU: {
      loyerAnnuelAED: 145000,
      paiement: { date: '2026-11-06', montantAED: 159862.50, declareAED: 159500, compte: 'Wio (courant, alimenté par l\'épargne)',
                  virements: [{ montantAED: 152250, objet: 'bailleur : loyer 145 000 + dépôt 7 250' }, { montantAED: 7612.50, objet: 'agence : 7 250 + 5 % de TVA' }],
                  source: 'e-mails Wio du 06/11/2026 (deux virements locaux)' },
      fraisAgenceAED: 7250,           // 5 % du loyer, ponctuel, hors TVA
      tvaFraisAgenceAED: 362.50,      // 5 % de TVA sur les frais d'agence (virement de 7 612,50)
      depotGarantieAED: 7250,         // 5 % du loyer, récupérable → créance CREP11
      ejariEnregistreLe: '2026-11-06',
      debutBail: null, finBail: null, // à lire sur le certificat Ejari ; non devinés
      dureeSupposeeMois: 12,
      aConfirmer: ['date de début et de fin du bail (certificat Ejari)', 'caution DEWA', 'frais d\'enregistrement Ejari (paiement OnTime du 06/11, montant non lu)'],
    },
    // ──────────────────────────────────────────────────────
    // CASH UAE (en AED) — se connecter à Mashreq/Wio app
    // ⚠️ Soldes datés du 12 avril 2026 — à rafraîchir manuellement
    // ──────────────────────────────────────────────────────
    uae: {
      mashreq: 535481.37,   // v623 — RECONSTITUÉ au 06/12 : 503 681,37 (lecture du 30/11) + 21 800 (05/12) + 10 000 (06/12) virés depuis Wio vers Amine (même circuit qu'en novembre, présumé Mashreq) ; achats P2P et autres mouvements de décembre non lus. v616 — lu en ligne le 30/11/2026 : Saver ••7138 497 773,10 (inchangé) + Current ••9133 5 908,27. Courant depuis le 31/10 : +87 200 reçus de Wio, −79 810 payés aux vendeurs P2P Binance (24-30/11), −1 550 de retraits DAB, −100 vers un compte propre (09/11), −66,95 de carte. Avant : Mashreq NEO PLUS — lecture du 01/11/2026 : Saver ••7138 497 773,10 + Current ••9133 209,22 disponibles (235,22 moins 26 d'achat carte en cours). Depuis le 09/10 : −20 881 Aani (USDT), −40,95 carte, −30 000 vers IBKR le 31/10 (cashAED), +2 667,75 d'intérêts du mois
      wioSavings: 114000,   // v623 — capture de l'app Wio du 13/12/2026 : Family Fixed Saving Space 114 000 (échéance 01/01/2027) ; retraits des 05, 06 et 08/12 (e-mails Wio) : 105 000 + 20 000, 10 000, 8 000 + 3 000 (principal). Avant : 260 000. v619 — Wio — épargne d'AMINE — capture de l'app du 30/11/2026 : Family Fixed Saving Space 260 000 (échéance 02/12/2026). « Nezha money pas touchi » (rose, 111 043) = Nezha (nezha.cash.wioAED). Avant : 315 000 (07/11)
      // Ventilation des espaces d'épargne d'Amine, en AED — capture de l'app du 07/11/2026 (épargne
      // totale affichée 436 143 = 121 143 « Nezha money pas touchi », rose, à Nezha + l'espace ci-dessous).
      // Le 09/10 : 554 140 = 101 000 (Nezha) + Family 399 000 + Fixed 54 140.
      // Règle vérifiée par test : Σ espaces + Σ mouvements = wioSavings. Un virement vers l'épargne
      // CRÉE ou ABONDE un espace, il ne s'ajoute jamais au solde : c'est ce qui a protégé les 57 000 AED
      // virés le 19/09 (ventilation du 19/09 : 50 000 + 7 000 + 54 000 + 100 500 + 100 000 + 100 500 +
      // 11 000 + 75 000 = 498 000), avant que les espaces soient regroupés en deux début octobre.
      wioSavingsSpaces: [
        { montant: 114000, nom: 'Family Fixed Saving Space', note: 'espace partagé avec Nezha, 1 mois renouvelable (échéance 01/01/2027, capture du 13/12/2026) ; compté chez Amine selon la convention des couleurs (mauve = Amine, rose = Nezha) ; capture du 30/11/2026' },
      ],
      // Mouvements postérieurs à la capture ci-dessus (aucun au 13/12/2026).
      wioSavingsMouvements: [],
      // Journal des mouvements d'épargne DÉJÀ inclus dans la capture : traçabilité seulement, jamais
      // additionné au solde (sinon double comptage). Sources : mails Wio et Mashreq.
      wioSavingsJournal: [
        { date: '2026-10-04', montant: -35000, motif: 'retrait du Fixed Saving Space, viré vers Mashreq (5 000 + 25 000 + 5 000) pour acheter de l\'USDT en P2P', source: 'mails Wio « Fixed Saving Space partial withdrawal » et « Your local transfer was processed » du 04/10/2026' },
        { date: '2026-10-07', montant: -70000, motif: 'retrait du Fixed Saving Space pour rembourser intégralement la carte Wio Credit (69 998,89 AED)', source: 'mails Wio du 07/10/2026 « Fixed Saving Space partial withdrawal » et « Wio Credit repayment done »' },
        // v599 — variation du 09/10 au 07/11 (−138 140) détaillée par les e-mails Wio : Family 399 000 → 339 000
        // (06/11, retrait 60 040 intérêts compris) → 335 000 (06/11, 4 002,67) → 315 000 (07/11, 20 016,67 : les
        // 20 000 donnés à Nezha) ; Fixed Saving Space (54 140, rouvert le 01/11) soldé le 06/11 (141,67
        // d'intérêts) après de petits retraits les 03 et 04/11 ; espace de 50 000 ouvert le 20/10. Le 06/11, le
        // courant Wio a payé 152 250 au bailleur et 7 612,50 à l'agence (amine.logementEAU). Somme exacte des
        // retraits du Fixed Saving Space : non lue (pièce manquante : relevé Wio d'octobre et de novembre).
        { date: '2026-11-07', montant: -138140, motif: 'variation nette depuis le 09/10 (Fixed Saving Space soldé, Family 399 000 → 315 000) : loyer du logement payé à l\'année le 06/11 (152 250 au bailleur + 7 612,50 à l\'agence, cf. logementEAU ; dépôt en CREP11) et 20 000 AED donnés à Nezha le 07/11, intérêts déduits', source: 'captures de l\'app Wio du 07/11/2026 + e-mails Wio des 03, 04, 06 et 07/11/2026 + déclaration d\'Amine' },
        // v619 — 07/11 → 30/11 : Family 315 000 → 260 000. v620 — e-mails Wio relus : retraits du Family (principal)
        // 3 000 (08/11), 1 100 (09/11), 2 000 (12/11), 8 900 (26/11), 20 000 + 10 000 (29/11), 10 000 (30/11) ; les
        // retraits du 22/11 (100 + 10 000) viennent de l'espace de NEZHA, pas du Family. Argent passé par le courant
        // Wio vers Mashreq (87 200 AED, achats P2P). Le 20/10, un espace de 50 000 (versés par Bairok) a été ouvert,
        // puis soldé le 06/11 avec le Fixed Saving Space (51 840) pour payer le loyer : épargne 503 140 du 20/10 au 02/11.
        // v623 — 30/11 → 13/12 : Family 260 000 → 114 000 (e-mails Wio « Partial withdrawal », principal ; intérêts versés au courant) :
        // 05/12 −105 000 (remboursement de la carte Wio Credit, 105 102,48) et −20 000, 06/12 −10 000, 08/12 −8 000 et −3 000.
        { date: '2026-12-05', montant: -125000, motif: 'retraits du Family (105 000 + 20 000) : carte Wio Credit remboursée en totalité (105 102,48), 21 800 virés vers Amine (présumé Mashreq)', source: 'e-mails Wio du 05/12/2026 (« Partial withdrawal », « Wio Credit repayment done », virement local)' },
        { date: '2026-12-06', montant: -10000, motif: 'retrait du Family, 10 000 virés vers Amine (présumé Mashreq)', source: 'e-mails Wio du 06/12/2026' },
        { date: '2026-12-08', montant: -11000, motif: 'retraits du Family (8 000 + 3 000) : 10 600 vers « Milos By Karma Escrow » (nature à confirmer) et 1 883,54 de carte ; Family à 114 000, confirmé par la capture du 13/12', source: 'e-mails Wio du 08/12/2026 + capture de l\'app du 13/12' },
        { date: '2026-11-30', montant: -55000, motif: 'variation nette du Family Fixed Saving Space depuis le 07/11 (retraits des 08, 09, 12, 26, 29 et 30/11 ; flux vers Mashreq pour le P2P)', source: 'captures de l\'app Wio du 30/11/2026 + e-mails Wio « Partial withdrawal » (relus le 30/11, v620)' },
      ],
      // ── Carte Wio Credit (carte Wio Personal en mode crédit) ──
      // Dette de carte de crédit : 2 % de cashback, et jusqu'à 60 jours sans intérêts quand le
      // relevé est remboursé en totalité. Le solde dû est une DETTE : le moteur le retranche du
      // cash UAE (ligne « Wio Credit (carte) », isDebt). Avant la v554, la carte n'existait pas
      // dans le site : les achats faits à crédit en septembre ne réduisaient pas le patrimoine
      // tant qu'ils n'étaient pas remboursés — ~70 000 AED (~16 700 €) de patrimoine en trop.
      wioCredit: {
        soldeDuAED: 0,          // v623 — relevé Wio Credit de décembre (08/11 → 08/12/2026, PDF Gmail du 09/12) : 106 287,54 d'achats + 658,95 de frais de change, 106 986,02 remboursés (105 102,48 le 05/12, 83,54 + 1 800 le 08/12) ; clôture créditrice de 69,54 AED (trop-perçu, compté 0 par le moteur). Achats postérieurs au 08/12 non lus. Avant : 98 436,50 dus (app, 30/11). v619 — app Wio du 30/11/2026 : « Credit card balance » 98 436,50 AED, échéance 08/12/2026 (dépenses du mois : 108 716,38). Sans intérêts seulement si remboursé EN TOTALITÉ avant l'échéance (39 %/an sinon, cf. février-octobre). Avant : 0 (07/10)
        echeance: '2027-01-08',
        dernierRemboursement: { date: '2026-12-05', montantAED: 105102.48, financement: 'épargne Wio (−105 000 le 05/12, cf. wioSavingsJournal) ; puis 83,54 (prélèvement automatique) + 1 800 le 08/12 depuis le courant' },
        dernierReleve: { mois: '2026-12', recuLe: '2026-12-09', note: 'PDF « Credit Statement DECEMBER 2026 » (Gmail), 08/11 → 08/12/2026, clôture −69,54 (créditeur)' },
        _lastUpdate: '2026-12-08',
      },
      wioCurrent: 12838.35, // v625 — capture de l'app Wio du 13/12/2026 recoupée avec le relevé Wio du 12/06 au 12/12 : AED 1 200,00 + USD 26,00 (95,36) + Family account 586,44 + EUR 2 742,91 convertis au taux de référence du site (3,9945, FX_STATIC au 30/11) et non plus au taux de l'app (3,82 le dimanche 13/12, soit 10 478,08) : un solde en euros doit revenir à ses euros. Avant : 12 359,88 (même capture, taux de l'app). v623 — capture de l'app Wio du 13/12/2026 (« Accounts », total en AED) : AED 1 200,00 + USD 26,00 (95,36) + EUR 2 742,91 (10 478,08 au taux de l'app) + Family account 586,44. Avant : 7 426,90 (30/11). v619 — Wio Personal, « Accounts » de l'app le 30/11/2026 (total affiché en AED, 0 %) : AED 1 113,28 + USD 26,00 (95,36) + EUR 1 519,69 (5 967,21) + Family account 251,05. Même convention qu'avant (total de l'app en AED). Avant : 5 470,54 (07/11)
      wioBusiness: 17608.63, // Wio Business (Bairok Consulting LLC, 0%) — v616 : lu sur business.wio.io le 30/11/2026 (« All accounts », AED). Rapproché au fil depuis 2 975,63 (19/09) : −99 ×3 d'abonnement (25/09, 25/10, 25/11), +65 970 (08/10) et +59 460 (19/10) reçus de Bairok (autre compte de la société), −50 000 (09/10) et −50 000 (20/10) vers Amine, −10 500 (05/11) à un prestataire. Les 24 985 € (11-12/11) et 21 505 € (23-24/11) venus d'iBanq sont repartis vers Amine le lendemain : solde EUR nul. Avant : 2 975,63 au 19/09 (capture app)
      revolutEUR: 1324,     // Revolut TOTAL toutes poches en EUR — MAJ 07/11/2026 (déclaré par Amine, après +5 000 reçus de Nezha et −6 000 virés vers IBKR). Avant : 2 311 (19/09)
      banquePopulaire: 218, // Banque Populaire Rives de Paris — compte individuel (EUR) — MAJ 19/09/2026 (déclaré par Amine)
      binanceUSDT: 2997.00, // v616 — tableau de bord Binance du 30/11/2026 : 2 997,0029 USDT. Depuis le 31/10 : 28 achats P2P (21 708,02 USDT pour 79 910,91 AED, 24-30/11) et 17 ventes (22 562,92 USDT contre 246 182 MAD) ; 58,43 USDT d'écart = frais P2P probables. Avant : Binance — USDT (stablecoin ≈ USD, ~0 %) — MAJ 31/10/2026 (portefeuille Financement 3 910,32 + Earn 0,02). Historique P2P relu le 31/10 : 11 003,37 au 09/10, puis 12 774,91 USDT vendus contre 131 000 MAD (127 500 sur Attijari, 3 500 sur CIH) et 5 713,04 achetés contre 20 881 AED (Aani) les 10 et 11/10. Détail jour par jour : RELEVES_QUOTIDIENS.binance
      // v484 — comptes SOCIÉTÉS (28/08/2026) :
      // v589 — solde OBSERVÉ (relevé du 31/10). Les crédits constatés après cette date (`payments` des
      // créances avec compteCredite: 'ibanqBairok') s'y ajoutent dans un solde dit RECONSTRUIT.
      ibanqBairokObserveLe: '2026-12-11',
      ibanqBairokAED: 52197.95, // v616 — sous-compte AED d'iBanq 2.0 (30/11/2026)
      ibanqBairok: 44.65,    // v623 — RECONSTITUÉ au 11/12 depuis les e-mails IFX : 6,65 + 11 500 (Bridgevale, 01/12) + 4 500 (Bridgevale, 04/12) − 11 490 (vers Wio Business EUR, 04/12) + 11 818 (SAP & Tax, INVSNT010, 07/12) − 16 300 (09/12) + 18 700 (CLT-UFA, INVRTL022, 10/12) − 18 690 (11/12) ; frais IFX éventuels non lus. v616 — iBanq 2.0 (portal.ibanq.com) le 30/11/2026 : 6,65 € + 52 197,95 AED (ibanqBairokAED), soldes reportés de l'ancien iBanq le 24/11 (« Balance Transfer »). Reconstitution : 12 765,55 (31/10) + 19 085 (INVSNT009, 03/11) + 14 450 (INVRTL021, CLT-UFA, 05/11) + 13 000 (INVBVL002, Bridgevale, 05/11) − 24 985 (11/11) − 21 505 (23/11) vers Wio Business = 12 810,55 € ; 12 803,90 € convertis en AED avant la migration (≈ 4,077 AED/€, à confirmer sur l'ancien portail). Avant : iBanq — Bairok Consulting LLC — MAJ 31/10/2026 (capture du site) : 15,55 € + INVRTL020 encaissée le 22/10 (SEPA CLT-UFA, 12 750 €). Le sous-compte AED (1,58) est négligé. Part Azarkan de la facture : nettée dans le pont 2048 (virements Maroc des 12/10 et 29/10)
      bridgevaleWise: 1500,  // Wise — Bridgevale Consulting (UK), EUR — MAJ 19/09/2026 (Amine : « 1 500 € ») ; était 300 € au 28/08
      _lastUpdate: '2026-08-28',
    },

    // ──────────────────────────────────────────────────────
    // CASH MAROC (en MAD) — se connecter à Attijari/Nabd app
    // ⚠️ Soldes datés du 12 avril 2026 — à rafraîchir manuellement
    // ──────────────────────────────────────────────────────
    maroc: {
      attijari: 93.50,      // v618 — Attijarinet du 30/11/2026 au soir : −50 000 vers Azarkan le 30/11 (pont 2048 ; 350 000 MAD versés en novembre : 300 000 depuis Attijari — 03/11, 2×25/11, 29/11 ×3, 30/11 — et 50 000 depuis CIH le 29/11 ; v620 : 150 000 à Augustin — 03/11 et 2×25/11 — et 200 000 en dispatchs Bob, motif « Remboursement hamza » — 29/11 ×3, CIH 29/11 confirmé par Amine, 30/11). v616 — 50 093,50 dans la journée, rapproché au centime depuis 88 135,70 (31/10) : +215 182 de ventes P2P (25, 26 et 29/11), −250 000 vers Azarkan dans la journée (03/11, 2×25/11, 3 virements le 29/11 ; pont 2048), −3 200 vers Chibi et −24,20 de commission (13/11). Avant : Attijariwafa MRA current account (0% rendement) — MAJ 31/10/2026 (relevé Attijarinet temps réel). 5 918,90 au soir du 09/10 (déclaré 5 000), puis : +127 400 de virements reçus le 12/10, −80 000 vers Azarkan le 12/10, +100 000 versés au guichet le 23/10, −50 000 vers Azarkan le 29/10, ≈ −15 200 de dépenses
      nabd: 52304,          // Nabd (ex-Société Générale Maroc, 0% rendement) — MAJ 12/07/2026 (relevé app)
      cih: 4525.50,         // v616 — capture de l'app CIH du 30/11/2026 (envoyée par Amine). Virements émis en novembre : 250 vers un compte propre (01/11), 50 000 vers Azarkan (29/11, pont 2048). Ventes P2P payées hors Attijari les 26 et 29/11 : 31 000, dont 9 000 sur BMCE (déclaration d'Amine du 30/11) et donc 22 000 ici : 32 525,50 + 22 000 − 50 000 = 4 525,50, au centime. Avant : CIH Bank — compte chèques (0% rendement) — 29 275,50 au 28/08/2026 (capture app), confirmé inchangé le 19/09 (Amine) ; +2 500 le 10/10 et +1 000 le 11/10 : ventes P2P Binance payées sur CIH (historique des ordres relu le 31/10). Solde de 32 775 MAD confirmé par Amine le 01/11
      bmce: 9000,           // v617 — BMCE (Bank of Africa), compte d'Amine, 0 % : 9 000 MAD déclarés par Amine le 30/11/2026 = une vente P2P Binance du 29/11 (9 000 MAD). Solde antérieur non connu (compte non suivi jusqu'ici).
      _lastUpdate: '2026-07-12',
    },

    // ══════════════════════════════════════════════════════════════════
    // ESPP ACCENTURE (Amine) — UBS (anciennement Fidelity NetBenefits)
    // ══════════════════════════════════════════════════════════════════
    //
    // SOURCE: EsppPurchaseReport.pdf (rapport Accenture ESPP officiel)
    //         Courtier: UBS — toutes les actions sont chez UBS
    //
    // COMMENT ÇA MARCHE — ESPP (Employee Stock Purchase Plan):
    //   1. Contribution = 10% du salaire brut pendant 6 mois (en EUR)
    //   2. À la fin de la période, Accenture achète les actions avec un
    //      DISCOUNT de ~15% sur le prix le plus bas entre début et fin de période
    //   3. La "Discounted Purchase Price" = ce qu'Amine paie réellement par action
    //   4. Le "FMV at Purchase" = prix de marché le jour de l'achat (cost basis fiscal)
    //   5. Fractional shares → vendues et remboursées en EUR
    //   6. Certains lots ont des "Shares Sold for Tax Withholding" (prélèvement impôt FR)
    //   7. "Shares Available" = entiers détenus après vente fractionnaires + tax withholding
    //
    // DÉTAIL COMPLET DES 10 ACHATS ESPP (source: EsppPurchaseReport.pdf):
    // ┌────────┬──────────────────────────────────┬───────────┬─────────┬──────────────┬───────────────┬──────────┬─────────┬─────────────┬───────────┐
    // │  #     │ Offering Period                   │ Contrib€  │ FX Rate │ Contrib USD  │ Discount $/sh │ FMV $/sh │ Shares  │ Tax WH shs  │ Available │
    // ├────────┼──────────────────────────────────┼───────────┼─────────┼──────────────┼───────────────┼──────────┼─────────┼─────────────┼───────────┤
    // │  1     │ Nov 2022 → May 2023              │ 3 845.99  │ 0.911   │  4 221.72    │  236.8788     │ 278.6809 │ 17.8222 │  0.7609     │    17     │
    // │  2     │ Nov 2021 → May 2022              │ 3 018.32  │ 0.948   │  3 183.88    │  260.0065     │ 305.8900 │ 12.2453 │  0.0000     │    12     │
    // │  3     │ May 2021 → Nov 2021              │ 3 020.66  │ 0.8616  │  3 505.87    │  302.5915     │ 355.9900 │ 11.5861 │  0.0000     │    11     │
    // │  4     │ Nov 2020 → May 2021              │ 3 217.57  │ 0.8318  │  3 868.20    │  246.1940     │ 289.6400 │ 15.7120 │  0.7105     │    15     │
    // │  5     │ May 2020 → Nov 2020              │ 2 365.80  │ 0.8584  │  2 756.06    │  183.3663     │ 215.7250 │ 15.0303 │  0.6626     │    14     │
    // │  6     │ Nov 2019 → May 2020              │ 2 796.67  │ 0.9105  │  3 071.58    │  153.9563     │ 181.1250 │ 19.9509 │  0.9410     │    19     │
    // │  7     │ May 2019 → Nov 2019              │ 2 653.00  │ 0.8955  │  2 962.59    │  159.1421     │ 187.2260 │ 18.6160 │  0.0000     │    18     │
    // │  8     │ Nov 2018 → May 2019              │ 2 401.55  │ 0.8926  │  2 690.51    │  154.9720     │ 182.3200 │ 17.3612 │  0.0000     │    17     │
    // │  9     │ May 2018 → Nov 2018              │ 2 533.06  │ 0.8766  │  2 889.64    │  134.5763     │ 158.3250 │ 21.4721 │  0.0000     │    21     │
    // │  10    │ Nov 2017 → May 2018              │ 2 246.00  │ 0.8336  │  2 694.34    │  128.3798     │ 151.0350 │ 20.9872 │  0.6611     │    20     │
    // ├────────┼──────────────────────────────────┼───────────┼─────────┼──────────────┼───────────────┼──────────┼─────────┼─────────────┼───────────┤
    // │ TOTAUX │                                  │ 28 097.62 │         │ 31 844.39    │               │          │170.7833 │  3.7361     │   164     │
    // └────────┴──────────────────────────────────┴───────────┴─────────┴──────────────┴───────────────┴──────────┴─────────┴─────────────┴───────────┘
    //
    //   + 3 actions FRAC (dividendes réinvestis ~août 2022) → total 164 + 3 = 167 actions
    //
    // NOTE COST BASIS:
    //   costBasis ci-dessous = FMV at Purchase (prix de marché le jour d'achat)
    //   C'est le "cost basis fiscal" (base pour calcul plus-value en France)
    //   Le prix réellement payé est le "Discounted Purchase Price" (cf. tableau ci-dessus)
    //   La différence (discount ~15%) est de l'avantage en nature taxé sur le salaire
    //
    // COMMENT METTRE À JOUR:
    //   - Nouveau lot ESPP? Ajouter en PREMIER dans lots[] (date décroissante)
    //   - Mettre à jour shares (total entiers), totalCostBasisUSD (somme cost × shares)
    //   - Dividendes: ajouter dans acnDividends[] quand Accenture annonce un nouveau trimestre
    //   - Prix ACN live: mis à jour via API (market.acnPriceUSD)
    //
    espp: {
      shares: 167,          // 164 actions ESPP + 3 FRAC (dividendes réinvestis)
      // v569 — ESPP = mode d'ACQUISITION (plan d'actionnariat salarié Accenture), pas un courtier.
      // `garde` dit où les actions sont DÉTENUES. Le site les affiche chez ce courtier sur tout
      // l'historique, avec la mention de l'ancien dépositaire. Les lots restent la source du coût
      // (contributions salariales, décote 15 %, FRAC à coût nul).
      garde: { courtier: 'IBKR', depuis: '2026-10-09', avant: 'UBS',
        note: 'Détenues chez UBS (plan ESPP Accenture) jusqu\'au transfert vers IBKR (UBS exécuté le 09/10/2026, réf. W320261009E6Q3)' },
      cashEUR: 0,           // v569 — le cash UBS est parti chez IBKR via Wise (2 729,33 USD reçus le 18/10/2026)
      // Lots détaillés — costBasis = FMV at Purchase (USD/action) = cost basis fiscal
      // Triés par date décroissante (plus récent en premier)
      // Note: pour le lot 1, costBasis = Discounted Price (pas FMV) — historique, conservé tel quel
      //
      // Schéma d'un lot (consommé par `esppLotCostEUR` dans engine.js) :
      //   date          : string 'YYYY-MM-DD' — date d'achat (pour ESPP) ou d'attribution (FRAC)
      //   source        : 'ESPP' | 'FRAC' — distingue achat salarial vs dividende réinvesti
      //   shares        : integer — actions entières (les fractions sont rachetées en cash)
      //   costBasis     : number USD/action — FMV at purchase ou Discounted Price
      //   contribEUR    : number EUR — contribution réelle prélevée sur salaire (Amine uniquement).
      //                   Priorité sur `fxRateAtDate` dans `esppLotCostEUR` : si présent, cost = contribEUR.
      //                   Pour FRAC : 0 (dividendes réinvestis, aucune contribution).
      //   fxRateAtDate  : number (optionnel) — EURUSD à la date du lot. Utilisé pour Nezha
      //                   (elle n'a pas contribEUR fiable) en fallback : cost = shares × costBasis / fxRateAtDate.
      //                   Si ni contribEUR ni fxRateAtDate → fallback global (1.15 Amine, 1.10 Nezha).
      //
      // Invariant audit v297 (BUG-043) : `engine.compute()` ET `computeActionsView()` doivent
      // utiliser la MÊME fonction `esppLotCostEUR` pour calculer le cost basis — sinon divergence
      // silencieuse quand FX live ≠ FX historique.
      lots: [
        // Période Nov 2022 → May 2023 | Contrib €3,845.99 | FX 0.911 | Discount $236.88/sh | FMV $278.68/sh
        // 17.8222 shares achetées, 0.7609 vendues pour impôt (€193.18), 0.0613 fractionnaires remboursées
        { date: '2023-05-01', source: 'ESPP', shares: 17, costBasis: 236.8788, contribEUR: 3845.99 },  // cost $4,026.94

        // Actions fractionnaires issues de dividendes réinvestis (~août 2022)
        { date: '2022-08-15', source: 'FRAC', shares: 3,  costBasis: 272.3600, contribEUR: 0 },  // cost $817.08 — dividendes réinvestis, pas de contribution

        // Période Nov 2021 → May 2022 | Contrib €3,018.32 | FX 0.948 | Discount $260.01/sh | FMV $305.89/sh
        // 12.2453 shares achetées, 0 vendues pour impôt, 0.2453 fractionnaires remboursées (€71.13)
        { date: '2022-05-01', source: 'ESPP', shares: 12, costBasis: 305.8900, contribEUR: 3018.32 },  // cost $3,670.68

        // Période May 2021 → Nov 2021 | Contrib €3,020.66 | FX 0.8616 | Discount $302.59/sh | FMV $355.99/sh
        // 11.5861 shares achetées, 0 vendues pour impôt, 0.5861 fractionnaires remboursées (€179.77)
        { date: '2021-11-01', source: 'ESPP', shares: 11, costBasis: 355.9900, contribEUR: 3020.66 },  // cost $3,915.89

        // Période Nov 2020 → May 2021 | Contrib €3,217.57 | FX 0.8318 | Discount $246.19/sh | FMV $289.64/sh
        // 15.7120 shares achetées, 0.7105 vendues pour impôt (€171.18), 0.0015 fractionnaires remboursées
        { date: '2021-04-30', source: 'ESPP', shares: 15, costBasis: 289.6400, contribEUR: 3217.57 },  // cost $4,344.60

        // Période May 2020 → Nov 2020 | Contrib €2,365.80 | FX 0.8584 | Discount $183.37/sh | FMV $215.73/sh
        // 15.0303 shares achetées, 0.6626 vendues pour impôt (€122.70), 0.3677 fractionnaires remboursées (€68.09)
        { date: '2020-10-30', source: 'ESPP', shares: 14, costBasis: 215.7250, contribEUR: 2365.80 },  // cost $3,020.15

        // Période Nov 2019 → May 2020 | Contrib €2,796.67 | FX 0.9105 | Discount $153.96/sh | FMV $181.13/sh
        // 19.9509 shares achetées, 0.9410 vendues pour impôt (€155.18), 0.0099 fractionnaires remboursées
        { date: '2020-05-01', source: 'ESPP', shares: 19, costBasis: 181.1250, contribEUR: 2796.67 },  // cost $3,441.38

        // Période May 2019 → Nov 2019 | Contrib €2,653.00 | FX 0.8955 | Discount $159.14/sh | FMV $187.23/sh
        // 18.6160 shares achetées, 0 vendues pour impôt, 0.6160 fractionnaires remboursées (€103.28)
        { date: '2019-11-01', source: 'ESPP', shares: 18, costBasis: 187.2260, contribEUR: 2653.00 },  // cost $3,370.07 (corrigé: était 187.2300)

        // Période Nov 2018 → May 2019 | Contrib €2,401.55 | FX 0.8926 | Discount $154.97/sh | FMV $182.32/sh
        // 17.3612 shares achetées, 0 vendues pour impôt, 0.3612 fractionnaires remboursées (€58.78)
        { date: '2019-05-01', source: 'ESPP', shares: 17, costBasis: 182.3200, contribEUR: 2401.55 },  // cost $3,099.44

        // Période May 2018 → Nov 2018 | Contrib €2,533.06 | FX 0.8766 | Discount $134.58/sh | FMV $158.33/sh
        // 21.4721 shares achetées, 0 vendues pour impôt, 0.4721 fractionnaires remboursées (€65.52)
        { date: '2018-11-01', source: 'ESPP', shares: 21, costBasis: 158.3250, contribEUR: 2533.06 },  // cost $3,324.83

        // Période Nov 2017 → May 2018 | Contrib €2,246.00 | FX 0.8336 | Discount $128.38/sh | FMV $151.04/sh
        // 20.9872 shares achetées, 0.6611 vendues pour impôt (€83.23), 0.3261 fractionnaires remboursées (€41.06)
        { date: '2018-05-01', source: 'ESPP', shares: 20, costBasis: 151.0350, contribEUR: 2246.00 },  // cost $3,020.70
      ],
      totalCostBasisUSD: 36052,  // Somme de tous les (costBasis × shares) ci-dessus
      // Résumé contributions: 10 périodes, €28,097.62 total prélevé du salaire = $31,844.39
      // Shares achetées: 170.7833 — vendues tax: 3.7361 — fractionnaires: 3.0472 — entiers UBS: 164
    },

    // ════════════════════════════════════════════════════════════
    // INTERACTIVE BROKERS (IBKR) — Compte intégré multimonis
    // Actifs: Actions, ETFs, crypto ETFs, cash multi-devises
    // Accès: ibkr.com — Account de Amine
    // ════════════════════════════════════════════════════════════
    // NOTE: Pour télécharger les données récentes :
    //   → IBKR > Performance & Reports > Net Asset Value CSV
    //   → Réconcilier deposits[], positions[], trades[] avec statement
    //   → Vérifier "Change in NAV" pour commissions, intérêts, dividendes
    //
    //
    // ── PORTFOLIO POSITIONS — Actions, ETFs, crypto ETFs ──
    // Mise à jour : 31/03/2026 (cours live Yahoo Finance 31 mars 2026)
    // Sources : Yahoo Finance (API live), Interactive Brokers (statement)
    //
    // Structure position:
    //   - ticker: symbole Yahoo Finance (ex: 'AIR.PA' = Airbus Paris)
    //   - shares: nombre d'actions détenues (entiers)
    //   - price: cours actuel (fallback statique si API indisponible)
    //   - costBasis: PRU (prix revient unitaire, devise native)
    //   - currency: devise native (EUR, USD, JPY, etc.)
    //   - label: nom complet pour affichage
    //   - sector: secteur d'activité (industrials, luxury, tech, etc.)
    //   - geo: géographie (france, germany, japan, crypto, etc.)
    //   - ytdOpen: clôture 1er jour bourse 2026 (2 janvier) — historique
    //   - mtdOpen: clôture 1er jour du mois courant (1 juil 2026) — voir PRICE_REFS_AS_OF
    //   - oneMonthAgo: clôture ~30 jours avant (mi-mars 2026)
    //
    // MISE À JOUR DES PRIX :
    //   1. price: est mis à jour par l'API Yahoo Finance (range=1d)
    //   2. ytdOpen/mtdOpen/oneMonthAgo: refs historiques, mis à jour mensuellement
    //   3. Fallback statique si API indisponible = dernier prix connu
    //
    // ── CASH MULTI-DEVISES ──
    // cashEUR, cashUSD, cashJPY = soldes bruts chez IBKR
    // Négatif = emprunt (ex: JPY carry trade = short JPY pour levier)
    // ──────────────────────────────────────────────────────
    ibkr: {
      staticNAV: 184520,    // NAV totale estimée au 31/03/2026 (positions + cash, recalculée avec prix live)
      positions: [
        // ── ACTIONS CAC 40 & EUROPÉENNES (11 positions) ──
        // Achetées progressivement avril-nov 2025
        // Cours: prix live connecteur IBKR 12/07/2026 (fallback — surchargé par Yahoo au runtime)
        // PRU: prix d'achat moyen (costBasis EUR)
        { ticker: 'AIR.PA',  shares: 110,  price: 204.10, costBasis: 190.25, currency: 'EUR', label: 'Airbus (AIR)', sector: 'industrials', geo: 'france', whtCountry: 'netherlands', ytdOpen: 203.70, mtdOpen: 198.22, oneMonthAgo: 194.54 },  // v604 — 40 vendues le 10/11/2026 (Xetra) ; v602 — 50 vendues le 09/11/2026 (connecteur IBKR). PRU au coût moyen des achats (190,245) ; IBKR affiche 188,13 depuis le 10/11 (écart de 317,70 € non expliqué, cf. trade du 10/11)
        { ticker: 'BN.PA',   shares: 200,  price: 64.82,  costBasis: 68.83,  currency: 'EUR', label: 'Danone (BN)', sector: 'consumer', geo: 'france', ytdOpen: 76.04, mtdOpen: 72.2, oneMonthAgo: 71.74 },
        // DG.PA — position fermée le 8 avr 2026 (100 actions vendues à 136.65)

        { ticker: 'FGR.PA',  shares: 100,  price: 111.00, costBasis: 111.81, currency: 'EUR', label: 'Eiffage (FGR)', sector: 'industrials', geo: 'france', ytdOpen: 123.50, mtdOpen: 126.15, oneMonthAgo: 129.1 },
        { ticker: 'MC.PA',   shares: 40,   price: 449.50, costBasis: 472.64, currency: 'EUR', label: 'LVMH (MC)', sector: 'luxury', geo: 'france', ytdOpen: 641.80, mtdOpen: 481.0, oneMonthAgo: 484.1 },
        { ticker: 'OR.PA',   shares: 30,   price: 385.55, costBasis: 361.68, currency: 'EUR', label: "L'Or\u00e9al (OR)", sector: 'luxury', geo: 'france', ytdOpen: 364.70, mtdOpen: 380.35, oneMonthAgo: 383.65 },
        { ticker: 'P911.DE', shares: 400,  price: 44.96,  costBasis: 45.22,  currency: 'EUR', label: 'Porsche (P911)', sector: 'automotive', geo: 'germany', ytdOpen: 47.60, mtdOpen: 44.11, oneMonthAgo: 43.51 },
        { ticker: 'RMS.PA',  shares: 10,   price: 1563.50, costBasis: 2053.03, currency: 'EUR', label: 'Herm\u00e8s (RMS)', sector: 'luxury', geo: 'france', ytdOpen: 2104.00, mtdOpen: 1595.0, oneMonthAgo: 1598.0 },
        { ticker: 'SAN.PA',  shares: 50,   price: 77.36,  costBasis: 77.71,  currency: 'EUR', label: 'Sanofi (SAN)', sector: 'healthcare', geo: 'france', ytdOpen: 82.32, mtdOpen: 73.05, oneMonthAgo: 75.08 },
        { ticker: 'SAP.DE',  shares: 70,   price: 188.70, costBasis: 190.86, currency: 'EUR', label: 'SAP SE', sector: 'tech', geo: 'germany', ytdOpen: 201.95, mtdOpen: 140.88, oneMonthAgo: 134.0 }, // SAP.DE = Xetra (EUR), not 'SAP' which is NYSE ADR (USD)
        { ticker: '4911.T',  shares: 500,  price: 3699.00,   costBasis: 2180.74, currency: 'JPY', label: 'Shiseido (4911)', sector: 'consumer', geo: 'japan', ytdOpen: 2309.50, mtdOpen: 2633, oneMonthAgo: 2618.0 },
        // v623 — connecteur IBKR du 13/12/2026 : +400 IBIT (03/12), +150 VWCE (07 et 11/12), +100 NVDA (07 et 10/12) ; PRU = moyennes IBKR, prix = cours du connecteur.
        { ticker: 'IBIT',    shares: 1600, price: 26.69,  costBasis: 40.96,  currency: 'USD', label: 'iShares Bitcoin (IBIT)', sector: 'crypto', geo: 'crypto', ytdOpen: 50.94, mtdOpen: 34.0, oneMonthAgo: 33.29 },
        // v561 — regroupement 1:3 d'ETHA le 06/10/2026 (REGROUPEMENTS_TITRES) : 1 100 parts → 366,6667,
        // prix et prix de revient ×3. Les achats de janvier-février restent au journal tels qu'exécutés
        // (splitFactor 1/3). À confirmer sur le relevé IBKR : la fraction (0,6667 part) a pu être réglée
        // en numéraire au lieu d'être conservée (≈ 35 USD, sans effet visible sur le patrimoine).
        { ticker: 'ETHA',    shares: 366.6667, price: 56.27,  costBasis: 55.59,  currency: 'USD', label: 'iShares Ethereum (ETHA)', sector: 'crypto', geo: 'crypto', ytdOpen: 70.74, mtdOpen: 61.11, oneMonthAgo: 55.74 }, // clôtures Yahoo ajustées : 09/10 56,27 · 01/10 61,11 · 09/09 55,74
        // VWCE = Vanguard FTSE All-World UCITS ETF USD **Acc** (capitalisant, domicile Irlande), coté Xetra en EUR.
        // Ticker Yahoo = VWCE.DE. Acheté le 01/09/2026 : sharesAtStart=0 sur MTD/1M/YTD/1Y ⇒ les prix de
        // référence ne servent pas au P&L de période (clôtures Yahoo relevées le 19/09/2026, pour mémoire).
        // Cours de repli commun aux deux comptes, clôture du 30/11 dans PRICE_SNAPSHOT.
        { ticker: 'VWCE.DE', shares: 320,  price: 167.78, costBasis: 164.70, currency: 'EUR', label: 'Vanguard FTSE All-World (VWCE)', sector: 'etf', geo: 'world', ytdOpen: 145.14, mtdOpen: 166.62, oneMonthAgo: 166.50 }, // v587 — 50 + 20 (26/10/2026) + 100 (06/11/2026), PRU du connecteur IBKR ; v569 — PRU IBKR 167,8996
        // v569 — Alphabet (GOOGL), 40 actions achetées le 30/10/2026 à 281 USD (lendemain d'une baisse de 12,7 % sur résultats).
        { ticker: 'GOOGL',   shares: 40,   price: 279.84, costBasis: 281.03, currency: 'USD', label: 'Alphabet (GOOGL)', sector: 'tech', geo: 'us', ytdOpen: 315.15, mtdOpen: 338.24, oneMonthAgo: 344.08 }, // clôtures Yahoo : 02/01 315,15 · 01/10 338,24 · 30/09 344,08
        // v613 — NVIDIA (NVDA), 120 actions achetées le 18/11/2026 à 150,84 USD (connecteur IBKR, PRU commission comprise 150,85).
        // Achat dans le mois : les prix de référence ne servent pas au P&L de période (clôtures Yahoo pour mémoire).
        { ticker: 'NVDA',    shares: 220,  price: 128.29, costBasis: 140.61, currency: 'USD', label: 'NVIDIA (NVDA)', sector: 'tech', geo: 'us', ytdOpen: 188.85, mtdOpen: 202.06, oneMonthAgo: 216.00 }, // clôtures Yahoo : 02/01 188,85 · 02/11 202,06 · 26/10 216,00
        // v613 — BNP Paribas Easy Nasdaq 100 UCITS ETF USD Acc (capitalisant), coté Paris en EUR (Yahoo ANAU.PA),
        // 500 parts achetées le 20/11/2026 à 20,045 € (gettex) + 500 le 30/11/2026 à 21,51 € (Euronext Paris) ;
        // PRU commissions comprises 20,7894 (connecteur IBKR). Historique Yahoo depuis le 01/06/2026 seulement :
        // ytdOpen = première clôture disponible, sans effet (achat dans le mois).
        { ticker: 'ANAU.PA', shares: 1000, price: 21.47, costBasis: 20.79, currency: 'EUR', label: 'BNP Paribas Easy Nasdaq 100 (ANAU)', sector: 'etf', geo: 'us', ytdOpen: 22.78, mtdOpen: 22.23, oneMonthAgo: 22.635 }, // clôtures Yahoo : 01/06 22,78 · 02/11 22,23 · 23/10 22,635
      ],
      // ⬇️ Cash multi-devises (IBKR — MAJ 12/07/2026 depuis le connecteur IBKR, valeurs réelles)
      // v562 — connecteur IBKR du 09/10/2026 : 13 positions identiques à data.js (parts et PRU), NAV 207 255 €.
      // v599 — SOLDE ANTICIPÉ = solde observé + crédits anticipés (invariant testé). Le virement Revolut → IBKR
      // de 6 000 € a été effectué le week-end (déclaration d'Amine) : il est compté dans le cash IBKR
      // dès maintenant, sans compte de transit séparé, mais reste distinct du solde OBSERVÉ.
      // À RÉCEPTION : reporter le nouveau solde du connecteur dans cashEURObserve, retirer l'entrée de
      // creditsAnticipes ; ne créer AUCUN second dépôt (le dépôt du 07/11 existe déjà dans deposits[])
      // et le patrimoine ne doit pas bouger. Les intérêts débiteurs réellement courus se lisent sur le
      // relevé, à la date de valeur réelle du crédit : rien ici ne suppose le débit remboursé avant.
      cashEUR: 2500,         // v623 — connecteur IBKR du 13/12/2026 : −781,51 + 166,76 (acompte MC 165 + intérêts de novembre 1,76) − 8 352,17 (50 VWCE, 07/12) + 25 000 (09/12) + 20 000 (11/12) − 16 170,08 (100 VWCE, 11/12) − 19 863 (EUR→USD, 11/12) = 0,00 au centime, puis + 2 500 (12/12). v615 — connecteur IBKR du 30/11/2026 : 9 980,37 − 10 755 (500 ANAU le 30/11) − 6,88 de commission = −781,51, au centime. v613 — connecteur IBKR du 24/11/2026 : 2 141,89 − 24 246,97 (EUR→USD du 18/11) − 1,81 − 10 027,51 (500 ANAU le 20/11) + 25 000 (12/11) + 20 000 (24/11) − 2 885,23 (retrait du 19/11, déduit) = 9 980,37. v604 — connecteur IBKR du 11/11/2026 : −6 231,92 + 8 378 (vente de 40 AIR le 10/11) − 4,19 de commission = 2 141,89, au centime. v602 — connecteur IBKR du 10/11/2026 (= solde observé) : −16 361,85 + 10 135 (vente AIR du 09/11) − 5,07. Avant, v601 : −16 361,85 = −22 361,85 + 6 000 reçus le 07/11. v595 — +6 000 virés depuis Revolut le 07/11/2026 (deposits[]), EN TRANSIT : le connecteur lit encore −22 361,85 ce jour-là ; à confirmer à réception. v587 — connecteur IBKR du 07/11/2026 : −5 922,99 − 16 430,21 (100 VWCE le 06/11, commission comprise) − 8,65 (intérêts d'octobre). Avant, v569 — connecteur IBKR du 31/10/2026 : −2 517,19 − 3 405,80 (20 VWCE le 26/10), au centime. Avant : −5,57 € depuis le 19/09 sans trade (intérêts débiteurs de septembre, probablement)
      // v602 — connecteur IBKR du 10/11/2026 : −6 231,9175 = −16 361,85 (dont le crédit de 6 000 reçu le 07/11,
      // e-mail IBKR « Deposit Activity Update » du 09/11) + 10 135 (vente de 50 AIR le 09/11) − 5,0675 de commission.
      // Le rapprochement au centime confirme le crédit du 07/11 et l'absence d'autre opération EUR.
      cashEURObserve: 2500,
      cashObserveLe: '2026-12-13',
      creditsAnticipes: [],
      cashUSD: -2942.12,     // v623 — connecteur IBKR du 13/12/2026 : 0 − 25,17 (intérêts de novembre) − 11 574 (400 IBIT, 03/12) − 6 529,50 et − 6 303,25 (NVDA, 07 et 10/12) + 21 491,80 − 2 (EUR→USD, 11/12) = −2 942,12, au centime. v613 — connecteur IBKR du 24/11/2026 : −8 511,67 + 26 612,99 (EUR→USD du 18/11) − 18 101,57 (120 NVDA) = −0,25, affiché 0 par IBKR (écart de 0,25 USD non expliqué). v569 — connecteur IBKR du 31/10/2026 : +2 729,33 (virement Wise du 18/10, cash UBS) − 11 241,00 (40 GOOGL le 30/10)
      cashJPY: -1611562.36, // v623 — connecteur IBKR du 13/12/2026 : −3 451 ¥ d'intérêts de marge de novembre. v587 — connecteur IBKR du 07/11/2026 : −3 565 ¥ d'intérêts de marge d'octobre. Avant : connecteur du 09/10/2026. −3 166 ¥ depuis le 19/09 sans trade (intérêts de marge JPY de septembre, probablement)
      cashAED: 0,            // v613 — 30 000 AED retirés vers Wio le 12/11/2026 (connecteur du 24/11 : plus de ligne AED). v581 — connecteur IBKR du 01/11/2026 : 30 000 AED reçus de Mashreq, débités le 31/10 (annoncés par Amine, relevé Mashreq). Avant : 11 319,13 AED retirés vers Wio le 31/08/2026
      // Performance metrics — TOUTES les valeurs financières sont calculées dynamiquement
      // par engine.js depuis trades[] et costs[]. Aucun montant hardcodé ici.
      meta: {
        twr: -13.7,            // TWR % YTD 2026 — fallback statique, OVERRIDDEN by chart TWR at runtime
      },
      // ══════════════════════════════════════════════════════════════
      // COÛTS IBKR (hors commissions de trades)
      // ══════════════════════════════════════════════════════════════
      // Source: Activity Statement CSV U18138426, sections "Interest" et "Dividends"
      // ⚠ RÈGLES DE MISE À JOUR:
      //   1. Intérêts: copier depuis section "Interest" du CSV IBKR
      //      → regrouper par mois, sommer EUR + USD + JPY séparément
      //      → les montants JPY sont gros (ex: ¥23049) mais petit en EUR (~€140)
      //      → engine.js convertit en EUR via toEUR()
      //   2. Dividendes: copier depuis section "Dividends" du CSV IBKR
      //      → montant NET (après WHT retenu à la source par IBKR)
      //      → WHT est calculé séparément par engine.js, ne PAS le soustraire ici
      //      → en fait, stocker le montant BRUT et laisser engine calculer le WHT
      //   3. RÉCONCILIATION (Change in NAV au 19/03/2026):
      //      Commissions IBKR: -€217.31 (= somme des t.commission dans trades[], converti en EUR)
      //      Transaction Fees (FTT): -€666.87 (= calculé par engine.js via FTT_RATE × cost)
      //      Interest: -€512.34 (= somme des costs[type:'interest'] ci-dessous)
      //      Dividends: +€648.53 (= EUR 601.99 + USD 54.60 converti)
      //      WHT: -€164.41
      // ══════════════════════════════════════════════════════════════
      costs: [
        // Intérêts marge (debit interest on margin + SYEP credits)
        { date: '2025-05-05', type: 'interest', eurAmount: -9.13,   usdAmount: 0,      jpyAmount: 0,     label: 'Interest Apr-2025' },
        { date: '2025-06-04', type: 'interest', eurAmount: -3.51,   usdAmount: 0,      jpyAmount: 0,     label: 'Interest May-2025' },
        { date: '2025-07-03', type: 'interest', eurAmount: -0.85,   usdAmount: 0,      jpyAmount: 0,     label: 'Interest Jun-2025' },
        { date: '2025-08-05', type: 'interest', eurAmount: -0.14,   usdAmount: 0,      jpyAmount: 0,     label: 'Interest Jul-2025' },
        { date: '2025-09-04', type: 'interest', eurAmount: -7.98,   usdAmount: 0,      jpyAmount: 0,     label: 'Interest Aug-2025' },
        { date: '2025-10-03', type: 'interest', eurAmount: -18.62,  usdAmount: 0,      jpyAmount: 0,     label: 'Interest Sep-2025' },
        { date: '2025-11-05', type: 'interest', eurAmount: -18.09,  usdAmount: 0,      jpyAmount: 0,     label: 'Interest Oct-2025' },
        { date: '2025-12-04', type: 'interest', eurAmount: -9.88,   usdAmount: 0,      jpyAmount: 0,     label: 'Interest Nov-2025' },
        { date: '2026-01-06', type: 'interest', eurAmount: -70.27,  usdAmount: -12.40, jpyAmount: -1778, label: 'Interest Dec-2025' },
        { date: '2026-02-04', type: 'interest', eurAmount: -49.42,  usdAmount: -26.00, jpyAmount: -4619, label: 'Interest Jan-2026' },
        { date: '2026-03-04', type: 'interest', eurAmount: -27.73,  usdAmount: -74.31, jpyAmount: -23049,label: 'Interest Feb-2026' },
        // v587 — écart des soldes du connecteur entre le 31/10 et le 07/11, hors achat de VWCE : intérêts de marge d'octobre, date de passage approchée.
        { date: '2026-11-04', type: 'interest', eurAmount: -8.65,   usdAmount: 0,      jpyAmount: -3565, label: 'Interest Oct-2026' },
        // v623 — intérêts de novembre, déduits des soldes du connecteur (EUR +1,76 net, USD −25,17, JPY −3 451) ; date de passage approchée.
        { date: '2026-12-03', type: 'interest', eurAmount: 1.76,    usdAmount: -25.17, jpyAmount: -3451, label: 'Interest Nov-2026' },
        // ── DIVIDENDES IBKR (net après WHT) ──
        // Source: IBKR Activity Statement CSV, sections "Dividends" + "Withholding Tax"
        // Format: { date, type, [ticker], eurAmount, label }
        // Taxation: WHT (Withholding Tax) prélevée à la source
        //   - France (PAC, GLE, DG, MC, RMS): 25% WHT
        //   - USA (QQQM): 30% WHT
        // Formule: eurAmount = montant brut - WHT (= net crédité sur compte)
        // Note: montants bruts stockés dans "label" pour audit fiscal
        { date: '2025-10-09', type: 'dividend', ticker: 'GLE',    eurAmount: 91.50,  label: 'Div GLE net (€122 brut − €30.50 WHT 25%)' },
        { date: '2025-10-16', type: 'dividend', ticker: 'DG.PA',  eurAmount: 157.50, label: 'Div DG net (€210 brut − €52.50 WHT 25%)' },
        { date: '2025-12-04', type: 'dividend', ticker: 'MC.PA',  eurAmount: 165.00, label: 'Div MC net (€220 brut − €55 WHT 25%)' },
        { date: '2026-12-04', type: 'dividend', ticker: 'MC.PA',  eurAmount: 165.00, label: 'v623 — acompte MC net (€220 brut − €55 WHT 25%), déduit du solde EUR du connecteur (au centime avec les intérêts de novembre) ; date calquée sur 2025' },
        { date: '2025-06-27', type: 'dividend', ticker: 'QQQM',   eurAmount: 11.08,  label: 'Div QQQM Q2 ($18.33 brut − $5.50 WHT, FX 1.1568)' },  // ($18.33-$5.50)/1.1568
        { date: '2025-09-26', type: 'dividend', ticker: 'QQQM',   eurAmount: 10.85,  label: 'Div QQQM Q3 ($17.54 brut − $5.26 WHT, FX 1.1328)' },  // ($17.54-$5.26)/1.1328
        { date: '2025-12-26', type: 'dividend', ticker: 'QQQM',   eurAmount: 12.50,  label: 'Div QQQM Q4 ($18.73 brut − $5.62 WHT, FX 1.0489)' },  // ($18.73-$5.62)/1.0489
        { date: '2026-02-18', type: 'dividend', ticker: 'RMS.PA', eurAmount: 37.54,  label: 'Div RMS net (€50 brut − €12.46 WHT 25%)' },
        // ── v352 : dividendes reçus mars-juin 2026 (relevé d'activité IBKR YTD, lu 12/07/2026) ──
        { date: '2026-03-26', type: 'dividend', ticker: '4911.T', eurAmount: 46.24,  label: 'Div Shiseido net (¥10 000 brut − ¥1 531 WHT 15,3% JP ; ¥8 469 net /183,15)' },
        { date: '2026-04-23', type: 'dividend', ticker: 'AIR.PA', eurAmount: 544.00, label: 'Div AIR net (€640 brut − €96 WHT 15% NL)' },
        { date: '2026-04-23', type: 'dividend', ticker: 'RMS.PA', eurAmount: 97.73,  label: 'Div RMS net (€130 brut − €32.27 WHT 25% FR)' },
        { date: '2026-04-30', type: 'dividend', ticker: 'MC.PA',  eurAmount: 225.00, label: 'Div MC net (€300 brut − €75 WHT 25% FR)' },
        { date: '2026-05-04', type: 'dividend', ticker: 'OR.PA',  eurAmount: 166.13, label: 'Div OR net (€208.80 + €7.20 lieu = €216 brut − €49.87 WHT FR)' },
        { date: '2026-05-06', type: 'dividend', ticker: 'BN.PA',  eurAmount: 337.50, label: 'Div BN net (€450.01 brut − €112.51 WHT 25% FR)' },
        { date: '2026-05-07', type: 'dividend', ticker: 'SAN.PA', eurAmount: 154.55, label: 'Div SAN net (€206 brut − €51.45 WHT 25% FR)' },
        { date: '2026-05-08', type: 'dividend', ticker: 'SAP.DE', eurAmount: 128.84, label: 'Div SAP net (€175 brut − €46.16 WHT 26,4% DE)' },
        { date: '2026-05-22', type: 'dividend', ticker: 'FGR.PA', eurAmount: 360.00, label: 'Div FGR net (€480 brut − €120 WHT 25% FR)' },
        { date: '2026-06-26', type: 'dividend', ticker: 'P911.DE',eurAmount: 402.93, label: 'Div P911 net (€404 brut − €1.07 WHT DE)' },
      ],
      // ── Dividendes ACN (ESPP) ──
      // Source: Accenture IR quarterly dividend history (accenture.com/investor-relations)
      // Montants: per-share en USD, WHT 15% US→FR retenu à la source
      // Le nombre d'actions détenues évolue avec les lots ESPP (voir espp.lots ci-dessus)
      acnDividends: [
        // FY2019 (oct 2018 → sept 2019)
        { exDate: '2019-01-10', payDate: '2019-02-15', perShareUSD: 0.80 },
        { exDate: '2019-04-11', payDate: '2019-05-15', perShareUSD: 0.80 },
        { exDate: '2019-07-11', payDate: '2019-08-15', perShareUSD: 0.80 },
        { exDate: '2019-10-10', payDate: '2019-11-15', perShareUSD: 0.80 },
        // FY2020 (oct 2019 → sept 2020)
        { exDate: '2020-01-09', payDate: '2020-02-14', perShareUSD: 0.88 },
        { exDate: '2020-04-09', payDate: '2020-05-15', perShareUSD: 0.88 },
        { exDate: '2020-07-09', payDate: '2020-08-14', perShareUSD: 0.88 },
        { exDate: '2020-10-08', payDate: '2020-11-16', perShareUSD: 0.88 },
        // FY2021 (oct 2020 → sept 2021)
        { exDate: '2021-01-07', payDate: '2021-02-12', perShareUSD: 0.97 },
        { exDate: '2021-04-08', payDate: '2021-05-14', perShareUSD: 0.97 },
        { exDate: '2021-07-08', payDate: '2021-08-13', perShareUSD: 0.97 },
        { exDate: '2021-10-07', payDate: '2021-11-15', perShareUSD: 0.97 },
        // FY2022 (oct 2021 → sept 2022)
        { exDate: '2022-01-06', payDate: '2022-02-15', perShareUSD: 1.12 },
        { exDate: '2022-04-07', payDate: '2022-05-16', perShareUSD: 1.12 },
        { exDate: '2022-07-07', payDate: '2022-08-15', perShareUSD: 1.12 },
        { exDate: '2022-10-06', payDate: '2022-11-15', perShareUSD: 1.12 },
        // FY2023 (oct 2022 → sept 2023)
        { exDate: '2023-01-05', payDate: '2023-02-15', perShareUSD: 1.29 },
        { exDate: '2023-04-06', payDate: '2023-05-15', perShareUSD: 1.29 },
        { exDate: '2023-07-06', payDate: '2023-08-15', perShareUSD: 1.29 },
        { exDate: '2023-10-05', payDate: '2023-11-15', perShareUSD: 1.29 },
        // FY2024 (oct 2023 → sept 2024)
        { exDate: '2024-01-11', payDate: '2024-02-15', perShareUSD: 1.29 },
        { exDate: '2024-04-11', payDate: '2024-05-15', perShareUSD: 1.48 },
        { exDate: '2024-07-11', payDate: '2024-08-15', perShareUSD: 1.48 },
        { exDate: '2024-10-10', payDate: '2024-11-15', perShareUSD: 1.48 },
        // FY2025 (oct 2024 → sept 2025) — all 4 quarters at $1.48
        // Source: investor.accenture.com/stock-information/dividend-history
        // fxEURUSD: historical EUR/USD rate at pay date (Yahoo Finance) — used by engine.js
        //           to convert to EUR instead of using current rate (avoids identical EUR amounts)
        { exDate: '2025-01-09', payDate: '2025-02-14', perShareUSD: 1.48, fxEURUSD: 1.0475 },
        { exDate: '2025-04-10', payDate: '2025-05-15', perShareUSD: 1.48, fxEURUSD: 1.1188 },  // was 1.63, fixed
        { exDate: '2025-07-10', payDate: '2025-08-15', perShareUSD: 1.48, fxEURUSD: 1.0975 },  // was 1.63, fixed
        { exDate: '2025-10-09', payDate: '2025-11-14', perShareUSD: 1.48, fxEURUSD: 1.0545 },  // was 1.63, fixed
        // FY2026 (oct 2025 → ...) — increased to $1.63/share
        { exDate: '2026-01-09', payDate: '2026-02-13', perShareUSD: 1.63, fxEURUSD: 1.0402 },
      ],
      // ══════════════════════════════════════════════════════════════
      // DÉPÔTS & RETRAITS IBKR — Source: Activity Statement U18138426
      // ══════════════════════════════════════════════════════════════
      // ⚠ RÈGLES DE MISE À JOUR (pour Claude ou humain):
      //   1. Copier EXACTEMENT depuis la section "Deposits & Withdrawals" du CSV IBKR
      //   2. Un retrait = amount NÉGATIF (ex: -45000)
      //   3. Les dépôts AED utilisent currency:'AED' et fxRateAtDate du jour
      //      (vérifier sur IBKR le taux EUR/AED appliqué)
      //   4. TOUJOURS vérifier que la somme correspond au "Total Deposits & Withdrawals in EUR"
      //      affiché dans le statement IBKR (section "Change in NAV")
      //   5. Ne PAS regrouper les virements — garder les dates et montants exacts du statement
      //
      // RÉCONCILIATION au 31/03/2026:
      //   EUR brut: +199,000 - 45,000 - 2,000 = +152,000
      //   AED brut: +195,000 (= €45,886.10 au taux IBKR)
      //   TOTAL IBKR "Deposits & Withdrawals": €197,886.10 ✓
      // ══════════════════════════════════════════════════════════════
      deposits: [
        // ── EUR deposits (statement IBKR lignes 318-331) ──
        // Dates alignées sur le CSV IBKR (compte ouvert le 8 avril 2025, Starting NAV: €54,398.37)
        { date: '2025-04-08', amount: 10000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement initial IBKR' },
        { date: '2025-04-08', amount: 45000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement complémentaire avril' },
        { date: '2025-04-23', amount: -45000, currency: 'EUR', fxRateAtDate: 1, label: 'Retrait EUR (disbursement)' },
        { date: '2025-08-11', amount: 20000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement août #1' },
        { date: '2025-08-19', amount: 25000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement août #2' },
        { date: '2025-08-26', amount: 25000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement août #3' },
        { date: '2025-08-27', amount: 34000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement août #4' },
        { date: '2025-08-28', amount: 4000,   currency: 'EUR', fxRateAtDate: 1, label: 'Virement août #5' },
        { date: '2025-09-16', amount: 3000,   currency: 'EUR', fxRateAtDate: 1, label: 'Virement septembre #1' },
        { date: '2025-09-24', amount: 1500,   currency: 'EUR', fxRateAtDate: 1, label: 'Virement septembre #2' },
        { date: '2025-10-29', amount: 8500,   currency: 'EUR', fxRateAtDate: 1, label: 'Virement octobre' },
        { date: '2025-11-04', amount: 5000,   currency: 'EUR', fxRateAtDate: 1, label: 'Virement novembre' },
        { date: '2025-12-19', amount: 15000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement décembre' },
        { date: '2026-01-09', amount: 3000,   currency: 'EUR', fxRateAtDate: 1, label: 'Virement janvier 2026' },
        { date: '2026-08-28', amount: 10004,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement EUR (constaté connecteur 28/08 — exécuté entre le 12/07 et le 28/08, date exacte non tracée)' },
        { date: '2026-10-18', amount: 2729.33, currency: 'USD', fxRateAtDate: 1.1213, label: 'Virement Wise → IBKR (cash du compte UBS d\'Amine ; montant déduit des soldes IBKR, l\'e-mail le masque)' },
        { date: '2026-08-31', amount: -11319.13, currency: 'AED', fxRateAtDate: 4.2642, label: 'Retrait AED vers Wio (e-mail IBKR « Withdrawal Activity » du 31/08/2026 ; montant masqué dans l\'e-mail = solde AED entier, absent du connecteur le 09/10)' },
        { date: '2026-03-31', amount: -2000,  currency: 'EUR', fxRateAtDate: 1, label: 'Retrait EUR (mars 2026)' },
        // ── AED deposits (statement IBKR lignes 312-315) ──
        { date: '2025-10-22', amount: 10000,  currency: 'AED', fxRateAtDate: 4.255, label: 'Virement AED #1 (Mashreq→IBKR)' },
        { date: '2025-10-22', amount: 100000, currency: 'AED', fxRateAtDate: 4.255, label: 'Virement AED #2 (Mashreq→IBKR)' },
        { date: '2025-11-03', amount: 70000,  currency: 'AED', fxRateAtDate: 4.234, label: 'Virement AED #3 (Mashreq→IBKR)' },
        { date: '2025-11-03', amount: 15000,  currency: 'AED', fxRateAtDate: 4.234, label: 'Virement AED #4 (Mashreq→IBKR)' },
        { date: '2026-10-31', amount: 30000,  currency: 'AED', fxRateAtDate: 4.0988, label: 'Virement AED #5 (Mashreq→IBKR ; taux du connecteur IBKR au 01/11/2026)' },
        // v595 — 5 000 € reçus de Nezha (2 000 LCL + 3 000 Revolut) + 1 000 € d'Amine. Pas de créance : Amine a donné 20 000 AED à Nezha (Wio), « on est quittes ».
        { date: '2026-11-07', amount: 6000,   currency: 'EUR', fxRateAtDate: 1, label: 'Virement Revolut → IBKR envoyé le 07/11/2026 (e-mail Revolut) ; reçu le 07/11 selon l\'e-mail IBKR « Deposit Activity Update » du 09/11 — rapproché, aucun second dépôt' },
        // v613 — mouvements du 12 au 24/11/2026 : montants masqués dans les e-mails IBKR, lus côté banque émettrice.
        { date: '2026-11-12', amount: 25000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement Wio → IBKR (e-mail Wio du 12/11 : 25 000 € payés ; e-mail IBKR « Deposit Activity Update » du 12/11)' },
        { date: '2026-11-12', amount: -30000, currency: 'AED', fxRateAtDate: 4.0988, label: 'Retrait AED vers Wio (e-mail IBKR « Withdrawal Activity » du 12/11 ; 30 000 AED reçus sur Wio le 13/11 ; même taux que le dépôt du 31/10 : aller-retour neutre)' },
        { date: '2026-11-19', amount: -2885.23, currency: 'EUR', fxRateAtDate: 1, label: 'Retrait EUR vers Banque Populaire (e-mail IBKR du 19/11, montant masqué) — DÉDUIT du solde du connecteur du 24/11, à confirmer sur le relevé' },
        { date: '2026-11-24', amount: 20000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement Wio → IBKR (e-mail Wio du 24/11 : 20 000 € payés ; e-mail IBKR « Deposit Activity Update » du 24/11)' },
        // v623 — décembre 2026 : virements Wio (compte EUR, alimenté par Bairok) ; montants masqués dans les e-mails IBKR.
        { date: '2026-12-09', amount: 25000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement Wio → IBKR (e-mail Wio du 09/12 : 25 000 € payés ; e-mail IBKR « Deposit Activity » du 09/12)' },
        { date: '2026-12-11', amount: 20000,  currency: 'EUR', fxRateAtDate: 1, label: 'Virement Wio → IBKR (e-mail Wio du 11/12 : 20 000 € payés ; e-mails IBKR « Deposit Activity » du 11/12)' },
        { date: '2026-12-12', amount: 2500,   currency: 'EUR', fxRateAtDate: 1, label: 'Dépôt EUR du 12/12 (e-mail IBKR « Deposit Activity Update », montant masqué) — DÉDUIT : solde EUR nul au centime le 11/12, 2 500 € au connecteur ; banque émettrice à confirmer (pas le compte EUR Wio : aucun débit de 2 500 € sur son relevé au 12/12)' },
      ],
      // Total dépôts IBKR = €197,886.10 (vérifié vs statement — inclut retrait -2000 mars 2026)
      // ══════════════════════════════════════════════════════════════
      // HISTORIQUE COMPLET DES TRADES IBKR
      // ══════════════════════════════════════════════════════════════
      // Source: Activity Statement CSV U18138426 — section "Trades"
      // Période: April 2025 → March 2026
      //
      // ⚠ RÈGLES DE MISE À JOUR (IMPORTANT pour éviter les bugs):
      //
      //   FORMAT: { date, ticker, label, type, qty, price, currency,
      //             cost|proceeds, realizedPL, commission, costBasis, source }
      //
      //   ① type: 'buy' | 'sell' | 'fx'
      //   ② qty: TOUJOURS POSITIF. C'est type qui indique le sens.
      //   ③ cost (buy) / proceeds (sell): montant total = qty × price
      //   ④ realizedPL: P/L réalisé — UNIQUEMENT sur les sells, copié du CSV IBKR
      //   ⑤ commission: frais de courtage EN DEVISE NATIVE DU TRADE
      //      → pour un trade JPY (ex: Shiseido 4911.T), la commission est en ¥
      //      → engine.js convertit automatiquement en EUR via toEUR()
      //      → NE PAS convertir manuellement ici
      //      ⚠ La commission NE contient PAS la FTT (taxe transactions financières)
      //      → la FTT est calculée séparément par engine.js (FTT_RATE × cost)
      //      → dans le CSV IBKR: "Commission" et "Transaction Fees" sont 2 colonnes séparées
      //   ⑥ costBasis: PRU moyen au moment du trade (du CSV IBKR)
      //   ⑦ currency: devise du trade — CRITIQUE pour la conversion des commissions
      //   ⑧ fxRate: (non-EUR trades only) taux EUR/XXX à la date du trade (ECB ref)
      //      → utilisé par engine.js pour décomposer le P&L en Stock P&L + FX P&L
      //      → source: ECB reference rates via exchange-rates.org
      //
      // RÉCONCILIATION commissions au 19/03/2026:
      //   IBKR "Commissions" (Change in NAV): -€217.31
      //   Somme des t.commission ci-dessous (après conversion EUR): ≈-€217
      //   IBKR "Transaction Fees" (FTT): -€666.87
      //   Calculé par engine.js (FTT_RATE=0.4% × achats éligibles): ≈-€667
      // ══════════════════════════════════════════════════════════════
      trades: [
        // ═══════════════════════════════════════════════════
        //  STOCK TRADES — triés par date
        // ═══════════════════════════════════════════════════

        // ─── QQQM (Invesco Nasdaq 100) — achat avr 2025, vendu fév 2026 ───
        { date: '2025-04-03', ticker: 'QQQM', label: 'Invesco Nasdaq 100', type: 'buy',  qty: 58,   price: 185.80,  currency: 'USD', cost: 10776,  commission: -1.00, costBasis: 185.63, fxRate: 1.10607, source: 'ibkr' },
        // ─── MC (LVMH) — position ouverte ───
        { date: '2025-08-18', ticker: 'MC.PA',   label: 'LVMH',              type: 'buy',  qty: 40,   price: 472.40,  currency: 'EUR', cost: 18896,  commission: -9.45, costBasis: 475.85 , source: 'ibkr' },
        // ─── P911 (Porsche) — position ouverte ───
        { date: '2025-08-18', ticker: 'P911.DE', label: 'Porsche',           type: 'buy',  qty: 400,  price: 45.20,   currency: 'EUR', cost: 18080,  commission: -9.04, costBasis: 45.50 , source: 'ibkr' },
        // ─── WLN (Worldline) — achat août/oct 2025, coupé fév 2026 ───
        // v572 — Worldline : regroupement 1:40 le 15/06/2026 (et augmentation de capital avec DPS en mars
        // 2026, 6 actions nouvelles pour 1 à 0,202 €). Vendues le 25/02/2026, avant les deux : « si gardé »
        // = 3 000 / 40 = 75 actions, sans souscription (la valeur des droits, cessibles à l'époque, n'est pas comptée).
        { date: '2025-08-19', ticker: 'WLN',  label: 'Worldline',         type: 'buy',  qty: 1000, price: 3.028,   currency: 'EUR', cost: 3028,   commission: -3.00, costBasis: 3.022 , source: 'ibkr', splitFactor: 1 / 40 },
        // ─── DG (Vinci) — position ouverte ───
        { date: '2025-08-25', ticker: 'DG.PA',   label: 'Vinci',             type: 'buy',  qty: 200,  price: 122.40,  currency: 'EUR', cost: 24480,  commission: -12.24, costBasis: 121.50 , source: 'ibkr' },
        // ─── FGR (Eiffage) — position ouverte ───
        { date: '2025-08-26', ticker: 'FGR.PA',  label: 'Eiffage',           type: 'buy',  qty: 100,  price: 111.75,  currency: 'EUR', cost: 11175,  commission: -5.59, costBasis: 109.75 , source: 'ibkr' },
        // ─── GLE (Société Générale) — achat août 2025, vendu fév 2026 ───
        { date: '2025-08-26', ticker: 'GLE',  label: 'Société Générale',  type: 'buy',  qty: 200,  price: 51.24,   currency: 'EUR', cost: 10248,  commission: -5.12, costBasis: 52.00 , source: 'ibkr' },
        // ─── NXI (Nexity) — achat août/oct 2025, vendu fév 2026 ───
        { date: '2025-08-27', ticker: 'NXI',  label: 'Nexity',            type: 'buy',  qty: 1000, price: 9.60,    currency: 'EUR', cost: 9600,   commission: -4.80, costBasis: 9.535 , source: 'ibkr' },
        { date: '2025-08-28', ticker: 'NXI',  label: 'Nexity',            type: 'buy',  qty: 500,  price: 9.10,    currency: 'EUR', cost: 4550,   commission: -3.00, costBasis: 9.10 , source: 'ibkr' },
        // ─── SAN (Sanofi) — position ouverte ───
        { date: '2025-09-04', ticker: 'SAN.PA',  label: 'Sanofi',            type: 'buy',  qty: 50,   price: 77.65,   currency: 'EUR', cost: 3883,   commission: -3.00, costBasis: 78.96 , source: 'ibkr' },
        // ─── EDEN (Edenred) — ouvert sep 2025, fermé fév 2026 ───
        { date: '2025-09-15', ticker: 'EDEN', label: 'Edenred',           type: 'buy',  qty: 2000, price: 19.95,   currency: 'EUR', cost: 39900,  commission: -19.95, costBasis: 19.95 , source: 'ibkr' },
        // ─── RMS (Hermès) — position ouverte ───
        { date: '2025-09-25', ticker: 'RMS.PA',  label: 'Hermès',            type: 'buy',  qty: 10,   price: 2052,    currency: 'EUR', cost: 20520,  commission: -10.26, costBasis: 2062 , source: 'ibkr' },
        // ─── EDEN sells (Oct 2025) — prises de profit partielles ───
        { date: '2025-10-01', ticker: 'EDEN', label: 'Edenred',           type: 'sell', qty: 300,  price: 20.34,   currency: 'EUR', proceeds: 6102,  realizedPL: 110.96,  commission: -3.05, costBasis: 20.43 , source: 'ibkr' },
        { date: '2025-10-02', ticker: 'EDEN', label: 'Edenred',           type: 'sell', qty: 300,  price: 20.78,   currency: 'EUR', proceeds: 6234,  realizedPL: 242.89,  commission: -3.12, costBasis: 20.70 , source: 'ibkr' },
        { date: '2025-10-03', ticker: 'EDEN', label: 'Edenred',           type: 'sell', qty: 300,  price: 21.29,   currency: 'EUR', proceeds: 6387,  realizedPL: 395.81,  commission: -3.19, costBasis: 21.47 , source: 'ibkr' },
        // ─── NXI renfort + WLN renfort ───
        { date: '2025-10-28', ticker: 'NXI',  label: 'Nexity',            type: 'buy',  qty: 500,  price: 9.34,    currency: 'EUR', cost: 4670,   commission: -3.00, costBasis: 9.15 , source: 'ibkr' },
        { date: '2025-10-29', ticker: 'WLN',  label: 'Worldline',         type: 'buy',  qty: 2000, price: 2.295,   currency: 'EUR', cost: 4590,   commission: -3.00, costBasis: 2.315 , source: 'ibkr', splitFactor: 1 / 40 },
        // ─── OR (L'Oréal) — position ouverte ───
        { date: '2025-11-03', ticker: 'OR.PA',   label: "L'Oréal",           type: 'buy',  qty: 30,   price: 361.50,  currency: 'EUR', cost: 10845,  commission: -5.42, costBasis: 361.85 , source: 'ibkr' },
        // ─── 4911.T (Shiseido) — position ouverte (JPY) ───
        { date: '2025-11-25', ticker: '4911.T',  label: 'Shiseido',          type: 'buy',  qty: 500,  price: 2179,    currency: 'JPY', cost: 1089500, commission: -871.60, costBasis: 2179, fxRate: 180.620, source: 'ibkr' },
        // ─── AIR (Airbus) — 2 lots, position ouverte ───
        { date: '2025-12-01', ticker: 'AIR.PA',  label: 'Airbus',            type: 'buy',  qty: 100,  price: 196.50,  currency: 'EUR', cost: 19650,  commission: -9.83, costBasis: 192.58 , source: 'ibkr' },
        { date: '2025-12-01', ticker: 'AIR.PA',  label: 'Airbus',            type: 'buy',  qty: 100,  price: 183.80,  currency: 'EUR', cost: 18380,  commission: -9.19, costBasis: 192.58 , source: 'ibkr' },
        // ─── IBIT (iShares Bitcoin) — position ouverte ───
        { date: '2025-12-11', ticker: 'IBIT',    label: 'iShares Bitcoin',   type: 'buy',  qty: 100,  price: 50.76,   currency: 'USD', cost: 5076,   commission: -1.00, costBasis: 52.10, fxRate: 1.17401, source: 'ibkr' },
        // ─── EDEN rebuy jan 2026 ───
        { date: '2026-01-16', ticker: 'EDEN', label: 'Edenred',           type: 'buy',  qty: 300,  price: 17.985,  currency: 'EUR', cost: 5396,   commission: -3.00, costBasis: 17.60 , source: 'ibkr' },
        // ─── BN (Danone) — position ouverte ───
        { date: '2026-01-21', ticker: 'BN.PA',   label: 'Danone',            type: 'buy',  qty: 200,  price: 68.80,   currency: 'EUR', cost: 13760,  commission: -6.88, costBasis: 67.40 , source: 'ibkr' },
        // ─── SAP — position ouverte (Xetra EUR, ticker Yahoo = SAP.DE) ───
        { date: '2026-01-21', ticker: 'SAP.DE',  label: 'SAP SE',            type: 'buy',  qty: 70,   price: 190.76,  currency: 'EUR', cost: 13353,  commission: -6.68, costBasis: 191.04 , source: 'ibkr' },
        // ─── IBIT renforcements jan/fév 2026 ───
        { date: '2026-01-29', ticker: 'IBIT',    label: 'iShares Bitcoin',   type: 'buy',  qty: 500,  price: 47.44,   currency: 'USD', cost: 23720,  commission: -2.50, costBasis: 47.60, fxRate: 1.19740, source: 'ibkr' },
        // ─── ETHA (iShares Ethereum) — 3 lots, en parts d'AVANT le regroupement 1:3 du 06/10/2026 ───
        { date: '2026-01-30', ticker: 'ETHA',    label: 'iShares Ethereum',  type: 'buy',  qty: 500,  price: 20.59,   currency: 'USD', cost: 10295,  commission: -2.50, costBasis: 20.17, fxRate: 1.18537, source: 'ibkr', splitFactor: 1 / 3 },
        { date: '2026-02-02', ticker: 'ETHA',    label: 'iShares Ethereum',  type: 'buy',  qty: 200,  price: 18.01,   currency: 'USD', cost: 3602,   commission: -1.00, costBasis: 17.50, fxRate: 1.17960, source: 'ibkr', splitFactor: 1 / 3 },
        { date: '2026-02-04', ticker: 'ETHA',    label: 'iShares Ethereum',  type: 'buy',  qty: 400,  price: 16.20,   currency: 'USD', cost: 6480,   commission: -2.00, costBasis: 16.34, fxRate: 1.18036, source: 'ibkr', splitFactor: 1 / 3 },
        // ─── IBIT renforcements fév 2026 ───
        { date: '2026-02-03', ticker: 'IBIT',    label: 'iShares Bitcoin',   type: 'buy',  qty: 300,  price: 42.50,   currency: 'USD', cost: 12750,  commission: -1.50, costBasis: 43.30, fxRate: 1.18129, source: 'ibkr' },
        { date: '2026-02-04', ticker: 'IBIT',    label: 'iShares Bitcoin',   type: 'buy',  qty: 100,  price: 41.75,   currency: 'USD', cost: 4175,   commission: -1.00, costBasis: 41.57, fxRate: 1.18036, source: 'ibkr' },
        { date: '2026-02-04', ticker: 'IBIT',    label: 'iShares Bitcoin',   type: 'buy',  qty: 100,  price: 41.50,   currency: 'USD', cost: 4150,   commission: -1.00, costBasis: 41.57, fxRate: 1.18036, source: 'ibkr' },
        { date: '2026-02-04', ticker: 'IBIT',    label: 'iShares Bitcoin',   type: 'buy',  qty: 100,  price: 40.90,   currency: 'USD', cost: 4090,   commission: -1.00, costBasis: 41.57, fxRate: 1.18036, source: 'ibkr' },
        // ─── QQQM sell — profit-taking ───
        { date: '2026-02-24', ticker: 'QQQM', label: 'Invesco Nasdaq 100', type: 'sell', qty: 58,   price: 250.49,  currency: 'USD', proceeds: 14528, realizedPL: 3750.01, commission: -1.01, costBasis: 250.31, fxRate: 1.17745, source: 'ibkr' },
        // ─── GLE sell — vente totale ───
        { date: '2026-02-25', ticker: 'GLE',  label: 'Société Générale',  type: 'sell', qty: 200,  price: 75.34,   currency: 'EUR', proceeds: 15068, realizedPL: 4807.34, commission: -7.53, costBasis: 76.24 , source: 'ibkr' },
        // ─── WLN sell — coupure perte ───
        { date: '2026-02-25', ticker: 'WLN',  label: 'Worldline',         type: 'sell', qty: 3000, price: 1.475,   currency: 'EUR', proceeds: 4425,  realizedPL: -3202,   commission: -3.00, costBasis: 1.4435 , source: 'ibkr', splitFactor: 1 / 40 },
        // ─── EDEN ventes finales (2 lots) ───
        { date: '2026-02-26', ticker: 'EDEN', label: 'Edenred',           type: 'sell', qty: 600,  price: 19.38,   currency: 'EUR', proceeds: 11628, realizedPL: -353.80, commission: -5.81, costBasis: 19.59 , source: 'ibkr' },
        { date: '2026-02-26', ticker: 'EDEN', label: 'Edenred',           type: 'sell', qty: 800,  price: 19.45,   currency: 'EUR', proceeds: 15560, realizedPL: 173.73,  commission: -7.78, costBasis: 19.59 , source: 'ibkr' },
        // Total EDEN P/L: 110.96 + 242.89 + 395.81 - 353.80 + 173.73 = +569.59
        // ─── NXI sell — vente totale ───
        { date: '2026-02-27', ticker: 'NXI',  label: 'Nexity',            type: 'sell', qty: 2000, price: 9.62,    currency: 'EUR', proceeds: 19240, realizedPL: 399.58,  commission: -9.62, costBasis: 9.535 , source: 'ibkr' },
        // ─── DG vente partielle (100/200) — 17 mars 2026 ───
        { date: '2026-03-17', ticker: 'DG.PA',  label: 'Vinci',             type: 'sell', qty: 40,   price: 131.20,  currency: 'EUR', proceeds: 5248,  realizedPL: 349.60,  commission: -3.00, costBasis: 122.46 , source: 'ibkr' },  // 40×(131.20-122.46)
        { date: '2026-03-17', ticker: 'DG.PA',  label: 'Vinci',             type: 'sell', qty: 60,   price: 131.20,  currency: 'EUR', proceeds: 7872,  realizedPL: 524.40,  commission: -3.56, costBasis: 122.46 , source: 'ibkr' },  // 60×(131.20-122.46)
        // ─── DG (Vinci) — solde position 8 avr 2026 ───
        { date: '2026-04-08', ticker: 'DG.PA',  label: 'Vinci',             type: 'sell', qty: 100,  price: 136.65,  currency: 'EUR', proceeds: 13665, realizedPL: 1419.00, commission: -6.83, costBasis: 122.46 , source: 'ibkr' },  // 100×(136.65-122.46)

        // ─── VWCE (Vanguard FTSE All-World, Acc, Xetra) — position ouverte 1er sept 2026 ───
        { date: '2026-09-01', ticker: 'VWCE.DE', label: 'Vanguard FTSE All-World', type: 'buy', qty: 50, price: 166.86, currency: 'EUR', cost: 8343, commission: -4.17, costBasis: 166.94, source: 'ibkr' },
        { date: '2026-11-06', ticker: 'VWCE.DE', label: 'Vanguard FTSE All-World', type: 'buy', qty: 100, price: 164.22, currency: 'EUR', cost: 16422, commission: -8.21, costBasis: 164.30, source: 'ibkr' },  // v587 — connecteur IBKR : IBIS2, limite 164,22, 13:04 UTC
        { date: '2026-11-09', ticker: 'AIR.PA',  label: 'Airbus',            type: 'sell', qty: 50,   price: 202.70,  currency: 'EUR', proceeds: 10135, realizedPL: 622.75,  commission: -5.07, costBasis: 190.245, source: 'ibkr' },  // v602 — connecteur IBKR : SBF 12:49 UTC, limite 202,70, 3 exécutions (6 + 5 + 39), commission 5,0675 ; 50×(202,70−190,245) ; IBKR réalisé net de commission 617,68
        { date: '2026-11-10', ticker: 'AIR.PA',  label: 'Airbus',            type: 'sell', qty: 40,   price: 209.45,  currency: 'EUR', proceeds: 8378, realizedPL: 768.20,  commission: -4.19, costBasis: 190.245, source: 'ibkr' },  // v604 — connecteur IBKR : Xetra (IBIS) 08:05 UTC, limite 209,45, 2 exécutions (18 + 22), commission 4,189 ; 40×(209,45−190,245) au coût moyen. IBKR déclare 848,72 net (852,91 brut, PRU 188,127) : écart de 84,71 € sur cette vente, 317,70 € sur la ligne entière, non expliqué (le 09/11, IBKR réalisait encore au PRU 190,245)
        { date: '2026-11-18', ticker: 'NVDA',    label: 'NVIDIA',            type: 'buy',  qty: 120,  price: 150.838, currency: 'USD', cost: 18100.57, commission: -1.00, costBasis: 150.85, fxRate: 1.09758, source: 'ibkr' },  // v613 — connecteur IBKR : DARK 20:34 UTC, limite 150,84, 2 exécutions (100 × 150,838 + 20 × 150,8385), commission 1,0004 USD
        { date: '2026-11-20', ticker: 'ANAU.PA', label: 'BNP Paribas Easy Nasdaq 100', type: 'buy', qty: 500, price: 20.045, currency: 'EUR', cost: 10022.5, commission: -5.01, costBasis: 20.055, source: 'ibkr' },  // v613 — connecteur IBKR : GETTEX2 20:07 UTC, limite 20,045, commission 5,01
        { date: '2026-11-30', ticker: 'ANAU.PA', label: 'BNP Paribas Easy Nasdaq 100', type: 'buy', qty: 500, price: 21.51, currency: 'EUR', cost: 10755, commission: -6.88, costBasis: 21.524, source: 'ibkr' },  // v615 — connecteur IBKR : SBF 12:00 UTC, limite 21,51, 2 exécutions (200 + 300), commissions 3,75 + 3,1275
        // v623 — connecteur IBKR, transactions de décembre 2026 (« MONTH_TO_DATE », lu le 13/12) : prix, commissions et heures exacts.
        { date: '2026-12-03', ticker: 'IBIT',    label: 'iShares Bitcoin',   type: 'buy',  qty: 400,  price: 28.93,   currency: 'USD', cost: 11572,    commission: -2.00, costBasis: 28.935, fxRate: 1.08441, source: 'ibkr' },  // NASDAQ 20:00 UTC, 390 + 10 (1,00117 + 1,00003 USD de commission)
        { date: '2026-12-07', ticker: 'VWCE.DE', label: 'Vanguard FTSE All-World', type: 'buy', qty: 50, price: 166.96, currency: 'EUR', cost: 8348,     commission: -4.17, costBasis: 167.04, source: 'ibkr' },  // IBIS2 15:09 UTC
        { date: '2026-12-07', ticker: 'NVDA',    label: 'NVIDIA',            type: 'buy',  qty: 50,   price: 130.57,  currency: 'USD', cost: 6528.5,   commission: -1.00, costBasis: 130.59, fxRate: 1.08216, source: 'ibkr' },  // ISLAND 15:47 UTC
        { date: '2026-12-10', ticker: 'NVDA',    label: 'NVIDIA',            type: 'buy',  qty: 50,   price: 126.045, currency: 'USD', cost: 6302.25,  commission: -1.00, costBasis: 126.065, fxRate: 1.08921, source: 'ibkr' },  // IBKRATS 18:46 UTC
        { date: '2026-12-11', ticker: 'VWCE.DE', label: 'Vanguard FTSE All-World', type: 'buy', qty: 100, price: 161.62, currency: 'EUR', cost: 16162,    commission: -8.08, costBasis: 161.70, source: 'ibkr' },  // IBIS2 09:04 UTC
        { date: '2026-10-26', ticker: 'VWCE.DE', label: 'Vanguard FTSE All-World', type: 'buy', qty: 20, price: 170.14, currency: 'EUR', cost: 3402.8, commission: -3.00, costBasis: 170.29, source: 'ibkr' },  // v569 — connecteur IBKR : IBIS2, limite 170,14, commission 3 €
        { date: '2026-10-30', ticker: 'GOOGL',   label: 'Alphabet',                type: 'buy', qty: 40, price: 281.00, currency: 'USD', cost: 11240,  commission: -1.00, costBasis: 281.03, fxRate: 1.11828, source: 'ibkr' },  // v569 — connecteur IBKR : ISLAND, limite 281, commission 1,00 USD  // connecteur IBKR : IBIS2, limite 166,86, commission 4,1715 € ; PRU IBKR 166,94343 (commission incluse)

        // ═══════════════════════════════════════════════════
        //  FX TRADES — conversions de devises & carry trade
        // ═══════════════════════════════════════════════════

        // ─── EUR→USD conversion initiale avr 2025 ───
        { date: '2025-04-21', ticker: 'EUR.USD', label: 'EUR→USD',            type: 'fx', qty: 10000,  price: 1.1498,  currency: 'EUR', targetAmount: 11498,  targetCurrency: 'USD', commission: -1.74, note: 'Conversion EUR→USD pour achats US' , source: 'ibkr' },
        // ─── EUR→AED conversions oct/nov 2025 ───
        { date: '2025-10-22', ticker: 'EUR.AED', label: 'EUR→AED',            type: 'fx', qty: 2350,   price: 4.25505, currency: 'EUR', targetAmount: 9999,   targetCurrency: 'AED', commission: -1.72 , source: 'ibkr' },
        { date: '2025-10-22', ticker: 'EUR.AED', label: 'EUR→AED',            type: 'fx', qty: 23482,  price: 4.2584,  currency: 'EUR', targetAmount: 99996,  targetCurrency: 'AED', commission: -1.72 , source: 'ibkr' },
        { date: '2025-11-03', ticker: 'EUR.AED', label: 'EUR→AED',            type: 'fx', qty: 20074,  price: 4.23425, currency: 'EUR', targetAmount: 84998,  targetCurrency: 'AED', commission: -1.74 , source: 'ibkr' },
        // ─── JPY carry trade — short JPY jan/fév 2026 ───
        { date: '2026-01-09', ticker: 'EUR.JPY', label: 'EUR→JPY (short)',    type: 'fx', qty: 14000,  price: 183.88,  currency: 'EUR', jpyAmount: -2574320,  commission: -1.72, note: 'Short JPY — carry trade' , source: 'ibkr' },
        { date: '2026-02-06', ticker: 'EUR.JPY', label: 'EUR→JPY (short)',    type: 'fx', qty: 33000,  price: 185.452, currency: 'EUR', jpyAmount: -6119916,  commission: -1.70, note: 'Short JPY — carry trade' , source: 'ibkr' },
        { date: '2026-02-06', ticker: 'USD.JPY', label: 'USD→JPY (short)',    type: 'fx', qty: 73700,  price: 157.067, currency: 'USD', jpyAmount: -11575838, commission: -1.70, note: 'Short JPY — carry trade' , source: 'ibkr' },
        // ─── JPY deleverage 10 mars 2026 ───
        { date: '2026-03-10', ticker: 'EUR.JPY', label: 'EUR→JPY (deleverage)', type: 'fx', qty: 65926, price: 183.595, currency: 'EUR', jpyAmount: 12103684, commission: -1.72, note: 'Rachat JPY short' , source: 'ibkr' },
        { date: '2026-03-10', ticker: 'USD.JPY', label: 'USD→JPY (deleverage)', type: 'fx', qty: 14480, price: 158.090, currency: 'USD', jpyAmount: 2289143,  commission: -1.72, note: 'Rachat JPY short' , source: 'ibkr' },
        // ─── JPY deleverage 18 mars 2026 ───
        { date: '2026-03-18', ticker: 'EUR.JPY', label: 'EUR→JPY (deleverage)', type: 'fx', qty: 13111, price: 183.545, currency: 'EUR', jpyAmount: 2406458,  commission: -1.73, note: 'Rachat JPY short — deleverage' , source: 'ibkr' },
        // ─── JPY deleverage 8 avr 2026 ───
        { date: '2026-04-08', ticker: 'EUR.JPY', label: 'EUR→JPY (deleverage)', type: 'fx', qty: 11679, price: 185.060, currency: 'EUR', jpyAmount: 2161316,  commission: -1.74, note: 'Rachat JPY short — deleverage (correctif audit 30/08 : la commission relevée, 319,17, est en JPY comme sur tous les autres FX ; saisie en EUR elle pesait 319 € au lieu de 1,74 € et représentait 58 % du total des commissions affiché)' , source: 'ibkr' },
        // ─── EUR→USD 18 nov 2026 : financer les 120 NVDA et solder le débit USD ───
        { date: '2026-11-18', ticker: 'EUR.USD', label: 'EUR→USD',            type: 'fx', qty: 24246.97, price: 1.09758, currency: 'EUR', targetAmount: 26612.99, targetCurrency: 'USD', commission: -1.81, note: 'v613 — connecteur IBKR : IDEALPRO 20:39 UTC ; commission 1,98 USD, débitée en EUR (le cash USD reste à 0)', source: 'ibkr' },
        { date: '2026-12-11', ticker: 'EUR.USD', label: 'EUR→USD',            type: 'fx', qty: 19863, price: 1.08200, currency: 'EUR', targetAmount: 21491.80, targetCurrency: 'USD', commission: -1.85, note: 'v623 — connecteur IBKR : IDEALPRO 13:08 UTC, 19 560 € à 1,0820 + 303 € à 1,0821 ; commission 2 USD débitée en USD (1,85 €)', source: 'ibkr' },
        { date: '2026-08-28', ticker: 'EUR.JPY', label: 'EUR→JPY (deleverage)', type: 'fx', qty: 4571, price: 185.925, currency: 'EUR', jpyAmount: 849863,  commission: -1.72, note: 'Rachat JPY short — deleverage (connecteur ; commission 318,8 JPY ≈ 1,72 €)' , source: 'ibkr' },
      ],
    },

    // ──────────────────────────────────────────────────────
    // SGTM (Société Générale Maroc) — Bourse Casablanca
    // Ticker: SGTM.MA (code ISIN: MA0000011214)
    // Propriétaire : Amine | Lieu acquisition : IPO déc 2025
    // ──────────────────────────────────────────────────────
    // Prix: disponible sur casablanca-bourse.com
    // Mise à jour : voir market.sgtmPriceMAD (MAD) + market.sgtmCostBasisMAD
    sgtm: { shares: 32 },   // 32 actions SGTM — prix unitaire dans market.sgtmPriceMAD

    // ════════════════════════════════════════════════════════
    // IMMOBILIER — Propriétés & valeurs estimées
    // ════════════════════════════════════════════════════════
    // CRD = Capital Restant Dû (solde emprunt, depuis tableau amort)
    // value = estimation conservatrice marché (mise à jour septembre 2025)
    // valueDate = date estimation (YYYY-MM)
    //
    // Mise à jour:
    //   1. CRD: vérifier dans tableau d'amortissement prêts (BP, AL, LCL)
    //   2. value: MeilleursAgents + efficity moyenne × surface m²
    //   3. loyers: vérifier LRAR + encaissements mensuels
    // ──────────────────────────────────────────────────────
    immo: {
      // Vitry — bail nu 3 ans : 600 € HC + 100 € de provisions (700 € CC), stationnement inclus.
      // Ancien bail conservé comme source documentaire ; les encaissements indiqués par le
      // propriétaire le 11/11/2026 priment pour les flux dès le 01/10/2026. Nouveau contrat
      // et ventilation HC/provisions à obtenir. Dépôt de garantie : pas un revenu.
      vitry: { value: 280000, valueDate: '2026-08', crd: 268061, loyerHC: 600, chargesLocataire: 100,
               loyerDeclare: 600,
               // Déclaration du propriétaire du 11/11/2026 : flux réels, distincts de l'ancien bail.
               // La ventilation HC/provisions du nouveau contrat n'est pas confirmée.
               encaissements: { depuis: '2026-10-01', mensuel: 1200, contrat: 750, cash: 450,
                 source: 'Propriétaire — 11/11/2026', provisionsAConfirmer: true,
                 historiqueAvant: 'Même total mensuel, entièrement en cash ; date de début non précisée.',
                 remarqueFiscale: 'Traitement non imposable demandé pour la part en cash : règle non vérifiée, non appliquée aux calculs.' },
               bail: { debut: '2026-10-10', dateEffetAConfirmer: true, fin: '2029-10-09', type: 'nu', depotGarantie: 600,
                       prorataOct2026: { hc: 425.81, provisions: 70.97 },
                       irl: { revision: '10-10', indiceRef: 'T2-2026' },
                       // Option clause 17-1 II (loyer 750 HC après travaux, au plus tard fin 2027) —
                       // désactivée par défaut : NE PAS l'inclure dans le prévisionnel.
                       optionTravaux: { active: false, loyerHC: 750, clause: '17-1 II', echeance: '2027-12' } } }, // CRD mis à jour 31/03/2026 (AL 35208 + PTZ 60000 + BP 172853)
      // value: 280K = analyse DVF complète 27/08/2026 (2 665 mutations Vitry 2021-2025) :
      // 4 179€/m², convergence de 3 mesures (reventes 500m 2025 = 4 180, T3 Ardoines 2025 = 4 187,
      // comparables 2023-25 = 4 145). Fourchette 275-295K, biais BAISSIER (94 à −0,4%/an,
      // ~4 800 logements libres concurrents 2026-2028, M15 reporté automne 2027).
      // Clause SADEV = coût de liquidité, PAS de décote prix (vérifié DVF). Réf : Notion
      // « Analyse marché Vitry — tout DVF 2021-2025 ».
      // v477 : valueDate 2026-08 = ancrage DVF (l'appréciation phasée capitalise depuis cette date).
      // Achat à 275K grâce TVA 5.5% — valeur marché supérieure au prix payé
      // MeilleursAgents quartier Ardoines : 4 259€/m² (ancien moyen)
      // Prime neuf limitée à +5-8% car quartier encore en chantier :
      //   - gare L15 Les Ardoines en travaux (pas encore opérationnelle)
      //   - peu de commerces, ZAC en construction
      //   - offre massive (8K logements neufs) qui plafonne les prix
      // → 4 259 × 1.05 ≈ 4 470€/m² = 300K (conservateur)
    },

    // ──────────────────────────────────────────────────────
    // VÉHICULES — valeur estimée revente
    // ──────────────────────────────────────────────────────
    vehicles: { cayenne: 45000, mercedes: 10000 },   // mis à jour 8 Mar 2026

    // ════════════════════════════════════════════════════════
    // CRÉANCES — Argent à recevoir (dettes d'autrui)
    // ════════════════════════════════════════════════════════
    // Utilisation: Assets actifs incluent créances garanties (P=1.0)
    // Exclus: créances incertaines (P<1.0) ou statut en_retard
    //
    // Structure de chaque créance:
    //   - label: description claire
    //   - amount: montant EUR/MAD
    //   - currency: EUR ou MAD
    //   - type: 'pro' (professionnel) ou 'perso' (personnel)
    //   - guaranteed: true/false = degré certitude
    //   - probability: 0.7 = 70% chances récupération (si non garantie)
    //   - delayDays: délai estimé avant paiement
    //   - status: en_cours | relancé | en_retard | recouvré | litige
    //   - dueDate: échéance (YYYY-MM-DD)
    //   - lastContact: date dernier contact
    //   - payments: historique des paiements partiels
    //   - notes: contexte/explications
    // ──────────────────────────────────────────────────────
    creances: {
      // Encaissement attendu (v589) : le client SAP & Tax paie en général vers l'échéance + 10 jours.
      // Cette date sert de PRÉVISION et de seuil d'alerte ; elle ne fabrique aucun paiement et ne
      // retire aucune créance du patrimoine. Seul un paiement constaté (`payments`) solde une facture.
      encaissementAttendu: { idPrefixes: ['INVSNT', 'ACCSNT'], graceDaysAfterDue: 10 },
      items: [
        // ── CRÉANCES PROFESSIONNELLES (2 items) ──
        // Sources: factures, notes de frais, baux locatifs
        //
        // ── CRÉANCES PERSONNELLES (4 items) ──
        // Sources: emprunts familiaux, avances remboursables
        // INVSNT001 — SAP & Tax janv (20j × 910€) — PAYÉ
        { id: 'INVSNT001', label: 'SAP & Tax — INVSNT001 (janv, 20j × 910€)', amount: 18200, currency: 'EUR', type: 'pro', guaranteed: true, probability: 1.0, delayDays: 45, status: 'recouvré', dueDate: '2026-04-15', lastContact: '2026-04-12', payments: [{ amount: 18200, date: '2026-04-12', currency: 'EUR' }], notes: 'Facture payée' },
        // INVSNT002 — SAP & Tax fév — SOLDÉ (seule créance SAP & Tax en cours = INVSNT006, confirmé 13/07/2026)
        { id: 'INVSNT002', label: 'SAP & Tax — INVSNT002 (fév, 20j × 910€)', amount: 18200, currency: 'EUR', type: 'pro', guaranteed: true, probability: 1.0, delayDays: 30, status: 'recouvré', dueDate: '2026-04-01', lastContact: '2026-07-13', payments: [{ amount: 18200, date: '2026-04-01', currency: 'EUR' }], notes: 'Soldé — encaissé (cash à jour 13/07/2026).' },
        // INVSNT003 — SAP & Tax mars — SOLDÉ
        { id: 'INVSNT003', label: 'SAP & Tax — INVSNT003 (mars, 21.5j × 910€)', amount: 19565, currency: 'EUR', type: 'pro', guaranteed: true, probability: 1.0, delayDays: 30, status: 'recouvré', dueDate: '2026-05-01', lastContact: '2026-07-13', payments: [{ amount: 19565, date: '2026-05-01', currency: 'EUR' }], notes: 'Soldé — encaissé (cash à jour 13/07/2026).' },
        // INVSNT006 — SAP & Tax (facture 01/06/2026) — SOLDÉ (constaté 19/09/2026)
        { id: 'INVSNT006', label: 'SAP & Tax — INVSNT006 (15j × 910€ + frais Melbourne/Paris)', amount: 19124.79, currency: 'EUR', type: 'pro', emiseLe: '2026-06-01', guaranteed: true, probability: 1.0, delayDays: 30, status: 'recouvré', dueDate: '2026-07-01', lastContact: '2026-09-19', payments: [{ amount: 19124.79, date: '2026-09-19', currency: 'EUR' }], notes: 'Payée — constaté le 19/09/2026 (date d\'encaissement exacte non relevée ; cash à jour au 19/09). Facture 01/06/2026 : SAP FICO 15j×910 = 13 650 + Melbourne 4 684,38 + Paris 790,41 = 19 124,79 (TVA 0). Échéance 01/07/2026 (30j). Client SAP & Tax (L\'Oréal).' },
        // INVSNT007 — PAYÉE (constaté 19/09/2026). INVSNT008 — émise, NON ENCAISSÉE.
        // Le client paie en général ~1 mois après l'échéance de facture, vers le 3-4 du mois suivant.
        // Elles manquaient au registre : jusqu'ici INVSNT006 était présentée comme la SEULE
        // créance pro en cours, alors que deux factures postérieures avaient été émises. Le
        // registre était donc incomplet de 33 215 EUR.
        // Preuves archivées dans Notion (PDF original, texte extrait, lien e-mail) :
        //   INVSNT007 : app.notion.com/p/3d20b87c704481ff969af7ff7dda25bd
        //   INVSNT008 : app.notion.com/p/3d20b87c7044816e9b3bce7581fb0e77
        // `payments: []` : aucune date de règlement n'est connue, aucune n'est inventée.
        // Vérifié avant ajout : aucun encaissement de 18 655 ni 14 560 EUR n'existe déjà dans
        // les données — pas de double comptage avec le cash.
        { id: 'INVSNT007', label: 'SAP & Tax — INVSNT007 (facture 01/08/2026)', amount: 18655, currency: 'EUR', type: 'pro', emiseLe: '2026-08-01', guaranteed: true, probability: 1.0, delayDays: 30, status: 'recouvré', dueDate: '2026-09-01', lastContact: '2026-09-19', payments: [{ amount: 18655, date: '2026-09-19', currency: 'EUR' }], notes: 'Payée — constaté le 19/09/2026 (date d\'encaissement exacte non relevée ; cash à jour au 19/09). Facture 01/08/2026, échéance 01/09/2026 (30j). Statut Notion : En cours. Preuve : Notion 3d20b87c704481ff969af7ff7dda25bd.' },
        { id: 'INVSNT008', label: 'SAP & Tax — INVSNT008 (facture 01/09/2026, août, 16j × 910€)', amount: 14560, currency: 'EUR', type: 'pro', emiseLe: '2026-09-01', guaranteed: true, probability: 1.0, delayDays: 30, status: 'recouvré', dueDate: '2026-10-01', lastContact: '2026-10-09', payments: [{ amount: 14560, date: '2026-10-09', currency: 'EUR' }], notes: 'Payée — confirmé par Amine le 09/10/2026 (date d\'encaissement exacte non relevée). Encaissée par Bairok ; Bairok a versé 50 000 AED de salaire à Amine le 09/10 (relevé Mashreq). Preuve facture : Notion 3d20b87c7044816e9b3bce7581fb0e77.' },
        // Accrual septembre 2026 — travaillé, PAS ENCORE FACTURÉ (facture attendue 01/10, encaissement ~03-04/11).
        // Jours = timesheet Notion « Timesheet 2026 - LOREAL / NEO » : 01-04, 07-11, 14-18/09 = 14 j × 910 € (arrêté au 18/09).
        // INVSNT009 remplace l'accrual de septembre (14 j au 18/09) : 21 jours facturés (confirmé 09/10/2026).
        // v589 — payée le 03/11/2026 : 19 085 € crédités sur iBanq (Bairok), 25 € de frais de paiement
        // international retenus par l'émetteur (explication d'Amine). Facture soldée : 19 085 + 25 = 19 110.
        { id: 'INVSNT009', label: 'SAP & Tax — INVSNT009 (facture 01/10/2026, septembre, 21j × 910€)', amount: 19110, currency: 'EUR', type: 'pro', emiseLe: '2026-10-01', guaranteed: true, probability: 1.0, delayDays: 30, status: 'recouvré', dueDate: '2026-11-01', lastContact: '2026-11-03', payments: [{ amount: 19085, frais: 25, date: '2026-11-03', at: '2026-11-03T12:45:00Z', currency: 'EUR', compteCredite: 'ibanqBairok', rapprochement: 'à rapprocher', source: 'Notification IFX Payments du 03/11/2026 « Confirmation of credit EUR 19085 », donneur d\'ordre SAP AND TAX LTD, réf. INVSNT009, transaction 12:45 UTC — extrait vérifié lors de l\'audit du 07/11/2026' }], notes: 'Facture du 01/10/2026 : 21 jours × 910 € = 19 110 € HT, TVA 0, échéance 01/11/2026. Soldée le 03/11/2026 : crédit net 19 085 € sur iBanq + 25 € de frais de paiement international. Crédit à rapprocher d\'un relevé iBanq postérieur au 31/10.' },
        // v589 — INVSNT010 remplace l'accrual ACCSNT10 (v584) : même montant, même période (octobre).
        // Facture du 01/11/2026 envoyée le 04/11/2026 à 02:17 (Dubaï) depuis la boîte de Bairok.
        { id: 'INVSNT010', label: 'SAP & Tax — INVSNT010 (facture 01/11/2026, octobre, 13j × 910€)', amount: 11830, currency: 'EUR', type: 'pro', emiseLe: '2026-11-01', envoyeeLe: '2026-11-04', statutFacture: 'envoyée', guaranteed: true, probability: 1.0, delayDays: 30, status: 'recouvré', dueDate: '2026-12-01', lastContact: '2026-11-04', payments: [{ amount: 11818, frais: 12, date: '2026-12-07', at: '2026-12-07T10:15:00Z', currency: 'EUR', compteCredite: 'ibanqBairok', rapprochement: 'à rapprocher', source: 'Notification IFX Payments du 07/12/2026 « Confirmation of credit EUR 11818 », donneur d\'ordre SAP AND TAX LTD, réf. INVSNT010, transaction 10:15 UTC' }], notes: 'v623 — encaissée le 07/12/2026 (11 818 €, 12 € de frais). Facture INVSNT010 (PDF contrôlé lors de l\'audit du 07/11/2026) : période octobre 2026, 13 jours × 910 € = 11 830 € HT, TVA 0, échéance imprimée 01/12/2026. Envoyée à Igal le 04/11/2026. Encaissement non constaté. Remplace la provision ACCSNT10.' },
        // Malt — frais déplacement désormais facturés dans INVSNT006 (Melbourne + Paris) → plus en créance séparée
        { id: 'CREB01', label: 'Malt — Frais déplacement NZ', amount: 4847, currency: 'EUR', type: 'pro', guaranteed: true, probability: 1.0, delayDays: 30, status: 'recouvré', dueDate: '2026-04-15', lastContact: '2026-07-13', payments: [{ amount: 4847, date: '2026-06-01', currency: 'EUR' }], notes: 'Frais déplacement consolidés/facturés dans INVSNT006 — plus en créance séparée.' },
        // Loyers impayés janv + fév → PAYÉS le 12/04/2026
        { id: 'CREB02', label: 'Loyers impayés (Janv + Fév)', amount: 2400, currency: 'EUR', type: 'pro', guaranteed: true, probability: 1.0, status: 'recouvré', dueDate: '2026-03-01', lastContact: '2026-04-12', payments: [{ amount: 2400, date: '2026-04-12', currency: 'EUR' }], notes: 'Loyers janv+fév payés le 12/04/2026' },
        { id: 'CREP01', label: 'Kenza', amount: 200000, currency: 'MAD', type: 'perso', guaranteed: true, probability: 1.0, status: 'en_cours', dueDate: '2026-12-31', lastContact: '2026-02-15', payments: [], notes: 'Remboursement prévu après vente terrain' },
        // Mehdi — 30 000 MAD existant + avance 1 000 EUR du 12/04/2026
        { id: 'CREP03', label: 'Mehdi', amount: 30000, currency: 'MAD', type: 'perso', guaranteed: true, probability: 1.0, status: 'recouvré', dueDate: '2026-09-30', lastContact: '2026-08-28', payments: [{ amount: 30000, date: '2026-08-28', currency: 'MAD' }], notes: 'Réglé (28/08/2026)' },
        { id: 'CREP04', label: 'Mehdi — avance', amount: 1000, currency: 'EUR', type: 'perso', guaranteed: true, probability: 1.0, status: 'recouvré', dueDate: '2026-06-30', lastContact: '2026-08-28', payments: [{ amount: 1000, date: '2026-08-28', currency: 'EUR' }], notes: 'Avance de 1000€ le 12/04/2026 — réglée (28/08/2026)' },
        // v548 (19/09/2026) — Aby/Abdelkader = une seule personne. Reste dû : 20 000 MAD + 1 860 EUR
        // (remplace les 3 lignes Abdelkader 55 000 MAD / Aby 20 000 MAD / Aby 4 600 EUR) ; échéance non convenue (placeholder fin d'année)
        { id: 'CREP06', label: 'Aby (Abdelkader)', amount: 20000, currency: 'MAD', type: 'perso', guaranteed: false, probability: 1.0, status: 'en_cours', dueDate: '2026-12-31', lastContact: '2026-09-19', payments: [], notes: 'Échéance non convenue — placeholder 31/12' },
        { id: 'CREP07', label: 'Aby (Abdelkader) — EUR', amount: 1860, currency: 'EUR', type: 'perso', guaranteed: false, probability: 1.0, status: 'en_cours', dueDate: '2026-12-31', lastContact: '2026-09-19', payments: [], notes: 'Échéance non convenue — placeholder 31/12' },
        // v484 — DETTE (montant négatif, sommé linéairement dans recvPersonal) : Mehdi a prêté
        // 100K MAD à Amine (« il me les a prêtés et je les ai utilisés ») — à rembourser.
        { id: 'CREP08', label: 'Dette envers Mehdi (emprunt 100K MAD à rembourser)', amount: -100000, currency: 'MAD', type: 'perso', guaranteed: true, probability: 1.0, status: 'recouvré', dueDate: null, lastContact: '2026-10-09', payments: [{ amount: -100000, date: '2026-10-09', currency: 'MAD' }], notes: 'Remboursée depuis Attijari (déclaratif Amine le 09/10/2026 ; date exacte du virement non relevée, entre le 19/09 et le 09/10). Neutre sur le patrimoine : le cash et la dette baissent ensemble.' },
        // v577 — nouvelle DETTE envers Mehdi (déclaratif Amine le 31/10/2026) : 120 000 MAD, en cours.
        // Montant négatif = Amine doit. Date et forme du prêt non précisées ; échéance non convenue.
        { id: 'CREP10', label: 'Dette envers Mehdi (emprunt 120K MAD à rembourser)', amount: -120000, currency: 'MAD', type: 'perso', guaranteed: true, probability: 1.0, status: 'en_cours', dueDate: null, lastContact: '2026-10-31', payments: [], contracteeLe: '2026-10-23', enregistreeLe: '2026-10-31T10:51:48Z', notes: 'Déclarée par Amine le 31/10/2026. Les 100 000 MAD versés au guichet Attijari le 23/10 viennent de ce prêt (confirmé par Amine le 31/10) ; les 20 000 restants ont été dépensés (confirmé par Amine le 01/11) ; échéance non convenue.' },
        { id: 'CREP05', label: 'Akram', amount: 1500, currency: 'EUR', type: 'perso', guaranteed: false, probability: 1.0, status: 'recouvré', dueDate: '2026-01-31', lastContact: '2026-08-28', payments: [{ amount: 1500, date: '2026-08-28', currency: 'EUR' }], notes: 'Réglé (28/08/2026)' },
        // Anas — ancien prêt remboursé le 7 mars 2026. Nouvelle créance déclarée le 19/09/2026 : 3 600 EUR.
        { id: 'CREP09', label: 'Anas', amount: 3600, currency: 'EUR', type: 'perso', guaranteed: false, probability: 1.0, status: 'en_cours', dueDate: '2026-12-31', lastContact: '2026-09-19', payments: [], notes: 'Échéance non convenue — placeholder 31/12' },
        // v595 — loyer du logement payé à l'année le 07/11/2026 (déclaré par Amine) : 145 000 AED de loyer et 7 250 de frais d'agence sont des DÉPENSES ; seul le dépôt de garantie (5 %) est récupérable en fin de bail. Échéance = fin de bail estimée à un an ; probabilité 0,9 (retenues possibles à la sortie).
        { id: 'CREP11', label: 'Dépôt de garantie — logement (EAU)', amount: 7250, currency: 'AED', type: 'perso', guaranteed: true, probability: 0.9, status: 'en_cours', dueDate: '2027-11-07', lastContact: '2026-11-07', payments: [], notes: '5 % de 145 000 AED, versé au bailleur avec le loyer annuel le 06/11/2026 (virement Wio de 152 250 AED) ; restitué en fin de bail (date de fin à confirmer)' },
      ],
    },

    // ──────────────────────────────────────────────────────
    // DEGIRO (fermé avril 2025 — toutes positions liquidées)
    // Source de vérité: Rapports annuels DEGIRO 2019-2025 (PDFs)
    // ──────────────────────────────────────────────────────
    degiro: {
      closed: true,
      closedDate: '2025-04-14',   // dernier gros retrait ; le compte est ramené à 0,00 € le 27/06/2025
      // ══════════════════════════════════════════════════════════════════════════════
      // ARCHIVE RGPD DEGIRO du 28/09/2026 (v551) — source de vérité des flux
      // ══════════════════════════════════════════════════════════════════════════════
      // 17 PDF / 117 pages reçus de flatexDEGIRO après demande RGPD (art. 15 et 20) :
      // relevé de compte et transactions 10/01/2020 → 30/06/2025, rapports annuels
      // 2019-2025, relevés de portefeuille aux 31/12/2020-2024, 06 et 07/04/2025, plus un
      // relevé de compte daté du 25/09/2026 (fichier mal nommé « Portfolio 31-12-2029.pdf »,
      // son contenu porte « Compte 2026-09-25 » : AUCUNE position, AUCUN titre transféré
      // vers un autre compte — le compte est bien vide et clos).
      // Fiche Notion : « DEGIRO — compte français — archive RGPD du 28 septembre 2026 ».
      archiveRGPD: {
        recueLe: '2026-09-28',
        periodeReleve: { debut: '2020-01-10', fin: '2025-06-30' },
        releveFinal: { dateContenu: '2026-09-25', nomFichier: 'Portfolio 31-12-2029.pdf', positions: 0, valeurEUR: 0 },
      },
      // Total réalisé = somme gains - pertes toutes années
      // 2020: 7.06 + 2021: 9253.27 + 2023: -2520.48 + 2025: 43446.96 = 50186.81
      totalRealizedPL: 50186.81,  // EUR — gains/pertes trading uniquement (KPIs)

      // Total P&L complet = ce que le compte a RENDU de plus qu'il n'a reçu. Le compte étant
      // clos et vidé, l'identité est exacte : retraits(76 237,57) − dépôts(25 650,02) = 50 587,55.
      // La v550 portait 50 664,55, obtenu en additionnant les composants des rapports annuels
      // (gains 50 186,81 + dividendes 865,47 + FX −397,39 + intérêts −10,34 + promo 20) puis en
      // DÉDUISANT les dépôts de ce total. Le relevé de compte donne les dépôts réels : l'écart de
      // 77,00 € correspond aux frais que les composants des rapports annuels n'incluent pas —
      // frais de détention d'ADR/GDR (−29,04 USD), intérêts débiteurs mensuels (−12,59 €),
      // intérêts flatex (−6,57 €) et divers frais de place (−18,31 €).
      totalPLAllComponents: 50587.55,  // EUR — retraits(76237.57) − dépôts réels(25650.02)
      ecartComposantsRapports: 77.00,  // EUR — frais hors composants des rapports annuels (ci-dessus)

      // ── Dépôts & Retraits (relevé de compte DEGIRO, archive RGPD 2026-09-28) ──
      // Positif = argent entré (« Versement de fonds »), négatif = argent sorti (« Retrait flatex »).
      // Les lignes « Degiro Cash Sweep Transfer » et « Virement vers/depuis le Compte de
      // liquidités flatex » sont des mouvements INTERNES entre le compte d'investissement DEGIRO et
      // le compte de liquidités flatex du même titulaire : elles ne créent ni ne détruisent de
      // patrimoine et ne figurent donc pas ici.
      deposits: [
        { date: '2020-01-14', amount: 0.01,     currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds — virement de contrôle (1 cent)' },
        { date: '2020-02-21', amount: 500,      currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds' },
        { date: '2020-02-24', amount: 350,      currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds' },
        { date: '2020-03-12', amount: 800,      currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds' },
        { date: '2020-04-09', amount: 5000,     currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds (1/4 du 09/04)' },
        { date: '2020-04-09', amount: 1000,     currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds (2/4 du 09/04)' },
        { date: '2020-04-09', amount: 5000,     currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds (3/4 du 09/04)' },
        { date: '2020-04-09', amount: 3000,     currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds (4/4 du 09/04)' },
        { date: '2020-04-30', amount: 10000,    currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds' },
        { date: '2025-02-28', amount: 0.01,     currency: 'EUR', fxRateAtDate: 1, label: 'Versement de fonds — virement de contrôle (1 cent)' },
        // Retraits (« Retrait flatex ») — dates et montants exacts du relevé de compte
        { date: '2021-08-10', amount: -11000,   currency: 'EUR', fxRateAtDate: 1, label: 'Retrait flatex' },
        { date: '2021-09-27', amount: -4489,    currency: 'EUR', fxRateAtDate: 1, label: 'Retrait flatex' },
        { date: '2021-09-27', amount: -180,     currency: 'EUR', fxRateAtDate: 1, label: 'Retrait flatex' },
        { date: '2023-05-03', amount: -655,     currency: 'EUR', fxRateAtDate: 1, label: 'Retrait flatex' },
        { date: '2023-07-28', amount: -5100,    currency: 'EUR', fxRateAtDate: 1, label: 'Retrait flatex' },
        { date: '2025-03-04', amount: -1903,    currency: 'EUR', fxRateAtDate: 1, label: 'Retrait flatex' },
        { date: '2025-04-14', amount: -52910.56, currency: 'EUR', fxRateAtDate: 1, label: 'Retrait flatex — produit de la liquidation du 07/04/2025' },
        { date: '2025-06-27', amount: -0.01,    currency: 'EUR', fxRateAtDate: 1, label: 'Retrait flatex — solde ramené à zéro, compte clos' },
      ],
      // Contrôles (archive RGPD) : Σ dépôts = 25 650,02 · Σ retraits = −76 237,57.
      // Les totaux par année correspondent aux annexes flatex des rapports annuels :
      // 2021 : 15 669 · 2023 : 5 755 · 2025 : 54 813,57.
      depositsTotalCheck: 25650.02,
      withdrawalsTotalCheck: -76237.57,

      // ── Résumé annuel (source: rapports annuels DEGIRO) ──
      annualSummary: {
        2019: { portfolioStart: 0, portfolioEnd: 0, gains: 0, losses: 0, netPL: 0 },
        2020: { portfolioStart: 0, portfolioEnd: 30117.82, gains: 7.06, losses: 0, netPL: 7.06 },
        2021: { portfolioStart: 30110.32, portfolioEnd: 29907.67, gains: 9253.27, losses: 0, netPL: 9253.27 },
        2022: { portfolioStart: 29907.68, portfolioEnd: 16316.15, gains: 0, losses: 0, netPL: 0 },
        2023: { portfolioStart: 16316.15, portfolioEnd: 29971.39, gains: 0, losses: 2520.48, netPL: -2520.48 },
        2024: { portfolioStart: 29971.39, portfolioEnd: 77802.18, gains: 0, losses: 0, netPL: 0 },
        2025: { portfolioStart: 77802.18, portfolioEnd: 0, gains: 43446.96, losses: 0, netPL: 43446.96 },
      },

      // ── Relevés de portefeuille (archive RGPD 2026-09-28) ──
      // Positions détenues à chaque arrêté, telles que les relevés les listent. `total` = ligne
      // « Valeur totale du portefeuille » du relevé, cash compris ; il est donc légèrement
      // supérieur au `portfolioEnd` du rapport annuel, qui ne compte que les titres.
      // Sert de trace de la reconstitution et alimente les tests ; aucun calcul n'en dépend.
      yearEndPortfolio: {
        '2020-12-31': { total: 32050.33, cashEUR: 1933.14, positions: [
          { ticker: 'INFY', isin: 'US4567881085', qty: 300, close: 16.95, currency: 'USD', valueEUR: 4162.58 },
          { ticker: 'SAP',  isin: 'US8030542042', qty: 42,  close: 130.39, currency: 'USD', valueEUR: 4482.96 },
          { ticker: 'ATO',  isin: 'FR0000051732', qty: 20,  close: 74.78, currency: 'EUR', valueEUR: 1495.60 },
          { ticker: 'EN',   isin: 'FR0000120503', qty: 50,  close: 33.65, currency: 'EUR', valueEUR: 1682.50 },
          { ticker: 'CAP',  isin: 'FR0000125338', qty: 36,  close: 126.80, currency: 'EUR', valueEUR: 4564.80 },
          { ticker: 'ACA',  isin: 'FR0000045072', qty: 140, close: 10.32, currency: 'EUR', valueEUR: 1444.80 },
          { ticker: 'FDX',  isin: 'US31428X1063', qty: 17,  close: 259.62, currency: 'USD', valueEUR: 3612.92 },
          { ticker: 'MC',   isin: 'FR0000121014', qty: 4,   close: 510.90, currency: 'EUR', valueEUR: 2043.60 },
          { ticker: 'NVDA', isin: 'US67066G1040', qty: 7,   close: 522.20, currency: 'USD', valueEUR: 2992.31 },
          { ticker: 'SPOT', isin: 'LU1778762911', qty: 2,   close: 314.65, currency: 'USD', valueEUR: 515.14 },
          { ticker: 'DIS',  isin: 'US2546871060', qty: 15,  close: 181.18, currency: 'USD', valueEUR: 2224.71 },
          { ticker: 'V',    isin: 'US92826C8394', qty: 5,   close: 218.73, currency: 'USD', valueEUR: 895.26 },
        ] },
        '2021-12-31': { total: 29954.48, cashEUR: 46.81, positions: [
          { ticker: 'INFY', isin: 'US4567881085', qty: 300, close: 25.31, currency: 'USD', valueEUR: 6676.52 },
          { ticker: 'SAP',  isin: 'US8030542042', qty: 27,  close: 140.10, currency: 'USD', valueEUR: 3326.01 },
          { ticker: 'NVDA', isin: 'US67066G1040', qty: 58,  close: 294.11, currency: 'USD', valueEUR: 14999.43 },
          { ticker: 'SPOT', isin: 'LU1778762911', qty: 2,   close: 234.03, currency: 'USD', valueEUR: 411.57 },
          { ticker: 'DIS',  isin: 'US2546871060', qty: 5,   close: 154.91, currency: 'USD', valueEUR: 681.06 },
          { ticker: 'VLTA', isin: 'US92873V1026', qty: 590, close: 7.35, currency: 'USD', valueEUR: 3813.08 },
        ] },
        '2022-12-31': { total: 16505.27, cashEUR: 189.13, positions: [
          { ticker: 'INFY', isin: 'US4567881085', qty: 300, close: 18.01, currency: 'USD', valueEUR: 5046.94 },
          { ticker: 'SAP',  isin: 'US8030542042', qty: 27,  close: 103.19, currency: 'USD', valueEUR: 2602.52 },
          { ticker: 'NVDA', isin: 'US67066G1040', qty: 58,  close: 146.14, currency: 'USD', valueEUR: 7917.54 },
          { ticker: 'SPOT', isin: 'LU1778762911', qty: 2,   close: 78.95, currency: 'USD', valueEUR: 147.49 },
          { ticker: 'DIS',  isin: 'US2546871060', qty: 5,   close: 86.88, currency: 'USD', valueEUR: 405.77 },
          { ticker: 'VLTA', isin: 'US92873V1026', qty: 590, close: 0.36, currency: 'USD', valueEUR: 195.87 },
        ] },
        '2023-12-31': { total: 30041.89, cashEUR: 71.87, positions: [
          { ticker: 'INFY', isin: 'US4567881085', qty: 300, close: 18.38, currency: 'USD', valueEUR: 4995.13 },
          { ticker: 'NVDA', isin: 'US67066G1040', qty: 54,  close: 495.22, currency: 'USD', valueEUR: 24225.47 },
          { ticker: 'SPOT', isin: 'LU1778762911', qty: 2,   close: 187.91, currency: 'USD', valueEUR: 340.46 },
          { ticker: 'DIS',  isin: 'US2546871060', qty: 5,   close: 90.29, currency: 'USD', valueEUR: 408.97 },
        ] },
        '2024-12-31': { total: 78019.69, cashEUR: 221.13, positions: [
          { ticker: 'INFY', isin: 'US4567881085', qty: 300, close: 21.92, currency: 'USD', valueEUR: 6353.21 },
          { ticker: 'NVDA', isin: 'US67066G1040', qty: 540, close: 134.29, currency: 'USD', valueEUR: 70043.78 },
          { ticker: 'SPOT', isin: 'LU1778762911', qty: 2,   close: 447.10, currency: 'USD', valueEUR: 863.71 },
          { ticker: 'DIS',  isin: 'US2546871060', qty: 5,   close: 111.37, currency: 'USD', valueEUR: 537.86 },
        ] },
        // Veille et lendemain de la liquidation : le 07/04 il ne reste que du cash.
        '2025-04-06': { total: 51332.44, cashEUR: 3.78, positions: [
          { ticker: 'INFY', isin: 'US4567881085', qty: 300, close: 16.58, currency: 'USD', valueEUR: 4567.13 },
          { ticker: 'NVDA', isin: 'US67066G1040', qty: 540, close: 94.31, currency: 'USD', valueEUR: 46761.54 },
        ] },
        '2025-04-07': { total: 52910.57, cashEUR: 52910.57, positions: [] },
        '2026-09-25': { total: 0, cashEUR: 0, positions: [] },
      },

      // ── Flux Flatex par année (compte cash lié) ──
      // `cashEnd` = annexe flatex du rapport annuel (compte de liquidités flatex seul). Le relevé de
      // portefeuille agrège en plus le fonds monétaire DEGIRO : 1 933,14 € au 31/12/2020 contre
      // 1 940,01 € ici. Les deux sont exacts, ils ne mesurent pas le même périmètre.
      flatexCashFlows: {
        2020: { cashStart: 0, cashEnd: 1940.01, deposits: 0, retraits: 0, transfersDegiro: 1943.93, interestPaid: 3.92 },
        2021: { cashStart: 1940.01, cashEnd: 46.81, deposits: 0, retraits: 15669, transfersDegiro: 13784.57, interestPaid: 6.24 },
        2022: { cashStart: 46.81, cashEnd: 194.13, deposits: 0, retraits: 0, transfersDegiro: 147.50, interestPaid: 0.18 },
        2023: { cashStart: 194.13, cashEnd: 70.51, deposits: 0, retraits: 5755, transfersDegiro: 5631.38, interestPaid: 0 },
        2024: { cashStart: 70.51, cashEnd: 217.51, deposits: 0, retraits: 0, transfersDegiro: 147.00, interestPaid: 0 },
        2025: { cashStart: 217.51, cashEnd: 0, deposits: 0, retraits: 54813.57, transfersDegiro: 54596.06, interestPaid: 0 },
      },

      // ── Coûts de change (FX) par année ──
      fxCosts: {
        2020: { autoFX: 0, manualFX: 0 },
        2021: { autoFX: -38.84, manualFX: -41.02 },
        2022: { autoFX: 0, manualFX: 0 },
        2023: { autoFX: -15.96, manualFX: -12.58 },
        2024: { autoFX: 0, manualFX: -7.18 },
        2025: { autoFX: -146.63, manualFX: -135.18 },
      },

      // ── Dividendes détaillés par année (source: rapports annuels) ──
      dividends: {
        2020: {
          gross: 256.15, withholding: 61.92, net: 194.23,
          detail: [
            { ticker: 'EN', label: 'Bouygues', gross: 85.00, wht: 23.78, country: 'FR' },
            { ticker: 'CAP', label: 'Cap Gemini', gross: 21.60, wht: 6.05, country: 'FR' },
            { ticker: 'EDEN', label: 'Edenred', gross: 23.80, wht: 6.66, country: 'FR' },
            { ticker: 'FDX', label: 'FedEx', gross: 24.19, wht: 7.26, country: 'US' },
            { ticker: 'INFY', label: 'Infosys', gross: 24.79, wht: 2.71, country: 'IN' },
            { ticker: 'MC', label: 'LVMH', gross: 8.00, wht: 2.24, country: 'FR' },
            { ticker: 'NKE', label: 'Nike', gross: 2.09, wht: 0.63, country: 'US' },
            { ticker: 'NVDA', label: 'NVIDIA', gross: 1.60, wht: 0.48, country: 'US' },
            { ticker: 'PM', label: 'Philip Morris', gross: 20.71, wht: 0.19, country: 'US' },
            { ticker: 'SAN', label: 'Sanofi', gross: 6.30, wht: 1.73, country: 'FR' },
            { ticker: 'SAP', label: 'SAP', gross: 34.15, wht: 9.01, country: 'DE' },
            { ticker: 'V', label: 'Visa', gross: 3.93, wht: 1.18, country: 'US' },
          ],
        },
        2021: {
          gross: 242.52, withholding: 48.33, net: 194.19,
          detail: [
            { ticker: 'FDX', label: 'FedEx', gross: 5.52, wht: 1.66, country: 'US' },
            { ticker: 'INFY', label: 'Infosys', gross: 103.60, wht: 11.31, country: 'IN' },
            { ticker: 'IBM', label: 'IBM', gross: 13.66, wht: 4.10, country: 'US' },
            { ticker: 'MC', label: 'LVMH', gross: 64.00, wht: 16.96, country: 'FR' },
            { ticker: 'NVDA', label: 'NVIDIA', gross: 5.92, wht: 1.18, country: 'US' },
            { ticker: 'SAP', label: 'SAP', gross: 49.80, wht: 13.13, country: 'DE' },
          ],
        },
        2022: {
          gross: 190.97, withholding: 32.04, net: 158.93,
          detail: [
            { ticker: 'INFY', label: 'Infosys', gross: 116.46, wht: 12.71, country: 'IN' },
            { ticker: 'NVDA', label: 'NVIDIA', gross: 8.89, wht: 2.03, country: 'US' },
            { ticker: 'SAP', label: 'SAP', gross: 65.62, wht: 17.30, country: 'DE' },
          ],
        },
        2023: {
          gross: 183.25, withholding: 30.21, net: 153.04,
          detail: [
            { ticker: 'INFY', label: 'Infosys', gross: 119.23, wht: 13.01, country: 'IN' },
            { ticker: 'SAP', label: 'SAP', gross: 55.76, wht: 14.70, country: 'DE' },
            { ticker: 'NVDA', label: 'NVIDIA', gross: 8.26, wht: 2.49, country: 'US' },
          ],
        },
        2024: {
          gross: 183.92, withholding: 24.02, net: 159.90,
          detail: [
            { ticker: 'INFY', label: 'Infosys', gross: 163.36, wht: 17.84, country: 'IN' },
            { ticker: 'NVDA', label: 'NVIDIA', gross: 17.12, wht: 5.14, country: 'US' },
            { ticker: 'DIS', label: 'Disney', gross: 3.44, wht: 1.04, country: 'US' },
          ],
        },
        2025: {
          gross: 7.40, withholding: 2.22, net: 5.18,
          detail: [
            { ticker: 'NVDA', label: 'NVIDIA', gross: 4.98, wht: 1.49, country: 'US' },
            { ticker: 'DIS', label: 'Disney', gross: 2.43, wht: 0.73, country: 'US' },
          ],
        },
      },
      // Total dividendes nets toutes années: 194.23+194.19+158.93+153.04+159.90+5.18 = 865.47
      totalDividendsNet: 865.47,  // EUR — vérifié vs rapports annuels DEGIRO
      totalDividendsGross: 1064.21,
      totalWithholding: 198.74,

      // ── P/L par instrument (référence rapports annuels) ──
      perInstrumentPL: {
        2020: {
          // 35 instruments, net = 7.06 EUR
          'ACCOR': -92.35, 'ADP': 64.96, 'AIRBUS': -70.56, 'AIR FRANCE': 318.93,
          'BNP PARIBAS': -192.50, 'BOEING': 525.17, 'BOUYGUES': -1.70, 'CANADA GOOSE': 8.86,
          'CANOPY GROWTH': -94.18, 'CAP GEMINI': 0, 'CARNIVAL': -129.19, 'COFACE': 29.70,
          'CREDIT AGRICOLE': -140.43, 'DELTA AIR LINES': 295.94, 'EDENRED': -247.55,
          'FEDEX': 0, 'HERTZ': -386.26, 'INFOSYS': 0, 'KLEPIERRE': -3.88, 'KORIAN': -57.71,
          'LVMH': 0, 'MS LIQUIDITY': -3.42, 'NIKE': 59.62, 'NVIDIA': 0, 'PEUGEOT': -16.16,
          'PHILIP MORRIS': -8.06, 'RENAULT': -41.91, 'SANOFI': 1.87, 'SAP': 0,
          'SODEXO': -33.23, 'SOPRA STERIA': -2.15, 'TESLA': 259.54, 'UNDER ARMOUR': 23.75,
          'UTD AIRLINES': -60.05, 'VISA': 0,
        },
        2021: {
          // 17 instruments, net = 9253.27 EUR (note: TORTOISE = SNPR→VLTA corporate action)
          'ATOS': 59.25, 'BOUYGUES': 442.02, 'CAP GEMINI': 919.82, 'CREDIT AGRICOLE': 284.59,
          'EUROPCAR': 2608.34, 'FEDEX': 1326.59, 'FITBIT': 97.82, 'GAMESTOP': -152.57,
          'INFOSYS': 0, 'IBM': 77.25, 'JUVENTUS': 8.33, 'LVMH': 3622.54, 'NVIDIA': 0,
          'SAP': 45.29, 'TORTOISE ACQUISITION (SNPR→VLTA)': -851.09, 'VISA': 15.53,
          'WALT DISNEY': 749.58,
        },
        2023: {
          // 4 instruments, net = -2520.48 EUR
          'INFOSYS': 0, 'SAP': 471.19, 'NVIDIA': 1191.53, 'VOLTA (ex-SNPR)': -4183.20,
        },
        2025: {
          // 4 instruments, net = 43446.96 EUR
          'INFOSYS': 1234.46, 'NVIDIA': 41354.50, 'SPOTIFY': 940.57, 'DISNEY': -82.56,
        },
      },
      // Degiro trades migrated to unified trades[] below
    },

    // ──────────────────────────────────────────────────────
    // PEA BOURSORAMA (ouvert le 20/07/2021, clos le 17/03/2025 — v585)
    // ──────────────────────────────────────────────────────
    // Archive RGPD BoursoBank reçue le 06/11/2026 (SecureShare) : 54 avis d'opéré du PEA (export du
    // 28/10/2026) et IFU 2018-2025. Fiche Notion : « PEA Boursorama — archive RGPD du 6 novembre 2026 ».
    // Faits sourcés (IFU 2025, cadre PEA) : ouverture fiscale 20/07/2021, premier retrait 17/03/2025
    // (clôture avant 5 ans), valeur liquidative 69 052 €, versements cumulés 66 000 €, gain 3 052 €.
    // Toutes les lignes ont été vendues du 07 au 11/03/2025 (trades : `allTrades`, source 'pea').
    pea: {
      closed: true,
      ouverture: '2021-07-20',
      closedDate: '2025-03-17',
      archiveRGPD: { recueLe: '2026-11-06', avisOperes: 54, exportDu: '2026-10-28', ifu: [2018, 2025] },
      cloture: { valeurLiquidative: 69052, versementsCumules: 66000, gain: 3052 },
      // Identité du compte clos et vidé : P&L total = retraits − versements.
      totalPLAllComponents: 3052,
      // Décomposition : titres +705,65 € (ventes − achats nets des avis) + dividendes estimés
      // 2 483,00 € (détachements Yahoo × titres détenus) + écart non détaillé −136,65 € (frais,
      // arrondis, montants de dividendes réellement versés). Seul le total est sourcé.
      resultatTitres: 705.65,
      dividendesEstimes: 2483.00,
      ecartNonDetaille: -136.65,
      // PEA-PME ouvert le 23/09/2024 : 10 € versés, retirés le 02/06/2025, sans gain (hors calcul).
      peaPme: { ouverture: '2024-09-23', retrait: '2025-06-02', montant: 10 },
      // Versements : seul le TOTAL (66 000 €) est connu. Dates estimées : chaque versement au plus
      // tard le jour de l'achat qu'il finance (trésorerie jamais négative), le reliquat de 128,86 €
      // sur le premier. À remplacer par le relevé de trésorerie du PEA quand il sera obtenu.
      deposits: [
        { date: '2021-07-22', amount: 2590.9, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2021-07-22', amount: 1270.08, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2021-07-26', amount: 5573.85, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2021-07-27', amount: 3441.9, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2021-08-16', amount: 985.32, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2021-08-17', amount: 10394.77, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2021-08-19', amount: 3112.7, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2021-08-19', amount: 939.96, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2021-09-15', amount: 433.44, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-01-20', amount: 2374.21, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-01-21', amount: 2727.65, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-01-27', amount: 2584.51, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-02-11', amount: 2423.23, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-03-18', amount: 1361.95, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-04-01', amount: 1230.26, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-05-20', amount: 3816.59, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-09-16', amount: 1669.25, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2022-09-16', amount: 335.22, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2023-03-15', amount: 625.62, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2023-04-05', amount: 1138.04, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2023-05-04', amount: 421.98, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2023-05-04', amount: 490.69, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2023-07-26', amount: 3925.24, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-07-30', amount: 98.64, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-08-01', amount: 1308.18, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-08-01', amount: 691.89, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-08-05', amount: 1929.81, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-08-05', amount: 1918.09, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-08-06', amount: 2123.67, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-09-10', amount: 1756.74, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-09-10', amount: 1357.22, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-09-11', amount: 670.34, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2024-09-20', amount: 278.06, currency: 'EUR', fxRateAtDate: 1, estime: true, label: 'Versement estimé (au plus tard à l\'achat qu\'il finance)' },
        { date: '2025-03-17', amount: -69052, currency: 'EUR', fxRateAtDate: 1, label: 'Retrait de clôture (IFU 2025 : premier retrait le 17/03/2025, valeur liquidative 69 052 €)' },
      ],
      dividendesEstimesDetail: [
        { date: '2021-11-30', ticker: 'CDI', qty: 5, parAction: 3, montant: 15 },
        { date: '2021-11-30', ticker: 'MC', qty: 20, parAction: 3, montant: 60 },
        { date: '2022-01-13', ticker: 'KER', qty: 10, parAction: 3.5, montant: 35 },
        { date: '2022-02-21', ticker: 'RMS', qty: 7, parAction: 2.5, montant: 17.5 },
        { date: '2022-04-25', ticker: 'RMS', qty: 7, parAction: 5.5, montant: 38.5 },
        { date: '2022-04-26', ticker: 'CDI', qty: 5, parAction: 7, montant: 35 },
        { date: '2022-04-26', ticker: 'MC', qty: 20, parAction: 7, montant: 140 },
        { date: '2022-05-02', ticker: 'FDJ', qty: 50, parAction: 1.24, montant: 62 },
        { date: '2022-05-03', ticker: 'KER', qty: 10, parAction: 8.5, montant: 85 },
        { date: '2022-12-01', ticker: 'CDI', qty: 5, parAction: 5, montant: 25 },
        { date: '2022-12-01', ticker: 'MC', qty: 20, parAction: 5, montant: 100 },
        { date: '2023-01-16', ticker: 'KER', qty: 10, parAction: 4.5, montant: 45 },
        { date: '2023-02-20', ticker: 'RMS', qty: 11, parAction: 3.5, montant: 38.5 },
        { date: '2023-04-25', ticker: 'CDI', qty: 5, parAction: 7, montant: 35 },
        { date: '2023-04-25', ticker: 'MC', qty: 20, parAction: 7, montant: 140 },
        { date: '2023-04-25', ticker: 'RMS', qty: 11, parAction: 9.5, montant: 104.5 },
        { date: '2023-05-02', ticker: 'KER', qty: 12, parAction: 9.5, montant: 114 },
        { date: '2023-05-05', ticker: 'FDJ', qty: 50, parAction: 1.37, montant: 68.5 },
        { date: '2023-05-30', ticker: 'CAP', qty: 20, parAction: 3.25, montant: 65 },
        { date: '2023-12-04', ticker: 'CDI', qty: 5, parAction: 5.5, montant: 27.5 },
        { date: '2023-12-04', ticker: 'MC', qty: 25, parAction: 5.5, montant: 137.5 },
        { date: '2024-01-15', ticker: 'KER', qty: 14, parAction: 4.5, montant: 63 },
        { date: '2024-02-13', ticker: 'RMS', qty: 11, parAction: 3.5, montant: 38.5 },
        { date: '2024-04-23', ticker: 'CDI', qty: 5, parAction: 7.5, montant: 37.5 },
        { date: '2024-04-23', ticker: 'MC', qty: 25, parAction: 7.5, montant: 187.5 },
        { date: '2024-05-02', ticker: 'KER', qty: 14, parAction: 9.5, montant: 133 },
        { date: '2024-05-02', ticker: 'RMS', qty: 11, parAction: 21.5, montant: 236.5 },
        { date: '2024-05-03', ticker: 'FDJ', qty: 50, parAction: 1.78, montant: 89 },
        { date: '2024-05-29', ticker: 'CAP', qty: 20, parAction: 3.4, montant: 68 },
        { date: '2024-12-02', ticker: 'CDI', qty: 5, parAction: 5.5, montant: 27.5 },
        { date: '2024-12-02', ticker: 'MC', qty: 25, parAction: 5.5, montant: 137.5 },
        { date: '2025-01-14', ticker: 'KER', qty: 19, parAction: 2, montant: 38 },
        { date: '2025-02-17', ticker: 'RMS', qty: 11, parAction: 3.5, montant: 38.5 },
      ],
    },

    // ════════════════════════════════════════════════════════════
    // HISTORIQUE UNIFIÉ DE TOUS LES TRADES — toutes plateformes
    // ════════════════════════════════════════════════════════════
    // Format: { date, ticker, label, type, qty, price, currency, cost|proceeds,
    //           realizedPL, commission, costBasis, source, note }
    // source: 'ibkr' | 'degiro' | 'pea' | 'espp'
    // Champs manquants = données non disponibles (trades historiques Degiro)
    allTrades: [
      // ══════════════════════════════════════════════════════════════════════════════
      //  DEGIRO — historique intégral (archive RGPD du 28/09/2026)
      // ══════════════════════════════════════════════════════════════════════════════
      // Une ligne par exécution du relevé de transactions : 166 lignes du 21/02/2020 au
      // 07/04/2025, avec l'ISIN, le prix et les frais de l'avis d'exécution. Les ordres
      // exécutés en plusieurs fois restent découpés comme la bourse les a exécutés.
      // Les P/L réalisés RESTENT ceux des rapports annuels (`perInstrumentPL`) : le total
      // annuel d'un instrument est porté par sa DERNIÈRE vente de l'année, jamais réparti
      // au jugé entre les lots. `commission` regroupe courtage et frais de change AutoFX.
      //
      // ── OPÉRATIONS SUR TITRES — `splitFactor` ──────────────────────────────────────────────
      // Les prix ci-dessous sont ceux des avis d'exécution, donc d'AVANT les divisions et
      // regroupements survenus depuis. `splitFactor` dit combien de titres d'aujourd'hui vaut UN
      // titre de l'époque ; il ne sert qu'au « si gardé aujourd'hui » (jamais au patrimoine ni au
      // P/L réalisé, qui viennent des rapports annuels). Sans lui, revendre 7 NVIDIA en 2021 se
      // comparerait à 7 titres d'aujourd'hui au lieu de 280, et 20 Atos à 20 au lieu de 0,002.
      // Source : événements de division publiés par Yahoo Finance, relevés le 28/09/2026 :
      //   NVIDIA   20/07/2021 4:1 puis 10/06/2024 10:1  → 40 avant 2021, 10 entre les deux, 1 après
      //   Tesla    31/08/2020 5:1 puis 25/08/2022 3:1   → 15 pour les lignes d'avant août 2020
      //   GameStop 22/07/2022 4:1                       → 4 pour les lignes de 2021
      //   Air France-KLM 31/08/2023 1:10                → 0,1
      //   Canopy Growth  20/12/2023 1:10                → 0,1
      //   Juventus       22/01/2024 1:10                → 0,1
      //   Atos           24/04/2025 1:10 000            → 0,0001
      //   IBM      04/11/2021 1046:1000 (scission Kyndryl, modélisée en division par Yahoo) → 1,046
      //   FedEx    01/06/2026 1241:1000 (scission FedEx Freight, idem)                      → 1,241
      // Le jour même d'une division, la ligne de SORTIE porte le facteur d'avant et la ligne
      // d'ENTRÉE celui d'après : ce sont les deux jambes de l'opération.
      // Hertz porte 0, valeur héritée de la v550 : la faillite de 2020 n'a pas été revérifiée
      // contre une pièce, et 0 n'est donc PAS un fait établi — à confirmer avant de s'y fier.
      { date: '2020-02-21', ticker: 'LI', label: 'Klépierre SA', type: 'buy', qty: 1, price: 30.36, currency: 'EUR', cost: 30.36, realizedPL: '', commission: -0.01, costBasis: '', source: 'degiro', yahooTicker: 'LI.PA', isin: 'FR0000121964' },
      { date: '2020-02-24', ticker: 'AC', label: 'Accor SA', type: 'buy', qty: 4, price: 36.11, currency: 'EUR', cost: 144.44, realizedPL: '', commission: -0.06, costBasis: '', source: 'degiro', yahooTicker: 'AC.PA', isin: 'FR0000120404' },
      // v572 — Peugeot SA : fusion dans Stellantis le 16/01/2021 à 1,742 action Stellantis par action PSA
      // (splitFactor = parité, pour « si gardé » ; la distribution de titres Faurecia de 2021 n'est pas comptée).
      { date: '2020-02-24', ticker: 'UG', label: 'Peugeot SA', type: 'buy', qty: 3, price: 18.495, currency: 'EUR', cost: 55.48, realizedPL: '', commission: -0.02, costBasis: '', source: 'degiro', yahooTicker: 'STLAP.PA', splitFactor: 1.742, isin: 'FR0000121501' },
      { date: '2020-02-24', ticker: 'RNO', label: 'Renault SA', type: 'buy', qty: 5, price: 30.75, currency: 'EUR', cost: 153.75, realizedPL: '', commission: -0.06, costBasis: '', source: 'degiro', yahooTicker: 'RNO.PA', isin: 'FR0000131906' },
      { date: '2020-02-24', ticker: 'AIR', label: 'Airbus SE', type: 'buy', qty: 1, price: 125.5, currency: 'EUR', cost: 125.5, realizedPL: '', commission: -0.05, costBasis: '', source: 'degiro', yahooTicker: 'AIR.PA', isin: 'NL0000235190' },
      { date: '2020-02-25', ticker: 'ACA', label: 'Crédit Agricole', type: 'buy', qty: 5, price: 12.36, currency: 'EUR', cost: 61.8, realizedPL: '', commission: -0.02, costBasis: '', source: 'degiro', yahooTicker: 'ACA.PA', isin: 'FR0000045072' },
      { date: '2020-02-25', ticker: 'AC', label: 'Accor SA', type: 'buy', qty: 3, price: 35.4, currency: 'EUR', cost: 106.2, realizedPL: '', commission: -0.04, costBasis: '', source: 'degiro', yahooTicker: 'AC.PA', isin: 'FR0000120404' },
      { date: '2020-03-02', ticker: 'SAN', label: 'Sanofi', type: 'buy', qty: 2, price: 85.14, currency: 'EUR', cost: 170.28, realizedPL: '', commission: -0.07, costBasis: '', source: 'degiro', yahooTicker: 'SAN.PA', isin: 'FR0000120578' },
      { date: '2020-03-02', ticker: 'LI', label: 'Klépierre SA', type: 'sell', qty: 1, price: 26.59, currency: 'EUR', proceeds: 26.59, realizedPL: -3.88, commission: -0.01, costBasis: '', source: 'degiro', yahooTicker: 'LI.PA', isin: 'FR0000121964', note: 'P/L KLEPIERRE 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-03-03', ticker: 'CAP', label: 'Capgemini SE', type: 'buy', qty: 1, price: 97.46, currency: 'EUR', cost: 97.46, realizedPL: '', commission: -0.04, costBasis: '', source: 'degiro', yahooTicker: 'CAP.PA', isin: 'FR0000125338' },
      { date: '2020-03-03', ticker: 'RNO', label: 'Renault SA', type: 'sell', qty: 3, price: 25.72, currency: 'EUR', proceeds: 77.16, realizedPL: '', commission: -0.03, costBasis: '', source: 'degiro', yahooTicker: 'RNO.PA', isin: 'FR0000131906' },
      { date: '2020-03-13', ticker: 'DAL', label: 'Delta Air Lines', type: 'buy', qty: 10, price: 38.5, currency: 'USD', cost: 385, realizedPL: '', commission: -0.89, costBasis: '', source: 'degiro', yahooTicker: 'DAL', isin: 'US2473617023' },
      { date: '2020-03-13', ticker: 'UAL', label: 'United Airlines Holdings', type: 'buy', qty: 10, price: 36.2, currency: 'EUR', cost: 362, realizedPL: '', commission: -7.79, costBasis: '', source: 'degiro', yahooTicker: 'UAL', isin: 'US9100471096' },
      { date: '2020-03-16', ticker: 'AC', label: 'Accor SA', type: 'sell', qty: 5, price: 22.34, currency: 'EUR', proceeds: 111.7, realizedPL: '', commission: -0.04, costBasis: '', source: 'degiro', yahooTicker: 'AC.PA', isin: 'FR0000120404' },
      { date: '2020-03-17', ticker: 'UAL', label: 'United Airlines Holdings', type: 'sell', qty: 9, price: 33.8, currency: 'EUR', proceeds: 304.2, realizedPL: '', commission: -7.74, costBasis: '', source: 'degiro', yahooTicker: 'UAL', isin: 'US9100471096' },
      { date: '2020-04-06', ticker: 'SPOT', label: 'Spotify Technology SA', type: 'buy', qty: 2, price: 121, currency: 'USD', cost: 242, realizedPL: '', commission: -0.73, costBasis: '', source: 'degiro', yahooTicker: 'SPOT', isin: 'LU1778762911' },
      { date: '2020-04-06', ticker: 'DAL', label: 'Delta Air Lines', type: 'buy', qty: 10, price: 22.38, currency: 'USD', cost: 223.8, realizedPL: '', commission: -0.75, costBasis: '', source: 'degiro', yahooTicker: 'DAL', isin: 'US2473617023' },
      { date: '2020-04-07', ticker: 'EN', label: 'Bouygues SA', type: 'buy', qty: 1, price: 28.99, currency: 'EUR', cost: 28.99, realizedPL: '', commission: -0.01, costBasis: '', source: 'degiro', yahooTicker: 'EN.PA', isin: 'FR0000120503' },
      { date: '2020-04-09', ticker: 'ACA', label: 'Crédit Agricole', type: 'buy', qty: 300, price: 6.87, currency: 'EUR', cost: 2061, realizedPL: '', commission: -0.82, costBasis: '', source: 'degiro', yahooTicker: 'ACA.PA', isin: 'FR0000045072' },
      { date: '2020-04-09', ticker: 'SOP', label: 'Sopra Steria Group', type: 'buy', qty: 15, price: 112.3, currency: 'EUR', cost: 1684.5, realizedPL: '', commission: -0.67, costBasis: '', source: 'degiro', yahooTicker: 'SOP.PA', isin: 'FR0000050809' },
      { date: '2020-04-09', ticker: 'BNP', label: 'BNP Paribas', type: 'buy', qty: 100, price: 27.82, currency: 'EUR', cost: 2782, realizedPL: '', commission: -1.11, costBasis: '', source: 'degiro', yahooTicker: 'BNP.PA', isin: 'FR0000131104' },
      { date: '2020-04-09', ticker: 'KORI', label: 'Korian / Clariane SE', type: 'buy', qty: 50, price: 30.18, currency: 'EUR', cost: 1509, realizedPL: '', commission: -0.6, costBasis: '', source: 'degiro', yahooTicker: 'CLARI.PA', isin: 'FR0010386334' },
      { date: '2020-04-09', ticker: 'COFA', label: 'Coface SA', type: 'buy', qty: 87, price: 6.03, currency: 'EUR', cost: 524.61, realizedPL: '', commission: -0.21, costBasis: '', source: 'degiro', yahooTicker: 'COFA.PA', isin: 'FR0010667147' },
      { date: '2020-04-09', ticker: 'COFA', label: 'Coface SA', type: 'buy', qty: 13, price: 6.03, currency: 'EUR', cost: 78.39, realizedPL: '', commission: -0.03, costBasis: '', source: 'degiro', yahooTicker: 'COFA.PA', isin: 'FR0010667147' },
      { date: '2020-04-09', ticker: 'EDEN', label: 'Edenred SE', type: 'buy', qty: 74, price: 40.49, currency: 'EUR', cost: 2996.26, realizedPL: '', commission: -1.2, costBasis: '', source: 'degiro', yahooTicker: 'EDEN.PA', isin: 'FR0010908533' },
      { date: '2020-04-09', ticker: 'CCL', label: 'Carnival Corporation', type: 'buy', qty: 66, price: 13.18, currency: 'USD', cost: 869.88, realizedPL: '', commission: -1.54, costBasis: '', source: 'degiro', yahooTicker: 'CCL', isin: 'PA1436583006' },
      { date: '2020-04-09', ticker: 'CCL', label: 'Carnival Corporation', type: 'buy', qty: 34, price: 13.18, currency: 'USD', cost: 448.12, realizedPL: '', commission: -0.53, costBasis: '', source: 'degiro', yahooTicker: 'CCL', isin: 'PA1436583006' },
      { date: '2020-04-09', ticker: 'V', label: 'Visa Inc', type: 'buy', qty: 5, price: 174.8, currency: 'USD', cost: 874, realizedPL: '', commission: -1.32, costBasis: '', source: 'degiro', yahooTicker: 'V', isin: 'US92826C8394' },
      { date: '2020-04-13', ticker: 'CCL', label: 'Carnival Corporation', type: 'sell', qty: 90, price: 11.5, currency: 'USD', proceeds: 1035, realizedPL: '', commission: -1.78, costBasis: '', source: 'degiro', yahooTicker: 'CCL', isin: 'PA1436583006' },
      { date: '2020-04-14', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 20, price: 62.2, currency: 'EUR', cost: 1244, realizedPL: '', commission: -0.5, costBasis: '', source: 'degiro', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2020-04-15', ticker: 'ACA', label: 'Crédit Agricole', type: 'sell', qty: 200, price: 6.284, currency: 'EUR', proceeds: 1256.8, realizedPL: -140.43, commission: -0.5, costBasis: '', source: 'degiro', yahooTicker: 'ACA.PA', isin: 'FR0000045072', note: 'P/L CREDIT AGRICOLE 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-04-15', ticker: 'BNP', label: 'BNP Paribas', type: 'sell', qty: 100, price: 26, currency: 'EUR', proceeds: 2600, realizedPL: -192.5, commission: -1.04, costBasis: '', source: 'degiro', yahooTicker: 'BNP.PA', isin: 'FR0000131104', note: 'P/L BNP PARIBAS 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-04-22', ticker: 'INFY', label: 'Infosys Limited (ADR)', type: 'buy', qty: 100, price: 8.44, currency: 'USD', cost: 844, realizedPL: '', commission: -1.65, costBasis: '', source: 'degiro', yahooTicker: 'INFY', isin: 'US4567881085' },
      { date: '2020-04-23', ticker: 'CAP', label: 'Capgemini SE', type: 'buy', qty: 15, price: 79.54, currency: 'EUR', cost: 1193.1, realizedPL: '', commission: -0.48, costBasis: '', source: 'degiro', yahooTicker: 'CAP.PA', isin: 'FR0000125338' },
      { date: '2020-04-23', ticker: 'EDEN', label: 'Edenred SE', type: 'sell', qty: 26, price: 33.98, currency: 'EUR', proceeds: 883.48, realizedPL: '', commission: -0.35, costBasis: '', source: 'degiro', yahooTicker: 'EDEN.PA', isin: 'FR0010908533' },
      { date: '2020-04-23', ticker: 'EDEN', label: 'Edenred SE', type: 'sell', qty: 14, price: 33.98, currency: 'EUR', proceeds: 475.72, realizedPL: '', commission: -0.19, costBasis: '', source: 'degiro', yahooTicker: 'EDEN.PA', isin: 'FR0010908533' },
      { date: '2020-04-23', ticker: 'DIS', label: 'Walt Disney Company', type: 'buy', qty: 10, price: 100.8, currency: 'USD', cost: 1008, realizedPL: '', commission: -1.48, costBasis: '', source: 'degiro', yahooTicker: 'DIS', isin: 'US2546871060' },
      { date: '2020-04-29', ticker: 'AF', label: 'Air France-KLM', type: 'buy', qty: 200, price: 4.52, currency: 'EUR', cost: 904, realizedPL: '', commission: -0.36, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'AF.PA', isin: 'FR0000031122' },
      { date: '2020-04-29', ticker: 'SAP', label: 'SAP SE (ADR)', type: 'buy', qty: 12, price: 117.95, currency: 'USD', cost: 1415.4, realizedPL: '', commission: -1.84, costBasis: '', source: 'degiro', yahooTicker: 'SAP', isin: 'US8030542042' },
      { date: '2020-05-01', ticker: 'BA', label: 'Boeing Co', type: 'buy', qty: 15, price: 134.5, currency: 'USD', cost: 2017.5, realizedPL: '', commission: -2.39, costBasis: '', source: 'degiro', yahooTicker: 'BA', isin: 'US0970231058' },
      { date: '2020-05-01', ticker: 'DAL', label: 'Delta Air Lines', type: 'buy', qty: 25, price: 24.18, currency: 'USD', cost: 604.5, realizedPL: '', commission: -1.14, costBasis: '', source: 'degiro', yahooTicker: 'DAL', isin: 'US2473617023' },
      { date: '2020-05-01', ticker: 'FDX', label: 'FedEx Corporation', type: 'buy', qty: 10, price: 119.6, currency: 'USD', cost: 1196, realizedPL: '', commission: -1.63, costBasis: '', source: 'degiro', splitFactor: 1.241, yahooTicker: 'FDX', isin: 'US31428X1063' },
      { date: '2020-05-01', ticker: 'TSLA', label: 'Tesla Inc', type: 'buy', qty: 2, price: 700.1, currency: 'USD', cost: 1400.2, realizedPL: '', commission: -1.78, costBasis: '', source: 'degiro', splitFactor: 15, yahooTicker: 'TSLA', isin: 'US88160R1014' },
      { date: '2020-05-01', ticker: 'UA', label: 'Under Armour', type: 'buy', qty: 100, price: 9.72, currency: 'USD', cost: 972, realizedPL: '', commission: -1.74, costBasis: '', source: 'degiro', yahooTicker: 'UA', isin: 'US9043111072' },
      { date: '2020-05-05', ticker: 'PM', label: 'Philip Morris', type: 'buy', qty: 20, price: 73.2, currency: 'USD', cost: 1464, realizedPL: '', commission: -1.92, costBasis: '', source: 'degiro', yahooTicker: 'PM', isin: 'US7181721090' },
      { date: '2020-05-06', ticker: 'SOP', label: 'Sopra Steria Group', type: 'buy', qty: 7, price: 107.2, currency: 'EUR', cost: 750.4, realizedPL: '', commission: -0.3, costBasis: '', source: 'degiro', yahooTicker: 'SOP.PA', isin: 'FR0000050809' },
      { date: '2020-05-06', ticker: 'AC', label: 'Accor SA', type: 'sell', qty: 2, price: 23.75, currency: 'EUR', proceeds: 47.5, realizedPL: -92.35, commission: -0.02, costBasis: '', source: 'degiro', yahooTicker: 'AC.PA', isin: 'FR0000120404', note: 'P/L ACCOR 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-05-06', ticker: 'EN', label: 'Bouygues SA', type: 'sell', qty: 1, price: 27.4, currency: 'EUR', proceeds: 27.4, realizedPL: -1.7, commission: -0.01, costBasis: '', source: 'degiro', yahooTicker: 'EN.PA', isin: 'FR0000120503', note: 'P/L BOUYGUES 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-05-06', ticker: 'UG', label: 'Peugeot SA', type: 'sell', qty: 3, price: 13.18, currency: 'EUR', proceeds: 39.54, realizedPL: -16.16, commission: -0.02, costBasis: '', source: 'degiro', yahooTicker: 'STLAP.PA', splitFactor: 1.742, isin: 'FR0000121501', note: 'P/L PEUGEOT 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-05-06', ticker: 'RNO', label: 'Renault SA', type: 'sell', qty: 2, price: 17.62, currency: 'EUR', proceeds: 35.24, realizedPL: -41.91, commission: -0.01, costBasis: '', source: 'degiro', yahooTicker: 'RNO.PA', isin: 'FR0000131906', note: 'P/L RENAULT 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-05-06', ticker: 'AIR', label: 'Airbus SE', type: 'sell', qty: 1, price: 55.01, currency: 'EUR', proceeds: 55.01, realizedPL: -70.56, commission: -0.02, costBasis: '', source: 'degiro', yahooTicker: 'AIR.PA', isin: 'NL0000235190', note: 'P/L AIRBUS 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-05-06', ticker: 'DIS', label: 'Walt Disney Company', type: 'buy', qty: 5, price: 99.8, currency: 'USD', cost: 499, realizedPL: '', commission: -0.98, costBasis: '', source: 'degiro', yahooTicker: 'DIS', isin: 'US2546871060' },
      { date: '2020-05-06', ticker: 'SAP', label: 'SAP SE (ADR)', type: 'buy', qty: 10, price: 114, currency: 'USD', cost: 1140, realizedPL: '', commission: -1.59, costBasis: '', source: 'degiro', yahooTicker: 'SAP', isin: 'US8030542042' },
      { date: '2020-05-06', ticker: 'UAL', label: 'United Airlines Holdings', type: 'sell', qty: 1, price: 20.8, currency: 'EUR', proceeds: 20.8, realizedPL: -60.05, commission: -7.52, costBasis: '', source: 'degiro', yahooTicker: 'UAL', isin: 'US9100471096', note: 'P/L UTD AIRLINES 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-05-07', ticker: 'AF', label: 'Air France-KLM', type: 'buy', qty: 100, price: 4.03, currency: 'EUR', cost: 403, realizedPL: '', commission: -0.16, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'AF.PA', isin: 'FR0000031122' },
      { date: '2020-05-12', ticker: 'TSLA', label: 'Tesla Inc', type: 'sell', qty: 2, price: 833, currency: 'USD', proceeds: 1666, realizedPL: 259.54, commission: -2.04, costBasis: '', source: 'degiro', splitFactor: 15, yahooTicker: 'TSLA', isin: 'US88160R1014', note: 'P/L TESLA 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-05-20', ticker: 'EN', label: 'Bouygues SA', type: 'buy', qty: 50, price: 25.28, currency: 'EUR', cost: 1264, realizedPL: '', commission: -0.51, costBasis: '', source: 'degiro', yahooTicker: 'EN.PA', isin: 'FR0000120503' },
      { date: '2020-05-21', ticker: 'CGC', label: 'Canopy Growth', type: 'buy', qty: 50, price: 17.31, currency: 'USD', cost: 865.5, realizedPL: '', commission: -1.47, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'CGC', isin: 'CA1380351009' },
      { date: '2020-05-26', ticker: 'GOOS', label: 'Canada Goose Holdings', type: 'buy', qty: 9, price: 20.94, currency: 'USD', cost: 188.46, realizedPL: '', commission: -0.7, costBasis: '', source: 'degiro', yahooTicker: 'GOOS', isin: 'CA1350861060' },
      { date: '2020-06-03', ticker: 'SOP', label: 'Sopra Steria Group', type: 'sell', qty: 13, price: 111, currency: 'EUR', proceeds: 1443, realizedPL: '', commission: -0.58, costBasis: '', source: 'degiro', yahooTicker: 'SOP.PA', isin: 'FR0000050809' },
      { date: '2020-06-03', ticker: 'SOP', label: 'Sopra Steria Group', type: 'sell', qty: 9, price: 111, currency: 'EUR', proceeds: 999, realizedPL: -2.15, commission: -0.4, costBasis: '', source: 'degiro', yahooTicker: 'SOP.PA', isin: 'FR0000050809', note: 'P/L SOPRA STERIA 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-06-03', ticker: 'CAP', label: 'Capgemini SE', type: 'buy', qty: 10, price: 93.7, currency: 'EUR', cost: 937, realizedPL: '', commission: -0.37, costBasis: '', source: 'degiro', yahooTicker: 'CAP.PA', isin: 'FR0000125338' },
      { date: '2020-06-03', ticker: 'ADP', label: 'Aéroports de Paris', type: 'buy', qty: 10, price: 100.1, currency: 'EUR', cost: 1001, realizedPL: '', commission: -0.4, costBasis: '', source: 'degiro', yahooTicker: 'ADP.PA', isin: 'FR0010340141' },
      { date: '2020-06-03', ticker: 'NKE', label: 'Nike Inc', type: 'buy', qty: 10, price: 103.8, currency: 'USD', cost: 1038, realizedPL: '', commission: -1.46, costBasis: '', source: 'degiro', yahooTicker: 'NKE', isin: 'US6541061031' },
      { date: '2020-06-03', ticker: 'UA', label: 'Under Armour', type: 'sell', qty: 100, price: 10.23, currency: 'USD', proceeds: 1023, realizedPL: 23.75, commission: -1.77, costBasis: '', source: 'degiro', yahooTicker: 'UA', isin: 'US9043111072', note: 'P/L UNDER ARMOUR 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-06-04', ticker: 'SW', label: 'Sodexo SA', type: 'buy', qty: 7, price: 65.9, currency: 'EUR', cost: 461.3, realizedPL: '', commission: -0.18, costBasis: '', source: 'degiro', yahooTicker: 'SW.PA', isin: 'FR0000121220' },
      { date: '2020-06-05', ticker: 'AF', label: 'Air France-KLM', type: 'sell', qty: 300, price: 5.598, currency: 'EUR', proceeds: 1679.4, realizedPL: '', commission: -0.67, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'AF.PA', isin: 'FR0000031122' },
      { date: '2020-06-05', ticker: 'DAL', label: 'Delta Air Lines', type: 'sell', qty: 45, price: 35.2, currency: 'USD', proceeds: 1584, realizedPL: 295.94, commission: -2.06, costBasis: '', source: 'degiro', yahooTicker: 'DAL', isin: 'US2473617023', note: 'P/L DELTA AIR LINES 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-06-08', ticker: 'HTZ', label: 'Hertz Global Holdings', type: 'buy', qty: 100, price: 5.42, currency: 'USD', cost: 542, realizedPL: '', commission: -1.33, costBasis: '', source: 'degiro', splitFactor: 0, yahooTicker: 'HTZ', isin: 'US42806J1060' },
      { date: '2020-07-10', ticker: 'AF', label: 'Air France-KLM', type: 'buy', qty: 300, price: 4.02, currency: 'EUR', cost: 1206, realizedPL: '', commission: -0.48, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'AF.PA', isin: 'FR0000031122' },
      { date: '2020-07-10', ticker: 'COFA', label: 'Coface SA', type: 'sell', qty: 100, price: 6.35, currency: 'EUR', proceeds: 635, realizedPL: 29.7, commission: -0.25, costBasis: '', source: 'degiro', yahooTicker: 'COFA.PA', isin: 'FR0010667147', note: 'P/L COFACE 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-07-10', ticker: 'EDEN', label: 'Edenred SE', type: 'sell', qty: 34, price: 41.2, currency: 'EUR', proceeds: 1400.8, realizedPL: -247.55, commission: -0.56, costBasis: '', source: 'degiro', yahooTicker: 'EDEN.PA', isin: 'FR0010908533', note: 'P/L EDENRED 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-07-10', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'buy', qty: 5, price: 419, currency: 'USD', cost: 2095, realizedPL: '', commission: -2.37, costBasis: '', source: 'degiro', splitFactor: 40, yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2020-08-14', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'buy', qty: 4, price: 386, currency: 'EUR', cost: 1544, realizedPL: '', commission: -0.62, costBasis: '', source: 'degiro', yahooTicker: 'MC.PA', isin: 'FR0000121014' },
      { date: '2020-08-19', ticker: 'PM', label: 'Philip Morris', type: 'sell', qty: 20, price: 79.55, currency: 'USD', proceeds: 1591, realizedPL: -8.06, commission: -1.91, costBasis: '', source: 'degiro', yahooTicker: 'PM', isin: 'US7181721090', note: 'P/L PHILIP MORRIS 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-08-24', ticker: 'ACA', label: 'Crédit Agricole', type: 'buy', qty: 35, price: 8.484, currency: 'EUR', cost: 296.94, realizedPL: '', commission: -0.12, costBasis: '', source: 'degiro', yahooTicker: 'ACA.PA', isin: 'FR0000045072' },
      { date: '2020-08-24', ticker: 'CAP', label: 'Capgemini SE', type: 'buy', qty: 10, price: 115.4, currency: 'EUR', cost: 1154, realizedPL: '', commission: -0.46, costBasis: '', source: 'degiro', yahooTicker: 'CAP.PA', isin: 'FR0000125338' },
      { date: '2020-08-25', ticker: 'GOOS', label: 'Canada Goose Holdings', type: 'sell', qty: 9, price: 23.87, currency: 'USD', proceeds: 214.83, realizedPL: 8.86, commission: -0.71, costBasis: '', source: 'degiro', yahooTicker: 'GOOS', isin: 'CA1350861060', note: 'P/L CANADA GOOSE 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-08-25', ticker: 'CGC', label: 'Canopy Growth', type: 'sell', qty: 50, price: 16.51, currency: 'USD', proceeds: 825.5, realizedPL: -94.18, commission: -1.37, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'CGC', isin: 'CA1380351009', note: 'P/L CANOPY GROWTH 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-08-25', ticker: 'SW', label: 'Sodexo SA', type: 'sell', qty: 7, price: 61.4, currency: 'EUR', proceeds: 429.8, realizedPL: -33.23, commission: -0.17, costBasis: '', source: 'degiro', yahooTicker: 'SW.PA', isin: 'FR0000121220', note: 'P/L SODEXO 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-08-25', ticker: 'CCL', label: 'Carnival Corporation', type: 'sell', qty: 10, price: 15.41, currency: 'USD', proceeds: 154.1, realizedPL: -129.19, commission: -0.66, costBasis: '', source: 'degiro', yahooTicker: 'CCL', isin: 'PA1436583006', note: 'P/L CARNIVAL 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-08-26', ticker: 'FDX', label: 'FedEx Corporation', type: 'buy', qty: 7, price: 215.8, currency: 'USD', cost: 1510.6, realizedPL: '', commission: -1.8, costBasis: '', source: 'degiro', splitFactor: 1.241, yahooTicker: 'FDX', isin: 'US31428X1063' },
      { date: '2020-09-03', ticker: 'NKE', label: 'Nike Inc', type: 'sell', qty: 10, price: 116.7, currency: 'USD', proceeds: 1167, realizedPL: 59.62, commission: -1.52, costBasis: '', source: 'degiro', yahooTicker: 'NKE', isin: 'US6541061031', note: 'P/L NIKE 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-09-03', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'buy', qty: 2, price: 518, currency: 'USD', cost: 1036, realizedPL: '', commission: -1.38, costBasis: '', source: 'degiro', splitFactor: 40, yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2020-10-12', ticker: 'SAN', label: 'Sanofi', type: 'sell', qty: 2, price: 86.4, currency: 'EUR', proceeds: 172.8, realizedPL: 1.87, commission: -0.07, costBasis: '', source: 'degiro', yahooTicker: 'SAN.PA', isin: 'FR0000120578', note: 'P/L SANOFI 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-10-12', ticker: 'KORI', label: 'Korian — droits de souscription', type: 'buy', qty: 50, price: 0, currency: 'EUR', cost: 0, realizedPL: '', commission: 0, costBasis: '', source: 'degiro', yahooTicker: 'CLARI.PA', isin: 'FR00140003N8', note: 'opération sur titres, sans prix' },
      { date: '2020-10-30', ticker: 'HTZ', label: 'Hertz Global Holdings', type: 'buy', qty: 100, price: 1.78, currency: 'USD', cost: 178, realizedPL: '', commission: 0, costBasis: '', source: 'degiro', splitFactor: 0, yahooTicker: 'HTZ', isin: 'US42806J1060' },
      { date: '2020-10-30', ticker: 'HTZ', label: 'Hertz Global Holdings', type: 'sell', qty: 100, price: 1.78, currency: 'USD', proceeds: 178, realizedPL: '', commission: 0, costBasis: '', source: 'degiro', splitFactor: 0, yahooTicker: 'HTZ', isin: 'US42806J1060' },
      { date: '2020-11-02', ticker: 'KORI', label: 'Korian — droits de souscription', type: 'sell', qty: 50, price: 0, currency: 'EUR', proceeds: 0, realizedPL: '', commission: 0, costBasis: '', source: 'degiro', yahooTicker: 'CLARI.PA', isin: 'FR00140003N8', note: 'opération sur titres, sans prix' },
      { date: '2020-11-13', ticker: 'AF', label: 'Air France-KLM', type: 'sell', qty: 300, price: 3.874, currency: 'EUR', proceeds: 1162.2, realizedPL: 318.93, commission: -0.46, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'AF.PA', isin: 'FR0000031122', note: 'P/L AIR FRANCE 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-11-13', ticker: 'ADP', label: 'Aéroports de Paris', type: 'sell', qty: 3, price: 106.9, currency: 'EUR', proceeds: 320.7, realizedPL: '', commission: -0.13, costBasis: '', source: 'degiro', yahooTicker: 'ADP.PA', isin: 'FR0010340141' },
      { date: '2020-11-13', ticker: 'ADP', label: 'Aéroports de Paris', type: 'sell', qty: 2, price: 107.3, currency: 'EUR', proceeds: 214.6, realizedPL: '', commission: -0.09, costBasis: '', source: 'degiro', yahooTicker: 'ADP.PA', isin: 'FR0010340141' },
      { date: '2020-11-13', ticker: 'ADP', label: 'Aéroports de Paris', type: 'sell', qty: 2, price: 106.9, currency: 'EUR', proceeds: 213.8, realizedPL: '', commission: -0.09, costBasis: '', source: 'degiro', yahooTicker: 'ADP.PA', isin: 'FR0010340141' },
      { date: '2020-11-13', ticker: 'ADP', label: 'Aéroports de Paris', type: 'sell', qty: 2, price: 106.9, currency: 'EUR', proceeds: 213.8, realizedPL: '', commission: -0.09, costBasis: '', source: 'degiro', yahooTicker: 'ADP.PA', isin: 'FR0010340141' },
      { date: '2020-11-13', ticker: 'ADP', label: 'Aéroports de Paris', type: 'sell', qty: 1, price: 106.9, currency: 'EUR', proceeds: 106.9, realizedPL: 64.96, commission: -0.04, costBasis: '', source: 'degiro', yahooTicker: 'ADP.PA', isin: 'FR0010340141', note: 'P/L ADP 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-11-13', ticker: 'KORI', label: 'Korian / Clariane SE', type: 'sell', qty: 50, price: 29.14, currency: 'EUR', proceeds: 1457, realizedPL: -57.71, commission: -0.58, costBasis: '', source: 'degiro', yahooTicker: 'CLARI.PA', isin: 'FR0010386334', note: 'P/L KORIAN 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-11-13', ticker: 'BA', label: 'Boeing Co', type: 'sell', qty: 15, price: 186.5, currency: 'USD', proceeds: 2797.5, realizedPL: 525.17, commission: -2.91, costBasis: '', source: 'degiro', yahooTicker: 'BA', isin: 'US0970231058', note: 'P/L BOEING 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-11-20', ticker: 'HTZ', label: 'Hertz Global Holdings', type: 'sell', qty: 100, price: 1.13, currency: 'USD', proceeds: 113, realizedPL: -386.26, commission: -0.94, costBasis: '', source: 'degiro', splitFactor: 0, yahooTicker: 'HTZ', isin: 'US42806J1060', note: 'P/L HERTZ 2020 du rapport annuel, porté sur cette ligne' },
      { date: '2020-12-18', ticker: 'INFY', label: 'Infosys Limited (ADR)', type: 'buy', qty: 200, price: 16.19, currency: 'USD', cost: 3238, realizedPL: '', commission: -3.8, costBasis: '', source: 'degiro', yahooTicker: 'INFY', isin: 'US4567881085' },
      { date: '2020-12-18', ticker: 'SAP', label: 'SAP SE (ADR)', type: 'buy', qty: 20, price: 127.3, currency: 'USD', cost: 2546, realizedPL: '', commission: -2.65, costBasis: '', source: 'degiro', yahooTicker: 'SAP', isin: 'US8030542042' },
      { date: '2021-01-04', ticker: 'FIT', label: 'Fitbit Inc', type: 'buy', qty: 100, price: 6.85, currency: 'USD', cost: 685, realizedPL: '', commission: -0.89, costBasis: '', source: 'degiro', yahooTicker: 'FIT', isin: 'US33812L1026' },
      { date: '2021-01-04', ticker: 'FIT', label: 'Fitbit Inc', type: 'buy', qty: 50, price: 6.85, currency: 'USD', cost: 342.5, realizedPL: '', commission: -0.44, costBasis: '', source: 'degiro', yahooTicker: 'FIT', isin: 'US33812L1026' },
      { date: '2021-01-04', ticker: 'FIT', label: 'Fitbit Inc', type: 'buy', qty: 50, price: 6.85, currency: 'USD', cost: 342.5, realizedPL: '', commission: -0.94, costBasis: '', source: 'degiro', yahooTicker: 'FIT', isin: 'US33812L1026' },
      { date: '2021-01-07', ticker: 'JUVE', label: 'Juventus FC', type: 'buy', qty: 1000, price: 0.8126, currency: 'EUR', cost: 812.6, realizedPL: '', commission: -4.33, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'JUVE.MI', isin: 'IT0000336518' },
      { date: '2021-01-18', ticker: 'FIT', label: 'Fitbit Inc', type: 'sell', qty: 200, price: 0, currency: 'USD', proceeds: 0, realizedPL: 97.82, commission: 0, costBasis: '', source: 'degiro', yahooTicker: 'FIT', isin: 'US33812L1026', note: 'opération sur titres, sans prix — P/L FITBIT 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-01-22', ticker: 'IBM', label: 'IBM Corporation', type: 'buy', qty: 7, price: 118.2, currency: 'USD', cost: 827.4, realizedPL: '', commission: -0.7, costBasis: '', source: 'degiro', splitFactor: 1.046, yahooTicker: 'IBM', isin: 'US4592001014' },
      { date: '2021-01-22', ticker: 'IBM', label: 'IBM Corporation', type: 'buy', qty: 3, price: 118.2, currency: 'USD', cost: 354.6, realizedPL: '', commission: -0.8, costBasis: '', source: 'degiro', splitFactor: 1.046, yahooTicker: 'IBM', isin: 'US4592001014' },
      { date: '2021-01-29', ticker: 'ACA', label: 'Crédit Agricole', type: 'sell', qty: 280, price: 9.404, currency: 'EUR', proceeds: 2633.12, realizedPL: 284.59, commission: -1.05, costBasis: '', source: 'degiro', yahooTicker: 'ACA.PA', isin: 'FR0000045072', note: 'P/L CREDIT AGRICOLE 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-01-29', ticker: 'ACA', label: 'Crédit Agricole', type: 'buy', qty: 140, price: 9.398, currency: 'EUR', cost: 1315.72, realizedPL: '', commission: -0.53, costBasis: '', source: 'degiro', yahooTicker: 'ACA.PA', isin: 'FR0000045072' },
      { date: '2021-01-29', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'buy', qty: 7, price: 502.8, currency: 'EUR', cost: 3519.6, realizedPL: '', commission: -1.41, costBasis: '', source: 'degiro', yahooTicker: 'MC.PA', isin: 'FR0000121014' },
      { date: '2021-01-29', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'buy', qty: 5, price: 502.8, currency: 'EUR', cost: 2514, realizedPL: '', commission: -1.01, costBasis: '', source: 'degiro', yahooTicker: 'MC.PA', isin: 'FR0000121014' },
      { date: '2021-01-29', ticker: 'CAP', label: 'Capgemini SE', type: 'sell', qty: 36, price: 119.85, currency: 'EUR', proceeds: 4314.6, realizedPL: 919.82, commission: -1.73, costBasis: '', source: 'degiro', yahooTicker: 'CAP.PA', isin: 'FR0000125338', note: 'P/L CAP GEMINI 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-01-29', ticker: 'GME', label: 'GameStop Corp', type: 'sell', qty: 20, price: 331.74, currency: 'USD', proceeds: 6634.8, realizedPL: -152.57, commission: -6.03, costBasis: '', source: 'degiro', splitFactor: 4, yahooTicker: 'GME', isin: 'US36467W1099', note: 'P/L GAMESTOP 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-01-29', ticker: 'GME', label: 'GameStop Corp', type: 'buy', qty: 20, price: 340.93, currency: 'USD', cost: 6818.6, realizedPL: '', commission: -6.18, costBasis: '', source: 'degiro', splitFactor: 4, yahooTicker: 'GME', isin: 'US36467W1099' },
      { date: '2021-01-29', ticker: 'V', label: 'Visa Inc', type: 'sell', qty: 5, price: 198.15, currency: 'USD', proceeds: 990.75, realizedPL: 15.53, commission: -1.34, costBasis: '', source: 'degiro', yahooTicker: 'V', isin: 'US92826C8394', note: 'P/L VISA 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-02-08', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 1000, price: 0.427, currency: 'EUR', cost: 427, realizedPL: '', commission: -0.17, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-09', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 3000, price: 0.443, currency: 'EUR', cost: 1329, realizedPL: '', commission: -0.53, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-10', ticker: 'ATO', label: 'Atos SE', type: 'sell', qty: 20, price: 65.4, currency: 'EUR', proceeds: 1308, realizedPL: 59.25, commission: -0.52, costBasis: '', source: 'degiro', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732', note: 'P/L ATOS 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-02-11', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 1900, price: 0.318, currency: 'EUR', cost: 604.2, realizedPL: '', commission: -0.24, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-11', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 977, price: 0.318, currency: 'EUR', cost: 310.69, realizedPL: '', commission: -0.12, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-11', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 902, price: 0.318, currency: 'EUR', cost: 286.84, realizedPL: '', commission: -0.11, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-11', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 721, price: 0.318, currency: 'EUR', cost: 229.28, realizedPL: '', commission: -0.09, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-11', ticker: 'SAP', label: 'SAP SE (ADR)', type: 'sell', qty: 13, price: 131.85, currency: 'USD', proceeds: 1714.05, realizedPL: '', commission: -1.45, costBasis: '', source: 'degiro', yahooTicker: 'SAP', isin: 'US8030542042' },
      { date: '2021-02-11', ticker: 'SAP', label: 'SAP SE (ADR)', type: 'sell', qty: 2, price: 131.85, currency: 'USD', proceeds: 263.7, realizedPL: 45.29, commission: -0.73, costBasis: '', source: 'degiro', yahooTicker: 'SAP', isin: 'US8030542042', note: 'P/L SAP 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-02-15', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 800, price: 0.323, currency: 'EUR', cost: 258.4, realizedPL: '', commission: -0.1, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-19', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 4440, price: 0.344, currency: 'EUR', cost: 1527.36, realizedPL: '', commission: -0.61, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-19', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 3000, price: 0.3422, currency: 'EUR', cost: 1026.6, realizedPL: '', commission: -0.41, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-02-19', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 2560, price: 0.344, currency: 'EUR', cost: 880.64, realizedPL: '', commission: -0.35, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-03-01', ticker: 'EN', label: 'Bouygues SA', type: 'sell', qty: 50, price: 34.22, currency: 'EUR', proceeds: 1711, realizedPL: 442.02, commission: -0.68, costBasis: '', source: 'degiro', yahooTicker: 'EN.PA', isin: 'FR0000120503', note: 'P/L BOUYGUES 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-03-01', ticker: 'JUVE', label: 'Juventus FC', type: 'sell', qty: 1000, price: 0.8304, currency: 'EUR', proceeds: 830.4, realizedPL: 8.33, commission: -4.33, costBasis: '', source: 'degiro', splitFactor: 0.1, yahooTicker: 'JUVE.MI', isin: 'IT0000336518', note: 'P/L JUVENTUS 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-03-01', ticker: 'FDX', label: 'FedEx Corporation', type: 'sell', qty: 7, price: 260.7, currency: 'USD', proceeds: 1824.9, realizedPL: '', commission: -2.04, costBasis: '', source: 'degiro', splitFactor: 1.241, yahooTicker: 'FDX', isin: 'US31428X1063' },
      { date: '2021-03-09', ticker: 'VLTA', label: 'Tortoise Acquisition II (SNPR)', type: 'buy', qty: 200, price: 12.01, currency: 'USD', cost: 2402, realizedPL: '', commission: -3.19, costBasis: '', source: 'degiro', isin: 'KYG895541020' },
      { date: '2021-03-09', ticker: 'FDX', label: 'FedEx Corporation', type: 'sell', qty: 6, price: 259.5, currency: 'USD', proceeds: 1557, realizedPL: '', commission: -1.83, costBasis: '', source: 'degiro', splitFactor: 1.241, yahooTicker: 'FDX', isin: 'US31428X1063' },
      { date: '2021-03-09', ticker: 'FDX', label: 'FedEx Corporation', type: 'sell', qty: 4, price: 259.5, currency: 'USD', proceeds: 1038, realizedPL: 1326.59, commission: -0.88, costBasis: '', source: 'degiro', splitFactor: 1.241, yahooTicker: 'FDX', isin: 'US31428X1063', note: 'P/L FEDEX 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-03-09', ticker: 'IBM', label: 'IBM Corporation', type: 'sell', qty: 10, price: 124.89, currency: 'USD', proceeds: 1248.9, realizedPL: 77.25, commission: -1.58, costBasis: '', source: 'degiro', splitFactor: 1.046, yahooTicker: 'IBM', isin: 'US4592001014', note: 'P/L IBM 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-03-10', ticker: 'VLTA', label: 'Tortoise Acquisition II (SNPR)', type: 'buy', qty: 100, price: 11.505, currency: 'USD', cost: 1150.5, realizedPL: '', commission: -1.81, costBasis: '', source: 'degiro', isin: 'KYG895541020' },
      { date: '2021-03-10', ticker: 'VLTA', label: 'Tortoise Acquisition II (SNPR)', type: 'buy', qty: 50, price: 11.52, currency: 'USD', cost: 576, realizedPL: '', commission: -0.65, costBasis: '', source: 'degiro', isin: 'KYG895541020' },
      { date: '2021-03-10', ticker: 'VLTA', label: 'Tortoise Acquisition II (SNPR)', type: 'buy', qty: 40, price: 11.5, currency: 'USD', cost: 460, realizedPL: '', commission: -1.02, costBasis: '', source: 'degiro', isin: 'KYG895541020' },
      { date: '2021-05-10', ticker: 'VLTA', label: 'Tortoise Acquisition II (SNPR)', type: 'buy', qty: 200, price: 9.99, currency: 'USD', cost: 1998, realizedPL: '', commission: -2.81, costBasis: '', source: 'degiro', isin: 'KYG895541020' },
      { date: '2021-06-24', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'sell', qty: 3500, price: 0.4629, currency: 'EUR', proceeds: 1620.15, realizedPL: '', commission: -0.65, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-07-20', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'buy', qty: 28, price: 187.7975, currency: 'USD', cost: 5258.33, realizedPL: '', commission: 0, costBasis: '', source: 'degiro', corporateAction: true, splitFactor: 10, yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2021-07-20', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 7, price: 751.19, currency: 'USD', proceeds: 5258.33, realizedPL: 0, commission: 0, costBasis: '', source: 'degiro', corporateAction: true, splitFactor: 40, yahooTicker: 'NVDA', isin: 'US67066G1040', note: 'P/L NVIDIA 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-08-06', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'sell', qty: 16, price: 701.9, currency: 'EUR', proceeds: 11230.4, realizedPL: 3622.54, commission: -4.49, costBasis: '', source: 'degiro', yahooTicker: 'MC.PA', isin: 'FR0000121014', note: 'P/L LVMH 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-08-09', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'sell', qty: 11816, price: 0.4984, currency: 'EUR', proceeds: 5889.09, realizedPL: '', commission: -2.36, costBasis: '', source: 'degiro', isin: 'FR0012789949' },
      { date: '2021-08-09', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'sell', qty: 3984, price: 0.4984, currency: 'EUR', proceeds: 1985.63, realizedPL: 2608.34, commission: -0.79, costBasis: '', source: 'degiro', isin: 'FR0012789949', note: 'P/L EUROPCAR 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-08-17', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'buy', qty: 30, price: 194.15, currency: 'USD', cost: 5824.5, realizedPL: '', commission: -5.57, costBasis: '', source: 'degiro', splitFactor: 10, yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2021-08-19', ticker: 'DIS', label: 'Walt Disney Company', type: 'buy', qty: 20, price: 173.1, currency: 'USD', cost: 3462, realizedPL: '', commission: -3.53, costBasis: '', source: 'degiro', yahooTicker: 'DIS', isin: 'US2546871060' },
      { date: '2021-08-27', ticker: 'VLTA', label: 'Tortoise Acquisition II (SNPR)', type: 'sell', qty: 590, price: 9.3, currency: 'USD', proceeds: 5487, realizedPL: -851.09, commission: 0, costBasis: '', source: 'degiro', corporateAction: true, isin: 'KYG895541020', note: 'P/L TORTOISE ACQUISITION (SNPR→VLTA) 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2021-08-27', ticker: 'VLTA', label: 'Volta Inc (ex-SNPR)', type: 'buy', qty: 590, price: 9.3, currency: 'USD', cost: 5487, realizedPL: '', commission: 0, costBasis: '', source: 'degiro', corporateAction: true, yahooTicker: 'VLTA', isin: 'US92873V1026' },
      { date: '2021-09-24', ticker: 'DIS', label: 'Walt Disney Company', type: 'sell', qty: 26, price: 175.45, currency: 'USD', proceeds: 4561.7, realizedPL: '', commission: -3.99, costBasis: '', source: 'degiro', yahooTicker: 'DIS', isin: 'US2546871060' },
      { date: '2021-09-24', ticker: 'DIS', label: 'Walt Disney Company', type: 'sell', qty: 4, price: 175.45, currency: 'USD', proceeds: 701.8, realizedPL: 749.58, commission: -1.11, costBasis: '', source: 'degiro', yahooTicker: 'DIS', isin: 'US2546871060', note: 'P/L WALT DISNEY 2021 du rapport annuel, porté sur cette ligne' },
      { date: '2023-03-31', ticker: 'VLTA', label: 'Volta Inc (ex-SNPR)', type: 'sell', qty: 590, price: 0, currency: 'USD', proceeds: 0, realizedPL: -4183.2, commission: 0, costBasis: '', source: 'degiro', yahooTicker: 'VLTA', isin: 'US92873V1026', note: 'opération sur titres, sans prix — P/L VOLTA (ex-SNPR) 2023 du rapport annuel, porté sur cette ligne' },
      { date: '2023-07-27', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 4, price: 473.4, currency: 'USD', proceeds: 1893.6, realizedPL: 1191.53, commission: -6.31, costBasis: '', source: 'degiro', splitFactor: 10, yahooTicker: 'NVDA', isin: 'US67066G1040', note: 'P/L NVIDIA 2023 du rapport annuel, porté sur cette ligne' },
      { date: '2023-07-27', ticker: 'SAP', label: 'SAP SE (ADR)', type: 'sell', qty: 27, price: 135.2, currency: 'USD', proceeds: 3650.4, realizedPL: 471.19, commission: -10.3, costBasis: '', source: 'degiro', yahooTicker: 'SAP', isin: 'US8030542042', note: 'P/L SAP 2023 du rapport annuel, porté sur cette ligne' },
      { date: '2024-06-10', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'buy', qty: 540, price: 120.888, currency: 'USD', cost: 65279.52, realizedPL: '', commission: 0, costBasis: '', source: 'degiro', corporateAction: true, yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2024-06-10', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 54, price: 1208.88, currency: 'USD', proceeds: 60638.15, realizedPL: '', commission: 0, costBasis: '', source: 'degiro', corporateAction: true, splitFactor: 10, yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2025-02-27', ticker: 'SPOT', label: 'Spotify Technology SA', type: 'sell', qty: 2, price: 606.89, currency: 'USD', proceeds: 1213.78, realizedPL: 940.57, commission: -4.91, costBasis: '', source: 'degiro', yahooTicker: 'SPOT', isin: 'LU1778762911', note: 'P/L SPOTIFY 2025 du rapport annuel, porté sur cette ligne' },
      { date: '2025-02-27', ticker: 'DIS', label: 'Walt Disney Company', type: 'sell', qty: 5, price: 112.9, currency: 'USD', proceeds: 564.5, realizedPL: -82.56, commission: -2, costBasis: '', source: 'degiro', yahooTicker: 'DIS', isin: 'US2546871060', note: 'P/L DISNEY 2025 du rapport annuel, porté sur cette ligne' },
      { date: '2025-04-07', ticker: 'INFY', label: 'Infosys Limited (ADR)', type: 'sell', qty: 200, price: 16.95, currency: 'USD', proceeds: 3390, realizedPL: '', commission: -9.75, costBasis: '', source: 'degiro', yahooTicker: 'INFY', isin: 'US4567881085' },
      { date: '2025-04-07', ticker: 'INFY', label: 'Infosys Limited (ADR)', type: 'sell', qty: 100, price: 16.95, currency: 'USD', proceeds: 1695, realizedPL: 1234.46, commission: -3.87, costBasis: '', source: 'degiro', yahooTicker: 'INFY', isin: 'US4567881085', note: 'P/L INFOSYS 2025 du rapport annuel, porté sur cette ligne' },
      { date: '2025-04-07', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 140, price: 98.295, currency: 'USD', proceeds: 13761.3, realizedPL: '', commission: -33.44, costBasis: '', source: 'degiro', yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2025-04-07', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 100, price: 98.4, currency: 'USD', proceeds: 9840, realizedPL: '', commission: -24.48, costBasis: '', source: 'degiro', yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2025-04-07', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 100, price: 97.6, currency: 'USD', proceeds: 9760, realizedPL: '', commission: -22.29, costBasis: '', source: 'degiro', yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2025-04-07', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 100, price: 97.6, currency: 'USD', proceeds: 9760, realizedPL: '', commission: -24.29, costBasis: '', source: 'degiro', yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2025-04-07', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 77, price: 98.4, currency: 'USD', proceeds: 7576.8, realizedPL: '', commission: -17.31, costBasis: '', source: 'degiro', yahooTicker: 'NVDA', isin: 'US67066G1040' },
      { date: '2025-04-07', ticker: 'NVDA', label: 'NVIDIA Corporation', type: 'sell', qty: 23, price: 98.4, currency: 'USD', proceeds: 2263.2, realizedPL: 41354.5, commission: -5.17, costBasis: '', source: 'degiro', yahooTicker: 'NVDA', isin: 'US67066G1040', note: 'P/L NVIDIA 2025 du rapport annuel, porté sur cette ligne' },
      // Fonds monétaire DEGIRO : ce n'est pas une transaction de marché, il n'apparaît donc
      // pas au relevé de transactions. La ligne est conservée pour que le −3,42 € du rapport
      // annuel 2020 reste visible dans le tableau des positions clôturées.
      { date: '2020-06-01', ticker: 'MSLIQ', label: 'MS Liquidity Fund', type: 'sell', qty: 0, price: '', currency: 'EUR', proceeds: '', realizedPL: -3.42, commission: '', costBasis: '', source: 'degiro', note: 'Fonds monétaire — P/L du rapport annuel 2020, hors relevé de transactions' },
      // ══════════════════════════════════════════════════════════════════════════════
      //  PEA BOURSORAMA — 54 avis d'opéré (archive RGPD BoursoBank du 06/11/2026)
      // ══════════════════════════════════════════════════════════════════════════════
      // Une ligne par avis, du 22/07/2021 au 11/03/2025. `cost` et `proceeds` sont les montants NETS
      // de l'avis (commission et taxe sur les transactions incluses) : le P/L par titre les intègre.
      // `splitFactor` = titres d'aujourd'hui par titre de l'époque, comme pour DEGIRO : Atos 1:10 000
      // (24/04/2025), Worldline 1:40 (15/06/2026). Sert au « si gardé » des positions clôturées.
      { date: '2021-07-22', ticker: 'RMS', label: 'Hermès International', type: 'buy', qty: 1, price: 1260, currency: 'EUR', cost: 1270.08, realizedPL: '', commission: -6.3, ftt: -3.78, costBasis: '', source: 'pea', yahooTicker: 'RMS.PA', isin: 'FR0000052292' },
      { date: '2021-07-22', ticker: 'FDJ', label: 'La Française des Jeux', type: 'buy', qty: 50, price: 48.85, currency: 'EUR', cost: 2462.04, realizedPL: '', commission: -12.21, ftt: -7.33, costBasis: '', source: 'pea', yahooTicker: 'FDJU.PA', isin: 'FR0013451333' },
      { date: '2021-07-26', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'buy', qty: 12000, price: 0.4631, currency: 'EUR', cost: 5573.85, realizedPL: '', commission: -16.65, ftt: -0, costBasis: '', source: 'pea', isin: 'FR0012789949' },
      { date: '2021-07-27', ticker: 'CDI', label: 'Christian Dior', type: 'buy', qty: 5, price: 683, currency: 'EUR', cost: 3441.9, realizedPL: '', commission: -16.65, ftt: -10.25, costBasis: '', source: 'pea', yahooTicker: 'CDI.PA', isin: 'FR0000130403' },
      { date: '2021-08-16', ticker: 'SOI', label: 'Soitec', type: 'buy', qty: 5, price: 195.5, currency: 'EUR', cost: 985.32, realizedPL: '', commission: -4.89, ftt: -2.93, costBasis: '', source: 'pea', yahooTicker: 'SOI.PA', isin: 'FR0013227113' },
      { date: '2021-08-17', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'buy', qty: 15, price: 689.4, currency: 'EUR', cost: 10394.77, realizedPL: '', commission: -22.75, ftt: -31.02, costBasis: '', source: 'pea', yahooTicker: 'MC.PA', isin: 'FR0000121014' },
      { date: '2021-08-19', ticker: 'SOI', label: 'Soitec', type: 'buy', qty: 5, price: 186.5, currency: 'EUR', cost: 939.96, realizedPL: '', commission: -4.66, ftt: -2.8, costBasis: '', source: 'pea', yahooTicker: 'SOI.PA', isin: 'FR0013227113' },
      { date: '2021-08-19', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'buy', qty: 5, price: 617.6, currency: 'EUR', cost: 3112.7, realizedPL: '', commission: -15.44, ftt: -9.26, costBasis: '', source: 'pea', yahooTicker: 'MC.PA', isin: 'FR0000121014' },
      { date: '2021-09-07', ticker: 'EUCAR', label: 'Europcar Mobility Group', type: 'sell', qty: 12000, price: 0.5, currency: 'EUR', proceeds: 5983.35, realizedPL: '', commission: -16.65, ftt: -0, costBasis: '', source: 'pea', isin: 'FR0012789949' },
      { date: '2021-09-15', ticker: 'KER', label: 'Kering', type: 'buy', qty: 10, price: 638.1, currency: 'EUR', cost: 6416.79, realizedPL: '', commission: -16.65, ftt: -19.14, costBasis: '', source: 'pea', yahooTicker: 'KER.PA', isin: 'FR0000121485' },
      { date: '2022-01-20', ticker: 'SOI', label: 'Soitec', type: 'buy', qty: 15, price: 164.3, currency: 'EUR', cost: 2484.21, realizedPL: '', commission: -12.32, ftt: -7.39, costBasis: '', source: 'pea', yahooTicker: 'SOI.PA', isin: 'FR0013227113' },
      { date: '2022-01-21', ticker: 'RMS', label: 'Hermès International', type: 'buy', qty: 2, price: 1353, currency: 'EUR', cost: 2727.65, realizedPL: '', commission: -13.53, ftt: -8.12, costBasis: '', source: 'pea', yahooTicker: 'RMS.PA', isin: 'FR0000052292' },
      { date: '2022-01-27', ticker: 'RMS', label: 'Hermès International', type: 'buy', qty: 2, price: 1282, currency: 'EUR', cost: 2584.51, realizedPL: '', commission: -12.82, ftt: -7.69, costBasis: '', source: 'pea', yahooTicker: 'RMS.PA', isin: 'FR0000052292' },
      { date: '2022-02-11', ticker: 'RMS', label: 'Hermès International', type: 'buy', qty: 2, price: 1202, currency: 'EUR', cost: 2423.23, realizedPL: '', commission: -12.02, ftt: -7.21, costBasis: '', source: 'pea', yahooTicker: 'RMS.PA', isin: 'FR0000052292' },
      { date: '2022-03-18', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 50, price: 27.37, currency: 'EUR', cost: 1379.45, realizedPL: '', commission: -6.84, ftt: -4.11, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2022-04-01', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 50, price: 24.41, currency: 'EUR', cost: 1230.26, realizedPL: '', commission: -6.1, ftt: -3.66, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2022-05-20', ticker: 'RMS', label: 'Hermès International', type: 'buy', qty: 4, price: 1037, currency: 'EUR', cost: 4177.09, realizedPL: '', commission: -16.65, ftt: -12.44, costBasis: '', source: 'pea', yahooTicker: 'RMS.PA', isin: 'FR0000052292' },
      { date: '2022-09-16', ticker: 'CAP', label: 'Capgemini', type: 'buy', qty: 10, price: 165.6, currency: 'EUR', cost: 1669.25, realizedPL: '', commission: -8.28, ftt: -4.97, costBasis: '', source: 'pea', yahooTicker: 'CAP.PA', isin: 'FR0000125338' },
      { date: '2022-09-16', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 40, price: 8.314, currency: 'EUR', cost: 335.22, realizedPL: '', commission: -1.66, ftt: -1, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2023-03-15', ticker: 'CAP', label: 'Capgemini', type: 'buy', qty: 5, price: 165.5, currency: 'EUR', cost: 834.12, realizedPL: '', commission: -4.14, ftt: -2.48, costBasis: '', source: 'pea', yahooTicker: 'CAP.PA', isin: 'FR0000125338' },
      { date: '2023-04-05', ticker: 'KER', label: 'Kering', type: 'buy', qty: 2, price: 564.5, currency: 'EUR', cost: 1138.04, realizedPL: '', commission: -5.65, ftt: -3.39, costBasis: '', source: 'pea', yahooTicker: 'KER.PA', isin: 'FR0000121485' },
      { date: '2023-05-04', ticker: 'CAP', label: 'Capgemini', type: 'buy', qty: 5, price: 161.8, currency: 'EUR', cost: 815.48, realizedPL: '', commission: -4.05, ftt: -2.43, costBasis: '', source: 'pea', yahooTicker: 'CAP.PA', isin: 'FR0000125338' },
      { date: '2023-05-04', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 40, price: 12.17, currency: 'EUR', cost: 490.69, realizedPL: '', commission: -2.43, ftt: -1.46, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2023-07-26', ticker: 'SOI', label: 'Soitec', type: 'sell', qty: 25, price: 170.5, currency: 'EUR', proceeds: 4245.85, realizedPL: '', commission: -16.65, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'SOI.PA', isin: 'FR0013227113' },
      { date: '2023-07-26', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'buy', qty: 5, price: 806, currency: 'EUR', cost: 4058.74, realizedPL: '', commission: -16.65, ftt: -12.09, costBasis: '', source: 'pea', yahooTicker: 'MC.PA', isin: 'FR0000121014' },
      { date: '2023-09-26', ticker: 'KER', label: 'Kering', type: 'buy', qty: 2, price: 429.05, currency: 'EUR', cost: 864.96, realizedPL: '', commission: -4.29, ftt: -2.57, costBasis: '', source: 'pea', yahooTicker: 'KER.PA', isin: 'FR0000121485' },
      { date: '2024-01-19', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 79, price: 3.301, currency: 'EUR', cost: 262.08, realizedPL: '', commission: -1.3, ftt: -0, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2024-06-28', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 500, price: 0.987, currency: 'EUR', cost: 495.97, realizedPL: '', commission: -2.47, ftt: -0, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2024-07-18', ticker: 'PE500', label: 'Amundi PEA S&P 500 ESG', type: 'buy', qty: 29, price: 42.549, currency: 'EUR', cost: 1240.09, realizedPL: '', commission: -6.17, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'PE500.PA', isin: 'FR0013412285' },
      { date: '2024-07-24', ticker: 'KER', label: 'Kering', type: 'buy', qty: 5, price: 299.65, currency: 'EUR', cost: 1510.23, realizedPL: '', commission: -7.49, ftt: -4.49, costBasis: '', source: 'pea', yahooTicker: 'KER.PA', isin: 'FR0000121485' },
      { date: '2024-07-30', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 1200, price: 0.8202, currency: 'EUR', cost: 989.16, realizedPL: '', commission: -4.92, ftt: -0, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2024-08-01', ticker: 'WLN', label: 'Worldline', type: 'buy', qty: 150, price: 8.652, currency: 'EUR', cost: 1308.18, realizedPL: '', commission: -6.49, ftt: -3.89, costBasis: '', source: 'pea', splitFactor: 0.025, yahooTicker: 'WLN.PA', isin: 'FR0011981968' },
      { date: '2024-08-01', ticker: 'WLN', label: 'Worldline', type: 'buy', qty: 80, price: 8.58, currency: 'EUR', cost: 691.89, realizedPL: '', commission: -3.43, ftt: -2.06, costBasis: '', source: 'pea', splitFactor: 0.025, yahooTicker: 'WLN.PA', isin: 'FR0011981968' },
      { date: '2024-08-05', ticker: 'WLN', label: 'Worldline', type: 'buy', qty: 250, price: 7.658, currency: 'EUR', cost: 1929.81, realizedPL: '', commission: -9.57, ftt: -5.74, costBasis: '', source: 'pea', splitFactor: 0.025, yahooTicker: 'WLN.PA', isin: 'FR0011981968' },
      { date: '2024-08-05', ticker: 'PE500', label: 'Amundi PEA S&P 500 ESG', type: 'buy', qty: 49, price: 38.95, currency: 'EUR', cost: 1918.09, realizedPL: '', commission: -9.54, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'PE500.PA', isin: 'FR0013412285' },
      { date: '2024-08-06', ticker: 'PTPXE', label: 'Amundi PEA Japon TOPIX', type: 'buy', qty: 85, price: 24.86, currency: 'EUR', cost: 2123.67, realizedPL: '', commission: -10.57, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'PTPXE.PA', isin: 'FR0013411980' },
      { date: '2024-09-10', ticker: 'RNO', label: 'Renault', type: 'buy', qty: 35, price: 38.47, currency: 'EUR', cost: 1357.22, realizedPL: '', commission: -6.73, ftt: -4.04, costBasis: '', source: 'pea', yahooTicker: 'RNO.PA', isin: 'FR0000131906' },
      { date: '2024-09-10', ticker: 'FR', label: 'Valeo', type: 'buy', qty: 200, price: 8.714, currency: 'EUR', cost: 1756.74, realizedPL: '', commission: -8.71, ftt: -5.23, costBasis: '', source: 'pea', yahooTicker: 'FR.PA', isin: 'FR0013176526' },
      { date: '2024-09-11', ticker: 'ATO', label: 'Atos SE', type: 'buy', qty: 1000, price: 0.667, currency: 'EUR', cost: 670.34, realizedPL: '', commission: -3.34, ftt: -0, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2024-09-20', ticker: 'WLN', label: 'Worldline', type: 'buy', qty: 45, price: 6.13, currency: 'EUR', cost: 278.06, realizedPL: '', commission: -1.38, ftt: -0.83, costBasis: '', source: 'pea', splitFactor: 0.025, yahooTicker: 'WLN.PA', isin: 'FR0011981968' },
      { date: '2025-03-07', ticker: 'WLN', label: 'Worldline', type: 'sell', qty: 525, price: 7.156, currency: 'EUR', proceeds: 3740.25, realizedPL: '', commission: -16.65, ftt: -0, costBasis: '', source: 'pea', splitFactor: 0.025, yahooTicker: 'WLN.PA', isin: 'FR0011981968' },
      { date: '2025-03-10', ticker: 'FR', label: 'Valeo', type: 'sell', qty: 200, price: 10.36, currency: 'EUR', proceeds: 2061.64, realizedPL: '', commission: -10.36, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'FR.PA', isin: 'FR0013176526' },
      { date: '2025-03-10', ticker: 'ATO', label: 'Atos SE', type: 'sell', qty: 2959, price: 0.0044, currency: 'EUR', proceeds: 12.95, realizedPL: '', commission: -0.07, ftt: -0, costBasis: '', source: 'pea', splitFactor: 0.0001, yahooTicker: 'ATO.PA', isin: 'FR0000051732' },
      { date: '2025-03-10', ticker: 'KER', label: 'Kering', type: 'sell', qty: 19, price: 255.7, currency: 'EUR', proceeds: 4841.65, realizedPL: '', commission: -16.65, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'KER.PA', isin: 'FR0000121485' },
      { date: '2025-03-11', ticker: 'PTPXE', label: 'Amundi PEA Japon TOPIX', type: 'sell', qty: 85, price: 28.16, currency: 'EUR', proceeds: 2381.63, realizedPL: '', commission: -11.97, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'PTPXE.PA', isin: 'FR0013411980' },
      { date: '2025-03-11', ticker: 'FDJ', label: 'La Française des Jeux', type: 'sell', qty: 50, price: 31.88, currency: 'EUR', proceeds: 1586.03, realizedPL: '', commission: -7.97, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'FDJU.PA', isin: 'FR0013451333' },
      { date: '2025-03-11', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'sell', qty: 24, price: 632.9, currency: 'EUR', proceeds: 15156.18, realizedPL: '', commission: -33.42, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'MC.PA', isin: 'FR0000121014' },
      { date: '2025-03-11', ticker: 'MC', label: 'LVMH Moët Hennessy', type: 'sell', qty: 1, price: 632.9, currency: 'EUR', proceeds: 629.74, realizedPL: '', commission: -3.16, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'MC.PA', isin: 'FR0000121014' },
      { date: '2025-03-11', ticker: 'CDI', label: 'Christian Dior', type: 'buy', qty: 5, price: 581.5, currency: 'EUR', cost: 2922.04, realizedPL: '', commission: -14.54, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'CDI.PA', isin: 'FR0000130403' },
      { date: '2025-03-11', ticker: 'RMS', label: 'Hermès International', type: 'sell', qty: 11, price: 2518, currency: 'EUR', proceeds: 27637.06, realizedPL: '', commission: -60.94, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'RMS.PA', isin: 'FR0000052292' },
      { date: '2025-03-11', ticker: 'RNO', label: 'Renault', type: 'sell', qty: 35, price: 48.09, currency: 'EUR', proceeds: 1674.73, realizedPL: '', commission: -8.42, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'RNO.PA', isin: 'FR0000131906' },
      { date: '2025-03-11', ticker: 'CAP', label: 'Capgemini', type: 'sell', qty: 20, price: 152.85, currency: 'EUR', proceeds: 3041.71, realizedPL: '', commission: -15.29, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'CAP.PA', isin: 'FR0000125338' },
      { date: '2025-03-11', ticker: 'PE500', label: 'Amundi PEA S&P 500 ESG', type: 'sell', qty: 78, price: 41.92, currency: 'EUR', proceeds: 3253.41, realizedPL: '', commission: -16.35, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'PE500.PA', isin: 'FR0013412285' },
      { date: '2025-03-11', ticker: 'CDI', label: 'Christian Dior', type: 'sell', qty: 10, price: 574, currency: 'EUR', proceeds: 5723.35, realizedPL: '', commission: -16.65, ftt: -0, costBasis: '', source: 'pea', yahooTicker: 'CDI.PA', isin: 'FR0000130403' },
    ],

    // ──────────────────────────────────────────────────────
    // PASSIF — dettes / obligations
    // ──────────────────────────────────────────────────────
    tva: -16000,             // TVA à payer (négatif = dette) — montant NOMINAL
    // Probabilité que la TVA soit effectivement réclamée/payée (v548, 19/09/2026 : Amine estime
    // qu'elle ne sera probablement pas réclamée). Le NW porte tva × tvaProbability, comme les créances.
    tvaProbability: 0.25,

    // ──────────────────────────────────────────────────────
    // FACTURATION — Positions inter-personnes
    // Source: https://lallakenza.github.io/facturation/
    // Montants en MAD (scénario "si je paye au Maroc")
    // Positif = on me doit, Négatif = je dois
    // ──────────────────────────────────────────────────────
    // ── FACTURATION : PLUS AUCUNE VALEUR ICI ──────────────────────────────────────────
    // Ces montants servaient de repli hors ligne. Confrontés au contrat que 2048 publie
    // désormais (js/facturation_contract.js), ils se sont révélés faux sur trois points :
    // Benoit y était DÉBITEUR (−196 915 MAD) là où le contrat le donne CRÉANCIER
    // (+17 566), Bob (−92 376) n'y figurait pas du tout, et le net valait −1 424 € contre
    // −788 €. Un repli faux est pire qu'une absence : il ne se distingue pas d'une donnée
    // juste. Sans contrat, la facturation vaut désormais zéro et l'écran affiche
    // « indisponible ».
    // Source unique : https://lallakenza.github.io/2048/data/networth-bridge.json
    //
    // ── ARGENT QUI TRANSITE SANS APPARTENIR À AMINE ──────────────────────────────────────
    // Le périmètre est déclaré dans FONDS_DE_TIERS (fin de fichier) : tout encaissement qui
    // appartient à un tiers doit y figurer, et porter une contrepartie dès qu'il se trouve
    // dans un solde suivi ici. Rien de tout cela n'est un revenu.
  },

  // ════════════════════════════════════════════════════════
  // NEZHA
  // ════════════════════════════════════════════════════════
  nezha: {
    // ── Cash détaillé Nezha (relevés 19 avril 2026) ──
    cash: {
      revolutEUR: 1322.41,     // EUR — Revolut France, tous comptes (0%) — MAJ 07/11/2026 : capture app 4 322,41 − 3 000 envoyés à Amine le même jour. Avant : 4 403,76 (19/09)
      creditMutuelCC: 1004.19, // EUR — Crédit Mutuel compte courant (0%) — MAJ 07/11/2026 (capture app, après l'échéance de prêt de 987,62 le 06/11 ; série dans RELEVES_QUOTIDIENS.credit_mutuel)
      lclLivretA: 10,          // EUR — LCL Livret A (1.5% défiscalisé) — MAJ 07/11/2026 (déclaratif Amine : LCL 3 525,50 au total, dont Livret A 10). Les 8 000 € versés sur IBKR le 05/11 en sont partis
      lclCompteDepots: 1515.5, // EUR — LCL Compte principal (0%) — MAJ 07/11/2026 (déclaratif : 3 525,50 − 10 du Livret A − 2 000 envoyés à Amine le même jour)
      attijariwafarMAD: 14299.47, // MAD — Attijariwafa Compte chèque MRE (0%) — MAJ 07/11/2026 (capture app). Avant : 5 532,83 (19/09, déclaratif)
      wioAED: 111043,          // AED — Wio, espace rose « Nezha money pas touchi » (1 mois renouvelable, rouvert le 06/12, échéance 06/01/2027 ; inchangé à la capture du 13/12/2026) = Nezha — v619 : capture de l'app du 30/11/2026 (retraits de 100 et 10 000 le 22/11, e-mails Wio ; ouvert le 07/11 à 121 143 = « Nezha money » 101 084,17 + 20 000 donnés par Amine). Avant : 121 143 (07/11)
    },
    // ── IBKR Nezha — compte-titres PROPRE à Nezha (≠ compte d'Amine), ventilé comme celui d'Amine ──
    // Même schéma que amine.ibkr : positions (valorisées au prix live), trades (P&L de période),
    // cash par devise. Source : captures de l'app IBKR de Nezha le 19/09/2026 — valeur nette
    // 16 379 €, valeur de marché des titres 8 434,32 € — puis captures du 07/11/2026 (v594) : virement
    // de 8 000 € depuis LCL (envoyé le 05/11, disponible le 06/11, réf. 583168037), achats de MWRD
    // et SXR8 le 06/11, valeur nette 24 229 €, cash EUR 812,02 €.
    // Le cash courtier est reclassé en « Cash » comme pour Amine ; les titres vont en « Actions ».
    ibkr: {
      positions: [
        // Cours de repli commun aux deux comptes, clôture du 30/11 dans PRICE_SNAPSHOT.
        { ticker: 'VWCE.DE', shares: 50,     price: 167.78, costBasis: 165.26, currency: 'EUR', label: 'Vanguard FTSE All-World (VWCE)', sector: 'etf', geo: 'world', ytdOpen: 145.14, mtdOpen: 166.62, oneMonthAgo: 166.50 },
        // 0,8906 action Interactive Brokers Group (NASDAQ) — ligne ANCIENNE (coût ≈ 71 USD, niveau
        // de cours oct. 2025–avr. 2026), date d'entrée inconnue ⇒ aucun trade : le P&L de période
        // part des cours de référence Yahoo (tous postérieurs à l'entrée probable). PRU déduit du
        // P&L latent de l'app (116 € au total − 100,87 € sur VWCE ≈ 15 € sur cette ligne).
        { ticker: 'IBKR', premierConstat: '2026-09-19', shares: 0.8906, price: 75.82,  costBasis: 71.18,  currency: 'USD', label: 'Interactive Brokers (IBKR)', sector: 'finance', geo: 'us', ytdOpen: 67.23, mtdOpen: 90.39, oneMonthAgo: 90.54 },
        // v594 — achats du 06/11/2026 (capture de l'app du 07/11). Cours de repli = clôtures Yahoo du
        // 06/11 ; refs = clôtures Yahoo du 02/01, du 02/11 et du 07/10/2026 (achetés après : non utilisées).
        { ticker: 'MWRD.PA', shares: 50,     price: 159.98, costBasis: 159.29, currency: 'EUR', label: 'Amundi Core MSCI World (MWRD)', sector: 'etf', geo: 'world', ytdOpen: 139.78, mtdOpen: 163.17, oneMonthAgo: 165.14 },
        { ticker: 'SXR8.DE', shares: 10,     price: 719.16, costBasis: 716.88, currency: 'EUR', label: 'iShares Core S&P 500 (SXR8)', sector: 'etf', geo: 'us', ytdOpen: 624.74, mtdOpen: 735.36, oneMonthAgo: 750.62 },
      ],
      // ⚠ À METTRE À JOUR une fois le compte IBKR de Nezha connecté (connecteur ou relevé
      //   d'activité) : dates, prix d'exécution et commissions RÉELS de chaque trade, date et coût
      //   d'entrée de la ligne IBKR, cash exact. Les valeurs ci-dessous sont ESTIMÉES (19/09/2026).
      trades: [
        // Date ESTIMÉE : « il y a 2-3 jours » (Amine, 19/09) + seule séance Xetra récente dont la
        // fourchette contient le PRU (15/09 : 164,98–166,08 ; le 16/09 et le 17/09 cotent au-dessus).
        // Le PRU IBKR inclut la commission, non ventilée par l'app. Sans effet sur le P&L MTD/1M/YTD
        // (achat postérieur au 1er sept. et au 19/08 dans les deux cas).
        { date: '2026-09-15', ticker: 'VWCE.DE', label: 'Vanguard FTSE All-World', type: 'buy', qty: 50, price: 165.26, currency: 'EUR', cost: 8263, commission: 0, costBasis: 165.26, source: 'ibkr-app', note: 'PRU commission incluse ; date déduite' },
        // v594 — date établie par l'app : sur ces deux lignes, le P&L du jour égale le P&L latent
        // (achat dans la séance du 06/11). PRU = (valeur de marché affichée + perte latente) / quantité,
        // commission incluse : MWRD (7 963 + 1,48) / 50, SXR8 (7 153 + 15,78) / 10. Contrôle par le cash :
        // 7 944,68 + 8 000 − 812,02 = 15 132,66 décaissés, contre 15 133,30 ici (écart 0,64 €, arrondis
        // de l'app). Prix d'exécution et commissions exacts à reprendre du relevé d'activité.
        { date: '2026-11-06', ticker: 'MWRD.PA', label: 'Amundi Core MSCI World', type: 'buy', qty: 50, price: 159.29, currency: 'EUR', cost: 7964.5, commission: 0, costBasis: 159.29, source: 'ibkr-app', note: 'PRU commission incluse' },
        { date: '2026-11-06', ticker: 'SXR8.DE', label: 'iShares Core S&P 500', type: 'buy', qty: 10, price: 716.88, currency: 'EUR', cost: 7168.8, commission: 0, costBasis: 716.88, source: 'ibkr-app', note: 'PRU commission incluse' },
      ],
      // Capture du 19/09 et achats du 06/11, solde confirmé le lendemain (v545 et v594).
      historiqueCashEUR: { '2026-09-19': 7944.68, '2026-11-06': 812.02 },
      cashEUR: 812.02,    // v594 — « EUR Cash 812.02 » (app, 07/11/2026). Avant : 7 944,68 (19/09, valeur nette − titres)
      cashUSD: 0,
      _lastUpdate: '2026-11-07',
    },
    sgtm: { shares: 32 },   // SGTM Bourse Casablanca
    // ── ESPP Nezha — UBS (relevé juin 2025) ──
    // Source : relevé UBS "Investment Account June 2025" — 6 pages
    //
    // STRUCTURE DU COMPTE UBS:
    //   - Company Sponsored Stock Plan (ESPP Accenture)
    //   - 40 actions ACN au 30/06/2025, cost basis total $10,544.20
    //   - Valeur au 30/06/2025 : $11,955.60 (ACN @ $298.89)
    //   - Unrealized G/L: +$1,411.40
    //   - Cash: $109.56 (dividendes accumulés)
    //
    // ESPP DISCOUNT:
    //   - Accenture ESPP = 15% discount sur le cours le + bas entre
    //     début et fin de période de souscription (6 mois)
    //   - Le costBasis ci-dessous est le prix NET après discount
    //   - Le prix de marché au moment de l'achat était plus élevé
    //
    // DIVIDENDES (ACN, trimestriels, même dates que espp Amine — voir acnDividends):
    //   - YTD juin 2025 : $71.04 brut (UBS statement p.3)
    //   - WHT (Foreign taxes paid) : -$17.76 YTD (15% US withholding tax)
    //   - Dividendes nets YTD : $71.04 - $17.76 = $53.28
    //   - Estimated annual income: $237.00 (UBS p.5)
    //   - Les dividendes sont automatiquement crédités en cash USD sur le compte UBS
    //
    // GAINS & LOSSES (UBS p.3):
    //   - Unrealized short-term: $715.75 | long-term: $695.65
    //   - Realized: $0 (aucune vente)
    //   - Change in market value YTD: -$1,410.72
    //
    espp: {
      shares: 40,
      garde: { courtier: 'UBS' },   // v569 — toujours chez UBS (transfert vers IBKR prévu plus tard)
      cashUSD: 109.56,   // Cash résiduel dans le compte UBS (dividendes accumulés)
      totalCostBasisUSD: 10544.20,  // Somme des cost basis de tous les lots
      // Lots détaillés — source: UBS statement p.5 "Your assets → Equities"
      // costBasis = prix d'achat USD/action APRÈS discount ESPP 15%
      // Holding period: LT = long-term (>1 an), ST = short-term (<1 an)
      lots: [
        { date: '2023-11-01', source: 'ESPP', shares: 8, costBasis: 255.148 },  // LT, cost $2,041.19
        { date: '2024-05-01', source: 'ESPP', shares: 8, costBasis: 255.675 },  // LT, cost $2,045.40
        { date: '2024-11-01', source: 'ESPP', shares: 8, costBasis: 294.431 },  // LT, cost $2,355.45 — unrealized +$35.67
        { date: '2025-05-01', source: 'ESPP', shares: 16, costBasis: 256.385 }, // ST, cost $4,102.16 — unrealized +$680.08
      ],
      // Withholding tax tracking (source: UBS p.3 "Withholdings and tax summary")
      whtYTD_2025_USD: 17.76,  // Foreign taxes paid YTD au 30/06/2025
      dividendsYTD_2025_USD: 71.04, // Dividend income YTD au 30/06/2025
    },
    creances: {
      items: [
        { id: 'CREN01', label: 'Omar', amount: 40000, currency: 'MAD', guaranteed: false, probability: 0.7, status: 'en_cours', dueDate: '2026-12-31', lastContact: '2026-01-15', payments: [], notes: '' },
      ],
    },
    // Caution locative Rueil — dépôt de garantie reçu du locataire, à rembourser au départ
    cautionRueil: 2600, // EUR — à déduire du patrimoine net (dette envers locataire)
    // ── Montres / objets de valeur (actifs physiques patrimoniaux) ──
    // Estimation conservatrice à la revente (2nde main, marché pre-owned) — pas de valeur d'assurance.
    // Référence: Datejust 31 Rolesor Everose ref. 278271-0004 (acier 904L + or rose 18ct),
    // boîte + papiers + garantie Rolex 5 ans — brochure Rolex France m278271-0004.
    // Retail boutique 2026 (TTC France, avec diamants cadran/lunette selon config) ≈ 14-15K€.
    // Portée occasionnellement, full set : pre-owned premium typique 80-85% du neuf
    // (les Datejust Rolesor femme conservent bien mais < sport-models). 12 000€ prudent.
    watches: {
      rolexDatejust: 12000, // EUR — Datejust 31 Rolesor Everose (278271-0004), acheté avr 2026
    },
    immo: {
      // { value: valeur estimée à valueDate, crd: capital restant dû, loyer: loyer mensuel }
      // La valeur évolue automatiquement avec le taux d'appréciation depuis valueDate
      // v477 — arbitrage Amine 27/08/2026 : 256 500 = 248K (rue de la résidence relevée 4 445€/m²
      // × 55,66m², audit facteurs externes) + 8 500 (MOITIÉ de la prime DPE C +13%, rétrogradée
      // « hypothèse probable » : aucun DPE du lot 894 dans ADEME, certificat = voisin 2e étage).
      // Prime pleine (→265K) à restaurer quand le DPE du lot sera récupéré (annexe bail meublé).
      rueil:     { value: 256500, valueDate: '2026-08', crd: 194501, loyerHC: 1300, chargesLocataire: 150 }, // CRD mis à jour 31/03/2026 (76 mensualités)
      // v420 — value 245K → 265K. Les transactions DVF restent la bonne base, mais elles
      //   étaient MAL DATÉES par rapport au bien : la résidence a engagé des travaux
      //   énergétiques en 2024, ACHEVÉS EN 2026. Les ventes 2024-2025 relevées ci-dessous
      //   se sont donc faites PENDANT le chantier — période qui déprime structurellement
      //   les prix (nuisances, incertitude sur le coût final, appels de fonds à la charge
      //   du vendeur). Elles décrivent la résidence d'avant, pas celle d'aujourd'hui.
      //
      // Construction de la valeur :
      //   base résidence pendant travaux (médiane 4 voies, 2024-25)   3 950 €/m²
      //   + fin des travaux : ravalement, fenêtres, DPE CONFIRMÉ C         ~ +13%
      //       DPE vérifié sur la base ADEME (dataset dpe03existant, 40 diagnostics
      //       rue de la résidence) : répartition A:1 B:1 C:16 D:17 E:5, et les 19
      //       diagnostics établis DEPUIS 2024 sont quasi tous en C — dont un au n°19
      //       daté du 09/03/2026, 54,4 m², construction 1963, soit le jumeau du lot.
      //       Les D et E sont les diagnostics d'avant travaux. Le +13% couvre donc
      //       à la fois le saut de classe (D/E → C ≈ +4-8% selon les Notaires) ET la
      //       disparition de la décote « chantier en cours » (5-10%).
      //       (Notaires de France, transactions 2024 : chaque classe DPE
      //        perdue coûte -4% sur un appartement ; un A-B se vend
      //        jusqu'à +16% au-dessus du marché. Gagner 2-3 classes ≈ +8-12%.)
      //   + 20 K€ de travaux intérieurs par Nezha (cuisine récente,
      //     salles de bain et douches à l'italienne) — récupération
      //     usuelle 50-80% du coût                                     ~ +230 €/m²
      //   = environ 4 760 €/m² → 265 000 € pour 55,66 m²
      //
      // Contrôle de cohérence par le rendement : loué MEUBLÉ 1 450 € CC (1 300 HC),
      //   soit 15 600 €/an. À 265 K€ le rendement brut ressort à 5,9% sur le loyer
      //   meublé. Corrigé de la prime du meublé (~15-20% vs nu), l'équivalent nu donne
      //   ~5,0% — élevé pour Rueil mais cohérent pour ce quartier, qui se traite
      //   nettement sous la moyenne communale. À 245 K€ le rendement montait à 6,4%,
      //   ce qui était le signe que la valeur était trop basse.
      //
      // Repère de plafond : les rues voisines HORS résidence transactent à 5 000-5 263 €/m²
      //   (Henri Dunant, Dix-Huit-Juin, la Cascade). Une résidence fermée rénovée avec
      //   jardins peut raisonnablement converger vers ces niveaux, pas les dépasser.
      //   265 K€ = 4 762 €/m², soit encore ~7% sous ses voisines.
      //
      // ⚠️ NE PAS remonter aussi le taux d'appréciation pour « la revalorisation post-travaux » :
      //   elle est déjà dans le NIVEAU ci-dessus. La compter deux fois est exactement
      //   l'erreur corrigée sur Villejuif en v415.
      //
      // Historique de la ligne : 280K → 250K (v416, moyenne de quartier) → 280K (v417,
      //   argument résidence rénovée) → 245K (v418, transactions DVF) → 265K (v420,
      //   transactions DVF RECADRÉES sur le calendrier des travaux).
      //
      // Détail des transactions DVF, résidence Montbrison, 2024-2025 (PENDANT travaux) :
      //
      // C'est la première fois qu'on dispose des ventes de la résidence elle-même, et non
      // d'estimations algorithmiques. Les 4 voies de la résidence Montbrison, ventes
      // d'appartements depuis 2024 (35 transactions) :
      //     rue de la résidence    79 m   3 910 €/m² (n=6)
      //     Rue des Mazurières   102 m   3 750 €/m² (n=9)
      //     Rue Paul Gimont      110 m   3 970 €/m² (n=9)
      //     Allée des Charmes    133 m   4 200 €/m² (n=11)
      //   → médiane résidence ≈ 3 950 €/m²
      //
      // Deux lots quasi identiques au nôtre dans la même résidence (54 m², T3) :
      //     déc. 2021  244 000 €  = 4 519 €/m²
      //     févr. 2023 218 000 €  = 4 037 €/m²
      // Et la tendance de la résidence est BAISSIÈRE : ~4 500 €/m² en 2021-22,
      // ~3 900 €/m² en 2025. Environ -13% en quatre ans.
      //
      // Fait notable : les rues voisines HORS résidence transactent PLUS HAUT
      // (all. de la Cascade 5 263, av. du Dix-Huit-Juin 5 203, rue Henri Dunant 5 000).
      // La résidence est donc décotée par rapport à son environnement immédiat — l'inverse
      // de l'hypothèse d'une prime « résidence fermée ».
      //
      // 245K = 55,66 × ~4 400 €/m². On retient un positionnement AU-DESSUS de la médiane
      // résidence (3 950) pour tenir compte de trois éléments réels :
      //   - unité plus petite que les comparables (55,66 vs 63-67 m²) → prime au m² usuelle
      //   - 20 K€ de travaux intérieurs réalisés (cuisine, salles de bain, douches à l'italienne)
      //   - ravalement de façade + fenêtres récents, DPE attendu B/C
      // ⚠️ Ce dernier point n'est PAS ENCORE VISIBLE dans les transactions : aucune vente
      //   postérieure aux travaux ne le confirme. Si le DPE B/C se vérifie et que le marché
      //   le price, la valeur pourra remonter. En attendant, 280K supposait une prime de
      //   +27% sur la résidence, non étayée par une seule vente.
      //
      // Historique de la ligne (à ne pas re-litiger) : 280K → 250K en v416 sur moyenne de
      // quartier (méthode critiquable, la moyenne agrège le parc social) → retour à 280K en
      // v417 sur l'argument résidence fermée/DPE → 245K en v418 sur transactions réelles.
      //
      // v416 l'avait baissée à 250K en s'appuyant sur la moyenne du quartier Fouilleuse
      // (4 384 €/m² pour les appartements, relevé juillet 2026 ; quartier global 4 601 ;
      // ville 6 038). C'était une ERREUR DE MÉTHODE : cette moyenne agrège le parc social
      // et les grands ensembles qui dominent le secteur nord de Rueil. Elle ne décrit pas
      // ce bien-ci.
      //
      // Ce qui justifie le positionnement HAUT dans la fourchette du quartier (3 275-6 617) :
      //   - résidence FERMÉE avec espaces verts importants
      //   - ravalement de façade + fenêtres refaits récemment
      //   - DPE attendu B ou C après travaux (à confirmer par le certificat)
      // Prime de « valeur verte » mesurée par les Notaires de France sur les transactions
      // 2024 : un appartement A-B se vend jusqu'à +16% au-dessus du marché, et l'écart
      // A/B/C contre D atteint 20% selon le secteur. Notre +15% sur la moyenne quartier
      // rentre dans cette fourchette AVANT même de compter la résidence fermée et les jardins.
      //
      // Facteurs déprécatifs qui compensent en partie : rez-de-chaussée (décote usuelle
      // 5-10%), pas de parking. D'où un positionnement à +15% et non au plafond du quartier.
      //
      // ⚠️ À FAIRE : récupérer le certificat DPE post-travaux et l'attacher au dossier.
      //   C'est la pièce qui JUSTIFIE la prime retenue ici. Tant qu'elle manque, les 280K
      //   reposent sur une estimation de classe, pas sur un document.
      // value: voir bloc v420 ci-dessus — 265K = 55.66m² × ~4 760€/m² (résidence rénovée 2024-2026, 20K€ travaux intérieurs)
      // Achat 255K (nov 2019) + 15K travaux = 270K investi
      // MeilleursAgents rue de la résidence : 4 445€/m² (moyenne rue, stock mixte)
      // Après rénovation : +10-12% vs non rénové → ~4 935-5 030€/m² = 275-280K
      villejuif: { value: 415000, valueDate: '2026-08', crd: 318470, loyerHC: 1700, signed: true, reservationFees: 3363,
                   // `value` = VALEUR DE MARCHÉ ESTIMÉE DU BIEN LIVRÉ (horizon « livraison ») : relevé des
                   //   T3 encore commercialisés dans le même immeuble (08/2026, 6 280-6 530 €/m² affichés).
                   //   Ce n'est PAS la valeur portée au patrimoine avant la livraison.
                   // v543 — AVANT LIVRAISON le patrimoine porte le COÛT ENGAGÉ : appels de fonds réellement
                   //   payés (114 352,20 €, acte p.9) moins le capital restant dû des tableaux LCL. Le modèle
                   //   v358 y ajoutait une plus-value latente « au prorata de l'avancement » (~26,8 k€) sous le
                   //   libellé « coût engagé » : un mark-to-progress, pas un coût. Il reste calculé à part,
                   //   nommé comme tel, hors patrimoine. Les faits sourcés (prix, appels, tirages, CRD, frais,
                   //   livraison, clause SADEV) vivent dans VILLEJUIF_ACTE — ne plus les recopier ici.
                   // Prix : l'acte dit seulement qu'il « a pu être minoré » grâce à la Ville et à SADEV 94
                   //   (p.18) ; il ne chiffre aucune remise. L'écart aux lots en vente est une observation de
                   //   marché, pas une remise documentée.
                   underConstruction: true, contractPrice: 336330 },
      // Flag `signed` (BUG-044) — convention de calcul NW :
      //   signed=false : seuls `reservationFees` comptent (bien en cours d'acquisition).
      //   signed=true  : l'équité du bien est comptée, et le dépôt de réservation n'est PAS ajouté —
      //                  les 3 363 € sont compris dans les 114 352,20 € payés à l'acte (p.9).
      // Jamais les deux simultanément.
    },
  },

  // ══════════════════════════════════════════════════════════
  // v599 — PROVENANCE DES SOLDES, compte par compte
  // ══════════════════════════════════════════════════════════
  // Chaque solde a sa propre date d'observation : la date de mise à jour du site (DATA_LAST_UPDATE)
  // n'est PAS celle des comptes. Clé = id stable du compte (CASH_ACCOUNT_IDS, engine.js).
  //   le      date de la lecture (AAAA-MM-JJ) ; null = non datée
  //   source  d'où vient le chiffre : connecteur, capture d'app, relevé, déclaration
  //   statut  'observé' | 'reconstitué' | 'anticipé'  — le moteur force 'reconstitué' (iBanq) et
  //           'anticipé' (crédit IBKR envoyé) d'après les données, quelle que soit cette valeur.
  // À METTRE À JOUR en même temps que le solde. Les comptes absents sont signalés « non datés ».
  provenanceSoldes: {
    mashreq:          { le: '2026-12-06', source: 'lecture en ligne du 30/11 + virements Wio des 05 et 06/12 (e-mails Wio) ; autres mouvements de décembre non lus', statut: 'reconstitué' },
    wio_savings:      { le: '2026-12-13', source: 'capture de l\'app Wio', statut: 'observé' },
    wio_current:      { le: '2026-12-13', source: 'capture de l\'app Wio, recoupée avec le relevé Wio du 12/06 au 12/12', statut: 'observé' },
    wio_business:     { le: '2026-11-30', source: 'site Wio Business (business.wio.io)', statut: 'observé' },
    wio_credit:       { le: '2026-12-08', source: 'relevé Wio Credit de décembre (PDF Gmail du 09/12, clôture au 08/12)', statut: 'observé' },
    ibanq_bairok:     { le: '2026-12-11', source: 'site iBanq 2.0 du 30/11 + e-mails IFX de décembre (crédits et paiements)', statut: 'reconstitué' },
    ibanq_bairok_aed: { le: '2026-11-30', source: 'site iBanq 2.0 (portal.ibanq.com)', statut: 'observé' },
    wise_bridgevale:  { le: '2026-09-19', source: 'déclaration d\'Amine', statut: 'observé' },
    revolut_amine:    { le: '2026-11-07', source: 'déclaration d\'Amine', statut: 'observé' },
    banque_populaire: { le: '2026-09-19', source: 'déclaration d\'Amine', statut: 'observé' },
    binance:          { le: '2026-11-30', source: 'tableau de bord Binance + historique P2P', statut: 'observé' },
    attijari_amine:   { le: '2026-11-30', source: 'Attijarinet (opérations en temps réel)', statut: 'observé' },
    nabd:             { le: '2026-07-12', source: 'relevé de l\'app', statut: 'observé' },
    cih:              { le: '2026-11-30', source: 'capture de l\'app CIH (solde + historique des virements émis)', statut: 'observé' },
    bmce:             { le: '2026-11-30', source: 'déclaration d\'Amine (rapprochée de la vente P2P du 29/11)', statut: 'observé' },
    ibkr_cash_eur:    { le: '2026-12-13', source: 'connecteur IBKR', statut: 'observé' },
    ibkr_cash_usd:    { le: '2026-12-13', source: 'connecteur IBKR', statut: 'observé' },
    ibkr_cash_jpy:    { le: '2026-12-13', source: 'connecteur IBKR', statut: 'observé' },
    ibkr_cash_aed:    { le: '2026-12-13', source: 'connecteur IBKR', statut: 'observé' },
    espp_cash_amine:  { le: '2026-10-18', source: 'virement Wise → IBKR (e-mail IBKR) : compte UBS vidé', statut: 'observé' },
    espp_cash_nezha:  { le: null, source: 'relevé UBS (date non tracée)', statut: 'observé' },
    revolut_nezha:    { le: '2026-11-07', source: 'capture de l\'app Revolut', statut: 'observé' },
    credit_mutuel:    { le: '2026-11-07', source: 'capture de l\'app Crédit Mutuel', statut: 'observé' },
    livret_a:         { le: '2026-11-07', source: 'déclaration d\'Amine', statut: 'observé' },
    lcl_compte:       { le: '2026-11-07', source: 'déclaration d\'Amine', statut: 'observé' },
    ibkr_nezha:       { le: '2026-11-07', source: 'capture de l\'app IBKR', statut: 'observé' },
    attijari_nezha:   { le: '2026-11-07', source: 'capture de l\'app Attijari', statut: 'observé' },
    wio_nezha:        { le: '2026-12-13', source: 'capture de l\'app Wio', statut: 'observé' },
  },

  // ════════════════════════════════════════════════════════
  // PRIX DE MARCHÉ (mis à jour automatiquement par API)
  // ════════════════════════════════════════════════════════
  market: {
    sgtmPriceMAD: 707,       // Bootstrap SGTM en MAD — fallback de DERNIER recours uniquement. v372 : le prix live vient en runtime de l'API TradingView (scanner CSEMA:GTM, direct navigateur), puis en repli data/sgtm_live.json, puis scraping proxy. Cette valeur figée ne sert que si TOUTES ces sources échouent.
    sgtmCostBasisMAD: 420,   // Prix d'achat IPO (offre grand public, déc 2025)
    acnPriceUSD: 258.24,     // Cours Accenture en USD — clôture 30/10/2026 (repli ; écrasé par l'API ou, à défaut, par la dernière clôture de l'historique — v569)
    // Prix de référence historiques pour P&L (stockés une fois, pas re-fetchés)
    acnYtdOpen: 259.95,      // ACN clôture 2 jan 2026
    acnMtdOpen: 131.13,  // ACN clôture 1er juil 2026
    acnOneMonthAgo: 124.44,  // ACN clôture 30 juin 2026
    acnOneYearAgo: 274.0,  // ACN clôture 30 juil 2025
    // ── Prix historiques 1Y ago (16 juillet 2025) — pour P&L 1 An ──
    // Source : Yahoo Finance v8/chart API — rafraîchis le 16/07/2026 (voir PRICE_REFS_AS_OF)
    // Ces prix servent de référence pour calculer l'évolution sur 1 an
    // Pour les positions IBKR (toutes achetées APRÈS mars 2025), ces prix
    // ne sont pas utilisés dans le calcul P&L (sharesAtStart=0) mais sont
    // stockés pour référence historique et futur usage.
    oneYearAgoPrices: {
      // IBKR positions — clôture 30 juillet 2025
      'AIR.PA':   178.86,    // Airbus
      'BN.PA':    71.24,     // Danone
      'DG.PA':    124.9,    // Vinci
      'FGR.PA':   118.3,    // Eiffage
      'MC.PA':    480.75,    // LVMH
      'OR.PA':    388.55,    // L'Oréal
      'P911.DE':  44.03,     // Porsche
      'RMS.PA':   2270.0,   // Hermès
      'SAN.PA':   85.52,    // Sanofi
      'SAP.DE':   253.0,    // SAP SE
      '4911.T':   2415.0,   // Shiseido (JPY)
      'IBIT':     66.37,     // iShares Bitcoin (USD)
      'ETHA':     85.44,     // iShares Ethereum (USD) — v561 : 28,48 × 3, unités d'après le regroupement 1:3 du 06/10/2026
      'VWCE.DE':  139.04,    // Vanguard FTSE All-World (EUR) — clôture Yahoo 19/09/2025 (acheté 01/09/2026 : non utilisée)
      'MWRD.PA':  131.50,    // Amundi Core MSCI World (EUR) — clôture Yahoo 30/07/2025 (acheté 06/11/2026 : non utilisée)
      'SXR8.DE':  592.76,    // iShares Core S&P 500 (EUR) — clôture Yahoo 30/07/2025 (acheté 06/11/2026 : non utilisée)
      'ACN':      274.0,    // Accenture (USD) — même que acnOneYearAgo
      // Positions fermées depuis (prix au 16 juil 2025 ; sharesAtStart=0 si achetées après)
      'QQQM':     233.8,    // Invesco Nasdaq 100 (USD) — acheté avr 2025, vendu fév 2026
      'GLE':      52.36,     // Société Générale (EUR) — acheté août 2025, vendu fév 2026
      'WLN':      3.571,      // Worldline (EUR) — acheté août 2025, vendu fév 2026
      //   ⚠ NON rafraîchi au 30/07/2025 : Yahoo cote 34.61 car il AJUSTE rétroactivement le
      //   reverse split (~1:10). Le ledger de trades est en unités PRÉ-split ⇒ garder le prix
      //   pré-split, sinon le P&L 1Y de cette position fermée serait faux d'un facteur ~10.
      'EDEN':     25.55,     // Edenred (EUR) — acheté sept 2025, vendu fév 2026
      'NXI':      12.02,     // Nexity (EUR) — acheté août 2025, vendu fév 2026
      // Degiro positions liquidées en avril 2025 — ces positions EXISTAIENT
      // le 21 mars 2025, donc leur P&L 1Y = (proceeds - shares × prix_1Y_ago)
      'NVDA':     179.27,    // NVIDIA (USD) — 540 actions vendues le 7 avr 2025 @ $89.73
      'INFY':     16.95,     // Infosys (USD) — 300 actions vendues le 7 avr 2025 @ $16.95
    },
    // ── Taux de change historiques 1Y ago (16 juillet 2025) ──
    // Source : Yahoo Finance EURJPY=X, EURUSD=X, etc.
    // Utilisés pour convertir les P&L des positions étrangères à leur valeur
    // de référence 1Y ago
    fxOneYearAgo: {
      EUR: 1,
      USD: 1.1551,    // EUR/USD le 30 juillet 2025
      JPY: 171.451,    // EUR/JPY le 30 juillet 2025
      MAD: 10.1646,    // EUR/MAD le 30 juillet 2025
      AED: 4.239,    // EUR/AED le 30 juillet 2025
    },
  },
};

// ════════════════════════════════════════════════════════════
// DATES DE RÉFÉRENCE DES PRIX HISTORIQUES (anti-péremption silencieuse)
// ════════════════════════════════════════════════════════════
// v483 — CES DATES SONT DÉSORMAIS AUTO-RAFRAÎCHIES AU RUNTIME (app.js applyPriceRefs) :
// à chaque chargement, les refs des positions TENUES + ACN sont recalculées depuis les
// séries Yahoo du graphe et PRICE_REFS_AS_OF est muté en conséquence. Les valeurs figées
// ci-dessous ne servent plus que de FALLBACK hors-ligne (la garde v368 les masque si
// périmées). Les tickers VENDUS gardent leurs refs figées (Yahoo réajuste rétroactivement
// après splits — unités ≠ journal, cf. WLN).
// v368 (BUG-070) — mtdOpen / oneMonthAgo / oneYearAgo sont des prix FIGÉS dans data.js
// (l'API ne rafraîchit que previousClose). Ils étaient restés à une vintage mars/avril 2026
// alors que l'engine les appariait à des DATES de début de période calculées correctement
// → un prix de mars comparé à une fenêtre de juillet (écart engine MTD −6 115 vs réel).
//
// Ces dates déclarent À QUELLE DATE chaque prix de référence a été relevé. L'engine les
// compare aux bornes qu'il calcule et DÉGRADE (hasData=false → « -- ») au lieu d'afficher
// un chiffre faux. Rafraîchir mtdOpen le 1er de chaque mois et oneMonthAgo/oneYearAgo
// avec, puis mettre ces dates à jour.
export const PRICE_REFS_AS_OF = {
  ytdOpen:     '2026-01-02', // 1er jour de bourse de l'année en cours (annuel)
  mtdOpen:     '2026-07-01', // 1er jour de bourse du mois en cours (mensuel)
  oneMonthAgo: '2026-06-30', // ~1 mois avant aujourd'hui (mensuel) — rafraîchi 30/07/2026
  oneYearAgo:  '2025-07-30', // ~1 an avant aujourd'hui (mensuel) — rafraîchi 30/07/2026
};

// ════════════════════════════════════════════════════════════
// DATE DE DERNIÈRE MISE À JOUR DES DONNÉES STATIQUES
// Utilisée pour afficher "données du XX" pendant le chargement
// Format : 'JJ/MM/YYYY' — à mettre à jour à chaque modification de data.js
// ════════════════════════════════════════════════════════════
export const DATA_LAST_UPDATE = '13/12/2026';
export const APP_VERSION = 'v626';

// ════════════════════════════════════════════════════════════
// DESIGN TOKENS — v322
// ════════════════════════════════════════════════════════════
// Miroir JS de la charte graphique (:root dans index.html).
// Utilisé par tout ce qui dessine sur <canvas> (Chart.js, treemap)
// car les contextes canvas ne lisent pas les var(--xxx).
//
// ⚠️ Single source of truth : changer ici ET dans :root simultanément.
// Voir ARCHITECTURE.md §70 pour la charte complète.
// ════════════════════════════════════════════════════════════
export const DESIGN_TOKENS = {
  // Surfaces & neutrals
  bg: '#fafaf9',
  surface: '#ffffff',
  surfaceSubtle: '#f5f5f4',
  border: '#e7e5e4',
  borderStrong: '#d6d3d1',
  text: '#1c1917',
  textSecondary: '#57534e',
  textMuted: '#a8a29e',

  // Brand
  primary: '#1e3a5f',
  primarySoft: '#e7edf5',
  gold: '#b45309',
  goldSoft: '#fef3c7',

  // Semantic
  success: '#15803d',
  successSoft: '#dcfce7',
  warning: '#b45309',
  warningSoft: '#fef3c7',
  danger: '#b91c1c',
  dangerSoft: '#fee2e2',
  info: '#0369a1',
  infoSoft: '#e0f2fe',

  // Scenarios Financement Immo
  scenA: '#64748b',
  scenB: '#2563eb',
  scenC: '#0d9488',
  scenD: '#7c3aed',

  // Asset classes
  assetActions: '#1e40af',
  assetImmo: '#b45309',
  assetCashActive: '#15803d',
  assetCashDormant: '#9f1239',
  assetVehicle: '#57534e',
  assetCreance: '#be185d',

  // Geo
  geoFR: '#2563eb',
  geoUS: '#15803d',
  geoJP: '#be123c',
  geoMA: '#b45309',
  geoAE: '#0e7490',
  geoDE: '#7c3aed',
};

// ════════════════════════════════════════════════════════════
// PRIX STATIQUES — fallback "Si gardé auj." avant fetch API
// Prix post-split en devise native. Mis à jour manuellement.
// Les API Yahoo écrasent ces valeurs dès le fetch terminé.
// ════════════════════════════════════════════════════════════
export const DEGIRO_STATIC_PRICES = {
  // US stocks (USD)
  NVDA:  { price: 182.78, currency: 'USD' },
  DIS:   { price: 98.61,  currency: 'USD' },
  BA:    { price: 209.89, currency: 'USD' },
  NKE:   { price: 53.98,  currency: 'USD' },
  PM:    { price: 174.71, currency: 'USD' },
  CCL:   { price: 24.63,  currency: 'USD' },
  GOOS:  { price: 10.50,  currency: 'USD' },
  V:     { price: 307.14, currency: 'USD' },
  FDX:   { price: 392.86, currency: 'USD' },
  IBM:   { price: 223.35, currency: 'USD' },
  GME:   { price: 23.28,  currency: 'USD' },
  SPOT:  { price: 515.01, currency: 'USD' },
  INFY:  { price: 13.52,  currency: 'USD' },
  SAP:   { price: 189.97, currency: 'USD' },  // ADR price (NYSE)
  CGC:   { price: 1.02,   currency: 'USD' },
  HYLN:  { price: 2.01,   currency: 'USD' },
  HTZ:   { price: 0.00,   currency: 'USD', delisted: true, note: 'Ch.11 bankruptcy — old shares cancelled (Jun 2021)' },
  VLTA:  { price: 0.86,   currency: 'USD', delisted: true, note: 'Acquired by Shell at $0.86/share (Mar 2023)' },
  FIT:   { price: 7.35,   currency: 'USD', delisted: true, note: 'Acquired by Google at $7.35/share in cash (Jan 2021)' },
  // European stocks (EUR)
  MC:    { price: 479.00, currency: 'EUR' },
  CAP:   { price: 107.80, currency: 'EUR' },
  ACA:   { price: 18.06,  currency: 'EUR' },
  EN:    { price: 140.30, currency: 'EUR' },
  AF:    { price: 9.57,   currency: 'EUR' },  // post reverse split 10:1
  CLARI: { price: 3.83,   currency: 'EUR' },  // ex-KORI
  KORI:  { price: 3.83,   currency: 'EUR' },  // alias → Clariane
  ADP:   { price: 111.80, currency: 'EUR' },
  ATO:   { price: 36.86,  currency: 'EUR' },
  SAN:   { price: 83.00,  currency: 'EUR' },
  JUVE:  { price: 2.17,   currency: 'EUR' },  // post reverse split 10:1
  // v585 — titres du PEA Boursorama (cours Yahoo du 06/11/2026), même rôle que les lignes ci-dessus.
  RNO:   { price: 28.90,  currency: 'EUR' },
  FR:    { price: 10.96,  currency: 'EUR' },
  SOI:   { price: 94.34,  currency: 'EUR' },
  CDI:   { price: 441.40, currency: 'EUR' },
  KER:   { price: 187.20, currency: 'EUR' },
  FDJ:   { price: 21.68,  currency: 'EUR' },
  PE500: { price: 54.58,  currency: 'EUR' },
  PTPXE: { price: 37.70,  currency: 'EUR' },
  WLN:   { price: 11.50,  currency: 'EUR' },  // après regroupement 1:40 du 15/06/2026
  EUCAR: { price: 0.50,   currency: 'EUR', delisted: true, note: 'VW squeeze-out at €0.50/share (Jul 2022)' },
};

// ════════════════════════════════════════════════════════════
// TAUX DE RENDEMENT CASH (annuels)
// ════════════════════════════════════════════════════════════
// Utilisé pour calculer l'intérêt/rendement du cash dormant
// Format: clé = identifiant compte, valeur = taux annuel décimal
//
// ACCOUNTS — Structure :
// - UAE (Amine) : Mashreq, Wio Savings, Wio Current, Revolut
// - Maroc (Amine) : Attijari, Nabd
// - Revolut EUR (Amine) : no yield
// - IBKR (Amine) : EUR, USD, JPY avec seuils spéciaux
// - Nezha (multiples) : Revolut, Crédit Mutuel, Livret A, LCL, Attijari, Wio
//
// TAUX IBKR — ⚠️  Gestion spéciale dans engine.js ⚠️
// Ces taux ci-dessous sont NOMINAUX (avant seuils).
// Rendement EFFECTIF calculé dans engine.js avec :
//   - EUR/USD : premiers 10K à 0% (seuil IBKR), reste au taux ci-dessous
//   - JPY : taux par tranche dégressive (voir IBKR_CONFIG.jpyTiers)
//   - See engine.js > ibkrJPYBorrowCost() pour calcul détaillé
//
// MISE À JOUR :
// - Taux UAE: vérifier Mashreq app / Wio app
// - Taux Maroc: Attijari/Nabd mobile app
// - Taux IBKR: https://www.interactivebrokers.com/en/accounts/fees/pricing-interest-rates.php
// - Dernière vérification : 7 mars 2026
// ════════════════════════════════════════════════════════════
export const CASH_YIELDS = {
  // --- UAE ---
  mashreq: 0.0625,     // 6.25% Mashreq NEO+ Savings (taux fixe)
  wioSavings: 0.06,    // 6.00% Wio Savings (taux affiché dans l'app)
  wioCurrent: 0,       // Compte courant, pas de rendement
  // --- Revolut / Banque Populaire / Binance ---
  revolutEUR: 0,       // Pas de rendement (pas de coffre activé)
  banquePopulaire: 0,  // Compte individuel BP, pas de rendement
  binanceUSDT: 0,      // USDT Funding Binance, pas de rendement (hors Earn)
  // --- Maroc ---
  attijari: 0,         // Compte courant, pas de rendement
  nabd: 0,             // Compte courant, pas de rendement
  cih: 0,              // CIH compte chèques, pas de rendement
  // --- IBKR (taux IBKR Pro = Benchmark - 0.5%) ---
  ibkrCashEUR: 0.0153,  // 1.53% = BM 2.03% - 0.50% commission IBKR
  ibkrCashUSD: 0.0314,  // 3.14% = BM 3.64% - 0.50% commission IBKR
  ibkrCashJPY: -0.017,  // NON UTILISÉ DIRECTEMENT — calcul par tranche dans engine.js
  // --- Autres ---
  // --- Nezha (détaillé par compte) ---
  nezhaRevolutEUR: 0,       // Revolut EUR — pas de rendement
  nezhaCreditMutuel: 0,     // Crédit Mutuel CC — pas de rendement
  nezhaLivretA: 0.015,      // LCL Livret A — 1.5% (depuis fév 2026, défiscalisé)
  nezhaLclDepots: 0,        // LCL Compte principal — pas de rendement
  nezhaIbkrEUR: 0,          // IBKR Nezha — cash broker (positions non détaillées), 0% rendement cash
  nezhaAttijariMAD: 0,      // Attijariwafa Maroc — pas de rendement
  nezhaWioAED: 0.06,        // Wio — espace d'épargne fixe (« Flouss nezha pas touchi ») : 6%, comme tous les saving spaces Wio — MAJ 28/08/2026
  esppCash: 0,         // Cash résiduel ESPP, pas de rendement
};

// Taux d'inflation annuel (pour calcul érosion cash dormant)
export const INFLATION_RATE = 0.03; // 3% annuel

// ════════════════════════════════════════════════════════════
// IBKR CONFIGURATION — Seuils, taux, limites de crédit
// ════════════════════════════════════════════════════════════
// Configuration de compte Interactive Brokers pour calculs
// See engine.js pour implémentation (ibkrJPYBorrowCost, ibkrCashYield)
//
// Source : https://www.interactivebrokers.com/en/trading/margin-rates.php
// Dernière vérification : 31 octobre 2026 — taux de marge relevés sur la page IBKR Pro et recoupés sur les relevés du compte (v573)
// ════════════════════════════════════════════════════════════
export const IBKR_CONFIG = {
  // ── Seuil cash EUR/USD ──
  // Premiers 10 000 EUR (ou USD équivalent) à 0% de taux
  // Au-delà : appliqué taux IBKR_CONFIG.CASH_YIELDS
  cashThreshold: 10000,

  // ── Taux de marge IBKR Pro (v573) — par devise, par tranche ──
  // Source : page officielle IBKR Pro (interactivebrokers.com/en/trading/margin-rates.php),
  // relevée le 31/10/2026, ET recoupée sur les relevés d'activité du compte (accruals) :
  //   EUR : 1,12 € le 26/10 = 4 jours sur −2 520 € ; 1,23 € le 29/10 = 2×(−2 520) + 1×(−5 923)
  //         jours → 4,049 % en base ACT/360, au centime près.
  //   JPY : 351 ¥ le 26/10 = 3 jours, 117-119 ¥/jour sur −1 604 546 ¥ → 2,663 % en ACT/365.
  //   USD : rien encore facturé au 30/10 — l'intérêt court sur le solde RÉGLÉ, et l'achat GOOGL
  //         du 30/10 (qui fait passer l'USD en négatif) se règle le 02/11.
  // Tranche 1 = Benchmark + 1,5 %. `limit` = plafond de la tranche en devise native.
  // `base` = convention de calcul des jours (360 ⇒ coût annuel réel = taux × 365/360).
  // Pour mettre à jour : relever la page IBKR (ou un relevé daily, section Interest Accruals).
  margeVerifieeLe: '2026-10-31',
  marge: {
    EUR: { base: 360, tiers: [
      { limit: 90000,   rate: 0.04049 },   // 0 → 90 k€      (BM + 1,5 %)
      { limit: Infinity, rate: 0.03549 },  // > 90 k€ (BM + 1,0 % jusqu'à 900 k€ ; au-delà non relevé, sans objet)
    ] },
    USD: { base: 360, tiers: [
      { limit: 100000,  rate: 0.05380 },   // 0 → 100 k$     (BM + 1,5 %)
      { limit: Infinity, rate: 0.04880 },  // > 100 k$ (BM + 1,0 % jusqu'à 1 M$ ; au-delà non relevé, sans objet)
    ] },
    JPY: { base: 365, tiers: [
      { limit: 11000000,  rate: 0.02663 }, // 0 → ¥11 M      (BM + 1,5 %)
      { limit: Infinity,  rate: 0.02163 }, // > ¥11 M (BM + 1,0 % jusqu'à ¥114 M ; au-delà non relevé, sans objet)
    ] },
  },

  // ── Rapatriement depuis Wio (comparaison du tableau Cash IBKR) ──
  // Coût ponctuel estimé d'un virement AED → EUR/USD/JPY via Wise (change + frais),
  // ordre de grandeur constaté sur le transfert UBS → IBKR d'octobre 2026. Estimation.
  rapatriementFraisPct: 0.005,

  // ── Gestion de trésorerie ──
  // Solde EUR optimal = seuil recommandé pour éviter frais margin
  // Amine maintient ~20K EUR pour éviter maintenance fee
  optimalCashEUR: 20000,

  // ── Rendement de référence ──
  // Taux benchmark pour calcul coût d'opportunité (6% = rendement médian cash)
  refYield: 0.06,
};
// Alias historique : les tranches JPY vivent désormais dans IBKR_CONFIG.marge.JPY.
IBKR_CONFIG.jpyTiers = IBKR_CONFIG.marge.JPY.tiers;

// ════════════════════════════════════════════════════════════
// TAUX DE CHANGE STATIQUES — Fallback si API indisponible
// ════════════════════════════════════════════════════════════
// Format: 1 EUR = X devises étrangères (tous les taux pivotent sur EUR)
// Utilisation: conversion actifs, calculs NAV
//
// MISE À JOUR:
// - Source: Yahoo Finance (API live = prioritaire)
// - Fallback statique si API indisponible = derniers taux connus
// - Mise à jour statique: 1x par semaine (vendredi clôture)
//
// Taux historiques (ref):
// - 31 mars 2026 (live open.er-api.com)
//   EUR/AED: 4.2111, EUR/MAD: 10.7606, EUR/USD: 1.1467, EUR/JPY: 183.15
// - 21 mars 2026 (clôture vendredi marché)
//   EUR/AED: 4.2507, EUR/MAD: 10.804, EUR/USD: 1.0850, EUR/JPY: 162.50
// ════════════════════════════════════════════════════════════
export const FX_STATIC = {
  EUR: 1,                   // Base de référence
  AED: 3.9945,              // Dirham des EAU (Dubai) — 30/11/2026 : EURUSD × 3,6725 (parité fixe USD/AED). Avant : 4,2111 (31/03)
  MAD: 10.958,              // Dirham marocain (Maroc) — 30/11/2026 (Yahoo EURMAD 26-27/11 à 10,635 : point aberrant écarté). Avant : 10,7606
  USD: 1.0877,              // Dollar US — 30/11/2026 (clôture Yahoo EURUSD). Avant : 1,1467
  JPY: 173.69,              // Yen japonais — 30/11/2026. Avant : 183,15
};

// Symboles devises pour affichage
export const CURRENCY_CONFIG = {
  symbols: { EUR: '\u20ac', AED: '\u062f.\u0625', MAD: 'DH', USD: '$', JPY: '\u00a5' },
  symbolAfter: { MAD: true },
};

// ════════════════════════════════════════════════════════════
// IMMOBILIER — Constantes charges, loyers, amortissement
// ════════════════════════════════════════════════════════════
// Utilisé pour:
// - Calcul rendement locatif net (loyers - charges - intérêts)
// - Projections régimes fiscaux (micro vs réel)
// - Simulation amortissement (déduction LMNP)
// - Calcul croissance nette du patrimoine immobilier
//
// Structure:
//   vitry / rueil / villejuif: {
//     loyerBrut: loyer annuel sans charges
//     chargesAnnuelles: copro, PNO, taxe foncière, assurance
//     appreciation: taux croissance annuel
//     lmnpAmortStart: date début amortissement (si LMNP)
//   }
//
// NOTE: Croissance calculée dynamiquement dans engine.js
// depuis les éléments: tableau amortissement prêts + appreciation + CF net
// Voir computeImmoView() pour détails
// ════════════════════════════════════════════════════════════
export const IMMO_CONSTANTS = {
  villejuifStartMonth: 27, // v543 — conservé pour compatibilité ; les simulateurs dérivent désormais le délai de la date de livraison CONTRACTUELLE (30/06/2028, acte p.8). Aucune source primaire pour une livraison en septembre 2028.
  charges: {
    // { pret: mensualité, assurance, pno: assurance propriétaire, tf: taxe foncière/12, copro }
    // Vitry : prêt lissé → charges ~constantes quelle que soit la période
    // P2 (2026-2028): AL 145 + BP 1021 + PTZ 0 = 1166 | P3 (2029-2043): AL 145 + BP 688 + PTZ 333 = 1166
    // v422 — copro et TF recalées sur les APPELS DE FONDS ET BILANS DE CHARGES RÉELS
    //   (dossier iCloud 04 - Perso/Immobilier). Jusqu'ici c'étaient des estimations rondes.
    // v458 — TF RÉELLE (avis 2026) : 1 320 €/an en 2026-2027 (exonération construction nouvelle
    // art. 1383 CGI limitée à 40 % par délibération de Vitry) → 110 €/mois ; 1 950 €/an dès 2028
    // (le moteur lit fiscalite.vitry.tfSchedule pour les années suivantes). Échéance : 15 octobre.
    // Copro réelle : 1 719,52 €/an (T3 1 592,40 + parking 127,12) → 143,29/mois ; les avances/fonds
    // travaux (284 €/an) sont un décaissement NON déductible, hors charges mensuelles récurrentes.
    vitry:     { pret: 1166, assurance: 17.48, pno: 15, tf: 110, copro: 143.29 },
    // copro Vitry 150 → 143 : budget syndic LAMY 1 719,47 €/an sur un exercice 01/07 → 30/06
    //   (NON calendaire — attention aux régularisations à cheval sur deux années civiles).
    //   Dont chauffage COLLECTIF 415,04 €/an (24% de la quote-part, clé 69/10000) : ce poste
    //   est le facteur de volatilité du bien, comme à Rueil.
    //   Second lot rattaché : stationnement 000586 (bât. BA001, place de stationnement), 127,10 €/an de
    //   charges — il génère les 70 €/mois de loyer parking mais n'est PAS valorisé dans les 300K.
    //   Tantièmes : 71/10000 clé 0003 · bât.3 257/10000 · ascenseur 241/10000 · chauffage 69/10000.
    rueil:     { pret: 970, assurance: 18, pno: 12, tf: 55, copro: 269 },  // pret: 969.62, ass: 17.99 (2026)
    // copro Rueil 250 → 269 : 3 225,72 €/an d'appels 2024 (dont 143,24 de fonds travaux ALUR).
    // tf Rueil 67 → 55 : avis 2023 réel 658 €/an (base 2 469, taux communal 21,54%).
    //   ⚠️ L'avis porte sur un local adresse légèrement différente de celle de l'acte —
    //   à vérifier sur impots.gouv.fr avant de considérer ce montant comme définitif.
    // Charge NETTE propriétaire réelle ≈ 593 €/an (450 non récupérables + 143 fonds travaux),
    //   contre ~1 200 €/an implicites auparavant. Le chauffage collectif (récupérable à 99%)
    //   a varié de 1 800,74 € (2022) à 645,72 € (2023) : -64% en un an. Une année type 2022
    //   coûte ~1 155 € de trésorerie de plus, refacturables mais avec un an de décalage.
    // Tantièmes 249 → 253/100000 (lot 894 + caves 924 et 954 à 2/100000 chacune).
    villejuif: { pret: 1698, assurance: 51.29, pno: 15, tf: 83, copro: 110 }, // v347 — mensualité LCL réelle 1 697,78€ (P1 1 572,79 + P2 124,99), pas le 1669 du financement CA indicatif
    // v493 (audit) — 53,57 €/mois était le montant CONTRACTUEL de l'offre ; les relevés et
    // l'échéancier LCL montrent 51,29 (46,10 sur le prêt 1 + 5,19 sur le prêt 2), valeur déjà
    // utilisée par `villejuifInsurance` et par le CF réel. Deux chiffres coexistaient pour la
    // même charge : le projeté post-livraison s'appuyait sur 53,57, le réel sur 51,29. On retient
    // le constaté, seule source vérifiable.
  },
  prets: {
    vitryEnd: 2048,      // Année fin du prêt
    rueilEnd: 2044,
    villejuifEnd: 2053,  // v467 — dernière échéance RÉELLE des 2 prêts : 05/01/2053 (tableaux définitifs)
  },
  // ──────────────────────────────────────────────────────
  // PRÊTS — Paramètres complets pour tableau d'amortissement
  // principal: montant emprunté initial
  // rate: taux annuel nominal (ex: 1.25% = 0.0125)
  // startDate: 'YYYY-MM' — mois du premier versement
  // durationMonths: durée totale en mois
  // monthlyPayment: mensualité hors assurance
  // insurance: assurance emprunteur mensuelle
  // ──────────────────────────────────────────────────────
  loans: {
    // ── VITRY : 3 prêts — CRD calculé dynamiquement depuis vitryLoans ──
    // ════════════════════════════════════════════════════════════
    // VITRY — 3 prêts (275 000€ total)
    // Sources : tableaux d'amortissement Banque Populaire Rives de Paris + Action Logement
    // Emprunteur : Mohammed / Mohamed Amine KORAIBI
    // Bien financé : ZAC Gare des Ardoines, Vitry-sur-Seine
    //
    // Le CRD global 'vitry' est calculé dynamiquement par computeMultiLoanSchedule(vitryLoans)
    // L'assurance APRIL (17.48€/mois) est externalisée car elle couvre PTZ + BP ensemble
    // ════════════════════════════════════════════════════════════
    vitryInsurance: 17.48,     // assurance APRIL globale : 209.76€/an = 17.48€/mois
    vitryLoans: [
      // ── PRÊT 1 : Action Logement ──
      // Source : tableau d'amortissement Action Logement Services, Paris, 4 janvier 2023
      // Versement notaire (promoteur)
      // Échéance constante 145.20€ (1ère: 156.53€ intérêts longs), assurance 3.33€/mois intégrée
      // Taux annuel effectif assurance : 0.19%
      // Dernière échéance : 05/02/2048
      {
        id: 'vitry_al',            // v590 — identifiant stable (= immo_loans.id)
        name: 'Action Logement',
        principal: 40000,      // montant viré à SEINEO
        rate: 0.005,           // 0.50% taux nominal fixe
        startDate: '2023-03',  // 1ère échéance 05/03/2023
        durationMonths: 300,   // 25 ans (mars 2023 → fév 2048)
        monthlyPayment: 145.20,// échéance constante (hors 1ère: 156.53€)
        insuranceMonthly: 3.33,// assurance AL intégrée dans l'échéance
        iraExempt: true,       // Action Logement loans are exempt from IRA
      },
      // ── PRÊT 2 : PTZ (Prêt à Taux Zéro) ──
      // Banque Populaire Rives de Paris (numéros de dossier et de compte retirés du dépôt public, v599)
      // Source : tableau d'amortissement édité le 10/11/2023
      // Catégorie : PRET A TAUX ZERO (768 ZZ)
      // Date réalisation : 06/04/2023, déblocage initial 5 000€
      // Structure : 60 mois de différé total, puis 180 mois d'amortissement constant
      // Dernière échéance : ~nov 2043
      {
        id: 'vitry_ptz',            // v590 — identifiant stable (= immo_loans.id)
        name: 'PTZ (via Banque Populaire)',
        principal: 60000,
        rate: 0,               // 0% — Prêt à Taux Zéro
        startDate: '2023-12',  // 1ère échéance 06/12/2023 (table d'amort)
        durationMonths: 240,   // 20 ans total (60 différé + 180 amort)
        periods: [
          { months: 60, payment: 0 },        // P1 : différé total 5 ans (déc 2023 – nov 2028)
          { months: 180, payment: 333.33 },   // P2 : amortissement constant 333.33€ (déc 2028 – nov 2043)
        ],                     // 60000 / 333.33 = 180 mois ✓
        insuranceMonthly: 0,   // assurance APRIL séparée (voir vitryInsuranceAPRIL)
        iraExempt: true,       // PTZ loans are exempt from IRA
      },
      // ── PRÊT 3 : Banque Populaire Riv'immo ──
      // Banque Populaire Rives de Paris (numéro de dossier retiré du dépôt public, v599)
      // Source : tableau d'amortissement édité le 24/07/2025
      // Catégorie : PRET IMMOBILIER (840 ZZ)
      // Date réalisation : 10/11/2023, déblocage initial 1 250€
      // Amortissement palier 4 périodes (lissage PTZ) :
      //   P1 (5 mois)  : intérêts seuls ~306€  — pas d'amortissement capital
      //   P2 (36 mois) : 1 020.55€ — amortissement + intérêts (aligné sur fin PTZ différé)
      //   P3 (180 mois): 687.55€ — palier bas pendant remboursement PTZ (333.33€)
      //   P4 (60 mois) : 1 020.58€ — retour palier haut après fin PTZ (nov 2043)
      // Total intérêts : 48 263.39€ | Total remboursé : 223 263.39€
      // Dernière échéance : 06/12/2048
      {
        id: 'vitry_bp',            // v590 — identifiant stable (= immo_loans.id)
        name: 'Banque Populaire (Riv\'immo)',
        principal: 175000,
        rate: 0.021,           // 2.10% taux nominal fixe
        startDate: '2025-08',  // 1ère échéance 06/08/2025
        durationMonths: 281,   // 281 échéances (août 2025 → déc 2048)
        periods: [
          { months: 5, payment: 306.25 },     // P1 : intérêts seuls (août–déc 2025), 1ère: 305.07
          { months: 36, payment: 1020.55 },   // P2 : jan 2026 – déc 2028 (palier haut, PTZ en différé)
          { months: 180, payment: 687.55 },   // P3 : jan 2029 – déc 2043 (palier bas, PTZ rembourse)
          { months: 60, payment: 1020.58 },   // P4 : jan 2044 – déc 2048 (retour palier, PTZ soldé)
        ],
        insuranceMonthly: 0,   // assurance APRIL séparée (voir vitryInsuranceAPRIL)
        // ⚠️ Le prêt est un lissage : les paliers P2/P3/P4 sont calibrés pour que
        //    BP + PTZ ≈ constante sur la durée (1020 + 0 ≈ 688 + 333 ≈ 1021 + 0)
        totalInterestRef: 48263,  // coût total intérêts (tableau d'amort, pour référence)
      },
    ],
    // ── Assurance emprunteur APRIL (couvre PTZ + BP Riv'immo) ──
    // Externe aux prêts BP, facturée séparément par APRIL
    // Pas d'assurance sur le prêt Action Logement (incluse dans l'échéance AL à 3.33€/mois)
    vitryInsuranceAPRIL: {
      annualTTC: 209.76,       // 17.48€/mois TTC
      breakdown: {
        ptz: 53.16,            // Emprunt N°1 : 60K PTZ
        bp: 147.00,            // Emprunt N°2 : 175K Riv'immo
        cotisationAssociative: 9.60,
      },
    },
    // ── RUEIL-MALMAISON — Prêt unique (251 200€) ──
    // Propriétaire : Nezha
    // Source : contrat notarié 5 novembre 2019
    // Bien financé : Rue Jean Bourgey, Rueil-Malmaison (75m² + parking)
    // Taux nominal fixe 1.20%
    // Assurance ACM VIE dégressive
    rueil: {
      id: 'rueil_cm',            // v590 — identifiant stable (= immo_loans.id)
      principal: 251200,
      rate: 0.012,           // 1.20% taux nominal fixe
      startDate: '2019-12',   // 1ère échéance 5 décembre 2019
      durationMonths: 300,   // 25 ans (déc 2019 → nov 2044)
      monthlyPayment: 969.62, // échéance constante contrat notarié
      insurance: 17.99,     // assurance ACM VIE — dégressive (17.99€ en 2026)
    },
    // ── VILLEJUIF — 2 prêts LCL (318 469€ total) ──
    // Propriétaire : Nezha
    // Source : offre LCL acceptée le 17/09/2025 ; tableaux d'amortissement édités le 03/07/2026 (1er tirage à l'acte du 05/06/2026)
    // Bien financé : T3 VEFA — Bd Gorki, Villejuif (68.92m² + parking)
    // Prix contrat réservation : 336 330€ TTC (TVA 20%), signé 20/06/2025
    // Livraison contractuelle : 2e trimestre 2028, au plus tard le 30/06/2028 (acte p.8)
    // ⚠️ Le contrat de réservation mentionne un financement Crédit Agricole
    //    (332 967€, 300 mois, 3.50%) → données INDICATIVES UNIQUEMENT
    //    Les vrais prêts sont les 2 offres LCL ci-dessous.
    // CRD global calculé dynamiquement par computeMultiLoanSchedule(villejuifLoans)
    villejuifInsurance: 51.29,   // 46.10 (Prêt 1) + 5.19 (Prêt 2)
    villejuifLoans: [
      // ── PRÊT 1 : LCL Immo Taux Fixe (286 669€) ──
      // Taux nominal 3.27% — TAEG 3.73% (avec assurance)
      // Franchise totale 36 mois (intérêts capitalisés, pas de mensualité)
      // Puis amortissement 291 mois à 1 572.79€
      // Assurance CACI (groupe LCL/Crédit Agricole, pas ACM) : 46.10€/mois — v442 : cotisation
      // constante prélevée DÈS LA SIGNATURE DE L'OFFRE, y compris pendant la franchise (confirmé
      // relevés + échéancier proposition « 0,00€ hors assurance / 51,29€ assurance comprise »)
      // Coût total intérêts : 142 199€ (offre de prêt, pour référence)
      // Intérêts différés pendant franchise : 19 055€
      {
        id: 'villejuif_lcl1',            // v590 — identifiant stable (= immo_loans.id)
        name: 'LCL Prêt 1 — Immo Taux Fixe',
        principal: 286669.95,
        rate: 0.0327,          // 3.27% taux nominal fixe
        // v467/v543 — TABLEAU DÉFINITIF (édité 03/07/2026) : départ 05/06/2026 (acte),
        // 1re échéance 05/07/2026 (0 €), ÉCHÉANCES D'INTÉRÊTS dès le 05/11/2028 (345,70 €), AMORTISSEMENT dès le 05/02/2029,
        // dernière échéance 05/01/2053. Tirage à l'acte : 64 369,15 € — différés UNIQUEMENT
        // sur le tiré (capitalisation annuelle), mensualité réelle recalculée sur le capital
        // tiré (345,70 € actuellement, remontera à chaque appel). Le paramétrique ci-dessous
        // reste le proxy PLEIN-TIRAGE (trajectoire post-livraison), ancré fév 2029 → jan 2053.
        startDate: '2026-02',
        durationMonths: 324,   // 36 mois franchise + 288 mois amortissement (fév 2029 → jan 2053)
        periods: [
          { months: 36, payment: 0 },        // franchise (fév 2026 – jan 2029) — différés sur tiré
          { months: 288, payment: 1572.79 }, // amortissement plein-tirage (fév 2029 – jan 2053)
        ],
        tableauReel: { edite: '2026-07-03', tirageActe: 64369.15, mensualiteSurTire: 345.70,
                       premierPaiement: '2028-11', premierAmortissement: '2029-02', derniereEcheance: '2053-01',
                       crdFinFranchise: 68767.20, differesCapitalises: 4556 },
        insuranceMonthly: 46.10,            // assurance CACI (v442 — prélevée dès signature offre)
        taeg: 0.0373,                       // Taux annuel effectif global
        totalInterestRef: 142199,  // coût total intérêts (offre de prêt, pour référence)
        deferredInterestRef: 19055,         // intérêts capitalisés pendant 36 mois franchise
      },
      // ── PRÊT 2 : LCL Immo Taux Fixe (31 800€) ──
      // Complément financement — taux 0.90%
      // Même structure franchise 36 mois + amortissement
      // Assurance : 5.19€/mois
      // Coût total intérêts : 3 791€ (offre de prêt)
      {
        id: 'villejuif_lcl2',            // v590 — identifiant stable (= immo_loans.id)
        name: 'LCL Prêt 2 — Immo Taux Fixe',
        principal: 31800,
        rate: 0.009,           // 0.90% taux nominal fixe
        // v467 — TABLEAU DÉFINITIF (03/07/2026, prêt P2) : départ 18/09/2025, 1re échéance
        // 05/11/2025, tirage INTÉGRAL 31 800 € à l'acte (05/06/2026, frais 672,02 au tirage),
        // différés sur tiré (capitalisation annuelle), AMORTISSEMENT dès 05/11/2028
        // (mensualité réelle 124,25), dernière échéance 05/01/2053.
        startDate: '2025-11',
        durationMonths: 327,
        tableauReel: { edite: '2026-07-03', tirage: 31800, fraisAuTirage: 672.02, mensualiteSurTire: 124.25,
                       premierAmortissement: '2028-11', derniereEcheance: '2053-01', crdFinFranchise: 32371.96 },
        periods: [
          { months: 36, payment: 0 },        // franchise (nov 2025 – oct 2028)
          { months: 291, payment: 124.99 },  // amortissement (nov 2028 – jan 2053) — réel : 124,25 sur tiré
        ],
        insuranceMonthly: 5.19,             // assurance CACI (v442 — prélevée dès signature offre)
        taeg: 0.0139,                       // Taux annuel effectif global
        totalInterestRef: 3791,             // coût total intérêts
        deferredInterestRef: 575,           // intérêts capitalisés pendant franchise
      },
    ],
    // ── Franchise des prêts LCL — déblocage + calendrier ──
    // v543 — Déblocage VEFA PAR TRANCHES. À l'acte (05/06/2026) : 96 169,15 € tirés (P1 64 369,15 + P2 31 800),
    // et non l'estimation antérieure. Dates distinctes, à ne pas confondre :
    //   origine administrative : P2 18/09/2025, P1 05/06/2026 (tableaux) ;
    //   assurance : prélevée avant tout tirage (constaté sur relevés, v442) ;
    //   échéances d'intérêts : P1 dès le 05/11/2028 ; amortissement : P2 05/11/2028, P1 05/02/2029 ;
    //   échéance « plein tirage » (1 572,79 + 124,99) : projection après déblocage intégral.
    // Intérêts intercalaires CAPITALISÉS pendant la franchise, pas payés.
    // loanDisbursed reste `false` = pas INTÉGRALEMENT débloqué (tranches en cours) ; la timeline
    // s'appuie sur startDate (franchise démarrée) + drawnToDate (portion tirée).
    // Frais de dossier LCL : 1 200€ (FDOSS, déjà débités à l'acte — cf. échéancier apport).
    villejuifFranchise: {
      months: 36,
      startDate: '2025-11',    // v467/v543 — 1re échéance P2 05/11/2025 ; P2 amortit dès le 05/11/2028 (124,25) ; P1 : intérêts dès le 05/11/2028, amortissement dès le 05/02/2029 (345,70) — recalculés à chaque tirage
      loanDisbursed: false,    // Prêt pas intégralement débloqué (tranches VEFA en cours)
      fraisDossier: 1200,      // v543 — montant non retrouvé dans l'acte ni dans un justificatif (proposition LCL du 11/07/2025 : 1 500)
    },
  },
  // ──────────────────────────────────────────────────────
  // FISCALITÉ IMMOBILIÈRE
  //
  // ⚠️  Amine et Nezha sont RÉSIDENTS FISCAUX UAE
  // → Pas d'IR français sur les revenus mondiaux
  // → MAIS : les revenus fonciers de source FRANÇAISE restent
  //   imposables en France (convention fiscale FR-UAE art. 6)
  //
  // Vitry (Amine) : location NUE → revenus fonciers
  //   regime: 'micro-foncier' (abattement 30%) si loyers < 15K€/an
  //   En tant que non-résident : taux minimum 20% (pas de TMI progressive)
  //   PS : 17.2% sur les revenus fonciers de source française
  //
  // Rueil + Villejuif (Nezha) : LMNP (meublé)
  //   regime: 'micro-BIC' (abattement 50%) si recettes < 77 700€/an
  //   ou régime réel simplifié (amortissement du bien)
  //   IR 20% : hypothèse de projection, TMI actuelle de Nezha non établie ici.
  //   PS meublé : 18.6% depuis les revenus 2025 ; 17.2% auparavant.
  // ──────────────────────────────────────────────────────
  // v606 — pièces comptables confirmées, distinctes de la valeur de marché portée au NW.
  lmnp: {
    rueil: {
      source: { date: '2026-09-17', acceptation: '2026-09-20',
        url: 'https://app.notion.com/p/3e10b87c7044814d9e98ff4fd2ebc82e',
        libelle: 'Liasse ELM/JD2M 2025 corrigée, p.4-5 et 20 ; acceptation technique DGFiP' },
      confirme: {
        debut: '2025-10-04', valeurEntree: 290000, terrain: 43500, construction: 246500,
        recettes2025: 4210, deficit2025: 289, report39C2025: 266,
        reportImmobilier2025: 232, reportMobilier2025: 34,
        amortImmobilierDeduit2025: 1882, // valeur nette fiscale p.6, arrondie à l'euro
        composantes: [
          { id: 'interieur', nom: 'Aménagements intérieurs', base: 55100, dureeAns: 12, type: 'immobilier' },
          { id: 'etancheite', nom: 'Étanchéité', base: 20300, dureeAns: 25, type: 'immobilier' },
          { id: 'structure', nom: 'Gros œuvre', base: 130500, dureeAns: 75, type: 'immobilier' },
          { id: 'electricite', nom: 'Installation électrique', base: 17400, dureeAns: 30, type: 'immobilier' },
          { id: 'toiture', nom: 'Toiture', base: 23200, dureeAns: 25, type: 'immobilier' },
          { id: 'mobilier', nom: 'Mobilier', base: 6185, dureeAns: 5, type: 'mobilier' },
        ],
        prorata2025Jours360: 88,
        loyerHC: 1300, provisions: 150, loyerConfirmeLe: '2026-11-11',
        revision: { mois: 10, jour: 4, trimestre: 2, irl2025: 146.68, irl2026: 148.37 },
      },
      hypotheses: {
        anneeBase: 2026, indexationLoyer: 0.015, inflationCharges: 0.02,
        ir: 0.20, // scénario, pas la TMI établie du foyer ni une preuve de départ de France
        comptabiliteAnnuelle: 629, // tarif proposé le 20/09 ; renouvellement/paiement non confirmé
        cfeAnnuelle: 300, // enveloppe de simulation, aucun avis obtenu
        taxeFonciereAnnuelle: 715, // dernier avis documenté : 2025, pas un avis 2026
        pnoAnnuelle: 144, // hypothèse du site ; couverture effective à confirmer
        coproAnnuelle: 3228, // budget du site (269/mois), fonds ALUR déductibles à vérifier
        occupantsConstants: true, dpeDuLotConfirme: false,
        revenusActiviteEligiblesFoyer: null, // ne jamais déduire LMP du seul seuil de 23 000
      },
      regles: {
        psRevenusDepuis2025: 0.186, psRevenusAvant2025: 0.172,
        seuilLmp: 23000, reportDeficitAns: 10,
        psSource: 'https://www.impots.gouv.fr/particulier/questions/je-donne-un-bien-en-location-dois-je-payer-des-prelevements-sociaux',
        statutSource: 'https://bofip.impots.gouv.fr/bofip/3615-PGP.html/identifiant=BOI-BIC-CHAMP-40-10-20260415',
        plf2027: 'Projet non définitif au 11/11/2026 ; aucun plafonnement ni suppression des reports appliqué.',
      },
    },
  },
  fiscalite: {
    // v458 — fiscalité RÉELLE du bail (non-résident : 20 % IR minimum + 17,2 % PS = 37,2 %).
    // Base = loyers HC − charges déductibles À COMPTER DU 10/10/2026 (prorata 2026).
    // TF déductible = TF − TEOM (la TEOM 352 €/an est récupérée sur le locataire via la
    // régularisation des provisions) ; copro déductible = copro totale − part récupérable
    // (part récupérable ≈ provisions annuelles − TEOM). Avances travaux NON déductibles.
    vitry:     { regime: 'reel-foncier', tmi: 0.20, ps: 0.172, type: 'nu',
                 bailDebut: '2026-10-10',
                 teomAnnuelle: 352,
                 tfSchedule: { y2026: 1320, y2027: 1320, base2028: 1950,
                               revaloAnnuelle: 0.02, revaloActive: false,   // option : revalorisation des bases +2 %/an
                               reclamationCategorie: { active: false, tf2028: 1700, dateLimite: '2027-12-31' } },
                 gestionForfaitAnnuel: 20,
                 // coproRecuperableAnnuelle : part des 1 719,52 € refacturable au locataire (décret 87-713).
                 // ESTIMATION structurelle (~35 %, hors TEOM) à AJUSTER au premier décompte de charges réel ;
                 // les provisions (1 200/an) couvrent TEOM 352 + récupérable 600 + marge régularisable.
                 coproAnnuelle: 1719.52, coproRecuperableAnnuelle: 600,
                 provisionsLocataireAnnuelles: 1200, avancesTravauxAnnuelles: 284 },
    // Vitry : loyerDeclare (500€/mois) est dans portfolio.amine.immo.vitry
    // Régime réel : on déduit intérêts d'emprunt, assurance, PNO, TF, copro
    // TMI 20% + PS 17.2% = taux effectif ~37% sur le revenu net
    rueil:     { regime: 'lmnp-amort', tmi: 0.20, ps: 0.186, type: 'lmnp', lmnpStartDate: '2025-10' },
    // LMNP réel : dotations, déductions et reports calculés annuellement depuis le plan ELM.
    // lmnpStartDate: date de passage en LMNP (bail signé sept 2025, prise effet oct 2025)
    // Amortissement commence à cette date, pas à la date d'achat (2019)
    villejuif: { regime: 'lmnp-amort', tmi: 0.20, ps: 0.186, type: 'lmnp', lmnpStartDate: '2028-09' }, // HYPOTHÈSE, plan comptable non disponible
    // lmnpStartDate: début de location estimé sept 2028, hypothèse à confirmer.
  },
  // ──────────────────────────────────────────────────────
  // MÉTADONNÉES PROPRIÉTÉS — surface, adresse, prix, appréciation
  // Utilisé par les pages détaillées (apt_*.html)
  // ──────────────────────────────────────────────────────
  properties: {
    vitry: {
      address: 'Vitry-sur-Seine (94)',
      // v422 — ANNOTATION v421 RETIRÉE (elle était fausse). L'hypothèse d'une rue renommée
      //   montrent que la résidence porte PLUSIEURS adresses simultanées.
      //   94400 Vitry-sur-Seine. Les bâtiments sont aussi adressés 7/9/11/19 rue Nathalie
      // C'est la vraie raison des recherches ADEME/DVF infructueuses : la voie est récente
      //   (ZAC Gare des Ardoines) et le bâti n'y est pas encore référencé. Chercher plutôt
      //   cette rue voisine, tous en B, sont d'ailleurs ceux du même programme.
      syndic: 'LAMY Nogent-sur-Marne (Evoriel)',
      copropriete: 'Copropriété de la résidence (syndic LAMY)',
      surface: 67.14,           // m²
      purchasePrice: 275000,    // prix d'achat TTC (VEFA)
      purchaseDate: '2023-01',  // acte notarié 16 janvier 2023
      deliveryDate: '2025-07',  // livraison VEFA juillet 2025
      tvaAvantage: 37796,       // économie TVA (20% - 5.5%) × prix HT
      // ── Appréciation réaliste par phase (moyenne pondérée) ──
      // 2026-2028 : 1.0%/an — quartier encore en chantier, gare pas ouverte,
      //   peu de commerces, offre neuve abondante qui pèse sur les prix, marché IDF tendu
      // 2029-2032 : 2.0%/an — gare L15 opérationnelle, ZAC livrée, rattrapage modéré
      // 2033+ : 1.5%/an — effet GPE digéré, croissance IDF standard
      // Moyenne lissée sur 10 ans ≈ 1.5%/an
      appreciation: 0.0145,      // moyenne lissée 2026-2040 des phases v478 : (2×0 + 2×1,5 + 5×2 + 6×1,5)/15 ≈ 1,47 %/an
      // v415 — fenêtre de rattrapage DÉCALÉE DE 2 ANS : la ligne 15 Sud n'ouvre pas en 2025
      //   mais à l'AUTOMNE 2027 (calendrier repoussé 6 fois : 2024 JO → été 2025 → fin 2025
      //   → été 2026 → avril 2027 → automne 2027). Le rattrapage ne peut pas précéder l'ouverture.
      // Moyenne pondérée 2026-2040 : (4×1.0 + 5×2.0 + 6×1.5)/15 = 1.53%/an ≈ appreciation ci-dessus.
      // v478 — recalage sur les mesures du 27/08/2026 (analyse DVF 2 665 mutations + audit
      // facteurs externes) : 94 seul département de petite couronne en BAISSE (−0,4 %
      // notaires mars-mai 2026), ~4 800 logements libres concurrents ZAC 2026-2028, taux
      // crédit en remontée (+19 pb/an), M15 reportée pour la 4e fois à l'automne 2027
      // (SGP 25/06/2026). Le M15 reste le facteur décisif (seule variable capable de
      // racheter les 5,1 km d'éloignement de Paris, gradient −6,6 %/km).
      appreciationPhases: [
        { start: 2026, end: 2027, rate: 0.000, note: '94 en baisse (−0,4 %), ~4 800 logements concurrents ZAC 2026-2028, M15 pas encore ouverte, taux en remontée' },
        { start: 2028, end: 2029, rate: 0.015, note: 'M15 Ardoines ouverte (automne 2027), ZAC en achèvement, mises en vente du neuf au plus bas historique' },
        { start: 2030, end: 2034, rate: 0.020, note: 'Effet M15 + sous-offre structurelle francilienne post-2029' },
        { start: 2035, end: 2040, rate: 0.015, note: 'Effet GPE digéré, croissance IDF standard' },
      ],
      type: 'T3 — Location nue',
      loyerObjectif: 700,       // v458 — loyer CC du bail : 600 HC + 100 provisions (parking inclus sans supplément)
      dpe: 'B (68 kWh/m²/an)',  // v458 — DPE B confirmé (68), pas A
      totalInterestCost: 56644, // coût total intérêts (3 prêts combinés, offres de prêt)
      // v415 — opening corrigé 2025 → 2027 (automne). Source : Société des grands projets,
      //   ouverture L15 Sud repoussée d'avril 2027 à l'automne 2027.
      ligne15: { station: 'Les Ardoines', distance: '2-5 min à pied', opening: 2027 },
      details: {
        // v423 — DOUBLE NUMÉROTATION : l'acte notarié dit « lot 3302 », le syndic LAMY dit
        //   « 000219 ». Même bien, deux référentiels — ne pas croire à une incohérence.
        lot: '3302',
        lotSyndic: '000219',
        // v423 — SECOND LOT, invisible du modèle jusqu'ici alors qu'il produit déjà du revenu :
        //   stationnement 000586, bâtiment BA001, place de stationnement, livré le 02/07/2025 en même temps
        //   que le logement (télécommande remise au PV). Il porte 127,10 €/an de
        //   charges et est INCLUS au bail du 10/10/2026 sans supplément de loyer (v458).
        //   ⚠️ Sa VALEUR VÉNALE n'est chiffrée par AUCUN document : les 300 000 € retenus ne
        //   couvrent que le logement. Un box en petite couronne vaut couramment 12-18 K€, mais
        //   c'est un ordre de grandeur non documenté — ne pas l'inscrire sans référence réelle.
        lotStationnement: { lot: '000586', batiment: 'BA001', place: 87, chargesAnnuelles: 127.10 },
        floor: 'R+3 (4ème étage)',
        building: 'Bâtiment 3',
        type: 'T3',
        yearBuilt: 2023,
        developer: 'Nexity',
        program: 'ZAC Gare des Ardoines (84 logements)',
        norm: 'RE2020',
        heating: 'Chauffage collectif',
        dpe: 'B',   // v421 — corrigé de A à B. Le 'A' ne citait aucune source et venait
                    //   vraisemblablement de la plaquette promoteur. Faisceau en faveur de B :
                    //   sur les logements NEUFS construits 2022-2024 à Vitry (base ADEME,
                    //   jeu « DPE Logements neufs », 846 diagnostics) la répartition est
                    //   A:25 B:277 C:98 ; restreinte aux T3 de 60-75 m² (134 diagnostics)
                    //   elle devient A:5 B:112 C:17 — soit 84% de B et seulement 4% de A.
                    //   ⚠️ À confirmer par le certificat DPE de livraison, non retrouvé :
                    //   le descriptif de lot (3302.pdf) est un plan scanné sans texte.
        rooms: [
          { name: 'Entrée', surface: 5.85 },
          { name: 'Séjour', surface: 21.28 },
          { name: 'Cuisine', surface: 8.52 },
          { name: 'Chambre 1', surface: 12.38 },
          { name: 'Chambre 2', surface: 9.95 },
          { name: 'Salle de bain', surface: 4.87 },
          { name: 'WC', surface: 2.09 },
          { name: 'Dégagement', surface: 2.20 },
        ],
        surfaceHabitable: 67.14,
        loggia: 8.1,
        surfaceTotale: 75.24,
        parking: true,
        cave: false,
        exposure: 'Sud-Ouest',
      },
    },
    rueil: {
      address: 'Rueil-Malmaison (92)',
      // v425 — copropriété et syndic, pour parité d'affichage avec Vitry.
      //   L'appel de fonds Foncia donne la composition exacte de la résidence : elle occupe
      //   QUATRE voies, ce qui explique pourquoi une recherche par une seule rue sous-estime
      //   le nombre de transactions comparables (cf. scripts/dvf_comparables.py).
      copropriete: 'Copropriété de la résidence (syndic Foncia)',
      syndic: 'Foncia Seine Ouest — client 004142524, immeuble 501308296, compte 102151753',
      surface: 55.66,           // m²
      purchasePrice: 240000,    // prix d'achat acte notarié (5 nov 2019) — hors frais notaire
      purchaseDate: '2019-11',  // acte notarié 5 novembre 2019
      purchaseDateLabel: '5 novembre 2019',
      // ── Appréciation réaliste par phase ──
      // 2026-2029 : 0.5%/an — marché plat, station L15 Rueil lointaine (~2030-2032),
      //   quartier Fouilleuse/Mazurières sous-performe le reste de Rueil (-37% vs ville)
      //   MeilleursAgents: 4 445€/m² rue de la résidence vs 5 920€ ville
      //   Orpi: prix Rueil -1.5% sur 2 ans (2023-2025)
      // 2030+ : 1.5%/an — si L15 Ouest ouvre, effet indirect (station à 15-20 min à pied)
      // Moyenne lissée sur 10 ans ≈ 1.0%/an
      appreciation: 0.0135,      // moyenne lissée 2026-2040 des phases v478 : (4×1 + 11×1,5)/15 ≈ 1,37 %/an
      // v415 — phase 2 ramenée 1.5% → 1.0% : à 15-20 min à pied (~1,2-1,6 km), le bien est
      //   HORS du périmètre de capture de valeur. Les Notaires du Grand Paris mesurent la prime
      //   de proximité sur un rayon de 800 m ; la zone 800 m-1,5 km leur sert justement de
      //   RÉFÉRENCE DE COMPARAISON. Il n'y a donc pas d'effet gare à capter ici.
      // Moyenne pondérée 2026-2040 : (4×0.5 + 11×1.0)/15 = 0.87%/an.
      // v478 — recalage audit 27/08/2026 : le 92 est le SEUL département de petite couronne
      // en hausse mesurée (+1,0 % notaires mars-mai 2026, +1,7 % T1) → biais haussier.
      appreciationPhases: [
        { start: 2026, end: 2029, rate: 0.010, note: '92 seul département de petite couronne en hausse (+1,0 % notaires mars-mai 2026)' },
        { start: 2030, end: 2040, rate: 0.015, note: 'Ouverture L15 Ouest (Rueil-Suresnes, 2030-2032) — effet indirect, bien à 15-20 min à pied' },
      ],
      type: 'T3 meublé — LMNP',
      ligne15: { station: 'Rueil-Suresnes', distance: '15-20 min à pied', opening: '2030-2032' },
      details: {
        lot: '894',
        floor: 'RDC',
        building: 'Bâtiment IX, escalier A',
        type: 'T3',
        yearBuilt: '1949-1974',
        developer: null,
        program: 'Résidence Montbrison',
        norm: null,
        heating: 'Chauffage collectif, eau chaude collective',
        dpe: null,
        rooms: [
          { name: 'Entrée + placard', surface: 4.39 },
          { name: 'Dégagement', surface: 3.25 },
          { name: 'Cuisine', surface: 6.11 },
          { name: 'Salon', surface: 16.62 },
          { name: 'Chambre 1 + placard', surface: 11.49 },
          { name: 'Chambre 2', surface: 9.60 },
          { name: 'WC', surface: 0.99 },
          { name: 'Salle de bain', surface: 3.21 },
        ],
        surfaceHabitable: 55.66,
        loggia: null,
        surfaceTotale: 55.66,
        parking: false,
        cave: true,
        caveLots: ['924 (cave)', '954 (séchoir)'],
        // v423 — 249 → 253/100000 : l'appel de fonds travaux 2024 détaille le lot principal 894
        //   PLUS les deux caves, 924 et 954, à 2/100000 chacune. Écart de +1,6% sur toute
        //   quote-part de charges ou de travaux.
        tantiemes: '253/100000',
        exposure: null,
      },
    },
    villejuif: {
      address: 'Villejuif (94)',
      surface: 68.92,           // m² (contrat de réservation §1.6 — lot A27, étage 2)
      purchasePrice: 336330,    // prix TTC contrat de réservation §1.7
      totalOperation: 336330,   // montant TTC total (TVA 20%)
      // v543 — appels de fonds RESTANTS (échéancier de l'acte p.10). Seul l'appel « fondations »
      // est daté par une pièce (émis le 03/08/2026, relancé le 10/09/2026 comme non réglé) ; les
      // autres dates sont une HYPOTHÈSE de chantier calée sur la livraison contractuelle.
      appelsRestants: [
        { label: 'Fondations',   pct: 0.01, dateEstimee: '2026-08', emis: true },
        { label: 'Plancher RDC', pct: 0.15, dateEstimee: '2026-12' },
        { label: 'Plancher 1er', pct: 0.15, dateEstimee: '2027-04' },
        { label: 'Hors d\'eau',  pct: 0.05, dateEstimee: '2027-08' },
        { label: 'Plâtres',      pct: 0.15, dateEstimee: '2027-11' },
        { label: 'Peinture',     pct: 0.09, dateEstimee: '2028-02' },
        { label: 'Achèvement',   pct: 0.01, dateEstimee: '2028-05' },
        { label: 'Livraison',    pct: 0.05, dateEstimee: '2028-06' },
      ],
      purchaseDate: '2025-06',  // signature contrat réservation 20/06/2025
      deliveryDate: '2028-06',  // v543 — CONTRACTUELLE : 2e trimestre 2028, au plus tard le 30/06/2028 (acte p.8). Septembre 2028 = scénario non vérifié (VILLEJUIF_ACTE.livraison)
      // ── Appréciation réaliste par phase (révisée avril 2026) ──
      // Marché Villejuif : -1.17% sur 2 ans (2023-2025), tendance baissière
      // L'effet L15 est largement pricé : +20% entre 2021-2025 autour Louis Aragon
      // Études MeilleursAgents : les prix se tassent autour des futures stations GPE
      // Référence L14 Saint-Ouen : +55% en 5 ans PUIS ralentissement à +1.4%/an
      //   MeilleursAgents Bd Gorki : 5 138-5 210€/m² (fev-mars 2026)
      //   efficity: 5 050€/m² jan 2026, +6% vs ville
      //   Neuf VEFA Villejuif : 5 500-6 850€/m² (programmes en cours)
      // 2025-2027 : 2.0%/an — anticipation L15 (ouverture avril 2027) mais
      //   marché en tassement, effet déjà largement pricé. L14 déjà là + pôle Gustave Roussy
      // 2028-2040 : 1.5%/an — post-livraison, L15 opérationnelle, effet digéré
      //   cohérent avec inflation immobilière IDF long-terme
      // Moyenne lissée sur 15 ans ≈ 1.7%/an
      // v415 — phase 1 ramenée 2.0% → 0.5%. Le 2.0% CONTREDISAIT son propre argumentaire :
      //   on ne peut pas écrire « marché en tassement, effet déjà pricé » puis appliquer le taux
      //   le plus élevé des trois biens à la période la plus proche. S'y ajoutent deux faits :
      //   (a) Louis Aragon est un TERMINUS M7 EXISTANT — cette connectivité est capitalisée depuis
      //       des décennies, la L15 n'ajoute qu'une correspondance ;
      //   (b) le bien est « au pied du métro » (<250 m), bande où la littérature relève une
      //       DÉCOTE de 10-15% pour nuisances, pas une prime (optimum vers 500 m).
      // Moyenne pondérée 2025-2040 : (3×0.5 + 13×1.5)/16 = 1.31%/an → appreciation ajustée à 0.013.
      appreciation: 0.013,       // 1.3%/an (moyenne lissée des phases ci-dessous)
      appreciationPhases: [
        { start: 2025, end: 2027, rate: 0.005, note: 'Terminus M7 déjà capitalisé, marché local en tassement (-1,17% sur 2 ans), effet L15 déjà pricé' },
        { start: 2028, end: 2040, rate: 0.015, note: 'Livraison contractuelle T2 2028, L15 opérationnelle depuis ~1 an, effet digéré' },
      ],
      type: 'T3 — VEFA — LMNP',
      // v415 — opening corrigé 2027-04 → 2027-10 (report annoncé par la Société des grands projets).
      ligne15: { station: 'Villejuif Louis Aragon', distance: 'En face (<1 min)', opening: '2027-10' },
      details: {
        lot: 'A27',
        floor: '2ème étage',
        building: null,
        type: 'T3',
        yearBuilt: 2028,
        developer: 'Fair\' Promotion',
        program: '167 Aragon (Villejuif)',
        norm: 'RE2020, PMR évolutif',
        heating: null,
        dpe: null,
        rooms: [
          { name: 'Entrée', surface: 3.60 },
          { name: 'Séjour/Cuisine', surface: 35.09 },
          { name: 'Chambre 1', surface: 11.24 },
          { name: 'Chambre 2', surface: 11.24 },
          { name: 'Salle de bain', surface: 5.45 },
          { name: 'WC', surface: 2.32 },
        ],
        surfaceHabitable: 68.92,
        loggia: 9.51,
        surfaceTotale: 78.45,
        parking: false,
        cave: false,
        exposure: 'Sud-Ouest',
      },
    },
  },
};

// ════════════════════════════════════════════════════════════
// FRAIS DE SORTIE IMMOBILIER — Plus-value, agence, notaire
//
// Permet de calculer la "net equity après sortie" à tout moment.
// La plus-value immobilière des NON-RÉSIDENTS est taxée à :
//   - IR : 19% (taux forfaitaire non-résident)
//   - PS : 17.2% (prélèvements sociaux)
//   - Surtaxe : 0-6% si PV > 50K€
//   = Total de base : 36.2%
//
// Abattements progressifs selon la durée de détention :
//   IR (19%) : exonéré après 22 ans
//   PS (17.2%) : exonéré après 30 ans
//
// Sources : BOFiP, CGI art. 150 U / 150 VB / 150 VC
// ════════════════════════════════════════════════════════════
export const EXIT_COSTS = {
  // Abattements IR (par année de détention, à partir de la 6ème année)
  // Années 1-5 : 0%  |  Années 6-21 : 6%/an  |  Année 22 : 4%  →  100% après 22 ans
  irAbattement: [
    { fromYear: 1, toYear: 5, ratePerYear: 0 },
    { fromYear: 6, toYear: 21, ratePerYear: 0.06 },
    { fromYear: 22, toYear: 22, ratePerYear: 0.04 },
    // Au-delà de 22 ans : exonéré (100%)
  ],
  // Abattements PS (par année de détention)
  // Années 1-5 : 0%  |  Années 6-21 : 1.65%/an  |  Année 22 : 1.60%  |  Année 23-30 : 9%/an  →  100% après 30 ans
  psAbattement: [
    { fromYear: 1, toYear: 5, ratePerYear: 0 },
    { fromYear: 6, toYear: 21, ratePerYear: 0.0165 },
    { fromYear: 22, toYear: 22, ratePerYear: 0.016 },
    { fromYear: 23, toYear: 30, ratePerYear: 0.09 },
    // Au-delà de 30 ans : exonéré (100%)
  ],
  irRate: 0.19,     // Taux forfaitaire non-résident
  psRate: 0.172,    // Prélèvements sociaux
  // Surtaxe sur plus-values élevées (CGI art. 1609 nonies G)
  surtaxe: [
    { from: 0,      to: 50000,  rate: 0 },
    { from: 50001,  to: 100000, rate: 0.02 },
    { from: 100001, to: 150000, rate: 0.03 },
    { from: 150001, to: 200000, rate: 0.04 },
    { from: 200001, to: 250000, rate: 0.05 },
    { from: 250001, to: Infinity, rate: 0.06 },
  ],
  // Frais d'agence (à la charge du vendeur en France)
  agencyFeePct: 0.04,    // ~4% du prix de vente (fourchette 3-5%)
  // Diagnostics obligatoires avant vente
  // v477 — non-résident hors EEE (résidence fiscale EAU) : représentant fiscal accrédité
  // OBLIGATOIRE (art. 244 bis A IV CGI, BOI-RFPI-PVINR-30-20) sauf prix ≤ 150K ou détention
  // > 30 ans. Barème de place 0,4-1% du prix — on retient 0,7% (milieu de fourchette).
  representantFiscal: { pct: 0.007, seuilPrix: 150000, exemptionDetentionAnnees: 30 },
  // v477 — exonération non-résident art. 150 U II 2° : 150 000 € de PV nette, JETON UNIQUE
  // (un seul bien, une seule fois), cession avant le 31/12 de la 10e année suivant le départ.
  // NON appliquée automatiquement : arbitrage à poser entre Vitry / Rueil / Villejuif.
  // L'exo « ancienne résidence principale » est FERMÉE (EAU sans convention d'assistance
  // au recouvrement, BOI-ANNX-000508).
  exoNonResident150k: { plafond: 150000, applique: null },
  diagnosticsCost: 500,  // DPE, amiante, plomb, etc.
  // Frais de mainlevée hypothécaire si prêt en cours
  mainleveeFixe: 500,    // Frais fixes huissier/notaire
  mainleveePct: 0.003,   // ~0.3% du capital initial emprunté

  // Indemnités de remboursement anticipé (IRA)
  // Plafond légal : min(6 mois d'intérêts, 3% du CRD)
  // PTZ et Action Logement : 0€ d'IRA (remboursement anticipé sans pénalité)
  iraMonthsInterest: 6,  // 6 mois d'intérêts restants
  iraPctCRD: 0.03,       // 3% du CRD
  iraExemptTypes: ['ptz', 'action-logement'],  // pas d'IRA sur ces prêts

  // ── Contraintes spécifiques par dispositif ──
  vitry: {
    // TVA 5.5% — Article 278 sexies du CGI
    // Si revente avant 10 ans : remboursement du différentiel TVA (20% - 5.5% = 14.5%)
    // Prorata temporis : 1/10ème par année restante
    // v478 — clause anti-spéculative de l'acte (16/01/2023, 5 ans → 16/01/2028) : même
    // mécanique de restitution que SADEV Villejuif (plus-value au-delà du prix indexé ICC).
    // Aujourd'hui INOPÉRANTE (valeur DVF 280 K < prix indexé ~292 K) mais datée dans les
    // projections pré-2028. Le DVF montre par ailleurs que la clause ne produit AUCUNE
    // décote de prix — c'est un coût de liquidité (analyse 27/08/2026).
    clauseAntiSpec: { dateFin: '2028-01', iccAnnuelHypothese: 0.02 },
    tvaReduite: {
      tauxReduit: 0.055,
      tauxNormal: 0.20,
      dureeEngagement: 10,       // années depuis livraison
      prixHTApprox: 260000,      // prix HT approximatif (275K TTC à TVA 5.5%)
      dateLivraison: '2025-07',  // obligation 10 ans commence à la livraison VEFA
      dateFinObligation: '2035-07', // fin obligation TVA (historique)
      // v458 — exception « naissance » ACQUISE (26/08/2026) : engagement RP levé,
      // AUCUN complément de TVA à provisionner → clawback = 0 dans les frais de sortie.
      exceptionAcquise: true,
    },
    // PTZ — Prêt à Taux Zéro
    // Doit occuper comme résidence principale pendant 6 ans (2023-2029)
    // Remboursement anticipé sans pénalité (pas de frais de sortie PTZ)
    // Mais si mis en location avant 6 ans : peut être rappelé
    ptz: {
      dureeOccupation: 6,        // années en résidence principale (ou assimilé)
      dateDebut: '2023-11',      // premier déblocage PTZ ~novembre 2023
      dateFin: '2029-12',        // fin obligation RP (~décembre 2029)
      differeTotalMois: 60,      // 60 mois de différé total
      montant: 60000,
      mensualite: 333,           // ~333€/mois après fin du différé (dec 2028)
      note: 'Location nue possible après 6 ans. Meublé possible après PTZ. Rappel CRD si infraction.',
    },
    // Action Logement
    // Conditions : plafond de ressources du locataire
    // Pas de pénalité spécifique à la revente, mais le prêt doit être remboursé
    actionLogement: {
      montant: 40000,
      taux: 0.005,              // 0.50%/an (BUG-028: aligné avec loan definition rate: 0.005)
      duree: 300,               // 300 mois (25 ans)
      dateDebut: '2023-02',
      dateFin: '2048-02',       // obligation RP jusqu'à fin prêt
      plafondRessources: true,   // locataire doit respecter plafonds PLS
      sanction: 'Rappel immédiat du CRD (40K€)',
      note: 'Obligation RP toute la durée du prêt. Rappel CRD en cas de manquement.',
    },
  },
  rueil: {
    // Pas de dispositif particulier — achat classique ancien
    // LMNP : pas de contrainte de revente spécifique
    // Mais : si LMNP réel, les amortissements déduits sont réintégrés
    // dans le calcul de la plus-value (amortissements = majoration du prix d'achat !)
    // Attention : depuis loi de finances 2025, les amortissements LMNP
    // sont désormais réintégrés dans le calcul de la PV (art. 150 VB bis CGI)
    lmnpAmortReintegration: true,
    note: 'LMNP réel : amortissements réintégrés dans la PV depuis 2025 (loi de finances 2025)',
    timeline: [
      { date: '2019-11', event: 'Acte notarié signé (5 nov 2019) — achat 240K€', icon: 'doc', done: true },
      { date: '2019-12', event: 'Début prêt Crédit Mutuel Franconville (251K€ à 1.20%, 25 ans)', icon: 'bank', done: true },
      { date: '2019-12', event: 'Résidence principale Nezha', icon: 'home', done: true },
      { date: '2025-09', event: 'Bail meublé signé (Docusign 25/09/2025) — passage LMNP réel', icon: 'doc', done: true },
      { date: '2025-10', event: 'Début location meublée (1 300€ HC + 150€ charges)', icon: 'key', done: true },
      { date: '2025-11', event: '6 ans détention — abattement PV IR 6%', icon: 'tax', done: true },
      { date: '2026-10', event: 'Fin bail initial (1 an) → reconduction tacite', icon: 'doc' },
      { date: '2030-06', event: 'Ouverture L15 Ouest — gare Rueil-Suresnes (fourchette 2030-2032), effet indirect à 15-20 min à pied', icon: 'metro' },
      { date: '2030-11', event: '11 ans détention — abattement IR 36%, PS 8.25%', icon: 'tax' },
      { date: '2041-11', event: '22 ans détention — exonération totale IR (100%)', icon: 'free' },
      { date: '2044-12', event: 'Fin prêt Crédit Mutuel (25 ans)', icon: 'check' },
      { date: '2049-11', event: '30 ans détention — exonération totale IR + PS (100%)', icon: 'free' },
    ],
  },
  villejuif: {
    // VEFA en cours — pas encore livré
    // LMNP ou foncier nu selon le choix (Jeanbrun non retenu — v440)
    // Si LMNP réel : même règle de réintégration des amortissements
    lmnpAmortReintegration: true,
    note: 'VEFA — choix régime à faire avant livraison (contractuelle : 30/06/2028)',
    timeline: [
      { date: '2025-06', event: 'Signature contrat de réservation (dépôt 3 363€)', icon: 'doc', done: true },
      { date: '2025-09', event: 'Offre de prêt LCL acceptée le 17/09/2025 (286 669,95 € + 31 800 €, franchise 36 mois)', icon: 'bank', done: true },
      { date: '2026-06', event: 'Acte de vente signé le 05/06/2026 — 34 % appelés, 114 352,20 € (dépôt de 3 363 € compris)', icon: 'doc', done: true },
      { date: '2026-08', event: 'Appel de fonds « achèvement des fondations » (1 %, 3 363,30 €) — relancé le 10/09/2026 comme non réglé', icon: 'doc' },
      { date: '2027-10', event: 'Ouverture L15 Sud — station Villejuif Louis Aragon (automne 2027, 4e report SGP 25/06/2026)', icon: 'metro' },
      { date: '2028-06', event: 'Livraison CONTRACTUELLE au plus tard le 30/06/2028 (acte p.8) — septembre 2028 : scénario non vérifié', icon: 'key' },
      { date: '2028-10', event: 'Début de location (LMNP) — hypothèse ; aucun bail avant paiement intégral du prix sans accord du vendeur (acte p.8)', icon: 'home' },
      { date: '2028-11', event: 'P2 : 1er amortissement (124,25 €) · P1 : 1res échéances d\'intérêts (345,70 €) — tableaux LCL du 03/07/2026, recalculés à chaque tirage', icon: 'bank' },
      { date: '2029-02', event: 'P1 : 1er amortissement (345,70 € sur le capital tiré ; 1 572,79 € après déblocage intégral)', icon: 'bank' },
      { date: '2028-01', event: 'Choix régime fiscal (LMNP vs foncier nu) — décision avant 1ère mise en location', icon: 'tax' },
      { date: '2030-03', event: 'Fin exonération TF (construction neuve 2 ans)', icon: 'tax' },
      { date: '2035-06', event: '10 ans détention — abattement PV IR commence', icon: 'tax' },
      { date: '2053-01', event: 'Dernière échéance des 2 prêts LCL (tableaux définitifs : 05/01/2053)', icon: 'check' },
      { date: '2055-06', event: '30 ans détention — exonération totale IR + PS', icon: 'free' },
    ],
  },
};

// ════════════════════════════════════════════════════════════
// CONTRAINTES VITRY — Rappel de toutes les obligations
// liées aux dispositifs de financement et TVA réduite
// ════════════════════════════════════════════════════════════
export const VITRY_CONSTRAINTS = {
  summary: 'Obligations actives : Anti-spéculation (→ 01/2028), PTZ dérogatoire (bail nu, plafond PLS 840 €, fenêtre → 2031-07), Action Logement (RP → 2048), location nue au réel, déclaration GMBI à faire — TVA 5,5 % levée (exception naissance).',
  constraints: [
    {
      dispositif: 'Anti-Spéculation (Municipal)',
      reference: 'Acte de vente art. 5.1.3',
      obligation: 'Interdiction de revente avec profit pendant 5 ans',
      dateDebut: '2023-01',
      dateFin: '2028-01',       // 5 ans depuis acte 16/01/2023
      penalite: 'Reversement de 100% du profit net à la commune',
      details: [
        'Clause anti-spéculation inscrite dans l\'acte notarié du 16/01/2023',
        'Durée : 5 ans → expire le 16 janvier 2028',
        'Si vente avant : 100% de la plus-value nette reversée à la mairie',
        'Après 5 ans : aucune contrainte, vente libre',
      ],
      status: 'actif',
      yearsRemaining: 1,  // expire le 16/01/2028 (~1,4 an au 26/08/2026)
    },
    {
      dispositif: 'TVA 5.5%',
      reference: 'CGI art. 278 sexies',
      obligation: 'Résidence principale pendant 10 ans depuis livraison',
      dateDebut: '2025-07',     // obligation depuis livraison VEFA
      dateFin: '2035-07',       // 10 ans depuis livraison juillet 2025
      penalite: 'Remboursement différentiel TVA (14.5% × prix HT) au prorata des années restantes',
      details: [
        'Bien acheté 275 000€ TTC à TVA 5.5% au lieu de 20%',
        'Économie TVA : 37 796€ (différentiel 14.5% × 260 000€ HT)',
        'Obligation : RP 10 ans depuis livraison VEFA (juillet 2025)',
        'Pénalité dégressive : -1/10ème par an',
        'v458 — EXCEPTION « NAISSANCE » ACQUISE (26/08/2026) : engagement RP levé',
        'AUCUN complément de TVA à provisionner — le risque de clawback est éteint',
        'Zone ANRU / QPV Balzac — condition de localisation respectée',
      ],
      status: 'levé',
      exceptionNaissanceAcquise: true,
      yearsRemaining: 0,
    },
    {
      dispositif: 'PTZ (Prêt à Taux Zéro) — location dérogatoire',
      reference: 'Code de la construction L.31-10-6',
      obligation: 'Bail NU + loyer plafonné PLS (~840 €/mois zone A) jusqu\'à la fin de la fenêtre de 6 ans post-versement',
      dateDebut: '2023-04',     // 1er déblocage PTZ 06/04/2023
      // v458 — FIN FENÊTRE PTZ : 2029-04 (6 ans après le 1er déblocage) ou 2031-07 (6 ans
      // après le DERNIER déblocage). Défaut PRUDENT : 2031-07. Ce param pilote aussi la date
      // la plus précoce d'une bascule meublé/LMNP (interdite pendant la fenêtre).
      dateFin: '2031-07',
      finFenetrePTZ: '2031-07',
      finFenetrePTZOptions: ['2029-04', '2031-07'],
      plafondLoyerPLS: 840,
      penalite: 'Rappel du prêt PTZ (remboursement immédiat de 60 000€)',
      details: [
        'Montant PTZ : 60 000€ à 0%',
        'Location dérogatoire DÉCLARÉE à la Banque Populaire le 26/08/2026',
        'Conditions impératives pendant la fenêtre : bail NU + loyer ≤ plafond PLS (~840 €/mois zone A)',
        'Fenêtre de 6 ans : 2029-04 (1er déblocage 06/04/2023) ou 2031-07 (dernier déblocage) — défaut prudent 2031-07',
        'Meublé INTERDIT pendant la fenêtre → bascule LMNP au plus tôt 08/2031 (défaut)',
        'Remboursement anticipé : sans pénalité ni frais',
      ],
      status: 'actif',
      yearsRemaining: 5,
    },
    {
      dispositif: 'Action Logement',
      reference: 'Convention entre employeur et Action Logement Services',
      obligation: 'Résidence principale pendant toute la durée du prêt (jusqu\'en 02/2048)',
      dateDebut: '2023-02',
      dateFin: '2048-02',       // 25 ans
      // v458 — 35 208 € = CRD actuel : RISQUE D'EXIGIBILITÉ (rappel si manquement RP),
      // PAS une dette additionnelle — le CRD est déjà compté au passif.
      riskAmountEUR: 35208,
      penalite: 'Rappel immédiat du CRD (35 208€ à date) — risque d\'exigibilité, pas une dette additionnelle',
      details: [
        'Montant : 40 000€ à 0,5%',
        'Obligation RP pendant toute la durée (25 ans → février 2048)',
        'Sanction si manquement : rappel immédiat du capital restant dû',
        'Le locataire doit respecter les plafonds de ressources PLS',
        'Fréquence d\'audit : rare',
        'Remboursement anticipé : possible sans pénalité',
      ],
      status: 'actif',
      yearsRemaining: 22,
    },
    {
      dispositif: 'Location nue (régime foncier réel)',
      reference: 'CGI art. 14 / 28',
      obligation: 'Déclaration des revenus fonciers de source française dès la prise d\'effet du bail (10/10/2026)',
      dateDebut: '2026-10',
      dateFin: null,
      penalite: 'Redressement fiscal si non-déclaration',
      details: [
        'Bail nu 3 ans signé : 600 € HC + 100 € de provisions (700 € CC), effet 10/10/2026',
        'Non-résident UAE : IR 20% minimum + PS 17.2% = 37.2% du net foncier',
        'Régime réel : intérêts d\'emprunt, APRIL, PNO, TF nette de TEOM, copro non récupérable, forfait gestion 20 €',
        'NON déductibles : cuisine IKEA 2025, charges antérieures au 10/10/2026, avances/fonds travaux (284 €/an)',
        'Prorata 2026 : revenus et charges décomptés à partir du 10/10 uniquement',
      ],
      status: 'actif',
      yearsRemaining: null,
    },
    {
      dispositif: 'Déclaration GMBI (occupation locataire)',
      reference: 'DGFiP — Gérer mes biens immobiliers',
      obligation: 'Déclarer l\'occupation « locataire à compter du 10/10/2026, loyer 600 € » à la prise d\'effet du bail',
      dateDebut: '2026-10',
      dateFin: '2026-10',
      penalite: 'Amende forfaitaire en cas de non-déclaration d\'occupation',
      details: [
        'À faire dans GMBI à la prise d\'effet du bail : locataire au 10/10/2026, loyer 600 €',
      ],
      status: 'à faire',
      yearsRemaining: 0,
    },
  ],
  timeline: [
    { date: '2023-01', event: 'Acte notarié VEFA signé (16 janvier)', icon: 'doc', done: true },
    { date: '2025-07', event: 'Livraison VEFA + début occupation', icon: 'key', done: true },
    { date: '2025-08', event: 'Début prêt BP — intérêts seuls 306€/mois (5 mois)', icon: 'bank', done: true },
    { date: '2026-01', event: 'Début remboursement capital BP (1 021€/mois)', icon: 'money', done: true },

    { date: '2027-10', event: 'Mise en service M15 Sud — gare Les Ardoines (automne 2027, 4e report SGP 25/06/2026) : facteur de valorisation décisif du secteur', icon: 'metro' },
    { date: '2027-12', event: 'Fin exonération TF partielle (art. 1383, 40 % de la base) : 1 320 → 1 950 €/an dès 2028', icon: 'tax' },
    { date: '2028-01', event: 'Fin clause anti-spéculation (5 ans)', icon: 'unlock' },
    { date: '2028-12', event: 'Fin différé PTZ → début remboursement 333€/mois', icon: 'money' },
    { date: '2026-10', event: 'Naissance du bébé (terme max 05/10) — exception « naissance » TVA 5,5 % cristallisée : engagement RP levé, clawback annulé (~+30,7 K€ d\'équité nette)', icon: 'free' },
    { date: '2026-10', event: 'Prise d\'effet du bail nu (600 € HC + 100 €) + déclaration GMBI à faire', icon: 'key' },
    { date: '2031-07', event: 'Fin fenêtre PTZ (défaut prudent : 6 ans après dernier déblocage) → meublé/LMNP possible au plus tôt 08/2031', icon: 'unlock' },
    { date: '2035-07', event: 'Fin de la fenêtre TVA 5.5% historique — exception « naissance » déjà acquise (26/08/2026), aucun enjeu résiduel', icon: 'free' },
    { date: '2043-11', event: 'Fin prêt PTZ', icon: 'check' },
    { date: '2048-02', event: 'Fin prêt Action Logement + fin obligation RP', icon: 'check' },
    { date: '2048-12', event: 'Fin prêt Banque Populaire (Riv\'immo)', icon: 'check' },
  ],
};

// ════════════════════════════════════════════════════════════
// CONTRAINTES VILLEJUIF (v415) — clause de restitution des avantages
//
// Découverte en lisant l'acte authentique du 05/06/2026 (p.18-19). Elle était
// ABSENTE du modèle alors que c'est la contrainte la plus lourde du bien.
//
// Pourquoi elle existe : le lot A27 a été acquis ~25% sous le prix du même
// immeuble (336 330 € soit 4 880 €/m², contre 400 000-438 000 € / 6 280-6 530 €/m²
// pour les T3 encore commercialisés en 08/2026). Cette décote est une condition
// de la Ville de Villejuif ; la clause en est la contrepartie.
//
// ⚠️ NON MODÉLISÉE dans le calcul patrimonial : choix explicite de valoriser au
// marché (voir PORTFOLIO.nezha.immo.villejuif.value). La clause est une contrainte
// de LIQUIDITÉ, pas une dépréciation — le bien n'est pas destiné à la revente
// avant l'échéance. Elle est documentée ici pour ne pas être oubliée à la décision.
// ════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════
// PASSIFS ET LITIGES IMMOBILIERS DOCUMENTÉS (v422)
//
// Découverts en dépouillant le dossier iCloud 04 - Perso/Immobilier.
// ⚠️ AUCUN de ces montants n'est encore branché dans le calcul du patrimoine :
// leur statut à ce jour n'est pas établi par un document. Ils sont consignés ici
// pour décision. Voir la règle CLAUDE.md §3 : brancher un passif oblige à le
// déclarer dans autreTotal, les deux tables de breakdown, le treemap, les insights
// ET les trois cartes views.*.other, puis à revérifier les invariants.
// ════════════════════════════════════════════════════════════
export const IMMO_PASSIFS_DOCUMENTES = {
  rueilCopro: {
    bien: 'rueil',
    nature: 'Dette de charges de copropriété, en recouvrement',
    syndic: 'Foncia Seine Ouest — client 004142524, immeuble 501308296, compte 102151753',
    // Chronologie établie par pièces, toutes dans Nezha Foncia/ :
    //   24/11/2023  solde 20 993,32   (le saut de +19 150 depuis le 01/10/2023 n'est
    //                                  couvert par AUCUNE pièce du dossier ; les courriels
    //                                  indiquent qu'il s'agit de la quote-part des travaux
    //                                  de rénovation énergétique)
    //   01/01/2024  21 622,65
    //   01/04/2024  22 429,08
    //   01/07/2024  22 730,73   ← appel T3 2024, montant exigible
    //   09/10/2024  dossier transmis à huissier (436 € de frais)
    //   21/10/2024  Nezha règle 3 754,88 €
    //   17/12/2024  Foncia ramène le solde à 20 329,30 €
    //   14/03/2025  « DERNIÈRE RELANCE AVANT POURSUITES JUDICIAIRES »
    //   30/08/2026  situation documentée : montant réclamé porté à 20 461,33 €, litige ACTIF,
    //               assignation à signifier avant le 25/10/2026
    //               (source : Notion 3ca0b87c70448195859cda83b705aa76)
    dernierMontantConnu: 20461.33,
    dernierMontantDate: '2026-08-30',
    litigeActif: true,
    echeanceProcedure: '2026-10-25',   // assignation à signifier avant cette date
    // NON PROVISIONNÉ, et c'est délibéré : aucun taux de provision n'a été décidé, la somme
    // étant contestée et faisant l'objet d'une demande reconventionnelle. Ce passif est donc
    // ÉVENTUEL — il n'est pas déduit du net worth. `scenarioProvision100` sert uniquement à
    // afficher ce que coûterait une provision intégrale, sans modifier le chiffre officiel.
    provisionne: false,
    scenarioProvision100: 20461.33,
    fraisRecouvrement: 629.38,   // mise en demeure 54 + intérêts de retard 95,38 + relance 44 + huissier 436
    conteste: true,
    // Nezha conteste les pénalités ET la quote-part travaux, au motif qu'elle n'a jamais
    // reçu les documents nécessaires à sa demande d'éco-PTZ. Litige déclaré à sa protection
    // juridique le 18/07/2025 contre Foncia Seine Ouest.
    statutAujourdhui: 'INCONNU — aucune pièce postérieure au 14/03/2025',
    // ⚠️ LIEN AVEC LA VALORISATION : les 265 K€ retenus pour Rueil intègrent une majoration
    // de ~13% justifiée par la fin des travaux énergétiques et le passage du DPE en C.
    // Or c'est précisément la quote-part de CES travaux qui reste impayée. La plus-value
    // est donc réelle, mais elle a une contrepartie au passif. Comptabiliser l'une sans
    // l'autre surévalue le patrimoine de Nezha d'environ 20 K€.
  },
  vitryCopro: {
    bien: 'vitry',
    nature: 'Impayé de charges courantes',
    syndic: 'LAMY Nogent-sur-Marne (Evoriel)',
    montant: 716.10,
    date: '2025-12-01',
    // Colonne VERSEMENTS à 0,00 € depuis le 01/08/2025 — cinq appels mensuels non réglés,
    // alors qu'un mandat SEPA est actif (mandat et IBAN retirés du fichier public).
    // Signature typique d'un rejet de prélèvement récurrent : à vérifier côté Revolut.
    statutAujourdhui: 'INCONNU — aucune pièce postérieure au 01/12/2025',
  },
  // v423 — Passif FISCAL documenté, lui aussi hors calcul.
  pvMobiliereDegiro2025: {
    nature: 'Plus-value de cession de valeurs mobilières, exercice 2025',
    assiette: 43446.96,   // PROUVÉ : rapport fiscal Degiro 2025, « Gains de cessions 43446,96 EUR »
                          // Détail : NVIDIA +41 354,50 · ADR Infosys +1 234,46 · Spotify +940,57 · Disney -82,56
    impotEstime: 13034,   // DÉDUIT : PFU 30% — ce n'est pas un montant lu, c'est un calcul
    // ⚠️ DOUBLE CONDITION avant toute inscription :
    //   1. la résidence fiscale d'Amine en 2025. S'il est non-résident français, cette
    //      plus-value mobilière n'est pas imposable en France et le passif tombe à zéro.
    //   2. l'impôt a peut-être déjà été acquitté — vérifier l'avis 2026 sur revenus 2025.
    statut: 'NON BRANCHÉ — conditionné à la résidence fiscale et au paiement éventuel',
  },
  // v423 — Coût de garantie Villejuif, à ne pas confondre avec un actif :
  villejuifCautionCreditLogement: {
    bien: 'villejuif', nature: 'Caution Crédit Logement (garantie du prêt)',
    montantPaye: 4170.05,   // 3 498,03 + 672,02
    // La part restituable en fin de prêt n'est indiquée NULLE PART. Ne rien inscrire
    // à l'actif sans attestation Crédit Logement.
    sens: 'coût d\'acquisition',
  },
  // Créance en sens inverse, elle aussi non branchée :
  vitryAvanceTresorerie: {
    bien: 'vitry', nature: 'Avance de trésorerie détenue par le syndicat, restituable à la vente',
    montant: 142.00, sens: 'actif',
  },
  // NE PAS traiter en actif : le fonds travaux ALUR reste acquis au syndicat en cas de vente
  // (art. 14-2 loi 1965, confirmé par la résolution 21 de l'AG Vitry du 13/03/2026).
  // Rueil : ~640,94 € fin 2024. C'est un argument de négociation, pas une créance.
  litiges: [
    { bien: 'vitry', partiesAdverses: 'Nexity (vendeur) et Fermatic',
      objet: 'Inexécution de l\'obligation de livraison conforme et garantie de parfait achèvement ; défaut de pré-équipement IRVE',
      source: 'Résolutions 16 et 27, convocation AG du 13/03/2026',
      effet: 'Frais de procédure imputés aux charges communes, non chiffrés et non provisionnés',
      statut: 'Ouvert — le PV de cette AG ne figure pas au dossier' },
    { bien: 'rueil', partiesAdverses: 'Foncia Seine Ouest',
      objet: 'Manquement du syndic ayant empêché la demande d\'éco-PTZ ; demande d\'annulation des pénalités (629,38 €) et de dédommagement',
      source: 'Déclaration de litige à la protection juridique du 18/07/2025',
      effet: 'Créance conditionnelle, non chiffrable — ne rien inscrire à l\'actif',
      statut: 'Ouvert' },
  ],
};

// ════════════════════════════════════════════════════════════════════════════════════════
// VILLEJUIF — FAITS SOURCÉS (v543)
// Hiérarchie des sources : acte authentique > tableaux d'amortissement LCL > décompte notarial
// > mails du promoteur > Notion (miroir, parfois ancien) > estimations. Chaque montant dit d'où
// il vient. `null` signifie « pièce non retrouvée » : jamais remplacé par une estimation muette.
// ════════════════════════════════════════════════════════════════════════════════════════
export const VILLEJUIF_ACTE = {
  verifieLe: '2026-09-14',
  acte: { date: '2026-06-05', objet: 'Acte authentique de vente en l\'état futur d\'achèvement — SCCV Villejuif 167 Aragon' },
  prix: { ttc: 336330, ht: 280275, tva: 56055, tauxTVA: 0.20, pages: '8-9' },
  // « Charge augmentative du prix » : quote-part EDD / règlement de copropriété / diagnostics.
  chargeAugmentative: { montant: 520, pages: '8, 9, 13' },
  appelsPayes: { montant: 114352.20, pct: 0.34, dontDepotReservation: 3363, page: 9 },
  echeancier: {
    page: 10,
    tranches: [
      { label: 'Réservation', pct: 0.05, montant: 16816.50 }, { label: 'Signature de l\'acte', pct: 0.29, montant: 97535.70 },
      { label: 'Fondations', pct: 0.01, montant: 3363.30 }, { label: 'Plancher bas RDC', pct: 0.15, montant: 50449.50 },
      { label: 'Plancher bas 1er', pct: 0.15, montant: 50449.50 }, { label: 'Hors d\'eau', pct: 0.05, montant: 16816.50 },
      { label: 'Plâtres', pct: 0.15, montant: 50449.50 }, { label: 'Peinture', pct: 0.09, montant: 30269.70 },
      { label: 'Achèvement', pct: 0.01, montant: 3363.30 }, { label: 'Livraison', pct: 0.05, montant: 16816.50 },
    ],
  },
  pretsLCL: { total: 318469.95, page: 12 },
  deblocageActe: { p1: 64369.15, p2: 31800, total: 96169.15,
    source: 'Tableaux LCL édités le 03/07/2026 (ligne de déblocage du 05/06/2026 ; P2 tiré en totalité)' },
  // Total restant dû P1 + P2, intérêts différés compris, à chaque échéance. Valable tant qu'aucun
  // nouveau tirage n'a eu lieu : un appel de fonds réglé par LCL rend ces lignes caduques.
  crdTableau: {
    edite: '2026-07-03',
    source: 'Tableaux d\'amortissement LCL (P1 + P2, total restant dû)',
    points: {
      '2026-06-05': 96169.15,
      '2026-07-05': 96366.00,
      '2026-08-05': 96568.62,
      '2026-09-05': 96771.24,
      '2026-10-05': 96968.09,
      '2026-11-05': 97170.71,
      '2026-12-05': 97367.56,
      '2027-01-05': 97570.18,
      '2027-02-05': 97772.80,
      '2027-03-05': 97958.12,
      '2027-04-05': 98160.74,
      '2027-05-05': 98357.59,
      '2027-06-05': 98560.21,
      '2027-07-05': 98757.06,
      '2027-08-05': 98966.24,
      '2027-09-05': 99175.42,
      '2027-10-05': 99378.63,
      '2027-11-05': 99587.81,
      '2027-12-05': 99791.02,
      '2028-01-05': 100000.20,
      '2028-02-05': 100209.38,
      '2028-03-05': 100406.61,
      '2028-04-05': 100615.79,
      '2028-05-05': 100819.00,
      '2028-06-05': 101028.18,
      '2028-07-05': 101231.39,
      '2028-08-05': 101446.86,
      '2028-09-05': 101662.33,
      '2028-10-05': 101871.63,
      '2028-11-05': 101613.55,
      '2028-12-05': 101355.45,
      '2029-01-05': 101097.27,
      '2029-02-05': 100839.02,
    },
  },
  appelEnCours: { label: 'Achèvement des fondations', pct: 0.01, montant: 3363.30, emisLe: '2026-08-03',
    relanceLe: '2026-09-10', statut: 'non réglé à la date de la relance', source: 'Mails du promoteur du 03/08 et du 10/09/2026' },
  // Décompte financier du notaire, 27/05/2026 : « frais d'achat (sauf à parfaire ou à diminuer) ».
  // C'est une PROVISION : le solde de compte définitif n'a pas été retrouvé.
  decompteNotarial: { date: '2026-05-27', provisionFraisAchat: 6950, quotePart: 520, acompteDeduit: 3363,
    versementSignature: 118459.20, definitif: false },
  droitsCompris: { taxePubliciteFonciere: 2008, contributionSecuriteImmobiliere: 337, page: 14 },  // inclus dans la provision
  fraisAcquisitionReels: null,   // solde de compte définitif du notaire : non retrouvé
  fraisFinancement: {
    dossier:    { montant: 1200,    documente: false, source: 'Chiffre antérieur non rattaché à une pièce (proposition LCL du 11/07/2025 : 1 500)' },
    garantieP1: { montant: 3498.03, documente: 'proposition', source: 'Proposition commerciale LCL du 11/07/2025' },
    garantieP2: { montant: 672.02,  documente: 'proposition', source: 'Proposition commerciale LCL du 11/07/2025' },
  },
  apport: {
    nominalContractuel: 17860.05,   // prix − total des prêts = 336 330 − 318 469,95
    // Le résiduel réel (appels payés − déblocage) vaut 18 183,05 : 323 € de plus. Aucune pièce
    // consultée (acte, tableaux, décompte, proposition LCL) ne l'explique. L'« appel de fonds à la
    // banque » joint au mail du notaire du 27/05/2026 est la pièce la plus susceptible de le faire.
    ecartNonReconcilie: 323,
  },
  livraison: {
    contractuelle: '2028-06-30', libelle: '2e trimestre 2028, au plus tard le 30 juin 2028', page: 8,
    reservation: { date: '2028-03-31', source: 'Contrat de réservation du 20/06/2025, §1.4 (1er trimestre 2028)' },
    scenarioRetard: { date: '2028-09-30', statut: 'non vérifié',
      note: 'Aucune source primaire (acte, contrat, mails du promoteur). Le mail du 06/01/2026 visait au contraire une acquisition du terrain « sans impact sur la livraison ».' },
    achevementReel: null,
  },
  prets: {
    source: 'Tableaux d\'amortissement LCL édités le 03/07/2026 — échéances recalculées à chaque tirage',
    offreAcceptee: '2025-09-17',
    p1: { origine: '2026-06-05', premiereEcheance: '2026-07-05', premieresEcheancesInterets: '2028-11-05',
          premierAmortissement: '2029-02-05', echeanceSurTire: 345.70, echeancePleinTirage: 1572.79, derniereEcheance: '2053-01-05' },
    p2: { origine: '2025-09-18', premiereEcheance: '2025-11-05', premieresEcheancesInterets: '2028-11-05',
          premierAmortissement: '2028-11-05', echeanceSurTire: 124.25, echeanceOffre: 124.99, derniereEcheance: '2053-01-05' },
    assurance: { mensuelle: 51.29, debut: 'avant tout tirage (constaté sur relevés, v442)' },
  },
  sadev: {
    pages: '17-18',
    icc: {
      serie: 'INSEE 000008630 — indice du coût de la construction',
      base: { trimestre: '2025-T4', valeur: 2058, publieJO: '2026-03-26' },   // dernier connu le 05/06/2026
      publies: [
        { trimestre: '2025-T4', valeur: 2058, publieJO: '2026-03-26' },
        { trimestre: '2026-T1', valeur: 2084, publieJO: '2026-06-28' },
      ],
      releveLe: '2026-09-14',
      scenarioAnnuel: 0.02,   // SCÉNARIO pour les indices futurs — pas une donnée
    },
    travauxAcquereur: null,   // travaux de l'acquéreur hors prix : aucun montant sans pièce
  },
};

// ════════════════════════════════════════════════════════════
// REGROUPEMENTS ET DIVISIONS DES TITRES DÉTENUS (v561)
// ════════════════════════════════════════════════════════════
// Une division ou un regroupement change le NOMBRE de parts et leur prix, pas la valeur. Yahoo
// réajuste alors TOUT l'historique du titre dans les nouvelles unités ; le store d'historique du
// site, lui, ne fait qu'ajouter des clôtures : sans correction, il garde l'ancien historique dans
// les anciennes unités et le colle au nouveau — d'où un saut fictif du facteur dans les graphes.
//   facteur   parts d'APRÈS par part d'AVANT (1/3 pour un regroupement 1:3, 4 pour une division 4:1)
//   date      première séance dans les nouvelles unités
//   temoin    une clôture d'AVANT, en anciennes unités : sert à reconnaître une série restée
//             entièrement dans les anciennes unités (aucune clôture postérieure pour voir le saut)
// Pour chaque événement : la position (parts, prix, prix de revient, références) passe dans les
// nouvelles unités, les trades antérieurs gardent leurs quantités exécutées avec splitFactor =
// facteur, et une période de SOLDES_RETROACTIFS corrige les snapshots écrits entre-temps.
export const REGROUPEMENTS_TITRES = [
  { ticker: 'ETHA', date: '2026-10-06', facteur: 1 / 3, nature: 'regroupement 1:3',
    temoin: { date: '2026-10-05', cours: 20.43 },
    source: 'Yahoo Finance, événement de split « 1:3 » du 06/10/2026 ; clôture du 05/10 à 61,29 USD en unités ajustées' },
];

// ════════════════════════════════════════════════════════════
// HISTORIQUE AU MODÈLE ACTUEL — méthodes changées en cours de route (v566)
// ════════════════════════════════════════════════════════════
// Vitry et Rueil : valeur, CRD et équité nette (après frais de sortie) recalculés jour par jour par le
// moteur ACTUEL (scripts/recalculer_immo_historique.mjs, horloge figée à 00:30 UTC). Les snapshots
// d'avant le 27/08 (Vitry) et le 08/08 (Rueil) portaient d'anciennes méthodes de frais de sortie.
// Format : { jour: { vitry: [valeur, crd, équitéNette], rueil: [...] } }. À régénérer si la méthode change.
export const IMMO_RECALCULE = {
  '2026-07-18': {"vitry":[280000,265181,9249],"rueil":[256500,191747,59608]},
  '2026-07-19': {"vitry":[280000,265153,9277],"rueil":[256500,191722,59633]},
  '2026-07-20': {"vitry":[280000,265126,9304],"rueil":[256500,191697,59658]},
  '2026-07-21': {"vitry":[280000,265099,9331],"rueil":[256500,191672,59683]},
  '2026-07-22': {"vitry":[280000,265071,9359],"rueil":[256500,191647,59708]},
  '2026-07-23': {"vitry":[280000,265044,9386],"rueil":[256500,191622,59733]},
  '2026-07-24': {"vitry":[280000,265016,9414],"rueil":[256500,191597,59758]},
  '2026-07-25': {"vitry":[280000,264989,9441],"rueil":[256500,191572,59784]},
  '2026-07-26': {"vitry":[280000,264962,9468],"rueil":[256500,191546,59810]},
  '2026-07-27': {"vitry":[280000,264934,9496],"rueil":[256500,191521,59835]},
  '2026-07-28': {"vitry":[280000,264907,9523],"rueil":[256500,191496,59860]},
  '2026-07-29': {"vitry":[280000,264879,9551],"rueil":[256500,191471,59885]},
  '2026-07-30': {"vitry":[280000,264852,9578],"rueil":[256500,191446,59910]},
  '2026-07-31': {"vitry":[280000,264825,9605],"rueil":[256500,191421,59935]},
  '2026-08-01': {"vitry":[280000,264797,9641],"rueil":[256500,191396,59848]},
  '2026-08-02': {"vitry":[280000,264770,9668],"rueil":[256500,191371,59873]},
  '2026-08-03': {"vitry":[280000,264742,9696],"rueil":[256500,191346,59898]},
  '2026-08-04': {"vitry":[280000,264715,9723],"rueil":[256500,191321,59923]},
  '2026-08-05': {"vitry":[280000,264687,9751],"rueil":[256500,191296,59948]},
  '2026-08-06': {"vitry":[280000,264660,9778],"rueil":[256500,191270,59974]},
  '2026-08-07': {"vitry":[280000,264633,9805],"rueil":[256500,191245,60000]},
  '2026-08-08': {"vitry":[280000,264605,9833],"rueil":[256500,191220,60025]},
  '2026-08-09': {"vitry":[280000,264578,9860],"rueil":[256500,191195,60050]},
  '2026-08-10': {"vitry":[280000,264550,9888],"rueil":[256500,191170,60075]},
  '2026-08-11': {"vitry":[280000,264523,9915],"rueil":[256500,191145,60100]},
  '2026-08-12': {"vitry":[280000,264495,9943],"rueil":[256500,191120,60125]},
  '2026-08-13': {"vitry":[280000,264468,9970],"rueil":[256500,191095,60150]},
  '2026-08-14': {"vitry":[280000,264441,9997],"rueil":[256500,191070,60176]},
  '2026-08-15': {"vitry":[280000,264413,10025],"rueil":[256500,191045,60201]},
  '2026-08-16': {"vitry":[280000,264386,10052],"rueil":[256500,191019,60227]},
  '2026-08-17': {"vitry":[280000,264358,10080],"rueil":[256500,190994,60252]},
  '2026-08-18': {"vitry":[280000,264331,10107],"rueil":[256500,190969,60277]},
  '2026-08-19': {"vitry":[280000,264303,10135],"rueil":[256500,190944,60302]},
  '2026-08-20': {"vitry":[280000,264276,10162],"rueil":[256500,190919,60327]},
  '2026-08-21': {"vitry":[280000,264249,10189],"rueil":[256500,190894,60353]},
  '2026-08-22': {"vitry":[280000,264221,10217],"rueil":[256500,190869,60378]},
  '2026-08-23': {"vitry":[280000,264194,10244],"rueil":[256500,190844,60403]},
  '2026-08-24': {"vitry":[280000,264166,10272],"rueil":[256500,190819,60428]},
  '2026-08-25': {"vitry":[280000,264139,10299],"rueil":[256500,190794,60453]},
  '2026-08-26': {"vitry":[280000,264111,10327],"rueil":[256500,190768,60479]},
  '2026-08-27': {"vitry":[280000,264084,10354],"rueil":[256500,190743,60505]},
  '2026-08-28': {"vitry":[280000,264057,10381],"rueil":[256500,190718,60530]},
  '2026-08-29': {"vitry":[280000,264029,10409],"rueil":[256500,190693,60555]},
  '2026-08-30': {"vitry":[280000,264002,10436],"rueil":[256500,190668,60580]},
  '2026-08-31': {"vitry":[280000,263974,10464],"rueil":[256500,190643,60605]},
  '2026-09-01': {"vitry":[280000,263947,10498],"rueil":[256714,190618,60658]},
  '2026-09-02': {"vitry":[280000,263918,10527],"rueil":[256714,190592,60684]},
  '2026-09-03': {"vitry":[280000,263890,10555],"rueil":[256714,190566,60711]},
  '2026-09-04': {"vitry":[280000,263862,10583],"rueil":[256714,190540,60737]},
  '2026-09-05': {"vitry":[280000,263833,10612],"rueil":[256714,190514,60763]},
  '2026-09-06': {"vitry":[280000,263805,10640],"rueil":[256714,190488,60789]},
  '2026-09-07': {"vitry":[280000,263776,10669],"rueil":[256714,190462,60815]},
  '2026-09-08': {"vitry":[280000,263748,10697],"rueil":[256714,190436,60841]},
  '2026-09-09': {"vitry":[280000,263720,10725],"rueil":[256714,190410,60868]},
  '2026-09-10': {"vitry":[280000,263691,10754],"rueil":[256714,190384,60894]},
  '2026-09-11': {"vitry":[280000,263663,10782],"rueil":[256714,190358,60920]},
  '2026-09-12': {"vitry":[280000,263634,10811],"rueil":[256714,190332,60946]},
  '2026-09-13': {"vitry":[280000,263606,10839],"rueil":[256714,190306,60972]},
  '2026-09-14': {"vitry":[280000,263578,10867],"rueil":[256714,190280,60998]},
  '2026-09-15': {"vitry":[280000,263549,10896],"rueil":[256714,190254,61024]},
  '2026-09-16': {"vitry":[280000,263521,10924],"rueil":[256714,190228,61051]},
  '2026-09-17': {"vitry":[280000,263492,10953],"rueil":[256714,190202,61077]},
  '2026-09-18': {"vitry":[280000,263464,10981],"rueil":[256714,190176,61103]},
  '2026-09-19': {"vitry":[280000,263436,11009],"rueil":[256714,190150,61129]},
  '2026-09-20': {"vitry":[280000,263407,11038],"rueil":[256714,190124,61155]},
  '2026-09-21': {"vitry":[280000,263379,11066],"rueil":[256714,190098,61181]},
  '2026-09-22': {"vitry":[280000,263351,11094],"rueil":[256714,190072,61208]},
  '2026-09-23': {"vitry":[280000,263322,11123],"rueil":[256714,190047,61233]},
  '2026-09-24': {"vitry":[280000,263294,11151],"rueil":[256714,190021,61259]},
  '2026-09-25': {"vitry":[280000,263265,11180],"rueil":[256714,189995,61285]},
  '2026-09-26': {"vitry":[280000,263237,11208],"rueil":[256714,189969,61311]},
  '2026-09-27': {"vitry":[280000,263209,11236],"rueil":[256714,189943,61337]},
  '2026-09-28': {"vitry":[280000,263180,11265],"rueil":[256714,189917,61363]},
  '2026-09-29': {"vitry":[280000,263152,11293],"rueil":[256714,189891,61390]},
  '2026-09-30': {"vitry":[280000,263123,11322],"rueil":[256714,189865,61416]},
  '2026-10-01': {"vitry":[280000,263095,11358],"rueil":[256928,189839,61470]},
  '2026-10-02': {"vitry":[280000,263067,11386],"rueil":[256928,189814,61495]},
  '2026-10-03': {"vitry":[280000,263040,11413],"rueil":[256928,189788,61521]},
  '2026-10-04': {"vitry":[280000,263012,11441],"rueil":[256928,189763,61546]},
  '2026-10-05': {"vitry":[280000,262985,11468],"rueil":[256928,189738,61572]},
  '2026-10-06': {"vitry":[280000,262957,11496],"rueil":[256928,189713,61597]},
  '2026-10-07': {"vitry":[280000,262930,11523],"rueil":[256928,189688,61622]},
  '2026-10-08': {"vitry":[280000,262902,11551],"rueil":[256928,189663,61647]},
  '2026-10-09': {"vitry":[280000,262875,11578],"rueil":[256928,189638,61672]},
  '2026-10-10': {"vitry":[280000,262847,11606],"rueil":[256928,189612,61698]},
};

// Facturation (net Augustin − Benoit) : la position publiée par le site de facturation, en MAD, datée
// de sa première apparition. Relevée sur les snapshots écrits avec la vraie source (pont localStorage,
// puis contrat 2048). Le cron et les navigateurs sans ce pont écrivaient la valeur figée de data.js
// (≈ −15 300 MAD), et le cron « indisponible » = 0 depuis le 15/09.
// Créances SAP & Tax : dans les snapshots déjà écrits, chaque facture datée (`emiseLe`) compte de son
// émission à son encaissement. Au-delà de cette date, le modèle du jour (encaissement réputé à
// échéance + 10 j, v549) s'applique tel quel : la restatement ne le contredit pas.
export const FACTURES_RESTATEES_JUSQUAU = '2026-12-13';  // v623 — étendu au 13/12 : INVSNT010 encaissée le 07/12 sort des snapshots suivants.  // v589 — étendu : plus d'encaissement présumé, les paiements constatés font foi

// v584 — accruals : chaque jour travaillé compte à sa date dans les snapshots écrits avant la saisie
// (`enregistreeLe`). Ce registre survit à la facture qui remplacera l'accrual dans les créances.
export const ACCRUALS_HISTORIQUE = [
  { id: 'ACCSNT10', remplaceePar: 'INVSNT010', tarifJour: 910, enregistreeLe: '2026-11-01T11:16:59Z',
    jours: ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-19', '2026-10-20', '2026-10-22', '2026-10-23', '2026-10-26', '2026-10-28', '2026-10-29', '2026-10-30'] },
];

export const FACTURATION_HISTORIQUE = [
  { depuis: '2026-07-12T00:00:00Z', mad: 108900, source: 'pont localStorage du 12/07 puis du 21/07 (108 870 à 108 960 MAD selon le change)' },
  { depuis: '2026-08-09T17:12:11Z', mad: -113160, source: 'pont localStorage du 09/08 17:12, confirmé le 09/08 18:42 et le 10/08' },
  { depuis: '2026-08-27T23:18:06Z', mad: 1150, source: 'pont localStorage du 27/08 23:18, confirmé jusqu\'au 05/09 18:31' },
  { depuis: '2026-09-05T21:27:57Z', mad: -8566, source: 'pont localStorage du 05/09 21:27 ; contrat 2048 au 04/09' },
  { depuis: '2026-09-15T00:00:00Z', mad: -5871, source: 'contrat 2048, données au 15/09/2026' },
  // v578 — du 10 au 31/10, le contrat publié (données au 10/10, −167 295 MAD) ignorait les virements
  // du 10/10 (tenus « en cours ») et ce qui a suivi. `surContrat` : ces positions corrigent AUSSI les
  // lignes qui ont lu le contrat. Bornes à 18 h à Dubaï, comme les relevés.
  { depuis: '2026-10-10T14:00:00Z', mad: -87295, surContrat: true, source: 'contrat 2048 au 10/10 (−167 295) + 80 000 MAD virés à Augustin le 10/10 (valeur 12/10), imputés le 31/10' },
  { depuis: '2026-10-22T14:00:00Z', mad: -218110, surContrat: true, source: 'INVRTL020 encaissée le 22/10 : part d\'Augustin 130 815 MAD (12 750 € × 10,26)' },
  { depuis: '2026-10-29T14:00:00Z', mad: -168110, surContrat: true, source: '50 000 MAD virés à Augustin le 29/10 ; contrat 2048 republié le 31/10 (données au 29/10)' },
  // v620 — November rebuilt from the 2048 contract history (git: 29/10 −168 110, 25/11 −280 847,
  // 30/11 −80 847) and the bank dates of the relevés (Attijari, CIH, iBanq). A `surContrat` line
  // no longer overrides a contract dated after it (restaterFacturation).
  { depuis: '2026-11-03T14:00:00Z', mad: -118110, surContrat: true, source: '50 000 MAD virés à Augustin le 03/11 (Attijari, motif « Remboursement »)' },
  { depuis: '2026-11-05T14:00:00Z', mad: -380847, surContrat: true, source: 'INVRTL021 (14 450 €) et INVBVL002 (13 000 €) encaissées sur iBanq le 05/11 : part d\'Augustin 148 257 MAD (14 450 € × 10,26), part de Bob 114 480 MAD' },
  { depuis: '2026-11-25T14:00:00Z', mad: -280847, surContrat: true, source: '100 000 MAD virés à Augustin, débités d\'Attijari le 25/11 ; contrat 2048 au 25/11 (−280 847)' },
  { depuis: '2026-11-29T14:00:00Z', mad: -130847, surContrat: true, source: 'dispatchs Bob du 29/11 : 100 000 MAD depuis Attijari, 50 000 depuis CIH (motif confirmé par Amine)' },
  { depuis: '2026-11-30T14:00:00Z', mad: -80847, surContrat: true, source: 'dispatch Bob du 30/11 (50 000 MAD, Attijari) ; contrat 2048 au 30/11 (v7.41, −80 847)' },
];

// ════════════════════════════════════════════════════════════
// RELEVÉS QUOTIDIENS — le solde réel de chaque jour, lu sur les relevés bancaires (v563)
// ════════════════════════════════════════════════════════════
// Les snapshots ont été écrits avec le solde que data.js portait ce jour-là, souvent vieux de
// plusieurs semaines. Les relevés donnent le vrai solde de fin de journée : à la LECTURE, chaque
// snapshot reçoit le solde de son instant de capture (heure de Dubaï : capture après 18 h → solde
// de fin de ce jour-là ; avant → solde de la veille). Le brut reste intact en base.
//   soldes   solde de fin de journée, valable jusqu'à la date suivante (seules les dates où il change)
//   du, au   période couverte par la pièce (au-delà, aucune correction)
// Une période de SOLDES_RETROACTIFS sur le même compte s'applique APRÈS et l'emporte.
export const RELEVES_QUOTIDIENS = {
  mashreq: { devise: 'AED', proprietaire: 'A', du: '2026-07-10', au: '2026-12-13',
    source: 'Relevés Mashreq courant ••9133 + épargne ••7138 (Excel, téléchargés le 09/10/2026), somme des deux comptes ; après le 09/10 : activité des deux comptes lue en ligne le 01/11/2026 (20 881 Aani le 10/10, −40,95 carte le 21/10, le 31/10 : −30 000 vers IBKR, +2 667,75 d\'intérêts, −26 carte en cours) ; v616 : courant lu en ligne le 30/11 (fin de journée par date d\'opération), épargne inchangée 497 773,10 ; v623 : + 21 800 (05/12) et + 10 000 (06/12) reçus de Wio (e-mails Wio), autres mouvements de décembre non lus',
    soldes: { '2026-07-10': 526021.92, '2026-07-11': 493838.71, '2026-07-21': 493797.76, '2026-07-24': 513797.76, '2026-07-27': 514214.42, '2026-07-31': 501896.09, '2026-08-17': 495896.09, '2026-08-21': 535635.14, '2026-08-24': 505333.14, '2026-08-25': 502706.14, '2026-08-29': 503122.84, '2026-08-31': 505791.43, '2026-09-04': 505735.12, '2026-09-19': 498734.07, '2026-09-21': 498693.12, '2026-09-30': 502289.52, '2026-10-05': 496262.52, '2026-10-09': 546262.52, '2026-10-10': 525381.52, '2026-10-21': 525340.57, '2026-10-31': 497982.32 , '2026-11-03': 497832.32, '2026-11-06': 497932.32, '2026-11-09': 497832.32, '2026-11-21': 497791.37, '2026-11-24': 503433.37, '2026-11-26': 505243.37, '2026-11-30': 503681.37, '2026-12-05': 525481.37, '2026-12-06': 535481.37 } },
  wio_savings: { devise: 'AED', proprietaire: 'A', du: '2026-07-10', au: '2026-12-13',
    source: 'Relevé annuel Wio (CSV, 07/10/2025 → 07/10/2026) : espaces d\'épargne hors espaces roses de Nezha ; 09/10 = lecture de l\'app (inchangé) ; v620 : e-mails Wio du 20/10 au 30/11 (Family, Fixed Saving Space, espace de 50 000 ouvert le 20/10), principal seul, intérêts versés au courant ; 07/11 et 30/11 = captures de l\'app ; v623 : retraits du Family des 05, 06 et 08/12 (e-mails Wio), 13/12 = capture de l\'app (114 000)',
    soldes: { '2026-07-10': 299000, '2026-07-11': 289000, '2026-07-14': 389000, '2026-07-24': 370000, '2026-08-09': 363000, '2026-08-12': 413000, '2026-08-17': 405000, '2026-08-25': 455000, '2026-08-26': 412000, '2026-09-19': 498000, '2026-10-03': 558140, '2026-10-04': 523140, '2026-10-07': 453140, '2026-10-20': 503140, '2026-11-03': 501140, '2026-11-04': 500840, '2026-11-06': 335000, '2026-11-07': 315000, '2026-11-08': 312000, '2026-11-09': 310900, '2026-11-12': 308900, '2026-11-26': 300000, '2026-11-29': 270000, '2026-11-30': 260000, '2026-12-05': 135000, '2026-12-06': 125000, '2026-12-08': 114000 } },
  wio_current: { devise: 'AED', proprietaire: 'A', du: '2026-07-10', au: '2026-12-13',
    source: 'Relevé annuel Wio (CSV) : compte courant AED d\'Amine ; 09/10 = lecture de l\'app (inchangé) ; v620 : à partir du 06/11, total de l\'app (AED + EUR + USD + compte Family) reconstitué depuis la capture du 07/11 (5 470,54) avec les e-mails Wio (retraits d\'épargne, remboursements de carte, virements, 30 000 AED revenus d\'IBKR le 13/11 (confirmé par Amine), 10 125,25 retirés de l\'espace de Nezha le 22/11 ; euros au taux de 4,00), 30/11 = capture (7 426,90, écart de −3 290 AED non détaillé imputé ce jour-là). Du 10/10 au 05/11 : inchangé (54,45), sous-comptes non suivis ; v625 : décembre reconstitué compte par compte depuis la capture du 30/11 (AED 1 113,28 + USD 95,36 + Family 251,05 ; EUR 1 519,69), euros au taux de référence 3,9945 (30/11 compris), avec les e-mails Wio et le relevé Wio du 12/06 au 12/12 (exporté filtré sur les seules opérations par carte : soldes de clôture et soldes du compte EUR) : 02/12 : +1 300 d\'intérêts à l\'échéance de l\'espace Family (260 000 × 6 % × 30/360, base 360 vérifiée sur les retraits des 05, 06 et 08/12) ; 04/12 : +11 475 € de Bairok ; 05/12 : retraits d\'épargne 125 062,50 − carte 105 102,48 − 21 800 vers Amine ; 06/12 : +10 006,67 − 10 000, carte −50,90 € ; 07/12 : +555,22 d\'intérêts à l\'échéance de l\'espace de Nezha (111 043 × 6 % × 30/360), carte −54,99 € ; 08/12 : +11 011 − 10 600 (Milos By Karma Escrow, paiement de sous-facturation confirmé par Amine le 13/12 : à porter au contrat 2048) − 1 883,54 (carte) ; 09/12 : +16 285 € − 25 000 € − 15,75 € de frais ; 10/12 : carte −40,90 € ; 11/12 : carte −17,49 €, +18 675 € − 20 000 € − 15,75 € de frais (EUR = 2 758,91, solde de clôture du relevé au centime) ; 12/12 : relevé (AED 1 200 + USD 26 + Family 586,44), écart de +1 873,74 AED non détaillé (virements absents du relevé filtré) ; 13/12 = capture de l\'app (EUR 2 742,91 : −16 € depuis la clôture)',
    soldes: { '2026-07-10': 0, '2026-07-11': 18.33, '2026-07-24': 94.33, '2026-07-30': 439.33, '2026-08-01': 613.1, '2026-08-08': 0, '2026-08-09': 287.55, '2026-08-13': 787.55, '2026-08-17': 311.55, '2026-08-21': 50311.55, '2026-08-25': 311.55, '2026-08-29': 581.55, '2026-08-31': 11900.68, '2026-09-01': 11932.37, '2026-09-08': 0, '2026-09-12': 500, '2026-09-19': 57500, '2026-09-24': 57750, '2026-09-28': 58020, '2026-10-01': 58122.17, '2026-10-03': 0.84, '2026-10-04': 6.67, '2026-10-07': 54.45, '2026-11-06': 5512.70, '2026-11-07': 4970.54, '2026-11-08': 279.54, '2026-11-09': 380.82, '2026-11-12': 2324.15, '2026-11-13': 30824.15, '2026-11-17': 31250.65, '2026-11-18': 31200.65, '2026-11-22': 41325.90, '2026-11-24': 11345.90, '2026-11-26': 10581.50, '2026-11-29': 10716.50, '2026-11-30': 7530.09, '2026-12-01': 7529.09, '2026-12-02': 8829.09, '2026-12-04': 54665.98, '2026-12-05': 52826.00, '2026-12-06': 52629.35, '2026-12-07': 52964.91, '2026-12-08': 51492.37, '2026-12-09': 16617.39, '2026-12-10': 16454.02, '2026-12-11': 11028.53, '2026-12-12': 12902.27, '2026-12-13': 12838.35 } },
  // v581 — 30 000 AED débités de Mashreq le 31/10 et lus chez IBKR le 01/11 : même date des deux côtés.
  // v613 — retirés vers Wio le 12/11 (e-mail IBKR « Withdrawal Activity »), reçus sur Wio le 13/11.
  ibkr_cash_aed: { devise: 'AED', proprietaire: 'A', du: '2026-10-31', au: '2026-12-13',
    source: 'Relevé Mashreq du 31/10 + connecteur IBKR du 01/11/2026 (30 000 AED) ; retrait vers Wio du 12/11/2026, reçu sur Wio le 13/11 (e-mail Wio ; provenance IBKR confirmée par Amine le 30/11) : compté chez IBKR pendant le transit (v620)',
    soldes: { '2026-10-31': 30000, '2026-11-13': 0 } },
  // v620 — EUR and USD cash at IBKR from 11/11 (connector of 11/11) to 30/11, rebuilt from the deposits,
  // withdrawals and trades of data.js: the snapshots of 12-24/11 were written with the 11/11 cash.
  ibkr_cash_eur: { devise: 'EUR', proprietaire: 'A', du: '2026-11-11', au: '2026-12-13',
    source: 'Connecteur IBKR du 11/11 (2 141,89) puis : +25 000 le 12/11, EUR→USD −24 246,97 −1,81 le 18/11, retrait −2 885,23 le 19/11, 500 ANAU −10 027,51 le 20/11, +20 000 le 24/11 (= 9 980,37, connecteur du 24/11), 500 ANAU −10 761,88 le 30/11 (= −781,51, connecteur du 30/11) ; v623 : intérêts de novembre +1,76 (03/12), acompte MC +165 (04/12), 50 VWCE −8 352,17 (07/12), +25 000 (09/12), +20 000 − 16 170,08 (100 VWCE) − 19 863 (EUR→USD) (11/12), +2 500 (12/12) = 2 500 (connecteur du 13/12)',
    soldes: { '2026-11-11': 2141.89, '2026-11-12': 27141.89, '2026-11-18': 2893.11, '2026-11-19': 7.88, '2026-11-20': -10019.63, '2026-11-24': 9980.37, '2026-11-30': -781.51, '2026-12-03': -779.75, '2026-12-04': -614.75, '2026-12-07': -8966.92, '2026-12-09': 16033.08, '2026-12-11': 0, '2026-12-12': 2500 } },
  ibkr_cash_usd: { devise: 'USD', proprietaire: 'A', du: '2026-11-11', au: '2026-12-13',
    source: 'Connecteur IBKR du 11/11 (−8 511,67) ; le 18/11 : +26 612,99 (EUR→USD) − 18 101,57 (120 NVDA) = −0,25, affiché 0 par IBKR (connecteur du 24/11) ; v623 : intérêts −25,17 et 400 IBIT −11 574 (03/12), 50 NVDA −6 529,50 (07/12), 50 NVDA −6 303,25 (10/12), EUR→USD +21 491,80 − 2 (11/12) = −2 942,12 (connecteur du 13/12)',
    soldes: { '2026-11-11': -8511.67, '2026-11-18': 0, '2026-12-03': -11599.17, '2026-12-07': -18128.67, '2026-12-10': -24431.92, '2026-12-11': -2942.12 } },
  // Avant le 26/08, Nezha n'a aucun espace Wio à son nom dans ce relevé : ses 18 385 AED de juillet
  // vivaient ailleurs (compte personnel non couvert). On ne corrige donc qu'à partir du 26/08.
  // v594 — Crédit Mutuel de Nezha : opérations lues dans l'app le 07/11/2026. En remontant depuis le
  // solde du jour (1 004,19), la chaîne retombe au centime sur les 3 058,85 du 19/09.
  // v616 — Wio Business (Bairok), historique lu sur business.wio.io le 30/11/2026, rapproché au fil
  // jusqu'au solde du jour. Les passages en EUR (11-12/11 et 23-24/11) sont nuls en fin de séquence et
  // ne sont pas portés : ils ne restent qu'une nuit sur le compte. Auparavant, l'historique gardait
  // 2 975,63 AED du 19/09 au 30/11.
  wio_business: { devise: 'AED', proprietaire: 'A', du: '2026-09-19', au: '2026-11-30',
    source: 'Site Wio Business (business.wio.io), liste des opérations lue le 30/11/2026',
    soldes: { '2026-09-19': 2975.63, '2026-09-25': 2876.63, '2026-10-08': 68846.63, '2026-10-09': 18846.63, '2026-10-19': 78306.63, '2026-10-20': 28306.63, '2026-10-25': 28207.63, '2026-11-05': 17707.63, '2026-11-25': 17608.63 } },
  // v620 — EUR in transit on Wio Business: left iBanq on 11/11 and 23/11, sent on to Amine (then IBKR)
  // the next day. The AED series above ends each day with a nil EUR balance, so the night in between
  // showed the money nowhere (12/11 and 24/11 dips of the NW curve).
  wio_business_eur: { devise: 'EUR', proprietaire: 'A', du: '2026-11-11', au: '2026-12-13',
    source: 'Site Wio Business (business.wio.io) lu le 30/11/2026 : 24 985 € reçus d\'iBanq le 11/11 et 21 505 € le 23/11, repartis vers Amine le 12/11 et le 24/11 ; v623 : 11 490, 16 300 et 18 690 € reçus d\'iBanq les 04, 09 et 11/12 et renvoyés vers Amine le jour même (11 475, 16 285, 18 675 : 15 € de frais par virement)',
    soldes: { '2026-11-11': 24985, '2026-11-12': 0, '2026-11-23': 21505, '2026-11-24': 0 } },
  credit_mutuel: { devise: 'EUR', proprietaire: 'N', du: '2026-09-19', au: '2026-11-07',
    source: 'App Crédit Mutuel (07/11/2026) : frais de tenue 2,25 € (30/09, 31/10), échéance de prêt 987,68 + assurance 33,20 (06/10), échéance 987,62 + 41,66 (06/11)',
    soldes: { '2026-09-19': 3058.85, '2026-09-30': 3056.60, '2026-10-06': 2035.72, '2026-10-31': 2033.47, '2026-11-06': 1004.19 } },
  wio_nezha: { devise: 'AED', proprietaire: 'N', du: '2026-08-26', au: '2026-12-13',
    source: 'Relevé annuel Wio (CSV) : espaces roses « Flouss nezha pas touchi/toucher », puis « Nezha money » ; v620 : e-mails Wio — « Nezha money » soldé le 07/11 (101 084,17) et rouvert en « Nezha money pas touchi » à 121 143 avec les 20 000 donnés par Amine, retraits de 100 et 10 000 le 22/11 ; v623 : inchangé à la capture du 13/12 (espace rouvert le 06/12)',
    soldes: { '2026-08-26': 61000, '2026-09-19': 101000, '2026-11-07': 121143, '2026-11-22': 111043 } },
  // v620 — Wio Credit card (a debt: negative). Statements of 08/10, 08/11 and (v623) 08/12, purchases by
  // transaction date, repayments on their day; the linear estimate of 09-29/11 is gone (December statement).
  wio_credit: { devise: 'AED', proprietaire: 'A', du: '2026-10-07', au: '2026-12-13',
    source: 'Relevés Wio Credit d\'octobre (08/09-08/10), de novembre (08/10-08/11) et de décembre (08/11-08/12, 656 achats, PDF Gmail du 09/12) ; achats par date de transaction, remboursements des 03, 04 et 08/11, 05 et 08/12 ; au 08/12 : créditeur de 69,54 AED, compté 0 ; achats postérieurs au 08/12 non lus',
    soldes: { '2026-10-07': 0, '2026-10-19': -682.09, '2026-10-22': -1047.68, '2026-10-24': -1401.59, '2026-10-25': -1778.99, '2026-10-27': -2164.17, '2026-10-28': -2839.69, '2026-10-29': -2886.94, '2026-10-30': -3143.79, '2026-10-31': -3828.09, '2026-11-01': -3981.79, '2026-11-02': -4583.65, '2026-11-03': -933.81, '2026-11-04': -1097.28, '2026-11-05': -2234.71, '2026-11-06': -7686.54, '2026-11-07': -8559.09, '2026-11-08': -1235.31, '2026-11-09': -2564.21, '2026-11-10': -3077.06, '2026-11-11': -6414.87, '2026-11-12': -7227.79, '2026-11-13': -10221.50, '2026-11-14': -13334.32, '2026-11-15': -18381.51, '2026-11-16': -18383.46, '2026-11-17': -18485.71, '2026-11-18': -19473.40, '2026-11-19': -20520.30, '2026-11-20': -30134.80, '2026-11-21': -32384.32, '2026-11-22': -33869.11, '2026-11-23': -62761.47, '2026-11-24': -76300.58, '2026-11-25': -77620.67, '2026-11-26': -93268.09, '2026-11-27': -94878.54, '2026-11-28': -96897.38, '2026-11-29': -97908.87, '2026-11-30': -100035.71, '2026-12-01': -101456.99, '2026-12-02': -102827.93, '2026-12-03': -103868.74, '2026-12-04': -105128.87, '2026-12-05': -1769.05, '2026-12-06': -1805.05, '2026-12-07': -1814.00, '2026-12-08': 0 } },
  // v578 — Binance, Attijari, CIH, iBanq et le courant Mashreq après le 09/10, relevés le 31/10.
  // Binance : historique des 152 ordres P2P (06/05 → 11/10), frais déduits. En remontant depuis le
  // solde du 31/10 (3 910,33 USDT), la chaîne retombe à 0,01 près sur les 11 003,37 du 09/10 et ne
  // passe jamais sous zéro. Aucun ordre ni dépôt après le 11/10.
  binance: { devise: 'USD', proprietaire: 'A', du: '2026-07-11', au: '2026-11-30',
    source: 'Historique P2P Binance (ordres terminés, frais déduits), relu le 31/10/2026 ; USDT compté au dollar ; v616 : ordres P2P du 24 au 30/11 relus le 30/11 (frais de 58,43 USDT portés au 30/11)',
    soldes: { '2026-07-11': 6444.79, '2026-07-12': 3707.17, '2026-07-20': 309.73, '2026-07-31': 4400.29, '2026-08-16': 5763.05, '2026-08-17': 8490.07, '2026-08-21': 11275.57, '2026-08-22': 1737.65, '2026-08-24': 8481.78, '2026-08-25': 4286.84, '2026-09-19': 2459.5, '2026-10-04': 13600.46, '2026-10-05': 11003.37, '2026-10-10': 5489.07, '2026-10-11': 3910.33 , '2026-11-24': 9942.46, '2026-11-25': 2182.55, '2026-11-26': 2953.81, '2026-11-29': 55.51, '2026-11-30': 2997.00} },
  // Attijari : 5 918,90 au soir du 09/10 (relevé), ventes P2P payées sur Attijari le jour de la vente
  // (97 500 le 10/10, 30 000 le 11/10 ; la banque les date au 12/10, valeur après le week-end, et en
  // crédite 127 400 : 100 MAD non retrouvés), 80 000 vers Azarkan ordonnés le 10/10, 100 000 du prêt
  // de Mehdi versés au guichet le 23/10, 50 000 vers Azarkan le 29/10. Les ≈ 15 183 MAD de petites
  // dépenses du mois, non datées, tombent au 31/10.
  attijari_amine: { devise: 'MAD', proprietaire: 'A', du: '2026-10-09', au: '2026-11-30',
    source: 'Relevé Attijarinet relu le 31/10/2026 + dates des ordres P2P Binance (10 et 11/10) ; v616 : opérations du 03 au 29/11 relues le 30/11',
    soldes: { '2026-10-09': 5918.90, '2026-10-10': 23418.90, '2026-10-11': 53318.90, '2026-10-23': 153318.90, '2026-10-29': 103318.90, '2026-10-31': 88135.70 , '2026-11-03': 38135.70, '2026-11-13': 34911.50, '2026-11-25': 42911.50, '2026-11-26': 47911.50, '2026-11-29': 50093.50, '2026-11-30': 93.50} },
  // v617 — BMCE : 9 000 MAD reçus d'une vente P2P le 29/11 ; avant, compte non suivi (solde inconnu, pas de série inventée).
  bmce: { devise: 'MAD', proprietaire: 'A', du: '2026-11-29', au: '2026-11-30',
    source: 'Vente P2P Binance du 29/11/2026 (9 000 MAD) + déclaration d\'Amine du 30/11',
    soldes: { '2026-11-29': 9000 } },
  cih: { devise: 'MAD', proprietaire: 'A', du: '2026-10-10', au: '2026-11-30',
    source: 'Ordres P2P Binance payés sur CIH (2 500 le 10/10, 1 000 le 11/10) ; solde de départ 29 275,50 (capture du 28/08, confirmé le 19/09) ; v620 : 4 525,50 après le virement de 50 000 MAD du 29/11 (capture de l\'app CIH du 30/11)',
    soldes: { '2026-10-10': 31775.50, '2026-10-11': 32775.50 , '2026-11-01': 32525.50, '2026-11-29': 4525.50} },
  // v616 — novembre reconstitué : crédits des e-mails iBanq (03 et 05/11), sorties lues chez Wio Business
  // (11 et 23/11), puis soldes reportés sur iBanq 2.0 le 24/11 (6,65 € + 52 197,95 AED). La date de la
  // conversion EUR → AED n'est pas lue (ancien portail) : elle est portée au 24/11, date du report.
  ibanq_bairok: { devise: 'EUR', proprietaire: 'A', du: '2026-10-22', au: '2026-12-13',
    source: 'iBanq : INVRTL020 (12 750 €) encaissée le 22/10/2026 sur un solde de 15,55 € ; v616 : e-mails de crédit iBanq, sorties lues sur Wio Business, iBanq 2.0 le 30/11 ; v623 : e-mails IFX de décembre (crédits Bridgevale 01 et 04/12, SAP & Tax 07/12, CLT-UFA 10/12 ; paiements vers Wio Business EUR 04, 09 et 11/12)',
    soldes: { '2026-10-22': 12765.55, '2026-11-03': 31850.55, '2026-11-05': 59300.55, '2026-11-11': 34315.55, '2026-11-23': 12810.55, '2026-11-24': 6.65, '2026-12-01': 11506.65, '2026-12-04': 4516.65, '2026-12-07': 16334.65, '2026-12-09': 34.65, '2026-12-10': 18734.65, '2026-12-11': 44.65 } },
  ibanq_bairok_aed: { devise: 'AED', proprietaire: 'A', du: '2026-11-24', au: '2026-12-13',
    source: 'iBanq 2.0 (portal.ibanq.com) : « Balance Transfer » du 24/11/2026, lu le 30/11',
    soldes: { '2026-11-24': 52197.95 } },
};

// ════════════════════════════════════════════════════════════
// SNAPSHOTS RECONSTITUÉS — jours que seul du code périmé a écrits (v563)
// ════════════════════════════════════════════════════════════
// Du 04 au 14/09/2026, seul un onglet resté sur la v433 (code et données d'août) a écrit des
// snapshots : environ 50 000 € sous la réalité, et aucune autre ligne pour ces jours-là. Chaque jour
// est reconstitué par scripts/reconstruire_snapshot.mjs avec le moteur et les données EN LIGNE ce
// jour-là (v502 pour le 04/09 — données de la source en clair du 30/08, chiffrées dans git — ; v542
// ensuite), les clôtures de la veille et l'horloge figée à 00:30 UTC. Utilisés seulement pour un
// jour sans aucune ligne valide (selectionnerSnapshots, engine.js).
export const SNAPSHOTS_RECONSTRUITS = {
  '2026-09-04': {"schema":1,"total":{"couple":781545,"amine":585464,"nezha":196081},"views":{"couple":{"stocks":245839,"cash":331422,"immo":115911,"other":88373,"nwRef":781545},"amine":{"stocks":237252,"cash":261313,"immo":10583,"other":76316,"nwRef":585464},"nezha":{"stocks":8587,"cash":70109,"immo":105327,"other":12058,"nwRef":196081}},"cash":{"total":331422,"amine":261313,"nezha":70109,"yieldAvg":4.29,"accounts":{"mashreq":{"eur":117902,"native":503122.84,"ccy":"AED","owner":"A"},"wio_savings":{"eur":96548,"native":412000,"ccy":"AED","owner":"A"},"wio_current":{"eur":4,"native":18,"ccy":"AED","owner":"A"},"wio_business":{"eur":737,"native":3144,"ccy":"AED","owner":"A"},"ibanq_bairok":{"eur":16177,"native":16176.91,"ccy":"EUR","owner":"A"},"wise_bridgevale":{"eur":300,"native":300,"ccy":"EUR","owner":"A"},"revolut_amine":{"eur":833,"native":833,"ccy":"EUR","owner":"A"},"banque_populaire":{"eur":1968,"native":1968,"ccy":"EUR","owner":"A"},"binance":{"eur":3197,"native":3717,"ccy":"USD","owner":"A"},"attijari_amine":{"eur":5420,"native":57101,"ccy":"MAD","owner":"A"},"nabd":{"eur":4964,"native":52304,"ccy":"MAD","owner":"A"},"cih":{"eur":2779,"native":29275.5,"ccy":"MAD","owner":"A"},"ibkr_cash_eur":{"eur":5833,"native":5832.72,"ccy":"EUR","owner":"A"},"ibkr_cash_usd":{"eur":0,"native":0,"ccy":"USD","owner":"A"},"ibkr_cash_aed":{"eur":2652,"native":11319,"ccy":"AED","owner":"A"},"ibkr_cash_jpy":{"eur":-8890,"native":-1609070.36,"ccy":"JPY","owner":"A","debt":true},"espp_cash_amine":{"eur":2000,"native":2000,"ccy":"EUR","owner":"A"},"espp_cash_nezha":{"eur":94,"native":109.56,"ccy":"USD","owner":"N"},"revolut_nezha":{"eur":8215,"native":8215,"ccy":"EUR","owner":"N"},"credit_mutuel":{"eur":5105,"native":5105,"ccy":"EUR","owner":"N"},"livret_a":{"eur":13000,"native":13000,"ccy":"EUR","owner":"N"},"lcl_compte":{"eur":8184,"native":8184,"ccy":"EUR","owner":"N"},"ibkr_nezha":{"eur":16260,"native":16260,"ccy":"EUR","owner":"N"},"attijari_nezha":{"eur":4956,"native":52220,"ccy":"MAD","owner":"N"},"wio_nezha":{"eur":14295,"native":61000,"ccy":"AED","owner":"N"}}},"stocks":{"total":256419,"ibkrNAV":216059,"ibkrCash":-404,"esppAmine":27735,"esppNezha":6643,"sgtmAmine":1944,"sgtmNezha":1944,"unrealizedPL":-871,"realizedPL":60184,"positions":{"IBIT":{"eur":47832,"pl":2385},"AIR.PA":{"eur":39400,"pl":1350},"ETHA":{"eur":17992,"pl":759},"P911.DE":{"eur":17920,"pl":-168},"MC.PA":{"eur":17242,"pl":-1664},"RMS.PA":{"eur":14815,"pl":-5715},"SAP.DE":{"eur":12991,"pl":-370},"BN.PA":{"eur":12720,"pl":-1046},"OR.PA":{"eur":11355,"pl":505},"FGR.PA":{"eur":10925,"pl":-256},"4911.T":{"eur":9458,"pl":3421},"SAN.PA":{"eur":3813,"pl":-72},"ACN.ESPP.A":{"eur":27735,"pl":1636},"ACN.ESPP.N":{"eur":6643,"pl":-2848},"SGTM.A":{"eur":1944},"SGTM.N":{"eur":1944}}},"immo":{"equityNet":115911,"equityGross":126689,"value":677659,"crd":550970,"properties":{"vitry":{"value":280000,"crd":263862,"equityGross":16138,"equityNet":10583,"cf":-182,"loyer":1270},"rueil":{"value":256714,"crd":190540,"equityGross":66174,"equityNet":60737,"cf":126,"loyer":1300},"villejuif":{"value":141159,"crd":96569,"equityGross":44590,"equityNet":44590,"cf":-257,"loyer":1700,"conditional":true,"signed":true,"reservation":0}}},"autres":{"total":88373,"vehicles":55000,"watches":12000,"creancesPro":19125,"creancesPerso":22301,"facturation":-1453,"tva":-16000,"villejuifReservation":0,"cautionRueil":-2600},"creances":{"items":{"invsnt006":{"eur":19125,"expected":19125,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"crep01":{"eur":18982,"expected":18982,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep02":{"eur":5220,"expected":3654,"prob":0.7,"status":"en_cours","type":"perso","owner":"A"},"crep06":{"eur":1898,"expected":1898,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep07":{"eur":4600,"expected":4600,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"cren01":{"eur":3796,"expected":2658,"prob":0.7,"status":"en_cours","type":null,"owner":"N"},"factu01":{"eur":17237,"expected":17237,"prob":1,"status":"en_cours","type":"pro","owner":"A"}},"dettesTotal":44181,"expectedTotal":68154},"kpis":{"liquid":498565,"pctActions":50},"meta":{"fx":{"USD":1.16,"JPY":181.01,"AED":4.27,"MAD":10.54},"stockSource":"live","sgtmSource":null,"facturationSource":"data.js (fallback)","guardsOk":true,"dataLastUpdate":"28/08/2026","appVersion":"reconstruit-v502","reconstruit":{"commit":"c753106","donnees":"source en clair fournie (v495)","cours":"clôtures avant 2026-09-04","sgtm":"2026-09-03"}}},
  '2026-09-07': {"schema":1,"total":{"couple":820863,"amine":624493,"nezha":196370},"views":{"couple":{"stocks":243236,"cash":338544,"immo":116074,"other":123010,"nwRef":820863},"amine":{"stocks":234864,"cash":268003,"immo":10669,"other":110957,"nwRef":624493},"nezha":{"stocks":8371,"cash":70541,"immo":105405,"other":12053,"nwRef":196370}},"cash":{"total":338544,"amine":268003,"nezha":70541,"yieldAvg":4.33,"accounts":{"mashreq":{"eur":121533,"native":503122.84,"ccy":"AED","owner":"A"},"wio_savings":{"eur":99522,"native":412000,"ccy":"AED","owner":"A"},"wio_current":{"eur":4,"native":18,"ccy":"AED","owner":"A"},"wio_business":{"eur":759,"native":3144,"ccy":"AED","owner":"A"},"ibanq_bairok":{"eur":16177,"native":16176.91,"ccy":"EUR","owner":"A"},"wise_bridgevale":{"eur":300,"native":300,"ccy":"EUR","owner":"A"},"revolut_amine":{"eur":833,"native":833,"ccy":"EUR","owner":"A"},"banque_populaire":{"eur":1968,"native":1968,"ccy":"EUR","owner":"A"},"binance":{"eur":3200,"native":3717,"ccy":"USD","owner":"A"},"attijari_amine":{"eur":5410,"native":57101,"ccy":"MAD","owner":"A"},"nabd":{"eur":4956,"native":52304,"ccy":"MAD","owner":"A"},"cih":{"eur":2774,"native":29275.5,"ccy":"MAD","owner":"A"},"ibkr_cash_eur":{"eur":5833,"native":5832.72,"ccy":"EUR","owner":"A"},"ibkr_cash_usd":{"eur":0,"native":0,"ccy":"USD","owner":"A"},"ibkr_cash_aed":{"eur":2734,"native":11319,"ccy":"AED","owner":"A"},"ibkr_cash_jpy":{"eur":-8870,"native":-1609070.36,"ccy":"JPY","owner":"A","debt":true},"espp_cash_amine":{"eur":2000,"native":2000,"ccy":"EUR","owner":"A"},"espp_cash_nezha":{"eur":94,"native":109.56,"ccy":"USD","owner":"N"},"revolut_nezha":{"eur":8215,"native":8215,"ccy":"EUR","owner":"N"},"credit_mutuel":{"eur":5105,"native":5105,"ccy":"EUR","owner":"N"},"livret_a":{"eur":13000,"native":13000,"ccy":"EUR","owner":"N"},"lcl_compte":{"eur":8184,"native":8184,"ccy":"EUR","owner":"N"},"ibkr_nezha":{"eur":16260,"native":16260,"ccy":"EUR","owner":"N"},"attijari_nezha":{"eur":4948,"native":52220,"ccy":"MAD","owner":"N"},"wio_nezha":{"eur":14735,"native":61000,"ccy":"AED","owner":"N"}}},"stocks":{"total":253897,"ibkrNAV":214642,"ibkrCash":-303,"esppAmine":26849,"esppNezha":6431,"sgtmAmine":1940,"sgtmNezha":1940,"unrealizedPL":-2389,"realizedPL":60189,"positions":{"IBIT":{"eur":46733,"pl":1286},"AIR.PA":{"eur":39792,"pl":1742},"P911.DE":{"eur":17688,"pl":-400},"ETHA":{"eur":17541,"pl":307},"MC.PA":{"eur":17164,"pl":-1742},"RMS.PA":{"eur":14570,"pl":-5960},"SAP.DE":{"eur":12998,"pl":-363},"BN.PA":{"eur":12744,"pl":-1022},"OR.PA":{"eur":11517,"pl":667},"FGR.PA":{"eur":10890,"pl":-291},"4911.T":{"eur":9495,"pl":3459},"SAN.PA":{"eur":3813,"pl":-72},"ACN.ESPP.A":{"eur":26849,"pl":750},"ACN.ESPP.N":{"eur":6431,"pl":-3060},"SGTM.A":{"eur":1940},"SGTM.N":{"eur":1940}}},"immo":{"equityNet":116074,"equityGross":127066,"value":677873,"crd":550807,"properties":{"vitry":{"value":280000,"crd":263776,"equityGross":16224,"equityNet":10669,"cf":-182,"loyer":1270},"rueil":{"value":256714,"crd":190462,"equityGross":66252,"equityNet":60815,"cf":126,"loyer":1300},"villejuif":{"value":141159,"crd":96569,"equityGross":44590,"equityNet":44590,"cf":-257,"loyer":1700,"conditional":true,"signed":true,"reservation":0}}},"autres":{"total":123010,"vehicles":55000,"watches":12000,"creancesPro":52340,"creancesPerso":22270,"facturation":0,"tva":-16000,"villejuifReservation":0,"cautionRueil":-2600},"creances":{"items":{"invsnt006":{"eur":19125,"expected":19125,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt007":{"eur":18655,"expected":18655,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt008":{"eur":14560,"expected":14560,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"crep01":{"eur":18949,"expected":18949,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep02":{"eur":5211,"expected":3648,"prob":0.7,"status":"en_cours","type":"perso","owner":"A"},"crep06":{"eur":1895,"expected":1895,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep07":{"eur":4600,"expected":4600,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"cren01":{"eur":3790,"expected":2653,"prob":0.7,"status":"en_cours","type":null,"owner":"N"}},"dettesTotal":25474,"expectedTotal":84084},"kpis":{"liquid":502867,"pctActions":49},"meta":{"fx":{"USD":1.16,"JPY":181.4,"AED":4.14,"MAD":10.55},"stockSource":"live","sgtmSource":null,"facturationSource":"indisponible","guardsOk":true,"dataLastUpdate":"28/08/2026","appVersion":"reconstruit-v542","reconstruit":{"commit":"65d8510","donnees":"commit","cours":"clôtures avant 2026-09-07","sgtm":"2026-09-04"}}},
  '2026-09-08': {"schema":1,"total":{"couple":813607,"amine":617654,"nezha":195954},"views":{"couple":{"stocks":243168,"cash":331327,"immo":116128,"other":122984,"nwRef":813607},"amine":{"stocks":234786,"cash":261236,"immo":10697,"other":110935,"nwRef":617654},"nezha":{"stocks":8382,"cash":70091,"immo":105431,"other":12049,"nwRef":195954}},"cash":{"total":331327,"amine":261236,"nezha":70091,"yieldAvg":4.29,"accounts":{"mashreq":{"eur":117883,"native":503122.84,"ccy":"AED","owner":"A"},"wio_savings":{"eur":96532,"native":412000,"ccy":"AED","owner":"A"},"wio_current":{"eur":4,"native":18,"ccy":"AED","owner":"A"},"wio_business":{"eur":737,"native":3144,"ccy":"AED","owner":"A"},"ibanq_bairok":{"eur":16177,"native":16176.91,"ccy":"EUR","owner":"A"},"wise_bridgevale":{"eur":300,"native":300,"ccy":"EUR","owner":"A"},"revolut_amine":{"eur":833,"native":833,"ccy":"EUR","owner":"A"},"banque_populaire":{"eur":1968,"native":1968,"ccy":"EUR","owner":"A"},"binance":{"eur":3197,"native":3717,"ccy":"USD","owner":"A"},"attijari_amine":{"eur":5402,"native":57101,"ccy":"MAD","owner":"A"},"nabd":{"eur":4948,"native":52304,"ccy":"MAD","owner":"A"},"cih":{"eur":2770,"native":29275.5,"ccy":"MAD","owner":"A"},"ibkr_cash_eur":{"eur":5833,"native":5832.72,"ccy":"EUR","owner":"A"},"ibkr_cash_usd":{"eur":0,"native":0,"ccy":"USD","owner":"A"},"ibkr_cash_aed":{"eur":2652,"native":11319,"ccy":"AED","owner":"A"},"ibkr_cash_jpy":{"eur":-8994,"native":-1609070.36,"ccy":"JPY","owner":"A","debt":true},"espp_cash_amine":{"eur":2000,"native":2000,"ccy":"EUR","owner":"A"},"espp_cash_nezha":{"eur":94,"native":109.56,"ccy":"USD","owner":"N"},"revolut_nezha":{"eur":8215,"native":8215,"ccy":"EUR","owner":"N"},"credit_mutuel":{"eur":5105,"native":5105,"ccy":"EUR","owner":"N"},"livret_a":{"eur":13000,"native":13000,"ccy":"EUR","owner":"N"},"lcl_compte":{"eur":8184,"native":8184,"ccy":"EUR","owner":"N"},"ibkr_nezha":{"eur":16260,"native":16260,"ccy":"EUR","owner":"N"},"attijari_nezha":{"eur":4940,"native":52220,"ccy":"MAD","owner":"N"},"wio_nezha":{"eur":14292,"native":61000,"ccy":"AED","owner":"N"}}},"stocks":{"total":253747,"ibkrNAV":214494,"ibkrCash":-510,"esppAmine":26817,"esppNezha":6423,"sgtmAmine":1959,"sgtmNezha":1959,"unrealizedPL":-2331,"realizedPL":60183,"positions":{"IBIT":{"eur":46678,"pl":1231},"AIR.PA":{"eur":39732,"pl":1682},"P911.DE":{"eur":17892,"pl":-196},"ETHA":{"eur":17520,"pl":287},"MC.PA":{"eur":17248,"pl":-1658},"RMS.PA":{"eur":14750,"pl":-5780},"SAP.DE":{"eur":12796,"pl":-564},"BN.PA":{"eur":12716,"pl":-1050},"OR.PA":{"eur":11539,"pl":689},"FGR.PA":{"eur":10900,"pl":-281},"4911.T":{"eur":9447,"pl":3410},"SAN.PA":{"eur":3785,"pl":-101},"ACN.ESPP.A":{"eur":26817,"pl":719},"ACN.ESPP.N":{"eur":6423,"pl":-3068},"SGTM.A":{"eur":1959},"SGTM.N":{"eur":1959}}},"immo":{"equityNet":116128,"equityGross":127120,"value":677873,"crd":550753,"properties":{"vitry":{"value":280000,"crd":263748,"equityGross":16252,"equityNet":10697,"cf":-182,"loyer":1270},"rueil":{"value":256714,"crd":190436,"equityGross":66278,"equityNet":60841,"cf":126,"loyer":1300},"villejuif":{"value":141159,"crd":96569,"equityGross":44590,"equityNet":44590,"cf":-257,"loyer":1700,"conditional":true,"signed":true,"reservation":0}}},"autres":{"total":122984,"vehicles":55000,"watches":12000,"creancesPro":52340,"creancesPerso":22245,"facturation":0,"tva":-16000,"villejuifReservation":0,"cautionRueil":-2600},"creances":{"items":{"invsnt006":{"eur":19125,"expected":19125,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt007":{"eur":18655,"expected":18655,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt008":{"eur":14560,"expected":14560,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"crep01":{"eur":18922,"expected":18922,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep02":{"eur":5204,"expected":3642,"prob":0.7,"status":"en_cours","type":"perso","owner":"A"},"crep06":{"eur":1892,"expected":1892,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep07":{"eur":4600,"expected":4600,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"cren01":{"eur":3784,"expected":2649,"prob":0.7,"status":"en_cours","type":null,"owner":"N"}},"dettesTotal":25461,"expectedTotal":84045},"kpis":{"liquid":496021,"pctActions":49},"meta":{"fx":{"USD":1.16,"JPY":178.9,"AED":4.27,"MAD":10.57},"stockSource":"live","sgtmSource":null,"facturationSource":"indisponible","guardsOk":true,"dataLastUpdate":"28/08/2026","appVersion":"reconstruit-v542","reconstruit":{"commit":"65d8510","donnees":"commit","cours":"clôtures avant 2026-09-08","sgtm":"2026-09-07"}}},
  '2026-09-09': {"schema":1,"total":{"couple":811781,"amine":616071,"nezha":195710},"views":{"couple":{"stocks":241352,"cash":331315,"immo":116183,"other":122931,"nwRef":811781},"amine":{"stocks":233219,"cash":261237,"immo":10725,"other":110890,"nwRef":616071},"nezha":{"stocks":8133,"cash":70079,"immo":105458,"other":12041,"nwRef":195710}},"cash":{"total":331315,"amine":261237,"nezha":70079,"yieldAvg":4.29,"accounts":{"mashreq":{"eur":117905,"native":503122.84,"ccy":"AED","owner":"A"},"wio_savings":{"eur":96550,"native":412000,"ccy":"AED","owner":"A"},"wio_current":{"eur":4,"native":18,"ccy":"AED","owner":"A"},"wio_business":{"eur":737,"native":3144,"ccy":"AED","owner":"A"},"ibanq_bairok":{"eur":16177,"native":16176.91,"ccy":"EUR","owner":"A"},"wise_bridgevale":{"eur":300,"native":300,"ccy":"EUR","owner":"A"},"revolut_amine":{"eur":833,"native":833,"ccy":"EUR","owner":"A"},"banque_populaire":{"eur":1968,"native":1968,"ccy":"EUR","owner":"A"},"binance":{"eur":3197,"native":3717,"ccy":"USD","owner":"A"},"attijari_amine":{"eur":5386,"native":57101,"ccy":"MAD","owner":"A"},"nabd":{"eur":4933,"native":52304,"ccy":"MAD","owner":"A"},"cih":{"eur":2761,"native":29275.5,"ccy":"MAD","owner":"A"},"ibkr_cash_eur":{"eur":5833,"native":5832.72,"ccy":"EUR","owner":"A"},"ibkr_cash_usd":{"eur":0,"native":0,"ccy":"USD","owner":"A"},"ibkr_cash_aed":{"eur":2653,"native":11319,"ccy":"AED","owner":"A"},"ibkr_cash_jpy":{"eur":-9017,"native":-1609070.36,"ccy":"JPY","owner":"A","debt":true},"espp_cash_amine":{"eur":2000,"native":2000,"ccy":"EUR","owner":"A"},"espp_cash_nezha":{"eur":94,"native":109.56,"ccy":"USD","owner":"N"},"revolut_nezha":{"eur":8215,"native":8215,"ccy":"EUR","owner":"N"},"credit_mutuel":{"eur":5105,"native":5105,"ccy":"EUR","owner":"N"},"livret_a":{"eur":13000,"native":13000,"ccy":"EUR","owner":"N"},"lcl_compte":{"eur":8184,"native":8184,"ccy":"EUR","owner":"N"},"ibkr_nezha":{"eur":16260,"native":16260,"ccy":"EUR","owner":"N"},"attijari_nezha":{"eur":4925,"native":52220,"ccy":"MAD","owner":"N"},"wio_nezha":{"eur":14295,"native":61000,"ccy":"AED","owner":"N"}}},"stocks":{"total":251931,"ibkrNAV":214017,"ibkrCash":-531,"esppAmine":25713,"esppNezha":6159,"sgtmAmine":1974,"sgtmNezha":1974,"unrealizedPL":-2786,"realizedPL":60182,"positions":{"IBIT":{"eur":45813,"pl":366},"AIR.PA":{"eur":40140,"pl":2090},"P911.DE":{"eur":17944,"pl":-144},"ETHA":{"eur":17710,"pl":476},"MC.PA":{"eur":17062,"pl":-1844},"RMS.PA":{"eur":14425,"pl":-6105},"BN.PA":{"eur":12984,"pl":-782},"SAP.DE":{"eur":12719,"pl":-641},"OR.PA":{"eur":11646,"pl":796},"FGR.PA":{"eur":10985,"pl":-196},"4911.T":{"eur":9386,"pl":3349},"SAN.PA":{"eur":3735,"pl":-151},"ACN.ESPP.A":{"eur":25713,"pl":-385},"ACN.ESPP.N":{"eur":6159,"pl":-3332},"SGTM.A":{"eur":1974},"SGTM.N":{"eur":1974}}},"immo":{"equityNet":116183,"equityGross":127174,"value":677873,"crd":550699,"properties":{"vitry":{"value":280000,"crd":263720,"equityGross":16280,"equityNet":10725,"cf":-182,"loyer":1270},"rueil":{"value":256714,"crd":190410,"equityGross":66304,"equityNet":60868,"cf":126,"loyer":1300},"villejuif":{"value":141159,"crd":96569,"equityGross":44590,"equityNet":44590,"cf":-257,"loyer":1700,"conditional":true,"signed":true,"reservation":0}}},"autres":{"total":122931,"vehicles":55000,"watches":12000,"creancesPro":52340,"creancesPerso":22191,"facturation":0,"tva":-16000,"villejuifReservation":0,"cautionRueil":-2600},"creances":{"items":{"invsnt006":{"eur":19125,"expected":19125,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt007":{"eur":18655,"expected":18655,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt008":{"eur":14560,"expected":14560,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"crep01":{"eur":18864,"expected":18864,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep02":{"eur":5188,"expected":3631,"prob":0.7,"status":"en_cours","type":"perso","owner":"A"},"crep06":{"eur":1886,"expected":1886,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep07":{"eur":4600,"expected":4600,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"cren01":{"eur":3773,"expected":2641,"prob":0.7,"status":"en_cours","type":null,"owner":"N"}},"dettesTotal":25432,"expectedTotal":83963},"kpis":{"liquid":494456,"pctActions":49},"meta":{"fx":{"USD":1.16,"JPY":178.45,"AED":4.27,"MAD":10.6},"stockSource":"live","sgtmSource":null,"facturationSource":"indisponible","guardsOk":true,"dataLastUpdate":"28/08/2026","appVersion":"reconstruit-v542","reconstruit":{"commit":"65d8510","donnees":"commit","cours":"clôtures avant 2026-09-09","sgtm":"2026-09-08"}}},
  '2026-09-10': {"schema":1,"total":{"couple":808422,"amine":612779,"nezha":195643},"views":{"couple":{"stocks":237918,"cash":331223,"immo":116238,"other":123044,"nwRef":808422},"amine":{"stocks":229914,"cash":261125,"immo":10754,"other":110986,"nwRef":612779},"nezha":{"stocks":8004,"cash":70098,"immo":105484,"other":12058,"nwRef":195643}},"cash":{"total":331223,"amine":261125,"nezha":70098,"yieldAvg":4.29,"accounts":{"mashreq":{"eur":117800,"native":503122.84,"ccy":"AED","owner":"A"},"wio_savings":{"eur":96465,"native":412000,"ccy":"AED","owner":"A"},"wio_current":{"eur":4,"native":18,"ccy":"AED","owner":"A"},"wio_business":{"eur":736,"native":3144,"ccy":"AED","owner":"A"},"ibanq_bairok":{"eur":16177,"native":16176.91,"ccy":"EUR","owner":"A"},"wise_bridgevale":{"eur":300,"native":300,"ccy":"EUR","owner":"A"},"revolut_amine":{"eur":833,"native":833,"ccy":"EUR","owner":"A"},"banque_populaire":{"eur":1968,"native":1968,"ccy":"EUR","owner":"A"},"binance":{"eur":3195,"native":3717,"ccy":"USD","owner":"A"},"attijari_amine":{"eur":5420,"native":57101,"ccy":"MAD","owner":"A"},"nabd":{"eur":4965,"native":52304,"ccy":"MAD","owner":"A"},"cih":{"eur":2779,"native":29275.5,"ccy":"MAD","owner":"A"},"ibkr_cash_eur":{"eur":5833,"native":5832.72,"ccy":"EUR","owner":"A"},"ibkr_cash_usd":{"eur":0,"native":0,"ccy":"USD","owner":"A"},"ibkr_cash_aed":{"eur":2650,"native":11319,"ccy":"AED","owner":"A"},"ibkr_cash_jpy":{"eur":-9007,"native":-1609070.36,"ccy":"JPY","owner":"A","debt":true},"espp_cash_amine":{"eur":2000,"native":2000,"ccy":"EUR","owner":"A"},"espp_cash_nezha":{"eur":94,"native":109.56,"ccy":"USD","owner":"N"},"revolut_nezha":{"eur":8215,"native":8215,"ccy":"EUR","owner":"N"},"credit_mutuel":{"eur":5105,"native":5105,"ccy":"EUR","owner":"N"},"livret_a":{"eur":13000,"native":13000,"ccy":"EUR","owner":"N"},"lcl_compte":{"eur":8184,"native":8184,"ccy":"EUR","owner":"N"},"ibkr_nezha":{"eur":16260,"native":16260,"ccy":"EUR","owner":"N"},"attijari_nezha":{"eur":4957,"native":52220,"ccy":"MAD","owner":"N"},"wio_nezha":{"eur":14282,"native":61000,"ccy":"AED","owner":"N"}}},"stocks":{"total":248495,"ibkrNAV":211203,"ibkrCash":-524,"esppAmine":25235,"esppNezha":6044,"sgtmAmine":1959,"sgtmNezha":1959,"unrealizedPL":-5608,"realizedPL":60181,"positions":{"IBIT":{"eur":45684,"pl":237},"AIR.PA":{"eur":39268,"pl":1218},"P911.DE":{"eur":17948,"pl":-140},"ETHA":{"eur":17568,"pl":334},"MC.PA":{"eur":16450,"pl":-2456},"RMS.PA":{"eur":14090,"pl":-6440},"SAP.DE":{"eur":12800,"pl":-560},"BN.PA":{"eur":12592,"pl":-1174},"OR.PA":{"eur":11451,"pl":601},"FGR.PA":{"eur":10785,"pl":-396},"4911.T":{"eur":9379,"pl":3342},"SAN.PA":{"eur":3712,"pl":-174},"ACN.ESPP.A":{"eur":25235,"pl":-863},"ACN.ESPP.N":{"eur":6044,"pl":-3447},"SGTM.A":{"eur":1959},"SGTM.N":{"eur":1959}}},"immo":{"equityNet":116238,"equityGross":127229,"value":677873,"crd":550644,"properties":{"vitry":{"value":280000,"crd":263691,"equityGross":16309,"equityNet":10754,"cf":-182,"loyer":1270},"rueil":{"value":256714,"crd":190384,"equityGross":66330,"equityNet":60894,"cf":126,"loyer":1300},"villejuif":{"value":141159,"crd":96569,"equityGross":44590,"equityNet":44590,"cf":-257,"loyer":1700,"conditional":true,"signed":true,"reservation":0}}},"autres":{"total":123044,"vehicles":55000,"watches":12000,"creancesPro":52340,"creancesPerso":22304,"facturation":0,"tva":-16000,"villejuifReservation":0,"cautionRueil":-2600},"creances":{"items":{"invsnt006":{"eur":19125,"expected":19125,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt007":{"eur":18655,"expected":18655,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt008":{"eur":14560,"expected":14560,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"crep01":{"eur":18985,"expected":18985,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep02":{"eur":5221,"expected":3655,"prob":0.7,"status":"en_cours","type":"perso","owner":"A"},"crep06":{"eur":1899,"expected":1899,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep07":{"eur":4600,"expected":4600,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"cren01":{"eur":3797,"expected":2658,"prob":0.7,"status":"en_cours","type":null,"owner":"N"}},"dettesTotal":25493,"expectedTotal":84136},"kpis":{"liquid":491039,"pctActions":49},"meta":{"fx":{"USD":1.16,"JPY":178.65,"AED":4.27,"MAD":10.53},"stockSource":"live","sgtmSource":null,"facturationSource":"indisponible","guardsOk":true,"dataLastUpdate":"28/08/2026","appVersion":"reconstruit-v542","reconstruit":{"commit":"65d8510","donnees":"commit","cours":"clôtures avant 2026-09-10","sgtm":"2026-09-09"}}},
  '2026-09-11': {"schema":1,"total":{"couple":807421,"amine":611699,"nezha":195722},"views":{"couple":{"stocks":236453,"cash":331697,"immo":116292,"other":122979,"nwRef":807421},"amine":{"stocks":228401,"cash":261584,"immo":10782,"other":110931,"nwRef":611699},"nezha":{"stocks":8051,"cash":70113,"immo":105510,"other":12048,"nwRef":195722}},"cash":{"total":331697,"amine":261584,"nezha":70113,"yieldAvg":4.29,"accounts":{"mashreq":{"eur":118071,"native":503122.84,"ccy":"AED","owner":"A"},"wio_savings":{"eur":96686,"native":412000,"ccy":"AED","owner":"A"},"wio_current":{"eur":4,"native":18,"ccy":"AED","owner":"A"},"wio_business":{"eur":738,"native":3144,"ccy":"AED","owner":"A"},"ibanq_bairok":{"eur":16177,"native":16176.91,"ccy":"EUR","owner":"A"},"wise_bridgevale":{"eur":300,"native":300,"ccy":"EUR","owner":"A"},"revolut_amine":{"eur":833,"native":833,"ccy":"EUR","owner":"A"},"banque_populaire":{"eur":1968,"native":1968,"ccy":"EUR","owner":"A"},"binance":{"eur":3202,"native":3717,"ccy":"USD","owner":"A"},"attijari_amine":{"eur":5401,"native":57101,"ccy":"MAD","owner":"A"},"nabd":{"eur":4947,"native":52304,"ccy":"MAD","owner":"A"},"cih":{"eur":2769,"native":29275.5,"ccy":"MAD","owner":"A"},"ibkr_cash_eur":{"eur":5833,"native":5832.72,"ccy":"EUR","owner":"A"},"ibkr_cash_usd":{"eur":0,"native":0,"ccy":"USD","owner":"A"},"ibkr_cash_aed":{"eur":2656,"native":11319,"ccy":"AED","owner":"A"},"ibkr_cash_jpy":{"eur":-8972,"native":-1609070.36,"ccy":"JPY","owner":"A","debt":true},"espp_cash_amine":{"eur":2000,"native":2000,"ccy":"EUR","owner":"A"},"espp_cash_nezha":{"eur":94,"native":109.56,"ccy":"USD","owner":"N"},"revolut_nezha":{"eur":8215,"native":8215,"ccy":"EUR","owner":"N"},"credit_mutuel":{"eur":5105,"native":5105,"ccy":"EUR","owner":"N"},"livret_a":{"eur":13000,"native":13000,"ccy":"EUR","owner":"N"},"lcl_compte":{"eur":8184,"native":8184,"ccy":"EUR","owner":"N"},"ibkr_nezha":{"eur":16260,"native":16260,"ccy":"EUR","owner":"N"},"attijari_nezha":{"eur":4939,"native":52220,"ccy":"MAD","owner":"N"},"wio_nezha":{"eur":14315,"native":61000,"ccy":"AED","owner":"N"}}},"stocks":{"total":247036,"ibkrNAV":209378,"ibkrCash":-483,"esppAmine":25591,"esppNezha":6130,"sgtmAmine":1922,"sgtmNezha":1922,"unrealizedPL":-7474,"realizedPL":60188,"positions":{"IBIT":{"eur":45147,"pl":-300},"AIR.PA":{"eur":39156,"pl":1106},"P911.DE":{"eur":17924,"pl":-164},"ETHA":{"eur":17585,"pl":351},"MC.PA":{"eur":16260,"pl":-2646},"RMS.PA":{"eur":14090,"pl":-6440},"SAP.DE":{"eur":12447,"pl":-913},"BN.PA":{"eur":12352,"pl":-1414},"OR.PA":{"eur":11266,"pl":416},"FGR.PA":{"eur":10670,"pl":-511},"4911.T":{"eur":9284,"pl":3247},"SAN.PA":{"eur":3678,"pl":-207},"ACN.ESPP.A":{"eur":25591,"pl":-508},"ACN.ESPP.N":{"eur":6130,"pl":-3362},"SGTM.A":{"eur":1922},"SGTM.N":{"eur":1922}}},"immo":{"equityNet":116292,"equityGross":127283,"value":677873,"crd":550590,"properties":{"vitry":{"value":280000,"crd":263663,"equityGross":16337,"equityNet":10782,"cf":-182,"loyer":1270},"rueil":{"value":256714,"crd":190358,"equityGross":66356,"equityNet":60920,"cf":126,"loyer":1300},"villejuif":{"value":141159,"crd":96569,"equityGross":44590,"equityNet":44590,"cf":-257,"loyer":1700,"conditional":true,"signed":true,"reservation":0}}},"autres":{"total":122979,"vehicles":55000,"watches":12000,"creancesPro":52340,"creancesPerso":22239,"facturation":0,"tva":-16000,"villejuifReservation":0,"cautionRueil":-2600},"creances":{"items":{"invsnt006":{"eur":19125,"expected":19125,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt007":{"eur":18655,"expected":18655,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt008":{"eur":14560,"expected":14560,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"crep01":{"eur":18916,"expected":18916,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep02":{"eur":5202,"expected":3641,"prob":0.7,"status":"en_cours","type":"perso","owner":"A"},"crep06":{"eur":1892,"expected":1892,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep07":{"eur":4600,"expected":4600,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"cren01":{"eur":3783,"expected":2648,"prob":0.7,"status":"en_cours","type":null,"owner":"N"}},"dettesTotal":25458,"expectedTotal":84037},"kpis":{"liquid":489986,"pctActions":49},"meta":{"fx":{"USD":1.16,"JPY":179.35,"AED":4.26,"MAD":10.57},"stockSource":"live","sgtmSource":null,"facturationSource":"indisponible","guardsOk":true,"dataLastUpdate":"28/08/2026","appVersion":"reconstruit-v542","reconstruit":{"commit":"65d8510","donnees":"commit","cours":"clôtures avant 2026-09-11","sgtm":"2026-09-10"}}},
  '2026-09-12': {"schema":1,"total":{"couple":810442,"amine":614503,"nezha":195939},"views":{"couple":{"stocks":239420,"cash":331697,"immo":116346,"other":122979,"nwRef":810442},"amine":{"stocks":231177,"cash":261584,"immo":10811,"other":110931,"nwRef":614503},"nezha":{"stocks":8243,"cash":70113,"immo":105536,"other":12048,"nwRef":195939}},"cash":{"total":331697,"amine":261584,"nezha":70113,"yieldAvg":4.29,"accounts":{"mashreq":{"eur":118071,"native":503122.84,"ccy":"AED","owner":"A"},"wio_savings":{"eur":96686,"native":412000,"ccy":"AED","owner":"A"},"wio_current":{"eur":4,"native":18,"ccy":"AED","owner":"A"},"wio_business":{"eur":738,"native":3144,"ccy":"AED","owner":"A"},"ibanq_bairok":{"eur":16177,"native":16176.91,"ccy":"EUR","owner":"A"},"wise_bridgevale":{"eur":300,"native":300,"ccy":"EUR","owner":"A"},"revolut_amine":{"eur":833,"native":833,"ccy":"EUR","owner":"A"},"banque_populaire":{"eur":1968,"native":1968,"ccy":"EUR","owner":"A"},"binance":{"eur":3202,"native":3717,"ccy":"USD","owner":"A"},"attijari_amine":{"eur":5401,"native":57101,"ccy":"MAD","owner":"A"},"nabd":{"eur":4947,"native":52304,"ccy":"MAD","owner":"A"},"cih":{"eur":2769,"native":29275.5,"ccy":"MAD","owner":"A"},"ibkr_cash_eur":{"eur":5833,"native":5832.72,"ccy":"EUR","owner":"A"},"ibkr_cash_usd":{"eur":0,"native":0,"ccy":"USD","owner":"A"},"ibkr_cash_aed":{"eur":2656,"native":11319,"ccy":"AED","owner":"A"},"ibkr_cash_jpy":{"eur":-8972,"native":-1609070.36,"ccy":"JPY","owner":"A","debt":true},"espp_cash_amine":{"eur":2000,"native":2000,"ccy":"EUR","owner":"A"},"espp_cash_nezha":{"eur":94,"native":109.56,"ccy":"USD","owner":"N"},"revolut_nezha":{"eur":8215,"native":8215,"ccy":"EUR","owner":"N"},"credit_mutuel":{"eur":5105,"native":5105,"ccy":"EUR","owner":"N"},"livret_a":{"eur":13000,"native":13000,"ccy":"EUR","owner":"N"},"lcl_compte":{"eur":8184,"native":8184,"ccy":"EUR","owner":"N"},"ibkr_nezha":{"eur":16260,"native":16260,"ccy":"EUR","owner":"N"},"attijari_nezha":{"eur":4939,"native":52220,"ccy":"MAD","owner":"N"},"wio_nezha":{"eur":14315,"native":61000,"ccy":"AED","owner":"N"}}},"stocks":{"total":250003,"ibkrNAV":211307,"ibkrCash":-483,"esppAmine":26453,"esppNezha":6336,"sgtmAmine":1907,"sgtmNezha":1907,"unrealizedPL":-5545,"realizedPL":60188,"positions":{"IBIT":{"eur":45240,"pl":-207},"AIR.PA":{"eur":39880,"pl":1830},"ETHA":{"eur":18153,"pl":920},"P911.DE":{"eur":17936,"pl":-152},"MC.PA":{"eur":16612,"pl":-2294},"RMS.PA":{"eur":13995,"pl":-6535},"SAP.DE":{"eur":12408,"pl":-952},"BN.PA":{"eur":12276,"pl":-1490},"OR.PA":{"eur":11396,"pl":545},"FGR.PA":{"eur":10740,"pl":-441},"4911.T":{"eur":9490,"pl":3453},"SAN.PA":{"eur":3663,"pl":-222},"ACN.ESPP.A":{"eur":26453,"pl":354},"ACN.ESPP.N":{"eur":6336,"pl":-3155},"SGTM.A":{"eur":1907},"SGTM.N":{"eur":1907}}},"immo":{"equityNet":116346,"equityGross":127337,"value":677873,"crd":550536,"properties":{"vitry":{"value":280000,"crd":263634,"equityGross":16366,"equityNet":10811,"cf":-182,"loyer":1270},"rueil":{"value":256714,"crd":190332,"equityGross":66382,"equityNet":60946,"cf":126,"loyer":1300},"villejuif":{"value":141159,"crd":96569,"equityGross":44590,"equityNet":44590,"cf":-257,"loyer":1700,"conditional":true,"signed":true,"reservation":0}}},"autres":{"total":122979,"vehicles":55000,"watches":12000,"creancesPro":52340,"creancesPerso":22239,"facturation":0,"tva":-16000,"villejuifReservation":0,"cautionRueil":-2600},"creances":{"items":{"invsnt006":{"eur":19125,"expected":19125,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt007":{"eur":18655,"expected":18655,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt008":{"eur":14560,"expected":14560,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"crep01":{"eur":18916,"expected":18916,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep02":{"eur":5202,"expected":3641,"prob":0.7,"status":"en_cours","type":"perso","owner":"A"},"crep06":{"eur":1892,"expected":1892,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep07":{"eur":4600,"expected":4600,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"cren01":{"eur":3783,"expected":2648,"prob":0.7,"status":"en_cours","type":null,"owner":"N"}},"dettesTotal":25458,"expectedTotal":84037},"kpis":{"liquid":492761,"pctActions":49},"meta":{"fx":{"USD":1.16,"JPY":179.35,"AED":4.26,"MAD":10.57},"stockSource":"live","sgtmSource":null,"facturationSource":"indisponible","guardsOk":true,"dataLastUpdate":"28/08/2026","appVersion":"reconstruit-v542","reconstruit":{"commit":"65d8510","donnees":"commit","cours":"clôtures avant 2026-09-12","sgtm":"2026-09-11"}}},
  '2026-09-14': {"schema":1,"total":{"couple":818420,"amine":621890,"nezha":196530},"views":{"couple":{"stocks":239586,"cash":339265,"immo":116455,"other":123114,"nwRef":818420},"amine":{"stocks":231320,"cash":268657,"immo":10867,"other":111046,"nwRef":621890},"nezha":{"stocks":8266,"cash":70608,"immo":105588,"other":12069,"nwRef":196530}},"cash":{"total":339265,"amine":268657,"nezha":70608,"yieldAvg":4.33,"accounts":{"mashreq":{"eur":121842,"native":503122.84,"ccy":"AED","owner":"A"},"wio_savings":{"eur":99775,"native":412000,"ccy":"AED","owner":"A"},"wio_current":{"eur":4,"native":18,"ccy":"AED","owner":"A"},"wio_business":{"eur":761,"native":3144,"ccy":"AED","owner":"A"},"ibanq_bairok":{"eur":16177,"native":16176.91,"ccy":"EUR","owner":"A"},"wise_bridgevale":{"eur":300,"native":300,"ccy":"EUR","owner":"A"},"revolut_amine":{"eur":833,"native":833,"ccy":"EUR","owner":"A"},"banque_populaire":{"eur":1968,"native":1968,"ccy":"EUR","owner":"A"},"binance":{"eur":3206,"native":3717,"ccy":"USD","owner":"A"},"attijari_amine":{"eur":5442,"native":57101,"ccy":"MAD","owner":"A"},"nabd":{"eur":4985,"native":52304,"ccy":"MAD","owner":"A"},"cih":{"eur":2790,"native":29275.5,"ccy":"MAD","owner":"A"},"ibkr_cash_eur":{"eur":5833,"native":5832.72,"ccy":"EUR","owner":"A"},"ibkr_cash_usd":{"eur":0,"native":0,"ccy":"USD","owner":"A"},"ibkr_cash_aed":{"eur":2741,"native":11319,"ccy":"AED","owner":"A"},"ibkr_cash_jpy":{"eur":-9046,"native":-1609070.36,"ccy":"JPY","owner":"A","debt":true},"espp_cash_amine":{"eur":2000,"native":2000,"ccy":"EUR","owner":"A"},"espp_cash_nezha":{"eur":94,"native":109.56,"ccy":"USD","owner":"N"},"revolut_nezha":{"eur":8215,"native":8215,"ccy":"EUR","owner":"N"},"credit_mutuel":{"eur":5105,"native":5105,"ccy":"EUR","owner":"N"},"livret_a":{"eur":13000,"native":13000,"ccy":"EUR","owner":"N"},"lcl_compte":{"eur":8184,"native":8184,"ccy":"EUR","owner":"N"},"ibkr_nezha":{"eur":16260,"native":16260,"ccy":"EUR","owner":"N"},"attijari_nezha":{"eur":4977,"native":52220,"ccy":"MAD","owner":"N"},"wio_nezha":{"eur":14772,"native":61000,"ccy":"AED","owner":"N"}}},"stocks":{"total":250254,"ibkrNAV":211483,"ibkrCash":-472,"esppAmine":26489,"esppNezha":6345,"sgtmAmine":1921,"sgtmNezha":1921,"unrealizedPL":-5379,"realizedPL":60191,"positions":{"IBIT":{"eur":45303,"pl":-144},"AIR.PA":{"eur":39880,"pl":1830},"ETHA":{"eur":18178,"pl":945},"P911.DE":{"eur":17936,"pl":-152},"MC.PA":{"eur":16612,"pl":-2294},"RMS.PA":{"eur":13995,"pl":-6535},"SAP.DE":{"eur":12408,"pl":-952},"BN.PA":{"eur":12276,"pl":-1490},"OR.PA":{"eur":11396,"pl":545},"FGR.PA":{"eur":10740,"pl":-441},"4911.T":{"eur":9568,"pl":3532},"SAN.PA":{"eur":3663,"pl":-222},"ACN.ESPP.A":{"eur":26489,"pl":390},"ACN.ESPP.N":{"eur":6345,"pl":-3146},"SGTM.A":{"eur":1921},"SGTM.N":{"eur":1921}}},"immo":{"equityNet":116455,"equityGross":127446,"value":677873,"crd":550427,"properties":{"vitry":{"value":280000,"crd":263578,"equityGross":16422,"equityNet":10867,"cf":-182,"loyer":1270},"rueil":{"value":256714,"crd":190280,"equityGross":66434,"equityNet":60998,"cf":126,"loyer":1300},"villejuif":{"value":141159,"crd":96569,"equityGross":44590,"equityNet":44590,"cf":-257,"loyer":1700,"conditional":true,"signed":true,"reservation":0}}},"autres":{"total":123114,"vehicles":55000,"watches":12000,"creancesPro":52340,"creancesPerso":22374,"facturation":0,"tva":-16000,"villejuifReservation":0,"cautionRueil":-2600},"creances":{"items":{"invsnt006":{"eur":19125,"expected":19125,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt007":{"eur":18655,"expected":18655,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"invsnt008":{"eur":14560,"expected":14560,"prob":1,"status":"en_cours","type":"pro","owner":"A"},"crep01":{"eur":19061,"expected":19061,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep02":{"eur":5242,"expected":3669,"prob":0.7,"status":"en_cours","type":"perso","owner":"A"},"crep06":{"eur":1906,"expected":1906,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"crep07":{"eur":4600,"expected":4600,"prob":1,"status":"en_cours","type":"perso","owner":"A"},"cren01":{"eur":3812,"expected":2669,"prob":0.7,"status":"en_cours","type":null,"owner":"N"}},"dettesTotal":25530,"expectedTotal":84244},"kpis":{"liquid":499977,"pctActions":48},"meta":{"fx":{"USD":1.16,"JPY":177.88,"AED":4.13,"MAD":10.49},"stockSource":"live","sgtmSource":null,"facturationSource":"indisponible","guardsOk":true,"dataLastUpdate":"28/08/2026","appVersion":"reconstruit-v542","reconstruit":{"commit":"65d8510","donnees":"commit","cours":"clôtures avant 2026-09-14","sgtm":"2026-09-11"}}},
};

// ════════════════════════════════════════════════════════════
// SOLDES RÉTROACTIFS — corriger l'historique sans réécrire les snapshots (v555)
// ════════════════════════════════════════════════════════════
// Les snapshots quotidiens sont en AJOUT SEUL : un point passé n'est jamais réécrit en base. Quand
// on apprend après coup le vrai solde d'un compte sur une période (un relevé reçu tard, une dette
// de carte découverte), on le déclare ici. À la LECTURE, chaque snapshot de la période voit le
// solde du compte remplacé par la valeur connue, et l'écart est reporté sur le cash et le
// patrimoine du même titulaire (au taux de change du snapshot). Le brut reste intact en base.
//
// Clé = id de compte du snapshot (CASH_ACCOUNT_IDS, engine.js). Chaque période :
//   du, au      bornes incluses (AAAA-MM-JJ)
//   natif       VRAI solde sur la période, en devise native (négatif pour une dette)
//   devise      devise du compte ;  proprietaire 'A' (Amine) ou 'N' (Nezha)
//   statut      'établi' ou 'provisoire' — un statut provisoire est signalé dans la vue Historique
//   source      d'où vient le chiffre ;  aConfirmer : ce qui manque pour passer en « établi »
export const SOLDES_RETROACTIFS = {
  // v589 — iBanq credited with INVSNT009 on 03/11 at 12:45 UTC (19 085 €, 12 765,55 → 31 850,55). v620 —
  // kept for that day only (capture-time precision, before the 18:00 Dubai cut of the relevés); from 04/11
  // the daily iBanq relevé (v616) rules. Until 07/11 this period was hiding the 27 450 € received on
  // 05/11 (INVRTL021 + INVBVL002) from the snapshots of 06 and 07/11.
  ibanq_bairok: [
    { du: '2026-11-03', au: '2026-11-03', captureApres: '2026-11-03T12:45:00Z', natif: 31850.55, devise: 'EUR', proprietaire: 'A', statut: 'établi',
      source: 'Relevé iBanq du 31/10/2026 + crédit IFX du 03/11/2026 à 12:45 UTC (INVSNT009, 19 085 €)' },
  ],
  // v563 — les soldes Mashreq et Wio (épargne, courant, espaces de Nezha) vivent désormais dans
  // RELEVES_QUOTIDIENS, jour par jour, tirés des relevés. Seuls restent ici les comptes sans relevé
  // quotidien.
  // v578 — Binance n'est plus ici : son solde jour par jour, tiré de l'historique P2P, vit dans
  // RELEVES_QUOTIDIENS (il remplace la période provisoire du 05 au 09/10, comptée au coût).
  // Carte Wio Credit — soldes dus aux clôtures des relevés (le 8 de chaque mois), lus sur les neuf
  // relevés de décembre 2025 à septembre 2026 (Notion « Wio Credit (carte de crédit) »). Le solde arrêté
  // à une clôture vaut jusqu'à la clôture suivante : les achats d'un cycle sont reconnus à sa clôture.
  // Avant le 08/02/2026, chaque relevé était payé en totalité (solde dû 0).
  wio_credit: [
    { du: '2026-02-08', au: '2026-03-07', natif: -21804.05, devise: 'AED', proprietaire: 'A', statut: 'établi', source: 'Relevé Wio Credit clos le 08/02/2026' },
    { du: '2026-03-08', au: '2026-04-07', natif: -40525.90, devise: 'AED', proprietaire: 'A', statut: 'établi', source: 'Relevé Wio Credit clos le 08/03/2026' },
    { du: '2026-04-08', au: '2026-05-07', natif: -50004.51, devise: 'AED', proprietaire: 'A', statut: 'établi', source: 'Relevé Wio Credit clos le 08/04/2026' },
    { du: '2026-05-08', au: '2026-06-07', natif: -50956.54, devise: 'AED', proprietaire: 'A', statut: 'établi', source: 'Relevé Wio Credit clos le 08/05/2026' },
    { du: '2026-06-08', au: '2026-07-07', natif: -64673.41, devise: 'AED', proprietaire: 'A', statut: 'établi', source: 'Relevé Wio Credit clos le 08/06/2026' },
    { du: '2026-07-08', au: '2026-08-07', natif: -62495.83, devise: 'AED', proprietaire: 'A', statut: 'établi', source: 'Relevé Wio Credit clos le 08/07/2026' },
    { du: '2026-08-08', au: '2026-09-07', natif: -75640.89, devise: 'AED', proprietaire: 'A', statut: 'établi', source: 'Relevé Wio Credit clos le 08/08/2026' },
    { du: '2026-09-08', au: '2026-10-07', captureAvant: '2026-10-07T08:46:19Z', natif: -62857.96, devise: 'AED', proprietaire: 'A', statut: 'établi',
      source: 'Relevé Wio Credit clos le 08/09/2026 ; remboursé le 07/10 à 08:46 UTC (69 998,89 AED, achats et intérêts du cycle compris)' },
  ],
  // v569 — cash du compte UBS d'Amine (≈ 2 000 € estimés) parti chez IBKR via Wise : 2 729,33 USD reçus
  // le 18/10/2026. Les snapshots écrits avant la v569 portaient encore le cash UBS et rien chez IBKR.
  // Les achats de VWCE (26/10) et GOOGL (30/10), absents de ces snapshots, n'y sont pas ajoutés : neutres
  // à la date d'achat (le cash sort, les titres entrent), l'écart depuis est de quelques dizaines d'euros.
  espp_cash_amine: [
    { du: '2026-10-18', au: '2026-10-31', natif: 0, devise: 'EUR', proprietaire: 'A', statut: 'établi', avantVersion: 'v569',
      source: 'Virement Wise → IBKR reçu le 18/10/2026 (e-mail IBKR « Deposit Activity ») ; date de sortie du compte UBS non relevée' },
  ],
  ibkr_cash_usd: [
    { du: '2026-10-18', au: '2026-10-31', natif: 2729.33, devise: 'USD', proprietaire: 'A', statut: 'établi', avantVersion: 'v569',
      source: 'Virement Wise du 18/10/2026 ; montant déduit des soldes IBKR du connecteur (31/10)' },
  ],
  // v562 — 11 319 AED retirés de l'IBKR vers Wio le 31/08/2026. data.js les a gardés à l'IBKR. v563 :
  // le relevé Wio montre leur arrivée sur le compte courant le 31/08 (11 900,68 AED en fin de
  // journée) ; ils sortent donc de l'IBKR à la même borne que les relevés (31/08, 18 h à Dubaï).
  ibkr_cash_aed: [
    { du: '2026-08-31', au: '2026-10-10', captureApres: '2026-08-31T14:00:00Z', natif: 0, devise: 'AED', proprietaire: 'A', statut: 'établi',
      source: 'E-mail IBKR « Withdrawal Activity » du 31/08/2026 (vers Wio Bank) ; connecteur IBKR du 09/10/2026 sans solde AED' },
  ],
  // v561 — une POSITION, pas un compte : `titre` désigne la ligne de stocks.positions et
  // `facteurValeur` multiplie la valeur enregistrée. Regroupement 1:3 d'ETHA le 06/10/2026 (13:30 UTC,
  // ouverture de New York) : jusqu'à la v561, le site multipliait 1 100 parts par le cours d'après
  // le regroupement, soit trois fois la vraie valeur. Les snapshots pris dans l'intervalle portent
  // donc la ligne ETHA ×3 ; on la ramène à un tiers, l'écart part des actions et du patrimoine d'Amine.
  etha: [
    { titre: 'ETHA', libelle: 'ETHA (regroupement 1:3)', du: '2026-10-06', au: '2026-10-10',
      captureApres: '2026-10-06T13:30:00Z', captureAvant: '2026-10-09T21:00:00Z', avantVersion: 'v561', facteurValeur: 1 / 3,
      proprietaire: 'A', statut: 'établi',
      source: 'Yahoo Finance : split 1:3 du 06/10/2026 ; snapshots des 07, 08 et 09/10 à 59 526 / 57 047 / 54 598 € pour ETHA, contre 20 015 € le 06/10' },
  ],
  // v623 — shares bought on 03, 07, 10 and 11/12, missing from the snapshots of 04-12/12 (written with the
  // data.js of 30/11, same positions with fewer shares): value scaled by the share count from the day the
  // IBKR cash relevé debits them (18:00 Dubai cut), never on a snapshot written after the v623 data.js.
  titresIbkrDecembre: [
    { titre: 'IBIT', libelle: 'IBIT (+400 le 03/12)', du: '2026-12-03', au: '2026-12-13', captureApres: '2026-12-03T14:00:00Z', captureAvant: '2026-12-13T06:00:00Z',
      facteurValeur: 1600 / 1200, coutAjouteEUR: 10673.08, proprietaire: 'A', statut: 'établi', source: 'Connecteur IBKR : 400 IBIT à 28,93 USD le 03/12 (11 574 USD, EURUSD 1,08441)' },
    { titre: 'NVDA', libelle: 'NVDA (+50 le 07/12)', du: '2026-12-07', au: '2026-12-13', captureApres: '2026-12-07T14:00:00Z', captureAvant: '2026-12-10T14:00:00Z',
      facteurValeur: 170 / 120, coutAjouteEUR: 6033.76, proprietaire: 'A', statut: 'établi', source: 'Connecteur IBKR : 50 NVDA à 130,57 USD le 07/12 (6 529,50 USD, EURUSD 1,08216)' },
    { titre: 'NVDA', libelle: 'NVDA (+100 les 07 et 10/12)', du: '2026-12-10', au: '2026-12-13', captureApres: '2026-12-10T14:00:00Z', captureAvant: '2026-12-13T06:00:00Z',
      facteurValeur: 220 / 120, coutAjouteEUR: 11820.76, proprietaire: 'A', statut: 'établi', source: 'Connecteur IBKR : + 50 NVDA à 126,045 USD le 10/12 (6 303,25 USD, EURUSD 1,08921)' },
    { titre: 'VWCE.DE', libelle: 'VWCE (+50 le 07/12)', du: '2026-12-07', au: '2026-12-13', captureApres: '2026-12-07T14:00:00Z', captureAvant: '2026-12-11T14:00:00Z',
      facteurValeur: 220 / 170, coutAjouteEUR: 8352.17, proprietaire: 'A', statut: 'établi', source: 'Connecteur IBKR : 50 VWCE à 166,96 € le 07/12' },
    { titre: 'VWCE.DE', libelle: 'VWCE (+150 les 07 et 11/12)', du: '2026-12-11', au: '2026-12-13', captureApres: '2026-12-11T14:00:00Z', captureAvant: '2026-12-13T06:00:00Z',
      facteurValeur: 320 / 170, coutAjouteEUR: 24522.25, proprietaire: 'A', statut: 'établi', source: 'Connecteur IBKR : + 100 VWCE à 161,62 € le 11/12' },
  ],
  // v620 — positions bought on 18 and 20/11, absent from the snapshots of 19-24/11 (written with the
  // data.js of 11/11). Added at the close of each snapshot's reference day; rows that already carry
  // them (from 25/11) are left untouched. Closes: IBKR price history (NVDA), site price store (ANAU).
  titresIbkrNovembre: [
    { ajoutTitre: 'NVDA', libelle: 'NVDA (120 achetées le 18/11)', parts: 120, devise: 'USD', achatLe: '2026-11-18',
      coutEUR: 16492.26, du: '2026-11-18', au: '2026-11-25', proprietaire: 'A', statut: 'établi',
      cours: { '2026-11-18': 150.96, '2026-11-19': 145.98, '2026-11-20': 125.53, '2026-11-23': 165.05, '2026-11-24': 155.38 },
      source: 'Connecteur IBKR : achat du 18/11 (18 101,57 USD au taux 1,09758) ; clôtures IBKR' },
    { ajoutTitre: 'ANAU.PA', libelle: 'ANAU (500 achetées le 20/11)', parts: 500, devise: 'EUR', achatLe: '2026-11-20',
      coutEUR: 10027.51, du: '2026-11-20', au: '2026-11-25', proprietaire: 'A', statut: 'établi',
      cours: { '2026-11-20': 20.37, '2026-11-23': 21.435, '2026-11-24': 20.68 },
      source: 'Connecteur IBKR : achat du 20/11 (10 022,50 + 5,01) ; clôtures du stock de prix du site' },
  ],
};

// ════════════════════════════════════════════════════════════
// FONDS DE TIERS ET FRAIS — ce qui traverse les comptes sans être du patrimoine (v551)
// ════════════════════════════════════════════════════════════
// Un crédit sur un compte n'est pas un revenu, et un écart de quelques euros n'est pas une
// créance. Ce registre nomme les cas connus, dit où l'argent se trouve et ce que le patrimoine
// doit en faire. Règle : si un montant appartenant à un tiers se trouve dans un solde suivi ici,
// il DOIT porter une contrepartie du même montant (`contrepartieEUR` ≠ 0), sinon il gonfle le
// patrimoine. Tant qu'il n'est pas encaissé sur un compte suivi, il n'y a rien à neutraliser —
// mais la ligne reste, pour que personne ne le rajoute par erreur en revenu.
export const FONDS_DE_TIERS = [
  {
    id: 'RTL-AZARKAN',
    libelle: 'Facturation RTL — part revenant à Azarkan',
    montant: 28900, devise: 'EUR',
    proprietaire: 'Mohammed Azarkan',
    nature: 'encaissement client destiné à un tiers',
    // Facture INVRTL020 du 03/09/2026, échéance 03/10/2026 : prestation SAP réalisée par
    // Azarkan chez RTL, facturée par Amine puis reversée. Sur les 116 450 € facturés à RTL en
    // 2026, 87 550 € sont encaissés et ces 28 900 € ne le sont pas encore.
    source: 'Notion « Augustin (AZCS) — mission RTL » + facture INVRTL020 (03/09/2026)',
    dansUnSoldeSuivi: false,   // pas encore encaissé — vérifié le 28/09/2026
    contrepartieEUR: 0,        // à passer à −28 900 le jour où l'encaissement entre dans un solde
    jamaisEnRevenu: true,      // ni revenu personnel, ni facturation au sens du pont 2048
    verifieLe: '2026-09-28',
  },
];

// Écarts de règlement récurrents : leur nature est connue, ils ne créent donc ni créance ni
// « écart inexpliqué ». Les frais sont une charge déjà subie par la trésorerie.
export const ECARTS_DE_REGLEMENT = [
  {
    id: 'IGAL-FRAIS-PAIEMENT',
    libelle: 'Écarts de 25 € sur les règlements Igal',
    montant: 25, devise: 'EUR',
    classification: 'frais bancaires et de paiement international',
    explication: 'Frais de paiement international facturés par Igal : le virement arrive minoré de 25 €.',
    estUneCreance: false,
    estUnRevenu: false,
    estUnEcartInexplique: false,
    verifieLe: '2026-09-28',
  },
];

export const VILLEJUIF_CONSTRAINTS = {
  summary: 'Revente dans les 5 ans suivant l\'achèvement réel : le gain contractuel positif est restitué à SADEV 94 (acte p.18)',
  // Livraison : UNE date contractuelle sourcée ; toute autre date est un scénario, et le dit.
  livraison: {
    contractuelle: '2028-06',
    scenarioNonVerifie: '2028-09',
    source: 'Acte du 05/06/2026, p.8 (le contrat de réservation du 20/06/2025 annonçait le 1er trimestre 2028)',
  },
  // Jalons des prêts LCL (tableaux d'amortissement du 03/07/2026).
  echeancier: [
    { pret: 'P1', date: '2028-11', nature: 'interets', note: 'premières échéances d\'intérêts (345,70 €, intérêts différés compris)' },
    { pret: 'P2', date: '2028-11', nature: 'amortissement', note: 'premier amortissement (124,25 €)' },
    { pret: 'P1', date: '2029-02', nature: 'amortissement', note: 'premier amortissement (345,70 € sur le capital tiré)' },
  ],
  constraints: [
    {
      dispositif: 'Restitution des avantages en cas de revente anticipée',
      reference: 'Acte authentique du 05/06/2026, p.17-18',
      beneficiaire: 'SADEV 94 (aménageur de la ZAC Aragon), à la demande de la commune de Villejuif',
      obligation: 'Restituer à SADEV 94 le gain contractuel positif en cas de revente dans les 5 ans suivant la date réelle d\'achèvement',
      // Aucune date écrite en dur : la fenêtre part de l'achèvement RÉEL, inconnu à ce jour. Le moteur
      // la calcule (sadevFenetre) et la présente comme provisoire tant qu'elle repose sur la date contractuelle.
      dateDebut: null,
      dateFin: null,
      fenetre: 'date réelle d\'achèvement + 5 ans',
      penalite: 'Restitution du gain calculé à SADEV 94 sous 15 jours — la clause ne prévoit ni pénalité forfaitaire, ni séquestre, ni formalité par lettre recommandée',
      details: [
        'Gain = prix de revente TTC − prix d\'achat TTC indexé sur l\'indice INSEE du coût de la construction',
        'Indice de base : dernier connu à la signature (ICC T4 2025 = 2 058, publié le 26/03/2026) ; indice de révision : dernier publié au jour de la revente',
        'Il est aussi tenu compte des travaux de l\'acquéreur hors prix, des frais d\'acquisition acquittés et de l\'impôt sur la plus-value dû',
        'Sans gain positif, l\'obligation est éteinte de plein droit',
        'Le notaire chargé de la revente doit être informé de la clause',
        'Le prix « a pu être minoré » grâce à la Ville et à SADEV 94 (p.18) : l\'acte ne chiffre aucune remise',
        'Aucune obligation de résidence principale ni durée minimale d\'occupation relevée ; aucune interdiction durable de louer',
        'Avant paiement intégral du prix : ni jouissance ni bail sans accord écrit du vendeur (p.8)',
        'Revente avant la livraison : hypothèse opérationnelle ou juridique à confirmer — non démontrée par l\'acte inspecté',
      ],
      exonerations: [
        'Mobilité ou mutation professionnelle dûment justifiée à plus de 30 km (acquéreur, conjoint ou partenaire)',
        'Chômage de l\'acquéreur, de son conjoint ou de son partenaire',
        'Modification grave de la situation familiale : décès, divorce, séparation, dissolution de PACS',
        'Incapacité ou invalidité permanente',
        'Naissance gémellaire',
      ],
      reserve: 'Portée juridique à faire qualifier par un professionnel avant toute décision de revente',
      status: 'actif',
    },
  ],
  // Droit de préemption : VÉRIFIÉ ET ÉCARTÉ (art. L 213-1 b, vente d'immeuble à construire ; p.42).
  preemption: null,
};
// v440 — VILLEJUIF_REGIMES supprimé : dispositif Jeanbrun non retenu (loyer plafonné
// 1 215€ vs 1 700€ marché), section comparative retirée de la fiche. Historique : git ≤ v439.


// ════════════════════════════════════════════════════════════
// HISTORIQUE PATRIMOINE — Points manuels + dernier point live
// Le dernier point (coupleNW/amineNW/nezhaNW = null) est rempli
// dynamiquement par engine.js avec les valeurs actuelles.
// Pour ajouter un point : insérer AVANT la dernière ligne.
// ════════════════════════════════════════════════════════════
// NW_HISTORY: Removed invented historical data (v150)
// This array should be populated with real historical net worth snapshots
// Structure: [{ date: 'YYYY-MM', coupleNW, amineNW, nezhaNW, note? }, ...]
// ════════════════════════════════════════════════════════════
export const NW_HISTORY = [];

// ════════════════════════════════════════════════════════════
// HISTORIQUE EQUITY — Portfolio actions mensuel (Degiro + ESPP + IBKR)
// Source: Rapports annuels Degiro (points annuels vérifiés),
//         ESPP lots (dates exactes), IBKR deposits/NAV (2025+)
// Points année-end = valeurs exactes des rapports PDF
// Points intermédiaires = interpolation linéaire
// Format: { date: 'YYYY-MM-DD', degiro, espp, ibkr, total, note? }
//   degiro = portfolio Degiro + cash Flatex (EUR)
//   espp = shares × ACN price approximatif (EUR)
//   ibkr = NAV IBKR approx (EUR), 0 avant avril 2025
//   total = degiro + espp + ibkr
//   degiro inclut Flatex cash (ex: dec 2020 = 30117.82 portefeuille + 1940.01 Flatex = 32058)
// ════════════════════════════════════════════════════════════
export const EQUITY_HISTORY = [
  // v585 — colonne `pea` : PEA Boursorama (juil. 2021 → mars 2025), valeur de fin de mois = titres aux
  // cours de clôture Yahoo (ajustés sur les cours exécutés pour Atos et Worldline) + liquidités
  // reconstituées (versements estimés, avis d'opéré, dividendes estimés). `total` l'inclut.
  // ── 2020 ── (Degiro ouvert, premiers trades)
  // Dépôts exacts: 3 × 8524.34 = 25573.02 EUR (back-calculé rapports annuels)
  // Points vérifiés: 2020-12 (portefeuille 30117.82 + Flatex 1940.01 = 32058)
  { date: '2020-01-31', degiro: 8500,   espp: 14440, ibkr: 0, total: 22940,  note: '1er dépôt Degiro (8.5K) — 14/01' },
  { date: '2020-02-29', degiro: 17000,  espp: 13832, ibkr: 0, total: 30832,  note: '2ème dépôt Degiro — 20/02' },
  { date: '2020-03-31', degiro: 22000,  espp: 10875, ibkr: 0, total: 32875,  note: '3ème dépôt 09/03 (25.6K total) — COVID crash' },
  { date: '2020-04-30', degiro: 23500,  espp: 12160, ibkr: 0, total: 35660,  note: 'Début recovery COVID' },
  { date: '2020-05-31', degiro: 25000,  espp: 15675, ibkr: 0, total: 40675,  note: 'ESPP lot 6 (19 sh)' },
  { date: '2020-06-30', degiro: 26500,  espp: 16625, ibkr: 0, total: 43125 },
  { date: '2020-07-31', degiro: 27500,  espp: 17290, ibkr: 0, total: 44790 },
  { date: '2020-08-31', degiro: 28000,  espp: 18525, ibkr: 0, total: 46525 },
  { date: '2020-09-30', degiro: 28500,  espp: 17765, ibkr: 0, total: 46265 },
  { date: '2020-10-31', degiro: 29000,  espp: 20165, ibkr: 0, total: 49165,  note: 'ESPP lot 5 (14 sh)' },
  { date: '2020-11-30', degiro: 30500,  espp: 21255, ibkr: 0, total: 51755 },
  { date: '2020-12-31', degiro: 32050,  espp: 22563, ibkr: 0, total: 54613,  note: 'Relevé de portefeuille DEGIRO au 31/12/2020 : 32 050,33 € (titres 30 117,19 + cash et fonds monétaire 1 933,14)' },

  // ── 2021 ── (Trading actif, LVMH/Europcar/FedEx gros gains, ESPP continue)
  // Points vérifiés: 2021-12 (portefeuille 29907.67 + Flatex 46.81, retrait 15669)
  { date: '2021-01-31', degiro: 31500,  espp: 22890, ibkr: 0, total: 54390 },
  { date: '2021-02-28', degiro: 31200,  espp: 24525, ibkr: 0, total: 55725 },
  { date: '2021-03-31', degiro: 30800,  espp: 24525, ibkr: 0, total: 55325 },
  { date: '2021-04-30', degiro: 30500,  espp: 29140, ibkr: 0, total: 59640,  note: 'ESPP lot 4 (15 sh)' },
  { date: '2021-05-31', degiro: 30200,  espp: 29760, ibkr: 0, total: 59960 },
  { date: '2021-06-30', degiro: 22000,  espp: 31000, ibkr: 0, total: 53000,  note: 'Ventes EUCAR/LVMH — retrait 15.7K' },
  { date: '2021-07-31', degiro: 21000,  espp: 32240, ibkr: 0, pea: 12702, total: 65942 },
  { date: '2021-08-31', degiro: 20500,  espp: 33728, ibkr: 0, pea: 27242, total: 81470,  note: 'Achat NVDA 30sh + vente LVMH 16sh' },
  { date: '2021-09-30', degiro: 24000,  espp: 34720, ibkr: 0, pea: 27111, total: 85831 },
  { date: '2021-10-31', degiro: 26000,  espp: 35960, ibkr: 0, pea: 29456, total: 91416 },
  { date: '2021-11-30', degiro: 28000,  espp: 41850, ibkr: 0, pea: 30104, total: 99954,  note: 'ESPP lot 3 (11 sh)' },
  { date: '2021-12-31', degiro: 29954,  espp: 43875, ibkr: 0, pea: 31098, total: 104927,  note: 'Relevé de portefeuille DEGIRO au 31/12/2021 : 29 954,48 € (titres 29 907,67 + cash 46,81)' },

  // ── 2022 ── (Bear market, pas de trades, ESPP continue)
  // Points vérifiés: 2022-12 (portefeuille 16316.15 + Flatex 194.13)
  { date: '2022-01-31', degiro: 28500,  espp: 44835, ibkr: 0, pea: 36991, total: 110326 },
  { date: '2022-02-28', degiro: 27000,  espp: 42630, ibkr: 0, pea: 37146, total: 106776 },
  { date: '2022-03-31', degiro: 25500,  espp: 44835, ibkr: 0, pea: 38321, total: 108656 },
  { date: '2022-04-30', degiro: 24000,  espp: 42630, ibkr: 0, pea: 37563, total: 104193 },
  { date: '2022-05-31', degiro: 22500,  espp: 40425, ibkr: 0, pea: 40693, total: 103618,  note: 'ESPP lot 2 (12 sh)' },
  { date: '2022-06-30', degiro: 21500,  espp: 37485, ibkr: 0, pea: 37548, total: 96533 },
  { date: '2022-07-31', degiro: 20500,  espp: 40500, ibkr: 0, pea: 44011, total: 105011 },
  { date: '2022-08-31', degiro: 19500,  espp: 42000, ibkr: 0, pea: 41496, total: 102996,  note: 'ESPP FRAC 3sh (div reinvested)' },
  { date: '2022-09-30', degiro: 18700,  espp: 36750, ibkr: 0, pea: 40574, total: 96024 },
  { date: '2022-10-31', degiro: 17900,  espp: 38250, ibkr: 0, pea: 43038, total: 99188 },
  { date: '2022-11-30', degiro: 17100,  espp: 40500, ibkr: 0, pea: 49999, total: 107599 },
  { date: '2022-12-31', degiro: 16505,  espp: 37500, ibkr: 0, pea: 46428, total: 100433,  note: 'Relevé de portefeuille DEGIRO au 31/12/2022 : 16 505,27 € (titres 16 316,14 + cash 189,13)' },

  // ── 2023 ── (SAP+NVDA vendus, VOLTA perte, ESPP lot final)
  // Points vérifiés: 2023-12 (portefeuille 29971.39 + Flatex 70.51, retrait 5755)
  { date: '2023-01-31', degiro: 17000,  espp: 37296, ibkr: 0, pea: 53677, total: 107973 },
  { date: '2023-02-28', degiro: 17500,  espp: 38385, ibkr: 0, pea: 53532, total: 109417 },
  { date: '2023-03-31', degiro: 15500,  espp: 37500, ibkr: 0, pea: 57401, total: 110401,  note: 'VOLTA liquidé (-4183)' },
  { date: '2023-04-30', degiro: 18000,  espp: 39855, ibkr: 0, pea: 60087, total: 117942 },
  { date: '2023-05-31', degiro: 20000,  espp: 45925, ibkr: 0, pea: 58091, total: 124016,  note: 'ESPP lot 1 final (17 sh) — 167 sh total' },
  { date: '2023-06-30', degiro: 22000,  espp: 45925, ibkr: 0, pea: 61046, total: 128971 },
  { date: '2023-07-31', degiro: 22500,  espp: 47595, ibkr: 0, pea: 64785, total: 134880,  note: 'Vente SAP+NVDA partielles' },
  { date: '2023-08-31', degiro: 24000,  espp: 48430, ibkr: 0, pea: 61075, total: 133505 },
  { date: '2023-09-30', degiro: 25500,  espp: 46760, ibkr: 0, pea: 56024, total: 128284 },
  { date: '2023-10-31', degiro: 27000,  espp: 45925, ibkr: 0, pea: 54389, total: 127314 },
  { date: '2023-11-30', degiro: 28500,  espp: 50100, ibkr: 0, pea: 57390, total: 135990 },
  { date: '2023-12-31', degiro: 30042,  espp: 52605, ibkr: 0, pea: 58931, total: 141578,  note: 'Rapport annuel: Degiro 29971.39 + Flatex 70.51' },

  // ── 2024 ── (NVDA explose, pas de trades, dividendes seulement)
  // Points vérifiés: 2024-12 (portefeuille 77802.18 + Flatex 217.51)
  { date: '2024-01-31', degiro: 34000,  espp: 53440, ibkr: 0, pea: 60460, total: 147900 },
  { date: '2024-02-29', degiro: 38000,  espp: 55110, ibkr: 0, pea: 67006, total: 160116 },
  { date: '2024-03-31', degiro: 42000,  espp: 56780, ibkr: 0, pea: 66041, total: 164821 },
  { date: '2024-04-30', degiro: 44500,  espp: 54275, ibkr: 0, pea: 62388, total: 161163 },
  { date: '2024-05-31', degiro: 49000,  espp: 54275, ibkr: 0, pea: 60318, total: 163593 },
  { date: '2024-06-30', degiro: 54000,  espp: 46760, ibkr: 0, pea: 59299, total: 160059,  note: 'NVDA split 10:1 (juin)' },
  { date: '2024-07-31', degiro: 58000,  espp: 48430, ibkr: 0, pea: 55756, total: 162186 },
  { date: '2024-08-31', degiro: 62000,  espp: 51770, ibkr: 0, pea: 65614, total: 179384 },
  { date: '2024-09-30', degiro: 66000,  espp: 53440, ibkr: 0, pea: 70115, total: 189555 },
  { date: '2024-10-31', degiro: 70000,  espp: 54275, ibkr: 0, pea: 64728, total: 189003 },
  { date: '2024-11-30', degiro: 74000,  espp: 56780, ibkr: 0, pea: 62007, total: 192787 },
  { date: '2024-12-31', degiro: 78020,  espp: 57615, ibkr: 0, pea: 68224, total: 203859,  note: 'Rapport annuel: Degiro 77802.18 + Flatex 217.51' },

  // ── 2025 ── (Liquidation Degiro → IBKR, gros flush août)
  { date: '2025-01-31', degiro: 70518,  espp: 55110, ibkr: 0, pea: 75771,      total: 201399,  note: 'Positions du relevé 31/12/2024 valorisées aux clôtures du 31/01/2025 (NVDA 120,07 · INFY 21,95 · SPOT 548,55 · DIS 113,06 ; EUR/USD 1,0397) + 222,83 € de cash' },
  { date: '2025-02-28', degiro: 72071,  espp: 56780, ibkr: 0, pea: 73969,      total: 202820,  note: 'Après les ventes DIS et SPOT du 27/02 : NVDA 540 à 124,92 + INFY 300 à 20,10 (EUR/USD 1,0395) + 1 376,46 € de cash' },
  { date: '2025-03-31', degiro: 59160,  espp: 57615, ibkr: 0, pea: 0,      total: 116775,  note: 'NVDA 540 à 108,38 + INFY 300 à 18,25 (EUR/USD 1,0819) ; cash ramené à 3,78 € après le retrait de 1 903 € du 04/03. La v550 portait 78 000 € : la chute de NVIDIA du 1er trimestre 2025 manquait à l\'historique' },
  { date: '2025-04-30', degiro: 0,      espp: 51770, ibkr: 10000,  total: 61770,   note: 'Clôture Degiro — IBKR ouvert (10K)' },
  { date: '2025-05-31', degiro: 0,      espp: 54275, ibkr: 20000,  total: 74275 },
  { date: '2025-06-30', degiro: 0,      espp: 53440, ibkr: 35000,  total: 88440 },
  { date: '2025-07-31', degiro: 0,      espp: 53440, ibkr: 50000,  total: 103440 },
  { date: '2025-08-31', degiro: 0,      espp: 55110, ibkr: 135000, total: 190110,  note: 'Flush 108K vers IBKR' },
  { date: '2025-09-30', degiro: 0,      espp: 55945, ibkr: 180000, total: 235945 },
  { date: '2025-10-31', degiro: 0,      espp: 56780, ibkr: 210000, total: 266780 },
  { date: '2025-11-30', degiro: 0,      espp: 35992, ibkr: 190739, total: 226731,  note: 'v622 — PA IBKR 28/11/2025 : NAV 221 255 USD / EURUSD 1.15999 ; espp = 167 ACN × 250.0 $ ; avant : espp 57 615, ibkr 220 000 (estimations)' },
  { date: '2025-12-31', degiro: 0,      espp: 38142, ibkr: 209472, total: 247614,  note: 'v622 — PA IBKR 31/12/2025 : NAV 246 073 USD / EURUSD 1.17473 ; espp = 167 ACN × 268.3 $ ; avant : espp 58 450, ibkr 200 000 (estimations) ; IPO SGTM non incluse ici' },

  // ── 2026 ── (données live à partir d'ici)
  // espp = (Amine 167 + Nezha 40) × ACN_USD / fx_EURUSD + cash (€2000 + $109.56)
  { date: '2026-01-31', degiro: 0,      espp: 36795, ibkr: 202549, total: 239344,  note: 'v622 — PA IBKR 30/01 : NAV 242 364 USD / EURUSD 1.19657 ; espp = 167 ACN × 263.64 $ ; avant : espp 53 855, ibkr 190 000 (estimations)' },
  { date: '2026-02-28', degiro: 0,      espp: 29532, ibkr: 203693, total: 233225,  note: 'v622 — PA IBKR 27/02 : NAV 240 419 USD / EURUSD 1.1803 ; espp = 167 ACN × 208.72 $ ; avant : espp 43 700, ibkr 180 000 (estimations)' },
  { date: '2026-03-31', degiro: 0,      espp: 28896, ibkr: 187042, total: 215938,  note: 'v622 — PA IBKR 31/03 : NAV 214 350 USD / EURUSD 1.146 ; espp = 167 ACN × 198.29 $ ; avant : espp 37 757, ibkr 187 700 (estimations)' },
  { date: '2026-04-30', degiro: 0,      espp: 25542, ibkr: 195463, total: 221005,  note: 'v622 — PA IBKR 30/04 : NAV 228 393 USD / EURUSD 1.16847 ; espp = 167 ACN × 178.71 $' },
  { date: '2026-05-31', degiro: 0,      espp: 26810, ibkr: 195137, total: 221947,  note: 'v622 — PA IBKR 29/05 : NAV 227 389 USD / EURUSD 1.16528 ; espp = 167 ACN × 187.07 $' },
  { date: '2026-06-30', degiro: 0,      espp: 18194, ibkr: 186986, total: 205180,  note: 'v622 — PA IBKR 30/06 : NAV 213 575 USD / EURUSD 1.1422 ; espp = 167 ACN × 124.44 $' },
  { date: '2026-07-31', degiro: 0,      espp: 24045, ibkr: 192854, total: 216899,  note: 'v622 — PA IBKR 31/07 : NAV 222 235 USD / EURUSD 1.15235 ; espp = 167 ACN × 165.92 $' },
  { date: '2026-08-31', degiro: 0,      espp: 27345, ibkr: 215689, total: 243034,  note: 'v622 — PA IBKR 31/08 : NAV 249 962 USD / EURUSD 1.1589 ; espp = 167 ACN × 189.76 $' },
  { date: '2026-09-30', degiro: 0,      espp: 27002, ibkr: 211274, total: 238276,  note: 'v622 — PA IBKR 30/09 : NAV 239 602 USD / EURUSD 1.13408 ; espp = 167 ACN × 183.37 $' },
  { date: '2026-10-31', degiro: 0,      espp: 38565, ibkr: 213431, total: 251996,  note: 'v622 — PA IBKR 30/10 : NAV 281 802 USD / EURUSD 1.11828 ; espp = 167 ACN × 258.24 $ ; ACN chez IBKR depuis le 28/10, retranché de la NAV' },
  { date: '2026-11-30', degiro: 0,      espp: 35904, ibkr: 252767, total: 288671,  note: 'v622 — PA IBKR 30/11 : NAV 313 979 USD / EURUSD 1.08767 ; espp = 167 ACN × 233.84 $ ; ACN chez IBKR depuis le 28/10, retranché de la NAV' },
];

// ════════════════════════════════════════════════════════════
// TAUX WHT (Withholding Tax) — Retenue à la source par pays
// ════════════════════════════════════════════════════════════
// WHT = impôt retenu automatiquement par le pays émetteur
// Applicable aux dividendes pour résident fiscal UAE
//
// CONTEXTE AMINE (résident fiscal UAE):
// - UAE: 0% impôt sur revenus → aucune imposition supplémentaire
// - MAIS: WHT prélevée à la source dans chaque pays
// - Plus-values: généralement 0% WHT partout
// - Stratégie: minimiser les dividendes, maximiser plus-values
// - Note: WHT France 30% très lourd → préférer vente plutôt que dividendes
//
// CONVENTIONS FISCALES (double imposition):
// - France: 30% (pas de convention FR-UAE, taux droit commun)
// - Allemagne: 26.375% (convention FR-DE, via Xetra)
// - USA: 15% (convention FR-USA, requiert W-8BEN)
// - Japon: 15% (convention FR-JP)
// - Maroc: 15% (convention FR-MA)
// - Crypto: 0% (les ETFs spot ne distribuent pas)
//
// IMPACT FISCAL:
// - Non-résident UAE ne peut PAS récupérer le WHT
// - Impôt effectif = WHT payée au pays × 1.0 (perte sèche)
// - Exemple: divid France 100€ → 30€ WHT → net 70€ crédité
// ════════════════════════════════════════════════════════════
export const WHT_RATES = {
  france: 0.25,       // 25% WHT effectif IBKR (BUG-024: vérifié vs costs[] réels — 30.50/122, 52.50/210 = 25%)
  netherlands: 0.15,  // v493 (audit) — Airbus SE a son siège aux Pays-Bas bien qu'elle cote à Paris :
                      // la retenue suit le pays de SOURCE du dividende, pas la place de cotation.
                      // Vérifié sur le versement du 23/04/2026 : 640 € brut − 96 € = 15 %.
  germany: 0.26375,   // 26.375% WHT (convention FR-DE, Xetra)
  us: 0.30,           // 30% WHT (BUG-024: UAE résident, pas de W-8BEN → taux plein 30%, vérifié QQQM 5.50/18.33)
  japan: 0.15,        // 15% WHT (convention FR-JP)
  crypto: 0,          // ETFs crypto = 0% (pas de distribution)
  world: 0,           // ETF monde capitalisant (VWCE) : aucune distribution ⇒ aucune retenue visible (la retenue interne au fonds est déjà dans son cours)
  morocco: 0.15,      // 15% WHT (convention FR-MA)
};

// ════════════════════════════════════════════════════════════
// RENDEMENTS DIVIDENDES — Yield annualisé par position
// ════════════════════════════════════════════════════════════
// Dividend yield estimé = DPS annuel / cours action × 100
// Format: annualisé décimal (ex: 0.034 = 3.4% de rendement annuel)
//
// Utilisation:
// - Projection revenus passifs des actions détenues
// - Calcul rendement portefeuille
// - Comparaison allocation secteurs
//
// SOURCES & MISE À JOUR:
// - Annonces d'IR (investor relations) des sociétés
// - Consensus analystes (Bloomberg, Yahoo Finance)
// - Historique dividendes (5 ans) pour moyenne pondérée
// - Mise à jour: 1x par trimestre (après annonces dividendes)
// - Dernière vérification: 8 mars 2026
//
// NOTES:
// - Rendements variables en fonction du cycle dividende
// - Certaines entreprises (Hermès, SAP) versent peu en dividendes
// - ETFs crypto (IBIT, ETHA) ne versent PAS de dividendes
// ════════════════════════════════════════════════════════════
export const DIV_YIELDS = {
  // ── Actions CAC 40 / Européennes ──
  'AIR.PA': 0.012,    // Airbus ~1.2% (croissance vs dividendes)
  'BN.PA': 0.034,     // Danone ~3.4%
  // DG.PA (Vinci) removed — fully sold 2026-04-08 (BUG-026)
  'FGR.PA': 0.045,    // Eiffage ~4.5% (parmi les plus hauts rendements)
  'MC.PA': 0.017,     // LVMH ~1.7% (croissance > dividendes)
  'OR.PA': 0.016,     // L'Oréal ~1.6% (croissance > dividendes)
  'P911.DE': 0.024,   // Porsche ~2.4%
  'RMS.PA': 0.008,    // Hermès ~0.8% (très faible, croissance priori)
  'SAN.PA': 0.041,    // Sanofi ~4.1%
  'SAP.DE': 0.010,    // SAP SE ~1.0% (Xetra, faible historique)
  '4911.T': 0.020,    // Shiseido ~2.0% (JPY)
  'IBIT': 0,          // iShares Bitcoin — PAS de dividendes (ETF spot)
  'ETHA': 0,          // iShares Ethereum — PAS de dividendes (ETF spot)
  'VWCE.DE': 0,       // Vanguard FTSE All-World Acc — capitalisant, AUCUNE distribution
  'MWRD.PA': 0,       // Amundi Core MSCI World Acc — capitalisant, AUCUNE distribution
  'SXR8.DE': 0,       // iShares Core S&P 500 Acc — capitalisant, AUCUNE distribution
  'ANAU.PA': 0,       // v613 — BNP Paribas Easy Nasdaq 100 USD Acc — capitalisant, AUCUNE distribution
  'NVDA': 0,          // v613 — NVIDIA : dividende symbolique (0,01 USD/trimestre, ≈ 0,02 %), négligé
  'GOOGL': 0.003,     // v622 — Alphabet ~0,3 % (0,84 USD/an estimé sur ~290 USD) — à vérifier
  'IBKR': 0,          // v622 — fraction d'action de Nezha, dividende négligé
};

// ════════════════════════════════════════════════════════════
// CALENDRIER DIVIDENDES — DPS, ex-dates, fréquences
// ════════════════════════════════════════════════════════════
// Utilisé pour:
// - Projections revenus dividendes
// - Calcul WHT (withholding tax) à venir
// - Planification fiscale (vente avant ex-date si souhaité)
// - Alertes deadline action
//
// Structure (v303 — schema étendu avec statut de confirmation) :
//   ticker: {
//     dps:       number — dividende par action, devise native de l'action
//     exDates:   Array<string | ExDateObj> — dates ex-dividende à venir
//                  string 'YYYY-MM-DD' (format legacy, tout hérite de `confirmed`)
//                  OR ExDateObj = {
//                    date:      'YYYY-MM-DD',
//                    confirmed?: boolean       — true = annonce officielle publique
//                                                 (AGM, press release, rapport annuel).
//                                                 false/absent = projection basée sur
//                                                 le DPS et le calendrier de l'an passé.
//                    dps?:      number         — override ponctuel du DPS top-level
//                    note?:     string         — note spécifique à cette échéance
//                  }
//     frequency: 'annual' | 'semi-annual' | 'quarterly' | 'none'
//     confirmed: boolean (optionnel) — valeur par défaut appliquée à chaque date
//                string (exDates) ou à chaque ExDateObj sans `confirmed` explicite.
//                true   → badge vert "✓ confirmé" dans le tableau Dividendes
//                false  → badge gris "⏳ projeté" (défaut si omis)
//     source:    string (optionnel) — provenance de la confirmation. Ex:
//                "Airbus AGM press release 2026-03-12", "Rapport annuel FY2025".
//                Sert de trace d'audit quand on marque `confirmed: true`.
//     note:      string (optionnel) — contexte général sur l'entrée
//   }
//
// MISE À JOUR:
// - Sources confirmation: communiqué de presse résultats annuels + annonce AGM
// - Fréquence: vérifié 1x par mois (nouveau dividende annoncé)
// - Dernière vérification: 17 avril 2026 (v303 — ajout flag `confirmed`)
//
// Contexte v303 : tous les dividendes CAC 40 avec ex-date dans les ~30 prochains
// jours (AGM saison avril-mai 2026) sont marqués confirmed=true car leurs
// résultats annuels ont été publiés en février-mars 2026 et les dividendes
// votés à l'AGM d'avril. Shiseido (juin) confirmé via rapport annuel FY mars 26.
// ════════════════════════════════════════════════════════════
export const DIV_CALENDAR = {
  // DG.PA removed — fully sold 2026-04-08 (BUG-026)
  'FGR.PA':  { dps: 4.80,  exDates: ['2026-05-20'], frequency: 'annual', confirmed: true, source: 'Eiffage résultats annuels 2025 (mars 2026)' },
  'BN.PA':   { dps: 2.25,  exDates: ['2026-05-04'], frequency: 'annual', confirmed: true, source: 'Danone AGM 25 avril 2026' },
  'AIR.PA':  { dps: 2.00,  exDates: ['2026-04-22'], frequency: 'annual', confirmed: true, source: 'Airbus AGM 15 avril 2026' },
  'P911.DE': { dps: 0.82,  exDates: ['2026-05-22'], frequency: 'annual', confirmed: true, source: 'Porsche AG résultats FY2025 (mars 2026)' },
  // v596 — un acompte et un solde ont des montants différents : `dps` par date. Les dates à venir
  // non annoncées portent `estimee: true` (badge « estimée » dans le tableau, jamais « confirmé »).
  'MC.PA':   { dps: 13.00, exDates: [
                 { date: '2026-04-28', dps: 7.50, note: 'solde' },
                 { date: '2026-12-02', dps: 5.50, estimee: true, confirmed: false,
                   note: 'acompte 5,50 € — v623 : versé (165 € nets le 04/12, déduit du solde EUR du connecteur)' },
               ], frequency: 'semi-annual',
               confirmed: true, source: 'LVMH AGM 16 avril 2026',
               note: 'Solde 7.50€ avr (confirmé) + acompte 5.50€ déc (projeté)' },
  'OR.PA':   { dps: 7.20,  exDates: ['2026-04-29'], frequency: 'annual', confirmed: true, source: 'L\'Oréal AGM 22 avril 2026' },
  'SAN.PA':  { dps: 4.12,  exDates: ['2026-05-04'], frequency: 'annual', confirmed: true, source: 'Sanofi AGM 30 avril 2026' },
  'RMS.PA':  { dps: 16.00, exDates: [
                 { date: '2026-02-16', dps: 5.00, note: 'acompte 5 € (avis BALO du 11/03/2026)' },
                 { date: '2026-05-06', dps: 11.00, note: 'solde (total 16 € − acompte 5 €) — date et montant à revérifier' },
               ], frequency: 'semi-annual',
               confirmed: true, source: 'Hermès AGM 29 avril 2026',
               note: 'Solde ~12€ mai (confirmé) + acompte ~4€ fév (déjà passé)' },
  'SAP.DE':  { dps: 2.50,  exDates: ['2026-05-06'], frequency: 'annual', confirmed: true, source: 'SAP AGM 8 mai 2026' },
  '4911.T':  { dps: 30,    exDates: [
                 { date: '2026-06-28', dps: 20 },
                 { date: '2026-12-29', dps: 10, estimee: true, confirmed: false,
                   note: 'fin d\'exercice (enregistrement au 31/12) — date et montant à confirmer' },
               ], frequency: 'semi-annual',
               confirmed: true, source: 'Shiseido FY2025 results (mars 2026)',
               note: 'Final ¥20 juin + interim ¥10 déc' },
  'IBIT':    { dps: 0,     exDates: [], frequency: 'none', confirmed: true },
  'ETHA':    { dps: 0,     exDates: [], frequency: 'none', confirmed: true },
  'VWCE.DE': { dps: 0,     exDates: [], frequency: 'none', confirmed: true, source: 'part capitalisante (Acc) — dividendes réinvestis dans le fonds' },
  'MWRD.PA': { dps: 0,     exDates: [], frequency: 'none', confirmed: true, source: 'part capitalisante (Acc) — dividendes réinvestis dans le fonds' },
  'SXR8.DE': { dps: 0,     exDates: [], frequency: 'none', confirmed: true, source: 'part capitalisante (Acc) — dividendes réinvestis dans le fonds' },
  'ANAU.PA': { dps: 0,     exDates: [], frequency: 'none', confirmed: true, source: 'part capitalisante (Acc) — dividendes réinvestis dans le fonds' },
  'NVDA':    { dps: 0,     exDates: [], frequency: 'none', confirmed: false, note: 'dividende symbolique de 0,01 USD par trimestre (≈ 1,20 USD pour 120 actions), négligé ; dates non relevées' },
  // v622 — GOOGL (40 actions) : dividende trimestriel ; montant et dates de 2025 reconduits, À VÉRIFIER (≈ 34 USD/an bruts).
  'GOOGL':   { dps: 0.84,  exDates: [
                 { date: '2026-12-08', estimee: true, confirmed: false, note: 'date calquée sur le rythme trimestriel (mars, juin, septembre, décembre), à confirmer' },
                 { date: '2027-03-09', estimee: true, confirmed: false },
                 { date: '2027-06-08', estimee: true, confirmed: false },
                 { date: '2027-09-08', estimee: true, confirmed: false },
               ], frequency: 'quarterly', confirmed: false,
               source: 'estimation : 0,21 USD par trimestre (niveau 2025), non revérifié', note: 'montant et dates à confirmer' },
  // v622 — IBKR (0,8906 action, compte de Nezha) : dividende trimestriel négligeable (< 1 USD/an), non suivi.
  'IBKR':    { dps: 0,     exDates: [], frequency: 'none', confirmed: false, note: 'fraction d\'action (0,8906) : dividende < 1 USD par an, négligé' },
};

// ════════════════════════════════════════════════════════════
// IMMO MAROC — Frais d'acquisition & constantes de financement (v306)
// ════════════════════════════════════════════════════════════
// Utilisé par le module "Financement immobilier — Comparateur de scénarios"
// pour modéliser les coûts réels d'achat au Maroc (résidence principale ou
// appart pour la famille).
//
// Sources :
// - ANCFCC (Agence Nationale de la Conservation Foncière) : barèmes officiels
// - Banque Centrale du Maroc : taux crédit immobilier moyens 2025-2026
// - Ordre des Notaires du Maroc : honoraires TTC (TVA 10% sur honoraires HT)
//
// Mise à jour : avril 2026 (v306)
// ════════════════════════════════════════════════════════════
export const IMMO_MAROC_FEES = {
  // Frais d'acquisition cash (tout scénario d'achat) — en % du prix
  droitsEnregistrement: 0.04,          // 4% — "droits de mutation"
  conservationFonciereVente: 0.015,    // 1.5% — enregistrement au titre foncier
  notaireHonoraires: 0.012,            // ~1.2% TTC (honoraires HT × 1.10 TVA, barème dégressif ~1-1.5%)
  // Total "frais cash" ≈ 6.7% du prix
  get fraisCashTotal() {
    return this.droitsEnregistrement + this.conservationFonciereVente + this.notaireHonoraires;
  },

  // Frais spécifiques si crédit bancaire
  fraisDossierBanque: 6000,             // MAD — forfait moyen (plage 3 000-8 000)
  assuranceDIAnnuelle: 0.0035,          // 0.35%/an sur capital restant dû (obligatoire Maroc)

  // Hypothèque — barème progressif ANCFCC
  hypothequeBrackets: [
    { max: 250000,    rate: 0.005 },    // 0.5% sur tranche 0-250K
    { max: 5000000,   rate: 0.015 },    // 1.5% sur tranche 250K-5M
    { max: Infinity,  rate: 0.020 },    // 2% au-delà
  ],
};

// Taux margin IBKR (par devise, mis à jour avril 2026)
// Source : IBKR Margin Rates page, tier "Blended Rate 0-100K" avec spread ~1-1.5% sur benchmark
// €STR (EUR), SOFR (USD), TONA (JPY) = benchmark monétaire quotidien
// v315 (audit) : EUR mis à jour 3.1% → 4.3% (€STR passé à 3.0% en 2025-2026
// + spread 1.3%). L'ancienne valeur 3.1% supposait un €STR 1.6% (niveau 2024).
// À vérifier semestriellement contre la courbe €STR BCE.
// ── Résidence fiscale ────────────────────────────────────────────────────────────────────────
// Elle était AFFIRMÉE en prose dans le bandeau de la page Immobilier (« Résidents fiscaux UAE »),
// au singulier et pour le couple entier, alors que la situation diffère par personne ET dans le
// temps : Nezha est résidente fiscale FRANÇAISE aujourd'hui, et le départ est prévu — c'est
// pourquoi les projections raisonnent en non-résidence.
//
// Deux régimes coexistent donc légitimement : celui d'AUJOURD'HUI et celui des PROJECTIONS. Les
// confondre était l'erreur ; les déclarer ici permet aux écrans de dire lequel ils appliquent.
// `transition` reste null tant que la date n'est pas arrêtée : l'afficher « à confirmer » vaut
// mieux qu'inventer une échéance.
export const RESIDENCE_FISCALE = {
  amine: { actuelle: 'non-resident', pays: 'UAE', projection: 'non-resident', transition: null },
  nezha: { actuelle: 'resident-fr',  pays: 'FR',  projection: 'non-resident', transition: null },
  libelles: {
    'resident-fr':   'résidente fiscale française',
    'non-resident':  'non-résidence fiscale (UAE)',
  },
};

// v573 — tranche 1 IBKR Pro, dérivée de IBKR_CONFIG.marge (source unique, vérifiée le 31/10/2026).
// Avant : 4,3 % / 4,8 % / 1,5 % saisis à la main, le JPY sous-estimé de moitié.
export const MARGIN_RATES = {
  EUR: IBKR_CONFIG.marge.EUR.tiers[0].rate,   // 4,049 %
  USD: IBKR_CONFIG.marge.USD.tiers[0].rate,   // 5,380 %
  JPY: IBKR_CONFIG.marge.JPY.tiers[0].rate,   // 2,663 % — ⚠ risque FX si le yen s'apprécie
};

// ════════════════════════════════════════════════════════════
// PRESETS SCÉNARIOS IMMOBILIERS (v307)
// ════════════════════════════════════════════════════════════
// Scénarios d'achat pré-configurés pour le module "Financement immobilier".
// Chaque preset fournit : label, prix natif, devise, pays, frais d'acquisition.
// Le render convertit automatiquement en MAD pour les calculs internes.
//
// Pour ajouter un preset : pousser un objet ici, aucune autre modif requise.
// ════════════════════════════════════════════════════════════
// v313 — apportRatio explicite par preset (data-driven, plus de règle
// hardcodée côté render).
export const IMMO_PRESETS = [
  { id: 'custom', label: 'Personnalisé', price: null, currency: null, country: null, feesPct: null, apportRatio: null },
  { id: 'marrakech_appart',
    label: 'Appartement à Marrakech',
    price: 2_500_000, currency: 'MAD', country: 'MA',
    feesPct: 0.067, apportRatio: 0.20,
    note: 'Frais Maroc : 4% enregistrement + 1.5% conservation + 1.2% notaire TTC = 6.7%. Apport standard 20%.' },
  { id: 'casa_studio',
    label: 'Studio à Casablanca',
    price: 2_000_000, currency: 'MAD', country: 'MA',
    feesPct: 0.067, apportRatio: 0.20,
    note: 'Même barème Maroc. Prix m² Casa ~15 000-25 000 MAD selon quartier.' },
  { id: 'uae_appart',
    label: 'Appartement aux UAE (Dubai)',
    price: 800_000, currency: 'USD', country: 'AE',
    feesPct: 0.070, apportRatio: 0.50,
    note: 'Frais UAE : DLD 4% + agent 2% + admin 1% ≈ 7%. Crédit expat : apport 50%, taux 4-5%.' },
];

// ════════════════════════════════════════════════════════════
// BUDGET — Dépenses mensuelles fixes & abonnements
// ════════════════════════════════════════════════════════════
// Utilisé pour calcul coût de vie, comparaison revenus/dépenses
// ATTENTION: Crédits immobiliers générés dynamiquement par engine.js
//
// Structure dépense:
//   - label: description lisible
//   - amount: montant numérique
//   - currency: devise (EUR, AED, MAD, USD, JPY)
//   - freq: fréquence ('monthly', 'quarterly', 'yearly')
//   - zone: localisation ('Dubai', 'France', 'Digital')
//   - type: catégorie ('Logement', 'Utilities', 'Abonnements', 'Assurance')
//
// ZONES:
// - Dubai: dépenses UAE (loyer, utilités, assurances voiture)
// - France: dépenses France (assurances propriétés, impôts locaux)
// - Digital: dépenses cloud/SaaS (Claude AI, Spotify, Netflix, YouTube)
//
// TYPES:
// - Logement: loyer + charges
// - Utilities: électricité, eau, gaz, internet
// - Abonnements: services SaaS (Claude, Spotify, Netflix, etc.)
// - Assurance: auto (Cayenne), immo, responsabilité civile
//
// NOTE: Crédits immobiliers (prêts Vitry/Rueil/Villejuif) sont
// générés dynamiquement par engine.js depuis IMMO_CONSTANTS.charges
// (ne pas dupliquer ici pour éviter double-comptage)
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════
// REVENUS MENSUELS (v308) — par source, pour vue Cash-flow consolidé
// ════════════════════════════════════════════════════════════
// Permet de calculer : revenus nets mensuels, taux d'épargne, emergency
// fund ratio (dormant / dépenses), runway si perte revenus.
//
// Structure identique à BUDGET_EXPENSES pour symétrie :
//   - label      : description
//   - amount     : montant
//   - currency   : EUR, AED, MAD, USD (converti via toEUR côté engine)
//   - freq       : 'monthly' | 'yearly'
//   - owner      : 'amine' | 'nezha'
//   - type       : 'Salaire' | 'Facturation' | 'Loyer' | 'Dividende' | 'Autre'
//   - note       : optionnel
//
// MISE À JOUR: mensuelle, après clôture fiscale annuelle, après nouveau contrat.
// Dernière MAJ: avril 2026.
//
// Important: les loyers ne sont PAS comptés ici (déjà modélisés dans immoView
// avec cashflow net loyer-charges-prêt). Les dividendes sont tracés par le
// calendrier WHT dans DIV_CALENDAR (projectedDivEUR dans dividendAnalysis).
// MONTHLY_INCOMES se concentre sur salaires + facturation + revenus actifs
// qui ne sont pas déjà comptés ailleurs.
// v320 — Épargne mensuelle déclarée (EUR).
//
// Pourquoi cette constante ? Les dépenses trackées dans `BUDGET_EXPENSES` sont
// STRICTEMENT les dépenses fixes (logement, utilities, abonnements, assurances).
// Les dépenses variables (courses, loisirs, voyages, restos...) ne sont pas
// trackées. Par conséquent `computeCashFlow().netSavings` surestime largement
// l'épargne réelle (ex: 16 670 €/mois calculés vs 8 000 €/mois réels).
//
// Règle : toute projection long-terme (Financement Immo, Plan & Fiscalité,
// projections 20-25 ans) doit utiliser cette valeur déclarée, pas netSavings.
// La KPI "Surplus structurel" reste affichée dans le Budget comme indicateur
// théorique (revenus − dépenses fixes) mais n'alimente plus les projections.
export const DECLARED_MONTHLY_SAVINGS_EUR = 8000;

// v479 — hypothèses du prolongement du graphe NW dans le futur (graphe fusionné).
// Rendements marché ANNUELS par scénario (bande p10-p90 affichée, médiane p50 en ligne).
// Contribution : hypothèse du simulateur (8K/mois pendant 3 ans) — à faire piloter par
// les sliders du simulateur dans une itération future.
export const PROJECTION_HYPOTHESES = {
  contributionMensuelle: 8000,
  dureeContributionsMois: 36,
  rendements: { p10: 0.03, p50: 0.07, p90: 0.10 },
  horizonMois: 240,
};

export const MONTHLY_INCOMES = [
  // Amine — facturation SAP freelance via Bairok Consulting LLC (UAE)
  // Montants nets (après charges société), convertis en mensuel moyen
  { label: 'Facturation SAP (Bairok)',  amount: 85000,  currency: 'AED', freq: 'monthly',
    owner: 'amine', type: 'Facturation',
    note: 'Net après charges Bairok. Variable selon mission, moyenne 12m glissants.' },

  // Nezha — salaire ou honoraires si applicable (placeholder à ajuster)
  // { label: 'Salaire Nezha', amount: 0, currency: 'EUR', freq: 'monthly',
  //   owner: 'nezha', type: 'Salaire' },

  // Loyers nets (placeholders — engine les calcule via immoView, mais on peut
  // les surfacer ici pour completude si souhaité)
  // { label: 'Loyer Vitry net',   amount: 950,  currency: 'EUR', freq: 'monthly',
  //   owner: 'amine', type: 'Loyer', note: 'Loyer HC - charges - intérêts prêt' },
];

export const BUDGET_EXPENSES = [
  // Logement inclus par l'employeur jusqu'en octobre 2026 (Notion, page Budget) : le poste démarre en
  // novembre. v599 — montant aligné sur le nouveau bail (PORTFOLIO.amine.logementEAU, égalité testée) : 145 000 AED/an et non les
  // 150 000 estimés. Les frais d'agence et le dépôt n'entrent pas dans ce poste récurrent.
  { label: 'Loyer Dubai',     amount: 145000, currency: 'AED', freq: 'yearly',    zone: 'Dubai',   type: 'Logement',
    startDate: '2026-11', note: 'Nouveau bail enregistré à l\'Ejari le 06/11/2026, loyer de l\'année payé en une fois le 06/11 ; dates du bail à confirmer (12 mois supposés). Frais d\'agence (7 612,50 AED TVA comprise) ponctuels et dépôt (7 250 AED, créance CREP11) hors de ce poste.' },
  // v428 — flux ABSENT du budget alors que documenté : bail de la résidence en France
  //   depuis le 02/01/2024, 1 185 € + 115 € de charges. Sans lui,
  //   l'épargne nette mensuelle était surestimée de 1 300 €.
  { label: 'Loyer France (résidence)', amount: 1300, currency: 'EUR', freq: 'monthly', zone: 'France', type: 'Logement' },
  { label: 'Électricité',     amount: 840,    currency: 'AED', freq: 'monthly',   zone: 'Dubai',   type: 'Utilities' },
  { label: 'Fibre Internet',  amount: 360,    currency: 'AED', freq: 'monthly',   zone: 'Dubai',   type: 'Utilities' },
  { label: 'Gaz',             amount: 120,    currency: 'AED', freq: 'quarterly', zone: 'Dubai',   type: 'Utilities' },
  { label: 'Téléphone',       amount: 1669,   currency: 'AED', freq: 'yearly',    zone: 'Dubai',   type: 'Abonnements' },
  { label: 'Claude (AI)',     amount: 100,    currency: 'USD', freq: 'monthly',   zone: 'Digital', type: 'Abonnements' },
  { label: 'Spotify',         amount: 75,     currency: 'MAD', freq: 'monthly',   zone: 'Digital', type: 'Abonnements' },
  { label: 'Assurance Classe A', amount: 114,  currency: 'EUR', freq: 'monthly',   zone: 'France',  type: 'Assurance' },
  { label: 'Assurance Porsche Cayenne', amount: 8000, currency: 'AED', freq: 'yearly', zone: 'Dubai', type: 'Assurance' },
  { label: 'Amex Platinum',   amount: 720,    currency: 'EUR', freq: 'yearly',    zone: 'France',  type: 'Abonnements' },
  { label: 'On/Off',          amount: 58.99,  currency: 'EUR', freq: 'yearly',    zone: 'Digital', type: 'Abonnements' },
  { label: 'YouTube Premium', amount: 110,    currency: 'MAD', freq: 'monthly',   zone: 'Digital', type: 'Abonnements' },
  { label: 'Careem Plus',    amount: 19,     currency: 'AED', freq: 'monthly',   zone: 'Dubai',   type: 'Abonnements' },
  { label: 'Noon One',       amount: 25,     currency: 'AED', freq: 'monthly',   zone: 'Dubai',   type: 'Abonnements' },
  { label: 'iCloud+ 2TB',    amount: 39.99,  currency: 'AED', freq: 'monthly',   zone: 'Dubai',   type: 'Abonnements' },
  { label: 'Netflix',        amount: 65,     currency: 'MAD', freq: 'monthly',   zone: 'Digital', type: 'Abonnements' },
];

