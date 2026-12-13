const assert = require('node:assert/strict');
const proche = (x,y) => assert.ok(Math.abs(x-y) < 1e-7, x+' ≠ '+y);
(async()=>{
  const {comparaisonLatent: calc} = await import('../js/latent_courtier.js');
  const line = {ticker:'AAA',shares:4,currency:'USD',valEUR:68,costEUR_hist:40,costBasis:15};
  const trades = [
    { date:'2024-01-02', ticker:'AAA', currency:'USD', type:'buy', qty:4, price:16, commission:-2 },
    { date:'2024-01-01', ticker:'AAA', currency:'USD', type:'buy', qty:2, price:12 },
    { date:'2024-02-01', ticker:'AAA', currency:'USD', type:'sell', qty:2 },
  ];
  const state = {fx:{USD:1.2}, portfolio:{amine:{ibkr:{trades}, espp:{lots:[{shares:2,costBasis:24}]}}},
    actionsView:{ibkrPositions:[line], nezhaIbkrPositions:[line], acnCourtierAmine:'IBKR',
      esppShares:2,esppCurrentVal:46,esppUnrealizedPL:17}};
  const avant = JSON.stringify(state);
  const r = calc(state);
  assert.equal(JSON.stringify(state),avant);
  assert.equal(r.lignes.length,2);
  proche(r.courtier,19); proche(r.economique,45);
  proche(r.effetChange,10); proche(r.effetPRU,5); proche(r.effetPlan,11);
  proche(r.ecart,r.effetPRU+r.effetPlan+r.effetChange);
  proche(r.lignes[0].pruCourtier,16.5);
  assert.equal(calc({...state,fx:{}}),null);
  state.actionsView.acnCourtierAmine='UBS';
  proche(calc(state).courtier,13);
  line.valEUR+=100;
  proche(calc(state).ecart,15);
  trades.pop();
  assert.equal(calc(state).lignes[0].methode,'PRU natif du site');
  trades.splice(0,2,{date:'2024-01-01',ticker:'AAA',currency:'USD',type:'buy',qty:12,price:5,splitFactor:1/3});
  proche(calc(state).lignes[0].pruCourtier,15);
  assert.equal(calc(state).lignes[0].methode,'Achats et commissions');
  console.log('✓ Périmètre, lots, change, ESPP, intégrité, journal incomplet et regroupement');
})();
