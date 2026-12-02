function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/=/g, '&#61;')
}

function extractLabel(message, label, fallback) {
  const expression = new RegExp(`^\\s*${label}\\s*:\\s*["“]?([^\\r\\n"”]+)["”]?\\s*$`, 'im')
  const match = expression.exec(message)
  return match?.[1]?.trim() || fallback
}

function extractQuotedValues(message) {
  return [...message.matchAll(/["“]([^"”\n]{2,100})["”]/g)].map((match) => match[1].trim())
}

function extractWordmark(message, title) {
  const sceneOne = /^\s*1[.)]\s*["“]?([^"”\n]+)["”]?\s*.*$/m.exec(message)?.[1]?.trim()
  if (sceneOne) return sceneOne
  const quoted = extractQuotedValues(message)
  if (quoted.length) return quoted[0]
  const firstWord = title.split(/\s+/)[0]
  return firstWord || 'BIZ'
}

function extractClosingLine(message) {
  const explicitScene = /^\s*3[.)]\s*["“]?([^"”\n]+)["”]?\s*.*$/m.exec(message)?.[1]?.trim()
  if (explicitScene) return explicitScene
  const builtTo = /\bBuilt to do real work\b/i.exec(message)
  return builtTo?.[0] || 'Built for what matters'
}

function renderLetters(wordmark) {
  return [...wordmark].map((letter, index) =>
    `<span class="letter" style="--letter-index:${index}">${letter === ' ' ? '&nbsp;' : escapeHtml(letter)}</span>`,
  ).join('')
}

