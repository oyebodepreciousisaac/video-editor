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

  const wantsCaptions = /\b(captions?|subtitles?)\b/.test(lower);
  const wantsRetakes = /\b(retakes?|repeated\s*takes?|stumbles?)\b/.test(lower);
  const wantsWordCut = /\b(filler|um+|uh+|cut\s+words?|remove\s+words?)\b/.test(lower);

  if ((wantsCaptions || wantsRetakes || wantsWordCut) && !ctx.whisperConfigured) {
    warnings.push(
      'Captions, word cuts, and retake removal require Whisper transcription, which is not configured yet.',
    );
  }

  if (ctx.whisperConfigured) {
    if (wantsRetakes) {
      if (mediaClips.length === 0) {
        warnings.push('Import a video clip first before removing retakes.');
      } else {
        for (const clip of mediaClips) {
          verbs.push({ verb: 'remove_retakes', clipId: clip.id });
        }
        summaryParts.push(
          `Remove repeated takes from ${mediaClips.length} clip${mediaClips.length > 1 ? 's' : ''}`,
        );
      }
    }

    if (wantsCaptions) {
      if (mediaClips.length === 0) {
        warnings.push('Import a video clip first before adding captions.');
      } else {
        const style = /\bbold[\s-]*yellow\b|\byellow\b/.test(lower)
          ? ('bold-yellow' as const)
          : /\bclean[\s-]*box\b|\bbox\b/.test(lower)
            ? ('clean-box' as const)
            : /\bword[\s-]*highlight\b|\bhighlight\b/.test(lower)
              ? ('word-highlight' as const)
              : /\bsentence[\s-]*highlight\b/.test(lower)
                ? ('sentence-highlight' as const)
                : /\bword[\s-]*box\b|\bpurple\b/.test(lower)
                  ? ('word-box' as const)
                  : /\bone[\s-]*word\b|\bpop\b/.test(lower)
                    ? ('one-word' as const)
                    : undefined;
        verbs.push(style ? { verb: 'caption_speech', style } : { verb: 'caption_speech' });
        summaryParts.push(style ? `Add ${style} captions` : 'Add speech captions');
      }
    }

    if (wantsWordCut && ctx.transcriptSummary) {
      const fillerMatches = ctx.transcriptSummary.words.filter((w) =>
        /^(um+|uh+|erm+|ah+)$/i.test(w.text.replace(/[^a-z]/gi, '')),
      );
      if (fillerMatches.length > 0) {
        // Cut from highest word index down so earlier indices remain valid.
        for (const w of [...fillerMatches].sort((a, b) => b.index - a.index)) {
          verbs.push({
            verb: 'cut_words',
            clipId: ctx.transcriptSummary.clipId,
            fromIndex: w.index,
            toIndex: w.index,
            transcriptId: ctx.transcriptSummary.transcriptId,
          });
        }
        summaryParts.push(`Cut ${fillerMatches.length} filler word(s)`);
      } else {
        warnings.push('No "um/uh" filler words were detected in the transcript.');
      }
    }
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

  // Loudness normalization — only when explicitly requested
  const lufsMatch = lower.match(/(?:loudness|lufs|normalize).*?(-?\d+(?:\.\d+)?)/);
  if (lufsMatch) {
    const targetLufs = Number(lufsMatch[1]);
    if (targetLufs >= -30 && targetLufs <= -5) {
      verbs.push({ verb: 'set_loudness', targetLufs });
      summaryParts.push(`Set loudness to ${targetLufs} LUFS`);
    }
  } else if (/\bnormalize\b|\blevel\s+audio\b|\bloudness\b/.test(lower)) {
    // Only add loudness normalization when explicitly asked, not for generic cleanup
    verbs.push({ verb: 'set_loudness', targetLufs: -14 });
    summaryParts.push('Normalize audio to -14 LUFS');
  }

  // Zoom / animation presets: "punch in 4 to 8" / "push in from 2 to 6" / "pull back 0 to 5" / "add push-in animation"
  const zoomMatch = lower.match(
    /(punch[\s-]?in|push[\s-]?in|pull[\s-]?back|zoom\s*in)\s*(?:from\s*)?(\d+(?:\.\d+)?)\s*(?:s|sec)?\s*(?:to|-)\s*(\d+(?:\.\d+)?)\s*(?:s|sec)?/,
  );
  const genericAnimMatch = lower.match(/\b(punch[\s-]?in|push[\s-]?in|pull[\s-]?back|zoom\s+animation|animate)\b/);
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
  } else if (genericAnimMatch) {
    const target =
      (ctx.selectedClipId ? mediaClips.find((c) => c.id === ctx.selectedClipId) : undefined) ??
      mediaClips[0];
    if (!target) {
      warnings.push('Import a video clip first before adding a zoom animation.');
    } else {
      const rawKind = genericAnimMatch[1] ?? 'push-in';
      const preset: 'punch-in' | 'push-in' | 'pull-back' = rawKind.includes('punch')
        ? 'punch-in'
        : rawKind.includes('pull')
          ? 'pull-back'
          : 'push-in';
      const fromSec = Number(target.startSec.toFixed(2));
      const toSec = Number((target.startSec + Math.min(4, clipDuration(target))).toFixed(2));
      if (toSec > fromSec) {
        verbs.push({ verb: 'apply_preset', preset, fromSec, toSec });
        summaryParts.push(`Add ${preset} animation (${fromSec}s–${toSec}s)`);
      }
    }
  }

  // Transitions between clips: "add fade transition", "dissolve between clips", "slide left"
  if (/\b(transition|crossfade|dissolve|wipe\s*left|wipe\s*right|slide\s*left|slide\s*right|circle\s*open|circle\s*close)\b/.test(lower)) {
    if (mediaClips.length < 2) {
      warnings.push('Transitions require at least 2 clips on the timeline (try splitting a clip or adding another video).');
    } else {
      const kind = /\bdissolve\b/.test(lower)
        ? ('dissolve' as const)
        : /\bwipe\s*left\b/.test(lower)
          ? ('wipeleft' as const)
          : /\bwipe\s*right\b/.test(lower)
            ? ('wiperight' as const)
            : /\bslide\s*left\b/.test(lower)
              ? ('slideleft' as const)
              : /\bslide\s*right\b/.test(lower)
                ? ('slideright' as const)
                : /\bcircle\s*open\b/.test(lower)
                  ? ('circleopen' as const)
                  : /\bcircle\s*close\b/.test(lower)
                    ? ('circleclose' as const)
                    : /\bfade\s*black\b/.test(lower)
                      ? ('fadeblack' as const)
                      : ('fade' as const);
      const durMatch = lower.match(/\b(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)\b/);
      const requestedDur = durMatch ? Math.min(10, Math.max(0.2, Number(durMatch[1]))) : 0.5;
      let addedCount = 0;
      for (let i = 0; i < mediaClips.length - 1; i++) {
        const clip = mediaClips[i];
        const next = mediaClips[i + 1];
        if (!clip || !next) continue;
        // Transition must be shorter than both adjacent clips — use the smaller
        // of the two, capped at the requested duration, with a small safety margin.
        const maxSafe = Math.min(clipDuration(clip), clipDuration(next)) * 0.45;
        if (maxSafe < 0.1) continue; // clip is too short — skip silently
        const durationSec = Math.min(requestedDur, maxSafe);
        verbs.push({ verb: 'transition', afterClipId: clip.id, kind, durationSec: Number(durationSec.toFixed(2)) });
        addedCount++;
      }
      if (addedCount > 0) {
        summaryParts.push(`Add ${kind} transition between ${addedCount} cut${addedCount === 1 ? '' : 's'}`);
      } else {
        warnings.push('All clips are too short for a transition after silence removal. Try a shorter duration, e.g. "0.2s fade".');
      }
    }
  }

  // Brightness / contrast / saturation
  const wantsBrighter = /\bbright(er|en|ness)?\b|\blighter\b/.test(lower);
  const wantsDarker = /\bdark(er|en)?\b|\bdim\b/.test(lower);
  const wantsContrast = /\bcontrast\b|\bcrisp\b|\bpunchy\b/.test(lower);
  const wantsSaturation = /\bsaturat(e|ion)\b|\bvibrant\b|\bcolor(ful)?\b/.test(lower);
  const wantsGrayscale = /\bblack\s*(and|&)\s*white\b|\bgrayscale\b|\bb&w\b/.test(lower);
  const wantsCinematic = /\bcinematic\b|\bfilm\s*look\b|\bwarm(er)?\s*tone/.test(lower);

  if (wantsCinematic) {
    // Cinematic = slightly darker, higher contrast, warmer (slight saturation boost)
    if (mediaClips.length === 0) {
      warnings.push('Import a video clip first before applying a colour grade.');
    } else {
      for (const clip of mediaClips) {
        verbs.push({ verb: 'adjust', clipId: clip.id, brightness: -0.05, contrast: 1.25, saturation: 1.1 });
      }
      summaryParts.push('Cinematic colour grade');
    }
  } else if (wantsBrighter || wantsDarker || wantsContrast || wantsSaturation || wantsGrayscale) {
    if (mediaClips.length === 0) {
      warnings.push('Import a video clip first before adjusting brightness or contrast.');
    } else {
      const brightness = wantsBrighter ? 0.12 : wantsDarker ? -0.12 : 0;
      const contrast = wantsContrast ? 1.25 : 1;
      const saturation = wantsGrayscale ? 0 : wantsSaturation ? 1.2 : 1;
      const target =
        (ctx.selectedClipId ? mediaClips.find((c) => c.id === ctx.selectedClipId) : undefined) ??
        mediaClips[0];
      if (target) {
        verbs.push({ verb: 'adjust', clipId: target.id, brightness, contrast, saturation });
        summaryParts.push('Adjust colour');
      }
    }
  }

  // Speed: "speed up 1.5x" / "2x speed" / "slow motion 0.5x"
  const speedMatch = lower.match(
    /(?:speed(?:\s*up)?|slow(?:\s*down|\s*motion)?)\s*(?:to|by)?\s*(\d+(?:\.\d+)?)\s*x?\b|(\d+(?:\.\d+)?)\s*x\s*speed/,
  );
  if (speedMatch) {
    const raw = Number(speedMatch[1] ?? speedMatch[2]);
    if (raw >= 0.25 && raw <= 4) {
      const target =
        (ctx.selectedClipId ? mediaClips.find((c) => c.id === ctx.selectedClipId) : undefined) ??
        mediaClips[0];
      if (!target) {
        warnings.push('Import a video clip first before changing speed.');
      } else {
        verbs.push({ verb: 'set_speed', clipId: target.id, factor: raw });
        summaryParts.push(`Set playback speed to ${raw}x`);
      }
    }
  }

  // Volume / Mute: "mute" / "volume 50%" / "volume 0.5"
  const wantsMute = /\bmute\b|\bsilence\s+audio\b|\bno\s+sound\b/.test(lower);
  const volPercentMatch = lower.match(/\bvolume\s*(?:to|at)?\s*(\d+)\s*%/);
  const volGainMatch = lower.match(/\bvolume\s*(?:to|at)?\s*(\d+(?:\.\d+)?)\b/);
  if (wantsMute || volPercentMatch || volGainMatch) {
    const gain = wantsMute
      ? 0
      : volPercentMatch
        ? Math.min(2, Math.max(0, Number(volPercentMatch[1]) / 100))
        : Math.min(2, Math.max(0, Number(volGainMatch?.[1] ?? 1)));
    const target =
      (ctx.selectedClipId ? mediaClips.find((c) => c.id === ctx.selectedClipId) : undefined) ??
      mediaClips[0];
    if (!target) {
      warnings.push('Import a video clip first before adjusting volume.');
    } else {
      verbs.push({ verb: 'set_volume', clipId: target.id, gain });
      summaryParts.push(gain === 0 ? 'Mute clip audio' : `Set volume to ${Math.round(gain * 100)}%`);
    }
  }

  // Fade in / Fade out: "fade in 1s" / "fade out 2s"
  const fadeInMatch = lower.match(/\bfade\s*in(?:\s+(?:for|of))?(?:\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?)?/);
  const fadeOutMatch = lower.match(/\bfade\s*out(?:\s+(?:for|of))?(?:\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?)?/);
  if (fadeInMatch || fadeOutMatch) {
    const target =
      (ctx.selectedClipId ? mediaClips.find((c) => c.id === ctx.selectedClipId) : undefined) ??
      mediaClips[0];
    if (!target) {
      warnings.push('Import a video clip first before adding fades.');
    } else {
      if (fadeInMatch) {
        const dur = Math.min(10, Math.max(0.2, Number(fadeInMatch[1] ?? 1)));
        verbs.push({ verb: 'add_fade', clipId: target.id, kind: 'in', durationSec: dur });
        summaryParts.push(`Add ${dur}s fade-in`);
      }
      if (fadeOutMatch) {
        const dur = Math.min(10, Math.max(0.2, Number(fadeOutMatch[1] ?? 1)));
        verbs.push({ verb: 'add_fade', clipId: target.id, kind: 'out', durationSec: dur });
        summaryParts.push(`Add ${dur}s fade-out`);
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
    verbs.push({ verb: 'add_text', text: textMatch[1], startSec, durationSec });
    summaryParts.push(`Add text "${textMatch[1]}"`);
  }

  if (verbs.length === 0 && warnings.length === 0) {
    const totalDur = compositionDuration(ctx.composition).toFixed(1);
    warnings.push(
      `Could not plan that edit locally (timeline has ${mediaClips.length} clip(s), ${totalDur}s). ` +
      `Try: "remove silences", "convert to 9:16", "add a fade transition", "normalize audio", ` +
      `"trim first 5 seconds", "split at 30s", "make it brighter", or "cinematic colour grade".`,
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
