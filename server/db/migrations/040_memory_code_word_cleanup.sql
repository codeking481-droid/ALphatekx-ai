-- Legacy explicit-memory parser cleanup.
--
-- The old parser could store two malformed shapes from prompts such as
-- "Please remember this code for later: mango-731. Save it to your memory
-- and confirm once saved.":
--   1. "This code for later: mango-731" instead of "Code word: mango-731"
--   2. "It to your memory and confirm once saved" as an approved fact
--
-- Never silently discard application data: fragments and duplicate legacy
-- rows are denied (not deleted) with their original content/status kept in
-- provenance.cleanup. The surviving code row is normalized in place.

UPDATE memory_records
SET status = 'denied',
    decided_at = now(),
    updated_at = now(),
    provenance = provenance || jsonb_build_object(
      'cleanup', jsonb_build_object(
        'migration', '040_memory_code_word_cleanup',
        'action', 'denied_malformed_meta_fragment',
        'original_content', content,
        'original_status', status
      )
    )
WHERE source = 'chat:explicit'
  AND kind = 'fact'
  AND status IN ('approved', 'pending')
  AND (
    content ~* '^(it|this|that)\s+(to|in)\s+your\s+memory\y'
    OR content ~* '^(add|save|store|put|keep)\s+(it|this|that)\s+(to|in)\s+(your\s+)?memory\y'
    OR content ~* '^(please\s+)?confirm\s+(once|when|after|that\y|you\y|it\y)'
    OR content ~* '^(please\s+)?(tell\s+me|let\s+me\s+know)\s+(once|when|after)\y'
  );

WITH parsed AS (
  SELECT
    id,
    user_id,
    kind,
    content,
    status,
    updated_at,
    trim(regexp_replace(
      COALESCE(
        (regexp_match(content, '^(?:(?:my|the)\s+)?code\s*word\s*(?:is|:|=|-)\s*(.+)$', 'i'))[1],
        (regexp_match(content, '^(?:this\s+|the\s+)?code\s+for\s+later\s*(?:is|:|=|-)\s*(.+)$', 'i'))[1],
        (regexp_match(content, '^this\s+code\s*(?:is|:|=|-)\s*(.+)$', 'i'))[1]
      ),
      '[.!]+$', ''
    )) AS code_value
  FROM memory_records
  WHERE kind = 'fact'
    AND project_id IS NULL
    AND source LIKE 'chat%'
    AND status IN ('approved', 'pending')
),
ranked AS (
  SELECT
    *,
    'Code word: ' || code_value AS canonical_content,
    row_number() OVER (
      PARTITION BY user_id, kind, lower('Code word: ' || code_value)
      ORDER BY CASE WHEN status = 'approved' THEN 0 ELSE 1 END,
               updated_at DESC,
               id DESC
    ) AS duplicate_rank
  FROM parsed
  WHERE code_value IS NOT NULL AND code_value <> ''
)
UPDATE memory_records AS memory
SET status = 'denied',
    decided_at = now(),
    updated_at = now(),
    provenance = memory.provenance || jsonb_build_object(
      'cleanup', jsonb_build_object(
        'migration', '040_memory_code_word_cleanup',
        'action', 'denied_duplicate_legacy_code_word',
        'original_content', memory.content,
        'original_status', memory.status,
        'canonical_content', ranked.canonical_content
      )
    )
FROM ranked
WHERE memory.id = ranked.id
  AND ranked.duplicate_rank > 1;

WITH parsed AS (
  SELECT
    id,
    content,
    trim(regexp_replace(
      COALESCE(
        (regexp_match(content, '^(?:(?:my|the)\s+)?code\s*word\s*(?:is|:|=|-)\s*(.+)$', 'i'))[1],
        (regexp_match(content, '^(?:this\s+|the\s+)?code\s+for\s+later\s*(?:is|:|=|-)\s*(.+)$', 'i'))[1],
        (regexp_match(content, '^this\s+code\s*(?:is|:|=|-)\s*(.+)$', 'i'))[1]
      ),
      '[.!]+$', ''
    )) AS code_value
  FROM memory_records
  WHERE kind = 'fact'
    AND project_id IS NULL
    AND source LIKE 'chat%'
    AND status IN ('approved', 'pending')
)
UPDATE memory_records AS memory
SET content = 'Code word: ' || parsed.code_value,
    updated_at = now(),
    provenance = memory.provenance || jsonb_build_object(
      'cleanup', jsonb_build_object(
        'migration', '040_memory_code_word_cleanup',
        'action', 'normalized_legacy_code_word',
        'original_content', memory.content,
        'original_status', memory.status
      )
    )
FROM parsed
WHERE memory.id = parsed.id
  AND parsed.code_value IS NOT NULL
  AND parsed.code_value <> ''
  AND memory.content <> 'Code word: ' || parsed.code_value;
