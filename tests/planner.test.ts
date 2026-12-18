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

  it('plans talking-head cleanup with silence removal and -14 LUFS loudness', () => {
    const plan = planLocally('talking head cleanup', makeContextWithClip());
    expect(plan.verbs).toEqual([
      { verb: 'remove_silence', clipId: 'clip-1' },
      { verb: 'set_loudness', targetLufs: -14 },
    ]);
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
      { verb: 'adjust', clipId: 'clip-1', brightness: 0.12, contrast: 1.2, saturation: 1 },
    ]);
  });

  it('warns when Whisper-only features are requested', () => {
    const plan = planLocally('add captions and remove retakes', makeContextWithClip());
    expect(plan.verbs).toHaveLength(0);
    expect(plan.warnings[0]).toContain('Whisper');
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
