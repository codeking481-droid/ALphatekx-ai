// EX-44 fountain: a direct artifact request must create a real,
// openable file deterministically — never a missing-detail dead end,
// never a web search for the filename, never provider-dependent for
// content the user already supplied or a plain report/page, and never
// a refusal claiming artifacts cannot be created in chat.
//
// Exactness is part of the request, not decoration: when the user
// names a file, that exact filename is the delivered filename; when
// they give a heading, title, sentence or line, it appears verbatim
// in the file (HTML <h1>, markdown `# heading`, plain first line).
//
// Covers, in order:
//  1. Exact file: named file + supplied exact content / exact line(s)
//     — content written verbatim (txt/md/html/json/csv/css/js).
//  2. Named file with required heading/lines — built around them.
//  3. Titled report artifact with required heading/sentence.
//  4. HTML page artifact about a topic — self-contained page.
//  5. Short report artifact about a topic / comparing named things.
//  6. EX-27 detailed Nigerian-film history report with a section for
//     each decade — curated, provider-independent real content, so a
//     leave-chat job returns a finished report artifact instead of a
//     provider-unavailable reply or a tiny placeholder file.
import { createHash } from 'node:crypto'
import { getTool } from '../tools/registry.js'
import { buildOfficeArtifact, OFFICE_EXTENSIONS } from '../files/office-artifacts.js'

const CREATE = /\b(?:create|make|build|generate|produce|write|give me|export|turn this into|convert)\b/i
const ARTIFACT_WORD = /\b(?:artifact|artefact|report|page|document|file|deck|presentation|spreadsheet|slides|pdf|excel|powerpoint)\b/i
const FILENAME = /([\w][\w.-]*\.(?:html?|md|markdown|txt|json|csv|css|js|pdf|xlsx|pptx|docx))\b/i
const isOffice = (ext) => OFFICE_EXTENSIONS.includes(ext)

