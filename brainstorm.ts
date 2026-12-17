import type { Board, Item } from './model.ts';

export const exercises = [
  { id: 'mind-map', name: 'Mind map', stage: 'Frame', minutes: 5,
    goal: 'Find the branches of a rough idea.', steps: ['Name the central idea.', 'Explore one question on each branch.', 'Pick the branch with the biggest unknown.'] },
  { id: 'idea-wall', name: 'Idea wall', stage: 'Explore', minutes: 5,
    goal: 'Get scattered thoughts out of your head.', steps: ['Write one thought per note.', 'Move related thoughts together. Keep odd ones out.', 'Name a theme and choose a next step.'] },
  { id: 'flow', name: 'User flow', stage: 'Frame', minutes: 5,
    goal: 'Locate the moment a user gets stuck.', steps: ['Name the trigger and action.', 'Define success and the recovery path.', 'Mark the first step that breaks.'] },
  { id: 'hmw', name: 'How might we', stage: 'Frame', minutes: 6,
    goal: 'Turn a feature request into a solvable problem.', steps: ['Capture a concrete moment of friction.', 'Frame it three ways without prescribing a feature.', 'Keep the question that admits several different answers.'] },
  { id: 'eight', name: 'Crazy 8s', stage: 'Explore', minutes: 8,
    goal: 'Push past your first solution.', steps: ['Set a timer for eight minutes.', 'Write or sketch one different approach per minute. Skip critique.', 'Keep one practical option and one surprise.'] },
  { id: 'write', name: 'Brainwriting', stage: 'Explore', minutes: 9,
    goal: 'Develop your own ideas before inviting AI input.', steps: ['Fill the first row independently.', 'Extend each idea in the second row. Invite AI only now if useful.', 'Combine the strongest pieces in the last row.'] },
  { id: 'analogy', name: 'Borrow a pattern', stage: 'Explore', minutes: 7,
    goal: 'Find a useful mechanism outside your field.', steps: ['Choose two unrelated places with the same problem.', 'Identify the rule both use, not just what they look like.', 'Apply the rule and check where the analogy fails.'] },
  { id: 'subtract', name: 'Subtraction sprint', stage: 'Choose', minutes: 6,
    goal: 'Cut MVP scope without losing the benefit.', steps: ['Start with a real workflow.', 'Try removing a step, a feature and a dependency separately.', 'Check hidden costs before choosing the smallest viable version.'] },
  { id: 'tree', name: 'Opportunity tree', stage: 'Frame', minutes: 12,
    goal: 'Trace possible solutions back to a user need.', steps: ['Define the outcome and one need supported by an observation.', 'Branch into three different ways to meet that need.', 'Challenge the weakest assumption under each option.'] },
  { id: 'compare', name: 'Decision matrix', stage: 'Choose', minutes: 10,
    goal: 'Compare two ideas with doing nothing new.', steps: ['Name two alternatives and the current workaround.', 'Compare each row across all three. Write unknown rather than guessing.', 'Make a provisional choice and state what could reverse it.'] },
  { id: 'premortem', name: 'Premortem', stage: 'Test', minutes: 9,
    goal: 'Catch failures before you commit to a build.', steps: ['Imagine the launch failed. Describe what happened.', 'Work backwards to three independent causes.', 'Identify a warning and prevention for each. Prioritize one.'] },
  { id: 'experiment', name: 'Experiment card', stage: 'Test', minutes: 8,
    goal: 'Design a small test that can change your mind.', steps: ['Pick a critical belief with the least evidence.', 'Define a task, baseline and passing threshold before testing.', 'Decide what you will do for each possible result.'] },
] as const;

export type Exercise = typeof exercises[number];
export const fills = ['#ffe683', '#ffc6d7', '#b3e7d2', '#b9dbff', '#e0cdff', '#ffd0ac'];

