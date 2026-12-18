import { type FormEvent, useState } from 'react';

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

const QUICK_PROMPTS = [
  { label: 'Remove silences', prompt: 'Remove silences from the video' },
  { label: '9:16 Vertical', prompt: 'Convert to 9:16 vertical' },
  { label: '1:1 Square', prompt: 'Convert to 1:1 square' },
  { label: '16:9 Landscape', prompt: 'Convert to 16:9 landscape' },
  { label: 'Talking-head cleanup', prompt: 'Talking-head cleanup' },
];

export function PromptPanel({
  turns,
  busy,
  hasMedia,
  geminiConfigured,
  onSubmitPrompt,
}: {
  turns: PromptTurn[];
  busy: boolean;
  hasMedia: boolean;
  geminiConfigured: boolean | null;
  onSubmitPrompt: (prompt: string) => Promise<void>;
}) {
  const [input, setInput] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || busy) return;
    setInput('');
    await onSubmitPrompt(trimmed);
  }

  return (
    <section className="prompt-panel" aria-label="Prompt editor">
      <div className="prompt-panel-header">
        <div className="prompt-header-row">
          <h2>Edit by prompt</h2>
          {geminiConfigured !== null ? (
            <span className={`ai-status-pill ${geminiConfigured ? 'is-gemini' : ''}`}>
              {geminiConfigured ? 'Gemini AI' : 'Local planner'}
            </span>
          ) : null}
        </div>
        <p className="prompt-subtitle">
          Describe the cut, framing, or cleanup you want. Every edit is non-destructive and undoable.
        </p>
      </div>

      <div className="prompt-feed">
        {turns.length === 0 ? (
          <div className="prompt-empty">
            <div className="prompt-empty-badge">Ready</div>
            <p>
              {hasMedia
                ? 'Your video is on the timeline. Try a prompt below or type your own edit.'
                : 'Upload a video on the left, then describe how you want it edited.'}
            </p>
            <ul className="prompt-examples">
              <li>“Remove silences and convert to 9:16”</li>
              <li>“Trim from 2s to 18s”</li>
              <li>“Talking-head cleanup”</li>
              <li>“Split at 10s”</li>
            </ul>
          </div>
        ) : (
          turns.map((turn) => (
            <article key={turn.id} className="prompt-turn">
              <div className="turn-user">{turn.prompt}</div>
              {turn.error ? (
                <div className="turn-error">{turn.error}</div>
              ) : (
                <div className="turn-result">
                  <div className="turn-result-head">
                    <span className="turn-summary">{turn.summary}</span>
                    <span className="turn-badge">
                      {turn.source === 'gemini' ? 'Gemini' : 'Local'}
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
                        <p key={`${turn.id}-w-${i}`}>{w}</p>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </article>
          ))
        )}
      </div>

      <div className="quick-chips" aria-label="Quick actions">
        {QUICK_PROMPTS.map((item) => (
          <button
            key={item.label}
            type="button"
            className="chip-btn"
            disabled={busy}
            onClick={() => void onSubmitPrompt(item.prompt)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <form className="prompt-composer" onSubmit={(e) => void handleSubmit(e)}>
        <input
          type="text"
          className="prompt-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            hasMedia
              ? 'e.g. Remove silences and make it 9:16…'
              : 'Upload a video first, or type a prompt…'
          }
          disabled={busy}
        />
        <button type="submit" className="btn-primary prompt-send" disabled={busy || !input.trim()}>
          {busy ? 'Applying…' : 'Apply'}
        </button>
      </form>
    </section>
  );
}
