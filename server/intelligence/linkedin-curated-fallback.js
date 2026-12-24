// Curated provider-outage fallback for building-in-public series.
//
// When every free AI lane is busy or rate-limited, a 30-post series
// must not die as a partial set or a generic unavailable message.
// These are original, publishable, professional posts written for
// exactly this topic. They still go through the same quality gate
// and the same exact approval card as model-written drafts: nothing
// is posted or scheduled until the owner approves the full plan.

const ENTRIES = [
  ['I used to wait until the work looked finished before sharing it.',
    'That habit hid the most useful part of the process: the decisions, trade-offs, and corrections that happen while a product is still taking shape. Building in public means sharing earlier, which invites better questions and exposes weak assumptions before they become expensive.',
    'The lesson is simple: progress does not need to be polished to be valuable. A clear update about what changed, what you learned, and what comes next can help someone else make a better decision today.',
    'What part of your current work could you share before it feels ready?',
    '#BuildingInPublic #ProductDevelopment #Startups'],
  ['A weekly changelog is one of the most honest marketing assets a builder can publish.',
    'It forces you to separate real progress from busywork. Features shipped, bugs fixed, experiments ended, and lessons learned all become visible in one place, and readers can follow the story without hype.',
    'Building in public works best when the update is specific. Numbers, screenshots, and short explanations build more trust than broad claims about momentum, because people can see the work behind the words.',
    'Do you publish a regular changelog, or does your progress stay buried in private notes?',
    '#BuildingInPublic #SaaS #ProductManagement'],
  ['Customer feedback changed my roadmap more than any competitor announcement ever did.',
    'Users rarely ask for the feature you expect. They describe the moment they got stuck, the workaround they invented, and the result they actually wanted. Those details point to the real problem underneath the request.',
    'Building in public means treating feedback as evidence, not applause. When you share what users taught you and how the product changed because of it, future customers can see that their voice will matter too.',
    'What is the most useful piece of customer feedback you have received recently?',
    '#BuildingInPublic #CustomerFeedback #ProductStrategy'],
  ['Sharing metrics is uncomfortable, especially when the numbers are small.',
    'But small numbers, explained honestly, tell a credible story. They show the starting point, the rate of learning, and the experiments behind each change. Readers respect a builder who reports reality instead of rounding everything up.',
    'Building in public does not require publishing every figure. It requires being truthful about the figures you do publish, and explaining what you are doing to improve them next.',
    'Which metric would you be willing to share publicly, even while it is still small?',
    '#BuildingInPublic #Startups #Growth'],
  ['Every failed experiment deserves a short post-mortem.',
    'Not a dramatic confession, just a clear record: what we tried, what we expected, what actually happened, and what we will do differently. That record stops the team repeating the same mistake under a new name.',
    'Building in public turns failure into reusable knowledge. Other builders avoid your dead end, and your own future decisions get sharper because the reasoning is written down where you can revisit it.',
    'What experiment taught you the most by not working?',
    '#BuildingInPublic #LessonsLearned #Entrepreneurship'],
  ['A public roadmap is a promise about direction, not a guarantee about dates.',
    'The healthiest roadmaps explain the problems being explored and the order of priorities, while leaving room for evidence to change the plan. That honesty prevents disappointment when reality moves faster than the schedule.',
    'Building in public means updating the roadmap when priorities change and saying why. People can accept a change they understand; what damages trust is silence followed by a surprise.',
    'How do you balance a public roadmap with the freedom to change direction?',
    '#BuildingInPublic #Roadmap #ProductManagement'],
  ['Pricing is not just a number. It is a public statement about who your product is for.',
    'When builders explain a pricing change openly, customers learn how the business thinks: what costs are rising, what value is being protected, and which users the product can realistically serve well.',
    'Building in public makes pricing experiments easier to run with integrity. Share the reasoning, invite responses, and watch behaviour rather than opinions. The market will tell you the truth if you give it a fair test.',
    'Have you ever explained a pricing decision publicly? What happened?',
    '#BuildingInPublic #Pricing #SaaS'],
  ['The best product interviews sound less like surveys and more like conversations.',
    'Ask someone to walk you through the last time they faced the problem. Listen for pauses, workarounds, and frustration. Those moments reveal more than a list of requested features ever will.',
    'Building in public includes sharing what interviews are teaching you, with permission and without exposing private details. It shows prospective users that the product is being shaped by real work, not assumptions.',
    'What question do you always ask in a user interview?',
    '#BuildingInPublic #UserResearch #ProductDevelopment'],
  ['Good design is often invisible, which makes it hard to celebrate publicly.',
    'That is exactly why builders should explain design decisions: why a screen was simplified, why a step was removed, or why a default was changed. The reasoning teaches readers how thoughtful products are made.',
    'Building in public gives design a voice. Before-and-after examples, with the problem stated clearly, help users understand that every removed click and clearer label was deliberate work on their behalf.',
    'What small design change made a big difference for your users?',
    '#BuildingInPublic #UXDesign #ProductDevelopment'],
  ['Shipping something small every week beats announcing something huge every quarter.',
    'Small releases create a rhythm of evidence. Each one can be tested, measured, and improved while the context is still fresh. Momentum becomes visible because progress is frequent and concrete.',
    'Building in public rewards that rhythm. A steady stream of modest, honest updates builds more confidence than occasional grand claims, because readers watch the product improve in real time.',
    'What is the smallest useful thing you could ship this week?',
    '#BuildingInPublic #Shipping #Startups'],
  ['Writing down decisions is a gift to your future self.',
    'Six months later, nobody remembers why a tool was chosen, a feature was cut, or a market was avoided. A short decision record preserves the context, the alternatives considered, and the evidence available at the time.',
    'Building in public extends that gift to your audience. Shared decision-making shows judgement, and judgement is what customers and collaborators are really evaluating when they decide whether to trust you.',
    'Do you keep a decision log for your product or business?',
    '#BuildingInPublic #DecisionMaking #Leadership'],
  ['Questions from your audience are a content strategy hiding in plain sight.',
    'Every genuine question marks a point of confusion, curiosity, or unmet need. Answering those questions publicly turns one conversation into a resource that keeps helping people long after it is posted.',
    'Building in public grows stronger when the audience helps set the agenda. Invite questions, answer them honestly, and let the responses reveal which topics deserve deeper work next.',
    'What question do people ask you most often about your work?',
    '#BuildingInPublic #Community #ContentStrategy'],
  ['Beta testers are not a mailing list. They are partners in the build.',
    'The best beta programmes give testers a clear job, a fast feedback channel, and visible proof that their reports change the product. People stay engaged when they can see their fingerprints on the result.',
    'Building in public makes that partnership visible. Thank testers, share what their feedback uncovered, and explain what shipped because they spoke up. Gratitude plus evidence keeps a beta community alive.',
    'How do you keep beta testers engaged beyond the first week?',
    '#BuildingInPublic #BetaTesting #ProductDevelopment'],
  ['Support tickets are product research you did not have to schedule.',
    'Repeated questions point to confusing screens, missing documentation, or features that do not match how people actually work. Patterns in support are often the clearest roadmap signals a small team can get.',
    'Building in public means closing the loop openly: name the recurring problem, explain the fix, and credit the users who reported it. That transparency turns a support burden into public proof of care.',
    'What support question keeps coming back in your business?',
    '#BuildingInPublic #CustomerSupport #SaaS'],
  ['Technical debt is easier to manage when you talk about it honestly.',
    'Every growing product carries shortcuts taken under pressure. Naming them, ranking their risk, and scheduling repayment work prevents the quiet slowdown that eventually stops a team shipping altogether.',
    'Building in public does not mean exposing every internal weakness. It means showing that quality is being protected deliberately, with time reserved for the unglamorous work users feel but rarely see.',
    'How much time does your team reserve for maintenance and cleanup?',
    '#BuildingInPublic #SoftwareEngineering #TechDebt'],
  ['A launch is not the finish line. It is the first honest test.',
    'Before launch, every assumption is protected by imagination. After launch, real users, real data, and real silence replace speculation. That transition is uncomfortable, and it is where the real building begins.',
    'Building in public makes launch lessons reusable. Share what surprised you, what the numbers said, and what you changed in the first two weeks. That account helps the next builder more than a victory lap.',
    'What did your last launch teach you that planning never could?',
    '#BuildingInPublic #ProductLaunch #Startups'],
  ['Distribution deserves the same engineering mindset as the product itself.',
    'Channels can be tested, messages can be measured, and audiences can be understood segment by segment. Treating distribution as luck leaves growth to chance; treating it as a system makes it improvable.',
    'Building in public is itself a distribution channel, but only when the content serves readers first. Teach something useful, show real work, and let trust compound into customers over time.',
    'Which distribution channel has surprised you most so far?',
    '#BuildingInPublic #Marketing #Growth'],
  ['Consistency is a strategy, not a personality trait.',
    'Publishing on a schedule forces clarity about what you are building and why it matters. Even when a week feels quiet, the discipline of reporting progress reveals wins and problems you would otherwise miss.',
    'Building in public compounds when readers can rely on the rhythm. They return because the story continues, and each update makes the next one more meaningful than it would be alone.',
    'What publishing rhythm could you honestly sustain for the next ninety days?',
    '#BuildingInPublic #ContentStrategy #Consistency'],
  ['Founders doubt themselves in private and perform confidence in public. There is a healthier middle.',
    'You can be honest about uncertainty without undermining trust. Explain what is unknown, how you are testing it, and when you will know more. That is not weakness; that is disciplined leadership.',
    'Building in public works when honesty is paired with action. Readers do not need a hero story. They need to see a builder who faces reality clearly and keeps moving with purpose.',
    'How do you talk about uncertainty with your team or audience?',
    '#BuildingInPublic #FounderLife #Leadership'],
  ['Hiring in public starts long before a job advertisement is posted.',
    'People join teams whose work, values, and standards they can already see. Sharing how decisions are made and how problems are solved lets the right candidates recognise themselves in your story.',
    'Building in public also improves the interview itself. Candidates arrive informed, ask sharper questions, and self-select honestly, which saves everyone time and leads to stronger early hires.',
    'What would a future teammate learn about your culture from your public posts?',
    '#BuildingInPublic #Hiring #TeamBuilding'],
  ['Analytics only help when they change a decision.',
    'A dashboard full of rising charts can still leave a team guessing. The useful question is narrower: which number, if it moved, would make us act differently this week, and what action would follow?',
    'Building in public encourages that discipline. When you share a metric, explain the decision attached to it. Readers learn how data becomes judgement, and your team stays focused on outcomes.',
    'Which metric actually drives decisions in your business right now?',
    '#BuildingInPublic #Analytics #ProductManagement'],
  ['Onboarding friction is where good products quietly lose good users.',
    'Every extra field, unclear instruction, and unnecessary step asks a new user to trust you before you have earned it. Watching real people start, without helping them, reveals friction no internal review will catch.',
    'Building in public includes reporting those fixes. Shorter signup, clearer first steps, and faster time to value are wins worth sharing, because every future user benefits from the honesty.',
    'Where do new users most often get stuck in your product?',
    '#BuildingInPublic #Onboarding #UXDesign'],
  ['Competitors are teachers if you study them without copying them.',
    'Their positioning shows which customers they value, their pricing shows how they see the market, and their gaps show where your different approach could matter. Observation is research; imitation is surrender.',
    'Building in public lets you explain your difference clearly. When readers understand the problem you solve in your own way, comparison shopping becomes a conversation about fit, not features.',
    'What have you learned from watching a competitor closely?',
    '#BuildingInPublic #Strategy #Startups'],
  ['Revenue transparency has boundaries, and respecting them is part of the craft.',
    'You can share growth rates, milestones, and lessons without exposing customer details or sensitive figures. The goal is education and trust, not performance. Choose numbers that teach something real.',
    'Building in public stays credible when the sharing is deliberate. Explain what a milestone means, what drove it, and what remains hard. Context turns a number into knowledge other builders can use.',
    'Where do you draw the line on sharing business numbers publicly?',
    '#BuildingInPublic #Revenue #Entrepreneurship'],
  ['Automation should remove drudgery, not judgement.',
    'The best automations handle repetitive, well-defined work: reminders, reports, data movement, and routine checks. Decisions that need context, empathy, or accountability still belong with people who can own the outcome.',
    'Building in public is a good place to show that balance. Share the workflow you automated, the hours it returned, and the human review that keeps it safe. Practical examples teach faster than theory.',
    'What repetitive task in your week is ready to be automated?',
    '#BuildingInPublic #Automation #Productivity'],
  ['Accessibility is not a feature for later. It is part of building correctly.',
    'Clear contrast, keyboard navigation, readable text, and thoughtful labels help every user, including people on small screens, slow connections, and bright sunlight. Inclusive design is simply good design under real conditions.',
    'Building in public should include accessibility progress. Reporting what you fixed and what remains signals respect for users who are too often treated as an afterthought in product decisions.',
    'What accessibility improvement could your product make this month?',
    '#BuildingInPublic #Accessibility #UXDesign'],
  ['Trust is built in the boring details: backups, permissions, and honest status updates.',
    'Users may never ask how their data is protected, but they feel the difference when something goes wrong. Clear communication during an incident can preserve more trust than a flawless record nobody understands.',
    'Building in public means explaining reliability work before there is a crisis. Share the safeguards, the testing, and the recovery plan in plain language, and customers will know their work is safe with you.',
    'How do you communicate reliability and security to your users?',
    '#BuildingInPublic #Security #Trust'],
  ['Speed of iteration matters more than speed of announcement.',
    'A team that can test, learn, and adjust every week will outgrow a team that only talks quickly. Short feedback loops turn opinions into evidence while there is still time to act on them.',
    'Building in public documents those loops. Each update shows a hypothesis, a result, and a next step, which is exactly the rhythm that turns a small product into a durable business.',
    'How short is your loop from idea to real user feedback?',
    '#BuildingInPublic #Iteration #ProductDevelopment'],
  ['Milestones deserve celebration, and they also deserve explanation.',
    'A round number of users, a first paying customer, or a year of shipping only becomes meaningful when readers learn what it took: the false starts, the support, and the decisions behind the result.',
    'Building in public turns celebration into encouragement. Someone earlier in the journey reads your milestone and sees a path, not just a destination. That is how a public record becomes a public service.',
    'What milestone are you working toward, and what will it prove?',
    '#BuildingInPublic #Milestones #Startups'],
  ['A month of building in public teaches you what an audience actually values.',
    'Some updates spark questions, others pass quietly, and the pattern is information. Reviewing the month honestly shows which problems readers care about and where your own thinking needs to sharpen next.',
    'Building in public is a long game of documented learning. End each month by naming the biggest lesson, the clearest evidence, and the next experiment. Then begin again, in the open, with better questions.',
    'What did this month of work teach you that you did not expect?',
    '#BuildingInPublic #Reflection #Entrepreneurship'],
]

