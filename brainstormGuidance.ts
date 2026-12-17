import { exercises } from "./brainstorm.ts";
import type { Exercise } from "./brainstorm.ts";
import type { StudioPlan, StudioRequest } from "./studio.ts";
import type { Patch } from "./inference.ts";

type ExerciseId = Exercise["id"];

const STOP_WHEN: Record<ExerciseId, string> = {
  "mind-map": "The builder picks a branch.",
  "idea-wall": "Each cluster has a plain-language name.",
  "hmw": "One question admits at least three different mechanisms.",
  "flow": "There is a particular step to change.",
  "eight": "Keep a practical candidate and a surprising one.",
  "write": "At least one extension changes the original approach.",
  "analogy": "There is a concrete behavior to prototype, not just a metaphor.",
  "subtract": "A thinner end-to-end version still delivers value.",
  "tree": "A weak link is visible and testable.",
  "compare": "Explicit choice or a discriminating test, plus the reversal condition.",
  "premortem": "One consequential preventable failure has a check.",
  "experiment": "A small test could change the decision.",
};

const SIGNALS: { id: ExerciseId; pattern: RegExp }[] = [
  { id: "write", pattern: /\b(?:without taking over|(?:don't|do not|never) take over|brain ?writing|develop my own ideas|build on my (?:own )?ideas|seeds before (?:ai|you))\b/ },
  { id: "mind-map", pattern: /\b(?:i(?:'ve| have)?(?: got)? (?:some |a bunch of |a lot of |so many )?fragments|(?:thoughts|ideas) (?:are|feel) (?:like )?(?:fragments|scattered)|scattered (?:thoughts|ideas)|mind ?map|map (?:this|it|my ideas|my thoughts|these ideas) out)\b/ },
  { id: "idea-wall", pattern: /\b(?:dump (?:this|it|my (?:brain|ideas|thoughts|head)|everything|all of (?:this|it))|(?:idea|brain) ?dump|idea wall|get (?:it|this|everything) out of my head)\b/ },
  { id: "hmw", pattern: /\b(?:how might we|turn (?:this|that|it) into a (?:problem|question)|(?:reframe|rephrase) (?:this|it|the problem|the feature))\b/ },
  { id: "flow", pattern: /\b(?:where (?:do|does|did|are|can) (?:people|users|they|my users|customers|someone|a user|the user)[^.!?]{0,40}(?:stuck|drop|fall|struggle|confused|lost|break|fail)|user (?:flow|journey)|(?:map|walk through|trace) the (?:user )?(?:flow|journey|steps)|where (?:does it|do they|do users|do people) (?:break|fail|go wrong))\b/ },
  { id: "eight", pattern: /\b(?:same solution|(?:get|push) (?:past|beyond) (?:my|the) first (?:idea|solution|answer)|crazy ?8s?|crazy eights|eight (?:different )?(?:ideas|approaches|alternatives|options|ways))\b/ },
  { id: "analogy", pattern: /\b(?:(?:everything|it all|this all) (?:feels|seems|is|looks) obvious|feels obvious|(?:borrow|steal|use|find|give me|what'?s) (?:a |an |me an )?(?:good )?(?:pattern|analogy)|think (?:by|with|through) anal(?:ogy|ogies)|(?:similar|same) problem (?:in|from) (?:another|a different|other) (?:field|industry|domain|world)|(?:outside|beyond) (?:my|our|the) (?:field|industry|domain)|lateral thinking)\b/ },
  { id: "subtract", pattern: /\b(?:(?:mvp|scope|project|feature|product) keeps? growing|scope creep|subtraction sprint|subtract|cut (?:the )?(?:scope|mvp|features?|it down|this down)|(?:trim|shrink|reduce|narrow) (?:the )?(?:scope|mvp|plan|project)|what (?:can|should) (?:i|we) (?:cut|drop|remove)|too (?:many|much) (?:scope|features|to build))\b/ },
  { id: "tree", pattern: /\b(?:which problem is worth solving|worth solving|(?:opportunity|solution) tree|which (?:problem|need|outcome) (?:should|do) (?:i|we) (?:focus on|tackle|solve|start with))\b/ },
  { id: "compare", pattern: /\b(?:which (?:one )?(?:should|do) (?:we|i) (?:build|pick|choose|pursue|go with|do first)|decision matrix|compare (?:the |my |our |these )?(?:options|ideas|approaches|alternatives|candidates)|(?:help me|let'?s) (?:choose|decide|pick|compare)|decide between|weigh (?:the )?(?:options|alternatives|pros and cons)|which (?:option|idea|approach|feature) (?:should|do) (?:we|i))\b/ },
  { id: "premortem", pattern: /\b(?:pre-?mortem|what could (?:sink|kill|derail|break)|what could go wrong with (?:this|it|the (?:idea|project|launch|product|plan))|how (?:could|might|would) (?:this|it) (?:fail|go wrong)|what if (?:this|it) fails?|what would (?:kill|sink|derail) (?:this|it))\b/ },
  { id: "experiment", pattern: /\b(?:what should (?:i|we) do (?:tomorrow|next)|experiment card|design (?:a |an |me a )?(?:small |quick |cheap )?(?:experiment|test)|(?:smallest|simplest|cheapest|quickest) (?:test|experiment)|how (?:do|can|should) (?:i|we) (?:test|validate|check) (?:this|it|whether|if|the assumption|that assumption)|validate (?:this|the) (?:idea|assumption|belief)|test (?:the|my|our) (?:riskiest|biggest|key|main) assumption)\b/ },
];

const GENERIC = /\b(?:brain ?storm(?:ing)?|ideate|ideation|think with me|help me think|think (?:this|it|things) through with me|help me (?:explore|generate|come up with) (?:some )?(?:ideas|options|possibilities|alternatives)|give me (?:some )?(?:ideas|options|alternatives|possibilities)|what are (?:some )?(?:ideas|options|possibilities)|explore (?:this|it) with me)\b/;

const NEGATED = /\b(?:(?:no|not|don't|dont|do not|stop|quit|enough with|skip|without)(?: a| any| more| the)? brain ?storm(?:ing)?|brain ?storm(?:ing)? (?:isn't|is not|not) (?:needed|wanted|necessary)|not (?:a|here for a) brain ?storm)\b/;
const ALTERNATIVES = /\b(?:explore|suggest|generate|give me|come up with|show me) (?:\d+|two|three|four|five|six|seven|eight|nine|ten|several|a few) (?:different |distinct )?(?:ways|ideas|options|approaches|alternatives)\b/;

const EDIT_FIRST = /^(?:(?:hey|ok|okay|so|now|please|can you|could you|would you|will you|just|also|and|go ahead and|let's|lets|actually)[,\s]+)*(?:accept|approve|reject|defer|replace|add|edit|delete|remove|rename|move|recolor|recolour|restyle|resize|rearrange|tidy|fix|connect|disconnect|group|ungroup|undo|redo|sketch|draw|diagram|summari[sz]e|change|update)\b/;

const SAYS_COMMAND = /\b(?:add|make|create|write|put|insert|draw|sketch)\b[^.!?]{0,40}\b(?:that says|saying|with the text|labell?ed|titled|called)\b/;

const OBJECT_REF = /\b(?:the|that|this|my|our) (?:analogy|premortem|mind ?map|idea wall|user flow|decision matrix|experiment card|subtraction sprint|opportunity tree|brain ?writing|crazy ?8s?|how might we|compare|subtract|tree|experiment|flow|eight|write) (?:node|card|note|item|sticky|box|shape|label|title|colou?r|arrow|edge)\b/;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
}

function matchExercise(text: string): ExerciseId | undefined {
  for (const signal of SIGNALS) if (signal.pattern.test(text)) return signal.id;
  return undefined;
}

export function brainstormGuidance(request: StudioRequest): string {
  if (request.preview) return "";
  const text = normalize(request.text);
  if (!text || NEGATED.test(text) || EDIT_FIRST.test(text) || SAYS_COMMAND.test(text) || OBJECT_REF.test(text)) return "";
  const matched = matchExercise(text);
  const alternatives = ALTERNATIVES.test(text) && !/\b(?:don't|do not|never|stop|avoid)\b/.test(text);
  if (!matched && !GENERIC.test(text) && !alternatives) return "";

  const lines: string[] = [
    "BRAINSTORMING (explicit request; apply alongside the output format):",
    "- Facilitate one thinking move; the builder owns the ideas and the board. Never finish their sentences or replace their ideas with yours. If they think aloud or ask you to listen, capture their words or add nothing.",
    "- Suggestions only: nodes you add while brainstorming use status \"proposed\". Never mark an idea \"accepted\" unless the builder chose or confirmed it. Never put exercise steps, prompts or examples on the board as requirements; never invent interviews, metrics, votes or validation.",
    "- No default template: do not insert a starter template or lay out a whole exercise unless the builder explicitly asks for that template or a complete workshop. Prefer one short proposed note or one question that would change the next move.",
    "- Respect manual edits: keep the builder's wording, positions, colors and unrelated work; recheck the board before adding. If asked for ideas directly, give them now as proposed notes; otherwise add nothing.",
  ];

  if (request.selected.length > 0) lines.push("- Work on the selected items unless the builder broadens scope.");
  if (alternatives) lines.push("- Give the requested number of distinct approaches within the patch budget. Vary the underlying mechanism, not merely the wording. Keep each alternative independently editable.");
  const live = request.board.items.filter((item) => item.status !== "rejected" && item.status !== "superseded").length;
  if (live === 0) lines.push("- The board is empty: wait for the builder's own ideas unless they ask for ideas or a next step.");
  else lines.push(`- The board already has ${live} live items: reuse a fitting existing area and do not paste a whole workshop onto a partly filled board.`);

  if (matched) {
    const exercise = exercises.find((entry) => entry.id === matched) as Exercise;
    lines.push(`- Suggested exercise: ${exercise.name} (${exercise.id}); goal: ${exercise.goal} Moves: ${exercise.steps.join(" ")} Stop when: ${STOP_WHEN[exercise.id]} Optional solo time box: ${exercise.minutes} min. Use it only as scaffolding; if the builder's bottleneck differs, pick a better fit.`);
    lines.push("- Give a full workshop only if the builder asks for one; then give the sequence, outputs and optional time boxes together. Never imply a timer is running.");
  } else {
    lines.push(`- Exercise catalog (id: name — goal): ${exercises.map((entry) => `${entry.id}: ${entry.name} — ${entry.goal}`).join(" ")}`);
    lines.push("- Pick the smallest fitting exercise only if the builder asks for ideas or a next step; otherwise listen and capture. Give a full workshop only if asked, with sequence, outputs and optional time boxes together. Never imply a timer is running.");
  }
  return lines.join("\n");
}

export function proposalPlan(request: StudioRequest, plan: StudioPlan): StudioPlan {
  const existing = new Set(request.board.items.map(item => item.id));
  const patches: Patch[] = [];
  for (const patch of plan.patches) {
    if (patch.op === "add") patches.push({ ...patch, status: "proposed" });
    else if ((patch.op === "decision" || patch.op === "question") && !patch.id && patch.text) {
      patches.push({ op: "add", kind: "note", status: "proposed", text: patch.text, ref: patch.ref, after: patch.after });
    } else if (patch.op === "connect") patches.push(patch);
  }
  return { ...plan, patches, layout: plan.layout.filter(placement => !existing.has(placement.id)) };
}
