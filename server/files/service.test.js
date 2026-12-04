import test from 'node:test'
import assert from 'node:assert/strict'
import { jsPDF } from 'jspdf'
import JSZip from 'jszip'
import ExcelJS from 'exceljs'
import { createCanvas } from '@napi-rs/canvas'
import { extractAttachmentText, getAttachmentText } from './service.js'
import { config } from '../config.js'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('attached plain text is extracted and capped with an explicit truncation note', async () => {
  const result = await extractAttachmentText({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('A'.repeat(50_010)),
  })

  assert.ok(result.content.startsWith('A'.repeat(50_000)))
  assert.match(result.content, /Attachment text was truncated at 50000 characters/)
})

test('attached PDFs are parsed to text and damaged PDFs fail clearly', async () => {
  const pdf = new jsPDF()
  pdf.text('Readable PDF contents.', 10, 10)
  const result = await extractAttachmentText({
    name: 'report.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdf.output('arraybuffer')),
  })
  assert.match(result.content, /Readable PDF contents/)

  await assert.rejects(
    extractAttachmentText({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a PDF') }),
    (error) => error.status === 415 && /invalid or damaged/.test(error.message),
  )
})

test('attached DOCX files are extracted as text and macro-enabled files are rejected', async () => {
  const archive = new JSZip()
  archive.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  )
  archive.file(
    'word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Readable Word contents.</w:t></w:r></w:p></w:body></w:document>',
  )
  const result = await extractAttachmentText({
    name: 'report.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: await archive.generateAsync({ type: 'nodebuffer' }),
  })

  assert.match(result.content, /Readable Word contents/)
  archive.file('word/vbaProject.bin', Buffer.from('macro'))
  await assert.rejects(
    extractAttachmentText({
      name: 'macros.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: await archive.generateAsync({ type: 'nodebuffer' }),
    }),
    (error) => error.status === 415 && /Macro-enabled/.test(error.message),
  )
})

test('attachment extraction stays scoped to the uploading user', async () => {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'biz-attachment-test-'))
  const previousUploadDir = config.uploadDir
  const fileId = 'c0d0a931-594d-45dc-8a4c-6cbac03852fa'
  try {
    config.uploadDir = uploadDir
    await writeFile(path.join(uploadDir, fileId), Buffer.from('Private attachment'))
    const result = await getAttachmentText({
      userId: 'owner-1',
      url: `/api/files/${fileId}`,
      database: {
        async query(_sql, values) {
          assert.deepEqual(values, [fileId, 'owner-1'])
          return {
            rows: [{ original_name: 'private.txt', mime_type: 'text/plain', storage_key: fileId }],
          }
        },
      },
    })
    assert.equal(result.content, 'Private attachment')

    await assert.rejects(
      getAttachmentText({
        userId: 'other-user',
        url: `/api/files/${fileId}`,
        database: { query: async () => ({ rows: [] }) },
      }),
      (error) => error.status === 404,
    )
  } finally {
    config.uploadDir = previousUploadDir
    await rm(uploadDir, { recursive: true, force: true })
  }
})

test('image uploads are forwarded to the server vision workflow', async () => {
  const result = await extractAttachmentText({
    name: 'screenshot.png', mimeType: 'image/png', buffer: createCanvas(2, 2).toBuffer('image/png'),
  })
  assert.equal(result.needsVision, true)
  assert.equal(result.image.mimeType, 'image/png')
  assert.ok(result.image.data.length > 20)
})

test('CSV uploads include numeric totals and rows', async () => {
  const result = await extractAttachmentText({
    name: 'sales.csv', mimeType: 'text/csv', buffer: Buffer.from('Item,Amount\nA,"$12.50"\nB,"$7.50"'),
  })
  assert.match(result.content, /2 data rows; 2 columns/)
  assert.match(result.content, /Amount total: 20/)
})

