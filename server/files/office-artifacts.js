// Office artifact fountain: PDF / XLSX / PPTX / DOCX created as real
// binary files (never a text file renamed), with a real in-Biz preview
// (PDF inline; spreadsheet table; slide text; document text).
// Uses only dependencies already in the tree: jspdf, exceljs, jszip,
// mammoth. PPTX/DOCX are minimal valid OOXML packages.
import JSZip from 'jszip'
import { DEJAVU_FONTS } from './dejavu-fonts.js'

export const OFFICE_EXTENSIONS = ['pdf', 'xlsx', 'pptx', 'docx']

export function escapeXml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]
  ))
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ))
}
function cleanLines(lines) {
  return (lines || []).map((line) => String(line ?? '').trim()).filter(Boolean)
}

async function buildPdf({ heading, lines }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'pt', format: 'a4' })
  // Embedded Unicode font: Helvetica silently mangles ₦/✓/é.
  let font = 'helvetica'
  try {
    for (const [style, base64] of Object.entries(DEJAVU_FONTS)) {
      const file = `DejaVu-${style}.ttf`
      doc.addFileToVFS(file, base64)
      doc.addFont(file, 'DejaVu', style)
    }
    font = 'DejaVu'
  } catch { /* fall back to helvetica */ }
  const margin = 56
  const width = doc.internal.pageSize.getWidth() - margin * 2
  const pageHeight = doc.internal.pageSize.getHeight()
  let y = margin + 10
  const ensure = (needed) => {
    if (y + needed > pageHeight - margin) { doc.addPage(); y = margin + 10 }
  }
  doc.setFont(font, 'bold')
  doc.setFontSize(20)
  for (const part of doc.splitTextToSize(heading, width)) {
    ensure(26); doc.text(part, margin, y); y += 26
  }
  y += 10
  doc.setFont(font, 'normal')
  doc.setFontSize(11.5)
  for (const line of lines) {
    for (const part of doc.splitTextToSize(line, width)) {
      ensure(17); doc.text(part, margin, y); y += 17
    }
    y += 7
  }
  doc.setFontSize(9)
  doc.setTextColor(110)
  ensure(14); doc.text('Created by Biz.', margin, y + 8)
  return Buffer.from(doc.output('arraybuffer'))
}