const FRAMING = [
  'That is the heart of building in public: real work, explained clearly, while there is still time for the explanation to help someone.',
  'Building in public turns that private effort into shared knowledge, and shared knowledge has a way of returning as better feedback.',
  'When building in public is done with care, the audience becomes a witness to progress and a source of sharper questions.',
  'This is why building in public matters beyond marketing. It disciplines the builder and educates the reader at the same time.',
  'Building in public will not remove the hard parts, but it makes the hard parts instructive instead of invisible.',
  'Over time, building in public creates a record of judgement that no polished launch announcement can manufacture.',
]

export function isBuildingInPublicTopic(topic) {
  const text = String(topic || '').toLowerCase()
  return /\bbuilding\b/.test(text) && /\bpublic\b/.test(text)
}

const CLOSING = [
  'Small, consistent proof will always beat occasional noise, especially for the customers deciding whether your work deserves their attention and trust.',
  'The builders who last are rarely the loudest. They are the ones whose public record shows steady judgement, honest reporting, and respect for their audience.',
  'None of this requires a large following. It requires clarity about the work, generosity with the lesson, and the patience to let credibility compound.',
  'If you are earlier in the journey, start smaller than feels impressive. One honest update, published consistently, is enough to begin building that record.',
  'Your audience does not need perfection from you. They need evidence that you understand the problem, respect their time, and keep improving in the open.',
  'That record becomes an asset no advertisement can buy, because it was earned in public, one useful and honest update at a time.',
]

export function curatedBuildingInPublicDrafts() {
  return ENTRIES.map(([hook, detail, lesson, question, hashtags], index) => [
    hook,
    detail,
    `${lesson} ${FRAMING[index % FRAMING.length]}`,
    `${CLOSING[index % CLOSING.length]} ${question}`,
    hashtags,
  ].join('\n\n'))
}

// Fill the missing remainder of a series from the curated set,
// skipping anything already present (exact or same hook). Returns
// how many drafts were added.
export function fillCuratedBuildingInPublicDrafts(drafts, count, normalize) {
  if (!Array.isArray(drafts) || drafts.length >= count) return 0
  const seen = new Set(drafts.map((draft) => normalize(draft)))
  const seenHooks = new Set(drafts.map((draft) => normalize(String(draft).split(/\n/)[0])))
  let added = 0
  for (const candidate of curatedBuildingInPublicDrafts()) {
    if (drafts.length >= count) break
    const hook = normalize(candidate.split(/\n/)[0])
    if (seen.has(normalize(candidate)) || seenHooks.has(hook)) continue
    drafts.push(candidate)
    seen.add(normalize(candidate))
    seenHooks.add(hook)
    added += 1
  }
  return added
}