test('XLSX uploads are parsed into sheet context', async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Sales')
  sheet.addRows([['Item', 'Amount'], ['A', 12.5], ['B', 7.5]])
  const result = await extractAttachmentText({
    name: 'sales.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
  })
  assert.match(result.content, /Sheet: Sales/)
  assert.match(result.content, /Amount total: 20/)
  assert.match(result.content, /A\t12\.5/)
})

test('photographed, image-only PDFs render and OCR every page without exiting Node', async () => {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'biz-photo-scan-'))
  const previousUploadDir = config.uploadDir
  const fileId = 'd0d0a931-594d-45dc-8a4c-6cbac03852fa'
  try {
    config.uploadDir = uploadDir
    for (const pageCount of [1, 3, 5]) {
      const pdfBuffer = createPhotographedPdf(pageCount)
      await writeFile(path.join(uploadDir, fileId), pdfBuffer)
      const seenPages = []
      const registry = {
        list: () => [{ id: 'groq', name: 'Groq', available: true, capabilities: { imageUnderstanding: true } }],
        get: () => ({
          name: 'Groq',
          async generateVision({ messages, images }) {
            const prompt = messages[0].content
            const page = Number(/OCR page (\d+) of/.exec(prompt)?.[1])
            seenPages.push({ page, image: images[0] })
            return { text: `Hello Daniel, meeting at 2pm — page ${page}` }
          },
        }),
      }
      const result = await getAttachmentText({
        userId: 'owner-1', url: `/api/files/${fileId}`,
        database: { query: async () => ({ rows: [{ original_name: `photo-${pageCount}-pages.pdf`, mime_type: 'application/pdf', storage_key: fileId }] }) },
        registry,
      })
      assert.equal(seenPages.length, pageCount)
      assert.deepEqual(seenPages.map(({ page }) => page), Array.from({ length: pageCount }, (_, index) => index + 1))
      assert.ok(seenPages.every(({ image }) => image.mimeType === 'image/png' && image.data.length > 100))
      assert.match(result.content, /Hello Daniel, meeting at 2pm/)
      assert.equal((result.content.match(/Page \d+:/g) || []).length, pageCount)
    }
  } finally {
    config.uploadDir = previousUploadDir
    await rm(uploadDir, { recursive: true, force: true })
  }
})

test('scanned PDF failures return the true reason and image-upload recovery', async () => {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'biz-photo-scan-error-'))
  const previousUploadDir = config.uploadDir
  const fileId = 'e0d0a931-594d-45dc-8a4c-6cbac03852fa'
  try {
    config.uploadDir = uploadDir
    const blankPhoto = new jsPDF()
    const blankCanvas = createCanvas(1000, 1400)
    const blankContext = blankCanvas.getContext('2d')
    blankContext.fillStyle = '#777a7c'; blankContext.fillRect(0, 0, 1000, 1400)
    blankContext.fillStyle = '#f5f1e7'; blankContext.fillRect(100, 100, 800, 1200)
    blankPhoto.addImage(`data:image/jpeg;base64,${blankCanvas.toBuffer('image/jpeg').toString('base64')}`, 'JPEG', 0, 0, 210, 297)
    await writeFile(path.join(uploadDir, fileId), Buffer.from(blankPhoto.output('arraybuffer')))
    await assert.rejects(
      getAttachmentText({
        userId: 'owner-1', url: `/api/files/${fileId}`,
        database: { query: async () => ({ rows: [{ original_name: 'scan.pdf', mime_type: 'application/pdf', storage_key: fileId }] }) },
        registry: { list: () => [], get: () => null },
      }),
      (error) => /PDF render fail because Local OCR found no readable text in the image\.; try upload as image\./.test(error.message),
    )
  } finally {
    config.uploadDir = previousUploadDir
    await rm(uploadDir, { recursive: true, force: true })
  }
})