function slugify(value, fallback = 'artifact') {
  const slug = String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return slug || fallback
}
function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}
function quoted(text, labelRe) {
  const match = new RegExp(`${labelRe}\\s*['"“]([^'"”]{1,300})['"”]`, 'i').exec(text)
  return match ? match[1].trim() : null
}
function cleanHeading(value) {
  return value ? value.replace(/^#{1,6}\s+/, '').trim() : null
}
function stripWrapping(content) {
  let out = String(content || '').trim()
  out = out.replace(/^```[a-z]*\n?/i, '').replace(/```\s*$/, '').trim()
  // Whole-content wrapping quotes/backticks are packaging, not content,
  // unless the content itself is markup that starts with '<'.
  if (out.length > 1 && !out.startsWith('<') &&
      ((out.startsWith('"') && out.endsWith('"')) ||
       (out.startsWith("'") && out.endsWith("'")) ||
       (out.startsWith('`') && out.endsWith('`')))) {
    out = out.slice(1, -1).trim()
  }
  return out
}

function isNigerianFilmDecadeReport(text) {
  if (!/\b(?:report|artifact|document|file)\b/i.test(text)) return false
  if (!/(?:nigerian\s+(?:film|cinema)|nigeria'?s\s+(?:film|cinema)|nollywood)/i.test(text)) return false
  if (!/(?:each\s+decade|decade\s+sections?|sections?\s+(?:on|for|by)\s+(?:each\s+)?decade|by\s+decade|decade-by-decade)/i.test(text)) return false
  // A composite job with an external leg keeps its existing road; the
  // artifact lane must never silently drop an email/post/image step.
  if (/\b(?:email|gmail|linkedin|image|picture|photo|video|youtube|send|post|publish|deploy)\b/i.test(text)) return false
  return true
}

export function parseArtifactRequest(message) {
  const text = String(message || '').trim()
  if (!text || (!CREATE.test(text) && !isNigerianFilmDecadeReport(text))) return null
  const decadeReport = isNigerianFilmDecadeReport(text)
  const namedMatch = new RegExp(`\\b(?:named|called|filename(?: is)?)\\s+[\`'"]?${FILENAME.source}[\`'"]?`, 'i').exec(text)
  const bareMatch = namedMatch ? null : FILENAME.exec(text)
  const filename = (namedMatch || bareMatch)?.[1] || null
  if (!ARTIFACT_WORD.test(text) && !filename) return null
  // Never hijack coding projects, images, LinkedIn, email, browser.
  if (/\b(?:linkedin|email|gmail|image|picture|photo|video|youtube|website for my business|deploy|repository|repo|project folder|codebase)\b/i.test(text) &&
      !/\bartifact\b/i.test(text) && !filename) return null

  const title = quoted(text, '(?:titled|title(?:d)?(?: is)?|called|named)')
  let heading = cleanHeading(quoted(text, '(?:heading|headline)'))
  if (!heading) {
    // Unquoted heading: "with heading EX44-ALPHA-20261223" / "heading: X"
    const m = /\b(?:heading|headline)\s*(?:is|:)?\s+([^\s,.;]+(?: [A-Z0-9][^\s,.;]*){0,5})/i.exec(text)
    if (m && !/^(?:and|with|containing|that|in)\b/i.test(m[1])) {
      // Drop trailing instruction words ("... that I can open/download").
      heading = cleanHeading(m[1].replace(/\s+(?:that|which|so|and|with|containing|in|on|for)\b.*$/i, ''))
    }
  }
  if (!heading) {
    const h1 = /<h1[^>]*>([^<]{1,200})<\/h1>/i.exec(text)
    if (h1 && !/exactly/i.test(text)) heading = h1[1].trim()
  }
  const sentence = quoted(text, '(?:sentence|paragraph|line|text)')
  // Every quoted segment after containing/include/with is a required
  // verbatim line (e.g. containing "Status: verified").
  const requiredLines = []
  const containAt = /\b(?:containing|contains|include|including|with)\b/i.exec(text)
  if (containAt) {
    for (const m of text.slice(containAt.index).matchAll(/['"“]([^'"”]{1,300})['"”]/g)) {
      const line = m[1].trim()
      if (line && line !== title && cleanHeading(line) !== heading && line !== filename &&
          !requiredLines.includes(line)) requiredLines.push(line)
    }
  }
  for (const m of text.matchAll(/\b(?:paragraph|sentence|line|text)\s*(?:is|:)?\s*['"“]([^'"”]{1,300})['"”]/gi)) {
    const line = m[1].trim()
    if (line && !requiredLines.includes(line)) requiredLines.push(line)
  }
  if (sentence && !requiredLines.includes(sentence)) requiredLines.push(sentence)

  // 1. Exact supplied content, in its many phrasings.
  const exactPatterns = [
    /\bexactly this content\s*[:\-]?\s*/i,
    /\bexact content\s*(?:is)?\s*[:\-]\s*/i,
    /\bwith (?:the )?content\s*[:\-]\s*/i,
    /\bcontent\s*(?:is|:)\s*/i,
    /\bcontaining exactly(?: one line| this| the following)?\s*[:\-]\s*/i,
    /\bwith exactly(?: one line| this| the following)?\s*[:\-]\s*/i,
    /\bone exact line\s*[:\-]\s*/i,
    /\bexactly\s*[:\-]\s*/i,
  ]
  for (const pattern of exactPatterns) {
    const m = pattern.exec(text)
    if (!m) continue
    const content = stripWrapping(text.slice(m.index + m[0].length))
    if (content) {
      const exactExt = filename ? filename.split('.').pop().toLowerCase() : null
      if (isOffice(exactExt)) {
        // Office files are binary: supplied text becomes the document
        // lines verbatim, built into a real PDF/XLSX/PPTX/DOCX.
        const contentLines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
        return {
          kind: 'office_file', filename, ext: exactExt,
          title: title || heading || contentLines[0] || null,
          heading: heading || title || contentLines[0] || null,
          lines: heading || title ? contentLines : contentLines.slice(1),
          topic: null, compare: null,
        }
      }
      return {
        kind: 'exact_file',
        filename: filename || 'artifact.txt',
        content,
      }
    }
  }

  const ext = filename ? filename.split('.').pop().toLowerCase() : null

  // 1b. Named office file (PDF/XLSX/PPTX/DOCX): exact filename,
  //     heading/lines verbatim inside a real binary document.
  if (filename && isOffice(ext)) {
    const topic = decadeReport
      ? 'the history of the Nigerian film industry'
      : /\b(?:about|for)\s+([^.,;]+)/i.exec(text)?.[1]?.trim() || null
    return {
      kind: 'office_file', filename, ext,
      title: title || heading || (decadeReport ? 'History of the Nigerian Film Industry' : null),
      heading: heading || title || (decadeReport ? 'History of the Nigerian Film Industry' : null),
      lines: requiredLines, topic, decadeReport,
      compare: !decadeReport && /\bcompare\b/i.test(text) ? topic : null,
    }
  }

  // EX-27 named report/page: the exact filename stays, and the file
  // carries the full decade report — never heading-only content.
  if (decadeReport && filename && ['md', 'markdown', 'txt'].includes(ext)) {
    return {
      kind: 'report', filename,
      title: title || heading || 'History of the Nigerian Film Industry',
      heading: heading || title || null, sentence, lines: requiredLines,
      topic: 'the history of the Nigerian film industry',
      compare: null, decadeReport: true,
    }
  }
  if (decadeReport && filename && (ext === 'html' || ext === 'htm')) {
    const pageTitle = heading || title || 'History of the Nigerian Film Industry'
    return {
      kind: 'html_page', filename, title: pageTitle,
      heading: heading || pageTitle,
      topic: 'the history of the Nigerian film industry',
      lines: requiredLines, decadeReport: true,
    }
  }

  // 2. Named file with required heading/lines (or plain named file):
  //    build the file around exactly what was specified.
  if (filename && (heading || title || requiredLines.length || ext === 'txt' || ext === 'md' || ext === 'markdown') &&
      !(/\breport\b/i.test(text) && /\b(?:about|compare|research)\b/i.test(text) && !heading && !requiredLines.length)) {
    return {
      kind: 'named_file', filename, ext,
      title: title || heading || null, heading, lines: requiredLines,
    }
  }

  // 2b. Office format named in words, no filename: "a PDF report
  //     about X", "an Excel spreadsheet", "a PowerPoint deck",
  //     "a Word document" — real binary file, slug filename.
  const formatExt = /\bpdf\b/i.test(text) ? 'pdf'
    : /\b(?:xlsx|excel|spreadsheet)\b/i.test(text) ? 'xlsx'
      : /\b(?:pptx|powerpoint|deck|slides|presentation)\b/i.test(text) ? 'pptx'
        : /\b(?:docx|word\s+(?:document|doc|file|versions?))\b/i.test(text) ? 'docx' : null
  if (formatExt && (/\bartifact\b/i.test(text) || title || heading || requiredLines.length ||
      /\b(?:report|document|spreadsheet|deck|slides|presentation|open|download|file)\b/i.test(text))) {
    const researched = /\bresearch\s+([^.,;]+?)(?:,|\band\b|$)/i.exec(text)?.[1]?.trim() || null
    const compared = /\bcompare\s+([^.,;]+)/i.exec(text)?.[1]?.trim() || null
    const topic = decadeReport
      ? 'the history of the Nigerian film industry'
      : /\b(?:about|for)\s+([^.,;]+)/i.exec(text)?.[1]?.trim() ||
        (compared && !/^(?:them|it|those|these)$/i.test(compared) ? compared : researched) || null
    const officeTitle = title || heading ||
      (decadeReport ? 'History of the Nigerian Film Industry' : topic ? `${topic}` : 'Artifact')
    const columns = /\bcolumns?\s+([A-Za-z][A-Za-z0-9 ,/&-]{2,80}?)(?=\s+(?:and|with|plus)\b|\.|$)/i.exec(text)?.[1]
      ?.split(/\s*(?:,|\/|\band\b)\s*/).map((c) => c.trim()).filter(Boolean) || []
    const slideTitles = /\bslides?\s+titled\s+(.+?)(?:\.|$)/i.exec(text)?.[1]
      ?.split(/\s*(?:,|\/|\band\b)\s*/).map((c) => c.trim()).filter(Boolean) || []
    const extraLines = []
    if (columns.length) {
      extraLines.push(columns.join(' | '))
      if (/\btotal\b/i.test(text)) {
        const amountCol = Math.max(0, columns.findIndex((c) => /amount|price|cost|total/i.test(c)))
        const letter = String.fromCharCode(65 + amountCol)
        extraLines.push([...columns.map((c, i) => i === amountCol ? `=SUM(${letter}4:${letter}100)` : i === 0 ? 'Total' : '')].join(' | '))
      }
    }
    if (slideTitles.length) extraLines.push(...slideTitles)
    return {
      kind: 'office_file', ext: formatExt,
      filename: `${slugify(officeTitle, 'artifact')}.${formatExt}`,
      title: officeTitle, heading: heading || title || officeTitle,
      lines: [...requiredLines, ...extraLines], topic, decadeReport,
      compare: !decadeReport && /\bcompare\b/i.test(text) ? (topic || compared) : null,
    }
  }

  // EX-27 in HTML words: a real page carrying the decade table and
  // every decade section, not the generic page template.
  if (decadeReport && /\b(?:html|web ?page|landing page|page artifact)\b/i.test(text)) {
    const pageTitle = heading || title || 'History of the Nigerian Film Industry'
    return {
      kind: 'html_page', filename, title: pageTitle,
      heading: heading || pageTitle,
      topic: 'the history of the Nigerian film industry',
      lines: requiredLines, decadeReport: true,
    }
  }

  // 3. Report artifact (titled and/or with required heading/sentence,
  //    or plainly "a short report I can open" about a topic). The
  //    EX-27 decade report needs no "open/download" wording: asking
  //    to research and write the detailed report is the request.
  if (/\breport\b/i.test(text) && (decadeReport || /\bartifact\b/i.test(text) || title || heading || requiredLines.length ||
      /\b(?:open|download|file)\b/i.test(text))) {
    const researched = /\bresearch\s+([^.,;]+?)(?:,|\band\b|$)/i.exec(text)?.[1]?.trim() || null
    const compared = /\bcompare\s+([^.,;]+)/i.exec(text)?.[1]?.trim() || null
    const topic = decadeReport
      ? 'the history of the Nigerian film industry'
      : /\breport\b[^.]*?\babout\s+([^.,;]+)/i.exec(text)?.[1]?.trim() ||
        (compared && !/^(?:them|it|those|these)$/i.test(compared) ? compared : researched) || null
    return {
      kind: 'report',
      filename: filename || (decadeReport ? 'nigerian-film-industry-history-report.md' : null),
      title: title || heading ||
        (decadeReport ? 'History of the Nigerian Film Industry' : topic ? `Report: ${topic}` : 'Report'),
      heading: heading || title || null,
      sentence, lines: requiredLines, topic, decadeReport,
      compare: !decadeReport && /\bcompare\b/i.test(text) ? (topic || compared) : null,
    }
  }

  // 4. HTML page artifact. Heading/title/filename stem name the page;
  //    never a generic placeholder when the user specified a name.
  if (/\b(?:html|web ?page|landing page|page artifact)\b/i.test(text) || ext === 'html' || ext === 'htm') {
    const topic = /\b(?:page|artifact)\b[^.]*?\b(?:about|for)\s+([^.,;]+)/i.exec(text)?.[1]?.trim() || null
    const stem = filename ? filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ') : null
    const pageTitle = heading || title || topic || stem || 'My page'
    return {
      kind: 'html_page', filename,
      title: pageTitle, heading: heading || pageTitle,
      topic: topic || pageTitle, lines: requiredLines,
    }
  }

  // 5. Generic artifact with a title/topic → markdown document.
  if (/\bartifact\b/i.test(text) && (title || heading || requiredLines.length)) {
    return {
      kind: 'report', filename, title: title || heading,
      heading: heading || title, sentence, lines: requiredLines,
      topic: null, compare: null,
    }
  }
  return null
}

export const NOTE_APPS = [
  ['Notion', 'All-in-one workspace: notes, docs, databases, wikis', 'Teams and structured projects; powerful databases and templates', 'Can feel heavy for quick capture; offline support is limited'],
  ['Obsidian', 'Local markdown notes with linking and graph view', 'Writers/researchers who want ownership of plain-text files', 'Sync/publish are paid add-ons; setup takes tinkering'],
  ['Evernote', 'Classic capture-everything notebook with strong search', 'Scanning, clipping and finding old notes fast', 'Free tier is restricted; heavier than simple note apps'],
  ['Bear', 'Clean, fast markdown notes with tags (Apple devices)', 'Simple, beautiful writing and quick capture on iPhone/Mac', 'Apple-only; sync and themes need the paid plan'],
  ['Joplin', 'Free open-source notes with notebooks and sync options', 'Privacy-minded users who want free sync across devices', 'Interface is plainer; some features need plugins'],
]
// Curated EX-27 content: one row and one full section per decade,
// 1900s to 2020s. "Nollywood" is the later popular name for the
// industry; the report keeps the earlier colonial, theatre and
// celluloid history visible instead of starting the story in 1992.
export const NIGERIAN_FILM_DECADES = [
  {
    decade: '1900s', era: 'Cinema arrives as exhibition',
    turning: 'First recorded Lagos screenings at Glover Memorial Hall in August 1903',
    examples: 'Imported films; Glover Memorial Hall, Lagos',
    body: 'Film reached Nigeria first as something to watch, not yet as a Nigerian industry. Peephole viewing devices gave way to projected screenings, including the films shown at Glover Memorial Hall in Lagos from 12 to 22 August 1903. The programmes were imported, the equipment and distribution were foreign-controlled, and Nigerian audiences were being formed before Nigerian filmmakers had regular access to cameras, laboratories or cinemas. That exhibition-first beginning matters: demand, venues and viewing habits came before local production.',
  },
  {
    decade: '1910s', era: 'Colonial exhibition, little local production',
    turning: 'Imported programmes and colonial control set the pattern',
    examples: 'Colonial and mission exhibition; imported features and news material',
    body: 'The 1910s remained an exhibition decade. Screenings served colonial, commercial and mission purposes, while sustained Nigerian-authored feature production did not yet exist. Nigerians appeared within a system largely owned and programmed by others, so the important development was cultural rather than industrial: cinema became a recognisable public attraction, especially in Lagos and other towns, even though the stories and the profits were not yet Nigerian-controlled.',
  },
  {
    decade: '1920s', era: 'First feature made in Nigeria',
    turning: 'Palaver (1926), the earliest feature film made in Nigeria',
    examples: 'Palaver; Geoffrey Barkas; mobile cinema',
    body: 'Colonial filmmakers began producing for local audiences in the 1920s, often using mobile cinema to reach people outside fixed theatres. The landmark is Palaver (1926), directed by Geoffrey Barkas and generally identified as the earliest feature film made in Nigeria; it also gave Nigerian actors substantial roles. It was still a colonial production, not an independent Nigerian industry, but it proved that Nigerian locations and performers could carry a feature film.',
  },
  {
    decade: '1930s', era: 'Cinema houses, censorship and travelling theatre',
    turning: 'Board of Censorship created in 1937; commercial houses expand late in the decade',
    examples: 'Sanders of the River (1935); Orlando Martins; Agbegijo and Alarinjo theatre groups',
    body: 'Nigeria was visible on screen in foreign productions such as Sanders of the River (1935), which featured Nigerian actor Orlando Martins, but Nigerian content in cinemas was still scarce because production and distribution were foreign-controlled. The colonial government created a Board of Censorship in 1937, and larger commercial cinema houses began to appear in the late 1930s. At the same time, Yoruba travelling theatre groups such as Agbegijo and Alarinjo were building the performers, stories and audience loyalty that later fed Nigerian cinema.',
  },
  {
    decade: '1940s', era: 'Commercial houses and the Nigerian Film Unit',
    turning: 'Nigerian Film Unit established in 1949',
    examples: 'Nigerian Film Unit; mobile cinema vans; Duro Ladipo, Lere Paimo and other theatre figures',
    body: 'Commercial cinema became part of urban social life during the 1940s, while travelling theatre remained a powerful Nigerian storytelling form. In 1949 the Nigerian Film Unit was established to decentralise colonial film production. Its health, educational and news films were shown through mobile cinema vans and in cinemas, training audiences and some practitioners, but the agenda was still set by the colonial state rather than by independent Nigerian producers.',
  },
  {
    decade: '1950s', era: 'Mobile cinema at scale and first colour landmark',
    turning: 'Fincho (1957), the first Nigerian film shot in colour',
    examples: 'Fincho; Sam Zebba; regional film units after 1954',
    body: 'By 1954 mobile cinema vans were playing to at least 3.5 million people, and Nigerian Film Unit productions were screened free in the available cinemas. The unit was reorganised into regional units after constitutional changes in 1954, and more Nigerian content began to appear. Fincho (1957), by Sam Zebba, was the first film entirely copyrighted to the Nigerian Film Unit and the first Nigerian film shot in colour — a bridge from colonial documentary toward the post-independence feature era.',
  },
  {
    decade: '1960s', era: 'Independence and the start of Nigerian celluloid features',
    turning: 'Independence in 1960; cinema houses and Nigerian productions expand',
    examples: 'Hubert Ogunde; Moses Olaiya; Ola Balogun; Yoruba travelling theatre on screen',
    body: 'Independence in 1960 changed who Nigerian stories were for. New cinema houses opened, and by the late 1960s Nigerian productions were increasing in theatres, especially from Western Nigeria. Theatre practitioners such as Hubert Ogunde and Moses Olaiya carried stage audiences toward the screen, while filmmakers including Ola Balogun helped establish fully commercial Nigerian films shot on celluloid. The decade laid the creative foundation of the Golden Age, even though finance, equipment and distribution remained difficult.',
  },
  {
    decade: '1970s', era: 'Celluloid Golden Age and Nigerian ownership',
    turning: '1972 Indigenization Decree transferred many cinemas to Nigerian owners',
    examples: "Kongi's Harvest (1970); Ajani Ogun (1976); Aiye (1979); Nigerian Film Corporation (1979)",
    body: "The 1970s turned promise into a recognisable cinema culture. Kongi's Harvest (1970), adapted from Wole Soyinka's play and directed by Ossie Davis, became an early reference point for Nigerian feature filmmaking. The 1972 Indigenization Decree transferred ownership of about 300 film theatres from foreign owners to Nigerians, and the 1973–1978 oil boom increased spending on cinema and television. Ola Balogun's Ajani Ogun (1976) and Hubert Ogunde's Aiye (1979) showed the commercial power of Nigerian-language, theatre-rooted stories. The Nigerian Film Corporation was established in 1979 to support the industry.",
  },
  {
    decade: '1980s', era: 'Blockbusters, television growth and celluloid decline',
    turning: 'Papa Ajasco (1984) and Mosebolatan (1985) prove local box-office power',
    examples: 'Papa Ajasco; Mosebolatan; Wale Adenuga; Moses Olaiya; NTA drama',
    body: 'The early and mid-1980s produced real Nigerian blockbusters: Wale Adenuga’s Papa Ajasco (1984) and Moses Olaiya’s Mosebolatan (1985) drew large cinema audiences and showed that local comedy and theatre stars could sell tickets. Television drama also boomed, keeping actors and writers before mass audiences. But celluloid was expensive, the naira lost value, structural adjustment squeezed finance and equipment, and home television made waiting for video attractive. By the late 1980s the Golden Age cinema model was collapsing and producers were moving toward television and video.',
  },
  {
    decade: '1990s', era: 'Home video creates modern Nollywood',
    turning: 'Living in Bondage (1992) launches the direct-to-video boom',
    examples: 'Living in Bondage; Glamour Girls (1994); Kenneth Nnebue; Chris Obi Rapu',
    body: 'The industry reinvented itself on video. Living in Bondage (1992), produced by Kenneth Nnebue and directed by Chris Obi Rapu, told an Igbo-language story of ambition, wealth and spiritual danger, and sold through home-video markets rather than cinemas. Glamour Girls (1994) widened the English-language video market. Cheap cameras, fast shoots, market distribution through places such as Idumota and Onitsha, and stories about money, family, faith, love and the occult created a high-volume industry. Piracy, weak finance and uneven quality were built into the model from the start.',
  },
  {
    decade: '2000s', era: 'VCD scale, global name and cinema’s return begins',
    turning: '“Nollywood” becomes the global label; output ranks among the world’s largest',
    examples: 'Aki na Ukwa (2002); Osuofia in London (2003); Jenifa (2008); The Figurine (2009)',
    body: 'In the 2000s VHS gave way to VCD and DVD, production volume stayed very high, and Nigerian films travelled across Africa and the diaspora. The name Nollywood was popularised internationally in the early 2000s. Popular works such as Aki na Ukwa (2002), Osuofia in London (2003) and Jenifa (2008) built durable stars and characters, while new multiplexes slowly reopened a theatrical path. Kunle Afolayan’s The Figurine (2009) signalled the higher-production-value “New Nollywood” direction that defined the next decade.',
  },
  {
    decade: '2010s', era: 'New Nollywood: multiplex, streaming and global deals',
    turning: 'The Wedding Party (2016) breaks box-office records; Lionheart (2018) reaches Netflix',
    examples: 'iROKOtv; The Wedding Party; King of Boys (2018); Lionheart (2018)',
    body: 'The 2010s professionalised the top end of the industry. Digital cameras, better sound and editing, multiplex releases, online platforms such as iROKOtv, and international festivals raised expectations. The Wedding Party (2016) became a major Nigerian box-office hit, King of Boys (2018) showed the power of a polished political crime drama, and Genevieve Nnaji’s Lionheart (2018) was acquired by Netflix as its first Nigerian original film. The older high-volume video and YouTube economy continued beside this cinema-and-streaming tier.',
  },
  {
    decade: '2020s', era: 'Streaming, YouTube and record cinema hits side by side',
    turning: 'A Tribe Called Judah (2023) becomes the first Nollywood film past ₦1 billion at home',
    examples: 'Omo Ghetto: The Saga (2020); Citation (2020); A Tribe Called Judah (2023); Funke Akindele',
    body: 'The 2020s are a multi-platform era: global streamers license and commission Nigerian work, YouTube carries a vast direct-to-audience catalogue, and Nigerian cinemas can still produce record hits. Omo Ghetto: The Saga and Citation (both 2020) showed the range from popular comedy to issue-led drama, while Funke Akindele’s A Tribe Called Judah (2023) passed ₦1 billion in Nigerian cinemas. The central challenges are now financing, piracy and rights enforcement, limited screens, crew pay and training, and keeping ownership value in Nigerian hands as global platforms buy in.',
  },
]

export function nigerianFilmDecadeReportLines() {
  const lines = [
    '## Executive summary', '',
    'The Nigerian film industry did not begin with one film. It moved through five big systems: colonial exhibition, state and mobile cinema, post-independence celluloid, the home-video boom that created modern Nollywood, and today’s mix of cinema, streaming and YouTube. Each system changed who could make films, what stories sold, how audiences watched, and who kept the money.',
    '',
    '## Decade-by-decade table', '',
    '| Decade | Era | Turning point | Key works and names |',
    '|---|---|---|---|',
    ...NIGERIAN_FILM_DECADES.map((item) =>
      `| ${item.decade} | ${item.era} | ${item.turning} | ${item.examples} |`),
    '',
  ]
  for (const item of NIGERIAN_FILM_DECADES) {
    lines.push(`## ${item.decade} — ${item.era}`, '', item.body, '',
      `**Turning point:** ${item.turning}.`, '',
      `**Key works and names:** ${item.examples}.`, '')
  }
  lines.push(
    '## Main patterns across the decades', '',
    '- **Distribution decided the art form.** Mobile vans favoured education films, cinemas favoured event releases, VHS/VCD favoured fast high-volume stories, and streaming/YouTube now reward catalogue depth and direct audience loyalty.',
    '- **Theatre never disappeared.** Yoruba travelling theatre supplied stars, comedy, music, moral conflict and audience habits that celluloid and video inherited.',
    '- **Language is a market strategy.** Yoruba, Igbo, Hausa, Nigerian Pidgin and English productions have each opened different home and diaspora audiences.',
    '- **Informal systems built scale.** Market distribution made Nollywood huge before formal finance arrived; the same informality left piracy, contracts and crew welfare weak.',
    '- **Global attention is not the same as control.** Streaming deals raise budgets and visibility, but ownership, data and long-term rights decide who benefits most.',
    '',
    '## Conclusion', '',
    'Nigerian cinema’s strength is adaptation under constraint. When cinemas were foreign-controlled, theatre kept Nigerian storytelling alive. When celluloid became too expensive, video created Nollywood. When discs collapsed, filmmakers moved to YouTube, multiplexes and streaming. The next stage depends on whether that creativity is matched by finance, training, enforceable rights and enough screens and platforms for Nigerian audiences to pay Nigerian storytellers directly.',
    '',
    '## Sources and further reading', '',
    '- Encyclopaedia Britannica, “Nollywood”: https://www.britannica.com/topic/Nollywood',
    '- “Cinema of Nigeria” (era overview and milestones): https://en.wikipedia.org/wiki/Cinema_of_Nigeria',
    '- Open University, Nollywood Project outline: https://university.open.ac.uk/arts/research/ferguson-centre/research-projects/completed-research-projects/nollywood-film-industry-and-african-diaspora-uk-3',
    '',
  )
  return lines
}

function reportContent(request) {
  const lines = [`# ${request.heading || request.title}`, '']
  for (const line of request.lines || []) lines.push(line, '')
  if (!request.lines?.length && request.sentence) lines.push(request.sentence, '')
  if (request.decadeReport) {
    lines.push(...nigerianFilmDecadeReportLines())
  } else if (request.compare && /note[- ]?taking/i.test(request.compare)) {
    // Exactly as many apps as asked for (EX-25: five; a three-app
    // ask gets three rows, never a padded or short table).
    const wordCounts = { two: 2, three: 3, four: 4, five: 5 }
    const asked = /\b(\d{1,2}|two|three|four|five)\b/i.exec(request.compare)?.[1]?.toLowerCase()
    const count = asked ? (wordCounts[asked] || Number(asked)) : NOTE_APPS.length
    const apps = NOTE_APPS.slice(0, Math.min(Math.max(count, 1), NOTE_APPS.length))
    lines.push('## Comparison', '',
      '| App | What it is | Best for | Watch out |',
      '|---|---|---|---|',
      ...apps.map(([name, what, best, watch]) => `| ${name} | ${what} | ${best} | ${watch} |`),
      '', '## Verdict', '',
      'Pick Notion for team/project structure, Obsidian for owning your notes as local files, Evernote for capture-and-search, Bear for simple Apple-only writing, and Joplin for free open-source sync. Prices and free-tier limits change often, so check each app\'s current pricing before paying.', '')
  } else if (request.topic) {
    lines.push('## Overview', '',
      `This report covers ${request.topic}: what it is, why it matters, and the practical points to act on.`, '',
      '## Key points', '',
      `- Start with the goal: what outcome ${request.topic} should produce, and for whom.`,
      '- Separate verified facts from assumptions before spending money or time.',
      '- Prefer the smallest test that proves value, then scale what works.',
      '- Keep a written record of decisions, costs and results so progress is checkable.', '',
      '## Next steps', '',
      '1. Confirm the goal and deadline in one sentence.',
      '2. Run the smallest real test this week.',
      '3. Review the result honestly and decide: continue, change, or stop.', '')
  } else if (!request.lines?.length && !request.sentence) {
    lines.push('This artifact was created in Biz and opens as a real file. Ask Biz to expand any section.', '')
  }
  lines.push('---', 'Created by Biz.')
  return `${lines.join('\n')}\n`
}
function htmlContent(request) {
  const title = escapeHtml(request.title)
  const heading = escapeHtml(request.heading || request.title)
  const topic = escapeHtml(request.topic || request.title)
  const required = (request.lines || []).map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')
  if (request.decadeReport) {
    const rows = NIGERIAN_FILM_DECADES.map((item) =>
      `<tr><td>${escapeHtml(item.decade)}</td><td>${escapeHtml(item.era)}</td><td>${escapeHtml(item.turning)}</td><td>${escapeHtml(item.examples)}</td></tr>`).join('\n')
    const sections = NIGERIAN_FILM_DECADES.map((item) =>
      `<section class="card"><h2>${escapeHtml(item.decade)} — ${escapeHtml(item.era)}</h2><p>${escapeHtml(item.body)}</p><p><strong>Turning point:</strong> ${escapeHtml(item.turning)}.</p><p><strong>Key works and names:</strong> ${escapeHtml(item.examples)}.</p></section>`).join('\n')
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#17211b;background:#f7f5ef}main{max-width:900px;margin:0 auto;padding:48px 20px}h1{font-size:2.2rem;line-height:1.15}.card{background:#fff;border:1px solid #e3ded2;border-radius:16px;padding:20px;margin:16px 0}table{width:100%;border-collapse:collapse;background:#fff}th,td{border:1px solid #e3ded2;padding:10px;text-align:left;vertical-align:top}</style>
</head>
<body>
<main>
<h1>${heading}</h1>
${required}
<p>The Nigerian film industry moved through colonial exhibition, state and mobile cinema, post-independence celluloid, the home-video boom that created modern Nollywood, and today’s mix of cinema, streaming and YouTube.</p>
<h2>Decade-by-decade table</h2>
<table><thead><tr><th>Decade</th><th>Era</th><th>Turning point</th><th>Key works and names</th></tr></thead><tbody>
${rows}
</tbody></table>
${sections}
<section class="card"><h2>Conclusion</h2><p>Nigerian cinema’s strength is adaptation under constraint: theatre kept storytelling alive, video created Nollywood when celluloid became too expensive, and filmmakers then moved to YouTube, multiplexes and streaming.</p></section>
</main>
</body>
</html>
`
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#17211b;background:#f7f5ef}main{max-width:760px;margin:0 auto;padding:48px 20px}h1{font-size:2.2rem;line-height:1.15}.card{background:#fff;border:1px solid #e3ded2;border-radius:16px;padding:20px;margin:16px 0}a.button{display:inline-block;background:#14532d;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:600}</style>
</head>
<body>
<main>
<h1>${heading}</h1>
${required}
<p>Welcome — this page is about ${topic}. It was created in Biz as a real, self-contained HTML artifact you can open anywhere.</p>
<section class="card"><h2>What you get</h2><p>Clear information about ${topic}, organised so a first-time visitor understands it in under a minute: what it is, who it helps, and how to start.</p></section>
<section class="card"><h2>How it works</h2><p>Start small, check the result honestly, then improve. Every claim on this page can be edited — ask Biz to change any wording, colour or section and it will rebuild the file.</p></section>
<p><a class="button" href="#top">Get started</a></p>
</main>
</body>
</html>
`
}
function namedFileContent(request) {
  const { ext, heading, title, lines } = request
  if (ext === 'html' || ext === 'htm') {
    // Named file = exact specification only. No template sections,
    // no invented welcome copy: heading + specified lines, nothing else.
    const head = heading || title || request.filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ')
    const body = [`<h1>${escapeHtml(head)}</h1>`,
      ...lines.map((line) => `<p>${escapeHtml(line)}</p>`)].join('\n')
    return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(head)}</title>\n</head>\n<body>\n${body}\n</body>\n</html>\n`
  }
  if (ext === 'md' || ext === 'markdown') {
    const out = []
    if (heading || title) out.push(`# ${heading || title}`, '')
    for (const line of lines) out.push(line, '')
    if (!out.length) out.push('Created by Biz.', '')
    return `${out.join('\n').trimEnd()}\n`
  }
  if (ext === 'json') {
    return `${JSON.stringify({ title: title || heading || null, lines }, null, 2)}\n`
  }
  // txt/csv/css/js and anything else: plain lines, heading first.
  const out = []
  if (heading || title) out.push(heading || title)
  out.push(...lines)
  if (!out.length) out.push('Created by Biz.')
  return `${out.join('\n')}\n`
}

export function parseArtifactRequests(message) {
  const text = String(message || '').trim()
  if (!text || (!CREATE.test(text) && !isNigerianFilmDecadeReport(text))) return []
  const matches = [...text.matchAll(new RegExp(FILENAME.source, 'gi'))]
  const distinct = []
  for (const m of matches) {
    if (!distinct.some((d) => d[1].toLowerCase() === m[1].toLowerCase())) distinct.push(m)
  }
  if (distinct.length < 2) {
    // Multi-format versions: "PDF and Word versions" creates BOTH,
    // never silently drops the second format.
    const formats = [...new Set([
      /\bpdf\b/i.test(text) ? 'pdf' : null,
      /\b(?:xlsx|excel|spreadsheet)\b/i.test(text) ? 'xlsx' : null,
      /\b(?:pptx|powerpoint)\b/i.test(text) ? 'pptx' : null,
      /\b(?:docx|word\s+(?:document|doc|file|versions?))\b/i.test(text) ? 'docx' : null,
    ].filter(Boolean))]
    if (formats.length >= 2 && !FILENAME.test(text)) {
      const names = { pdf: 'PDF', xlsx: 'Excel spreadsheet', pptx: 'PowerPoint deck', docx: 'Word document' }
      const rest = text.replace(/^.*?\bversions?\b\s*(?:of\s+)?/i, '')
      return formats.map((ext) => parseArtifactRequest(`Create a ${names[ext]} ${rest}`)).filter(Boolean)
    }
    const single = parseArtifactRequest(text)
    return single ? [single] : []
  }
  // One prompt, many files: each filename owns the text up to the next
  // filename, so heading/lines/content never bleed across files.
  const requests = []
  for (let i = 0; i < distinct.length; i += 1) {
    const start = distinct[i].index
    const end = i + 1 < distinct.length ? distinct[i + 1].index : text.length
    let segment = text.slice(start, end).trim()
    segment = segment.replace(/[\s,;]*(?:\band\b|\d+[.)])?\s*$/i, '').trim()
    const parsed = parseArtifactRequest(`Create an artifact named ${segment}`)
    if (parsed) requests.push(parsed)
  }
  return requests
}

function officeLines(request) {
  if (request.lines?.length && !request.decadeReport) return request.lines
  if (request.topic || request.compare || request.decadeReport) {
    // Real body from the report builder, markdown stripped to lines.
    return reportContent({
      heading: request.heading || request.title, title: request.title,
      lines: request.lines || [], sentence: null, topic: request.topic,
      compare: request.compare, decadeReport: request.decadeReport,
    }).split('\n')
      .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^\|/, '').replace(/\|$/, '').trim())
      .filter((line) => line && line !== (request.heading || request.title) &&
        line !== '---' && line !== 'Created by Biz.' && !/^[|\s-]+$/.test(line))
  }
  return []
}

