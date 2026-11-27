import { api } from '../api.js';

let currentTask = null;
let currentProject = null;
let audioEl = null;
let startTime = 0;
let collectionRecorder = null;
let collectionChunks = [];
let collectionAudioBlob = null;

export async function renderReview(projectId, project = null) {
  if (!project) {
    const data = await api.projects.get(projectId);
    project = data.project;
  }
  currentProject = project;

  const app = document.getElementById('root');
  app.innerHTML = `
    <div class="review-page">
      <div class="review-topbar">
        <a href="#/projects/${projectId}" class="btn btn-ghost btn-sm">← Dashboard</a>
        <span class="text-muted" id="review-status">Loading next task...</span>
        <div class="review-progress" id="review-progress"></div>
        <button class="btn btn-sm btn-ghost" id="btn-skip-task">Skip</button>
      </div>

      <div class="review-main">
        <div class="review-audio-section">
          <div id="audio-player">
            <p class="text-muted">Loading audio...</p>
          </div>
        </div>

        <div class="review-transcript-section">
          <div class="input-group">
            <label>Model Transcript</label>
            <div id="model-transcript" class="transcript-display"></div>
            <div id="asr-status" class="text-muted" style="margin-top:8px; min-height:18px;"></div>
          </div>

          <div class="input-group" style="flex:1">
            <label>Corrected Transcript</label>
            <textarea id="corrected-transcript" class="transcript-edit" placeholder="Type your corrected transcript here..." rows="5"></textarea>
          </div>

          <div class="input-group" id="labels-section">
            <label>Issue Types</label>
            <div id="label-buttons" class="label-grid"></div>
          </div>

          <div class="input-group">
            <label>Notes (optional)</label>
            <textarea id="review-notes" rows="2" placeholder="Any additional notes about this segment..."></textarea>
          </div>

          <div class="review-actions">
            <button class="btn btn-primary btn-lg" id="btn-submit">Submit Annotation</button>
            <button class="btn btn-ghost" id="btn-run-asr">Run ASR (Hugging Face)</button>
          </div>
        </div>
      </div>
    </div>
  `;

  loadTask(projectId, project);
}

export async function renderSpecificTask(projectId, taskId) {
  const data = await api.projects.get(projectId);
  const project = data.project;
  currentProject = project;
  const taskData = await api.tasks.get(taskId);
  currentTask = taskData.task;

  const app = document.getElementById('root');
  app.innerHTML = `
    <div class="review-page">
      <div class="review-topbar">
        <a href="#/projects/${projectId}" class="btn btn-ghost btn-sm">← Dashboard</a>
        <span class="text-muted" id="review-status">Task ${taskId.slice(0, 8)}</span>
        <div class="review-progress" id="review-progress"></div>
        <button class="btn btn-sm btn-ghost" id="btn-skip-task">Skip</button>
      </div>

      <div class="review-main">
        <div class="review-audio-section">
          <div id="audio-player">
            <p class="text-muted">Loading audio...</p>
          </div>
        </div>

        <div class="review-transcript-section">
          <div class="input-group">
            <label>Model Transcript</label>
            <div id="model-transcript" class="transcript-display"></div>
            <div id="asr-status" class="text-muted" style="margin-top:8px; min-height:18px;"></div>
          </div>

          <div class="input-group" style="flex:1">
            <label>Corrected Transcript</label>
            <textarea id="corrected-transcript" class="transcript-edit" placeholder="Type your corrected transcript here..." rows="5"></textarea>
          </div>

          <div class="input-group" id="labels-section">
            <label>Issue Types</label>
            <div id="label-buttons" class="label-grid"></div>
          </div>

          <div class="input-group">
            <label>Notes (optional)</label>
            <textarea id="review-notes" rows="2" placeholder="Any additional notes about this segment..."></textarea>
          </div>

          <div class="review-actions">
            <button class="btn btn-primary btn-lg" id="btn-submit">Submit Annotation</button>
            <button class="btn btn-ghost" id="btn-run-asr">Run ASR (Hugging Face)</button>
          </div>
        </div>
      </div>
    </div>
  `;

  populateTask(currentTask);
}

