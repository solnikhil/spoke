import type { StudioRequest } from "./studio.ts";

type VisualIntent = {
  id: "wireframe" | "userFlow" | "architecture" | "schema" | "comparison";
  label: string;
  heading: string;
  guidance: string[];
  match: (clause: string) => boolean;
};

const REQUEST_CUE =
  /\b(?:draw|draws|drawing|sketch|sketches|sketching|make|makes|making|create|creates|creating|build|builds|building|design|designs|designing|show|shows|showing|map|maps|mapping|plan|plans|planning|outline|outlines|outlining|diagram|diagrams|diagramming|generate|generates|generating|draft|drafts|drafting|propose|proposes|proposing|give|gives|need|needs|want|wants|wanna|let's|lets|let us|please|help me|add|adds|adding|lay out|lays out|laying out|layout|layouts|visuali[sz]e|visuali[sz]es|visuali[sz]ing|mock ?up|mockups?|mocks up|compare|compares|list|lists|listing|define|defines|defining|modell?ing|spec|specs|specify|specifies|write|writes|writing|i'd like|i would like|we'd like|we need|we want|i need|i want|time to|go ahead|redo|redraw|revise|iterate|extend|expand|flesh out|put together|come up with|throw together)\b/;

const NEGATION =
  /\b(?:not|don'?t|do not|doesn'?t|does not|didn'?t|without|skip|skipping|avoid|avoiding|never|hold off(?: on)?|stop|drop|remove|delete|cancel|forget|ignore|instead of|rather than|other than)\b|\bno\s+(?:\w+\s+){0,2}$/;

const WIREFRAME_WORD = /\b(?:wireframes?|wireframing)\b/;
const WIREFRAME_VERB = /\bwireframe\s+(?:the|a|an|our|my|this|that|these|those|each|every|some|new|out|it|up)\b/;

const USER_FLOW_WORD =
  /\b(?:user[\s-]?flows?|userflows?|user journeys?|flow\s?charts?|(?:screen|screens|navigation|nav|ux|ui|app|application|product|onboarding|sign[\s-]?up|sign[\s-]?in|log[\s-]?in|login|checkout|purchase|booking|registration|referral|invite|happy|error|recovery)\s+flows?)\b/;
const FLOW_VERB = /\bflow\s?chart\s+(?:the|a|an|our|my|this|that|these|those|each|every|out|it)\b/;
const ANY_FLOW = /\bflows?\b/;
const NOT_USER_FLOW =
  /\b(?:data|cash|traffic|work|control|air|energy|fund|funds|money|information|info|text|words?|copy|prose|conversation|reading|paragraphs?|sentences?|dialogue|story|stories|music|sound|audio|signal|value|process|heat|fluid|laminar|turbulent)\s+flows?\b|\b(?:go|goes|going|went|gone)\s+with\s+the\s+flow\b|\bflow\s+(?:better|well|nicely|naturally|smoothly|freely)\b/;

const ARCHITECTURE_PHRASE =
  /\b(?:system|systems|software|technical|tech|backend|back-end|application|app|infrastructure|cloud|service|microservice|solution|platform|high[\s-]level|overall)\s+architectures?\b|\barchitectures?\s+(?:diagram|overview|map|plan|sketch|view)\b|\b(?:system|software|technical|tech)\s+design\b|\b(?:component|deployment|infrastructure|system|service|data[\s-]?flow|network|integration|cloud)\s+diagrams?\b|\b(?:diagram|map|draw|drawing|sketch|show|design|chart|outline|plan)\s+(?:\w+\s+){0,2}data\s+flows?\b/;
const ARCHITECTURE_WORD = /\barchitectures?\b/;
const ARCHITECTURE_VERB = /\barchitect\s+(?:the|a|an|our|my|this|that|out|it)\b/;
const NOT_SYSTEM_ARCHITECTURE = /\b(?:information|interior|landscape|naval|garden|building|urban)\s+architectures?\b/;

const SCHEMA_WORD =
  /\bschemas?\b|\b(?:data|domain|database|db|entity[\s-]?relationship)\s+models?\b|\ber[\s-]?diagrams?\b|\berds?\b|\bentity[\s-]?relationships?\b/;
const SCHEMA_VERB = /\bschema\s+(?:the|a|an|our|my|this|that|these|those|out|it)\b/;

const COMPARISON_WORD =
  /\bcompar(?:e|es|ed|ing|ison|isons)\b|\b(?:vs\.?|versus)\b|\bside[\s-]by[\s-]side\b|\bpros?\s+and\s+cons?\b|\bdecision\s+matrix\b|\bdifferences?\s+between\b/;

const TURN_BUDGET =
  "Turn budget: every node and every edge is one patch (24 patches max), so build the essential skeleton first, about 8-12 nodes plus their edges, and leave the rest as next steps in insight.considerations.";

const INTENTS: VisualIntent[] = [
  {
    id: "wireframe",
    label: "wireframe",
    heading: "WIREFRAME",
    guidance: [
      'One `screen` node per distinct screen or state the request needs, in the order the user meets them. A screen\'s `lines` are the 3-6 visible elements that matter to this request, top to bottom, written as short UI labels such as "Order summary" or "Pay now"; do not list every control.',
      'Chain screens with `connect` edges whose `label` names the user action that moves between them, such as "taps Pay" or "submits". Where the interface branches, use a `decision` node feeding the screens it leads to.',
      "Siblings in one flow share the same `w`, `h` and `y` so they read as a sequence; a modal, error or empty state sits below the screen it belongs to.",
      "Statuses: screens and elements the user stated are accepted; every screen, field or control you inferred to make the wireframe usable is proposed and named in insight.considerations.",
    ],
    match: (clause) => positive(clause, WIREFRAME_WORD) && (hasCue(clause) || positive(clause, WIREFRAME_VERB)),
  },
  {
    id: "userFlow",
    label: "user flow",
    heading: "USER FLOW",
    guidance: [
      "Cast: `person` nodes for the actor or actors, `action` nodes for each step in the order it happens, `decision` nodes wherever the path splits, and `feature` nodes only for a capability a step depends on.",
      'Every `decision` node needs at least two outgoing `connect` edges with short condition labels such as "yes"/"no" or "valid"/"invalid"; give other edges a short verb label such as "submits" or "receives".',
      "Follow the main path left to right. Put branch outcomes and recovery steps on rows below the decision that splits them, and end each path at a visible outcome: a goal, an error step, or a `question` node with status open when the path is not yet known.",
      "Statuses: steps the user described are accepted; any step or branch you inferred to keep the path connected is proposed and named in insight.considerations.",
    ],
    match: (clause) => {
      if (positive(clause, USER_FLOW_WORD)) return hasCue(clause) || positive(clause, FLOW_VERB);
      if (!hasCue(clause) || NOT_USER_FLOW.test(clause)) return false;
      return positive(clause, ANY_FLOW);
    },
  },
  {
    id: "architecture",
    label: "system architecture",
    heading: "SYSTEM ARCHITECTURE",
    guidance: [
      "One node per component, arranged in layers from left to right: users and clients first (`person` or `screen`), services, APIs and workers in the middle (`terminal`), and data stores on the right (`database`, with `lines` naming the main tables, topics or data each holds). External systems are `person` or `card` nodes.",
      '`connect` edges follow the direction of the call or data flow (caller to callee, writer to store) and carry a short label naming the action or payload, such as "REST", "reads", "writes" or "publishes events".',
      "Components in the same layer share one `x` column; keep the main request path on a single row so it reads without crossing edges.",
      "For a path written with -> use only the exact component names and directed edges supplied. Do not expand it with extra actors, stores or branches.",
      "Name only components the user stated or the board already contains. Any component, queue or store you infer is proposed and listed in insight.considerations. Never add a named vendor, framework or product the user did not mention.",
    ],
    match: (clause) => {
      if (!hasCue(clause) && !positive(clause, ARCHITECTURE_VERB)) return false;
      if (positive(clause, ARCHITECTURE_PHRASE)) return true;
      if (NOT_SYSTEM_ARCHITECTURE.test(clause)) return false;
      return positive(clause, ARCHITECTURE_WORD);
    },
  },
  {
    id: "schema",
    label: "schema",
    heading: "SCHEMA",
    guidance: [
      'One `database` node per entity, table or collection. Its `lines` are the fields, one per line, as "name" or "name - type or note"; keep to the key fields the request needs and stay within 12 lines.',
      'Draw each relationship as a `connect` edge from the owning or parent entity to the dependent one, with the cardinality in the label, such as "has many", "1:N" or "belongs to". One edge per relationship; never add a second edge for the same pair.',
      "Place entities left to right from the most referenced to the most dependent. A single flat field list or lookup table is a `table` node instead of a `database` node.",
      "Statuses: entities and fields the user stated are accepted; any entity or field you inferred is proposed on its node, and inferred relations are named in insight.considerations.",
    ],
    match: (clause) => positive(clause, SCHEMA_WORD) && (hasCue(clause) || positive(clause, SCHEMA_VERB)),
  },
  {
    id: "comparison",
    label: "comparison",
    heading: "COMPARISON",
    guidance: [
      'Use one `table` node. Each `lines` entry is one row and cells are separated by " | ": the first cell is the row label and the remaining cells are that row\'s values. The first line names the options (for example "Free | Pro"); each later line is one criterion followed by each option\'s value (for example "Seats | 1 | 10"). Stay within 12 lines including the header.',
      'Keep only the criteria that decide this choice and use the same option order in every row. Write "unknown" in a cell rather than inventing a value.',
      "When the options are richer than criteria, use one `card` or `feature` node per option stacked in a column and a `decision` node naming the choice; label each edge from the decision to an option with when that option wins.",
      "Statuses: the table or option nodes are accepted when the user stated the options and criteria; if you add an option or criterion to make the comparison useful, set that node's status to proposed and name the addition in insight.considerations.",
    ],
    match: (clause) => positive(clause, COMPARISON_WORD) && hasCue(clause),
  },
];

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\b(?:don'?t|do not|never)\s+(?:forget|skip|omit|miss)\b/g, " please ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasCue(clause: string): boolean {
  return REQUEST_CUE.test(clause);
}

function positive(clause: string, pattern: RegExp): boolean {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const global = new RegExp(pattern.source, flags);
  for (const match of clause.matchAll(global)) {
    const before = clause.slice(0, match.index ?? 0);
    const cut = Math.max(
      before.lastIndexOf(","),
      before.lastIndexOf(" but "),
      before.lastIndexOf(" yet "),
      before.lastIndexOf(" except "),
    );
    const segment = cut >= 0 ? before.slice(cut + 1) : before;
    if (!NEGATION.test(segment)) return true;
  }
  return false;
}

export function visualGuidance(request: StudioRequest): string {
  const raw = request && typeof request.text === "string" ? request.text : "";
  const text = normalize(raw);
  if (!text) return "";
  const clauses = text.split(/[.!?;\n]+/);
  const hits = INTENTS.filter((intent) => clauses.some((clause) => intent.match(clause)));
  if (!hits.length) return "";
  const labels = hits.map((intent) => intent.label).join(", ");
  const lines = [
    `VISUAL PLANNING (the user explicitly asked for: ${labels}). These lines refine PATCHES and LAYOUT for this turn and add no new output fields.`,
    TURN_BUDGET,
  ];
  for (const intent of hits) {
    lines.push("", `${intent.heading}:`, ...intent.guidance.map((line) => `- ${line}`));
  }
  return lines.join("\n");
}