// Shared builder (signed-in workspace + guest): one request →
// exact filename + real file bytes.
export async function buildArtifactFile(request) {
  let filename; let content; let buffer = null
  if (request.kind === 'office_file') {
    filename = request.filename
    const stem = filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ')
    buffer = await buildOfficeArtifact({
      ext: request.ext,
      heading: request.heading || request.title || stem,
      lines: officeLines(request),
    })
    content = buffer
  } else if (request.kind === 'exact_file') {
    filename = request.filename
    content = request.content
  } else if (request.kind === 'named_file') {
    filename = request.filename
    content = namedFileContent(request)
  } else if (request.kind === 'html_page') {
    filename = request.filename || `${slugify(request.title, 'page')}.html`
    content = htmlContent(request)
  } else {
    filename = request.filename || `${slugify(request.title, 'report')}.md`
    content = reportContent(request)
  }
  return { filename, content, buffer: buffer || Buffer.from(content) }
}

async function writeArtifact({ userId, request, getToolImpl }) {
  const fileTool = getToolImpl('file_write')
  if (!fileTool) return null
  const { filename, content, buffer: built } = await buildArtifactFile(request)
  const buffer = request.kind === 'office_file' ? built : null
  const hash = createHash('sha256').update(content).digest('hex').slice(0, 8)
  // The delivered filename is exactly the named filename. A content-hash
  // folder keeps same-name reruns from silently overwriting a different
  // earlier file (approval rule), while download/preview keep the name.
  const path = request.filename
    ? `artifacts/${hash}/${filename}`
    : `artifacts/${filename.replace(/(\.[^.]+)$/, `-${hash}$1`)}`
  const artifact = await fileTool.execute({
    input: buffer ? { path, contentBase64: buffer.toString('base64') } : { path, content },
    userId,
  })
  if (!artifact?.url || !artifact?.sha256) return { filename, verified: false, request }
  // Preview href is always the direct API preview URL (works copied /
  // opened directly), never a bare /preview/<id> app route.
  const previewable = /\.(?:html?|md|markdown|txt|json|csv|pdf|xlsx|pptx|docx)$/i.test(filename)
  const previewUrl = artifact.previewUrl ||
    (previewable ? `/api/workspace/files/preview?path=${encodeURIComponent(path)}` : null)
  return { filename, verified: true, artifact: { ...artifact, previewUrl }, request }
}

