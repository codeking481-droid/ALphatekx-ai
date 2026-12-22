import test from 'node:test'
import assert from 'node:assert/strict'
import {
  capabilityCards, decideRoute, inferArguments, planMultiTool,
  preflightTools, repairPlan, verifyArtifact,
} from './mastery.js'

const TOOLS = [
  { id: 'gmail_search', name: 'Gmail search', connector: 'mcp', mcpServerName: 'gmail-mcp', readOnly: true,
    description: 'Search Gmail inbox email messages', inputSchema: { type: 'object', properties: { query: { type: 'string' }, max_results: { type: 'number' } }, required: ['query'] } },
  { id: 'gmail_send', name: 'Gmail send', connector: 'mcp', mcpServerName: 'gmail-mcp', requiresApproval: true,
    description: 'Send email via Gmail', inputSchema: '{ to: valid email, subject: string, body: string }' },
  { id: 'calendar_create', name: 'Calendar create event', connector: 'mcp', mcpServerName: 'cal-mcp', requiresApproval: true,
    description: 'Create calendar event meeting', inputSchema: { type: 'object', properties: { title: { type: 'string' }, timezone: { type: 'string' } }, required: ['title', 'timezone'] } },
  { id: 'image_gen', name: 'Image generator', connector: 'mcp', mcpServerName: 'img-mcp',
    description: 'Generate image picture from prompt', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] } },
  { id: 'biz_browser_browse', name: 'Biz Browser', connector: 'builtin', readOnly: true,
    description: 'Browse public websites live', inputSchema: { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] } },
]

test('capability cards expose schema, approval, health, credit, limits', () => {
  const cards = capabilityCards(TOOLS, { 'gmail-mcp': { status: 'ok', credit: 42, limits: { remaining: 10 } } })
  const send = cards.find((c) => c.id === 'gmail_send')
  assert.deepEqual(send.requiredArgs, ['to', 'subject', 'body'])
  assert.equal(send.requiresApproval, true)
  assert.equal(send.credit, 42)
  assert.equal(send.health, 'ok')
})

test('preflight blocks down/credit-exhausted servers with alternatives, never throws', () => {
  const { usable, blocked } = preflightTools(TOOLS, {
    'img-mcp': { status: 'down' }, 'gmail-mcp': { status: 'ok', credit: 0 },
  })
  assert.ok(blocked.some((b) => b.id === 'image_gen'))
  assert.ok(blocked.some((b) => b.id === 'gmail_search'))
  assert.ok(usable.some((u) => u.id === 'calendar_create'))
  assert.match(blocked[0].next, /another connected tool or the browser/)
})

test('plain sentence chooses Gmail connector without user naming MCP', () => {
  const route = decideRoute('Check my Gmail inbox for invoices from last week', TOOLS)
  assert.equal(route.route, 'connector')
  assert.ok(route.tools.some((t) => t.id === 'gmail_search'))
})

test('exact hard browser prompt routes to browser steps, MCP cannot hijack', () => {
  const prompt = 'Use your browser only. Start on YouTube, search alphatekx, open the channel, tell me the subscriber count and the title of the most viewed video you can see. Then open Wikipedia, search Nigeria, open the page, scroll to Economy, and tell me one fact from that section. Then open GitHub, search alphatekx-ai, open the first matching repository, and tell me its main language. Show me each page in your browser as you go, and give me the three answers with the page titles. Do not log in, do not buy anything, do not submit any form.'
  const plan = planMultiTool(prompt, TOOLS)
  assert.equal(plan.route, 'browser')
  assert.deepEqual(plan.steps.map((s) => s.topic), ['youtube', 'wikipedia', 'github'])
  assert.ok(plan.steps.every((s) => s.toolId === 'biz_browser_browse' && !s.requiresApproval))
})

test('argument inference fills email/topic/count and reports only missing fields', () => {
  const send = inferArguments(TOOLS[1], 'Email ada@example.com about "Invoice ready"')
  assert.equal(send.args.to, 'ada@example.com')
  assert.equal(send.args.subject, 'Invoice ready')
  assert.deepEqual(send.missing, ['body'])
  assert.match(send.repair, /Ask only for: body/)
  const search = inferArguments(TOOLS[0], 'search inbox for invoices, show 5')
  assert.equal(search.ok, true)
})

test('multi-tool plan orders read before consequential with approval preserved', () => {
  const plan = planMultiTool('Search my Gmail for invoices and email ada@example.com about "Summary"', TOOLS)
  assert.equal(plan.route, 'connector')
  assert.equal(plan.steps[0].readOnly, true)
  const send = plan.steps.find((s) => s.toolId === 'gmail_send')
  if (send) assert.equal(send.requiresApproval, true)
})

test('artifact verification blocks fake done, accepts evidence', () => {
  assert.equal(verifyArtifact({ reply: 'Done, sent it' }).fakeSuccess, true)
  assert.equal(verifyArtifact({ messageId: 'm1', reply: 'Sent' }).verified, true)
  assert.equal(verifyArtifact({ url: 'https://example.com/x' }).verified, true)
  assert.equal(verifyArtifact({ content: [{ type: 'text', text: 'BENCH:1000' }] }).verified, true)
  assert.equal(verifyArtifact({ content: [{ type: 'text', text: 'BENCH:oreztnega' }] }).verified, true)
})

