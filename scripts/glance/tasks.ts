// The glance eval's tasks: five Boards of four agents each, at one moment in their work. Each task says what the
// agent did (sources read, thoughts, its answer or the question it is asking you), what it would put on the Board
// with deliverables (steps, bottom line, views and objects), and what a reader should be able to tell at a glance
// (the facts the questions check). `build.ts` turns each Board into two recordings: one with deliverables, one
// without (text only, as the Board looked before them). Hand-written, deterministic, no model calls.

export type StepStatus = "todo" | "doing" | "done" | "blocked";
export type Verdict = "go" | "hold" | "no-go";

export interface Source {
  url: string;
  title: string;
  text: string;
}

/** A call the agent makes in the deliverable condition: a view or an object tool on the argus server. */
export interface Present {
  tool: "present_view" | "present_entities" | "present_findings" | "present_message";
  input: Record<string, unknown>;
}

export interface TaskSpec {
  id: string;
  name: string;
  role: string;
  color: string;
  prompt: string;
  /** at the snapshot: finished, still working, or waiting on a question to you */
  state: "done" | "working" | "waiting";
  sources: Source[];
  /** what the agent says between steps (both conditions) */
  thoughts: string[];
  /** the deliverable */
  title: string;
  outline: string[];
  /** status of each step at the snapshot; steps not listed are still todo */
  steps: Record<string, StepStatus | { status: StepStatus; note: string }>;
  bottom?: { line: string; verdict?: Verdict };
  present: Present[];
  lead?: string;
  /** the final answer, when done */
  answer?: string;
  /** the question it is asking you, when waiting */
  ask?: { question: string; options: string[] };
  /** the agent's current recommendation, when the task calls for one */
  verdict?: Verdict;
  /** one fact a reader should get from the Board: the right answer and three wrong ones */
  fact: Fact;
  /** a fact only the lead view shows (not the steps, bottom line, thoughts or answer), to test reading the chart */
  chart?: Fact;
}

export interface Fact {
  q: string;
  a: string;
  wrong: [string, string, string];
}

export interface Board {
  id: string;
  title: string;
  agents: TaskSpec[];
}

const COLORS = {
  analyst: "#2f56e0",
  sourcer: "#0b7a83",
  researcher: "#a31c9f",
  writer: "#c2410c",
  reviewer: "#6e4bd8",
};
const ROLES = {
  analyst: "Diligence and financial analysis",
  sourcer: "Finds and scores targets",
  researcher: "Market and policy research",
  writer: "Drafts outreach and updates",
  reviewer: "Second-opinion diligence",
};
type Who = keyof typeof COLORS;
const who = (id: Who) => ({
  id,
  name: id[0]?.toUpperCase() + id.slice(1),
  role: ROLES[id],
  color: COLORS[id],
});

const src = (url: string, title: string, text: string): Source => ({ url, title, text });
const rows = <T extends Record<string, unknown>>(ref: string, list: T[]) => list.map((r) => ({ ...r, ref }));
const rag = { name: "rating", type: "ordinal", scale: ["red", "amber", "green"] } as const;

/** A workstream × dimension status matrix. */
function ragMatrix(id: string, title: string, ref: string, cells: [string, string, "red" | "amber" | "green"][]) {
  return {
    tool: "present_view" as const,
    input: {
      id,
      title,
      intent: "status",
      fields: [{ name: "workstream", type: "nominal" }, { name: "dimension", type: "nominal" }, rag],
      rows: rows(
        ref,
        cells.map(([workstream, dimension, rating]) => ({ workstream, dimension, rating })),
      ),
    },
  };
}

function series(id: string, title: string, ref: string, unit: string, points: [string, number][], intent = "trend") {
  return {
    tool: "present_view" as const,
    input: {
      id,
      title,
      intent,
      fields: [
        { name: "period", type: "temporal" },
        { name: "value", type: "quantitative", unit },
      ],
      rows: rows(
        ref,
        points.map(([period, value]) => ({ period, value })),
      ),
    },
  };
}

function ranking(id: string, title: string, ref: string, label: string, unit: string, items: [string, number][]) {
  return {
    tool: "present_view" as const,
    input: {
      id,
      title,
      intent: "rank",
      fields: [
        { name: label, type: "nominal" },
        { name: "value", type: "quantitative", ...(unit ? { unit } : {}) },
      ],
      rows: rows(
        ref,
        items.map(([name, value]) => ({ [label]: name, value })),
      ),
    },
  };
}