test('five-page photo scan falls back to local OCR and extracts printed text from every page', async () => {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'biz-local-ocr-'))
  const previousUploadDir = config.uploadDir
  const fileId = 'f0d0a931-594d-45dc-8a4c-6cbac03852fa'
  try {
    config.uploadDir = uploadDir
    await writeFile(path.join(uploadDir, fileId), createPhotographedPdf(5))
    const result = await getAttachmentText({
      userId: 'owner-1', url: `/api/files/${fileId}`,
      database: { query: async () => ({ rows: [{ original_name: 'photo-scan-5-pages.pdf', mime_type: 'application/pdf', storage_key: fileId }] }) },
      registry: { list: () => [], get: () => null },
    })
    assert.match(result.content.toLowerCase(), /hello daniel/)
    assert.match(result.content.toLowerCase(), /meeting at 2pm/)
    assert.match(result.content, /Page 1:/)
    assert.match(result.content, /Page 5:/)
    assert.equal((result.content.match(/Page \d+:/g) || []).length, 5)
  } finally {
    config.uploadDir = previousUploadDir
    await rm(uploadDir, { recursive: true, force: true })
  }
})

test('image uploads fall back to local OCR and preserve the true error text', async () => {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'biz-image-ocr-'))
  const previousUploadDir = config.uploadDir
  const fileId = 'f1d0a931-594d-45dc-8a4c-6cbac03852fa'
  try {
    config.uploadDir = uploadDir
    const canvas = createCanvas(1000, 320)
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'; context.fillRect(0, 0, 1000, 320)
    context.fillStyle = '#9b1c1c'; context.font = 'bold 42px sans-serif'
    context.fillText('Biz Error: Database connection failed', 24, 80)
    context.fillStyle = '#222'; context.font = '34px sans-serif'
    context.fillText('ECONNREFUSED 127.0.0.1:5432', 24, 150)
    context.fillText('Check that PostgreSQL is running.', 24, 220)
    await writeFile(path.join(uploadDir, fileId), canvas.toBuffer('image/png'))
    const result = await getAttachmentText({
      userId: 'owner-1', url: `/api/files/${fileId}`,
      database: { query: async () => ({ rows: [{ original_name: 'biz-error.png', mime_type: 'image/png', storage_key: fileId }] }) },
      registry: { list: () => [], get: () => null },
      question: 'Read the error and explain the likely fix.',
    })
    assert.match(result.content, /Local OCR fallback text/)
    assert.match(result.content, /Database connection failed/)
    assert.match(result.content, /ECONNREFUSED 127\.0\.0\.1:5432/)
  } finally {
    config.uploadDir = previousUploadDir
    await rm(uploadDir, { recursive: true, force: true })
  }
})

function createPhotographedPdf(pageCount) {
  const pdf = new jsPDF()
  for (let page = 0; page < pageCount; page += 1) {
    if (page > 0) pdf.addPage()
    const canvas = createCanvas(1000, 1400)
    const context = canvas.getContext('2d')
    context.fillStyle = '#777a7c'
    context.fillRect(0, 0, 1000, 1400)
    context.save()
    context.translate(500, 700)
    context.rotate(-0.018)
    context.shadowColor = 'rgba(0,0,0,.35)'
    context.shadowBlur = 24
    context.fillStyle = '#f5f1e7'
    context.fillRect(-400, -600, 800, 1200)
    context.shadowColor = 'transparent'
    context.fillStyle = '#252525'
    context.font = 'bold 42px sans-serif'
    context.fillText('Meeting Notes', -320, -480)
    context.font = '32px sans-serif'
    context.fillText('Hello Daniel, meeting at 2pm', -320, -390)
    context.fillText(`Page ${page + 1} of ${pageCount}`, -320, -330)
    context.restore()
    const image = `data:image/jpeg;base64,${canvas.toBuffer('image/jpeg', 88).toString('base64')}`
    pdf.addImage(image, 'JPEG', 0, 0, 210, 297)
  }
  return Buffer.from(pdf.output('arraybuffer'))
}
