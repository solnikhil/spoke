import type { StudioRequest } from "./studio.ts";
import { unresolvedChoice } from "./concepts.ts";

const HEADING = "TURN GUIDANCE (this turn only):";

const REQUEST_PREFIX = /^(?:(?:oh|um|uh|well|so|ok(?:ay)?|hey|please)[,\s]+)*(?:please\s+)?(?:can|could|would|will)\s+you(?:\s+please)?\b[\s,]{0,}/i;
const ACTION_VERB = "(?:add|remove|delete|rename|change|update|make|move|connect|link|group|edit|rewrite|replace|reword|simplify|tidy|rearrange|recolor|recolour|resize|sketch|draw|design|propose|create|build|map|show|use|switch|try|keep|drop|include|put|turn|set|call|label|merge|split|park|defer|accept|reject|approve|answer|summari[sz]e)";
const COLLECTIVE_REQUEST = new RegExp(`^(?:(?:oh|um|uh|well|so|ok(?:ay)?|hey|please)[,\\s]+)*(?:can|could|may)\\s+we\\s+(?:also\\s+|please\\s+)?${ACTION_VERB}\\b`, "i");

const CORRECTION = /\b(?:actually|wait|hold on|sorry|scratch that|never ?mind|forget (?:that|it|what i (?:just )?said)|disregard (?:that|this|it|my last)|i meant|i mean|correction|instead|rather|on second thought|change of plan|changed my mind|take that back|undo that|go back on|revert|no longer|not anymore|let'?s not|don'?t (?:use|do|add|include|make|put|keep)|stop (?:using|doing|adding)|drop the|scrap|abandon)\b|(?:^|[.!?;]\s*)(?:no|nope)\b(?!\s+(?:more|less|longer|later|other|matter|doubt))|\bnot\s+[^.!?]{1,60}\bbut\b/i;
const TOPIC_SHIFT = /\b(?:moving on|move on|switching gears|switch gears|different topic|change of topic|new topic|unrelated(?:ly)?|on another note|separately|aside from|another thing|next up|let'?s move on|back to|return(?:ing)? to|coming back to|go back to|also|additionally|plus|one more thing|and another)\b/i;
const FOLLOW_ON = /^(?:but|however|though|although|yet|still|and|also|or|then|so|plus|now|next|same|more|less|faster|slower|simpler|smaller|bigger|larger|shorter|longer)\b/i;

const TENTATIVE = /\b(?:maybe|perhaps|possibly|probably|might|may|could|would|should (?:we|i|it|this|that|they)|what if|how about|what about|wonder(?:ing)?|think(?:ing)? about|consider(?:ing)?|tentative(?:ly)?|not sure|unsure|undecided|debating|torn|leaning (?:toward|towards)|option(?:s)?|alternative(?:s)?|or something|something like|kind of|sort of|for now|at some point|someday|some day|later|eventually|not now|not yet|brainstorm|explore|experiment|test (?:the idea|this|that|it)|see (?:if|whether)|whether|open question|may be|might be|could be|can be|could go|might go|would go|roughly|approximately)\b/i;
const EXPLICIT = /\b(?:definitely|absolutely|certainly|decided|decision|final(?:ized)?|lock(?:ed)?(?: in)?|commit(?:ted)?|settled?|confirmed|approved|go(?:ing)? with|we(?:'ll| will| are going to| are using| use| need to| must| have to)|let'?s (?:use|go with|do|stick with|keep|lock|commit)|i(?:'ll| will| want to| need to| choose| pick| have decided| am going to)|from now on|non-negotiable|for sure|no matter what|must|have to|has to|need to|needs to|required|only|never|always|do it|make it so|ship it|sounds good|agreed?|exactly|that works|perfect|please do|go ahead|should (?:be|have|use|support|allow|not|never|always|only|remain|stay))\b/i;
const CONFIRM = /^(?:(?:oh|um|uh|well|so|ok(?:ay)?|yes|yeah|yep|yup|sure|right|great|perfect)[,!\s]+)*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go ahead|do it|let'?s do(?: it| that)?|sounds good|agreed?|exactly|that works|perfect|confirmed|approve[d]?|lock (?:it|that) in|i'?m in|please do|(?:let'?s )?go with (?:the )?(?:first|second|third|last|other|former|latter|one|it|that|this|option)\b|that one|the first one|the second one|the last one|that option|the other one)\b/i;
const QUALIFIED = /\b(?:but|however|though|except|although)\b/i;
const DECLINE = /^(?:(?:oh|um|uh|well|so|no|nope|nah)[,!\s]+)*(?:no|nope|nah|not that|not this|not that one|not now|not yet|later|defer|postpone|park|hold off|shelve|drop (?:it|that)|scrap (?:it|that)|reject|never ?mind|forget (?:it|that)|don'?t|do not)\b/i;
const DEFER = /^(?:(?:oh|um|uh|well|so|no|nope|nah)[,!\s]+)*(?:not now|not yet|later|defer|postpone|park|hold off|shelve)\b/i;

const QUESTION_START = /^(?:what|how|why|who|whom|whose|when|where|which|should|shall|could|would|can|will|do|does|did|is|are|am|was|were|have|has|had|may|might)\b/i;
const QUESTION_LIKE = /\b(?:i wonder|wondering (?:if|whether|what|which|how)|not sure (?:if|whether|what|which|how)|unsure (?:if|whether|what|which|how)|what if|how about|what about)\b/i;
const DELIBERATIVE = /\b(?:should (?:we|i|it|this|that|they)|shall we|what if|how about|what about|which (?:one|option|approach|direction)|would it be (?:better|possible|worth)|is it (?:better|worth|possible)|maybe|perhaps|possibly|might|not sure|unsure|wonder(?:ing)?|whether|options?|alternatives?|versus|vs\.?|trade-?offs?|pros and cons|or (?:not|maybe|perhaps|just|something|should|instead))\b/i;
const AMBIGUOUS = /\b(?:or|either|maybe|perhaps|possibly|might|not sure|unsure|unclear|wonder(?:ing)?|whether|which|what if|how about|what about|kind of|sort of|something like|options?|alternatives?|versus|vs\.?)\b|etc\.|and so on|[/]/i;

const THIS_THAT = /\b(?:this|these|those)\b/i;
const THAT_REFERENCE = /\bthat\s+(?:one|ones|item|items|node|nodes|card|cards|box|boxes|thing|things|part|parts|piece|pieces|option|options)\b|\b(?:about|on|with|use|change|edit|remove|delete|keep|move|make|recolor|recolour|rename|connect|link|group|update|fix|is|was|regarding|for)\s+that\b|\bthat\s*[?.!]*$/i;
const PRONOUN_REFERENCE = /\b(?:it|its|itself|them|they|their|theirs|themselves)\b/i;
const ONE_REFERENCE = /\b(?:this|that|the|which|first|second|third|last|other|right|left|top|bottom|selected|previous)\s+one(?:s)?\b/i;
const EXPLICIT_SELECTION = /\b(?:selection|selected|highlighted|the rest|all of (?:these|those|them)|the above|the below|the previous)\b/i;

const PLURAL_REFERENCE = /\b(?:these|those|them|they|their|both|all(?: of (?:these|those|them))?|the rest|ones|selected items|the selection|everything)\b/i;
const SINGULAR_REFERENCE = /\b(?:this|that|it|its|one|the first one|the second one|the third one|the last one|the other one|the former|the latter)\b/i;

function hasReference(text: string): boolean {
  return (
    THIS_THAT.test(text) ||
    THAT_REFERENCE.test(text) ||
    PRONOUN_REFERENCE.test(text) ||
    ONE_REFERENCE.test(text) ||
    EXPLICIT_SELECTION.test(text)
  );
}

function isQuestionLike(text: string): boolean {
  return text.includes("?") || QUESTION_START.test(text) || QUESTION_LIKE.test(text);
}

function stripRole(line: string): { assistant: boolean; body: string } {
  const match = /^\s*([A-Za-z]+)\s*:\s*([\s\S]*)$/.exec(line);
  if (!match) return { assistant: false, body: line.trim() };
  const role = match[1].toLowerCase();
  if (role === "spoke" || role === "assistant" || role === "studio" || role === "ai" || role === "system") {
    return { assistant: true, body: match[2].trim() };
  }
  return { assistant: false, body: match[2].trim() };
}

function stanceText(text: string): string {
  return text
    .replace(REQUEST_PREFIX, "")
    .replace(/\b(?:i|we)(?:'d| would) like\b/gi, "")
    .trim();
}

function looksTentative(text: string): boolean {
  const stance = stanceText(text);
  return TENTATIVE.test(stance) || (isQuestionLike(text) && /\bor\b/i.test(stance));
}

function lastUserTurn(context: string[]): string {
  for (let index = context.length - 1; index >= 0; index--) {
    const entry = stripRole(context[index]);
    if (!entry.assistant && entry.body) return entry.body;
  }
  return "";
}

export function turnGuidance(request: StudioRequest): string {
  const text = typeof request.text === "string" ? request.text.trim() : "";
  if (!text) return "";

  const history = Array.isArray(request.context)
    ? request.context.filter((line): line is string => typeof line === "string" && line.trim().length > 0)
    : [];
  const selectedCount = Array.isArray(request.selected) ? request.selected.length : 0;
  const hasProposed =
    Array.isArray(request.board?.items) && request.board.items.some((item) => item?.status === "proposed");

  if (request.preview === true) {
    return [
      HEADING,
      "- Partial speech: the utterance is still in progress, so treat any stance, reference or question in it as provisional. Avoid irreversible edits and do not settle decisions until the full turn arrives.",
    ].join("\n");
  }

  const bullets: string[] = [];
  const questionLike = isQuestionLike(text);
  const requestLike = REQUEST_PREFIX.test(text) || COLLECTIVE_REQUEST.test(text);
  const stance = stanceText(text);
  const tentative = TENTATIVE.test(stance);
  const explicit = EXPLICIT.test(stance);
  const words = text.split(/\s+/).filter(Boolean).length;

  if (requestLike) {
    bullets.push(
      "- Request in question form: the latest turn asks for an action, not information. Carry out the requested change and do not treat the interrogative phrasing as uncertainty, a no-op or an open question.",
    );
  } else if (questionLike) {
    const deliberative = DELIBERATIVE.test(stance);
    const ambiguous = AMBIGUOUS.test(stance) || (text.match(/\?/g) ?? []).length > 1;
    if (deliberative && ambiguous) {
      bullets.push(
        "- Open and ambiguous question: the latest turn weighs alternatives and has more than one plausible reading. Do not settle or edit; answer the clear part, keep the choice open and name the unresolved reading as an open question.",
      );
    } else if (deliberative) {
      bullets.push(
        "- Deliberative question: the latest turn weighs alternatives rather than choosing one. Keep the choice open, present trade-offs or options without marking any accepted, and do not record a decision.",
      );
    } else if (ambiguous) {
      bullets.push(
        "- Ambiguous question: the latest turn has more than one plausible reading or target. Answer the clearest part, state the likely reading briefly and surface the competing reading as an open question; do not edit the board on an unresolved reading.",
      );
    } else {
      bullets.push(
        "- Information question: the latest turn seeks an answer, not an edit. Answer it directly and leave the board unchanged unless the turn also contains an explicit change request.",
      );
    }
  } else {
    const correction = CORRECTION.test(text);
    const topicShift = TOPIC_SHIFT.test(text);
    if (correction) {
      bullets.push(
        "- Conversational pivot: the latest turn corrects or replaces part of the earlier direction. Rework only the scope it actually names and leave unaffected content and still-valid decisions alone.",
      );
    } else if (topicShift) {
      bullets.push(
        "- Conversational pivot: the latest turn opens a new or adjacent thread. Keep earlier decisions and existing nodes intact; add or connect the new material unless the user explicitly revisits an earlier choice.",
      );
    } else if (history.length > 0 && words <= 8 && FOLLOW_ON.test(text)) {
      bullets.push(
        "- Short follow-on: resolve the elided subject, verb and target from the immediately preceding exchange before acting; do not treat the fragment as a standalone new topic.",
      );
    }

    const priorTentative = looksTentative(lastUserTurn(history));
    const confirmation =
      CONFIRM.test(text) ||
      (priorTentative && explicit && /\b(?:first|second|third|last|other|former|latter|option|one|it|that|this)\b/i.test(text));
    if (unresolvedChoice(text)) {
      bullets.push("- No option was selected. Leave the board and decisions unchanged.");
    } else if (confirmation && !QUALIFIED.test(text) && (priorTentative || hasProposed)) {
      bullets.push(
        "- Confirmation: the latest turn accepts an option raised earlier. Settle only the option it points to; leave other options and unrelated proposals open.",
      );
    } else if ((priorTentative || hasProposed) && DECLINE.test(text)) {
      bullets.push(
        DEFER.test(text)
          ? "- Deferred proposal: the latest turn postpones the referenced option rather than rejecting or accepting it. Keep it open as deferred and leave unrelated options unchanged."
          : "- Declined proposal: the latest turn declines the referenced option. Treat that option as rejected, not accepted or merely deferred, and leave unrelated options open.",
      );
    } else if (tentative && explicit) {
      bullets.push(
        "- Mixed stance: the latest turn hedges some points and commits to others. Classify clause by clause; only the committed point is settled, while hedged or exploratory parts stay open or proposed rather than being promoted together.",
      );
    } else if (tentative) {
      bullets.push(
        "- Tentative stance: the latest turn explores rather than decides. Treat its ideas as open options, not settled decisions; keep speculative board content open or proposed and do not promote existing proposals from this turn alone.",
      );
    } else if (explicit) {
      bullets.push(
        "- Explicit commitment: the latest turn settles the point it clearly commits to. Treat only that point as settled and do not generalize it into approval of unrelated proposed or open items.",
      );
    }
  }

  if (hasReference(text)) {
    if (selectedCount === 0) {
      bullets.push(
        "- Missing referent: the latest turn contains a referring expression but nothing is selected. Resolve it from the immediately preceding exchange and the visible board; if more than one node plausibly fits, surface the ambiguity as an open question instead of guessing.",
      );
    } else if (selectedCount === 1) {
      bullets.push(
        "- Selection reference: the latest turn points at the single selected item. Bind its pronouns and implied object to that item, not to a nearby or merely recent node; if the turn asks rather than instructs, answer about it without editing.",
      );
    } else {
      const plural = PLURAL_REFERENCE.test(text);
      const singular = SINGULAR_REFERENCE.test(text);
      if (plural && singular) {
        bullets.push(
          "- Selection reference: the latest turn distinguishes plural and singular targets inside the current selection. Map each reference to its own selected item or group; do not collapse them onto the whole selection.",
        );
      } else if (plural) {
        bullets.push(
          "- Selection reference: the latest turn points collectively at the current selection. Bind it to the selected items as a set, not to one favorite or to unselected nodes; answer about that set if the turn asks rather than instructs.",
        );
      } else {
        bullets.push(
          "- Selection reference: the latest turn points at one item while several are selected. Resolve which selected item from the wording, recent turns and board relationships; if two or more remain plausible, name the candidates in an open question instead of editing every selected item or guessing.",
        );
      }
    }
  }

  if (bullets.length === 0) return "";
  return [HEADING, ...bullets].join("\n");
}
