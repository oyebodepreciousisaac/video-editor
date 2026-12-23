import { type FormEvent, useEffect, useRef, useState } from 'react';

export interface PromptTurn {
  id: string;
  prompt: string;
  source: 'gemini' | 'local';
  summary: string;
  verbs: Array<{ verb: string } & Record<string, unknown>>;
  warnings: string[];
  applied: number;
  error?: string;
}

/** The five product stages, shown as a progress indicator. */
const STAGES = [
  { key: 'upload', label: 'Upload' },
  { key: 'describe', label: 'Describe' },
  { key: 'analyse', label: 'Analyse' },
  { key: 'plan', label: 'Plan & Edit' },
  { key: 'export', label: 'Export' },
] as const;
type Stage = (typeof STAGES)[number]['key'];

function deriveStage(hasMedia: boolean, turns: PromptTurn[], exported: boolean): Stage {
  if (exported) return 'export';
  if (turns.some((t) => t.applied > 0)) return 'plan';
  if (turns.length > 0) return 'analyse';
  if (hasMedia) return 'describe';
  return 'upload';
}

/** Suggested prompts grouped by what makes sense at each stage. */
const STAGE_PROMPTS: Record<string, { label: string; prompt: string }[]> = {
  describe: [
    { label: 'Remove silences', prompt: 'Remove silences from the video' },
    { label: 'Normalize audio', prompt: 'Normalize the audio loudness to -14 LUFS' },
    { label: 'Fade between clips', prompt: 'Add a fade transition between clips' },
    { label: '9:16 Vertical', prompt: 'Convert to 9:16 vertical' },
    { label: '1:1 Square', prompt: 'Convert to 1:1 square' },
    { label: '16:9 Landscape', prompt: 'Convert to 16:9 landscape' },
    { label: 'Brighten video', prompt: 'Make the video brighter' },
    { label: 'More contrast', prompt: 'Increase contrast and make it punchier' },
    { label: 'Cinematic colour', prompt: 'Make it look cinematic with warmer tones and more contrast' },
    { label: 'Fade in at start', prompt: 'Add a fade in from black at the start' },
  ],
  analyse: [
    { label: 'Remove silences', prompt: 'Remove silences from the video' },
    { label: 'Normalize audio', prompt: 'Normalize the audio loudness to -14 LUFS' },
    { label: 'Fade between clips', prompt: 'Add a fade transition between clips' },
    { label: '9:16 Vertical', prompt: 'Convert to 9:16 vertical' },
    { label: 'Brighten', prompt: 'Make the video brighter' },
    { label: 'More contrast', prompt: 'Increase contrast and make it punchier' },
  ],
  plan: [
    { label: 'Remove silences', prompt: 'Remove silences from the video' },
    { label: 'Normalize audio', prompt: 'Normalize the audio loudness to -14 LUFS' },
    { label: 'Fade between clips', prompt: 'Add a fade transition between clips' },
    { label: '9:16 Vertical', prompt: 'Convert to 9:16 vertical' },
    { label: '1:1 Square', prompt: 'Convert to 1:1 square' },
    { label: '16:9 Landscape', prompt: 'Convert to 16:9 landscape' },
    { label: 'Brighten', prompt: 'Make the video brighter' },
    { label: 'More contrast', prompt: 'Increase contrast and make it punchier' },
    { label: 'Cinematic colour', prompt: 'Make it look cinematic with warmer tones and more contrast' },
  ],
};

const STAGE_PLACEHOLDER: Record<string, string> = {
  upload: 'Upload a video first to start editing…',
  describe:
    'Describe what you want, e.g. "Remove pauses and make it 9:16"',
  analyse: 'Describe your next edit…',
  plan: 'Request more changes…',
  export: 'Request more changes or export again…',
};