async function buildXlsx({ heading, lines }) {
  const ExcelJS = await import('exceljs').then((m) => m.default || m)
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Biz'
  const sheet = workbook.addWorksheet('Sheet1')
  const titleRow = sheet.addRow([heading])
  titleRow.font = { bold: true, size: 14 }
  sheet.addRow([])
  let maxCols = 1
  for (const line of lines) {
    const cells = line.includes('|')
      ? line.split('|').map((cell) => cell.trim()).filter((cell, i, all) => cell || (i > 0 && i < all.length - 1))
      : [line]
    maxCols = Math.max(maxCols, cells.length)
    sheet.addRow(cells.map((cell) => {
      if (/^=[A-Z0-9_(),:.*+\/-]+$/i.test(cell)) return { formula: cell.slice(1) }
      if (/^-?\d+(\.\d+)?$/.test(cell)) return Number(cell)
      return cell
    }))
  }
  for (let col = 1; col <= maxCols; col += 1) {
    let widest = 12
    sheet.getColumn(col).eachCell({ includeEmpty: false }, (cell) => {
      widest = Math.max(widest, Math.min(60, String(cell.value ?? '').length + 2))
    })
    sheet.getColumn(col).width = widest
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

function pptxTextBox({ id, name, x, y, cx, cy, paragraphs, size, bold = false }) {
  const paras = paragraphs.map((text) => `
        <a:p><a:r><a:rPr lang="en-GB" sz="${size}"${bold ? ' b="1"' : ''}/><a:t>${escapeXml(text)}</a:t></a:r></a:p>`).join('')
  return `
    <p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      <p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paras}
      </p:txBody>
    </p:sp>`
}
function pptxSlide({ title, bullets, isTitle = false }) {
  const shapes = isTitle
    ? pptxTextBox({ id: 2, name: 'Title', x: 685800, y: 1828800, cx: 10972800, cy: 1371600, paragraphs: [title], size: 4000, bold: true })
      + (bullets.length
        ? pptxTextBox({ id: 3, name: 'Subtitle', x: 685800, y: 3383280, cx: 10972800, cy: 1828800, paragraphs: bullets, size: 2000 })
        : '')
    : pptxTextBox({ id: 2, name: 'Title', x: 685800, y: 457200, cx: 10972800, cy: 914400, paragraphs: [title], size: 3200, bold: true })
      + pptxTextBox({ id: 3, name: 'Content', x: 685800, y: 1645920, cx: 10972800, cy: 4572000, paragraphs: bullets.map((b) => `• ${b}`), size: 2000 })
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}
  </p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`
}
const PPTX_LAYOUT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank"><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
  </p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`
const PPTX_MASTER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
  </p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle>
    <p:bodyStyle><a:lvl1pPr><a:defRPr sz="2000"/></a:lvl1pPr></p:bodyStyle>
    <p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle>
  </p:txStyles>
</p:sldMaster>`
const PPTX_THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Biz">
  <a:themeElements>
    <a:clrScheme name="Biz">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="17211B"/></a:dk2>
      <a:lt2><a:srgbClr val="F7F5EF"/></a:lt2>
      <a:accent1><a:srgbClr val="14532D"/></a:accent1>
      <a:accent2><a:srgbClr val="5B7A67"/></a:accent2>
      <a:accent3><a:srgbClr val="8A6D3B"/></a:accent3>
      <a:accent4><a:srgbClr val="4A6FA5"/></a:accent4>
      <a:accent5><a:srgbClr val="7A4A6B"/></a:accent5>
      <a:accent6><a:srgbClr val="A5542A"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Biz">
      <a:majorFont><a:latin typeface="Calibri"/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Biz">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`
const rels = (items) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `
  <Relationship Id="${id}" Type="${type}" Target="${target}"/>`).join('')}
</Relationships>`
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

async function buildPptx({ heading, lines }) {
  const slides = []
  if (lines.length <= 2) {
    slides.push(pptxSlide({ title: heading, bullets: lines, isTitle: true }))
  } else {
    slides.push(pptxSlide({ title: heading, bullets: [lines[0]], isTitle: true }))
    const rest = lines.slice(1)
    for (let i = 0; i < rest.length; i += 6) {
      slides.push(pptxSlide({ title: heading, bullets: rest.slice(i, i + 6) }))
    }
  }
  const zip = new JSZip()
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slides.map((_, i) => `
  <Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}
</Types>`)
  zip.file('_rels/.rels', rels([['rId1', `${REL}/officeDocument`, 'ppt/presentation.xml']]))
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`)
  zip.file('ppt/_rels/presentation.xml.rels', rels([
    ['rId1', `${REL}/slideMaster`, 'slideMasters/slideMaster1.xml'],
    ...slides.map((_, i) => [`rId${i + 2}`, `${REL}/slide`, `slides/slide${i + 1}.xml`]),
  ]))
  zip.file('ppt/slideMasters/slideMaster1.xml', PPTX_MASTER)
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([
    ['rId1', `${REL}/slideLayout`, '../slideLayouts/slideLayout1.xml'],
    ['rId2', `${REL}/theme`, '../theme/theme1.xml'],
  ]))
  zip.file('ppt/slideLayouts/slideLayout1.xml', PPTX_LAYOUT)
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([
    ['rId1', `${REL}/slideMaster`, '../slideMasters/slideMaster1.xml'],
  ]))
  zip.file('ppt/theme/theme1.xml', PPTX_THEME)
  slides.forEach((slide, i) => {
    zip.file(`ppt/slides/slide${i + 1}.xml`, slide)
    zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels([
      ['rId1', `${REL}/slideLayout`, '../slideLayouts/slideLayout1.xml'],
    ]))
  })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

