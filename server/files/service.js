import { createReadStream } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { createCanvas } from '@napi-rs/canvas'
import { PDFiumLibrary } from '@hyzyla/pdfium'
import { pool } from '../db/pool.js'
import { config } from '../config.js'
import { log } from '../observability/logger.js'

export const MAX_FILE_BYTES = 20 * 1024 * 1024
export const MAX_EXTRACTED_TEXT_CHARS = 50_000
const MAX_DOCX_ENTRIES = 1_000
const MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
const MAX_OCR_PDF_PAGES = 50
const textExtensions = new Set(['.txt', '.md', '.csv', '.json'])
const textMimeTypes = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json'])
const pdfMimeType = 'application/pdf'
const docxMimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const xlsxMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const supportedFormats = 'images, PDF, DOCX, XLSX, CSV, TXT, Markdown, and JSON'
const require = createRequire(import.meta.url)
const localOcrLangPath = path.join(path.dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int')
let localOcrQueue = Promise.resolve()

export async function saveUpload({ userId, file, database = pool }) {
  const id = randomUUID()
  await mkdir(config.uploadDir, { recursive: true })
  const filePath = path.join(config.uploadDir, id)
  await writeFile(filePath, file.buffer, { flag: 'wx' })
  try {
    await database.query(
      `INSERT INTO attachments (id, user_id, original_name, mime_type, size_bytes, storage_key)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, userId, path.basename(file.originalname || 'attachment').slice(0, 255), file.mimetype || 'application/octet-stream', file.size, id],
    )
  } catch (error) {
    await unlink(filePath).catch(() => {})
    throw error
  }
  return { id, name: path.basename(file.originalname || 'attachment').slice(0, 255), url: `/api/files/${id}`, type: file.mimetype, size: file.size }
}

export async function getOwnedFile({ userId, fileId, database = pool }) {
  const { rows } = await database.query(
    'SELECT id, original_name, mime_type, size_bytes, storage_key FROM attachments WHERE id = $1 AND user_id = $2',
    [fileId, userId],
  )
  if (!rows[0]) return null
  return { ...rows[0], stream: createReadStream(path.join(config.uploadDir, rows[0].storage_key)) }
}

export async function getAttachmentText({ userId, url, database = pool, registry = null, signal = null, question = '' }) {
  const match = /^\/api\/files\/([a-f0-9-]{36})$/i.exec(url)
  if (!match) throw Object.assign(new Error('Attachment URL is invalid.'), { status: 400 })
  const { rows } = await database.query(
    'SELECT original_name, mime_type, storage_key FROM attachments WHERE id = $1 AND user_id = $2',
    [match[1], userId],
  )
  if (!rows[0]) throw Object.assign(new Error('Attachment was not found.'), { status: 404 })
  const buffer = await readFile(path.join(config.uploadDir, rows[0].storage_key))
  const extracted = await extractAttachmentText({
    name: rows[0].original_name,
    mimeType: rows[0].mime_type,
    buffer,
  })
  if (extracted.needsVision) {
    try {
      if (!registry) throw Object.assign(new Error('no vision provider is available'), { status: 503 })
      return { name: extracted.name, content: await analyzeImage({ registry, image: extracted.image, signal, question }) }
    } catch (visionError) {
      try {
        const text = await runLocalOcr(extracted.image, signal)
        return { name: extracted.name, content: `[Vision failed: ${safeVisionError(visionError)}. Local OCR fallback text:]\n${text}` }
      } catch (ocrError) {
        throw Object.assign(new Error(`Image understanding failed: ${safeVisionError(visionError)}. OCR fallback failed: ${safeVisionError(ocrError)}.`), { status: 502, cause: ocrError })
      }
    }
  }
  if (extracted.needsOcr) {
    if (!registry) throw scannedPdfError('no vision provider is available', 503)
    return { name: extracted.name, content: await extractScannedPdfText({ registry, buffer, signal }) }
  }
  return extracted
}

export async function extractAttachmentText({ name, mimeType, buffer }) {
  if (buffer.length > MAX_FILE_BYTES) {
    throw Object.assign(new Error(`The attached file "${name}" is larger than ${MAX_FILE_BYTES / (1024 * 1024)} MB.`), { status: 413 })
  }
  const extension = path.extname(name || '').toLowerCase()
  const mime = String(mimeType || '').toLowerCase()

  if (mime.startsWith('image/') || ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extension)) {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime) && !['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extension)) {
      throw Object.assign(new Error(`Image format for "${name}" is not supported. Use PNG, JPEG, WebP, or GIF.`), { status: 415 })
    }
    const detectedMime = mime.startsWith('image/') ? mime : imageMimeFromExtension(extension)
    return { name, needsVision: true, image: { mimeType: detectedMime, data: buffer.toString('base64') } }
  }

  if (mime === pdfMimeType || extension === '.pdf') {
    if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
      throw Object.assign(new Error(`The attached PDF "${name}" is invalid or damaged.`), { status: 415 })
    }
    try {
      return { name, content: await extractPdfText(buffer) }
    } catch (error) {
      if (error.code !== 'scanned_pdf') throw error
      return { name, needsOcr: true }
    }
  }

  if (mime === docxMimeType || extension === '.docx') {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw Object.assign(new Error(`The attached Word document "${name}" is invalid or damaged.`), { status: 415 })
    }
    return { name, content: await extractDocxText(buffer) }
  }

  if (mime === xlsxMimeType || extension === '.xlsx') {
    return { name, content: await extractXlsxText(buffer) }
  }

  if (textMimeTypes.has(mime) || textExtensions.has(extension)) {
    const decoder = new TextDecoder('utf-8')
    const text = decoder.decode(buffer)
    return { name, content: extension === '.csv' || mime === 'text/csv' ? summarizeCsv(text) : truncateText(text) }
  }

  throw Object.assign(
    new Error(`The attached file "${name}" cannot be read yet. Supported formats: ${supportedFormats}.`),
    { status: 415 },
  )
}

async function extractPdfText(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  let document
  try {
    const task = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
      useSystemFonts: true,
    })
    document = await task.promise
    const pageLimit = Math.min(document.numPages, 50)
    const pages = []
    let length = 0
    for (let pageNumber = 1; pageNumber <= pageLimit && length < MAX_EXTRACTED_TEXT_CHARS; pageNumber += 1) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      const pageText = content.items.map((item) => item.str || '').join(' ').trim()
      if (pageText) {
        pages.push(pageText)
        length += pageText.length
      }
      page.cleanup()
    }

    if (!pages.length) {
      throw Object.assign(new Error('This PDF contains no selectable text.'), { status: 415, code: 'scanned_pdf' })
    }
    const truncated = document.numPages > pageLimit || length > MAX_EXTRACTED_TEXT_CHARS
    return truncateText(pages.join('\n\n'), truncated)
  } catch (error) {
    if (error.status) throw error
    throw Object.assign(
      new Error('The attached PDF could not be read. Check that it is not password-protected or damaged.'),
      { status: 415, cause: error },
    )
  } finally {
    if (document) await document.destroy()
  }
}

async function renderPdfPage(page) {
  const { originalWidth, originalHeight } = page.getOriginalSize()
  if (![originalWidth, originalHeight].every((size) => Number.isFinite(size) && size > 0)) {
    throw new Error(`PDFium returned invalid page dimensions (${originalWidth} × ${originalHeight}).`)
  }
  const maxPixels = 2_560_000
  const scale = Math.min(
    1.5,
    1600 / Math.max(originalWidth, originalHeight),
    Math.sqrt(maxPixels / (originalWidth * originalHeight)),
  )
  const rendered = await page.render({
    scale,
    render: async ({ data, width, height }) => {
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > maxPixels) {
        throw new Error(`PDFium returned an invalid or oversized page bitmap (${width} × ${height}).`)
      }
      const canvas = createCanvas(width, height)
      const context = canvas.getContext('2d')
      const rgba = context.createImageData(width, height)
      for (let index = 0; index < data.length; index += 4) {
        rgba.data[index] = data[index + 2]
        rgba.data[index + 1] = data[index + 1]
        rgba.data[index + 2] = data[index]
        rgba.data[index + 3] = data[index + 3]
      }
      context.putImageData(rgba, 0, 0)
      return new Uint8Array(canvas.toBuffer('image/png'))
    },
  })
  return { mimeType: 'image/png', data: Buffer.from(rendered.data).toString('base64') }
}

async function analyzeImage({ registry, image, signal, question = '', instruction = null }) {
  const prompt = instruction || [
    'Describe the image, answer the user question, and transcribe visible text accurately. Preserve line breaks and explain any error message if present.',
    question ? `User question/request: ${question.slice(0, 4000)}` : '',
  ].filter(Boolean).join('\n\n')
  const visionOrder = ['gemini', 'requesty', 'openrouter_gemma', 'groq', 'openrouter', 'pollinations', 'workers_ai']
  const providers = registry.list()
    .filter((item) => item.capabilities?.imageUnderstanding && (item.available || item.configured))
    .sort((a, b) => {
      const ai = visionOrder.indexOf(a.id); const bi = visionOrder.indexOf(b.id)
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi)
    })
  if (!providers.length) {
    throw Object.assign(new Error('Image understanding failed: no vision provider is configured.'), { status: 503 })
  }
  let lastError = null
  for (const item of providers) {
    const provider = registry.get(item.id)
    try {
      const result = await (provider.generateVision
        ? provider.generateVision({ messages: [{ role: 'user', content: prompt }], images: [image], signal })
        : provider.generate({ messages: [{ role: 'user', content: prompt }], images: [image], signal }))
      if (result?.text?.trim()) return result.text.trim()
      lastError = new Error(`${provider.name} returned no image analysis.`)
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error
      lastError = error
      log('warn', 'attachment.image_analysis_provider_failed', {
        provider: item.id,
        code: error.code || null,
        upstreamStatus: error.upstreamStatus || error.status || null,
        message: safeVisionError(error),
      })
    }
  }
  throw Object.assign(new Error(`Image understanding failed: ${safeVisionError(lastError)}`), { status: 502, cause: lastError })
}

async function extractScannedPdfText({ registry, buffer, signal }) {
  let library
  let document
  const output = []
  try {
    library = await PDFiumLibrary.init()
    document = await library.loadDocument(new Uint8Array(buffer))
    const pageCount = document.getPageCount()
    if (!pageCount) throw new Error('PDF contains no pages')
    if (pageCount > MAX_OCR_PDF_PAGES) throw new Error(`PDF has ${pageCount} pages; the OCR limit is ${MAX_OCR_PDF_PAGES}`)
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
      if (signal?.aborted) throw signal.reason || new Error('OCR was cancelled')
      const pageNumber = pageIndex + 1
      let image
      try {
        image = await renderPdfPage(document.getPage(pageIndex))
      } catch (error) {
        log('error', 'attachment.pdf_render_failed', {
          page: pageNumber,
          code: error.code || null,
          message: safeVisionError(error),
        })
        throw new Error(`page ${pageNumber}: ${safeVisionError(error)}`, { cause: error })
      }
      let text
      try {
        text = await analyzeImage({
          registry,
          image,
          signal,
          instruction: `OCR page ${pageNumber} of ${pageCount}. Return only all visible text, preserving reading order and line breaks. If no text is visible, say [no readable text].`,
        })
      } catch (visionError) {
        log('warn', 'attachment.pdf_ocr_local_fallback', {
          page: pageNumber,
          message: safeVisionError(visionError),
        })
        const ocrText = await runLocalOcr(image, signal)
        text = `[Vision provider failed; local OCR fallback]\n${ocrText}`
      }
      output.push(`Page ${pageNumber}:\n${text}`)
    }
    return truncateText(output.join('\n\n'))
  } catch (error) {
    const reason = safeVisionError(error)
    log('error', 'attachment.pdf_ocr_failed', {
      completedPages: output.length,
      code: error.code || null,
      message: reason,
    })
    throw scannedPdfError(reason, error.status || 502, error)
  } finally {
    try { document?.destroy() } catch (error) { log('warn', 'attachment.pdf_document_cleanup_failed', { message: safeVisionError(error) }) }
    try { library?.destroy() } catch (error) { log('warn', 'attachment.pdf_library_cleanup_failed', { message: safeVisionError(error) }) }
  }
}

function scannedPdfError(reason, status, cause = null) {
  return Object.assign(new Error(`PDF render fail because ${reason}; try upload as image.`), { status, cause })
}

function runLocalOcr(image, signal = null) {
  const current = localOcrQueue.then(() => recognizeLocalText(image, signal))
  localOcrQueue = current.catch(() => {})
  return current
}

async function recognizeLocalText(image, signal) {
  if (signal?.aborted) throw signal.reason || new Error('OCR was cancelled')
  let worker
  try {
    const { createWorker } = await import('tesseract.js')
    worker = await createWorker('eng', 1, {
      langPath: localOcrLangPath,
      gzip: true,
      cachePath: path.join(os.tmpdir(), 'alphatekx-tesseract-cache'),
      logger: () => {},
    })
    if (signal?.aborted) throw signal.reason || new Error('OCR was cancelled')
    const result = await worker.recognize(Buffer.from(image.data, 'base64'))
    const text = String(result.data?.text || '').trim()
    if (!text) throw new Error('Local OCR found no readable text in the image.')
    return text
  } catch (error) {
    log('error', 'attachment.local_ocr_failed', {
      code: error.code || null,
      message: safeVisionError(error),
    })
    throw error
  } finally {
    try { await worker?.terminate() } catch (error) {
      log('warn', 'attachment.local_ocr_cleanup_failed', { message: safeVisionError(error) })
    }
  }
}

async function extractXlsxText(buffer) {
  try {
    const archive = await JSZip.loadAsync(buffer)
    const entries = Object.values(archive.files)
    const uncompressedBytes = entries.reduce((total, entry) => total + (entry._data?.uncompressedSize || 0), 0)
    if (entries.length > MAX_DOCX_ENTRIES || uncompressedBytes > MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw Object.assign(new Error('This spreadsheet is too large to safely parse.'), { status: 413 })
    }
    const ExcelJS = await import('exceljs').then((module) => module.default || module)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer)
    const sections = []
    for (const sheet of workbook.worksheets.slice(0, 10)) {
      const rows = []
      sheet.eachRow({ includeEmpty: false }, (row) => {
        if (rows.length < 1000) rows.push(row.values.slice(1).map(formatCell).join('\t'))
      })
      const totals = []
      const values = []
      sheet.eachRow({ includeEmpty: false }, (row) => {
        if (values.length < 1001) values.push(row.values.slice(1))
      })
      for (let column = 0; column < (values[0]?.length || 0); column += 1) {
        const numeric = values.slice(1).map((row) => row[column]).filter((cell) => typeof cell === 'number' && Number.isFinite(cell))
        if (numeric.length) totals.push(`${formatCell(values[0][column]) || `Column ${column + 1}`} total: ${numeric.reduce((sum, item) => sum + item, 0)}`)
      }
      sections.push(`Sheet: ${sheet.name} (${sheet.rowCount} rows x ${sheet.columnCount} columns)${totals.length ? `\nNumeric totals:\n${totals.join('\n')}` : ''}\n${rows.join('\n')}`)
    }
    return truncateText(sections.join('\n\n'))
  } catch (error) {
    throw Object.assign(new Error(`The XLSX file could not be parsed: ${error.message || 'invalid workbook'}`), { status: 415, cause: error })
  }
}

function summarizeCsv(value) {
  const rows = parseCsv(value)
  if (!rows.length) return 'CSV contains no rows.'
  const columns = Math.max(...rows.map((row) => row.length))
  const totals = []
  for (let column = 0; column < columns; column += 1) {
    const numeric = rows.slice(1).map((row) => String(row[column] ?? '').trim()).filter(Boolean)
      .map((item) => Number(item.replace(/[,$%\s]/g, ''))).filter(Number.isFinite)
    if (numeric.length) totals.push(`${rows[0][column] || `Column ${column + 1}`} total: ${numeric.reduce((sum, item) => sum + item, 0)}`)
  }
  return truncateText(`${rows.length - 1} data rows; ${columns} columns.\n${totals.length ? totals.join('\n') : 'No numeric columns detected.'}\n\nRows:\n${rows.map((row) => row.join('\t')).join('\n')}`)
}

function parseCsv(text) {
  const rows = []
  let row = [], field = '', quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted && char === '"' && text[index + 1] === '"') { field += '"'; index += 1 }
    else if (char === '"') quoted = !quoted
    else if (char === ',' && !quoted) { row.push(field); field = '' }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(field); if (row.some((item) => item.trim())) rows.push(row)
      row = []; field = ''
    } else field += char
  }
  row.push(field); if (row.some((item) => item.trim())) rows.push(row)
  return rows
}

function formatCell(cell) {
  if (cell == null) return ''
  if (typeof cell === 'object') return String(cell.text ?? cell.result ?? cell.hyperlink ?? '')
  return String(cell)
}

function imageMimeFromExtension(extension) {
  return ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' })[extension]
}

function safeVisionError(error) {
  return String(error?.message || 'vision service unavailable').replace(/\s+/g, ' ').slice(0, 240)
}

async function extractDocxText(buffer) {
  try {
    const archive = await JSZip.loadAsync(buffer)
    const entries = Object.values(archive.files)
    const uncompressedBytes = entries.reduce(
      (total, entry) => total + (entry._data?.uncompressedSize || 0),
      0,
    )
    if (entries.length > MAX_DOCX_ENTRIES || uncompressedBytes > MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw Object.assign(new Error('This Word document is too large to safely read.'), { status: 413 })
    }
    if (!archive.file('word/document.xml')) {
      throw Object.assign(new Error('This file is not a valid DOCX document.'), { status: 415 })
    }
    if (archive.file('word/vbaProject.bin')) {
      throw Object.assign(new Error('Macro-enabled Word documents are not supported. Save the file as a standard DOCX first.'), { status: 415 })
    }

    const mammoth = await import('mammoth')
    const result = await mammoth.extractRawText({ buffer })
    if (!result.value.trim()) {
      throw Object.assign(new Error('This Word document contains no readable text.'), { status: 415 })
    }
    return truncateText(result.value)
  } catch (error) {
    if (error.status) throw error
    throw Object.assign(
      new Error('The attached Word document could not be read. Check that it is a valid, unprotected DOCX file.'),
      { status: 415, cause: error },
    )
  }
}

function truncateText(value, alreadyTruncated = false) {
  const text = value.trim()
  if (text.length <= MAX_EXTRACTED_TEXT_CHARS && !alreadyTruncated) return text
  return `${text.slice(0, MAX_EXTRACTED_TEXT_CHARS)}\n\n[Attachment text was truncated at ${MAX_EXTRACTED_TEXT_CHARS} characters.]`
}