const STAGE_HINT: Record<string, string> = {
  upload: '',
  describe:
    'Your video is ready. Describe the result you want — the AI will plan the edits.',
  analyse: 'Review the planner response below, or try another prompt.',
  plan: 'Edits applied. Click "▶ Quick preview" to watch, or Export MP4 when done.',
  export: 'Video exported. You can keep editing and export again.',
};

const WHISPER_QUICK_PROMPTS = [
  { label: 'Add captions', prompt: 'Add bold-yellow captions to the video' },
  { label: 'Remove retakes', prompt: 'Remove repeated retakes' },
];

export function PromptPanel({
  turns,
  busy,
  hasMedia,
  geminiConfigured,
  whisperConfigured,
  exported,
  previewRendering,
  onSubmitPrompt,
  onPreviewRender,
}: {
  turns: PromptTurn[];
  busy: boolean;
  hasMedia: boolean;
  geminiConfigured: boolean | null;
  whisperConfigured: boolean | null;
  exported: boolean;
  previewRendering: boolean;
  onSubmitPrompt: (prompt: string) => Promise<void>;
  onPreviewRender: () => Promise<void>;
}) {
  const [input, setInput] = useState('');
  const feedRef = useRef<HTMLDivElement>(null);
  const stage = deriveStage(hasMedia, turns, exported);
  const chips = STAGE_PROMPTS[stage] ?? [];

  // Auto-scroll feed to bottom when a new turn arrives.
  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [turns.length]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || busy || !hasMedia) return;
    setInput('');
    await onSubmitPrompt(trimmed);
  }

  const currentStageIndex = STAGES.findIndex((s) => s.key === stage);

  return (
    <section className="prompt-panel" aria-label="AI editor">
      {/* ── Stage progress bar ── */}
      <div className="stage-progress">
        {STAGES.map((s, i) => (
          <div
            key={s.key}
            className={`stage-step ${i < currentStageIndex ? 'done' : ''} ${i === currentStageIndex ? 'active' : ''}`}
          >
            <div className="stage-dot">
              {i < currentStageIndex ? (
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <polyline points="2,5 4,8 8,2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <span>{i + 1}</span>
              )}
            </div>
            <span className="stage-label">{s.label}</span>
          </div>
        ))}
      </div>

      {/* ── Header ── */}
      <div className="prompt-panel-header">
        <div className="prompt-header-row">
          <h2>Edit by prompt</h2>
          <div className="ai-status-group">
            {whisperConfigured ? (
              <span className="ai-status-pill is-gemini">Whisper</span>
            ) : null}
            {geminiConfigured !== null ? (
              <span className={`ai-status-pill ${geminiConfigured ? 'is-gemini' : ''}`}>
                {geminiConfigured ? '✦ Gemini AI' : 'Local planner'}
              </span>
            ) : null}
          </div>
        </div>
        {stage !== 'upload' && STAGE_HINT[stage] ? (
          <p className="prompt-subtitle">{STAGE_HINT[stage]}</p>
        ) : (
          <p className="prompt-subtitle">
            Describe the cut, framing, or cleanup you want. Every edit is non-destructive and undoable.
          </p>
        )}
      </div>

      {/* ── Conversation feed ── */}
      <div className="prompt-feed" ref={feedRef}>
        {turns.length === 0 ? (
          <div className="prompt-empty">
            {!hasMedia ? (
              <>
                <div className="prompt-stage-icon" aria-hidden="true">⬆</div>
                <strong>Step 1 — Upload your video</strong>
                <p>Drag a video onto the left pane, or click <em>+ Media</em> above, to get started.</p>
              </>
            ) : (
              <>
                <div className="prompt-stage-icon" aria-hidden="true">✏</div>
                <strong>Step 2 — Describe the result you want</strong>
                <p>Tell the AI what kind of video this should become. Be as specific or as brief as you like.</p>
                <ul className="prompt-examples">
                  <li>"Make this a professional YouTube video — remove pauses and improve sound"</li>
                  <li>"Remove silences and convert to 9:16 vertical"</li>
                  <li>"Talking-head cleanup"</li>
                  <li>"Trim from 2s to 18s"</li>
                </ul>
              </>
            )}
          </div>
        ) : (
          turns.map((turn) => (
            <article key={turn.id} className="prompt-turn">
              <div className="turn-user">{turn.prompt}</div>
              {turn.error ? (
                <div className="turn-error">
                  <span className="turn-error-icon" aria-hidden="true">⚠</span>
                  {turn.error}
                </div>
              ) : (
                <div className={`turn-result ${turn.applied === 0 && turn.warnings.length > 0 ? 'turn-result--warn' : ''}`}>
                  <div className="turn-result-head">
                    <span className="turn-summary">{turn.summary}</span>
                    <span className={`turn-badge ${turn.source === 'gemini' ? 'turn-badge--gemini' : ''}`}>
                      {turn.source === 'gemini' ? '✦ Gemini' : 'Local'}
                    </span>
                  </div>
                  {turn.verbs.length > 0 ? (
                    <div className="turn-verbs">
                      {Object.entries(
                        turn.verbs.reduce<Record<string, number>>((acc, v) => {
                          acc[v.verb] = (acc[v.verb] ?? 0) + 1;
                          return acc;
                        }, {}),
                      ).map(([verbName, count]) => (
                        <span key={`${turn.id}-v-${verbName}`} className="verb-pill">
                          {count > 1 ? `${verbName} ×${count}` : verbName}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {turn.warnings.length > 0 ? (
                    <div className="turn-warnings">
                      {turn.warnings.map((w, i) => (
                        <p key={`${turn.id}-w-${i}`}>
                          {/* Surface "no operations" in a helpful way */}
                          {w.startsWith('Could not match') ? (
                            <>
                              <strong>Tip:</strong> Try one of the quick actions below, or describe your edit more specifically — e.g. "remove silences", "convert to 9:16", "trim from 2s to 15s".
                            </>
                          ) : w}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  {turn.applied > 0 ? (
                    <div className="turn-applied">
                      <span>✓ {turn.applied} edit{turn.applied === 1 ? '' : 's'} applied</span>
                      <button
                        type="button"
                        className="btn-watch-preview"
                        disabled={previewRendering || busy}
                        onClick={() => void onPreviewRender()}
                      >
                        {previewRendering ? '⏳ Rendering…' : '▶ Watch preview'}
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </article>
          ))
        )}
        {busy ? (
          <div className="turn-thinking">
            <span className="thinking-dot" /><span className="thinking-dot" /><span className="thinking-dot" />
          </div>
        ) : null}
      </div>

      {/* ── Quick action chips ── */}
      {chips.length > 0 && !busy ? (
        <div className="quick-chips" aria-label="Quick actions">
          {chips.map((item) => (
            <button
              key={item.label}
              type="button"
              className="chip-btn"
              disabled={busy || !hasMedia}
              onClick={() => void onSubmitPrompt(item.prompt)}
            >
              {item.label}
            </button>
          ))}
          {whisperConfigured
            ? WHISPER_QUICK_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="chip-btn"
                  disabled={busy || !hasMedia}
                  onClick={() => void onSubmitPrompt(item.prompt)}
                >
                  {item.label}
                </button>
              ))
            : null}
        </div>
      ) : null}

      {/* ── Composer ── */}
      <form className="prompt-composer" onSubmit={(e) => void handleSubmit(e)}>
        <input
          type="text"
          className="prompt-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={STAGE_PLACEHOLDER[stage] ?? 'Describe your edit…'}
          disabled={busy || !hasMedia}
          aria-label="Describe your edit"
        />
        <button
          type="submit"
          className="btn-primary prompt-send"
          disabled={busy || !input.trim() || !hasMedia}
        >
          {busy ? '…' : 'Apply'}
        </button>
      </form>
    </section>
  );
}
