import {useEffect, useMemo, useState} from 'react';
import {AudioLines, CircleHelp, FileImage, Plus, Search, Settings2, Sparkles, X} from 'lucide-react';
import {emptySongProfile} from '../shared/domain';
import type {RecognitionReview, SongProfile, SongTask, WorkspaceState} from '../shared/domain';

/** 应用根界面：加载本地工作区并管理歌曲任务列表与全局设置。 */
export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [query, setQuery] = useState('');
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploadingTaskId, setUploadingTaskId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = window.songApp.onWorkspaceChanged((state) => setWorkspace(state));
    void window.songApp.loadWorkspace().then((state) => {
      setWorkspace((current) => !current || Date.parse(state.updatedAt) >= Date.parse(current.updatedAt) ? state : current);
    }).catch((e: unknown) => {
      setError(e instanceof Error ? e.message : '读取工作区失败');
    });
    return unsubscribe;
  }, []);

  const tasks = useMemo(() => {
    const all = workspace?.tasks ?? [];
    const normalized = query.trim().toLocaleLowerCase();
    return normalized ? all.filter((task) => `${task.profile?.songTitle.value ?? ''} ${task.title}`.toLocaleLowerCase().includes(normalized)) : all;
  }, [workspace, query]);

  const selectedTask = workspace?.tasks.find((task) => task.id === workspace.selectedTaskId) ?? null;

  /** 创建新歌曲任务并关闭创建对话框。 */
  async function createTask() {
    setBusy(true);
    setError(null);
    try {
      await window.songApp.createSongTask(newTitle);
      setNewTitle('');
      setNewTaskOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建歌曲任务失败');
    } finally {
      setBusy(false);
    }
  }

  /** 执行工作区修改并统一更新界面或显示错误。 */
  async function updateWorkspace(action: () => Promise<WorkspaceState>, fallback: string) {
    try {
      setWorkspace(await action());
    } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
    }
  }

  /** 导入指定歌曲的简谱图片并汇报未通过校验的文件。 */
  async function uploadScoreImages(taskId: string) {
    setUploadingTaskId(taskId);
    setError(null);
    try {
      const result = await window.songApp.importScoreImages(taskId);
      setWorkspace(result.state);
      if (result.rejected.length) {
        setError(result.rejected.map((file) => `${file.name}：${file.reason}`).join('；'));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '简谱图片导入失败');
    } finally {
      setUploadingTaskId(null);
    }
  }

  /** 通过系统输入框修改歌曲任务名称。 */
  function renameTask(task: SongTask) {
    const value = window.prompt('修改歌曲名称', task.title);
    if (value !== null) void updateWorkspace(() => window.songApp.renameSongTask(task.id, value), '重命名失败');
  }

  /** 确认删除歌曲任务，并让用户选择是否清理关联媒体。 */
  function deleteTask(task: SongTask) {
    if (task.status === 'recognizing' || task.status === 'rendering') {
      setError('识谱或视频生成完成后才能删除此歌曲任务');
      return;
    }
    if (!window.confirm('删除“' + task.title + '”歌曲任务？')) return;
    const deleteMedia = window.confirm('是否同时永久删除关联的简谱图片和已导出视频？确定=一并删除；取消=保留媒体文件。');
    void updateWorkspace(() => window.songApp.deleteSongTask(task.id, deleteMedia), '删除失败');
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><AudioLines size={19} /></div>
          <div><div className="brand-name">Loop Studio</div><div className="brand-subtitle">歌曲背景循环视频生成器</div></div>
        </div>
        <div className="workspace-switch">
          <div className="workspace-icon"><Sparkles size={15} /></div>
          <div className="workspace-copy"><strong>我的工作区</strong><span>本地项目</span></div>
          <span className="muted">⌄</span>
        </div>
        <div className="list-heading"><span>歌曲任务</span><span className="count">{workspace?.tasks.length ?? 0}</span></div>
        <label className="search-box"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索歌曲" /><kbd>⌘ K</kbd></label>
        <div className="task-list">
          {tasks.map((task) => (
            <button
              className={'task-item' + (task.id === workspace?.selectedTaskId ? ' active' : '')}
              key={task.id}
              onClick={() => void updateWorkspace(() => window.songApp.selectSongTask(task.id), '打开歌曲任务失败')}
              onContextMenu={(event) => {event.preventDefault(); renameTask(task);}}
            >
              <span className="task-dot" />
              <span className="task-item-copy"><strong>{task.profile?.songTitle.value || task.title}</strong><small>{task.scoreAssets.length ? `${task.scoreAssets.length} 张简谱` : '尚未上传简谱'}{task.styleOptions.length ? ` · ${task.styleOptions.filter((style) => !style.stale).length} 种风格` : ''}{task.renderJobs.length ? ` · ${task.renderJobs.filter((job) => job.status === 'completed').length}/${task.renderJobs.length} 个视频` : ''}</small></span>
              <span className="task-action" title="删除任务" onClick={(event) => {event.stopPropagation(); deleteTask(task);}}>×</span>
            </button>
          ))}
          {(workspace?.tasks.length ?? 0) === 0 && <div className="sidebar-empty">这里会显示每首歌的独立任务</div>}
        </div>
        <div className="sidebar-bottom">
          <button className="nav-button" onClick={() => setSettingsOpen(true)}><Settings2 size={16} />模型与渲染设置</button>
          <button className="nav-button"><CircleHelp size={16} />帮助与反馈</button>
          <div className="user-chip"><div className="avatar">L</div><div><strong>本地用户</strong><small>数据保存在此设备</small></div></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs"><span>工作区</span><span className="crumb-sep">/</span><strong>{selectedTask?.title ?? '歌曲任务'}</strong></div>
          <div className="topbar-actions"><span className="local-badge"><span />本地工作区</span><button className="icon-button" title="设置" onClick={() => setSettingsOpen(true)}><Settings2 size={17} /></button></div>
        </header>
        {error && <div className="toast-error"><span>{error}</span><button onClick={() => setError(null)}><X size={15} /></button></div>}

        {!selectedTask ? (
          <section className="welcome">
            <div className="welcome-kicker"><span className="sparkle-dot" />为每首歌，生成独属于它的背景</div>
            <h1>让简谱，变成一段<br /><span>循环播放的画面。</span></h1>
            <p>从歌曲任务开始。上传简谱，校对歌曲信息，选择视频风格，再导出 MP4。</p>
            <button className="primary-button large" onClick={() => setNewTaskOpen(true)}><Plus size={18} />新建歌曲任务</button>
            <div className="welcome-features">
              <div><span className="feature-icon"><FileImage size={17} /></span><strong>简谱识读</strong><small>字段可校对，来源清晰</small></div>
              <div><span className="feature-icon"><Sparkles size={17} /></span><strong>多种风格</strong><small>每首歌独立推荐与调整</small></div>
              <div><span className="feature-icon"><AudioLines size={17} /></span><strong>批量出片</strong><small>单个或一次生成全部</small></div>
            </div>
          </section>
        ) : <SongTaskPanel task={selectedTask} uploading={uploadingTaskId === selectedTask.id} onUpload={() => void uploadScoreImages(selectedTask.id)} onState={setWorkspace} onError={setError} onOpenSettings={() => setSettingsOpen(true)} />}

        {newTaskOpen && (
          <div className="modal-backdrop" onMouseDown={(event) => {if (event.target === event.currentTarget) setNewTaskOpen(false);}}>
            <form className="modal" onSubmit={(event) => {event.preventDefault(); void createTask();}}>
              <div className="modal-header"><div><span className="modal-kicker">新建项目</span><h2>新建歌曲任务</h2></div><button type="button" className="icon-button" onClick={() => setNewTaskOpen(false)}><X size={17} /></button></div>
              <label className="field-label" htmlFor="song-title">歌曲名称 <span>可稍后从简谱识读</span></label>
              <input id="song-title" className="text-input" autoFocus maxLength={120} value={newTitle} onChange={(event) => setNewTitle(event.target.value)} placeholder="例如：月光下的歌" />
              <div className="modal-footer"><button type="button" className="secondary-button" onClick={() => setNewTaskOpen(false)}>取消</button><button className="primary-button" disabled={busy}>{busy ? '创建中…' : '创建任务'}<span>→</span></button></div>
            </form>
          </div>
        )}
      </main>
      {settingsOpen && <VisionSettingsDialog onClose={() => setSettingsOpen(false)} onError={setError} />}
    </div>
  );
}