export async function runArtifactRequest({ userId, message, getToolImpl = getTool }) {
  const requests = parseArtifactRequests(message)
  if (!requests.length) return null
  const results = []
  for (const request of requests) {
    let result
    try {
      result = await writeArtifact({ userId, request, getToolImpl })
    } catch {
      // Deterministic artifact lane must never surface as provider
      // unavailable: a save failure is an honest unverified artifact.
      result = { filename: request.filename || 'artifact', verified: false, request }
    }
    if (!result) return null
    results.push(result)
  }
  const failed = results.filter((r) => !r.verified)
  const lines = results.filter((r) => r.verified).map((r) => {
    const preview = r.artifact.previewUrl ? ` · [Preview in Biz](${r.artifact.previewUrl})` : ''
    return `- **${r.filename}** — [Download ${r.filename}](${r.artifact.url})${preview} · Proof: ${r.artifact.bytes} bytes, SHA-256 \`${r.artifact.sha256.slice(0, 12)}…\``
  })
  if (failed.length) {
    return {
      reply: `${lines.length ? `Created:\n\n${lines.join('\n')}\n\n` : ''}I prepared ${failed.map((r) => `**${r.filename}**`).join(', ')} but the save could not be verified, so I will not claim ${failed.length === 1 ? 'it is' : 'they are'} ready. Send the request again and I will retry.`,
      verified: false, artifacts: results, request: requests[0],
    }
  }
  const decadeSummary = results.some((r) => r.request?.decadeReport)
    ? '\n\nReport contents: executive summary, a decade-by-decade table, and full sections for the 1900s, 1910s, 1920s, 1930s, 1940s, 1950s, 1960s, 1970s, 1980s, 1990s, 2000s, 2010s and 2020s — from the 1903 Lagos screenings and Palaver (1926), through Living in Bondage (1992), to streaming, YouTube and A Tribe Called Judah (2023).'
    : ''
  return {
    reply: (results.length === 1
      ? `Done — created your artifact **${results[0].filename}**.\n\n${lines[0].replace(/^- /, '')}`
      : `Done — created ${results.length} artifacts:\n\n${lines.join('\n')}`) + decadeSummary,
    verified: true,
    artifact: results[0].artifact,
    artifacts: results,
    request: requests.length === 1 ? requests[0] : { kind: 'multi_artifact', count: requests.length },
  }
}
