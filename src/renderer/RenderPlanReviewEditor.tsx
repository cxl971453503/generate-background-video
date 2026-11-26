import { useEffect, useState } from "react";
import { Check, RotateCcw, Save, WandSparkles } from "lucide-react";
import type { ResourceAsset, WorkspaceState } from "../shared/domain";
import {
  createDraftRenderPlan,
  assetKeyForElement,
  getSuggestedContentPlanDurationSeconds,
  getAssetPreparationIssues,
  getRenderPlanApprovalIssues,
  getElementRouteOptions,
  getPreferredCapabilityId,
  reconcileAssetPreparations,
  reconcileRenderRoutesToApprovedIntent,
  renderPlanSchema,
  updateElementRoute,
  validateRenderPlanAgainstCatalog,
} from "../shared/visual-content-plan";
import type {
  CapabilityEntry,
  RenderPlan,
  VisualContentPlan,
} from "../shared/visual-content-plan";
import { StaticAssetPreparationEditor } from "./StaticAssetPreparationEditor";

const supportLabels: Record<CapabilityEntry["status"], string> = {
  available: "当前可用",
  experimental: "实验中",
  planned: "规划中",
  unsupported: "不支持",
};
const performanceLabels: Record<CapabilityEntry["performanceRisk"], string> = {
  low: "低",
  medium: "中",
  high: "高",
  unknown: "未知",
};
const elementTypeLabels: Record<
  RenderPlan["elementRoutes"][number]["elementType"],
  string
> = {
  gradient_background: "氛围渐变背景",
  particle_field: "粒子场",
  geometry_layer: "几何图形层",
  path_layer: "SVG 路径层",
  image_asset: "图片素材层",
  video_asset: "视频素材层",
  grid_drift: "漂移网格",
  noise_overlay: "颗粒纹理层",
  light_streak: "流动光带",
  ripple_layer: "扩散涟漪层",
  paint_splash: "颜料飞溅层",
  audio_visualizer: "音频可视化层",
};