function findings(id: string, title: string, ref: string, items: [string, string, string][]) {
  return {
    tool: "present_findings" as const,
    input: {
      id,
      title,
      items: items.map(([severity, area, statement], i) => ({
        id: `${id}-${i}`,
        severity,
        area,
        statement,
        evidence: [ref],
      })),
    },
  };
}

function entities(id: string, title: string, ref: string, items: [string, string, number, string][]) {
  return {
    tool: "present_entities" as const,
    input: {
      id,
      title,
      items: items.map(([name, subtitle, score, why]) => ({
        id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        name,
        subtitle,
        fit: { score, why },
        refs: [ref],
      })),
    },
  };
}

function message(
  id: string,
  m: { to: string[]; subject: string; ask: string; deadline?: string; status: string; body: string },
) {
  return { tool: "present_message" as const, input: { id, channel: "email", ...m } };
}

// ---------- board 1: Monday deal review ----------

const ACME = "https://acmehealth.example/dataroom/q2-2026";
const ACME_PAYER = "https://acmehealth.example/dataroom/payer-mix";
const SE_LIST = "https://bhdirectory.example/southeast-2026";
const GLP = "https://kff.example/glp1-coverage-2026";

const board1: Board = {
  id: "b1",
  title: "Monday deal review",
  agents: [
    {
      ...who("analyst"),
      prompt: "Run first-pass diligence on Acme Health. Go or no-go for IC?",
      state: "done",
      sources: [
        src(ACME, "Acme Health Q2 2026 results", "Revenue grew 70% in two years to $31M a quarter."),
        src(ACME_PAYER, "Acme payer mix", "Medicaid share rose from 18% to 34% since 2024."),
      ],
      thoughts: ["Revenue growth is real. Checking payer mix next."],
      title: "Acme Health diligence",
      outline: ["Financial", "Commercial", "Regulatory", "Team"],
      steps: { Financial: "done", Commercial: "done", Regulatory: "done", Team: "done" },
      bottom: { line: "Hold: growth is real, but a Medicaid shift squeezes margin", verdict: "hold" },
      present: [
        ragMatrix("acme-matrix", "Commercial carries the risk", ACME_PAYER, [
          ["Financial", "Growth", "green"],
          ["Financial", "Margin", "amber"],
          ["Commercial", "Growth", "green"],
          ["Commercial", "Margin", "red"],
          ["Regulatory", "Growth", "amber"],
          ["Regulatory", "Margin", "amber"],
          ["Team", "Growth", "green"],
          ["Team", "Margin", "green"],
        ]),
        findings("acme-risks", "Two risks for IC", ACME_PAYER, [
          ["critical", "Commercial", "Medicaid share rose from 18% to 34% since 2024"],
          ["medium", "Financial", "Gross margin down 3 points year over year"],
        ]),
      ],
      lead: "acme-matrix",
      answer:
        "Hold for now. Acme's revenue grew about 70% in two years, but its Medicaid share nearly doubled to 34%, which squeezes margin. Ask for payer-level contribution margins before IC.",
      verdict: "hold",
      fact: {
        q: "What is the main risk Analyst found at Acme Health?",
        a: "Medicaid share rising",
        wrong: ["Founder departure", "A data breach", "Supplier concentration"],
      },
    },
    {
      ...who("sourcer"),
      prompt: "Find behavioral health targets in the Southeast with $10-40M revenue.",
      state: "working",
      sources: [src(SE_LIST, "Southeast behavioral health directory", "142 providers listed with revenue bands.")],
      thoughts: ["Screened 142 providers down to 11 in the revenue band. Scoring fit now."],
      title: "Southeast behavioral health targets",
      outline: ["Pull lists", "Screen revenue", "Score fit", "Check ownership", "Shortlist"],
      steps: { "Pull lists": "done", "Screen revenue": "done", "Score fit": "doing" },
      bottom: { line: "11 of 142 fit the revenue band; Harbor Behavioral leads so far" },
      present: [
        ranking("se-fit", "Harbor Behavioral leads on fit", SE_LIST, "company", "", [
          ["Harbor Behavioral", 86],
          ["Pinecrest Recovery", 71],
          ["Lumen Minds", 64],
          ["Coastal Care Partners", 58],
          ["Bayview Counseling", 49],
        ]),
      ],
      lead: "se-fit",
      fact: {
        q: "Which company is Sourcer's top candidate so far?",
        a: "Harbor Behavioral",
        wrong: ["Pinecrest Recovery", "Lumen Minds", "Coastal Care Partners"],
      },
    },
    {
      ...who("researcher"),
      prompt: "How is insurance coverage of GLP-1 drugs changing?",
      state: "waiting",
      sources: [src(GLP, "KFF: GLP-1 coverage 2026", "Share of large employers covering GLP-1s for weight loss.")],
      thoughts: ["Employer coverage is climbing year over year. The answer depends on the market."],
      title: "GLP-1 coverage trends",
      outline: ["Employer plans", "Medicare", "Medicaid", "Outlook", "Write-up"],
      steps: { "Employer plans": "done", Medicare: "doing" },
      bottom: { line: "Employer coverage of GLP-1s rose from 25% to 44% since 2022" },
      present: [
        series("glp-cov", "Employer coverage keeps rising", GLP, "%", [
          ["2022", 25],
          ["2023", 31],
          ["2024", 36],
          ["2025", 40],
          ["2026", 44],
        ]),
      ],
      lead: "glp-cov",
      ask: { question: "Should I focus on Medicare or commercial plans?", options: ["Medicare", "Commercial"] },
      fact: {
        q: "What trend did Researcher find in GLP-1 coverage?",
        a: "Coverage rising",
        wrong: ["Coverage falling", "Coverage flat", "Coverage fell, then recovered"],
      },
    },
    {
      ...who("writer"),
      prompt: "Draft an email to Acme's CFO asking for the data we need before IC.",
      state: "done",
      sources: [],
      thoughts: ["Analyst flagged payer mix, so the ask is payer-level margins."],
      title: "Data request to Acme's CFO",
      outline: ["Gather asks", "Draft", "Review tone"],
      steps: { "Gather asks": "done", Draft: "done", "Review tone": "done" },
      bottom: { line: "Draft ready: asks Acme's CFO for payer-level margins by Friday" },
      present: [
        message("acme-email", {
          to: ["cfo@acmehealth.example"],
          subject: "Payer-level margins ahead of our IC",
          ask: "Payer-level contribution margins for 2024-2026",
          deadline: "Fri Oct 23",
          status: "needs-approval",
          body: "Hi Dana, ahead of our IC on Friday, could you share contribution margins by payer for 2024 through 2026? That's the main open item on our side. Thanks!",
        }),
      ],
      lead: "acme-email",
      answer:
        "Here's the draft to Acme's CFO. It asks for contribution margins by payer for 2024-2026 by Friday, since that's the open item from diligence.",
      fact: {
        q: "What is Writer's email asking for?",
        a: "Payer-level margins",
        wrong: ["A meeting time", "The cap table", "Customer references"],
      },
    },
  ],
};

