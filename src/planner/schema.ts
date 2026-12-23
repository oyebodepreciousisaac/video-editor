import { z } from 'zod';
import type { Composition } from '../timeline/composition.js';
import type { CompositionVerb } from '../timeline/verbs.js';

export const PromptPlanRequestSchema = z.object({
  prompt: z.string().trim().min(1, 'Prompt cannot be empty').max(2000),
  timeline: z.string().optional(),
  selectedClipId: z.string().optional(),
  apply: z.boolean().optional(),
});

export type PromptPlanRequest = z.infer<typeof PromptPlanRequestSchema>;

export type PlannerSource = 'gemini' | 'local';

export interface PromptPlanResult {
  source: PlannerSource;
  summary: string;
  verbs: CompositionVerb[];
  warnings: string[];
}

export interface TranscriptWordHint {
  index: number;
  text: string;
  startSec: number;
  endSec: number;
}

export interface TranscriptSummaryHint {
  clipId: string;
  transcriptId: string;
  words: TranscriptWordHint[];
}

export interface PlannerContext {
  composition: Composition;
  mediaNames: Record<string, string>;
  selectedClipId?: string;
  whisperConfigured?: boolean;
  transcriptSummary?: TranscriptSummaryHint;
}

/** Verbs that require Whisper transcription (disabled until Whisper is configured). */
export const WHISPER_ONLY_VERBS = new Set<string>([
  'cut_words',
  'remove_retakes',
  'caption_speech',
]);
