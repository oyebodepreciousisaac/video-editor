import { describe, expect, it } from 'vitest';
import { planLocally } from '../src/planner/local-planner.js';
import type { PlannerContext } from '../src/planner/schema.js';
import { emptyComposition } from '../src/timeline/composition.js';

function makeContextWithClip(): PlannerContext {
  const comp = emptyComposition({ width: 1920, height: 1080, fps: 30 });
  comp.tracks.push({
    id: 'v1',
    kind: 'video',
    muted: false,
    transitions: [],
    clips: [
      {
        id: 'clip-1',
        kind: 'media',
        mediaId: 'm1',
        startSec: 0,
        sourceInSec: 0,
        sourceOutSec: 30,
      },
    ],
  });
  return {
    composition: comp,
    mediaNames: { m1: 'test-video.mp4' },
  };
}

describe('local prompt planner', () => {
  it('plans silence removal and 9:16 reframe from one compound prompt', () => {
    const plan = planLocally('remove silences and convert to 9:16 vertical', makeContextWithClip());
    expect(plan.source).toBe('local');
    expect(plan.verbs).toEqual([
      { verb: 'remove_silence', clipId: 'clip-1' },
      { verb: 'reframe', aspect: '9:16', fit: 'cover' },
    ]);
  });

  it('plans talking-head cleanup with silence removal', () => {
    const plan = planLocally('talking head cleanup', makeContextWithClip());
    expect(plan.verbs).toEqual([{ verb: 'remove_silence', clipId: 'clip-1' }]);
  });

  it('plans trim ranges and split timestamps', () => {
    const trimPlan = planLocally('trim from 2s to 15s', makeContextWithClip());
    expect(trimPlan.verbs).toEqual([
      { verb: 'trim', clipId: 'clip-1', sourceInSec: 2, sourceOutSec: 15 },
    ]);

    const splitPlan = planLocally('split at 10s', makeContextWithClip());
    expect(splitPlan.verbs).toEqual([{ verb: 'split', clipId: 'clip-1', atSec: 10 }]);
  });

  it('plans brightness and contrast adjustments', () => {
    const plan = planLocally('brighten and boost contrast', makeContextWithClip());
    expect(plan.verbs).toEqual([
      { verb: 'adjust', clipId: 'clip-1', brightness: 0.12, contrast: 1.25, saturation: 1 },
    ]);
  });

  it('plans speed, volume/mute, and fade in/out', () => {
    const speedPlan = planLocally('speed up 1.5x', makeContextWithClip());
    expect(speedPlan.verbs).toEqual([{ verb: 'set_speed', clipId: 'clip-1', factor: 1.5 }]);

    const mutePlan = planLocally('mute', makeContextWithClip());
    expect(mutePlan.verbs).toEqual([{ verb: 'set_volume', clipId: 'clip-1', gain: 0 }]);

    const fadePlan = planLocally('add fade in 1.5s and fade out 2s', makeContextWithClip());
    expect(fadePlan.verbs).toEqual([
      { verb: 'add_fade', clipId: 'clip-1', kind: 'in', durationSec: 1.5 },
      { verb: 'add_fade', clipId: 'clip-1', kind: 'out', durationSec: 2 },
    ]);
  });

  it('plans transitions between clips and default zoom animations', () => {
    const ctx = makeContextWithClip();
    ctx.composition.tracks[0]?.clips.push({
      id: 'clip-2',
      kind: 'media',
      mediaId: 'm1',
      startSec: 30,
      sourceInSec: 0,
      sourceOutSec: 20,
    });
    const transPlan = planLocally('add dissolve transition between clips', ctx);
    expect(transPlan.verbs).toEqual([
      { verb: 'transition', afterClipId: 'clip-1', kind: 'dissolve', durationSec: 0.5 },
    ]);

    const animPlan = planLocally('add push-in animation', makeContextWithClip());
    expect(animPlan.verbs).toEqual([
      { verb: 'apply_preset', preset: 'push-in', fromSec: 0, toSec: 4 },
    ]);
  });

  it('warns when Whisper-only features are requested without Whisper configured', () => {
    const plan = planLocally('add captions and remove retakes', makeContextWithClip());
    expect(plan.verbs).toHaveLength(0);
    expect(plan.warnings[0]).toContain('Whisper');
  });

  it('plans captions, retakes, and filler word cuts when Whisper is configured', () => {
    const ctx: PlannerContext = {
      ...makeContextWithClip(),
      whisperConfigured: true,
      transcriptSummary: {
        clipId: 'clip-1',
        transcriptId: 't-123',
        words: [
          { index: 0, text: 'Hello', startSec: 0.1, endSec: 0.4 },
          { index: 1, text: 'um', startSec: 0.5, endSec: 0.7 },
          { index: 2, text: 'world', startSec: 0.8, endSec: 1.2 },
        ],
      },
    };
    const capPlan = planLocally('add bold yellow captions', ctx);
    expect(capPlan.verbs).toEqual([{ verb: 'caption_speech', style: 'bold-yellow' }]);

    const retakePlan = planLocally('remove retakes', ctx);
    expect(retakePlan.verbs).toEqual([{ verb: 'remove_retakes', clipId: 'clip-1' }]);

    const fillerPlan = planLocally('cut um filler words', ctx);
    expect(fillerPlan.verbs).toEqual([
      {
        verb: 'cut_words',
        clipId: 'clip-1',
        fromIndex: 1,
        toIndex: 1,
        transcriptId: 't-123',
      },
    ]);
  });

  it('warns when editing an empty timeline', () => {
    const emptyCtx: PlannerContext = {
      composition: emptyComposition({ width: 1920, height: 1080, fps: 30 }),
      mediaNames: {},
    };
    const plan = planLocally('remove silence', emptyCtx);
    expect(plan.verbs).toHaveLength(0);
    expect(plan.warnings[0]).toContain('Import a video clip');
  });
});
