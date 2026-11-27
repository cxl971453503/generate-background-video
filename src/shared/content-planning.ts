import { z } from "zod";
import { dominantEmotionSchema } from "./visual-spec";
import type { AudioMap } from "./visual-spec";
import {
  visualContentPlanSchema,
  visualPlanElementShapeSchema,
} from "./visual-content-plan";
import type {
  VisualContentPlan,
  VisualPlanElement,
} from "./visual-content-plan";
import type { SongProfile } from "./domain";

export const EMOTION_ADVISOR_PROMPT_VERSION = "emotion-advisor-v1" as const;
export const VISUAL_DIRECTOR_PROMPT_VERSION = "visual-director-v1" as const;
export const EMOTION_PROFILE_SCHEMA_VERSION =
  "evidence-emotion-profile-v1" as const;
export const VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION =
  "visual-plan-candidate-v1" as const;
export const VISUAL_CONTENT_PLAN_SCHEMA_VERSION =
  "visual-content-plan-v1" as const;

const sceneOrMaterialTerms = [
  "建筑",
  "礼拜",
  "教堂",
  "教会",
  "祷告空间",
  "室内",
  "空间背景",
  "房间",
  "墙面",
  "石质",
  "石墙",
  "地面",
  "地板",
  "高窗",
  "拱窗",
  "城市",
  "街道",
  "山脉",
  "海岸",
  "沙滩",
  "森林",
  "海面",
  "湖面",
  "河流",
  "自然景观",
  "风景",
  "地平线",
  "云层",
  "山坡",
  "人物",
  "人像",
  "剪影人物",
  "动物",
  "鸟类",
  "建筑物",
  "房屋",
  "船只",
  "光束",
  "晨光",
  "阳光",
  "月光",
  "体积光",
  "复杂光影",
  "真实材质",
  "石材纹理",
  "木纹",
  "水面反光",
  "写实",
  "摄影质感",
  "电影感",
  "church",
  "chapel",
  "cathedral",
  "prayer room",
  "interior scene",
  "stone wall",
  "stone texture",
  "high window",
  "city street",
  "mountain range",
  "coastline",
  "beach",
  "forest",
  "ocean",
  "lake",
  "river",
  "landscape",
  "horizon",
  "cloudscape",
  "hillside",
  "portrait",
  "silhouette of a person",
  "human figure",
  "animal",
  "bird",
  "building",
  "house",
  "boat",
  "light beam",
  "sunlight",
  "moonlight",
  "volumetric light",
  "complex lighting",
  "realistic material",
  "water reflection",
  "photorealistic",
  "cinematic lighting",
];

function containsConcreteSceneTerm(value: string): boolean {
  const normalized = value
    .toLocaleLowerCase()
    .split(/[，,。；;、\n]+/u)
    .filter(
      (clause) =>
        !/(?:不包含|不模拟|不出现|不含|不会|没有|避免|禁止|不要|并非|不是|without|\bno\b|\bnot\b|avoid|exclude)/iu.test(
          clause,
        ),
    )
    .join(" ");
  return sceneOrMaterialTerms.some((term) =>
    normalized.includes(term.toLocaleLowerCase()),
  );
}

/** 检查内容方案是否把当前模板原语无法表达的具体场景误选为模板图形。 */
type MediaPlanningCandidate = {
  elements: Array<
    Pick<
      VisualPlanElement,
      | "role"
      | "behavior"
      | "contentDescription"
      | "staticTreatment"
      | "placement"
      | "motionPlan"
    >
  >;
  overallConcept?: string;
  composition?: { environment: string };
};

export function validateVisualPlanMediaPlanning(
  plans: MediaPlanningCandidate[],
): string[] {
  const issues: string[] = [];
  plans.forEach((plan, planIndex) => {
    plan.elements.forEach((element, elementIndex) => {
      const treatment = element.staticTreatment;
      const text = [
        element.contentDescription,
        treatment?.description,
        element.placement,
      ]
        .filter(Boolean)
        .join(" ");
      const sceneText =
        element.role === "background" || element.role === "environment"
          ? [text, plan.overallConcept, plan.composition?.environment]
              .filter(Boolean)
              .join(" ")
          : text;
      const prefix = plans.length > 1 ? `候选 ${planIndex + 1} ` : "";
      const elementLabel = `${prefix}元素 ${elementIndex + 1}「${element.contentDescription.slice(0, 80)}」`;
      if (
        element.behavior !== "static" &&
        (element.role === "background" || element.role === "environment") &&
        containsConcreteSceneTerm(sceneText)
      ) {
        issues.push(
          `${elementLabel}包含需要先固定呈现的具体场景；请拆分为 generated_image 静态背景和独立、受支持的模板动效层。`,
        );
      }
      if (
        treatment?.preparation === "template_primitive" &&
        containsConcreteSceneTerm(sceneText) &&
        (element.role === "background" ||
          element.role === "environment" ||
          /人物|人像|剪影人物|动物|鸟类|房屋|建筑物|船只|portrait|human figure|silhouette of a person|building|house|animal|bird|boat/i.test(
            text,
          ))
      ) {
        issues.push(
          `${elementLabel}描述了具体场景或复杂材质，不能使用模板图形；请改为 generated_image，并提供 imagePrompt。`,
        );
      }
      const motionText = element.motionPlan?.movement ?? "";
      const unsupportedDynamicLight =
        element.behavior !== "static" &&
        containsConcreteSceneTerm(motionText) &&
        /光束|光柱|体积光|晨光穿过|光影.*摆动|潮汐|浪涌|sunbeam|light beam|volumetric light|tide|surging wave/i.test(
          motionText,
        );
      if (unsupportedDynamicLight) {
        issues.push(
          `${elementLabel}包含当前原语无法实现的具体光影或自然运动；请将其作为静态生成图片的一部分，并只保留模板支持的粒子、光带或涟漪动效。`,
        );
      }
    });
  });
  return issues;
}

