import { runGauntlet, gauntletMarkdown } from '../server/intelligence/eval-gauntlet.js'
const report = await runGauntlet()
console.log(gauntletMarkdown(report))
process.exit(report.failed === 0 ? 0 : 1)
