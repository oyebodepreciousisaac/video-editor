import { z } from 'zod';
import { clipDuration, compositionDuration } from '../timeline/composition.js';
import { type CompositionVerb, CompositionVerbSchema } from '../timeline/verbs.js';
import { type PlannerContext, type PromptPlanResult, WHISPER_ONLY_VERBS } from './schema.js';

const GeminiRawResponseSchema = z.object({
  summary: z.string().min(1).default('Planned edits'),
  verbs: z.array(z.unknown()).default([]),
  warnings: z.array(z.string()).optional(),
});

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODEL = 'gemini-3.5-flash';

function buildSystemInstruction(ctx: PlannerContext): string {
  const clipsSummary = ctx.composition.tracks.flatMap((track) =>
    track.clips.map((clip) => ({
      id: clip.id,
      track: track.id,
      kind: clip.kind,
      startSec: Number(clip.startSec.toFixed(2)),
      durationSec: Number(clipDuration(clip).toFixed(2)),
      ...(clip.kind === 'media'
        ? {
            name: ctx.mediaNames[clip.mediaId] ?? clip.mediaId,
            sourceInSec: Number(clip.sourceInSec.toFixed(2)),
            sourceOutSec: Number(clip.sourceOutSec.toFixed(2)),
          }
        : {}),
    })),
  );

  return [
    'You are a video editing planner for MakeMyClip Editor.',
    'Always respond with a JSON object: { "summary": string, "verbs": CompositionVerb[], "warnings": string[] }.',
    'Allowed verbs (non-Whisper only):',
    '- remove_silence: { verb: "remove_silence", clipId: string, sensitivity?: number (0..1) }',
    '- trim: { verb: "trim", clipId: string, sourceInSec?: number, sourceOutSec?: number }',
    '- split: { verb: "split", clipId: string, atSec: number }',
    '- remove: { verb: "remove", clipId: string }',
    '- move: { verb: "move", clipId: string, startSec?: number, toTrack?: string }',
    '- reframe: { verb: "reframe", aspect: "9:16"|"16:9"|"1:1"|"4:5", fit?: "cover"|"contain"|"blur", x?: number, y?: number }',
    '- set_framing: { verb: "set_framing", clipId: string, fit?: "cover"|"contain"|"blur"|"inherit", scale?: number, x?: number, y?: number, reset?: boolean }',
    '- set_loudness: { verb: "set_loudness", targetLufs: number | null }',
    '- set_target: { verb: "set_target", target: "tiktok"|"reels"|"shorts"|"youtube", x?: number }',
    '- apply_preset: { verb: "apply_preset", preset: "punch-in"|"push-in"|"pull-back"|"name-tag"|"end-card"|"hook-title"|"hook-card", fromSec: number, toSec: number, scale?: number, name?: string, role?: string, handle?: string, cta?: string, text?: string }',
    '- add_text: { verb: "add_text", text: string, durationSec: number, startSec?: number, anchor?: "top"|"center"|"bottom" }',
    '- edit_text: { verb: "edit_text", clipId: string, text?: string, fontSize?: number, color?: string, anchor?: "top"|"center"|"bottom" }',
    '- add_color: { verb: "add_color", durationSec: number, color?: string, startSec?: number }',
    '- transition: { verb: "transition", afterClipId: string, kind?: "fade"|"wipeleft"|"wiperight"|"dissolve", durationSec?: number }',
    '- adjust: { verb: "adjust", clipId: string, brightness?: number (-1..1, default 0), contrast?: number (0..4, default 1), saturation?: number (0..3, default 1) }',
    'Rules:',
    '- If the user asks for captions, subtitles, word cuts, or retake removal, do NOT emit caption_speech/cut_words/remove_retakes (Whisper is not configured yet) — put a clear note in warnings.',
    '- Never use set_framing as a workaround for sharpness, denoise, or color filters; if an effect is not in the allowed verbs list, explain it in warnings instead of emitting an unrelated verb.',
    `Current timeline: ${ctx.composition.width}x${ctx.composition.height} @ ${ctx.composition.fps}fps, total ${compositionDuration(ctx.composition).toFixed(2)}s, fit=${ctx.composition.fit}.${ctx.selectedClipId ? ` Selected clipId: ${ctx.selectedClipId}.` : ''}`,
    `Clips: ${JSON.stringify(clipsSummary)}`,
  ].join('\n');
}

export type GeminiAttemptResult =
  | { ok: true; plan: PromptPlanResult }
  | { ok: false; reason: string };

async function callGeminiModel(
  model: string,
  prompt: string,
  ctx: PlannerContext,
  apiKey: string,
): Promise<{ status: number; data?: unknown; reason?: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: buildSystemInstruction(ctx) }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.1,
      },
    }),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    const detail = errBody?.error?.message ?? `HTTP ${res.status}`;
    return { status: res.status, reason: `Gemini API (${res.status}): ${detail}` };
  }

  return { status: res.status, data: await res.json() };
}

/**
 * Call the Gemini REST API (when GEMINI_API_KEY is set) to plan structured
 * editing verbs from a natural-language prompt.
 */
export async function planWithGemini(
  prompt: string,
  ctx: PlannerContext,
  apiKey: string,
): Promise<GeminiAttemptResult> {
  const primaryModel = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  let attempt = await callGeminiModel(primaryModel, prompt, ctx, apiKey);

  if (!attempt.data && (attempt.status === 503 || attempt.status === 429)) {
    const secondaryModel =
      primaryModel === DEFAULT_GEMINI_MODEL ? FALLBACK_GEMINI_MODEL : DEFAULT_GEMINI_MODEL;
    attempt = await callGeminiModel(secondaryModel, prompt, ctx, apiKey);
  }

  if (!attempt.data) {
    return { ok: false, reason: attempt.reason ?? `Gemini API (${attempt.status})` };
  }

  const data = attempt.data as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    return { ok: false, reason: 'Gemini API returned an empty response.' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return { ok: false, reason: 'Gemini API returned non-JSON output.' };
  }

  const rawParsed = GeminiRawResponseSchema.safeParse(parsedJson);
  if (!rawParsed.success) {
    return { ok: false, reason: 'Gemini API response did not match the expected schema.' };
  }

  const warnings = [...(rawParsed.data.warnings ?? [])];
  const filteredVerbs: CompositionVerb[] = [];

  for (const item of rawParsed.data.verbs) {
    const verbName =
      typeof item === 'object' && item !== null && 'verb' in item
        ? String((item as { verb: unknown }).verb)
        : '';
    if (WHISPER_ONLY_VERBS.has(verbName)) {
      warnings.push(`Skipped "${verbName}" because Whisper transcription is not configured.`);
      continue;
    }
    const checked = CompositionVerbSchema.safeParse(item);
    if (checked.success) {
      filteredVerbs.push(checked.data);
    } else if (verbName) {
      warnings.push(`Skipped invalid "${verbName}" operation from planner.`);
    }
  }

  return {
    ok: true,
    plan: {
      source: 'gemini',
      summary: rawParsed.data.summary,
      verbs: filteredVerbs,
      warnings,
    },
  };
}