export const emotionEvidenceSchema = z
  .object({
    evidenceId: z.string().trim().min(1).max(100),
    sourceRef: z.string().trim().min(1).max(180),
    observedValue: z.union([z.string().max(1000), z.number().finite()]),
  })
  .strict();

export const emotionInterpretationSchema = z
  .object({
    interpretationId: z.string().trim().min(1).max(100),
    statement: z.string().trim().min(4).max(360),
    evidenceIds: z.array(z.string().trim().min(1).max(100)).min(1).max(12),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export const sectionEmotionInterpretationSchema = z
  .object({
    sectionId: z.string().trim().min(1).max(100),
    intent: z.string().trim().min(2).max(240),
    evidenceIds: z.array(z.string().trim().min(1).max(100)).min(1).max(12),
    confidence: z.number().min(0).max(1),
  })
  .strict();

const emotionProfileBodySchema = z
  .object({
    summary: z.string().trim().max(360),
    valence: z.number().min(-1).max(1).nullable(),
    arousal: z.number().min(-1).max(1).nullable(),
    dominantEmotions: z.array(dominantEmotionSchema).max(3),
    evidence: z.array(emotionEvidenceSchema).max(40),
    interpretations: z.array(emotionInterpretationSchema).max(24),
    sectionInterpretations: z
      .array(sectionEmotionInterpretationSchema)
      .max(100),
    confidence: z.number().min(0).max(1),
    abstainReason: z.string().trim().max(240).optional(),
  })
  .strict();

function refineEmotionProfile(
  profile: z.infer<typeof emotionProfileBodySchema>,
  context: z.RefinementCtx,
) {
  const evidenceIds = new Set<string>();
  profile.evidence.forEach((evidence, index) => {
    if (evidenceIds.has(evidence.evidenceId))
      context.addIssue({
        code: "custom",
        path: ["evidence", index, "evidenceId"],
        message: "证据 ID 必须唯一",
      });
    evidenceIds.add(evidence.evidenceId);
  });
  const interpretationIds = new Set<string>();
  profile.interpretations.forEach((interpretation, index) => {
    if (interpretationIds.has(interpretation.interpretationId))
      context.addIssue({
        code: "custom",
        path: ["interpretations", index, "interpretationId"],
        message: "解释 ID 必须唯一",
      });
    interpretationIds.add(interpretation.interpretationId);
    for (const evidenceId of interpretation.evidenceIds) {
      if (!evidenceIds.has(evidenceId))
        context.addIssue({
          code: "custom",
          path: ["interpretations", index, "evidenceIds"],
          message: `引用了不存在的证据 ${evidenceId}`,
        });
    }
  });
  profile.sectionInterpretations.forEach((interpretation, index) => {
    for (const evidenceId of interpretation.evidenceIds) {
      if (!evidenceIds.has(evidenceId))
        context.addIssue({
          code: "custom",
          path: ["sectionInterpretations", index, "evidenceIds"],
          message: `引用了不存在的证据 ${evidenceId}`,
        });
    }
  });
  if (profile.confidence < 0.35 && !profile.abstainReason) {
    context.addIssue({
      code: "custom",
      path: ["abstainReason"],
      message: "低置信度画像必须说明保留判断的原因",
    });
  }
  const hasEmotionJudgment =
    profile.valence !== null ||
    profile.arousal !== null ||
    profile.dominantEmotions.length > 0 ||
    profile.summary.length > 0;
  if (hasEmotionJudgment && profile.interpretations.length === 0) {
    context.addIssue({
      code: "custom",
      path: ["interpretations"],
      message: "情绪判断必须作为解释记录，并引用对应证据",
    });
  }
  if (profile.evidence.length === 0 && profile.interpretations.length > 0) {
    context.addIssue({
      code: "custom",
      path: ["evidence"],
      message: "解释性判断不能缺少来源证据",
    });
  }
  if (
    profile.evidence.length === 0 &&
    (profile.confidence >= 0.35 ||
      profile.valence !== null ||
      profile.arousal !== null ||
      profile.dominantEmotions.length > 0)
  ) {
    context.addIssue({
      code: "custom",
      path: ["confidence"],
      message: "没有可核对来源时必须保持低置信并拒绝推断情绪",
    });
  }
}

/** 模型只接收此正文结构；版本和来源元数据由本地附加。 */
export const emotionAdvisorResponseSchema =
  emotionProfileBodySchema.superRefine(refineEmotionProfile);

export const evidenceBasedEmotionProfileSchema = emotionProfileBodySchema
  .extend({
    version: z.literal(1),
    promptVersion: z.literal(EMOTION_ADVISOR_PROMPT_VERSION),
    schemaVersion: z.literal(EMOTION_PROFILE_SCHEMA_VERSION),
    sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
  .superRefine(refineEmotionProfile);

const visualPlanElementDraftSchema = visualPlanElementShapeSchema
  .omit({ elementId: true, enabled: true, userApproved: true })
  .superRefine((element, context) => {
    if (
      (element.behavior === "static" || element.behavior === "hybrid") &&
      !element.staticTreatment
    ) {
      context.addIssue({
        code: "custom",
        path: ["staticTreatment"],
        message: "静态或混合元素必须声明静态素材/制作方式",
      });
    }
    if (
      (element.behavior === "dynamic" || element.behavior === "hybrid") &&
      !element.motionPlan
    ) {
      context.addIssue({
        code: "custom",
        path: ["motionPlan"],
        message: "动态或混合元素必须声明运动、周期和循环闭合方式",
      });
    }
    if (element.behavior === "static" && element.motionPlan) {
      context.addIssue({
        code: "custom",
        path: ["motionPlan"],
        message: "纯静态元素不能包含动态计划",
      });
    }
    if (element.behavior === "dynamic" && element.staticTreatment) {
      context.addIssue({
        code: "custom",
        path: ["staticTreatment"],
        message: "纯动态元素不能包含静态素材计划",
      });
    }
  });

export const visualDirectorCandidateResponseSchema = z
  .object({
    candidateId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().min(8).max(400),
    distinguishingAxis: z.enum(["content", "composition", "motion"]),
    distinctionExplanation: z.string().trim().min(8).max(360),
    plan: z
      .object({
        overallConcept: z.string().trim().min(8).max(600),
        narrative: z.string().trim().min(8).max(1200),
        composition: visualContentPlanSchema.shape.composition,
        emotionRationale: z.string().trim().min(4).max(500),
        elements: z.array(visualPlanElementDraftSchema).min(1).max(8),
      })
      .strict(),
  })
  .strict()
  .superRefine((candidate, context) => {
    const ids = new Set<number>();
    candidate.plan.elements.forEach((element, index) => {
      if (ids.has(element.layerOrder))
        context.addIssue({
          code: "custom",
          path: ["plan", "elements", index, "layerOrder"],
          message: "图层顺序不能重复",
        });
      ids.add(element.layerOrder);
    });
  });

export const visualDirectorResponseSchema = z
  .object({
    candidates: z.array(visualDirectorCandidateResponseSchema).length(3),
  })
  .strict()
  .superRefine((result, context) => {
    const candidateIds = new Set<string>();
    const plans = new Set<string>();
    result.candidates.forEach((candidate, index) => {
      if (candidateIds.has(candidate.candidateId))
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "candidateId"],
          message: "候选 ID 必须唯一",
        });
      candidateIds.add(candidate.candidateId);
      const signature = substantiveDraftSignature(candidate);
      if (plans.has(signature))
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "plan"],
          message: "候选方案不能只更换名称或配色，必须改变内容、构图或动效",
        });
      plans.add(signature);
      if (
        index > 0 &&
        arePlansSubstantivelySimilar(candidate.plan, result.candidates[0]!.plan)
      ) {
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "plan"],
          message: "该候选与第一个方案在内容、构图和动效上都过于相似",
        });
      }
      if (
        index > 1 &&
        arePlansSubstantivelySimilar(candidate.plan, result.candidates[1]!.plan)
      ) {
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "plan"],
          message: "该候选与第二个方案在内容、构图和动效上都过于相似",
        });
      }
      const competingPlans = result.candidates
        .filter((_, candidateIndex) => candidateIndex !== index)
        .map((item) => item.plan);
      if (
        competingPlans.length &&
        competingPlans.every(
          (plan) =>
            planAxisSimilarity(
              candidate.plan,
              plan,
              candidate.distinguishingAxis,
            ) > 0.82,
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "distinguishingAxis"],
          message: "声明的差异维度与实际内容、构图或动效差异不匹配",
        });
      }
    });
  })
  .superRefine((result, context) => {
    validateVisualPlanMediaPlanning(
      result.candidates.map((candidate) => candidate.plan),
    ).forEach((message) => {
      context.addIssue({ code: "custom", path: ["candidates"], message });
    });
  });