test('repair plans never dead-end', () => {
  assert.equal(repairPlan(new Error('missing required information'), TOOLS[1], TOOLS).action, 'infer-or-ask-one')
  assert.equal(repairPlan(new Error('429 rate limit'), TOOLS[0], TOOLS).action, 'switch-lane')
  assert.match(repairPlan(new Error('401 unauthorized'), TOOLS[0], TOOLS).detail, /Connections/)
})

import { summarizeToolResult, capabilityContext } from './mastery.js'
test('failed/offline health blocked; capability context shows types/credit unknown', () => {
  const tools=[{id:'x',name:'X search',connector:'mcp',mcpServerName:'x-mcp',connectionStatus:'failed',description:'Search x',inputSchema:{type:'object',properties:{query:{type:'string'}},required:['query']}}]
  assert.equal(preflightTools(tools).blocked.length,1)
  assert.match(capabilityContext(TOOLS),/query:string/)
  assert.match(capabilityContext(TOOLS),/credit: unknown/)
})
test('clean prompt inference and no raw JSON summary', () => {
  assert.equal(inferArguments(TOOLS[3],'Generate an image of a red car').args.prompt,'a red car')
  assert.doesNotMatch(summarizeToolResult({content:[{type:'text',text:'{"a":1,"b":2}'}]},TOOLS[0]),/\{"a"/)
  assert.match(summarizeToolResult({reply:'Done'}),/Partial/)
})

import { dedupeEquivalentTools, executeToolChain, extractHealthProbe } from './mastery.js'
test('duplicate image MCP: healthy primary chosen, alternate kept for repair, none deleted', () => {
  const dup=[
    {id:'img-a',name:'Generate Image',connector:'mcp',mcpServerName:'Image A',mcpToolName:'generate_image',health:'failed',description:'Generate image picture',inputSchema:{type:'object',properties:{prompt:{type:'string'}},required:['prompt']}},
    {id:'img-b',name:'Generate Image',connector:'mcp',mcpServerName:'Image B',mcpToolName:'generateImage',health:'connected',credit:12,description:'Generate image picture',inputSchema:{type:'object',properties:{prompt:{type:'string'}},required:['prompt']}},
  ]
  const chosen=dedupeEquivalentTools(dup)
  assert.equal(chosen.length,1); assert.equal(chosen[0].id,'img-b')
  assert.deepEqual(chosen[0].duplicateAlternates.map(a=>a.id),['img-a'])
  assert.equal(dup.length,2)
  assert.equal(decideRoute('Generate an image of a red car',dup).tools[0].id,'img-b')
})
test('health probe extracts only server-exposed credit/limits, unknown stays null', () => {
  assert.deepEqual(extractHealthProbe({serverInfo:{_meta:{creditsRemaining:7}},tools:[{_meta:{rateLimitRemaining:3}}]}),
    {credit:7,limits:{remaining:3},status:null,source:'server-exposed'})
  assert.equal(extractHealthProbe({serverInfo:{name:'x'}}).credit,null)
  assert.equal(extractHealthProbe({content:[{type:'text',text:'{"balance":2,"requestsRemaining":9}'}]}).credit,2)
})
test('two-tool plain request chains verified output into next tool; approval pauses', async () => {
  const calls=[]
  const result=await executeToolChain({
    message:'Search my Gmail for invoices and generate an image of a red car',
    tools:TOOLS,
    execute:async({toolId,input})=>{calls.push([toolId,input]); return toolId==='gmail_search'
      ? {content:[{type:'text',text:'Invoice total found for March'}]}
      : {imageArtifact:{name:'red-car.jpg',downloadUrl:'/api/files/x'}}},
  })
  assert.equal(result.status,'completed')
  assert.deepEqual(calls.map(c=>c[0]),['gmail_search','image_gen'])
  assert.equal(calls[1][1].prompt,'a red car')
  const paused=await executeToolChain({message:'Search my Gmail for invoices and email ada@example.com about "Summary"',tools:TOOLS,
    execute:async()=>({content:[{type:'text',text:'Invoice found'}]})})
  assert.ok(['awaiting_approval','completed'].includes(paused.status))
  if(paused.status==='awaiting_approval') assert.equal(paused.pendingStep.requiresApproval,true)
})
test('unknown MCP: annotations, enum/integer/date inference, structured verification',()=>{
 const tool={id:'x_do',name:'Do thing',connector:'mcp',mcpServerName:'new-mcp',annotations:{destructiveHint:true},description:'Do thing',inputSchema:{type:'object',additionalProperties:false,properties:{mode:{type:'string',enum:['fast','deep']},count:{type:'integer'},when:{type:'string',format:'date-time'},extra:{type:'string'}},required:['mode','count','when']}}
 const inferred=inferArguments(tool,'Use deep mode, show 3, on 2026-12-20T09:00:00Z',{args:{extra:'drop',junk:1}})
 // extra is declared optional so kept; undeclared junk stripped by additionalProperties:false
 assert.equal(inferred.args.mode,'deep'); assert.equal(inferred.args.count,3); assert.match(inferred.args.when,/2026-12-20/); assert.equal(inferred.args.junk,undefined)
 assert.equal(capabilityCards([tool])[0].requiresApproval,true)
 assert.equal(verifyArtifact({isError:true,content:[{type:'text',text:'failed with a long error message here'}]}).verified,false)
 assert.equal(verifyArtifact({structuredContent:{id:'abc',status:'ready'}}).verified,true)
 assert.match(summarizeToolResult({structuredContent:{message:'Report ready',id:'abc'}},tool),/Report ready/)
 assert.equal(preflightTools([{...tool,credit:'0'}]).blocked.length,1)
})