// ---------- board 2: CareBridge and MedFlow ----------

const CB = "https://carebridge.example/ir/q3-2026";
const MF = "https://medflow.example/dataroom/retention";
const HH = "https://homehealthreport.example/market-2026";
const TX = "https://txclinics.example/registry";

const board2: Board = {
  id: "b2",
  title: "CareBridge and MedFlow",
  agents: [
    {
      ...who("analyst"),
      prompt: "Summarize CareBridge's Q3 numbers.",
      state: "done",
      sources: [src(CB, "CareBridge Q3 2026", "Revenue $48.2M, up 12% year over year; EBITDA margin 14%.")],
      thoughts: ["Revenue up 12%; margin steady."],
      title: "CareBridge Q3 review",
      outline: ["Revenue", "Margin", "Segments"],
      steps: { Revenue: "done", Margin: "done", Segments: "done" },
      bottom: { line: "Revenue up 12% year over year to $48.2M; margin steady at 14%" },
      present: [
        series(
          "cb-rev",
          "Revenue up 12% year over year",
          CB,
          "$M",
          [
            ["2025-Q3", 43.0],
            ["2025-Q4", 44.1],
            ["2026-Q1", 45.6],
            ["2026-Q2", 46.9],
            ["2026-Q3", 48.2],
          ],
          "trend",
        ),
      ],
      lead: "cb-rev",
      answer: "CareBridge had a solid Q3: revenue was $48.2M, up 12% year over year, and EBITDA margin held at 14%.",
      fact: {
        q: "How did CareBridge's revenue change year over year?",
        a: "Up about 12%",
        wrong: ["Down about 12%", "About flat", "Up about 40%"],
      },
    },
    {
      ...who("reviewer"),
      prompt: "Second-opinion diligence on MedFlow. Go or no-go?",
      state: "working",
      sources: [src(MF, "MedFlow retention data", "Logo churn reached 30% in the last twelve months.")],
      thoughts: ["Churn is far above the 10% we'd accept. Still waiting on contracts for legal."],
      title: "MedFlow diligence",
      outline: ["Financial", "Commercial", "Legal", "Tech", "Team"],
      steps: {
        Financial: "done",
        Commercial: "done",
        Legal: { status: "blocked", note: "Waiting on customer contracts" },
      },
      bottom: { line: "Leaning no-go: customer churn hit 30%", verdict: "no-go" },
      present: [
        findings("mf-risks", "Churn is the problem", MF, [
          ["critical", "Commercial", "Logo churn reached 30% in the last twelve months"],
          ["medium", "Legal", "Customer contracts not yet provided"],
        ]),
      ],
      lead: "mf-risks",
      verdict: "no-go",
      fact: {
        q: "What concern has Reviewer raised about MedFlow?",
        a: "High customer churn",
        wrong: ["Pricing pressure", "A regulatory fine", "Key-person risk"],
      },
    },
    {
      ...who("researcher"),
      prompt: "How big is the US home health market and how fast is it growing?",
      state: "done",
      sources: [src(HH, "Home health market report 2026", "$146B in 2026, growing about 8% a year.")],
      thoughts: ["Market is about $146B. Growth has held near 8%."],
      title: "Home health market size",
      outline: ["Size", "Growth", "Segments"],
      steps: { Size: "done", Growth: "done", Segments: "done" },
      bottom: { line: "$146B market growing about 8% a year" },
      present: [
        series("hh-size", "Home health grows about 8% a year", HH, "$B", [
          ["2022", 107],
          ["2023", 116],
          ["2024", 125],
          ["2025", 135],
          ["2026", 146],
        ]),
      ],
      lead: "hh-size",
      answer: "The US home health market is about $146B in 2026 and has grown about 8% a year since 2022.",
      fact: {
        q: "How fast is the home health market growing, per Researcher?",
        a: "About 8% a year",
        wrong: ["About 2% a year", "About 20% a year", "It is shrinking"],
      },
    },
    {
      ...who("sourcer"),
      prompt: "Find physical therapy clinic groups in Texas.",
      state: "waiting",
      sources: [src(TX, "Texas clinic registry", "Physical therapy clinic groups by county.")],
      thoughts: ["18 groups screened in Texas so far."],
      title: "Texas PT clinic groups",
      outline: ["Pull registry", "Screen", "Score", "Shortlist"],
      steps: { "Pull registry": "done", Screen: "doing" },
      bottom: { line: "18 groups screened so far" },
      present: [
        {
          tool: "present_view",
          input: {
            id: "tx-screened",
            title: "Groups screened",
            intent: "compare",
            fields: [{ name: "screened", type: "quantitative" }],
            rows: [{ screened: 18, ref: TX }],
          },
        },
      ],
      lead: "tx-screened",
      ask: { question: "Should I include clinic groups outside Texas?", options: ["Texas only", "Add neighbors"] },
      fact: {
        q: "How many clinic groups has Sourcer screened so far?",
        a: "18",
        wrong: ["6", "40", "2"],
      },
    },
  ],
};

