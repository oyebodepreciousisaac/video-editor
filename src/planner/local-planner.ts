import { type Clip, clipDuration, compositionDuration, type MediaClip } from '../timeline/composition.js';
import type { CompositionVerb } from '../timeline/verbs.js';
import type { PlannerContext, PromptPlanResult } from './schema.js';

function getMediaClips(ctx: PlannerContext): MediaClip[] {
  const clips: MediaClip[] = [];
  for (const track of ctx.composition.tracks) {
    if (track.kind !== 'video') continue;
    for (const clip of track.clips) {
      if (clip.kind === 'media') {
        clips.push(clip);
      }
    }
  }
  return clips;
}

function findClipAtTime(clips: Clip[], sec: number): Clip | undefined {
  return clips.find((clip) => sec > clip.startSec && sec < clip.startSec + clipDuration(clip));
}

function parseAspect(lower: string): '9:16' | '16:9' | '1:1' | '4:5' | null {
  if (/\b9\s*[:x]\s*16\b|\bvertical\b|\bportrait\b|\btiktok\b|\breels\b|\bshorts\b/.test(lower)) {
    return '9:16';
  }
  if (/\b1\s*[:x]\s*1\b|\bsquare\b/.test(lower)) {
    return '1:1';
  }
  if (/\b4\s*[:x]\s*5\b|\binstagram\b/.test(lower)) {
    return '4:5';
  }
  if (/\b16\s*[:x]\s*9\b|\blandscape\b|\bwidescreen\b|\bhorizontal\b|\byoutube\b/.test(lower)) {
    return '16:9';
  }
  return null;
}

function parseFit(lower: string): 'cover' | 'contain' | 'blur' {
  if (/\bblur\b|\bblurred\b/.test(lower)) return 'blur';
  if (/\bcontain\b|\bletterbox\b|\bfit\b/.test(lower)) return 'contain';
  return 'cover';
}

/**
 * Deterministic rule-based planner that translates common natural-language video
 * editing prompts into validated timeline verbs without requiring an API key.
 */