export function outline(id: Exercise['id'], topic = ''): Board {
  const items: Item[] = [];
  const edges: Board['edges'] = [];
  const add = (text: string, kind: string, cx: number, cy: number, w: number, h: number, color: string, parent?: number) => {
    const key = String(items.length);
    if (parent !== undefined) edges.push({ id: `edge${key}`, from: String(parent), to: key });
    items.push({ id: key, text, kind, x: cx - w / 2, y: cy - h / 2, w, h, color, status: 'proposed' });
  };
  const heading = (title: string) => add(topic ? `${topic}\n${title}` : title, 'card', 0, 0, 510, topic ? 96 : 70, '#ffffff');
  const row = (labels: string[], y: number, color: number, parent?: number) =>
    labels.forEach((text, i) => add(text, 'note', (i - (labels.length - 1) / 2) * 246, y, 214, 124, fills[color], parent));
  const chain = (columns: string[][]) => {
    columns.forEach((labels, col) => {
      const start = items.length;
      labels.forEach((text, i) => add(text, i ? 'card' : 'note', (col - 1) * 252, 160 + i * 146, 218, 98, fills[i], i ? start + i - 1 : undefined));
    });
  };
  switch (id) {
    case 'mind-map':
      add(topic || 'Big idea', 'ellipse', 0, 0, topic ? 248 : 174, topic ? 178 : 110, fills[0]);
      ['Who is it for?', 'Why now?', 'What if...', 'First experiment'].forEach((text, i) =>
        add(text, 'card', i % 2 ? 265 : -265, i < 2 ? -114 : 114, 174, 80, fills[i + 1], 0));
      break;
    case 'idea-wall':
      ['Problem', 'Audience', 'Opportunity', 'Wild idea', 'Assumption', 'Next step'].forEach((text, i) =>
        add(text, 'note', (i % 3 - 1) * 184, i < 3 ? -92 : 92, 164, 164, fills[i]));
      if (topic) add(topic, 'card', 0, -238, 440, 68, '#ffffff');
      break;
    case 'flow':
      add('Start', 'ellipse', -300, 0, 124, 76, fills[2]);
      add(topic || 'Take action', 'card', -90, 0, 160, topic ? 154 : 80, '#ffffff', 0);
      add('Success?', 'decision', 141, 0, 176, 140, fills[0], 1);
      add('Done', 'card', 365, -100, 132, 74, fills[3], 2);
      add('Try again', 'card', 365, 100, 132, 74, fills[1], 2);
      break;
    case 'hmw':
      heading('What happened, and to whom?');
      row(['Who was blocked?', 'What did they try?', 'What did they need?'], 140, 3);
      row(['How might we prevent the problem?', 'How might we make this step easier?', 'How might we help them recover?'], 300, 0);
      add('Which question leaves room for different answers?', 'card', 0, 448, 510, 82, fills[2]);
      break;
    case 'eight':
      heading('One problem, eight different approaches');
      for (let i = 0; i < 8; i++) add(`${i + 1}`, 'card', (i % 4 - 1.5) * 211, i < 4 ? 163 : 373, 192, 190, i < 4 ? '#fff6ce' : '#e1f4ff');
      row(['Practical pick', 'Surprising pick'], 556, 2);
      break;
    case 'write':
      heading('What are three ways to solve this?');
      row(['My first idea', 'A different route', 'An unlikely idea'], 140, 0);
      row(['Build on the first', 'Extend the second', 'Make the third work'], 288, 3);
      add('Combine the best parts into one new option', 'card', 0, 436, 510, 84, fills[2]);
      break;
    case 'analogy':
      heading('What must the system do?');
      row(['Where else does this happen?', 'A second, unrelated setting'], 134, 3);
      row(['How does the first system handle it?', 'How does the second handle it?'], 280, 4);
      add('What rule do both use?', 'card', 0, 411, 410, 72, fills[0]);
      row(['Try that rule here', 'Where does it break?'], 570, 2, 5);
      break;
    case 'subtract':
      heading('What must still work after the cut?');
      chain(['a step', 'a feature', 'a dependency'].map(part => [`Remove ${part}`, 'Who takes on extra work?', 'What must we protect?']));
      add('Smallest version that still delivers the benefit', 'card', 0, 585, 510, 80, fills[3]);
      break;
    case 'tree':
      heading('What measurable outcome should change?');
      add('Observed need and its evidence', 'card', 0, 137, 320, 88, fills[0], 0);
      row(['Change the workflow', 'Remove the obstacle', 'Try a manual service'], 314, 3, 1);
      for (let i = 0; i < 3; i++) {
        add('What must be true?', 'card', (i - 1) * 246, 474, 212, 82, fills[1], i + 2);
        add('Cheapest check', 'card', (i - 1) * 246, 600, 212, 78, fills[2], 5 + i * 2);
      }
      break;
    case 'compare':
      heading('Which approach should we pursue?');
      ['Criterion', 'Current workaround', 'Option A', 'Option B'].forEach((text, i) =>
        add(text, 'card', (i - 1.5) * 210, 102, 195, 70, ['#f0f1f4', fills[0], fills[3], fills[2]][i]));
      ['User benefit', 'Effort and cost', 'Evidence', 'What is different?'].forEach((criterion, i) => {
        add(criterion, 'card', -315, 198 + 100 * i, 195, 85, '#f0f1f4');
        for (let col = 0; col < 3; col++) add('Unknown', 'card', (col - .5) * 210, 198 + 100 * i, 195, 85, '#ffffff');
      });
      row(['Choice and reason', 'What would change it?'], 634, 4);
      break;
    case 'premortem':
      heading('It failed after launch. What happened?');
      chain(['Nobody adopted it', 'It was hard to use', 'It could not scale'].map(reason => [`Possible cause:\n${reason}`, 'First warning sign', 'Preventive action']));
      add('Which failure should we address first?', 'card', 0, 585, 510, 80, fills[3]);
      break;
    case 'experiment':
      heading('What belief could sink the idea?');
      row(['Who will try it?', 'Smallest real task', 'What happens today?'], 145, 3);
      row(['Observable measure', 'Pass threshold', 'Time limit'], 300, 0);
      add('Pass?', 'decision', 0, 474, 168, 134, '#ffffff');
      add('If yes: next investment', 'card', 263, 474, 218, 90, fills[2], 7);
      add('If no: change or stop', 'card', -263, 474, 218, 90, fills[1], 7);
      break;
  }
  return { items, edges };
}

export function extent(items: Item[]) {
  const x = Math.min(...items.map(item => item.x));
  const y = Math.min(...items.map(item => item.y));
  return { x, y, w: Math.max(...items.map(item => item.x + item.w)) - x, h: Math.max(...items.map(item => item.y + item.h)) - y };
}

export function instantiate(exercise: Exercise, center: { x: number; y: number }, existing: Item[], topic = ''): Board {
  const { items, edges } = outline(exercise.id, topic.trim());
  const rect = extent(items);
  let x = center.x - rect.w / 2;
  const y = center.y - rect.h / 2;
  const obstacles = existing.filter(i => i.y + i.h + 64 > y && i.y < y + rect.h + 64).sort((a, b) => a.x - b.x);
  for (const i of obstacles) {
    if (i.x + i.w + 64 > x && i.x < x + rect.w + 64) x = i.x + i.w + 64;
  }
  const ids = items.map(() => crypto.randomUUID());
  return {
    items: items.map((item, i) => ({ ...item, id: ids[i], x: item.x + x - rect.x, y: item.y + y - rect.y })),
    edges: edges.map(edge => ({ ...edge, id: crypto.randomUUID(), from: ids[Number(edge.from)], to: ids[Number(edge.to)] })),
  };
}
