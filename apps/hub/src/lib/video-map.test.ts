/**
 * T-VIDEOMAP-P3 — the video-map lane loader laws.
 *
 * Pins three laws hub-side so a bad emit or a regression fails CI, not a
 * learner:
 *
 *  1. Link resolution (flags.videoMap.status of record): site-lane
 *     lessonUrl wins, then the video entry's lessonUrl, then the external
 *     watchUrl; a row with neither resolves null — the UI renders the row
 *     link-less instead of inventing an href.
 *  2. Review law (defense in depth): the emitter gates 0 reviewed:false in
 *     content/, but the loader re-filters — reviewed:false rows and rows
 *     referencing unknown videos must NEVER surface from getVideoMap.
 *  3. Corpus-at-rest census: every flags.videoMap course's committed file
 *     parses as hub.video-map/1 AND carries zero reviewed:false rows at
 *     rest (the same census the emitter asserts, re-checked at rest).
 */
import { describe, expect, test, mock } from "bun:test";

// video-map is a server module (import "server-only"); the package is a
// Next.js build-time stub absent from the bun-test module graph — shim it
// BEFORE the module under test loads (the books-lesson.test.ts law).
mock.module("server-only", () => ({}));

const {
  videoHref,
  videoSourceLabel,
  formatDuration,
  VideoMapFileSchema,
  getVideoMap,
  isAnchorRow,
  anchorBuckets,
  anchorKindLabel,
  formatUnitScope,
} = await import("./video-map");
const { loadContentJson } = await import("./corpus");

const externalVideo = {
  id: "Lomr_t5Pdjs",
  title: 'GCSE Biology Revision "Inheritance of Sex"',
  provider: "freesciencelessons",
  watchUrl: "https://www.youtube.com/watch?v=Lomr_t5Pdjs",
  lessonRef: null,
  lessonUrl: null,
  levelTag: "gcse",
  boardNote: "AQA-aligned GCSE channel; content generic GCSE biology",
  durationS: 144,
  guestVisible: null,
  subelementOfPrimary: false,
  oembedAuthor: "Freesciencelessons",
  oembedVerifiedUtc: "2026-10-31T19:19:49Z",
};

const siteVideo = {
  id: "-BqvOucCTYg",
  title: "6.4 - The Eye - Accommodation",
  lessonRef: "6.4",
  lessonUrl: "https://cognitoedu.org/courses/gcse/biology-triple/iedexcel/notes/SFFzb0lRY3o/6.4-the-eye-accommodation",
  topicPath: ["Structure and functions in living organisms"],
  durationS: null,
  guestVisible: true,
  subelementOfPrimary: false,
};

describe("videoHref — the lessonUrl → watchUrl resolution law", () => {
  test("external row: mapping lessonUrl null → the video's watchUrl", () => {
    const row = { lessonUrl: null };
    expect(videoHref(externalVideo as never, row)).toBe(
      "https://www.youtube.com/watch?v=Lomr_t5Pdjs",
    );
  });

  test("site row: the mapping's own lessonUrl wins over everything", () => {
    const row = {
      lessonUrl:
        "https://cognitoedu.org/courses/gcse/biology-triple/iedexcel/notes/TGVNQ3NhbnA/1.1-characteristics-of-living-organisms",
    };
    expect(videoHref(siteVideo as never, row)).toBe(row.lessonUrl);
  });

  test("mapping without lessonUrl falls back to the video entry's lessonUrl (site lane)", () => {
    const row = { lessonUrl: null };
    expect(videoHref(siteVideo as never, row)).toBe(siteVideo.lessonUrl);
  });

  test("neither mapping nor video carries a link → null (never an invented href)", () => {
    const row = { lessonUrl: null };
    const linkless = { ...externalVideo, watchUrl: null };
    expect(videoHref(linkless as never, row)).toBeNull();
  });
});