export const visualPlanCandidateSchema = z
  .object({
    candidateId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().min(8).max(400),
    distinguishingAxis: z.enum(["content", "composition", "motion"]),
    distinctionExplanation: z.string().trim().min(8).max(360),
    plan: visualContentPlanSchema,
  })
  .strict();

export const visualPlanCandidatesSchema = z
  .object({
    version: z.literal(1),
    origin: z.enum(["song", "prompt"]),
    audiomapSource: z.enum(["audio", "score-reference"]).optional(),
    selectedCandidateId: z.string().trim().min(1).max(100).optional(),
    promptVersion: z.literal(VISUAL_DIRECTOR_PROMPT_VERSION),
    schemaVersion: z.literal(VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION),
    sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    candidates: z.array(visualPlanCandidateSchema).length(3),
  })
  .strict()
  .superRefine((result, context) => {
    const candidateIds = new Set<string>();
    let approvedCount = 0;
    result.candidates.forEach((candidate, index) => {
      if (candidateIds.has(candidate.candidateId))
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "candidateId"],
          message: "候选 ID 必须唯一",
        });
      candidateIds.add(candidate.candidateId);
      if (candidate.plan.sourceFingerprint !== result.sourceFingerprint)
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "plan", "sourceFingerprint"],
          message: "候选计划来源指纹与本批次不一致",
        });
      if (candidate.plan.promptVersion !== VISUAL_DIRECTOR_PROMPT_VERSION)
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "plan", "promptVersion"],
          message: "候选计划提示词版本与本批次不一致",
        });
      if (candidate.plan.schemaVersion !== VISUAL_CONTENT_PLAN_SCHEMA_VERSION)
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "plan", "schemaVersion"],
          message: "候选计划 Schema 版本与本批次不一致",
        });
      if (candidate.plan.origin !== result.origin)
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "plan", "origin"],
          message: "候选计划来源与本批次不一致",
        });
      if (candidate.plan.audiomapSource !== result.audiomapSource)
        context.addIssue({
          code: "custom",
          path: ["candidates", index, "plan", "audiomapSource"],
          message: "候选计划的音乐来源与本批次不一致",
        });
      if (candidate.plan.status === "approved") {
        approvedCount += 1;
        if (result.selectedCandidateId !== candidate.candidateId) {
          context.addIssue({
            code: "custom",
            path: ["candidates", index, "plan", "status"],
            message: "只有当前选中方案可以处于已确认状态",
          });
        }
        if (
          !candidate.plan.approvedAt ||
          candidate.plan.elements.some(
            (element) => element.enabled && !element.userApproved,
          )
        ) {
          context.addIssue({
            code: "custom",
            path: ["candidates", index, "plan", "approvedAt"],
            message: "已确认方案必须记录确认时间，并确认所有启用的元素",
          });
        }
      }
    });
    if (
      result.selectedCandidateId &&
      !candidateIds.has(result.selectedCandidateId)
    ) {
      context.addIssue({
        code: "custom",
        path: ["selectedCandidateId"],
        message: "选中的候选方案不存在",
      });
    }
    if (approvedCount > 1)
      context.addIssue({
        code: "custom",
        path: ["candidates"],
        message: "同一批内容计划只能确认一个方案",
      });
    if (result.origin === "song" && !result.audiomapSource)
      context.addIssue({
        code: "custom",
        path: ["audiomapSource"],
        message: "歌曲计划必须标明音频或简谱参考来源",
      });
    if (result.origin === "prompt" && result.audiomapSource)
      context.addIssue({
        code: "custom",
        path: ["audiomapSource"],
        message: "自由提示词计划不能声明歌曲音频来源",
      });
  });

