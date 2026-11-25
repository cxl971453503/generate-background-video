import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import { visualPlanCandidatesSchema } from "../shared/content-planning";
import type { SongVisualContentDrafts } from "../shared/content-planning";
import type {
  StaticTreatment,
  VisualContentPlan,
  VisualPlanElement,
} from "../shared/visual-content-plan";

type Candidates = SongVisualContentDrafts["candidates"];
type Candidate = Candidates["candidates"][number];
type Behavior = VisualPlanElement["behavior"];
type Role = VisualPlanElement["role"];
type MotionPlan = NonNullable<VisualPlanElement["motionPlan"]>;

const roles: Record<Role, string> = {
  background: "背景",
  subject: "主体",
  environment: "环境",
  foreground: "前景",
  decoration: "装饰",
  overlay: "覆盖层",
};
const behaviors: Record<Behavior, string> = {
  static: "静态",
  dynamic: "动态",
  hybrid: "混合",
};
const preparations: Record<StaticTreatment["preparation"], string> = {
  template_primitive: "模板图形",
  existing_local_asset: "匹配本地素材",
  import_asset: "稍后导入素材",
  generated_image: "生成静态图片",
};
const closures: Record<MotionPlan["closure"]["strategy"], string> = {
  frame_modulo: "按帧取模循环",
  return_to_start: "回到起始状态",
  crossfade_to_start: "淡化衔接起始帧",
  static_boundary: "首尾静止边界",
};

function defaultStatic(): StaticTreatment {
  return {
    preparation: "template_primitive",
    description: "使用当前模板图形表现该静态元素。",
    required: true,
  };
}

function defaultMotion(): MotionPlan {
  return {
    startState: "元素在画面中的初始状态",
    movement: "以平滑、可重复的运动变化并回到起点",
    directionOrTrajectory: "围绕初始位置缓慢运动",
    speedOrPeriod: { value: 10, unit: "seconds" },
    amplitude: { value: 0.1, description: "轻微变化，不改变主体识别" },
    appearance: "循环开始时已完整显示",
    disappearance: "循环结束前回到初始可见状态",
    loopFrames: 300,
    loopFps: 30,
    loopDurationSeconds: 10,
    closure: {
      strategy: "return_to_start",
      seamAvoidance: "首尾位置、大小和透明度一致，避免接缝跳变。",
    },
  };
}