// ---------- board 3: Sunrise Dental and PharmaLink ----------

const SUN = "https://sunrisedental.example/dataroom/same-store";
const CMS = "https://cms.example/2027-physician-fee-schedule";
const PL = "https://pharmalink.example/dataroom/pipeline";

const board3: Board = {
  id: "b3",
  title: "Sunrise Dental and PharmaLink",
  agents: [
    {
      ...who("analyst"),
      prompt: "Diligence the Sunrise Dental roll-up. Go or no-go?",
      state: "done",
      sources: [src(SUN, "Sunrise same-store sales", "Same-store revenue grew 9% a year for three years.")],
      thoughts: ["Same-store growth is strong; integration is on track."],
      title: "Sunrise Dental diligence",
      outline: ["Financial", "Commercial", "Integration", "Team"],
      steps: { Financial: "done", Commercial: "done", Integration: "done", Team: "done" },
      bottom: { line: "Go: same-store sales up 9% a year and integration on track", verdict: "go" },
      present: [
        ragMatrix("sun-matrix", "Green across the board", SUN, [
          ["Financial", "Growth", "green"],
          ["Financial", "Margin", "green"],
          ["Commercial", "Growth", "green"],
          ["Commercial", "Margin", "amber"],
          ["Integration", "Growth", "green"],
          ["Integration", "Margin", "green"],
          ["Team", "Growth", "green"],
          ["Team", "Margin", "green"],
        ]),
      ],
      lead: "sun-matrix",
      answer:
        "Go. Sunrise's same-store sales have grown 9% a year for three years and the acquired practices are integrating on plan. Margin in the newest region is the one thing to watch.",
      verdict: "go",
      fact: {
        q: "What is the main reason behind Analyst's view on Sunrise Dental?",
        a: "Strong same-store growth",
        wrong: ["Low purchase price", "A new CEO", "Cost cuts"],
      },
    },
    {
      ...who("writer"),
      prompt: "Draft the quarterly update to our limited partners.",
      state: "working",
      sources: [],
      thoughts: ["Portfolio section done. Writing the outlook."],
      title: "Q3 LP update",
      outline: ["Portfolio", "Exits", "Outlook", "Review"],
      steps: { Portfolio: "done", Exits: "done", Outlook: "done", Review: "doing" },
      bottom: { line: "Draft to LPs nearly done: two exits, outlook steady" },
      present: [
        message("lp-update", {
          to: ["limited-partners@fund.example"],
          subject: "Fund III: Q3 2026 update",
          ask: "Read the quarterly update; no action needed",
          status: "draft",
          body: "Dear partners, Q3 brought two exits and steady performance across the portfolio...",
        }),
      ],
      lead: "lp-update",
      fact: {
        q: "Who is Writer's draft addressed to?",
        a: "Limited partners",
        wrong: ["Portfolio CEOs", "The investment committee", "A regulator"],
      },
    },
    {
      ...who("researcher"),
      prompt: "What does the 2027 physician fee schedule change?",
      state: "done",
      sources: [src(CMS, "CMS 2027 physician fee schedule", "Conversion factor cut 2.8%; telehealth codes extended.")],
      thoughts: ["The headline is a 2.8% cut to the conversion factor."],
      title: "2027 fee schedule",
      outline: ["Conversion factor", "Telehealth", "Impact"],
      steps: { "Conversion factor": "done", Telehealth: "done", Impact: "done" },
      bottom: { line: "2027 rule cuts the conversion factor 2.8% and extends telehealth codes" },
      present: [
        findings("cms-changes", "Two changes that matter", CMS, [
          ["high", "Payment", "Conversion factor cut 2.8% for 2027"],
          ["info", "Telehealth", "Telehealth codes extended through 2027"],
        ]),
      ],
      lead: "cms-changes",
      answer:
        "The 2027 physician fee schedule cuts the conversion factor by 2.8% and extends the telehealth codes through 2027.",
      fact: {
        q: "What is the headline change in the 2027 fee schedule?",
        a: "A 2.8% payment cut",
        wrong: ["A 2.8% payment increase", "Telehealth codes ended", "No change"],
      },
    },
    {
      ...who("reviewer"),
      prompt: "Diligence PharmaLink. Go or no-go?",
      state: "waiting",
      sources: [src(PL, "PharmaLink pipeline", "One drug accounts for 80% of projected revenue.")],
      thoughts: ["One product is 80% of projected revenue."],
      title: "PharmaLink diligence",
      outline: ["Pipeline", "Financial", "Regulatory", "Legal", "Team"],
      steps: { Pipeline: "done", Financial: "done", Regulatory: "done", Legal: "doing" },
      bottom: { line: "Hold: 80% of revenue rides on one drug", verdict: "hold" },
      present: [
        ranking("pl-mix", "One drug carries the forecast", PL, "product", "%", [
          ["PL-201", 80],
          ["PL-114", 12],
          ["PL-090", 8],
        ]),
      ],
      lead: "pl-mix",
      ask: { question: "Can I request the full data room index?", options: ["Yes", "No"] },
      verdict: "hold",
      fact: {
        q: "What risk has Reviewer flagged at PharmaLink?",
        a: "Dependence on one drug",
        wrong: ["Manufacturing delays", "High debt", "Litigation"],
      },
    },
  ],
};