/** 展示单首歌的图片、资料校对、风格选择和视频生成结果。 */
function SongTaskPanel({task, uploading, onUpload, onState, onError, onOpenSettings}: {
  task: SongTask;
  uploading: boolean;
  onUpload: () => void;
  onState: (state: WorkspaceState) => void;
  onError: (message: string | null) => void;
  onOpenSettings: () => void;
}) {
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [profileDraft, setProfileDraft] = useState<SongProfile>(() => task.profile ?? emptySongProfile());
  const [showProfileEditor, setShowProfileEditor] = useState(Boolean(task.profile));
  const [review, setReview] = useState<RecognitionReview | null>(null);
  const [recognitionBusy, setRecognitionBusy] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [intensityDrafts, setIntensityDrafts] = useState<Record<string, number>>({});

  const profileFingerprint = JSON.stringify(task.profile);
  const scoreAssetFingerprint = task.scoreAssets.map((asset) => asset.id).join('|');

  useEffect(() => {setProfileDraft(task.profile ?? emptySongProfile()); setShowProfileEditor(Boolean(task.profile));}, [task.id, profileFingerprint]);

  useEffect(() => {
    let active = true;
    void Promise.all(task.scoreAssets.map(async (asset) => [asset.id, await window.songApp.readScoreImage(task.id, asset.id)] as const))
      .then((entries) => {
        if (active) setPreviews(Object.fromEntries(entries));
      })
      .catch(() => {
        if (active) setPreviews({});
      });
    return () => { active = false; };
  }, [task.id, scoreAssetFingerprint]);

  /** 更新字段草稿；内容改变后撤销该字段原有的确认。 */
  function updateProfileField<K extends keyof SongProfile>(key: K, value: SongProfile[K]['value']) {
    setProfileDraft((current) => ({...current, [key]: {...current[key], value, source: 'user', editedByUser: true, confirmed: false}}));
  }

  /** 标记单个歌曲资料字段已由用户核对或重新设为待核对。 */
  function confirmProfileField<K extends keyof SongProfile>(key: K, confirmed: boolean) {
    setProfileDraft((current) => ({...current, [key]: {...current[key], confirmed}}));
  }

  const profileComplete = Object.values(profileDraft).every((field) => field.confirmed);
  const taskProfileConfirmed = Boolean(task.profile && Object.values(task.profile).every((field) => field.confirmed));
  const taskHasStyles = task.styleOptions.some((style) => !style.stale);
  const taskHasResults = task.renderJobs.some((job) => job.status === 'completed');

  /** 保存歌曲资料；可选择提交全部字段的人工核对结果。 */
  async function saveProfile(confirmed: boolean) {
    setProfileBusy(true);
    onError(null);
    try {
      onState(await window.songApp.saveSongProfile(task.id, profileDraft, confirmed));
      if (confirmed) onError(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : '保存歌曲资料失败');
    } finally {
      setProfileBusy(false);
    }
  }

  /** 创建识谱外发确认单；图片仅在用户确认后发送。 */
  async function beginRecognition() {
    onError(null);
    try {
      setReview(await window.songApp.prepareScoreRecognition(task.id));
    } catch (error) {
      onError(error instanceof Error ? error.message : '无法准备识谱');
      onOpenSettings();
    }
  }

  /** 使用确认单启动识谱，并将识别结果载入待校对资料。 */
  async function confirmRecognition() {
    if (!review) return;
    setRecognitionBusy(true);
    onError(null);
    try {
      onState(await window.songApp.recognizeSongTask(task.id, review.token));
      setReview(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : '识谱失败，图片已保留，可稍后重试或手动录入');
      setReview(null);
    } finally {
      setRecognitionBusy(false);
    }
  }

  /** 为当前歌曲生成可选择的视频风格方案。 */
  async function recommendStyles() {
    onError(null);
    try { onState(await window.songApp.recommendSongStyles(task.id)); }
    catch (error) { onError(error instanceof Error ? error.message : '风格推荐失败'); }
  }

  /** 更新一个风格的选择状态，并保留其余有效选择。 */
  async function setStyleSelected(styleId: string, selected: boolean) {
    const ids = task.styleOptions.filter((style) => style.selected !== false && !style.stale && style.id !== styleId).map((style) => style.id);
    if (selected) ids.push(styleId);
    try { onState(await window.songApp.selectSongStyles(task.id, ids)); }
    catch (error) { onError(error instanceof Error ? error.message : '更新风格选择失败'); }
  }

  /** 保存当前风格的动效强度调整。 */
  async function updateStyleIntensity(styleId: string, intensity: number) {
    try {
      onState(await window.songApp.updateSongStyleIntensity(task.id, styleId, intensity));
      setIntensityDrafts((drafts) => {const next = {...drafts}; delete next[styleId]; return next;});
    } catch (error) { onError(error instanceof Error ? error.message : '保存风格参数失败'); }
  }

  /** 为指定风格创建视频导出作业。 */
  async function startRender(styleIds: string[]) {
    onError(null);
    try { onState(await window.songApp.startRender(task.id, styleIds)); }
    catch (error) { onError(error instanceof Error ? error.message : '创建视频作业失败'); }
  }

  /** 取消当前歌曲的指定视频导出作业。 */
  async function cancelRender(jobId: string) {
    try { onState(await window.songApp.cancelRender(task.id, jobId)); }
    catch (error) { onError(error instanceof Error ? error.message : '取消视频作业失败'); }
  }

  return (
    <div className="song-view">
      <div className="song-heading">
        <div><div className="section-eyebrow">歌曲任务 · {taskStatusLabel(task.status)}</div><h1>{task.profile?.songTitle.value || task.title}</h1><p>上传简谱，识读并确认歌曲资料后即可推荐风格。</p></div>
        <div className="song-heading-actions"><button className="secondary-button" onClick={() => void beginRecognition()} disabled={!task.scoreAssets.length || recognitionBusy || task.status === 'recognizing' || task.status === 'rendering'}><Sparkles size={15} />{task.status === 'recognizing' || recognitionBusy ? '识谱中…' : '识读歌曲信息'}</button><button className="primary-button" onClick={onUpload} disabled={uploading || task.status === 'recognizing' || task.status === 'rendering'}><Plus size={16} />{uploading ? '导入中…' : '添加简谱图片'}</button></div>
      </div>
      <div className="song-progress">
        <div className={'progress-step' + (!taskProfileConfirmed ? ' current' : ' done')}><span>{taskProfileConfirmed ? '✓' : '1'}</span><div><strong>简谱识读</strong><small>上传并提取歌曲信息</small></div></div>
        <div className="progress-line" />
        <div className={'progress-step' + (taskHasStyles ? ' done' : taskProfileConfirmed ? ' current' : '')}><span>{taskHasStyles ? '✓' : '2'}</span><div><strong>风格推荐</strong><small>为这首歌选择画面方向</small></div></div>
        <div className="progress-line" />
        <div className={'progress-step' + (task.status === 'rendering' ? ' current' : taskHasResults && task.renderJobs.every((job) => job.status === 'completed') ? ' done' : '')}><span>{taskHasResults && task.renderJobs.every((job) => job.status === 'completed') ? '✓' : '3'}</span><div><strong>视频生成</strong><small>单项或批量导出 MP4</small></div></div>
      </div>
      <div className="content-grid">
        <section className="panel score-panel">
          <div className="panel-heading"><div><h2>简谱图片</h2><p>添加一首歌的简谱，可多页上传。</p></div><span className="panel-step">01</span></div>
          <button className="upload-dropzone" onClick={onUpload} disabled={uploading || task.status === 'recognizing' || task.status === 'rendering'}><span className="upload-icon"><FileImage size={22} /></span><strong>{uploading ? '正在导入图片…' : task.scoreAssets.length ? '继续添加简谱图片' : '上传简谱图片'}</strong><small>PNG、JPG 或 WebP，单张不超过 25 MB</small><span className="upload-button">{uploading || task.status === 'recognizing' ? '请稍候' : '选择文件'}</span></button>
          {task.scoreAssets.length > 0 && <div className="score-gallery">{task.scoreAssets.map((asset, index) => <figure className="score-card" key={asset.id}>
            {previews[asset.id] ? <img src={previews[asset.id]} alt={`简谱图片 ${index + 1}`} /> : <div className="score-preview-pending">加载预览…</div>}
            <figcaption><strong title={asset.name}>{asset.name}</strong><span>{asset.width} × {asset.height}</span></figcaption>
          </figure>)}</div>}
        </section>
        <section className="panel profile-panel">
          <div className="panel-heading"><div><h2>歌曲信息</h2><p>检查识谱结果，修订后确认用于风格推荐。</p></div><span className="status-pill muted-pill">{task.status === 'profile-confirmed' ? '已确认' : task.profile ? '待校对' : '等待识谱'}</span></div>
          {showProfileEditor ? <div className="profile-fields">
            <ProfileField label="曲名" value={profileDraft.songTitle.value ?? ''} source={profileDraft.songTitle.source} confidence={profileDraft.songTitle.confidence} confirmed={profileDraft.songTitle.confirmed} disabled={task.status === 'rendering' || task.status === 'recognizing'} onConfirm={(v) => confirmProfileField('songTitle', v)} onChange={(v) => updateProfileField('songTitle', v)} />
            <ProfileField label="歌词" multiline value={profileDraft.lyrics.value ?? ''} source={profileDraft.lyrics.source} confidence={profileDraft.lyrics.confidence} confirmed={profileDraft.lyrics.confirmed} disabled={task.status === 'rendering' || task.status === 'recognizing'} onConfirm={(v) => confirmProfileField('lyrics', v)} onChange={(v) => updateProfileField('lyrics', v)} />
            <div className="profile-inline"><ProfileField label="速度 BPM" value={profileDraft.tempoBpm.value?.toString() ?? ''} source={profileDraft.tempoBpm.source} confidence={profileDraft.tempoBpm.confidence} confirmed={profileDraft.tempoBpm.confirmed} disabled={task.status === 'rendering' || task.status === 'recognizing'} onConfirm={(v) => confirmProfileField('tempoBpm', v)} onChange={(v) => updateProfileField('tempoBpm', v === '' ? null : Number(v))} numeric /><ProfileField label="拍号" value={profileDraft.timeSignature.value ?? ''} source={profileDraft.timeSignature.source} confidence={profileDraft.timeSignature.confidence} confirmed={profileDraft.timeSignature.confirmed} disabled={task.status === 'rendering' || task.status === 'recognizing'} onConfirm={(v) => confirmProfileField('timeSignature', v)} onChange={(v) => updateProfileField('timeSignature', v)} /></div>
            <div className="profile-inline"><ProfileField label="调号 / 调性" value={profileDraft.keySignature.value ?? ''} source={profileDraft.keySignature.source} confidence={profileDraft.keySignature.confidence} confirmed={profileDraft.keySignature.confirmed} disabled={task.status === 'rendering' || task.status === 'recognizing'} onConfirm={(v) => confirmProfileField('keySignature', v)} onChange={(v) => updateProfileField('keySignature', v)} /><ProfileField label="情绪标记" value={profileDraft.mood.value ?? ''} source={profileDraft.mood.source} confidence={profileDraft.mood.confidence} confirmed={profileDraft.mood.confirmed} disabled={task.status === 'rendering' || task.status === 'recognizing'} onConfirm={(v) => confirmProfileField('mood', v)} onChange={(v) => updateProfileField('mood', v)} /></div>
            <ProfileField label="识谱摘要" multiline value={profileDraft.notesSummary.value ?? ''} source={profileDraft.notesSummary.source} confidence={profileDraft.notesSummary.confidence} confirmed={profileDraft.notesSummary.confirmed} disabled={task.status === 'rendering' || task.status === 'recognizing'} onConfirm={(v) => confirmProfileField('notesSummary', v)} onChange={(v) => updateProfileField('notesSummary', v)} />
            <div className="profile-actions"><button className="secondary-button" onClick={() => void saveProfile(false)} disabled={profileBusy}>{profileBusy ? '保存中…' : '保存修改'}</button><button className="primary-button" onClick={() => void saveProfile(true)} disabled={profileBusy || !profileComplete}>{task.status === 'profile-confirmed' ? '更新并确认资料' : '确认歌曲信息'}</button></div>
          </div> : <div className="profile-placeholder"><div className="placeholder-icon"><AudioLines size={21} /></div><strong>还没有歌曲资料</strong><span>{task.scoreAssets.length ? '点击“识读歌曲信息”开始提取，发送前会再次确认图片和接收地址。' : '上传简谱后，识谱结果会与这首歌的任务绑定。'}</span><button className="secondary-button" onClick={() => setShowProfileEditor(true)}>手动录入歌曲资料</button></div>}
        </section>
      </div>
      <section className="panel lower-panel">
        <div className="panel-heading"><div><h2>风格与视频</h2><p>每个风格会生成一份独立视频，可单独或批量导出。</p></div><div className="style-toolbar"><button className="secondary-button" onClick={() => void recommendStyles()} disabled={!task.profile || Object.values(task.profile).some((field) => !field.confirmed) || task.status === 'rendering'}>{task.styleOptions.some((style) => !style.stale) ? '重新推荐' : '推荐视频风格'}</button><button className="primary-button" onClick={() => void startRender(task.styleOptions.filter((style) => style.selected && !style.stale).map((style) => style.id))} disabled={!task.styleOptions.some((style) => style.selected && !style.stale) || task.status === 'rendering'}>生成已选风格</button></div></div>
        {!task.styleOptions.length ? <div className="empty-strip">确认歌曲信息后，为这首歌生成专属风格建议。</div> : <div className="style-grid">{task.styleOptions.map((style) => <article className={'style-card' + (style.selected && !style.stale ? ' chosen' : '') + (style.stale ? ' stale' : '')} key={style.id}>
          <button className="style-select" onClick={() => !style.stale && void setStyleSelected(style.id, !style.selected)} aria-pressed={style.selected} disabled={Boolean(style.stale)}><span className="style-swatch" style={{background: `radial-gradient(circle at 35% 35%, ${style.palette[0]}, transparent 50%), radial-gradient(circle at 70% 65%, ${style.palette[1]}, transparent 55%), ${style.palette[2]}`}} /><span className="style-copy"><strong>{style.name}</strong><small>{style.stale ? '歌曲资料已更新，请重新推荐' : style.description}</small></span><span className="style-checkbox">{style.selected && !style.stale ? '✓' : ''}</span></button>
          <div className="style-card-footer"><label className="intensity-control">强度 <input type="range" min="0" max="150" step="5" value={Math.round((intensityDrafts[style.id] ?? style.intensity) * 100)} disabled={Boolean(style.stale) || task.status === 'rendering'} onChange={(event) => setIntensityDrafts((drafts) => ({...drafts, [style.id]: Number(event.target.value) / 100}))} /><span>{Math.round((intensityDrafts[style.id] ?? style.intensity) * 100)}%</span></label>{intensityDrafts[style.id] !== undefined && <button className="text-action" onClick={() => void updateStyleIntensity(style.id, intensityDrafts[style.id])}>保存</button>}<button className="text-action" onClick={() => void startRender([style.id])} disabled={Boolean(style.stale) || task.status === 'rendering'}>单独生成</button></div>
        </article>)}</div>}
        {task.renderJobs.length > 0 && <div className="render-results"><div className="result-heading"><strong>生成结果</strong><small>按歌曲任务归档</small></div>{task.renderJobs.slice().reverse().map((job) => {
          const style = task.styleOptions.find((item) => item.id === job.styleOptionId);
          const stateLabel = {queued: '排队中', rendering: '渲染中', validating: '校验文件', completed: '已完成', failed: '失败', cancelled: '已取消'}[job.status];
          return <div className="render-result" key={job.id}><div className="result-icon"><FileImage size={15} /></div><div className="result-meta"><strong>{task.profile?.songTitle.value || task.title} · {style?.name ?? job.styleSnapshot?.name ?? '风格'}</strong><small>{stateLabel}{job.error ? ` · ${job.error}` : job.outputPath ? ` · ${job.outputPath}` : ''}</small>{(job.status === 'rendering' || job.status === 'validating') && <div className="render-progress"><span style={{width: `${job.progress}%`}} /></div>}</div>{job.status === 'completed' ? <button className="secondary-button" onClick={() => void window.songApp.showRenderOutput(task.id, job.id)}>查看文件</button> : job.status === 'queued' || job.status === 'rendering' ? <button className="text-action" onClick={() => void cancelRender(job.id)}>取消</button> : job.status === 'failed' || job.status === 'cancelled' ? <button className="text-action" onClick={() => void startRender([job.styleOptionId])}>重试</button> : null}</div>;
        })}</div>}
      </section>
      {review && <div className="modal-backdrop"><div className="modal consent-modal"><div className="modal-header"><div><span className="modal-kicker">外发确认</span><h2>即将发送简谱图片进行识读</h2></div><button type="button" className="icon-button" onClick={() => setReview(null)}><X size={17} /></button></div><div className="consent-endpoint"><span>接收地址</span><strong>{review.endpoint}</strong><small>模型：{review.model}</small></div><div className="consent-file-list"><strong>将发送 {review.files.length} 个文件</strong>{review.files.map((file) => <span key={file.id}>{file.name} · {(file.size / 1024 / 1024).toFixed(2)} MB</span>)}</div><p className="consent-note">仅在你确认后才会发送这些图片。识谱失败时，原图和歌曲任务会保留。</p><div className="modal-footer"><button className="secondary-button" onClick={() => setReview(null)}>取消</button><button className="primary-button" onClick={() => void confirmRecognition()} disabled={recognitionBusy}>{recognitionBusy ? '识谱中…' : '确认并发送'}</button></div></div></div>}
    </div>
  );
}