export function createLocalMotionGraphic(message) {
  const title = extractLabel(message, 'Title', 'BIZ — AI WORK AGENT')
  const subtitle = extractLabel(message, 'Subtitle', 'Chat. Work. Done.')
  const wordmark = extractWordmark(message, title)
  const closingLine = extractClosingLine(message)

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — Motion Graphic</title>
<style>
:root{color-scheme:dark;font-family:Inter,"Segoe UI",Arial,sans-serif;background:#101512;color:#f5fff9;font-synthesis:none;text-rendering:optimizeLegibility}
*{box-sizing:border-box}
html,body{width:100%;min-height:100%;margin:0}
body{min-height:100svh;overflow:hidden;background:radial-gradient(ellipse at 50% 49%,#173b2c 0%,#101b15 36%,#101512 74%);display:grid;place-items:center}
.stage{position:relative;isolation:isolate;width:min(100vw,177.78svh);height:min(100svh,56.25vw);min-height:520px;overflow:hidden;display:grid;place-items:center;background:linear-gradient(145deg,rgba(16,21,18,.5),rgba(8,15,11,.24))}
.grain{position:absolute;inset:0;z-index:-1;opacity:.17;background-image:radial-gradient(rgba(255,255,255,.42) .5px,transparent .7px);background-size:5px 5px;mask-image:linear-gradient(transparent,black 25%,black 75%,transparent)}
.glow{position:absolute;z-index:-2;width:min(54vw,650px);aspect-ratio:1;border-radius:50%;filter:blur(75px);opacity:.2;background:#00e68a;animation:glow-drift 12s ease-in-out infinite alternate}
.glow-a{left:4%;top:2%}.glow-b{right:1%;bottom:-18%;width:min(38vw,460px);opacity:.13;animation-delay:-5s}
.eyebrow{position:absolute;top:11%;left:0;width:100%;text-align:center;color:#8da99a;font-size:clamp(10px,1vw,13px);font-weight:600;letter-spacing:.28em;text-transform:uppercase;opacity:0;animation:eyebrow-in 1.1s .2s ease-out forwards}
.title{position:absolute;top:16%;left:6%;width:88%;text-align:center;color:#f4fff8;font-size:clamp(14px,1.7vw,22px);font-weight:550;letter-spacing:.16em;text-transform:uppercase;opacity:0;animation:title-in 1s .35s ease-out forwards}
.scene{position:absolute;inset:0;display:grid;place-items:center;text-align:center;padding:12% 8% 15%;opacity:0;transform:translateY(12px);pointer-events:none}
.scene-one{animation:scene-one 15s ease-in-out infinite}
.scene-two{animation:scene-two 15s ease-in-out infinite}
.scene-three{animation:scene-three 15s ease-in-out infinite}
.wordmark{display:flex;justify-content:center;align-items:center;color:#f5fff9;font-size:clamp(92px,22vw,260px);font-weight:750;line-height:.9;letter-spacing:.015em;text-shadow:0 12px 70px rgba(0,230,138,.12)}
.letter{display:inline-block;opacity:0;transform:translateY(46px) scale(.86);animation:letter-bounce 720ms cubic-bezier(.2,.82,.22,1.12) calc(.65s + var(--letter-index)*95ms) both}
.wordmark .letter:nth-child(2n){color:#00e68a}
.scene-caption{margin-top:clamp(22px,4vw,48px);color:#98b3a5;font-size:clamp(10px,1.2vw,14px);font-weight:600;letter-spacing:.24em;text-transform:uppercase}
.subtitle{max-width:90%;margin:0 auto;color:#f7fff9;font-size:clamp(36px,8.4vw,104px);font-weight:650;letter-spacing:-.055em;line-height:1.04;text-wrap:balance;opacity:0;transform:translateY(30px);animation:copy-slide 850ms cubic-bezier(.2,.75,.2,1) 5.2s both}
.subtitle span{color:#00e68a}
.scene-two .scene-caption{opacity:0;animation:caption-in 650ms ease-out 5.75s both}
.closing{max-width:14ch;margin:0 auto;color:#f6fff9;font-size:clamp(38px,7vw,88px);font-weight:630;letter-spacing:-.055em;line-height:1.05;text-wrap:balance;opacity:0;transform:translateY(18px);animation:closing-in 850ms cubic-bezier(.2,.75,.2,1) 10.1s both}
.cta{display:inline-flex;align-items:center;gap:12px;margin-top:clamp(22px,4vw,40px);padding:14px 22px;border:1px solid rgba(0,230,138,.46);border-radius:999px;background:linear-gradient(120deg,rgba(0,230,138,.16),rgba(0,230,138,.04));box-shadow:0 0 34px rgba(0,230,138,.18),inset 0 0 20px rgba(0,230,138,.04);color:#b9ffdd;font-size:clamp(11px,1.2vw,14px);font-weight:650;letter-spacing:.12em;text-transform:uppercase;opacity:0;animation:cta-in 700ms ease-out 10.65s both,cta-glow 2.8s 11.4s ease-in-out infinite alternate}
.cta-dot{width:7px;height:7px;border-radius:50%;background:#00e68a;box-shadow:0 0 14px #00e68a}
.controls{position:absolute;z-index:3;right:clamp(18px,4vw,48px);bottom:clamp(18px,4vw,40px);display:flex;align-items:center;gap:14px}
.replay{display:inline-flex;align-items:center;justify-content:center;gap:9px;min-height:44px;padding:0 17px;border:1px solid rgba(197,226,210,.2);border-radius:999px;background:rgba(15,26,19,.78);color:#eafff2;font:600 12px Inter,"Segoe UI",Arial,sans-serif;letter-spacing:.03em;cursor:pointer;backdrop-filter:blur(12px);transition:border-color .2s ease,background .2s ease,transform .2s ease}
.replay:hover{transform:translateY(-2px);border-color:rgba(0,230,138,.6);background:rgba(0,230,138,.12)}
.replay:focus-visible{outline:2px solid #00e68a;outline-offset:3px}
.replay svg{width:14px;height:14px}
.progress{position:absolute;z-index:2;right:0;bottom:0;left:0;height:2px;background:rgba(255,255,255,.08)}
.progress:after{display:block;width:100%;height:100%;content:"";transform:scaleX(0);transform-origin:left;background:#00e68a;box-shadow:0 0 12px #00e68a;animation:progress-run 15s linear infinite}
.stage.replay-now .scene,.stage.replay-now .letter,.stage.replay-now .subtitle,.stage.replay-now .closing,.stage.replay-now .cta,.stage.replay-now .eyebrow,.stage.replay-now .title,.stage.replay-now .progress:after{animation-play-state:paused!important}
.stage.replay-now .scene,.stage.replay-now .letter,.stage.replay-now .subtitle,.stage.replay-now .closing,.stage.replay-now .cta,.stage.replay-now .eyebrow,.stage.replay-now .title,.stage.replay-now .progress:after{animation:none!important}
.stage.replay-now .scene{opacity:0}
.stage.replay-now .scene-one{animation:scene-one 15s ease-in-out infinite!important}
.stage.replay-now .scene-two{animation:scene-two 15s ease-in-out infinite!important}
.stage.replay-now .scene-three{animation:scene-three 15s ease-in-out infinite!important}
.stage.replay-now .letter{animation:letter-bounce 720ms cubic-bezier(.2,.82,.22,1.12) calc(.65s + var(--letter-index)*95ms) both!important}
.stage.replay-now .eyebrow{animation:eyebrow-in 1.1s .2s ease-out forwards!important}
.stage.replay-now .title{animation:title-in 1s .35s ease-out forwards!important}
.stage.replay-now .subtitle{animation:copy-slide 850ms cubic-bezier(.2,.75,.2,1) 5.2s both!important}
.stage.replay-now .scene-two .scene-caption{animation:caption-in 650ms ease-out 5.75s both!important}
.stage.replay-now .closing{animation:closing-in 850ms cubic-bezier(.2,.75,.2,1) 10.1s both!important}
.stage.replay-now .cta{animation:cta-in 700ms ease-out 10.65s both,cta-glow 2.8s 11.4s ease-in-out infinite alternate!important}
.stage.replay-now .progress:after{animation:progress-run 15s linear infinite!important}
@keyframes letter-bounce{0%{opacity:0;transform:translateY(46px) scale(.86)}72%{opacity:1;transform:translateY(-7px) scale(1.035)}100%{opacity:1;transform:translateY(0) scale(1)}}
@keyframes scene-one{0%,4%{opacity:0;transform:translateY(18px)}9%,27%{opacity:1;transform:translateY(0)}33%,100%{opacity:0;transform:translateY(-12px)}}
@keyframes scene-two{0%,34%{opacity:0;transform:translateY(16px)}40%,60%{opacity:1;transform:translateY(0)}66%,100%{opacity:0;transform:translateY(-12px)}}
@keyframes scene-three{0%,67%{opacity:0;transform:translateY(16px)}73%,94%{opacity:1;transform:translateY(0)}100%{opacity:0;transform:translateY(-10px)}}
@keyframes copy-slide{to{opacity:1;transform:translateY(0)}}
@keyframes closing-in{to{opacity:1;transform:translateY(0)}}
@keyframes caption-in{to{opacity:1}}
@keyframes cta-in{to{opacity:1}}
@keyframes cta-glow{to{box-shadow:0 0 46px rgba(0,230,138,.32),inset 0 0 24px rgba(0,230,138,.08)}}
@keyframes eyebrow-in{to{opacity:1}}
@keyframes title-in{to{opacity:.72}}
@keyframes glow-drift{to{transform:translate3d(12vw,5vh,0) scale(1.15);opacity:.3}}
@keyframes progress-run{to{transform:scaleX(1)}}
@media(max-width:600px){.stage{width:100vw;height:100svh;min-height:0}.eyebrow{top:12%}.title{top:18%;font-size:11px;letter-spacing:.1em}.scene{padding:24% 6% 25%}.wordmark{font-size:clamp(76px,24vw,140px)}.subtitle{font-size:clamp(36px,10vw,62px)}.closing{font-size:clamp(38px,10vw,62px)}.glow{filter:blur(55px)}.controls{right:18px;bottom:20px}}
@media(prefers-reduced-motion:reduce){.glow,.progress:after{animation:none}.scene{position:relative;inset:auto;min-height:33.333%;padding:1.5rem 1rem;opacity:1;transform:none;animation:none}.stage{height:auto;min-height:100svh;display:flex;flex-direction:column;justify-content:center}.wordmark,.subtitle,.closing,.eyebrow,.title,.cta,.scene-caption,.letter{opacity:1;transform:none;animation:none}.title,.eyebrow{position:relative;top:auto;margin:.5rem}.controls{position:relative;right:auto;bottom:auto;margin:1.5rem auto}.scene-caption{margin-top:1rem}}
</style>
</head>
<body>
<main class="stage" id="stage" aria-label="${escapeHtml(title)} animated introduction">
<div class="glow glow-a" aria-hidden="true"></div><div class="glow glow-b" aria-hidden="true"></div><div class="grain" aria-hidden="true"></div>
<p class="eyebrow">A new kind of work partner</p><p class="title">${escapeHtml(title)}</p>
<section class="scene scene-one" aria-label="Scene one: ${escapeHtml(wordmark)}"><div><div class="wordmark" aria-label="${escapeHtml(wordmark)}">${renderLetters(wordmark)}</div><p class="scene-caption">The work agent that gets it done</p></div></section>
<section class="scene scene-two" aria-label="Scene two: ${escapeHtml(subtitle)}"><div><h1 class="subtitle">${escapeHtml(subtitle).replace(/(Chat\.|Work\.|Done\.?)/g, '<span>$1</span>')}</h1><p class="scene-caption">From first thought to finished work</p></div></section>
<section class="scene scene-three" aria-label="Scene three: ${escapeHtml(closingLine)}"><div><h2 class="closing">${escapeHtml(closingLine)}</h2><div class="cta"><span class="cta-dot" aria-hidden="true"></span>Ideas into action</div></div></section>
<div class="controls"><button class="replay" id="replay" type="button" aria-label="Replay animation"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.64-6.36L3 8"/><path d="M3 3v5h5"/></svg><span>Replay</span></button></div>
<div class="progress" aria-hidden="true"></div>
</main>
<script>
const stage=document.getElementById('stage');
document.getElementById('replay').addEventListener('click',()=>{if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;stage.classList.remove('replay-now');void stage.offsetWidth;stage.classList.add('replay-now');requestAnimationFrame(()=>stage.classList.remove('replay-now'))});
</script>
</body>
</html>`
}