export type EmotionEvidence = z.infer<typeof emotionEvidenceSchema>;
export type EmotionAdvisorResponse = z.infer<
  typeof emotionAdvisorResponseSchema
>;
export type EvidenceBasedEmotionProfile = z.infer<
  typeof evidenceBasedEmotionProfileSchema
>;
export type VisualPlanCandidate = z.infer<typeof visualPlanCandidateSchema>;
export type VisualPlanCandidates = z.infer<typeof visualPlanCandidatesSchema>;
export type VisualDirectorCandidateResponse = z.infer<
  typeof visualDirectorCandidateResponseSchema
>;
export type VisualDirectorResponse = z.infer<
  typeof visualDirectorResponseSchema
>;

export interface PlanningPromptSnapshot {
  origin: "song" | "prompt";
  sourceFingerprint: string;
  emotionPromptVersion?: typeof EMOTION_ADVISOR_PROMPT_VERSION;
  emotionSchemaVersion?: typeof EMOTION_PROFILE_SCHEMA_VERSION;
  visualPromptVersion: typeof VISUAL_DIRECTOR_PROMPT_VERSION;
  visualSchemaVersion: typeof VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION;
  contentPlanSchemaVersion: typeof VISUAL_CONTENT_PLAN_SCHEMA_VERSION;
  model: string;
  generatedAt: string;
}