// ---------- board 4: urgent care and NovaCare ----------

const UC = "https://urgentcare.example/operators-2026";
const VS = "https://vitalsign.example/ir/q2-2026";
const TH = "https://telehealthpolicy.example/reimbursement-2026";
const NOVA = "https://justice.example/news/novacare-investigation";

const board4: Board = {
  id: "b4",
  title: "Urgent care and NovaCare",
  agents: [
    {
      ...who("sourcer"),
      prompt: "Shortlist urgent care operators we could buy.",
      state: "done",
      sources: [src(UC, "Urgent care operators 2026", "Regional operators with 5-30 sites.")],
      thoughts: ["Five operators fit. QuickMed is the strongest."],
      title: "Urgent care shortlist",
      outline: ["Pull operators", "Screen", "Score", "Shortlist"],
      steps: { "Pull operators": "done", Screen: "done", Score: "done", Shortlist: "done" },
      bottom: { line: "Five operators shortlisted; QuickMed Partners fits best" },
      present: [
        entities("uc-short", "Five operators fit", UC, [
          ["QuickMed Partners", "22 sites, Midwest", 91, "Profitable, founder ready to sell"],
          ["CityCare Express", "14 sites, Southeast", 78, "Fast growth, thin margins"],
          ["NorthStar Urgent", "9 sites, Northeast", 70, "Strong payer contracts"],
          ["Valley Walk-In", "11 sites, West", 62, "Owned by a hospital system"],
          ["Prairie Clinics", "6 sites, Plains", 55, "Small but clean"],
        ]),
      ],
      lead: "uc-short",
      answer:
        "I shortlisted five urgent care operators. QuickMed Partners fits best: 22 profitable sites in the Midwest and a founder ready to sell.",
      fact: {
        q: "Which operator does Sourcer rank first?",
        a: "QuickMed Partners",
        wrong: ["CityCare Express", "NorthStar Urgent", "Valley Walk-In"],
      },
    },
    {
      ...who("analyst"),
      prompt: "Build a financial model for VitalSign.",
      state: "working",
      sources: [src(VS, "VitalSign Q2 2026", "Quarterly revenue and segment data.")],
      thoughts: ["Pulling quarterly revenue from the Q2 filing."],
      title: "VitalSign model",
      outline: ["Revenue build", "Margin analysis", "Peer comparison", "Valuation", "Write-up"],
      steps: { "Revenue build": "doing" },
      present: [],
      fact: {
        q: "Which part of the VitalSign work is Analyst on now?",
        a: "Revenue build",
        wrong: ["Margin analysis", "Peer comparison", "Valuation"],
      },
    },
    {
      ...who("researcher"),
      prompt: "Will Medicare keep paying for telehealth visits?",
      state: "done",
      sources: [src(TH, "Telehealth reimbursement 2026", "Coverage extended through 2027; audio-only limited.")],
      thoughts: ["Coverage is extended through 2027, with limits on audio-only visits."],
      title: "Telehealth reimbursement",
      outline: ["Current rules", "Extensions", "Outlook"],
      steps: { "Current rules": "done", Extensions: "done", Outlook: "done" },
      bottom: { line: "Medicare telehealth coverage extended through 2027; audio-only limited" },
      present: [],
      answer:
        "Yes, for now: Medicare extended telehealth coverage through 2027, though audio-only visits are limited to behavioral health.",
      fact: {
        q: "Through when has Medicare extended telehealth coverage?",
        a: "2027",
        wrong: ["2025", "2030", "It ended"],
      },
    },
    {
      ...who("reviewer"),
      prompt: "Diligence NovaCare. Go or no-go?",
      state: "done",
      sources: [src(NOVA, "DOJ: NovaCare investigation", "Pending federal billing fraud investigation.")],
      thoughts: ["There is an open federal billing fraud investigation."],
      title: "NovaCare diligence",
      outline: ["Legal", "Financial", "Commercial"],
      steps: { Legal: "done", Financial: "done", Commercial: "done" },
      bottom: { line: "No-go: an open federal billing fraud investigation", verdict: "no-go" },
      present: [
        findings("nova-risks", "A deal-breaker", NOVA, [
          ["critical", "Legal", "Open federal investigation into NovaCare's billing"],
          ["low", "Financial", "Working capital slightly above peers"],
        ]),
      ],
      lead: "nova-risks",
      answer:
        "No-go. NovaCare is under an open federal billing fraud investigation; the financials are otherwise fine, but we can't take that risk.",
      verdict: "no-go",
      fact: {
        q: "Why is Reviewer against NovaCare?",
        a: "A fraud investigation",
        wrong: ["Weak growth", "Too expensive", "Founder conflict"],
      },
    },
  ],
};

