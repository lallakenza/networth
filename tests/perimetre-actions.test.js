const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {contenuClair} = require('./_clair.cjs');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nw-actions-'));
const proche=(a,b,tol=0.005)=>assert.ok(Math.abs(a-b)<tol,a+' ≠ '+b);
(async()=>{
  for(const f of ['engine','facturation_contract','data','charts','render','exposition','api','price_snapshot','deploiements']){
    const src=f==='data'?contenuClair():fs.readFileSync(path.join(__dirname,'../js',f+'.js'),'utf8');
    fs.writeFileSync(path.join(dir,f+'.js'),src.replace(/\?v=\d+/g,''));
  }
  globalThis.window={};
  globalThis.document={getElementById:()=>null};
  const {compute,perimetreActions}=await import(dir+'/engine.js');
  const {FX_STATIC,PORTFOLIO}=await import(dir+'/data.js');
  const {historiqueIbkrNezha}=await import(dir+'/charts.js');
  const {comparaisonLatent}=await import('../js/latent_courtier.js');
  for (const fx of [FX_STATIC,{...FX_STATIC,USD:1.18,MAD:11.3,JPY:159}]) {
    const state=compute(PORTFOLIO,fx),r=perimetreActions(state),av=state.actionsView;
    const indicateurs=['nav','valTitres','coutTitres','plLatent','plRealise','capitalDeploye','detteMarge','cashCourtier'];
    for (const k of indicateurs) proche(r[k],av.reconciliation[k]);
    for (const owner of ['both','amine','nezha']) {
      const parts=['ibkr','espp','maroc','degiro'].map(s=>perimetreActions(state,owner,s));
      const total=perimetreActions(state,owner);
      for (const k of indicateurs) proche(parts.reduce((n,v)=>n+v[k],0),total[k]);
      for (const v of [...parts,total]) {
        proche(v.valTitres+v.cashCourtier+v.detteMarge,v.nav);
        proche(v.valTitres-v.coutTitres,v.plLatent);
        if (v.coutTitres>0) proche(v.plLatentPct,100*v.plLatent/v.coutTitres);
        else assert.equal(v.plLatentPct,null);
      }
    }
    const c=comparaisonLatent(state);
    proche(c.economique,perimetreActions(state,'amine','ibkr').plLatent);
    proche(c.economique-c.courtier,c.effetChange+c.effetPRU+c.effetPlan);
    const nz=PORTFOLIO.nezha.ibkr;
    const pt=historiqueIbkrNezha(nz,'2099-12-31',t=>nz.positions.find(q=>q.ticker===t).price,d=>fx[d]||1);
    proche(pt.nav,av.nezhaIbkrNAV);
    proche(pt.nav-pt.base,av.nezhaIbkrLatent);
  }
  const d={labels:['a','b'],ibkrValues:[10,60],ibkrValuesNezha:[0,40],plValuesIBKR:[1,5],plValuesIBKRNezha:[0,2],
    cumDepositsAtPoint:[0,48],cumDepositsIBKRNezha:[0,38]};
  for (const scope of ['all','ibkr']) {
    const a=window.ownerScopedSeries(d,scope,'amine'), n=window.ownerScopedSeries(d,scope,'nezha');
    assert.deepEqual(a,{nav:[10,20],pl:[1,3],cumDeposits:[0,10]});
    assert.deepEqual(n,{nav:[0,40],pl:[0,2],cumDeposits:[0,38]});
  }
  console.log('✓ Concordance par titulaire, compte, devise, historique et base de coût');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