export function planLocally(prompt: string, ctx: PlannerContext): PromptPlanResult {
  const lower = prompt.toLowerCase();
  const verbs: CompositionVerb[] = [];
  const summaryParts: string[] = [];
  const warnings: string[] = [];
  const mediaClips = getMediaClips(ctx);

  if (/\b(captions?|subtitles?|transcripts?|retakes?|fillers?|um+|uh+)\b/.test(lower)) {
    warnings.push(
      'Captions, word cuts, and retake removal require Whisper transcription, which is not configured yet.',
    );
  }

  const wantsTalkingHead = /\btalking[\s-]?head\b|\bpodcast\b|\bclean\s*up\b/.test(lower);
  const wantsSilence =
    /\bsilences?\b|\bpauses?\b|\bdead\s*air\b|\bgaps?\b|\bquiet\b/.test(lower) || wantsTalkingHead;

  if (wantsSilence) {
    if (mediaClips.length === 0) {
      warnings.push('Import a video clip to the timeline first before removing silences.');
    } else {
      const sensitivity = /\baggressive\b|\btight\b/.test(lower)
        ? 0.75
        : /\bgentle\b|\blight\b/.test(lower)
          ? 0.35
          : undefined;
      for (const clip of mediaClips) {
        verbs.push(
          sensitivity !== undefined
            ? { verb: 'remove_silence', clipId: clip.id, sensitivity }
            : { verb: 'remove_silence', clipId: clip.id },
        );
      }
      summaryParts.push(
        `Remove silences from ${mediaClips.length} clip${mediaClips.length > 1 ? 's' : ''}`,
      );
    }
  }

  // Trim: "trim 2 to 15", "trim from 2s to 15s", "keep 0 to 10", "cut first 3s", "cut last 4s"
  const rangeMatch = lower.match(
    /(?:trim|keep|clip|cut\s*to)\s*(?:from\s*)?(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?\s*(?:to|-|and)\s*(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?/,
  );
  const cutFirstMatch = lower.match(
    /(?:cut|trim|remove)\s+(?:the\s+)?first\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)/,
  );
  const cutLastMatch = lower.match(
    /(?:cut|trim|remove)\s+(?:the\s+)?last\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)/,
  );

  if (rangeMatch || cutFirstMatch || cutLastMatch) {
    const target =
      (ctx.selectedClipId ? mediaClips.find((c) => c.id === ctx.selectedClipId) : undefined) ??
      mediaClips[0];
    if (!target) {
      warnings.push('Import a video clip first before trimming.');
    } else if (rangeMatch) {
      const inSec = Number(rangeMatch[1]);
      const outSec = Number(rangeMatch[2]);
      if (outSec > inSec) {
        verbs.push({
          verb: 'trim',
          clipId: target.id,
          sourceInSec: target.sourceInSec + inSec,
          sourceOutSec: target.sourceInSec + outSec,
        });
        summaryParts.push(`Trim clip to ${inSec}s–${outSec}s`);
      } else {
        warnings.push('Trim end time must be greater than start time.');
      }
    } else if (cutFirstMatch) {
      const cutSec = Number(cutFirstMatch[1]);
      const nextIn = target.sourceInSec + cutSec;
      if (nextIn < target.sourceOutSec) {
        verbs.push({ verb: 'trim', clipId: target.id, sourceInSec: nextIn });
        summaryParts.push(`Trim first ${cutSec}s`);
      } else {
        warnings.push(`Cannot cut ${cutSec}s from a ${clipDuration(target).toFixed(1)}s clip.`);
      }
    } else if (cutLastMatch) {
      const cutSec = Number(cutLastMatch[1]);
      const nextOut = target.sourceOutSec - cutSec;
      if (nextOut > target.sourceInSec) {
        verbs.push({ verb: 'trim', clipId: target.id, sourceOutSec: nextOut });
        summaryParts.push(`Trim last ${cutSec}s`);
      } else {
        warnings.push(`Cannot cut ${cutSec}s from a ${clipDuration(target).toFixed(1)}s clip.`);
      }
    }
  }

  // Split: "split at 8s" / "cut at 12.5"
  const splitMatch = lower.match(/(?:split|cut)\s+at\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?/);
  if (splitMatch) {
    const atSec = Number(splitMatch[1]);
    const clip = findClipAtTime(mediaClips, atSec);
    if (!clip) {
      warnings.push(`No clip spans ${atSec}s on the timeline.`);
    } else {
      verbs.push({ verb: 'split', clipId: clip.id, atSec });
      summaryParts.push(`Split clip at ${atSec}s`);
    }
  }

  // Aspect ratio / reframe
  const aspect = parseAspect(lower);
  if (aspect) {
    const fit = parseFit(lower);
    verbs.push({ verb: 'reframe', aspect, fit });
    summaryParts.push(`Reframe to ${aspect} (${fit})`);
  }

  // Loudness normalization
  const lufsMatch = lower.match(/(?:loudness|lufs|normalize).*?(-?\d+(?:\.\d+)?)/);
  if (lufsMatch) {
    const targetLufs = Number(lufsMatch[1]);
    if (targetLufs >= -30 && targetLufs <= -5) {
      verbs.push({ verb: 'set_loudness', targetLufs });
      summaryParts.push(`Set loudness to ${targetLufs} LUFS`);
    }
  } else if (
    wantsTalkingHead ||
    /\bnormalize\b|\blevel\s+audio\b|\bloudness\b/.test(lower)
  ) {
    verbs.push({ verb: 'set_loudness', targetLufs: -14 });
    summaryParts.push('Normalize audio to -14 LUFS');
  }

  // Zoom / animation presets: "punch in 4 to 8" / "push in from 2 to 6" / "pull back 0 to 5"
  const zoomMatch = lower.match(
    /(punch[\s-]?in|push[\s-]?in|pull[\s-]?back|zoom\s*in)\s*(?:from\s*)?(\d+(?:\.\d+)?)\s*(?:s|sec)?\s*(?:to|-)\s*(\d+(?:\.\d+)?)\s*(?:s|sec)?/,
  );
  if (zoomMatch) {
    const rawKind = zoomMatch[1] ?? 'punch-in';
    const preset: 'punch-in' | 'push-in' | 'pull-back' = rawKind.includes('push')
      ? 'push-in'
      : rawKind.includes('pull')
        ? 'pull-back'
        : 'punch-in';
    const fromSec = Number(zoomMatch[2]);
    const toSec = Number(zoomMatch[3]);
    if (toSec > fromSec) {
      verbs.push({ verb: 'apply_preset', preset, fromSec, toSec });
      summaryParts.push(`Add ${preset} animation (${fromSec}s–${toSec}s)`);
    }
  }

  // Brightness / contrast / saturation
  const wantsBrighter = /\bbright(er|en|ness)?\b|\blighter\b/.test(lower);
  const wantsDarker = /\bdark(er|en)?\b|\bdim\b/.test(lower);
  const wantsContrast = /\bcontrast\b|\bcrisp\b|\bpunchy\b/.test(lower);
  const wantsSaturation = /\bsaturat(e|ion)\b|\bvibrant\b|\bcolor(ful)?\b/.test(lower);
  const wantsGrayscale = /\bblack\s*(and|&)\s*white\b|\bgrayscale\b|\bb&w\b/.test(lower);

  if (wantsBrighter || wantsDarker || wantsContrast || wantsSaturation || wantsGrayscale) {
    if (mediaClips.length === 0) {
      warnings.push('Import a video clip first before adjusting brightness or contrast.');
    } else {
      const brightness = wantsBrighter ? 0.12 : wantsDarker ? -0.12 : 0;
      const contrast = wantsContrast ? 1.2 : 1;
      const saturation = wantsGrayscale ? 0 : wantsSaturation ? 1.25 : 1;
      const target =
        (ctx.selectedClipId ? mediaClips.find((c) => c.id === ctx.selectedClipId) : undefined) ??
        mediaClips[0];
      if (target) {
        verbs.push({
          verb: 'adjust',
          clipId: target.id,
          brightness,
          contrast,
          saturation,
        });
        summaryParts.push('Adjust brightness/contrast');
      }
    }
  }

  // Add text overlay: add text "Hello world" at 2s for 4s
  const textMatch = prompt.match(/(?:add|show|put)\s+text\s+["']([^"']+)["']/i);
  if (textMatch?.[1]) {
    const startMatch = lower.match(/\bat\s+(\d+(?:\.\d+)?)\s*(?:s|sec)?/);
    const durMatch = lower.match(/\bfor\s+(\d+(?:\.\d+)?)\s*(?:s|sec)?/);
    const startSec = startMatch ? Number(startMatch[1]) : 0;
    const durationSec = durMatch ? Number(durMatch[1]) : 3;
    verbs.push({
      verb: 'add_text',
      text: textMatch[1],
      startSec,
      durationSec,
    });
    summaryParts.push(`Add text "${textMatch[1]}"`);
  }

  if (verbs.length === 0 && warnings.length === 0) {
    const totalDur = compositionDuration(ctx.composition).toFixed(1);
    warnings.push(
      `Could not match a local edit rule for that prompt (timeline has ${mediaClips.length} media clip(s), ${totalDur}s total). Try "remove silences", "convert to 9:16", "trim 2 to 15s", "split at 8s", or "talking-head cleanup".`,
    );
  }

  return {
    source: 'local',
    summary:
      summaryParts.length > 0
        ? summaryParts.join(' · ')
        : 'No operations planned',
    verbs,
    warnings,
  };
}
