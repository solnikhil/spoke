import messy from './benchmarkMessy.ts';
import memory from './benchmarkMemory.ts';
import visual from './benchmarkVisual.ts';
import ideas from './benchmarkIdeas.ts';
import speed, { latencyStats } from './benchmarkSpeed.ts';
import integrity from './benchmarkIntegrity.ts';
import concepts from './benchmarkConcepts.ts';
import { evaluate, requestNexus } from './benchmarkRunner.ts';

const scenarios = [messy, ideas, integrity, visual, speed, memory];
const args = process.argv.slice(2);
const live = args.includes('--live');
const ids = args.filter(arg => arg !== '--live');
if (ids.includes(concepts.id)) scenarios.push(concepts);
if (ids.some(id => !scenarios.some(s => s.id === id))) throw new Error('Unknown benchmark');
const selected = scenarios.filter(s => !ids.length || ids.includes(s.id));
const turns = selected.reduce((count, s) => count + s.turns.length, 0);
console.error(`${live ? 'Live Nexus' : 'Offline plan only'}: ${turns} turns, up to ${turns * 2} upstream requests including format retries.`);
for (const scenario of selected) {
  if (!live) {
    console.log(JSON.stringify({ id: scenario.id, turns: scenario.turns }));
    continue;
  }
  let turn = 0;
  try {
    const report = await evaluate(scenario, (request, preview) => {
      console.error(`${scenario.id}: ${++turn}/${scenario.turns.length}`);
      return requestNexus(request, preview);
    });
    const latency = latencyStats(report.timings);
    const firstPreview = latencyStats(report.firstPreviewMs.filter(value => value !== null));
    const noPreview = report.timings.length - firstPreview.count;
    console.log(JSON.stringify({ ...report, latency, firstPreview, noPreview }));
    if (Object.values(report.checks).some(value => !value)) process.exitCode = 1;
  } catch (error) {
    console.error(`${scenario.id} stopped at turn ${turn}: ${error instanceof Error ? error.message : 'request failed'}`);
    process.exitCode = 2;
    break;
  }
}