describe("videoSourceLabel — the human source label", () => {
  test("oEmbed-verified author wins verbatim", () => {
    expect(videoSourceLabel(externalVideo as never)).toBe("Freesciencelessons");
  });

  test("provider slug is titleized when no oEmbed author", () => {
    expect(
      videoSourceLabel({ ...externalVideo, oembedAuthor: null } as never),
    ).toBe("Freesciencelessons");
    expect(
      videoSourceLabel({ ...externalVideo, oembedAuthor: null, provider: "doodle-science" } as never),
    ).toBe("Doodle Science");
  });

  test("site-lane entry (no provider, no author) reads as Cognito", () => {
    expect(videoSourceLabel(siteVideo as never)).toBe("Cognito");
  });
});

describe("formatDuration", () => {
  test("m:ss under an hour", () => {
    expect(formatDuration(144)).toBe("2:24");
    expect(formatDuration(65)).toBe("1:05");
  });

  test("h:mm:ss over an hour, and honest dash for junk", () => {
    expect(formatDuration(3752)).toBe("1:02:32");
    expect(formatDuration(0)).toBe("—");
    expect(formatDuration(-3)).toBe("—");
  });
});

describe("review law — getVideoMap never surfaces an unreviewed row", () => {
  test("igcse-biology-19: every served row is reviewed:true with a known video", async () => {
    const map = await getVideoMap("igcse-biology-19");
    expect(map).not.toBeNull();
    expect(map!.mappings.length).toBeGreaterThan(0);
    for (const row of map!.mappings) {
      expect(row.reviewed).toBe(true);
      expect(row.reviewer).toBeTruthy();
      expect(row.reviewedUtc).toBeTruthy();
      expect(map!.videoById.has(row.video)).toBe(true);
    }
  });

  test("unflagged courses resolve OFF (null), flagged-but-missing files degrade to null", async () => {
    // a slug that exists in the registry but is NOT in flags.videoMap.courses
    expect(await getVideoMap("gcse-maths-edexcel")).toBeNull();
    expect(await getVideoMap("this-course-does-not-exist")).toBeNull();
  });
});

