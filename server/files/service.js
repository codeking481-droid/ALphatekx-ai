import { createReadStream } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { pool } from '../db/pool.js'
import { config } from '../config.js'

export const MAX_FILE_BYTES = 20 * 1024 * 1024
export const MAX_EXTRACTED_TEXT_CHARS = 50_000
const MAX_DOCX_ENTRIES = 1_000
const MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
const textExtensions = new Set(['.txt', '.md', '.csv', '.json'])
const textMimeTypes = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json'])
const pdfMimeType = 'application/pdf'
const docxMimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const supportedFormats = 'TXT, Markdown, CSV, JSON, PDF, and DOCX'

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

export async function getAttachmentText({ userId, url, database = pool }) {
  const match = /^\/api\/files\/([a-f0-9-]{36})$/i.exec(url)
  if (!match) throw Object.assign(new Error('Attachment URL is invalid.'), { status: 400 })
  const { rows } = await database.query(
    'SELECT original_name, mime_type, storage_key FROM attachments WHERE id = $1 AND user_id = $2',
    [match[1], userId],
  )
  if (!rows[0]) throw Object.assign(new Error('Attachment was not found.'), { status: 404 })
  const buffer = await readFile(path.join(config.uploadDir, rows[0].storage_key))
  return extractAttachmentText({
    name: rows[0].original_name,
    mimeType: rows[0].mime_type,
    buffer,
  })
}

export async function extractAttachmentText({ name, mimeType, buffer }) {
  if (buffer.length > MAX_FILE_BYTES) {
    throw Object.assign(new Error(`The attached file "${name}" is larger than ${MAX_FILE_BYTES / (1024 * 1024)} MB.`), { status: 413 })
  }
  const extension = path.extname(name || '').toLowerCase()
  const mime = String(mimeType || '').toLowerCase()

  if (mime === pdfMimeType || extension === '.pdf') {
    if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
      throw Object.assign(new Error(`The attached PDF "${name}" is invalid or damaged.`), { status: 415 })
    }
    return { name, content: await extractPdfText(buffer) }
  }

  if (mime === docxMimeType || extension === '.docx') {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw Object.assign(new Error(`The attached Word document "${name}" is invalid or damaged.`), { status: 415 })
    }
    return { name, content: await extractDocxText(buffer) }
  }

  if (textMimeTypes.has(mime) || textExtensions.has(extension)) {
    const decoder = new TextDecoder('utf-8')
    return { name, content: truncateText(decoder.decode(buffer)) }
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
      throw Object.assign(new Error('This PDF contains no selectable text. Upload a text-based PDF or another supported document.'), { status: 415 })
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