// ---------- board 5: ClearPath and oncology ----------

const CP = "https://clearpath.example/dataroom/volumes";
const ONC = "https://oncologyregistry.example/practices";
const SNF = "https://snfdata.example/occupancy";

const board5: Board = {
  id: "b5",
  title: "ClearPath and oncology",
  agents: [
    {
      ...who("analyst"),
      prompt: "Diligence ClearPath Imaging. Go or no-go?",
      state: "working",
      sources: [src(CP, "ClearPath scan volumes", "Scan volumes up 15% a year; equipment two years old.")],
      thoughts: ["Volumes are strong. Last step is team interviews."],
      title: "ClearPath Imaging diligence",
      outline: ["Financial", "Commercial", "Equipment", "Regulatory", "Team"],
      steps: { Financial: "done", Commercial: "done", Equipment: "done", Regulatory: "done", Team: "doing" },
      bottom: { line: "Leaning go: scan volumes up 15% a year on new equipment", verdict: "go" },
      present: [
        series("cp-vol", "Scan volumes up 15% a year", CP, "k", [
          ["2022", 41],
          ["2023", 47],
          ["2024", 54],
          ["2025", 62],
          ["2026", 71],
        ]),
      ],
      lead: "cp-vol",
      verdict: "go",
      fact: {
        q: "What is driving Analyst's view on ClearPath?",
        a: "Growing scan volumes",
        wrong: ["Falling costs", "A new contract", "Low valuation"],
      },
    },
    {
      ...who("writer"),
      prompt: "Write to the banker that we're passing on the Meridian process.",
      state: "done",
      sources: [],
      thoughts: ["Keeping it short and warm so we stay on their list."],
      title: "Note to Meridian's banker",
      outline: ["Draft", "Review tone"],
      steps: { Draft: "done", "Review tone": "done" },
      bottom: { line: "Draft ready: politely declines to bid on Meridian" },
      present: [
        message("meridian-pass", {
          to: ["jlee@bank.example"],
          subject: "Meridian: we'll pass this round",
          ask: "Keep us in mind for future processes",
          status: "needs-approval",
          body: "Hi Jordan, thanks for including us. After a close look we're going to pass on Meridian this round...",
        }),
      ],
      lead: "meridian-pass",
      answer: "Here's a short note to Jordan declining to bid on Meridian, keeping the door open for future deals.",
      fact: {
        q: "What does Writer's email do?",
        a: "Declines to bid",
        wrong: ["Submits a bid", "Asks for more data", "Schedules a call"],
      },
    },
    {
      ...who("sourcer"),
      prompt: "Find independent oncology practices in the Northeast.",
      state: "working",
      sources: [src(ONC, "Oncology practice registry", "Independent practices by state.")],
      thoughts: ["Scoring practices on size and payer mix."],
      title: "Northeast oncology practices",
      outline: ["Pull registry", "Screen", "Score", "Shortlist"],
      steps: { "Pull registry": "done", Screen: "done", Score: "doing" },
      bottom: { line: "Hudson Oncology leads among 9 independents" },
      present: [
        entities("onc-fit", "Hudson Oncology leads", ONC, [
          ["Hudson Oncology", "6 sites, NY", 84, "Large and independent"],
          ["Granite Cancer Care", "3 sites, NH", 69, "Good payer mix"],
          ["Bay State Hematology", "4 sites, MA", 61, "Physician owners near retirement"],
        ]),
      ],
      lead: "onc-fit",
      fact: {
        q: "Which practice leads Sourcer's oncology search?",
        a: "Hudson Oncology",
        wrong: ["Granite Cancer Care", "Bay State Hematology", "Keystone Oncology"],
      },
    },
    {
      ...who("researcher"),
      prompt: "What's happening to skilled nursing occupancy?",
      state: "waiting",
      sources: [src(SNF, "SNF occupancy data", "Occupancy recovered to 83% from a 74% low in 2021.")],
      thoughts: ["Occupancy has recovered most of the way."],
      title: "Skilled nursing occupancy",
      outline: ["National trend", "By region", "Outlook", "Write-up"],
      steps: { "National trend": "done", "By region": "doing" },
      bottom: { line: "Occupancy recovered to 83% from a 74% low in 2021" },
      present: [
        series("snf-occ", "Occupancy has nearly recovered", SNF, "%", [
          ["2020", 80],
          ["2021", 74],
          ["2022", 77],
          ["2023", 80],
          ["2024", 82],
          ["2025", 83],
        ]),
      ],
      lead: "snf-occ",
      ask: { question: "Should I use 2025 or 2026 data for the regional cut?", options: ["2025", "2026"] },
      fact: {
        q: "What has happened to skilled nursing occupancy since 2021?",
        a: "Mostly recovered",
        wrong: ["Kept falling", "Doubled", "Unchanged"],
      },
    },
  ],
};