describe("P2F anchor granularity — the zero-weight passthrough law", () => {
  test("anchor rows survive parse with level/ref/kind intact (ial-chemistry-17)", async () => {
    const map = await getVideoMap("ial-chemistry-17");
    expect(map).not.toBeNull();
    // at rest: 913 mappings = 600 spec rows (the P4-inherit lesson base grown by the P14
    // parent's channel-recon rows cascading from igcse-chemistry-19/cie-a-level-chemistry-25
    // + 27 P7 remaining-channel-pools + 12 P18 inherited-external rows) + 9 P20 spec rows
    // (miss-natalie/chembase WCH content, P20B post-inherit) + 78 P21 spec rows
    // (zainul-arfeen-ial's IAL A2/AS Unit-N topicwise STRUCTURE-QUESTION classes +
    // thinka's IAL-tokened lesson rows, P21B post-inherit) + 42 P22 spec rows
    // (chemistry-with-tahsan's Edexcel A2 content register, P22B post-inherit)
    // + 40 P25 spec rows (the p25-residual-wave direct rows, P25B post-inherit:
    // lifeboat-teachers' CORE-PRACTICAL CP1/CP3/CP5/CP6/CP7/CP15 numbered register
    // with the P25 content-consistency requirement + chemworks' IAL spec-code
    // register 1.4..1.8 + the A2-topic lecture binds at the P24-committed bar)
    // + 54 P26 spec rows (the p26-residual-wave direct rows, P26B post-inherit:
    // the DEMONSTRATION gate route-table binds — the group-1/2 element-reaction
    // series (rugby-school-chemistry/david-read-chemistry/nigel-baldwin-chemistry),
    // the flame-test procedure register 8.18-ii, the solubility-trend register 8.15,
    // the decomposition procedure register 8.18-i, the halogen-displacement
    // register 8.25, the sulfuric-acid/halide + silver-nitrate precipitation
    // register 8.27, the titration-concentration register 8.20, the
    // volumetric-technique register 8.22 — the P25 CP-gate analog extended to the
    // demo/experiment/technique supply class, the FOUR-run audit trail of record)
    // + 313 anchor rows
    // (296 course — 17 P2F W-code + 73 P14B Dr Hanaa Assil + 4 P15B chem-bio-by-Hosni "Unit N <session>" unit-paper
    // + 122 P17 Pearson-pipe/Unit-N unit-paper anchors (chem-bio-math-revision-hub +
    // edexcel-science-channel) + 3 P18 course anchors (chemistry-that-counts WCH +
    // ial-science-notes, P18B post-inherit) + 20 P20 WCH unit-question + spaced-NN
    // paper anchors (miss-natalie x19 + chembase x1, P20B post-inherit) + 57 P21 WCH
    // unit-question anchors (zainul's question-set classes, P21B post-inherit) + 6 P22 WCH
    // unit-question anchors (chemistry-with-tahsan's Edexcel A2 register, P22B post-inherit,
    // boardMismatch false — the P9 IAL-cross-register law) — and 17 topic)
    // — P14B appended after inherit per the P11B/P13B shape, P15B after that, P2F after
    // that, P17B after that, P18B after that (the P18B replay re-appends the full
    // 15-row draft over the 12 shipped video-keyed prior rows, +3 net — the lane
    // ledger in the content file is the at-rest source of truth), P20B after that,
    // P21B after that, P25B after that (873), P26B after that (967), P28B after
    // that (1023 — the 56 P28B spec rows: the sibling-face route table harvest +
    // the ladder binds, 0 anchors — the paper-question register law)
    expect(map!.mappings.length).toBe(1023);
    const anchor = map!.mappings.filter(isAnchorRow);
    expect(anchor.length).toBe(319);
    for (const row of anchor) {
      // the accounting rule: coarse anchors are zero-weight enrichment
      expect(row.specs).toEqual([]);
      expect(row.lessonRef ?? null).toBeNull();
      expect(row.anchor!.level).toMatch(/^(course|topic|subtopic|subject)$/);
      expect(row.anchor!.ref).toBeTruthy();
      expect(row.reviewed).toBe(true);
    }
    expect(anchor.filter((r) => r.anchor!.level === "course")).toHaveLength(302);
    expect(anchor.filter((r) => r.anchor!.level === "topic")).toHaveLength(17);
    for (const row of anchor.filter((r) => r.anchor!.level === "course"))
      expect(row.kind).toBe("past-paper-walkthrough");
    for (const row of anchor.filter((r) => r.anchor!.level === "topic"))
      expect(row.kind).toBe("topic-revision");
  });

  test("anchorBuckets partition — course/topicArea/subject, lesson rows never bucketed", async () => {
    const map = await getVideoMap("ial-physics-19");
    expect(map).not.toBeNull();
    const buckets = anchorBuckets(map!);
    // 32 P2F/P7-era + 41 P15B Doctor-No Does Science WPH unit-paper + 189 P17
    // Pearson-pipe/Unit-N unit-paper course anchors (chem-bio-math-revision-hub +
    // edexcel-science-channel + aravinth + A2Z, P17B post-inherit) + 6 P18 WPH
    // predicted-paper/unit-paper course anchors (scinova + examcrack, P18B post-inherit)
    // + 10 P19 spaced 'WPH NN' paper course anchors (the-physics-examiner, P19B
    // post-inherit — the P14 Assil-law analog) + 459 P21 course anchors (fpl-physics
    // + naturalsciencesolution incl. the WPH04/05 old-code form + infinity-maths-pro +
    // gorkem-cavli under the P9 IAL-cross-register law + physics-with-dibdabbs paper
    // anchors + zainul's IAL physics unit-question anchors, P21B post-inherit)
    expect(buckets.course.length).toBe(737);
    expect(buckets.topicArea.length).toBe(0);
    expect(buckets.subject.length).toBe(0);
    // buckets + lesson rows = every served mapping, no double counting
    const bucketed = new Set(
      [...buckets.course, ...buckets.topicArea, ...buckets.subject].map((r) => r.video),
    );
    for (const row of map!.mappings)
      expect(bucketed.has(row.video)).toBe(isAnchorRow(row));
  });

  test("anchor chips — kind and unit-scope labels", () => {
    expect(anchorKindLabel("past-paper-walkthrough")).toBe("Past paper walkthrough");
    expect(anchorKindLabel("topic-revision")).toBe("Topic revision");
    expect(anchorKindLabel("exam-technique")).toBe("Exam technique");
    expect(anchorKindLabel("something-new")).toBe("something-new");
    expect(anchorKindLabel(null)).toBeNull();
    expect(formatUnitScope("U5")).toBe("Unit 5");
    expect(formatUnitScope("u1")).toBe("Unit 1");
    expect(formatUnitScope("full-course")).toBe("full-course");
    expect(formatUnitScope(null)).toBeNull();
  });

  test("the four P2F courses carry exactly the shipped anchor rows at rest", async () => {
    const expected: Record<string, number> = {
      // 16 P2F/P7-era + 5 P15B chem-bio-by-Hosni + 90 P17 WBI unit-paper course anchors
      // (chem-bio-math-revision-hub + dr-sarah, P17B post-inherit) + 3 P18 course anchors
      // (really-academics WBI + examcrack WBI predicted papers, P18B post-inherit)
      // + 7 P21 WBI unit-revision course anchors (n-ali, P21B post-inherit)
      "ial-biology-18": 121,
      // 34 P2F (17 course + 17 topic) + 73 P14B Dr Hanaa Assil + 4 P15B Hosni
      // + 122 P17 Pearson-pipe/Unit-N course anchors + 3 P18 course anchors
      // + 20 P20 WCH unit-question/spaced-NN course anchors (miss-natalie/chembase,
      // P20B post-inherit) + 57 P21 WCH unit-question course anchors (zainul,
      // P21B post-inherit)
      "ial-chemistry-17": 319,
      // 32 P2F/P7-era + 41 P15B Doctor-No + 189 P17 Pearson-pipe/Unit-N course anchors
      // + 6 P18 WPH predicted-paper course anchors + 10 P19 spaced 'WPH NN' paper
      // course anchors (the-physics-examiner, P19B post-inherit) + 459 P21 course
      // anchors (the P21 WPH paper-register pools + zainul's unit-question anchors,
      // P21B post-inherit)
      "ial-physics-19": 737,
      // 8 P2F + 39 P14 Dr Hanaa Assil + 19 P15 Belal Sir + 20 P17 4CH1-paper course anchors
      // + 5 P18 course anchors (chemistry-that-counts 4CH1 topic registers, P18 pre-inherit)
      "igcse-chemistry-19": 91,
    };
    for (const [slug, count] of Object.entries(expected)) {
      const map = await getVideoMap(slug);
      expect(map).not.toBeNull();
      expect(map!.mappings.filter(isAnchorRow)).toHaveLength(count);
    }
  });
});

describe("corpus-at-rest census — the emitter's gate, re-checked hub-side", () => {
  test("every flags.videoMap course parses as hub.video-map/1 with 0 reviewed:false at rest", async () => {
    const flags = (await loadContentJson("flags.json")) as {
      flags: { videoMap: { courses: string[] } };
    };
    const courses = flags.flags.videoMap.courses;
    expect(courses.length).toBeGreaterThanOrEqual(10);
    for (const course of courses) {
      const raw = await loadContentJson(`video-map/${course}.json`);
      expect(raw).not.toBeNull();
      const parsed = VideoMapFileSchema.safeParse(raw);
      expect(parsed.success).toBe(true);
      const unreviewed = (raw as { mappings: { reviewed: boolean }[] }).mappings.filter(
        (m) => m.reviewed !== true,
      );
      expect(unreviewed).toHaveLength(0);
      // anchor rows (P2F) are zero-weight at rest: the emitter never ships
      // specs on them — the accounting rule holds corpus-wide.
      for (const m of (raw as {
        mappings: { anchor?: { level: string }; specs: string[] }[];
      }).mappings) {
        if (m.anchor && m.anchor.level !== "lesson") expect(m.specs).toEqual([]);
      }
    }
  });
});
