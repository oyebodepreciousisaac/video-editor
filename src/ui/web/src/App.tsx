import {
  type ChangeEvent,
  type DragEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { PromptPanel, type PromptTurn } from './components/PromptPanel.js';
import { Viewer } from './components/Viewer.js';
import { useSession } from './hooks/useSession.js';
import { useTimeline } from './hooks/useTimeline.js';
import { useTimelines } from './hooks/useTimelines.js';
import { mediaNames } from './lib/composition.js';
import { MAIN_TIMELINE, withTimeline } from './lib/timelines.js';
import { applyTimelineVerbs } from './lib/verbs.js';

function fileLabel(pathOrName: string): string {
  const parts = pathOrName.split(/[/\\]/);
  return parts[parts.length - 1] || pathOrName;
}

function isImageName(name: string): boolean {
  return /\.(jpe?g|png|webp|gif|bmp)$/i.test(name);
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

function aspectLabel(width: number, height: number): string {
  if (width === height) return '1:1';
  if (Math.abs(width / height - 9 / 16) < 0.05) return '9:16';
  if (Math.abs(width / height - 16 / 9) < 0.05) return '16:9';
  if (Math.abs(width / height - 4 / 5) < 0.05) return '4:5';
  return `${width}×${height}`;
}

export function App() {
  const { session, refresh: refreshSession } = useSession();
  const { timelines, current: timeline, select: selectTimeline } = useTimelines();
  const { composition, refresh: refreshTimeline } = useTimeline(timeline);

  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [turns, setTurns] = useState<PromptTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportedOpId, setExportedOpId] = useState<string | null>(null);
  const [previewRendering, setPreviewRendering] = useState(false);
  const [previewOpId, setPreviewOpId] = useState<string | null>(null);
  const [stageMode, setStageMode] = useState<'play' | 'preview' | 'preview-video' | 'rendered'>('play');
  const [videoError, setVideoError] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [geminiConfigured, setGeminiConfigured] = useState<boolean | null>(null);
  const [whisperConfigured, setWhisperConfigured] = useState<boolean | null>(null);
  const [historyState, setHistoryState] = useState<{ canUndo: boolean; canRedo: boolean }>({
    canUndo: false,
    canRedo: false,
  });
  const [showAllClips, setShowAllClips] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevClipIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    fetch('/api/prompt/status')
      .then((r) =>
        r.ok
          ? (r.json() as Promise<{ geminiConfigured?: boolean; whisperConfigured?: boolean }>)
          : null,
      )
      .then((data) => {
        if (data && typeof data.geminiConfigured === 'boolean') {
          setGeminiConfigured(data.geminiConfigured);
        }
        if (data && typeof data.whisperConfigured === 'boolean') {
          setWhisperConfigured(data.whisperConfigured);
        }
      })
      .catch(() => {
        // Ignore status check failures on offline/static views.
      });
  }, []);

  const names = useMemo(() => mediaNames(session.entries), [session.entries]);

  useEffect(() => {
    fetch(withTimeline('/api/timeline/history', timeline))
      .then((r) => (r.ok ? (r.json() as Promise<{ canUndo: boolean; canRedo: boolean }>) : null))
      .then((data) => {
        if (data) setHistoryState(data);
      })
      .catch(() => {
        // Ignore history poll failures.
      });
  }, [timeline, composition.rev]);

  const mediaClips = useMemo(
    () => composition.tracks.flatMap((t) => t.clips.filter((c) => c.kind === 'media')),
    [composition],
  );

  // Keep selectedClipId valid and auto-select newly added clips.
  useEffect(() => {
    const currentIds = new Set(mediaClips.map((c) => c.id));
    const newlyAdded = mediaClips.find((c) => !prevClipIdsRef.current.has(c.id));
    prevClipIdsRef.current = currentIds;

    if (newlyAdded) {
      setSelectedClipId(newlyAdded.id);
      setPlayheadSec(newlyAdded.startSec);
      setVideoError(null);
      return;
    }
    if (selectedClipId && currentIds.has(selectedClipId)) {
      return;
    }
    setSelectedClipId(mediaClips[0]?.id ?? null);
  }, [mediaClips, selectedClipId]);

  const activeClip = useMemo(
    () => mediaClips.find((c) => c.id === selectedClipId) ?? mediaClips[0] ?? null,
    [mediaClips, selectedClipId],
  );

  const activeClipLabel = activeClip
    ? fileLabel(names.get(activeClip.mediaId) ?? activeClip.id)
    : '';
  const activeClipIsImage = activeClip ? isImageName(activeClipLabel) : false;

  const totalDuration = useMemo(() => {
    let max = 0;
    for (const track of composition.tracks) {
      for (const clip of track.clips) {
        const dur =
          clip.kind === 'media'
            ? clip.sourceOutSec - clip.sourceInSec
            : clip.durationSec;
        max = Math.max(max, clip.startSec + dur);
      }
    }
    return max;
  }, [composition]);

  useEffect(() => {
    if (!previewPlaying || stageMode !== 'preview' || totalDuration <= 0) {
      return;
    }
    const timer = setInterval(() => {
      setPlayheadSec((prev) => {
        const next = prev + 0.5;
        if (next >= totalDuration) {
          setPreviewPlaying(false);
          return 0;
        }
        return next;
      });
    }, 500);
    return () => clearInterval(timer);
  }, [previewPlaying, stageMode, totalDuration]);

  async function uploadAndAddFiles(files: FileList | File[]): Promise<void> {
    const list = Array.from(files);
    if (list.length === 0) return;
    setUploading(true);
    setBannerError(null);
    setVideoError(null);
    try {
      const form = new FormData();
      for (const file of list) {
        form.append('files', file);
      }
      const res = await fetch('/api/import', { method: 'POST', body: form });
      const json = (await res.json()) as {
        imported?: Array<{ path: string; originalName: string }>;
        error?: string;
      };
      if (!res.ok || !json.imported) {
        throw new Error(json.error ?? `Import failed (HTTP ${res.status})`);
      }

      const addVerbs = json.imported.map((item) => ({
        verb: 'add_media' as const,
        path: item.path,
      }));
      if (addVerbs.length > 0) {
        await applyTimelineVerbs(addVerbs, timeline);
      }
      await Promise.all([refreshTimeline(), refreshSession()]);
      setStageMode('play');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  }

  async function handleRemoveClip(clipId: string): Promise<void> {
    setBusy(true);
    setBannerError(null);
    try {
      await applyTimelineVerbs([{ verb: 'remove', clipId }], timeline);
      await Promise.all([refreshTimeline(), refreshSession()]);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleClearTimeline(): Promise<void> {
    if (mediaClips.length === 0) return;
    if (!window.confirm(`Clear all ${mediaClips.length} clip(s) from the timeline? (You can Undo this.)`)) {
      return;
    }
    setBusy(true);
    setBannerError(null);
    try {
      await applyTimelineVerbs(
        mediaClips.map((clip) => ({ verb: 'remove' as const, clipId: clip.id })),
        timeline,
      );
      setExportedOpId(null);
      setPlayheadSec(0);
      await Promise.all([refreshTimeline(), refreshSession()]);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePromptSubmit(prompt: string): Promise<void> {
    setBusy(true);
    setBannerError(null);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    try {
      const res = await fetch(withTimeline('/api/prompt', timeline), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          timeline,
          selectedClipId: activeClip?.id,
          apply: true,
        }),
      });
      const json = (await res.json()) as {
        source?: 'gemini' | 'local';
        summary?: string;
        verbs?: Array<{ verb: string } & Record<string, unknown>>;
        warnings?: string[];
        applied?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      setTurns((prev) => [
        ...prev,
        {
          id,
          prompt,
          source: json.source ?? 'local',
          summary: json.summary ?? 'Done',
          verbs: json.verbs ?? [],
          warnings: json.warnings ?? [],
          applied: json.applied ?? 0,
        },
      ]);
      await Promise.all([refreshTimeline(), refreshSession()]);
      setExportedOpId(null);
      setPreviewOpId(null); // new edits invalidate the old preview
      setStageMode('preview');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTurns((prev) => [
        ...prev,
        {
          id,
          prompt,
          source: 'local',
          summary: 'Failed',
          verbs: [],
          warnings: [],
          applied: 0,
          error: msg,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function handleHistory(direction: 'undo' | 'redo'): Promise<void> {
    setBannerError(null);
    try {
      const res = await fetch(withTimeline(`/api/timeline/${direction}`, timeline), {
        method: 'POST',
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      await Promise.all([refreshTimeline(), refreshSession()]);
      setStageMode('preview');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handlePreviewRender(): Promise<void> {
    setPreviewRendering(true);
    setBannerError(null);
    try {
      const res = await fetch(withTimeline('/api/timeline/preview-render', timeline), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const json = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !json.id) {
        throw new Error(json.error ?? `Preview render failed (HTTP ${res.status})`);
      }
      setPreviewOpId(json.id);
      setStageMode('preview-video');
      await refreshSession();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewRendering(false);
    }
  }

  async function handleExport(): Promise<void> {
    setExporting(true);
    setBannerError(null);
    try {
      const res = await fetch(withTimeline('/api/timeline/export', timeline), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const json = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !json.id) {
        throw new Error(json.error ?? `Export failed (HTTP ${res.status})`);
      }
      setExportedOpId(json.id);
      setStageMode('rendered');
      await refreshSession();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length > 0) {
      void uploadAndAddFiles(e.dataTransfer.files);
    }
  }

  function onFileChange(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) {
      void uploadAndAddFiles(e.target.files);
      e.target.value = '';
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <h1>ClipStudio</h1>
          <span className="meta-pill">
            {aspectLabel(composition.width, composition.height)} · {formatSec(totalDuration)}
          </span>
        </div>

        <div className="topbar-actions">
          {timelines.length > 1 ? (
            <select
              className="timeline-select"
              value={timeline}
              onChange={(e) => selectTimeline(e.target.value || MAIN_TIMELINE)}
              aria-label="Active timeline"
            >
              {timelines.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id}
                </option>
              ))}
            </select>
          ) : null}

          <button
            type="button"
            className="btn-ghost"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? 'Uploading…' : '+ Media'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void handleHistory('undo')}
            disabled={busy || !historyState.canUndo}
          >
            Undo
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void handleHistory('redo')}
            disabled={busy || !historyState.canRedo}
          >
            Redo
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void handleClearTimeline()}
            disabled={busy || mediaClips.length === 0}
          >
            Clear
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleExport()}
            disabled={exporting || mediaClips.length === 0}
          >
            {exporting ? 'Exporting…' : 'Export MP4'}
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="video/*,audio/*,image/*"
          multiple
          hidden
          onChange={onFileChange}
        />
      </header>

      {bannerError ? (
        <div className="error-banner" role="alert">
          <span>{bannerError}</span>
          <button type="button" className="btn-ghost" onClick={() => setBannerError(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      <main className="workspace">
        <section
          className={`stage-pane ${dragging ? 'is-dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          {mediaClips.length === 0 ? (
            <div className="upload-hero">
              <div className="upload-icon" aria-hidden="true">
                ▶
              </div>
              <h2>Drop a video to begin</h2>
              <p>
                Upload an MP4 or MOV from your device, then describe edits in plain English.
              </p>
              <button
                type="button"
                className="btn-primary"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
              >
                {uploading ? 'Importing…' : 'Choose video file'}
              </button>
            </div>
          ) : (
            <>
              <div className="stage-toolbar">
                <div className="mode-tabs">
                  <button
                    type="button"
                    className={`mode-tab ${stageMode === 'play' ? 'active' : ''}`}
                    onClick={() => {
                      setVideoError(null);
                      setStageMode('play');
                    }}
                  >
                    Play source
                  </button>
                  <button
                    type="button"
                    className={`mode-tab ${stageMode === 'preview' ? 'active' : ''}`}
                    onClick={() => setStageMode('preview')}
                    title="Scrub through frames of the edited timeline"
                  >
                    Frame scrub
                  </button>
                  {previewOpId ? (
                    <button
                      type="button"
                      className={`mode-tab mode-tab--preview ${stageMode === 'preview-video' ? 'active' : ''}`}
                      onClick={() => setStageMode('preview-video')}
                    >
                      ▶ Watch edit
                    </button>
                  ) : null}
                  {exportedOpId ? (
                    <button
                      type="button"
                      className={`mode-tab ${stageMode === 'rendered' ? 'active' : ''}`}
                      onClick={() => setStageMode('rendered')}
                    >
                      Final MP4
                    </button>
                  ) : null}
                </div>
                <div className="toolbar-right">
                  {!previewOpId && mediaClips.length > 0 ? (
                    <button
                      type="button"
                      className="btn-preview-render"
                      onClick={() => void handlePreviewRender()}
                      disabled={previewRendering || busy}
                      title="Render a fast low-quality preview you can watch"
                    >
                      {previewRendering ? '⏳ Rendering…' : '▶ Quick preview'}
                    </button>
                  ) : null}
                  {exportedOpId ? (
                    <a
                      className="download-link"
                      href={`/api/output/${encodeURIComponent(exportedOpId)}`}
                      download
                    >
                      Download MP4
                    </a>
                  ) : null}
                </div>
              </div>

              <div className="stage-frame">
                {stageMode === 'rendered' && exportedOpId ? (
                  <video
                    key={exportedOpId}
                    className="rendered-video"
                    src={`/api/output/${encodeURIComponent(exportedOpId)}`}
                    controls
                    playsInline
                  />
                ) : stageMode === 'preview-video' && previewOpId ? (
                  <video
                    key={previewOpId}
                    className="rendered-video"
                    src={`/api/output/${encodeURIComponent(previewOpId)}`}
                    controls
                    playsInline
                    autoPlay
                  />
                ) : stageMode === 'play' && activeClip ? (
                  activeClipIsImage ? (
                    <img
                      key={activeClip.mediaId}
                      className="rendered-video"
                      src={`/api/media/${encodeURIComponent(activeClip.mediaId)}`}
                      alt={activeClipLabel}
                    />
                  ) : videoError ? (
                    <div className="viewer-msg">{videoError}</div>
                  ) : (
                    <video
                      key={activeClip.mediaId}
                      className="rendered-video"
                      src={`/api/media/${encodeURIComponent(activeClip.mediaId)}`}
                      controls
                      playsInline
                      onError={() =>
                        setVideoError(
                          'Could not play this video directly. Try "Edit preview" or restart the server (`pnpm start ui`).',
                        )
                      }
                    />
                  )
                ) : (
                  <Viewer
                    key={timeline}
                    timeline={timeline}
                    atSec={playheadSec}
                    rev={composition.rev}
                  />
                )}
              </div>

              {stageMode === 'preview' ? (
                <div className="scrubber-bar">
                  <button
                    type="button"
                    className="btn-ghost preview-play-btn"
                    onClick={() => setPreviewPlaying((p) => !p)}
                    aria-label={previewPlaying ? 'Pause preview' : 'Play preview'}
                  >
                    {previewPlaying ? '❚❚' : '▶'}
                  </button>
                  <span className="scrubber-time">{formatSec(playheadSec)}</span>
                  <input
                    type="range"
                    className="scrubber-range"
                    min={0}
                    max={Math.max(0.1, totalDuration)}
                    step={0.1}
                    value={Math.min(playheadSec, totalDuration)}
                    onChange={(e) => {
                      setPreviewPlaying(false);
                      setPlayheadSec(Number(e.target.value));
                    }}
                    aria-label="Timeline playhead"
                  />
                  <span className="scrubber-time">{formatSec(totalDuration)}</span>
                </div>
              ) : null}

              {previewRendering ? (
                <div className="export-status-note preview-render-note">
                  ⏳ Rendering a quick preview of {formatSec(totalDuration)} — this takes a minute, then you can watch it…
                </div>
              ) : null}

              {exporting ? (
                <div className="export-status-note">
                  Rendering {formatSec(totalDuration)} ({mediaClips.length} segment
                  {mediaClips.length === 1 ? '' : 's'}) locally with FFmpeg — long videos can take
                  several minutes.
                </div>
              ) : null}

              <div className="clip-strip-wrap">
                {mediaClips.length > 8 ? (
                  <div className="clip-summary-bar">
                    <span>
                      {mediaClips.length} clips on timeline
                      <span className="clip-summary-hint"> — silence removal splits the video into many short pieces</span>
                      {' '}({formatSec(totalDuration)})
                    </span>
                    <button
                      type="button"
                      className="btn-ghost clip-toggle-btn"
                      onClick={() => setShowAllClips((v) => !v)}
                    >
                      {showAllClips ? 'Hide clips' : 'Show clips'}
                    </button>
                  </div>
                ) : null}

                {mediaClips.length <= 8 || showAllClips ? (
                  <div className="clip-strip" aria-label="Timeline clips">
                    {mediaClips.map((clip, index) => {
                      const isActive = activeClip?.id === clip.id;
                      return (
                        <div key={clip.id} className={`clip-pill ${isActive ? 'active' : ''}`}>
                          <button
                            type="button"
                            className="clip-select-btn"
                            onClick={() => {
                              setSelectedClipId(clip.id);
                              setPlayheadSec(clip.startSec);
                              setVideoError(null);
                            }}
                          >
                            <span className="clip-index">{index + 1}</span>
                            <span className="clip-name">
                              {fileLabel(names.get(clip.mediaId) ?? clip.id)}
                            </span>
                            <span className="clip-dur">
                              {(clip.sourceOutSec - clip.sourceInSec).toFixed(1)}s
                            </span>
                          </button>
                          <button
                            type="button"
                            className="clip-remove-btn"
                            title="Remove clip from timeline"
                            aria-label={`Remove ${fileLabel(names.get(clip.mediaId) ?? clip.id)}`}
                            disabled={busy}
                            onClick={() => void handleRemoveClip(clip.id)}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </>
          )}
        </section>

        <PromptPanel
          turns={turns}
          busy={busy}
          hasMedia={mediaClips.length > 0}
          geminiConfigured={geminiConfigured}
          whisperConfigured={whisperConfigured}
          exported={exportedOpId !== null}
          previewRendering={previewRendering}
          onSubmitPrompt={handlePromptSubmit}
          onPreviewRender={handlePreviewRender}
        />
      </main>
    </div>
  );
}
