import assert from "node:assert/strict";
import { createServer } from "vite";

const server = await createServer({
  configFile: false,
  appType: "custom",
  logLevel: "error",
  server: { middlewareMode: true, hmr: false },
});

try {
  const contract = await server.ssrLoadModule(
    "/src/shared/visual-content-plan.ts",
  );
  const planning = await server.ssrLoadModule(
    "/src/shared/content-planning.ts",
  );
  {
  const scoreRhythm = await server.ssrLoadModule(
    "/src/shared/score-rhythm.ts",
  );
  const recognition = await server.ssrLoadModule(
    "/src/shared/score-recognition.ts",
  );
  const source = {
    assetId: "score-1",
    page: 1,
    region: [0, 0, 1, 1],
  };
  const recognizedRhythm = recognition.parseScoreRhythmRecognition({
    measures: [{
      label: "1",
      timeSignature: "3/4",
      tempoBpm: 120,
      tempoUnit: "quarter",
      pickup: false,
      repeatStart: false,
      repeatEnd: false,
      ending: null,
      source: { page: 1, region: [0, 0, 1, 1] },
      events: [{
        id: "e1",
        kind: "rest",
        start: "0/1",
        duration: "3/4",
        dotted: 0,
        tieFrom: null,
        tieTo: null,
        degree: null,
      }],
    }],
  }, ["score-1"]);
  assert.equal(recognizedRhythm.measures[0].confirmed, false);
  assert.equal(recognizedRhythm.measures[0].events[0].source.assetId, "score-1");
  const measure = (id, overrides = {}) => ({
    id,
    label: id,
    timeSignature: "3/4",
    tempoBpm: 120,
    tempoUnit: "quarter",
    pickup: false,
    repeatStart: false,
    repeatEnd: false,
    ending: null,
    events: [],
    source,
    confirmed: true,
    ...overrides,
  });
  const threeFour = scoreRhythm.expandScoreRhythm({
    version: 1,
    measures: [measure("m1")],
  });
  assert.deepEqual(threeFour.beats, [0, 0.5, 1]);
  assert.deepEqual(threeFour.downbeats, [0]);
  const sixEightQuarter = scoreRhythm.expandScoreRhythm({
    version: 1,
    measures: [measure("m1", { timeSignature: "6/8" })],
  });
  const sixEightDottedQuarter = scoreRhythm.expandScoreRhythm({
    version: 1,
    measures: [measure("m1", { timeSignature: "6/8", tempoUnit: "dotted-quarter" })],
  });
  assert.deepEqual(sixEightQuarter.beats, [0, 0.5, 1]);
  assert.deepEqual(sixEightDottedQuarter.beats, [0, 0.5]);
  const pickup = scoreRhythm.expandScoreRhythm({
    version: 1,
    measures: [
      measure("pickup", {
        pickup: true,
        events: [{
          id: "pickup-note",
          kind: "note",
          start: "0/1",
          duration: "1/4",
          dotted: 0,
          tieFrom: null,
          tieTo: null,
          degree: 1,
          source,
        }],
      }),
      measure("m1"),
    ],
  });
  assert.deepEqual(pickup.downbeats, [0.5]);
  const endings = scoreRhythm.expandScoreRhythm({
    version: 1,
    measures: [
      measure("m1", { repeatStart: true }),
      measure("first-ending", { repeatEnd: true, ending: 1 }),
      measure("second-ending", { ending: 2 }),
      measure("m2"),
    ],
  });
  assert.deepEqual(endings.downbeats, [0, 1.5, 3, 4.5, 6]);
  assert.deepEqual(endings.measures.map(({ id }) => id), [
    "m1", "first-ending", "m1", "second-ending", "m2",
  ]);
  const { buildReferenceAudiomap, audioMapSchema } = await server.ssrLoadModule(
    "/src/shared/visual-spec.ts",
  );
  const { emptySongProfile } = await server.ssrLoadModule("/src/shared/domain.ts");
  const profile = emptySongProfile();
  profile.tempoBpm = { ...profile.tempoBpm, source: "user", value: 120, confirmed: true };
  const scoreMap = buildReferenceAudiomap(profile, { version: 1, measures: [
    measure("m1"),
    measure("m2", { timeSignature: "6/8", tempoUnit: "dotted-quarter", tempoBpm: 60 }),
  ] });
  assert.equal(audioMapSchema.safeParse(scoreMap).success, true);
  assert.equal(scoreMap.duration_seconds, 3.5);
  assert.equal(scoreMap.bpm, null);
  assert.deepEqual(scoreMap.beats, [0, 0.5, 1, 1.5, 2.5]);
  assert.equal(scoreMap.score_measures[1].timeSignature, "6/8");
  assert.equal(JSON.stringify(audioMapSchema.parse(scoreMap)), JSON.stringify(scoreMap));
  const { resolveAudioTiming } = await server.ssrLoadModule(
    "/src/shared/loop-timing.ts",
  );
  const { createDefaultVisualSpec } = await server.ssrLoadModule("/src/shared/visual-spec.ts");
  const spec = createDefaultVisualSpec();
  const timing = resolveAudioTiming(spec, scoreMap);
  assert.equal(timing.mode, "score_reference");
  assert.equal(timing.beatSource, "map");
  const note = (id, overrides = {}) => ({
    id, kind: "note", start: "0/1", duration: "3/4",
    dotted: 0, tieFrom: null, tieTo: null, degree: 1, source, ...overrides,
  });
  const tied = scoreRhythm.scoreRhythmSchema.parse({ version: 1, measures: [
    measure("m1", { events: [note("e1", { tieTo: "e2" })] }),
    measure("m2", { events: [note("e2", { tieFrom: "e1" })] }),
  ] });
  assert.deepEqual(scoreRhythm.expandScoreRhythm(tied).onsets, [0]);
  const longMap = buildReferenceAudiomap(profile, {
    version: 1,
    measures: Array.from({ length: 101 }, (_, index) => measure(`m${index}`)),
  });
  assert.equal(audioMapSchema.safeParse(longMap).success, true);
  assert.equal(longMap.score_measures.length, 101);
  const repeated = scoreRhythm.expandScoreRhythm({
    version: 1,
    measures: [
      measure("m1", { repeatStart: true }),
      measure("m2", { repeatEnd: true }),
    ],
  });
  assert.deepEqual(repeated.downbeats, [0, 1.5, 3, 4.5]);
  const pending = scoreRhythm.expandScoreRhythm({
    version: 1,
    measures: [measure("m1", { confirmed: false })],
  });
  assert.equal(pending.confirmed, false);
  assert.deepEqual(pending.beats, []);
  const pendingMap = buildReferenceAudiomap(profile, {
    version: 1, measures: [measure("m1", { confirmed: false })],
  });
  assert.equal(pendingMap.beat_status, "unknown");
  assert.deepEqual(pendingMap.beats, []);
  assert.equal(
    scoreRhythm.scoreRhythmSchema.safeParse({
      version: 1,
      measures: [
        measure("m1", {
          events: [{
            id: "e1",
            kind: "note",
            start: "0/1",
            duration: "1/1",
            dotted: 0,
            tieFrom: null,
            tieTo: null,
            degree: 1,
            source,
          }],
        }),
      ],
    }).success,
    false,
    "events exceeding the measure capacity must be rejected",
  );
  }
  const now = new Date().toISOString();
  const catalog = contract.createCurrentCapabilityCatalog(now);
  assert.equal(
    catalog.capabilities.find((capability) => capability.id === "canvas_2d")
      ?.status,
    "planned",
  );
  assert.equal(
    catalog.capabilities.find(
      (capability) => capability.id === "svg_template_primitives",
    )?.status,
    "available",
  );
  assert.equal(
    catalog.capabilities.find(
      (capability) => capability.id === "generated_image_asset",
    )?.status,
    "available",
    "AI-generated static images should be a supported implementation route",
  );

  const contentPlan = {
    version: 1,
    id: "plan-1",
    sourceFingerprint: "a".repeat(64),
    origin: "prompt",
    status: "approved",
    approvedAt: now,
    promptVersion: "visual-director-v1",
    schemaVersion: "visual-content-plan-v1",
    overallConcept:
      "A quiet abstract night sky with a single luminous focal point.",
    narrative:
      "Soft light gathers around the center, then settles into a calm continuous loop.",
    composition: {
      focalPoint: "Centered luminous circle",
      environment: "Deep indigo open space",
      framing: "Wide centered composition",
      paletteDirection: "Muted indigo and pale blue",
    },
    emotionRationale:
      "The open negative space and low contrast support a calm mood.",
    elements: [
      {
        elementId: "background",
        role: "background",
        contentDescription: "A slow indigo gradient fills the whole frame.",
        visualPriority: 1,
        layerOrder: 0,
        placement: "Full frame",
        behavior: "static",
        enabled: true,
        staticTreatment: {
          preparation: "template_primitive",
          description: "Use the existing full-frame gradient primitive.",
          required: true,
        },
        userApproved: true,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
  assert.equal(
    contract.visualContentPlanSchema.safeParse(contentPlan).success,
    true,
  );
  assert.equal(
    contract.getSuggestedContentPlanDurationSeconds(
      contract.visualContentPlanSchema.parse(contentPlan),
    ),
    12,
    "static visual plans should use the new workflow 12-second default",
  );

  const missingBehavior = structuredClone(contentPlan);
  delete missingBehavior.elements[0].behavior;
  assert.equal(
    contract.visualContentPlanSchema.safeParse(missingBehavior).success,
    false,
    "elements must explicitly declare static/dynamic behavior",
  );

  const missingMotion = structuredClone(contentPlan);
  missingMotion.elements[0].behavior = "dynamic";
  delete missingMotion.elements[0].staticTreatment;
  assert.equal(
    contract.visualContentPlanSchema.safeParse(missingMotion).success,
    false,
    "dynamic elements must include a motion and loop plan",
  );

  const invalidLoop = structuredClone(contentPlan);
  invalidLoop.elements[0].behavior = "dynamic";
  delete invalidLoop.elements[0].staticTreatment;
  invalidLoop.elements[0].motionPlan = {
    startState: "At the center, fully visible.",
    movement: "Expand gently and return to the original radius.",
    directionOrTrajectory: "Radial outward and inward.",
    speedOrPeriod: { value: 10, unit: "seconds" },
    amplitude: { value: 0.12, description: "A subtle scale change." },
    appearance: "Fade in over the first second.",
    disappearance: "Fade back to the initial opacity.",
    loopFrames: 299,
    loopFps: 30,
    loopDurationSeconds: 10,
    closure: {
      strategy: "return_to_start",
      seamAvoidance: "End at the same scale and opacity as the first frame.",
    },
  };
  assert.equal(
    contract.visualContentPlanSchema.safeParse(invalidLoop).success,
    false,
    "loop frames must match duration and frame rate",
  );

  const validDynamic = structuredClone(invalidLoop);
  validDynamic.elements[0].motionPlan.loopFrames = 300;
  assert.equal(
    contract.visualContentPlanSchema.safeParse(validDynamic).success,
    true,
    "complete dynamic elements should validate",
  );
  const parsedDynamicPlan =
    contract.visualContentPlanSchema.parse(validDynamic);
  assert.equal(
    contract.getSuggestedContentPlanDurationSeconds(parsedDynamicPlan),
    10,
    "the output duration should follow the first enabled motion loop duration",
  );
  const twelveSecondDynamicPlan = structuredClone(parsedDynamicPlan);
  twelveSecondDynamicPlan.elements[0].motionPlan.loopDurationSeconds = 12;
  twelveSecondDynamicPlan.elements[0].motionPlan.loopFrames = 360;
  assert.equal(
    contract.getSuggestedContentPlanDurationSeconds(
      contract.visualContentPlanSchema.parse(twelveSecondDynamicPlan),
    ),
    12,
    "a 12-second content loop should set the VCP output duration default to 12 seconds",
  );
  const dynamicRenderPlan = contract.createDraftRenderPlan(
    parsedDynamicPlan,
    catalog,
    { id: "dynamic-route-plan", createdAt: now },
  );
  assert.equal(
    contract
      .getRenderPlanApprovalIssues(parsedDynamicPlan, dynamicRenderPlan)
      .some((issue) => issue.includes("本地媒体素材")),
    false,
    "purely dynamic elements without static asset plans must not be treated as local media elements",
  );

  const ringMotionPlan = structuredClone(
    parsedDynamicPlan.elements[0].motionPlan,
  );
  const ringContentPlan = contract.visualContentPlanSchema.parse({
    ...contentPlan,
    elements: [
      contentPlan.elements[0],
      {
        elementId: "window-rings",
        role: "overlay",
        contentDescription:
          "Three concentric ellipse rings gently expand around the distant window.",
        visualPriority: 3,
        layerOrder: 1,
        placement: "Centered around the far window near the vanishing point.",
        behavior: "dynamic",
        enabled: true,
        motionPlan: ringMotionPlan,
        userApproved: true,
      },
      {
        elementId: "window-particles",
        role: "decoration",
        contentDescription:
          "Small warm particles drift softly around the window light.",
        visualPriority: 2,
        layerOrder: 2,
        placement: "In a compact area around the far window.",
        behavior: "dynamic",
        enabled: true,
        motionPlan: ringMotionPlan,
        userApproved: true,
      },
    ],
  });
  const ringRenderPlan = contract.createDraftRenderPlan(
    ringContentPlan,
    catalog,
    { id: "ring-route-plan", createdAt: now },
  );
  assert.equal(
    ringRenderPlan.elementRoutes.find(
      (route) => route.elementId === "window-rings",
    )?.elementType,
    "geometry_layer",
    "explicit ellipse rings should route to geometry instead of random particles",
  );
  const staleRingRoute = contract.renderPlanSchema.parse({
    ...ringRenderPlan,
    status: "approved",
    compilerStatus: "not_ready",
    approvedAt: now,
    elementRoutes: ringRenderPlan.elementRoutes.map((route) =>
      route.elementId === "window-rings"
        ? { ...route, elementType: "particle_field" }
        : route,
    ),
  });
  const correctedRingRoute = contract.reconcileRenderRoutesToApprovedIntent(
    ringContentPlan,
    staleRingRoute,
  );
  assert.equal(
    correctedRingRoute.elementRoutes.find(
      (route) => route.elementId === "window-rings",
    )?.elementType,
    "geometry_layer",
  );
  assert.equal(
    correctedRingRoute.status,
    "review_required",
    "correcting an approved route requires explicit user re-approval",
  );
  assert.equal(correctedRingRoute.compilerStatus, "not_ready");
  const tunedWindowSpec = contract.buildVisualSpecFromCompilerOutput(
    {
      global_palette: {
        background: "#201B18",
        primary: "#9A9185",
        accent: "#E8D5A5",
        mood: "warm_soft",
      },
      elements: [
        {
          type: "geometry_layer",
          source_element_ids: ["window-rings"],
          opacity: 0.3,
          motion_pattern: "sine",
          params: {
            shape: "circle",
            count: 1,
            size_range: [80, 120],
            stroke_width: 2,
            fill: false,
            color_slot: "accent",
          },
        },
        {
          type: "particle_field",
          source_element_ids: ["window-particles"],
          opacity: 0.2,
          motion_pattern: "sine",
          params: {
            count: 20,
            size_range: [0.5, 1],
            speed: 0.05,
            color_slot: "accent",
          },
        },
      ],
      confidence: 0.8,
    },
    10,
    ringContentPlan,
  );
  const tunedRings = tunedWindowSpec.elements[0];
  const tunedParticles = tunedWindowSpec.elements[1];
  assert.deepEqual(
    {
      shape: tunedRings.params.shape,
      count: tunedRings.params.count,
      centerX: tunedRings.params.center_x_percent,
      centerY: tunedRings.params.center_y_percent,
      breath: tunedRings.params.breath_amount,
    },
    { shape: "ellipse_ring", count: 3, centerX: 50, centerY: 29, breath: 0.15 },
    "approved ring intent should produce a visible, centered breathing ellipse",
  );
  assert.equal(tunedRings.motion_pattern, "pulse");
  assert.equal(tunedRings.opacity >= 0.66, true);
  assert.deepEqual(
    {
      count: tunedParticles.params.count,
      sizeRange: tunedParticles.params.size_range,
      centerX: tunedParticles.params.center_x_percent,
      centerY: tunedParticles.params.center_y_percent,
      spreadX: tunedParticles.params.spread_x_percent,
      spreadY: tunedParticles.params.spread_y_percent,
    },
    {
      count: 72,
      sizeRange: [1.8, 4.2],
      centerX: 50,
      centerY: 29,
      spreadX: 28,
      spreadY: 16,
    },
    "approved particles should be larger and confined to the window light",
  );
  assert.equal(tunedParticles.opacity >= 0.55, true);

  const audioLinkedPrompt = structuredClone(validDynamic);
  audioLinkedPrompt.elements[0].behavior = "dynamic";
  delete audioLinkedPrompt.elements[0].staticTreatment;
  audioLinkedPrompt.elements[0].motionPlan = {
    startState: "At the center, fully visible.",
    movement: "Pulse on each measured beat.",
    directionOrTrajectory: "Radial expansion and contraction.",
    speedOrPeriod: { value: 1, unit: "beats" },
    amplitude: { value: 0.12, description: "A subtle scale change." },
    appearance: "Remain visible throughout.",
    disappearance: "Return to the initial scale.",
    loopFrames: 300,
    loopFps: 30,
    loopDurationSeconds: 10,
    closure: {
      strategy: "return_to_start",
      seamAvoidance: "The pulse ends at its initial scale and opacity.",
    },
    audioResponse: {
      basis: "beats",
      description: "Pulse from measured audio beats.",
    },
  };
  assert.equal(
    contract.visualContentPlanSchema.safeParse(audioLinkedPrompt).success,
    false,
    "prompt plans cannot claim real audio response",
  );

  const renderPlan = {
    version: 1,
    id: "render-1",
    visualContentPlanId: contentPlan.id,
    sourceFingerprint: contentPlan.sourceFingerprint,
    capabilityCatalog: catalog,
    status: "approved",
    elementRoutes: [
      {
        elementId: "background",
        elementType: "gradient_background",
        capabilityId: "svg_template_primitives",
        supportStatus: "available",
        dependencies: ["固定 LoopBackground composition", "模板能力注册表"],
        requiredAssets: [],
        loopStrategy: "Frame modulo with identical start and end state.",
        risks: [],
        alternatives: [],
      },
    ],
    compositionRoute: "fixed_remotion_composition",
    compilerStatus: "not_ready",
    approvedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const parsedRenderPlan = contract.renderPlanSchema.parse(renderPlan);
  const parsedContentPlan = contract.visualContentPlanSchema.parse(contentPlan);
  assert.deepEqual(
    contract.getRenderPlanApprovalIssues(parsedContentPlan, parsedRenderPlan),
    [],
  );
  assert.equal(
    contract
      .getRenderPlanCompilationIssues(parsedContentPlan, parsedRenderPlan)
      .some((issue) => issue.includes("未准备好编译")),
    true,
  );
  const compiledFixture = {
    composition_id: "LoopBackground",
    duration_seconds: 10,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    loop: {
      loop_frames: 300,
      seamless_required: true,
      strategy: "frame_modulo",
    },
    global_palette: {
      background: "#10131A",
      primary: "#526A8A",
      accent: "#C7A66A",
      mood: "cool_muted",
    },
    elements: [
      {
        type: "gradient_background",
        source_element_ids: ["background"],
        opacity: 1,
        motion_pattern: "static",
        params: {
          angle_deg: 180,
          drift_amount: 0,
          color_slots: ["background", "primary"],
        },
      },
    ],
    confidence: 0.9,
  };
  const compilationMaterial = contract.visualSpecCompilationMaterial(
    parsedContentPlan,
    parsedRenderPlan,
    10,
  );
  assert.equal(compilationMaterial.includes("background"), true);
  const compilerPrompt = contract.buildVisualSpecCompilerPrompt(
    parsedContentPlan,
    parsedRenderPlan,
    10,
  );
  assert.equal(
    compilerPrompt.includes("模型输出 JSON Schema"),
    true,
    "the compiler prompt should publish the narrowed model-owned output contract",
  );
  assert.deepEqual(
    contract.validateVisualSpecAgainstApprovedPlan(
      compiledFixture,
      parsedContentPlan,
      parsedRenderPlan,
      10,
    ),
    [],
  );
  const compilerOutputWithBadFixedFields = {
    ...compiledFixture,
    composition_id: "unexpected",
    duration_seconds: 99,
    fps: 7,
    resolution: { width: 1, height: 1 },
    loop: {
      loop_frames: 1,
      seamless_required: false,
      strategy: "remotion_loop",
    },
    planned_assets: [{ asset_key: "unexpected", kind: "video" }],
  };
  assert.equal(
    contract.visualSpecCompilerResponseSchema.safeParse({
      visual_spec: compilerOutputWithBadFixedFields,
    }).success,
    true,
    "the compiler response should validate model-owned fields without requiring fixed local metadata",
  );
  const completedCompilerOutput = contract.buildVisualSpecFromCompilerOutput(
    compilerOutputWithBadFixedFields,
    10,
  );
  assert.equal(completedCompilerOutput.composition_id, "LoopBackground");
  assert.equal(completedCompilerOutput.duration_seconds, 10);
  assert.equal(completedCompilerOutput.fps, 30);
  assert.deepEqual(completedCompilerOutput.resolution, {
    width: 1920,
    height: 1080,
  });
  assert.deepEqual(completedCompilerOutput.loop, {
    loop_frames: 300,
    seamless_required: true,
    strategy: "frame_modulo",
  });
  assert.equal(
    completedCompilerOutput.planned_assets,
    undefined,
    "approved local assets should be attached after model output parsing",
  );
  const unapprovedElementSpec = structuredClone(compiledFixture);
  unapprovedElementSpec.elements[0].source_element_ids = ["not-approved"];
  assert.equal(
    contract
      .validateVisualSpecAgainstApprovedPlan(
        unapprovedElementSpec,
        parsedContentPlan,
        parsedRenderPlan,
        10,
      )
      .some((issue) => issue.includes("未启用或未批准")),
    true,
  );
  const wrongRouteSpec = structuredClone(compiledFixture);
  wrongRouteSpec.elements[0].type = "particle_field";
  assert.equal(
    contract.validateVisualSpecAgainstApprovedPlan(
      wrongRouteSpec,
      parsedContentPlan,
      parsedRenderPlan,
      10,
    ).length > 0,
    true,
    "a spec primitive that differs from the approved route must be rejected",
  );
  const readyRenderPlan = contract.renderPlanSchema.parse({
    ...parsedRenderPlan,
    compilerStatus: "ready",
    compiledVisualSpec: compiledFixture,
    compilerSnapshot: {
      visualContentPlanId: parsedContentPlan.id,
      sourceFingerprint: parsedContentPlan.sourceFingerprint,
      inputFingerprint: "c".repeat(64),
      durationSeconds: 10,
      compilerVersion: "visual-spec-compiler-v1",
      promptVersion: "visual-spec-compiler-prompt-v1",
      compilerEndpoint: "https://api.example.com/v1",
      compilerModel: "example-model",
      compiledAt: now,
    },
  });
  assert.equal(readyRenderPlan.compilerStatus, "ready");
  assert.deepEqual(
    contract.getRenderPlanCompilationIssues(parsedContentPlan, readyRenderPlan),
    [],
  );

  const plannedRenderPlan = contract.createDraftRenderPlan(
    parsedContentPlan,
    catalog,
    { id: "generated-route-plan", createdAt: now },
  );
  assert.equal(plannedRenderPlan.status, "draft");
  assert.equal(plannedRenderPlan.elementRoutes.length, 1);
  assert.equal(
    plannedRenderPlan.elementRoutes[0].capabilityId,
    "svg_template_primitives",
  );
  assert.deepEqual(
    contract.getRenderPlanApprovalIssues(parsedContentPlan, plannedRenderPlan),
    [],
  );
  const plannedTechnologyRoute = contract.updateElementRoute(
    plannedRenderPlan.elementRoutes[0],
    "canvas_2d",
    catalog,
  );
  assert.equal(plannedTechnologyRoute.supportStatus, "planned");
  assert.equal(
    contract.validateRenderPlanAgainstCatalog({
      ...plannedRenderPlan,
      elementRoutes: [plannedTechnologyRoute],
    }).length,
    0,
  );
  const changedCapabilityLabel = structuredClone(plannedRenderPlan);
  changedCapabilityLabel.capabilityCatalog.capabilities[0].label += " updated";
  assert.equal(
    contract
      .validateRenderPlanAgainstCatalog(changedCapabilityLabel)
      .some((issue) => issue.includes("定义已变化")),
    true,
    "capability metadata changes require route review",
  );
  const addedCapability = structuredClone(plannedRenderPlan);
  addedCapability.capabilityCatalog.capabilities.pop();
  assert.equal(
    contract
      .validateRenderPlanAgainstCatalog(addedCapability)
      .some((issue) => issue.includes("能力目录条目")),
    true,
    "catalog additions require route review",
  );
  const oldCatalogVersion = structuredClone(plannedRenderPlan);
  oldCatalogVersion.capabilityCatalog.version += 1;
  assert.equal(
    contract
      .validateRenderPlanAgainstCatalog(oldCatalogVersion)
      .some((issue) => issue.includes("能力目录版本")),
    true,
    "catalog version changes require route review",
  );
  assert.equal(
    contract
      .getRenderPlanApprovalIssues(parsedContentPlan, {
        ...plannedRenderPlan,
        elementRoutes: [plannedTechnologyRoute],
      })
      .some((issue) => issue.includes("当前不可用")),
    true,
    "planned routes remain visible but block route approval",
  );
  const approvedPlannedTechnology = {
    ...plannedRenderPlan,
    status: "approved",
    compilerStatus: "not_ready",
    approvedAt: now,
    elementRoutes: [plannedTechnologyRoute],
  };
  assert.equal(
    contract.renderPlanSchema.safeParse(approvedPlannedTechnology).success,
    false,
    "planned capabilities cannot be approved",
  );
  const routeApprovedButNotCompiled = {
    ...parsedRenderPlan,
    status: "approved",
    compilerStatus: "not_ready",
    approvedAt: now,
  };
  assert.equal(
    contract.renderPlanSchema.safeParse(routeApprovedButNotCompiled).success,
    true,
    "route approval is separate from downstream compilation",
  );
  assert.equal(
    contract
      .getRenderPlanCompilationIssues(
        parsedContentPlan,
        routeApprovedButNotCompiled,
      )
      .some((issue) => issue.includes("未准备好编译")),
    true,
  );
  const generatedImagePlan = structuredClone(parsedContentPlan);
  generatedImagePlan.elements[0].staticTreatment = {
    preparation: "generated_image",
    description: "A quiet lamp as a detailed still image.",
    imagePrompt:
      "A single warm lantern over still water, centered and without text.",
    required: true,
  };
  const generatedImageRoutePlan = contract.createDraftRenderPlan(
    generatedImagePlan,
    catalog,
    { id: "generated-image-route-plan", createdAt: now },
  );
  assert.equal(
    generatedImageRoutePlan.elementRoutes[0].elementType,
    "image_asset",
  );
  assert.equal(
    generatedImageRoutePlan.elementRoutes[0].capabilityId,
    "generated_image_asset",
    "generated-image content should default to the dedicated generation route",
  );
  const imageRouteOptions = contract
    .getElementRouteOptions(
      generatedImagePlan.elements[0],
      catalog,
      "image_asset",
    )
    .map((entry) => entry.id);
  assert.equal(
    imageRouteOptions.includes("generated_image_asset"),
    true,
    "AI generation should appear as a route for generated-image elements",
  );
  assert.equal(
    imageRouteOptions.includes("local_image_asset"),
    true,
    "local image rendering should remain an alternative",
  );
  assert.deepEqual(generatedImageRoutePlan.elementRoutes[0].requiredAssets, [
    "vcp_background",
  ]);
  assert.equal(
    contract
      .getRenderPlanApprovalIssues(generatedImagePlan, generatedImageRoutePlan)
      .some((issue) => issue.includes("素材依赖")),
    false,
  );
  assert.equal(
    generatedImageRoutePlan.assetPreparations[0].assetKey,
    "vcp_background",
  );
  assert.equal(
    contract.getAssetPreparationIssues(
      generatedImagePlan,
      generatedImageRoutePlan,
    ).length,
    1,
    "required static assets must block compilation until bound to a library resource",
  );
  const readyImageRoutePlan = {
    ...generatedImageRoutePlan,
    assetPreparations: [
      {
        ...generatedImageRoutePlan.assetPreparations[0],
        status: "ready",
        resourceId: "resource-1",
        source: "generated",
      },
    ],
  };
  assert.equal(
    contract.assetPreparationSchema.safeParse(
      readyImageRoutePlan.assetPreparations[0],
    ).success,
    true,
  );
  assert.deepEqual(
    contract.getAssetPreparationIssues(generatedImagePlan, readyImageRoutePlan),
    [],
  );
  const approvedReadyImagePlan = contract.renderPlanSchema.parse({
    ...readyImageRoutePlan,
    status: "approved",
    compilerStatus: "not_ready",
    approvedAt: now,
  });
  const imageVisualSpec = contract.attachApprovedAssetPlans(
    {
      ...compiledFixture,
      elements: [
        {
          type: "image_asset",
          source_element_ids: ["background"],
          opacity: 1,
          motion_pattern: "static",
          params: {
            asset_key: "vcp_background",
            x_percent: 0,
            y_percent: 0,
            width_percent: 100,
            height_percent: 100,
            fit: "cover",
            corner_radius: 0,
            zoom_amount: 0,
          },
        },
      ],
    },
    generatedImagePlan,
    approvedReadyImagePlan,
  );
  assert.deepEqual(
    contract.validateVisualSpecAgainstApprovedPlan(
      imageVisualSpec,
      generatedImagePlan,
      approvedReadyImagePlan,
      10,
    ),
    [],
    "media specs must bind to the approved ready asset and element",
  );
  const readyCompiledImagePlan = contract.renderPlanSchema.parse({
    ...approvedReadyImagePlan,
    compilerStatus: "ready",
    compiledVisualSpec: imageVisualSpec,
    compilerSnapshot: {
      visualContentPlanId: generatedImagePlan.id,
      sourceFingerprint: generatedImagePlan.sourceFingerprint,
      inputFingerprint: "d".repeat(64),
      durationSeconds: 10,
      compilerVersion: "visual-spec-compiler-v1",
      promptVersion: "visual-spec-compiler-prompt-v1",
      compilerEndpoint: "https://api.example.com/v1",
      compilerModel: "example-model",
      compiledAt: now,
    },
  });
  const reconciledCompiledImagePlan = contract.reconcileAssetPreparations(
    generatedImagePlan,
    readyCompiledImagePlan,
  );
  assert.equal(
    reconciledCompiledImagePlan.assetPreparations[0].status,
    "ready",
    "asset reconciliation should preserve a ready binding when regenerated object keys are in a different order",
  );
  assert.equal(
    reconciledCompiledImagePlan.assetPreparations[0].resourceId,
    "resource-1",
  );
  assert.equal(
    reconciledCompiledImagePlan.compilerStatus,
    "ready",
    "key order alone must not invalidate a previously compiled plan",
  );
  const wrongAssetSpec = structuredClone(imageVisualSpec);
  wrongAssetSpec.elements[0].params.asset_key = "other_asset";
  assert.equal(
    contract.validateVisualSpecAgainstApprovedPlan(
      wrongAssetSpec,
      generatedImagePlan,
      approvedReadyImagePlan,
      10,
    ).length > 0,
    true,
  );
  const editedCompilationPlan = structuredClone(parsedContentPlan);
  editedCompilationPlan.overallConcept =
    "A different approved visual concept with clear negative space.";
  assert.notEqual(
    contract.visualSpecCompilationMaterial(
      editedCompilationPlan,
      parsedRenderPlan,
      10,
    ),
    compilationMaterial,
    "editing approved content must change the compiler input snapshot",
  );
  const unboundImageRoutePlan = {
    ...readyImageRoutePlan,
    assetPreparations: [
      {
        ...readyImageRoutePlan.assetPreparations[0],
        status: "pending",
        resourceId: undefined,
        source: undefined,
      },
    ],
  };
  assert.equal(
    contract.getAssetPreparationIssues(
      generatedImagePlan,
      unboundImageRoutePlan,
    ).length,
    1,
    "clearing a resource binding must restore the blocker",
  );
  const approvedImageRoutePlan = {
    ...generatedImageRoutePlan,
    status: "approved",
    compilerStatus: "not_ready",
    approvedAt: now,
  };
  assert.equal(
    contract
      .getRenderPlanCompilationIssues(
        generatedImagePlan,
        approvedImageRoutePlan,
      )
      .some((issue) => issue.includes("必需素材尚未准备")),
    true,
    "missing required assets must block compilation",
  );
  const importedImagePlan = structuredClone(parsedContentPlan);
  importedImagePlan.elements[0].staticTreatment = {
    preparation: "import_asset",
    description: "Use a local still-image background.",
    required: true,
  };
  const importedImageRoutePlan = contract.createDraftRenderPlan(
    importedImagePlan,
    catalog,
    { id: "imported-image-route-plan", createdAt: now },
  );
  assert.equal(
    importedImageRoutePlan.elementRoutes[0].capabilityId,
    "local_image_asset",
    "imported images should use the local image route",
  );
  const incompatibleImportedImageRoute = contract.updateElementRoute(
    {
      ...importedImageRoutePlan.elementRoutes[0],
      elementType: "gradient_background",
      requiredAssets: [],
    },
    "svg_template_primitives",
    catalog,
  );
  const incompatibleImportedImagePlan = {
    ...importedImageRoutePlan,
    elementRoutes: [incompatibleImportedImageRoute],
  };
  const incompatibleImageIssues = contract.getRenderPlanApprovalIssues(
    importedImagePlan,
    incompatibleImportedImagePlan,
  );
  assert.equal(
    incompatibleImageIssues.some(
      (issue) =>
        issue.includes(importedImagePlan.elements[0].contentDescription) &&
        issue.includes("必须使用图片或视频素材层"),
    ),
    true,
    "media route blockers should identify the visual element by description",
  );
  assert.equal(
    incompatibleImageIssues.some((issue) =>
      issue.includes(importedImagePlan.elements[0].elementId),
    ),
    false,
    "route approval feedback should not expose internal element IDs",
  );
  const videoContentPlan = structuredClone(contentPlan);
  videoContentPlan.elements[0].staticTreatment = {
    preparation: "import_asset",
    description: "Import a matching local video background.",
    assetKey: "video_bg",
    required: true,
  };
  const videoDraftPlan = contract.createDraftRenderPlan(
    videoContentPlan,
    catalog,
    { id: "video-route-plan", createdAt: now },
  );
  const videoRoute = contract.updateElementRoute(
    { ...videoDraftPlan.elementRoutes[0], elementType: "video_asset" },
    "local_video_asset",
    catalog,
  );
  const reconciledVideoPlan = contract.reconcileAssetPreparations(
    videoContentPlan,
    { ...videoDraftPlan, elementRoutes: [videoRoute] },
  );
  assert.equal(
    reconciledVideoPlan.assetPreparations[0].kind,
    "video",
    "changing media routes refreshes the preparation kind",
  );
  const approvedVideoRoutePlan = {
    ...reconciledVideoPlan,
    status: "approved",
    compilerStatus: "not_ready",
    approvedAt: now,
  };
  assert.deepEqual(
    contract.getRenderPlanApprovalIssues(
      videoContentPlan,
      approvedVideoRoutePlan,
    ),
    [],
    "imported video assets can use the supported local video route",
  );
  assert.equal(
    contract.getAssetPreparationIssues(videoContentPlan, approvedVideoRoutePlan)
      .length,
    1,
  );
  const generatedImageAlternative = contract.updateElementRoute(
    generatedImageRoutePlan.elementRoutes[0],
    "canvas_2d",
    catalog,
  );
  assert.equal(
    generatedImageAlternative.risks.some((risk) =>
      risk.includes("必需静态素材尚未就绪"),
    ),
    true,
    "changing a route must preserve the required-asset risk",
  );

  const unsupportedRoute = structuredClone(renderPlan);
  unsupportedRoute.capabilityCatalog.capabilities.push({
    id: "planned_canvas_test",
    label: "Planned canvas test",
    status: "planned",
    description: "This test capability has not passed frame validation.",
    supportedElementTypes: ["gradient_background"],
    dependencies: ["future renderer"],
    deterministicFrameAccess: false,
    loopSafe: false,
    performanceRisk: "unknown",
  });
  unsupportedRoute.elementRoutes[0].capabilityId = "planned_canvas_test";
  unsupportedRoute.elementRoutes[0].supportStatus = "planned";
  assert.equal(
    contract.renderPlanSchema.safeParse(unsupportedRoute).success,
    false,
    "planned capability must not be approved for compilation",
  );

  const songProfile = {
    songTitle: {
      value: "Example Song",
      source: "user",
      confidence: "high",
      confirmed: true,
      editedByUser: false,
    },
    lyrics: {
      value: null,
      source: "unknown",
      confidence: "unknown",
      confirmed: true,
      editedByUser: false,
    },
    tempoBpm: {
      value: 92,
      source: "user",
      confidence: "high",
      confirmed: true,
      editedByUser: false,
    },
    timeSignature: {
      value: "4/4",
      source: "user",
      confidence: "high",
      confirmed: true,
      editedByUser: false,
    },
    keySignature: {
      value: null,
      source: "unknown",
      confidence: "unknown",
      confirmed: true,
      editedByUser: false,
    },
    mood: {
      value: "hopeful",
      source: "user",
      confidence: "medium",
      confirmed: true,
      editedByUser: false,
    },
    notesSummary: {
      value: null,
      source: "unknown",
      confidence: "unknown",
      confirmed: true,
      editedByUser: false,
    },
  };
  const audiomap = {
    source: "audio",
    duration_seconds: 20,
    bpm: 92,
    bpm_confidence: 0.9,
    beats: [0, 0.65, 1.3],
    downbeats: [0],
    sections: [
      {
        id: "verse-a",
        label: "Verse A",
        start_seconds: 0,
        end_seconds: 10,
        start_bar: 1,
        end_bar: 5,
        energy_mean: 0.35,
        energy_peak: 0.6,
        spectral_flux_mean: 0.2,
      },
    ],
    energy_curve: [],
    onsets: [],
    summary_for_llm: {
      bpm: 92,
      duration_seconds: 20,
      section_labels: ["Verse A"],
      energy_arc: "steady_mid",
      recommended_loop_seconds: 10,
    },
  };
  const sources = planning.buildEmotionEvidenceSources(songProfile, audiomap);
  const unconfirmedProfile = structuredClone(songProfile);
  unconfirmedProfile.mood.confirmed = false;
  unconfirmedProfile.mood.value = "unconfirmed mood guess";
  assert.equal(
    planning
      .buildEmotionEvidenceSources(unconfirmedProfile, audiomap)
      .some((source) => source.sourceRef === "song_profile.mood"),
    false,
    "unconfirmed song facts cannot become evidence sources",
  );
  assert.equal(
    planning
      .songPlanningFingerprintMaterial(unconfirmedProfile, audiomap)
      .includes("unconfirmed mood guess"),
    false,
    "unconfirmed profile fields cannot affect the planning fingerprint",
  );
  const emotionResponse = {
    summary: "A gently hopeful mood with a measured energy level.",
    valence: 0.35,
    arousal: 0.2,
    dominantEmotions: ["hopeful"],
    evidence: [
      {
        evidenceId: "song-title",
        sourceRef: "song_profile.songTitle",
        observedValue: "Example Song",
      },
      {
        evidenceId: "section-energy",
        sourceRef: "audiomap.sections.verse-a.energy_mean",
        observedValue: 0.35,
      },
    ],
    interpretations: [
      {
        interpretationId: "overall-1",
        statement: "The confirmed mood label supports a hopeful reading.",
        evidenceIds: ["song-title"],
        confidence: 0.68,
      },
    ],
    sectionInterpretations: [
      {
        sectionId: "verse-a",
        intent: "Keep the opening calm and gently buoyant.",
        evidenceIds: ["section-energy"],
        confidence: 0.62,
      },
    ],
    confidence: 0.65,
  };
  const parsedEmotion =
    planning.emotionAdvisorResponseSchema.parse(emotionResponse);
  const emotionSnapshot = planning.createEmotionProfileSnapshot(
    parsedEmotion,
    "b".repeat(64),
  );
  assert.deepEqual(
    planning.validateEmotionEvidenceSources(emotionSnapshot, sources),
    [],
  );
  assert.deepEqual(
    planning.validateEmotionSectionReferences(parsedEmotion, audiomap),
    [],
  );
  const fabricatedEvidence = structuredClone(emotionSnapshot);
  fabricatedEvidence.evidence[0].observedValue = "Invented Song";
  assert.equal(
    planning.validateEmotionEvidenceSources(fabricatedEvidence, sources).length,
    1,
    "evidence values must match their confirmed source",
  );
  const invalidSectionEmotion = structuredClone(parsedEmotion);
  invalidSectionEmotion.sectionInterpretations[0].sectionId = "made-up-section";
  assert.equal(
    planning.validateEmotionSectionReferences(invalidSectionEmotion, audiomap)
      .length,
    1,
    "section emotion must cite an existing section",
  );

  const evidenceSources = planning.buildEmotionEvidenceSources(
    songProfile,
    audiomap,
  );
  const emotionPrompt = planning.buildEmotionAdvisorPrompt({
    sourceFingerprint: "b".repeat(64),
    profile: songProfile,
    audiomap,
    evidenceSources,
  });
  assert.match(emotionPrompt, /score-reference/);
  assert.match(emotionPrompt, /observedValue 必须与该来源值完全一致/);
  assert.match(emotionPrompt, /不得推断未提供的和弦/);

  function visualCandidate(
    candidateId,
    name,
    focalPoint,
    environment,
    description,
    axis,
  ) {
    return {
      candidateId,
      name,
      description: `A content direction centered on ${name.toLowerCase()}.`,
      distinguishingAxis: axis,
      distinctionExplanation: `It changes the ${axis} through ${description.toLowerCase()}.`,
      plan: {
        overallConcept: `${name} presents a quiet hopeful scene with a clear focal point.`,
        narrative: `The viewer discovers ${description.toLowerCase()} before the frame settles into a calm loop.`,
        composition: {
          focalPoint,
          environment,
          framing: "A wide composition with clear negative space.",
          paletteDirection: "Cool blue with a pale accent.",
        },
        emotionRationale:
          "The generous spacing supports the measured, hopeful mood.",
        elements: [
          {
            role: "background",
            contentDescription: description,
            visualPriority: 1,
            layerOrder: 0,
            placement: "Across the full frame",
            behavior: "static",
            staticTreatment: {
              preparation: "template_primitive",
              description: "Use a simple full-frame abstract treatment.",
              required: true,
            },
          },
        ],
      },
    };
  }
  const visualResponse = {
    candidates: [
      visualCandidate(
        "one",
        "Drifting Lantern",
        "A lantern near the horizon",
        "An open evening lake",
        "A single lantern reflected on still water",
        "content",
      ),
      visualCandidate(
        "two",
        "Quiet Canopy",
        "A moon framed by leaves",
        "A layered forest canopy",
        "A moon above overlapping leaves",
        "composition",
      ),
      visualCandidate(
        "three",
        "Distant Glow",
        "A small warm glow in the upper third",
        "A quiet abstract gradient field",
        "A lone warm glow above a dark abstract field",
        "motion",
      ),
    ],
  };
  visualResponse.candidates[0].plan.elements[0].staticTreatment = {
    preparation: "generated_image",
    description: "Generate a quiet lakeside with a lantern as the focal point.",
    imagePrompt:
      "A single lantern reflected on a quiet evening lake, open composition, no text.",
    required: true,
  };
  visualResponse.candidates[1].plan.elements[0].staticTreatment = {
    preparation: "generated_image",
    description: "Generate a quiet moonlit canopy still image.",
    imagePrompt:
      "A quiet moon above overlapping leaves in a layered forest canopy, no text or symbols.",
    required: true,
  };
  visualResponse.candidates[2].plan.overallConcept =
    "A calm abstract gradient field with one softly pulsing warm light.";
  visualResponse.candidates[2].plan.narrative =
    "The warm focal light gently brightens and dims against open negative space.";
  visualResponse.candidates[2].plan.composition.environment =
    "A quiet dusk gradient with a small warm focal area.";
  visualResponse.candidates[2].plan.elements[0].contentDescription =
    "A warm abstract background glow.";
  visualResponse.candidates[2].plan.elements[0].placement =
    "Across the full frame.";
  visualResponse.candidates[2].plan.elements[0].behavior = "dynamic";
  delete visualResponse.candidates[2].plan.elements[0].staticTreatment;
  visualResponse.candidates[2].plan.elements[0].motionPlan = {
    startState: "The abstract background begins at a low, dim state.",
    movement:
      "A warm glow gradually rises at the center and returns to its starting level.",
    directionOrTrajectory: "Light intensity grows and recedes in place.",
    speedOrPeriod: { value: 10, unit: "seconds" },
    amplitude: { value: 0.2, description: "A gentle brightness increase." },
    appearance: "Fade in over the first quarter of the cycle.",
    disappearance: "Fade back to the low starting glow.",
    loopFrames: 300,
    loopFps: 30,
    loopDurationSeconds: 10,
    closure: {
      strategy: "return_to_start",
      seamAvoidance:
        "The final glow level matches the dim initial level exactly.",
    },
  };
  const parsedVisual =
    planning.visualDirectorResponseSchema.parse(visualResponse);
  const sceneAsPrimitive = structuredClone(visualResponse);
  sceneAsPrimitive.candidates[0].plan.elements[0].contentDescription =
    "A complete stone chapel interior with high arched windows and a sunlit floor.";
  sceneAsPrimitive.candidates[0].plan.elements[0].staticTreatment = {
    preparation: "template_primitive",
    description: "Build the chapel interior from basic SVG shapes.",
    required: true,
  };
  const rejectedScenePrimitive =
    planning.visualDirectorResponseSchema.safeParse(sceneAsPrimitive);
  assert.equal(
    rejectedScenePrimitive.success,
    false,
    "a detailed physical scene must not be planned as a template primitive",
  );
  assert.equal(
    rejectedScenePrimitive.error.issues.some((issue) =>
      issue.message.includes("generated_image"),
    ),
    true,
    "scene planning feedback should direct concrete scenes to generated static imagery",
  );
  const generatedScenePlan = structuredClone(sceneAsPrimitive);
  generatedScenePlan.candidates[0].plan.elements[0].staticTreatment = {
    preparation: "generated_image",
    description:
      "Generate a serene chapel interior with a single sunlit focal area.",
    imagePrompt:
      "A serene stone chapel interior with high arched windows and soft morning light on the floor, no people or text.",
    required: true,
  };
  assert.equal(
    planning.visualDirectorResponseSchema.safeParse(generatedScenePlan).success,
    true,
    "the same scene is valid when planned as generated static imagery",
  );
  const abstractBackgroundWithNegativeConstraints =
    planning.validateVisualPlanMediaPlanning([
      {
        overallConcept:
          "A calm abstract gradient field with restrained geometric layers.",
        composition: {
          environment: "An open abstract field with soft color blocks.",
        },
        elements: [
          {
            role: "background",
            behavior: "static",
            contentDescription:
              "Smooth abstract gradient; no texture, photos, text, or concrete environment.",
            placement: "Across the full frame.",
            staticTreatment: {
              preparation: "template_primitive",
              description:
                "Use template color blocks and gradients; no texture, photos, text, or real-world scenery.",
              required: true,
            },
            motionPlan: undefined,
          },
          {
            role: "decoration",
            behavior: "static",
            contentDescription:
              "A soft wide gradient ribbon; no beam, projection, or volumetric light.",
            placement: "Across the center.",
            staticTreatment: {
              preparation: "template_primitive",
              description:
                "A flat template shape, not a realistic light effect.",
              required: true,
            },
            motionPlan: undefined,
          },
        ],
      },
    ]);
  assert.deepEqual(
    abstractBackgroundWithNegativeConstraints,
    [],
    "explicitly excluded scene and lighting terms must not be treated as requested visual content",
  );
  const visualSnapshot = planning.createVisualPlanCandidatesSnapshot({
    response: parsedVisual,
    origin: "song",
    sourceFingerprint: "b".repeat(64),
    audiomapSource: "audio",
    createdAt: now,
    createId: (() => {
      let index = 0;
      return () => `generated-${++index}`;
    })(),
  });
  assert.equal(visualSnapshot.candidates.length, 3);
  assert.equal(visualSnapshot.candidates[0].plan.status, "draft");
  assert.equal(
    visualSnapshot.candidates[0].plan.elements[0].userApproved,
    false,
  );
  assert.equal(visualSnapshot.candidates[0].plan.elements[0].enabled, true);
  assert.equal(
    visualSnapshot.candidates[0].plan.sourceFingerprint,
    "b".repeat(64),
  );
  const approvedVisualSnapshot = structuredClone(visualSnapshot);
  approvedVisualSnapshot.selectedCandidateId =
    approvedVisualSnapshot.candidates[0].candidateId;
  approvedVisualSnapshot.candidates[0].plan.status = "approved";
  approvedVisualSnapshot.candidates[0].plan.approvedAt = now;
  approvedVisualSnapshot.candidates[0].plan.elements =
    approvedVisualSnapshot.candidates[0].plan.elements.map((element) => ({
      ...element,
      userApproved: true,
    }));
  assert.equal(
    planning.visualPlanCandidatesSchema.safeParse(approvedVisualSnapshot)
      .success,
    true,
    "only the explicitly selected candidate can be approved",
  );
  const approvalWithoutTimestamp = structuredClone(approvedVisualSnapshot);
  delete approvalWithoutTimestamp.candidates[0].plan.approvedAt;
  assert.equal(
    planning.visualPlanCandidatesSchema.safeParse(approvalWithoutTimestamp)
      .success,
    false,
    "approved plans require a confirmation timestamp",
  );
  const unselectedApproval = structuredClone(approvedVisualSnapshot);
  unselectedApproval.selectedCandidateId = "missing-candidate";
  assert.equal(
    planning.visualPlanCandidatesSchema.safeParse(unselectedApproval).success,
    false,
    "approval must reference an existing selected candidate",
  );
  const userEditedSimilarity = structuredClone(visualSnapshot);
  userEditedSimilarity.candidates[1].plan.overallConcept =
    userEditedSimilarity.candidates[0].plan.overallConcept;
  userEditedSimilarity.candidates[1].plan.narrative =
    userEditedSimilarity.candidates[0].plan.narrative;
  userEditedSimilarity.candidates[1].plan.composition = structuredClone(
    userEditedSimilarity.candidates[0].plan.composition,
  );
  userEditedSimilarity.candidates[1].plan.elements = structuredClone(
    userEditedSimilarity.candidates[0].plan.elements,
  ).map((element, index) => ({ ...element, elementId: `edited-${index}` }));
  assert.equal(
    planning.visualPlanCandidatesSchema.safeParse(userEditedSimilarity).success,
    true,
    "users can edit candidates freely after generation",
  );
  const multipleApprovals = structuredClone(approvedVisualSnapshot);
  multipleApprovals.candidates[1].plan.status = "approved";
  multipleApprovals.candidates[1].plan.approvedAt = now;
  multipleApprovals.candidates[1].plan.elements =
    multipleApprovals.candidates[1].plan.elements.map((element) => ({
      ...element,
      userApproved: true,
    }));
  assert.equal(
    planning.visualPlanCandidatesSchema.safeParse(multipleApprovals).success,
    false,
    "candidate snapshots cannot contain multiple approved plans",
  );
  const validSongDraftBundle = planning.songVisualContentDraftsSchema.parse({
    emotionProfile: emotionSnapshot,
    candidates: visualSnapshot,
    promptSnapshot: planning.createPlanningPromptSnapshot(
      "b".repeat(64),
      "test-model",
      now,
    ),
  });
  assert.equal(
    validSongDraftBundle.promptSnapshot.emotionSchemaVersion,
    "evidence-emotion-profile-v1",
  );

  const unknownSectionPlan = structuredClone(visualSnapshot);
  const dynamicElement = unknownSectionPlan.candidates[0].plan.elements[0];
  dynamicElement.behavior = "dynamic";
  delete dynamicElement.staticTreatment;
  dynamicElement.motionPlan = {
    startState: "At the center with its original size.",
    movement: "Pulse gently with section energy.",
    directionOrTrajectory: "Expand and contract around the center.",
    speedOrPeriod: { value: 10, unit: "seconds" },
    amplitude: { value: 0.1, description: "A small radial expansion." },
    appearance: "Remain visible across the loop.",
    disappearance: "Return to the starting scale.",
    loopFrames: 300,
    loopFps: 30,
    loopDurationSeconds: 10,
    closure: {
      strategy: "return_to_start",
      seamAvoidance: "Start and end at the same scale and opacity.",
    },
    audioResponse: {
      basis: "sections",
      sectionIds: ["made-up-section"],
      description: "Respond to the listed section only.",
    },
  };
  const parsedUnknownSectionPlan =
    planning.visualPlanCandidatesSchema.parse(unknownSectionPlan);
  assert.equal(
    planning.validateVisualPlanAudioReferences(
      parsedUnknownSectionPlan,
      audiomap,
    ).length,
    1,
    "visual plans must reference existing audiomap sections",
  );

  const paletteOnlyResponse = structuredClone(visualResponse);
  paletteOnlyResponse.candidates[1].plan.overallConcept =
    paletteOnlyResponse.candidates[0].plan.overallConcept;
  paletteOnlyResponse.candidates[1].plan.narrative =
    paletteOnlyResponse.candidates[0].plan.narrative;
  paletteOnlyResponse.candidates[1].plan.composition.focalPoint =
    paletteOnlyResponse.candidates[0].plan.composition.focalPoint;
  paletteOnlyResponse.candidates[1].plan.composition.environment =
    paletteOnlyResponse.candidates[0].plan.composition.environment;
  paletteOnlyResponse.candidates[1].plan.composition.framing =
    paletteOnlyResponse.candidates[0].plan.composition.framing;
  paletteOnlyResponse.candidates[1].plan.elements = structuredClone(
    paletteOnlyResponse.candidates[0].plan.elements,
  );
  paletteOnlyResponse.candidates[1].plan.composition.paletteDirection =
    "Warm rose and amber.";
  assert.equal(
    planning.visualDirectorResponseSchema.safeParse(paletteOnlyResponse)
      .success,
    false,
    "palette-only variants must be rejected",
  );

  const promptSnapshot = planning.createPlanningPromptSnapshot(
    "b".repeat(64),
    "test-model",
    now,
  );
  const visualPrompt = planning.buildVisualDirectorPrompt({
    sourceFingerprint: "b".repeat(64),
    profile: songProfile,
    audiomap,
    emotionProfile: emotionSnapshot,
  });
  assert.equal(promptSnapshot.visualPromptVersion, "visual-director-v1");
  assert.equal(
    promptSnapshot.contentPlanSchemaVersion,
    "visual-content-plan-v1",
  );
  assert.match(visualPrompt, /恰好 3 个独立候选/);
  assert.match(visualPrompt, /不能只换配色或名称/);
  assert.match(visualPrompt, /generated_image/);
  assert.match(visualPrompt, /具体建筑/);
  assert.doesNotMatch(
    visualPrompt,
    /capability_catalog|compositionRoute|visual_spec/,
  );

  const freePrompt = "A paper boat crossing a quiet moonlit river.";
  const freePromptFingerprint = "c".repeat(64);
  const freePromptCandidates = planning.createVisualPlanCandidatesSnapshot({
    response: parsedVisual,
    origin: "prompt",
    sourceFingerprint: freePromptFingerprint,
    createdAt: now,
    createId: (() => {
      let index = 100;
      return () => `prompt-${++index}`;
    })(),
  });
  assert.equal(freePromptCandidates.origin, "prompt");
  assert.equal(freePromptCandidates.audiomapSource, undefined);
  assert.equal(
    freePromptCandidates.candidates[0].plan.audiomapSource,
    undefined,
  );
  const freePromptSchemaSnapshot = planning.createPromptPlanningPromptSnapshot(
    freePromptFingerprint,
    "test-model",
    now,
  );
  assert.equal(
    planning.planningPromptSnapshotSchema.parse(freePromptSchemaSnapshot)
      .emotionPromptVersion,
    undefined,
  );
  const freePromptDirectorPrompt = planning.buildPromptVisualDirectorPrompt({
    sourceFingerprint: freePromptFingerprint,
    prompt: freePrompt,
  });
  assert.match(freePromptDirectorPrompt, /唯一输入/);
  assert.doesNotMatch(
    freePromptDirectorPrompt,
    /audiomap|emotion_profile|song_profile/,
  );

  const {
    audioMapSchema,
    buildReferenceAudiomap,
    createDefaultVisualSpec,
    normalizeVisualSpec,
  } = await server.ssrLoadModule("/src/shared/visual-spec.ts");
  const { analyzeAudioBuffer } = await server.ssrLoadModule(
    "/src/renderer/audio-analysis.ts",
  );
  const { parseScoreRecognition, songProfileSchema } =
    await server.ssrLoadModule("/src/shared/score-recognition.ts");
  const analyzeClicks = (times) => {
    const sampleRate = 16_000;
    const duration = 8;
    const samples = new Float32Array(sampleRate * duration);
    for (const time of times)
      samples.fill(
        0.6,
        Math.round(time * sampleRate),
        Math.round(time * sampleRate) + 100,
      );
    return audioMapSchema.parse(
      analyzeAudioBuffer({
        sampleRate,
        length: samples.length,
        duration,
        numberOfChannels: 1,
        getChannelData: () => samples,
      }),
    );
  };
  for (const times of [[], [0.31, 0.48, 0.94, 2.16, 3.2, 4.75, 5.08, 6.46]]) {
    const result = analyzeClicks(times);
    assert.equal(result.beat_status, "unknown");
    assert.equal(result.bpm, null);
    assert.deepEqual(result.beats, []);
    assert.deepEqual(result.downbeats, []);
    assert.equal(result.onsets.length, times.length);
    assert.equal(result.sections[0].start_bar, null);
  }
  const regular = analyzeClicks(
    Array.from({ length: 12 }, (_, index) => 0.37 + index * 0.53),
  );
  assert.equal(regular.beat_status, "regular");
  assert.ok(Math.abs(regular.bpm - 60 / 0.53) < 0.1);
  assert.equal(regular.beats[0], 0.37);
  assert.deepEqual(regular.downbeats, []);
  const accelerating = [0.37, 1.07, 1.73, 2.35, 2.93, 3.47, 3.97, 4.43];
  const tracked = analyzeClicks(accelerating);
  assert.equal(tracked.beat_status, "tracked");
  assert.equal(tracked.bpm, null);
  assert.deepEqual(tracked.beats, tracked.onsets);
  assert.equal(tracked.beats.length, accelerating.length);

  const answer = (value) => ({ value, confidence: "high" });
  const score = parseScoreRecognition({
    songTitle: answer("三拍测试"),
    lyrics: answer(null),
    tempoBpm: answer("120"),
    tempoUnit: answer("quarter"),
    timeSignature: answer("3 ／ 4"),
    keySignature: answer(12),
    mood: answer(null),
    notesSummary: answer("可读"),
  });
  assert.equal(score.tempoBpm.value, 120);
  assert.equal(score.tempoBpm.confirmed, false);
  assert.equal(score.timeSignature.value, "3/4");
  assert.equal(score.keySignature.value, null);
  assert.equal(score.keySignature.confidence, "unknown");
  assert.ok(songProfileSchema.parse(score).keySignature.recognitionIssue);
  assert.equal(score.lyrics.recognitionIssue, undefined);
  for (const wrong of ["Allegro", 401])
    assert.ok(
      parseScoreRecognition({ tempoBpm: answer(wrong) }).tempoBpm
        .recognitionIssue,
    );
  assert.equal(buildReferenceAudiomap(score).beat_status, "unknown");
  const legacyScore = {
    ...score,
    tempoBpm: { ...score.tempoBpm, confirmed: true },
  };
  assert.equal(buildReferenceAudiomap(legacyScore).bpm, null);
  const reviewed = (value) => ({
    ...score.tempoBpm,
    value,
    confirmed: true,
    reviewedByUser: true,
  });
  const reference = (bpm, meter, unit) =>
    audioMapSchema.parse(
      buildReferenceAudiomap({
        tempoBpm: reviewed(bpm),
        timeSignature: reviewed(meter),
        tempoUnit: reviewed(unit),
      }),
    );
  assert.deepEqual(
    reference(120, "3/4", "quarter").downbeats.slice(0, 3),
    [0, 1.5, 3],
  );
  assert.deepEqual(
    reference(120, "6/8", "dotted-quarter").downbeats.slice(0, 3),
    [0, 1, 2],
  );
  assert.deepEqual(
    reference(120, "6/8", "eighth").downbeats.slice(0, 3),
    [0, 3, 6],
  );
  assert.deepEqual(reference(120, "6/8", null).downbeats, []);
  assert.deepEqual(reference(120, "6/8", null).onsets, []);
  assert.equal(reference(1, "3/4", "quarter").bpm, 1);
  assert.equal(reference(400, "3/4", "quarter").bpm, 400);
  const {
    resolveAudioTiming,
    makeAudioClock,
    getAudioFrame,
    resolveVideoTiming,
    getVideoPlayback,
  } = await server.ssrLoadModule("/src/shared/loop-timing.ts");
  const { freezeRender, validateFrozenRender, fingerprintJson } =
    await server.ssrLoadModule("/src/main/frozen-render.ts");
  const spec = createDefaultVisualSpec(20, 30);
  const music = {
    source: "audio",
    duration_seconds: 180,
    beat_status: "tracked",
    bpm: null,
    bpm_confidence: null,
    beats: [40.45, 41, 41.67, 59.5, 60],
    downbeats: [],
    onsets: [39.99, 41, 60],
    energy_curve: [],
    spectrum_curve: [],
    sections: [{ id: "section", start_seconds: 40 }],
    summary_for_llm: { recommended_loop_seconds: 10 },
  };
  const sync = resolveAudioTiming(spec, music, ["section"]);
  assert.equal(sync.mode, "source_sync");
  assert.equal(sync.rate, 1);
  assert.equal(sync.beatSource, "map");
  assert.equal(sync.bpm, null);
  assert.equal(sync.startSeconds, 40);
  const clock = makeAudioClock(sync, 30, 600, music);
  assert.deepEqual(clock.onsets, [1]);
  assert.equal(getAudioFrame(clock, 30, 30, 600).sourceSeconds, 41);
  assert.equal(getAudioFrame(clock, 30, 30, 600).beatPhase, 0);
  const silentMap = {
    ...music,
    beat_status: "unknown",
    beats: [],
    bpm: null,
    bpm_confidence: null,
  };
  const silentTiming = resolveAudioTiming(spec, silentMap);
  assert.equal(resolveAudioTiming(spec, music).beatSource, "none");
  const silentClock = makeAudioClock(silentTiming, 30, 600, silentMap);
  assert.deepEqual(silentClock.beats, []);
  assert.equal(getAudioFrame(silentClock, 30, 30, 600).beatPhase, null);
  assert.equal(getAudioFrame(clock, 30, 30, 600).onsetPulse, 1);
  assert.equal(getAudioFrame(clock, 0, 30, 600).seamBlend, 0);
  assert.equal(getAudioFrame(clock, 600, 30, 600).seamBlend, 0);
  const overviewMap = { ...music, duration_seconds: 10, beats: [1, 1.5] };
  const overview = resolveAudioTiming(spec, overviewMap);
  assert.equal(overview.mode, "song_overview");
  assert.equal(overview.rate, 0.5);
  assert.equal(
    getAudioFrame(makeAudioClock(overview, 30, 600, overviewMap), 30, 30, 600)
      .sourceSeconds,
    0.5,
  );

  const approved = freezeRender(spec, {
    version: 2,
    fps: 30,
    totalFrames: 600,
    loopFrames: 600,
    audio: sync,
    audioMapFingerprint: fingerprintJson(music),
    audioFileFingerprint: "f".repeat(64),
    assets: {},
  });
  assert.equal(
    validateFrozenRender(approved, spec, music).timing.loopFrames,
    600,
  );
  const rewritten = normalizeVisualSpec(spec, music).spec;
  assert.equal(rewritten.loop.loop_frames, 300);
  assert.throws(
    () => validateFrozenRender(approved, rewritten, music),
    /编译快照/,
  );
  assert.throws(
    () => validateFrozenRender(approved, spec, overviewMap),
    /编译快照/,
  );
  assert.throws(() => validateFrozenRender(undefined, spec, music), /重新编译/);
  const { beat_status: _legacyBeatStatus, ...legacyMap } = {
    ...music,
    bpm: 120,
  };
  const legacyAudio = {
    ...sync,
    beatSource: "map",
    bpm: 120,
    beatOffsetSeconds: legacyMap.beats[0],
  };
  const legacy = freezeRender(spec, {
    ...approved.timing,
    version: 1,
    audio: legacyAudio,
    audioMapFingerprint: fingerprintJson(legacyMap),
  });
  assert.equal(validateFrozenRender(legacy, spec, legacyMap).timing.version, 1);
  assert.equal(
    resolveAudioTiming(spec, legacyMap, ["section"]).beatSource,
    "none",
  );
  const legacyClock = makeAudioClock(
    { ...legacyAudio, beatSource: "bpm" },
    30,
    600,
    legacyMap,
    true,
  );
  assert.ok(legacyClock.beats.length > 0);

  const video = resolveVideoTiming(600, 30, 2.13);
  const playback = getVideoPlayback(video);
  assert.equal(600 % video.periodFrames, 0);
  assert.ok(video.periodFrames < 600 && playback.overlapOutputFrames > 1);
  assert.equal(
    playback.mainSourceFrames + video.overlapSourceFrames,
    video.sourceFrames,
  );
  assert.ok(
    Math.abs(playback.rate * video.periodFrames - playback.mainSourceFrames) <
      1e-8,
  );
} finally {
  await server.close();
}

console.log("Visual content planning contract checks passed.");