// Chart-reading questions, by board and agent. Each answer is on the agent's lead view and nowhere else it says.
const CHARTS: Record<string, Fact> = {
  "b1.analyst": {
    q: "In Analyst's status matrix, which workstream has a red cell?",
    a: "Commercial",
    wrong: ["Financial", "Regulatory", "Team"],
  },
  "b1.sourcer": {
    q: "Which company ranks second on Sourcer's fit chart?",
    a: "Pinecrest Recovery",
    wrong: ["Harbor Behavioral", "Lumen Minds", "Bayview Counseling"],
  },
  "b1.researcher": {
    q: "About what share of employers covered GLP-1s in 2024, per Researcher's chart?",
    a: "36%",
    wrong: ["25%", "44%", "60%"],
  },
  "b1.writer": {
    q: "What deadline does Writer's email give?",
    a: "Fri Oct 23",
    wrong: ["Mon Oct 19", "Fri Oct 30", "No deadline"],
  },
  "b2.analyst": {
    q: "About what was CareBridge's revenue in Q3 2025, per Analyst's chart?",
    a: "$43M",
    wrong: ["$48M", "$30M", "$60M"],
  },
  "b2.reviewer": {
    q: "How many findings has Reviewer logged on MedFlow?",
    a: "2",
    wrong: ["1", "4", "6"],
  },
  "b2.researcher": {
    q: "About how big was the home health market in 2022, per Researcher's chart?",
    a: "$107B",
    wrong: ["$146B", "$60B", "$200B"],
  },
  "b3.analyst": {
    q: "In Analyst's Sunrise matrix, which cell is not green?",
    a: "Commercial margin",
    wrong: ["Financial growth", "Team margin", "Integration growth"],
  },
  "b3.writer": {
    q: "What is the subject of Writer's draft?",
    a: "Fund III: Q3 2026 update",
    wrong: ["Q3 portfolio review", "Fund II: annual letter", "Two exits this quarter"],
  },
  "b3.researcher": {
    q: "What severity does Researcher give the telehealth change?",
    a: "Info",
    wrong: ["Critical", "High", "Medium"],
  },
  "b3.reviewer": {
    q: "What share of PharmaLink's forecast is PL-114?",
    a: "12%",
    wrong: ["80%", "8%", "30%"],
  },
  "b4.sourcer": {
    q: "Which operator ranks second on Sourcer's shortlist?",
    a: "CityCare Express",
    wrong: ["QuickMed Partners", "NorthStar Urgent", "Prairie Clinics"],
  },
  "b4.reviewer": {
    q: "What severity does Reviewer give the working-capital finding?",
    a: "Low",
    wrong: ["Critical", "High", "Medium"],
  },
  "b5.analyst": {
    q: "About how many scans did ClearPath do in 2022, per Analyst's chart?",
    a: "41k",
    wrong: ["71k", "20k", "100k"],
  },
  "b5.writer": {
    q: "Who is Writer's email addressed to?",
    a: "jlee@bank.example",
    wrong: ["jordan@meridian.example", "deals@fund.example", "ib@bank.example"],
  },
  "b5.sourcer": {
    q: "Which practice ranks second in Sourcer's oncology search?",
    a: "Granite Cancer Care",
    wrong: ["Hudson Oncology", "Bay State Hematology", "Keystone Oncology"],
  },
  "b5.researcher": {
    q: "Which way did occupancy move from 2020 to 2021, per Researcher's chart?",
    a: "Fell",
    wrong: ["Rose", "Stayed flat", "Doubled"],
  },
};

export const BOARDS: Board[] = [board1, board2, board3, board4, board5].map((b) => ({
  ...b,
  agents: b.agents.map((a) => {
    const chart = CHARTS[`${b.id}.${a.id}`];
    return chart ? { ...a, chart } : a;
  }),
}));