/** 带来源、置信度和人工确认状态的歌曲资料编辑控件。 */
function ProfileField({label, value, source, confidence, confirmed, onConfirm, onChange, multiline = false, numeric = false, disabled = false}: {
  label: string; value: string; source: string; confidence: string; confirmed: boolean; onConfirm: (confirmed: boolean) => void; onChange: (value: string) => void; multiline?: boolean; numeric?: boolean; disabled?: boolean;
}) {
  const labelBySource: Record<string, string> = {user: '手动', 'score-image': '简谱识读', model: '模型', unknown: '未知'};
  return <label className="profile-field"><span className="profile-field-label">{label}<small>{labelBySource[source] ?? '未知'} · {confidence === 'unknown' ? '未识别' : confidence === 'high' ? '高置信' : confidence === 'medium' ? '中置信' : '低置信'} · {confirmed ? '已核对' : '待核对'}</small></span>{multiline ? <textarea value={value} onChange={(event) => onChange(event.target.value)} rows={2} disabled={disabled} /> : <input type={numeric ? 'number' : 'text'} min={numeric ? 1 : undefined} max={numeric ? 400 : undefined} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} />}<span className="profile-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => onConfirm(event.target.checked)} disabled={disabled} />已核对该字段</span></label>;
}

/** 将内部歌曲任务状态转换为界面可读的中文名称。 */
function taskStatusLabel(status: SongTask['status']) {
  const labels: Record<SongTask['status'], string> = {
    created: '待开始',
    'images-added': '简谱已上传',
    recognizing: '正在识谱',
    'review-required': '待校对',
    'profile-confirmed': '歌曲资料已确认',
    'styles-ready': '风格已就绪',
    rendering: '生成中',
    completed: '已完成',
    failed: '有失败作业',
  };
  return labels[status];
}