export const planningPromptSnapshotSchema = z
  .object({
    origin: z.enum(["song", "prompt"]),
    sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    emotionPromptVersion: z.literal(EMOTION_ADVISOR_PROMPT_VERSION).optional(),
    emotionSchemaVersion: z.literal(EMOTION_PROFILE_SCHEMA_VERSION).optional(),
    visualPromptVersion: z.literal(VISUAL_DIRECTOR_PROMPT_VERSION),
    visualSchemaVersion: z.literal(VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION),
    contentPlanSchemaVersion: z.literal(VISUAL_CONTENT_PLAN_SCHEMA_VERSION),
    model: z.string().trim().min(1).max(160),
    generatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .superRefine((snapshot, context) => {
    if (
      snapshot.origin === "song" &&
      (!snapshot.emotionPromptVersion || !snapshot.emotionSchemaVersion)
    ) {
      context.addIssue({
        code: "custom",
        path: ["emotionPromptVersion"],
        message: "歌曲计划快照必须同时记录情绪顾问与其 Schema 版本",
      });
    }
    if (
      snapshot.origin === "prompt" &&
      (snapshot.emotionPromptVersion || snapshot.emotionSchemaVersion)
    ) {
      context.addIssue({
        code: "custom",
        path: ["emotionPromptVersion"],
        message: "自由提示词快照不能包含歌曲情绪顾问版本",
      });
    }
  });

export const songVisualContentDraftsSchema = z
  .object({
    emotionProfile: evidenceBasedEmotionProfileSchema,
    candidates: visualPlanCandidatesSchema,
    promptSnapshot: planningPromptSnapshotSchema,
  })
  .strict()
  .superRefine((drafts, context) => {
    if (
      drafts.promptSnapshot.origin !== "song" ||
      drafts.candidates.origin !== "song"
    ) {
      context.addIssue({
        code: "custom",
        path: ["promptSnapshot", "origin"],
        message: "歌曲内容草案的来源类型不正确",
      });
    }
    if (
      drafts.emotionProfile.sourceFingerprint !==
        drafts.candidates.sourceFingerprint ||
      drafts.candidates.sourceFingerprint !==
        drafts.promptSnapshot.sourceFingerprint
    ) {
      context.addIssue({
        code: "custom",
        path: ["promptSnapshot", "sourceFingerprint"],
        message: "情绪画像、内容候选和提示词快照必须使用同一来源指纹",
      });
    }
  });

export interface SongVisualContentDrafts {
  emotionProfile: EvidenceBasedEmotionProfile;
  candidates: VisualPlanCandidates;
  promptSnapshot: PlanningPromptSnapshot;
}

export function createEmotionProfileSnapshot(
  response: EmotionAdvisorResponse,
  sourceFingerprint: string,
): EvidenceBasedEmotionProfile {
  return evidenceBasedEmotionProfileSchema.parse({
    ...response,
    version: 1,
    promptVersion: EMOTION_ADVISOR_PROMPT_VERSION,
    schemaVersion: EMOTION_PROFILE_SCHEMA_VERSION,
    sourceFingerprint,
  });
}

export function createPlanningPromptSnapshot(
  sourceFingerprint: string,
  model: string,
  generatedAt = new Date().toISOString(),
): PlanningPromptSnapshot {
  return planningPromptSnapshotSchema.parse({
    origin: "song",
    sourceFingerprint,
    emotionPromptVersion: EMOTION_ADVISOR_PROMPT_VERSION,
    emotionSchemaVersion: EMOTION_PROFILE_SCHEMA_VERSION,
    visualPromptVersion: VISUAL_DIRECTOR_PROMPT_VERSION,
    visualSchemaVersion: VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION,
    contentPlanSchemaVersion: VISUAL_CONTENT_PLAN_SCHEMA_VERSION,
    model,
    generatedAt,
  });
}

export function createVisualPlanCandidatesSnapshot(input: {
  response: VisualDirectorResponse;
  origin: "song" | "prompt";
  audiomapSource?: AudioMap["source"];
  sourceFingerprint: string;
  createdAt?: string;
  createId?: () => string;
}): VisualPlanCandidates {
  const createdAt = input.createdAt ?? new Date().toISOString();
  const createId = input.createId ?? (() => globalThis.crypto.randomUUID());
  return visualPlanCandidatesSchema.parse({
    version: 1,
    origin: input.origin,
    audiomapSource: input.audiomapSource,
    promptVersion: VISUAL_DIRECTOR_PROMPT_VERSION,
    schemaVersion: VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION,
    sourceFingerprint: input.sourceFingerprint,
    candidates: input.response.candidates.map((candidate) => {
      const planId = createId();
      const plan: VisualContentPlan = visualContentPlanSchema.parse({
        version: 1,
        id: planId,
        sourceFingerprint: input.sourceFingerprint,
        origin: input.origin,
        audiomapSource: input.audiomapSource,
        status: "draft",
        promptVersion: VISUAL_DIRECTOR_PROMPT_VERSION,
        schemaVersion: VISUAL_CONTENT_PLAN_SCHEMA_VERSION,
        overallConcept: candidate.plan.overallConcept,
        narrative: candidate.plan.narrative,
        composition: candidate.plan.composition,
        emotionRationale: candidate.plan.emotionRationale,
        elements: candidate.plan.elements.map((element) => ({
          ...element,
          elementId: createId(),
          enabled: true,
          userApproved: false,
        })),
        createdAt,
        updatedAt: createdAt,
      });
      return { ...candidate, plan };
    }),
  });
}

export function createPromptPlanningPromptSnapshot(
  sourceFingerprint: string,
  model: string,
  generatedAt = new Date().toISOString(),
): PlanningPromptSnapshot {
  return planningPromptSnapshotSchema.parse({
    origin: "prompt",
    sourceFingerprint,
    visualPromptVersion: VISUAL_DIRECTOR_PROMPT_VERSION,
    visualSchemaVersion: VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION,
    contentPlanSchemaVersion: VISUAL_CONTENT_PLAN_SCHEMA_VERSION,
    model,
    generatedAt,
  });
}

/** 为已确认的歌曲事实和音频骨架生成明确且可由程序校验的来源引用。 */
export function buildEmotionEvidenceSources(
  profile: SongProfile,
  audiomap: AudioMap,
): Array<{ sourceRef: string; observedValue: string | number }> {
  const sources: Array<{ sourceRef: string; observedValue: string | number }> =
    [];
  for (const [fieldName, field] of Object.entries(profile)) {
    if (field.confirmed && field.value !== null && field.value !== "")
      sources.push({
        sourceRef: `song_profile.${fieldName}`,
        observedValue: field.value,
      });
  }
  sources.push({
    sourceRef: "audiomap.source",
    observedValue: audiomap.source,
  });
  if (audiomap.summary_for_llm.bpm !== null)
    sources.push({
      sourceRef: "audiomap.summary_for_llm.bpm",
      observedValue: audiomap.summary_for_llm.bpm,
    });
  sources.push({
    sourceRef: "audiomap.summary_for_llm.duration_seconds",
    observedValue: audiomap.summary_for_llm.duration_seconds,
  });
  sources.push({
    sourceRef: "audiomap.summary_for_llm.energy_arc",
    observedValue: audiomap.summary_for_llm.energy_arc,
  });
  sources.push({
    sourceRef: "audiomap.summary_for_llm.recommended_loop_seconds",
    observedValue: audiomap.summary_for_llm.recommended_loop_seconds,
  });
  audiomap.sections.forEach((section) => {
    sources.push({
      sourceRef: `audiomap.sections.${section.id}.label`,
      observedValue: section.label,
    });
    sources.push({
      sourceRef: `audiomap.sections.${section.id}.start_seconds`,
      observedValue: section.start_seconds,
    });
    sources.push({
      sourceRef: `audiomap.sections.${section.id}.end_seconds`,
      observedValue: section.end_seconds,
    });
    sources.push({
      sourceRef: `audiomap.sections.${section.id}.energy_mean`,
      observedValue: section.energy_mean,
    });
    sources.push({
      sourceRef: `audiomap.sections.${section.id}.energy_peak`,
      observedValue: section.energy_peak,
    });
  });
  return sources;
}

/** 提供方和持久化层使用相同的稳定 JSON 内容计算已确认输入的指纹。 */
export function songPlanningFingerprintMaterial(
  profile: SongProfile,
  audiomap: AudioMap,
): string {
  const confirmedProfile = Object.fromEntries(
    Object.entries(profile)
      .filter(
        ([, field]) =>
          field.confirmed && field.value !== null && field.value !== "",
      )
      .map(([key, field]) => [
        key,
        {
          value: field.value,
          source: field.source,
          confidence: field.confidence,
          editedByUser: field.editedByUser,
        },
      ]),
  );
  return JSON.stringify({
    profile: confirmedProfile,
    audiomap: {
      source: audiomap.source,
      summary_for_llm: audiomap.summary_for_llm,
      sections: audiomap.sections,
      ...(audiomap.score_measures ? {
        score_measures: audiomap.score_measures,
        beats: audiomap.beats,
        downbeats: audiomap.downbeats,
        onsets: audiomap.onsets,
      } : {}),
    },
  });
}

/** 接受情绪画像前，拒绝伪造的来源引用或来源值。 */
export function validateEmotionEvidenceSources(
  profile: EvidenceBasedEmotionProfile,
  sources: Array<{ sourceRef: string; observedValue: string | number }>,
): string[] {
  const allowed = new Map(
    sources.map((source) => [source.sourceRef, source.observedValue]),
  );
  return profile.evidence.flatMap((evidence) => {
    if (!allowed.has(evidence.sourceRef))
      return [
        `证据 ${evidence.evidenceId} 引用了不存在或未确认的来源 ${evidence.sourceRef}`,
      ];
    if (allowed.get(evidence.sourceRef) !== evidence.observedValue)
      return [
        `证据 ${evidence.evidenceId} 的事实值与来源 ${evidence.sourceRef} 不一致`,
      ];
    return [];
  });
}

export function validateEmotionSectionReferences(
  profile: EmotionAdvisorResponse,
  audiomap: AudioMap,
): string[] {
  const validSectionIds = new Set(
    audiomap.sections.map((section) => section.id),
  );
  return profile.sectionInterpretations.flatMap((interpretation) =>
    validSectionIds.has(interpretation.sectionId)
      ? []
      : [
          `情绪画像引用了当前音乐骨架中不存在的段落 ${interpretation.sectionId}`,
        ],
  );
}

export function validateVisualPlanAudioReferences(
  candidates: VisualPlanCandidates,
  audiomap: AudioMap,
): string[] {
  const validSectionIds = new Set(
    audiomap.sections.map((section) => section.id),
  );
  return candidates.candidates.flatMap((candidate) =>
    candidate.plan.elements.flatMap((element) => {
      const motion = element.motionPlan;
      const sectionIds = motion?.audioResponse?.sectionIds ?? [];
      const issues = sectionIds
        .filter((sectionId) => !validSectionIds.has(sectionId))
        .map(
          (sectionId) =>
            `元素「${element.elementId}」引用了不存在的音乐段落「${sectionId}」`,
        );
      if (
        audiomap.beat_status === "unknown" &&
        (motion?.speedOrPeriod.unit === "beats" ||
          motion?.audioResponse?.basis === "beats")
      )
        issues.push(
          `元素「${element.elementId}」在节拍未知时使用了节拍计时或响应`,
        );
      return issues;
    }),
  );
}

/** 三个候选至少要在内容、构图或运动方式上有所区别。 */
function substantiveDraftSignature(
  candidate: VisualDirectorCandidateResponse,
): string {
  const plan = candidate.plan;
  return JSON.stringify({
    overallConcept: plan.overallConcept,
    narrative: plan.narrative,
    composition: {
      focalPoint: plan.composition.focalPoint,
      environment: plan.composition.environment,
      framing: plan.composition.framing,
    },
    elements: [...plan.elements]
      .sort(
        (left, right) =>
          left.role.localeCompare(right.role) ||
          left.layerOrder - right.layerOrder,
      )
      .map((element) => ({
        role: element.role,
        contentDescription: element.contentDescription,
        layerOrder: element.layerOrder,
        placement: element.placement,
        behavior: element.behavior,
        staticTreatment: element.staticTreatment
          ? {
              preparation: element.staticTreatment.preparation,
              description: element.staticTreatment.description,
              required: element.staticTreatment.required,
            }
          : undefined,
        motionPlan: element.motionPlan
          ? {
              startState: element.motionPlan.startState,
              movement: element.motionPlan.movement,
              directionOrTrajectory: element.motionPlan.directionOrTrajectory,
              speedOrPeriod: element.motionPlan.speedOrPeriod,
              amplitude: element.motionPlan.amplitude,
              loopFrames: element.motionPlan.loopFrames,
              loopFps: element.motionPlan.loopFps,
              closure: element.motionPlan.closure,
            }
          : undefined,
      })),
  });
}

export function substantivePlanSignature(plan: VisualContentPlan): string {
  return JSON.stringify({
    overallConcept: plan.overallConcept,
    narrative: plan.narrative,
    composition: {
      focalPoint: plan.composition.focalPoint,
      environment: plan.composition.environment,
      framing: plan.composition.framing,
    },
    elements: [...plan.elements]
      .sort(
        (left, right) =>
          left.role.localeCompare(right.role) ||
          left.layerOrder - right.layerOrder,
      )
      .map((element) => ({
        role: element.role,
        contentDescription: element.contentDescription,
        layerOrder: element.layerOrder,
        placement: element.placement,
        behavior: element.behavior,
        staticTreatment: element.staticTreatment
          ? {
              preparation: element.staticTreatment.preparation,
              description: element.staticTreatment.description,
              required: element.staticTreatment.required,
            }
          : undefined,
        motionPlan: element.motionPlan
          ? {
              startState: element.motionPlan.startState,
              movement: element.motionPlan.movement,
              directionOrTrajectory: element.motionPlan.directionOrTrajectory,
              speedOrPeriod: element.motionPlan.speedOrPeriod,
              amplitude: element.motionPlan.amplitude,
              loopFrames: element.motionPlan.loopFrames,
              loopFps: element.motionPlan.loopFps,
              closure: element.motionPlan.closure,
            }
          : undefined,
      })),
  });
}

function textNgrams(value: string): Set<string> {
  const normalized = value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (normalized.length < 3) return new Set(normalized ? [normalized] : []);
  const result = new Set<string>();
  for (let index = 0; index <= normalized.length - 3; index += 1)
    result.add(normalized.slice(index, index + 3));
  return result;
}

function textSimilarity(left: string, right: string): number {
  const leftTerms = textNgrams(left);
  const rightTerms = textNgrams(right);
  if (leftTerms.size === 0 && rightTerms.size === 0) return 1;
  if (leftTerms.size === 0 || rightTerms.size === 0) return 0;
  let overlap = 0;
  for (const term of leftTerms) if (rightTerms.has(term)) overlap += 1;
  return overlap / (leftTerms.size + rightTerms.size - overlap);
}

function contentPlanFeatureText(
  plan: VisualContentPlan | VisualDirectorCandidateResponse["plan"],
): string {
  return plan.elements
    .map((element) =>
      [
        element.role,
        element.contentDescription,
        element.placement,
        element.staticTreatment?.description,
      ]
        .filter(Boolean)
        .join(" "),
    )
    .join(" ");
}

function motionPlanFeatureText(
  plan: VisualContentPlan | VisualDirectorCandidateResponse["plan"],
): string {
  return plan.elements
    .map((element) =>
      [
        element.behavior,
        element.motionPlan?.movement,
        element.motionPlan?.directionOrTrajectory,
        element.motionPlan?.speedOrPeriod.value,
        element.motionPlan?.speedOrPeriod.unit,
        element.motionPlan?.amplitude.description,
        element.motionPlan?.appearance,
        element.motionPlan?.disappearance,
        element.motionPlan?.closure.strategy,
      ]
        .filter((value) => value !== undefined)
        .join(" "),
    )
    .join(" ");
}

function compositionFeatureText(
  plan: VisualContentPlan | VisualDirectorCandidateResponse["plan"],
): string {
  return [
    plan.composition.focalPoint,
    plan.composition.environment,
    plan.composition.framing,
  ].join(" ");
}

function arePlansSubstantivelySimilar(
  left: VisualContentPlan | VisualDirectorCandidateResponse["plan"],
  right: VisualContentPlan | VisualDirectorCandidateResponse["plan"],
): boolean {
  const compositionSimilarity = textSimilarity(
    compositionFeatureText(left),
    compositionFeatureText(right),
  );
  const contentSimilarity = textSimilarity(
    contentPlanFeatureText(left),
    contentPlanFeatureText(right),
  );
  const motionSimilarity = textSimilarity(
    motionPlanFeatureText(left),
    motionPlanFeatureText(right),
  );
  return (
    Math.min(compositionSimilarity, contentSimilarity, motionSimilarity) > 0.82
  );
}

function planAxisSimilarity(
  left: VisualContentPlan | VisualDirectorCandidateResponse["plan"],
  right: VisualContentPlan | VisualDirectorCandidateResponse["plan"],
  axis: VisualDirectorCandidateResponse["distinguishingAxis"],
): number {
  if (axis === "content")
    return textSimilarity(
      contentPlanFeatureText(left),
      contentPlanFeatureText(right),
    );
  if (axis === "composition")
    return textSimilarity(
      compositionFeatureText(left),
      compositionFeatureText(right),
    );
  return textSimilarity(
    motionPlanFeatureText(left),
    motionPlanFeatureText(right),
  );
}

export function buildEmotionAdvisorPrompt(input: {
  sourceFingerprint: string;
  profile: SongProfile;
  audiomap: AudioMap;
  evidenceSources: Array<{ sourceRef: string; observedValue: string | number }>;
}): string {
  return [
    "你是一位音乐情绪与歌曲叙事顾问。只返回符合 Schema 的 JSON，不要 Markdown、代码或额外说明。",
    `输出必须符合此 JSON Schema：${JSON.stringify(z.toJSONSchema(emotionAdvisorResponseSchema))}`,
    "仅将已确认歌曲资料与下列 evidence_sources 中逐字对应的值写入 evidence；sourceRef 必须原样引用来源，observedValue 必须与该来源值完全一致。解释性判断放入 interpretations，并用 evidenceIds 引用依据；不得把解释写成事实。",
    "不得推断未提供的和弦、调性、配器、录音音色、实际演唱表现或谱面未明确给出的信息。不得把 score-reference 描述成真实录音测量；不得虚构 BPM、时间点或段落。段落解释只能引用 audiomap.sections 中已有 ID，并且必须有证据。",
    "证据不足时允许空画像或低置信判断；confidence 低于 0.35 时必须填写 abstainReason。情绪维度无法判断时 valence/arousal 使用 null，dominantEmotions 可为空。",
    `固定版本：promptVersion=${EMOTION_ADVISOR_PROMPT_VERSION}; schemaVersion=${EMOTION_PROFILE_SCHEMA_VERSION}; version=1。sourceFingerprint=${input.sourceFingerprint}`,
    `evidence_sources：${JSON.stringify(input.evidenceSources)}`,
    `audiomap：${JSON.stringify({ source: input.audiomap.source, beat_status: input.audiomap.beat_status, summary_for_llm: input.audiomap.summary_for_llm, sections: input.audiomap.sections })}`,
    `已确认歌曲资料：${JSON.stringify(
      Object.fromEntries(
        Object.entries(input.profile)
          .filter(([, field]) => field.confirmed)
          .map(([key, field]) => [key, field.value]),
      ),
    )}`,
  ].join("\n\n");
}

export function buildVisualDirectorPrompt(input: {
  sourceFingerprint: string;
  profile: SongProfile;
  audiomap: AudioMap;
  emotionProfile: EvidenceBasedEmotionProfile;
}): string {
  return [
    "你是一位音乐视觉导演和动态设计师。先设计视频画面内容，再描述静态/动态元素；只返回 JSON，不要 Markdown、代码、VisualSpec 或技术路线。",
    `输出必须符合此 JSON Schema：${JSON.stringify(z.toJSONSchema(visualDirectorResponseSchema))}`,
    "必须返回恰好 3 个独立候选。candidateId 与 plan 内容由你输出；elementId、enabled、userApproved、origin、状态、版本和来源指纹由本地系统补齐。三个方案的差异必须落在内容、构图或动效本身，不能只换配色或名称。",
    "每个方案说明整体概念、叙事、主体与环境、构图、色彩方向及其情绪依据。逐元素写明角色、内容、层级、位置、enabled、静态/动态/混合分类。静态项必须给出制作/素材方式；动态项必须给出起始状态、运动方式、轨迹、速度/周期、幅度、出现/消失方式、循环帧数与闭合策略。只在真实 audiomap.source=audio 时允许引用 beat/sections 响应；段落 ID 必须来自本次 audiomap。",
    "实现能力边界：抽象渐变、几何图形、粒子、网格、光带、涟漪等可由固定 SVG/React 模板原语表达；具体建筑、礼拜空间、室内外场景、自然风景、人物、动物、复杂材质、摄影质感、石墙/水面纹理和体积光等不能用模板图形还原。凡是这类具体场景或复杂光影，必须把静态项 preparation 设为 generated_image，并提供足够具体的 imagePrompt；不要把它们写成 template_primitive。generated_image 是本产品支持的实现方案，后续自动对应 AI 生成静态图与本地图片层。",
    "三个候选必须在内容、构图或动效语言上存在实质差异；只换名称、描述或色彩方向不算不同。distinguishingAxis 与 distinctionExplanation 必须准确指出差异。beat_status 为 unknown 时使用秒或帧计时。简谱参考节拍可用于 beats；录音能量响应需要 audio 来源。",
    "此阶段不输出能力 ID、VisualSpec、代码或外部服务调用细节；但必须依据上面的实现能力边界选择正确的静态制作方式。背景中禁止文字、歌词、曲名、Logo、水印及 UI。",
    `固定版本：promptVersion=${VISUAL_DIRECTOR_PROMPT_VERSION}; schemaVersion=${VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION}; version=1。sourceFingerprint=${input.sourceFingerprint}`,
    `已确认歌曲资料：${JSON.stringify(
      Object.fromEntries(
        Object.entries(input.profile)
          .filter(([, field]) => field.confirmed)
          .map(([key, field]) => [key, field.value]),
      ),
    )}`,
    `audiomap：${JSON.stringify({ source: input.audiomap.source, beat_status: input.audiomap.beat_status, summary_for_llm: input.audiomap.summary_for_llm, sections: input.audiomap.sections })}`,
    `evidence_based_emotion_profile：${JSON.stringify(input.emotionProfile)}`,
  ].join("\n\n");
}

export function buildPromptVisualDirectorPrompt(input: {
  sourceFingerprint: string;
  prompt: string;
}): string {
  return [
    "你是一位视觉导演和动态设计师。请把用户创意转成具体可审阅的画面内容方案；只返回 JSON，不要 Markdown、代码、VisualSpec 或技术路线。",
    `输出必须符合此 JSON Schema：${JSON.stringify(z.toJSONSchema(visualDirectorResponseSchema))}`,
    "必须返回恰好 3 个独立候选。candidateId 与 plan 内容由你输出；elementId、enabled、userApproved、origin、状态、版本和来源指纹由本地系统补齐。每项逐元素写明角色、画面内容、层级、位置和静态/动态/混合分类；静态项声明制作/素材方式，动态项给出运动与循环闭合细节。",
    "实现能力边界：具体建筑、人物、自然场景、复杂材质、摄影质感或体积光必须使用 generated_image 并提供 imagePrompt；抽象渐变、几何、粒子、网格、光带和涟漪才使用 template_primitive。generated_image 是支持的实现方案，后续自动对应 AI 生成静态图与本地图片层。",
    "三个候选必须在内容、构图或动效语言上存在实质差异；只换名称、描述或色彩方向不算不同。不得虚构歌曲、歌词、音频响应或用户没有提供的背景事实。不得选择技术路线、生成 VisualSpec、声明素材已存在或输出可执行代码。",
    `固定版本：promptVersion=${VISUAL_DIRECTOR_PROMPT_VERSION}; schemaVersion=${VISUAL_PLAN_CANDIDATE_SCHEMA_VERSION}; sourceFingerprint=${input.sourceFingerprint}`,
    `用户创意（唯一输入）：${input.prompt}`,
  ].join("\n\n");
}
