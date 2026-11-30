import test from 'node:test'
import assert from 'node:assert/strict'
import { jsPDF } from 'jspdf'
import JSZip from 'jszip'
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

test('unsupported attachments report the formats Biz can read', async () => {
  await assert.rejects(
    extractAttachmentText({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    }),
    (error) => error.status === 415 && /TXT, Markdown, CSV, JSON, PDF, and DOCX/.test(error.message),
  )
})
