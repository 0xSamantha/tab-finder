/**
 * Validation for reference-tab records.
 *
 * The loader is deliberately forgiving so old rows keep working, while ingestion
 * and audits use this schema to reject a new record that has no tab body, no
 * path, or a record type that cannot be scored. Keeping validation here (rather
 * than inline in a script) means the CLI, the audit and any future importer all
 * agree on what a usable record is.
 */
import { z } from 'zod';

const optionalText = z.string().optional();

export const ReferenceRecordSchema = z
  .object({
    id: z.string().min(1).optional(),
    record_id: z.string().min(1).optional(),
    title: optionalText,
    song_title: optionalText,
    artist: optionalText,
    artist_normalized: optionalText,
    artist_as_requested: optionalText,
    instrument: z.enum(['bass', 'guitar']).optional(),
    tuning_as_provided: optionalText,
    header_tuning_declared: optionalText,
    difficulty: optionalText,
    difficulty_declared: optionalText,
    verified: z.boolean().optional(),
    record_type: z.string().min(1),
    timing_status: optionalText,
    timing_quality: optionalText,
    spacing_quality: optionalText,
    playability: optionalText,
    audio_alignment: optionalText,
    audio_input: optionalText,
    source_site: optionalText,
    provenance: optionalText,
    license_status: optionalText,
    training_allowed: z.boolean().optional(),
    training_use_status: optionalText,
    redistribution_allowed: z.boolean().optional(),
    raw_reference_tab: optionalText,
    raw_reference_tab_path: optionalText,
  })
  .passthrough()
  .refine((record) => Boolean(record.id ?? record.record_id), {
    message: 'record needs an id or record_id',
    path: ['id'],
  })
  .refine(
    (record) => Boolean(record.raw_reference_tab || record.raw_reference_tab_path),
    {
      message: 'record needs raw_reference_tab or raw_reference_tab_path',
      path: ['raw_reference_tab'],
    },
  );

export type RawReferenceRecord = z.infer<typeof ReferenceRecordSchema>;

export function parseReferenceRecord(value: unknown): RawReferenceRecord {
  return ReferenceRecordSchema.parse(value);
}