async function loadTask(projectId, project) {
  try {
    const data = await api.tasks.next(projectId);
    if (!data.task) {
      document.getElementById('audio-player').innerHTML = '<p class="empty-state">No pending tasks. All caught up!</p>';
      document.getElementById('review-status').textContent = 'No tasks available';
      return;
    }
    currentTask = data.task;
    populateTask(currentTask);
  } catch (err) {
    document.getElementById('review-status').textContent = `Error: ${err.message}`;
  }
}

function populateTask(task) {
  const segData = task.segment_data || {};
  const metadata = segData.metadata || {};
  const labels = (currentProject?.label_config?.labels) || [
    { value: 'phonetic_error', title: 'Phonetic error', color: '#e74c3c' },
    { value: 'lexical_substitution', title: 'Lexical substitution', color: '#f39c12' },
    { value: 'pidgin_loss', title: 'Pidgin loss', color: '#9b59b6' },
    { value: 'no_issues', title: 'No issues', color: '#2ecc71' },
  ];
  const isCollection = task.task_type === 'collection';

  document.getElementById('review-status').textContent =
    `Type: ${task.task_type} · Language: ${metadata.language || '—'} · Gender: ${metadata.gender || '—'} · Domain: ${metadata.domain || '—'}`;

  const transcript = segData.transcript || segData.prompt || '';
  document.getElementById('model-transcript').textContent = isCollection ? (segData.prompt || transcript || 'Record the prompt below.') : transcript;
  document.getElementById('corrected-transcript').value = '';
  document.getElementById('corrected-transcript').placeholder = isCollection ? 'Type the transcript you captured...' : 'Type your corrected transcript here...';

  const labelGrid = document.getElementById('label-buttons');
  labelGrid.innerHTML = '';
  for (const lbl of labels) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'label-btn';
    btn.dataset.value = lbl.value;
    btn.textContent = lbl.title || lbl.value;
    btn.addEventListener('click', () => btn.classList.toggle('active'));
    labelGrid.appendChild(btn);
  }

  const runAsrBtn = document.getElementById('btn-run-asr');
  if (runAsrBtn) {
    runAsrBtn.onclick = async () => {
      const asrStatus = document.getElementById('asr-status');
      const audioUrl = segData.audio_url || '';
      if (!audioUrl) {
        if (asrStatus) asrStatus.textContent = 'No audio URL available for ASR.';
        return;
      }
      if (asrStatus) asrStatus.textContent = 'Running ASR...';
      runAsrBtn.disabled = true;
      try {
        const result = await api.asr.transcribe({ audio_url: audioUrl, language: metadata.language || undefined });
        const text = result.full_transcript || (result.segments || []).map((s) => s.transcript).join(' ').trim();
        if (text) {
          document.getElementById('model-transcript').textContent = text;
          const correctedEl = document.getElementById('corrected-transcript');
          if (correctedEl && !correctedEl.value) correctedEl.value = text;
        }
        if (asrStatus) asrStatus.textContent = text ? 'ASR complete — review and correct the transcript.' : 'ASR returned no transcript.';
      } catch (err) {
        if (asrStatus) asrStatus.textContent = `ASR error: ${err.message}`;
      } finally {
        runAsrBtn.disabled = false;
      }
    };
  }

  const audioUrl = segData.audio_url || '';
  const playerContainer = document.getElementById('audio-player');
  playerContainer.innerHTML = '';

  if (isCollection) {
    const controls = document.createElement('div');
    controls.className = 'audio-meta';
    controls.style.display = 'flex';
    controls.style.flexDirection = 'column';
    controls.style.gap = '8px';
    controls.innerHTML = `
      <div class="text-muted">Collection prompt</div>
      <div>${escHtml(segData.prompt || 'No prompt')}</div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-primary" id="btn-record-audio">Record audio</button>
        <label class="btn btn-sm btn-ghost" style="display:inline-flex; align-items:center;">
          <input type="file" id="collection-file-input" accept="audio/*" style="display:none" />
          Upload audio
        </label>
      </div>
      <div id="recording-status" class="text-muted">No clip recorded yet.</div>
    `;
    playerContainer.appendChild(controls);

    const recordBtn = document.getElementById('btn-record-audio');
    const fileInput = document.getElementById('collection-file-input');
    recordBtn?.addEventListener('click', async () => {
      if (collectionRecorder && collectionRecorder.state === 'recording') {
        collectionRecorder.stop();
        recordBtn.textContent = 'Recording...';
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      collectionChunks = [];
      collectionAudioBlob = null;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
      collectionRecorder = new MediaRecorder(stream, { mimeType });
      collectionRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) collectionChunks.push(event.data);
      };
      collectionRecorder.onstop = () => {
        collectionAudioBlob = new Blob(collectionChunks, { type: mimeType });
        document.getElementById('recording-status').textContent = 'Clip ready to submit.';
        recordBtn.textContent = 'Record audio';
        stream.getTracks().forEach(track => track.stop());
      };
      collectionRecorder.start();
      recordBtn.textContent = 'Stop recording';
      document.getElementById('recording-status').textContent = 'Recording... Speak clearly and keep the prompt in mind.';
    });

    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        collectionAudioBlob = file;
        document.getElementById('recording-status').textContent = `Using uploaded file: ${file.name}`;
      }
    });
  }

  if (audioUrl) {
    audioEl = document.createElement('audio');
    audioEl.controls = true;
    audioEl.style.width = '100%';
    audioEl.src = audioUrl;
    playerContainer.appendChild(audioEl);

    const metaDiv = document.createElement('div');
    metaDiv.className = 'audio-meta';
    metaDiv.innerHTML = `
      <span>Duration: ${metadata.duration ? metadata.duration.toFixed(1) + 's' : '—'}</span>
      <span>SNR: ${metadata.snr || '—'}</span>
      <span>Speaker: ${metadata.speaker_id || '—'}</span>
    `;
    playerContainer.appendChild(metaDiv);
  } else if (!isCollection) {
    playerContainer.innerHTML = '<p class="text-muted">No audio URL available</p>';
  }

  startTime = Date.now();

  document.getElementById('btn-submit').onclick = () => submitAnnotation(task.id);
  document.getElementById('btn-skip-task').onclick = () => skipTask(task.id);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function submitAnnotation(taskId) {
  const corrected = document.getElementById('corrected-transcript').value.trim();
  if (!currentTask?.task_type || (currentTask.task_type !== 'collection' && !corrected)) {
    alert('Please enter a corrected transcript before submitting.');
    return;
  }

  const activeLabels = [...document.querySelectorAll('#label-buttons .label-btn.active')].map(b => b.dataset.value);
  const timeSpent = Date.now() - startTime;
  const btn = document.getElementById('btn-submit');
  btn.disabled = true;
  btn.textContent = 'Saving...';

  try {
    if (currentTask?.task_type === 'collection') {
      let audioData = null;
      if (collectionAudioBlob) {
        audioData = await blobToBase64(collectionAudioBlob);
      }
      await api.tasks.record(taskId, {
        transcript: corrected,
        notes: document.getElementById('review-notes').value.trim(),
        audio_data: audioData,
        audio_format: collectionAudioBlob?.type || 'audio/webm',
        time_spent_ms: timeSpent,
      });
    } else {
      await api.tasks.submit(taskId, {
        transcript_corrected: corrected,
        labels: activeLabels,
        notes: document.getElementById('review-notes').value.trim(),
        time_spent_ms: timeSpent,
      });
    }

    document.getElementById('review-status').textContent = '✓ Saved! Loading next task...';
    document.getElementById('btn-submit').textContent = currentTask?.task_type === 'collection' ? 'Submit Recording' : 'Submit Annotation';
    document.getElementById('btn-submit').disabled = false;

    const projectId = currentTask?.project_id;
    if (projectId) {
      loadTask(projectId, null);
    } else {
      window.location.hash = '#/label-studio';
    }
  } catch (err) {
    btn.disabled = false;
    btn.textContent = currentTask?.task_type === 'collection' ? 'Submit Recording' : 'Submit Annotation';
    document.getElementById('review-status').textContent = `Error: ${err.message}`;
  }
}

async function skipTask(taskId) {
  try {
    await api.tasks.skip(taskId);
    const projectId = currentTask?.project_id;
    if (projectId) {
      loadTask(projectId, null);
    }
  } catch (err) {
    document.getElementById('review-status').textContent = `Error: ${err.message}`;
  }
}

function escHtml(s) {
  if (!s) return '';
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}