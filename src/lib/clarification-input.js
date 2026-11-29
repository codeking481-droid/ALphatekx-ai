export function getClarificationInputPlaceholder(question) {
  const text = String(question || '')
  if (/\btimezone\b/i.test(text)) return 'Enter IANA timezone (e.g. Africa/Lagos)'
  if (/\bemail(?: address)?\b/i.test(text)) return 'Enter email address'
  if (/\b(?:id|identifier|link|url)\b/i.test(text)) return 'Paste ID/link here'
  return null
}