export function RenderPlanReviewEditor({
  contentPlan,
  renderPlan,
  onSave,
  onError,
  saving = false,
  disabled = false,
  resources = [],
  taskId,
  sourcePrompt,
  durationSeconds = getSuggestedContentPlanDurationSeconds(contentPlan),
  onDurationChange,
  onStartRender,
  onWorkspaceChanged = () => undefined,
}: {
  contentPlan: VisualContentPlan;
  renderPlan?: RenderPlan;
  onSave: (plan: RenderPlan) => Promise<boolean | void>;
  onError: (message: string | null) => void;
  saving?: boolean;
  disabled?: boolean;
  resources?: ResourceAsset[];
  taskId?: string;
  sourcePrompt?: string;
  durationSeconds?: number;
  onDurationChange?: (duration: number) => void;
  onStartRender?: () => void;
  onWorkspaceChanged?: (state: WorkspaceState) => void;
}) {
  const initialize = () => {
    const reconciled = reconcileAssetPreparations(
      contentPlan,
      renderPlan &&
        renderPlan.visualContentPlanId === contentPlan.id &&
        renderPlan.status !== "stale" &&
        validateRenderPlanAgainstCatalog(renderPlan).length === 0
        ? renderPlan
        : createDraftRenderPlan(contentPlan),
    );
    return reconcileRenderRoutesToApprovedIntent(contentPlan, reconciled);
  };
  const [working, setWorking] = useState<RenderPlan>(initialize);
  const [compilationBusy, setCompilationBusy] = useState(false);
  useEffect(
    () => setWorking(initialize()),
    [
      contentPlan.id,
      contentPlan.updatedAt,
      renderPlan?.updatedAt,
      renderPlan?.status,
    ],
  );
  const dirty =
    !renderPlan ||
    renderPlan.id !== working.id ||
    JSON.stringify(working) !== JSON.stringify(renderPlan);
  const approved = working.status === "approved";
  const missingResourceIds = new Set(
    working.assetPreparations
      .filter(
        (asset) =>
          asset.status === "ready" &&
          !resources.some(
            (resource) =>
              resource.id === asset.resourceId && resource.kind === asset.kind,
          ),
      )
      .map((asset) => asset.elementId),
  );
  const assetIssues = [
    ...getAssetPreparationIssues(contentPlan, working),
    ...[...missingResourceIds].map(
      (elementId) => `元素「${elementId}」绑定的资源已不存在，请重新选择素材`,
    ),
  ];
  const compilationDurationMatches =
    working.compilerSnapshot?.durationSeconds === durationSeconds;
  const compiledCurrent =
    working.status === "approved" &&
    working.compilerStatus === "ready" &&
    Boolean(
      working.compiledVisualSpec && working.compilerSnapshot?.frozenRender,
    ) &&
    compilationDurationMatches &&
    assetIssues.length === 0;
  const editingLocked = disabled || saving || compilationBusy;

  const compileVisualSpec = async () => {
    onError(null);
    setCompilationBusy(true);
    try {
      const review = await window.songApp.prepareVisualSpecCompilation({
        taskId,
        sourcePrompt,
        contentPlan,
        renderPlan: working,
        durationSeconds,
      });
      const result = await window.songApp.compileConfirmedVisualSpec(
        review.token,
      );
      if (result.state) {
        onWorkspaceChanged(result.state);
        setWorking(result.renderPlan);
      } else {
        const saved = await onSave(result.renderPlan);
        if (saved === false) return;
        setWorking(result.renderPlan);
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : "VisualSpec 编译失败");
    } finally {
      setCompilationBusy(false);
    }
  };

  const changeRoute = (
    elementId: string,
    update: (
      route: RenderPlan["elementRoutes"][number],
    ) => RenderPlan["elementRoutes"][number],
  ) => {
    setWorking((current) =>
      reconcileAssetPreparations(contentPlan, {
        ...current,
        status:
          current.status === "approved" ? "review_required" : current.status,
        approvedAt:
          current.status === "approved" ? undefined : current.approvedAt,
        compilerStatus:
          current.compilerStatus === "stale" ? "stale" : "not_ready",
        compiledVisualSpec: undefined,
        compilerSnapshot: undefined,
        updatedAt: new Date().toISOString(),
        elementRoutes: current.elementRoutes.map((route) =>
          route.elementId === elementId ? update(route) : route,
        ),
      }),
    );
  };

  const persist = async (next: RenderPlan): Promise<boolean> => {
    onError(null);
    const parsed = renderPlanSchema.safeParse(next);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      onError(
        issue
          ? `${issue.path.join(".")}：${issue.message}`
          : "渲染路线不完整，请检查选择",
      );
      return false;
    }
    const catalogIssues = validateRenderPlanAgainstCatalog(parsed.data);
    if (catalogIssues.length) {
      onError(`渲染路线与当前能力目录不匹配：${catalogIssues.join("；")}`);
      return false;
    }
    if (parsed.data.status === "approved") {
      const issues = getRenderPlanApprovalIssues(contentPlan, parsed.data);
      if (issues.length) {
        onError(`路线仍有阻塞项：${issues.join("；")}`);
        return false;
      }
    }
    try {
      const saved = await onSave(parsed.data);
      if (saved === false) return false;
      setWorking(parsed.data);
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "保存技术路线失败");
      return false;
    }
  };

  const save = async () => persist(working);
  const approve = () => {
    const now = new Date().toISOString();
    void persist({
      ...working,
      status: "approved",
      compilerStatus: "not_ready",
      compiledVisualSpec: undefined,
      compilerSnapshot: undefined,
      approvedAt: now,
      updatedAt: now,
    });
  };
  const revoke = () => {
    const now = new Date().toISOString();
    void persist({
      ...working,
      status: "review_required",
      compilerStatus: "not_ready",
      compiledVisualSpec: undefined,
      compilerSnapshot: undefined,
      approvedAt: undefined,
      updatedAt: now,
    });
  };

  return (
    <section className="render-plan-review">
      <div className="render-plan-heading">
        <div>
          <h3>为画面元素选择实现路线</h3>
        </div>
        <div className="render-plan-actions">
          {approved ? (
            <button
              type="button"
              className="secondary-button"
              onClick={revoke}
              disabled={editingLocked}
            >
              <RotateCcw size={14} />
              撤销路线确认
            </button>
          ) : (
            <button
              type="button"
              className="primary-button"
              onClick={approve}
              disabled={editingLocked}
            >
              <Check size={14} />
              确认当前路线
            </button>
          )}
          <button
            type="button"
            className={approved ? "primary-button" : "secondary-button"}
            onClick={() => void save()}
            disabled={editingLocked || !dirty}
          >
            <Save size={14} />
            {saving ? "保存中…" : dirty ? "保存路线" : "已保存"}
          </button>
        </div>
      </div>
      <div className="render-plan-status-row">
        <span className={`render-plan-status${approved ? " is-approved" : ""}`}>
          {approved
            ? compiledCurrent
              ? "路线与规格已确认"
              : "路线已确认"
            : "路线待确认"}
        </span>
      </div>
      <div className="render-route-list">
        {contentPlan.elements
          .filter((element) => element.enabled)
          .map((element) => {
            const route = working.elementRoutes.find(
              (item) => item.elementId === element.elementId,
            );
            if (!route)
              return (
                <article
                  className="render-route-card is-blocked"
                  key={element.elementId}
                >
                  <strong>{element.contentDescription}</strong>
                  <p>此元素缺少路线。内容方案变化后请重新生成技术路线草案。</p>
                </article>
              );
            const options = getElementRouteOptions(
              element,
              working.capabilityCatalog,
              route.elementType,
            );
            const compatibleElementTypes = [
              ...new Set(
                working.capabilityCatalog.capabilities.flatMap(
                  (entry) => entry.supportedElementTypes,
                ),
              ),
            ].filter((type) => {
              const preparation = element.staticTreatment?.preparation;
              if (preparation === "template_primitive")
                return type !== "image_asset" && type !== "video_asset";
              if (preparation === "generated_image")
                return type === "image_asset";
              if (
                preparation === "existing_local_asset" ||
                preparation === "import_asset"
              )
                return type === "image_asset" || type === "video_asset";
              return true;
            });
            const routeNeedsMedia =
              element.staticTreatment &&
              element.staticTreatment.preparation !== "template_primitive";
            const selectedRouteUsesMedia =
              route.elementType === "image_asset" ||
              route.elementType === "video_asset";
            const mediaRouteMismatch = routeNeedsMedia
              ? !selectedRouteUsesMedia ||
                (element.staticTreatment?.preparation === "generated_image" &&
                  route.elementType !== "image_asset")
              : element.staticTreatment?.preparation === "template_primitive" &&
                selectedRouteUsesMedia;
            const capability = working.capabilityCatalog.capabilities.find(
              (item) => item.id === route.capabilityId,
            );
            const updateCapability = (capabilityId: string) => {
              try {
                const nextRoute = updateElementRoute(
                  route,
                  capabilityId,
                  working.capabilityCatalog,
                );
                changeRoute(element.elementId, () => nextRoute);
                onError(null);
              } catch (error) {
                onError(
                  error instanceof Error ? error.message : "更新路线失败",
                );
              }
            };
            const updateElementType = (value: string) => {
              const elementType = value as typeof route.elementType;
              const targetCapability =
                working.capabilityCatalog.capabilities.find(
                  (item) =>
                    item.id === route.capabilityId &&
                    item.supportedElementTypes.includes(elementType),
                ) ??
                working.capabilityCatalog.capabilities.find(
                  (item) =>
                    item.id ===
                      getPreferredCapabilityId(element, elementType) &&
                    item.supportedElementTypes.includes(elementType),
                ) ??
                working.capabilityCatalog.capabilities.find((item) =>
                  item.supportedElementTypes.includes(elementType),
                );
              if (!targetCapability) {
                onError("当前能力目录中没有路线支持这个元素类型");
                return;
              }
              try {
                const requiredAssets =
                  (elementType === "image_asset" ||
                    elementType === "video_asset") &&
                  element.staticTreatment?.preparation !== "template_primitive"
                    ? [assetKeyForElement(element)]
                    : [];
                const base = { ...route, elementType, requiredAssets };
                const nextRoute = updateElementRoute(
                  base,
                  targetCapability.id,
                  working.capabilityCatalog,
                );
                changeRoute(element.elementId, () => nextRoute);
                onError(null);
              } catch (error) {
                onError(
                  error instanceof Error ? error.message : "更新元素类型失败",
                );
              }
            };
            return (
              <article
                className={`render-route-card${capability?.status === "available" ? "" : " is-future"}${mediaRouteMismatch ? " is-blocked" : ""}`}
                key={element.elementId}
              >
                <div className="render-route-card-heading">
                  <div>
                    <span>
                      元素 ·{" "}
                      {element.behavior === "static"
                        ? "静态"
                        : element.behavior === "dynamic"
                          ? "动态"
                          : "混合"}
                    </span>
                    <strong>{element.contentDescription}</strong>
                  </div>
                  <span
                    className={`render-route-badge render-route-badge--${capability?.status ?? "unsupported"}`}
                  >
                    {supportLabels[capability?.status ?? "unsupported"]}
                  </span>
                </div>
                <div className="render-route-fields">
                  <label>
                    技术路线
                    <select
                      value={route.capabilityId}
                      onChange={(event) => updateCapability(event.target.value)}
                      disabled={editingLocked}
                    >
                      {options.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label} · {supportLabels[option.status]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    模板元素类型
                    <select
                      value={route.elementType}
                      onChange={(event) =>
                        updateElementType(event.target.value)
                      }
                      disabled={editingLocked}
                    >
                      {mediaRouteMismatch && (
                        <option value={route.elementType} disabled>
                          {elementTypeLabels[route.elementType]}
                          （与素材方式不匹配）
                        </option>
                      )}
                      {compatibleElementTypes.map((type) => (
                        <option key={type} value={type}>
                          {elementTypeLabels[type]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="render-route-meta">
                    性能风险：
                    {
                      performanceLabels[
                        capability?.performanceRisk ?? "unknown"
                      ]
                    }
                  </div>
                </div>
                {mediaRouteMismatch && (
                  <p className="render-route-inline-issue">
                    {element.staticTreatment?.preparation === "generated_image"
                      ? "此元素需要图片素材层，请在“模板元素类型”中选择“图片素材层”。"
                      : element.staticTreatment?.preparation ===
                          "template_primitive"
                        ? "此元素使用模板图形，请选择一种非图片/视频的模板元素类型。"
                        : "此元素需要本地图片或视频素材，请在“模板元素类型”中选择图片或视频素材层。"}
                  </p>
                )}
              </article>
            );
          })}
      </div>
      {approved && (
        <StaticAssetPreparationEditor
          contentPlan={contentPlan}
          renderPlan={working}
          resources={resources}
          taskId={taskId}
          disabled={editingLocked}
          onSave={persist}
          onWorkspaceChanged={onWorkspaceChanged}
          onError={onError}
        />
      )}
      {approved && (
        <section className="visual-spec-compilation-panel">
          <div className="visual-spec-compilation-heading">
            <div>
              <span>VisualSpec 编译 · VCP-06</span>
              <h3>把已确认计划编译为模板规格</h3>
            </div>
            <div className="visual-spec-compilation-options">
              <label>
                输出时长（秒）
                <input
                  type="number"
                  min={5}
                  max={60}
                  step={1}
                  value={durationSeconds}
                  onChange={(event) =>
                    onDurationChange?.(Number(event.target.value))
                  }
                  disabled={editingLocked}
                />
              </label>
              <button
                type="button"
                className="primary-button"
                onClick={() => void compileVisualSpec()}
                disabled={
                  editingLocked ||
                  assetIssues.length > 0 ||
                  !Number.isInteger(durationSeconds) ||
                  durationSeconds < 5 ||
                  durationSeconds > 60
                }
              >
                {compilationBusy
                  ? "正在编译…"
                  : compiledCurrent
                    ? "重新编译"
                    : "编译画面规格"}
              </button>
            </div>
          </div>
          {assetIssues.length > 0 && (
            <small className="visual-spec-compilation-blocked">
              完成上方所有必需素材绑定后才能编译。
            </small>
          )}
          <small className="visual-spec-compilation-note">
            会将已确认的画面描述、动效、路线、素材提示词和时长发送到已配置模型；歌曲资料、音频、素材文件与
            API Key 不会发送。
          </small>
          {working.compilerStatus === "ready" && working.compiledVisualSpec && (
            <div
              className={`visual-spec-compilation-result${compiledCurrent ? "" : " is-stale"}`}
            >
              <strong>
                {compiledCurrent
                  ? "VisualSpec 已通过本地校验"
                  : "当前时长或循环时间契约需要重新编译"}
              </strong>
              <span>
                {working.compiledVisualSpec.elements.length} 个图层 ·{" "}
                {working.compiledVisualSpec.elements
                  .map(
                    (element) =>
                      `${element.type} ← ${(element.source_element_ids ?? []).join(", ")}`,
                  )
                  .join("；")}
              </span>
              {working.compilerSnapshot?.frozenRender &&
                (() => {
                  const { loopFrames, fps, audio } =
                    working.compilerSnapshot.frozenRender.timing;
                  const audioLabel = {
                    source_sync: "源时间同步",
                    song_overview: "全曲概览",
                    score_reference: "乐谱参考拍点",
                    synthetic: "合成拍点",
                  }[audio.mode];
                  return (
                    <span>
                      循环 {loopFrames} 帧（{(loopFrames / fps).toFixed(2)} 秒）
                      · {audioLabel}
                      {(audio.mode === "source_sync" ||
                        audio.mode === "song_overview") &&
                        ` · 源音频 ${audio.startSeconds.toFixed(2)}–${(audio.startSeconds + audio.sourceSeconds).toFixed(2)} 秒 · ${audio.rate.toFixed(2)}× · 接缝两侧各平滑 ${audio.seamFrames} 帧`}
                    </span>
                  );
                })()}
              <small>
                {working.compilerSnapshot?.compilerModel} · 编译于{" "}
                {working.compilerSnapshot
                  ? new Date(
                      working.compilerSnapshot.compiledAt,
                    ).toLocaleString()
                  : "未知时间"}
              </small>
              <details>
                <summary>查看已编译 VisualSpec</summary>
                <pre>
                  {JSON.stringify(
                    {
                      visualSpec: working.compiledVisualSpec,
                      frozenRender: working.compilerSnapshot?.frozenRender,
                    },
                    null,
                    2,
                  )}
                </pre>
              </details>
              {compiledCurrent && onStartRender && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={onStartRender}
                  disabled={editingLocked}
                >
                  生成已确认方案
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </section>
  );
}