async function buildDocx({ heading, lines }) {
  const paragraph = (text, style = null, size = 24) => `
    <w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:rPr><w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
  const zip = new JSZip()
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`)
  zip.file('_rels/.rels', rels([['rId1', `${REL}/officeDocument`, 'word/document.xml']]))
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraph(heading, 'Heading1', 40)}${lines.map((line) => paragraph(line)).join('')}
    <w:p><w:r><w:rPr><w:sz w:val="18"/><w:color w:val="666666"/></w:rPr><w:t>Created by Biz.</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>
  </w:body>
</w:document>`)
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>
</w:styles>`)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

export async function buildOfficeArtifact({ ext, heading, lines }) {
  const cleanHeading = String(heading || 'Artifact').trim() || 'Artifact'
  const clean = cleanLines(lines)
  if (ext === 'pdf') return buildPdf({ heading: cleanHeading, lines: clean })
  if (ext === 'xlsx') return buildXlsx({ heading: cleanHeading, lines: clean })
  if (ext === 'pptx') return buildPptx({ heading: cleanHeading, lines: clean })
  if (ext === 'docx') return buildDocx({ heading: cleanHeading, lines: clean })
  throw new Error(`Unsupported office format: ${ext}`)
}

function previewPage(title, bodyHtml) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#17211b;background:#f7f5ef}main{max-width:820px;margin:0 auto;padding:32px 20px}table{border-collapse:collapse;background:#fff}td,th{border:1px solid #ddd6c6;padding:8px 12px;text-align:left}.slide{background:#fff;border:1px solid #e3ded2;border-radius:14px;padding:22px;margin:16px 0}.slide h2{margin-top:0}</style>
</head><body><main>${bodyHtml}</main></body></html>`
}

// Real preview HTML for office files (PDF is served inline by the route).
export async function officePreviewHtml({ ext, filename, buffer }) {
  if (ext === 'xlsx') {
    const ExcelJS = await import('exceljs').then((m) => m.default || m)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer)
    const sheet = workbook.worksheets[0]
    const rows = []
    sheet?.eachRow({ includeEmpty: false }, (row) => {
      if (rows.length >= 200) return
      const cells = []
      row.eachCell({ includeEmpty: true }, (cell) => {
        if (cells.length < 20) cells.push(cell.value && typeof cell.value === 'object' ? String(cell.value.result ?? cell.value.formula ?? cell.value.text ?? '') : String(cell.value ?? ''))
      })
      rows.push(cells)
    })
    const table = rows.map((cells, i) => `<tr>${cells.map((cell) => i === 0
      ? `<th>${escapeHtml(cell)}</th>` : `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')
    return previewPage(filename, `<h1>${escapeHtml(filename)}</h1><table>${table}</table>`)
  }
  if (ext === 'pptx') {
    const zip = await JSZip.loadAsync(buffer)
    const slideNames = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
    const sections = []
    for (const [index, name] of slideNames.entries()) {
      const xml = await zip.files[name].async('string')
      const texts = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"))
      sections.push(`<section class="slide"><h2>Slide ${index + 1}</h2>${texts.map((t) => `<p>${escapeHtml(t)}</p>`).join('')}</section>`)
    }
    return previewPage(filename, `<h1>${escapeHtml(filename)}</h1>${sections.join('')}`)
  }
  if (ext === 'docx') {
    const mammoth = await import('mammoth')
    const { value } = await mammoth.extractRawText({ buffer })
    const paragraphs = value.split(/\n+/).map((line) => line.trim()).filter(Boolean)
    return previewPage(filename, `<h1>${escapeHtml(filename)}</h1>${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}`)
  }
  return null
}
