// Explore -> patch -> check -> repair loop. The model proposes one
// structured action at a time; every action is schema-checked here and
// executed through injected tools, so weak/free model lanes cannot invent
// results. Done is refused until checks pass (or none exist, stated).
export async function runCoderLoop({instruction,modelAction,tools,maxSteps=16,maxRepairRounds=3}={}){
  if(typeof modelAction!=='function') throw new Error('Coder loop needs a model action function.')
  const history=[]; let repairRounds=0,lastChecks=null,prepared=null
  for(let step=1;step<=maxSteps;step++){
    const action=await modelAction({instruction,history,step})
    if(!action||typeof action.action!=='string') throw new Error('Coder model returned an invalid action.')
    let observation
    if(action.action==='explore') observation=await tools.explore(action)
    else if(action.action==='search') observation=await tools.search(action)
    else if(action.action==='read') observation=await tools.read(action)
    else if(action.action==='patch'){ prepared=await tools.preparePatch(action); lastChecks=prepared.checks||null; observation={session_id:prepared.session_id,patch_sha256:prepared.patch_sha256,files:prepared.files,checks:lastChecks}
      if(lastChecks&&lastChecks.ran>0&&!lastChecks.passed){ repairRounds++; if(repairRounds>maxRepairRounds) return {status:'partial',reason:'Checks still failing after repair budget.',prepared,history,steps:step} } }
    else if(action.action==='check'){ lastChecks=await tools.runChecks(action); observation=lastChecks
      if(lastChecks.ran>0&&!lastChecks.passed){ repairRounds++; if(repairRounds>maxRepairRounds) return {status:'partial',reason:'Checks still failing after repair budget.',prepared,history,steps:step} } }
    else if(action.action==='done'){
      if(lastChecks&&lastChecks.ran>0&&!lastChecks.passed) { observation={error:'Cannot finish: checks are failing. Repair first.'}; history.push({action,observation}); continue }
      return {status:'done',prepared,checks:lastChecks,history,steps:step,summary:action.summary||null}
    }
    else throw new Error(`Unknown coder action: ${action.action}`)
    history.push({action,observation:truncate(observation)})
  }
  return {status:'partial',reason:'Step budget exhausted.',prepared,history,steps:maxSteps}
}
function truncate(v){ const s=JSON.stringify(v); return s.length>6000?{truncated:s.slice(0,6000)}:v }
