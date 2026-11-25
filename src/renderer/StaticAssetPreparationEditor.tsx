import { useEffect, useMemo, useState } from "react";
import {
  Check,
  FileImage,
  FolderOpen,
  Images,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type {
  GeneratedImageAssetResult,
  ImageAssetGenerationReview,
  ResourceAsset,
  WorkspaceState,
} from "../shared/domain";
import { assetKeyForElement } from "../shared/visual-content-plan";
import type {
  RenderPlan,
  VisualContentPlan,
} from "../shared/visual-content-plan";

function sourceLabel(source?: ResourceAsset["source"]) {
  return source === "generated"
    ? "模型生成"
    : source === "rendered"
      ? "导出结果"
      : "本地导入";
}

function matchResource(
  resources: ResourceAsset[],
  element: VisualContentPlan["elements"][number],
  preparation: RenderPlan["assetPreparations"][number],
) {
  const exact = resources.find(
    (resource) =>
      resource.assetKey === preparation.assetKey &&
      resource.kind === preparation.kind,
  );
  if (exact) return exact;
  const description =
    element.staticTreatment?.description ?? element.contentDescription;
  const terms = new Set(
    (
      description
        .toLocaleLowerCase()
        .match(/[a-z0-9_-]{3,}|[\p{Script=Han}]{2,}/gu) ?? []
    ).flatMap((term) => {
      if (!/[\p{Script=Han}]/u.test(term)) return [term];
      return Array.from({ length: Math.max(0, term.length - 1) }, (_, index) =>
        term.slice(index, index + 2),
      );
    }),
  );
  if (!terms.size) return undefined;
  return resources
    .filter((resource) => resource.kind === preparation.kind)
    .map((resource) => {
      const text = [resource.name, ...resource.tags, resource.prompt ?? ""]
        .join(" ")
        .toLocaleLowerCase();
      return {
        resource,
        score: [...terms].filter((term) => text.includes(term)).length,
      };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)[0]?.resource;
}

export function StaticAssetPreparationEditor({
  contentPlan,
  renderPlan,
  resources,
  taskId,
  disabled = false,
  onSave,
  onWorkspaceChanged,
  onError,
}: {
  contentPlan: VisualContentPlan;
  renderPlan: RenderPlan;
  resources: ResourceAsset[];
  taskId?: string;
  disabled?: boolean;
  onSave: (plan: RenderPlan) => Promise<boolean | void>;
  onWorkspaceChanged: (state: WorkspaceState) => void;
  onError: (message: string | null) => void;
}) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [unavailableResourceIds, setUnavailableResourceIds] = useState<
    Set<string>
  >(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Record<string, string>>({});
  const [review, setReview] = useState<ImageAssetGenerationReview | null>(null);
  const [generationBusy, setGenerationBusy] = useState(false);
  const [busyElementId, setBusyElementId] = useState<string | null>(null);
  const [generated, setGenerated] = useState<
    GeneratedImageAssetResult["resource"] | null
  >(null);
  const [generatedElementId, setGeneratedElementId] = useState<string | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    void Promise.allSettled(
      resources.map(
        async (resource) =>
          [
            resource.id,
            await window.songApp.getResourceUrl(resource.id),
          ] as const,
      ),
    ).then((results) => {
      if (!active) return;
      const ready = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const failedIds = new Set(
        results.flatMap((result, index) =>
          result.status === "rejected" ? [resources[index]!.id] : [],
        ),
      );
      setUrls(Object.fromEntries(ready));
      setUnavailableResourceIds(failedIds);
    });
    return () => {
      active = false;
    };
  }, [resources.map((item) => item.id).join("|")]);

  const preparedElements = useMemo(
    () =>
      contentPlan.elements.filter((element) => {
        const route = renderPlan.elementRoutes.find(
          (item) => item.elementId === element.elementId,
        );
        return (
          element.enabled &&
          element.staticTreatment?.preparation !== "template_primitive" &&
          (route?.elementType === "image_asset" ||
            route?.elementType === "video_asset")
        );
      }),
    [contentPlan, renderPlan.elementRoutes],
  );

  async function savePreparation(elementId: string, resource: ResourceAsset) {
    const element = contentPlan.elements.find(
      (item) => item.elementId === elementId,
    );
    const current = renderPlan.assetPreparations.find(
      (item) => item.elementId === elementId,
    );
    if (!element || !current || resource.kind !== current.kind) return;
    const next: RenderPlan = {
      ...renderPlan,
      compilerStatus: "not_ready",
      compiledVisualSpec: undefined,
      compilerSnapshot: undefined,
      updatedAt: new Date().toISOString(),
      assetPreparations: renderPlan.assetPreparations.map((item) =>
        item.elementId === elementId
          ? {
              ...item,
              assetKey: assetKeyForElement(element),
              status: "ready",
              resourceId: resource.id,
              source: resource.source,
            }
          : item,
      ),
    };
    setBusyElementId(elementId);
    onError(null);
    try {
      const saved = await onSave(next);
      if (saved === false) return;
      setGenerated(null);
      setGeneratedElementId(null);
      setReview(null);
      setSelectedIds((previous) => ({ ...previous, [elementId]: resource.id }));
    } catch (error) {
      onError(error instanceof Error ? error.message : "保存素材绑定失败");
    } finally {
      setBusyElementId(null);
    }
  }

  async function importResources() {
    if (disabled) return;
    onError(null);
    try {
      const result = await window.songApp.importResources();
      onWorkspaceChanged(result.state);
      if (result.rejected.length)
        onError(
          result.rejected
            .map((item) => `${item.name}：${item.reason}`)
            .join("；"),
        );
    } catch (error) {
      onError(error instanceof Error ? error.message : "导入素材失败");
    }
  }

  async function prepareGeneration(elementId: string) {
    if (disabled) return;
    const element = contentPlan.elements.find(
      (item) => item.elementId === elementId,
    );
    const asset = renderPlan.assetPreparations.find(
      (item) => item.elementId === elementId,
    );
    if (!element || !asset || !asset.prompt) {
      onError(
        "此元素没有可用于图片生成的提示词，请先在内容方案中补充图片提示词",
      );
      return;
    }
    onError(null);
    try {
      setReview(
        await window.songApp.prepareImageAssetGeneration({
          elementId,
          taskId,
          contentPlan,
          renderPlan,
        }),
      );
      setGenerated(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : "准备图片外发确认失败");
    }
  }

  async function generateConfirmed() {
    if (!review) return;
    setGenerationBusy(true);
    onError(null);
    try {
      const result = await window.songApp.generateConfirmedImageAsset(
        review.token,
      );
      onWorkspaceChanged(result.state);
      setGenerated(result.resource);
      setGeneratedElementId(review.elementId);
      setReview(null);
    } catch (error) {
      setReview(null);
      onError(
        error instanceof Error
          ? error.message
          : "生成图片素材失败，请重新查看外发确认内容",
      );
    } finally {
      setGenerationBusy(false);
    }
  }

  const pendingElement = review
    ? contentPlan.elements.find(
        (element) => element.elementId === review.elementId,
      )
    : undefined;
  if (!preparedElements.length)
    return (
      <section className="asset-preparation-panel">
        <div className="asset-preparation-heading">
          <div>
            <span>素材准备 · VCP-05</span>
            <h3>此方案不需要外部静态素材</h3>
            <p>当前启用元素均由固定模板原语绘制。</p>
          </div>
        </div>
      </section>
    );

  return (
    <section className="asset-preparation-panel">
      <div className="asset-preparation-heading">
        <div>
          <span>静态素材准备 · VCP-05</span>
          <h3>导入、匹配或生成图片素材</h3>
          <p>
            每项素材绑定到对应画面元素；生成前会展示外发服务与完整提示词，生成后可预览、替换。
          </p>
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={() => void importResources()}
          disabled={disabled}
        >
          <Images size={14} />
          导入图片或视频
        </button>
      </div>
      <div className="asset-preparation-list">
        {preparedElements.map((element) => {
          const preparation = renderPlan.assetPreparations.find(
            (item) => item.elementId === element.elementId,
          );
          const matched = preparation
            ? matchResource(resources, element, preparation)
            : undefined;
          const selected = resources.find(
            (resource) => resource.id === selectedIds[element.elementId],
          );
          const binding =
            preparation?.status === "ready"
              ? resources.find(
                  (resource) =>
                    resource.id === preparation.resourceId &&
                    !unavailableResourceIds.has(resource.id),
                )
              : undefined;
          const preview =
            generatedElementId === element.elementId && generated
              ? generated
              : (binding ?? selected ?? matched);
          return (
            <article className="asset-preparation-card" key={element.elementId}>
              <div className="asset-preparation-copy">
                <span>
                  {element.role} ·{" "}
                  {preparation?.kind === "video"
                    ? "静音视频素材"
                    : "静态图片素材"}
                  " · 当前媒体路线要求素材就绪"
                </span>
                <strong>{element.contentDescription}</strong>
                <small>{element.staticTreatment?.description}</small>
              </div>
              {preview && urls[preview.id] && (
                <div className="asset-preparation-preview">
                  {preview.kind === "image" ? (
                    <img src={urls[preview.id]} alt={preview.name} />
                  ) : (
                    <video
                      src={urls[preview.id]}
                      controls
                      muted
                      playsInline
                      preload="metadata"
                    />
                  )}
                  <span>
                    {preview.name} · {sourceLabel(preview.source)}
                  </span>
                </div>
              )}
              <div className="asset-preparation-controls">
                <label>
                  选择资源库素材
                  <select
                    value={selectedIds[element.elementId] ?? binding?.id ?? ""}
                    onChange={(event) =>
                      setSelectedIds((previous) => ({
                        ...previous,
                        [element.elementId]: event.target.value,
                      }))
                    }
                    disabled={disabled}
                  >
                    <option value="">选择与该元素匹配的素材</option>
                    {resources
                      .filter(
                        (resource) =>
                          resource.kind === preparation?.kind &&
                          !unavailableResourceIds.has(resource.id),
                      )
                      .map((resource) => (
                        <option key={resource.id} value={resource.id}>
                          {resource.name} · {sourceLabel(resource.source)}
                        </option>
                      ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={
                    disabled || !selected || busyElementId === element.elementId
                  }
                  onClick={() =>
                    selected &&
                    void savePreparation(element.elementId, selected)
                  }
                >
                  <Check size={14} />
                  {binding?.id === selected?.id ? "素材已绑定" : "使用所选素材"}
                </button>
                {matched && !binding && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={disabled}
                    onClick={() =>
                      void savePreparation(element.elementId, matched)
                    }
                  >
                    <FileImage size={14} />
                    使用匹配素材：{matched.name}
                  </button>
                )}
                {preparation?.kind === "image" &&
                  element.staticTreatment?.preparation === "generated_image" &&
                  preparation.prompt && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => void prepareGeneration(element.elementId)}
                      disabled={disabled || generationBusy}
                    >
                      <Sparkles size={14} />
                      {binding ? "生成替代图片" : "预览图片生成请求"}
                    </button>
                  )}
                {preparation?.kind === "video" && (
                  <small>
                    视频素材须先导入资源库；系统不会发送或生成视频。
                  </small>
                )}
              </div>
              {review?.elementId === element.elementId && (
                <div className="asset-generation-consent">
                  <strong>确认图片生成请求</strong>
                  <p>
                    点击“同意外发并生成”会把下方提示词发送到所列图片服务。不会附带歌曲资料、内容计划或本地文件。
                  </p>
                  {review.providers.map((provider) => (
                    <div
                      className="asset-generation-provider"
                      key={provider.priority}
                    >
                      <span>
                        {provider.provider === "openai"
                          ? "OpenAI"
                          : "Cloudflare"}{" "}
                        · 优先级 {provider.priority} · 最多尝试{" "}
                        {provider.maxAttempts} 次
                      </span>
                      <strong>{provider.endpoint}</strong>
                      <small>模型：{provider.model}</small>
                    </div>
                  ))}
                  <label>
                    将发送的完整提示词
                    <textarea readOnly value={review.prompt} />
                  </label>
                  <div>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => setReview(null)}
                      disabled={generationBusy}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => void generateConfirmed()}
                      disabled={disabled || generationBusy || !pendingElement}
                    >
                      {generationBusy ? "正在生成…" : "同意外发并生成"}
                    </button>
                  </div>
                </div>
              )}
              {generated && generatedElementId === element.elementId && (
                <div className="asset-generated-result">
                  <span>
                    图片已生成并保存到本地资源库，确认预览后再绑定到此元素。
                  </span>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() =>
                      void savePreparation(element.elementId, generated)
                    }
                    disabled={disabled || busyElementId === element.elementId}
                  >
                    <Check size={14} />
                    使用这张图片
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void prepareGeneration(element.elementId)}
                    disabled={disabled}
                  >
                    <RefreshCw size={14} />
                    重新生成
                  </button>
                </div>
              )}
              {!binding && preparation?.status === "ready" && (
                <small className="asset-preparation-pending">
                  <FolderOpen size={13} />
                  原绑定素材文件无法读取，请重新选择资源库素材。
                </small>
              )}
              {!binding &&
                preparation?.status !== "ready" &&
                !matched &&
                !generated && (
                  <small className="asset-preparation-pending">
                    <FolderOpen size={13} />
                    尚未匹配资源，必需素材未就绪前不能进入规格编译。
                  </small>
                )}
              {binding && (
                <small className="asset-preparation-ready">
                  <Check size={13} />
                  素材已绑定并保存在本机，可随时替换。
                </small>
              )}
              {preparation?.status === "ready" && !binding && (
                <small className="asset-preparation-pending">
                  <FolderOpen size={13} />
                  原绑定资源已不存在，请重新选择本地素材。
                </small>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