function textField(
  label: string,
  value: string,
  onChange: (value: string) => void,
  options: { multiline?: boolean; rows?: number; maxLength?: number } = {},
) {
  return (
    <label>
      {label}
      {options.multiline ? (
        <textarea
          rows={options.rows ?? 2}
          maxLength={options.maxLength}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          maxLength={options.maxLength}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  );
}

export function VisualPlanReviewEditor({
  candidates,
  onSave,
  onError,
  saving = false,
  disabled = false,
  availableSectionIds = [],
}: {
  candidates: Candidates;
  onSave: (next: Candidates) => Promise<void>;
  onError: (message: string | null) => void;
  saving?: boolean;
  disabled?: boolean;
  availableSectionIds?: string[];
}) {
  const [working, setWorking] = useState(candidates);
  useEffect(() => setWorking(candidates), [candidates]);
  const dirty = JSON.stringify(working) !== JSON.stringify(candidates);
  const stale = working.candidates.some(
    (candidate) => candidate.plan.status === "stale",
  );
  const selected =
    working.candidates.find(
      (candidate) => candidate.candidateId === working.selectedCandidateId,
    ) ?? working.candidates[0];
  const selectedIndex = selected
    ? working.candidates.findIndex(
        (candidate) => candidate.candidateId === selected.candidateId,
      )
    : -1;
  const changeCandidate = (
    index: number,
    update: (candidate: Candidate) => Candidate,
  ) =>
    setWorking((current) => ({
      ...current,
      candidates: current.candidates.map((candidate, candidateIndex) =>
        candidateIndex === index ? update(candidate) : candidate,
      ),
    }));
  const changePlan = (
    index: number,
    update: (plan: VisualContentPlan) => VisualContentPlan,
  ) =>
    changeCandidate(index, (candidate) => {
      const wasApproved = candidate.plan.status === "approved";
      const plan = update(candidate.plan);
      return {
        ...candidate,
        plan: {
          ...plan,
          status: wasApproved ? "review_required" : plan.status,
          approvedAt: wasApproved ? undefined : plan.approvedAt,
          updatedAt: new Date().toISOString(),
          elements: wasApproved
            ? plan.elements.map((element) => ({
                ...element,
                userApproved: false,
              }))
            : plan.elements,
        },
      };
    });
  const changeElement = (
    index: number,
    elementIndex: number,
    update: (element: VisualPlanElement) => VisualPlanElement,
  ) =>
    changePlan(index, (plan) => ({
      ...plan,
      elements: plan.elements.map((element, currentIndex) =>
        currentIndex === elementIndex ? update(element) : element,
      ),
    }));
  const selectCandidate = (candidateId: string) =>
    setWorking((current) => ({
      ...current,
      selectedCandidateId: candidateId,
      candidates: current.candidates.map((candidate) =>
        candidate.plan.status === "approved" &&
        candidate.candidateId !== candidateId
          ? {
              ...candidate,
              plan: {
                ...candidate.plan,
                status: "review_required",
                approvedAt: undefined,
                updatedAt: new Date().toISOString(),
                elements: candidate.plan.elements.map((element) => ({
                  ...element,
                  userApproved: false,
                })),
              },
            }
          : candidate,
      ),
    }));
  const persist = async (next: Candidates) => {
    onError(null);
    const parsed = visualPlanCandidatesSchema.safeParse(next);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      onError(
        issue
          ? `${issue.path.join(".")}：${issue.message}`
          : "内容计划不完整，请检查必填字段",
      );
      return;
    }
    setWorking(parsed.data);
    try {
      await onSave(parsed.data);
    } catch (error) {
      onError(error instanceof Error ? error.message : "保存内容计划失败");
    }
  };
  const confirmPlan = () => {
    if (!selected) return;
    const now = new Date().toISOString();
    const next: Candidates = {
      ...working,
      selectedCandidateId: selected.candidateId,
      candidates: working.candidates.map((candidate) => ({
        ...candidate,
        plan:
          candidate.candidateId === selected.candidateId
            ? {
                ...candidate.plan,
                status: "approved",
                approvedAt: now,
                updatedAt: now,
                elements: candidate.plan.elements.map((element) => ({
                  ...element,
                  userApproved: element.enabled,
                })),
              }
            : candidate.plan.status === "approved"
              ? {
                  ...candidate.plan,
                  status: "review_required",
                  approvedAt: undefined,
                  updatedAt: now,
                  elements: candidate.plan.elements.map((element) => ({
                    ...element,
                    userApproved: false,
                  })),
                }
              : candidate.plan,
      })),
    };
    void persist(next);
  };
  const undoConfirm = () => {
    if (!selected || selected.plan.status !== "approved") return;
    const now = new Date().toISOString();
    const next: Candidates = {
      ...working,
      candidates: working.candidates.map((candidate) =>
        candidate.candidateId === selected.candidateId
          ? {
              ...candidate,
              plan: {
                ...candidate.plan,
                status: "review_required",
                approvedAt: undefined,
                updatedAt: now,
                elements: candidate.plan.elements.map((element) => ({
                  ...element,
                  userApproved: false,
                })),
              },
            }
          : candidate,
      ),
    };
    void persist(next);
  };
  const save = async () => persist(working);

  if (!selected || selectedIndex < 0) return null;
  const approved = selected.plan.status === "approved";

  function setBehavior(elementIndex: number, behavior: Behavior) {
    changeElement(selectedIndex, elementIndex, (element) => ({
      ...element,
      behavior,
      staticTreatment:
        behavior === "dynamic"
          ? undefined
          : (element.staticTreatment ?? defaultStatic()),
      motionPlan:
        behavior === "static"
          ? undefined
          : (element.motionPlan ?? defaultMotion()),
    }));
  }
  function moveElement(elementIndex: number, delta: -1 | 1) {
    changePlan(selectedIndex, (plan) => {
      const next = [...plan.elements];
      const target = elementIndex + delta;
      if (target < 0 || target >= next.length) return plan;
      [next[elementIndex], next[target]] = [next[target]!, next[elementIndex]!];
      return {
        ...plan,
        elements: next.map((element, layerOrder) => ({
          ...element,
          layerOrder,
        })),
      };
    });
  }
  function updateMotion(
    elementIndex: number,
    update: (motion: MotionPlan) => MotionPlan,
  ) {
    changeElement(selectedIndex, elementIndex, (element) => ({
      ...element,
      motionPlan: element.motionPlan
        ? update(element.motionPlan)
        : defaultMotion(),
    }));
  }

  return (
    <section className="content-plan-review">
      <div className="content-plan-review-heading">
        <div>
          <span>
            内容审阅 · {working.origin === "song" ? "歌曲方案" : "自由提示词"}
          </span>
          <h3>先确认画面，再进入技术路线</h3>
          <p>
            修改和确认会保存在本机。已确认方案再次编辑后会自动退回复核状态。
          </p>
        </div>
        <div className="content-plan-review-actions">
          {approved ? (
            <button
              type="button"
              className="secondary-button"
              onClick={undoConfirm}
              disabled={disabled || stale || saving}
            >
              <RotateCcw size={14} />
              撤销确认
            </button>
          ) : (
            <button
              type="button"
              className="primary-button"
              onClick={confirmPlan}
              disabled={disabled || stale || saving}
            >
              <Check size={14} />
              确认此方案
            </button>
          )}
          <button
            type="button"
            className={approved ? "primary-button" : "secondary-button"}
            onClick={() => void save()}
            disabled={disabled || stale || saving || !dirty}
          >
            <Save size={14} />
            {saving ? "保存中…" : dirty ? "保存审阅" : "已保存"}
          </button>
        </div>
      </div>
      {stale && (
        <div className="content-plan-stale-note">
          歌曲资料或音乐骨架已更新，请重新规划内容后再编辑或确认。
        </div>
      )}
      <fieldset
        className="content-plan-fieldset"
        disabled={disabled || stale || saving}
      >
        <div className="content-plan-status-row">
          <span
            className={`content-plan-status${approved ? " is-approved" : ""}`}
          >
            {approved ? "内容已确认" : stale ? "来源已变化" : "待审阅"}
          </span>
          <span>
            来源：
            {working.audiomapSource === "audio"
              ? "本机音频分析"
              : working.audiomapSource === "score-reference"
                ? "简谱参考骨架"
                : "自由提示词"}
          </span>
          {dirty && <span>有未保存修改</span>}
        </div>
        <div className="content-plan-tabs" role="tablist" aria-label="内容方案">
          {working.candidates.map((candidate, index) => (
            <button
              type="button"
              role="tab"
              aria-selected={candidate.candidateId === selected.candidateId}
              key={candidate.candidateId}
              onClick={() => selectCandidate(candidate.candidateId)}
            >
              <span>方案 {index + 1}</span>
              <strong>{candidate.name}</strong>
              <small>
                {candidate.distinguishingAxis === "content"
                  ? "画面内容差异"
                  : candidate.distinguishingAxis === "composition"
                    ? "构图差异"
                    : "动效差异"}
              </small>
            </button>
          ))}
        </div>
        <div className="content-plan-candidate-description">
          <span>{selected.distinctionExplanation}</span>
        </div>
        <div className="content-plan-summary-grid">
          {textField(
            "方案名称",
            selected.name,
            (value) =>
              changeCandidate(selectedIndex, (candidate) => ({
                ...candidate,
                name: value,
              })),
            { maxLength: 80 },
          )}
          {textField(
            "方案简介",
            selected.description,
            (value) =>
              changeCandidate(selectedIndex, (candidate) => ({
                ...candidate,
                description: value,
              })),
            { multiline: true, maxLength: 400 },
          )}
          {textField(
            "整体概念",
            selected.plan.overallConcept,
            (value) =>
              changePlan(selectedIndex, (plan) => ({
                ...plan,
                overallConcept: value,
              })),
            { multiline: true, maxLength: 600 },
          )}
          {textField(
            "画面叙事",
            selected.plan.narrative,
            (value) =>
              changePlan(selectedIndex, (plan) => ({
                ...plan,
                narrative: value,
              })),
            { multiline: true, maxLength: 1200 },
          )}
          {textField(
            "情绪与创意依据",
            selected.plan.emotionRationale,
            (value) =>
              changePlan(selectedIndex, (plan) => ({
                ...plan,
                emotionRationale: value,
              })),
            { multiline: true, maxLength: 500 },
          )}
        </div>
        <div className="content-plan-composition">
          <strong>构图与环境</strong>
          {textField(
            "焦点",
            selected.plan.composition.focalPoint,
            (value) =>
              changePlan(selectedIndex, (plan) => ({
                ...plan,
                composition: { ...plan.composition, focalPoint: value },
              })),
            { maxLength: 240 },
          )}
          {textField(
            "环境",
            selected.plan.composition.environment,
            (value) =>
              changePlan(selectedIndex, (plan) => ({
                ...plan,
                composition: { ...plan.composition, environment: value },
              })),
            { maxLength: 400 },
          )}
          {textField(
            "构图",
            selected.plan.composition.framing,
            (value) =>
              changePlan(selectedIndex, (plan) => ({
                ...plan,
                composition: { ...plan.composition, framing: value },
              })),
            { maxLength: 240 },
          )}
          {textField(
            "色彩方向",
            selected.plan.composition.paletteDirection,
            (value) =>
              changePlan(selectedIndex, (plan) => ({
                ...plan,
                composition: { ...plan.composition, paletteDirection: value },
              })),
            { maxLength: 240 },
          )}
        </div>
        <div className="content-plan-elements-heading">
          <div>
            <strong>画面元素</strong>
            <small>
              {
                selected.plan.elements.filter((element) => element.enabled)
                  .length
              }{" "}
              个启用 · 按图层顺序排列
            </small>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              changePlan(selectedIndex, (plan) => ({
                ...plan,
                elements: [
                  ...plan.elements,
                  {
                    elementId: globalThis.crypto.randomUUID(),
                    role: "decoration",
                    contentDescription: "新增的画面元素",
                    visualPriority: 3,
                    layerOrder: plan.elements.length,
                    placement: "画面中部",
                    behavior: "static",
                    enabled: true,
                    staticTreatment: defaultStatic(),
                    userApproved: false,
                  },
                ],
              }))
            }
            disabled={disabled || selected.plan.elements.length >= 8}
          >
            <Plus size={14} />
            添加元素
          </button>
        </div>
        <div className="content-plan-elements">
          {selected.plan.elements.map((element, elementIndex) => (
            <article
              className={`content-plan-element${element.enabled ? "" : " is-disabled"}`}
              key={element.elementId}
            >
              <div className="content-plan-element-heading">
                <div>
                  <span>图层 {elementIndex + 1}</span>
                  <strong>{roles[element.role]}</strong>
                </div>
                <div className="content-plan-element-actions">
                  <button
                    type="button"
                    title="上移图层"
                    aria-label="上移图层"
                    onClick={() => moveElement(elementIndex, -1)}
                    disabled={elementIndex === 0 || disabled}
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    title="下移图层"
                    aria-label="下移图层"
                    onClick={() => moveElement(elementIndex, 1)}
                    disabled={
                      elementIndex === selected.plan.elements.length - 1 ||
                      disabled
                    }
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button
                    type="button"
                    title="删除元素"
                    aria-label="删除元素"
                    onClick={() =>
                      changePlan(selectedIndex, (plan) => ({
                        ...plan,
                        elements: plan.elements
                          .filter((_, index) => index !== elementIndex)
                          .map((item, layerOrder) => ({ ...item, layerOrder })),
                      }))
                    }
                    disabled={selected.plan.elements.length <= 1 || disabled}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              <div className="content-plan-element-fields">
                <label>
                  画面职责
                  <select
                    value={element.role}
                    onChange={(event) =>
                      changeElement(selectedIndex, elementIndex, (item) => ({
                        ...item,
                        role: event.target.value as Role,
                      }))
                    }
                  >
                    {Object.entries(roles).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  表现方式
                  <select
                    value={element.behavior}
                    onChange={(event) =>
                      setBehavior(elementIndex, event.target.value as Behavior)
                    }
                  >
                    {Object.entries(behaviors).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  视觉优先级
                  <select
                    value={element.visualPriority}
                    onChange={(event) =>
                      changeElement(selectedIndex, elementIndex, (item) => ({
                        ...item,
                        visualPriority: Number(event.target.value),
                      }))
                    }
                  >
                    {[1, 2, 3, 4, 5].map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                {textField(
                  "画面位置",
                  element.placement,
                  (value) =>
                    changeElement(selectedIndex, elementIndex, (item) => ({
                      ...item,
                      placement: value,
                    })),
                  { maxLength: 240 },
                )}
                {textField(
                  "元素内容",
                  element.contentDescription,
                  (value) =>
                    changeElement(selectedIndex, elementIndex, (item) => ({
                      ...item,
                      contentDescription: value,
                    })),
                  { multiline: true, maxLength: 800 },
                )}
                <label className="content-plan-enabled">
                  <input
                    type="checkbox"
                    checked={element.enabled}
                    onChange={(event) =>
                      changeElement(selectedIndex, elementIndex, (item) => ({
                        ...item,
                        enabled: event.target.checked,
                      }))
                    }
                  />
                  在方案中启用
                </label>
              </div>
              {(element.behavior === "static" ||
                element.behavior === "hybrid") &&
                element.staticTreatment && (
                  <div className="content-plan-subsection">
                    <strong>静态素材与制作</strong>
                    <label>
                      准备方式
                      <select
                        value={element.staticTreatment.preparation}
                        onChange={(event) =>
                          changeElement(
                            selectedIndex,
                            elementIndex,
                            (item) => ({
                              ...item,
                              staticTreatment: {
                                ...item.staticTreatment!,
                                preparation: event.target
                                  .value as StaticTreatment["preparation"],
                              },
                            }),
                          )
                        }
                      >
                        {Object.entries(preparations).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    {textField(
                      "制作说明",
                      element.staticTreatment.description,
                      (value) =>
                        changeElement(selectedIndex, elementIndex, (item) => ({
                          ...item,
                          staticTreatment: {
                            ...item.staticTreatment!,
                            description: value,
                          },
                        })),
                      { multiline: true, maxLength: 500 },
                    )}
                    {element.staticTreatment.preparation ===
                      "existing_local_asset" &&
                      textField(
                        "素材键",
                        element.staticTreatment.assetKey ?? "",
                        (value) =>
                          changeElement(
                            selectedIndex,
                            elementIndex,
                            (item) => ({
                              ...item,
                              staticTreatment: {
                                ...item.staticTreatment!,
                                assetKey: value,
                              },
                            }),
                          ),
                      )}
                    {element.staticTreatment.preparation ===
                      "generated_image" &&
                      textField(
                        "图片提示词",
                        element.staticTreatment.imagePrompt ?? "",
                        (value) =>
                          changeElement(
                            selectedIndex,
                            elementIndex,
                            (item) => ({
                              ...item,
                              staticTreatment: {
                                ...item.staticTreatment!,
                                imagePrompt: value,
                              },
                            }),
                          ),
                        { multiline: true, rows: 3, maxLength: 1200 },
                      )}
                    <label className="content-plan-enabled">
                      <input
                        type="checkbox"
                        checked={element.staticTreatment.required}
                        onChange={(event) =>
                          changeElement(
                            selectedIndex,
                            elementIndex,
                            (item) => ({
                              ...item,
                              staticTreatment: {
                                ...item.staticTreatment!,
                                required: event.target.checked,
                              },
                            }),
                          )
                        }
                      />
                      此素材为渲染必需
                    </label>
                  </div>
                )}
              {(element.behavior === "dynamic" ||
                element.behavior === "hybrid") &&
                element.motionPlan && (
                  <div className="content-plan-subsection">
                    <strong>运动与循环</strong>
                    <div className="content-plan-motion-grid">
                      {textField(
                        "起始状态",
                        element.motionPlan.startState,
                        (value) =>
                          updateMotion(elementIndex, (motion) => ({
                            ...motion,
                            startState: value,
                          })),
                        { multiline: true },
                      )}
                      {textField(
                        "运动方式",
                        element.motionPlan.movement,
                        (value) =>
                          updateMotion(elementIndex, (motion) => ({
                            ...motion,
                            movement: value,
                          })),
                        { multiline: true },
                      )}
                      {textField(
                        "方向或轨迹",
                        element.motionPlan.directionOrTrajectory,
                        (value) =>
                          updateMotion(elementIndex, (motion) => ({
                            ...motion,
                            directionOrTrajectory: value,
                          })),
                      )}
                      <label>
                        速度或周期
                        <div className="content-plan-inline-input">
                          <input
                            type="number"
                            min="0.01"
                            step={
                              element.motionPlan.speedOrPeriod.unit === "frames"
                                ? "1"
                                : "0.01"
                            }
                            value={element.motionPlan.speedOrPeriod.value}
                            onChange={(event) =>
                              updateMotion(elementIndex, (motion) => ({
                                ...motion,
                                speedOrPeriod: {
                                  ...motion.speedOrPeriod,
                                  value: Number(event.target.value),
                                },
                              }))
                            }
                          />
                          <select
                            value={element.motionPlan.speedOrPeriod.unit}
                            onChange={(event) =>
                              updateMotion(elementIndex, (motion) => ({
                                ...motion,
                                speedOrPeriod: {
                                  ...motion.speedOrPeriod,
                                  unit: event.target
                                    .value as MotionPlan["speedOrPeriod"]["unit"],
                                },
                              }))
                            }
                          >
                            <option value="frames">帧</option>
                            <option value="seconds">秒</option>
                            <option
                              value="beats"
                              disabled={
                                working.origin !== "song" ||
                                working.audiomapSource !== "audio"
                              }
                            >
                              节拍
                            </option>
                          </select>
                        </div>
                      </label>
                      {textField(
                        "运动幅度描述",
                        element.motionPlan.amplitude.description,
                        (value) =>
                          updateMotion(elementIndex, (motion) => ({
                            ...motion,
                            amplitude: {
                              ...motion.amplitude,
                              description: value,
                            },
                          })),
                        { multiline: true },
                      )}
                      <label>
                        幅度数值
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={element.motionPlan.amplitude.value}
                          onChange={(event) =>
                            updateMotion(elementIndex, (motion) => ({
                              ...motion,
                              amplitude: {
                                ...motion.amplitude,
                                value: Number(event.target.value),
                              },
                            }))
                          }
                        />
                      </label>
                      {textField(
                        "出现方式",
                        element.motionPlan.appearance,
                        (value) =>
                          updateMotion(elementIndex, (motion) => ({
                            ...motion,
                            appearance: value,
                          })),
                      )}
                      {textField(
                        "消失方式",
                        element.motionPlan.disappearance,
                        (value) =>
                          updateMotion(elementIndex, (motion) => ({
                            ...motion,
                            disappearance: value,
                          })),
                      )}
                      <label>
                        循环秒数
                        <input
                          type="number"
                          min="0.1"
                          max="60"
                          step="0.1"
                          value={element.motionPlan.loopDurationSeconds}
                          onChange={(event) =>
                            updateMotion(elementIndex, (motion) => {
                              const frames = Math.max(
                                1,
                                Math.round(
                                  Number(event.target.value) * motion.loopFps,
                                ),
                              );
                              return {
                                ...motion,
                                loopDurationSeconds: frames / motion.loopFps,
                                loopFrames: frames,
                              };
                            })
                          }
                        />
                      </label>
                      <label>
                        循环帧率
                        <select
                          value={element.motionPlan.loopFps}
                          onChange={(event) =>
                            updateMotion(elementIndex, (motion) => {
                              const fps = Number(
                                event.target.value,
                              ) as MotionPlan["loopFps"];
                              const frames = Math.max(
                                1,
                                Math.round(motion.loopDurationSeconds * fps),
                              );
                              return {
                                ...motion,
                                loopFps: fps,
                                loopFrames: frames,
                                loopDurationSeconds: frames / fps,
                              };
                            })
                          }
                        >
                          {[24, 25, 30, 60].map((fps) => (
                            <option key={fps} value={fps}>
                              {fps} fps
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        循环帧数
                        <input
                          type="number"
                          min="1"
                          max="3600"
                          value={element.motionPlan.loopFrames}
                          onChange={(event) =>
                            updateMotion(elementIndex, (motion) => {
                              const frames = Math.max(
                                1,
                                Number(event.target.value),
                              );
                              return {
                                ...motion,
                                loopFrames: frames,
                                loopDurationSeconds: frames / motion.loopFps,
                              };
                            })
                          }
                        />
                      </label>
                      <label>
                        闭合方式
                        <select
                          value={element.motionPlan.closure.strategy}
                          onChange={(event) =>
                            updateMotion(elementIndex, (motion) => ({
                              ...motion,
                              closure: {
                                ...motion.closure,
                                strategy: event.target
                                  .value as MotionPlan["closure"]["strategy"],
                              },
                            }))
                          }
                        >
                          {Object.entries(closures).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="content-plan-motion-wide">
                        {textField(
                          "接缝处理说明",
                          element.motionPlan.closure.seamAvoidance,
                          (value) =>
                            updateMotion(elementIndex, (motion) => ({
                              ...motion,
                              closure: {
                                ...motion.closure,
                                seamAvoidance: value,
                              },
                            })),
                          { multiline: true, maxLength: 400 },
                        )}
                      </div>
                    </div>
                    <details className="content-plan-audio-details">
                      <summary>
                        {element.motionPlan.audioResponse
                          ? "编辑音频响应"
                          : "添加音频响应（仅真实音频）"}
                      </summary>
                      {element.motionPlan.audioResponse ? (
                        <div className="content-plan-motion-grid">
                          <label>
                            响应依据
                            <select
                              value={element.motionPlan.audioResponse.basis}
                              onChange={(event) =>
                                updateMotion(elementIndex, (motion) => ({
                                  ...motion,
                                  audioResponse: {
                                    ...motion.audioResponse!,
                                    basis: event.target.value as NonNullable<
                                      MotionPlan["audioResponse"]
                                    >["basis"],
                                  },
                                }))
                              }
                            >
                              <option value="beats">节拍</option>
                              <option value="sections">段落</option>
                              <option value="energy">能量曲线</option>
                            </select>
                          </label>
                          {textField(
                            "段落 ID（逗号分隔）",
                            (
                              element.motionPlan.audioResponse.sectionIds ?? []
                            ).join(", "),
                            (value) =>
                              updateMotion(elementIndex, (motion) => ({
                                ...motion,
                                audioResponse: {
                                  ...motion.audioResponse!,
                                  sectionIds: value
                                    .split(",")
                                    .map((id) => id.trim())
                                    .filter(Boolean),
                                },
                              })),
                          )}
                          {availableSectionIds.length > 0 && (
                            <small className="content-plan-audio-helper">
                              可用段落：{availableSectionIds.join("、")}
                            </small>
                          )}
                          {textField(
                            "响应描述",
                            element.motionPlan.audioResponse.description,
                            (value) =>
                              updateMotion(elementIndex, (motion) => ({
                                ...motion,
                                audioResponse: {
                                  ...motion.audioResponse!,
                                  description: value,
                                },
                              })),
                            { multiline: true },
                          )}
                          <button
                            type="button"
                            className="text-action"
                            onClick={() =>
                              updateMotion(elementIndex, (motion) => ({
                                ...motion,
                                audioResponse: undefined,
                              }))
                            }
                          >
                            移除音频响应
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="text-action"
                          disabled={
                            working.origin !== "song" ||
                            working.audiomapSource !== "audio"
                          }
                          onClick={() =>
                            updateMotion(elementIndex, (motion) => ({
                              ...motion,
                              audioResponse: {
                                basis: "energy",
                                description:
                                  "依据本机分析的能量曲线调整运动幅度。",
                              },
                            }))
                          }
                        >
                          添加响应映射
                        </button>
                      )}
                    </details>
                  </div>
                )}
            </article>
          ))}
        </div>
        {approved && (
          <div className="content-plan-approved-note">
            <Check size={15} />
            此方案已确认；技术路线和素材还需后续单独审阅。
          </div>
        )}
      </fieldset>
    </section>
  );
}
