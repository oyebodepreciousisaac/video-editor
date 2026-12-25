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

  const whisperLines = ctx.whisperConfigured
    ? [
        '- caption_speech: { verb: "caption_speech", clipId?: string, style?: "bold-yellow"|"clean-box"|"word-highlight"|"sentence-highlight"|"word-box"|"one-word", maxWords?: number (1..12), anchor?: "top"|"center"|"bottom" }',
        '- remove_retakes: { verb: "remove_retakes", clipId: string }',
        '- cut_words: { verb: "cut_words", clipId: string, fromIndex: number, toIndex: number, transcriptId: string }',
      ]
    : [];

  const whisperRule = ctx.whisperConfigured
    ? '- Whisper is configured: you MAY emit caption_speech, remove_retakes, and cut_words (use cut_words only with exact indices and transcriptId from Transcript below).'
    : '- If the user asks for captions, subtitles, word cuts, or retake removal, do NOT emit caption_speech/cut_words/remove_retakes (Whisper is not configured yet) — put a clear note in warnings.';

  const transcriptLine =
    ctx.whisperConfigured && ctx.transcriptSummary
      ? `Transcript for clip ${ctx.transcriptSummary.clipId} (transcriptId="${ctx.transcriptSummary.transcriptId}"): ${JSON.stringify(ctx.transcriptSummary.words.slice(0, 250))}`
      : '';

  return [
    'You are a video editing planner for MakeMyClip Editor.',
    'Always respond with a JSON object: { "summary": string, "verbs": CompositionVerb[], "warnings": string[] }.',
    'CRITICAL RULES — read these first:',
    '- ONLY emit verbs that directly fulfil what the user explicitly asked for. Do NOT add unrequested operations.',
    '- If the user asks to remove silences, emit ONLY remove_silence. Do NOT add reframe, set_loudness, set_target, or anything else.',
    '- If the user asks to convert to 9:16, emit ONLY reframe. Do NOT add remove_silence or set_loudness unless explicitly requested.',
    '- Never combine multiple operations into one request unless the user explicitly asked for all of them.',
    '- Treat each request as a single focused edit. The user will ask for more in follow-up messages.',
    `Allowed verbs (${ctx.whisperConfigured ? 'Whisper enabled' : 'non-Whisper only'}):`,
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
    '- transition: { verb: "transition", afterClipId: string, kind?: "fade"|"fadeblack"|"fadewhite"|"dissolve"|"wipeleft"|"wiperight"|"wipeup"|"wipedown"|"slideleft"|"slideright"|"circleopen"|"circleclose", durationSec?: number (0.1..10) }',
    '- adjust: { verb: "adjust", clipId: string, brightness?: number (-1..1, default 0), contrast?: number (0..4, default 1), saturation?: number (0..3, default 1) }',
    '- set_speed: { verb: "set_speed", clipId: string, factor: number (0.25..4, e.g. 0.5 slow-mo, 1.5 faster, 2 double speed) }',
    '- set_volume: { verb: "set_volume", clipId: string, gain: number (0..2, 0=mute, 1=normal, 2=double) }',
    '- add_fade: { verb: "add_fade", clipId: string, kind: "in"|"out", durationSec: number (0.1..10) }',
    ...whisperLines,
    'More rules:',
    whisperRule,
    '- Never use set_framing as a workaround for sharpness, denoise, or color filters; if an effect is not in the allowed verbs list, explain it in warnings instead.',
    '- "Talking-head cleanup" means ONLY remove_silence, nothing else.',
    '- "Make it professional" or "clean it up" means ONLY remove_silence unless the user specifically names another operation.',
    '- For transitions: after silence removal clips can be very short (< 1s). Always use durationSec: 0.3 or less for transitions on timelines with many clips. Never exceed 0.5s.',
    `Current timeline: ${ctx.composition.width}x${ctx.composition.height} @ ${ctx.composition.fps}fps, total ${compositionDuration(ctx.composition).toFixed(2)}s, fit=${ctx.composition.fit}.${ctx.selectedClipId ? ` Selected clipId: ${ctx.selectedClipId}.` : ''}`,
    `Clips: ${JSON.stringify(clipsSummary)}`,
    ...(transcriptLine ? [transcriptLine] : []),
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
    if (!ctx.whisperConfigured && WHISPER_ONLY_VERBS.has(verbName)) {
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
