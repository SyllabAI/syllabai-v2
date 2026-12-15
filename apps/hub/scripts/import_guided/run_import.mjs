#!/usr/bin/env node
/**
 * HUB IMPORT RUNNER — guided-lessons channel (hub/lesson-import + sme-question-package).
 *
 * DUAL-FEED since the figures-0.2 generation (operator trace 1a1820011919e8b9):
 *   FEED=fullcorpus-v2   (default, byte-for-byte the original of-record feed)
 *                        promotion ROUND-FULLCORPUS-PROMOTION-20261026 (trace
 *                        1a17763c15632259, commit 2c76500677ff82fb7732c87402ebbf7fecc6e599
 *                        on SyllabAI/syllabai-resources), fed by hub-import-manifest-v2.json
 *                        (format hub-import-manifest/1.0, 224 artifacts: 112 hub-lesson-import
 *                        + 112 sme-question-package). Adapter guided-lesson-0.1--hub-lesson-import-1.0.
 *   FEED=figures-0.2-v3  the figures generation (ROUND-FIGURES-0.2-PROMOTION-20261028): fed by
 *                        hub-import-manifest-v3.json @ the namespace-complete promotion commit,
 *                        224 artifacts (112 hub-lesson-import-1.1 + 112 sme-question-package,
 *                        packages byte-identical to v2). Adapter
 *                        guided-lesson-0.2--hub-lesson-import-1.1 — figures are additive
 *                        metadata OUTSIDE the canonical authored stream (adapter spec 0.2 §7):
 *                        the per-note stream anchors equal the INT-3 fullcorpus record exactly.
 *
 * Contract of record: download/integration/ADAPTER-SPEC-guided-lesson-0.1-to-hub.md (v2 feed)
 * and integration/ADAPTER-SPEC-guided-lesson-0.2-to-hub-1.1.md (figures feed, resources repo).
 * The runner is manifest-driven, fail-closed and additive:
 *   P0   preflight        — promotion commit resolves; tree/parent/message match the
 *                           promotion receipt; commit remains a main ancestor (or, declared
 *                           pending promotion: the head of the feed's integration branch —
 *                           disclosed in the receipt; re-run post-merge enforces ancestry).
 *   G-A  manifest         — fetched @ the pinned commit, byte-identical to the lane
 *                           survivor; format/version/kinds/counts/conservation blocks sane.
 *   G-B  fetch+verify     — all 224 artifacts fetched raw @ the pinned commit; per-artifact
 *                           sha256 + byte length == manifest entry (retry-once, pooled).
 *   G-C  schema (S)       — ajv draft-07 ×224 against both target schemas fetched @ the
 *                           SAME commit (schemas byte-anchored to lane survivors).
 *   G-D  cross-refs (X)   — derived-ID grammar (§5); module checkRefs ↔ package questions
 *                           bidirectional 1:1 in order; source-block provenance pinned;
 *                           figures feed: figureIds ↔ figures.moduleIds closure both ways.
 *   G-E  stream (Φ)       — canonical authored stream (adapter spec §7) recomputed from the
 *                           fetched artifacts; per-note sha256+chars vs the feed's INT-3
 *                           record anchors ×112; wave subtotals + grand stream vs manifest
 *                           conservation; figures feed additionally re-proves equality vs
 *                           the legacy INT-3 fullcorpus anchors (figures carried no prose).
 *   LAND                  — byte-exact atomic landing into the hub content tree
 *                           (content/igcse-chemistry-19/guided-lessons|guided-questions/ +
 *                           guided-import.json index). Additive-only for the v2 feed: an
 *                           existing file with DIFFERENT bytes aborts. The figures feed is a
 *                           DECLARED REVISION (G-DELTA): only the 112 lesson files may carry
 *                           new bytes; question files must stay byte-identical.
 *   G-V  post-land        — cold re-read ×224 re-hashed vs manifest; closing identity
 *                           re-derived from disk (figures feed: figure counts too); loader-path
 *                           probe (loadContentJson rel shape); static-build pickup probe;
 *                           idempotence re-probe (all 224 report identical-exists).
 *
 * No landing occurs unless every gate through G-E is green. Receipt of record:
 * download/integration/HUB-IMPORT-RUN-<date>[-figures-02].json (lane side) + the in-pack
 * guided-import.json (hub side).
 *
 * Lane discipline: remote traffic is READ-ONLY GitHub contents API at the pinned commit;
 * the token is never echoed; zero DB contact (the hub's content plane is the committed
 * content/ tree — ADR-021 discipline — not a database).
 *
 * Run: FEED=figures-0.2-v3 node apps/hub/scripts/import_guided/run_import.mjs
 */
import { createRequire } from "node:module";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { validateChunkLaw } from "../../src/lib/guided-chunk-law.mjs";

const require = createRequire(import.meta.url);
// ajv resolution: relative to this runner first (portable across checkouts),
// then the of-record legacy anchor (v2-era workspace node_modules).
const Ajv = (() => {
  try { return require(require.resolve("ajv")); } catch {}
  try { return require("/home/z/my-project/scripts/ajvkit/node_modules/ajv"); } catch {} // stage-lane ajv kit (untracked)
  return require("/home/z/my-project/syllabai-v2/node_modules/ajv"); // legacy of-record anchor
})();

// ── lane workspace anchors (of-record run locations) ────────────────────────
const REPO = "SyllabAI/syllabai-resources";
const TOKEN_PATH = "/home/z/my-project/.creds/gh-pat.candidate";
const SURVIVOR_DIR = "/home/z/my-project/download/integration";
const TMP = "/home/z/my-project/.tmp/fig4";
const HUB = process.env.HUB_ROOT || "/home/z/my-project/syllabai-v2/apps/hub";

// ── feed configs (each feed carries its own of-record constants) ────────────
const FEEDS = {
  "fullcorpus-v2": {
    manifest: "hub-import-manifest-v2.json",
    manifest_version: 2,
    lesson_kind: "hub-lesson-import",
    adapter: "guided-lesson-0.1--hub-lesson-import-1.0",
    promo: {
      commit: "2c76500677ff82fb7732c87402ebbf7fecc6e599",
      tree: "5079876a89a8eda65eba7c7ec76b6a20c3e3cc8d",
      parent: "3cd29bcccfaab0210deba025283098dfa6c875b6",
      trace: "1a17763c15632259",
    },
    integration_branch: null, // ancestry of record, no pending-promotion mode
    artifact_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0
    schemas: {
      hub: `${SURVIVOR_DIR}/schema/hub-lesson-import.1.0.schema.json`,
      pkg: `${SURVIVOR_DIR}/schema/sme-question-package.1.0.schema.json`,
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.0.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.0.schema.json",
    },
    survivors: {
      manifest: `${SURVIVOR_DIR}/hub-import-manifest-v2.json`,
      int3: `${SURVIVOR_DIR}/INT-3-transform-record-fullcorpus.json`,
    },
    receipt: `${SURVIVOR_DIR}/HUB-IMPORT-RUN-20261026.json`,
    identity: {
      notes: 112,
      lessons: 239,
      checks: 1195,
      keyPoints: 1212,
      distractors: 3565,
      glossaryTerms: 654,
      authored_chars_conserved: 1347771,
    },
    figures_feed: false,
    landing: "additive",
    relFor(a) {
      const base = a.path.split("/").pop();
      const dir = a.kind === "hub-lesson-import" ? "hub-import" : a.kind === "sme-question-package" ? "question-packages" : null;
      if (!dir || !base) throw new Error(`unmappable artifact path: ${a.path} (kind ${a.kind})`);
      return `SME-GuidedLessons/integration/${dir}/${base}`;
    },
    pathFamily(a) {
      const b = a.path.split("/").pop();
      return (
        (a.kind === "hub-lesson-import" && (a.path.startsWith("transformed/full-corpus/hub-import/") || a.path.startsWith("SME-GuidedLessons/integration/hub-import/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("transformed/full-corpus/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages/")))
      ) && !!b;
    },
  },
  "figures-0.2-v3": {
    manifest: "hub-import-manifest-v3.json",
    manifest_version: 3,
    lesson_kind: "hub-lesson-import-1.1",
    adapter: "guided-lesson-0.2--hub-lesson-import-1.1",
    promo: {
      commit: "88a41a98ee82986e99f3fde960e980ff11e7953f", // namespace-complete commit C of the resources PR #207
      tree: "a79aa8c15afa94b0b311c7b9b74a94f608de0c15",
      parent: "6563ba963734bbd0df330eb48e7929e40fc6f1ce",
      trace: "1a1820011919e8b9",
    },
    integration_branch: "integration/figures-0.2-20261028", // pending-promotion mode allowed on this branch
    artifact_pin: "cc8621ed27468d760112728e937b44ddf6116cda", // commit A — the guided-lesson/0.2 source generation (lesson channel)
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the question packages remain the v2 generation, byte-identical
    schemas: {
      hub: "/home/z/my-project/scripts/fig4-hub-lesson-import.1.1.schema.json",
      pkg: `${TMP}/up/schema-sme-question-package.1.0.schema.json`,
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.1.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.0.schema.json",
    },
    survivors: {
      manifest: `${TMP}/out/hub-import-manifest-v3.json`,
      int3: `${TMP}/out/INT-3-transform-record-figures-0.2.json`,
      int3Legacy: `${TMP}/up/INT-3-transform-fullcorpus.json`, // stream equality cross-anchor
    },
    receipt: `${SURVIVOR_DIR}/HUB-IMPORT-RUN-20261028-figures-02.json`,
    identity: {
      notes: 112,
      lessons: 239,
      checks: 1195,
      keyPoints: 1212,
      distractors: 3565,
      glossaryTerms: 654,
      authored_chars_conserved: 1347771,
      figures: 200,
      figures_module_mapped: 122,
      figures_note_level: 78,
    },
    figures_feed: true,
    landing: "revision", // declared G-DELTA: only the 112 lesson files may change bytes
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v3 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.1" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.1/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages/"))
      );
    },
  },
  "worked-examples-v4": {
    manifest: "hub-import-manifest-v4.json",
    manifest_version: 4,
    lesson_kind: "hub-lesson-import-1.1",
    adapter: "guided-lesson-0.2--hub-lesson-import-1.1",
    promo: {
      commit: "6d0eb77d62404ddd5724cb35cee6d8c6a2a77e85", // commit C of resources PR #212 (namespace-complete: 0.2 revision + 1.1 outputs + manifest v4 + records)
      tree: "3a6a50c5ae9e7b93145f31068367ddf95fae6131",
      parent: "4f68b1a99246f4521da48a8f8c477935114ae11f",
      trace: "1a183e5ea252e9b5",
    },
    integration_branch: "integration/worked-examples-1.0-20261029", // pending-promotion mode allowed on this branch
    artifact_pin: "8ea8c63a46d75fc54733900dfecf5d3c5c93bbde", // commit A — the worked-example source revision (lesson channel)
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the question packages stay byte-identical
    schemas: {
      hub: "/home/z/my-project/scripts/fig4-hub-lesson-import.1.1.schema.json",
      pkg: `/home/z/my-project/.tmp/fig4/up/schema-sme-question-package.1.0.schema.json`,
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.1.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.0.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/.tmp/we1/out/hub-import-manifest-v4.json",
      int3: "/home/z/my-project/.tmp/we1/out/INT-3-transform-record-worked-examples-1.0.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261029-worked-examples-10.json`,
    identity: {
      notes: 112,
      lessons: 239,
      checks: 1195,
      keyPoints: 1212,
      distractors: 3565,
      glossaryTerms: 654,
      figures: 200,
      figures_module_mapped: 122,
      figures_note_level: 78,
      workedExamples_populated: 112,
      workedExamples_null: 0,
      authored_chars_conserved: 1426764,
      authored_chars_v3_baseline: 1347771,
      added_chars: 78993,
    },
    figures_feed: true,
    we_feed: true, // declared stream-delta feed: the legacy-stream equality gate is NOT asserted — the 86 WE blocks ARE the declared delta (per-note law: chars == v3 anchor + WE block, INT record)
    landing: "revision", // declared G-DELTA: all 112 lesson files re-pin (86 content delta + 26 pin-only); packages byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v4 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.1" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.1/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages/"))
      );
    },
  },
  "figures-2-1-v5": {
    manifest: "hub-import-manifest-v5.json",
    manifest_version: 5,
    lesson_kind: "hub-lesson-import-1.2",
    adapter: "guided-lesson-0.3--hub-lesson-import-1.2",
    directive: "run the full 112-note figures-2.1 captions chain — import the 1.2 generation (traces 1a188a15ac19ed05 + 1a188c14685e2965)",
    promo: {
      commit: "48d9c656628a3f2f78348ba738b2cb0d437e4abc", // commit C of resources PR #222 (namespace-complete: 0.3 revision + 1.2 outputs + manifest v5 + records)
      tree: "aca6dd873565fcd01200775da567bcecd7b9bf81",
      parent: "1ed554ec60fb9c0a41303946312ba50bb0a8834f", // commit A — the source-0.3 captions generation
      trace: "1a188c14685e2965",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "1ed554ec60fb9c0a41303946312ba50bb0a8834f", // commit A — the source-0.3 captions generation (lesson channel)
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the question packages stay byte-identical
    schemas: {
      hub: "/home/z/my-project/scripts/fig21-survivors/hub-lesson-import.1.2.schema.json",
      pkg: "/home/z/my-project/scripts/fig21-survivors/sme-question-package.1.0.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.2.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.0.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/fig21-survivors/hub-import-manifest-v5.json",
      int3: "/home/z/my-project/scripts/fig21-survivors/INT-3-transform-record-figures-2.1.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261030-figures-2-1.json`,
    identity: {
      notes: 112,
      lessons: 239,
      checks: 1195,
      keyPoints: 1212,
      distractors: 3565,
      glossaryTerms: 654,
      figures: 200,
      figures_module_mapped: 122,
      figures_note_level: 78,
      workedExamples_populated: 112,
      workedExamples_null: 0,
      authored_chars_conserved: 1426764,
      authored_chars_v3_baseline: 1347771,
      added_chars: 78993,
      captions_coalesced: 143,
      captions_row_context: 16,
      captions_inline: 3,
      captions_none: 38,
    },
    figures_feed: true,
    we_feed: true, // the v4 stream is the declared baseline; this feed's equality gate is per-note vs the v4 bytes (captions are not §7 tokens)
    landing: "revision", // declared G-DELTA: the 112 lesson files re-pin (captions delta); packages byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v5 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.2" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.2/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages/"))
      );
    },
    targetSchemas: ["hub/lesson-import/1.2", "sme-question-package/1.0"],
  },
  "figures-2-2-v6": {
    manifest: "hub-import-manifest-v6.json",
    manifest_version: 6,
    lesson_kind: "hub-lesson-import-1.3",
    adapter: "guided-lesson-0.4--hub-lesson-import-1.3",
    directive: "run the full 112-note figures-2.2 binding chain — import the 1.3 generation (traces 1a18923d3913e2ed + 1a1892c0212a94fd)",
    promo: {
      commit: "7e31c64e1f87da85cb7fcfc95c9c6482ee73bc00", // commit C of resources PR #227 (namespace-complete: 0.4 revision + 1.3 outputs + manifest v6 + records)
      tree: "6d932a3955bc2f1fd336a7bdac125c50c1f126a7",
      parent: "71922d1510ee9e00400667670b40f36e1ae5d456", // commit A — the source-0.4 binding generation
      trace: "1a1892c0212a94fd",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // commit A — the source-0.4 binding generation (lesson channel)
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the question packages stay byte-identical
    schemas: {
      hub: "/home/z/my-project/scripts/fig22-survivors/hub-lesson-import.1.3.schema.json",
      pkg: "/home/z/my-project/scripts/fig22-survivors/sme-question-package.1.0.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.3.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.0.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/fig22-survivors/hub-import-manifest-v6.json",
      int3: "/home/z/my-project/scripts/fig22-survivors/INT-3-transform-record-figures-2.2.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261030-figures-2-2.json`,
    identity: {
      notes: 112,
      lessons: 239,
      checks: 1195,
      keyPoints: 1212,
      distractors: 3565,
      glossaryTerms: 654,
      figures: 200,
      figures_module_mapped: 122,
      figures_note_level: 78,
      workedExamples_populated: 112,
      workedExamples_null: 0,
      authored_chars_conserved: 1426764,
      authored_chars_v3_baseline: 1347771,
      added_chars: 78993,
      captions_coalesced: 143,
      captions_row_context: 16,
      captions_inline: 3,
      captions_none: 38,
      binding_heading_unique: 90,
      binding_sole_lesson: 0,
      binding_content_overlap: 12,
      binding_note_level: 78,
      binding_unresolved: 20,
      figures_binding_narrowed: 102,
      figures_claims_changed: 12,
      figures_wholesale_claims_kept: 2,
    },
    figures_feed: true,
    we_feed: true, // the 1.2 stream is the declared baseline; this feed's equality gate is per-note vs the figures-2.1 INT-3 anchors (binding/claims are not §7 tokens)
    landing: "revision", // declared G-DELTA: the 112 lesson files re-pin (binding delta); packages byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v6 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages/"))
      );
    },
    targetSchemas: ["hub/lesson-import/1.3", "sme-question-package/1.0"],
  },
  "r3-check-types-v7": {
    manifest: "hub-import-manifest-v7.json",
    manifest_version: 7,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v7 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.3": 110, "hub-lesson-import-1.4": 2 }, // generation-union census
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-A pilot chain — import the 1.4/1.1 generation (queue trace 1a189fd011119961, operator execute trace 1a18a0218b7f44fd)",
    promo: {
      // promotion commit of record = the resources PR #228 MERGE commit (byte-identical
      // content to branch commit C 6aab46b; message carries the execute trace)
      commit: "11e63360e498c0d83eb98fb65dc7ab87d166159f",
      tree: "adf81106283bb92f6fc05130ea8945d3caaa33cf",
      parent: "3b2ce8da700b80f51700fb34fc721c90d6654d6b", // resources main at the merge
      trace: "1a18a0218b7f44fd",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // the 110 untouched lessons keep the source-0.4 (1.3) pin
    artifact_pins_by_note: {
      // the 2 pilot notes re-pin BOTH channels to the source-0.5 generation (commit A)
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the 110 untouched packages stay byte-identical
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        "rn_2MpXPtNXvn8pQm3r.hub-lesson-import.json",
        "rn_8T5GfPn2q7sY2YCh.hub-lesson-import.json",
        "rn_2MpXPtNXvn8pQm3r.sme-question-package.json",
        "rn_8T5GfPn2q7sY2YCh.sme-question-package.json",
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v7.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-check-types.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261030-r3-check-types.json`,
    identity: {
      notes: 112,
      lessons: 239,
      checks: 1211,
      keyPoints: 1212,
      distractors: 3565,
      glossaryTerms: 654,
      figures: 200,
      figures_module_mapped: 122,
      figures_note_level: 78,
      workedExamples_populated: 112,
      workedExamples_null: 0,
      authored_chars_conserved: 1429907,
      authored_chars_v3_baseline: 1347771,
      added_chars: 82136,
      captions_coalesced: 143,
      captions_row_context: 16,
      captions_inline: 3,
      captions_none: 38,
      binding_heading_unique: 90,
      binding_sole_lesson: 0,
      binding_content_overlap: 12,
      binding_note_level: 78,
      binding_unresolved: 20,
      figures_binding_narrowed: 102,
      figures_claims_changed: 12,
      figures_wholesale_claims_kept: 2,
      checks_written: 16,
      checks_mcq: 1195,
      written_recall: 8,
      written_explain_why: 4,
      written_application: 4,
    },
    figures_feed: true,
    we_feed: true, // the 1.3 stream is the declared baseline; this feed's equality gate is per-note vs the figures-2.2 INT-3 anchors (110 exact; 2 pilots carry the 16 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 4 pilot files re-pin (2 lessons + 2 packages); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v7 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },
  "r3-stageb1-v8": {
    manifest: "hub-import-manifest-v8.json",
    manifest_version: 8,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v8 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.3": 100, "hub-lesson-import-1.4": 12 }, // generation-union census (stage-A pilots + S-B1 tranche at 1.4)
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-B wave 1 chain — import the S-B1 tranche (the wave-1 authoring register: 10 notes / 24 lessons / 96 written items; operator execute trace 1a18bc1ca2cf48e5 'stage B proceed')",
    promo: {
      // promotion commit of record = the resources PR #230 MERGE commit (byte-identical
      // content to branch commit C cde7df89; message carries the execute trace)
      commit: "763e730afc815d88f0880b34d3d2594103318a95",
      tree: "fad4ffcd3bc50a88ae4a02d1ec155603ef08b2f5",
      parent: "a6c7f09532296ec57b7c1ec9292076d239c48303", // resources main at the merge
      trace: "1a18bc1ca2cf48e5",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // the 100 untouched lessons keep the source-0.4 (1.3) pin
    artifact_pins_by_note: {
      // the 12 R3 notes (2 stage-A pilots + 10 S-B1) re-pin BOTH channels to the
      // source-0.5 generation: pilots -> stage-A commit A, S-B1 -> S-B1 commit A
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_2d6Yb8GwGfRRd6pZ: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_4SgDJv8rKxpQQSBh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_HZM2WRjPPT8Srcxt: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_JCfdFrHsCkrmMbFj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_TM4QVMgXVxs4vbfY: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_fQSYvKRMDBj3s2Bx: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_jNJ4gTmcHqdFqsNh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_kJg2gwF77vdFZZ2H: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_wTtM2fQVVjntRm64: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_xT8XsdJtDX5gNFXj: "78ad6a2073c669231bb40bd7266674a257c6003e",
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the 100 untouched packages stay byte-identical
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        "rn_2d6Yb8GwGfRRd6pZ.hub-lesson-import.json",
        "rn_4SgDJv8rKxpQQSBh.hub-lesson-import.json",
        "rn_HZM2WRjPPT8Srcxt.hub-lesson-import.json",
        "rn_JCfdFrHsCkrmMbFj.hub-lesson-import.json",
        "rn_TM4QVMgXVxs4vbfY.hub-lesson-import.json",
        "rn_fQSYvKRMDBj3s2Bx.hub-lesson-import.json",
        "rn_jNJ4gTmcHqdFqsNh.hub-lesson-import.json",
        "rn_kJg2gwF77vdFZZ2H.hub-lesson-import.json",
        "rn_wTtM2fQVVjntRm64.hub-lesson-import.json",
        "rn_xT8XsdJtDX5gNFXj.hub-lesson-import.json",
        "rn_2d6Yb8GwGfRRd6pZ.sme-question-package.json",
        "rn_4SgDJv8rKxpQQSBh.sme-question-package.json",
        "rn_HZM2WRjPPT8Srcxt.sme-question-package.json",
        "rn_JCfdFrHsCkrmMbFj.sme-question-package.json",
        "rn_TM4QVMgXVxs4vbfY.sme-question-package.json",
        "rn_fQSYvKRMDBj3s2Bx.sme-question-package.json",
        "rn_jNJ4gTmcHqdFqsNh.sme-question-package.json",
        "rn_kJg2gwF77vdFZZ2H.sme-question-package.json",
        "rn_wTtM2fQVVjntRm64.sme-question-package.json",
        "rn_xT8XsdJtDX5gNFXj.sme-question-package.json",
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v8.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-stageb1.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261030-r3-stageb1.json`,
    identity: {
      notes: 112,
      lessons: 239,
      checks: 1307,
      keyPoints: 1212,
      distractors: 3565,
      glossaryTerms: 654,
      figures: 200,
      figures_module_mapped: 122,
      figures_note_level: 78,
      workedExamples_populated: 112,
      workedExamples_null: 0,
      authored_chars_conserved: 1452661,
      authored_chars_v3_baseline: 1347771,
      added_chars: 104890,
      captions_coalesced: 143,
      captions_row_context: 16,
      captions_inline: 3,
      captions_none: 38,
      binding_heading_unique: 90,
      binding_sole_lesson: 0,
      binding_content_overlap: 12,
      binding_note_level: 78,
      binding_unresolved: 20,
      figures_binding_narrowed: 102,
      figures_claims_changed: 12,
      figures_wholesale_claims_kept: 2,
      checks_written: 112,
      checks_mcq: 1195,
      written_recall: 56,
      written_explain_why: 28,
      written_application: 28,
    },
    figures_feed: true,
    we_feed: true, // the v8 stream is the declared baseline; this feed's equality gate is per-note vs the INT-3 r3-stageb1 anchors (100 exact at v7; 2 pilots at stage-A exactly; 10 S-B1 notes carry the 96 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 20 S-B1 files re-pin (10 lessons + 10 packages); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v8 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },
  "r3-stageb3-v10": {
    manifest: "hub-import-manifest-v10.json",
    manifest_version: 10,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v10 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.3": 76, "hub-lesson-import-1.4": 36 }, // generation-union census (2 stage-A pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 at 1.4)
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-B wave 3 chain — import the S-B3 tranche (the wave-3 authoring register: 12 notes / 24 lessons / 96 written items; operator ignition trace 1a18c9f53d7b8dd1 'wave 3 proceed'). Declared hub revision = 48 files: the 24 S-B2 re-issues (PR #237 generation, bytes fetched @ pin — the S-B2 hub import rides this cumulative manifest) + the 24 S-B3 re-issues",
    promo: {
      // promotion commit of record = the resources PR #240 MERGE commit (S-B3 commit C 1199c3c
      // content; merge-order convention: #237 merged first as e679c919, disclosed in receipts)
      commit: "163cb2f32848136ccf3cf1d29bb918b0e61a3fcd",
      tree: "77a6a1ea9464eb14b9e9731ec53e499cb46ff555",
      parent: "c09b05bb2645f637f3d4efb572810ebdd52c216f", // resources main first-parent at the #240 merge (advanced past e679c919 with unrelated lanes mid-wave; disclosed in receipts)
      trace: "1a18c9f53d7b8dd1",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // the 76 untouched lessons keep the source-0.4 (1.3) pin
    artifact_pins_by_note: {
      // the 36 R3 notes (2 pilots + 10 S-B1 + 12 S-B2 + 12 S-B3) re-pin BOTH channels to
      // their source-0.5 generation commits
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_2d6Yb8GwGfRRd6pZ: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_4SgDJv8rKxpQQSBh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_HZM2WRjPPT8Srcxt: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_JCfdFrHsCkrmMbFj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_TM4QVMgXVxs4vbfY: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_fQSYvKRMDBj3s2Bx: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_jNJ4gTmcHqdFqsNh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_kJg2gwF77vdFZZ2H: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_wTtM2fQVVjntRm64: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_xT8XsdJtDX5gNFXj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_2VnK66PqbvFKdKYt: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_S7GPh8BBPBbmhYKm: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_cTk2cs2h2BKQ3y3B: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_QVmDs8X4szpds3cP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TWGVV6RXN3Ktqb9h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_RvgxXR36425BFMcx: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_YBWYstSRgM2QPzQq: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_R3ptwxGTTvdBFvyP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TsfqyK9BYMtN2Bfd: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_kb2VkFMdBTbmG33t: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_vzGMZxqQtWYVWB7h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_b3XCzdtfQddbJjVf: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_Syxyh4Fct8KFg8NQ: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mBqgkpZ3hbSBmWCC: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_N4HX8tqbdhTQcHyS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_VyXFNyxZHZGkxqTG: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_vXPcH3vS8wv7BFkK: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_pWzTTBv3B4yGFfj3: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_yj4y972FxCWnDnSg: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_Hkwmd9GSp3gdxxR5: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_4tzwS4GZjPybwtkS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_T55t3HNsgyZcXZtN: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mbcBZkygY4YpG2bf: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_8Nv33F4dD3kkZnY6: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4"
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the 76 untouched packages stay byte-identical
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        // 48 declared: 24 S-B2 re-issues (hub revision rides this manifest) + 24 S-B3 re-issues
        "rn_2VnK66PqbvFKdKYt.hub-lesson-import.json",
        "rn_S7GPh8BBPBbmhYKm.hub-lesson-import.json",
        "rn_cTk2cs2h2BKQ3y3B.hub-lesson-import.json",
        "rn_QVmDs8X4szpds3cP.hub-lesson-import.json",
        "rn_TWGVV6RXN3Ktqb9h.hub-lesson-import.json",
        "rn_RvgxXR36425BFMcx.hub-lesson-import.json",
        "rn_YBWYstSRgM2QPzQq.hub-lesson-import.json",
        "rn_R3ptwxGTTvdBFvyP.hub-lesson-import.json",
        "rn_TsfqyK9BYMtN2Bfd.hub-lesson-import.json",
        "rn_kb2VkFMdBTbmG33t.hub-lesson-import.json",
        "rn_vzGMZxqQtWYVWB7h.hub-lesson-import.json",
        "rn_b3XCzdtfQddbJjVf.hub-lesson-import.json",
        "rn_Syxyh4Fct8KFg8NQ.hub-lesson-import.json",
        "rn_mBqgkpZ3hbSBmWCC.hub-lesson-import.json",
        "rn_N4HX8tqbdhTQcHyS.hub-lesson-import.json",
        "rn_VyXFNyxZHZGkxqTG.hub-lesson-import.json",
        "rn_vXPcH3vS8wv7BFkK.hub-lesson-import.json",
        "rn_pWzTTBv3B4yGFfj3.hub-lesson-import.json",
        "rn_yj4y972FxCWnDnSg.hub-lesson-import.json",
        "rn_Hkwmd9GSp3gdxxR5.hub-lesson-import.json",
        "rn_4tzwS4GZjPybwtkS.hub-lesson-import.json",
        "rn_T55t3HNsgyZcXZtN.hub-lesson-import.json",
        "rn_mbcBZkygY4YpG2bf.hub-lesson-import.json",
        "rn_8Nv33F4dD3kkZnY6.hub-lesson-import.json",
        "rn_2VnK66PqbvFKdKYt.sme-question-package.json",
        "rn_S7GPh8BBPBbmhYKm.sme-question-package.json",
        "rn_cTk2cs2h2BKQ3y3B.sme-question-package.json",
        "rn_QVmDs8X4szpds3cP.sme-question-package.json",
        "rn_TWGVV6RXN3Ktqb9h.sme-question-package.json",
        "rn_RvgxXR36425BFMcx.sme-question-package.json",
        "rn_YBWYstSRgM2QPzQq.sme-question-package.json",
        "rn_R3ptwxGTTvdBFvyP.sme-question-package.json",
        "rn_TsfqyK9BYMtN2Bfd.sme-question-package.json",
        "rn_kb2VkFMdBTbmG33t.sme-question-package.json",
        "rn_vzGMZxqQtWYVWB7h.sme-question-package.json",
        "rn_b3XCzdtfQddbJjVf.sme-question-package.json",
        "rn_Syxyh4Fct8KFg8NQ.sme-question-package.json",
        "rn_mBqgkpZ3hbSBmWCC.sme-question-package.json",
        "rn_N4HX8tqbdhTQcHyS.sme-question-package.json",
        "rn_VyXFNyxZHZGkxqTG.sme-question-package.json",
        "rn_vXPcH3vS8wv7BFkK.sme-question-package.json",
        "rn_pWzTTBv3B4yGFfj3.sme-question-package.json",
        "rn_yj4y972FxCWnDnSg.sme-question-package.json",
        "rn_Hkwmd9GSp3gdxxR5.sme-question-package.json",
        "rn_4tzwS4GZjPybwtkS.sme-question-package.json",
        "rn_T55t3HNsgyZcXZtN.sme-question-package.json",
        "rn_mbcBZkygY4YpG2bf.sme-question-package.json",
        "rn_8Nv33F4dD3kkZnY6.sme-question-package.json"
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v10.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-stageb3.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261030-r3-stageb3.json`,
    identity: {
      "notes": 112,
      "lessons": 239,
      "checks": 1499,
      "keyPoints": 1212,
      "distractors": 3565,
      "glossaryTerms": 654,
      "figures": 200,
      "figures_module_mapped": 122,
      "figures_note_level": 78,
      "workedExamples_populated": 112,
      "workedExamples_null": 0,
      "authored_chars_conserved": 1501204,
      "authored_chars_v3_baseline": 1347771,
      "added_chars": 153433,
      "captions_coalesced": 143,
      "captions_row_context": 16,
      "captions_inline": 3,
      "captions_none": 38,
      "binding_heading_unique": 90,
      "binding_sole_lesson": 0,
      "binding_content_overlap": 12,
      "binding_note_level": 78,
      "binding_unresolved": 20,
      "figures_binding_narrowed": 102,
      "figures_claims_changed": 12,
      "figures_wholesale_claims_kept": 2,
      "checks_written": 304,
      "checks_mcq": 1195,
      "written_recall": 152,
      "written_explain_why": 76,
      "written_application": 76
    },
    figures_feed: true,
    we_feed: true, // the v10 stream is the declared baseline; this feed's equality gate is per-note vs the INT-3 r3-stageb3 anchors (76 exact at v9; 24 prior-R3 at their own anchors exactly; 12 S-B3 notes carry the 96 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 48 declared files re-pin (24 S-B2 + 24 S-B3); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v10 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },
  "r3-stageb4-v11": {
    manifest: "hub-import-manifest-v11.json",
    manifest_version: 11,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v11 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.3": 65, "hub-lesson-import-1.4": 47 }, // generation-union census (2 stage-A pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 at 1.4)
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-B wave 4 chain — import the S-B4 tranche (the wave-4 authoring register: 11 notes / 22 lessons / 88 written items; operator ignition trace 1a18d09c1263e991 'stage-B wave 4 proceed'). Declared hub revision = 22 files: the 11 S-B4 re-issues (PR #242 generation, bytes fetched @ pin). The S-B2/S-B3 re-issues are already live on the hub at their v9/v10 pins and are re-proved byte-identical at this manifest",
    promo: {
      // promotion commit of record = the resources PR #242 MERGE commit (S-B4 commit C e5531961
      // content; merge-order convention: #240 merged 163cb2f first, then main advanced with the
      // unrelated F124 lane #241 to c0a0e69 — the wave-open main — disclosed in receipts)
      commit: "e76925db1921015a29bf8b18ab9644f44bdb9129",
      tree: "fc416dbca44ff958c86bdf97d3e77e86a9a0b8a1",
      parent: "c0a0e69011a38483dd695d4a84468facad11f4e1", // resources main first-parent at the #242 merge (= the wave-open main; disclosed in receipts)
      trace: "1a18d09c1263e991",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // the 65 untouched lessons keep the source-0.4 (1.3) pin
    artifact_pins_by_note: {
      // the 47 R3 notes (2 pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4) re-pin BOTH channels to
      // their source-0.5 generation commits
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_2d6Yb8GwGfRRd6pZ: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_4SgDJv8rKxpQQSBh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_HZM2WRjPPT8Srcxt: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_JCfdFrHsCkrmMbFj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_TM4QVMgXVxs4vbfY: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_fQSYvKRMDBj3s2Bx: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_jNJ4gTmcHqdFqsNh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_kJg2gwF77vdFZZ2H: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_wTtM2fQVVjntRm64: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_xT8XsdJtDX5gNFXj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_2VnK66PqbvFKdKYt: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_S7GPh8BBPBbmhYKm: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_cTk2cs2h2BKQ3y3B: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_QVmDs8X4szpds3cP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TWGVV6RXN3Ktqb9h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_RvgxXR36425BFMcx: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_YBWYstSRgM2QPzQq: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_R3ptwxGTTvdBFvyP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TsfqyK9BYMtN2Bfd: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_kb2VkFMdBTbmG33t: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_vzGMZxqQtWYVWB7h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_b3XCzdtfQddbJjVf: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_Syxyh4Fct8KFg8NQ: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mBqgkpZ3hbSBmWCC: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_N4HX8tqbdhTQcHyS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_VyXFNyxZHZGkxqTG: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_vXPcH3vS8wv7BFkK: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_pWzTTBv3B4yGFfj3: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_yj4y972FxCWnDnSg: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_Hkwmd9GSp3gdxxR5: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_4tzwS4GZjPybwtkS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_T55t3HNsgyZcXZtN: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mbcBZkygY4YpG2bf: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_8Nv33F4dD3kkZnY6: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_3YZNCXSQQqXTT6HR: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_FCnWFz9MhgsqnZGM: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_GkJG52NCN98ShGRm: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_Hp2nK8XpN2SmjdQc: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_J7ZcTWyRxRgWQ45R: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_KpvF2TWr5fYHk2Jz: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_MVnFKDMVkswzpmpw: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_jVwPmjqHbqQkXcjG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_kdRjZHjHcpVZsD3h: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_rHKCkt3PTXDBpmJG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_vfmJxw4VQgXKzXF3: "fa1f302050ba38b6b2e97760e88d32567d2b0c90"
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the 65 untouched packages stay byte-identical
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        // 22 declared: 11 S-B4 re-issues (hub revision rides this manifest)
        "rn_3YZNCXSQQqXTT6HR.hub-lesson-import.json",
        "rn_FCnWFz9MhgsqnZGM.hub-lesson-import.json",
        "rn_GkJG52NCN98ShGRm.hub-lesson-import.json",
        "rn_Hp2nK8XpN2SmjdQc.hub-lesson-import.json",
        "rn_J7ZcTWyRxRgWQ45R.hub-lesson-import.json",
        "rn_KpvF2TWr5fYHk2Jz.hub-lesson-import.json",
        "rn_MVnFKDMVkswzpmpw.hub-lesson-import.json",
        "rn_jVwPmjqHbqQkXcjG.hub-lesson-import.json",
        "rn_kdRjZHjHcpVZsD3h.hub-lesson-import.json",
        "rn_rHKCkt3PTXDBpmJG.hub-lesson-import.json",
        "rn_vfmJxw4VQgXKzXF3.hub-lesson-import.json",
        "rn_3YZNCXSQQqXTT6HR.sme-question-package.json",
        "rn_FCnWFz9MhgsqnZGM.sme-question-package.json",
        "rn_GkJG52NCN98ShGRm.sme-question-package.json",
        "rn_Hp2nK8XpN2SmjdQc.sme-question-package.json",
        "rn_J7ZcTWyRxRgWQ45R.sme-question-package.json",
        "rn_KpvF2TWr5fYHk2Jz.sme-question-package.json",
        "rn_MVnFKDMVkswzpmpw.sme-question-package.json",
        "rn_jVwPmjqHbqQkXcjG.sme-question-package.json",
        "rn_kdRjZHjHcpVZsD3h.sme-question-package.json",
        "rn_rHKCkt3PTXDBpmJG.sme-question-package.json",
        "rn_vfmJxw4VQgXKzXF3.sme-question-package.json"
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v11.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-stageb4.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261030-r3-stageb4.json`,
    identity: {
      "notes": 112,
      "lessons": 239,
      "checks": 1587,
      "keyPoints": 1212,
      "distractors": 3565,
      "glossaryTerms": 654,
      "figures": 200,
      "figures_module_mapped": 122,
      "figures_note_level": 78,
      "workedExamples_populated": 112,
      "workedExamples_null": 0,
      "authored_chars_conserved": 1532885,
      "authored_chars_v3_baseline": 1347771,
      "added_chars": 185114,
      "captions_coalesced": 143,
      "captions_row_context": 16,
      "captions_inline": 3,
      "captions_none": 38,
      "binding_heading_unique": 90,
      "binding_sole_lesson": 0,
      "binding_content_overlap": 12,
      "binding_note_level": 78,
      "binding_unresolved": 20,
      "figures_binding_narrowed": 102,
      "figures_claims_changed": 12,
      "figures_wholesale_claims_kept": 2,
      "checks_written": 392,
      "checks_mcq": 1195,
      "written_recall": 196,
      "written_explain_why": 98,
      "written_application": 98
    },
    figures_feed: true,
    we_feed: true, // the v11 stream is the declared baseline; this feed's equality gate is per-note vs the INT-3 r3-stageb4 anchors (65 exact at v10; 36 prior-R3 at their own anchors exactly; 11 S-B4 notes carry the 88 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 22 declared files re-pin (11 S-B4); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v11 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },
  "r3-stageb5-v12": {
    manifest: "hub-import-manifest-v12.json",
    manifest_version: 12,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v12 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.3": 53, "hub-lesson-import-1.4": 59 }, // generation-union census (2 stage-A pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5 at 1.4)
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-B wave 5 chain — import the S-B5 tranche (the wave-5 authoring register: 12 notes / 26 lessons / 104 written items; operator ignition trace 1a18d9f731726de1 'stage-B wave 5'). Declared hub revision = 24 files: the 12 S-B5 re-issues (PR #243 generation, bytes fetched @ pin). The S-B2/S-B3/S-B4 re-issues are already live on the hub at their v9/v10/v11 pins and are re-proved byte-identical at this manifest",
    promo: {
      // promotion commit of record = the resources PR #243 MERGE commit (S-B5 commit C 1856b8cc
      // content; merge-order convention: #242 merged e76925db first, then main advanced with the
      // unrelated books lanes to e6dc252 — the wave-open main — disclosed in receipts)
      commit: "0e66325219293c23243c5721dc68199b47a6e71b",
      tree: "a16cf4252505c20814127361c4a4515ef16c86d3",
      parent: "e6dc252bbc5581e212fff1e6ca481921f18db16a", // resources main first-parent at the #243 merge (= the wave-open main; disclosed in receipts)
      trace: "1a18d9f731726de1",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // the 53 untouched lessons keep the source-0.4 (1.3) pin
    artifact_pins_by_note: {
      // the 59 R3 notes (2 pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5) re-pin BOTH channels to
      // their source-0.5 generation commits
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_2d6Yb8GwGfRRd6pZ: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_4SgDJv8rKxpQQSBh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_HZM2WRjPPT8Srcxt: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_JCfdFrHsCkrmMbFj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_TM4QVMgXVxs4vbfY: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_fQSYvKRMDBj3s2Bx: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_jNJ4gTmcHqdFqsNh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_kJg2gwF77vdFZZ2H: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_wTtM2fQVVjntRm64: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_xT8XsdJtDX5gNFXj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_2VnK66PqbvFKdKYt: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_S7GPh8BBPBbmhYKm: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_cTk2cs2h2BKQ3y3B: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_QVmDs8X4szpds3cP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TWGVV6RXN3Ktqb9h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_RvgxXR36425BFMcx: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_YBWYstSRgM2QPzQq: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_R3ptwxGTTvdBFvyP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TsfqyK9BYMtN2Bfd: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_kb2VkFMdBTbmG33t: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_vzGMZxqQtWYVWB7h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_b3XCzdtfQddbJjVf: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_Syxyh4Fct8KFg8NQ: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mBqgkpZ3hbSBmWCC: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_N4HX8tqbdhTQcHyS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_VyXFNyxZHZGkxqTG: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_vXPcH3vS8wv7BFkK: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_pWzTTBv3B4yGFfj3: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_yj4y972FxCWnDnSg: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_Hkwmd9GSp3gdxxR5: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_4tzwS4GZjPybwtkS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_T55t3HNsgyZcXZtN: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mbcBZkygY4YpG2bf: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_8Nv33F4dD3kkZnY6: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_3YZNCXSQQqXTT6HR: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_FCnWFz9MhgsqnZGM: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_GkJG52NCN98ShGRm: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_Hp2nK8XpN2SmjdQc: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_J7ZcTWyRxRgWQ45R: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_KpvF2TWr5fYHk2Jz: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_MVnFKDMVkswzpmpw: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_jVwPmjqHbqQkXcjG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_kdRjZHjHcpVZsD3h: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_rHKCkt3PTXDBpmJG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_vfmJxw4VQgXKzXF3: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_3B8JxsSjJvR9B4fk: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_5WvdZNzzhHdjj2Qq: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_6M5JB7CjvwdDykMS: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_7Q8M9nVkr2FxCzxd: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_DGkNCJRcCN4VQ28p: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_Kd76WccxD9ytSJJC: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_QzYRzzmwRxk2gKqV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_S2fg29M7cqvMj5kT: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_V9tPMnX6Hq2XnqcP: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_WJD4ZN4kQfzJNSPV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_gBGX339WBpwyCrFF: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_jXXsc4wt2344BjxX: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1"
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the 53 untouched packages stay byte-identical
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        // 24 declared: the 12 S-B5 re-issues (hub revision rides this manifest)
        "rn_3B8JxsSjJvR9B4fk.hub-lesson-import.json",
        "rn_5WvdZNzzhHdjj2Qq.hub-lesson-import.json",
        "rn_6M5JB7CjvwdDykMS.hub-lesson-import.json",
        "rn_7Q8M9nVkr2FxCzxd.hub-lesson-import.json",
        "rn_DGkNCJRcCN4VQ28p.hub-lesson-import.json",
        "rn_Kd76WccxD9ytSJJC.hub-lesson-import.json",
        "rn_QzYRzzmwRxk2gKqV.hub-lesson-import.json",
        "rn_S2fg29M7cqvMj5kT.hub-lesson-import.json",
        "rn_V9tPMnX6Hq2XnqcP.hub-lesson-import.json",
        "rn_WJD4ZN4kQfzJNSPV.hub-lesson-import.json",
        "rn_gBGX339WBpwyCrFF.hub-lesson-import.json",
        "rn_jXXsc4wt2344BjxX.hub-lesson-import.json",
        "rn_3B8JxsSjJvR9B4fk.sme-question-package.json",
        "rn_5WvdZNzzhHdjj2Qq.sme-question-package.json",
        "rn_6M5JB7CjvwdDykMS.sme-question-package.json",
        "rn_7Q8M9nVkr2FxCzxd.sme-question-package.json",
        "rn_DGkNCJRcCN4VQ28p.sme-question-package.json",
        "rn_Kd76WccxD9ytSJJC.sme-question-package.json",
        "rn_QzYRzzmwRxk2gKqV.sme-question-package.json",
        "rn_S2fg29M7cqvMj5kT.sme-question-package.json",
        "rn_V9tPMnX6Hq2XnqcP.sme-question-package.json",
        "rn_WJD4ZN4kQfzJNSPV.sme-question-package.json",
        "rn_gBGX339WBpwyCrFF.sme-question-package.json",
        "rn_jXXsc4wt2344BjxX.sme-question-package.json"
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v12.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-stageb5.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261031-r3-stageb5.json`,
    identity: {
      "notes": 112,
      "lessons": 239,
      "checks": 1691,
      "keyPoints": 1212,
      "distractors": 3565,
      "glossaryTerms": 654,
      "figures": 200,
      "figures_module_mapped": 122,
      "figures_note_level": 78,
      "workedExamples_populated": 112,
      "workedExamples_null": 0,
      "authored_chars_conserved": 1570204,
      "authored_chars_v3_baseline": 1347771,
      "added_chars": 222433,
      "captions_coalesced": 143,
      "captions_row_context": 16,
      "captions_inline": 3,
      "captions_none": 38,
      "binding_heading_unique": 90,
      "binding_sole_lesson": 0,
      "binding_content_overlap": 12,
      "binding_note_level": 78,
      "binding_unresolved": 20,
      "figures_binding_narrowed": 102,
      "figures_claims_changed": 12,
      "figures_wholesale_claims_kept": 2,
      "checks_written": 496,
      "checks_mcq": 1195,
      "written_recall": 248,
      "written_explain_why": 124,
      "written_application": 124
    },
    figures_feed: true,
    we_feed: true, // the v12 stream is the declared baseline; this feed's equality gate is per-note vs the INT-3 r3-stageb5 anchors (53 exact at v11; 47 prior-R3 at their own anchors exactly; 12 S-B5 notes carry the 104 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 24 declared files re-pin (12 S-B5); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v12 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },
  "r3-stageb6-v13": {
    manifest: "hub-import-manifest-v13.json",
    manifest_version: 13,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v12 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.3": 41, "hub-lesson-import-1.4": 71 }, // generation-union census (2 stage-A pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5 + 12 S-B6 at 1.4)
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-B wave 6 chain — import the S-B6 tranche (the wave-6 authoring register: 12 notes / 24 lessons / 96 written items; operator ignition trace 1a18dfb539a4c839 'wave 6'). Declared hub revision = 24 files: the 12 S-B6 re-issues (PR #245 generation, bytes fetched @ pin). The S-B2/S-B3/S-B4/S-B5 re-issues are already live on the hub at their v9/v10/v11/v12 pins and are re-proved byte-identical at this manifest",
    promo: {
      // promotion commit of record = the resources PR #246 MERGE commit (the merge-of-record fix:
      // PR #245 merged a2c2b6ce first but its merge message lacked the operator trace, so the hub
      // runner P0 gate fail-closed; PR #246 re-merged the IDENTICAL content — one empty commit
      // cf7d7482, tree 268787f8 byte-identical to the #245 merge tree — as the trace-bearing
      // promotion commit of record; mid-flight races disclosed in receipts: YCH12 lane at wave
      // open (3e918c44) and the SIB PR #244 race (census-0, zero file overlap))
      commit: "6b70de744337f41a1cbb9a8ad5ee8e501cd184dc",
      tree: "268787f891e9f4df4e2c0122705b677559224034",
      parent: "a2c2b6cec5d7aa31b1ac79ee5a291dc004ac7cdb", // resources main first-parent at the #246 merge (= the #245 merge commit)
      trace: "1a18dfb539a4c839",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // the 53 untouched lessons keep the source-0.4 (1.3) pin
    artifact_pins_by_note: {
      // the 59 R3 notes (2 pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5) re-pin BOTH channels to
      // their source-0.5 generation commits
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_2d6Yb8GwGfRRd6pZ: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_4SgDJv8rKxpQQSBh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_HZM2WRjPPT8Srcxt: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_JCfdFrHsCkrmMbFj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_TM4QVMgXVxs4vbfY: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_fQSYvKRMDBj3s2Bx: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_jNJ4gTmcHqdFqsNh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_kJg2gwF77vdFZZ2H: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_wTtM2fQVVjntRm64: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_xT8XsdJtDX5gNFXj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_2VnK66PqbvFKdKYt: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_S7GPh8BBPBbmhYKm: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_cTk2cs2h2BKQ3y3B: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_QVmDs8X4szpds3cP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TWGVV6RXN3Ktqb9h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_RvgxXR36425BFMcx: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_YBWYstSRgM2QPzQq: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_R3ptwxGTTvdBFvyP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TsfqyK9BYMtN2Bfd: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_kb2VkFMdBTbmG33t: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_vzGMZxqQtWYVWB7h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_b3XCzdtfQddbJjVf: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_Syxyh4Fct8KFg8NQ: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mBqgkpZ3hbSBmWCC: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_N4HX8tqbdhTQcHyS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_VyXFNyxZHZGkxqTG: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_vXPcH3vS8wv7BFkK: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_pWzTTBv3B4yGFfj3: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_yj4y972FxCWnDnSg: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_Hkwmd9GSp3gdxxR5: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_4tzwS4GZjPybwtkS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_T55t3HNsgyZcXZtN: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mbcBZkygY4YpG2bf: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_8Nv33F4dD3kkZnY6: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_3YZNCXSQQqXTT6HR: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_FCnWFz9MhgsqnZGM: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_GkJG52NCN98ShGRm: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_Hp2nK8XpN2SmjdQc: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_J7ZcTWyRxRgWQ45R: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_KpvF2TWr5fYHk2Jz: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_MVnFKDMVkswzpmpw: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_jVwPmjqHbqQkXcjG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_kdRjZHjHcpVZsD3h: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_rHKCkt3PTXDBpmJG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_vfmJxw4VQgXKzXF3: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_3B8JxsSjJvR9B4fk: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_5WvdZNzzhHdjj2Qq: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_6M5JB7CjvwdDykMS: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_7Q8M9nVkr2FxCzxd: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_DGkNCJRcCN4VQ28p: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_Kd76WccxD9ytSJJC: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_QzYRzzmwRxk2gKqV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_S2fg29M7cqvMj5kT: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_V9tPMnX6Hq2XnqcP: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_WJD4ZN4kQfzJNSPV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_gBGX339WBpwyCrFF: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_jXXsc4wt2344BjxX: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_9WM8QhSxmYpGhjqd: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_BX88twwgffRMgx82: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_MMkxbt9y3M3XvXrc: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_ZWrmDYtNGnmFycPM: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_by5FDNfkqdBCkmXb: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_dTP52nzhYb96XrJx: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_nzW5ppBTV3ZnfSYY: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_p2FmkrXqZSzFngpg: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_qV5R2cKB59bSKD33: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_sX8yyBxHn8bS7t46: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_sf7s7s6bQ2cZv29s: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_xq9jy75y43kDXkvx: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51"
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the 41 untouched packages stay byte-identical
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        // 24 declared: the 12 S-B6 re-issues (hub revision rides this manifest)
        "rn_9WM8QhSxmYpGhjqd.hub-lesson-import.json",
        "rn_BX88twwgffRMgx82.hub-lesson-import.json",
        "rn_MMkxbt9y3M3XvXrc.hub-lesson-import.json",
        "rn_ZWrmDYtNGnmFycPM.hub-lesson-import.json",
        "rn_by5FDNfkqdBCkmXb.hub-lesson-import.json",
        "rn_dTP52nzhYb96XrJx.hub-lesson-import.json",
        "rn_nzW5ppBTV3ZnfSYY.hub-lesson-import.json",
        "rn_p2FmkrXqZSzFngpg.hub-lesson-import.json",
        "rn_qV5R2cKB59bSKD33.hub-lesson-import.json",
        "rn_sX8yyBxHn8bS7t46.hub-lesson-import.json",
        "rn_sf7s7s6bQ2cZv29s.hub-lesson-import.json",
        "rn_xq9jy75y43kDXkvx.hub-lesson-import.json",
        "rn_9WM8QhSxmYpGhjqd.sme-question-package.json",
        "rn_BX88twwgffRMgx82.sme-question-package.json",
        "rn_MMkxbt9y3M3XvXrc.sme-question-package.json",
        "rn_ZWrmDYtNGnmFycPM.sme-question-package.json",
        "rn_by5FDNfkqdBCkmXb.sme-question-package.json",
        "rn_dTP52nzhYb96XrJx.sme-question-package.json",
        "rn_nzW5ppBTV3ZnfSYY.sme-question-package.json",
        "rn_p2FmkrXqZSzFngpg.sme-question-package.json",
        "rn_qV5R2cKB59bSKD33.sme-question-package.json",
        "rn_sX8yyBxHn8bS7t46.sme-question-package.json",
        "rn_sf7s7s6bQ2cZv29s.sme-question-package.json",
        "rn_xq9jy75y43kDXkvx.sme-question-package.json"
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v13.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-stageb6.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261031-r3-stageb6.json`,
    identity: {
      "notes": 112,
      "lessons": 239,
      "checks": 1787,
      "keyPoints": 1212,
      "distractors": 3565,
      "glossaryTerms": 654,
      "figures": 200,
      "figures_module_mapped": 122,
      "figures_note_level": 78,
      "workedExamples_populated": 112,
      "workedExamples_null": 0,
      "authored_chars_conserved": 1602286,
      "authored_chars_v3_baseline": 1347771,
      "added_chars": 254515,
      "captions_coalesced": 143,
      "captions_row_context": 16,
      "captions_inline": 3,
      "captions_none": 38,
      "binding_heading_unique": 90,
      "binding_sole_lesson": 0,
      "binding_content_overlap": 12,
      "binding_note_level": 78,
      "binding_unresolved": 20,
      "figures_binding_narrowed": 102,
      "figures_claims_changed": 12,
      "figures_wholesale_claims_kept": 2,
      "checks_written": 592,
      "checks_mcq": 1195,
      "written_recall": 296,
      "written_explain_why": 148,
      "written_application": 148
    },
    figures_feed: true,
    we_feed: true, // the v13 stream is the declared baseline; this feed's equality gate is per-note vs the INT-3 r3-stageb6 anchors (41 exact at v12; 59 prior-R3 at their own anchors exactly; 12 S-B6 notes carry the 96 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 24 declared files re-pin (12 S-B6); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v13 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },
  "r3-stageb8-v15": {
    manifest: "hub-import-manifest-v15.json",
    manifest_version: 15,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v12 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.3": 18, "hub-lesson-import-1.4": 94 }, // generation-union census (2 stage-A pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5 + 12 S-B6 + 9 S-B7 + 14 S-B8 at 1.4)
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-B wave 8 chain — import the S-B8 tranche (the wave-8 authoring register: 14 notes / 32 lessons / 128 written items; operator ignition trace 1a1900aa14eb84d5 'STAGE-B WAVE 8'). Declared hub revision = 28 files: the 14 S-B8 re-issues (PR #249 generation, bytes fetched @ pin). The S-B2/S-B3/S-B4/S-B5/S-B6/S-B7 re-issues are already live on the hub at their v9/v10/v11/v12/v13/v14 pins and are re-proved byte-identical at this manifest",
    promo: {
      // promotion commit of record = the resources PR #249 MERGE commit (trace-bearing merge
      // message first-time-right this wave; no mid-flight race: main at the #249 merge equals the
      // wave-open main of record 7819d8a4 — merge parents recorded in the receipt)
      commit: "88dfb3dee9d85c5e533c3d99646678bb588fb559",
      tree: "980bdb846a68bbce9e81e93f244c0b5f28fc69be",
      parent: "7819d8a4aed0aefd53a9709f737d73159868432c", // resources main first-parent at the #249 merge
      trace: "1a1900aa14eb84d5",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // the 18 untouched lessons keep the source-0.4 (1.3) pin
    artifact_pins_by_note: {
      // the 94 R3 notes (2 pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5 + 12 S-B6 + 9 S-B7 + 14 S-B8) re-pin BOTH channels to
      // their source-0.5 generation commits
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_2d6Yb8GwGfRRd6pZ: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_4SgDJv8rKxpQQSBh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_HZM2WRjPPT8Srcxt: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_JCfdFrHsCkrmMbFj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_TM4QVMgXVxs4vbfY: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_fQSYvKRMDBj3s2Bx: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_jNJ4gTmcHqdFqsNh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_kJg2gwF77vdFZZ2H: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_wTtM2fQVVjntRm64: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_xT8XsdJtDX5gNFXj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_2VnK66PqbvFKdKYt: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_S7GPh8BBPBbmhYKm: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_cTk2cs2h2BKQ3y3B: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_QVmDs8X4szpds3cP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TWGVV6RXN3Ktqb9h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_RvgxXR36425BFMcx: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_YBWYstSRgM2QPzQq: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_R3ptwxGTTvdBFvyP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TsfqyK9BYMtN2Bfd: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_kb2VkFMdBTbmG33t: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_vzGMZxqQtWYVWB7h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_b3XCzdtfQddbJjVf: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_Syxyh4Fct8KFg8NQ: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mBqgkpZ3hbSBmWCC: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_N4HX8tqbdhTQcHyS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_VyXFNyxZHZGkxqTG: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_vXPcH3vS8wv7BFkK: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_pWzTTBv3B4yGFfj3: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_yj4y972FxCWnDnSg: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_Hkwmd9GSp3gdxxR5: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_4tzwS4GZjPybwtkS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_T55t3HNsgyZcXZtN: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mbcBZkygY4YpG2bf: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_8Nv33F4dD3kkZnY6: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_3YZNCXSQQqXTT6HR: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_FCnWFz9MhgsqnZGM: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_GkJG52NCN98ShGRm: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_Hp2nK8XpN2SmjdQc: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_J7ZcTWyRxRgWQ45R: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_KpvF2TWr5fYHk2Jz: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_MVnFKDMVkswzpmpw: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_jVwPmjqHbqQkXcjG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_kdRjZHjHcpVZsD3h: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_rHKCkt3PTXDBpmJG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_vfmJxw4VQgXKzXF3: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_3B8JxsSjJvR9B4fk: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_5WvdZNzzhHdjj2Qq: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_6M5JB7CjvwdDykMS: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_7Q8M9nVkr2FxCzxd: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_DGkNCJRcCN4VQ28p: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_Kd76WccxD9ytSJJC: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_QzYRzzmwRxk2gKqV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_S2fg29M7cqvMj5kT: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_V9tPMnX6Hq2XnqcP: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_WJD4ZN4kQfzJNSPV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_gBGX339WBpwyCrFF: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_jXXsc4wt2344BjxX: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_9WM8QhSxmYpGhjqd: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_BX88twwgffRMgx82: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_MMkxbt9y3M3XvXrc: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_ZWrmDYtNGnmFycPM: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_by5FDNfkqdBCkmXb: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_dTP52nzhYb96XrJx: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_nzW5ppBTV3ZnfSYY: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_p2FmkrXqZSzFngpg: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_qV5R2cKB59bSKD33: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_sX8yyBxHn8bS7t46: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_sf7s7s6bQ2cZv29s: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_xq9jy75y43kDXkvx: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",

      rn_5g8Dd6y89tkCVJsN: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_6ZCysv9GnNQmc3w2: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_T6S7R66N2wSZpWyc: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_VvsXMdW3TB37JhWF: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_YWDXCCmjfjkJcs6c: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_pBp5Z5C2RHTKk7Wn: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_qb9TBhB6VmnFGjvf: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_v5JjfpT6grhtq3QW: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_vVdP57QhDYSVfZgy: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_3wZh9qRT7qFJn9QW: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_6478QfpYNQDjZSvt: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_DRQXrcSrmgQ7jcbZ: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_H6ZVkxvdNgYDvfFb: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_HNXFQt7vM32g6PMv: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_KTZjJ7sPdDt4tkTH: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_XJ8qXfzZJJFKXHnF: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_Zh6Pw56rjdMkPCD4: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_dgVRCKCwn4rTGxGZ: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_t68QRDhwR6r5gxYX: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_tvwj4VZ6yFscPJfD: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_w25KHshCMNQWwftj: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_x5m8QBWxtKvxQ9sx: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_y85XYRv5QfgZFQxv: "51a6ed34e715a270c1d1525d1cff903777337437"
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the 18 untouched packages stay byte-identical
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        // 28 declared: the 14 S-B8 re-issues (hub revision rides this manifest)
        "rn_3wZh9qRT7qFJn9QW.hub-lesson-import.json",
        "rn_6478QfpYNQDjZSvt.hub-lesson-import.json",
        "rn_DRQXrcSrmgQ7jcbZ.hub-lesson-import.json",
        "rn_H6ZVkxvdNgYDvfFb.hub-lesson-import.json",
        "rn_HNXFQt7vM32g6PMv.hub-lesson-import.json",
        "rn_KTZjJ7sPdDt4tkTH.hub-lesson-import.json",
        "rn_XJ8qXfzZJJFKXHnF.hub-lesson-import.json",
        "rn_Zh6Pw56rjdMkPCD4.hub-lesson-import.json",
        "rn_dgVRCKCwn4rTGxGZ.hub-lesson-import.json",
        "rn_t68QRDhwR6r5gxYX.hub-lesson-import.json",
        "rn_tvwj4VZ6yFscPJfD.hub-lesson-import.json",
        "rn_w25KHshCMNQWwftj.hub-lesson-import.json",
        "rn_x5m8QBWxtKvxQ9sx.hub-lesson-import.json",
        "rn_y85XYRv5QfgZFQxv.hub-lesson-import.json",
        "rn_3wZh9qRT7qFJn9QW.sme-question-package.json",
        "rn_6478QfpYNQDjZSvt.sme-question-package.json",
        "rn_DRQXrcSrmgQ7jcbZ.sme-question-package.json",
        "rn_H6ZVkxvdNgYDvfFb.sme-question-package.json",
        "rn_HNXFQt7vM32g6PMv.sme-question-package.json",
        "rn_KTZjJ7sPdDt4tkTH.sme-question-package.json",
        "rn_XJ8qXfzZJJFKXHnF.sme-question-package.json",
        "rn_Zh6Pw56rjdMkPCD4.sme-question-package.json",
        "rn_dgVRCKCwn4rTGxGZ.sme-question-package.json",
        "rn_t68QRDhwR6r5gxYX.sme-question-package.json",
        "rn_tvwj4VZ6yFscPJfD.sme-question-package.json",
        "rn_w25KHshCMNQWwftj.sme-question-package.json",
        "rn_x5m8QBWxtKvxQ9sx.sme-question-package.json",
        "rn_y85XYRv5QfgZFQxv.sme-question-package.json"
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v15.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-stageb8.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261031-r3-stageb8.json`,
    identity: {
      "notes": 112,
      "lessons": 239,
      "checks": 1991,
      "keyPoints": 1212,
      "distractors": 3565,
      "glossaryTerms": 654,
      "figures": 200,
      "figures_module_mapped": 122,
      "figures_note_level": 78,
      "workedExamples_populated": 112,
      "workedExamples_null": 0,
      "authored_chars_conserved": 1656599,
      "authored_chars_v3_baseline": 1347771,
      "added_chars": 308828,
      "captions_coalesced": 143,
      "captions_row_context": 16,
      "captions_inline": 3,
      "captions_none": 38,
      "binding_heading_unique": 90,
      "binding_sole_lesson": 0,
      "binding_content_overlap": 12,
      "binding_note_level": 78,
      "binding_unresolved": 20,
      "figures_binding_narrowed": 102,
      "figures_claims_changed": 12,
      "figures_wholesale_claims_kept": 2,
      "checks_written": 796,
      "checks_mcq": 1195,
      "written_recall": 398,
      "written_explain_why": 199,
      "written_application": 199
    },
    figures_feed: true,
    we_feed: true, // the v15 stream is the declared baseline; this feed's equality gate is per-note vs the INT-3 r3-stageb8 anchors (18 exact at v14; 80 prior-R3 at their own anchors exactly; 14 S-B8 notes carry the 128 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 28 declared files re-pin (14 S-B8); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v15 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },  "r3-stageb9-v16": {
    manifest: "hub-import-manifest-v16.json",
    manifest_version: 16,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v12 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.3": 7, "hub-lesson-import-1.4": 105 }, // generation-union census (2 stage-A pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5 + 12 S-B6 + 9 S-B7 + 14 S-B8 + 11 S-B9 at 1.4; the 7 wave-10 notes keep 1.3)
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-B wave 9 chain — import the S-B9 tranche (the wave-9 authoring register minus the stage-A pilot rn_2MpXPtNXvn8pQm3r: 11 notes / 25 lessons / 100 written items; operator ignition trace 1a190d455ab9612d 'Wave 9'). Declared hub revision = 22 files: the 11 S-B9 re-issues (PR #253 generation, bytes fetched @ pin). The S-B2..S-B8 re-issues are already live on the hub at their v9..v15 pins and are re-proved byte-identical at this manifest",
    promo: {
      // promotion commit of record = the resources PR #253 MERGE commit (trace-bearing merge
      // message; no mid-flight race: main at the #253 merge equals the wave-open main of record
      // 90a49387 — merge parents recorded in the receipt; merge tree == branch-tip tree)
      commit: "7dd46c2730b6fc2edd75146b2581098967707592",
      tree: "5db091a3679c2521f30d0fdbe891da11e7558e5a",
      parent: "90a49387fd6019338a3f7e9c27cf31fc304e728b", // resources main first-parent at the #253 merge
      trace: "1a190d455ab9612d",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // the 7 untouched (wave-10) lessons keep the source-0.4 (1.3) pin
    artifact_pins_by_note: {
      // the 105 R3 notes (2 pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5 + 12 S-B6 + 9 S-B7 + 14 S-B8 + 11 S-B9) re-pin BOTH channels to
      // their source-0.5 generation commits
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_2d6Yb8GwGfRRd6pZ: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_4SgDJv8rKxpQQSBh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_HZM2WRjPPT8Srcxt: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_JCfdFrHsCkrmMbFj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_TM4QVMgXVxs4vbfY: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_fQSYvKRMDBj3s2Bx: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_jNJ4gTmcHqdFqsNh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_kJg2gwF77vdFZZ2H: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_wTtM2fQVVjntRm64: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_xT8XsdJtDX5gNFXj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_2VnK66PqbvFKdKYt: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_S7GPh8BBPBbmhYKm: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_cTk2cs2h2BKQ3y3B: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_QVmDs8X4szpds3cP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TWGVV6RXN3Ktqb9h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_RvgxXR36425BFMcx: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_YBWYstSRgM2QPzQq: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_R3ptwxGTTvdBFvyP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TsfqyK9BYMtN2Bfd: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_kb2VkFMdBTbmG33t: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_vzGMZxqQtWYVWB7h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_b3XCzdtfQddbJjVf: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_Syxyh4Fct8KFg8NQ: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mBqgkpZ3hbSBmWCC: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_N4HX8tqbdhTQcHyS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_VyXFNyxZHZGkxqTG: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_vXPcH3vS8wv7BFkK: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_pWzTTBv3B4yGFfj3: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_yj4y972FxCWnDnSg: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_Hkwmd9GSp3gdxxR5: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_4tzwS4GZjPybwtkS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_T55t3HNsgyZcXZtN: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mbcBZkygY4YpG2bf: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_8Nv33F4dD3kkZnY6: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_3YZNCXSQQqXTT6HR: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_FCnWFz9MhgsqnZGM: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_GkJG52NCN98ShGRm: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_Hp2nK8XpN2SmjdQc: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_J7ZcTWyRxRgWQ45R: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_KpvF2TWr5fYHk2Jz: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_MVnFKDMVkswzpmpw: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_jVwPmjqHbqQkXcjG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_kdRjZHjHcpVZsD3h: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_rHKCkt3PTXDBpmJG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_vfmJxw4VQgXKzXF3: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_3B8JxsSjJvR9B4fk: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_5WvdZNzzhHdjj2Qq: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_6M5JB7CjvwdDykMS: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_7Q8M9nVkr2FxCzxd: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_DGkNCJRcCN4VQ28p: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_Kd76WccxD9ytSJJC: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_QzYRzzmwRxk2gKqV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_S2fg29M7cqvMj5kT: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_V9tPMnX6Hq2XnqcP: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_WJD4ZN4kQfzJNSPV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_gBGX339WBpwyCrFF: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_jXXsc4wt2344BjxX: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_9WM8QhSxmYpGhjqd: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_BX88twwgffRMgx82: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_MMkxbt9y3M3XvXrc: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_ZWrmDYtNGnmFycPM: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_by5FDNfkqdBCkmXb: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_dTP52nzhYb96XrJx: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_nzW5ppBTV3ZnfSYY: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_p2FmkrXqZSzFngpg: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_qV5R2cKB59bSKD33: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_sX8yyBxHn8bS7t46: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_sf7s7s6bQ2cZv29s: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_xq9jy75y43kDXkvx: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_5g8Dd6y89tkCVJsN: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_6ZCysv9GnNQmc3w2: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_T6S7R66N2wSZpWyc: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_VvsXMdW3TB37JhWF: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_YWDXCCmjfjkJcs6c: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_pBp5Z5C2RHTKk7Wn: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_qb9TBhB6VmnFGjvf: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_v5JjfpT6grhtq3QW: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_vVdP57QhDYSVfZgy: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_3wZh9qRT7qFJn9QW: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_6478QfpYNQDjZSvt: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_DRQXrcSrmgQ7jcbZ: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_H6ZVkxvdNgYDvfFb: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_HNXFQt7vM32g6PMv: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_KTZjJ7sPdDt4tkTH: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_XJ8qXfzZJJFKXHnF: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_Zh6Pw56rjdMkPCD4: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_dgVRCKCwn4rTGxGZ: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_t68QRDhwR6r5gxYX: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_tvwj4VZ6yFscPJfD: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_w25KHshCMNQWwftj: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_x5m8QBWxtKvxQ9sx: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_y85XYRv5QfgZFQxv: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_6c2G8nJpFSnQnbcP: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_9J7DQhskyxzhd7CP: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_DBGf3WVffDBNDp4R: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_DrqzYWZMScqGrbWT: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_H2zGfgH76qYV5cmr: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_H9chr9BWCfXYW472: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_HqqBFgKRHykMMhbB: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_MmqCNJfWbtYzRVqT: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_NdJGQM8BqHmTy7Vg: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_V3hNWh6QWrbCRHrX: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_wDdXr5k7gknQ7xJp: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d"
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // INT-0 — the 7 untouched packages stay byte-identical
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        // 22 declared: the 11 S-B9 re-issues (hub revision rides this manifest)
        "rn_6c2G8nJpFSnQnbcP.hub-lesson-import.json",
        "rn_9J7DQhskyxzhd7CP.hub-lesson-import.json",
        "rn_DBGf3WVffDBNDp4R.hub-lesson-import.json",
        "rn_DrqzYWZMScqGrbWT.hub-lesson-import.json",
        "rn_H2zGfgH76qYV5cmr.hub-lesson-import.json",
        "rn_H9chr9BWCfXYW472.hub-lesson-import.json",
        "rn_HqqBFgKRHykMMhbB.hub-lesson-import.json",
        "rn_MmqCNJfWbtYzRVqT.hub-lesson-import.json",
        "rn_NdJGQM8BqHmTy7Vg.hub-lesson-import.json",
        "rn_V3hNWh6QWrbCRHrX.hub-lesson-import.json",
        "rn_wDdXr5k7gknQ7xJp.hub-lesson-import.json",
        "rn_6c2G8nJpFSnQnbcP.sme-question-package.json",
        "rn_9J7DQhskyxzhd7CP.sme-question-package.json",
        "rn_DBGf3WVffDBNDp4R.sme-question-package.json",
        "rn_DrqzYWZMScqGrbWT.sme-question-package.json",
        "rn_H2zGfgH76qYV5cmr.sme-question-package.json",
        "rn_H9chr9BWCfXYW472.sme-question-package.json",
        "rn_HqqBFgKRHykMMhbB.sme-question-package.json",
        "rn_MmqCNJfWbtYzRVqT.sme-question-package.json",
        "rn_NdJGQM8BqHmTy7Vg.sme-question-package.json",
        "rn_V3hNWh6QWrbCRHrX.sme-question-package.json",
        "rn_wDdXr5k7gknQ7xJp.sme-question-package.json"
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v16.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-stageb9.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261031-r3-stageb9.json`,
    identity: {
      "notes": 112,
      "lessons": 239,
      "checks": 2091,
      "keyPoints": 1212,
      "distractors": 3565,
      "glossaryTerms": 654,
      "figures": 200,
      "figures_module_mapped": 122,
      "figures_note_level": 78,
      "workedExamples_populated": 112,
      "workedExamples_null": 0,
      "authored_chars_conserved": 1680589,
      "authored_chars_v3_baseline": 1347771,
      "added_chars": 332818,
      "captions_coalesced": 143,
      "captions_row_context": 16,
      "captions_inline": 3,
      "captions_none": 38,
      "binding_heading_unique": 90,
      "binding_sole_lesson": 0,
      "binding_content_overlap": 12,
      "binding_note_level": 78,
      "binding_unresolved": 20,
      "figures_binding_narrowed": 102,
      "figures_claims_changed": 12,
      "figures_wholesale_claims_kept": 2,
      "checks_written": 896,
      "checks_mcq": 1195,
      "written_recall": 448,
      "written_explain_why": 224,
      "written_application": 224
    },
    figures_feed: true,
    we_feed: true, // the v16 stream is the declared baseline; this feed's equality gate is per-note vs the INT-3 r3-stageb9 anchors (7 exact at v15; 94 prior-R3 at their own anchors exactly; 11 S-B9 notes carry the 100 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 22 declared files re-pin (11 S-B9); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v16 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },
  "r3-stageb10-v17": {
    manifest: "hub-import-manifest-v17.json",
    manifest_version: 17,
    lesson_kind: "hub-lesson-import-1.4", // legacy single-kind field; v12 uses lessonKinds below
    lessonKinds: { "hub-lesson-import-1.4": 112 }, // generation-union census — the corpus is FULLY at 1.4 after this wave (2 stage-A pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5 + 12 S-B6 + 9 S-B7 + 14 S-B8 + 11 S-B9 at 1.4 already; the 7 wave-10 notes upgrade 1.3->1.4; STAGE B COMPLETE)
    adapter: "guided-lesson-0.5--hub-lesson-import-1.4",
    directive: "run the R3 mixed check types stage-B wave 10 chain — import the S-B10 tranche, the FINAL register tranche (the wave-10 authoring register minus the stage-A pilot rn_8T5GfPn2q7sY2YCh: 7 notes / 15 lessons / 60 written items; operator ignition trace 1a19138e39ac2c69 'STAGE-B WAVE 10'). Declared hub revision = 14 files: the 7 S-B10 re-issues (PR #255 generation, bytes fetched @ pin). The S-B1..S-B9 re-issues are already live on the hub at their v8..v16 pins and are re-proved byte-identical at this manifest. Mid-flight race disclosed: resources main advanced 4141571c -> 32d2542a (PR #254, t-oeq-phys lane; overlap census 0 with the stage-B namespaces) between wave open and the #255 merge — the promo.parent carries the actual first-parent at merge",
    promo: {
      // promotion commit of record = the resources PR #255 MERGE commit (trace-bearing PR
      // title; mid-flight race disclosed and censused at 0 overlap: main advanced past the
      // wave-open pin 4141571c with the unrelated t-oeq-phys lane PR #254 before this merge)
      commit: "e967e75f133977fe57855e2b1445527e2f40feef",
      tree: "9be5ff7353e994871e640f654be736ce90139e5b",
      parent: "32d2542a07c66f3dec3c0f87c7dd578e18909bea", // resources main first-parent at the #255 merge
      trace: "1a19138e39ac2c69",
    },
    integration_branch: null, // ancestry of record — hub run happens only after the resources PR merges
    artifact_pin: "71922d1510ee9e00400667670b40f36e1ae5d456", // RETIRED with this wave — 0 untouched lessons remain (the corpus is fully on source-0.5 pins)
    artifact_pins_by_note: {
      // all 112 R3 notes (2 pilots + 10 S-B1 + 12 S-B2 + 12 S-B3 + 11 S-B4 + 12 S-B5 + 12 S-B6 + 9 S-B7 + 14 S-B8 + 11 S-B9 + 7 S-B10) re-pin BOTH channels to
      // their source-0.5 generation commits
      rn_2MpXPtNXvn8pQm3r: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_8T5GfPn2q7sY2YCh: "80afdb8e02b628754f0e522d257e54d046ba5b0f",
      rn_2d6Yb8GwGfRRd6pZ: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_4SgDJv8rKxpQQSBh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_HZM2WRjPPT8Srcxt: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_JCfdFrHsCkrmMbFj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_TM4QVMgXVxs4vbfY: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_fQSYvKRMDBj3s2Bx: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_jNJ4gTmcHqdFqsNh: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_kJg2gwF77vdFZZ2H: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_wTtM2fQVVjntRm64: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_xT8XsdJtDX5gNFXj: "78ad6a2073c669231bb40bd7266674a257c6003e",
      rn_2VnK66PqbvFKdKYt: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_S7GPh8BBPBbmhYKm: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_cTk2cs2h2BKQ3y3B: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_QVmDs8X4szpds3cP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TWGVV6RXN3Ktqb9h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_RvgxXR36425BFMcx: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_YBWYstSRgM2QPzQq: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_R3ptwxGTTvdBFvyP: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_TsfqyK9BYMtN2Bfd: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_kb2VkFMdBTbmG33t: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_vzGMZxqQtWYVWB7h: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_b3XCzdtfQddbJjVf: "96c261a3a06e359dec72f63c67fd24d337adf463",
      rn_Syxyh4Fct8KFg8NQ: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mBqgkpZ3hbSBmWCC: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_N4HX8tqbdhTQcHyS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_VyXFNyxZHZGkxqTG: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_vXPcH3vS8wv7BFkK: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_pWzTTBv3B4yGFfj3: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_yj4y972FxCWnDnSg: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_Hkwmd9GSp3gdxxR5: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_4tzwS4GZjPybwtkS: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_T55t3HNsgyZcXZtN: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_mbcBZkygY4YpG2bf: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_8Nv33F4dD3kkZnY6: "da18433ed9e8351a2e8ce1282b8eaf5c362442d4",
      rn_3YZNCXSQQqXTT6HR: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_FCnWFz9MhgsqnZGM: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_GkJG52NCN98ShGRm: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_Hp2nK8XpN2SmjdQc: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_J7ZcTWyRxRgWQ45R: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_KpvF2TWr5fYHk2Jz: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_MVnFKDMVkswzpmpw: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_jVwPmjqHbqQkXcjG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_kdRjZHjHcpVZsD3h: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_rHKCkt3PTXDBpmJG: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_vfmJxw4VQgXKzXF3: "fa1f302050ba38b6b2e97760e88d32567d2b0c90",
      rn_3B8JxsSjJvR9B4fk: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_5WvdZNzzhHdjj2Qq: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_6M5JB7CjvwdDykMS: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_7Q8M9nVkr2FxCzxd: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_DGkNCJRcCN4VQ28p: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_Kd76WccxD9ytSJJC: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_QzYRzzmwRxk2gKqV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_S2fg29M7cqvMj5kT: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_V9tPMnX6Hq2XnqcP: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_WJD4ZN4kQfzJNSPV: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_gBGX339WBpwyCrFF: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_jXXsc4wt2344BjxX: "6fb25fc02d1a7acc71ee2231b547ac85e00705c1",
      rn_9WM8QhSxmYpGhjqd: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_BX88twwgffRMgx82: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_MMkxbt9y3M3XvXrc: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_ZWrmDYtNGnmFycPM: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_by5FDNfkqdBCkmXb: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_dTP52nzhYb96XrJx: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_nzW5ppBTV3ZnfSYY: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_p2FmkrXqZSzFngpg: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_qV5R2cKB59bSKD33: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_sX8yyBxHn8bS7t46: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_sf7s7s6bQ2cZv29s: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_xq9jy75y43kDXkvx: "286b5ac81d43a28e5faa9f9e8ab16b67fbb12c51",
      rn_5g8Dd6y89tkCVJsN: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_6ZCysv9GnNQmc3w2: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_T6S7R66N2wSZpWyc: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_VvsXMdW3TB37JhWF: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_YWDXCCmjfjkJcs6c: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_pBp5Z5C2RHTKk7Wn: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_qb9TBhB6VmnFGjvf: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_v5JjfpT6grhtq3QW: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_vVdP57QhDYSVfZgy: "a8889009338bc5ce09edfed1d610d8cc9c9457b4",
      rn_3wZh9qRT7qFJn9QW: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_6478QfpYNQDjZSvt: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_DRQXrcSrmgQ7jcbZ: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_H6ZVkxvdNgYDvfFb: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_HNXFQt7vM32g6PMv: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_KTZjJ7sPdDt4tkTH: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_XJ8qXfzZJJFKXHnF: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_Zh6Pw56rjdMkPCD4: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_dgVRCKCwn4rTGxGZ: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_t68QRDhwR6r5gxYX: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_tvwj4VZ6yFscPJfD: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_w25KHshCMNQWwftj: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_x5m8QBWxtKvxQ9sx: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_y85XYRv5QfgZFQxv: "51a6ed34e715a270c1d1525d1cff903777337437",
      rn_6c2G8nJpFSnQnbcP: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_9J7DQhskyxzhd7CP: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_DBGf3WVffDBNDp4R: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_DrqzYWZMScqGrbWT: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_H2zGfgH76qYV5cmr: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_H9chr9BWCfXYW472: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_HqqBFgKRHykMMhbB: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_MmqCNJfWbtYzRVqT: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_NdJGQM8BqHmTy7Vg: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_V3hNWh6QWrbCRHrX: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_wDdXr5k7gknQ7xJp: "52acc7ec1650b985b8a5f88472b1de12b0bc4e6d",
      rn_2z53qk2CdWrVVc7V: "45d591243caebd614a663023e30df3c85de2468e",
      rn_7ZMc3T3J4SJXfNdR: "45d591243caebd614a663023e30df3c85de2468e",
      rn_BBGMYy3Yx9Nm4GV3: "45d591243caebd614a663023e30df3c85de2468e",
      rn_BDkhS5vQpRd4hvwf: "45d591243caebd614a663023e30df3c85de2468e",
      rn_bGgYrQXP2tqrYwdV: "45d591243caebd614a663023e30df3c85de2468e",
      rn_bvyrkKqRBMKCRzHM: "45d591243caebd614a663023e30df3c85de2468e",
      rn_ncFJkGhXFsKrkNkH: "45d591243caebd614a663023e30df3c85de2468e"
    },
    pkg_pin: "4d857c472fd725597ac21db189542c8f12c82dba", // RETIRED with this wave — 0 untouched packages remain (the INT-0 pin ends here; the ELEVENTH and FINAL package-channel re-pin since INT-0)
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    pilotDelta: {
      files: [
        // 14 declared: the 7 S-B10 re-issues (hub revision rides this manifest)
        "rn_2z53qk2CdWrVVc7V.hub-lesson-import.json",
        "rn_7ZMc3T3J4SJXfNdR.hub-lesson-import.json",
        "rn_BBGMYy3Yx9Nm4GV3.hub-lesson-import.json",
        "rn_BDkhS5vQpRd4hvwf.hub-lesson-import.json",
        "rn_bGgYrQXP2tqrYwdV.hub-lesson-import.json",
        "rn_bvyrkKqRBMKCRzHM.hub-lesson-import.json",
        "rn_ncFJkGhXFsKrkNkH.hub-lesson-import.json",
        "rn_2z53qk2CdWrVVc7V.sme-question-package.json",
        "rn_7ZMc3T3J4SJXfNdR.sme-question-package.json",
        "rn_BBGMYy3Yx9Nm4GV3.sme-question-package.json",
        "rn_BDkhS5vQpRd4hvwf.sme-question-package.json",
        "rn_bGgYrQXP2tqrYwdV.sme-question-package.json",
        "rn_bvyrkKqRBMKCRzHM.sme-question-package.json",
        "rn_ncFJkGhXFsKrkNkH.sme-question-package.json"
      ],
    },
    schemas: {
      hub: "/home/z/my-project/scripts/r3-survivors/hub-lesson-import.1.4.schema.json",
      pkg: "/home/z/my-project/scripts/r3-survivors/sme-question-package.1.1.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.4.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.1.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/r3-survivors/hub-import-manifest-v17.json",
      int3: "/home/z/my-project/scripts/r3-survivors/INT-3-transform-record-r3-stageb10.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261031-r3-stageb10.json`,
    identity: {
      "notes": 112,
      "lessons": 239,
      "checks": 2151,
      "keyPoints": 1212,
      "distractors": 3565,
      "glossaryTerms": 654,
      "figures": 200,
      "figures_module_mapped": 122,
      "figures_note_level": 78,
      "workedExamples_populated": 112,
      "workedExamples_null": 0,
      "authored_chars_conserved": 1693877,
      "authored_chars_v3_baseline": 1347771,
      "added_chars": 346106,
      "captions_coalesced": 143,
      "captions_row_context": 16,
      "captions_inline": 3,
      "captions_none": 38,
      "binding_heading_unique": 90,
      "binding_sole_lesson": 0,
      "binding_content_overlap": 12,
      "binding_note_level": 78,
      "binding_unresolved": 20,
      "figures_binding_narrowed": 102,
      "figures_claims_changed": 12,
      "figures_wholesale_claims_kept": 2,
      "checks_written": 956,
      "checks_mcq": 1195,
      "written_recall": 478,
      "written_explain_why": 239,
      "written_application": 239
    },
    figures_feed: true,
    we_feed: true, // the v17 stream is the declared baseline; this feed's equality gate is per-note vs the INT-3 r3-stageb10 anchors (0 exact at v16 — the corpus is fully R3 after this wave; 105 prior-R3 at their own anchors exactly; 7 S-B10 notes carry the 60 written items' tokens)
    landing: "revision", // declared G-DELTA: exactly the 14 declared files re-pin (7 S-B10); everything else byte-identical
    relFor(a) {
      if (!a.path.startsWith("SME-GuidedLessons/integration/")) throw new Error(`v17 manifest path not integration-relative: ${a.path}`);
      return a.path;
    },
    pathFamily(a) {
      return (
        ((a.kind === "hub-lesson-import-1.3" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.3/")) ||
          (a.kind === "hub-lesson-import-1.4" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.4/"))) ||
        (a.kind === "sme-question-package" && (a.path.startsWith("SME-GuidedLessons/integration/question-packages/") || a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.1/")))
      );
    },
    targetSchemas: ["hub/lesson-import/1.4", "sme-question-package/1.1"],
  },
  "physics-stagea-v18": {
    manifest: "hub-import-manifest-v18.json",
    manifest_version: 18,
    // NEW-SUBJECT stage-A (runbook B3 pilot-first; B6 continue-global — the programme
    // manifest series v1..v17 continues at v18). Feed-gated course pack + tranche-scale
    // census constants; every chemistry feed keeps its exact prior semantics.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 1, "sme-question-package": 1 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject stage-A chain — import the igcse-physics-19 bootstrap pilot tranche (1 note rn_RpyMnS5nqWSRWXXG 'Distance-Time Graphs' / 2 lessons / 18 checks; runbook B3: the pilot stays out of the wave buckets; operator ignition trace 1a192830222371a5 'open the new subject's wave-1 contract. The new subject 4ph1 physics.', execution trace 1a1954284ff72101 'ignite stage-A execution'). Declared hub landing = ADDITIVE: 2 new files (1 lesson + 1 package) + the runner-owned guided-import.json index, into content/igcse-physics-19/ — zero chemistry bytes touched",
    promo: {
      // promotion commit of record = namespace-complete commit C of resources PR #266
      // (merge-of-record 5a9d5f46 — commit C is on resources main via that merge)
      commit: "01a2fc348a42c7f139461dfcfeb020dad5717ac8",
      tree: "e5e002cb260cd4ad0aea7fabe5c672d863e258fe",
      parent: "256b8f3c96f011a893af7c115b973f6cec38da65",
      trace: "1a1954284ff72101",
    },
    integration_branch: null, // ancestry of record — resources PR #266 merged before this hub run
    artifact_pin: "7d493985c7729f30c2186e7e61a713ceacc96517", // commit A — the source-0.6 pilot generation (both channels pin here; the first sme-question-package of the new subject)
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // the pilot lesson carries 9 module-mapped figures (closure at G-D + disk re-derive at G-V)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-stagea-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-stagea-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-stagea-survivors/hub-import-manifest-v18.json",
      int3: "/home/z/my-project/scripts/physics-stagea-survivors/INT-3-transform-record-physics-stagea.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261101-physics-stagea.json`,
    identity: {
      notes: 1,
      lessons: 2,
      checks: 18,
      keyPoints: 9,
      distractors: 30,
      glossaryTerms: 6,
      figures: 9,
      figures_module_mapped: 9,
      figures_note_level: 0,
      workedExamples_populated: 1,
      workedExamples_null: 0,
      authored_chars_conserved: 13924,
    },
    artifact_count: 2,
    note_count: 1,
    wave_count: 1,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v18 manifest paths are already integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave1-v19": {
    manifest: "hub-import-manifest-v19.json",
    manifest_version: 19,
    // NEW-SUBJECT stage-B wave-1 (runbook §1 lifecycle; B4 bucket W1 = the 1-1 remainder;
    // B6 continue-global — the programme manifest series continues at v19). Feed-gated
    // course pack + tranche-scale census constants; every chemistry feed keeps its exact
    // prior semantics.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 6, "sme-question-package": 6 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-1 chain — import the igcse-physics-19 wave-1 tranche (6 notes: rn_k9wr3prcgSBg5vfw 'Speed' / rn_pfndTqR6DTJGZ8xQ 'Core Practical: Investigating Motion' / rn_CpJZQWzbvMcM8fw3 'Acceleration' / rn_5hfYYFrc2XjMJCrq 'Velocity-Time Graphs' / rn_GxNWbSMqkTN4zgZB 'Area under a Velocity-Time Graph' / rn_ZgGMNrRGBKvYxxFf 'Calculating Uniform Acceleration'; 12 lessons / 108 checks; B4 bucket W1 of record — the 1-1 remainder). Declared hub landing = ADDITIVE: 12 new files (6 lessons + 6 packages) + the runner-owned guided-import.json index, into content/igcse-physics-19/ — zero chemistry bytes touched, zero stage-A bytes re-issued. Operator ignition trace 1a196b9c429c5ae5 ('ignite wave-1'), execution trace 1a197b1687dc5cd9.",
    promo: {
      // promotion commit of record = namespace-complete commit C of resources PR #271
      // (commit C rides resources main via that merge); trace = the EXECUTION trace of
      // record (== the v19 manifest's operator_trace; the ignition trace rides the directive)
      commit: "e1d89fd2dbb3e0a699c4f1d266410226e2b91b60",
      tree: "43051a33853eabd34f2d0f8f47da7e953ceadcaf",
      parent: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      trace: "1a197b1687dc5cd9",
    },
    integration_branch: null, // ancestry of record — resources PR #271 merges before this hub run
    artifact_pin: "aa6485187429e0911b4a47a8a468e256bb41ce32", // commit A — the source-0.6 wave-1 generation (both channels pin here)
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 5 of 6 lessons carry module-mapped figures (16 total); 1-1-7 is figureless (figures key absent — the 22/112 chemistry precedent)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave1-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave1-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave1-survivors/hub-import-manifest-v19.json",
      int3: "/home/z/my-project/scripts/physics-wave1-survivors/INT-3-transform-record-physics-wave1.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261101-physics-wave1.json`,
    identity: {
      notes: 6,
      lessons: 12,
      checks: 108,
      keyPoints: 52,
      distractors: 180,
      glossaryTerms: 25,
      figures: 16,
      figures_module_mapped: 16,
      figures_note_level: 0,
      workedExamples_populated: 5,
      workedExamples_null: 1,
      authored_chars_conserved: 85861,
    },
    artifact_count: 12,
    note_count: 6,
    wave_count: 1,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v19 manifest paths are already integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave1-v20": {
    manifest: "hub-import-manifest-v20.json",
    manifest_version: 20,
    // NEW-SUBJECT wave-1 CUMULATIVE corrective (resources PR #272, merge-of-record
    // 52395098; runbook §1 + B6 continue-global at v20 — CUMULATIVE over the pack, the
    // chemistry v8..v17 pattern). v19's tranche-scoped INT-3 (6 rows) made the
    // runner-owned guided-import.json rebuild DROP the stage-A pilot rows from the
    // physics index — caught by the LIVE SPOT-CHECK calibration leg (pilot 'Your
    // answer' x0 vs x8 of record), invisible to the 32 gates (the index is runner-owned
    // run metadata, outside the conserved-artifact gates). v20 re-pins all 14 pack
    // artifacts byte-identical (2 pilot @ v18 shas + 12 wave-1 @ v19 shas): the hub
    // re-run lands 14/14 identical-exists and re-issues the index with all 7 notes.
    // ZERO authored bytes change.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 7, "sme-question-package": 7 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-1 CUMULATIVE corrective — re-import the igcse-physics-19 pack of record (7 notes: rn_RpyMnS5nqWSRWXXG 'Distance-Time Graphs' + rn_k9wr3prcgSBg5vfw 'Speed' / rn_pfndTqR6DTJGZ8xQ 'Core Practical: Investigating Motion' / rn_CpJZQWzbvMcM8fw3 'Acceleration' / rn_5hfYYFrc2XjMJCrq 'Velocity-Time Graphs' / rn_GxNWbSMqkTN4zgZB 'Area under a Velocity-Time Graph' / rn_ZgGMNrRGBKvYxxFf 'Calculating Uniform Acceleration'; 14 lessons / 126 checks cumulative = 70 MCQ + 28 recall + 14 explain-why + 14 application) and RE-ISSUE the runner-owned guided-import.json index with all 7 rows, restoring the stage-A pilot flow. Declared hub landing = 14/14 identical-exists + the index re-issue; zero chemistry bytes touched, zero authored bytes changed. Operator ignition trace 1a196b9c429c5ae5 ('ignite wave-1'), execution trace 1a197b1687dc5cd9.",
    promo: {
      // promotion commit of record = C20 of resources PR #272 (merge-of-record
      // 523950984b1109aa0060315e693c5ff03fab2037); trace = the EXECUTION trace of record
      // (== the v20 manifest's operator_trace; the ignition trace rides the directive)
      commit: "b7e044e4418b12a8a731e05a6730ff99eaffac0c",
      tree: "600e02c9cc8823fc232052f0f73ab8c88fdd3f01",
      parent: "499a692fdaf26717f24dc720724eda39f6f4289f",
      trace: "1a197b1687dc5cd9",
    },
    integration_branch: null, // ancestry of record — resources PR #272 merged before this hub run
    artifact_pin: "aa6485187429e0911b4a47a8a468e256bb41ce32", // wave-1 commit A — the source-0.6 generation pin of record for the 6 wave-1 notes
    artifact_pins_by_note: {
      // the stage-A pilot keeps its own v18 source pin (commit A of the stage-A lane) —
      // the pilot lessons/packages embed pinnedRef 7d493985; re-pinning it to the wave-1
      // commit would falsify the pilot's provenance (G-D pinnedRef, of-record per-note law)
      rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 25 cumulative figures (9 pilot + 16 wave-1), all module-mapped
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave1-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave1-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave1-survivors/hub-import-manifest-v20.json",
      int3: "/home/z/my-project/scripts/physics-wave1-survivors/INT-3-transform-record-physics-wave1-v20.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261102-physics-wave1-v20.json`,
    identity: {
      notes: 7,
      lessons: 14,
      checks: 126,
      keyPoints: 61,
      distractors: 210,
      glossaryTerms: 31,
      figures: 25,
      figures_module_mapped: 25,
      figures_note_level: 0,
      workedExamples_populated: 6,
      workedExamples_null: 1,
      authored_chars_conserved: 99785,
    },
    artifact_count: 14,
    note_count: 7,
    wave_count: 2,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v20 manifest paths are already integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave2-v21": {
    manifest: "hub-import-manifest-v21.json",
    manifest_version: 21,
    // NEW-SUBJECT wave-2 (resources PR #279, merge-of-record 78dd3694; runbook §1 + B6
    // continue-global at v21 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern and the v20 corrective law). W2 of the frozen B4 partition: the 1-2
    // subtopic, 9 notes. The INT-3 carries ALL 16 pack rows (the v19 index-regression
    // lesson of record), so the runner-owned guided-import.json re-issue keeps the whole
    // flow. The 14 prior-pack artifacts are re-pinned byte-identical (2 pilot @ v18 shas +
    // 12 wave-1 @ v19 shas); the 18 wave-2 artifacts are FIRST issues @ the commit-A pin
    // bfae9977. ZERO chemistry bytes touched, ZERO authored prior-pack bytes changed.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 16, "sme-question-package": 16 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-2 chain — import the igcse-physics-19 wave-2 tranche of record (9 notes: rn_nyV7C6zmyKXWJjKg 'Types of Forces' / rn_4zdmGRWTg5ksK44N 'Scalar & Vectors' / rn_K3p2R3ykwwvHV9dp 'Resultant Forces' / rn_gDy2qTkY26r5sMtd 'Unbalanced Forces' / rn_2R3NrjGfJJY29Hzv 'Weight' / rn_ZCGJsYwy6S6FbbbW 'Stopping Distance' / rn_Mrfn29ZgQMq8th5P 'Terminal Velocity' / rn_kN63sqWsc9QdHSVx 'Core Practical: Investigating Force & Extension' / rn_nC3BswtJzYw8k6nX 'Hooke's Law'; 18 lessons / 162 checks = 90 MCQ + 36 recall + 18 explain-why + 18 application) with the 14 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 16 notes / 32 lessons / 288 checks, manifest v21. Declared hub landing = 18/18 written + 14/14 identical-exists + the runner-owned guided-import.json index re-issued with all 16 rows; zero chemistry bytes touched. Operator ignition trace 1a19b55d8ced0f5d ('Proceed with physics wave-2'), execution trace 1a19b55d8ced0f5d (single-window execution, disclosed).",
    promo: {
      // promotion commit of record = commit C of resources PR #279 (merge-of-record
      // 78dd3694); trace = the EXECUTION trace of record (== the v21 manifest's
      // operator_trace; the ignition trace rides the directive)
      commit: "7b08a426930651bc6b61b21ebf897a77f61b3660",
      tree: "fda77fc854e25ba62457991f7395fc44743b35cf",
      parent: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      trace: "1a19b55d8ced0f5d",
    },
    integration_branch: null, // ancestry of record — resources PR #279 merged before this hub run
    artifact_pin: "bfae9977809436fc2e5c20967bf2581f67a52bec", // wave-2 commit A — the source-0.6 generation pin of record for the 9 wave-2 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin —
      // re-pinning them to the wave-2 commit would falsify their provenance
      rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
      rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 50 cumulative figures (9 pilot + 16 wave-1 + 25 wave-2), all module-mapped
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave2-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave2-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave2-survivors/hub-import-manifest-v21.json",
      int3: "/home/z/my-project/scripts/physics-wave2-survivors/INT-3-transform-record-physics-wave2.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261102-physics-wave2-v21.json`,
    identity: {
      notes: 16,
      lessons: 32,
      checks: 288,
      keyPoints: 152,
      distractors: 480,
      glossaryTerms: 68,
      figures: 50,
      figures_module_mapped: 50,
      figures_note_level: 0,
      workedExamples_populated: 12,
      workedExamples_null: 4,
      authored_chars_conserved: 196478,
    },
    artifact_count: 32,
    note_count: 16,
    wave_count: 3,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v21 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },

  "physics-wave3-v22": {
    manifest: "hub-import-manifest-v22.json",
    manifest_version: 22,
    // NEW-SUBJECT wave-3 (resources PR #283, merge-of-record 4fabe6f8d7dca64d2b972b8541b71ec3b951ec51; runbook §1 + B6
    // continue-global at v22 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern, the physics v18..v21 pattern and the v20 corrective law). W3 of the
    // frozen B4 partition: the 1-3 momentum + 1-4 moments subtopics, 7 notes. The INT-3
    // carries ALL 23 pack rows (the v19 index-regression lesson of record), so the
    // runner-owned guided-import.json re-issue keeps the whole flow. The 32 prior-pack
    // artifacts are re-pinned byte-identical (1 pilot @ v18 shas + 6 wave-1 @ v19 shas +
    // 9 wave-2 @ v21 shas); the 14 wave-3 artifacts are FIRST issues @ the commit-A pin
    // 0cea83a7. ZERO chemistry bytes touched, ZERO authored prior-pack bytes changed.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 23, "sme-question-package": 23 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-3 chain — import the igcse-physics-19 wave-3 tranche of record (7 notes: rn_pqp4mfpHzGVtrjTT '1-3-1 Momentum' / rn_NfCjFmPfmMQ8pQSw '1-3-2 Forces & Momentum' / rn_8wqvPtsCCh3gdJN5 '1-3-3 Newton's Third Law' / rn_RQK2MW3zRPNNzwtc '1-3-4 Momentum & Safety Features' / rn_jzQZQcPRQkJvdYwJ '1-4-1 Moments' / rn_zn4NVCRcTSNv8sRZ '1-4-2 The Principle of Moments' / rn_TPDdhwDYsrWgQB7R '1-4-3 Centre of Gravity'; 14 lessons / 126 checks = 70 MCQ + 28 recall + 14 explain-why + 14 application) with the 32 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 23 notes / 46 lessons / 414 checks, manifest v22. Declared hub landing = 14/14 written + 32/32 identical-exists + the runner-owned guided-import.json index re-issued with all 23 rows; zero chemistry bytes touched. Operator ignition trace 1a19c5cc34b70739 ('Proceed with wave-3'), execution trace 1a19c5cc34b70739 (single-window execution, disclosed).",
    promo: {
      // promotion commit of record = the TRACE-BEARING REPIN 377ef184 of commit C 17f7e8b8
      // (tree byte-identical d4084d0c; resources PR #283 merge-of-record
      // 4fabe6f8d7dca64d2b972b8541b71ec3b951ec51); the commit-C message omitted the
      // execution trace — P0 fail-closed, remediated by the repin (zero content delta);
      // trace = the EXECUTION trace of record (== the v22 manifest's
      // operator_trace; the ignition trace rides the directive)
      commit: "377ef184395b676ce98c183a46fd72c584deb4fa",
      tree: "d4084d0c3cbcd885579175be7244bb7f8913f703",
      parent: "4fabe6f8d7dca64d2b972b8541b71ec3b951ec51",
      trace: "1a19c5cc34b70739",
    },
    integration_branch: null, // ancestry of record — resources PR #283 merged before this hub run
    artifact_pin: "0cea83a781024eccd40da9bd5025f43b9b1c0c75", // wave-3 commit A — the source-0.6 generation pin of record for the 7 wave-3 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin — re-pinning them to the wave-3 commit
      // would falsify their provenance
      rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
      rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 75 cumulative figures (9 pilot + 16 wave-1 + 25 wave-2 + 25 wave-3), all module-mapped
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave3-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave3-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave3-survivors/hub-import-manifest-v22.json",
      int3: "/home/z/my-project/scripts/physics-wave3-survivors/INT-3-transform-record-physics-wave3.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261102-physics-wave3-v22.json`,
    identity: {
      notes: 23,
      lessons: 46,
      checks: 414,
      keyPoints: 228,
      distractors: 690,
      glossaryTerms: 110,
      figures: 75,
      figures_module_mapped: 75,
      figures_note_level: 0,
      workedExamples_populated: 16,
      workedExamples_null: 7,
      authored_chars_conserved: 284650,
    },
    artifact_count: 46,
    note_count: 23,
    wave_count: 4,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v22 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave4-v23": {
    manifest: "hub-import-manifest-v23.json",
    manifest_version: 23,
    // NEW-SUBJECT wave-4 (resources PR #286, merge-of-record acd23dd30dda707775cd5f27346ee0a3958c0afe; runbook §1 + B6
    // continue-global at v23 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern, the physics v18..v22 pattern). W4 of the frozen B4 partition: the
    // 2-1 current-potential-difference-and-resistance + 2-2 components-in-series-and-parallel-circuits
    // subtopics, 8 notes. The INT-3 carries ALL 31 pack rows (the v19 index-regression
    // lesson of record), so the runner-owned guided-import.json re-issue keeps the whole
    // flow. The 46 prior-pack artifacts are re-pinned byte-identical (1 pilot @ v18 shas +
    // 6 wave-1 @ v19 shas + 9 wave-2 @ v21 shas + 7 wave-3 @ v22 shas); the 16 wave-4
    // artifacts are FIRST issues @ the commit-A pin 275f3b53. ZERO chemistry bytes
    // touched, ZERO authored prior-pack bytes changed.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 31, "sme-question-package": 31 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-4 chain — import the igcse-physics-19 wave-4 tranche of record (8 notes: rn_NZ5D2Mx9SXQY98wy '2-1-1 Charge & Current' / rn_BcxDP3RzXk3k7rwf '2-1-2 Voltage & Energy' / rn_64pQyK4tm9P9rdKN '2-1-3 Resistance' / rn_BFQBSmVz2xFZVsB6 '2-2-1 Current in Series & Parallel' / rn_ynsstfBQngnx2pgq '2-2-2 Voltage in Series & Parallel' / rn_PyxMmTd6S9pMDTt6 '2-2-3 Resistors in Series' / rn_WzQZfyNNFFFFghbF '2-2-4 IV Graphs' / rn_gYqbXsJPfrqtg5yQ '2-2-5 Electrical Components'; 16 lessons / 144 checks = 80 MCQ + 32 recall + 16 explain-why + 16 application) with the 46 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 31 notes / 62 lessons / 558 checks, manifest v23. Declared hub landing = 16/16 written + 46/46 identical-exists + the runner-owned guided-import.json index re-issued with all 31 rows; zero chemistry bytes touched. Operator ignition trace 1a19d7cf1cf1895d ('Ignite Wave-4'), execution trace 1a19d7cf1cf1895d (single-window execution, disclosed).",
    promo: {
      // promotion commit of record = the resources PR #286 merge-of-record (commit A 275f3b53 +
      // commit C efda56fb; the merge commit message carries the execution trace verbatim)
      commit: "acd23dd30dda707775cd5f27346ee0a3958c0afe",
      tree: "8857edab7028a3778282d50572171871b1e7b700",
      parent: "fb28c174adece12e96c8a6694293bf93b1cf1580",
      trace: "1a19d7cf1cf1895d",
    },
    integration_branch: null, // ancestry of record — resources PR #286 merged before this hub run
    artifact_pin: "275f3b535d78552d09e07f65fb9347e570eae68d", // wave-4 commit A — the source-0.6 generation pin of record for the 8 wave-4 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin (their wave-3 commit A — the artifact-embedded pinnedRef of record;
      // the trace-bearing repin is the PROMOTION commit, not the provenance pin) — re-pinning
      // them to the wave-4 commit would falsify their provenance
      rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
      rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 110 cumulative figures (9 pilot + 16 wave-1 + 25 wave-2 + 25 wave-3 + 35 wave-4), all module-mapped
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave4-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave4-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave4-survivors/hub-import-manifest-v23.json",
      int3: "/home/z/my-project/scripts/physics-wave4-survivors/INT-3-transform-record-physics-wave4.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261103-physics-wave4-v23.json`,
    identity: {
      notes: 31,
      lessons: 62,
      checks: 558,
      keyPoints: 311,
      distractors: 930,
      glossaryTerms: 156,
      figures: 110,
      figures_module_mapped: 110,
      figures_note_level: 0,
      workedExamples_populated: 21,
      workedExamples_null: 10,
      authored_chars_conserved: 369954,
    },
    artifact_count: 62,
    note_count: 31,
    wave_count: 5,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v23 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave5-v24": {
    manifest: "hub-import-manifest-v24.json",
    manifest_version: 24,
    // NEW-SUBJECT wave-5 (resources PR #289, merge-of-record 909d3116e2077d3e951cfc8fdc66affffc089843; runbook §1 + B6
    // continue-global at v24 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern, the physics v18..v23 pattern). W5 of the frozen B4 partition: the
    // 2-3 electrical-power-and-mains-electricity + 2-4 static-electricity
    // subtopics, 9 notes. The INT-3 carries ALL 40 pack rows (the v19 index-regression
    // lesson of record), so the runner-owned guided-import.json re-issue keeps the whole
    // flow. The 62 prior-pack artifacts are re-pinned byte-identical (1 pilot @ v18 shas +
    // 6 wave-1 @ v19 shas + 9 wave-2 @ v21 shas + 7 wave-3 @ v22 shas + 16 wave-4 @ v23
    // shas); the 18 wave-5 artifacts are FIRST issues @ the commit-A pin 502107a3. ZERO
    // chemistry bytes touched, ZERO authored prior-pack bytes changed. Mid-flight races
    // disclosed: resources main moved b1ea377e -> 63c23d0a -> 8b7b2ea1 during lane setup
    // (parallel T-OEQ-PHYS-FORMAT-1 lane, zero SME-GuidedLessons overlap per census); the
    // promo parent is the drifted main 8b7b2ea1 via the disclosed union-merge 72b0e4b6.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 40, "sme-question-package": 40 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-5 chain — import the igcse-physics-19 wave-5 tranche of record (9 notes: rn_PZZFkywYbmP9bwyh '2-3-1 Electrical Power & Fuses' / rn_FfvmFrDdhSsMk9rm '2-3-2 Calculating Energy Transfers' / rn_kxw7Ms4Pr7dQJykY '2-3-3 Electrical Safety' / rn_z4nNPFw97V9fDkyS '2-3-4 Electricity & Heat' / rn_NgxJhPpm5Zs7kFSz '2-3-5 AC & DC' / rn_qG9dxcQrRJJVDQf7 '2-4-1 Conductors & Insulators' / rn_ws8NtMW3QwCs73Gh '2-4-2 Core Practical: Charging by Friction' / rn_NhRw6hdrVD4vmNJw '2-4-3 Electric Charge' / rn_W3QnDKVK9mMQ3Mhg '2-4-4 Uses & Dangers of Static Electricity'; 18 lessons / 162 checks = 90 MCQ + 36 recall + 18 explain-why + 18 application) with the 62 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 40 notes / 80 lessons / 720 checks, manifest v24. Declared hub landing = 18/18 written + 62/62 identical-exists + the runner-owned guided-import.json index re-issued with all 40 rows; zero chemistry bytes touched. Operator ignition trace 1a19f5a4a25fe011 ('Proceed with wave-5'), execution trace 1a19f5a4a25fe011 (single-window execution, disclosed).",
    promo: {
      // promotion commit of record = the resources PR #289 merge-of-record (commit A 502107a3 +
      // commit C dd3e4f08; the merge commit message carries the execution trace verbatim;
      // merge parents 8b7b2ea1 = the drifted main, 72b0e4b6 = the disclosed union-merge lane head)
      commit: "909d3116e2077d3e951cfc8fdc66affffc089843",
      tree: "3375bab1f5d746baf3a21f0f0e95c370a2d8c8c4",
      parent: "8b7b2ea1068a6936efa113db7efb87e64fe4b9b3",
      trace: "1a19f5a4a25fe011",
    },
    integration_branch: null, // ancestry of record — resources PR #289 merged before this hub run
    artifact_pin: "502107a3fcacad2340d0ac5e66b5ad93ef32800c", // wave-5 commit A — the source-0.6 generation pin of record for the 9 wave-5 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin, the eight wave-4 notes keep their v23 source pin (their wave-4 commit A
      // — the artifact-embedded pinnedRef of record; the trace-bearing merge is the
      // PROMOTION commit, not the provenance pin) — re-pinning them to the wave-5 commit
      // would falsify their provenance
      rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
      rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_PZZFkywYbmP9bwyh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_FfvmFrDdhSsMk9rm: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_kxw7Ms4Pr7dQJykY: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_z4nNPFw97V9fDkyS: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_NgxJhPpm5Zs7kFSz: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_qG9dxcQrRJJVDQf7: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_ws8NtMW3QwCs73Gh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_NhRw6hdrVD4vmNJw: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_W3QnDKVK9mMQ3Mhg: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 130 cumulative figures (9 pilot + 16 wave-1 + 25 wave-2 + 25 wave-3 + 35 wave-4 + 20 wave-5), all module-mapped
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave5-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave5-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave5-survivors/hub-import-manifest-v24.json",
      int3: "/home/z/my-project/scripts/physics-wave5-survivors/INT-3-transform-record-physics-wave5.json",
    },
    receipt: `/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261103-physics-wave5-v24.json`,
    identity: {
      notes: 40,
      lessons: 80,
      checks: 720,
      keyPoints: 402,
      distractors: 1200,
      glossaryTerms: 190,
      figures: 130,
      figures_module_mapped: 130,
      figures_note_level: 0,
      workedExamples_populated: 23,
      workedExamples_null: 17,
      authored_chars_conserved: 453663,
    },
    artifact_count: 80,
    note_count: 40,
    wave_count: 6,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v24 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave6-v25": {
    manifest: "hub-import-manifest-v25.json",
    manifest_version: 25,
    // NEW-SUBJECT wave-6 (resources PR #292, merge-of-record 79b437615ac21097f59631f6bc41176e97ed8a08; runbook §1 + B6
    // continue-global at v25 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern, the physics v18..v24 pattern). W6 of the frozen B4 partition: the
    // 3-1 waves-and-the-electromagnetic-spectrum + 3-2 reflection-and-refraction
    // subtopics, 13 notes. The INT-3 carries ALL 53 pack rows (the v19 index-regression
    // lesson of record), so the runner-owned guided-import.json re-issue keeps the whole
    // flow. The 80 prior-pack artifacts are re-pinned byte-identical (1 pilot @ v18 shas +
    // 6 wave-1 @ v19 shas + 9 wave-2 @ v21 shas + 7 wave-3 @ v22 shas + 16 wave-4 @ v23
    // shas + 18 wave-5 @ v24 shas); the 26 wave-6 artifacts are FIRST issues @ the
    // commit-A pin dad406f1. ZERO chemistry bytes touched, ZERO authored prior-pack bytes
    // changed. Race posture: resources main did not move during the wave (promo parent =
    // the wave-open base d0f6ebbb, race-guard re-checked at merge; hub main re-checked at
    // this patch + at push).
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 53, "sme-question-package": 53 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-6 chain — import the igcse-physics-19 wave-6 tranche of record (13 notes: rn_HKZzkTMztGJvqXCd '3-1-1 Transverse & Longitudinal Waves' / rn_TPSJT83Gh8nMCcVV '3-1-2 Describing Wave Motion' / rn_hkV9ncw6zTQqrbN5 '3-1-3 The Wave Equation' / rn_ctTgFb5NSQTSQVSP '3-1-4 The Doppler Effect' / rn_GVDsPK5gmYw5wqvG '3-1-5 Electromagnetic (EM) Waves' / rn_8K4rhNpfVqrR8pHF '3-1-6 Applications of EM Waves' / rn_dx62W8M2b3RpDWjM '3-1-7 Dangers of EM Waves' / rn_25TjVtFjyh6Hmr8X '3-2-1 Light & Sound Waves' / rn_35snKWs7CjH7vshw '3-2-2 Reflection & Refraction' / rn_N74nsXGBw66yzqSf '3-2-3 Core Practical: Investigating Refraction' / rn_J6rwHvcb9zhBpJCM '3-2-4 Snell's Law' / rn_MfKYy7mHFkx7zF9x '3-2-5 Core Practical: Investigating Snell's Law' / rn_HhjktGSR32fxhHPW '3-2-6 Total Internal Reflection'; 25 lessons / 225 checks = 125 MCQ + 50 recall + 25 explain-why + 25 application) with the 80 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 53 notes / 105 lessons / 945 checks, manifest v25. Declared hub landing = 26/26 written + 80/80 identical-exists + the runner-owned guided-import.json index re-issued with all 53 rows; zero chemistry bytes touched. Operator ignition trace 1a1a01c1321c30b5 ('Wave-6'), execution trace 1a1a01c1321c30b5 (authoring window + continuation window after a sandbox recycle, disclosed).",
    promo: {
      // promotion commit of record = the resources PR #292 merge-of-record (commit A dad406f1 +
      // commit C a38e1899; the merge commit message carries the execution trace verbatim;
      // merge parents d0f6ebbb = the wave-open main, a38e1899 = the branch head)
      commit: "79b437615ac21097f59631f6bc41176e97ed8a08",
      tree: "55ac13a6a96a60faaee46c58deabe3627591c452",
      parent: "d0f6ebbb02b246c86e44cf6421ccea6b5b0419a3",
      trace: "1a1a01c1321c30b5",
    },
    integration_branch: null, // ancestry of record — resources PR #292 merged before this hub run
    artifact_pin: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24", // wave-6 commit A — the source-0.6 generation pin of record for the 13 wave-6 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): pilot v18 / wave-1
      // v19 / wave-2 v21 / wave-3 v22 commit-A 0cea83a7 / wave-4 v23 commit-A 275f3b53 /
      // wave-5 v24 commit-A 502107a3 — re-pinning them to the wave-6 commit would falsify
      // their provenance

      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin, the eight wave-4 notes keep their v23 source pin (their wave-4 commit A
      // — the artifact-embedded pinnedRef of record; the trace-bearing merge is the
      // PROMOTION commit, not the provenance pin) — re-pinning them to the wave-5 commit
      // would falsify their provenance
      rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
      rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_PZZFkywYbmP9bwyh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_FfvmFrDdhSsMk9rm: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_kxw7Ms4Pr7dQJykY: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_z4nNPFw97V9fDkyS: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_NgxJhPpm5Zs7kFSz: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_qG9dxcQrRJJVDQf7: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_ws8NtMW3QwCs73Gh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_NhRw6hdrVD4vmNJw: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_W3QnDKVK9mMQ3Mhg: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_HKZzkTMztGJvqXCd: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_TPSJT83Gh8nMCcVV: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_hkV9ncw6zTQqrbN5: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_ctTgFb5NSQTSQVSP: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_GVDsPK5gmYw5wqvG: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_8K4rhNpfVqrR8pHF: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_dx62W8M2b3RpDWjM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_25TjVtFjyh6Hmr8X: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_35snKWs7CjH7vshw: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_N74nsXGBw66yzqSf: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_J6rwHvcb9zhBpJCM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_MfKYy7mHFkx7zF9x: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_HhjktGSR32fxhHPW: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 168 cumulative figures (130 prior + 38 wave-6; 163 module-mapped + 5 note-level)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave6-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave6-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave6-survivors/hub-import-manifest-v25.json",
      int3: "/home/z/my-project/scripts/physics-wave6-survivors/INT-3-transform-record-physics-wave6.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261103-physics-wave6-v25.json",
    identity: {
      notes: 53,
      lessons: 105,
      checks: 945,
      keyPoints: 518,
      distractors: 1575,
      glossaryTerms: 239,
      figures: 168,
      figures_module_mapped: 163,
      figures_note_level: 5,
      workedExamples_populated: 27,
      workedExamples_null: 26,
      authored_chars_conserved: 590554,
    },
    artifact_count: 106,
    note_count: 53,
    wave_count: 7,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v25 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave7-v26": {
    manifest: "hub-import-manifest-v26.json",
    manifest_version: 26,
    // NEW-SUBJECT wave-7 (resources PR #296 + amendment PR #299, chain of record a2b6386a (292cc36b + db2cc6f5); runbook §1 + B6
    // continue-global at v26 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern, the physics v18..v25 pattern). W7 of the frozen B4 partition: the
    // 3-3 sound + 4-1 energy-stores-and-transfers subtopics, 10 notes (register rows 54-63
    // 1-based; the PR title cites 53-62 0-based — same ten rows, indexing disclosed). The
    // INT-3 carries ALL 63 pack rows (the v19 index-regression lesson of record), so the
    // runner-owned guided-import.json re-issue keeps the whole flow. The 106 prior-pack
    // artifacts are re-pinned byte-identical (the 53 note provenance pins carried forward
    // verbatim); the 20 wave-7 artifacts are FIRST issues @ the commit-A pin 8f834fff738f114f05e2078aedf5fdaad53b9ff7.
    // ZERO chemistry bytes touched, ZERO authored prior-pack bytes changed. Race posture:
    // resources main ADVANCED past the wave-open base mid-wave (run-012 wave-C/D lane,
    // 2 commits c72c55ea->c63aac4e, dossier-only, disclosed) — the merge-of-record parents
    // are c63aac4e49789a90f1edb0f8d5b690c042d09b14 (main at merge) + d1835842 (branch head), mergeable_state=clean
    // at merge; hub main re-checked at this patch + at push.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 63, "sme-question-package": 63 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-7 chain — import the igcse-physics-19 wave-7 tranche of record (10 notes: rn_SCPfx5yXVvZQSpgw 'Core Practical: Investigating the Speed of Sound' / rn_mr7Dpsm3T3mCqmns 'Sound & Oscilloscopes' / rn_P8xWkdTw6SrvWYJx 'Core Practical: Using an Oscilloscope' / rn_kTvJN82ZMcTrCypr 'Pitch & Loudness' / rn_7Mn6fNZ3mz6pYFkg 'Energy Stores & Transfers' / rn_g66ndvxcyxsTpKPn 'Conservation of Energy' / rn_vctGRbxP4NVz34JT 'Efficiency' / rn_kxdTzqwVgkFBYVC3 'Conduction, Convection & Radiation' / rn_6wZc5RHQn4qftvc8 'Core Practical: Investigating Thermal Energy' / rn_mf22KJj8JXw3DRHn 'Reducing Energy Loss'; 22 lessons / 198 checks = 110 MCQ + 44 recall + 22 explain-why + 22 application) with the 106 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 63 notes / 127 lessons / 1143 checks, manifest v26. Declared hub landing = 20/20 written + 106/106 identical-exists + the runner-owned guided-import.json index re-issued with all 63 rows; zero chemistry bytes touched. Operator ignition trace 1a1a1b6d5b658cb5 ('Proceed with Wave-7'), execution trace 1a1a1b6d5b658cb5.",
    promo: {
      // promotion commit of record = the resources PR #299 amendment merge-of-record (chain: PR #296 merge 292cc36b [commit A 8f834fff738f114f05e2078aedf5fdaad53b9ff7 +
      // commit C d1835842] + PR #299 amendment db2cc6f5: counts serialization strings->ints, value-identical 12/12 — the hub-runner G-A fail-closed disclosure; the merge commit message carries the execution trace verbatim;
      // merge parents c63aac4e49789a90f1edb0f8d5b690c042d09b14 = main at merge (advanced past the wave-open base
      // c72c55ea by the run-012 lane mid-wave — disclosed), d1835842 = the branch head)
      commit: "a2b6386ac78f590448f3fb1989ef0146885c12b6",
      tree: "ca32a5c470090f91cd9bcaadfe7e627632e25e4f",
      parent: "292cc36b1fd64686bf264fcee9802ed289c145e7",
      trace: "1a1a1b6d5b658cb5",
    },
    integration_branch: null, // ancestry of record — resources PR #296 merged before this hub run
    artifact_pin: "8f834fff738f114f05e2078aedf5fdaad53b9ff7", // wave-7 commit A — the source-0.6 generation pin of record for the 10 wave-7 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin (commit A 0cea83a7), the eight wave-4 notes keep their v23 source pin
      // (commit A 275f3b53), the nine wave-5 notes keep their v24 source pin (commit A
      // 502107a3), the thirteen wave-6 notes keep their v25 source pin (commit A dad406f1)
      // — re-pinning them to the wave-7 commit would falsify their provenance
      rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
      rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
      rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
      rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
      rn_PZZFkywYbmP9bwyh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_FfvmFrDdhSsMk9rm: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_kxw7Ms4Pr7dQJykY: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_z4nNPFw97V9fDkyS: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_NgxJhPpm5Zs7kFSz: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_qG9dxcQrRJJVDQf7: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_ws8NtMW3QwCs73Gh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_NhRw6hdrVD4vmNJw: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_W3QnDKVK9mMQ3Mhg: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
      rn_HKZzkTMztGJvqXCd: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_TPSJT83Gh8nMCcVV: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_hkV9ncw6zTQqrbN5: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_ctTgFb5NSQTSQVSP: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_GVDsPK5gmYw5wqvG: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_8K4rhNpfVqrR8pHF: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_dx62W8M2b3RpDWjM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_25TjVtFjyh6Hmr8X: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_35snKWs7CjH7vshw: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_N74nsXGBw66yzqSf: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_J6rwHvcb9zhBpJCM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_MfKYy7mHFkx7zF9x: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      rn_HhjktGSR32fxhHPW: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
      // wave-7 first issues: the ten W7 notes carry the wave-7 commit-A pin of record
      rn_SCPfx5yXVvZQSpgw: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_mr7Dpsm3T3mCqmns: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_P8xWkdTw6SrvWYJx: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_kTvJN82ZMcTrCypr: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_7Mn6fNZ3mz6pYFkg: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_g66ndvxcyxsTpKPn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_vctGRbxP4NVz34JT: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_kxdTzqwVgkFBYVC3: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_6wZc5RHQn4qftvc8: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
      rn_mf22KJj8JXw3DRHn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 202 cumulative figures (168 prior + 34 wave-7; 197 module-mapped + 5 note-level)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave7-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave7-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave7-survivors/hub-import-manifest-v26.json",
      int3: "/home/z/my-project/scripts/physics-wave7-survivors/INT-3-transform-record-physics-wave7.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261103-physics-wave7-v26.json",
    identity: {
      notes: 63,
      lessons: 127,
      checks: 1143,
      keyPoints: 627,
      distractors: 1905,
      glossaryTerms: 279,
      figures: 202,
      figures_module_mapped: 197,
      figures_note_level: 5,
      workedExamples_populated: 28,
      workedExamples_null: 35,
      authored_chars_conserved: 715840,
    },
    artifact_count: 126,
    note_count: 63,
    wave_count: 8,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v26 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave8-v27": {
    manifest: "hub-import-manifest-v27.json",
    manifest_version: 27,
    // NEW-SUBJECT wave-8 (resources PR #300 merge 6dc1a022 + amendment PR #301 merge 135269ca; runbook §1 + B6
    // continue-global at v27 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern, the physics v18..v26 pattern). W8 of the frozen B4 partition: the
    // 4-2 work-power-and-energy-resources + 5-1 density-and-pressure subtopics, 11 notes (register rows
    // 64-74 1-based; the PR title cites 63-73 0-based — same eleven rows, indexing disclosed). The
    // INT-3 carries ALL 74 pack rows (the v19 index-regression lesson of record), so the
    // runner-owned guided-import.json re-issue keeps the whole flow. The 126 prior-pack
    // artifacts are re-pinned byte-identical (the 63 note provenance pins carried forward
    // verbatim); the 22 wave-8 artifacts are FIRST issues @ the commit-A pin c40b8b2849356ad2c27c4ef9c9e89d301622dcaf.
    // ZERO chemistry bytes touched, ZERO authored prior-pack bytes changed. Race posture:
    // resources main held at the wave-open base 68175c8d until the wave-8 PRs; the amendment
    // merge-of-record parents are 6dc1a022e82f1b4df447e436de4d30019fb50964 (main at merge, the #300
    // wave-8 merge) + a8df6ea77834e06c6c8861454fe8e277f4fb1a63 (branch head), mergeable_state=unstable
    // (the pre-existing 'sync' check class, disclosed) at merge; hub main re-checked at this patch + at push.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 74, "sme-question-package": 74 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-8 chain — import the igcse-physics-19 wave-8 tranche of record (11 notes: rn_r6HzX8DgQ84bGBMP 'Work Done' / rn_5VwtXpGcdNVHV2tm 'Gravitational Potential Energy' / rn_vR82ncPDnnyGQ94P 'Kinetic Energy' / rn_p3SDZQRDzPCYhztZ 'Work, GPE & KE' / rn_bktjjV5hs9qSQQDS 'Power' / rn_sb9rpDPgVq9JChng 'Energy Resources' / rn_xdVXyYb6CH5MyXws 'Comparing Energy Resources' / rn_9SWwrq7BZFhXQbsT 'Density' / rn_97j6FkgNn87V4vGC 'Core Practical: Determining Density' / rn_Rc5mD3yzSVWknJzx 'Pressure' / rn_HQhkn6sZhxfKfbj3 'Pressure in Liquids'; 26 lessons / 234 checks = 130 MCQ + 52 recall + 26 explain-why + 26 application) with the 126 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 74 notes / 153 lessons / 1377 checks, manifest v27. Declared hub landing = 22/22 written + 126/126 identical-exists + the runner-owned guided-import.json index re-issued with all 74 rows; zero chemistry bytes touched. Operator ignition trace 1a1a2ee639052b71 ('Wave-8 proceed'), execution trace 1a1a2ee639052b71.",
    promo: {
      // promotion commit of record = the resources PR #301 amendment merge-of-record (chain: PR #300 merge 6dc1a022 [commit A c40b8b28 +
      // commit C 956cab0] + PR #301 amendment a8df6ea7: worked-example census 4/7 -> 8/3 value-derived, manifest counts already correct — the hub-runner fail-closed disclosure class; the merge commit message carries the execution trace verbatim;
      // merge parents 6dc1a022e82f1b4df447e436de4d30019fb50964 = main at merge (the #300 wave-8 merge; the wave-open
      // base 68175c8d held until the wave-8 PRs), a8df6ea77834e06c6c8861454fe8e277f4fb1a63 = the branch head)
      commit: "135269ca56a81d64b5436e2abbbf06e162fea382",
      tree: "f94e1d2f42e1e368e0622bc984b0d2e510aaf82c",
      parent: "6dc1a022e82f1b4df447e436de4d30019fb50964",
      trace: "1a1a2ee639052b71",
    },
    integration_branch: null, // ancestry of record — resources PRs #300 + #301 merged before this hub run
    artifact_pin: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf", // wave-8 commit A — the source-0.6 generation pin of record for the 11 wave-8 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin (commit A 0cea83a7), the eight wave-4 notes keep their v23 source pin
      // (commit A 275f3b53), the nine wave-5 notes keep their v24 source pin (commit A
      // 502107a3), the thirteen wave-6 notes keep their v25 source pin (commit A dad406f1),
      // the ten wave-7 notes keep their v26 source pin (commit A 8f834fff)
      // — re-pinning them to the wave-8 commit would falsify their provenance
rn_25TjVtFjyh6Hmr8X: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_35snKWs7CjH7vshw: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_6wZc5RHQn4qftvc8: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_7Mn6fNZ3mz6pYFkg: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_8K4rhNpfVqrR8pHF: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_FfvmFrDdhSsMk9rm: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_GVDsPK5gmYw5wqvG: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_HKZzkTMztGJvqXCd: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_HhjktGSR32fxhHPW: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_J6rwHvcb9zhBpJCM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_MfKYy7mHFkx7zF9x: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_N74nsXGBw66yzqSf: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_NgxJhPpm5Zs7kFSz: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_NhRw6hdrVD4vmNJw: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_P8xWkdTw6SrvWYJx: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_PZZFkywYbmP9bwyh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
rn_SCPfx5yXVvZQSpgw: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_TPSJT83Gh8nMCcVV: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_W3QnDKVK9mMQ3Mhg: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_ctTgFb5NSQTSQVSP: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_dx62W8M2b3RpDWjM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_g66ndvxcyxsTpKPn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_hkV9ncw6zTQqrbN5: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_kTvJN82ZMcTrCypr: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxdTzqwVgkFBYVC3: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxw7Ms4Pr7dQJykY: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_mf22KJj8JXw3DRHn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_mr7Dpsm3T3mCqmns: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_qG9dxcQrRJJVDQf7: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_vctGRbxP4NVz34JT: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_ws8NtMW3QwCs73Gh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_z4nNPFw97V9fDkyS: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      // wave-8 first issues: the eleven W8 notes carry the wave-8 commit-A pin of record
      rn_r6HzX8DgQ84bGBMP: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_5VwtXpGcdNVHV2tm: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_vR82ncPDnnyGQ94P: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_p3SDZQRDzPCYhztZ: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_bktjjV5hs9qSQQDS: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_sb9rpDPgVq9JChng: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_xdVXyYb6CH5MyXws: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_9SWwrq7BZFhXQbsT: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_97j6FkgNn87V4vGC: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_Rc5mD3yzSVWknJzx: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_HQhkn6sZhxfKfbj3: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 238 cumulative figures (202 prior + 36 wave-8; 225 module-mapped + 13 note-level)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave8-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave8-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave8-survivors/hub-import-manifest-v27.json",
      int3: "/home/z/my-project/scripts/physics-wave8-survivors/INT-3-transform-record-physics-wave8.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261104-physics-wave8-v27.json",
    identity: {
      notes: 74,
      lessons: 153,
      checks: 1377,
      keyPoints: 736,
      distractors: 2295,
      glossaryTerms: 316,
      figures: 238,
      figures_module_mapped: 225,
      figures_note_level: 13,
      workedExamples_populated: 36,
      workedExamples_null: 38,
      authored_chars_conserved: 863014,
    },
    artifact_count: 148,
    note_count: 74,
    wave_count: 9,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v27 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },

  "physics-wave9-v28": {
    manifest: "hub-import-manifest-v28.json",
    manifest_version: 28,
    // NEW-SUBJECT wave-9 (resources PR #302 merge 09d94aea; runbook §1 + B6
    // continue-global at v28 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern, the physics v18..v27 pattern). W9 of the frozen B4 partition: the
    // 5-2 changes-of-state + 5-3 ideal-gases subtopics, 11 notes (register rows 75-85 1-based; the
    // PR title cites 74-84 0-based — same eleven rows, indexing disclosed). The
    // INT-3 carries ALL 85 pack rows (the v19 index-regression lesson of record), so the
    // runner-owned guided-import.json re-issue keeps the whole flow. The 148 prior-pack
    // artifacts are re-pinned byte-identical (the 74 note provenance pins carried forward
    // verbatim); the 22 wave-9 artifacts are FIRST issues @ the commit-A pin 8788fc85a2c111be22458fcefa3dac247e0d1f46.
    // ZERO chemistry bytes touched, ZERO authored prior-pack bytes changed. Race posture:
    // resources main held at the wave-open base 135269ca until the wave-9 PR; the
    // merge-of-record parents are 135269ca56a81d64b5436e2abbbf06e162fea382 (main at merge, the wave-open
    // base) + 33577291c2014870d27442a00995321e3bb7a088 (branch head), mergeable_state=unstable
    // (the pre-existing 'sync' check class, disclosed) at merge; hub main re-checked at this patch + at push —
    // main moved fe18850e -> f4671aa1 mid-wave via PR #709 (the maths KG lane; zero overlap with the
    // runner or igcse-physics paths), and this branch was cut at f4671aa1 before any hub edit.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 85, "sme-question-package": 85 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-9 chain — import the igcse-physics-19 wave-9 tranche of record (11 notes: rn_7kByTFpXspTbVrWf 'Solids, Liquids & Gases' / rn_tq52Kk7NNvjdsnPx 'Changes of State' / rn_F4DQN5PJR8qD7dbw 'Core Practical: Investigating Changes of State' / rn_H8r8FssR6Q3Ks7pc 'Specific Heat Capacity' / rn_KQ2Z3k364fVw9Gkq 'Core Practical: Investigating Specific Heat Capacity' / rn_6Pp9dDJX4bzTJvHh 'Kinetic Theory' / rn_ppyHPvm5ynFYPsg8 'Absolute Zero' / rn_tnYrJzct8r6GSYfy 'Temperature' / rn_TbkRRTNgrJZqfkhV 'The Gas Laws' / rn_VrW4vQKk2VCQ2sQd 'The Pressure Law' / rn_p8XznQx2MXjbvz38 \"Boyle's Law\"; 24 lessons / 216 checks = 120 MCQ + 48 recall + 24 explain-why + 24 application) with the 148 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 85 notes / 177 lessons / 1593 checks, manifest v28. Declared hub landing = 22/22 written + 148/148 identical-exists + the runner-owned guided-import.json index re-issued with all 85 rows; zero chemistry bytes touched. Operator ignition trace 1a1a418931c2fae5 ('Proceed with Wave-9'), execution trace 1a1a418931c2fae5.",
    promo: {
      // promotion commit of record = the resources PR #302 merge-of-record (chain: commit A 8788fc85 [11 authored
      // source-0.6 notes + tooling/physics-wave9-pipeline.js, the wave-8-derived pipeline] + commit C 33577291
      // [11 hub-import-1.5 + 11 question-packages-1.2 first issues + hub-import-manifest-v28.json + INT-3 wave-9
      // + PROMOTION receipt]; the pipeline of record ran 2938/2938 gates GREEN at commit A;
      // merge parents 135269ca56a81d64b5436e2abbbf06e162fea382 = main at merge (the wave-open base held
      // until the wave-9 PR), 33577291c2014870d27442a00995321e3bb7a088 = the branch head)
      commit: "09d94aea85da021cc2f75de83e25a3d8bed094cd",
      tree: "ece20ce997e9d88fcab1012b8f0577756bedde4b",
      parent: "135269ca56a81d64b5436e2abbbf06e162fea382",
      trace: "1a1a418931c2fae5",
    },
    integration_branch: null, // ancestry of record — resources PR #302 merged before this hub run
    artifact_pin: "8788fc85a2c111be22458fcefa3dac247e0d1f46", // wave-9 commit A — the source-0.6 generation pin of record for the 11 wave-9 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin (commit A 0cea83a7), the eight wave-4 notes keep their v23 source pin
      // (commit A 275f3b53), the nine wave-5 notes keep their v24 source pin (commit A
      // 502107a3), the thirteen wave-6 notes keep their v25 source pin (commit A dad406f1),
      // the ten wave-7 notes keep their v26 source pin (commit A 8f834fff), the eleven
      // wave-8 notes keep their v27 source pin (commit A c40b8b28)
      // — re-pinning them to the wave-9 commit would falsify their provenance
rn_25TjVtFjyh6Hmr8X: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_35snKWs7CjH7vshw: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_6wZc5RHQn4qftvc8: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_7Mn6fNZ3mz6pYFkg: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_8K4rhNpfVqrR8pHF: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_FfvmFrDdhSsMk9rm: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_GVDsPK5gmYw5wqvG: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_HKZzkTMztGJvqXCd: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_HhjktGSR32fxhHPW: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_J6rwHvcb9zhBpJCM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_MfKYy7mHFkx7zF9x: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_N74nsXGBw66yzqSf: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_NgxJhPpm5Zs7kFSz: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_NhRw6hdrVD4vmNJw: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_P8xWkdTw6SrvWYJx: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_PZZFkywYbmP9bwyh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
rn_SCPfx5yXVvZQSpgw: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_TPSJT83Gh8nMCcVV: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_W3QnDKVK9mMQ3Mhg: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_ctTgFb5NSQTSQVSP: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_dx62W8M2b3RpDWjM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_g66ndvxcyxsTpKPn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_hkV9ncw6zTQqrbN5: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_kTvJN82ZMcTrCypr: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxdTzqwVgkFBYVC3: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxw7Ms4Pr7dQJykY: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_mf22KJj8JXw3DRHn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_mr7Dpsm3T3mCqmns: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_qG9dxcQrRJJVDQf7: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_vctGRbxP4NVz34JT: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_ws8NtMW3QwCs73Gh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_z4nNPFw97V9fDkyS: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_r6HzX8DgQ84bGBMP: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_5VwtXpGcdNVHV2tm: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_vR82ncPDnnyGQ94P: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_p3SDZQRDzPCYhztZ: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_bktjjV5hs9qSQQDS: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_sb9rpDPgVq9JChng: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_xdVXyYb6CH5MyXws: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_9SWwrq7BZFhXQbsT: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_97j6FkgNn87V4vGC: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_Rc5mD3yzSVWknJzx: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_HQhkn6sZhxfKfbj3: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      // wave-9 first issues: the eleven W9 notes carry the wave-9 commit-A pin of record
      rn_7kByTFpXspTbVrWf: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_tq52Kk7NNvjdsnPx: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_F4DQN5PJR8qD7dbw: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_H8r8FssR6Q3Ks7pc: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_KQ2Z3k364fVw9Gkq: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_6Pp9dDJX4bzTJvHh: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_ppyHPvm5ynFYPsg8: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_tnYrJzct8r6GSYfy: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_TbkRRTNgrJZqfkhV: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_VrW4vQKk2VCQ2sQd: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_p8XznQx2MXjbvz38: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 261 cumulative figures (238 prior + 23 wave-9; 248 module-mapped + 13 note-level)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave9-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave9-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave9-survivors/hub-import-manifest-v28.json",
      int3: "/home/z/my-project/scripts/physics-wave9-survivors/INT-3-transform-record-physics-wave9.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261104-physics-wave9-v28.json",
    identity: {
      notes: 85,
      lessons: 177,
      checks: 1593,
      keyPoints: 850,
      distractors: 2655,
      glossaryTerms: 352,
      figures: 261,
      figures_module_mapped: 248,
      figures_note_level: 13,
      workedExamples_populated: 42,
      workedExamples_null: 43,
      authored_chars_conserved: 1014533,
    },
    artifact_count: 170,
    note_count: 85,
    wave_count: 10,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v28 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },

  "physics-wave10-v29": {
    manifest: "hub-import-manifest-v29.json",
    manifest_version: 29,
    // NEW-SUBJECT wave-10 (resources PR #303 merge b3caaaa9; runbook §1 + B6
    // continue-global at v29 — CUMULATIVE over the igcse-physics-19 pack, the chemistry
    // v8..v17 pattern, the physics v18..v28 pattern). W10 of the frozen B4 partition: the
    // 6-1 magnetism-and-electromagnetism + 6-2 electromagnetic-induction subtopics, 14 notes
    // (register rows 85-98 0-based; notes 86-99 1-based — same fourteen rows, indexing disclosed). The
    // INT-3 carries ALL 99 pack rows (the v19 index-regression lesson of record), so the
    // runner-owned guided-import.json re-issue keeps the whole flow. The 170 prior-pack
    // artifacts are re-pinned byte-identical (the 85 note provenance pins carried forward
    // verbatim); the 28 wave-10 artifacts are FIRST issues @ the commit-A pin 6312d659ec0db635b658e43ed74f1960e547eeb4.
    // ZERO chemistry bytes touched, ZERO authored prior-pack bytes changed. Race posture:
    // resources main held at the wave-open base 09d94aea until the wave-10 PR; the
    // merge-of-record parents are 09d94aea85da021cc2f75de83e25a3d8bed094cd (main at merge, the wave-open
    // base) + dccb05e8bc1701c54c167b072eb2da60eeb8fe0d (branch head), mergeable_state=unstable
    // (the pre-existing 'sync' check class, the W8/W9 disclosed precedent) at merge; hub main re-checked at this patch + at push —
    // main moved 3e129c6a -> 20fc832c mid-wave via PRs #716/#717 + direct lanes (the books/KG/marking lanes;
    // zero overlap with the runner or igcse-physics paths, verified by diff), and this branch was cut at
    // 20fc832c before any hub edit.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 99, "sme-question-package": 99 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-10 chain — import the igcse-physics-19 wave-10 tranche of record (14 notes: rn_sqCx39VrBpV7b3xJ 'Magnetism' / rn_4cM2y5tCVYWZ9VMJ 'Magnetic Force on a Charge' / rn_ktPSHfBc5pVkTTj4 'Magnetic Fields' / rn_xKZn9BFkpxpy6pBG 'Permanent & Induced Magnets' / rn_y9WPd7HxNXd6W7wx 'Core Practical: Investigating Magnetic Fields' / rn_vpyY8DrdsZGwBjBX 'Electromagnetism' / rn_tmY2Kb5JP5h5Vjcf 'The Motor Effect' / rn_g6D8Vm7wK3vwHhTG \"Fleming's Left-Hand Rule\" / rn_QFkHfwY9Brn5bhq8 'Electromagnets' / rn_djn7QGwpMBj2xb2q 'Magnetic Field Patterns' / rn_8859pDM2R7Y4qVKc 'Electromagnetic Induction' / rn_dRYCKprDDBys3j4W 'Generators & Dynamos' / rn_jzHmr535CQnZvdWC 'Transformers' / rn_hYbhpMKCjdqM8zQF 'Transformer Equations'; 31 lessons / 279 checks = 155 MCQ + 62 recall + 31 explain-why + 31 application) with the 170 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 99 notes / 208 lessons / 1872 checks, manifest v29. Declared hub landing = 28/28 written + 170/170 identical-exists + the runner-owned guided-import.json index re-issued with all 99 rows; zero chemistry bytes touched. Operator ignition trace 1a1a4cdfef99f6c9 ('Wave-10 proceed'), execution trace 1a1a4cdfef99f6c9.",
    promo: {
      // promotion commit of record = the resources PR #303 merge-of-record (chain: commit A 6312d659 [14 authored
      // source-0.6 notes + tooling/physics-wave10-pipeline.js, the wave-9-derived pipeline] + commit C dccb05e8
      // [14 hub-import-1.5 + 14 question-packages-1.2 first issues + hub-import-manifest-v29.json + INT-3 wave-10
      // + PROMOTION receipt]; the pipeline of record ran 3880/3880 gates GREEN at commit A;
      // merge parents 09d94aea85da021cc2f75de83e25a3d8bed094cd = main at merge (the wave-open base held
      // until the wave-10 PR), dccb05e8bc1701c54c167b072eb2da60eeb8fe0d = the branch head)
      commit: "b3caaaa90c5e62b54caf82eda733dd83d2603ee6",
      tree: "c17773eca7e63797c605407b27479c6b938d297a",
      parent: "09d94aea85da021cc2f75de83e25a3d8bed094cd",
      trace: "1a1a4cdfef99f6c9",
    },
    integration_branch: null, // ancestry of record — resources PR #303 merged before this hub run
    artifact_pin: "6312d659ec0db635b658e43ed74f1960e547eeb4", // wave-10 commit A — the source-0.6 generation pin of record for the 14 wave-10 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin (commit A 0cea83a7), the eight wave-4 notes keep their v23 source pin
      // (commit A 275f3b53), the nine wave-5 notes keep their v24 source pin (commit A
      // 502107a3), the thirteen wave-6 notes keep their v25 source pin (commit A dad406f1),
      // the ten wave-7 notes keep their v26 source pin (commit A 8f834fff), the eleven
      // wave-8 notes keep their v27 source pin (commit A c40b8b28), the eleven wave-9 notes
      // keep their v28 source pin (commit A 8788fc85)
      // — re-pinning them to the wave-10 commit would falsify their provenance
rn_25TjVtFjyh6Hmr8X: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_35snKWs7CjH7vshw: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_6wZc5RHQn4qftvc8: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_7Mn6fNZ3mz6pYFkg: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_8K4rhNpfVqrR8pHF: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_FfvmFrDdhSsMk9rm: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_GVDsPK5gmYw5wqvG: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_HKZzkTMztGJvqXCd: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_HhjktGSR32fxhHPW: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_J6rwHvcb9zhBpJCM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_MfKYy7mHFkx7zF9x: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_N74nsXGBw66yzqSf: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_NgxJhPpm5Zs7kFSz: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_NhRw6hdrVD4vmNJw: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_P8xWkdTw6SrvWYJx: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_PZZFkywYbmP9bwyh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
rn_SCPfx5yXVvZQSpgw: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_TPSJT83Gh8nMCcVV: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_W3QnDKVK9mMQ3Mhg: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_ctTgFb5NSQTSQVSP: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_dx62W8M2b3RpDWjM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_g66ndvxcyxsTpKPn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_hkV9ncw6zTQqrbN5: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_kTvJN82ZMcTrCypr: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxdTzqwVgkFBYVC3: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxw7Ms4Pr7dQJykY: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_mf22KJj8JXw3DRHn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_mr7Dpsm3T3mCqmns: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_qG9dxcQrRJJVDQf7: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_vctGRbxP4NVz34JT: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_ws8NtMW3QwCs73Gh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_z4nNPFw97V9fDkyS: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_r6HzX8DgQ84bGBMP: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_5VwtXpGcdNVHV2tm: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_vR82ncPDnnyGQ94P: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_p3SDZQRDzPCYhztZ: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_bktjjV5hs9qSQQDS: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_sb9rpDPgVq9JChng: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_xdVXyYb6CH5MyXws: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_9SWwrq7BZFhXQbsT: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_97j6FkgNn87V4vGC: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_Rc5mD3yzSVWknJzx: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_HQhkn6sZhxfKfbj3: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_7kByTFpXspTbVrWf: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_tq52Kk7NNvjdsnPx: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_F4DQN5PJR8qD7dbw: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_H8r8FssR6Q3Ks7pc: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_KQ2Z3k364fVw9Gkq: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_6Pp9dDJX4bzTJvHh: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_ppyHPvm5ynFYPsg8: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_tnYrJzct8r6GSYfy: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_TbkRRTNgrJZqfkhV: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_VrW4vQKk2VCQ2sQd: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_p8XznQx2MXjbvz38: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      // wave-10 first issues: the fourteen W10 notes carry the wave-10 commit-A pin of record
      rn_sqCx39VrBpV7b3xJ: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_4cM2y5tCVYWZ9VMJ: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_ktPSHfBc5pVkTTj4: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_xKZn9BFkpxpy6pBG: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_y9WPd7HxNXd6W7wx: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_vpyY8DrdsZGwBjBX: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_tmY2Kb5JP5h5Vjcf: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_g6D8Vm7wK3vwHhTG: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_QFkHfwY9Brn5bhq8: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_djn7QGwpMBj2xb2q: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_8859pDM2R7Y4qVKc: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_dRYCKprDDBys3j4W: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_jzHmr535CQnZvdWC: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_hYbhpMKCjdqM8zQF: "6312d659ec0db635b658e43ed74f1960e547eeb4",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 310 cumulative figures (261 prior + 49 wave-10; 297 module-mapped + 13 note-level)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave10-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave10-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave10-survivors/hub-import-manifest-v29.json",
      int3: "/home/z/my-project/scripts/physics-wave10-survivors/INT-3-transform-record-physics-wave10.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261104-physics-wave10-v29.json",
    identity: {
      notes: 99,
      lessons: 208,
      checks: 1872,
      keyPoints: 1005,
      distractors: 3120,
      glossaryTerms: 395,
      figures: 310,
      figures_module_mapped: 297,
      figures_note_level: 13,
      workedExamples_populated: 46,
      workedExamples_null: 53,
      authored_chars_conserved: 1198079,
    },
    artifact_count: 198,
    note_count: 99,
    wave_count: 11,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v29 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave11-v30": {
    manifest: "hub-import-manifest-v30.json",
    manifest_version: 30,
    // NEW-SUBJECT wave-11 (resources landed DIRECT to main as linear commits 231141d3 + 5b254d16 —
    // no PR merge commit; the promotion commit of record is commit C 5b254d16 whose parent IS commit A;
    // runbook §1 + B6 continue-global at v30 — CUMULATIVE over the igcse-physics-19 pack, the
    // chemistry v8..v17 pattern, the physics v18..v29 pattern). W11 of the frozen B4 partition: the
    // 7-1 properties-of-radiation + 7-2 radioactivity-uses-and-dangers subtopics, 11 notes (register
    // rows 99-109 0-based). The INT-3 carries ALL 110 pack rows, so the runner-owned
    // guided-import.json re-issue keeps the whole flow. The 198 prior-pack artifacts are re-pinned
    // byte-identical (the 99 note provenance pins carried forward verbatim); the 22 wave-11 artifacts
    // are FIRST issues @ the commit-A pin 231141d39952. ZERO chemistry
    // bytes touched, ZERO authored prior-pack bytes changed. Race posture: resources main held at
    // the wave-open base d5215f14 at open; the wave-11 commits pushed linearly to main
    // (d5215f14..5b254d16); hub main re-checked at this patch + at push.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 110, "sme-question-package": 110 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-11 chain — import the igcse-physics-19 wave-11 tranche of record (11 notes: rn_Bq7qqkK9XXXqnPKZ 'Atomic Structure' / rn_SzSKSd7mN4zxw9yd 'Isotopes' / rn_sMDdXt3jtZzq5k7b 'Types of Radiation' / rn_Hm9hzsXmd3k7p72w 'Core Practical: Investigating Radiation' / rn_4pYc25zm7r569G3H 'Decay Equations' / rn_xtDjSxws2YwbcXng 'Detecting Radiation' / rn_y8W2TJWjqNdWsDRK 'Activity & Decay' / rn_P9fVPZXjF5PsbcfR 'Half-Life' / rn_nMtV46phMjTP6W3s 'Uses of Radioactivity' / rn_t5JpRMQTMvwVBgrK 'Contamination & Irradiation' / rn_S9XBhFdwtjPR4ZJd 'Dangers of Radiation'; 26 lessons / 234 checks = 130 MCQ + 52 recall + 26 explain-why + 26 application) with the 198 prior-pack artifacts re-pinned byte-identical — CUMULATIVE pack 110 notes / 234 lessons / 2106 checks, manifest v30. Declared hub landing = 22/22 written + 198/198 identical-exists + the runner-owned guided-import.json index re-issued with all 110 rows; zero chemistry bytes touched. Operator directive trace 1a1c066ca2999201 ('proceed according to the Wave plan for Reasoning subjects (Physics/Chemistry, etc.)'), execution trace 1a1c066ca2999201.",
    promo: {
      // promotion commit of record = the wave-11 commit C (linear push, no merge commit):
      // chain commit A 231141d3 [11 authored source-0.6 notes + tooling/physics-wave11-pipeline.js,
      // the wave-10-derived pipeline] + commit C 5b254d16 [11 hub-import-1.5 + 11 question-packages-1.2
      // first issues + hub-import-manifest-v30.json + INT-3 wave-11 + PROMOTION receipt]; the pipeline
      // of record ran 3251/3251 gates GREEN at commit A; commit C parent = commit A (linear main)
      commit: "5b254d165d3a10c2e0b434c4242038b34584bf5b",
      tree: "0c78551b62be52e55690c7460f359ea5178db9fe",
      parent: "231141d399520f94577de83ea58d23d978972666",
      trace: "1a1c066ca2999201",
    },
    integration_branch: null, // ancestry of record — the wave-11 commits are already on resources main
    artifact_pin: "231141d399520f94577de83ea58d23d978972666", // wave-11 commit A — the source-0.6 generation pin of record for the 11 wave-11 notes
    artifact_pins_by_note: {

      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin (commit A 0cea83a7), the eight wave-4 notes keep their v23 source pin
      // (commit A 275f3b53), the nine wave-5 notes keep their v24 source pin (commit A
      // 502107a3), the thirteen wave-6 notes keep their v25 source pin (commit A dad406f1),
      // the ten wave-7 notes keep their v26 source pin (commit A 8f834fff), the eleven
      // wave-8 notes keep their v27 source pin (commit A c40b8b28), the eleven wave-9 notes
      // keep their v28 source pin (commit A 8788fc85)
      // — re-pinning them to the wave-10 commit would falsify their provenance
rn_25TjVtFjyh6Hmr8X: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_35snKWs7CjH7vshw: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_6wZc5RHQn4qftvc8: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_7Mn6fNZ3mz6pYFkg: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_8K4rhNpfVqrR8pHF: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_FfvmFrDdhSsMk9rm: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_GVDsPK5gmYw5wqvG: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_HKZzkTMztGJvqXCd: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_HhjktGSR32fxhHPW: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_J6rwHvcb9zhBpJCM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_MfKYy7mHFkx7zF9x: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_N74nsXGBw66yzqSf: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_NgxJhPpm5Zs7kFSz: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_NhRw6hdrVD4vmNJw: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_P8xWkdTw6SrvWYJx: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_PZZFkywYbmP9bwyh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
rn_SCPfx5yXVvZQSpgw: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_TPSJT83Gh8nMCcVV: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_W3QnDKVK9mMQ3Mhg: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_ctTgFb5NSQTSQVSP: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_dx62W8M2b3RpDWjM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_g66ndvxcyxsTpKPn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_hkV9ncw6zTQqrbN5: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_kTvJN82ZMcTrCypr: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxdTzqwVgkFBYVC3: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxw7Ms4Pr7dQJykY: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_mf22KJj8JXw3DRHn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_mr7Dpsm3T3mCqmns: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_qG9dxcQrRJJVDQf7: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_vctGRbxP4NVz34JT: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_ws8NtMW3QwCs73Gh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_z4nNPFw97V9fDkyS: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_r6HzX8DgQ84bGBMP: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_5VwtXpGcdNVHV2tm: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_vR82ncPDnnyGQ94P: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_p3SDZQRDzPCYhztZ: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_bktjjV5hs9qSQQDS: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_sb9rpDPgVq9JChng: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_xdVXyYb6CH5MyXws: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_9SWwrq7BZFhXQbsT: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_97j6FkgNn87V4vGC: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_Rc5mD3yzSVWknJzx: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_HQhkn6sZhxfKfbj3: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_7kByTFpXspTbVrWf: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_tq52Kk7NNvjdsnPx: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_F4DQN5PJR8qD7dbw: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_H8r8FssR6Q3Ks7pc: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_KQ2Z3k364fVw9Gkq: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_6Pp9dDJX4bzTJvHh: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_ppyHPvm5ynFYPsg8: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_tnYrJzct8r6GSYfy: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_TbkRRTNgrJZqfkhV: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_VrW4vQKk2VCQ2sQd: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_p8XznQx2MXjbvz38: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      // wave-10 first issues: the fourteen W10 notes carry the wave-10 commit-A pin of record
      rn_sqCx39VrBpV7b3xJ: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_4cM2y5tCVYWZ9VMJ: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_ktPSHfBc5pVkTTj4: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_xKZn9BFkpxpy6pBG: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_y9WPd7HxNXd6W7wx: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_vpyY8DrdsZGwBjBX: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_tmY2Kb5JP5h5Vjcf: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_g6D8Vm7wK3vwHhTG: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_QFkHfwY9Brn5bhq8: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_djn7QGwpMBj2xb2q: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_8859pDM2R7Y4qVKc: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_dRYCKprDDBys3j4W: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_jzHmr535CQnZvdWC: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_hYbhpMKCjdqM8zQF: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      // wave-11 first issues: the eleven W11 notes carry the wave-11 commit-A pin of record
      rn_Bq7qqkK9XXXqnPKZ: "231141d399520f94577de83ea58d23d978972666",
      rn_SzSKSd7mN4zxw9yd: "231141d399520f94577de83ea58d23d978972666",
      rn_sMDdXt3jtZzq5k7b: "231141d399520f94577de83ea58d23d978972666",
      rn_Hm9hzsXmd3k7p72w: "231141d399520f94577de83ea58d23d978972666",
      rn_4pYc25zm7r569G3H: "231141d399520f94577de83ea58d23d978972666",
      rn_xtDjSxws2YwbcXng: "231141d399520f94577de83ea58d23d978972666",
      rn_y8W2TJWjqNdWsDRK: "231141d399520f94577de83ea58d23d978972666",
      rn_P9fVPZXjF5PsbcfR: "231141d399520f94577de83ea58d23d978972666",
      rn_nMtV46phMjTP6W3s: "231141d399520f94577de83ea58d23d978972666",
      rn_t5JpRMQTMvwVBgrK: "231141d399520f94577de83ea58d23d978972666",
      rn_S9XBhFdwtjPR4ZJd: "231141d399520f94577de83ea58d23d978972666",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 344 cumulative figures (310 prior + 34 wave-11; 331 module-mapped + 13 note-level)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave11-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave11-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave11-survivors/hub-import-manifest-v30.json",
      int3: "/home/z/my-project/scripts/physics-wave11-survivors/INT-3-transform-record-physics-wave11.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261109-physics-wave11-v30.json",
    identity: {notes: 110,  lessons: 234,  checks: 2106,  keyPoints: 1131,  distractors: 3510,  glossaryTerms: 437,  figures: 344,  figures_module_mapped: 331,  figures_note_level: 13,  workedExamples_populated: 53,  workedExamples_null: 57,  authored_chars_conserved: 1334073},
    artifact_count: 220,
    note_count: 110,
    wave_count: 12,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
    relFor(a) { return a.path; }, // v30 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "physics-wave12-v31": {
    manifest: "hub-import-manifest-v31.json",
    manifest_version: 31,
    // NEW-SUBJECT wave-12-final-remainder (resources landed DIRECT to main as linear commits cc306b39 + 49db4a28 —
    // no PR merge commit; the promotion commit of record is commit C 49db4a28 whose parent IS commit A;
    // runbook §1 + B6 continue-global at v31 — CUMULATIVE over the igcse-physics-19 pack, the
    // chemistry v1..v17 pattern, the physics v18..v30 pattern). W12 of the frozen B4 partition: the
    // 7-3 fission-and-fusion + 8-1 motion-in-the-universe / 8-2 stellar-evolution / 8-3 cosmology
    // subtopics, 17 notes (register rows 110-126 0-based) — the B4 partition is fully discharged. The
    // INT-3 carries ALL 127 pack rows, so the runner-owned guided-import.json re-issue keeps the whole
    // flow. The 220 prior-pack artifacts are re-pinned byte-identical (the 110 note provenance pins
    // carried forward verbatim); the 34 wave-12 artifacts are FIRST issues @ the commit-A pin cc306b39.
    // ZERO chemistry bytes touched, ZERO authored prior-pack bytes changed. Race posture: resources main
    // held at the wave-open base 8b6d4761 at open; the wave-12 commits pushed linearly to main
    // (8b6d4761..49db4a28); hub main re-checked at this patch + at push.
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 127, "sme-question-package": 127 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the new-subject wave-12 chain \u2014 import the igcse-physics-19 wave-12 tranche of record (17 notes: rn_nm2zgPN9f3S5WnB5 'Nuclear Energy' / rn_CPTftXDkhPysSmWM 'Nuclear Fission' / rn_tgtnxj2vfCYQqbQy 'Nuclear Reactors' / rn_gPNH4hG4sPVYXrDk 'Nuclear Fusion' / rn_4TGW9N7YpJ6fqy5W 'The Conditions for Fusion' / rn_BRnQ2m5bQj36nK3T 'Objects in Space' / rn_fw6NFrfWcsgZpNpW 'Gravitational Field Strength' / rn_DPzwCBzdqcWJHpyQ 'Orbital Motion' / rn_vVJjCmGbcDY2Ck9G 'Orbital Period' / rn_brvXTR6qywMXZxJR 'Classification of Stars' / rn_nKkQDZXgBW9W8DwG 'The Life Cycle of Solar Mass Stars' / rn_2cSGKYqsSGzSm5r7 'The Life Cycle of Larger Stars' / rn_CkXqQm5SjVpzmjSM 'The Brightness of Stars' / rn_sCvWwMvSCq7vf7cR 'Hertzsprung-Russell Diagrams' / rn_QbhsdjdNpgkfQxS6 'The Big Bang Theory' / rn_X6gTfQ5T8ytPfDgR 'Doppler Shift' / rn_NNfV9RDRtDq4fKCm 'Galactic Red-shift'; 37 lessons / 333 checks = 185 MCQ + 74 recall + 37 explain-why + 37 application; 41 figures) with the 220 prior-pack artifacts re-pinned byte-identical \u2014 CUMULATIVE pack 127 notes / 271 lessons / 2439 checks, manifest v31, the NS-4PH1 register completes 127/127 (B4 partition fully discharged: W12-final-remainder takes the last 17 notes per runbook \u00a70 B4). Declared hub landing = 34/34 written + 220/220 identical-exists + the runner-owned guided-import.json index re-issued with all 127 rows; zero chemistry bytes touched. Operator directive trace 1a1c35292ac65771 (W12-final-remainder), execution trace 1a1c35292ac65771.",
    promo: {
      // promotion commit of record = the wave-12 commit C (linear push, no merge commit):
      // chain commit A cc306b39 [17 authored source-0.6 notes + tooling/physics-wave12-pipeline.js,
      // the wave-11-derived pipeline] + commit C 49db4a28 [17 hub-import-1.5 + 17 question-packages-1.2
      // first issues + hub-import-manifest-v31.json + INT-3 wave-12 + PROMOTION receipt]; the pipeline
      // of record ran 4548/4548 gates GREEN at commit A; commit C parent = commit A (linear main)
      commit: "49db4a284873a9f344814dad00788807d457b6b6",
      tree: "ccbfe9df4d9baf7f681f67e3c2abd65c9e34b7fb",
      parent: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      trace: "1a1c35292ac65771",
    },
    integration_branch: null, // ancestry of record — the wave-12 commits are already on resources main
    artifact_pin: "cc306b3975b614565c1a0f18cb3bd1ca9682142d", // wave-12 commit A — the source-0.6 generation pin of record for the 17 wave-12 notes
    artifact_pins_by_note: {

      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v18 source pin, the six wave-1 notes keep their v19 source pin, the nine
      // wave-2 notes keep their v21 source pin, the seven wave-3 notes keep their v22
      // source pin (commit A 0cea83a7), the eight wave-4 notes keep their v23 source pin
      // (commit A 275f3b53), the nine wave-5 notes keep their v24 source pin (commit A
      // 502107a3), the thirteen wave-6 notes keep their v25 source pin (commit A dad406f1),
      // the ten wave-7 notes keep their v26 source pin (commit A 8f834fff), the eleven
      // wave-8 notes keep their v27 source pin (commit A c40b8b28), the eleven wave-9 notes
      // keep their v28 source pin (commit A 8788fc85)
      // — re-pinning them to the wave-10 commit would falsify their provenance
rn_25TjVtFjyh6Hmr8X: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_2R3NrjGfJJY29Hzv: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_35snKWs7CjH7vshw: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_4zdmGRWTg5ksK44N: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_5hfYYFrc2XjMJCrq: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_64pQyK4tm9P9rdKN: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_6wZc5RHQn4qftvc8: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_7Mn6fNZ3mz6pYFkg: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_8K4rhNpfVqrR8pHF: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_8wqvPtsCCh3gdJN5: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_BFQBSmVz2xFZVsB6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_BcxDP3RzXk3k7rwf: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_CpJZQWzbvMcM8fw3: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_FfvmFrDdhSsMk9rm: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_GVDsPK5gmYw5wqvG: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_GxNWbSMqkTN4zgZB: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_HKZzkTMztGJvqXCd: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_HhjktGSR32fxhHPW: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_J6rwHvcb9zhBpJCM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_K3p2R3ykwwvHV9dp: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_MfKYy7mHFkx7zF9x: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_Mrfn29ZgQMq8th5P: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_N74nsXGBw66yzqSf: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_NZ5D2Mx9SXQY98wy: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_NfCjFmPfmMQ8pQSw: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_NgxJhPpm5Zs7kFSz: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_NhRw6hdrVD4vmNJw: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_P8xWkdTw6SrvWYJx: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_PZZFkywYbmP9bwyh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_PyxMmTd6S9pMDTt6: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_RQK2MW3zRPNNzwtc: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_RpyMnS5nqWSRWXXG: "7d493985c7729f30c2186e7e61a713ceacc96517",
rn_SCPfx5yXVvZQSpgw: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_TPDdhwDYsrWgQB7R: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_TPSJT83Gh8nMCcVV: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_W3QnDKVK9mMQ3Mhg: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_WzQZfyNNFFFFghbF: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_ZCGJsYwy6S6FbbbW: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_ZgGMNrRGBKvYxxFf: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_ctTgFb5NSQTSQVSP: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_dx62W8M2b3RpDWjM: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_g66ndvxcyxsTpKPn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_gDy2qTkY26r5sMtd: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_gYqbXsJPfrqtg5yQ: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_hkV9ncw6zTQqrbN5: "dad406f1ecd8919cbcddd4c429b20f4f1aadae24",
rn_jzQZQcPRQkJvdYwJ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_k9wr3prcgSBg5vfw: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_kN63sqWsc9QdHSVx: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_kTvJN82ZMcTrCypr: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxdTzqwVgkFBYVC3: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_kxw7Ms4Pr7dQJykY: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_mf22KJj8JXw3DRHn: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_mr7Dpsm3T3mCqmns: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_nC3BswtJzYw8k6nX: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_nyV7C6zmyKXWJjKg: "bfae9977809436fc2e5c20967bf2581f67a52bec",
rn_pfndTqR6DTJGZ8xQ: "aa6485187429e0911b4a47a8a468e256bb41ce32",
rn_pqp4mfpHzGVtrjTT: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
rn_qG9dxcQrRJJVDQf7: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_vctGRbxP4NVz34JT: "8f834fff738f114f05e2078aedf5fdaad53b9ff7",
rn_ws8NtMW3QwCs73Gh: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_ynsstfBQngnx2pgq: "275f3b535d78552d09e07f65fb9347e570eae68d",
rn_z4nNPFw97V9fDkyS: "502107a3fcacad2340d0ac5e66b5ad93ef32800c",
rn_zn4NVCRcTSNv8sRZ: "0cea83a781024eccd40da9bd5025f43b9b1c0c75",
      rn_r6HzX8DgQ84bGBMP: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_5VwtXpGcdNVHV2tm: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_vR82ncPDnnyGQ94P: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_p3SDZQRDzPCYhztZ: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_bktjjV5hs9qSQQDS: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_sb9rpDPgVq9JChng: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_xdVXyYb6CH5MyXws: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_9SWwrq7BZFhXQbsT: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_97j6FkgNn87V4vGC: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_Rc5mD3yzSVWknJzx: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_HQhkn6sZhxfKfbj3: "c40b8b2849356ad2c27c4ef9c9e89d301622dcaf",
      rn_7kByTFpXspTbVrWf: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_tq52Kk7NNvjdsnPx: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_F4DQN5PJR8qD7dbw: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_H8r8FssR6Q3Ks7pc: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_KQ2Z3k364fVw9Gkq: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_6Pp9dDJX4bzTJvHh: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_ppyHPvm5ynFYPsg8: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_tnYrJzct8r6GSYfy: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_TbkRRTNgrJZqfkhV: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_VrW4vQKk2VCQ2sQd: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      rn_p8XznQx2MXjbvz38: "8788fc85a2c111be22458fcefa3dac247e0d1f46",
      // wave-10 first issues: the fourteen W10 notes carry the wave-10 commit-A pin of record
      rn_sqCx39VrBpV7b3xJ: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_4cM2y5tCVYWZ9VMJ: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_ktPSHfBc5pVkTTj4: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_xKZn9BFkpxpy6pBG: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_y9WPd7HxNXd6W7wx: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_vpyY8DrdsZGwBjBX: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_tmY2Kb5JP5h5Vjcf: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_g6D8Vm7wK3vwHhTG: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_QFkHfwY9Brn5bhq8: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_djn7QGwpMBj2xb2q: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_8859pDM2R7Y4qVKc: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_dRYCKprDDBys3j4W: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_jzHmr535CQnZvdWC: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      rn_hYbhpMKCjdqM8zQF: "6312d659ec0db635b658e43ed74f1960e547eeb4",
      // wave-11 first issues: the eleven W11 notes carry the wave-11 commit-A pin of record
      rn_Bq7qqkK9XXXqnPKZ: "231141d399520f94577de83ea58d23d978972666",
      rn_SzSKSd7mN4zxw9yd: "231141d399520f94577de83ea58d23d978972666",
      rn_sMDdXt3jtZzq5k7b: "231141d399520f94577de83ea58d23d978972666",
      rn_Hm9hzsXmd3k7p72w: "231141d399520f94577de83ea58d23d978972666",
      rn_4pYc25zm7r569G3H: "231141d399520f94577de83ea58d23d978972666",
      rn_xtDjSxws2YwbcXng: "231141d399520f94577de83ea58d23d978972666",
      rn_y8W2TJWjqNdWsDRK: "231141d399520f94577de83ea58d23d978972666",
      rn_P9fVPZXjF5PsbcfR: "231141d399520f94577de83ea58d23d978972666",
      rn_nMtV46phMjTP6W3s: "231141d399520f94577de83ea58d23d978972666",
      rn_t5JpRMQTMvwVBgrK: "231141d399520f94577de83ea58d23d978972666",
      rn_S9XBhFdwtjPR4ZJd: "231141d399520f94577de83ea58d23d978972666",
      // wave-12 first issues: the seventeen W12-final-remainder notes carry the wave-12 commit-A pin of record
      rn_nm2zgPN9f3S5WnB5: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_CPTftXDkhPysSmWM: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_tgtnxj2vfCYQqbQy: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_gPNH4hG4sPVYXrDk: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_4TGW9N7YpJ6fqy5W: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_BRnQ2m5bQj36nK3T: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_fw6NFrfWcsgZpNpW: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_DPzwCBzdqcWJHpyQ: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_vVJjCmGbcDY2Ck9G: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_brvXTR6qywMXZxJR: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_nKkQDZXgBW9W8DwG: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_2cSGKYqsSGzSm5r7: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_CkXqQm5SjVpzmjSM: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_sCvWwMvSCq7vf7cR: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_QbhsdjdNpgkfQxS6: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_X6gTfQ5T8ytPfDgR: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
      rn_NNfV9RDRtDq4fKCm: "cc306b3975b614565c1a0f18cb3bd1ca9682142d",
    },
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum
    figures_feed: true, // 385 cumulative figures (344 prior + 41 wave-12; 372 module-mapped + 13 note-level)
    schemas: {
      hub: "/home/z/my-project/scripts/physics-wave12-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/physics-wave12-survivors/schema/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/physics-wave12-survivors/hub-import-manifest-v31.json",
      int3: "/home/z/my-project/scripts/physics-wave12-survivors/INT-3-transform-record-physics-wave12.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261111-physics-wave12-v31.json",
    identity: {notes: 127,  lessons: 271,  checks: 2439,  keyPoints: 1296,  distractors: 4065,  glossaryTerms: 494,  figures: 385,  figures_module_mapped: 372,  figures_note_level: 13,  workedExamples_populated: 59,  workedExamples_null: 68,  authored_chars_conserved: 1505174},
    artifact_count: 254,
    note_count: 127,
    wave_count: 13,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "additive",
  },
  "chem-stageb-v32": {
    manifest: "hub-import-manifest-v32.json",
    manifest_version: 32,
    course_id: "igcse-chemistry-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 112, "sme-question-package": 112 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the CHEMISTRY-4CH1 stage-B chain \u2014 import the igcse-chemistry-19 stage-B re-issue of record (the complete 112-note register at the 0.6/1.5/1.2 generation: 239 lessons / 2,151 checks = 1,195 MCQ + 478 recall + 239 explain-why + 239 application; 200 figures all heading-unique module-mapped; declared authoring deltas: kind fields x1,195, 20 fourth distractors, 3 model answers, 629 keyword variants dropped + 64 top-ups, 110 figure re-binds, 49 glossary trims, 355 8-gram rephrases, 36 spec realigns, 44 spec codes narrowed to the register binding, 15 heading re-anchors + 1 declared corpus-limited exception) with the chemistry v17 legacy generation (224 artifacts) conserved byte-identical on the resources tree and the physics v31 pack untouched \u2014 chemistry-scope manifest v32 (the per-course manifest convention of the global v-series), the corrective commit C2 e5bac0bd after the first C mixed the packs (caught here at G-A before any landing; 0 of 224 artifacts differ). Declared hub landing = 224/224 revised (112 lesson files + 112 question files replace the 1.4/1.1 generation) + the runner-owned guided-import.json re-issued with all 112 rows. Operator directive trace 1a1cbe5f60023dd5 ('the same four-plane treatment for the remaining Reasoning subjects (Chemistry 4CH1 stage-B authoring, Biology)'), execution trace 1a1cbe5f60023dd5.",
    promo: {
      commit: "e5bac0bda910f5271b981d828ac7407c62d28aa3",
      tree: "0904bf5147772dc362f15c950ab2cb9b23fdbc5d",
      parent: "bd28c97824df54a3949a80d52218d978734d195c",
      trace: "1a1cbe5f60023dd5",
    },
    integration_branch: null, // ancestry of record \u2014 the stage-B commits are on resources main
    artifact_pin: "0ef5c2ccaa86167c30d6bc4446d64415230d4310", // stage-B commit A \u2014 the source-0.6 generation pin for all 112 chemistry notes
    schemas: {
      hub: "/home/z/my-project/scripts/chem-stageb-survivors/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/chem-stageb-survivors/sme-question-package.1.2.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.2.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/chem-stageb-survivors/hub-import-manifest-v32.json",
      int3: "/home/z/my-project/scripts/chem-stageb-survivors/INT-3-transform-record-chem-stageb.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261112-chem-stageb.json",
    identity: {"notes": 112, "lessons": 239, "checks": 2151, "keyPoints": 1212, "distractors": 3585, "glossaryTerms": 559, "figures": 200, "figures_module_mapped": 200, "figures_note_level": 0, "workedExamples_populated": 112, "workedExamples_null": 0, "authored_chars_conserved": 1684549},
    figures_feed: true, // figureIds <-> moduleIds closure both ways at G-D; figure census at G-V
    checks_feed: true, // written-kind G-D branch: empty options + modelAnswer required + known-kind enum (the mixed-check-type feed law)
    artifact_count: 224,
    note_count: 112,
    wave_count: 1,
    id_prefix: "igcse-chemistry",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.2",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.2"],
    landing: "revision", // declared G-DELTA: exactly the 224 chemistry files re-pin (the 1.4/1.1 generation replaced by 1.5/1.2)
    pilotDelta: { files: ["rn_2VnK66PqbvFKdKYt.hub-lesson-import.json", "rn_2VnK66PqbvFKdKYt.sme-question-package.json", "rn_S7GPh8BBPBbmhYKm.hub-lesson-import.json", "rn_S7GPh8BBPBbmhYKm.sme-question-package.json", "rn_HZM2WRjPPT8Srcxt.hub-lesson-import.json", "rn_HZM2WRjPPT8Srcxt.sme-question-package.json", "rn_cTk2cs2h2BKQ3y3B.hub-lesson-import.json", "rn_cTk2cs2h2BKQ3y3B.sme-question-package.json", "rn_QVmDs8X4szpds3cP.hub-lesson-import.json", "rn_QVmDs8X4szpds3cP.sme-question-package.json", "rn_TWGVV6RXN3Ktqb9h.hub-lesson-import.json", "rn_TWGVV6RXN3Ktqb9h.sme-question-package.json", "rn_RvgxXR36425BFMcx.hub-lesson-import.json", "rn_RvgxXR36425BFMcx.sme-question-package.json", "rn_YBWYstSRgM2QPzQq.hub-lesson-import.json", "rn_YBWYstSRgM2QPzQq.sme-question-package.json", "rn_R3ptwxGTTvdBFvyP.hub-lesson-import.json", "rn_R3ptwxGTTvdBFvyP.sme-question-package.json", "rn_TsfqyK9BYMtN2Bfd.hub-lesson-import.json", "rn_TsfqyK9BYMtN2Bfd.sme-question-package.json", "rn_kb2VkFMdBTbmG33t.hub-lesson-import.json", "rn_kb2VkFMdBTbmG33t.sme-question-package.json", "rn_vzGMZxqQtWYVWB7h.hub-lesson-import.json", "rn_vzGMZxqQtWYVWB7h.sme-question-package.json", "rn_b3XCzdtfQddbJjVf.hub-lesson-import.json", "rn_b3XCzdtfQddbJjVf.sme-question-package.json", "rn_Syxyh4Fct8KFg8NQ.hub-lesson-import.json", "rn_Syxyh4Fct8KFg8NQ.sme-question-package.json", "rn_wTtM2fQVVjntRm64.hub-lesson-import.json", "rn_wTtM2fQVVjntRm64.sme-question-package.json", "rn_mBqgkpZ3hbSBmWCC.hub-lesson-import.json", "rn_mBqgkpZ3hbSBmWCC.sme-question-package.json", "rn_JCfdFrHsCkrmMbFj.hub-lesson-import.json", "rn_JCfdFrHsCkrmMbFj.sme-question-package.json", "rn_T55t3HNsgyZcXZtN.hub-lesson-import.json", "rn_T55t3HNsgyZcXZtN.sme-question-package.json", "rn_N4HX8tqbdhTQcHyS.hub-lesson-import.json", "rn_N4HX8tqbdhTQcHyS.sme-question-package.json", "rn_xT8XsdJtDX5gNFXj.hub-lesson-import.json", "rn_xT8XsdJtDX5gNFXj.sme-question-package.json", "rn_VyXFNyxZHZGkxqTG.hub-lesson-import.json", "rn_VyXFNyxZHZGkxqTG.sme-question-package.json", "rn_vXPcH3vS8wv7BFkK.hub-lesson-import.json", "rn_vXPcH3vS8wv7BFkK.sme-question-package.json", "rn_pWzTTBv3B4yGFfj3.hub-lesson-import.json", "rn_pWzTTBv3B4yGFfj3.sme-question-package.json", "rn_yj4y972FxCWnDnSg.hub-lesson-import.json", "rn_yj4y972FxCWnDnSg.sme-question-package.json", "rn_Hkwmd9GSp3gdxxR5.hub-lesson-import.json", "rn_Hkwmd9GSp3gdxxR5.sme-question-package.json", "rn_4tzwS4GZjPybwtkS.hub-lesson-import.json", "rn_4tzwS4GZjPybwtkS.sme-question-package.json", "rn_mbcBZkygY4YpG2bf.hub-lesson-import.json", "rn_mbcBZkygY4YpG2bf.sme-question-package.json", "rn_8Nv33F4dD3kkZnY6.hub-lesson-import.json", "rn_8Nv33F4dD3kkZnY6.sme-question-package.json", "rn_J7ZcTWyRxRgWQ45R.hub-lesson-import.json", "rn_J7ZcTWyRxRgWQ45R.sme-question-package.json", "rn_FCnWFz9MhgsqnZGM.hub-lesson-import.json", "rn_FCnWFz9MhgsqnZGM.sme-question-package.json", "rn_jVwPmjqHbqQkXcjG.hub-lesson-import.json", "rn_jVwPmjqHbqQkXcjG.sme-question-package.json", "rn_vfmJxw4VQgXKzXF3.hub-lesson-import.json", "rn_vfmJxw4VQgXKzXF3.sme-question-package.json", "rn_MVnFKDMVkswzpmpw.hub-lesson-import.json", "rn_MVnFKDMVkswzpmpw.sme-question-package.json", "rn_KpvF2TWr5fYHk2Jz.hub-lesson-import.json", "rn_KpvF2TWr5fYHk2Jz.sme-question-package.json", "rn_GkJG52NCN98ShGRm.hub-lesson-import.json", "rn_GkJG52NCN98ShGRm.sme-question-package.json", "rn_Hp2nK8XpN2SmjdQc.hub-lesson-import.json", "rn_Hp2nK8XpN2SmjdQc.sme-question-package.json", "rn_rHKCkt3PTXDBpmJG.hub-lesson-import.json", "rn_rHKCkt3PTXDBpmJG.sme-question-package.json", "rn_3YZNCXSQQqXTT6HR.hub-lesson-import.json", "rn_3YZNCXSQQqXTT6HR.sme-question-package.json", "rn_TM4QVMgXVxs4vbfY.hub-lesson-import.json", "rn_TM4QVMgXVxs4vbfY.sme-question-package.json", "rn_kdRjZHjHcpVZsD3h.hub-lesson-import.json", "rn_kdRjZHjHcpVZsD3h.sme-question-package.json", "rn_jNJ4gTmcHqdFqsNh.hub-lesson-import.json", "rn_jNJ4gTmcHqdFqsNh.sme-question-package.json", "rn_V9tPMnX6Hq2XnqcP.hub-lesson-import.json", "rn_V9tPMnX6Hq2XnqcP.sme-question-package.json", "rn_7Q8M9nVkr2FxCzxd.hub-lesson-import.json", "rn_7Q8M9nVkr2FxCzxd.sme-question-package.json", "rn_jXXsc4wt2344BjxX.hub-lesson-import.json", "rn_jXXsc4wt2344BjxX.sme-question-package.json", "rn_6M5JB7CjvwdDykMS.hub-lesson-import.json", "rn_6M5JB7CjvwdDykMS.sme-question-package.json", "rn_WJD4ZN4kQfzJNSPV.hub-lesson-import.json", "rn_WJD4ZN4kQfzJNSPV.sme-question-package.json", "rn_S2fg29M7cqvMj5kT.hub-lesson-import.json", "rn_S2fg29M7cqvMj5kT.sme-question-package.json", "rn_QzYRzzmwRxk2gKqV.hub-lesson-import.json", "rn_QzYRzzmwRxk2gKqV.sme-question-package.json", "rn_5WvdZNzzhHdjj2Qq.hub-lesson-import.json", "rn_5WvdZNzzhHdjj2Qq.sme-question-package.json", "rn_Kd76WccxD9ytSJJC.hub-lesson-import.json", "rn_Kd76WccxD9ytSJJC.sme-question-package.json", "rn_gBGX339WBpwyCrFF.hub-lesson-import.json", "rn_gBGX339WBpwyCrFF.sme-question-package.json", "rn_DGkNCJRcCN4VQ28p.hub-lesson-import.json", "rn_DGkNCJRcCN4VQ28p.sme-question-package.json", "rn_3B8JxsSjJvR9B4fk.hub-lesson-import.json", "rn_3B8JxsSjJvR9B4fk.sme-question-package.json", "rn_sX8yyBxHn8bS7t46.hub-lesson-import.json", "rn_sX8yyBxHn8bS7t46.sme-question-package.json", "rn_BX88twwgffRMgx82.hub-lesson-import.json", "rn_BX88twwgffRMgx82.sme-question-package.json", "rn_xq9jy75y43kDXkvx.hub-lesson-import.json", "rn_xq9jy75y43kDXkvx.sme-question-package.json", "rn_nzW5ppBTV3ZnfSYY.hub-lesson-import.json", "rn_nzW5ppBTV3ZnfSYY.sme-question-package.json", "rn_sf7s7s6bQ2cZv29s.hub-lesson-import.json", "rn_sf7s7s6bQ2cZv29s.sme-question-package.json", "rn_MMkxbt9y3M3XvXrc.hub-lesson-import.json", "rn_MMkxbt9y3M3XvXrc.sme-question-package.json", "rn_dTP52nzhYb96XrJx.hub-lesson-import.json", "rn_dTP52nzhYb96XrJx.sme-question-package.json", "rn_ZWrmDYtNGnmFycPM.hub-lesson-import.json", "rn_ZWrmDYtNGnmFycPM.sme-question-package.json", "rn_qV5R2cKB59bSKD33.hub-lesson-import.json", "rn_qV5R2cKB59bSKD33.sme-question-package.json", "rn_p2FmkrXqZSzFngpg.hub-lesson-import.json", "rn_p2FmkrXqZSzFngpg.sme-question-package.json", "rn_by5FDNfkqdBCkmXb.hub-lesson-import.json", "rn_by5FDNfkqdBCkmXb.sme-question-package.json", "rn_9WM8QhSxmYpGhjqd.hub-lesson-import.json", "rn_9WM8QhSxmYpGhjqd.sme-question-package.json", "rn_VvsXMdW3TB37JhWF.hub-lesson-import.json", "rn_VvsXMdW3TB37JhWF.sme-question-package.json", "rn_6ZCysv9GnNQmc3w2.hub-lesson-import.json", "rn_6ZCysv9GnNQmc3w2.sme-question-package.json", "rn_5g8Dd6y89tkCVJsN.hub-lesson-import.json", "rn_5g8Dd6y89tkCVJsN.sme-question-package.json", "rn_qb9TBhB6VmnFGjvf.hub-lesson-import.json", "rn_qb9TBhB6VmnFGjvf.sme-question-package.json", "rn_fQSYvKRMDBj3s2Bx.hub-lesson-import.json", "rn_fQSYvKRMDBj3s2Bx.sme-question-package.json", "rn_pBp5Z5C2RHTKk7Wn.hub-lesson-import.json", "rn_pBp5Z5C2RHTKk7Wn.sme-question-package.json", "rn_T6S7R66N2wSZpWyc.hub-lesson-import.json", "rn_T6S7R66N2wSZpWyc.sme-question-package.json", "rn_vVdP57QhDYSVfZgy.hub-lesson-import.json", "rn_vVdP57QhDYSVfZgy.sme-question-package.json", "rn_v5JjfpT6grhtq3QW.hub-lesson-import.json", "rn_v5JjfpT6grhtq3QW.sme-question-package.json", "rn_kJg2gwF77vdFZZ2H.hub-lesson-import.json", "rn_kJg2gwF77vdFZZ2H.sme-question-package.json", "rn_YWDXCCmjfjkJcs6c.hub-lesson-import.json", "rn_YWDXCCmjfjkJcs6c.sme-question-package.json", "rn_x5m8QBWxtKvxQ9sx.hub-lesson-import.json", "rn_x5m8QBWxtKvxQ9sx.sme-question-package.json", "rn_w25KHshCMNQWwftj.hub-lesson-import.json", "rn_w25KHshCMNQWwftj.sme-question-package.json", "rn_dgVRCKCwn4rTGxGZ.hub-lesson-import.json", "rn_dgVRCKCwn4rTGxGZ.sme-question-package.json", "rn_HNXFQt7vM32g6PMv.hub-lesson-import.json", "rn_HNXFQt7vM32g6PMv.sme-question-package.json", "rn_KTZjJ7sPdDt4tkTH.hub-lesson-import.json", "rn_KTZjJ7sPdDt4tkTH.sme-question-package.json", "rn_6478QfpYNQDjZSvt.hub-lesson-import.json", "rn_6478QfpYNQDjZSvt.sme-question-package.json", "rn_XJ8qXfzZJJFKXHnF.hub-lesson-import.json", "rn_XJ8qXfzZJJFKXHnF.sme-question-package.json", "rn_Zh6Pw56rjdMkPCD4.hub-lesson-import.json", "rn_Zh6Pw56rjdMkPCD4.sme-question-package.json", "rn_tvwj4VZ6yFscPJfD.hub-lesson-import.json", "rn_tvwj4VZ6yFscPJfD.sme-question-package.json", "rn_y85XYRv5QfgZFQxv.hub-lesson-import.json", "rn_y85XYRv5QfgZFQxv.sme-question-package.json", "rn_H6ZVkxvdNgYDvfFb.hub-lesson-import.json", "rn_H6ZVkxvdNgYDvfFb.sme-question-package.json", "rn_3wZh9qRT7qFJn9QW.hub-lesson-import.json", "rn_3wZh9qRT7qFJn9QW.sme-question-package.json", "rn_t68QRDhwR6r5gxYX.hub-lesson-import.json", "rn_t68QRDhwR6r5gxYX.sme-question-package.json", "rn_2d6Yb8GwGfRRd6pZ.hub-lesson-import.json", "rn_2d6Yb8GwGfRRd6pZ.sme-question-package.json", "rn_DRQXrcSrmgQ7jcbZ.hub-lesson-import.json", "rn_DRQXrcSrmgQ7jcbZ.sme-question-package.json", "rn_wDdXr5k7gknQ7xJp.hub-lesson-import.json", "rn_wDdXr5k7gknQ7xJp.sme-question-package.json", "rn_NdJGQM8BqHmTy7Vg.hub-lesson-import.json", "rn_NdJGQM8BqHmTy7Vg.sme-question-package.json", "rn_HqqBFgKRHykMMhbB.hub-lesson-import.json", "rn_HqqBFgKRHykMMhbB.sme-question-package.json", "rn_H9chr9BWCfXYW472.hub-lesson-import.json", "rn_H9chr9BWCfXYW472.sme-question-package.json", "rn_V3hNWh6QWrbCRHrX.hub-lesson-import.json", "rn_V3hNWh6QWrbCRHrX.sme-question-package.json", "rn_9J7DQhskyxzhd7CP.hub-lesson-import.json", "rn_9J7DQhskyxzhd7CP.sme-question-package.json", "rn_DrqzYWZMScqGrbWT.hub-lesson-import.json", "rn_DrqzYWZMScqGrbWT.sme-question-package.json", "rn_6c2G8nJpFSnQnbcP.hub-lesson-import.json", "rn_6c2G8nJpFSnQnbcP.sme-question-package.json", "rn_MmqCNJfWbtYzRVqT.hub-lesson-import.json", "rn_MmqCNJfWbtYzRVqT.sme-question-package.json", "rn_H2zGfgH76qYV5cmr.hub-lesson-import.json", "rn_H2zGfgH76qYV5cmr.sme-question-package.json", "rn_DBGf3WVffDBNDp4R.hub-lesson-import.json", "rn_DBGf3WVffDBNDp4R.sme-question-package.json", "rn_2MpXPtNXvn8pQm3r.hub-lesson-import.json", "rn_2MpXPtNXvn8pQm3r.sme-question-package.json", "rn_8T5GfPn2q7sY2YCh.hub-lesson-import.json", "rn_8T5GfPn2q7sY2YCh.sme-question-package.json", "rn_ncFJkGhXFsKrkNkH.hub-lesson-import.json", "rn_ncFJkGhXFsKrkNkH.sme-question-package.json", "rn_2z53qk2CdWrVVc7V.hub-lesson-import.json", "rn_2z53qk2CdWrVVc7V.sme-question-package.json", "rn_BBGMYy3Yx9Nm4GV3.hub-lesson-import.json", "rn_BBGMYy3Yx9Nm4GV3.sme-question-package.json", "rn_BDkhS5vQpRd4hvwf.hub-lesson-import.json", "rn_BDkhS5vQpRd4hvwf.sme-question-package.json", "rn_7ZMc3T3J4SJXfNdR.hub-lesson-import.json", "rn_7ZMc3T3J4SJXfNdR.sme-question-package.json", "rn_4SgDJv8rKxpQQSBh.hub-lesson-import.json", "rn_4SgDJv8rKxpQQSBh.sme-question-package.json", "rn_bvyrkKqRBMKCRzHM.hub-lesson-import.json", "rn_bvyrkKqRBMKCRzHM.sme-question-package.json", "rn_bGgYrQXP2tqrYwdV.hub-lesson-import.json", "rn_bGgYrQXP2tqrYwdV.sme-question-package.json"] },
    relFor(a) { return a.path; }, // v32 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },

  "bio-stagea-v33": {
    manifest: "hub-import-manifest-v33.json",
    manifest_version: 33,
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 1, "sme-question-package": 1 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the BIOLOGY-4BI1 stage-A chain \u2014 import the igcse-biology-19 stage-A pilot of record per the new-subject runbook B3 (ONE note end-to-end: rn_qRXSsjyzyZsJnc7k 'Characteristics of Living Organisms', spec 1.1; 2 lessons / 18 checks = 10 MCQ + 4 recall + 2 explain-why + 2 application; 11 figures = 7 module-mapped + 4 note-level; glossary 4; workedExample designed null) riding the newly minted 0.7/1.6/1.3 generation (strictly additive over 0.6/1.5/1.2; schemas landed at the resources commit-A pin) \u2014 biology-scope manifest v33 (the per-course manifest convention of the global v-series: chemistry v1..v17+v32, physics v18..v31, now v33), resources chain 7378f249 + 6dd46755 with the physics v31 (254) and chemistry v32 (224) packs re-pinned byte-identical and the spec_point_resolution.json mechanical bootstrap (210 ids / 175 codes / 142 notes) at commit A. Declared hub landing = 2/2 written (the course's first guided-lessons + guided-questions files) + the runner-owned guided-import.json created with 1 row. The frozen B4 partition of record (141 notes in 10 subtopic-atomic waves) rides the resources promotion receipt; stage-B waves are subsequent operator ignitions. Operator directive trace 1a1cbe5f60023dd5 ('the same four-plane treatment for the remaining Reasoning subjects (Chemistry 4CH1 stage-B authoring, Biology)'), execution trace 1a1cbe5f60023dd5.",
    promo: {
      commit: "e7ce875d8b67ca8b921ffd447f9a7b143ff490ad",
      tree: "0f6833585c22442d7a6da0e4eb5e40e561b1955c",
      parent: "6dd46755ce41b4249a61e7d299cef094f23073d1",
      trace: "1a1cbe5f60023dd5",
    },
    integration_branch: null, // ancestry of record \u2014 the stage-A commits are on resources main
    artifact_pin: "7378f2498a76501a907a0bda9724237bd4486663", // stage-A commit A \u2014 the source-0.7 generation pin for the pilot
    schemas: {
      hub: "/home/z/my-project/scripts/bio-stagea-survivors/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/bio-stagea-survivors/sme-question-package.1.3.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.3.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/bio-stagea-survivors/hub-import-manifest-v33.json",
      int3: "/home/z/my-project/scripts/bio-stagea-survivors/INT-3-transform-record-bio-stagea.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261112-bio-stagea.json",
    identity: {"notes": 1, "lessons": 2, "checks": 18, "keyPoints": 10, "distractors": 30, "glossaryTerms": 4, "figures": 11, "figures_module_mapped": 7, "figures_note_level": 4, "workedExamples_populated": 0, "workedExamples_null": 1, "authored_chars_conserved": 14664},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 2,
    note_count: 1,
    wave_count: 1,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.3",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.3"],
    landing: "additive", // the course's first guided planes \u2014 first issues, nothing to revise
    relFor(a) { return a.path; }, // v33 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },

  "bio-stageb1-v34": {
    manifest: "hub-import-manifest-v34.json",
    manifest_version: 34,
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 14, "sme-question-package": 14 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the BIOLOGY-4BI1 stage-B wave-1 chain \u2014 import the igcse-biology-19 stage-B wave-1 tranche of record (the first register bucket of the frozen B4 partition: 14 notes end-to-end at the 0.7/1.6/1.3 generation: 3 characteristics-of-living-organisms + 7 biological-molecules + 4 cell-structure register notes, the pilot excluded per runbook B3; 28 lessons / 252 checks = 140 MCQ + 56 recall + 28 explain-why + 28 application; 38 figures all module-mapped heading-unique; glossary 47; workedExamples 1 populated + 13 designed nulls) \u2014 biology-scope manifest v34 (the per-course manifest convention of the global v-series: chemistry v1..v17+v32, physics v18..v31, biology v33..v34), resources chain dfbcf872 (commit A) + 7b80fbde (commit A corrective \u2014 glossary 3-item band, five >10-char recall model answers, empty figureIds omitted; force-back rule-blocked, disclosed) + d06bffdd (commit C), with the physics v31 (254), chemistry v32 (224) and biology stage-A (2) packs re-pinned byte-identical on the wave tree. Declared hub landing = 28/28 written (the 14 wave-1 notes' first guided-lessons + guided-questions files) + the runner-owned guided-import.json re-issued with 15 rows (pilot + wave 1). Operator directive of record: 'the same four-plane treatment for the remaining Reasoning subjects (Chemistry 4CH1 stage-B authoring, Biology),' continuing under 'Continue, why did you stop?' \u2014 trace 1a1ce45bbe8dc30d.",
    promo: {
      commit: "d06bffdd4e8cbbe4368ff9667f95feff89075a08",
      tree: "3da3379d9d474318faca18dca39f66d200fa7905",
      parent: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      trace: "1a1ce45bbe8dc30d",
    },
    integration_branch: null, // ancestry of record \u2014 the stage-B wave-1 commits are on resources main
    artifact_pin: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", // commit A corrective \u2014 the source-0.7 generation pin
    schemas: {
      hub: "/home/z/my-project/scripts/bio-stageb1-survivors/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/bio-stageb1-survivors/sme-question-package.1.3.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.3.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/bio-stageb1-survivors/hub-import-manifest-v34.json",
      int3: "/home/z/my-project/scripts/bio-stageb1-survivors/INT-3-transform-record-bio-stageb1.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261112-bio-stageb1.json",
    identity: {"notes": 14, "lessons": 28, "checks": 252, "keyPoints": 122, "distractors": 420, "glossaryTerms": 47, "figures": 38, "figures_module_mapped": 38, "figures_note_level": 0, "workedExamples_populated": 1, "workedExamples_null": 13, "authored_chars_conserved": 152660},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 28,
    note_count: 14,
    wave_count: 1,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.3",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.3"],
    landing: "additive", // 14 first issues \u2014 the wave-1 notes' files do not exist on the hub yet
    relFor(a) { return a.path; }, // v34 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },

  "bio-stageb1-v35": {
    manifest: "hub-import-manifest-v35.json",
    manifest_version: 35,
    // BIOLOGY stage-B wave-1 CUMULATIVE corrective (resources commit C corrective
    // 480eef9f; the physics-wave1-v19/v20 defect class): the v34 tranche-scoped INT-3
    // (14 rows) would make the runner-owned guided-import.json rebuild DROP the stage-A
    // pilot row from the biology index — caught BEFORE any hub landing via the v20
    // precedent review. v35 re-pins all 30 pack artifacts byte-identical (2 pilot @
    // v33 shas + 28 wave-1 @ v34 shas) and re-issues the index with all 15 rows.
    // ZERO authored bytes change.
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 15, "sme-question-package": 15 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the BIOLOGY-4BI1 stage-B wave-1 CUMULATIVE corrective \u2014 re-import the igcse-biology-19 pack of record (15 notes = the stage-A pilot rn_qRXSsjyzyZsJnc7k 'Characteristics of Living Organisms' + the 14 wave-1 register notes of the frozen B4 partition W1 bucket: 3 characteristics-of-living-organisms + 7 biological-molecules + 4 cell-structure; 30 lessons / 270 checks cumulative = 150 MCQ + 60 recall + 30 explain-why + 30 application; 49 figures = 45 module-mapped + 4 note-level; workedExamples 1 populated + 14 designed nulls) and RE-ISSUE the runner-owned guided-import.json index with all 15 rows, restoring the stage-A pilot flow. Declared hub landing = 30/30 identical-exists + the index re-issue; zero chemistry or physics bytes touched, zero authored bytes changed. Operator directive of record: 'the same four-plane treatment for the remaining Reasoning subjects (Chemistry 4CH1 stage-B authoring, Biology),' continuing under 'Continue, why did you stop?' \u2014 trace 1a1ce45bbe8dc30d.",
    promo: {
      commit: "480eef9f06e9d316c33d0c81b2fc7c963a0a364e",
      tree: "8b37a6099da7e91e728f20193f417b606b7a33ea",
      parent: "2ad0df3a4ad7df811329ef04a77149268b9e85eb",
      trace: "1a1ce45bbe8dc30d",
    },
    integration_branch: null, // ancestry of record \u2014 the corrective commits are on resources main
    artifact_pin: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", // commit A corrective — the wave-1 source-0.7 generation pin
    artifact_pins_by_note: {
      // the stage-A pilot keeps its own v33 source pin (commit A of the stage-A lane) \u2014
      // the pilot lessons/packages embed pinnedRef 7378f249; re-pinning it to the wave-1
      // commit would falsify the pilot's provenance (G-D pinnedRef, of-record per-note law)
      rn_qRXSsjyzyZsJnc7k: "7378f2498a76501a907a0bda9724237bd4486663",
    },
    checks_feed: true, // written-kind G-D branch
    figures_feed: true, // 49 cumulative figures (11 pilot + 38 wave-1)
    schemas: {
      hub: "/home/z/my-project/scripts/bio-stageb1-survivors/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/bio-stageb1-survivors/sme-question-package.1.3.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.3.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/bio-stageb1-survivors/hub-import-manifest-v35.json",
      int3: "/home/z/my-project/scripts/bio-stageb1-survivors/INT-3-transform-record-bio-stageb1-v35.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261112-bio-stageb1-v35.json",
    identity: {"notes": 15, "lessons": 30, "checks": 270, "keyPoints": 132, "distractors": 450, "glossaryTerms": 51, "figures": 49, "figures_module_mapped": 45, "figures_note_level": 4, "workedExamples_populated": 1, "workedExamples_null": 14, "authored_chars_conserved": 167324},
    artifact_count: 30,
    note_count: 15,
    wave_count: 2,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.3",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.3"],
    landing: "additive", // all 30 expected identical-exists; only the index carries new bytes
    relFor(a) { return a.path; },
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },

  "bio-stageb2-v36": {
    manifest: "hub-import-manifest-v36.json",
    manifest_version: 36,
    // BIOLOGY stage-B wave-2 CUMULATIVE (resources commit C 2f201bd396; the frozen B4
    // partition wave 2 of 10): the second register bucket \u2014 13 co-ordination-and-response
    // notes end-to-end at the 0.7/1.6/1.3 generation \u2014 rides the cumulative biology pack
    // (56 artifacts = 30 prior re-pinned byte-identical + 26 wave-2 first issues) and
    // re-issues the runner-owned guided-import.json index with all 28 rows.
    // Zero chemistry or physics bytes touched; prior biology rows byte-identical.
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 28, "sme-question-package": 28 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the BIOLOGY-4BI1 stage-B wave-2 chain \u2014 import the igcse-biology-19 stage-B wave-2 tranche of record (the second register bucket of the frozen B4 partition: 13 co-ordination-and-response notes end-to-end at the 0.7/1.6/1.3 generation, register rows 15..27 0-based; 25 lessons / 225 checks = 125 MCQ + 50 recall + 25 explain-why + 25 application; 19 figures all module-mapped heading-unique; glossary 50; workedExamples 0 populated + 13 designed nulls) \u2014 biology-scope manifest v36 CUMULATIVE (the programme-level v-series continues: chemistry v1..v17 + v32, physics v18..v31, biology v33..v36; 56 artifacts = 30 prior re-pinned byte-identical + 26 wave-2 first issues), resources chain 832d0f08 (commit A) + 2f201bd3 (commit C) with the physics v31 (254), chemistry v32 (224) and prior biology v35 (30) packs re-pinned byte-identical on the wave tree. Declared hub landing = 26/26 first issues + 30/30 identical-exists + the runner-owned guided-import.json re-issued with all 28 rows (pilot + wave 1 + wave 2). Operator directive of record: 'the same four-plane treatment for the remaining Reasoning subjects (Chemistry 4CH1 stage-B authoring, Biology),' continuing under 'Continue, why did you stop?' \u2014 trace 1a1cf153da1c3e61.",
    promo: {
      commit: "2f201bd3963ec0c72899081ff998971e7a74a304",
      tree: "67b42f8c32c1fe26979999b892bd2cf9d44abb52",
      parent: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      trace: "1a1cf153da1c3e61",
    },
    integration_branch: null, // ancestry of record \u2014 the wave-2 commits are on resources main
    artifact_pin: "832d0f08d887d4e2bded6023709cf6a130a6a740", // wave-2 commit A \u2014 the source-0.7 generation pin of record for the 13 wave-2 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v33 source pin, the 14 wave-1 notes keep their v34 source pin (commit A
      // corrective 7b80fbde) \u2014 re-pinning them to the wave-2 commit would falsify
      // their provenance
      rn_qRXSsjyzyZsJnc7k: "7378f2498a76501a907a0bda9724237bd4486663",
      rn_CGsRy4NGjCQRGgXs: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_sCQKxCPZqCRshTsZ: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_x2cfFnFT6j99Q25F: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_NZDqQdFYGgTTBGjz: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_6nfRDC4jtDHbdbqZ: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_kwZSCXKYc7tWwWsK: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_MkbHy3WPzVJVYhy4: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_2rJ8QxCk32vxKTN3: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_27dbWmcwsCf9k5JW: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_6jFtNNZ6G5q86Wbk: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_NPzyvfByCy3bwH6f: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_7txVGXxCfkcpWhNg: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_34xmznRtwfxFVBrv: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_3BY6d33PGXMGkgP7: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
    },
    checks_feed: true, // written-kind G-D branch
    figures_feed: true, // 68 cumulative figures (11 pilot + 38 wave-1 + 19 wave-2)
    schemas: {
      hub: "/home/z/my-project/scripts/bio-stageb2-survivors/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/bio-stageb2-survivors/sme-question-package.1.3.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.3.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/bio-stageb2-survivors/hub-import-manifest-v36.json",
      int3: "/home/z/my-project/scripts/bio-stageb2-survivors/INT-3-transform-record-bio-stageb2-v36.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261113-bio-stageb2.json",
    identity: {"notes": 28, "lessons": 55, "checks": 495, "keyPoints": 248, "distractors": 825, "glossaryTerms": 101, "figures": 68, "figures_module_mapped": 64, "figures_note_level": 4, "workedExamples_populated": 1, "workedExamples_null": 27, "authored_chars_conserved": 299924},
    artifact_count: 56,
    note_count: 28,
    wave_count: 3,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.3",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.3"],
    landing: "additive", // 26 first issues + 30 identical-exists; the index re-issue carries the wave-2 rows
    relFor(a) { return a.path; }, // v36 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },

  "bio-stageb3-v37": {
    manifest: "hub-import-manifest-v37.json",
    manifest_version: 37,
    // BIOLOGY stage-B wave-3 CUMULATIVE (resources commit C 53f099903; the frozen B4
    // partition wave 3 of 10): the third register bucket \u2014 16 excretion + gas-exchange
    // notes end-to-end at the 0.7/1.6/1.3 generation \u2014 rides the cumulative biology pack
    // (88 artifacts = 56 prior re-pinned byte-identical + 32 wave-3 first issues) and
    // re-issues the runner-owned guided-import.json index with all 44 rows.
    // Zero chemistry or physics bytes touched; prior biology rows byte-identical.
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 44, "sme-question-package": 44 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the BIOLOGY-4BI1 stage-B wave-3 chain \u2014 import the igcse-biology-19 stage-B wave-3 tranche of record (the third register bucket of the frozen B4 partition: 16 excretion + gas-exchange notes end-to-end at the 0.7/1.6/1.3 generation, register rows 28..43 0-based; 30 lessons / 270 checks = 150 MCQ + 60 recall + 30 explain-why + 30 application; 29 figures all module-mapped heading-unique; glossary 54; workedExamples 0 populated + 16 designed nulls) \u2014 biology-scope manifest v37 CUMULATIVE (the programme-level v-series continues: chemistry v1..v17 + v32, physics v18..v31, biology v33..v37; 88 artifacts = 56 prior re-pinned byte-identical + 32 wave-3 first issues), resources chain 9c278f61 (commit A) + 53f09990 (commit C) with the physics v31 (254), chemistry v32 (224) and prior biology v36 (56) packs re-pinned byte-identical on the wave tree. Declared hub landing = 32/32 first issues + 56/56 identical-exists + the runner-owned guided-import.json re-issued with all 44 rows (pilot + waves 1..3). Operator directive of record: 'the same four-plane treatment for the remaining Reasoning subjects (Chemistry 4CH1 stage-B authoring, Biology),' continuing under 'Continue, why did you stop?' \u2014 trace 1a1d147b95e4b899.",
    promo: {
      commit: "53f0999030cb8a3972220767ee6cf4b277084672",
      tree: "c50688959f2020a2faaebb82439171821fa6d40c",
      parent: "9c278f619b85b60d65573e80790a3ff261f8fa93",
      trace: "1a1d147b95e4b899",
    },
    integration_branch: null, // ancestry of record \u2014 the wave-3 commits are on resources main
    artifact_pin: "9c278f619b85b60d65573e80790a3ff261f8fa93", // wave-3 commit A \u2014 the source-0.7 generation pin of record for the 16 wave-3 notes
    artifact_pins_by_note: {
      // prior-pack provenance of record (G-D pinnedRef, per-note law): the stage-A pilot
      // keeps its v33 source pin, the 14 wave-1 notes keep their v34 source pin, the 13
      // wave-2 notes keep their v36 source pin \u2014 re-pinning them to the wave-3 commit
      // would falsify their provenance
      rn_qRXSsjyzyZsJnc7k: "7378f2498a76501a907a0bda9724237bd4486663",
      rn_CGsRy4NGjCQRGgXs: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_sCQKxCPZqCRshTsZ: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_x2cfFnFT6j99Q25F: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_NZDqQdFYGgTTBGjz: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_6nfRDC4jtDHbdbqZ: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_kwZSCXKYc7tWwWsK: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_MkbHy3WPzVJVYhy4: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_2rJ8QxCk32vxKTN3: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_27dbWmcwsCf9k5JW: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_6jFtNNZ6G5q86Wbk: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_NPzyvfByCy3bwH6f: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_7txVGXxCfkcpWhNg: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_34xmznRtwfxFVBrv: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_3BY6d33PGXMGkgP7: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634",
      rn_fc4RtMw8kkGWFTrq: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_6mmXMQzgwqHvN6yg: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_xyy6KxPcBNZs8fYX: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_2dRQSWp7xJJJ7MBj: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_ZpkRF2B94q6dBpfN: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_MhjqBYqSPhvcDJHg: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_53R93WRgQZvbj4Xj: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_zFt2dHy9krWbkSKb: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_PJm6gGXDSFg2j4DJ: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_crVHckMJcJw7d56s: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_Kv6WmJssTtqT56Pj: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_N2VFzZptQZMnYvDp: "832d0f08d887d4e2bded6023709cf6a130a6a740",
      rn_Hy9CCn3FFsxHWdp3: "832d0f08d887d4e2bded6023709cf6a130a6a740",
    },
    checks_feed: true, // written-kind G-D branch
    figures_feed: true, // 97 cumulative figures (11 pilot + 38 wave-1 + 19 wave-2 + 29 wave-3)
    schemas: {
      hub: "/home/z/my-project/scripts/bio-stageb3-survivors/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/bio-stageb3-survivors/sme-question-package.1.3.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.3.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/bio-stageb3-survivors/hub-import-manifest-v37.json",
      int3: "/home/z/my-project/scripts/bio-stageb3-survivors/INT-3-transform-record-bio-stageb3-v37.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261113-bio-stageb3.json",
    identity: {"notes": 44, "lessons": 85, "checks": 765, "keyPoints": 400, "distractors": 1275, "glossaryTerms": 155, "figures": 97, "figures_module_mapped": 93, "figures_note_level": 4, "workedExamples_populated": 1, "workedExamples_null": 43, "authored_chars_conserved": 453238},
    artifact_count: 88,
    note_count: 44,
    wave_count: 4,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.3",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.3"],
    landing: "additive", // 32 first issues + 56 identical-exists; the index re-issue carries the wave-3 rows
    relFor(a) { return a.path; }, // v37 manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "p3-interactions-chem-v53": {
    manifest: "hub-import-manifest-v53.json",
    manifest_version: 53,
    course_id: "igcse-chemistry-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 112, "sme-question-package": 112 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the P3 run-002 interactions[] backfill for igcse-chemistry-19 — import the 173-pack tranche of record at resources commit C 9af45501 (commit A 4a540d90): 48 re-issued packages at sme-question-package/1.5 (generation-union; optional interactions[] check field) carrying 1,320 widget payloads (drag-label 789 / table-fill 458 / sort-match 70 / eq-builder 3) on 264 opted-in modules; ZERO lesson bytes — interactions[] is not a §7 stream token, every per-note stream anchor byte-identical to the prior INT-3 records; cadence law green per opted-in module (5 MCQ checks each); G-CHUNK in report mode (the 409/326/118 budget-drift baseline is grandfathered; the run-003 compression lane flips enforce). Operator directive 'P3 run-002' (Discord DM 2026-11-19 18:54:58Z), trace 29c51c3069283dca7c917c2f7ea18cfe.",
    promo: {
      commit: "9af4550151029be5a275303c53dd3bfc2a49749e",
      tree: "5d7c2b7653233a89058b7402946974a6c77c5cbf",
      parent: "4a540d905a30fe68b4e27fa68e797fec9bd1b88a",
      trace: "29c51c3069283dca7c917c2f7ea18cfe",
    },
    integration_branch: null, // ancestry of record — the run-002 commits are on resources main
    artifact_pin: "4a540d905a30fe68b4e27fa68e797fec9bd1b88a", // commit A — the run-002 source generation pin (fallback; every note carries its embedded pin below)
    artifact_pins_by_note: {"rn_2VnK66PqbvFKdKYt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S7GPh8BBPBbmhYKm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HZM2WRjPPT8Srcxt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_cTk2cs2h2BKQ3y3B":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QVmDs8X4szpds3cP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TWGVV6RXN3Ktqb9h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RvgxXR36425BFMcx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YBWYstSRgM2QPzQq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_R3ptwxGTTvdBFvyP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TsfqyK9BYMtN2Bfd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kb2VkFMdBTbmG33t":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vzGMZxqQtWYVWB7h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_b3XCzdtfQddbJjVf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Syxyh4Fct8KFg8NQ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wTtM2fQVVjntRm64":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mBqgkpZ3hbSBmWCC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_JCfdFrHsCkrmMbFj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T55t3HNsgyZcXZtN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_N4HX8tqbdhTQcHyS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xT8XsdJtDX5gNFXj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VyXFNyxZHZGkxqTG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vXPcH3vS8wv7BFkK":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pWzTTBv3B4yGFfj3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_yj4y972FxCWnDnSg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hkwmd9GSp3gdxxR5":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4tzwS4GZjPybwtkS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mbcBZkygY4YpG2bf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8Nv33F4dD3kkZnY6":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_J7ZcTWyRxRgWQ45R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_FCnWFz9MhgsqnZGM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jVwPmjqHbqQkXcjG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vfmJxw4VQgXKzXF3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MVnFKDMVkswzpmpw":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KpvF2TWr5fYHk2Jz":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_GkJG52NCN98ShGRm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hp2nK8XpN2SmjdQc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_rHKCkt3PTXDBpmJG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3YZNCXSQQqXTT6HR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TM4QVMgXVxs4vbfY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kdRjZHjHcpVZsD3h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jNJ4gTmcHqdFqsNh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V9tPMnX6Hq2XnqcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7Q8M9nVkr2FxCzxd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jXXsc4wt2344BjxX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6M5JB7CjvwdDykMS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_WJD4ZN4kQfzJNSPV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S2fg29M7cqvMj5kT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QzYRzzmwRxk2gKqV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5WvdZNzzhHdjj2Qq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Kd76WccxD9ytSJJC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_gBGX339WBpwyCrFF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DGkNCJRcCN4VQ28p":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3B8JxsSjJvR9B4fk":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sX8yyBxHn8bS7t46":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BX88twwgffRMgx82":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xq9jy75y43kDXkvx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_nzW5ppBTV3ZnfSYY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sf7s7s6bQ2cZv29s":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MMkxbt9y3M3XvXrc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dTP52nzhYb96XrJx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ZWrmDYtNGnmFycPM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qV5R2cKB59bSKD33":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_p2FmkrXqZSzFngpg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_by5FDNfkqdBCkmXb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9WM8QhSxmYpGhjqd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VvsXMdW3TB37JhWF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6ZCysv9GnNQmc3w2":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5g8Dd6y89tkCVJsN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qb9TBhB6VmnFGjvf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_fQSYvKRMDBj3s2Bx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pBp5Z5C2RHTKk7Wn":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T6S7R66N2wSZpWyc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vVdP57QhDYSVfZgy":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_v5JjfpT6grhtq3QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kJg2gwF77vdFZZ2H":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YWDXCCmjfjkJcs6c":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_x5m8QBWxtKvxQ9sx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_w25KHshCMNQWwftj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dgVRCKCwn4rTGxGZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HNXFQt7vM32g6PMv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KTZjJ7sPdDt4tkTH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6478QfpYNQDjZSvt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_XJ8qXfzZJJFKXHnF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Zh6Pw56rjdMkPCD4":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_tvwj4VZ6yFscPJfD":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_y85XYRv5QfgZFQxv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H6ZVkxvdNgYDvfFb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3wZh9qRT7qFJn9QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_t68QRDhwR6r5gxYX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2d6Yb8GwGfRRd6pZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DRQXrcSrmgQ7jcbZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wDdXr5k7gknQ7xJp":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_NdJGQM8BqHmTy7Vg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HqqBFgKRHykMMhbB":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H9chr9BWCfXYW472":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V3hNWh6QWrbCRHrX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9J7DQhskyxzhd7CP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DrqzYWZMScqGrbWT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6c2G8nJpFSnQnbcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MmqCNJfWbtYzRVqT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H2zGfgH76qYV5cmr":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DBGf3WVffDBNDp4R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2MpXPtNXvn8pQm3r":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8T5GfPn2q7sY2YCh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ncFJkGhXFsKrkNkH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2z53qk2CdWrVVc7V":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BBGMYy3Yx9Nm4GV3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BDkhS5vQpRd4hvwf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7ZMc3T3J4SJXfNdR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4SgDJv8rKxpQQSBh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bvyrkKqRBMKCRzHM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bGgYrQXP2tqrYwdV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RpyMnS5nqWSRWXXG":"7d493985c7729f30c2186e7e61a713ceacc96517","rn_k9wr3prcgSBg5vfw":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_pfndTqR6DTJGZ8xQ":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_CpJZQWzbvMcM8fw3":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_5hfYYFrc2XjMJCrq":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_GxNWbSMqkTN4zgZB":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_ZgGMNrRGBKvYxxFf":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_nyV7C6zmyKXWJjKg":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_4zdmGRWTg5ksK44N":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_K3p2R3ykwwvHV9dp":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_gDy2qTkY26r5sMtd":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_2R3NrjGfJJY29Hzv":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_ZCGJsYwy6S6FbbbW":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_Mrfn29ZgQMq8th5P":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_kN63sqWsc9QdHSVx":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_nC3BswtJzYw8k6nX":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_pqp4mfpHzGVtrjTT":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NfCjFmPfmMQ8pQSw":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_8wqvPtsCCh3gdJN5":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_RQK2MW3zRPNNzwtc":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_jzQZQcPRQkJvdYwJ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_zn4NVCRcTSNv8sRZ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_TPDdhwDYsrWgQB7R":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NZ5D2Mx9SXQY98wy":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BcxDP3RzXk3k7rwf":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_64pQyK4tm9P9rdKN":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BFQBSmVz2xFZVsB6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_ynsstfBQngnx2pgq":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PyxMmTd6S9pMDTt6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_WzQZfyNNFFFFghbF":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_gYqbXsJPfrqtg5yQ":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PZZFkywYbmP9bwyh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_FfvmFrDdhSsMk9rm":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_kxw7Ms4Pr7dQJykY":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_z4nNPFw97V9fDkyS":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NgxJhPpm5Zs7kFSz":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_qG9dxcQrRJJVDQf7":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_ws8NtMW3QwCs73Gh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NhRw6hdrVD4vmNJw":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_W3QnDKVK9mMQ3Mhg":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_HKZzkTMztGJvqXCd":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_TPSJT83Gh8nMCcVV":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_hkV9ncw6zTQqrbN5":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_ctTgFb5NSQTSQVSP":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_GVDsPK5gmYw5wqvG":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_8K4rhNpfVqrR8pHF":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_dx62W8M2b3RpDWjM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_25TjVtFjyh6Hmr8X":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_35snKWs7CjH7vshw":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_N74nsXGBw66yzqSf":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_J6rwHvcb9zhBpJCM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_MfKYy7mHFkx7zF9x":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_HhjktGSR32fxhHPW":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_SCPfx5yXVvZQSpgw":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mr7Dpsm3T3mCqmns":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_P8xWkdTw6SrvWYJx":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kTvJN82ZMcTrCypr":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_7Mn6fNZ3mz6pYFkg":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_g66ndvxcyxsTpKPn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_vctGRbxP4NVz34JT":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kxdTzqwVgkFBYVC3":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_6wZc5RHQn4qftvc8":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mf22KJj8JXw3DRHn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_r6HzX8DgQ84bGBMP":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_5VwtXpGcdNVHV2tm":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_vR82ncPDnnyGQ94P":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_p3SDZQRDzPCYhztZ":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_bktjjV5hs9qSQQDS":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_sb9rpDPgVq9JChng":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_xdVXyYb6CH5MyXws":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_9SWwrq7BZFhXQbsT":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_97j6FkgNn87V4vGC":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_Rc5mD3yzSVWknJzx":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_HQhkn6sZhxfKfbj3":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_7kByTFpXspTbVrWf":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tq52Kk7NNvjdsnPx":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_F4DQN5PJR8qD7dbw":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_H8r8FssR6Q3Ks7pc":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_KQ2Z3k364fVw9Gkq":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_6Pp9dDJX4bzTJvHh":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_ppyHPvm5ynFYPsg8":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tnYrJzct8r6GSYfy":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_TbkRRTNgrJZqfkhV":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_VrW4vQKk2VCQ2sQd":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_p8XznQx2MXjbvz38":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_sqCx39VrBpV7b3xJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_4cM2y5tCVYWZ9VMJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_ktPSHfBc5pVkTTj4":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_xKZn9BFkpxpy6pBG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_y9WPd7HxNXd6W7wx":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_vpyY8DrdsZGwBjBX":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_tmY2Kb5JP5h5Vjcf":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_g6D8Vm7wK3vwHhTG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_QFkHfwY9Brn5bhq8":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_djn7QGwpMBj2xb2q":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_8859pDM2R7Y4qVKc":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_dRYCKprDDBys3j4W":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_jzHmr535CQnZvdWC":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_hYbhpMKCjdqM8zQF":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_Bq7qqkK9XXXqnPKZ":"231141d399520f94577de83ea58d23d978972666","rn_SzSKSd7mN4zxw9yd":"231141d399520f94577de83ea58d23d978972666","rn_sMDdXt3jtZzq5k7b":"231141d399520f94577de83ea58d23d978972666","rn_Hm9hzsXmd3k7p72w":"231141d399520f94577de83ea58d23d978972666","rn_4pYc25zm7r569G3H":"231141d399520f94577de83ea58d23d978972666","rn_xtDjSxws2YwbcXng":"231141d399520f94577de83ea58d23d978972666","rn_y8W2TJWjqNdWsDRK":"231141d399520f94577de83ea58d23d978972666","rn_P9fVPZXjF5PsbcfR":"231141d399520f94577de83ea58d23d978972666","rn_nMtV46phMjTP6W3s":"231141d399520f94577de83ea58d23d978972666","rn_t5JpRMQTMvwVBgrK":"231141d399520f94577de83ea58d23d978972666","rn_S9XBhFdwtjPR4ZJd":"231141d399520f94577de83ea58d23d978972666","rn_nm2zgPN9f3S5WnB5":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CPTftXDkhPysSmWM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_tgtnxj2vfCYQqbQy":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_gPNH4hG4sPVYXrDk":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_4TGW9N7YpJ6fqy5W":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_BRnQ2m5bQj36nK3T":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_fw6NFrfWcsgZpNpW":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_DPzwCBzdqcWJHpyQ":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_vVJjCmGbcDY2Ck9G":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_brvXTR6qywMXZxJR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_nKkQDZXgBW9W8DwG":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_2cSGKYqsSGzSm5r7":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CkXqQm5SjVpzmjSM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_sCvWwMvSCq7vf7cR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_QbhsdjdNpgkfQxS6":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_X6gTfQ5T8ytPfDgR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_NNfV9RDRtDq4fKCm":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_qRXSsjyzyZsJnc7k":"7378f2498a76501a907a0bda9724237bd4486663","rn_CGsRy4NGjCQRGgXs":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_sCQKxCPZqCRshTsZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_x2cfFnFT6j99Q25F":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NZDqQdFYGgTTBGjz":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6nfRDC4jtDHbdbqZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_kwZSCXKYc7tWwWsK":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_MkbHy3WPzVJVYhy4":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_2rJ8QxCk32vxKTN3":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_27dbWmcwsCf9k5JW":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6jFtNNZ6G5q86Wbk":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NPzyvfByCy3bwH6f":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_7txVGXxCfkcpWhNg":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_34xmznRtwfxFVBrv":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_3BY6d33PGXMGkgP7":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_fc4RtMw8kkGWFTrq":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_6mmXMQzgwqHvN6yg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_xyy6KxPcBNZs8fYX":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_2dRQSWp7xJJJ7MBj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_ZpkRF2B94q6dBpfN":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_MhjqBYqSPhvcDJHg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_53R93WRgQZvbj4Xj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zFt2dHy9krWbkSKb":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_PJm6gGXDSFg2j4DJ":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_crVHckMJcJw7d56s":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Kv6WmJssTtqT56Pj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_N2VFzZptQZMnYvDp":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Hy9CCn3FFsxHWdp3":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zDcyphC9qpScTM69":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_PN8mKxRDH8y6kkt8":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_t7Fd2kvHYDqjpQqq":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_7Rw9wV7TRTpxsmyV":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_78VnVvwXpYGkNvpQ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_Jg4wDZyJTjK4pd2m":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_6pGX3J3F2CsK9zmb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_d6rhyBC8xRPrNzcB":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_wQyPHSfChQQyF3cb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_8wtzj5Q4NvmC6hCN":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_kV3YBChFYxDBXBXc":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_tFTBtf7Ktxt4hsgJ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_yySm7WrX6RT6F2St":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_4z3tghDn6drwN73n":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_YzQZm2KpP9265K68":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_CpCCPYCRk4WBGrNs":"9c278f619b85b60d65573e80790a3ff261f8fa93"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — untouched prior-generation provenance
    schemas: {
      hub: "/home/z/my-project/scripts/run002-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/run002-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/run002-survivors/hub-import-manifest-v53.json",
      int3: "/home/z/my-project/scripts/run002-survivors/INT-3-p3-interactions-igcse-chemistry-19.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261120-p3-interactions-chemistry.json",
    identity: {"notes":112,"lessons":239,"checks":2151,"keyPoints":1212,"distractors":3585,"glossaryTerms":559,"figures":200,"figures_module_mapped":200,"figures_note_level":0,"workedExamples_populated":112,"workedExamples_null":0,"authored_chars_conserved":1684549},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 224,
    note_count: 112,
    wave_count: 1,
    id_prefix: "igcse-chemistry",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.5"],
    landing: "revision", // declared G-DELTA: exactly the 48 declared package files re-pin; lessons byte-identical
    pilotDelta: { files: ["rn_2MpXPtNXvn8pQm3r.sme-question-package.json", "rn_2z53qk2CdWrVVc7V.sme-question-package.json", "rn_4SgDJv8rKxpQQSBh.sme-question-package.json", "rn_4tzwS4GZjPybwtkS.sme-question-package.json", "rn_6ZCysv9GnNQmc3w2.sme-question-package.json", "rn_6c2G8nJpFSnQnbcP.sme-question-package.json", "rn_7ZMc3T3J4SJXfNdR.sme-question-package.json", "rn_8Nv33F4dD3kkZnY6.sme-question-package.json", "rn_8T5GfPn2q7sY2YCh.sme-question-package.json", "rn_9J7DQhskyxzhd7CP.sme-question-package.json", "rn_9WM8QhSxmYpGhjqd.sme-question-package.json", "rn_BBGMYy3Yx9Nm4GV3.sme-question-package.json", "rn_BDkhS5vQpRd4hvwf.sme-question-package.json", "rn_BX88twwgffRMgx82.sme-question-package.json", "rn_DGkNCJRcCN4VQ28p.sme-question-package.json", "rn_DrqzYWZMScqGrbWT.sme-question-package.json", "rn_H9chr9BWCfXYW472.sme-question-package.json", "rn_Hkwmd9GSp3gdxxR5.sme-question-package.json", "rn_HqqBFgKRHykMMhbB.sme-question-package.json", "rn_Kd76WccxD9ytSJJC.sme-question-package.json", "rn_MmqCNJfWbtYzRVqT.sme-question-package.json", "rn_N4HX8tqbdhTQcHyS.sme-question-package.json", "rn_QzYRzzmwRxk2gKqV.sme-question-package.json", "rn_S2fg29M7cqvMj5kT.sme-question-package.json", "rn_Syxyh4Fct8KFg8NQ.sme-question-package.json", "rn_T6S7R66N2wSZpWyc.sme-question-package.json", "rn_V3hNWh6QWrbCRHrX.sme-question-package.json", "rn_VvsXMdW3TB37JhWF.sme-question-package.json", "rn_VyXFNyxZHZGkxqTG.sme-question-package.json", "rn_YWDXCCmjfjkJcs6c.sme-question-package.json", "rn_ZWrmDYtNGnmFycPM.sme-question-package.json", "rn_b3XCzdtfQddbJjVf.sme-question-package.json", "rn_bGgYrQXP2tqrYwdV.sme-question-package.json", "rn_bvyrkKqRBMKCRzHM.sme-question-package.json", "rn_by5FDNfkqdBCkmXb.sme-question-package.json", "rn_cTk2cs2h2BKQ3y3B.sme-question-package.json", "rn_dTP52nzhYb96XrJx.sme-question-package.json", "rn_mBqgkpZ3hbSBmWCC.sme-question-package.json", "rn_mbcBZkygY4YpG2bf.sme-question-package.json", "rn_p2FmkrXqZSzFngpg.sme-question-package.json", "rn_pBp5Z5C2RHTKk7Wn.sme-question-package.json", "rn_qb9TBhB6VmnFGjvf.sme-question-package.json", "rn_tvwj4VZ6yFscPJfD.sme-question-package.json", "rn_v5JjfpT6grhtq3QW.sme-question-package.json", "rn_vVdP57QhDYSVfZgy.sme-question-package.json", "rn_vzGMZxqQtWYVWB7h.sme-question-package.json", "rn_xT8XsdJtDX5gNFXj.sme-question-package.json", "rn_xq9jy75y43kDXkvx.sme-question-package.json"] },
    relFor(a) { return a.path; }, // v53+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "p3-interactions-phys-v54": {
    manifest: "hub-import-manifest-v54.json",
    manifest_version: 54,
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 127, "sme-question-package": 127 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the P3 run-002 interactions[] backfill for igcse-physics-19 — import the 173-pack tranche of record at resources commit C 9af45501 (commit A 4a540d90): 99 re-issued packages at sme-question-package/1.5 (generation-union; optional interactions[] check field) carrying 1,320 widget payloads (drag-label 789 / table-fill 458 / sort-match 70 / eq-builder 3) on 264 opted-in modules; ZERO lesson bytes — interactions[] is not a §7 stream token, every per-note stream anchor byte-identical to the prior INT-3 records; cadence law green per opted-in module (5 MCQ checks each); G-CHUNK in report mode (the 409/326/118 budget-drift baseline is grandfathered; the run-003 compression lane flips enforce). Operator directive 'P3 run-002' (Discord DM 2026-11-19 18:54:58Z), trace 29c51c3069283dca7c917c2f7ea18cfe.",
    promo: {
      commit: "9af4550151029be5a275303c53dd3bfc2a49749e",
      tree: "5d7c2b7653233a89058b7402946974a6c77c5cbf",
      parent: "4a540d905a30fe68b4e27fa68e797fec9bd1b88a",
      trace: "29c51c3069283dca7c917c2f7ea18cfe",
    },
    integration_branch: null, // ancestry of record — the run-002 commits are on resources main
    artifact_pin: "4a540d905a30fe68b4e27fa68e797fec9bd1b88a", // commit A — the run-002 source generation pin (fallback; every note carries its embedded pin below)
    artifact_pins_by_note: {"rn_2VnK66PqbvFKdKYt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S7GPh8BBPBbmhYKm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HZM2WRjPPT8Srcxt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_cTk2cs2h2BKQ3y3B":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QVmDs8X4szpds3cP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TWGVV6RXN3Ktqb9h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RvgxXR36425BFMcx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YBWYstSRgM2QPzQq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_R3ptwxGTTvdBFvyP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TsfqyK9BYMtN2Bfd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kb2VkFMdBTbmG33t":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vzGMZxqQtWYVWB7h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_b3XCzdtfQddbJjVf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Syxyh4Fct8KFg8NQ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wTtM2fQVVjntRm64":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mBqgkpZ3hbSBmWCC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_JCfdFrHsCkrmMbFj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T55t3HNsgyZcXZtN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_N4HX8tqbdhTQcHyS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xT8XsdJtDX5gNFXj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VyXFNyxZHZGkxqTG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vXPcH3vS8wv7BFkK":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pWzTTBv3B4yGFfj3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_yj4y972FxCWnDnSg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hkwmd9GSp3gdxxR5":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4tzwS4GZjPybwtkS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mbcBZkygY4YpG2bf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8Nv33F4dD3kkZnY6":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_J7ZcTWyRxRgWQ45R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_FCnWFz9MhgsqnZGM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jVwPmjqHbqQkXcjG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vfmJxw4VQgXKzXF3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MVnFKDMVkswzpmpw":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KpvF2TWr5fYHk2Jz":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_GkJG52NCN98ShGRm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hp2nK8XpN2SmjdQc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_rHKCkt3PTXDBpmJG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3YZNCXSQQqXTT6HR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TM4QVMgXVxs4vbfY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kdRjZHjHcpVZsD3h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jNJ4gTmcHqdFqsNh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V9tPMnX6Hq2XnqcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7Q8M9nVkr2FxCzxd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jXXsc4wt2344BjxX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6M5JB7CjvwdDykMS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_WJD4ZN4kQfzJNSPV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S2fg29M7cqvMj5kT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QzYRzzmwRxk2gKqV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5WvdZNzzhHdjj2Qq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Kd76WccxD9ytSJJC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_gBGX339WBpwyCrFF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DGkNCJRcCN4VQ28p":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3B8JxsSjJvR9B4fk":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sX8yyBxHn8bS7t46":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BX88twwgffRMgx82":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xq9jy75y43kDXkvx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_nzW5ppBTV3ZnfSYY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sf7s7s6bQ2cZv29s":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MMkxbt9y3M3XvXrc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dTP52nzhYb96XrJx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ZWrmDYtNGnmFycPM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qV5R2cKB59bSKD33":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_p2FmkrXqZSzFngpg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_by5FDNfkqdBCkmXb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9WM8QhSxmYpGhjqd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VvsXMdW3TB37JhWF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6ZCysv9GnNQmc3w2":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5g8Dd6y89tkCVJsN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qb9TBhB6VmnFGjvf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_fQSYvKRMDBj3s2Bx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pBp5Z5C2RHTKk7Wn":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T6S7R66N2wSZpWyc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vVdP57QhDYSVfZgy":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_v5JjfpT6grhtq3QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kJg2gwF77vdFZZ2H":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YWDXCCmjfjkJcs6c":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_x5m8QBWxtKvxQ9sx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_w25KHshCMNQWwftj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dgVRCKCwn4rTGxGZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HNXFQt7vM32g6PMv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KTZjJ7sPdDt4tkTH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6478QfpYNQDjZSvt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_XJ8qXfzZJJFKXHnF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Zh6Pw56rjdMkPCD4":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_tvwj4VZ6yFscPJfD":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_y85XYRv5QfgZFQxv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H6ZVkxvdNgYDvfFb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3wZh9qRT7qFJn9QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_t68QRDhwR6r5gxYX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2d6Yb8GwGfRRd6pZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DRQXrcSrmgQ7jcbZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wDdXr5k7gknQ7xJp":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_NdJGQM8BqHmTy7Vg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HqqBFgKRHykMMhbB":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H9chr9BWCfXYW472":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V3hNWh6QWrbCRHrX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9J7DQhskyxzhd7CP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DrqzYWZMScqGrbWT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6c2G8nJpFSnQnbcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MmqCNJfWbtYzRVqT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H2zGfgH76qYV5cmr":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DBGf3WVffDBNDp4R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2MpXPtNXvn8pQm3r":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8T5GfPn2q7sY2YCh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ncFJkGhXFsKrkNkH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2z53qk2CdWrVVc7V":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BBGMYy3Yx9Nm4GV3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BDkhS5vQpRd4hvwf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7ZMc3T3J4SJXfNdR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4SgDJv8rKxpQQSBh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bvyrkKqRBMKCRzHM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bGgYrQXP2tqrYwdV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RpyMnS5nqWSRWXXG":"7d493985c7729f30c2186e7e61a713ceacc96517","rn_k9wr3prcgSBg5vfw":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_pfndTqR6DTJGZ8xQ":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_CpJZQWzbvMcM8fw3":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_5hfYYFrc2XjMJCrq":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_GxNWbSMqkTN4zgZB":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_ZgGMNrRGBKvYxxFf":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_nyV7C6zmyKXWJjKg":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_4zdmGRWTg5ksK44N":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_K3p2R3ykwwvHV9dp":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_gDy2qTkY26r5sMtd":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_2R3NrjGfJJY29Hzv":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_ZCGJsYwy6S6FbbbW":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_Mrfn29ZgQMq8th5P":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_kN63sqWsc9QdHSVx":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_nC3BswtJzYw8k6nX":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_pqp4mfpHzGVtrjTT":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NfCjFmPfmMQ8pQSw":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_8wqvPtsCCh3gdJN5":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_RQK2MW3zRPNNzwtc":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_jzQZQcPRQkJvdYwJ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_zn4NVCRcTSNv8sRZ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_TPDdhwDYsrWgQB7R":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NZ5D2Mx9SXQY98wy":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BcxDP3RzXk3k7rwf":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_64pQyK4tm9P9rdKN":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BFQBSmVz2xFZVsB6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_ynsstfBQngnx2pgq":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PyxMmTd6S9pMDTt6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_WzQZfyNNFFFFghbF":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_gYqbXsJPfrqtg5yQ":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PZZFkywYbmP9bwyh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_FfvmFrDdhSsMk9rm":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_kxw7Ms4Pr7dQJykY":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_z4nNPFw97V9fDkyS":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NgxJhPpm5Zs7kFSz":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_qG9dxcQrRJJVDQf7":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_ws8NtMW3QwCs73Gh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NhRw6hdrVD4vmNJw":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_W3QnDKVK9mMQ3Mhg":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_HKZzkTMztGJvqXCd":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_TPSJT83Gh8nMCcVV":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_hkV9ncw6zTQqrbN5":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_ctTgFb5NSQTSQVSP":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_GVDsPK5gmYw5wqvG":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_8K4rhNpfVqrR8pHF":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_dx62W8M2b3RpDWjM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_25TjVtFjyh6Hmr8X":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_35snKWs7CjH7vshw":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_N74nsXGBw66yzqSf":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_J6rwHvcb9zhBpJCM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_MfKYy7mHFkx7zF9x":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_HhjktGSR32fxhHPW":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_SCPfx5yXVvZQSpgw":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mr7Dpsm3T3mCqmns":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_P8xWkdTw6SrvWYJx":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kTvJN82ZMcTrCypr":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_7Mn6fNZ3mz6pYFkg":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_g66ndvxcyxsTpKPn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_vctGRbxP4NVz34JT":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kxdTzqwVgkFBYVC3":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_6wZc5RHQn4qftvc8":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mf22KJj8JXw3DRHn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_r6HzX8DgQ84bGBMP":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_5VwtXpGcdNVHV2tm":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_vR82ncPDnnyGQ94P":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_p3SDZQRDzPCYhztZ":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_bktjjV5hs9qSQQDS":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_sb9rpDPgVq9JChng":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_xdVXyYb6CH5MyXws":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_9SWwrq7BZFhXQbsT":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_97j6FkgNn87V4vGC":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_Rc5mD3yzSVWknJzx":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_HQhkn6sZhxfKfbj3":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_7kByTFpXspTbVrWf":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tq52Kk7NNvjdsnPx":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_F4DQN5PJR8qD7dbw":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_H8r8FssR6Q3Ks7pc":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_KQ2Z3k364fVw9Gkq":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_6Pp9dDJX4bzTJvHh":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_ppyHPvm5ynFYPsg8":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tnYrJzct8r6GSYfy":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_TbkRRTNgrJZqfkhV":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_VrW4vQKk2VCQ2sQd":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_p8XznQx2MXjbvz38":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_sqCx39VrBpV7b3xJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_4cM2y5tCVYWZ9VMJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_ktPSHfBc5pVkTTj4":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_xKZn9BFkpxpy6pBG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_y9WPd7HxNXd6W7wx":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_vpyY8DrdsZGwBjBX":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_tmY2Kb5JP5h5Vjcf":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_g6D8Vm7wK3vwHhTG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_QFkHfwY9Brn5bhq8":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_djn7QGwpMBj2xb2q":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_8859pDM2R7Y4qVKc":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_dRYCKprDDBys3j4W":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_jzHmr535CQnZvdWC":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_hYbhpMKCjdqM8zQF":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_Bq7qqkK9XXXqnPKZ":"231141d399520f94577de83ea58d23d978972666","rn_SzSKSd7mN4zxw9yd":"231141d399520f94577de83ea58d23d978972666","rn_sMDdXt3jtZzq5k7b":"231141d399520f94577de83ea58d23d978972666","rn_Hm9hzsXmd3k7p72w":"231141d399520f94577de83ea58d23d978972666","rn_4pYc25zm7r569G3H":"231141d399520f94577de83ea58d23d978972666","rn_xtDjSxws2YwbcXng":"231141d399520f94577de83ea58d23d978972666","rn_y8W2TJWjqNdWsDRK":"231141d399520f94577de83ea58d23d978972666","rn_P9fVPZXjF5PsbcfR":"231141d399520f94577de83ea58d23d978972666","rn_nMtV46phMjTP6W3s":"231141d399520f94577de83ea58d23d978972666","rn_t5JpRMQTMvwVBgrK":"231141d399520f94577de83ea58d23d978972666","rn_S9XBhFdwtjPR4ZJd":"231141d399520f94577de83ea58d23d978972666","rn_nm2zgPN9f3S5WnB5":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CPTftXDkhPysSmWM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_tgtnxj2vfCYQqbQy":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_gPNH4hG4sPVYXrDk":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_4TGW9N7YpJ6fqy5W":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_BRnQ2m5bQj36nK3T":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_fw6NFrfWcsgZpNpW":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_DPzwCBzdqcWJHpyQ":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_vVJjCmGbcDY2Ck9G":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_brvXTR6qywMXZxJR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_nKkQDZXgBW9W8DwG":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_2cSGKYqsSGzSm5r7":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CkXqQm5SjVpzmjSM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_sCvWwMvSCq7vf7cR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_QbhsdjdNpgkfQxS6":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_X6gTfQ5T8ytPfDgR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_NNfV9RDRtDq4fKCm":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_qRXSsjyzyZsJnc7k":"7378f2498a76501a907a0bda9724237bd4486663","rn_CGsRy4NGjCQRGgXs":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_sCQKxCPZqCRshTsZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_x2cfFnFT6j99Q25F":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NZDqQdFYGgTTBGjz":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6nfRDC4jtDHbdbqZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_kwZSCXKYc7tWwWsK":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_MkbHy3WPzVJVYhy4":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_2rJ8QxCk32vxKTN3":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_27dbWmcwsCf9k5JW":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6jFtNNZ6G5q86Wbk":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NPzyvfByCy3bwH6f":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_7txVGXxCfkcpWhNg":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_34xmznRtwfxFVBrv":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_3BY6d33PGXMGkgP7":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_fc4RtMw8kkGWFTrq":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_6mmXMQzgwqHvN6yg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_xyy6KxPcBNZs8fYX":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_2dRQSWp7xJJJ7MBj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_ZpkRF2B94q6dBpfN":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_MhjqBYqSPhvcDJHg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_53R93WRgQZvbj4Xj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zFt2dHy9krWbkSKb":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_PJm6gGXDSFg2j4DJ":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_crVHckMJcJw7d56s":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Kv6WmJssTtqT56Pj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_N2VFzZptQZMnYvDp":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Hy9CCn3FFsxHWdp3":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zDcyphC9qpScTM69":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_PN8mKxRDH8y6kkt8":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_t7Fd2kvHYDqjpQqq":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_7Rw9wV7TRTpxsmyV":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_78VnVvwXpYGkNvpQ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_Jg4wDZyJTjK4pd2m":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_6pGX3J3F2CsK9zmb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_d6rhyBC8xRPrNzcB":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_wQyPHSfChQQyF3cb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_8wtzj5Q4NvmC6hCN":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_kV3YBChFYxDBXBXc":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_tFTBtf7Ktxt4hsgJ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_yySm7WrX6RT6F2St":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_4z3tghDn6drwN73n":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_YzQZm2KpP9265K68":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_CpCCPYCRk4WBGrNs":"9c278f619b85b60d65573e80790a3ff261f8fa93"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — untouched prior-generation provenance
    schemas: {
      hub: "/home/z/my-project/scripts/run002-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/run002-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/run002-survivors/hub-import-manifest-v54.json",
      int3: "/home/z/my-project/scripts/run002-survivors/INT-3-p3-interactions-igcse-physics-19.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261120-p3-interactions-physics.json",
    identity: {"notes":127,"lessons":271,"checks":2439,"keyPoints":1296,"distractors":4065,"glossaryTerms":494,"figures":385,"figures_module_mapped":372,"figures_note_level":13,"workedExamples_populated":59,"workedExamples_null":68,"authored_chars_conserved":1505174},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 254,
    note_count: 127,
    wave_count: 13,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.5"],
    landing: "revision", // declared G-DELTA: exactly the 99 declared package files re-pin; lessons byte-identical
    pilotDelta: { files: ["rn_25TjVtFjyh6Hmr8X.sme-question-package.json", "rn_2R3NrjGfJJY29Hzv.sme-question-package.json", "rn_2cSGKYqsSGzSm5r7.sme-question-package.json", "rn_35snKWs7CjH7vshw.sme-question-package.json", "rn_4TGW9N7YpJ6fqy5W.sme-question-package.json", "rn_4cM2y5tCVYWZ9VMJ.sme-question-package.json", "rn_4pYc25zm7r569G3H.sme-question-package.json", "rn_4zdmGRWTg5ksK44N.sme-question-package.json", "rn_5VwtXpGcdNVHV2tm.sme-question-package.json", "rn_64pQyK4tm9P9rdKN.sme-question-package.json", "rn_7Mn6fNZ3mz6pYFkg.sme-question-package.json", "rn_7kByTFpXspTbVrWf.sme-question-package.json", "rn_8859pDM2R7Y4qVKc.sme-question-package.json", "rn_8K4rhNpfVqrR8pHF.sme-question-package.json", "rn_8wqvPtsCCh3gdJN5.sme-question-package.json", "rn_97j6FkgNn87V4vGC.sme-question-package.json", "rn_9SWwrq7BZFhXQbsT.sme-question-package.json", "rn_BRnQ2m5bQj36nK3T.sme-question-package.json", "rn_BcxDP3RzXk3k7rwf.sme-question-package.json", "rn_Bq7qqkK9XXXqnPKZ.sme-question-package.json", "rn_CPTftXDkhPysSmWM.sme-question-package.json", "rn_CkXqQm5SjVpzmjSM.sme-question-package.json", "rn_CpJZQWzbvMcM8fw3.sme-question-package.json", "rn_DPzwCBzdqcWJHpyQ.sme-question-package.json", "rn_FfvmFrDdhSsMk9rm.sme-question-package.json", "rn_GVDsPK5gmYw5wqvG.sme-question-package.json", "rn_HKZzkTMztGJvqXCd.sme-question-package.json", "rn_HQhkn6sZhxfKfbj3.sme-question-package.json", "rn_HhjktGSR32fxhHPW.sme-question-package.json", "rn_Hm9hzsXmd3k7p72w.sme-question-package.json", "rn_J6rwHvcb9zhBpJCM.sme-question-package.json", "rn_K3p2R3ykwwvHV9dp.sme-question-package.json", "rn_MfKYy7mHFkx7zF9x.sme-question-package.json", "rn_Mrfn29ZgQMq8th5P.sme-question-package.json", "rn_N74nsXGBw66yzqSf.sme-question-package.json", "rn_NNfV9RDRtDq4fKCm.sme-question-package.json", "rn_NZ5D2Mx9SXQY98wy.sme-question-package.json", "rn_NfCjFmPfmMQ8pQSw.sme-question-package.json", "rn_NgxJhPpm5Zs7kFSz.sme-question-package.json", "rn_NhRw6hdrVD4vmNJw.sme-question-package.json", "rn_P8xWkdTw6SrvWYJx.sme-question-package.json", "rn_PZZFkywYbmP9bwyh.sme-question-package.json", "rn_PyxMmTd6S9pMDTt6.sme-question-package.json", "rn_QFkHfwY9Brn5bhq8.sme-question-package.json", "rn_Rc5mD3yzSVWknJzx.sme-question-package.json", "rn_RpyMnS5nqWSRWXXG.sme-question-package.json", "rn_SzSKSd7mN4zxw9yd.sme-question-package.json", "rn_TPSJT83Gh8nMCcVV.sme-question-package.json", "rn_TbkRRTNgrJZqfkhV.sme-question-package.json", "rn_W3QnDKVK9mMQ3Mhg.sme-question-package.json", "rn_WzQZfyNNFFFFghbF.sme-question-package.json", "rn_X6gTfQ5T8ytPfDgR.sme-question-package.json", "rn_ZCGJsYwy6S6FbbbW.sme-question-package.json", "rn_bktjjV5hs9qSQQDS.sme-question-package.json", "rn_brvXTR6qywMXZxJR.sme-question-package.json", "rn_ctTgFb5NSQTSQVSP.sme-question-package.json", "rn_dRYCKprDDBys3j4W.sme-question-package.json", "rn_djn7QGwpMBj2xb2q.sme-question-package.json", "rn_dx62W8M2b3RpDWjM.sme-question-package.json", "rn_fw6NFrfWcsgZpNpW.sme-question-package.json", "rn_g6D8Vm7wK3vwHhTG.sme-question-package.json", "rn_gDy2qTkY26r5sMtd.sme-question-package.json", "rn_gPNH4hG4sPVYXrDk.sme-question-package.json", "rn_gYqbXsJPfrqtg5yQ.sme-question-package.json", "rn_hYbhpMKCjdqM8zQF.sme-question-package.json", "rn_hkV9ncw6zTQqrbN5.sme-question-package.json", "rn_jzHmr535CQnZvdWC.sme-question-package.json", "rn_jzQZQcPRQkJvdYwJ.sme-question-package.json", "rn_k9wr3prcgSBg5vfw.sme-question-package.json", "rn_kN63sqWsc9QdHSVx.sme-question-package.json", "rn_kTvJN82ZMcTrCypr.sme-question-package.json", "rn_kxw7Ms4Pr7dQJykY.sme-question-package.json", "rn_mr7Dpsm3T3mCqmns.sme-question-package.json", "rn_nKkQDZXgBW9W8DwG.sme-question-package.json", "rn_nm2zgPN9f3S5WnB5.sme-question-package.json", "rn_nyV7C6zmyKXWJjKg.sme-question-package.json", "rn_p3SDZQRDzPCYhztZ.sme-question-package.json", "rn_ppyHPvm5ynFYPsg8.sme-question-package.json", "rn_pqp4mfpHzGVtrjTT.sme-question-package.json", "rn_qG9dxcQrRJJVDQf7.sme-question-package.json", "rn_r6HzX8DgQ84bGBMP.sme-question-package.json", "rn_sCvWwMvSCq7vf7cR.sme-question-package.json", "rn_sMDdXt3jtZzq5k7b.sme-question-package.json", "rn_sb9rpDPgVq9JChng.sme-question-package.json", "rn_sqCx39VrBpV7b3xJ.sme-question-package.json", "rn_tgtnxj2vfCYQqbQy.sme-question-package.json", "rn_tq52Kk7NNvjdsnPx.sme-question-package.json", "rn_vR82ncPDnnyGQ94P.sme-question-package.json", "rn_vVJjCmGbcDY2Ck9G.sme-question-package.json", "rn_vctGRbxP4NVz34JT.sme-question-package.json", "rn_vpyY8DrdsZGwBjBX.sme-question-package.json", "rn_ws8NtMW3QwCs73Gh.sme-question-package.json", "rn_xKZn9BFkpxpy6pBG.sme-question-package.json", "rn_xdVXyYb6CH5MyXws.sme-question-package.json", "rn_xtDjSxws2YwbcXng.sme-question-package.json", "rn_y8W2TJWjqNdWsDRK.sme-question-package.json", "rn_ynsstfBQngnx2pgq.sme-question-package.json", "rn_z4nNPFw97V9fDkyS.sme-question-package.json", "rn_zn4NVCRcTSNv8sRZ.sme-question-package.json"] },
    relFor(a) { return a.path; }, // v53+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "p3-interactions-bio-v55": {
    manifest: "hub-import-manifest-v55.json",
    manifest_version: 55,
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 44, "sme-question-package": 44 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the P3 run-002 interactions[] backfill for igcse-biology-19 — import the 173-pack tranche of record at resources commit C 9af45501 (commit A 4a540d90): 26 re-issued packages at sme-question-package/1.5 (generation-union; optional interactions[] check field) carrying 1,320 widget payloads (drag-label 789 / table-fill 458 / sort-match 70 / eq-builder 3) on 264 opted-in modules; ZERO lesson bytes — interactions[] is not a §7 stream token, every per-note stream anchor byte-identical to the prior INT-3 records; cadence law green per opted-in module (5 MCQ checks each); G-CHUNK in report mode (the 409/326/118 budget-drift baseline is grandfathered; the run-003 compression lane flips enforce). Operator directive 'P3 run-002' (Discord DM 2026-11-19 18:54:58Z), trace 29c51c3069283dca7c917c2f7ea18cfe.",
    promo: {
      commit: "9af4550151029be5a275303c53dd3bfc2a49749e",
      tree: "5d7c2b7653233a89058b7402946974a6c77c5cbf",
      parent: "4a540d905a30fe68b4e27fa68e797fec9bd1b88a",
      trace: "29c51c3069283dca7c917c2f7ea18cfe",
    },
    integration_branch: null, // ancestry of record — the run-002 commits are on resources main
    artifact_pin: "4a540d905a30fe68b4e27fa68e797fec9bd1b88a", // commit A — the run-002 source generation pin (fallback; every note carries its embedded pin below)
    artifact_pins_by_note: {"rn_2VnK66PqbvFKdKYt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S7GPh8BBPBbmhYKm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HZM2WRjPPT8Srcxt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_cTk2cs2h2BKQ3y3B":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QVmDs8X4szpds3cP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TWGVV6RXN3Ktqb9h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RvgxXR36425BFMcx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YBWYstSRgM2QPzQq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_R3ptwxGTTvdBFvyP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TsfqyK9BYMtN2Bfd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kb2VkFMdBTbmG33t":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vzGMZxqQtWYVWB7h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_b3XCzdtfQddbJjVf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Syxyh4Fct8KFg8NQ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wTtM2fQVVjntRm64":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mBqgkpZ3hbSBmWCC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_JCfdFrHsCkrmMbFj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T55t3HNsgyZcXZtN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_N4HX8tqbdhTQcHyS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xT8XsdJtDX5gNFXj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VyXFNyxZHZGkxqTG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vXPcH3vS8wv7BFkK":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pWzTTBv3B4yGFfj3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_yj4y972FxCWnDnSg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hkwmd9GSp3gdxxR5":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4tzwS4GZjPybwtkS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mbcBZkygY4YpG2bf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8Nv33F4dD3kkZnY6":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_J7ZcTWyRxRgWQ45R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_FCnWFz9MhgsqnZGM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jVwPmjqHbqQkXcjG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vfmJxw4VQgXKzXF3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MVnFKDMVkswzpmpw":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KpvF2TWr5fYHk2Jz":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_GkJG52NCN98ShGRm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hp2nK8XpN2SmjdQc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_rHKCkt3PTXDBpmJG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3YZNCXSQQqXTT6HR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TM4QVMgXVxs4vbfY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kdRjZHjHcpVZsD3h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jNJ4gTmcHqdFqsNh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V9tPMnX6Hq2XnqcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7Q8M9nVkr2FxCzxd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jXXsc4wt2344BjxX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6M5JB7CjvwdDykMS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_WJD4ZN4kQfzJNSPV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S2fg29M7cqvMj5kT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QzYRzzmwRxk2gKqV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5WvdZNzzhHdjj2Qq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Kd76WccxD9ytSJJC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_gBGX339WBpwyCrFF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DGkNCJRcCN4VQ28p":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3B8JxsSjJvR9B4fk":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sX8yyBxHn8bS7t46":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BX88twwgffRMgx82":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xq9jy75y43kDXkvx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_nzW5ppBTV3ZnfSYY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sf7s7s6bQ2cZv29s":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MMkxbt9y3M3XvXrc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dTP52nzhYb96XrJx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ZWrmDYtNGnmFycPM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qV5R2cKB59bSKD33":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_p2FmkrXqZSzFngpg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_by5FDNfkqdBCkmXb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9WM8QhSxmYpGhjqd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VvsXMdW3TB37JhWF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6ZCysv9GnNQmc3w2":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5g8Dd6y89tkCVJsN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qb9TBhB6VmnFGjvf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_fQSYvKRMDBj3s2Bx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pBp5Z5C2RHTKk7Wn":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T6S7R66N2wSZpWyc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vVdP57QhDYSVfZgy":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_v5JjfpT6grhtq3QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kJg2gwF77vdFZZ2H":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YWDXCCmjfjkJcs6c":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_x5m8QBWxtKvxQ9sx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_w25KHshCMNQWwftj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dgVRCKCwn4rTGxGZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HNXFQt7vM32g6PMv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KTZjJ7sPdDt4tkTH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6478QfpYNQDjZSvt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_XJ8qXfzZJJFKXHnF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Zh6Pw56rjdMkPCD4":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_tvwj4VZ6yFscPJfD":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_y85XYRv5QfgZFQxv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H6ZVkxvdNgYDvfFb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3wZh9qRT7qFJn9QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_t68QRDhwR6r5gxYX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2d6Yb8GwGfRRd6pZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DRQXrcSrmgQ7jcbZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wDdXr5k7gknQ7xJp":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_NdJGQM8BqHmTy7Vg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HqqBFgKRHykMMhbB":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H9chr9BWCfXYW472":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V3hNWh6QWrbCRHrX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9J7DQhskyxzhd7CP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DrqzYWZMScqGrbWT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6c2G8nJpFSnQnbcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MmqCNJfWbtYzRVqT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H2zGfgH76qYV5cmr":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DBGf3WVffDBNDp4R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2MpXPtNXvn8pQm3r":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8T5GfPn2q7sY2YCh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ncFJkGhXFsKrkNkH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2z53qk2CdWrVVc7V":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BBGMYy3Yx9Nm4GV3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BDkhS5vQpRd4hvwf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7ZMc3T3J4SJXfNdR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4SgDJv8rKxpQQSBh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bvyrkKqRBMKCRzHM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bGgYrQXP2tqrYwdV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RpyMnS5nqWSRWXXG":"7d493985c7729f30c2186e7e61a713ceacc96517","rn_k9wr3prcgSBg5vfw":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_pfndTqR6DTJGZ8xQ":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_CpJZQWzbvMcM8fw3":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_5hfYYFrc2XjMJCrq":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_GxNWbSMqkTN4zgZB":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_ZgGMNrRGBKvYxxFf":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_nyV7C6zmyKXWJjKg":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_4zdmGRWTg5ksK44N":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_K3p2R3ykwwvHV9dp":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_gDy2qTkY26r5sMtd":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_2R3NrjGfJJY29Hzv":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_ZCGJsYwy6S6FbbbW":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_Mrfn29ZgQMq8th5P":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_kN63sqWsc9QdHSVx":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_nC3BswtJzYw8k6nX":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_pqp4mfpHzGVtrjTT":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NfCjFmPfmMQ8pQSw":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_8wqvPtsCCh3gdJN5":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_RQK2MW3zRPNNzwtc":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_jzQZQcPRQkJvdYwJ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_zn4NVCRcTSNv8sRZ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_TPDdhwDYsrWgQB7R":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NZ5D2Mx9SXQY98wy":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BcxDP3RzXk3k7rwf":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_64pQyK4tm9P9rdKN":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BFQBSmVz2xFZVsB6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_ynsstfBQngnx2pgq":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PyxMmTd6S9pMDTt6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_WzQZfyNNFFFFghbF":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_gYqbXsJPfrqtg5yQ":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PZZFkywYbmP9bwyh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_FfvmFrDdhSsMk9rm":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_kxw7Ms4Pr7dQJykY":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_z4nNPFw97V9fDkyS":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NgxJhPpm5Zs7kFSz":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_qG9dxcQrRJJVDQf7":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_ws8NtMW3QwCs73Gh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NhRw6hdrVD4vmNJw":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_W3QnDKVK9mMQ3Mhg":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_HKZzkTMztGJvqXCd":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_TPSJT83Gh8nMCcVV":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_hkV9ncw6zTQqrbN5":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_ctTgFb5NSQTSQVSP":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_GVDsPK5gmYw5wqvG":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_8K4rhNpfVqrR8pHF":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_dx62W8M2b3RpDWjM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_25TjVtFjyh6Hmr8X":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_35snKWs7CjH7vshw":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_N74nsXGBw66yzqSf":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_J6rwHvcb9zhBpJCM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_MfKYy7mHFkx7zF9x":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_HhjktGSR32fxhHPW":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_SCPfx5yXVvZQSpgw":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mr7Dpsm3T3mCqmns":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_P8xWkdTw6SrvWYJx":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kTvJN82ZMcTrCypr":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_7Mn6fNZ3mz6pYFkg":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_g66ndvxcyxsTpKPn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_vctGRbxP4NVz34JT":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kxdTzqwVgkFBYVC3":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_6wZc5RHQn4qftvc8":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mf22KJj8JXw3DRHn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_r6HzX8DgQ84bGBMP":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_5VwtXpGcdNVHV2tm":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_vR82ncPDnnyGQ94P":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_p3SDZQRDzPCYhztZ":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_bktjjV5hs9qSQQDS":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_sb9rpDPgVq9JChng":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_xdVXyYb6CH5MyXws":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_9SWwrq7BZFhXQbsT":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_97j6FkgNn87V4vGC":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_Rc5mD3yzSVWknJzx":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_HQhkn6sZhxfKfbj3":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_7kByTFpXspTbVrWf":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tq52Kk7NNvjdsnPx":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_F4DQN5PJR8qD7dbw":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_H8r8FssR6Q3Ks7pc":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_KQ2Z3k364fVw9Gkq":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_6Pp9dDJX4bzTJvHh":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_ppyHPvm5ynFYPsg8":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tnYrJzct8r6GSYfy":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_TbkRRTNgrJZqfkhV":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_VrW4vQKk2VCQ2sQd":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_p8XznQx2MXjbvz38":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_sqCx39VrBpV7b3xJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_4cM2y5tCVYWZ9VMJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_ktPSHfBc5pVkTTj4":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_xKZn9BFkpxpy6pBG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_y9WPd7HxNXd6W7wx":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_vpyY8DrdsZGwBjBX":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_tmY2Kb5JP5h5Vjcf":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_g6D8Vm7wK3vwHhTG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_QFkHfwY9Brn5bhq8":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_djn7QGwpMBj2xb2q":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_8859pDM2R7Y4qVKc":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_dRYCKprDDBys3j4W":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_jzHmr535CQnZvdWC":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_hYbhpMKCjdqM8zQF":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_Bq7qqkK9XXXqnPKZ":"231141d399520f94577de83ea58d23d978972666","rn_SzSKSd7mN4zxw9yd":"231141d399520f94577de83ea58d23d978972666","rn_sMDdXt3jtZzq5k7b":"231141d399520f94577de83ea58d23d978972666","rn_Hm9hzsXmd3k7p72w":"231141d399520f94577de83ea58d23d978972666","rn_4pYc25zm7r569G3H":"231141d399520f94577de83ea58d23d978972666","rn_xtDjSxws2YwbcXng":"231141d399520f94577de83ea58d23d978972666","rn_y8W2TJWjqNdWsDRK":"231141d399520f94577de83ea58d23d978972666","rn_P9fVPZXjF5PsbcfR":"231141d399520f94577de83ea58d23d978972666","rn_nMtV46phMjTP6W3s":"231141d399520f94577de83ea58d23d978972666","rn_t5JpRMQTMvwVBgrK":"231141d399520f94577de83ea58d23d978972666","rn_S9XBhFdwtjPR4ZJd":"231141d399520f94577de83ea58d23d978972666","rn_nm2zgPN9f3S5WnB5":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CPTftXDkhPysSmWM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_tgtnxj2vfCYQqbQy":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_gPNH4hG4sPVYXrDk":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_4TGW9N7YpJ6fqy5W":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_BRnQ2m5bQj36nK3T":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_fw6NFrfWcsgZpNpW":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_DPzwCBzdqcWJHpyQ":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_vVJjCmGbcDY2Ck9G":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_brvXTR6qywMXZxJR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_nKkQDZXgBW9W8DwG":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_2cSGKYqsSGzSm5r7":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CkXqQm5SjVpzmjSM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_sCvWwMvSCq7vf7cR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_QbhsdjdNpgkfQxS6":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_X6gTfQ5T8ytPfDgR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_NNfV9RDRtDq4fKCm":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_qRXSsjyzyZsJnc7k":"7378f2498a76501a907a0bda9724237bd4486663","rn_CGsRy4NGjCQRGgXs":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_sCQKxCPZqCRshTsZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_x2cfFnFT6j99Q25F":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NZDqQdFYGgTTBGjz":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6nfRDC4jtDHbdbqZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_kwZSCXKYc7tWwWsK":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_MkbHy3WPzVJVYhy4":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_2rJ8QxCk32vxKTN3":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_27dbWmcwsCf9k5JW":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6jFtNNZ6G5q86Wbk":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NPzyvfByCy3bwH6f":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_7txVGXxCfkcpWhNg":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_34xmznRtwfxFVBrv":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_3BY6d33PGXMGkgP7":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_fc4RtMw8kkGWFTrq":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_6mmXMQzgwqHvN6yg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_xyy6KxPcBNZs8fYX":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_2dRQSWp7xJJJ7MBj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_ZpkRF2B94q6dBpfN":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_MhjqBYqSPhvcDJHg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_53R93WRgQZvbj4Xj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zFt2dHy9krWbkSKb":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_PJm6gGXDSFg2j4DJ":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_crVHckMJcJw7d56s":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Kv6WmJssTtqT56Pj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_N2VFzZptQZMnYvDp":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Hy9CCn3FFsxHWdp3":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zDcyphC9qpScTM69":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_PN8mKxRDH8y6kkt8":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_t7Fd2kvHYDqjpQqq":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_7Rw9wV7TRTpxsmyV":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_78VnVvwXpYGkNvpQ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_Jg4wDZyJTjK4pd2m":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_6pGX3J3F2CsK9zmb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_d6rhyBC8xRPrNzcB":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_wQyPHSfChQQyF3cb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_8wtzj5Q4NvmC6hCN":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_kV3YBChFYxDBXBXc":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_tFTBtf7Ktxt4hsgJ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_yySm7WrX6RT6F2St":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_4z3tghDn6drwN73n":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_YzQZm2KpP9265K68":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_CpCCPYCRk4WBGrNs":"9c278f619b85b60d65573e80790a3ff261f8fa93"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — untouched prior-generation provenance
    schemas: {
      hub: "/home/z/my-project/scripts/run002-survivors/schema/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/run002-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/run002-survivors/hub-import-manifest-v55.json",
      int3: "/home/z/my-project/scripts/run002-survivors/INT-3-p3-interactions-igcse-biology-19.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261120-p3-interactions-biology.json",
    identity: {"notes":44,"lessons":85,"checks":765,"keyPoints":400,"distractors":1275,"glossaryTerms":155,"figures":97,"figures_module_mapped":93,"figures_note_level":4,"workedExamples_populated":1,"workedExamples_null":43,"authored_chars_conserved":453238},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 88,
    note_count: 44,
    wave_count: 4,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.5"],
    landing: "revision", // declared G-DELTA: exactly the 26 declared package files re-pin; lessons byte-identical
    pilotDelta: { files: ["rn_27dbWmcwsCf9k5JW.sme-question-package.json", "rn_2dRQSWp7xJJJ7MBj.sme-question-package.json", "rn_34xmznRtwfxFVBrv.sme-question-package.json", "rn_6mmXMQzgwqHvN6yg.sme-question-package.json", "rn_6pGX3J3F2CsK9zmb.sme-question-package.json", "rn_7Rw9wV7TRTpxsmyV.sme-question-package.json", "rn_7txVGXxCfkcpWhNg.sme-question-package.json", "rn_CpCCPYCRk4WBGrNs.sme-question-package.json", "rn_Hy9CCn3FFsxHWdp3.sme-question-package.json", "rn_Jg4wDZyJTjK4pd2m.sme-question-package.json", "rn_Kv6WmJssTtqT56Pj.sme-question-package.json", "rn_MhjqBYqSPhvcDJHg.sme-question-package.json", "rn_MkbHy3WPzVJVYhy4.sme-question-package.json", "rn_N2VFzZptQZMnYvDp.sme-question-package.json", "rn_NPzyvfByCy3bwH6f.sme-question-package.json", "rn_PJm6gGXDSFg2j4DJ.sme-question-package.json", "rn_PN8mKxRDH8y6kkt8.sme-question-package.json", "rn_ZpkRF2B94q6dBpfN.sme-question-package.json", "rn_crVHckMJcJw7d56s.sme-question-package.json", "rn_fc4RtMw8kkGWFTrq.sme-question-package.json", "rn_kV3YBChFYxDBXBXc.sme-question-package.json", "rn_tFTBtf7Ktxt4hsgJ.sme-question-package.json", "rn_wQyPHSfChQQyF3cb.sme-question-package.json", "rn_yySm7WrX6RT6F2St.sme-question-package.json", "rn_zDcyphC9qpScTM69.sme-question-package.json", "rn_zFt2dHy9krWbkSKb.sme-question-package.json"] },
    relFor(a) { return a.path; }, // v53+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "p3-compression-phys-v57": {
    chunk_law: "enforce", // the run-003 enforce flip — G-CHUNK fail-closed at violations === 0
    manifest: "hub-import-manifest-v57.json",
    manifest_version: 57,
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 127, "sme-question-package": 127 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the P3 run-003 beat-compression lane for igcse-physics-19 — import the compression tranche of record at resources commit E ed529fcc (commit D d32a96d9): 119 compressed lessons + 0 re-derived packages (the 4 configuration sort-match checks re-derived under the strict thousands-grouping gate via the KIND_PRIORITY fallback, PR #1138 review follow-up aa23d6a9); the 853 over-budget beats hand-authored to law (bridge/opener/beat <= 45w, key points <= 30w) and every compressed note's §7 stream anchor re-pinned; G-CHUNK in ENFORCE mode — fail-closed at violations === 0 (the run-001/002 baseline 409/326/118 retires here). Operator directive 'run-003' (Discord DM 2026-11-20 04:06:17Z), trace a7d483b00dfcd098f78245352f0ff1e3.",
    promo: {
      commit: "ed529fccf5d6dcbd10c01797a78e105996ec4df5",
      tree: "43740593d71db6d67dc53a6c691ba9f898f4bf20",
      parent: "d32a96d958d1c41614eb32c0fda177a0b5b2a451",
      trace: "a7d483b00dfcd098f78245352f0ff1e3",
    },
    integration_branch: null, // ancestry of record — the run-003 commits are on resources main
    artifact_pin: "d32a96d958d1c41614eb32c0fda177a0b5b2a451", // commit D — the run-003 compression source pin (fallback; every note carries its embedded pin below)
    artifact_pins_by_note: {"rn_2VnK66PqbvFKdKYt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S7GPh8BBPBbmhYKm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HZM2WRjPPT8Srcxt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_cTk2cs2h2BKQ3y3B":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QVmDs8X4szpds3cP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TWGVV6RXN3Ktqb9h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RvgxXR36425BFMcx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YBWYstSRgM2QPzQq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_R3ptwxGTTvdBFvyP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TsfqyK9BYMtN2Bfd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kb2VkFMdBTbmG33t":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vzGMZxqQtWYVWB7h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_b3XCzdtfQddbJjVf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Syxyh4Fct8KFg8NQ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wTtM2fQVVjntRm64":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mBqgkpZ3hbSBmWCC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_JCfdFrHsCkrmMbFj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T55t3HNsgyZcXZtN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_N4HX8tqbdhTQcHyS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xT8XsdJtDX5gNFXj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VyXFNyxZHZGkxqTG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vXPcH3vS8wv7BFkK":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pWzTTBv3B4yGFfj3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_yj4y972FxCWnDnSg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hkwmd9GSp3gdxxR5":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4tzwS4GZjPybwtkS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mbcBZkygY4YpG2bf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8Nv33F4dD3kkZnY6":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_J7ZcTWyRxRgWQ45R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_FCnWFz9MhgsqnZGM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jVwPmjqHbqQkXcjG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vfmJxw4VQgXKzXF3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MVnFKDMVkswzpmpw":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KpvF2TWr5fYHk2Jz":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_GkJG52NCN98ShGRm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hp2nK8XpN2SmjdQc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_rHKCkt3PTXDBpmJG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3YZNCXSQQqXTT6HR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TM4QVMgXVxs4vbfY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kdRjZHjHcpVZsD3h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jNJ4gTmcHqdFqsNh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V9tPMnX6Hq2XnqcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7Q8M9nVkr2FxCzxd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jXXsc4wt2344BjxX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6M5JB7CjvwdDykMS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_WJD4ZN4kQfzJNSPV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S2fg29M7cqvMj5kT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QzYRzzmwRxk2gKqV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5WvdZNzzhHdjj2Qq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Kd76WccxD9ytSJJC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_gBGX339WBpwyCrFF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DGkNCJRcCN4VQ28p":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3B8JxsSjJvR9B4fk":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sX8yyBxHn8bS7t46":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BX88twwgffRMgx82":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xq9jy75y43kDXkvx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_nzW5ppBTV3ZnfSYY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sf7s7s6bQ2cZv29s":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MMkxbt9y3M3XvXrc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dTP52nzhYb96XrJx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ZWrmDYtNGnmFycPM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qV5R2cKB59bSKD33":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_p2FmkrXqZSzFngpg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_by5FDNfkqdBCkmXb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9WM8QhSxmYpGhjqd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VvsXMdW3TB37JhWF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6ZCysv9GnNQmc3w2":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5g8Dd6y89tkCVJsN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qb9TBhB6VmnFGjvf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_fQSYvKRMDBj3s2Bx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pBp5Z5C2RHTKk7Wn":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T6S7R66N2wSZpWyc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vVdP57QhDYSVfZgy":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_v5JjfpT6grhtq3QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kJg2gwF77vdFZZ2H":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YWDXCCmjfjkJcs6c":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_x5m8QBWxtKvxQ9sx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_w25KHshCMNQWwftj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dgVRCKCwn4rTGxGZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HNXFQt7vM32g6PMv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KTZjJ7sPdDt4tkTH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6478QfpYNQDjZSvt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_XJ8qXfzZJJFKXHnF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Zh6Pw56rjdMkPCD4":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_tvwj4VZ6yFscPJfD":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_y85XYRv5QfgZFQxv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H6ZVkxvdNgYDvfFb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3wZh9qRT7qFJn9QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_t68QRDhwR6r5gxYX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2d6Yb8GwGfRRd6pZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DRQXrcSrmgQ7jcbZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wDdXr5k7gknQ7xJp":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_NdJGQM8BqHmTy7Vg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HqqBFgKRHykMMhbB":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H9chr9BWCfXYW472":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V3hNWh6QWrbCRHrX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9J7DQhskyxzhd7CP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DrqzYWZMScqGrbWT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6c2G8nJpFSnQnbcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MmqCNJfWbtYzRVqT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H2zGfgH76qYV5cmr":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DBGf3WVffDBNDp4R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2MpXPtNXvn8pQm3r":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8T5GfPn2q7sY2YCh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ncFJkGhXFsKrkNkH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2z53qk2CdWrVVc7V":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BBGMYy3Yx9Nm4GV3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BDkhS5vQpRd4hvwf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7ZMc3T3J4SJXfNdR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4SgDJv8rKxpQQSBh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bvyrkKqRBMKCRzHM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bGgYrQXP2tqrYwdV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RpyMnS5nqWSRWXXG":"7d493985c7729f30c2186e7e61a713ceacc96517","rn_k9wr3prcgSBg5vfw":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_pfndTqR6DTJGZ8xQ":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_CpJZQWzbvMcM8fw3":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_5hfYYFrc2XjMJCrq":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_GxNWbSMqkTN4zgZB":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_ZgGMNrRGBKvYxxFf":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_nyV7C6zmyKXWJjKg":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_4zdmGRWTg5ksK44N":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_K3p2R3ykwwvHV9dp":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_gDy2qTkY26r5sMtd":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_2R3NrjGfJJY29Hzv":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_ZCGJsYwy6S6FbbbW":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_Mrfn29ZgQMq8th5P":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_kN63sqWsc9QdHSVx":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_nC3BswtJzYw8k6nX":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_pqp4mfpHzGVtrjTT":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NfCjFmPfmMQ8pQSw":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_8wqvPtsCCh3gdJN5":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_RQK2MW3zRPNNzwtc":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_jzQZQcPRQkJvdYwJ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_zn4NVCRcTSNv8sRZ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_TPDdhwDYsrWgQB7R":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NZ5D2Mx9SXQY98wy":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BcxDP3RzXk3k7rwf":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_64pQyK4tm9P9rdKN":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BFQBSmVz2xFZVsB6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_ynsstfBQngnx2pgq":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PyxMmTd6S9pMDTt6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_WzQZfyNNFFFFghbF":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_gYqbXsJPfrqtg5yQ":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PZZFkywYbmP9bwyh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_FfvmFrDdhSsMk9rm":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_kxw7Ms4Pr7dQJykY":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_z4nNPFw97V9fDkyS":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NgxJhPpm5Zs7kFSz":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_qG9dxcQrRJJVDQf7":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_ws8NtMW3QwCs73Gh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NhRw6hdrVD4vmNJw":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_W3QnDKVK9mMQ3Mhg":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_HKZzkTMztGJvqXCd":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_TPSJT83Gh8nMCcVV":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_hkV9ncw6zTQqrbN5":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_ctTgFb5NSQTSQVSP":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_GVDsPK5gmYw5wqvG":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_8K4rhNpfVqrR8pHF":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_dx62W8M2b3RpDWjM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_25TjVtFjyh6Hmr8X":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_35snKWs7CjH7vshw":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_N74nsXGBw66yzqSf":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_J6rwHvcb9zhBpJCM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_MfKYy7mHFkx7zF9x":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_HhjktGSR32fxhHPW":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_SCPfx5yXVvZQSpgw":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mr7Dpsm3T3mCqmns":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_P8xWkdTw6SrvWYJx":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kTvJN82ZMcTrCypr":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_7Mn6fNZ3mz6pYFkg":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_g66ndvxcyxsTpKPn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_vctGRbxP4NVz34JT":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kxdTzqwVgkFBYVC3":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_6wZc5RHQn4qftvc8":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mf22KJj8JXw3DRHn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_r6HzX8DgQ84bGBMP":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_5VwtXpGcdNVHV2tm":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_vR82ncPDnnyGQ94P":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_p3SDZQRDzPCYhztZ":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_bktjjV5hs9qSQQDS":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_sb9rpDPgVq9JChng":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_xdVXyYb6CH5MyXws":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_9SWwrq7BZFhXQbsT":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_97j6FkgNn87V4vGC":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_Rc5mD3yzSVWknJzx":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_HQhkn6sZhxfKfbj3":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_7kByTFpXspTbVrWf":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tq52Kk7NNvjdsnPx":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_F4DQN5PJR8qD7dbw":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_H8r8FssR6Q3Ks7pc":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_KQ2Z3k364fVw9Gkq":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_6Pp9dDJX4bzTJvHh":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_ppyHPvm5ynFYPsg8":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tnYrJzct8r6GSYfy":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_TbkRRTNgrJZqfkhV":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_VrW4vQKk2VCQ2sQd":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_p8XznQx2MXjbvz38":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_sqCx39VrBpV7b3xJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_4cM2y5tCVYWZ9VMJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_ktPSHfBc5pVkTTj4":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_xKZn9BFkpxpy6pBG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_y9WPd7HxNXd6W7wx":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_vpyY8DrdsZGwBjBX":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_tmY2Kb5JP5h5Vjcf":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_g6D8Vm7wK3vwHhTG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_QFkHfwY9Brn5bhq8":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_djn7QGwpMBj2xb2q":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_8859pDM2R7Y4qVKc":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_dRYCKprDDBys3j4W":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_jzHmr535CQnZvdWC":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_hYbhpMKCjdqM8zQF":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_Bq7qqkK9XXXqnPKZ":"231141d399520f94577de83ea58d23d978972666","rn_SzSKSd7mN4zxw9yd":"231141d399520f94577de83ea58d23d978972666","rn_sMDdXt3jtZzq5k7b":"231141d399520f94577de83ea58d23d978972666","rn_Hm9hzsXmd3k7p72w":"231141d399520f94577de83ea58d23d978972666","rn_4pYc25zm7r569G3H":"231141d399520f94577de83ea58d23d978972666","rn_xtDjSxws2YwbcXng":"231141d399520f94577de83ea58d23d978972666","rn_y8W2TJWjqNdWsDRK":"231141d399520f94577de83ea58d23d978972666","rn_P9fVPZXjF5PsbcfR":"231141d399520f94577de83ea58d23d978972666","rn_nMtV46phMjTP6W3s":"231141d399520f94577de83ea58d23d978972666","rn_t5JpRMQTMvwVBgrK":"231141d399520f94577de83ea58d23d978972666","rn_S9XBhFdwtjPR4ZJd":"231141d399520f94577de83ea58d23d978972666","rn_nm2zgPN9f3S5WnB5":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CPTftXDkhPysSmWM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_tgtnxj2vfCYQqbQy":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_gPNH4hG4sPVYXrDk":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_4TGW9N7YpJ6fqy5W":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_BRnQ2m5bQj36nK3T":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_fw6NFrfWcsgZpNpW":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_DPzwCBzdqcWJHpyQ":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_vVJjCmGbcDY2Ck9G":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_brvXTR6qywMXZxJR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_nKkQDZXgBW9W8DwG":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_2cSGKYqsSGzSm5r7":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CkXqQm5SjVpzmjSM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_sCvWwMvSCq7vf7cR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_QbhsdjdNpgkfQxS6":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_X6gTfQ5T8ytPfDgR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_NNfV9RDRtDq4fKCm":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_qRXSsjyzyZsJnc7k":"7378f2498a76501a907a0bda9724237bd4486663","rn_CGsRy4NGjCQRGgXs":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_sCQKxCPZqCRshTsZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_x2cfFnFT6j99Q25F":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NZDqQdFYGgTTBGjz":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6nfRDC4jtDHbdbqZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_kwZSCXKYc7tWwWsK":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_MkbHy3WPzVJVYhy4":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_2rJ8QxCk32vxKTN3":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_27dbWmcwsCf9k5JW":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6jFtNNZ6G5q86Wbk":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NPzyvfByCy3bwH6f":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_7txVGXxCfkcpWhNg":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_34xmznRtwfxFVBrv":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_3BY6d33PGXMGkgP7":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_fc4RtMw8kkGWFTrq":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_6mmXMQzgwqHvN6yg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_xyy6KxPcBNZs8fYX":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_2dRQSWp7xJJJ7MBj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_ZpkRF2B94q6dBpfN":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_MhjqBYqSPhvcDJHg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_53R93WRgQZvbj4Xj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zFt2dHy9krWbkSKb":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_PJm6gGXDSFg2j4DJ":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_crVHckMJcJw7d56s":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Kv6WmJssTtqT56Pj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_N2VFzZptQZMnYvDp":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Hy9CCn3FFsxHWdp3":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zDcyphC9qpScTM69":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_PN8mKxRDH8y6kkt8":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_t7Fd2kvHYDqjpQqq":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_7Rw9wV7TRTpxsmyV":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_78VnVvwXpYGkNvpQ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_Jg4wDZyJTjK4pd2m":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_6pGX3J3F2CsK9zmb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_d6rhyBC8xRPrNzcB":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_wQyPHSfChQQyF3cb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_8wtzj5Q4NvmC6hCN":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_kV3YBChFYxDBXBXc":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_tFTBtf7Ktxt4hsgJ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_yySm7WrX6RT6F2St":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_4z3tghDn6drwN73n":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_YzQZm2KpP9265K68":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_CpCCPYCRk4WBGrNs":"9c278f619b85b60d65573e80790a3ff261f8fa93"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — untouched prior-generation provenance
    schemas: {
      hub: "/home/z/my-project/scripts/run002-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/run002-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/run003-survivors/hub-import-manifest-v57.json",
      int3: "/home/z/my-project/scripts/run003-survivors/INT-3-transform-record-p3-compression-igcse-physics-19.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261120-p3-compression-physics.json",
    identity: {"notes":127,"lessons":271,"checks":2439,"keyPoints":1296,"distractors":4065,"glossaryTerms":494,"figures":385,"figures_module_mapped":372,"figures_note_level":13,"workedExamples_populated":59,"workedExamples_null":68,"authored_chars_conserved":1483255},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 254,
    note_count: 127,
    wave_count: 13,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.5"],
    landing: "revision", // declared G-DELTA: exactly the 119 declared files re-pin (119 compressed lessons + 0 re-derived packages); everything else byte-identical
    pilotDelta: { files: ["rn_25TjVtFjyh6Hmr8X.hub-lesson-import.json", "rn_2R3NrjGfJJY29Hzv.hub-lesson-import.json", "rn_2cSGKYqsSGzSm5r7.hub-lesson-import.json", "rn_35snKWs7CjH7vshw.hub-lesson-import.json", "rn_4TGW9N7YpJ6fqy5W.hub-lesson-import.json", "rn_4cM2y5tCVYWZ9VMJ.hub-lesson-import.json", "rn_4pYc25zm7r569G3H.hub-lesson-import.json", "rn_4zdmGRWTg5ksK44N.hub-lesson-import.json", "rn_5VwtXpGcdNVHV2tm.hub-lesson-import.json", "rn_64pQyK4tm9P9rdKN.hub-lesson-import.json", "rn_6Pp9dDJX4bzTJvHh.hub-lesson-import.json", "rn_6wZc5RHQn4qftvc8.hub-lesson-import.json", "rn_7kByTFpXspTbVrWf.hub-lesson-import.json", "rn_8859pDM2R7Y4qVKc.hub-lesson-import.json", "rn_8K4rhNpfVqrR8pHF.hub-lesson-import.json", "rn_8wqvPtsCCh3gdJN5.hub-lesson-import.json", "rn_97j6FkgNn87V4vGC.hub-lesson-import.json", "rn_9SWwrq7BZFhXQbsT.hub-lesson-import.json", "rn_BFQBSmVz2xFZVsB6.hub-lesson-import.json", "rn_BRnQ2m5bQj36nK3T.hub-lesson-import.json", "rn_BcxDP3RzXk3k7rwf.hub-lesson-import.json", "rn_Bq7qqkK9XXXqnPKZ.hub-lesson-import.json", "rn_CPTftXDkhPysSmWM.hub-lesson-import.json", "rn_CkXqQm5SjVpzmjSM.hub-lesson-import.json", "rn_CpJZQWzbvMcM8fw3.hub-lesson-import.json", "rn_DPzwCBzdqcWJHpyQ.hub-lesson-import.json", "rn_F4DQN5PJR8qD7dbw.hub-lesson-import.json", "rn_FfvmFrDdhSsMk9rm.hub-lesson-import.json", "rn_GVDsPK5gmYw5wqvG.hub-lesson-import.json", "rn_GxNWbSMqkTN4zgZB.hub-lesson-import.json", "rn_H8r8FssR6Q3Ks7pc.hub-lesson-import.json", "rn_HKZzkTMztGJvqXCd.hub-lesson-import.json", "rn_HQhkn6sZhxfKfbj3.hub-lesson-import.json", "rn_HhjktGSR32fxhHPW.hub-lesson-import.json", "rn_J6rwHvcb9zhBpJCM.hub-lesson-import.json", "rn_K3p2R3ykwwvHV9dp.hub-lesson-import.json", "rn_KQ2Z3k364fVw9Gkq.hub-lesson-import.json", "rn_MfKYy7mHFkx7zF9x.hub-lesson-import.json", "rn_Mrfn29ZgQMq8th5P.hub-lesson-import.json", "rn_N74nsXGBw66yzqSf.hub-lesson-import.json", "rn_NNfV9RDRtDq4fKCm.hub-lesson-import.json", "rn_NZ5D2Mx9SXQY98wy.hub-lesson-import.json", "rn_NfCjFmPfmMQ8pQSw.hub-lesson-import.json", "rn_NgxJhPpm5Zs7kFSz.hub-lesson-import.json", "rn_NhRw6hdrVD4vmNJw.hub-lesson-import.json", "rn_P8xWkdTw6SrvWYJx.hub-lesson-import.json", "rn_P9fVPZXjF5PsbcfR.hub-lesson-import.json", "rn_PZZFkywYbmP9bwyh.hub-lesson-import.json", "rn_PyxMmTd6S9pMDTt6.hub-lesson-import.json", "rn_QFkHfwY9Brn5bhq8.hub-lesson-import.json", "rn_QbhsdjdNpgkfQxS6.hub-lesson-import.json", "rn_RQK2MW3zRPNNzwtc.hub-lesson-import.json", "rn_Rc5mD3yzSVWknJzx.hub-lesson-import.json", "rn_RpyMnS5nqWSRWXXG.hub-lesson-import.json", "rn_S9XBhFdwtjPR4ZJd.hub-lesson-import.json", "rn_SCPfx5yXVvZQSpgw.hub-lesson-import.json", "rn_TPDdhwDYsrWgQB7R.hub-lesson-import.json", "rn_TPSJT83Gh8nMCcVV.hub-lesson-import.json", "rn_TbkRRTNgrJZqfkhV.hub-lesson-import.json", "rn_VrW4vQKk2VCQ2sQd.hub-lesson-import.json", "rn_W3QnDKVK9mMQ3Mhg.hub-lesson-import.json", "rn_WzQZfyNNFFFFghbF.hub-lesson-import.json", "rn_X6gTfQ5T8ytPfDgR.hub-lesson-import.json", "rn_ZCGJsYwy6S6FbbbW.hub-lesson-import.json", "rn_ZgGMNrRGBKvYxxFf.hub-lesson-import.json", "rn_brvXTR6qywMXZxJR.hub-lesson-import.json", "rn_ctTgFb5NSQTSQVSP.hub-lesson-import.json", "rn_dRYCKprDDBys3j4W.hub-lesson-import.json", "rn_djn7QGwpMBj2xb2q.hub-lesson-import.json", "rn_dx62W8M2b3RpDWjM.hub-lesson-import.json", "rn_fw6NFrfWcsgZpNpW.hub-lesson-import.json", "rn_g66ndvxcyxsTpKPn.hub-lesson-import.json", "rn_g6D8Vm7wK3vwHhTG.hub-lesson-import.json", "rn_gDy2qTkY26r5sMtd.hub-lesson-import.json", "rn_gPNH4hG4sPVYXrDk.hub-lesson-import.json", "rn_gYqbXsJPfrqtg5yQ.hub-lesson-import.json", "rn_hYbhpMKCjdqM8zQF.hub-lesson-import.json", "rn_hkV9ncw6zTQqrbN5.hub-lesson-import.json", "rn_jzHmr535CQnZvdWC.hub-lesson-import.json", "rn_jzQZQcPRQkJvdYwJ.hub-lesson-import.json", "rn_k9wr3prcgSBg5vfw.hub-lesson-import.json", "rn_kN63sqWsc9QdHSVx.hub-lesson-import.json", "rn_kTvJN82ZMcTrCypr.hub-lesson-import.json", "rn_ktPSHfBc5pVkTTj4.hub-lesson-import.json", "rn_kxdTzqwVgkFBYVC3.hub-lesson-import.json", "rn_kxw7Ms4Pr7dQJykY.hub-lesson-import.json", "rn_mf22KJj8JXw3DRHn.hub-lesson-import.json", "rn_mr7Dpsm3T3mCqmns.hub-lesson-import.json", "rn_nC3BswtJzYw8k6nX.hub-lesson-import.json", "rn_nKkQDZXgBW9W8DwG.hub-lesson-import.json", "rn_nm2zgPN9f3S5WnB5.hub-lesson-import.json", "rn_nyV7C6zmyKXWJjKg.hub-lesson-import.json", "rn_p3SDZQRDzPCYhztZ.hub-lesson-import.json", "rn_p8XznQx2MXjbvz38.hub-lesson-import.json", "rn_pfndTqR6DTJGZ8xQ.hub-lesson-import.json", "rn_ppyHPvm5ynFYPsg8.hub-lesson-import.json", "rn_pqp4mfpHzGVtrjTT.hub-lesson-import.json", "rn_qG9dxcQrRJJVDQf7.hub-lesson-import.json", "rn_r6HzX8DgQ84bGBMP.hub-lesson-import.json", "rn_sCvWwMvSCq7vf7cR.hub-lesson-import.json", "rn_sMDdXt3jtZzq5k7b.hub-lesson-import.json", "rn_sb9rpDPgVq9JChng.hub-lesson-import.json", "rn_sqCx39VrBpV7b3xJ.hub-lesson-import.json", "rn_t5JpRMQTMvwVBgrK.hub-lesson-import.json", "rn_tgtnxj2vfCYQqbQy.hub-lesson-import.json", "rn_tmY2Kb5JP5h5Vjcf.hub-lesson-import.json", "rn_tnYrJzct8r6GSYfy.hub-lesson-import.json", "rn_tq52Kk7NNvjdsnPx.hub-lesson-import.json", "rn_vVJjCmGbcDY2Ck9G.hub-lesson-import.json", "rn_vctGRbxP4NVz34JT.hub-lesson-import.json", "rn_vpyY8DrdsZGwBjBX.hub-lesson-import.json", "rn_ws8NtMW3QwCs73Gh.hub-lesson-import.json", "rn_xKZn9BFkpxpy6pBG.hub-lesson-import.json", "rn_xdVXyYb6CH5MyXws.hub-lesson-import.json", "rn_xtDjSxws2YwbcXng.hub-lesson-import.json", "rn_y9WPd7HxNXd6W7wx.hub-lesson-import.json", "rn_ynsstfBQngnx2pgq.hub-lesson-import.json", "rn_z4nNPFw97V9fDkyS.hub-lesson-import.json", "rn_zn4NVCRcTSNv8sRZ.hub-lesson-import.json"] },
    relFor(a) { return a.path; }, // v56+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "p3-compression-bio-v58": {
    chunk_law: "enforce", // the run-003 enforce flip — G-CHUNK fail-closed at violations === 0
    manifest: "hub-import-manifest-v58.json",
    manifest_version: 58,
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 44, "sme-question-package": 44 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the P3 run-003 beat-compression lane for igcse-biology-19 — import the compression tranche of record at resources commit E ed529fcc (commit D d32a96d9): 44 compressed lessons + 0 re-derived packages (the 4 configuration sort-match checks re-derived under the strict thousands-grouping gate via the KIND_PRIORITY fallback, PR #1138 review follow-up aa23d6a9); the 853 over-budget beats hand-authored to law (bridge/opener/beat <= 45w, key points <= 30w) and every compressed note's §7 stream anchor re-pinned; G-CHUNK in ENFORCE mode — fail-closed at violations === 0 (the run-001/002 baseline 409/326/118 retires here). Operator directive 'run-003' (Discord DM 2026-11-20 04:06:17Z), trace a7d483b00dfcd098f78245352f0ff1e3.",
    promo: {
      commit: "ed529fccf5d6dcbd10c01797a78e105996ec4df5",
      tree: "43740593d71db6d67dc53a6c691ba9f898f4bf20",
      parent: "d32a96d958d1c41614eb32c0fda177a0b5b2a451",
      trace: "a7d483b00dfcd098f78245352f0ff1e3",
    },
    integration_branch: null, // ancestry of record — the run-003 commits are on resources main
    artifact_pin: "d32a96d958d1c41614eb32c0fda177a0b5b2a451", // commit D — the run-003 compression source pin (fallback; every note carries its embedded pin below)
    artifact_pins_by_note: {"rn_2VnK66PqbvFKdKYt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S7GPh8BBPBbmhYKm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HZM2WRjPPT8Srcxt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_cTk2cs2h2BKQ3y3B":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QVmDs8X4szpds3cP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TWGVV6RXN3Ktqb9h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RvgxXR36425BFMcx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YBWYstSRgM2QPzQq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_R3ptwxGTTvdBFvyP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TsfqyK9BYMtN2Bfd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kb2VkFMdBTbmG33t":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vzGMZxqQtWYVWB7h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_b3XCzdtfQddbJjVf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Syxyh4Fct8KFg8NQ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wTtM2fQVVjntRm64":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mBqgkpZ3hbSBmWCC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_JCfdFrHsCkrmMbFj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T55t3HNsgyZcXZtN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_N4HX8tqbdhTQcHyS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xT8XsdJtDX5gNFXj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VyXFNyxZHZGkxqTG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vXPcH3vS8wv7BFkK":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pWzTTBv3B4yGFfj3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_yj4y972FxCWnDnSg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hkwmd9GSp3gdxxR5":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4tzwS4GZjPybwtkS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mbcBZkygY4YpG2bf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8Nv33F4dD3kkZnY6":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_J7ZcTWyRxRgWQ45R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_FCnWFz9MhgsqnZGM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jVwPmjqHbqQkXcjG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vfmJxw4VQgXKzXF3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MVnFKDMVkswzpmpw":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KpvF2TWr5fYHk2Jz":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_GkJG52NCN98ShGRm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hp2nK8XpN2SmjdQc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_rHKCkt3PTXDBpmJG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3YZNCXSQQqXTT6HR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TM4QVMgXVxs4vbfY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kdRjZHjHcpVZsD3h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jNJ4gTmcHqdFqsNh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V9tPMnX6Hq2XnqcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7Q8M9nVkr2FxCzxd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jXXsc4wt2344BjxX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6M5JB7CjvwdDykMS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_WJD4ZN4kQfzJNSPV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S2fg29M7cqvMj5kT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QzYRzzmwRxk2gKqV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5WvdZNzzhHdjj2Qq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Kd76WccxD9ytSJJC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_gBGX339WBpwyCrFF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DGkNCJRcCN4VQ28p":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3B8JxsSjJvR9B4fk":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sX8yyBxHn8bS7t46":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BX88twwgffRMgx82":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xq9jy75y43kDXkvx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_nzW5ppBTV3ZnfSYY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sf7s7s6bQ2cZv29s":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MMkxbt9y3M3XvXrc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dTP52nzhYb96XrJx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ZWrmDYtNGnmFycPM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qV5R2cKB59bSKD33":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_p2FmkrXqZSzFngpg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_by5FDNfkqdBCkmXb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9WM8QhSxmYpGhjqd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VvsXMdW3TB37JhWF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6ZCysv9GnNQmc3w2":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5g8Dd6y89tkCVJsN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qb9TBhB6VmnFGjvf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_fQSYvKRMDBj3s2Bx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pBp5Z5C2RHTKk7Wn":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T6S7R66N2wSZpWyc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vVdP57QhDYSVfZgy":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_v5JjfpT6grhtq3QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kJg2gwF77vdFZZ2H":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YWDXCCmjfjkJcs6c":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_x5m8QBWxtKvxQ9sx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_w25KHshCMNQWwftj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dgVRCKCwn4rTGxGZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HNXFQt7vM32g6PMv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KTZjJ7sPdDt4tkTH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6478QfpYNQDjZSvt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_XJ8qXfzZJJFKXHnF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Zh6Pw56rjdMkPCD4":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_tvwj4VZ6yFscPJfD":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_y85XYRv5QfgZFQxv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H6ZVkxvdNgYDvfFb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3wZh9qRT7qFJn9QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_t68QRDhwR6r5gxYX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2d6Yb8GwGfRRd6pZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DRQXrcSrmgQ7jcbZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wDdXr5k7gknQ7xJp":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_NdJGQM8BqHmTy7Vg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HqqBFgKRHykMMhbB":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H9chr9BWCfXYW472":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V3hNWh6QWrbCRHrX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9J7DQhskyxzhd7CP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DrqzYWZMScqGrbWT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6c2G8nJpFSnQnbcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MmqCNJfWbtYzRVqT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H2zGfgH76qYV5cmr":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DBGf3WVffDBNDp4R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2MpXPtNXvn8pQm3r":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8T5GfPn2q7sY2YCh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ncFJkGhXFsKrkNkH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2z53qk2CdWrVVc7V":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BBGMYy3Yx9Nm4GV3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BDkhS5vQpRd4hvwf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7ZMc3T3J4SJXfNdR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4SgDJv8rKxpQQSBh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bvyrkKqRBMKCRzHM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bGgYrQXP2tqrYwdV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RpyMnS5nqWSRWXXG":"7d493985c7729f30c2186e7e61a713ceacc96517","rn_k9wr3prcgSBg5vfw":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_pfndTqR6DTJGZ8xQ":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_CpJZQWzbvMcM8fw3":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_5hfYYFrc2XjMJCrq":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_GxNWbSMqkTN4zgZB":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_ZgGMNrRGBKvYxxFf":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_nyV7C6zmyKXWJjKg":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_4zdmGRWTg5ksK44N":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_K3p2R3ykwwvHV9dp":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_gDy2qTkY26r5sMtd":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_2R3NrjGfJJY29Hzv":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_ZCGJsYwy6S6FbbbW":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_Mrfn29ZgQMq8th5P":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_kN63sqWsc9QdHSVx":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_nC3BswtJzYw8k6nX":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_pqp4mfpHzGVtrjTT":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NfCjFmPfmMQ8pQSw":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_8wqvPtsCCh3gdJN5":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_RQK2MW3zRPNNzwtc":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_jzQZQcPRQkJvdYwJ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_zn4NVCRcTSNv8sRZ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_TPDdhwDYsrWgQB7R":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NZ5D2Mx9SXQY98wy":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BcxDP3RzXk3k7rwf":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_64pQyK4tm9P9rdKN":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BFQBSmVz2xFZVsB6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_ynsstfBQngnx2pgq":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PyxMmTd6S9pMDTt6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_WzQZfyNNFFFFghbF":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_gYqbXsJPfrqtg5yQ":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PZZFkywYbmP9bwyh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_FfvmFrDdhSsMk9rm":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_kxw7Ms4Pr7dQJykY":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_z4nNPFw97V9fDkyS":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NgxJhPpm5Zs7kFSz":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_qG9dxcQrRJJVDQf7":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_ws8NtMW3QwCs73Gh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NhRw6hdrVD4vmNJw":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_W3QnDKVK9mMQ3Mhg":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_HKZzkTMztGJvqXCd":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_TPSJT83Gh8nMCcVV":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_hkV9ncw6zTQqrbN5":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_ctTgFb5NSQTSQVSP":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_GVDsPK5gmYw5wqvG":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_8K4rhNpfVqrR8pHF":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_dx62W8M2b3RpDWjM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_25TjVtFjyh6Hmr8X":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_35snKWs7CjH7vshw":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_N74nsXGBw66yzqSf":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_J6rwHvcb9zhBpJCM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_MfKYy7mHFkx7zF9x":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_HhjktGSR32fxhHPW":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_SCPfx5yXVvZQSpgw":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mr7Dpsm3T3mCqmns":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_P8xWkdTw6SrvWYJx":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kTvJN82ZMcTrCypr":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_7Mn6fNZ3mz6pYFkg":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_g66ndvxcyxsTpKPn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_vctGRbxP4NVz34JT":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kxdTzqwVgkFBYVC3":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_6wZc5RHQn4qftvc8":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mf22KJj8JXw3DRHn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_r6HzX8DgQ84bGBMP":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_5VwtXpGcdNVHV2tm":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_vR82ncPDnnyGQ94P":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_p3SDZQRDzPCYhztZ":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_bktjjV5hs9qSQQDS":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_sb9rpDPgVq9JChng":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_xdVXyYb6CH5MyXws":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_9SWwrq7BZFhXQbsT":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_97j6FkgNn87V4vGC":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_Rc5mD3yzSVWknJzx":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_HQhkn6sZhxfKfbj3":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_7kByTFpXspTbVrWf":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tq52Kk7NNvjdsnPx":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_F4DQN5PJR8qD7dbw":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_H8r8FssR6Q3Ks7pc":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_KQ2Z3k364fVw9Gkq":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_6Pp9dDJX4bzTJvHh":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_ppyHPvm5ynFYPsg8":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tnYrJzct8r6GSYfy":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_TbkRRTNgrJZqfkhV":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_VrW4vQKk2VCQ2sQd":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_p8XznQx2MXjbvz38":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_sqCx39VrBpV7b3xJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_4cM2y5tCVYWZ9VMJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_ktPSHfBc5pVkTTj4":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_xKZn9BFkpxpy6pBG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_y9WPd7HxNXd6W7wx":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_vpyY8DrdsZGwBjBX":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_tmY2Kb5JP5h5Vjcf":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_g6D8Vm7wK3vwHhTG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_QFkHfwY9Brn5bhq8":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_djn7QGwpMBj2xb2q":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_8859pDM2R7Y4qVKc":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_dRYCKprDDBys3j4W":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_jzHmr535CQnZvdWC":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_hYbhpMKCjdqM8zQF":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_Bq7qqkK9XXXqnPKZ":"231141d399520f94577de83ea58d23d978972666","rn_SzSKSd7mN4zxw9yd":"231141d399520f94577de83ea58d23d978972666","rn_sMDdXt3jtZzq5k7b":"231141d399520f94577de83ea58d23d978972666","rn_Hm9hzsXmd3k7p72w":"231141d399520f94577de83ea58d23d978972666","rn_4pYc25zm7r569G3H":"231141d399520f94577de83ea58d23d978972666","rn_xtDjSxws2YwbcXng":"231141d399520f94577de83ea58d23d978972666","rn_y8W2TJWjqNdWsDRK":"231141d399520f94577de83ea58d23d978972666","rn_P9fVPZXjF5PsbcfR":"231141d399520f94577de83ea58d23d978972666","rn_nMtV46phMjTP6W3s":"231141d399520f94577de83ea58d23d978972666","rn_t5JpRMQTMvwVBgrK":"231141d399520f94577de83ea58d23d978972666","rn_S9XBhFdwtjPR4ZJd":"231141d399520f94577de83ea58d23d978972666","rn_nm2zgPN9f3S5WnB5":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CPTftXDkhPysSmWM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_tgtnxj2vfCYQqbQy":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_gPNH4hG4sPVYXrDk":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_4TGW9N7YpJ6fqy5W":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_BRnQ2m5bQj36nK3T":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_fw6NFrfWcsgZpNpW":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_DPzwCBzdqcWJHpyQ":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_vVJjCmGbcDY2Ck9G":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_brvXTR6qywMXZxJR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_nKkQDZXgBW9W8DwG":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_2cSGKYqsSGzSm5r7":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CkXqQm5SjVpzmjSM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_sCvWwMvSCq7vf7cR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_QbhsdjdNpgkfQxS6":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_X6gTfQ5T8ytPfDgR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_NNfV9RDRtDq4fKCm":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_qRXSsjyzyZsJnc7k":"7378f2498a76501a907a0bda9724237bd4486663","rn_CGsRy4NGjCQRGgXs":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_sCQKxCPZqCRshTsZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_x2cfFnFT6j99Q25F":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NZDqQdFYGgTTBGjz":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6nfRDC4jtDHbdbqZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_kwZSCXKYc7tWwWsK":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_MkbHy3WPzVJVYhy4":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_2rJ8QxCk32vxKTN3":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_27dbWmcwsCf9k5JW":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6jFtNNZ6G5q86Wbk":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NPzyvfByCy3bwH6f":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_7txVGXxCfkcpWhNg":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_34xmznRtwfxFVBrv":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_3BY6d33PGXMGkgP7":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_fc4RtMw8kkGWFTrq":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_6mmXMQzgwqHvN6yg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_xyy6KxPcBNZs8fYX":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_2dRQSWp7xJJJ7MBj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_ZpkRF2B94q6dBpfN":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_MhjqBYqSPhvcDJHg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_53R93WRgQZvbj4Xj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zFt2dHy9krWbkSKb":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_PJm6gGXDSFg2j4DJ":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_crVHckMJcJw7d56s":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Kv6WmJssTtqT56Pj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_N2VFzZptQZMnYvDp":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Hy9CCn3FFsxHWdp3":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zDcyphC9qpScTM69":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_PN8mKxRDH8y6kkt8":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_t7Fd2kvHYDqjpQqq":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_7Rw9wV7TRTpxsmyV":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_78VnVvwXpYGkNvpQ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_Jg4wDZyJTjK4pd2m":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_6pGX3J3F2CsK9zmb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_d6rhyBC8xRPrNzcB":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_wQyPHSfChQQyF3cb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_8wtzj5Q4NvmC6hCN":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_kV3YBChFYxDBXBXc":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_tFTBtf7Ktxt4hsgJ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_yySm7WrX6RT6F2St":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_4z3tghDn6drwN73n":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_YzQZm2KpP9265K68":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_CpCCPYCRk4WBGrNs":"9c278f619b85b60d65573e80790a3ff261f8fa93"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — untouched prior-generation provenance
    schemas: {
      hub: "/home/z/my-project/scripts/run002-survivors/schema/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/run002-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/run003-survivors/hub-import-manifest-v58.json",
      int3: "/home/z/my-project/scripts/run003-survivors/INT-3-transform-record-p3-compression-igcse-biology-19.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261120-p3-compression-biology.json",
    identity: {"notes":44,"lessons":85,"checks":765,"keyPoints":400,"distractors":1275,"glossaryTerms":155,"figures":97,"figures_module_mapped":93,"figures_note_level":4,"workedExamples_populated":1,"workedExamples_null":43,"authored_chars_conserved":443914},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 88,
    note_count: 44,
    wave_count: 4,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.5"],
    landing: "revision", // declared G-DELTA: exactly the 44 declared files re-pin (44 compressed lessons + 0 re-derived packages); everything else byte-identical
    pilotDelta: { files: ["rn_27dbWmcwsCf9k5JW.hub-lesson-import.json", "rn_2dRQSWp7xJJJ7MBj.hub-lesson-import.json", "rn_2rJ8QxCk32vxKTN3.hub-lesson-import.json", "rn_34xmznRtwfxFVBrv.hub-lesson-import.json", "rn_3BY6d33PGXMGkgP7.hub-lesson-import.json", "rn_4z3tghDn6drwN73n.hub-lesson-import.json", "rn_53R93WRgQZvbj4Xj.hub-lesson-import.json", "rn_6jFtNNZ6G5q86Wbk.hub-lesson-import.json", "rn_6mmXMQzgwqHvN6yg.hub-lesson-import.json", "rn_6nfRDC4jtDHbdbqZ.hub-lesson-import.json", "rn_6pGX3J3F2CsK9zmb.hub-lesson-import.json", "rn_78VnVvwXpYGkNvpQ.hub-lesson-import.json", "rn_7Rw9wV7TRTpxsmyV.hub-lesson-import.json", "rn_7txVGXxCfkcpWhNg.hub-lesson-import.json", "rn_8wtzj5Q4NvmC6hCN.hub-lesson-import.json", "rn_CGsRy4NGjCQRGgXs.hub-lesson-import.json", "rn_CpCCPYCRk4WBGrNs.hub-lesson-import.json", "rn_Hy9CCn3FFsxHWdp3.hub-lesson-import.json", "rn_Jg4wDZyJTjK4pd2m.hub-lesson-import.json", "rn_Kv6WmJssTtqT56Pj.hub-lesson-import.json", "rn_MhjqBYqSPhvcDJHg.hub-lesson-import.json", "rn_MkbHy3WPzVJVYhy4.hub-lesson-import.json", "rn_N2VFzZptQZMnYvDp.hub-lesson-import.json", "rn_NPzyvfByCy3bwH6f.hub-lesson-import.json", "rn_NZDqQdFYGgTTBGjz.hub-lesson-import.json", "rn_PJm6gGXDSFg2j4DJ.hub-lesson-import.json", "rn_PN8mKxRDH8y6kkt8.hub-lesson-import.json", "rn_YzQZm2KpP9265K68.hub-lesson-import.json", "rn_ZpkRF2B94q6dBpfN.hub-lesson-import.json", "rn_crVHckMJcJw7d56s.hub-lesson-import.json", "rn_d6rhyBC8xRPrNzcB.hub-lesson-import.json", "rn_fc4RtMw8kkGWFTrq.hub-lesson-import.json", "rn_kV3YBChFYxDBXBXc.hub-lesson-import.json", "rn_kwZSCXKYc7tWwWsK.hub-lesson-import.json", "rn_qRXSsjyzyZsJnc7k.hub-lesson-import.json", "rn_sCQKxCPZqCRshTsZ.hub-lesson-import.json", "rn_t7Fd2kvHYDqjpQqq.hub-lesson-import.json", "rn_tFTBtf7Ktxt4hsgJ.hub-lesson-import.json", "rn_wQyPHSfChQQyF3cb.hub-lesson-import.json", "rn_x2cfFnFT6j99Q25F.hub-lesson-import.json", "rn_xyy6KxPcBNZs8fYX.hub-lesson-import.json", "rn_yySm7WrX6RT6F2St.hub-lesson-import.json", "rn_zDcyphC9qpScTM69.hub-lesson-import.json", "rn_zFt2dHy9krWbkSKb.hub-lesson-import.json"] },
    relFor(a) { return a.path; }, // v56+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "p3-compression-chem-v56": {
    chunk_law: "enforce", // the run-003 enforce flip — G-CHUNK fail-closed at violations === 0
    manifest: "hub-import-manifest-v56.json",
    manifest_version: 56,
    course_id: "igcse-chemistry-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 112, "sme-question-package": 112 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the P3 run-003 beat-compression lane for igcse-chemistry-19 — import the compression tranche of record at resources commit E ea2b1005 (commit D ed529fcc): 107 compressed lessons + 2 re-derived packages (the 4 configuration sort-match checks re-derived under the strict thousands-grouping gate via the KIND_PRIORITY fallback, PR #1138 review follow-up aa23d6a9); the 853 over-budget beats hand-authored to law (bridge/opener/beat <= 45w, key points <= 30w) and every compressed note's §7 stream anchor re-pinned; G-CHUNK in ENFORCE mode — fail-closed at violations === 0 (the run-001/002 baseline 409/326/118 retires here). Operator directive 'run-003' (Discord DM 2026-11-20 04:06:17Z), trace a7d483b00dfcd098f78245352f0ff1e3.",
    promo: {
      commit: "ea2b1005d3ebd5579e68b84e622fa4c1729091f6",
      tree: "43740593d71db6d67dc53a6c691ba9f898f4bf20",
      parent: "ed529fccf5d6dcbd10c01797a78e105996ec4df5",
      trace: "a7d483b00dfcd098f78245352f0ff1e3",
    },
    integration_branch: null, // ancestry of record — the run-003 commits are on resources main
    artifact_pin: "ed529fccf5d6dcbd10c01797a78e105996ec4df5", // commit D — the run-003 compression source pin (fallback; every note carries its embedded pin below)
    artifact_pins_by_note: {"rn_2VnK66PqbvFKdKYt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S7GPh8BBPBbmhYKm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HZM2WRjPPT8Srcxt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_cTk2cs2h2BKQ3y3B":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QVmDs8X4szpds3cP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TWGVV6RXN3Ktqb9h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RvgxXR36425BFMcx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YBWYstSRgM2QPzQq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_R3ptwxGTTvdBFvyP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TsfqyK9BYMtN2Bfd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kb2VkFMdBTbmG33t":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vzGMZxqQtWYVWB7h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_b3XCzdtfQddbJjVf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Syxyh4Fct8KFg8NQ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wTtM2fQVVjntRm64":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mBqgkpZ3hbSBmWCC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_JCfdFrHsCkrmMbFj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T55t3HNsgyZcXZtN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_N4HX8tqbdhTQcHyS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xT8XsdJtDX5gNFXj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VyXFNyxZHZGkxqTG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vXPcH3vS8wv7BFkK":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pWzTTBv3B4yGFfj3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_yj4y972FxCWnDnSg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hkwmd9GSp3gdxxR5":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4tzwS4GZjPybwtkS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mbcBZkygY4YpG2bf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8Nv33F4dD3kkZnY6":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_J7ZcTWyRxRgWQ45R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_FCnWFz9MhgsqnZGM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jVwPmjqHbqQkXcjG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vfmJxw4VQgXKzXF3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MVnFKDMVkswzpmpw":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KpvF2TWr5fYHk2Jz":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_GkJG52NCN98ShGRm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hp2nK8XpN2SmjdQc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_rHKCkt3PTXDBpmJG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3YZNCXSQQqXTT6HR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TM4QVMgXVxs4vbfY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kdRjZHjHcpVZsD3h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jNJ4gTmcHqdFqsNh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V9tPMnX6Hq2XnqcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7Q8M9nVkr2FxCzxd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jXXsc4wt2344BjxX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6M5JB7CjvwdDykMS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_WJD4ZN4kQfzJNSPV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S2fg29M7cqvMj5kT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QzYRzzmwRxk2gKqV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5WvdZNzzhHdjj2Qq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Kd76WccxD9ytSJJC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_gBGX339WBpwyCrFF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DGkNCJRcCN4VQ28p":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3B8JxsSjJvR9B4fk":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sX8yyBxHn8bS7t46":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BX88twwgffRMgx82":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xq9jy75y43kDXkvx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_nzW5ppBTV3ZnfSYY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sf7s7s6bQ2cZv29s":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MMkxbt9y3M3XvXrc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dTP52nzhYb96XrJx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ZWrmDYtNGnmFycPM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qV5R2cKB59bSKD33":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_p2FmkrXqZSzFngpg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_by5FDNfkqdBCkmXb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9WM8QhSxmYpGhjqd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VvsXMdW3TB37JhWF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6ZCysv9GnNQmc3w2":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5g8Dd6y89tkCVJsN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qb9TBhB6VmnFGjvf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_fQSYvKRMDBj3s2Bx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pBp5Z5C2RHTKk7Wn":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T6S7R66N2wSZpWyc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vVdP57QhDYSVfZgy":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_v5JjfpT6grhtq3QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kJg2gwF77vdFZZ2H":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YWDXCCmjfjkJcs6c":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_x5m8QBWxtKvxQ9sx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_w25KHshCMNQWwftj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dgVRCKCwn4rTGxGZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HNXFQt7vM32g6PMv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KTZjJ7sPdDt4tkTH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6478QfpYNQDjZSvt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_XJ8qXfzZJJFKXHnF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Zh6Pw56rjdMkPCD4":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_tvwj4VZ6yFscPJfD":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_y85XYRv5QfgZFQxv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H6ZVkxvdNgYDvfFb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3wZh9qRT7qFJn9QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_t68QRDhwR6r5gxYX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2d6Yb8GwGfRRd6pZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DRQXrcSrmgQ7jcbZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wDdXr5k7gknQ7xJp":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_NdJGQM8BqHmTy7Vg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HqqBFgKRHykMMhbB":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H9chr9BWCfXYW472":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V3hNWh6QWrbCRHrX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9J7DQhskyxzhd7CP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DrqzYWZMScqGrbWT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6c2G8nJpFSnQnbcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MmqCNJfWbtYzRVqT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H2zGfgH76qYV5cmr":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DBGf3WVffDBNDp4R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2MpXPtNXvn8pQm3r":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8T5GfPn2q7sY2YCh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ncFJkGhXFsKrkNkH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2z53qk2CdWrVVc7V":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BBGMYy3Yx9Nm4GV3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BDkhS5vQpRd4hvwf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7ZMc3T3J4SJXfNdR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4SgDJv8rKxpQQSBh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bvyrkKqRBMKCRzHM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bGgYrQXP2tqrYwdV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RpyMnS5nqWSRWXXG":"7d493985c7729f30c2186e7e61a713ceacc96517","rn_k9wr3prcgSBg5vfw":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_pfndTqR6DTJGZ8xQ":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_CpJZQWzbvMcM8fw3":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_5hfYYFrc2XjMJCrq":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_GxNWbSMqkTN4zgZB":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_ZgGMNrRGBKvYxxFf":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_nyV7C6zmyKXWJjKg":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_4zdmGRWTg5ksK44N":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_K3p2R3ykwwvHV9dp":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_gDy2qTkY26r5sMtd":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_2R3NrjGfJJY29Hzv":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_ZCGJsYwy6S6FbbbW":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_Mrfn29ZgQMq8th5P":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_kN63sqWsc9QdHSVx":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_nC3BswtJzYw8k6nX":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_pqp4mfpHzGVtrjTT":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NfCjFmPfmMQ8pQSw":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_8wqvPtsCCh3gdJN5":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_RQK2MW3zRPNNzwtc":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_jzQZQcPRQkJvdYwJ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_zn4NVCRcTSNv8sRZ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_TPDdhwDYsrWgQB7R":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NZ5D2Mx9SXQY98wy":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BcxDP3RzXk3k7rwf":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_64pQyK4tm9P9rdKN":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BFQBSmVz2xFZVsB6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_ynsstfBQngnx2pgq":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PyxMmTd6S9pMDTt6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_WzQZfyNNFFFFghbF":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_gYqbXsJPfrqtg5yQ":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PZZFkywYbmP9bwyh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_FfvmFrDdhSsMk9rm":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_kxw7Ms4Pr7dQJykY":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_z4nNPFw97V9fDkyS":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NgxJhPpm5Zs7kFSz":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_qG9dxcQrRJJVDQf7":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_ws8NtMW3QwCs73Gh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NhRw6hdrVD4vmNJw":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_W3QnDKVK9mMQ3Mhg":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_HKZzkTMztGJvqXCd":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_TPSJT83Gh8nMCcVV":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_hkV9ncw6zTQqrbN5":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_ctTgFb5NSQTSQVSP":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_GVDsPK5gmYw5wqvG":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_8K4rhNpfVqrR8pHF":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_dx62W8M2b3RpDWjM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_25TjVtFjyh6Hmr8X":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_35snKWs7CjH7vshw":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_N74nsXGBw66yzqSf":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_J6rwHvcb9zhBpJCM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_MfKYy7mHFkx7zF9x":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_HhjktGSR32fxhHPW":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_SCPfx5yXVvZQSpgw":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mr7Dpsm3T3mCqmns":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_P8xWkdTw6SrvWYJx":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kTvJN82ZMcTrCypr":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_7Mn6fNZ3mz6pYFkg":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_g66ndvxcyxsTpKPn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_vctGRbxP4NVz34JT":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kxdTzqwVgkFBYVC3":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_6wZc5RHQn4qftvc8":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mf22KJj8JXw3DRHn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_r6HzX8DgQ84bGBMP":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_5VwtXpGcdNVHV2tm":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_vR82ncPDnnyGQ94P":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_p3SDZQRDzPCYhztZ":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_bktjjV5hs9qSQQDS":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_sb9rpDPgVq9JChng":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_xdVXyYb6CH5MyXws":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_9SWwrq7BZFhXQbsT":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_97j6FkgNn87V4vGC":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_Rc5mD3yzSVWknJzx":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_HQhkn6sZhxfKfbj3":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_7kByTFpXspTbVrWf":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tq52Kk7NNvjdsnPx":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_F4DQN5PJR8qD7dbw":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_H8r8FssR6Q3Ks7pc":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_KQ2Z3k364fVw9Gkq":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_6Pp9dDJX4bzTJvHh":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_ppyHPvm5ynFYPsg8":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tnYrJzct8r6GSYfy":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_TbkRRTNgrJZqfkhV":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_VrW4vQKk2VCQ2sQd":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_p8XznQx2MXjbvz38":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_sqCx39VrBpV7b3xJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_4cM2y5tCVYWZ9VMJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_ktPSHfBc5pVkTTj4":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_xKZn9BFkpxpy6pBG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_y9WPd7HxNXd6W7wx":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_vpyY8DrdsZGwBjBX":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_tmY2Kb5JP5h5Vjcf":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_g6D8Vm7wK3vwHhTG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_QFkHfwY9Brn5bhq8":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_djn7QGwpMBj2xb2q":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_8859pDM2R7Y4qVKc":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_dRYCKprDDBys3j4W":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_jzHmr535CQnZvdWC":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_hYbhpMKCjdqM8zQF":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_Bq7qqkK9XXXqnPKZ":"231141d399520f94577de83ea58d23d978972666","rn_SzSKSd7mN4zxw9yd":"231141d399520f94577de83ea58d23d978972666","rn_sMDdXt3jtZzq5k7b":"231141d399520f94577de83ea58d23d978972666","rn_Hm9hzsXmd3k7p72w":"231141d399520f94577de83ea58d23d978972666","rn_4pYc25zm7r569G3H":"231141d399520f94577de83ea58d23d978972666","rn_xtDjSxws2YwbcXng":"231141d399520f94577de83ea58d23d978972666","rn_y8W2TJWjqNdWsDRK":"231141d399520f94577de83ea58d23d978972666","rn_P9fVPZXjF5PsbcfR":"231141d399520f94577de83ea58d23d978972666","rn_nMtV46phMjTP6W3s":"231141d399520f94577de83ea58d23d978972666","rn_t5JpRMQTMvwVBgrK":"231141d399520f94577de83ea58d23d978972666","rn_S9XBhFdwtjPR4ZJd":"231141d399520f94577de83ea58d23d978972666","rn_nm2zgPN9f3S5WnB5":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CPTftXDkhPysSmWM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_tgtnxj2vfCYQqbQy":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_gPNH4hG4sPVYXrDk":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_4TGW9N7YpJ6fqy5W":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_BRnQ2m5bQj36nK3T":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_fw6NFrfWcsgZpNpW":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_DPzwCBzdqcWJHpyQ":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_vVJjCmGbcDY2Ck9G":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_brvXTR6qywMXZxJR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_nKkQDZXgBW9W8DwG":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_2cSGKYqsSGzSm5r7":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CkXqQm5SjVpzmjSM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_sCvWwMvSCq7vf7cR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_QbhsdjdNpgkfQxS6":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_X6gTfQ5T8ytPfDgR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_NNfV9RDRtDq4fKCm":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_qRXSsjyzyZsJnc7k":"7378f2498a76501a907a0bda9724237bd4486663","rn_CGsRy4NGjCQRGgXs":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_sCQKxCPZqCRshTsZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_x2cfFnFT6j99Q25F":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NZDqQdFYGgTTBGjz":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6nfRDC4jtDHbdbqZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_kwZSCXKYc7tWwWsK":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_MkbHy3WPzVJVYhy4":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_2rJ8QxCk32vxKTN3":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_27dbWmcwsCf9k5JW":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6jFtNNZ6G5q86Wbk":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NPzyvfByCy3bwH6f":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_7txVGXxCfkcpWhNg":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_34xmznRtwfxFVBrv":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_3BY6d33PGXMGkgP7":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_fc4RtMw8kkGWFTrq":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_6mmXMQzgwqHvN6yg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_xyy6KxPcBNZs8fYX":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_2dRQSWp7xJJJ7MBj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_ZpkRF2B94q6dBpfN":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_MhjqBYqSPhvcDJHg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_53R93WRgQZvbj4Xj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zFt2dHy9krWbkSKb":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_PJm6gGXDSFg2j4DJ":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_crVHckMJcJw7d56s":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Kv6WmJssTtqT56Pj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_N2VFzZptQZMnYvDp":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Hy9CCn3FFsxHWdp3":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zDcyphC9qpScTM69":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_PN8mKxRDH8y6kkt8":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_t7Fd2kvHYDqjpQqq":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_7Rw9wV7TRTpxsmyV":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_78VnVvwXpYGkNvpQ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_Jg4wDZyJTjK4pd2m":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_6pGX3J3F2CsK9zmb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_d6rhyBC8xRPrNzcB":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_wQyPHSfChQQyF3cb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_8wtzj5Q4NvmC6hCN":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_kV3YBChFYxDBXBXc":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_tFTBtf7Ktxt4hsgJ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_yySm7WrX6RT6F2St":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_4z3tghDn6drwN73n":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_YzQZm2KpP9265K68":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_CpCCPYCRk4WBGrNs":"9c278f619b85b60d65573e80790a3ff261f8fa93"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — untouched prior-generation provenance
    schemas: {
      hub: "/home/z/my-project/scripts/run002-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/run002-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/run003-survivors/hub-import-manifest-v56.json",
      int3: "/home/z/my-project/scripts/run003-survivors/INT-3-transform-record-p3-compression-igcse-chemistry-19.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261120-p3-compression-chemistry.json",
    identity: {"notes":112,"lessons":239,"checks":2151,"keyPoints":1212,"distractors":3585,"glossaryTerms":559,"figures":200,"figures_module_mapped":200,"figures_note_level":0,"workedExamples_populated":112,"workedExamples_null":0,"authored_chars_conserved":1649789},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 224,
    note_count: 112,
    wave_count: 1,
    id_prefix: "igcse-chemistry",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.5"],
    landing: "revision", // declared G-DELTA: exactly the 109 declared files re-pin (107 compressed lessons + 2 re-derived packages); everything else byte-identical
    pilotDelta: { files: ["rn_2MpXPtNXvn8pQm3r.hub-lesson-import.json", "rn_2VnK66PqbvFKdKYt.hub-lesson-import.json", "rn_2d6Yb8GwGfRRd6pZ.hub-lesson-import.json", "rn_2z53qk2CdWrVVc7V.hub-lesson-import.json", "rn_3B8JxsSjJvR9B4fk.hub-lesson-import.json", "rn_3YZNCXSQQqXTT6HR.hub-lesson-import.json", "rn_3wZh9qRT7qFJn9QW.hub-lesson-import.json", "rn_4SgDJv8rKxpQQSBh.hub-lesson-import.json", "rn_4tzwS4GZjPybwtkS.hub-lesson-import.json", "rn_5WvdZNzzhHdjj2Qq.hub-lesson-import.json", "rn_5g8Dd6y89tkCVJsN.hub-lesson-import.json", "rn_6478QfpYNQDjZSvt.hub-lesson-import.json", "rn_6M5JB7CjvwdDykMS.hub-lesson-import.json", "rn_6ZCysv9GnNQmc3w2.hub-lesson-import.json", "rn_7Q8M9nVkr2FxCzxd.hub-lesson-import.json", "rn_7ZMc3T3J4SJXfNdR.hub-lesson-import.json", "rn_8Nv33F4dD3kkZnY6.hub-lesson-import.json", "rn_8T5GfPn2q7sY2YCh.hub-lesson-import.json", "rn_9J7DQhskyxzhd7CP.hub-lesson-import.json", "rn_9WM8QhSxmYpGhjqd.hub-lesson-import.json", "rn_BDkhS5vQpRd4hvwf.hub-lesson-import.json", "rn_BX88twwgffRMgx82.hub-lesson-import.json", "rn_DBGf3WVffDBNDp4R.hub-lesson-import.json", "rn_DGkNCJRcCN4VQ28p.hub-lesson-import.json", "rn_DRQXrcSrmgQ7jcbZ.hub-lesson-import.json", "rn_DrqzYWZMScqGrbWT.hub-lesson-import.json", "rn_FCnWFz9MhgsqnZGM.hub-lesson-import.json", "rn_GkJG52NCN98ShGRm.hub-lesson-import.json", "rn_H2zGfgH76qYV5cmr.hub-lesson-import.json", "rn_H6ZVkxvdNgYDvfFb.hub-lesson-import.json", "rn_H9chr9BWCfXYW472.hub-lesson-import.json", "rn_HNXFQt7vM32g6PMv.hub-lesson-import.json", "rn_HZM2WRjPPT8Srcxt.hub-lesson-import.json", "rn_Hkwmd9GSp3gdxxR5.hub-lesson-import.json", "rn_Hp2nK8XpN2SmjdQc.hub-lesson-import.json", "rn_HqqBFgKRHykMMhbB.hub-lesson-import.json", "rn_J7ZcTWyRxRgWQ45R.hub-lesson-import.json", "rn_JCfdFrHsCkrmMbFj.hub-lesson-import.json", "rn_KTZjJ7sPdDt4tkTH.hub-lesson-import.json", "rn_Kd76WccxD9ytSJJC.hub-lesson-import.json", "rn_KpvF2TWr5fYHk2Jz.hub-lesson-import.json", "rn_MMkxbt9y3M3XvXrc.hub-lesson-import.json", "rn_MVnFKDMVkswzpmpw.hub-lesson-import.json", "rn_MmqCNJfWbtYzRVqT.hub-lesson-import.json", "rn_N4HX8tqbdhTQcHyS.hub-lesson-import.json", "rn_NdJGQM8BqHmTy7Vg.hub-lesson-import.json", "rn_QVmDs8X4szpds3cP.hub-lesson-import.json", "rn_QzYRzzmwRxk2gKqV.hub-lesson-import.json", "rn_R3ptwxGTTvdBFvyP.hub-lesson-import.json", "rn_RvgxXR36425BFMcx.hub-lesson-import.json", "rn_S2fg29M7cqvMj5kT.hub-lesson-import.json", "rn_S7GPh8BBPBbmhYKm.hub-lesson-import.json", "rn_Syxyh4Fct8KFg8NQ.hub-lesson-import.json", "rn_Syxyh4Fct8KFg8NQ.sme-question-package.json", "rn_T6S7R66N2wSZpWyc.hub-lesson-import.json", "rn_TM4QVMgXVxs4vbfY.hub-lesson-import.json", "rn_TWGVV6RXN3Ktqb9h.hub-lesson-import.json", "rn_TsfqyK9BYMtN2Bfd.hub-lesson-import.json", "rn_V3hNWh6QWrbCRHrX.hub-lesson-import.json", "rn_V9tPMnX6Hq2XnqcP.hub-lesson-import.json", "rn_VvsXMdW3TB37JhWF.hub-lesson-import.json", "rn_VyXFNyxZHZGkxqTG.hub-lesson-import.json", "rn_WJD4ZN4kQfzJNSPV.hub-lesson-import.json", "rn_XJ8qXfzZJJFKXHnF.hub-lesson-import.json", "rn_YBWYstSRgM2QPzQq.hub-lesson-import.json", "rn_YWDXCCmjfjkJcs6c.hub-lesson-import.json", "rn_ZWrmDYtNGnmFycPM.hub-lesson-import.json", "rn_Zh6Pw56rjdMkPCD4.hub-lesson-import.json", "rn_b3XCzdtfQddbJjVf.hub-lesson-import.json", "rn_bGgYrQXP2tqrYwdV.hub-lesson-import.json", "rn_by5FDNfkqdBCkmXb.hub-lesson-import.json", "rn_cTk2cs2h2BKQ3y3B.hub-lesson-import.json", "rn_dTP52nzhYb96XrJx.hub-lesson-import.json", "rn_dgVRCKCwn4rTGxGZ.hub-lesson-import.json", "rn_fQSYvKRMDBj3s2Bx.hub-lesson-import.json", "rn_gBGX339WBpwyCrFF.hub-lesson-import.json", "rn_jNJ4gTmcHqdFqsNh.hub-lesson-import.json", "rn_jVwPmjqHbqQkXcjG.hub-lesson-import.json", "rn_jXXsc4wt2344BjxX.hub-lesson-import.json", "rn_kJg2gwF77vdFZZ2H.hub-lesson-import.json", "rn_kb2VkFMdBTbmG33t.hub-lesson-import.json", "rn_kdRjZHjHcpVZsD3h.hub-lesson-import.json", "rn_mBqgkpZ3hbSBmWCC.hub-lesson-import.json", "rn_mBqgkpZ3hbSBmWCC.sme-question-package.json", "rn_mbcBZkygY4YpG2bf.hub-lesson-import.json", "rn_ncFJkGhXFsKrkNkH.hub-lesson-import.json", "rn_nzW5ppBTV3ZnfSYY.hub-lesson-import.json", "rn_p2FmkrXqZSzFngpg.hub-lesson-import.json", "rn_pBp5Z5C2RHTKk7Wn.hub-lesson-import.json", "rn_pWzTTBv3B4yGFfj3.hub-lesson-import.json", "rn_qV5R2cKB59bSKD33.hub-lesson-import.json", "rn_qb9TBhB6VmnFGjvf.hub-lesson-import.json", "rn_rHKCkt3PTXDBpmJG.hub-lesson-import.json", "rn_sX8yyBxHn8bS7t46.hub-lesson-import.json", "rn_sf7s7s6bQ2cZv29s.hub-lesson-import.json", "rn_t68QRDhwR6r5gxYX.hub-lesson-import.json", "rn_v5JjfpT6grhtq3QW.hub-lesson-import.json", "rn_vVdP57QhDYSVfZgy.hub-lesson-import.json", "rn_vXPcH3vS8wv7BFkK.hub-lesson-import.json", "rn_vfmJxw4VQgXKzXF3.hub-lesson-import.json", "rn_vzGMZxqQtWYVWB7h.hub-lesson-import.json", "rn_w25KHshCMNQWwftj.hub-lesson-import.json", "rn_wDdXr5k7gknQ7xJp.hub-lesson-import.json", "rn_wTtM2fQVVjntRm64.hub-lesson-import.json", "rn_x5m8QBWxtKvxQ9sx.hub-lesson-import.json", "rn_xT8XsdJtDX5gNFXj.hub-lesson-import.json", "rn_xq9jy75y43kDXkvx.hub-lesson-import.json", "rn_y85XYRv5QfgZFQxv.hub-lesson-import.json", "rn_yj4y972FxCWnDnSg.hub-lesson-import.json"] },
    relFor(a) { return a.path; }, // v56+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "p3-compression-phys-v57": {
    chunk_law: "enforce", // the run-003 enforce flip — G-CHUNK fail-closed at violations === 0
    manifest: "hub-import-manifest-v57.json",
    manifest_version: 57,
    course_id: "igcse-physics-19",
    lesson_kind: "hub-lesson-import-1.5",
    kinds: { "hub-lesson-import-1.5": 127, "sme-question-package": 127 },
    adapter: "guided-lesson-0.6--hub-lesson-import-1.5",
    directive: "run the P3 run-003 beat-compression lane for igcse-physics-19 — import the compression tranche of record at resources commit E ea2b1005 (commit D ed529fcc): 119 compressed lessons + 0 re-derived packages (the 4 configuration sort-match checks re-derived under the strict thousands-grouping gate via the KIND_PRIORITY fallback, PR #1138 review follow-up aa23d6a9); the 853 over-budget beats hand-authored to law (bridge/opener/beat <= 45w, key points <= 30w) and every compressed note's §7 stream anchor re-pinned; G-CHUNK in ENFORCE mode — fail-closed at violations === 0 (the run-001/002 baseline 409/326/118 retires here). Operator directive 'run-003' (Discord DM 2026-11-20 04:06:17Z), trace a7d483b00dfcd098f78245352f0ff1e3.",
    promo: {
      commit: "ea2b1005d3ebd5579e68b84e622fa4c1729091f6",
      tree: "43740593d71db6d67dc53a6c691ba9f898f4bf20",
      parent: "ed529fccf5d6dcbd10c01797a78e105996ec4df5",
      trace: "a7d483b00dfcd098f78245352f0ff1e3",
    },
    integration_branch: null, // ancestry of record — the run-003 commits are on resources main
    artifact_pin: "ed529fccf5d6dcbd10c01797a78e105996ec4df5", // commit D — the run-003 compression source pin (fallback; every note carries its embedded pin below)
    artifact_pins_by_note: {"rn_2VnK66PqbvFKdKYt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S7GPh8BBPBbmhYKm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HZM2WRjPPT8Srcxt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_cTk2cs2h2BKQ3y3B":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QVmDs8X4szpds3cP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TWGVV6RXN3Ktqb9h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RvgxXR36425BFMcx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YBWYstSRgM2QPzQq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_R3ptwxGTTvdBFvyP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TsfqyK9BYMtN2Bfd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kb2VkFMdBTbmG33t":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vzGMZxqQtWYVWB7h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_b3XCzdtfQddbJjVf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Syxyh4Fct8KFg8NQ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wTtM2fQVVjntRm64":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mBqgkpZ3hbSBmWCC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_JCfdFrHsCkrmMbFj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T55t3HNsgyZcXZtN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_N4HX8tqbdhTQcHyS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xT8XsdJtDX5gNFXj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VyXFNyxZHZGkxqTG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vXPcH3vS8wv7BFkK":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pWzTTBv3B4yGFfj3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_yj4y972FxCWnDnSg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hkwmd9GSp3gdxxR5":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4tzwS4GZjPybwtkS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mbcBZkygY4YpG2bf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8Nv33F4dD3kkZnY6":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_J7ZcTWyRxRgWQ45R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_FCnWFz9MhgsqnZGM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jVwPmjqHbqQkXcjG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vfmJxw4VQgXKzXF3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MVnFKDMVkswzpmpw":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KpvF2TWr5fYHk2Jz":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_GkJG52NCN98ShGRm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hp2nK8XpN2SmjdQc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_rHKCkt3PTXDBpmJG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3YZNCXSQQqXTT6HR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TM4QVMgXVxs4vbfY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kdRjZHjHcpVZsD3h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jNJ4gTmcHqdFqsNh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V9tPMnX6Hq2XnqcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7Q8M9nVkr2FxCzxd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jXXsc4wt2344BjxX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6M5JB7CjvwdDykMS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_WJD4ZN4kQfzJNSPV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S2fg29M7cqvMj5kT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QzYRzzmwRxk2gKqV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5WvdZNzzhHdjj2Qq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Kd76WccxD9ytSJJC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_gBGX339WBpwyCrFF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DGkNCJRcCN4VQ28p":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3B8JxsSjJvR9B4fk":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sX8yyBxHn8bS7t46":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BX88twwgffRMgx82":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xq9jy75y43kDXkvx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_nzW5ppBTV3ZnfSYY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sf7s7s6bQ2cZv29s":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MMkxbt9y3M3XvXrc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dTP52nzhYb96XrJx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ZWrmDYtNGnmFycPM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qV5R2cKB59bSKD33":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_p2FmkrXqZSzFngpg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_by5FDNfkqdBCkmXb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9WM8QhSxmYpGhjqd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VvsXMdW3TB37JhWF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6ZCysv9GnNQmc3w2":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5g8Dd6y89tkCVJsN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qb9TBhB6VmnFGjvf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_fQSYvKRMDBj3s2Bx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pBp5Z5C2RHTKk7Wn":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T6S7R66N2wSZpWyc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vVdP57QhDYSVfZgy":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_v5JjfpT6grhtq3QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kJg2gwF77vdFZZ2H":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YWDXCCmjfjkJcs6c":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_x5m8QBWxtKvxQ9sx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_w25KHshCMNQWwftj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dgVRCKCwn4rTGxGZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HNXFQt7vM32g6PMv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KTZjJ7sPdDt4tkTH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6478QfpYNQDjZSvt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_XJ8qXfzZJJFKXHnF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Zh6Pw56rjdMkPCD4":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_tvwj4VZ6yFscPJfD":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_y85XYRv5QfgZFQxv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H6ZVkxvdNgYDvfFb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3wZh9qRT7qFJn9QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_t68QRDhwR6r5gxYX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2d6Yb8GwGfRRd6pZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DRQXrcSrmgQ7jcbZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wDdXr5k7gknQ7xJp":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_NdJGQM8BqHmTy7Vg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HqqBFgKRHykMMhbB":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H9chr9BWCfXYW472":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V3hNWh6QWrbCRHrX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9J7DQhskyxzhd7CP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DrqzYWZMScqGrbWT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6c2G8nJpFSnQnbcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MmqCNJfWbtYzRVqT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H2zGfgH76qYV5cmr":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DBGf3WVffDBNDp4R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2MpXPtNXvn8pQm3r":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8T5GfPn2q7sY2YCh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ncFJkGhXFsKrkNkH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2z53qk2CdWrVVc7V":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BBGMYy3Yx9Nm4GV3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BDkhS5vQpRd4hvwf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7ZMc3T3J4SJXfNdR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4SgDJv8rKxpQQSBh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bvyrkKqRBMKCRzHM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bGgYrQXP2tqrYwdV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RpyMnS5nqWSRWXXG":"7d493985c7729f30c2186e7e61a713ceacc96517","rn_k9wr3prcgSBg5vfw":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_pfndTqR6DTJGZ8xQ":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_CpJZQWzbvMcM8fw3":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_5hfYYFrc2XjMJCrq":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_GxNWbSMqkTN4zgZB":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_ZgGMNrRGBKvYxxFf":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_nyV7C6zmyKXWJjKg":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_4zdmGRWTg5ksK44N":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_K3p2R3ykwwvHV9dp":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_gDy2qTkY26r5sMtd":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_2R3NrjGfJJY29Hzv":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_ZCGJsYwy6S6FbbbW":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_Mrfn29ZgQMq8th5P":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_kN63sqWsc9QdHSVx":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_nC3BswtJzYw8k6nX":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_pqp4mfpHzGVtrjTT":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NfCjFmPfmMQ8pQSw":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_8wqvPtsCCh3gdJN5":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_RQK2MW3zRPNNzwtc":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_jzQZQcPRQkJvdYwJ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_zn4NVCRcTSNv8sRZ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_TPDdhwDYsrWgQB7R":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NZ5D2Mx9SXQY98wy":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BcxDP3RzXk3k7rwf":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_64pQyK4tm9P9rdKN":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BFQBSmVz2xFZVsB6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_ynsstfBQngnx2pgq":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PyxMmTd6S9pMDTt6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_WzQZfyNNFFFFghbF":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_gYqbXsJPfrqtg5yQ":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PZZFkywYbmP9bwyh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_FfvmFrDdhSsMk9rm":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_kxw7Ms4Pr7dQJykY":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_z4nNPFw97V9fDkyS":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NgxJhPpm5Zs7kFSz":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_qG9dxcQrRJJVDQf7":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_ws8NtMW3QwCs73Gh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NhRw6hdrVD4vmNJw":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_W3QnDKVK9mMQ3Mhg":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_HKZzkTMztGJvqXCd":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_TPSJT83Gh8nMCcVV":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_hkV9ncw6zTQqrbN5":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_ctTgFb5NSQTSQVSP":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_GVDsPK5gmYw5wqvG":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_8K4rhNpfVqrR8pHF":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_dx62W8M2b3RpDWjM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_25TjVtFjyh6Hmr8X":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_35snKWs7CjH7vshw":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_N74nsXGBw66yzqSf":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_J6rwHvcb9zhBpJCM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_MfKYy7mHFkx7zF9x":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_HhjktGSR32fxhHPW":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_SCPfx5yXVvZQSpgw":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mr7Dpsm3T3mCqmns":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_P8xWkdTw6SrvWYJx":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kTvJN82ZMcTrCypr":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_7Mn6fNZ3mz6pYFkg":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_g66ndvxcyxsTpKPn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_vctGRbxP4NVz34JT":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kxdTzqwVgkFBYVC3":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_6wZc5RHQn4qftvc8":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mf22KJj8JXw3DRHn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_r6HzX8DgQ84bGBMP":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_5VwtXpGcdNVHV2tm":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_vR82ncPDnnyGQ94P":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_p3SDZQRDzPCYhztZ":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_bktjjV5hs9qSQQDS":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_sb9rpDPgVq9JChng":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_xdVXyYb6CH5MyXws":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_9SWwrq7BZFhXQbsT":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_97j6FkgNn87V4vGC":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_Rc5mD3yzSVWknJzx":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_HQhkn6sZhxfKfbj3":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_7kByTFpXspTbVrWf":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tq52Kk7NNvjdsnPx":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_F4DQN5PJR8qD7dbw":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_H8r8FssR6Q3Ks7pc":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_KQ2Z3k364fVw9Gkq":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_6Pp9dDJX4bzTJvHh":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_ppyHPvm5ynFYPsg8":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tnYrJzct8r6GSYfy":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_TbkRRTNgrJZqfkhV":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_VrW4vQKk2VCQ2sQd":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_p8XznQx2MXjbvz38":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_sqCx39VrBpV7b3xJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_4cM2y5tCVYWZ9VMJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_ktPSHfBc5pVkTTj4":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_xKZn9BFkpxpy6pBG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_y9WPd7HxNXd6W7wx":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_vpyY8DrdsZGwBjBX":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_tmY2Kb5JP5h5Vjcf":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_g6D8Vm7wK3vwHhTG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_QFkHfwY9Brn5bhq8":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_djn7QGwpMBj2xb2q":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_8859pDM2R7Y4qVKc":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_dRYCKprDDBys3j4W":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_jzHmr535CQnZvdWC":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_hYbhpMKCjdqM8zQF":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_Bq7qqkK9XXXqnPKZ":"231141d399520f94577de83ea58d23d978972666","rn_SzSKSd7mN4zxw9yd":"231141d399520f94577de83ea58d23d978972666","rn_sMDdXt3jtZzq5k7b":"231141d399520f94577de83ea58d23d978972666","rn_Hm9hzsXmd3k7p72w":"231141d399520f94577de83ea58d23d978972666","rn_4pYc25zm7r569G3H":"231141d399520f94577de83ea58d23d978972666","rn_xtDjSxws2YwbcXng":"231141d399520f94577de83ea58d23d978972666","rn_y8W2TJWjqNdWsDRK":"231141d399520f94577de83ea58d23d978972666","rn_P9fVPZXjF5PsbcfR":"231141d399520f94577de83ea58d23d978972666","rn_nMtV46phMjTP6W3s":"231141d399520f94577de83ea58d23d978972666","rn_t5JpRMQTMvwVBgrK":"231141d399520f94577de83ea58d23d978972666","rn_S9XBhFdwtjPR4ZJd":"231141d399520f94577de83ea58d23d978972666","rn_nm2zgPN9f3S5WnB5":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CPTftXDkhPysSmWM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_tgtnxj2vfCYQqbQy":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_gPNH4hG4sPVYXrDk":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_4TGW9N7YpJ6fqy5W":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_BRnQ2m5bQj36nK3T":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_fw6NFrfWcsgZpNpW":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_DPzwCBzdqcWJHpyQ":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_vVJjCmGbcDY2Ck9G":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_brvXTR6qywMXZxJR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_nKkQDZXgBW9W8DwG":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_2cSGKYqsSGzSm5r7":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CkXqQm5SjVpzmjSM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_sCvWwMvSCq7vf7cR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_QbhsdjdNpgkfQxS6":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_X6gTfQ5T8ytPfDgR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_NNfV9RDRtDq4fKCm":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_qRXSsjyzyZsJnc7k":"7378f2498a76501a907a0bda9724237bd4486663","rn_CGsRy4NGjCQRGgXs":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_sCQKxCPZqCRshTsZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_x2cfFnFT6j99Q25F":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NZDqQdFYGgTTBGjz":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6nfRDC4jtDHbdbqZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_kwZSCXKYc7tWwWsK":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_MkbHy3WPzVJVYhy4":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_2rJ8QxCk32vxKTN3":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_27dbWmcwsCf9k5JW":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6jFtNNZ6G5q86Wbk":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NPzyvfByCy3bwH6f":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_7txVGXxCfkcpWhNg":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_34xmznRtwfxFVBrv":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_3BY6d33PGXMGkgP7":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_fc4RtMw8kkGWFTrq":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_6mmXMQzgwqHvN6yg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_xyy6KxPcBNZs8fYX":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_2dRQSWp7xJJJ7MBj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_ZpkRF2B94q6dBpfN":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_MhjqBYqSPhvcDJHg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_53R93WRgQZvbj4Xj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zFt2dHy9krWbkSKb":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_PJm6gGXDSFg2j4DJ":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_crVHckMJcJw7d56s":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Kv6WmJssTtqT56Pj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_N2VFzZptQZMnYvDp":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Hy9CCn3FFsxHWdp3":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zDcyphC9qpScTM69":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_PN8mKxRDH8y6kkt8":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_t7Fd2kvHYDqjpQqq":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_7Rw9wV7TRTpxsmyV":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_78VnVvwXpYGkNvpQ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_Jg4wDZyJTjK4pd2m":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_6pGX3J3F2CsK9zmb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_d6rhyBC8xRPrNzcB":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_wQyPHSfChQQyF3cb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_8wtzj5Q4NvmC6hCN":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_kV3YBChFYxDBXBXc":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_tFTBtf7Ktxt4hsgJ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_yySm7WrX6RT6F2St":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_4z3tghDn6drwN73n":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_YzQZm2KpP9265K68":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_CpCCPYCRk4WBGrNs":"9c278f619b85b60d65573e80790a3ff261f8fa93"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — untouched prior-generation provenance
    schemas: {
      hub: "/home/z/my-project/scripts/run002-survivors/schema/hub-lesson-import.1.5.schema.json",
      pkg: "/home/z/my-project/scripts/run002-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.5.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/run003-survivors/hub-import-manifest-v57.json",
      int3: "/home/z/my-project/scripts/run003-survivors/INT-3-transform-record-p3-compression-igcse-physics-19.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261120-p3-compression-physics.json",
    identity: {"notes":127,"lessons":271,"checks":2439,"keyPoints":1296,"distractors":4065,"glossaryTerms":494,"figures":385,"figures_module_mapped":372,"figures_note_level":13,"workedExamples_populated":59,"workedExamples_null":68,"authored_chars_conserved":1483255},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 254,
    note_count: 127,
    wave_count: 13,
    id_prefix: "igcse-physics",
    manifest_min_bytes: 1000,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.5", "sme-question-package/1.5"],
    landing: "revision", // declared G-DELTA: exactly the 119 declared files re-pin (119 compressed lessons + 0 re-derived packages); everything else byte-identical
    pilotDelta: { files: ["rn_25TjVtFjyh6Hmr8X.hub-lesson-import.json", "rn_2R3NrjGfJJY29Hzv.hub-lesson-import.json", "rn_2cSGKYqsSGzSm5r7.hub-lesson-import.json", "rn_35snKWs7CjH7vshw.hub-lesson-import.json", "rn_4TGW9N7YpJ6fqy5W.hub-lesson-import.json", "rn_4cM2y5tCVYWZ9VMJ.hub-lesson-import.json", "rn_4pYc25zm7r569G3H.hub-lesson-import.json", "rn_4zdmGRWTg5ksK44N.hub-lesson-import.json", "rn_5VwtXpGcdNVHV2tm.hub-lesson-import.json", "rn_64pQyK4tm9P9rdKN.hub-lesson-import.json", "rn_6Pp9dDJX4bzTJvHh.hub-lesson-import.json", "rn_6wZc5RHQn4qftvc8.hub-lesson-import.json", "rn_7kByTFpXspTbVrWf.hub-lesson-import.json", "rn_8859pDM2R7Y4qVKc.hub-lesson-import.json", "rn_8K4rhNpfVqrR8pHF.hub-lesson-import.json", "rn_8wqvPtsCCh3gdJN5.hub-lesson-import.json", "rn_97j6FkgNn87V4vGC.hub-lesson-import.json", "rn_9SWwrq7BZFhXQbsT.hub-lesson-import.json", "rn_BFQBSmVz2xFZVsB6.hub-lesson-import.json", "rn_BRnQ2m5bQj36nK3T.hub-lesson-import.json", "rn_BcxDP3RzXk3k7rwf.hub-lesson-import.json", "rn_Bq7qqkK9XXXqnPKZ.hub-lesson-import.json", "rn_CPTftXDkhPysSmWM.hub-lesson-import.json", "rn_CkXqQm5SjVpzmjSM.hub-lesson-import.json", "rn_CpJZQWzbvMcM8fw3.hub-lesson-import.json", "rn_DPzwCBzdqcWJHpyQ.hub-lesson-import.json", "rn_F4DQN5PJR8qD7dbw.hub-lesson-import.json", "rn_FfvmFrDdhSsMk9rm.hub-lesson-import.json", "rn_GVDsPK5gmYw5wqvG.hub-lesson-import.json", "rn_GxNWbSMqkTN4zgZB.hub-lesson-import.json", "rn_H8r8FssR6Q3Ks7pc.hub-lesson-import.json", "rn_HKZzkTMztGJvqXCd.hub-lesson-import.json", "rn_HQhkn6sZhxfKfbj3.hub-lesson-import.json", "rn_HhjktGSR32fxhHPW.hub-lesson-import.json", "rn_J6rwHvcb9zhBpJCM.hub-lesson-import.json", "rn_K3p2R3ykwwvHV9dp.hub-lesson-import.json", "rn_KQ2Z3k364fVw9Gkq.hub-lesson-import.json", "rn_MfKYy7mHFkx7zF9x.hub-lesson-import.json", "rn_Mrfn29ZgQMq8th5P.hub-lesson-import.json", "rn_N74nsXGBw66yzqSf.hub-lesson-import.json", "rn_NNfV9RDRtDq4fKCm.hub-lesson-import.json", "rn_NZ5D2Mx9SXQY98wy.hub-lesson-import.json", "rn_NfCjFmPfmMQ8pQSw.hub-lesson-import.json", "rn_NgxJhPpm5Zs7kFSz.hub-lesson-import.json", "rn_NhRw6hdrVD4vmNJw.hub-lesson-import.json", "rn_P8xWkdTw6SrvWYJx.hub-lesson-import.json", "rn_P9fVPZXjF5PsbcfR.hub-lesson-import.json", "rn_PZZFkywYbmP9bwyh.hub-lesson-import.json", "rn_PyxMmTd6S9pMDTt6.hub-lesson-import.json", "rn_QFkHfwY9Brn5bhq8.hub-lesson-import.json", "rn_QbhsdjdNpgkfQxS6.hub-lesson-import.json", "rn_RQK2MW3zRPNNzwtc.hub-lesson-import.json", "rn_Rc5mD3yzSVWknJzx.hub-lesson-import.json", "rn_RpyMnS5nqWSRWXXG.hub-lesson-import.json", "rn_S9XBhFdwtjPR4ZJd.hub-lesson-import.json", "rn_SCPfx5yXVvZQSpgw.hub-lesson-import.json", "rn_TPDdhwDYsrWgQB7R.hub-lesson-import.json", "rn_TPSJT83Gh8nMCcVV.hub-lesson-import.json", "rn_TbkRRTNgrJZqfkhV.hub-lesson-import.json", "rn_VrW4vQKk2VCQ2sQd.hub-lesson-import.json", "rn_W3QnDKVK9mMQ3Mhg.hub-lesson-import.json", "rn_WzQZfyNNFFFFghbF.hub-lesson-import.json", "rn_X6gTfQ5T8ytPfDgR.hub-lesson-import.json", "rn_ZCGJsYwy6S6FbbbW.hub-lesson-import.json", "rn_ZgGMNrRGBKvYxxFf.hub-lesson-import.json", "rn_brvXTR6qywMXZxJR.hub-lesson-import.json", "rn_ctTgFb5NSQTSQVSP.hub-lesson-import.json", "rn_dRYCKprDDBys3j4W.hub-lesson-import.json", "rn_djn7QGwpMBj2xb2q.hub-lesson-import.json", "rn_dx62W8M2b3RpDWjM.hub-lesson-import.json", "rn_fw6NFrfWcsgZpNpW.hub-lesson-import.json", "rn_g66ndvxcyxsTpKPn.hub-lesson-import.json", "rn_g6D8Vm7wK3vwHhTG.hub-lesson-import.json", "rn_gDy2qTkY26r5sMtd.hub-lesson-import.json", "rn_gPNH4hG4sPVYXrDk.hub-lesson-import.json", "rn_gYqbXsJPfrqtg5yQ.hub-lesson-import.json", "rn_hYbhpMKCjdqM8zQF.hub-lesson-import.json", "rn_hkV9ncw6zTQqrbN5.hub-lesson-import.json", "rn_jzHmr535CQnZvdWC.hub-lesson-import.json", "rn_jzQZQcPRQkJvdYwJ.hub-lesson-import.json", "rn_k9wr3prcgSBg5vfw.hub-lesson-import.json", "rn_kN63sqWsc9QdHSVx.hub-lesson-import.json", "rn_kTvJN82ZMcTrCypr.hub-lesson-import.json", "rn_ktPSHfBc5pVkTTj4.hub-lesson-import.json", "rn_kxdTzqwVgkFBYVC3.hub-lesson-import.json", "rn_kxw7Ms4Pr7dQJykY.hub-lesson-import.json", "rn_mf22KJj8JXw3DRHn.hub-lesson-import.json", "rn_mr7Dpsm3T3mCqmns.hub-lesson-import.json", "rn_nC3BswtJzYw8k6nX.hub-lesson-import.json", "rn_nKkQDZXgBW9W8DwG.hub-lesson-import.json", "rn_nm2zgPN9f3S5WnB5.hub-lesson-import.json", "rn_nyV7C6zmyKXWJjKg.hub-lesson-import.json", "rn_p3SDZQRDzPCYhztZ.hub-lesson-import.json", "rn_p8XznQx2MXjbvz38.hub-lesson-import.json", "rn_pfndTqR6DTJGZ8xQ.hub-lesson-import.json", "rn_ppyHPvm5ynFYPsg8.hub-lesson-import.json", "rn_pqp4mfpHzGVtrjTT.hub-lesson-import.json", "rn_qG9dxcQrRJJVDQf7.hub-lesson-import.json", "rn_r6HzX8DgQ84bGBMP.hub-lesson-import.json", "rn_sCvWwMvSCq7vf7cR.hub-lesson-import.json", "rn_sMDdXt3jtZzq5k7b.hub-lesson-import.json", "rn_sb9rpDPgVq9JChng.hub-lesson-import.json", "rn_sqCx39VrBpV7b3xJ.hub-lesson-import.json", "rn_t5JpRMQTMvwVBgrK.hub-lesson-import.json", "rn_tgtnxj2vfCYQqbQy.hub-lesson-import.json", "rn_tmY2Kb5JP5h5Vjcf.hub-lesson-import.json", "rn_tnYrJzct8r6GSYfy.hub-lesson-import.json", "rn_tq52Kk7NNvjdsnPx.hub-lesson-import.json", "rn_vVJjCmGbcDY2Ck9G.hub-lesson-import.json", "rn_vctGRbxP4NVz34JT.hub-lesson-import.json", "rn_vpyY8DrdsZGwBjBX.hub-lesson-import.json", "rn_ws8NtMW3QwCs73Gh.hub-lesson-import.json", "rn_xKZn9BFkpxpy6pBG.hub-lesson-import.json", "rn_xdVXyYb6CH5MyXws.hub-lesson-import.json", "rn_xtDjSxws2YwbcXng.hub-lesson-import.json", "rn_y9WPd7HxNXd6W7wx.hub-lesson-import.json", "rn_ynsstfBQngnx2pgq.hub-lesson-import.json", "rn_z4nNPFw97V9fDkyS.hub-lesson-import.json", "rn_zn4NVCRcTSNv8sRZ.hub-lesson-import.json"] },
    relFor(a) { return a.path; }, // v56+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.5" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.5/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.2/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "p3-compression-bio-v58": {
    chunk_law: "enforce", // the run-003 enforce flip — G-CHUNK fail-closed at violations === 0
    manifest: "hub-import-manifest-v58.json",
    manifest_version: 58,
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 44, "sme-question-package": 44 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the P3 run-003 beat-compression lane for igcse-biology-19 — import the compression tranche of record at resources commit E ea2b1005 (commit D ed529fcc): 44 compressed lessons + 0 re-derived packages (the 4 configuration sort-match checks re-derived under the strict thousands-grouping gate via the KIND_PRIORITY fallback, PR #1138 review follow-up aa23d6a9); the 853 over-budget beats hand-authored to law (bridge/opener/beat <= 45w, key points <= 30w) and every compressed note's §7 stream anchor re-pinned; G-CHUNK in ENFORCE mode — fail-closed at violations === 0 (the run-001/002 baseline 409/326/118 retires here). Operator directive 'run-003' (Discord DM 2026-11-20 04:06:17Z), trace a7d483b00dfcd098f78245352f0ff1e3.",
    promo: {
      commit: "ea2b1005d3ebd5579e68b84e622fa4c1729091f6",
      tree: "43740593d71db6d67dc53a6c691ba9f898f4bf20",
      parent: "ed529fccf5d6dcbd10c01797a78e105996ec4df5",
      trace: "a7d483b00dfcd098f78245352f0ff1e3",
    },
    integration_branch: null, // ancestry of record — the run-003 commits are on resources main
    artifact_pin: "ed529fccf5d6dcbd10c01797a78e105996ec4df5", // commit D — the run-003 compression source pin (fallback; every note carries its embedded pin below)
    artifact_pins_by_note: {"rn_2VnK66PqbvFKdKYt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S7GPh8BBPBbmhYKm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HZM2WRjPPT8Srcxt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_cTk2cs2h2BKQ3y3B":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QVmDs8X4szpds3cP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TWGVV6RXN3Ktqb9h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RvgxXR36425BFMcx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YBWYstSRgM2QPzQq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_R3ptwxGTTvdBFvyP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TsfqyK9BYMtN2Bfd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kb2VkFMdBTbmG33t":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vzGMZxqQtWYVWB7h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_b3XCzdtfQddbJjVf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Syxyh4Fct8KFg8NQ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wTtM2fQVVjntRm64":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mBqgkpZ3hbSBmWCC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_JCfdFrHsCkrmMbFj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T55t3HNsgyZcXZtN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_N4HX8tqbdhTQcHyS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xT8XsdJtDX5gNFXj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VyXFNyxZHZGkxqTG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vXPcH3vS8wv7BFkK":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pWzTTBv3B4yGFfj3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_yj4y972FxCWnDnSg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hkwmd9GSp3gdxxR5":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4tzwS4GZjPybwtkS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_mbcBZkygY4YpG2bf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8Nv33F4dD3kkZnY6":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_J7ZcTWyRxRgWQ45R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_FCnWFz9MhgsqnZGM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jVwPmjqHbqQkXcjG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vfmJxw4VQgXKzXF3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MVnFKDMVkswzpmpw":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KpvF2TWr5fYHk2Jz":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_GkJG52NCN98ShGRm":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Hp2nK8XpN2SmjdQc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_rHKCkt3PTXDBpmJG":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3YZNCXSQQqXTT6HR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_TM4QVMgXVxs4vbfY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kdRjZHjHcpVZsD3h":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jNJ4gTmcHqdFqsNh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V9tPMnX6Hq2XnqcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7Q8M9nVkr2FxCzxd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_jXXsc4wt2344BjxX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6M5JB7CjvwdDykMS":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_WJD4ZN4kQfzJNSPV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_S2fg29M7cqvMj5kT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_QzYRzzmwRxk2gKqV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5WvdZNzzhHdjj2Qq":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Kd76WccxD9ytSJJC":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_gBGX339WBpwyCrFF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DGkNCJRcCN4VQ28p":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3B8JxsSjJvR9B4fk":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sX8yyBxHn8bS7t46":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BX88twwgffRMgx82":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_xq9jy75y43kDXkvx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_nzW5ppBTV3ZnfSYY":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_sf7s7s6bQ2cZv29s":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MMkxbt9y3M3XvXrc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dTP52nzhYb96XrJx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ZWrmDYtNGnmFycPM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qV5R2cKB59bSKD33":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_p2FmkrXqZSzFngpg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_by5FDNfkqdBCkmXb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9WM8QhSxmYpGhjqd":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_VvsXMdW3TB37JhWF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6ZCysv9GnNQmc3w2":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_5g8Dd6y89tkCVJsN":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_qb9TBhB6VmnFGjvf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_fQSYvKRMDBj3s2Bx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_pBp5Z5C2RHTKk7Wn":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_T6S7R66N2wSZpWyc":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_vVdP57QhDYSVfZgy":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_v5JjfpT6grhtq3QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_kJg2gwF77vdFZZ2H":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_YWDXCCmjfjkJcs6c":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_x5m8QBWxtKvxQ9sx":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_w25KHshCMNQWwftj":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_dgVRCKCwn4rTGxGZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HNXFQt7vM32g6PMv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_KTZjJ7sPdDt4tkTH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6478QfpYNQDjZSvt":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_XJ8qXfzZJJFKXHnF":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_Zh6Pw56rjdMkPCD4":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_tvwj4VZ6yFscPJfD":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_y85XYRv5QfgZFQxv":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H6ZVkxvdNgYDvfFb":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_3wZh9qRT7qFJn9QW":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_t68QRDhwR6r5gxYX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2d6Yb8GwGfRRd6pZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DRQXrcSrmgQ7jcbZ":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_wDdXr5k7gknQ7xJp":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_NdJGQM8BqHmTy7Vg":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_HqqBFgKRHykMMhbB":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H9chr9BWCfXYW472":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_V3hNWh6QWrbCRHrX":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_9J7DQhskyxzhd7CP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DrqzYWZMScqGrbWT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_6c2G8nJpFSnQnbcP":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_MmqCNJfWbtYzRVqT":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_H2zGfgH76qYV5cmr":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_DBGf3WVffDBNDp4R":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2MpXPtNXvn8pQm3r":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_8T5GfPn2q7sY2YCh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_ncFJkGhXFsKrkNkH":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_2z53qk2CdWrVVc7V":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BBGMYy3Yx9Nm4GV3":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_BDkhS5vQpRd4hvwf":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_7ZMc3T3J4SJXfNdR":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_4SgDJv8rKxpQQSBh":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bvyrkKqRBMKCRzHM":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_bGgYrQXP2tqrYwdV":"0ef5c2ccaa86167c30d6bc4446d64415230d4310","rn_RpyMnS5nqWSRWXXG":"7d493985c7729f30c2186e7e61a713ceacc96517","rn_k9wr3prcgSBg5vfw":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_pfndTqR6DTJGZ8xQ":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_CpJZQWzbvMcM8fw3":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_5hfYYFrc2XjMJCrq":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_GxNWbSMqkTN4zgZB":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_ZgGMNrRGBKvYxxFf":"aa6485187429e0911b4a47a8a468e256bb41ce32","rn_nyV7C6zmyKXWJjKg":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_4zdmGRWTg5ksK44N":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_K3p2R3ykwwvHV9dp":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_gDy2qTkY26r5sMtd":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_2R3NrjGfJJY29Hzv":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_ZCGJsYwy6S6FbbbW":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_Mrfn29ZgQMq8th5P":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_kN63sqWsc9QdHSVx":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_nC3BswtJzYw8k6nX":"bfae9977809436fc2e5c20967bf2581f67a52bec","rn_pqp4mfpHzGVtrjTT":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NfCjFmPfmMQ8pQSw":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_8wqvPtsCCh3gdJN5":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_RQK2MW3zRPNNzwtc":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_jzQZQcPRQkJvdYwJ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_zn4NVCRcTSNv8sRZ":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_TPDdhwDYsrWgQB7R":"0cea83a781024eccd40da9bd5025f43b9b1c0c75","rn_NZ5D2Mx9SXQY98wy":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BcxDP3RzXk3k7rwf":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_64pQyK4tm9P9rdKN":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_BFQBSmVz2xFZVsB6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_ynsstfBQngnx2pgq":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PyxMmTd6S9pMDTt6":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_WzQZfyNNFFFFghbF":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_gYqbXsJPfrqtg5yQ":"275f3b535d78552d09e07f65fb9347e570eae68d","rn_PZZFkywYbmP9bwyh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_FfvmFrDdhSsMk9rm":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_kxw7Ms4Pr7dQJykY":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_z4nNPFw97V9fDkyS":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NgxJhPpm5Zs7kFSz":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_qG9dxcQrRJJVDQf7":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_ws8NtMW3QwCs73Gh":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_NhRw6hdrVD4vmNJw":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_W3QnDKVK9mMQ3Mhg":"502107a3fcacad2340d0ac5e66b5ad93ef32800c","rn_HKZzkTMztGJvqXCd":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_TPSJT83Gh8nMCcVV":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_hkV9ncw6zTQqrbN5":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_ctTgFb5NSQTSQVSP":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_GVDsPK5gmYw5wqvG":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_8K4rhNpfVqrR8pHF":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_dx62W8M2b3RpDWjM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_25TjVtFjyh6Hmr8X":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_35snKWs7CjH7vshw":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_N74nsXGBw66yzqSf":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_J6rwHvcb9zhBpJCM":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_MfKYy7mHFkx7zF9x":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_HhjktGSR32fxhHPW":"dad406f1ecd8919cbcddd4c429b20f4f1aadae24","rn_SCPfx5yXVvZQSpgw":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mr7Dpsm3T3mCqmns":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_P8xWkdTw6SrvWYJx":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kTvJN82ZMcTrCypr":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_7Mn6fNZ3mz6pYFkg":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_g66ndvxcyxsTpKPn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_vctGRbxP4NVz34JT":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_kxdTzqwVgkFBYVC3":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_6wZc5RHQn4qftvc8":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_mf22KJj8JXw3DRHn":"8f834fff738f114f05e2078aedf5fdaad53b9ff7","rn_r6HzX8DgQ84bGBMP":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_5VwtXpGcdNVHV2tm":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_vR82ncPDnnyGQ94P":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_p3SDZQRDzPCYhztZ":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_bktjjV5hs9qSQQDS":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_sb9rpDPgVq9JChng":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_xdVXyYb6CH5MyXws":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_9SWwrq7BZFhXQbsT":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_97j6FkgNn87V4vGC":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_Rc5mD3yzSVWknJzx":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_HQhkn6sZhxfKfbj3":"c40b8b2849356ad2c27c4ef9c9e89d301622dcaf","rn_7kByTFpXspTbVrWf":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tq52Kk7NNvjdsnPx":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_F4DQN5PJR8qD7dbw":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_H8r8FssR6Q3Ks7pc":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_KQ2Z3k364fVw9Gkq":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_6Pp9dDJX4bzTJvHh":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_ppyHPvm5ynFYPsg8":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_tnYrJzct8r6GSYfy":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_TbkRRTNgrJZqfkhV":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_VrW4vQKk2VCQ2sQd":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_p8XznQx2MXjbvz38":"8788fc85a2c111be22458fcefa3dac247e0d1f46","rn_sqCx39VrBpV7b3xJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_4cM2y5tCVYWZ9VMJ":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_ktPSHfBc5pVkTTj4":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_xKZn9BFkpxpy6pBG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_y9WPd7HxNXd6W7wx":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_vpyY8DrdsZGwBjBX":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_tmY2Kb5JP5h5Vjcf":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_g6D8Vm7wK3vwHhTG":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_QFkHfwY9Brn5bhq8":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_djn7QGwpMBj2xb2q":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_8859pDM2R7Y4qVKc":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_dRYCKprDDBys3j4W":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_jzHmr535CQnZvdWC":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_hYbhpMKCjdqM8zQF":"6312d659ec0db635b658e43ed74f1960e547eeb4","rn_Bq7qqkK9XXXqnPKZ":"231141d399520f94577de83ea58d23d978972666","rn_SzSKSd7mN4zxw9yd":"231141d399520f94577de83ea58d23d978972666","rn_sMDdXt3jtZzq5k7b":"231141d399520f94577de83ea58d23d978972666","rn_Hm9hzsXmd3k7p72w":"231141d399520f94577de83ea58d23d978972666","rn_4pYc25zm7r569G3H":"231141d399520f94577de83ea58d23d978972666","rn_xtDjSxws2YwbcXng":"231141d399520f94577de83ea58d23d978972666","rn_y8W2TJWjqNdWsDRK":"231141d399520f94577de83ea58d23d978972666","rn_P9fVPZXjF5PsbcfR":"231141d399520f94577de83ea58d23d978972666","rn_nMtV46phMjTP6W3s":"231141d399520f94577de83ea58d23d978972666","rn_t5JpRMQTMvwVBgrK":"231141d399520f94577de83ea58d23d978972666","rn_S9XBhFdwtjPR4ZJd":"231141d399520f94577de83ea58d23d978972666","rn_nm2zgPN9f3S5WnB5":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CPTftXDkhPysSmWM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_tgtnxj2vfCYQqbQy":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_gPNH4hG4sPVYXrDk":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_4TGW9N7YpJ6fqy5W":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_BRnQ2m5bQj36nK3T":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_fw6NFrfWcsgZpNpW":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_DPzwCBzdqcWJHpyQ":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_vVJjCmGbcDY2Ck9G":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_brvXTR6qywMXZxJR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_nKkQDZXgBW9W8DwG":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_2cSGKYqsSGzSm5r7":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_CkXqQm5SjVpzmjSM":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_sCvWwMvSCq7vf7cR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_QbhsdjdNpgkfQxS6":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_X6gTfQ5T8ytPfDgR":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_NNfV9RDRtDq4fKCm":"cc306b3975b614565c1a0f18cb3bd1ca9682142d","rn_qRXSsjyzyZsJnc7k":"7378f2498a76501a907a0bda9724237bd4486663","rn_CGsRy4NGjCQRGgXs":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_sCQKxCPZqCRshTsZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_x2cfFnFT6j99Q25F":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NZDqQdFYGgTTBGjz":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6nfRDC4jtDHbdbqZ":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_kwZSCXKYc7tWwWsK":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_MkbHy3WPzVJVYhy4":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_2rJ8QxCk32vxKTN3":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_27dbWmcwsCf9k5JW":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_6jFtNNZ6G5q86Wbk":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_NPzyvfByCy3bwH6f":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_7txVGXxCfkcpWhNg":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_34xmznRtwfxFVBrv":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_3BY6d33PGXMGkgP7":"7b80fbde5e2b4dfb70a38e590d4a8b8493ced634","rn_fc4RtMw8kkGWFTrq":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_6mmXMQzgwqHvN6yg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_xyy6KxPcBNZs8fYX":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_2dRQSWp7xJJJ7MBj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_ZpkRF2B94q6dBpfN":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_MhjqBYqSPhvcDJHg":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_53R93WRgQZvbj4Xj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zFt2dHy9krWbkSKb":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_PJm6gGXDSFg2j4DJ":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_crVHckMJcJw7d56s":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Kv6WmJssTtqT56Pj":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_N2VFzZptQZMnYvDp":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_Hy9CCn3FFsxHWdp3":"832d0f08d887d4e2bded6023709cf6a130a6a740","rn_zDcyphC9qpScTM69":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_PN8mKxRDH8y6kkt8":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_t7Fd2kvHYDqjpQqq":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_7Rw9wV7TRTpxsmyV":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_78VnVvwXpYGkNvpQ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_Jg4wDZyJTjK4pd2m":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_6pGX3J3F2CsK9zmb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_d6rhyBC8xRPrNzcB":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_wQyPHSfChQQyF3cb":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_8wtzj5Q4NvmC6hCN":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_kV3YBChFYxDBXBXc":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_tFTBtf7Ktxt4hsgJ":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_yySm7WrX6RT6F2St":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_4z3tghDn6drwN73n":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_YzQZm2KpP9265K68":"9c278f619b85b60d65573e80790a3ff261f8fa93","rn_CpCCPYCRk4WBGrNs":"9c278f619b85b60d65573e80790a3ff261f8fa93"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — untouched prior-generation provenance
    schemas: {
      hub: "/home/z/my-project/scripts/run002-survivors/schema/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/run002-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/run003-survivors/hub-import-manifest-v58.json",
      int3: "/home/z/my-project/scripts/run003-survivors/INT-3-transform-record-p3-compression-igcse-biology-19.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261120-p3-compression-biology.json",
    identity: {"notes":44,"lessons":85,"checks":765,"keyPoints":400,"distractors":1275,"glossaryTerms":155,"figures":97,"figures_module_mapped":93,"figures_note_level":4,"workedExamples_populated":1,"workedExamples_null":43,"authored_chars_conserved":443914},
    figures_feed: true,
    checks_feed: true,
    artifact_count: 88,
    note_count: 44,
    wave_count: 4,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.5"],
    landing: "revision", // declared G-DELTA: exactly the 44 declared files re-pin (44 compressed lessons + 0 re-derived packages); everything else byte-identical
    pilotDelta: { files: ["rn_27dbWmcwsCf9k5JW.hub-lesson-import.json", "rn_2dRQSWp7xJJJ7MBj.hub-lesson-import.json", "rn_2rJ8QxCk32vxKTN3.hub-lesson-import.json", "rn_34xmznRtwfxFVBrv.hub-lesson-import.json", "rn_3BY6d33PGXMGkgP7.hub-lesson-import.json", "rn_4z3tghDn6drwN73n.hub-lesson-import.json", "rn_53R93WRgQZvbj4Xj.hub-lesson-import.json", "rn_6jFtNNZ6G5q86Wbk.hub-lesson-import.json", "rn_6mmXMQzgwqHvN6yg.hub-lesson-import.json", "rn_6nfRDC4jtDHbdbqZ.hub-lesson-import.json", "rn_6pGX3J3F2CsK9zmb.hub-lesson-import.json", "rn_78VnVvwXpYGkNvpQ.hub-lesson-import.json", "rn_7Rw9wV7TRTpxsmyV.hub-lesson-import.json", "rn_7txVGXxCfkcpWhNg.hub-lesson-import.json", "rn_8wtzj5Q4NvmC6hCN.hub-lesson-import.json", "rn_CGsRy4NGjCQRGgXs.hub-lesson-import.json", "rn_CpCCPYCRk4WBGrNs.hub-lesson-import.json", "rn_Hy9CCn3FFsxHWdp3.hub-lesson-import.json", "rn_Jg4wDZyJTjK4pd2m.hub-lesson-import.json", "rn_Kv6WmJssTtqT56Pj.hub-lesson-import.json", "rn_MhjqBYqSPhvcDJHg.hub-lesson-import.json", "rn_MkbHy3WPzVJVYhy4.hub-lesson-import.json", "rn_N2VFzZptQZMnYvDp.hub-lesson-import.json", "rn_NPzyvfByCy3bwH6f.hub-lesson-import.json", "rn_NZDqQdFYGgTTBGjz.hub-lesson-import.json", "rn_PJm6gGXDSFg2j4DJ.hub-lesson-import.json", "rn_PN8mKxRDH8y6kkt8.hub-lesson-import.json", "rn_YzQZm2KpP9265K68.hub-lesson-import.json", "rn_ZpkRF2B94q6dBpfN.hub-lesson-import.json", "rn_crVHckMJcJw7d56s.hub-lesson-import.json", "rn_d6rhyBC8xRPrNzcB.hub-lesson-import.json", "rn_fc4RtMw8kkGWFTrq.hub-lesson-import.json", "rn_kV3YBChFYxDBXBXc.hub-lesson-import.json", "rn_kwZSCXKYc7tWwWsK.hub-lesson-import.json", "rn_qRXSsjyzyZsJnc7k.hub-lesson-import.json", "rn_sCQKxCPZqCRshTsZ.hub-lesson-import.json", "rn_t7Fd2kvHYDqjpQqq.hub-lesson-import.json", "rn_tFTBtf7Ktxt4hsgJ.hub-lesson-import.json", "rn_wQyPHSfChQQyF3cb.hub-lesson-import.json", "rn_x2cfFnFT6j99Q25F.hub-lesson-import.json", "rn_xyy6KxPcBNZs8fYX.hub-lesson-import.json", "rn_yySm7WrX6RT6F2St.hub-lesson-import.json", "rn_zDcyphC9qpScTM69.hub-lesson-import.json", "rn_zFt2dHy9krWbkSKb.hub-lesson-import.json"] },
    relFor(a) { return a.path; }, // v56+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },
  "bio-stageb4-v59": {
    chunk_law: "enforce", // the run-003 law carried onto the landing — the 44 wave-4 beats were compressed to it pre-landing (0 violations measured over the 16 revised wrappers)
    manifest: "hub-import-manifest-v59.json",
    manifest_version: 59,
    course_id: "igcse-biology-19",
    lesson_kind: "hub-lesson-import-1.6",
    kinds: { "hub-lesson-import-1.6": 60, "sme-question-package": 60 },
    adapter: "guided-lesson-0.7--hub-lesson-import-1.6",
    directive: "run the BIOLOGY-4BI1 stage-B wave-4 chain \u2014 import the igcse-biology-19 stage-B wave-4 tranche of record (the fourth register bucket of the frozen B4 partition: 16 levels-of-organisation + movement-of-substances + nutrition notes end-to-end at the 0.7/1.6 generation, register rows 44..59 0-based; 29 lessons / 261 checks = 145 MCQ + 58 recall + 29 explain-why + 29 application; 44 figures all module-mapped heading-unique; glossary 52; workedExamples 1 populated + 15 designed nulls) \u2014 biology-scope manifest v59 REBASED CUMULATIVE (the programme-level v-series continues: chemistry v1..v17 + v32 + v53/v56, physics v18..v31 + v54/v57, biology v33..v38 + v55/v58; 120 artifacts = 88 prior re-pinned byte-identical to the post-P3 bytes of record, 88/88 sha-exact vs the live hub tree, + 32 wave-4 first issues), resources chain a249487ce9 (commit A2 \u2014 the run-003 compression re-issue of the 16 wave-4 lesson wrappers: 16 prerequisite bridges + 28 module openers hand-authored into the [33,45]-word window, chunk law 0 violations) + ab60c3c754 (commit C2 \u2014 manifest v59 + INT-3-transform-record-bio-stageb4-v59 + the rebase record) with the pre-P3 v38 manifest superseded. Declared hub landing = 32/32 first issues + 88/88 identical-exists + the runner-owned guided-import.json re-issued with all 60 rows (pilot + waves 1..4). Operator directive of record: '(a) bio register W4' (zai-web session web-e79a3bd8, 2026-12-15) \u2014 trace 1a27a4596b8bfa05.",
    promo: {
      commit: "ab60c3c754f50c8504b91347f3d2530eadc9466c",
      tree: "9dd8d24d2f6aa8c36f1712c75b78d669cfbb6e76",
      parent: "a249487ce925e36ef8e6321889cb834befd57603",
      trace: "1a27a4596b8bfa05",
    },
    integration_branch: null, // ancestry of record — the wave-4 rebase commits (A2 a249487ce9 + C2 ab60c3c754) are on resources main
    artifact_pin: "16deb4ac30061245e49391edd23239bcce496e31", // wave-4 commit A corrective 3 — the source-0.7 generation pin of record for the 16 wave-4 notes
    artifact_pins_by_note: {rn_qRXSsjyzyZsJnc7k: "7378f2498a76501a907a0bda9724237bd4486663", rn_CGsRy4NGjCQRGgXs: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_sCQKxCPZqCRshTsZ: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_x2cfFnFT6j99Q25F: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_NZDqQdFYGgTTBGjz: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_6nfRDC4jtDHbdbqZ: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_kwZSCXKYc7tWwWsK: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_MkbHy3WPzVJVYhy4: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_2rJ8QxCk32vxKTN3: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_27dbWmcwsCf9k5JW: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_6jFtNNZ6G5q86Wbk: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_NPzyvfByCy3bwH6f: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_7txVGXxCfkcpWhNg: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_34xmznRtwfxFVBrv: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_3BY6d33PGXMGkgP7: "7b80fbde5e2b4dfb70a38e590d4a8b8493ced634", rn_fc4RtMw8kkGWFTrq: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_6mmXMQzgwqHvN6yg: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_xyy6KxPcBNZs8fYX: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_2dRQSWp7xJJJ7MBj: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_ZpkRF2B94q6dBpfN: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_MhjqBYqSPhvcDJHg: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_53R93WRgQZvbj4Xj: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_zFt2dHy9krWbkSKb: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_PJm6gGXDSFg2j4DJ: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_crVHckMJcJw7d56s: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_Kv6WmJssTtqT56Pj: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_N2VFzZptQZMnYvDp: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_Hy9CCn3FFsxHWdp3: "832d0f08d887d4e2bded6023709cf6a130a6a740", rn_zDcyphC9qpScTM69: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_PN8mKxRDH8y6kkt8: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_t7Fd2kvHYDqjpQqq: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_7Rw9wV7TRTpxsmyV: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_78VnVvwXpYGkNvpQ: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_Jg4wDZyJTjK4pd2m: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_6pGX3J3F2CsK9zmb: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_d6rhyBC8xRPrNzcB: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_wQyPHSfChQQyF3cb: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_8wtzj5Q4NvmC6hCN: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_kV3YBChFYxDBXBXc: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_tFTBtf7Ktxt4hsgJ: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_yySm7WrX6RT6F2St: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_4z3tghDn6drwN73n: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_YzQZm2KpP9265K68: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_CpCCPYCRk4WBGrNs: "9c278f619b85b60d65573e80790a3ff261f8fa93", rn_2fFqZNGjQJPP4NZP: "16deb4ac30061245e49391edd23239bcce496e31", rn_36VMwrJj4RZdKzNW: "16deb4ac30061245e49391edd23239bcce496e31", rn_8kpKKFbwhNqj4Cqr: "16deb4ac30061245e49391edd23239bcce496e31", rn_8zWBKmgDc9hx4CK3: "16deb4ac30061245e49391edd23239bcce496e31", rn_FbRdhwTCpc7DWjnm: "16deb4ac30061245e49391edd23239bcce496e31", rn_QJ52dJK5NW9hggTD: "16deb4ac30061245e49391edd23239bcce496e31", rn_Sq2fy7Z3q2MqhcHG: "16deb4ac30061245e49391edd23239bcce496e31", rn_ZZr4qxKbjnNpBdyy: "16deb4ac30061245e49391edd23239bcce496e31", rn_j5XrhtCQfPKWPhD2: "16deb4ac30061245e49391edd23239bcce496e31", rn_k93GKYkdftTHjzBN: "16deb4ac30061245e49391edd23239bcce496e31", rn_psn4hthMvmKCtvhp: "16deb4ac30061245e49391edd23239bcce496e31", rn_sxwMg9Zskk85wQTm: "16deb4ac30061245e49391edd23239bcce496e31", rn_tFhjR4N3rFNHsdcP: "16deb4ac30061245e49391edd23239bcce496e31", rn_wfKfV9Hczhy3q8VN: "16deb4ac30061245e49391edd23239bcce496e31", rn_y3ZgBFFJ5wZKHTRR: "16deb4ac30061245e49391edd23239bcce496e31", rn_zN8SGycFZ2q9JbWX: "16deb4ac30061245e49391edd23239bcce496e31"}, // the EMBEDDED source.pinnedRef per note (G-D pinnedRef law) — prior generations keep their own commit-A provenance (pilot v33 7378f249 / wave-1 v34 7b80fbde / wave-2 v36 832d0f08 / wave-3 v37 9c278f61), wave-4 pins 16deb4ac
    checks_feed: true, // written-kind G-D branch
    figures_feed: true, // 141 cumulative figures (11 pilot + 38 wave-1 + 19 wave-2 + 29 wave-3 + 44 wave-4)
    schemas: {
      hub: "/home/z/my-project/scripts/bio-stageb4-v59-survivors/schema/hub-lesson-import.1.6.schema.json",
      pkg: "/home/z/my-project/scripts/bio-stageb4-v59-survivors/schema/sme-question-package.1.5.schema.json",
      hubRemote: "SME-GuidedLessons/integration/schema/hub-lesson-import.1.6.schema.json",
      pkgRemote: "SME-GuidedLessons/integration/schema/sme-question-package.1.5.schema.json",
    },
    survivors: {
      manifest: "/home/z/my-project/scripts/bio-stageb4-v59-survivors/hub-import-manifest-v59.json",
      int3: "/home/z/my-project/scripts/bio-stageb4-v59-survivors/INT-3-transform-record-bio-stageb4-v59.json",
    },
    receipt: "/home/z/my-project/download/integration/HUB-IMPORT-RUN-20261215-bio-stageb4-v59.json",
    identity: {"notes": 60,"lessons": 114,"checks": 1026,"keyPoints": 558,"distractors": 1710,"glossaryTerms": 207,"figures": 141,"figures_module_mapped": 137,"figures_note_level": 4,"workedExamples_populated": 2,"workedExamples_null": 58,"authored_chars_conserved": 588078},
    artifact_count: 120,
    note_count: 60,
    wave_count: 5,
    id_prefix: "igcse-biology",
    manifest_min_bytes: 100,
    package_schema: "sme-question-package/1.5",
    targetSchemas: ["hub/lesson-import/1.6", "sme-question-package/1.5"],
    landing: "additive", // 32 first issues + 88 identical-exists — the v59 rebase pins the prior 88 bytes == the live hub bytes (proven 88/88 sha-exact); the index re-issue carries the wave-4 rows
    relFor(a) { return a.path; }, // v56+ manifest paths are integration-relative
    pathFamily(a) {
      return (
        (a.kind === "hub-lesson-import-1.6" && a.path.startsWith("SME-GuidedLessons/integration/hub-import-1.6/")) ||
        (a.kind === "sme-question-package" && a.path.startsWith("SME-GuidedLessons/integration/question-packages-1.3/"))
      ) && !!a.path.split("/").pop();
    },
  },
};

const FEED_ID = process.env.FEED || "fullcorpus-v2";
const F = FEEDS[FEED_ID];
if (!F) {
  console.error(`unknown FEED "${FEED_ID}" — known: ${Object.keys(FEEDS).join(", ")}`);
  process.exit(2);
}

// ── hub landing zone (feed-gated; default igcse-chemistry-19) ───────────────────
const COURSE = F.course_id || "igcse-chemistry-19";
const PACK = path.join(HUB, "content", COURSE);
const LAND_LESSONS = path.join(PACK, "guided-lessons");
const LAND_QUESTIONS = path.join(PACK, "guided-questions");
const LAND_INDEX = path.join(PACK, "guided-import.json");
const REL_LESSONS = `${COURSE}/guided-lessons`; // loadContentJson rel shapes
const REL_QUESTIONS = `${COURSE}/guided-questions`;
const REL_INDEX = `${COURSE}/guided-import.json`;
const ARTIFACTS = F.artifact_count ?? 224;
const NOTES = F.note_count ?? 112;
const WAVES = F.wave_count ?? 10;
const ID_PREFIX = F.id_prefix || "igcse-chemistry";
const MAN_MIN_BYTES = F.manifest_min_bytes ?? 10000;

const OPERATOR_TRACE = process.env.OPERATOR_TRACE || F.promo.trace;

const API = "https://api.github.com";
const TOKEN = fs.readFileSync(TOKEN_PATH, "utf8").trim();
const H = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: "application/vnd.github.raw+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "syllabai-hub-import-runner",
};
const H_JSON = { ...H, Accept: "application/vnd.github+json" };

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

const CHECKS = [];
const FAILS = [];
function check(stage, name, ok, detail) {
  CHECKS.push({ stage, name, ok: !!ok, detail: detail || "" });
  if (!ok) FAILS.push({ stage, name, detail: detail || "" });
  return !!ok;
}

// ── pooled fetch with retry-once (full-corpus precedent) ─────────────────────
async function pooled(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx], idx);
      }
    })
  );
  return out;
}

async function fetchRaw(rel) {
  const url = `${API}/repos/${REPO}/contents/${encodeURI(rel)}?ref=${F.promo.commit}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers: H });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      if (attempt === 0) { await new Promise((res) => setTimeout(res, 1500)); continue; }
      throw new Error(`HTTP ${r.status} for ${rel}`);
    } catch (e) {
      if (attempt === 1) throw e;
      await new Promise((res) => setTimeout(res, 1500));
    }
  }
}

async function fetchJson(rel) {
  const r = await fetch(`${API}/repos/${REPO}/${rel}`, { headers: H_JSON });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${rel}`);
  return r.json();
}

// ── canonical authored stream — target side, adapter spec §7 (verbatim walk) ─
function targetTokens(hub, pkg) {
  const s = [];
  const les = hub.lesson;
  for (const sp of les.specAnchors) s.push(sp.code, sp.text);
  s.push(les.primer.text);
  if (les.primer.prerequisiteSubtopic != null) s.push(les.primer.prerequisiteSubtopic);
  for (const m of les.modules) {
    s.push(m.title);
    for (const h of m.sourceHeadings) s.push(h);
    for (const r of m.specRefs) s.push(r);
    s.push(m.opening);
    for (const k of m.keyPoints) s.push(k);
    s.push(m.depthLayers.low.restatement, m.depthLayers.low.analogy, m.depthLayers.low.examPointer);
    s.push(m.depthLayers.medium.restatement, m.depthLayers.medium.analogy, m.depthLayers.medium.examPointer);
  }
  for (const g of les.assets.glossary) s.push(g.term, g.definition);
  const we = les.assets.workedExample;
  if (we) { s.push(we.prompt); for (const st of we.steps) s.push(st); s.push(we.finalAnswer); }
  for (const q of pkg.questions) {
    s.push(q.stem, q.misconceptionClass);
    for (const o of q.options) { s.push(o.key, o.text, o.explanation); if (o.misconception != null) s.push(o.misconception); }
    // R3 written-kind extension (feed-safe: 1.0 packages carry no kind field -> walk unchanged):
    // kind/modelAnswer/keywords ARE §7 stream tokens on written items (adapter spec 0.5 §7)
    if (q.kind && q.kind !== "mcq") {
      if (q.modelAnswer != null) s.push(q.modelAnswer);
      if (Array.isArray(q.keywords)) for (const k of q.keywords) s.push(k);
    }
  }
  return s;
}

// atomic byte-exact write; returns "written" | "identical-exists" | "revised";
// additive mode throws on divergent existing file; revision mode records the delta.
const landLog = [];
function landFile(dest, buf) {
  if (fs.existsSync(dest)) {
    const cur = fs.readFileSync(dest);
    if (cur.equals(buf)) return "identical-exists";
    if (F.landing === "revision") { landLog.push({ file: path.basename(dest), from: cur.length, to: buf.length }); fs.writeFileSync(dest, buf); return "revised"; }
    throw new Error(`additive-only violation: ${dest} exists with DIFFERENT bytes (${cur.length}B vs ${buf.length}B)`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, dest);
  return "written";
}

// runner-OWNED file (guided-import.json): the runner is its single writer and the file is
// run metadata (carries imported_at_utc), NOT conserved content — re-issued atomically per
// run. The additive-only law above still governs every CONSERVED artifact byte.
function landOwnedFile(dest, buf) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, dest);
  return "reissued";
}

// ══════════════════════════════════════════════════════════════════════════
async function main() {
  const t0 = Date.now();
  console.log(`HUB IMPORT RUNNER — feed ${FEED_ID} @ ${F.promo.commit.slice(0, 8)} (operator trace ${OPERATOR_TRACE})`);

  // ── P0 preflight: promotion commit resolves and matches the receipt ────────
  const c = await fetchJson(`git/commits/${F.promo.commit}`);
  check("P0", "promotion commit resolves", !!c.sha, c.sha || "missing");
  check("P0", "tree matches promotion receipt", c.tree && c.tree.sha === F.promo.tree, `tree=${c.tree && c.tree.sha}`);
  check("P0", "parent matches promotion receipt", Array.isArray(c.parents) && c.parents[0] && c.parents[0].sha === F.promo.parent, `parent=${c.parents && c.parents[0] && c.parents[0].sha}`);
  check("P0", "message carries promotion trace", typeof c.message === "string" && c.message.includes(F.promo.trace), (c.message || "").slice(0, 90));
  let pendingPromotion = false;
  if (F.integration_branch) {
    const cmpB = await fetchJson(`compare/${F.promo.commit}...${F.integration_branch}`);
    pendingPromotion = !!(cmpB.status === "identical" || (cmpB.status === "ahead" && cmpB.behind_by === 0 && cmpB.ahead_by === 0));
    check("P0", "promotion commit == integration branch head (pending promotion)", cmpB.status === "identical" || (cmpB.base_commit && cmpB.base_commit.sha === F.promo.commit), `status=${cmpB.status} on ${F.integration_branch}`);
  }
  const cmp = await fetchJson(`compare/${F.promo.commit}...main`);
  const isAncestor = cmp.status === "ahead" || cmp.status === "identical";
  check("P0", isAncestor ? "promotion commit remains main ancestor" : "promotion commit PENDING on integration branch (declared; re-run post-merge enforces ancestry)", isAncestor || F.integration_branch !== null, `status=${cmp.status} behind_by=${cmp.behind_by}${isAncestor ? "" : " — pending-promotion mode"}`);
  if (!isAncestor && F.integration_branch) check("P0", "merge-order disclosure", true, `hub PR merges only after resources PR (branch ${F.integration_branch}); upstream.commit carries the promotion sha regardless`);

  // ── G-A manifest: fetch @ pin, byte-identical to survivor, structurally sane
  const manBuf = await fetchRaw(`SME-GuidedLessons/integration/${F.manifest}`);
  check("G-A", "manifest fetched @ promotion commit", manBuf.length > MAN_MIN_BYTES, `${manBuf.length}B`);
  const survMan = fs.readFileSync(F.survivors.manifest);
  check("G-A", "manifest byte-identical to lane survivor", manBuf.equals(survMan), `remote ${sha256(manBuf).slice(0, 12)} vs survivor ${sha256(survMan).slice(0, 12)}`);
  const man = JSON.parse(manBuf.toString("utf8"));
  check("G-A", `format hub-import-manifest/1.0`, man.format === "hub-import-manifest/1.0", man.format);
  check("G-A", `manifest_version ${F.manifest_version}`, man.manifest_version === F.manifest_version, String(man.manifest_version));
  check("G-A", `${ARTIFACTS} artifacts listed`, Array.isArray(man.artifacts) && man.artifacts.length === ARTIFACTS, String(man.artifacts && man.artifacts.length));
  const kinds = {};
  for (const a of man.artifacts) kinds[a.kind] = (kinds[a.kind] || 0) + 1;
  if (F.lessonKinds) {
    // v7 checks_feed: generation-union census (110x1.3 + 2x1.4 lessons + 112 packages)
    const kindsOk =
      Object.entries(F.lessonKinds).every(([k, n]) => kinds[k] === n) &&
      kinds["sme-question-package"] === 112 &&
      Object.keys(F.lessonKinds).reduce((a, k) => a + kinds[k], 0) === 112;
    check("G-A", "kinds 112/112 (generation-union: 110x1.3 + 2x1.4 + 112 packages)", kindsOk, JSON.stringify(kinds));
  } else if (F.kinds) {
    // feed-declared generation census (new-subject tranche scale)
    const kindSum = Object.values(kinds).reduce((a, n) => a + n, 0);
    const kindsOk =
      Object.entries(F.kinds).every(([k, n]) => kinds[k] === n) &&
      kindSum === ARTIFACTS &&
      Object.keys(kinds).length === Object.keys(F.kinds).length;
    check("G-A", `kinds ${ARTIFACTS}/${ARTIFACTS} (feed census)`, kindsOk, JSON.stringify(kinds));
  } else {
    check("G-A", "kinds 112/112", kinds[F.lesson_kind] === 112 && kinds["sme-question-package"] === 112, JSON.stringify(kinds));
  }
  check("G-A", "counts == closing identity", JSON.stringify(man.counts) === JSON.stringify(F.identity), JSON.stringify(man.counts));
  check("G-A", "conservation block present", !!(man.conservation && man.conservation.authored_stream_sha256 && man.conservation.wave_stream_sha256), "");
  check("G-A", "adapter of record", man.load_scope && man.load_scope.adapter === F.adapter, man.load_scope && man.load_scope.adapter);
  check("G-A", "manifest carries promotion operator trace", man.operator_trace === F.promo.trace, man.operator_trace);
  const mapBad = man.artifacts.filter((a) => !F.pathFamily(a));
  check("G-A", "artifact paths conform to the feed's path-map families", mapBad.length === 0, mapBad.length ? mapBad.slice(0, 2).map((a) => a.path).join(",") : `${ARTIFACTS} conform`);

  // ── schemas @ the same commit, byte-anchored to survivors ──────────────────
  const hubSchemaBuf = await fetchRaw(F.schemas.hubRemote);
  const pkgSchemaBuf = await fetchRaw(F.schemas.pkgRemote);
  check("G-A", "hub schema byte-identical to survivor", hubSchemaBuf.equals(fs.readFileSync(F.schemas.hub)), `${hubSchemaBuf.length}B`);
  check("G-A", "package schema byte-identical to survivor", pkgSchemaBuf.equals(fs.readFileSync(F.schemas.pkg)), `${pkgSchemaBuf.length}B`);
  const ajv = new Ajv({ allErrors: true });
  const vHub = ajv.compile(JSON.parse(hubSchemaBuf.toString("utf8")));
  const vPkg = ajv.compile(JSON.parse(pkgSchemaBuf.toString("utf8")));

  // ── G-B fetch all 224 artifacts @ pin + per-artifact sha256/bytes ─────────
  const fetched = await pooled(man.artifacts, 6, async (a) => {
    const rel = F.relFor(a);
    try {
      const buf = await fetchRaw(rel);
      const ok = sha256(buf) === a.sha256 && buf.length === a.bytes;
      return { ...a, buf, ok, why: ok ? "" : `sha/bytes drift: got ${sha256(buf).slice(0, 12)}/${buf.length}B want ${a.sha256.slice(0, 12)}/${a.bytes}B` };
    } catch (e) {
      return { ...a, buf: null, ok: false, why: String(e.message || e) };
    }
  });
  const badFetch = fetched.filter((f) => !f.ok);
  check("G-B", `${ARTIFACTS}/${ARTIFACTS} artifacts fetched + sha256/bytes exact`, badFetch.length === 0, badFetch.length ? badFetch.slice(0, 3).map((b) => `${b.noteId}:${b.why}`).join(" | ") : "all exact");

  // parse the green set (abort before schema/cross-ref/stream stages on any failure so far)
  if (FAILS.length) {
    console.error(`FAIL-CLOSED before schema/cross-ref/stream stages: ${FAILS.length} failures`);
    for (const f of FAILS) console.error(`  [${f.stage}] ${f.name} — ${f.detail}`);
    process.exit(1);
  }
  const parsed = fetched.map((f) => ({
    ...f,
    obj: JSON.parse(f.buf.toString("utf8")),
  }));

  // ── G-C schema conformance ×224 ─────────────────────────────────────────────
  let schemaFails = 0;
  for (const p of parsed) {
    const ok = p.kind === "sme-question-package" ? vPkg(p.obj) : vHub(p.obj);
    if (!ok) {
      schemaFails++;
      if (schemaFails <= 3) check("G-C", `schema ${p.noteId}`, false, ajv.errorsText((vHub.errors || vPkg.errors)).slice(0, 200));
    }
  }
  check("G-C", `ajv draft-07 ×${ARTIFACTS} (${F.adapter} + ${F.package_schema || "sme-question-package/1.0"})`, schemaFails === 0, schemaFails ? `${schemaFails} failures` : "all pass");

  // ── G-CHUNK chunking law (redesign plan §5.2/§5.3/§6/§8) ──────────────────
  // The micro-chunking law of record — beat budgets (opener/bridge ≤ 45 words,
  // key points ≤ 30), mandatory analogy + exam pointer per depth band,
  // check→key-point mappability, and the §8 interaction cadence once
  // interactions[] exists — validated by the SAME module the renderer's arc
  // uses (src/lib/guided-chunk-law.mjs), so import-time and render-time can
  // never drift. Legacy feeds run REPORT mode (the live corpus predates the
  // law and is grandfathered); a feed declares chunk_law: "enforce" to make
  // violations FAIL-CLOSED — "a payload that would render as a wall fails at
  // bake time, not in review" (§8).
  const CHUNK_LAW_MODE = F.chunk_law || "report";
  let chunkViolations = 0;
  let chunkNotesHit = 0;
  const chunkSig = { modules: 0, checks: 0, mapped: 0, interactions: 0 };
  const chunkSamples = [];
  for (const p of parsed) {
    if (p.kind === "sme-question-package") continue;
    const pkg = parsed.find((x) => x.kind === "sme-question-package" && x.noteId === p.noteId);
    const qbm = new Map();
    for (const m of p.obj.lesson.modules || []) {
      const refs = new Set(m.checkRefs || []);
      qbm.set(m.id, ((pkg && pkg.obj.questions) || []).filter((q) => refs.has(q.id)));
    }
    const r = validateChunkLaw(p.obj, qbm);
    chunkViolations += r.violations.length;
    if (r.violations.length > 0) {
      chunkNotesHit += 1;
      if (chunkSamples.length < 3) chunkSamples.push(`${p.noteId}: ${r.violations.slice(0, 2).map((v) => `${v.law}/${v.moduleId}`).join(", ")}`);
    }
    chunkSig.modules += r.signals.modules;
    chunkSig.checks += r.signals.checks;
    chunkSig.mapped += r.signals.mappedChecks;
    chunkSig.interactions += r.signals.interactionChecks;
  }
  check(
    "G-CHUNK",
    `chunking law (${CHUNK_LAW_MODE} mode) — §5.2/§6 beat budgets + mandatory beats + §8 mappability/cadence`,
    CHUNK_LAW_MODE !== "enforce" || chunkViolations === 0,
    CHUNK_LAW_MODE === "enforce"
      ? chunkViolations === 0
        ? `0 violations — chunked to law (${chunkSig.mapped}/${chunkSig.checks} checks interleaved, ${chunkSig.interactions} interaction checks)`
        : `${chunkViolations} violations in ${chunkNotesHit} notes — FAIL-CLOSED${chunkSamples.length ? ": " + chunkSamples.join(" | ") : ""}`
      : `${chunkViolations} violations in ${chunkNotesHit}/${NOTES} notes (report-only — legacy corpus grandfathered); interleave ${chunkSig.mapped}/${chunkSig.checks}, interaction checks ${chunkSig.interactions}`,
  );

  // ── G-D cross-refs: derived-ID grammar + checkRefs ↔ questions 1:1 ─────────
  const idOk = (id, noteId, l, k) =>
    id === `${ID_PREFIX}::${noteId}` || // lesson/package id
    (l != null && k == null && id === `${noteId}::L${l}`) ||
    (l != null && k != null && id === `${noteId}::L${l}::Q${k}`);
  let xFails = 0;
  const perNoteX = {};
  for (const p of parsed) {
    const hub = parsed.find((x) => x.kind !== "sme-question-package" && x.noteId === p.noteId);
    const pkg = parsed.find((x) => x.kind === "sme-question-package" && x.noteId === p.noteId);
    if (!hub || !pkg) { xFails++; perNoteX[p.noteId] = "missing pair"; continue; }
    if (p.kind === "sme-question-package") continue; // evaluate once per note
    const H0 = hub.obj, P0 = pkg.obj;
    const errs = [];
    if (H0.lesson.id !== `${ID_PREFIX}::${p.noteId}`) errs.push("lesson id grammar");
    if (P0.packageId !== `${ID_PREFIX}::${p.noteId}`) errs.push("packageId grammar");
    if (!H0.source || H0.source.noteId !== p.noteId || P0.source.noteId !== p.noteId) errs.push("source.noteId");
    // provenance pins: the lesson channel pins to the feed's source generation; the question
    // packages stay pinned to their own generation (v2 feed: both = INT-0; figures feed:
    // lessons = commit A, packages = INT-0 — the split IS the declared delta of the revision).
    // v7 checks_feed: the pilot notes re-pin BOTH channels to the source-0.5 commit A
    // (F.artifact_pins_by_note), untouched lessons/packages keep their generation pins.
    const hubPin = (F.artifact_pins_by_note && F.artifact_pins_by_note[p.noteId]) || F.artifact_pin;
    const pkgPin = (F.artifact_pins_by_note && F.artifact_pins_by_note[p.noteId]) || (F.pkg_pin || F.artifact_pin);
    if (H0.source.pinnedRef !== hubPin || P0.source.pinnedRef !== pkgPin) errs.push("pinnedRef");
    if (!F.pkg_pin && H0.source.sourceLayerSha256 !== P0.source.sourceLayerSha256) errs.push("sourceLayerSha256 mismatch hub/pkg");
    const mods = H0.lesson.modules;
    const flat = [];
    mods.forEach((m, i) => {
      if (m.id !== `${p.noteId}::L${i + 1}`) errs.push(`module id L${i + 1}`);
      if (!Array.isArray(m.checkRefs) || m.checkRefs.length === 0) errs.push(`module L${i + 1} checkRefs empty`);
      for (const r of m.checkRefs) {
        const k = Number(r.slice(r.lastIndexOf("::Q") + 3));
        if (r !== `${m.id}::Q${k}`) errs.push(`checkRef grammar ${r}`);
        flat.push([r, m.id, k]);
      }
    });
    if (P0.questions.length !== flat.length) errs.push(`question count ${P0.questions.length} vs checkRefs ${flat.length}`);
    P0.questions.forEach((q, qi) => {
      const [rid, mid, k] = flat[qi] || [null, null, null];
      if (q.id !== rid) errs.push(`order/backref q#${qi}`);
      if (q.moduleId !== mid) errs.push(`moduleId q#${qi}`);
      if (!idOk(q.id, p.noteId, null, null) && !/::L\d+::Q\d+$/.test(q.id)) errs.push(`question id grammar ${q.id}`);
      if (F.checks_feed && q.kind && q.kind !== "mcq") {
        // v7 written-kind branch (fail-closed): empty options; modelAnswer required (missing
        // -> reveal-only downstream, never gradeable, never blank); kind must be one of the
        // three written values of record (unknown kinds fail the gate, never guessed)
        if (!Array.isArray(q.options) || q.options.length !== 0) errs.push(`written q ${q.id} options not empty`);
        if (q.modelAnswer == null || q.modelAnswer.length === 0) errs.push(`written q ${q.id} missing modelAnswer (reveal-only)`);
        if (!["recall", "explain-why", "application"].includes(q.kind)) errs.push(`unknown kind ${q.kind} on ${q.id}`);
      } else {
        const correctN = (q.options || []).filter((o) => o.correct === true).length;
        if (correctN !== 1) errs.push(`q ${q.id} correct!=1`);
      }
    });
    if (F.figures_feed) {
      // figure closure: module.figureIds ↔ lesson.figures[].moduleIds, both directions
      const figs = H0.lesson.figures || [];
      const byId = new Map(figs.map((f) => [f.id, f]));
      mods.forEach((m, i) => {
        for (const fid of m.figureIds || []) {
          const f = byId.get(fid);
          if (!f) errs.push(`figure ${fid} undeclared (L${i + 1})`);
          else if (!f.moduleIds.includes(`L${i + 1}`)) errs.push(`figure ${fid} missing L${i + 1} in moduleIds`);
        }
      });
      figs.forEach((f) => {
        for (const mid of f.moduleIds) {
          const mi = Number(mid.slice(1)) - 1;
          if (!(mods[mi] && (mods[mi].figureIds || []).includes(f.id))) errs.push(`figure ${f.id}/${mid} figureIds closure`);
        }
      });
      // note-level policy: moduleIds [] figures are never claimed by a module; corpus census is
      // gated at G-V (disk re-derive) and by the manifest counts block — not a per-note check
      const claimedTotal = mods.reduce((a, m) => a + (m.figureIds || []).length, 0);
      const expectedClaims = figs.reduce((a, f) => a + f.moduleIds.length, 0);
      // closure identity: Σ module.figureIds == Σ figures.moduleIds (a figure shared by two
      // lessons legitimately counts once in each summand side — shared-claim notes exist)
      if (claimedTotal !== expectedClaims) errs.push(`figureIds sum ${claimedTotal} vs moduleIds sum ${expectedClaims}`);
    }
    if (errs.length) { xFails++; perNoteX[p.noteId] = errs.slice(0, 3).join(","); }
  }
  check("G-D", F.figures_feed ? `X ×${NOTES}: grammar + checkRefs↔questions + figure closure + provenance` : `X ×${NOTES}: grammar + checkRefs↔questions bidirectional + provenance`, xFails === 0, xFails ? `${xFails} notes failing: ` + Object.entries(perNoteX).slice(0, 3).map(([k, v]) => `${k}:${v}`).join(" | ") : F.figures_feed ? `${man.counts.checks} checks + ${man.counts.figures || 0} figures resolve` : `${man.counts.checks} checks resolve 1:1`);

  // ── G-E stream conservation (Φ) — per-note anchors + wave + grand ──────────
  const int3 = JSON.parse(fs.readFileSync(F.survivors.int3, "utf8"));
  const int3Legacy = F.survivors.int3Legacy ? JSON.parse(fs.readFileSync(F.survivors.int3Legacy, "utf8")) : null;
  const byNote = new Map(parsed.map((p) => [p.kind + "|" + p.noteId, p]));
  const grand = crypto.createHash("sha256");
  let grandChars = 0;
  const waveHashes = {};
  let phiFails = 0;
  let legacyFails = 0;
  for (const anchor of int3.notes) {
    const hubKey = F.lessonKinds
      ? Object.keys(F.lessonKinds).map((k) => k + "|" + anchor.noteId).find((key) => byNote.has(key))
      : F.lesson_kind + "|" + anchor.noteId;
    const hubP = hubKey ? byNote.get(hubKey) : null;
    const pkgP = byNote.get("sme-question-package|" + anchor.noteId);
    if (!hubP || !pkgP) { phiFails++; continue; }
    const toks = targetTokens(hubP.obj, pkgP.obj);
    const s = toks.join("\n");
    const sha = sha256(Buffer.from(s, "utf8"));
    const ok = sha === anchor.stream.sha256 && s.length === anchor.stream.chars;
    if (!ok) { phiFails++; if (phiFails <= 3) check("G-E", `stream ${anchor.noteId}`, false, `got ${sha.slice(0, 12)}/${s.length} want ${anchor.stream.sha256.slice(0, 12)}/${anchor.stream.chars}`); }
    if (int3Legacy) {
      const la = int3Legacy.notes.find((x) => x.noteId === anchor.noteId);
      if (!la || la.stream.sha256 !== sha || la.stream.chars !== s.length) legacyFails++;
    }
    grand.update(Buffer.from(s, "utf8"));
    grandChars += s.length;
    const w = "wave-" + anchor.wave;
    waveHashes[w] = waveHashes[w] || crypto.createHash("sha256");
    waveHashes[w].update(Buffer.from(s, "utf8"));
    // artifact-level anchor too
    if (hubP.sha256 !== anchor.hubSha256 || pkgP.sha256 !== anchor.pkgSha256) { phiFails++; check("G-E", `artifact sha anchors ${anchor.noteId}`, false, "hub/pkg sha vs feed INT-3 record"); }
  }
  check("G-E", `per-note stream anchors ×${NOTES} (sha256 + chars)`, phiFails === 0, phiFails ? `${phiFails} failures` : "all conserved");
  if (int3Legacy) check("G-E", "figures carried NO authored prose — stream == legacy INT-3 anchors ×112", legacyFails === 0, legacyFails ? `${legacyFails} drift` : "all equal");
  const waveOut = {};
  let waveFails = 0;
  for (const [w, h] of Object.entries(waveHashes)) {
    waveOut[w] = h.digest("hex");
    if (man.conservation.wave_stream_sha256[w] !== waveOut[w]) waveFails++;
  }
  check("G-E", `wave stream subtotals ×${WAVES} vs manifest`, waveFails === 0 && Object.keys(waveOut).length === WAVES, waveFails ? `${waveFails} drift` : "all match");
  const grandShaHex = grand.digest("hex"); // computed ONCE — single-finalization law (pilot INT-4 precedent)
  check("G-E", "grand stream vs manifest", grandChars === man.counts.authored_chars_conserved && grandShaHex === man.conservation.authored_stream_sha256, `${grandChars} chars ${grandShaHex.slice(0, 12)}`);

  if (FAILS.length) {
    console.error(`FAIL-CLOSED before landing: ${FAILS.length} failures`);
    for (const f of FAILS) console.error(`  [${f.stage}] ${f.name} — ${f.detail}`);
    process.exit(1);
  }

  // ── G-DELTA (figures feed): pre-landing disk snapshot of the 224 basenames ─
  let preDisk = null;
  if (F.landing === "revision") {
    preDisk = new Map();
    for (const p of parsed) {
      const dest = p.kind === "sme-question-package"
        ? path.join(LAND_QUESTIONS, path.basename(p.path))
        : path.join(LAND_LESSONS, path.basename(p.path));
      preDisk.set(path.basename(p.path), fs.existsSync(dest) ? sha256(fs.readFileSync(dest)) : "absent");
    }
  }

  // ── LAND: byte-exact into the hub content tree ─────────────────────────────
  let written = 0, noop = 0, revised = 0;
  for (const p of parsed) {
    const dest = p.kind === "sme-question-package"
      ? path.join(LAND_QUESTIONS, path.basename(p.path))
      : path.join(LAND_LESSONS, path.basename(p.path));
    const res = landFile(dest, p.buf);
    if (res === "written") written++;
    else if (res === "revised") revised++;
    else noop++;
  }
  check("LAND", `${ARTIFACTS} artifacts landed byte-exact (${F.landing} law)`, written + noop + revised === ARTIFACTS, `${written} written, ${revised} revised, ${noop} already identical`);
  if (F.landing === "revision" && preDisk) {
    if (F.pilotDelta) {
      // v7 checks_feed: declared revision of exactly the pilot files (2 lessons + 2 packages)
      const expected = new Set(F.pilotDelta.files);
      const revisedBad = landLog.filter((l) => !expected.has(l.file));
      check("G-DELTA", "revision touched ONLY the declared pilot files (2 lessons + 2 packages)", revised === F.pilotDelta.files.length && revisedBad.length === 0, `${revised} revised (${landLog.map((l) => l.file).join(", ")}); undeclared: ${revisedBad.length}`);
    } else {
      // exactly the 112 lesson files revised; the 112 question files byte-identical
      const revisedBad = landLog.filter((l) => !l.file.endsWith(".hub-lesson-import.json"));
      check("G-DELTA", "revision touched ONLY the 112 lesson files", revised === 112 && revisedBad.length === 0, `${revised} revised (${landLog.filter((l) => l.file.endsWith(".hub-lesson-import.json")).length} lesson files); non-lesson revisions: ${revisedBad.length}`);
    }
    const qDrift = parsed.filter((p) => p.kind === "sme-question-package").filter((p) => {
      const dest = path.join(LAND_QUESTIONS, path.basename(p.path));
      return sha256(fs.readFileSync(dest)) !== p.sha256;
    });
    check("G-DELTA", "question packages byte-identical post-land vs manifest ×112", qDrift.length === 0, `${qDrift.length} drift`);
  }

  // in-pack import index (runner-derived bytes, not part of the conserved stream)
  const index = {
    format: "guided-import-index/1.0",
    runner: `apps/hub/scripts/import_guided/run_import.mjs (hub-import-runner/1.0, FEED=${FEED_ID})`,
    imported_at_utc: now(),
    operator_trace: OPERATOR_TRACE,
    upstream: {
      repo: REPO,
      namespace: "integration/",
      commit: F.promo.commit,
      manifest: F.manifest,
      manifest_sha256: sha256(manBuf),
      manifest_version: F.manifest_version,
      int0_pin: F.artifact_pin,
      adapter: F.adapter,
      ...(pendingPromotion || !isAncestor ? { promotion_status: "pending — promotion commit on resources integration branch, hub PR merges only after the resources PR" } : {}),
    },
    target_schemas: F.targetSchemas || (F.figures_feed ? ["hub/lesson-import/1.1", "sme-question-package/1.0"] : ["hub/lesson-import/1.0", "sme-question-package/1.0"]),
    counts: { ...man.counts },
    conservation: { authored_stream_sha256: grandShaHex, authored_chars: grandChars },
    landing: {
      lessons_rel: REL_LESSONS,
      questions_rel: REL_QUESTIONS,
      lesson_files: NOTES,
      question_files: NOTES,
      byte_exact: true,
      additive_only: F.landing === "additive",
    },
    notes: int3.notes.map((a) => ({
      noteId: a.noteId,
      wave: a.wave,
      lessonPath: `${REL_LESSONS}/${a.noteId}.hub-lesson-import.json`,
      packagePath: `${REL_QUESTIONS}/${a.noteId}.sme-question-package.json`,
      lessonSha256: a.hubSha256,
      packageSha256: a.pkgSha256,
      streamSha256: a.stream.sha256,
      streamChars: a.stream.chars,
    })),
  };
  const indexBuf = Buffer.from(JSON.stringify(index, null, 2) + "\n", "utf8");
  landOwnedFile(LAND_INDEX, indexBuf); // runner-owned run metadata — re-issued per run (additive-only law applies to the 224 conserved artifacts, not this index)
  check("LAND", "guided-import.json index landed (runner-owned, re-issued)", fs.existsSync(LAND_INDEX), `${indexBuf.length}B`);

  // ── G-V post-land verification (cold read from disk) ───────────────────────
  let diskFails = 0;
  for (const p of parsed) {
    const dest = p.kind === "sme-question-package"
      ? path.join(LAND_QUESTIONS, path.basename(p.path))
      : path.join(LAND_LESSONS, path.basename(p.path));
    const buf = fs.readFileSync(dest);
    if (!buf.equals(p.buf)) { diskFails++; if (diskFails <= 3) check("G-V", `disk byte-identity ${p.noteId}`, false, dest); }
  }
  check("G-V", `cold re-read ×${ARTIFACTS} byte-identical vs manifest sha`, diskFails === 0, diskFails ? `${diskFails} drift` : "disk == fetched bytes");

  // closing identity re-derived FROM DISK (not from the manifest)
  const disk = { notes: 0, lessons: 0, checks: 0, keyPoints: 0, distractors: 0, glossaryTerms: 0 };
  const diskFigs = { figures: 0, moduleMapped: 0, noteLevel: 0, modulesWithFigures: 0 };
  for (const p of parsed) {
    if (p.kind === "sme-question-package") continue;
    const rel = path.join(LAND_LESSONS, path.basename(p.path));
    const h = JSON.parse(fs.readFileSync(rel, "utf8"));
    disk.notes++;
    disk.lessons += h.lesson.modules.length;
    disk.keyPoints += h.lesson.modules.reduce((a, m) => a + m.keyPoints.length, 0);
    disk.glossaryTerms += (h.lesson.assets.glossary || []).length;
    if (F.figures_feed) {
      const figs = h.lesson.figures || [];
      diskFigs.figures += figs.length;
      diskFigs.moduleMapped += figs.filter((f) => f.moduleIds.length > 0).length;
      diskFigs.noteLevel += figs.filter((f) => f.moduleIds.length === 0).length;
      diskFigs.modulesWithFigures += h.lesson.modules.filter((m) => (m.figureIds || []).length > 0).length;
    }
  }
  for (const p of parsed) {
    if (p.kind !== "sme-question-package") continue;
    const q = JSON.parse(fs.readFileSync(path.join(LAND_QUESTIONS, path.basename(p.path)), "utf8"));
    disk.checks += q.questions.length;
    for (const qq of q.questions) disk.distractors += (qq.options || []).filter((o) => o.correct !== true).length;
  }
  const idOkDisc = disk.notes === F.identity.notes && disk.lessons === F.identity.lessons &&
    disk.checks === F.identity.checks && disk.keyPoints === F.identity.keyPoints &&
    disk.distractors === F.identity.distractors && disk.glossaryTerms === F.identity.glossaryTerms;
  check("G-V", "closing identity re-derived from disk", idOkDisc, JSON.stringify(disk));
  if (F.figures_feed) {
    const figOk = diskFigs.figures === F.identity.figures && diskFigs.moduleMapped === F.identity.figures_module_mapped && diskFigs.noteLevel === F.identity.figures_note_level;
    check("G-V", "figure counts re-derived from disk", figOk, JSON.stringify(diskFigs));
  }

  // loader-path probe: the exact rel shapes loadContentJson resolves under content/
  const probeRels = [
    `${REL_LESSONS}/${parsed[0].noteId}.hub-lesson-import.json`,
    `${REL_QUESTIONS}/${parsed[0].noteId}.sme-question-package.json`,
    REL_INDEX,
  ];
  let probeFails = 0;
  for (const rel of probeRels) {
    const f = path.join(HUB, "content", rel);
    if (!fs.existsSync(f)) { probeFails++; check("G-V", `loader probe ${rel}`, false, "missing"); }
  }
  if (probeFails === 0) check("G-V", "loader rel-shape probe (content/<rel>)", true, probeRels.join(" , "));

  // static-build pickup: build_corpus_static.mjs cpSync's the whole content/ tree recursively
  try {
    const mjs = fs.readFileSync(path.join(HUB, "scripts/build_corpus_static.mjs"), "utf8");
    check("G-V", "static build copies content/ recursively (cpSync recursive in build_corpus_static.mjs)", mjs.includes("cpSync") && mjs.includes("recursive: true"), "whole-tree copy — new guided-* subdirs publish with the next build");
  } catch { check("G-V", "static build copy semantics", false, "build_corpus_static.mjs not readable"); }

  // idempotence re-probe: a second landing pass must report identical-exists ×224
  let idemOk = 0;
  for (const p of parsed) {
    const dest = p.kind === "sme-question-package"
      ? path.join(LAND_QUESTIONS, path.basename(p.path))
      : path.join(LAND_LESSONS, path.basename(p.path));
    const r2 = landFile(dest, p.buf);
    if (r2 === "identical-exists") idemOk++;
    else if (r2 === "revised") landLog.pop(); // revision-mode second pass rewrites identical bytes — treat as drift
  }
  check("G-V", `idempotence re-landing ${ARTIFACTS}/${ARTIFACTS} identical-exists`, idemOk === ARTIFACTS, `${idemOk}/${ARTIFACTS}`);

  // ── receipt of record (lane side) ───────────────────────────────────────────
  const receipt = {
    format: "hub-import-run-receipt/0.1",
    generated_at_utc: now(),
    feed: FEED_ID,
    adapter: F.adapter,
    landing_law: F.landing,
    generated_at_utc_note: "figures feed: declared revision of the 112 lesson artifacts (G-DELTA); additive-only law unchanged for everything else",
    operator_trace: OPERATOR_TRACE,
    operator_directive: F.directive || (FEED_ID === "fullcorpus-v2"
      ? "feed hub-import-manifest-v2.json to the hub's import runner"
      : "run the full 112-note figures chain — import the figures-0.2 generation (trace 1a1820011919e8b9)"),
    runner: { path: "apps/hub/scripts/import_guided/run_import.mjs", id: "hub-import-runner/1.0", runtime: "node " + process.version },
    feed_config: {
      manifest: F.manifest,
      manifest_version: F.manifest_version,
      promo: F.promo,
      promotion_pending: !isAncestor,
      integration_branch: F.integration_branch || "(main ancestry)",
      artifact_pin: F.artifact_pin,
      figures_feed: F.figures_feed,
      chunk_law: F.chunk_law || "report",
    },
    gates: {
      P0: "promotion commit preflight (tree/parent/message/ancestry or declared pending promotion)",
      GA: "manifest integrity (format/version/kinds/counts/conservation/adapter/trace + survivor byte-identity + schemas byte-anchored)",
      GB: `${ARTIFACTS}/${ARTIFACTS} fetched raw @ pinned commit, sha256+bytes exact`,
      GC: `ajv draft-07 ×${ARTIFACTS} vs both target schemas`,
      GCHUNK: `chunking law (${F.chunk_law || "report"} mode) — §5.2/§6 beat budgets, mandatory beats, §8 mappability + interaction cadence, via lib/guided-chunk-law.mjs (the renderer's own law module)`,
      GD: `X ×${NOTES} — derived-ID grammar, checkRefs↔questions bidirectional 1:1 (${man.counts.checks} checks), pinned provenance` + (F.figures_feed ? `, figure closure both ways (${man.counts.figures || 0} figures)` : ""),
      GE: `Φ — per-note stream anchors ×${NOTES} vs the feed's INT-3 record; wave subtotals ×${WAVES}; grand stream vs manifest` + (F.figures_feed ? `; legacy-anchor equality ×${NOTES} (figures carried no prose)` : ""),
      ...(F.landing === "revision" ? { GDELTA: `declared revision: exactly the ${NOTES} lesson files carry new bytes; question packages byte-identical ×${NOTES}` } : {}),
      LAND: `byte-exact atomic landing (${F.landing} law)` + (F.landing === "revision" ? ` — ${revised} lesson files revised` : " — additive-only, divergent overwrite aborts"),
      GV: `cold re-read ×${ARTIFACTS}; closing identity re-derived from disk; loader rel-shape probe; static-build pickup; idempotence ${ARTIFACTS}/${ARTIFACTS}` + (F.figures_feed ? "; figure counts re-derived from disk" : ""),
    },
    gate_results: CHECKS,
    landing: {
      hub_tree: HUB,
      pack: `content/${COURSE}/`,
      lessons_dir: `guided-lessons/ (${NOTES} files)`,
      questions_dir: `guided-questions/ (${NOTES} files)`,
      index: "guided-import.json (guided-import-index/1.0)",
      files_written: written,
      files_revised: revised,
      files_already_identical: noop,
      bytes_landed: parsed.reduce((a, p) => a + p.buf.length, 0),
      revision_log: F.landing === "revision" ? landLog.slice(0, 3).concat([`… ${landLog.length} lesson files total`]) : undefined,
    },
    counts_landed: disk,
    ...(F.figures_feed ? { figures_landed: diskFigs } : {}),
    conservation_recomputed: { authored_chars: grandChars, authored_stream_sha256: grandShaHex },
    next_operator_gated: [
      `commit the hub tree addition (runner + content/${COURSE}/guided-*) per standing convention — push auto-bakes the hub (git-linked law)`,
      ...(F.figures_feed ? ["hub PR (atomic): FEED runner + TS optional fields + renderer figure cards + revised artifacts + re-issued guided-import.json; merges only after resources PR #207"] : ["surface the guided lessons on a hub route via loadContentJson(REL_LESSONS/...) + guided-import.json index"]),
    ],
    duration_ms: Date.now() - t0,
  };
  fs.writeFileSync(F.receipt, JSON.stringify(receipt, null, 2) + "\n");

  const hardFails = FAILS.length;
  console.log(`\nRESULT: ${hardFails === 0 ? "GREEN — LANDED" : "FAIL-CLOSED"}`);
  console.log(`  checks: ${CHECKS.filter((c) => c.ok).length}/${CHECKS.length} pass, ${hardFails} hard failures`);
  console.log(`  landed: ${written} written + ${revised} revised + ${noop} identical-existing (${ARTIFACTS} artifacts, ${(receipt.landing.bytes_landed / 1024).toFixed(0)} KiB) into ${path.relative(process.cwd(), PACK) || PACK}`);
  console.log(`  identity from disk: ${JSON.stringify(disk)}`);
  if (F.figures_feed) console.log(`  figures from disk: ${JSON.stringify(diskFigs)}`);
  console.log(`  stream conserved: ${grandChars} chars, sha ${grandShaHex.slice(0, 16)}…`);
  console.log(`  receipt: ${F.receipt}`);
  if (hardFails) process.exit(1);
}

main().catch((e) => {
  console.error("RUNNER ABORTED:", e && (e.stack || e.message || e));
  process.exit(1);
});
