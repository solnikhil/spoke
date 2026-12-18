import type { Board, Item } from "./model.ts";

type Resolution = { text: string; selected: string[]; clarify?: string };

const command = /^(connect|link|join|wire|relate|add a link between|add an edge between|draw an arrow from|disconnect|unlink|detach|group|regroup|ungroup|delete|remove|drop|reject|scrap|forget|cut|kill|eliminate|exclude|ditch|accept|approve|confirm|keep|include|lock in|go with|defer|postpone|park|delay|shelve|backlog|hold off on|hold) (.+)$/;
const pair = /^(?:(?:these|those|the selected) (?:two|2)|both(?: of (?:these|those|them))?)(?: (?:items|cards|nodes|boxes|shapes|ones))?$/;
const plural = /^(?:these|those|them)(?: (?:items|cards|nodes|boxes|shapes|ones))?$/;
const selection = /^(?:the )?(?:selected(?: (?:items|cards|nodes|boxes|shapes))?|selection)$/;
const single = /^(?:it|this|that|the (?:selected|current))(?: (?:one|item|card|node|box|shape))?$/;
const position = /^(?:(?:the|that|this) )?(?:(?:one|item|card|node|box|shape) )?(?:(?:on|at|in) (?:the )?)?(?:far )?(left|right|top|bottom|middle|center)(?:most| side)?(?: (?:one|item|card|node|box|shape))?$/;

function spatialTarget(items: Item[], direction: string) {
  const middle = direction === "middle" || direction === "center";
  if (!items.length || (middle && items.length % 2 === 0)) return;
  const vertical = direction === "top" || direction === "bottom" ||
    (middle && items.every(item => item.x === items[0].x));
  const center = (item: Item) => vertical ? item.y + item.h / 2 : item.x + item.w / 2;
  const ordered = [...items].sort((a, b) => center(a) - center(b));
  const index = middle ? Math.floor(ordered.length / 2)
    : direction === "right" || direction === "bottom" ? ordered.length - 1 : 0;
  const target = ordered[index];
  const size = (item: Item) => vertical ? item.h : item.w;
  const close = items.some(item => item !== target &&
    Math.abs(center(item) - center(target)) <= Math.min(size(item), size(target)) / 4);
  if (!close) return target;
}

export function resolveReference(board: Board, text: string, selected: string[]): Resolution {
  const unchanged = { text, selected };
  const speech = text.trim().toLowerCase().replace(/\s+/g, " ")
    .replace(/^(?:(?:can|could|would) you )?(?:please[, ]+)?/, "")
    .replace(/[.!?]+$/, "").replace(/,? please$/, "");
  const ordinal = speech.match(/^(?:use|choose|pick) (?:the )?(first|second|third|last|other) (?:one|item|option|card)$/);
  if (ordinal) {
    const choices = board.items.filter(item => item.status === "proposed" && (!selected.length || selected.includes(item.id)));
    const index = ordinal[1] === "last" ? choices.length - 1 : ["first", "second", "third"].indexOf(ordinal[1]);
    if (choices.length > 1 && choices[index] && selected.length && choices.length === selected.length) {
      const target = selected[index];
      if (choices.some(item => item.id === target)) return { text: "accept this", selected: [target] };
    }
    return { ...unchanged, clarify: "Which option do you mean? Select it and say accept this." };
  }
  const match = command.exec(speech);
  if (!match) return unchanged;

  const [, verb, object] = match;
  const connect = /^(connect|link|join|wire|relate|add |draw )/.test(verb);
  const disconnect = /^(disconnect|unlink|detach)$/.test(verb);
  const multiple = connect || disconnect || verb.endsWith("group");
  const action = connect ? "connect" : disconnect ? "disconnect" : verb;
  const target = multiple ? object.replace(/ together$/, "").replace(/^from /, "") : object;
  const live = board.items.filter(item => item.status !== "rejected" && item.status !== "superseded");
  const byId = new Map(live.map(item => [item.id, item]));
  const chosen = [...new Set(selected)].flatMap(id => byId.get(id) ?? []);
  const candidates = chosen.length >= 2 ? chosen : live;
  const ask = (clarify: string) => ({ ...unchanged, clarify });
  const apply = (items: Item[]) => ({
    text: action === "delete" ? "delete selected" : action + (items.length === 1 ? " this" : " these"),
    selected: items.map(item => item.id),
  });

  const isReference = (part: string) => position.test(part) || single.test(part);
  const alternatives = target.split(" or ");
  if (alternatives.length > 1 && alternatives.some(isReference)) {
    return ask(`Which item should I ${action}? Select one item.`);
  }
  if (pair.test(target) || plural.test(target) || selection.test(target)) {
    const exact = pair.test(target);
    const items = exact && !selected.length && live.length === 2 ? live : chosen;
    if (exact && items.length !== 2) return ask(`Select exactly two items to ${action}.`);
    if (items.length < (multiple || plural.test(target) ? 2 : 1)) return ask(`Select the items you want to ${action}.`);
    return apply(items);
  }

  function resolve(part: string) {
    const direction = position.exec(part)?.[1];
    if (direction) return spatialTarget(candidates, direction);
    if (single.test(part)) {
      const pool = selected.length ? chosen : live;
      return pool.length === 1 ? pool[0] : undefined;
    }
    const named = live.filter(item => item.text.trim().toLowerCase() === part);
    return named.length === 1 ? named[0] : undefined;
  }

  const parts = multiple ? target.split(/ (?:to|and|with|into|from) /) : [target];
  if (!parts.some(isReference)) return unchanged;
  if (multiple) {
    const [from, to] = parts.map(resolve);
    if (parts.length !== 2 || !from || !to || from === to) {
      return ask(`Which two items should I ${action}? Select them in order.`);
    }
    return apply([from, to]);
  }
  const item = resolve(target);
  return item ? apply([item]) : ask(`Which item should I ${action}? Select one item.`);
}