/** 管理识谱服务地址、模型与安全存储的 API Key。 */
function VisionSettingsDialog({onClose, onError}: {onClose: () => void; onError: (message: string | null) => void}) {
  const [endpoint, setEndpoint] = useState('https://api.openai.com/v1');
  const [model, setModel] = useState('gpt-4o-mini');
  const [apiKey, setApiKey] = useState('');
  const [configured, setConfigured] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void window.songApp.getVisionProviderSettings().then((settings) => {
      setEndpoint(settings.endpoint); setModel(settings.model); setConfigured(settings.apiKeyConfigured);
    }).catch((error: unknown) => onError(error instanceof Error ? error.message : '读取识谱设置失败'));
  }, [onError]);
  /** 验证并保存识谱服务配置，成功后关闭设置窗口。 */
  async function save() {
    setSaving(true); onError(null);
    try {
      const settings = await window.songApp.updateVisionProviderSettings({endpoint, model, apiKey: apiKey || undefined});
      setEndpoint(settings.endpoint); setModel(settings.model); setConfigured(settings.apiKeyConfigured); setApiKey(''); onClose();
    } catch (error) { onError(error instanceof Error ? error.message : '保存识谱设置失败'); }
    finally { setSaving(false); }
  }
  return <div className="modal-backdrop" onMouseDown={(event) => {if (event.target === event.currentTarget) onClose();}}><div className="modal"><div className="modal-header"><div><span className="modal-kicker">识谱服务</span><h2>模型与服务设置</h2></div><button type="button" className="icon-button" onClick={onClose}><X size={17} /></button></div><label className="settings-field">服务地址<input className="text-input" value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder="https://api.example.com/v1" /></label><label className="settings-field">模型名称<input className="text-input" value={model} onChange={(event) => setModel(event.target.value)} /></label><label className="settings-field">API Key {configured && <small>（已安全保存，留空则保持不变）</small>}<input className="text-input" type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={configured ? '已配置' : '输入 API Key'} /></label><p className="settings-note">API Key 使用 Windows 系统安全存储保护，不写入任务文件或日志。仅允许 HTTPS 服务地址和本机 HTTP 地址。</p><div className="modal-footer"><button className="secondary-button" onClick={onClose}>取消</button><button className="primary-button" onClick={() => void save()} disabled={saving}>{saving ? '保存中…' : '保存设置'}</button></div></div></div>;
}

